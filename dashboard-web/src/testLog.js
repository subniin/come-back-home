/**
 * 실물 테스트 로그: 한 번의 테스트를 JSONL 파일 하나로 만든다(순수 함수 + 브라우저 보관).
 * 기존 재생(readRecording)이 그대로 읽는다: 줄은 {t, line, source}, 머리말과 사건에는 t·line을 쓰지 않는다(쓰면 파일 전체가 거절된다).
 */
import { parseCal } from './calibration.js';
import { encodeJsonl } from './replay.js';
import { parseStep } from './lineProtocol.js';

export const FORMAT = 'cbh-testlog/1';
/** 배포할 때 손으로 올리는 값. 커밋 번호는 빌드 도구가 없어 알 수 없다 */
export const DASHBOARD_VERSION = '2026-12-23';

const YN = ['예', '아니요'];
/** keep: 다음 테스트에도 남긴다. post: 끝나야 아는 값(새 테스트마다 빈칸). fold: 접어 둔다 */
export const FIELDS = [
  { key: 'kind', label: '경로 종류', options: ['직선', '꺾은선', '복귀', '기타'], required: '기타', keep: true },
  { key: 'course', label: '코스 번호', placeholder: '예: S10, L1', keep: true },
  { key: 'distanceM', label: '줄자로 잰 거리(m)', number: true, min: 0, keep: true },
  { key: 'walker', label: '걸은 사람 별칭', placeholder: '예: A', keep: true, fold: true },
  { key: 'eyes', label: '눈', options: ['눈 뜸', '안대'], keep: true, fold: true },
  { key: 'purpose', label: '용도', options: ['보정용', '검증용'], keep: true, fold: true },
  { key: 'appRestarted', label: '센싱 앱을 다시 켰나요', options: YN, fold: true },
  { key: 'phoneRemounted', label: '폰을 다시 달았나요', options: YN, fold: true },
  { key: 'actualSteps', label: '직접 센 걸음 수', number: true, min: 0, post: true },
  { key: 'alongM', label: '앞뒤 어긋남(m)', note: '지나치면 +, 못 미치면 −', number: true, post: true },
  { key: 'acrossM', label: '좌우 어긋남(m)', note: '오른쪽이면 +, 왼쪽이면 −', number: true, post: true },
  { key: 'result', label: '결과', options: ['성공', '실패'], post: true },
  { key: 'memo', label: '메모', post: true, long: true },
];

/** 입력칸 글자를 저장할 값으로. 비었거나 말이 안 되는 값은 0이 아니라 null이다. */
export function cleanInfo(raw = {}) {
  const out = {};
  for (const f of FIELDS) {
    const s = String(raw[f.key] ?? '').trim();
    let v = s === '' ? null : s;
    if (v != null && f.number) {
      v = Number(s);
      if (!Number.isFinite(v) || (f.min != null && v < f.min)) v = null;
    }
    if (v != null && f.options && !f.options.includes(v)) v = null;
    out[f.key] = v ?? f.required ?? null;
  }
  return out;
}

