import { parseGuide, parseHap, parseHapd, parseHead, parsePhase, parseStatus, parseStep } from './lineProtocol.js';

export const STALE_MS = 2500;
export const PENDING_MS = 1500;
export const AFTERGLOW_MS = 150;
export const TIMELINE_MS = 5000;
/** 차등 보고를 받던 중 HAP만 오면 이 시간까지 HAPD를 기다린다(같은 t_ms로 뒤따라 온다). 넘으면 세기 보고가 끊긴 것으로 본다. */
export const HAPD_WAIT_MS = 300;
export const MISMATCH_MS = 3600;
/** 이 듀티 이상이면 '강함'(완전 켜짐), 그보다 낮고 0보다 크면 '약함'. */
export const STRONG_DUTY = 250;
export const MOTOR_NAMES = ['정면', '오른앞', '오른쪽', '오른뒤', '뒤', '왼뒤', '왼쪽', '왼앞'];

/** LIVE는 실제 BLE 연결 뒤에만. 재생·시뮬레이션·미연결은 LIVE가 아니다. */
export function decideSourceBadge(mode, info = {}) {
  if (mode === 'replay') {
    if (info.replaySource === 'sim') {
      return { id: 'SIMREC', label: 'SIM 녹화', note: '실제 실시간이 아님' };
    }
    if (info.replaySource === 'live') {
      return { id: 'REPLAY', label: 'REPLAY(녹화)', note: '실제 실시간이 아님' };
    }
    return { id: 'UNKNOWN', label: '출처 불명', note: '녹화 출처를 알 수 없음' };
  }
  if (mode === 'sim') {
    return { id: 'SIM', label: 'SIM(시뮬레이션)', note: '가짜 데이터. 벨트 보고가 아님' };
  }
  if (!info.connected) {
    return { id: 'OFF', label: '연결 안 됨', note: '실시간 연결 아님' };
  }
  return { id: 'LIVE', label: 'LIVE', note: '실시간 연결' };
}

function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function popcount(mask) {
  let n = 0;
  for (let i = 0; i < 8; i++) if (mask & (1 << i)) n++;
  return n;
}

export function estimateSignalLabel(mask, phaseName) {
  if (mask === 0) return { text: '꺼짐', estimated: true };
  if (mask === 0xff) return { text: '경로 없음 또는 전체', estimated: true };
  if (mask === 0x44) return { text: '차단(양옆)', estimated: true };
  if (mask === 0x01 && phaseName !== 'RETURNING') return { text: '확인(정면)', estimated: true };
  if (popcount(mask) === 1) {
    const k = Math.log2(mask);
    return { text: `방향 안내 ${k}번`, estimated: true };
  }
  return { text: `마스크 0x${mask.toString(16).toUpperCase().padStart(2, '0')}`, estimated: true };
}

