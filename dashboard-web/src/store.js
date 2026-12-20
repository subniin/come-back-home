import { parseGuide, parseHap, parsePhase, parseStatus, parseStep } from './lineProtocol.js';

export const STALE_MS = 2500;
export const PENDING_MS = 1500;
export const AFTERGLOW_MS = 150;
export const TIMELINE_MS = 5000;
export const MISMATCH_MS = 3600;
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
    hapHistory: [],
    phase: 'IDLE',
    phaseRaw: '',
    phaseStale: false,
    guide: null,
    steps: [],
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

  function onLine(line, recvAt) {
    pushLog(line);
    state.lastLineAt = recvAt;

    const hap = parseHap(line);
    if (hap) {
      const prev = state.lastHap;
      state.hapSeen = true;
      state.lastHap = { tMs: hap.tMs, mask: hap.mask, hex: hap.hex, recvAt };
      state.hapHistory.push({ recvAt, mask: hap.mask });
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
    const last = state.lastHap;
    const ageMs = last ? now - last.recvAt : null;
    const liveLike = state.mode === 'live';
    const disconnected = liveLike && !state.connected;
    const noHap = liveLike && state.connected && !state.hapSeen;
    const stale = !!(last && ageMs > STALE_MS) || disconnected || (state.mode !== 'live' && last && ageMs > STALE_MS);
    const reportOk = !!last && !stale && !disconnected && !noHap;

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

    const motors = [];
    for (let i = 0; i < 8; i++) {
      const bit = 1 << i;
      let on = false;
      let afterglow = false;
      let afterglowLeft = 0;
      if (reportOk && last) {
        on = !!(last.mask & bit);
        if (!on) {
          // 잔광은 OFF 보고가 들어온 시각부터 150ms. 마지막 ON 뒤 가장 이른 OFF 보고를 기준으로 한다.
          let offAt = null;
          for (let h = state.hapHistory.length - 1; h >= 0; h--) {
            const ev = state.hapHistory[h];
            if (ev.mask & bit) {
              if (offAt != null) afterglowLeft = Math.max(0, AFTERGLOW_MS - (now - offAt));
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
      motors.push({
        id: i,
        name: MOTOR_NAMES[i],
        on,
        afterglow,
        afterglowLeft,
        pending: !!pendingMotor && !on,
        pendingState,
        mismatch: mismatch && state.guide && state.guide.dir === i,
        stale: stale || noHap || disconnected,
      });
    }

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
      hapHistory: state.hapHistory,
      estimated: last ? estimateSignalLabel(last.mask, state.phase) : { text: '보고 없음', estimated: true },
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
