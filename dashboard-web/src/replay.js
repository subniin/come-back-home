/** 원본 줄 JSONL 녹화/재생, */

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

/** 저장할 JSONL. 재생 중에는 recorder가 비어 있으므로 재생 중인 기록을 저장한다. 없으면 null. */
export function saveText(recorder, replayRecords, replaySource) {
  if (recorder.records.length) return recorder.toJsonl();
  if (replayRecords.length && (replaySource === 'live' || replaySource === 'sim')) {
    return encodeJsonl([{ source: replaySource }, ...replayRecords]);
  }
  return null;
}