const p2 = (n) => String(n).padStart(2, '0');
export function dayKey(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}`;
}

/** 예: 20261223-1530_직선_03.jsonl. 값을 고쳐 다시 저장하면 _v2, 시뮬레이션은 _SIM이 붙는다. */
export function fileName(run) {
  const d = new Date(run.startedAt);
  return `${dayKey(run.startedAt)}-${p2(d.getHours())}${p2(d.getMinutes())}_${run.info.kind}_${p2(run.no)}${run.tag ? `-${run.tag}` : ''}`
    + `${run.source === 'sim' ? '_SIM' : ''}${run.rev > 1 ? `_v${run.rev}` : ''}.jsonl`;
}

const ms1 = (v) => Math.round(v * 10) / 10;
export const lineEntry = (source, at, wall, line) => ({ t: ms1(at), wall, line, source });
export const eventEntry = (source, at, wall, ev, data = {}) => ({ source, ev, at: ms1(at), wall, ...data });

/** 취소하지 않은 지점만 순서대로 */
export function livePoints(entries) {
  const pts = [];
  for (const e of entries) {
    if (e.ev === 'point') pts.push({ n: e.n, at: e.at, wall: e.wall });
    else if (e.ev === 'point_undo') pts.pop();
  }
  return pts;
}

/** 파일 전체 글자. 첫 줄이 머리말(테스트 정보), 그다음은 일어난 순서 그대로 */
export function toFileText(run, entries) {
  const counts = { lines: 0, steps: 0, commands: 0, drops: 0 };
  let calibration = null;
  for (const e of entries) {
    if (e.line != null) {
      counts.lines++;
      if (parseStep(e.line)) counts.steps++;
      if (!calibration) {
        const c = parseCal(e.line);
        if (c && 'steplen' in c && 'headoff' in c) calibration = { steplen: c.steplen, headoff: c.headoff, at: e.t };
      }
    } else if (e.ev === 'cmd') counts.commands++;
    else if (e.ev === 'link' && e.state === '끊김') counts.drops++;
  }
  const header = {
    source: run.source,
    format: FORMAT,
    id: run.id,
    rev: run.rev,
    number: run.no,
    startedAt: new Date(run.startedAt).toISOString(),
    startedWall: run.startedAt,
    durationMs: run.durationMs,
    interrupted: !!run.interrupted,
    storageError: !!run.storageError,
    missing: run.missing || { possible: false, lines: 0 }, // 빠진 원문 줄. 수를 알 수 없으면 null
    info: run.info,
    start: run.start,
    calibration, // 벨트가 CAL에 답한 값. 답이 없으면 null
    points: livePoints(entries),
    counts,
    dashboard: { version: DASHBOARD_VERSION },
    firmware: { version: null },
    unavailable: {
      firmwareVersion: '벨트가 버전을 보내지 않음',
      snap: 'SNAP 상태는 조회 명령이 없음(보정 테스트의 TESTSUM 줄에만 있음)',
      rawImu: '벨트가 IMU 원값을 되돌려 보내지 않음. 센싱 폰 logs 폴더의 sensors.csv 사용',
    },
    units: { t: '시작부터 ms(단조 시계)', at: '시작부터 ms(단조 시계)', wall: 'Unix epoch ms(기기 시계)', alongM: '지나치면 +', acrossM: '걷던 방향의 오른쪽이면 +' },
  };
  return encodeJsonl([header, ...entries]);
}

/**
 * 쓰기 대기열. 넣은 순서대로 묶어 쓰고, 실패한 묶음은 성공할 때까지 그대로 다시 쓴다(op는 두 번 해도 결과가 같아야 한다).
 * push()의 약속은 그때까지 넣은 것이 모두 써지면 풀리고, 실패로 끝나지 않는다. 연달아 세 번 실패하면 onTrouble로 알린다.
 */
export function createWriteQueue(write, onTrouble = () => {}, delays = [100, 300, 1000, 3000]) {
  const queue = [];
  let writing = null;
  let wake = null;
  async function drain() {
    let fails = 0;
    while (queue.length) {
      const batch = queue.slice();
      try {
        await write(batch);
        queue.splice(0, batch.length);
        fails = 0;
      } catch (err) {
        fails++;
        if (fails === 3) onTrouble(err);
        await new Promise((r) => {
          wake = r;
          setTimeout(r, delays[Math.min(fails, delays.length) - 1]);
        });
      }
    }
    writing = null;
  }
  return {
    push(op) {
      queue.push(op);
      return (writing ??= drain());
    },
    /** 다시 쓰기를 기다리는 중이면 바로 쓴다 */
    flush() {
      wake?.();
    },
  };
}

/** 같은 날 같은 출처의 다른 기록보다 큰 차수 */
export function claimNumber(run, others) {
  const same = others.filter((o) => o.id !== run.id && o.source === run.source && dayKey(o.startedAt) === dayKey(run.startedAt));
  return Math.max(run.no, ...same.map((o) => o.no + 1));
}

/** IndexedDB 보관. 줄은 받는 즉시 쓰고, 쓰는 동안 온 줄은 묶어서 이어 쓴다(localStorage는 5MB 제한이 있고 매번 통째로 다시 써야 한다). */
export function createLogStore(onTrouble) {
  let opening = null;
  function open() {
    opening ??= new Promise((ok, no) => {
      const r = indexedDB.open('cbh.testlog', 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore('runs', { keyPath: 'id' });
        r.result.createObjectStore('entries', { keyPath: ['run', 'seq'] });
      };
      r.onsuccess = () => {
        r.result.onclose = () => { opening = null; };
        ok(r.result);
      };
      r.onerror = () => no(r.error);
    });
    opening.catch(() => { opening = null; }); // 다음에 다시 연다
    return opening;
  }
  const range = (id) => IDBKeyRange.bound([id], [id, []]);
  async function tx(mode, fn) {
    const db = await open();
    return new Promise((ok, no) => {
      const t = db.transaction(['runs', 'entries'], mode);
      let req;
      t.oncomplete = () => ok(req && req.result);
      t.onerror = t.onabort = () => no(t.error || new Error('보관 실패'));
      try {
        req = fn(t.objectStore('runs'), t.objectStore('entries'));
      } catch (err) {
        no(err);
        t.abort(); // 묶음의 앞부분만 남지 않게
      }
    });
  }
  const { push, flush } = createWriteQueue((batch) => tx('readwrite', (runs, entries) => { for (const op of batch) op(runs, entries); }), onTrouble);
  return {
    flush,
    /** 새 기록을 올리면서 차수를 정한다. 한 트랜잭션이라 탭 여러 개가 동시에 시작해도 겹치지 않는다. 이미 파일로 저장했으면 번호를 바꾸지 않는다 */
    addRun: (run) => push((runs) => {
      const all = runs.getAll();
      all.onsuccess = () => {
        if (run.removed) return;
        if (!run.rev) run.no = claimNumber(run, all.result);
        run.claimed = true;
        try {
          runs.put(run);
        } catch {
          runs.transaction.abort();
        }
      };
    }),
    putRun: (run) => push((runs) => { if (run.claimed && !run.removed) runs.put(run); }),
    putEntry: (id, seq, e) => push((_r, entries) => entries.put({ run: id, seq, e })),
    remove: (id) => push((runs, entries) => { runs.delete(id); entries.delete(range(id)); }),
    listRuns: () => tx('readonly', (runs) => runs.getAll()),
    getRun: (id) => tx('readonly', (runs) => runs.get(id)),
    entries: async (id) => (await tx('readonly', (_r, entries) => entries.getAll(range(id)))).map((x) => x.e),
  };
}
