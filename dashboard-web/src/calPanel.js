import { analyzeTest, combineTests, createTestCollector, parseCal, recommendCommands, summarizeLogRuns } from './calibration.js';

const KEY = 'cbh.calibration.history.v1';
const MAX_HISTORY = 30;
const MAX_LINES = 400;
// BLE 쓰기 한 번이 20바이트이고 펌웨어는 나뉜 쓰기를 잇지 않는다: 'TEST BEGIN ' 11 + 이름 + 개행 1 ≤ 20
const ID_RE = /^[A-Za-z0-9_-]{1,8}$/;
const BUSY_RE = /^ERR,BUSY,([A-Z]+),([A-Z_]+)/;
const CAL_ERR_RE = /^ERR,(STEPLEN|HEADOFF|SLOWSTEP|CAL)\b/;

function loadHistory() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function saveHistory(list) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}

const num = (el) => (el.value.trim() === '' ? null : Number(el.value));
const f = (v, d, unit = '') => (v == null || !Number.isFinite(v) ? '-' : `${v.toFixed(d)}${unit}`);

/** 보정 패널. 이미 받은 줄(ingest)과 명령 전송(send)만 쓰고 BLE 연결부는 건드리지 않는다. */
export function createCalPanel({ $, send, warn, onTestBegin, loadLogRuns = async () => [] }) {
  const collector = createTestCollector();
  let history = loadHistory();
  let cur = null; // { id, lines, saved }
  let cal = null; // 펌웨어가 알려 준 { steplen, headoff }
  let preview = null;
  let logPreview = []; // 테스트 로그 누적 분석 권장 명령
  let logSummary = null;
  let canSend = false;

  function inputs() {
    return {
      trueDistanceM: num($('calTrueDist')),
      trueEndX: num($('calTrueX')),
      trueEndY: num($('calTrueY')),
      trueHeading: num($('calTrueHead')),
      pathShape: $('calShape').value,
    };
  }

  function analyzeCur() {
    return cur ? analyzeTest({ lines: cur.lines, ...inputs() }) : null;
  }

  function setList(el, items) {
    el.replaceChildren(...items);
  }

  function render() {
    const r = analyzeCur();
    const rows = r && r.id != null ? [
      ['테스트', r.id],
      ['걸음(STEP 줄)', `${r.steps}개`],
      ['적용 중 값', r.applied ? `보폭 ${f(r.applied.steplen, 3, ' m')} · 헤딩 ${f(r.applied.headoff, 1, '°')}` : '-'],
      ['측정 거리 / 실제', `${f(r.measuredDist, 2, ' m')} / ${f(r.trueDistance, 2, ' m')}`],
      ['거리 오차', f(r.distErrPct, 1, ' %')],
      ['종점 오차', f(r.endErrM, 2, ' m')],
      ['헤딩 평균 · 표준편차', `${f(r.headingMean, 1, '°')} · ${f(r.headingStd, 1, '°')}`],
      ['헤딩 오프셋 오차', f(r.headingOffsetErr, 1, '°')],
      ['걸음 간격 이상치', r.gapIntervals ? `${r.gapOutliers} / ${r.gapIntervals}` : '-'],
      ['이 테스트의 권장', `${r.steplenNew != null ? `STEPLEN ${r.steplenNew.toFixed(3)}` : 'STEPLEN 계산 불가'} · ${r.headoffNew != null ? `HEADOFF ${r.headoffNew.toFixed(1)}` : 'HEADOFF 계산 불가'}`],
    ] : [];
    setList($('calResult'), rows.flatMap(([k, v]) => {
      const dt = document.createElement('dt');
      const dd = document.createElement('dd');
      dt.textContent = k;
      dd.textContent = v;
      return [dt, dd];
    }));
    setList($('calNotes'), (r ? r.notes : []).map((n) => {
      const li = document.createElement('li');
      li.textContent = n;
      return li;
    }));
    $('btnCalSave').disabled = !(r && r.id != null && !cur.saved);

    // 권장값: 체크한 이력 + 아직 저장하지 않은 지금 테스트
    const used = history.filter((h) => h.use).map((h) => h.result);
    if (r && r.id != null && !cur.saved) used.push(r);
    const combined = combineTests(used);
    const cmds = recommendCommands(combined);
    preview = cmds;
    const rec = $('calRec');
    rec.classList.toggle('ready', cmds.length > 0);
    rec.textContent = cmds.length
      ? `${cmds.join('  ·  ')}  (보폭 n=${combined.steplenN}${combined.steplenStd != null ? `, 표준편차 ${combined.steplenStd.toFixed(3)}` : ''}${combined.slowN ? `; 느린 걸음 n=${combined.slowN}` : ''}; 헤딩 n=${combined.headoffN}${combined.headoffStd != null ? `, 표준편차 ${combined.headoffStd.toFixed(1)}°` : ''})${combined.excluded ? ` · ${combined.notes[0]}` : ''}`
      : `계산된 권장값이 없습니다. ${used.length ? combined.notes.join(' / ') : '테스트를 끝내고 실제 값을 입력하세요.'}`;
    $('calCur').textContent = cal
      ? `현재 펌웨어 값: 보폭 ${f(cal.steplen, 3, ' m')} · 헤딩 오프셋 ${f(cal.headoff, 1, '°')} · 느린 걸음 축소 ${f(cal.slow, 2)}`
      : '현재 펌웨어 값: 모름 (현재 값 읽기를 누르세요)';

    setList($('calHistory'), history.map((h, i) => {
      const li = document.createElement('li');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = !!h.use;
      box.setAttribute('aria-label', `${h.id} 합산에 포함`);
      box.onchange = () => {
        h.use = box.checked;
        saveHistory(history);
        render();
      };
      const t = document.createElement('span');
      const hr = h.result;
      t.textContent = `${h.id} · ${h.savedAt.slice(5, 16).replace('T', ' ')} · 거리오차 ${f(hr.distErrPct, 1, '%')} · 종점 ${f(hr.endErrM, 2, 'm')} · 보폭 ${f(hr.steplenNew, 3)} · 헤딩 ${f(hr.headoffNew, 1, '°')}`;
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'btn small';
      del.textContent = '삭제';
      del.onclick = () => {
        history.splice(i, 1);
        saveHistory(history);
        render();
      };
      li.append(box, t, del);
      return li;
    }));
    $('calJson').value = JSON.stringify(history, null, 2);
  }

  function setState(text) {
    $('calTestState').textContent = text;
  }

  function renderLogSummary() {
    const rec = $('calLogRec');
    const detail = $('calLogDetail');
    const list = $('calLogList');
    const applyBtn = $('btnCalApplyLogs');
    if (!rec || !list || !applyBtn) return;
    if (!logSummary || !logSummary.total) {
      rec.classList.remove('ready');
      rec.textContent = '저장된 테스트 로그가 없습니다. 실제 테스트를 기록하고 줄자 거리를 입력하면 자동으로 보폭 권장값을 계산합니다.';
      if (detail) detail.hidden = true;
      applyBtn.disabled = true;
      return;
    }
    const { used, excluded, combined, commands, meanDistErrPct } = logSummary;
    rec.classList.toggle('ready', commands.length > 0);
    rec.textContent = commands.length
      ? `${commands.join('  ·  ')}  (포함 ${used.length}건 · 제외 ${excluded.length}건${combined.steplenStd != null ? ` · 보폭 표준편차 ${combined.steplenStd.toFixed(3)}` : ''}${meanDistErrPct != null ? ` · 평균 거리 오차 ${meanDistErrPct >= 0 ? '+' : ''}${meanDistErrPct.toFixed(1)}%` : ''})`
      : `권장값을 계산할 수 있는 실제(LIVE) 보정 로그가 없습니다. (전체 ${logSummary.total}건 중 제외 ${excluded.length}건)`;
    const items = [
      ...used.map((u) => {
        const li = document.createElement('li');
        li.textContent = `[포함] ${u.course || u.kind || '기록'} · ${u.result.steps}걸음 · 실제 ${f(u.result.trueDistance, 2, 'm')} · 오차 ${f(u.result.distErrPct, 1, '%')} · 권장 보폭 ${f(u.result.steplenNew, 3, 'm')}`;
        return li;
      }),
      ...excluded.map((e) => {
        const li = document.createElement('li');
        li.textContent = `[제외] ${e.course || e.kind || '기록'} — ${e.reason}`;
        return li;
      }),
    ];
    setList(list, items);
    if (detail) detail.hidden = items.length === 0;
    applyBtn.disabled = !canSend || !commands.length;
  }

  async function refreshFromLogs() {
    const records = await loadLogRuns();
    logSummary = summarizeLogRuns(records);
    logPreview = logSummary.commands;
    renderLogSummary();
  }

  return {
    /** 받은 줄 하나. 시작·끝 이벤트와 CAL 값을 챙긴다. */
    ingest(line) {
      // 펌웨어가 거절한 보정·테스트 명령은 조용히 넘기지 않는다
      const busy = BUSY_RE.exec(String(line ?? ''));
      if (busy) {
        const where = { RETURNING: '복귀 안내 중', RECORDING: '경로 기록 중', TEST: '테스트 중', ARRIVED: '도착 상태', NO_ROUTE: '경로 없음 상태' }[busy[2]] || busy[2];
        const what = { TEST: '테스트를 시작하지', RETURN: '복귀를 시작하지' }[busy[1]] || '보정값을 바꾸지';
        // 보정값은 IDLE에서만 바뀐다. IDLE은 테스트 종료(TEST END) 뒤에 된다
        const how = busy[1] === 'TEST'
          ? '미션을 끝낸 뒤(도착·경로 없음) 다시 시작하세요'
          : busy[2] === 'TEST' ? '테스트를 종료한 뒤 적용하세요'
            : busy[2] === 'ARRIVED' || busy[2] === 'NO_ROUTE'
              ? '테스트를 시작·종료해 대기(IDLE) 상태로 만든 뒤 적용하세요'
              : '먼저 미션을 끝내고(도착·경로 없음) 테스트를 시작·종료해 대기(IDLE) 상태로 만든 뒤 적용하세요';
        const msg = `벨트가 지금 ${where}입니다. ${what} 않았어요. ${how}`;
        setState(msg);
        warn(msg);
        return;
      }
      if (CAL_ERR_RE.test(String(line ?? ''))) {
        warn(`보정 명령 오류: ${line}`);
        return;
      }
      const calv = parseCal(line);
      if (calv) {
        cal = { ...(cal || { steplen: null, headoff: null }), ...calv };
        render();
        return;
      }
      const ev = collector.feed(line);
      if (!ev) return;
      if (ev.event === 'begin') {
        cur = null;
        setState(`테스트 "${ev.id}" 진행 중. 걷고 나서 보정 테스트 종료를 누르세요.`);
      } else {
        cur = { id: ev.test.id, lines: ev.test.lines, saved: false };
        const sum = ev.test.lines.some((l) => l.startsWith('TESTSUM,'));
        if (ev.aborted) setState(`테스트 "${ev.test.id}"가 START로 중단됐습니다. 다시 시작하세요.`);
        else setState(sum ? `테스트 "${ev.test.id}" 끝. 실제 값을 입력하면 분석합니다.` : `테스트 "${ev.test.id}" 끝났지만 TESTSUM이 없습니다.`);
      }
      render();
    },
    reset() {
      collector.reset();
      setState('테스트 전. 시작을 누르면 벨트의 경로 기록이 새로 시작되고, 테스트 로그도 함께 기록됩니다.');
    },
    render,
    refreshFromLogs,
    setAvailable(can) {
      canSend = can;
      $('btnTestBegin').disabled = !can;
      $('btnTestEnd').disabled = !can;
      $('btnCalApply').disabled = !can || !(preview && preview.length);
      if ($('btnCalApplyLogs')) $('btnCalApplyLogs').disabled = !can || !logPreview.length;
    },
    init() {
      $('btnTestBegin').onclick = () => {
        const id = $('calTestId').value.trim();
        if (!ID_RE.test(id)) {
          warn('테스트 이름은 영문·숫자·-·_ 8자 이하로 쓰세요 (BLE 한 줄 20바이트 제한)');
          return;
        }
        onTestBegin();
        send(`TEST BEGIN ${id}`);
      };
      $('btnTestEnd').onclick = () => send('TEST END');
      for (const id of ['calTrueDist', 'calTrueX', 'calTrueY', 'calTrueHead', 'calShape']) $(id).oninput = render;
      $('btnCalSave').onclick = () => {
        const r = analyzeCur();
        if (!r || r.id == null || cur.saved) return;
        history.push({
          id: r.id,
          savedAt: new Date().toISOString(),
          use: true,
          input: inputs(),
          lines: cur.lines.slice(0, MAX_LINES),
          result: r,
        });
        if (history.length > MAX_HISTORY) history.shift();
        cur.saved = true;
        if (!saveHistory(history)) warn('브라우저 저장소에 쓰지 못했습니다. 이력은 이 화면에만 남습니다');
        render();
      };
      $('btnCalApply').onclick = async () => {
        for (const cmd of preview || []) await send(cmd);
        send('CAL');
      };
      if ($('btnCalFromLogs')) $('btnCalFromLogs').onclick = () => refreshFromLogs();
      if ($('btnCalApplyLogs')) $('btnCalApplyLogs').onclick = async () => {
        for (const cmd of logPreview) await send(cmd);
        send('CAL');
      };
      refreshFromLogs();
      $('btnCalClear').onclick = () => {
        history = [];
        saveHistory(history);
        render();
      };
      $('btnCalCopy').onclick = async () => {
        const text = JSON.stringify(history, null, 2);
        try {
          await navigator.clipboard.writeText(text);
          warn('이력 JSON을 복사했습니다');
        } catch {
          // 클립보드를 쓸 수 없으면 글상자를 펼쳐 직접 복사하게 한다
          $('calJson').classList.remove('hidden');
          $('calJson').select();
          warn('자동 복사가 막혔습니다. 아래 글상자에서 직접 복사하세요');
        }
      };
      render();
    },
  };
}
