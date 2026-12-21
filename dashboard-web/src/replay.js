/** 원본 줄 JSONL 녹화/재생, 그리고 화면 확인용 순수 시뮬레이터. */

export function encodeJsonl(records) {
  return records.map((r) => JSON.stringify(r)).join('\n') + (records.length ? '\n' : '');
}

export function parseJsonl(text) {
  return readRecording(text).records;
}

/** 잘못된 파일은 throw 대신 { ok:false, error }로 돌려 화면에 표시할 수 있게 한다. */
export function readRecording(text) {
  const records = [];
  let source = null;
  let sawSource = false;
  try {
    for (const raw of String(text).split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      const obj = JSON.parse(line);
      if (obj && typeof obj === 'object' && obj.source != null && obj.line == null && obj.t == null) {
        if (obj.source !== 'live' && obj.source !== 'sim') {
          return { ok: false, error: '녹화 출처는 live 또는 sim 이어야 합니다', records: [], source: 'unknown' };
        }
        if (sawSource && source !== obj.source) {
          return { ok: false, error: '한 녹화에 출처가 섞여 있습니다', records: [], source: 'unknown' };
        }
        source = obj.source;
        sawSource = true;
        continue;
      }
      if (!obj || typeof obj.line !== 'string' || typeof obj.t !== 'number') {
        return { ok: false, error: 'JSONL 항목은 {t, line} 이어야 합니다', records: [], source: 'unknown' };
      }
      if (obj.source != null) {
        if (obj.source !== 'live' && obj.source !== 'sim') {
          return { ok: false, error: '녹화 출처는 live 또는 sim 이어야 합니다', records: [], source: 'unknown' };
        }
        if (sawSource && source !== obj.source) {
          return { ok: false, error: '한 녹화에 출처가 섞여 있습니다', records: [], source: 'unknown' };
        }
        source = obj.source;
        sawSource = true;
      }
      records.push({ t: obj.t, line: obj.line });
    }
  } catch (err) {
    return { ok: false, error: `녹화 파일을 읽을 수 없습니다: ${err.message || err}`, records: [], source: 'unknown' };
  }
  if (!records.length) {
    return { ok: false, error: '재생할 줄이 없습니다', records: [], source: sawSource ? source : 'unknown' };
  }
  return { ok: true, error: '', records, source: sawSource ? source : 'unknown' };
}

export function createRecorder() {
  const records = [];
  let t0 = null;
  let source = null;
  return {
    records,
    reset() {
      records.length = 0;
      t0 = null;
    },
    setSource(next) {
      if (next !== 'live' && next !== 'sim') return;
      if (source && source !== next) {
        records.length = 0;
        t0 = null;
      }
      source = next;
    },
    add(line, now) {
      if (source !== 'live' && source !== 'sim') return;
      if (t0 == null) t0 = now;
      records.push({ t: now - t0, line, source });
    },
    toJsonl() {
      const header = source ? [{ source }] : [];
      return encodeJsonl(header.concat(records));
    },
    get source() {
      return source;
    },
  };
}