export function createStore() {
  const state = {
    mode: 'live',
    connected: false,
    connecting: false,
    hadConnected: false,
    deviceId: null,
    replaySource: null,
    hapSeen: false,
    lastHap: null,
    lastDuty: null,
    gradSeen: false,
    pendingHap: null,
    hapdMissing: false,
    releaseDuty: false,
    hapHistory: [],
    phase: 'IDLE',
    phaseRaw: '',
    phaseStale: false,
    guide: null,
    steps: [],
    liveHeading: null, // { heading, recvAt }: 마지막 HEAD. 화살표는 이것을 먼저 쓴다
    pending: null,
    rttSamples: [],
    lastCommand: null,
    mismatchSince: null,
    sawGuideBit: false,
    log: [],
    cameraDelayMs: null,
    lastLineAt: 0,
  };

  function pushLog(line) {
    state.log.push(line);
    if (state.log.length > 80) state.log.shift();
  }

  function setMode(mode) {
    if (mode !== 'live' && mode !== 'replay' && mode !== 'sim') return;
    state.mode = mode;
    if (mode !== 'live') state.pending = null;
  }

  function setReplaySource(source) {
    state.replaySource = source === 'live' || source === 'sim' ? source : 'unknown';
  }

  function resetHaptic() {
    state.hapSeen = false;
    state.lastHap = null;
    state.lastDuty = null;
    state.gradSeen = false;
    state.pendingHap = null;
    state.hapdMissing = false;
    state.releaseDuty = false;
    state.hapHistory = [];
    state.pending = null;
    state.rttSamples = [];
    state.lastCommand = null;
    state.mismatchSince = null;
    state.sawGuideBit = false;
    state.lastLineAt = 0;
  }

  function resetSession() {
    resetHaptic();
    state.phase = 'IDLE';
    state.phaseRaw = '';
    state.phaseStale = false;
    state.guide = null;
    state.steps = [];
    state.liveHeading = null;
    state.replaySource = null;
  }

  function onConnect(info = {}) {
    const deviceId = info.deviceId || null;
    const otherDevice = !!(deviceId && state.deviceId && deviceId !== state.deviceId);
    const keepPhase = !otherDevice && !!info.keepPhase && state.mode === 'live';
    state.connected = true;
    state.connecting = false;
    state.hadConnected = true;
    if (otherDevice) resetSession();
    else resetHaptic();
    if (deviceId) state.deviceId = deviceId;
    state.phaseStale = keepPhase && (state.phase !== 'IDLE' || !!state.guide || state.steps.length > 0);
  }

  function onDisconnect() {
    state.connected = false;
    state.connecting = false;
    state.liveHeading = null; // 끊긴 뒤 옛 화살표 방향을 보이지 않게 (재연결하면 HEAD가 다시 온다)
    resetHaptic();
  }

  function onConnecting() {
    state.connecting = true;
  }

  function noteCommand(cmd, sentAt) {
    state.lastCommand = { cmd, sentAt };
    if (state.mode !== 'live') {
      state.pending = null;
      return;
    }
    const dir = /^DIR\s+([0-7])$/i.exec(cmd.trim());
    if (dir) {
      const motor = Number(dir[1]);
      state.pending = { kind: 'DIR', motor, sentAt };
      if (state.lastHap && (state.lastHap.mask & (1 << motor))) state.pending = null;
    } else if (/^RETURN$/i.test(cmd.trim())) {
      state.pending = { kind: 'RETURN', motor: null, sentAt };
    }
  }

  function markPhaseFresh() {
    state.phaseStale = false;
  }

  /** HAPD를 기다리던 HAP가 시간을 넘기면 세기 없이 확정하고, 세기 보고가 끊겼다고 표시한다. */
  function flushPending(now) {
    if (state.pendingHap && now - state.pendingHap.recvAt >= HAPD_WAIT_MS) {
      state.lastHap = state.pendingHap;
      state.pendingHap = null;
      state.hapdMissing = true;
    }
  }

  function onLine(line, recvAt) {
    pushLog(line);
    state.lastLineAt = recvAt;

    const hapd = parseHapd(line);
    if (hapd) {
      // 세기 보고는 같은 t_ms의 HAP 뒤에 오거나(마스크 변화), 듀티만 바뀔 때 혼자 온다. 더 오래된 보고는 버린다.
      const cur = state.pendingHap || state.lastHap;
      if (!cur || hapd.tMs < cur.tMs) return;
      state.lastDuty = { tMs: hapd.tMs, duties: hapd.duties, recvAt };
      state.gradSeen = true;
      state.hapdMissing = false;
      if (state.pendingHap) {
        state.lastHap = state.pendingHap;
        state.pendingHap = null;
      }
      const tail = state.hapHistory[state.hapHistory.length - 1];
      if (tail && tail.tMs === hapd.tMs) tail.duties = hapd.duties;
      else state.hapHistory.push({ recvAt, mask: cur.mask, tMs: hapd.tMs, duties: hapd.duties });
      return;
    }

    if (/^GRAD,OFF\b/.test(String(line).trim())) {
      // 차등이 꺼졌다. 새 HAP가 올 때까지는 직전 표시를 그대로 두고(세 모터가 갑자기 강해 보이지 않게), 그 HAP부터 옛 세기를 버린다.
      state.gradSeen = false;
      state.hapdMissing = false;
      state.releaseDuty = true;
      if (state.pendingHap) {
        state.lastHap = state.pendingHap;
        state.pendingHap = null;
      }
      return;
    }

    const hap = parseHap(line);
    if (hap) {
      flushPending(recvAt);
      const prev = state.pendingHap || state.lastHap;
      state.hapSeen = true;
      if (prev && hap.tMs < prev.tMs) { // 벨트가 다시 켜짐: 옛 세기 보고는 버린다
        state.lastDuty = null;
        state.gradSeen = false;
        state.hapdMissing = false;
        state.pendingHap = null;
      }
      if (state.releaseDuty) {
        state.lastDuty = null;
        state.releaseDuty = false;
      }
      const entry = { tMs: hap.tMs, mask: hap.mask, hex: hap.hex, recvAt };
      // 차등 보고를 받던 중이면 같은 t_ms의 HAPD가 올 때까지 표시를 미룬다(그 사이 양옆이 강하게 보이지 않게)
      if (state.gradSeen) state.pendingHap = entry;
      else state.lastHap = entry;
      state.hapHistory.push({ recvAt, mask: hap.mask, tMs: hap.tMs, duties: null });
      const cutoff = recvAt - TIMELINE_MS - 500;
      while (state.hapHistory.length && state.hapHistory[0].recvAt < cutoff) state.hapHistory.shift();

      if (state.mode === 'live' && state.pending && state.pending.kind === 'DIR') {
        const bit = 1 << state.pending.motor;
        if (hap.mask & bit) {
          const rtt = recvAt - state.pending.sentAt;
          if (rtt >= 0) {
            state.rttSamples.push(rtt);
            if (state.rttSamples.length > 20) state.rttSamples.shift();
          }
          state.pending = null;
        }
      } else if (state.mode === 'live' && state.pending && state.pending.kind === 'RETURN') {
        state.pending = null;
      }

      if (state.guide && state.phase === 'RETURNING') {
        const bit = 1 << state.guide.dir;
        if (hap.mask & bit) state.sawGuideBit = true;
      }
      if (prev && prev.mask !== hap.mask && state.phase === 'RETURNING' && state.guide) {
        const bit = 1 << state.guide.dir;
        if (!(hap.mask & bit) && !state.sawGuideBit && state.mismatchSince == null) {
          state.mismatchSince = recvAt;
        }
      }
      return;
    }

    const head = parseHead(line);
    if (head) {
      state.liveHeading = { heading: head.heading, recvAt };
      return;
    }

    const step = parseStep(line);
    if (step) {
      if (state.steps.length < 5000) state.steps.push(step);
      return;
    }

    const guide = parseGuide(line);
    if (guide) {
      // 알 수 없는 경유점·거리(-1)는 null로 둔다. 화면에 0이나 -1로 보이지 않게.
      state.guide = { dir: guide.dir, wp: guide.wp >= 0 ? guide.wp : null, remain: guide.remain >= 0 ? guide.remain : null };
      state.sawGuideBit = false;
      state.mismatchSince = recvAt;
      markPhaseFresh();
      return;
    }

    const status = parseStatus(line);
    if (status) {
      state.phase = status.phase;
      state.phaseRaw = status.raw;
      if (status.phase === 'RETURNING' && status.guideDir != null && status.guideDir >= 0 && status.guideDir <= 7) {
        state.guide = state.guide && state.guide.dir === status.guideDir
          ? state.guide
          : { dir: status.guideDir, wp: null, remain: null };
      } else if (status.phase !== 'RETURNING') {
        state.guide = null;
        state.mismatchSince = null;
        state.sawGuideBit = false;
      }
      markPhaseFresh();
      return;
    }

    const phase = parsePhase(line);
    if (phase) {
      state.phase = phase.name;
      state.phaseRaw = phase.raw;
      markPhaseFresh();
      // 새 START만 경로를 비운다. 펌웨어의 복귀 취소("PHASE,RECORDING (복귀 취소)")는 경로를 남긴다.
      if (phase.name === 'RECORDING') {
        if (!phase.raw.includes('복귀 취소')) state.steps = [];
        state.guide = null;
      }
      // IDLE(테스트 종료·중단)도 경로를 비운다. 테스트 결과(TESTSUM)는 보정 패널이 따로 보관한다
      if (phase.name === 'IDLE') state.steps = [];
      if (phase.name !== 'RETURNING') {
        state.guide = null;
        state.mismatchSince = null;
        state.sawGuideBit = false;
      }
    }
  }

  function snapshot(now) {
    const badge = decideSourceBadge(state.mode, {
      connected: state.connected,
      replaySource: state.replaySource,
    });
    flushPending(now);
    const last = state.lastHap;
    const gradBroken = state.hapdMissing;
    const ageMs = last ? now - last.recvAt : null;
    const liveLike = state.mode === 'live';
    const disconnected = liveLike && !state.connected;
    const noHap = liveLike && state.connected && !state.hapSeen;
    const stale = !!(last && ageMs > STALE_MS) || disconnected || (state.mode !== 'live' && last && ageMs > STALE_MS);
    const reportOk = !!last && !stale && !disconnected && !noHap && !gradBroken;

    let pendingState = null;
    if (liveLike && state.pending) {
      const wait = now - state.pending.sentAt;
      pendingState = wait > PENDING_MS ? 'timeout' : 'waiting';
    }

    let mismatch = false;
    if (
      reportOk &&
      state.phase === 'RETURNING' &&
      state.guide &&
      state.guide.dir >= 0 &&
      state.guide.dir <= 7 &&
      !state.sawGuideBit &&
      state.mismatchSince != null &&
      now - state.mismatchSince >= MISMATCH_MS
    ) {
      mismatch = true;
    }

    // 세기: 벨트가 보고한 HAPD가 이 HAP와 같거나 더 새로울 때만 쓴다. 없으면 켜진 모터는 모두 강함(옛 펌웨어).
    const duty = state.lastDuty && last && state.lastDuty.tMs >= last.tMs ? state.lastDuty.duties : null;
    const dutyOf = (d, i) => (d && d[i] > 0 ? d[i] : 255);
    const motors = [];
    for (let i = 0; i < 8; i++) {
      const bit = 1 << i;
      let on = false;
      let afterglow = false;
      let afterglowLeft = 0;
      let glowDuty = 255;
      if (reportOk && last) {
        on = !!(last.mask & bit);
        if (!on) {
          // 잔광은 OFF 보고가 들어온 시각부터 150ms. 마지막 ON 뒤 가장 이른 OFF 보고를 기준으로 한다.
          let offAt = null;
          for (let h = state.hapHistory.length - 1; h >= 0; h--) {
            const ev = state.hapHistory[h];
            if (ev.mask & bit) {
              if (offAt != null) afterglowLeft = Math.max(0, AFTERGLOW_MS - (now - offAt));
              glowDuty = dutyOf(ev.duties, i);
              break;
            }
            offAt = ev.recvAt;
          }
          afterglow = afterglowLeft > 0;
        }
      }
      const pendingMotor =
        pendingState &&
        state.pending &&
        ((state.pending.kind === 'DIR' && state.pending.motor === i) || state.pending.kind === 'RETURN');
      const dutyNow = on ? dutyOf(duty, i) : 0;
      motors.push({
        id: i,
        name: MOTOR_NAMES[i],
        on,
        duty: dutyNow,
        level: on ? dutyNow / 255 : 0,
        glowLevel: glowDuty / 255,
        grade: on ? (dutyNow >= STRONG_DUTY ? 'strong' : 'weak') : null,
        afterglow,
        afterglowLeft,
        pending: !!pendingMotor && !on,
        pendingState,
        mismatch: mismatch && state.guide && state.guide.dir === i,
        stale: stale || noHap || disconnected || gradBroken,
      });
    }

    // 방향 신호를 읽는 데는 강한 모터만 센다. 약한 모터는 보조(양옆)다.
    const onMotors = motors.filter((m) => m.on);
    const strongMask = onMotors.filter((m) => m.grade === 'strong').reduce((a, m) => a | (1 << m.id), 0);
    const weakCount = onMotors.filter((m) => m.grade === 'weak').length;
    const gradient = !!(reportOk && duty);
    const showRtt = liveLike && state.connected;
    const rtt = showRtt ? state.rttSamples : [];
    return {
      badge,
      mode: state.mode,
      connected: state.connected,
      connecting: state.connecting,
      hadConnected: state.hadConnected,
      hapSeen: state.hapSeen,
      lastHap: last,
      ageMs,
      stale,
      noHap,
      disconnected,
      reportOk,
      motors,
      pending: liveLike ? state.pending : null,
      pendingState,
      mismatch,
      phase: state.phase,
      phaseRaw: state.phaseRaw,
      phaseStale: state.phaseStale,
      guide: state.guide,
      steps: state.steps,
      // 순간 헤딩(HEAD). 2.5초 넘게 안 오면(옛 펌웨어, TRACK OFF, 끊김) null → 화살표는 마지막 STEP 헤딩
      liveHeading: state.liveHeading && now - state.liveHeading.recvAt <= STALE_MS ? state.liveHeading.heading : null,
      hapHistory: state.hapHistory,
      gradient,
      hapdMissing: gradBroken,
      weakCount,
      lastDuty: duty ? state.lastDuty : null,
      estimated: last ? estimateSignalLabel(strongMask || last.mask, state.phase) : { text: '보고 없음', estimated: true },
      rttMedian: median(rtt),
      rttMax: rtt.length ? Math.max(...rtt) : null,
      rttCount: rtt.length,
      showRtt,
      cameraDelayMs: state.cameraDelayMs,
      log: state.log,
      freshnessText: last
        ? stale
          ? `마지막 보고 ${(ageMs / 1000).toFixed(1)}초 전`
          : `보고 ${Math.round(ageMs)} ms 전`
        : noHap
          ? 'HAP 미지원(구 펌웨어)'
          : '보고 없음',
    };
  }

  return {
    state,
    setMode,
    setReplaySource,
    resetSession,
    resetHaptic,
    onConnect,
    onDisconnect,
    onConnecting,
    noteCommand,
    onLine,
    snapshot,
    setCameraDelay(ms) {
      state.cameraDelayMs = ms;
    },
  };
}
