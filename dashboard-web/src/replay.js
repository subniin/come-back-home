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

  function hap(nowPerf) {
    emit(`HAP,${tMs},${mask.toString(16).toUpperCase().padStart(2, '0')}`);
    lastSentMask = mask;
    lastHapAt = nowPerf;
  }

  function setMask(next, nowPerf) {
    mask = next & 0xff;
    if (mask !== lastSentMask) hap(nowPerf);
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
        setMask(1 << dirMotor, nowPerf);
      }
    } else if (pulseUntil && tMs >= pulseUntil) {
      pulseUntil = 0;
      setMask(0, nowPerf);
    }

    if (mask === lastSentMask && nowPerf - lastHapAt >= 1000) hap(nowPerf);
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
      mask = 0;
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
        phase = 'RETURNING';
        retrace = [...path].reverse();
        retraceIdx = 0;
        emit(`PHASE,RETURNING,retrace=${retrace.length} nodes,dist=${(path.length * 0.7).toFixed(1)}m`);
        const dir = guideTowardHome();
        dirMotor = dir;
        dirOnUntil = tMs + 250;
        dirOffUntil = 0;
        setMask(1 << dir, nowPerf);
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
      const dir = /^DIR\s+([0-7])$/i.exec(c);
      if (dir) {
        dirMotor = Number(dir[1]);
        dirOnUntil = tMs + 250;
        dirOffUntil = 0;
        const prev = mask;
        setMask(1 << dirMotor, nowPerf);
        if (mask === prev) hap(nowPerf);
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
              setMask(1 << d, nowPerf);
              emit(`GUIDE,dir=${d},wp=0,remain=${dist.toFixed(1)}m`);
            }
          }
        }
        return;
      }
      const head = /^SIM\s+HEAD\s+(-?\d+(?:\.\d+)?)$/i.exec(c);
      if (head) {
        heading = Number(head[1]);
        return;
      }
      // 보정·테스트 명령. 펌웨어와 같은 응답 줄을 만든다
      const tb = /^TEST\s+BEGIN\s+(\S+)$/i.exec(c);
      if (tb) {
        this.command('START');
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
        return;
      }
      const sl = /^STEPLEN\s+(\S+)$/i.exec(c);
      if (sl) {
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
