import { cleanInfo, createLogStore, dayKey, eventEntry, FIELDS, fileName, lineEntry, toFileText } from './testLog.js';
import { parseStep } from './lineProtocol.js';

const LAST_KEY = 'cbh.testlog.last';
const NO_KEY = 'cbh.testlog.no';
const MARK_KEY = 'cbh.testlog.unstored';

const readJson = (key) => {
  try {
    return JSON.parse(localStorage.getItem(key) || '{}') || {};
  } catch {
    return {};
  }
};
const writeJson = (key, v) => {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch { /* 기억하지 못해도 기록은 계속한다 */ }
};

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const button = (text, onclick) => {
  const b = el('button', 'btn small', text);
  b.type = 'button';
  b.onclick = onclick;
  return b;
};
const clock = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

export function download(text, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/jsonl' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

/** 입력칸 묶음. read()는 지금 값, set()은 채우기 */
function buildForm(fields, onInput) {
  const root = el('div', 'tlog-form');
  const inputs = {};
  const read = () => Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value]));
  for (const f of fields) {
    const label = el('label', f.long ? 'long' : '');
    label.append(el('span', '', f.label));
    const i = el(f.options ? 'select' : 'input');
    if (f.options) {
      if (!f.required) i.append(new Option('-', ''));
      for (const o of f.options) i.append(new Option(o, o));
    } else {
      // 음수를 넣는 칸은 inputmode를 정하지 않는다. decimal 자판에는 − 가 없는 휴대폰이 있다
      i.type = f.number ? 'number' : 'text';
      if (f.number) i.step = 'any';
      if (f.min != null) {
        i.min = f.min;
        i.inputMode = 'decimal';
      }
      i.placeholder = f.placeholder || '';
      i.autocomplete = 'off';
    }
    i.name = f.key;
    i.oninput = () => onInput(read());
    inputs[f.key] = i;
    label.append(i);
    if (f.note) label.append(el('small', '', f.note));
    root.append(label);
  }
  return {
    root,
    read,
    set(info) {
      for (const [k, i] of Object.entries(inputs)) i.value = info[k] ?? '';
    },
  };
}

const PRE = FIELDS.filter((f) => !f.post);
const fold = (title, form) => {
  const d = el('details', 'tlog-fold');
  d.append(el('summary', '', title), form.root);
  return d;
};

/**
 * 테스트 로그 버튼과 기록 목록. 벨트에는 CAL·STATUS(조회)만 보낸다.
 * mode(): 지금 화면 모드, startState(): 시작 때 화면이 아는 상태, send(cmd): 명령 전송
 */