export function createPlayer(records, onLine) {
  let timer = null;
  let idx = 0;
  let startedAt = 0;
  let playing = false;

  function stop() {
    playing = false;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function tick() {
    if (!playing) return;
    const now = performance.now() - startedAt;
    while (idx < records.length && records[idx].t <= now) {
      onLine(records[idx].line, performance.now());
      idx++;
    }
    if (idx >= records.length) {
      playing = false;
      return;
    }
    const wait = Math.max(8, records[idx].t - now);
    timer = setTimeout(tick, wait);
  }

  return {
    start() {
      stop();
      idx = 0;
      startedAt = performance.now();
      playing = true;
      tick();
    },
    stop,
    get playing() {
      return playing;
    },
  };
}

/** 벨트 없이 화면을 확인하는 시뮬레이터. HAP를 직접 만들어 내며 배지는 SIM. */
export function createSimulator(onLine) {
  let running = false;
  let timer = null;
  let tMs = 0;
  let mask = 0;
  let lastSentMask = -1;
  let lastHapAt = 0;
  // 세기 차등(펌웨어 GRAD): 기본 꺼짐. 켜면 방향 신호가 목표 강하게 + 양옆 약하게, HAPD도 낸다.
  let gradient = false;
  let weakDuty = 150;
  let weakMask = 0;
  let lastSentWeak = 0;
  let phase = 'IDLE';
  let heading = 0;
  let x = 0;
  let y = 0;
  const path = [];
  let retrace = [];
  let retraceIdx = 0;
  let pulseUntil = 0;
  let pulseMask = 0;
  let dirMotor = -1;
  let dirOnUntil = 0;
  let dirOffUntil = 0;
  let arrivedStep = -1;
  let arrivedUntil = 0;
  let blockSeq = null; // 차단 패턴: [마스크, 길이ms] 목록. 끝나면 경로 없음으로 넘어간다
  let blockIdx = 0;
  let blockUntil = 0;
  let noRouteOnUntil = 0;
  let noRouteOffUntil = 0;
  let confirmUntil = 0;
  let calStep = 0.7; // STEPLEN 기본값. 시뮬레이터 걸음은 이 보폭으로 전진한다
  let calHead = 0; // HEADOFF
  let testId = null;
  let testSteps = 0;
  let lastRep = 0;

  function emit(line) {
    onLine(line, performance.now());
  }

  let lastHeadAt = 0;
  function emitHead() {
    lastHeadAt = tMs;
    const rep = calHead ? (((heading + calHead) % 360) + 360) % 360 : heading;
    emit(`HEAD,${rep.toFixed(1)}`);
  }

  function hex2(v) {
    return (v & 0xff).toString(16).toUpperCase().padStart(2, '0');
  }

  function hap(nowPerf) {
    emit(`HAP,${tMs},${hex2(mask)}`);
    if (gradient) {
      let d = '';
      for (let i = 0; i < 8; i++) d += hex2(!(mask & (1 << i)) ? 0 : weakMask & (1 << i) ? weakDuty : 255);
      emit(`HAPD,${tMs},${d}`);
    }
    lastSentMask = mask;
    lastSentWeak = weakMask;
    lastHapAt = nowPerf;
  }

  function setMask(next, nowPerf, weak = 0) {
    mask = next & 0xff;
    weakMask = weak & mask;
    if (mask !== lastSentMask || (gradient && weakMask !== lastSentWeak)) hap(nowPerf);
  }

  /** 방향 k 진동의 마스크. 차등 모드면 양옆(k±1)이 약하게 함께 켜진다. */
  function setDir(k, nowPerf) {
    const side = gradient ? (1 << ((k + 7) % 8)) | (1 << ((k + 1) % 8)) : 0;
    setMask((1 << k) | side, nowPerf, side);
  }

  function startConfirm(nowPerf) {
    confirmUntil = tMs + 80;
    setMask(0x01, nowPerf);
  }

  function tickOnce() {
    if (!running) return;
    tMs += 50;
    const nowPerf = performance.now();

    if (confirmUntil && tMs >= confirmUntil) {
      confirmUntil = 0;
      if (phase !== 'RETURNING' && phase !== 'NO_ROUTE' && arrivedStep < 0) setMask(0, nowPerf);
    }

    if (arrivedStep >= 0) {
      if (tMs >= arrivedUntil) {
        arrivedStep++;
        if (arrivedStep >= 16) {
          arrivedStep = -1;
          setMask(0, nowPerf);
        } else {
          setMask(1 << (arrivedStep % 8), nowPerf);
          arrivedUntil = tMs + 90;
        }
      }
    } else if (blockSeq) {
      if (tMs >= blockUntil) {
        blockIdx++;
        if (blockIdx < blockSeq.length) {
          setMask(blockSeq[blockIdx][0], nowPerf);
          blockUntil = tMs + blockSeq[blockIdx][1];
          timer = setTimeout(tickOnce, 50);
          return;
        }
        blockSeq = null;
        phase = 'NO_ROUTE';
        emit('PHASE,NO_ROUTE - 복귀 가능한 경로 없음, 구조 요청 필요');
        noRouteOnUntil = tMs + 800;
        noRouteOffUntil = 0;
        setMask(0xff, nowPerf);
      }
    } else if (phase === 'NO_ROUTE') {
      if (noRouteOnUntil && tMs >= noRouteOnUntil) {
        noRouteOnUntil = 0;
        noRouteOffUntil = tMs + 2200;
        setMask(0, nowPerf);
      } else if (noRouteOffUntil && tMs >= noRouteOffUntil) {
        noRouteOffUntil = 0;
        noRouteOnUntil = tMs + 800;
        setMask(0xff, nowPerf);
      }
    } else if (dirMotor >= 0) {
      if (dirOnUntil && tMs >= dirOnUntil) {
        dirOnUntil = 0;
        dirOffUntil = tMs + 950;
        setMask(0, nowPerf);
      } else if (dirOffUntil && tMs >= dirOffUntil) {
        dirOffUntil = 0;
        dirOnUntil = tMs + 250;
        setDir(dirMotor, nowPerf);
      }
    } else if (pulseUntil && tMs >= pulseUntil) {
      pulseUntil = 0;
      setMask(0, nowPerf);
    }

    if (mask === lastSentMask && nowPerf - lastHapAt >= 1000) hap(nowPerf);
    // 펌웨어 HEAD 하트비트처럼 1초마다 지금 헤딩 (안 오면 대시보드 화살표가 2.5초 뒤 STEP 헤딩으로 돌아감)
    if (tMs - lastHeadAt >= 1000) emitHead();
    timer = setTimeout(tickOnce, 50);
  }

  function guideTowardHome() {
    if (!retrace.length) return 0;
    const target = retrace[Math.min(retraceIdx, retrace.length - 1)];
    const dx = target.x - x;
    const dy = target.y - y;
    let bearing = (Math.atan2(dx, dy) * 180) / Math.PI;
    if (bearing < 0) bearing += 360;
    let rel = bearing - heading;
    while (rel < 0) rel += 360;
    while (rel >= 360) rel -= 360;
    return Math.round(rel / 45) % 8;
  }

  return {
    start() {
      if (running) return;
      running = true;
      tMs = 0;
      lastHeadAt = -1000; // 시작하자마자 HEAD 한 번
      mask = 0;
      weakMask = 0;
      lastSentWeak = 0;
      lastSentMask = -1;
      lastHapAt = 0;
      phase = 'IDLE';
      heading = 0;
      x = 0;
      y = 0;
      path.length = 0;
      retrace = [];
      blockSeq = null;
      emit('COMEBACK HOME ready. SIM');
      hap(performance.now());
      tickOnce();
    },
    stop() {
      running = false;
      if (timer) clearTimeout(timer);
      timer = null;
    },
    command(cmd) {
      const nowPerf = performance.now();
      const c = cmd.trim();
      if (/^START$/i.test(c)) {
        // 펌웨어와 같이 테스트 중 START는 그 테스트를 중단 표시로 끝낸다
        if (testId) emit(`TESTLOG,END,${testId},${tMs},ABORTED`);
        testId = null;
        phase = 'RECORDING';
        x = 0;
        y = 0;
        path.length = 0;
        path.push({ x, y });
        dirMotor = -1;
        emit('PHASE,RECORDING');
        startConfirm(nowPerf);
        return;
      }
      if (/^RETURN$/i.test(c)) {
        if (phase !== 'RECORDING') {
          emit('ERR,RECORDING 상태에서만 복귀 시작 가능');
          return;
        }
        if (testId) {
          emit('ERR,BUSY,RETURN,TEST - TEST END 먼저');
          return;
        }
        phase = 'RETURNING';
        retrace = [...path].reverse();
        retraceIdx = 0;
        emit(`PHASE,RETURNING,retrace=${retrace.length} nodes,dist=${(path.length * 0.7).toFixed(1)}m`);
        const dir = guideTowardHome();
        dirMotor = dir;
        dirOnUntil = tMs + 250;
        dirOffUntil = 0;
        setDir(dir, nowPerf);
        emit(`GUIDE,dir=${dir},wp=0,remain=${(path.length * 0.7).toFixed(1)}m`);
        return;
      }
      if (/^CANCEL$/i.test(c)) {
        // 펌웨어와 같이 복귀·경로 없음·도착에서만 받는다
        if (phase !== 'RETURNING' && phase !== 'NO_ROUTE' && phase !== 'ARRIVED') return;
        phase = path.length ? 'RECORDING' : 'IDLE';
        dirMotor = -1;
        arrivedStep = -1;
        blockSeq = null;
        emit(`PHASE,${phase} (복귀 취소)`);
        startConfirm(nowPerf);
        return;
      }
      if (/^BLOCK$/i.test(c)) {
        if (phase !== 'RETURNING') return;
        dirMotor = -1;
        emit('BLOCK,manual,edge=0-1,retrace blocked');
        blockSeq = [[0x44, 150], [0, 150], [0x44, 150], [0, 150]];
        blockIdx = 0;
        blockUntil = tMs + 150;
        setMask(0x44, nowPerf);
        return;
      }
      const grad = /^GRAD(?:\s+(ON|OFF|WEAK\s+(\d+)))?$/i.exec(c);
      if (grad) {
        const arg = (grad[1] || '').toUpperCase();
        if (arg === 'ON' || arg === 'OFF') gradient = arg === 'ON';
        else if (arg.startsWith('WEAK')) {
          if (Number(grad[2]) > 255) {
            emit('ERR,GRAD ON|OFF|WEAK 0-255');
            return;
          }
          weakDuty = Number(grad[2]);
        }
        lastSentMask = -1; // 모드가 바뀌었으니 HAP(/HAPD)를 다시 보고한다
        if (dirMotor >= 0 && mask) setDir(dirMotor, nowPerf); // 진행 중인 방향 진동은 세기만 바뀐다
        else hap(nowPerf);
        emit(`GRAD,${gradient ? 'ON' : 'OFF'},weak=${weakDuty}`);
        return;
      }
      if (/^GRAD\b/i.test(c)) {
        emit('ERR,GRAD ON|OFF|WEAK 0-255'); // 펌웨어와 같이 잘못된 인자는 모두 같은 오류
        return;
      }
      const dir = /^DIR\s+([0-7])$/i.exec(c);
      if (dir) {
        dirMotor = Number(dir[1]);
        dirOnUntil = tMs + 250;
        dirOffUntil = 0;
        const prev = mask;
        const prevWeak = weakMask;
        setDir(dirMotor, nowPerf);
        if (mask === prev && weakMask === prevWeak) hap(nowPerf);
        emit(`MOTOR,DIR,${dirMotor}`);
        return;
      }
      if (/^OFF$/i.test(c)) {
        dirMotor = -1;
        setMask(0, nowPerf);
        emit('MOTOR,OFF');
        return;
      }
      const step = /^SIM\s+STEP\s+(-?\d+(?:\.\d+)?)(?:\s+(\d+))?$/i.exec(c);
      if (step) {
        heading = Number(step[1]);
        const n = step[2] ? Number(step[2]) : 1;
        const rep = calHead ? (((heading + calHead) % 360) + 360) % 360 : heading;
        lastRep = rep;
        for (let i = 0; i < n; i++) {
          x += calStep * Math.sin((rep * Math.PI) / 180);
          y += calStep * Math.cos((rep * Math.PI) / 180);
          path.push({ x, y });
          if (testId) testSteps++;
          emit(`STEP,${tMs},${x.toFixed(2)},${y.toFixed(2)},${rep.toFixed(1)}`);
        }
        emitHead();
        if (phase === 'RETURNING') {
          retraceIdx = Math.min(retraceIdx + n, Math.max(0, retrace.length - 1));
          const dist = Math.hypot(x, y);
          if (dist < 1.0 && retraceIdx >= retrace.length - 1) {
            phase = 'ARRIVED';
            dirMotor = -1;
            emit(`PHASE,ARRIVED,pos=(${x.toFixed(2)},${y.toFixed(2)})`);
            arrivedStep = 0;
            arrivedUntil = tMs + 90;
            setMask(0x01, nowPerf);
          } else {
            const d = guideTowardHome();
            if (d !== dirMotor) {
              dirMotor = d;
              dirOnUntil = tMs + 250;
              setDir(d, nowPerf);
              emit(`GUIDE,dir=${d},wp=0,remain=${dist.toFixed(1)}m`);
            }
          }
        }
        return;
      }
      const head = /^SIM\s+HEAD\s+(-?\d+(?:\.\d+)?)$/i.exec(c);
      if (head) {
        heading = Number(head[1]);
        emitHead();
        // 펌웨어와 같이 복귀 중이면 헤딩이 바뀌자마자 안내 방향을 다시 계산
        if (phase === 'RETURNING') {
          const d = guideTowardHome();
          if (d !== dirMotor) {
            dirMotor = d;
            dirOnUntil = tMs + 250;
            setDir(d, nowPerf);
            emit(`GUIDE,dir=${d},wp=0,remain=${Math.hypot(x, y).toFixed(1)}m`);
          }
        }
        return;
      }
      // 보정·테스트 명령. 펌웨어와 같은 응답 줄을 만든다
      // 펌웨어와 같은 잠금: 보정값은 IDLE에서만, TEST BEGIN은 복귀 중·테스트 아닌 기록 중에만 거절
      const busy = (name, testBegin = false) => {
        const ok = testBegin ? phase !== 'RETURNING' && !(phase === 'RECORDING' && !testId) : phase === 'IDLE';
        if (ok) return false;
        emit(`ERR,BUSY,${name},${testId ? 'TEST' : phase}`);
        return true;
      };
      const tb = /^TEST\s+BEGIN\s+(\S+)$/i.exec(c);
      if (tb) {
        if (busy('TEST', true)) return;
        this.command('START');
        emit('TRACK,ON');
        testId = tb[1];
        testSteps = 0;
        emit(`TESTLOG,BEGIN,${testId},${tMs}`);
        return;
      }
      if (/^TEST\s+END$/i.test(c)) {
        if (!testId) {
          emit('ERR,TEST BEGIN 먼저');
          return;
        }
        emit(`TESTSUM,${testId},steps=${testSteps},x=${x.toFixed(2)},y=${y.toFixed(2)},head=${lastRep.toFixed(1)},dist=${(testSteps * calStep).toFixed(2)},steplen=${calStep.toFixed(3)},headoff=${calHead.toFixed(1)},snap=0`);
        emit(`TESTLOG,END,${testId},${tMs}`);
        testId = null;
        phase = 'IDLE';
        dirMotor = -1;
        emit('PHASE,IDLE');
        return;
      }
      const sl = /^STEPLEN\s+(\S+)$/i.exec(c);
      if (sl) {
        if (busy('STEPLEN')) return;
        const v = Number(sl[1]);
        if (!(v >= 0.3 && v <= 1.2)) emit('ERR,STEPLEN 0.3~1.2');
        else {
          calStep = v;
          emit(`CAL,steplen=${calStep.toFixed(3)}`);
        }
        return;
      }
      const ho = /^HEADOFF\s+(\S+)$/i.exec(c);
      if (ho) {
        if (busy('HEADOFF')) return;
        const v = Number(ho[1]);
        if (!(v >= -180 && v <= 180)) emit('ERR,HEADOFF -180~180');
        else {
          calHead = v;
          emit(`CAL,headoff=${calHead.toFixed(1)}`);
        }
        return;
      }
      if (/^CAL(\s+RESET)?$/i.test(c)) {
        if (/RESET/i.test(c)) {
          if (busy('CAL')) return;
          calStep = 0.7;
          calHead = 0;
        }
        emit(`CAL,steplen=${calStep.toFixed(3)},headoff=${calHead.toFixed(1)}`);
        return;
      }
      emit(`ERR,unknown command: ${c}`);
    },
  };
}

/** 저장할 JSONL. 재생 중에는 recorder가 비어 있으므로 재생 중인 기록을 저장한다. 없으면 null. */
export function saveText(recorder, replayRecords, replaySource) {
  if (recorder.records.length) return recorder.toJsonl();
  if (replayRecords.length && (replaySource === 'live' || replaySource === 'sim')) {
    return encodeJsonl([{ source: replaySource }, ...replayRecords]);
  }
  return null;
}