export function createLogPanel({ $, mode, startState, send, warn, onLogsChange = () => {} }) {
  const store = createLogStore(onTrouble);
  let cur = null; // 기록 중: { run, entries, t0, points, release, auto }
  const held = new Map(); // 끝났지만 아직 다 보관하지 못한 기록의 줄. 보관이 늦거나 실패해도 다시 저장할 수 있게
  const pending = new Map(); // 보관을 기다리는 기록 → 그 약속
  const rows = new Map(); // 기록 id → 목록 줄 다시 그리기
  let wake = null;
  let unsaved = 0;

  // ---- 테스트 정보(다음 테스트, 기록 중이면 지금 테스트) ----
  const onPre = () => {
    const info = preInfo();
    writeJson(LAST_KEY, Object.fromEntries(PRE.filter((f) => f.keep).map((f) => [f.key, info[f.key]])));
    if (cur) {
      cur.run.info = info;
      put(cur.run);
    }
  };
  const mainForm = buildForm(PRE.filter((f) => !f.fold), onPre);
  const moreForm = buildForm(PRE.filter((f) => f.fold), onPre);
  const preInfo = () => cleanInfo({ ...mainForm.read(), ...moreForm.read() });
  function fillPre() {
    const info = cleanInfo(readJson(LAST_KEY));
    mainForm.set(info);
    moreForm.set(info);
  }

  /** 다 보관하지 못한 기록을 따로 적어 둔다(바로 써지는 localStorage). closed: 화면이 닫히는 순간의 값이라 받은 줄 수가 정확하다 */
  function mark(run, closed = false) {
    if (!run.removed) writeJson(MARK_KEY, { ...readJson(MARK_KEY), [run.id]: { ...run, closed } });
  }
  function unmark(id) {
    const { [id]: gone, ...rest } = readJson(MARK_KEY);
    if (gone) writeJson(MARK_KEY, rest);
  }

  /** 보관이 끝나면 풀리는 약속을 지켜본다. 보관 실패는 기록을 멈추지 않고, 메모리의 줄로 파일은 온전히 저장된다 */
  function keep(promise, run) {
    if (pending.get(run) === promise) return;
    pending.set(run, promise);
    promise.then(() => {
      if (pending.get(run) !== promise) return;
      pending.delete(run);
      if (run !== cur?.run) held.delete(run.id);
      if (run.storageError || run.marked) unmark(run.id);
      run.storageError = run.marked = false;
      rows.get(run.id)?.();
    });
  }
  function put(run) {
    keep(store.putRun(run), run);
    if (run.storageError) mark(run);
  }
  function onTrouble(err) {
    for (const run of pending.keys()) {
      run.storageError = true;
      mark(run);
      rows.get(run.id)?.();
    }
    warn(`브라우저에 보관하지 못했어요. 계속 다시 시도해요. 화면을 닫지 말고 로그를 멈춰 파일로 저장하세요 (${err.message || err})`);
  }

  function add(entry) {
    cur.entries.push(entry);
    keep(store.putEntry(cur.run.id, cur.entries.length, entry), cur.run);
  }
  function event(ev, data) {
    if (cur) add(eventEntry(cur.run.source, performance.now() - cur.t0, Date.now(), ev, data));
  }

  function nextNo(source, wall) {
    const all = readJson(NO_KEY);
    const key = `${dayKey(wall)}${source === 'sim' ? '-sim' : ''}`;
    const n = (all[key] || 0) + 1;
    writeJson(NO_KEY, { ...all, [key]: n });
    return n;
  }

  async function lockScreen() {
    try {
      wake = await navigator.wakeLock.request('screen');
      if (!cur) wake.release();
    } catch { /* 지원하지 않는 브라우저 */ }
  }

  function start(auto = false) {
    if (cur) return;
    const source = mode();
    if (source !== 'live' && source !== 'sim') {
      warn('녹화 재생 중에는 로그를 기록할 수 없어요. 재생을 끝내고 누르세요');
      return;
    }
    const wall = Date.now();
    const run = {
      id: `${wall}-${Math.random().toString(36).slice(2, 8)}`,
      source, startedAt: wall, durationMs: null, no: nextNo(source, wall), rev: 0, info: preInfo(), start: startState(), lines: 0, steps: 0,
    };
    cur = { run, entries: [], t0: performance.now(), points: 0, release: null, auto: auto ? 'waiting' : null };
    const mine = cur;
    // 이 탭이 살아 있는 동안 잠금을 쥔다. 다른 탭은 잠금이 풀린 뒤에만 이 기록을 '중단된 기록'으로 본다
    navigator.locks?.request(`cbh-log-${run.id}`, () => new Promise((r) => { mine.release = r; if (mine.stored) r(); }));
    keep(store.addRun(run), run);
    navigator.storage?.persist?.().catch(() => {});
    lockScreen();
    $('logSaved').replaceChildren();
    send('CAL');
    if (source === 'live') send('STATUS'); // 시뮬레이터에는 STATUS가 없다
  }

  function finish() {
    const done = cur;
    cur = null;
    wake?.release();
    wake = null;
    fillPre(); // 센싱 앱·폰 다시 달기 칸은 다음 테스트를 위해 비운다
    return done;
  }

  /** 잠금은 보관이 끝난 뒤에 푼다. 먼저 풀면 다른 탭이 아직 덜 써진 기록을 중단된 기록으로 덮어쓴다 */
  function unlockWhenStored(done, promise) {
    promise.then(() => {
      done.stored = true;
      done.release?.();
    });
  }

  function stop() {
    if (!cur) return;
    cur.run.durationMs = Math.round(performance.now() - cur.t0);
    const done = finish();
    const { run, entries } = done;
    if (!run.claimed) run.tag = run.id.slice(-4); // 차수를 확정하기 전에 멈췄다. 이름이 겹치지 않게 한다
    held.set(run.id, entries);
    save(run, entries);
    unlockWhenStored(done, pending.get(run));
    const row = addRow(run);
    row.querySelector('details').open = true;
    row.querySelector('details').before(el('p', 'muted', '센싱 폰의 Android/data/com.comebackhome.sensor/files/logs 폴더에서 이 시각의 sensors.csv와 events.csv도 복사하세요.'));
    showSaved(run);
    onLogsChange();
  }

  function save(run, entries) {
    if (run.dirty || !run.rev) run.rev++;
    run.dirty = false;
    download(toFileText(run, entries), fileName(run));
    put(run);
  }

  function showSaved(run) {
    const a = el('a', '', '결과 채우기');
    a.href = '#testlog';
    const p = el('p', '', `저장: ${fileName(run)} `);
    p.append(a);
    $('logSaved').replaceChildren(p);
  }

  function discard(run) {
    run.removed = true;
    unmark(run.id);
    held.delete(run.id);
    rows.delete(run.id);
    keep(store.remove(run.id), run);
  }

  // ---- 기록 목록 ----
  function updateEmpty() {
    $('logEmpty').hidden = $('logList').children.length > 0;
  }

  function addRow(run) {
    const li = el('li');
    const title = el('p', 'tlog-name');
    const facts = el('p', 'muted');
    const saveBtn = button('', async () => {
      try {
        const entries = held.get(run.id) || await store.entries(run.id);
        const kept = entries.filter((e) => e.line != null).length;
        if (kept < run.lines) {
          run.missing = { possible: true, lines: run.lines - kept }; // 파일 머리말에도 남는다
          warn(`브라우저에 ${run.lines}줄 중 ${kept}줄만 남아 있어요. 멈출 때 받은 파일을 지우지 마세요`);
        }
        if (!run.rev) unsaved--;
        save(run, entries);
        update();
      } catch (err) {
        warn(`기록을 읽지 못했어요: ${err.message || err}`);
      }
    });
    function update() {
      title.textContent = fileName(run);
      const i = run.info;
      facts.textContent = [
        run.interrupted ? '화면이 닫혀 중단된 기록' : null, clock(run.durationMs), `${run.lines}줄`, `걸음 ${run.steps}`,
        i.distanceM != null ? `${i.distanceM} m` : null, i.result,
        run.lines ? null : '받은 줄이 없어 재생으로는 열 수 없어요',
      ].filter(Boolean).join(' · ');
      const m = run.missing;
      state.textContent = [
        !run.rev ? '아직 파일로 저장하지 않았어요.' : run.dirty ? '고친 값이 아직 파일에 없어요.' : '',
        run.storageError ? '브라우저에 보관하지 못했어요. 받은 파일을 지우지 마세요.' : '',
        !m?.possible ? '' : m.lines == null ? '마지막 순간의 줄이 빠졌을 수 있어요.'
          : `브라우저 보관본에서 마지막 ${m.lines}줄이 빠졌어요.${run.interrupted ? '' : ' 멈출 때 받은 파일을 쓰세요.'}`,
      ].filter(Boolean).join(' ');
      saveBtn.textContent = !run.rev ? '파일로 저장' : run.dirty ? '채운 값으로 다시 저장' : '다시 내려받기';
      saveBtn.classList.toggle('primary', !run.rev || !!run.dirty);
    }
    const state = el('p', 'tlog-state');
    const edit = () => {
      run.info = cleanInfo({ ...post.read(), ...pre.read() });
      run.dirty = true;
      put(run);
      update();
      onLogsChange();
    };
    const post = buildForm(FIELDS.filter((f) => f.post), edit);
    const pre = buildForm(PRE, edit);
    post.set(run.info);
    pre.set(run.info);
    const info = el('details');
    info.append(
      el('summary', '', '결과 채우기 · 고치기'),
      el('p', 'muted', '어긋남은 목표 지점에서 잰 거리예요. 직선은 끝 표시, 복귀는 출발점이 목표이고, 앞뒤·좌우는 걷던 방향 기준이에요.'),
      post.root, fold('경로·사람 정보 고치기', pre),
    );
    const row = el('div', 'row');
    const del = button('삭제', () => row.replaceChildren(
      el('span', '', '이 기록을 지울까요?'),
      button('지우기', () => {
        discard(run);
        if (!run.rev) unsaved--;
        li.remove();
        updateEmpty();
        onLogsChange();
      }),
      button('그대로 두기', () => row.replaceChildren(saveBtn, del)),
    ));
    row.append(saveBtn, del);
    li.append(title, facts, state, info, row);
    update();
    rows.set(run.id, update);
    $('logList').prepend(li);
    updateEmpty();
    return li;
  }

  /** 끝맺지 못한 기록(새로고침, 탭 종료)은 남은 줄로 끝을 맺어 목록에 올린다 */
  async function recover(id) {
    const kept = await store.getRun(id).catch(() => null);
    const note = readJson(MARK_KEY)[id]; // 다 보관하지 못하고 닫힌 기록의 마지막 상태
    const run = note && kept?.durationMs == null ? note : kept;
    if (!run) return;
    run.claimed = true;
    run.storageError = false;
    run.marked = !!note;
    const entries = run.durationMs == null || note ? await store.entries(id).catch(() => []) : null;
    const lines = entries?.filter((e) => e.line != null).length;
    if (run.durationMs == null) {
      const tail = entries[entries.length - 1];
      run.durationMs = Math.round(tail ? tail.t ?? tail.at : 0);
      const lost = note?.closed && note.lines >= lines ? note.lines - lines : null;
      run.missing = { possible: lost !== 0, lines: lost };
      run.lines = lines;
      run.steps = entries.filter((e) => parseStep(e.line)).length;
      run.interrupted = true;
    } else if (entries && lines < run.lines) run.missing = { possible: true, lines: run.lines - lines };
    if (entries) put(run);
    if (!run.rev) unsaved++;
    addRow(run);
  }

  async function init() {
    const box = $('logForm');
    box.append(mainForm.root, fold('더 적기 (별칭, 눈, 용도, 센싱 폰)', moreForm));
    fillPre();
    $('btnLog').onclick = () => (cur ? stop() : start());
    $('btnPoint').onclick = () => event('point', { n: ++cur.points });
    $('btnPointUndo').onclick = () => event('point_undo', { n: cur.points-- });
    document.addEventListener('visibilitychange', () => {
      event('page', { state: document.visibilityState });
      store.flush();
      if (cur && document.visibilityState === 'visible') lockScreen();
    });
    addEventListener('beforeunload', (e) => {
      if (cur) e.preventDefault(); // 기록 중 닫기는 브라우저가 한 번 묻는다
    });
    addEventListener('pagehide', () => {
      for (const run of new Set([...pending.keys(), ...(cur ? [cur.run] : [])])) mark(run, true);
    });
    const notes = readJson(MARK_KEY);
    const found = { ...notes };
    try {
      for (const run of await store.listRuns()) found[run.id] = run;
    } catch (err) {
      warn(`보관한 로그를 읽지 못했어요. 멈출 때 받은 파일을 꼭 챙기세요 (${err.message || err})`);
    }
    for (const run of Object.values(found).sort((a, b) => a.startedAt - b.startedAt)) {
      if (run.id === cur?.run.id) continue;
      if ((run.durationMs != null && !notes[run.id]) || !navigator.locks) await recover(run.id);
      else navigator.locks.request(`cbh-log-${run.id}`, () => recover(run.id));
    }
    updateEmpty();
  }

  const setText = (id, text) => {
    if ($(id).textContent !== text) $(id).textContent = text;
  };

  return {
    init,
    /** 저장된 테스트 로그 전체를 { run, entries } 배열로 돌려준다(자동 보정 분석용). */
    async listCalibrationData() {
      let runs = [];
      try {
        runs = await store.listRuns();
      } catch {
        return [];
      }
      const out = [];
      for (const run of runs) {
        if (run.removed || run.durationMs == null) continue;
        try {
          const entries = held.get(run.id) || await store.entries(run.id);
          out.push({ run, entries });
        } catch { /* 읽지 못한 기록은 건너뛴다 */ }
      }
      return out;
    },
    get recording() {
      return !!cur;
    },
    line(line, at) {
      if (!cur) return;
      add(lineEntry(cur.run.source, at - cur.t0, Date.now(), line));
      cur.run.lines++;
      if (parseStep(line)) cur.run.steps++;
      if (!cur.auto) return;
      // 보정 테스트가 켠 로그: 벨트가 끝을 알리면(TESTSUM 뒤) 저장한다. 중단(ABORTED)이면 계속 기록한다
      if (line.startsWith('TESTLOG,BEGIN,')) cur.auto = 'running';
      else if (cur.auto === 'running' && line.startsWith('TESTLOG,END,') && !line.endsWith(',ABORTED')) {
        const mine = cur;
        cur.auto = 'ending';
        setTimeout(() => { if (cur === mine) stop(); }, 500); // 바로 뒤따르는 PHASE,IDLE까지 담는다
      } else if (cur.auto === 'waiting' && /^ERR,(BUSY,TEST,|unknown command: TEST)/.test(line)) {
        const done = finish(); // 벨트가 테스트를 거절했다. 이유는 보정 패널이 알린다
        discard(done.run);
        unlockWhenStored(done, pending.get(done.run));
      }
    },
    link: (state) => event('link', { state }),
    sent: (cmd) => event('cmd', { cmd }),
    sendError: (err) => event('cmd_error', { error: String(err.message || err) }),
    /** 보정 테스트 시작 단추: 로그가 꺼져 있으면 함께 켠다. 앞 테스트가 켠 로그는 저장하고 새로 연다 */
    testBegin() {
      if (cur?.auto) stop();
      start(true);
    },
    /** 화면 모드가 바뀌기 전에 부른다. 한 파일에 출처가 섞이면 재생할 수 없다 */
    leave() {
      stop();
    },
    render(now, connected) {
      const on = !!cur;
      $('rec').classList.toggle('on', on);
      $('rec').classList.toggle('note', on || unsaved > 0);
      setText('btnLog', on ? '로그 기록 멈춤' : '로그 기록 시작');
      $('btnPoint').hidden = !on;
      $('btnPointUndo').hidden = !(on && cur.points);
      if (on) {
        setText('btnPoint', `지점 통과 ${cur.points + 1}`);
        setText('btnPointUndo', `${cur.points} 취소`);
      }
      setText('logStatus', on
        ? `${clock(now - cur.t0)} · 받은 줄 ${cur.run.lines} · 걸음 ${cur.run.steps}${connected ? '' : ' · 벨트 연결 안 됨'}${cur.run.storageError ? ' · 보관 안 됨, 화면을 닫지 마세요' : ''}`
        : unsaved > 0 ? `저장하지 않은 기록 ${unsaved}개가 있어요. 아래 목록에서 저장하세요` : '누르면 바로 기록하고, 멈추면 파일로 저장해요');
    },
  };
}
