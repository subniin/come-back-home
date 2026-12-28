/** 복귀 시뮬레이터 화면. sim/ 폴더의 결과 파일을 재생만 한다. 벨트 줄은 실시간 화면과 같은 store를 거쳐 3D 벨트에 입힌다.
 *  simulator.html과 단독 사이트(simulator-standalone/index.html)가 함께 쓴다. 단독 화면에 없는 설명과 표는 건너뛴다. */
import { createBelt3d } from './belt3d.js';
import { createBuilding3d } from './building3d.js';
import { createStore } from './store.js';
import { caption, clock, COMPARE, cutAt, endTime, eventTime, failRate, firstVariant, frameIndex, pct, pickNote, poseAt, SCENES, scoreNote, STOPPED } from './simView.js';

const $ = (id) => document.getElementById(id);
const FONT = getComputedStyle(document.body).fontFamily;

const showEnds = $('showEnds') || { get checked() { return false; }, set checked(v) {} }; // 단독 화면에는 끝난 자리 표시가 없다
const store = createStore();
let results, run, variant, t = 0, fed = 0, playing = false, speed = 2, view = 'all', pick = 'median', guide = 'new', limit = 'success', token = 0;

let belt, building;
const modelError = (msg) => { $('modelError').textContent = `3D 벨트를 불러오지 못했어요. 지도와 결과는 그대로 볼 수 있어요. (${msg})`; $('modelError').classList.remove('hidden'); };
try { belt = createBelt3d($('beltCanvas'), $('labelLayer'), { onError: modelError }); } catch (e) { modelError(e.message || e); belt = { resize() {}, applySnapshot() {}, render() {}, state: { status: 'error' } }; }

async function json(name) {
  const r = await fetch(new URL(`../sim/${name}`, import.meta.url));
  if (!r.ok) throw new Error(`${name} ${r.status}`);
  return r.json();
}
function text(id, s) { const e = $(id); if (e && e.textContent !== s) e.textContent = s; }
function el(tag, s, cls) { const e = document.createElement(tag); if (s != null) e.textContent = s; if (cls) e.className = cls; return e; }
function press(group, value) { for (const b of group.children) b.setAttribute('aria-pressed', String(b.dataset.v === String(value))); }
function segment(id, items, on) {
  const g = $(id);
  g.replaceChildren(...items.map(([v, label]) => { const b = el('button', label); b.type = 'button'; b.dataset.v = v; return b; }));
  g.onclick = (e) => { const b = e.target.closest('button'); if (b) on(b.dataset.v); };
}

// ---- 재생 ----
function setPlaying(on) { playing = on; text('play', on ? '멈춤' : t >= endOf() ? '다시 재생' : '재생'); }
const endOf = () => (run ? run.frames[run.frames.length - 1][0] : 0);
function seek(to) {
  to = Math.max(0, Math.min(endOf(), to));
  if (to < t || !fed) { store.resetSession(); store.setMode('sim'); fed = 0; }
  for (; fed < run.lines.length && run.lines[fed][0] <= to; fed++) store.onLine(run.lines[fed][1], run.lines[fed][0]);
  t = to;
}

async function load(id) {
  const mine = ++token;
  variant = results.variants.find((v) => v.id === id);
  setPlaying(false);
  const next = await json(`run-${id}-${pick}${guide === 'old' ? '-old' : ''}.json`);
  if (mine !== token) return; // 그 사이 다른 장면을 눌렀다
  run = next;
  t = 0; fed = 0;
  seek(0);
  building?.setRun(run, frameIndex(run.frames, eventTime(run, '복귀 시작')));
  building?.setEnds((guide === 'old' ? variant.oldAfter : variant.after).points);
  $('seek').max = endOf();
  showEnds.checked = false;
  history.replaceState(null, '', `#${id}`);

  press($('scenes'), variant.scene);
  press($('picks'), pick);
  if ($('guides')) press($('guides'), guide);
  const many = results.variants.filter((v) => v.scene === variant.scene);
  $('variants').hidden = many.length < 2;
  segment('variants', many.map((v) => [v.id, v.label]), open);
  press($('variants'), id);
  building?.resize(); // 단독 화면은 조건 단추가 지도 위에 있어 여백이 달라진다
  $('marks').replaceChildren(...run.events.map(([at]) => { const i = el('i'); i.style.left = `${(at / endOf()) * 100}%`; return i; }));

  text('scoreN', String(variant.after.n));
  const rows = [['안내', '보정 전', variant.before], ['안내', '보정 후', variant.after]];
  $('score').replaceChildren(...rows.map(([name, cal, s], i) => {
    const tr = el('tr'), th = el('th', name); th.scope = 'row';
    th.append(el('small', cal));
    if (i === 1) tr.className = 'on';
    tr.append(th, ...[s.success, s.falseArrival, s.notArrived, s.within3m].map((n) => el('td', String(n))));
    return tr;
  }));
  $('rates').replaceChildren(...[['안내', variant.after]].map(([name, s]) => {
    const d = el('div'), bar = el('div', null, 'mix');
    for (const [k, c] of [['success', 'ok'], ['falseArrival', 'wrong'], ['notArrived', 'none']]) { const i = el('i', null, c); i.style.flexGrow = s[k]; if (s[k]) bar.append(i); }
    d.append(el('span', `${name} 성공`), el('strong', pct(s.success, s.n)), bar);
    return d;
  }));
  text('scoreNote', scoreNote(variant, guide));
  text('rule', `${SCENES[variant.scene - 1].about} ${pickNote(variant, run)}`);
  setPlaying(false);
}
const fail = (e) => { text('title', '결과 파일을 읽지 못했어요'); text('sub', `새로고침해 보세요. (${e.message || e})`); };
const open = (id) => load(id).catch(fail);

let lastNow = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(100, now - lastNow);
  lastNow = now;
  if (!run) { belt.render(now); return; }
  if (playing) {
    const before = t;
    seek(t + dt * speed);
    if (before < endTime(run) && t >= endTime(run)) showEnds.checked = true; // 끝나면 500회와 견준다
    if (t >= endOf()) setPlaying(false);
    $('seek').value = t;
  }
  const snap = store.snapshot(t);
  const pose = poseAt(run.frames, t);
  const say = caption(run, t, snap);
  text('title', say.title); text('sub', say.sub);
  const going = snap.phase === 'RETURNING' && t < endTime(run) && snap.guide;
  text('remain', going && snap.guide.remain != null ? `${snap.guide.remain.toFixed(1)} m` : '-');
  const hide = personView(); // 소방관은 진짜 위치를 모른다
  text('trueDist', hide ? '-' : `${Math.hypot(pose.x, pose.y).toFixed(1)} m`);
  text('estErr', hide ? '-' : `${Math.hypot(pose.x - pose.ex, pose.y - pose.ey).toFixed(1)} m`);
  text('clock', `${clock(t)} / ${clock(endOf())}`);
  belt.applySnapshot(snap, t, going ? snap.guide.dir : null);
  belt.render(now);
  $('map').parentElement.classList.toggle('smoky', hide);
  building?.render({ pose, snap, dir: going ? snap.guide.dir : null, dark: t >= eventTime(run, '복귀 시작') && t < endTime(run), person: hide, cut: cutAt(run, t), blocked: t >= eventTime(run, '복도 2가 막힘'), ends: showEnds.checked, playing }, now);
}

function personView() { return !!run && view === 'person' && t >= eventTime(run, '복귀 시작') && t < endTime(run); }

/** 조건마다 기존 안내와 개선 안내의 실패율을 한 줄에 놓는다 */
function drawDumb() {
  press($('limits'), limit);
  $('dumb').replaceChildren(...results.variants.map((v) => {
    const a = failRate(v.oldAfter, limit), b = failRate(v.after, limit), row = el('div', null, 'row'), axis = el('div', null, 'axis');
    const line = el('i', null, 'line'), was = el('i', null, 'was'), is = el('i', null, 'is');
    line.style.left = `${Math.min(a, b)}%`; line.style.width = `${Math.abs(a - b)}%`; was.style.left = `${a}%`; is.style.left = `${b}%`;
    axis.append(line, was, is);
    axis.setAttribute('aria-hidden', 'true');
    const val = el('p', null, 'val');
    if (a !== b) val.append(el('span', `${a.toFixed(1)}%`), el('span', '에서', 'to'));
    else val.append(el('span', '그대로', 'to'));
    val.append(el('strong', `${b.toFixed(1)}%`));
    row.append(el('p', v.scene === 4 ? `통신 끊김, ${v.label}` : SCENES[v.scene - 1].name, 'name'), axis, val);
    return row;
  }));
  const head = el('div', null, 'row head'), marks = el('div', null, 'axis');
  for (const n of [0, 25, 50, 75, 100]) { const i = el('span', `${n}%`); i.style.left = `${n}%`; marks.append(i); }
  const key = el('p', null, 'name key');
  key.append(el('i', null, 'was'), '기존 안내', el('i', null, 'is'), '개선 안내');
  head.append(key, marks, el('p', '실패율', 'val'));
  $('dumb').prepend(head);

  const rate = (s) => `${failRate(s, limit).toFixed(1)}%`, line = (tag, cells) => { const tr = el('tr'); tr.append(...cells.map((c) => el(tag, c))); return tr; };
  const thead = el('thead'), body = el('tbody');
  thead.append(line('th', ['장면', '기존 안내', '안내만 바꿈', '가정만 바꿈', '둘 다 바꿈']));
  results.variants.forEach((v, i) => body.append(line('td', [v.scene === 4 ? v.label : SCENES[v.scene - 1].name, rate(v.oldAfter), rate(v.after), rate(results.compare.assume[2 * i].stats), rate(results.compare.assume[2 * i + 1].stats)])));
  $('assume').replaceChildren(thead, body);
}

function tables() {
  const table = (title, note, heads, rows) => {
    const s = el('section'), box = el('table'), head = el('tr'), body = el('tbody'), thead = el('thead');
    for (const h of heads) { const th = el('th', h); th.scope = 'col'; head.append(th); }
    for (const row of rows) { const tr = el('tr'); tr.append(...row.map((v) => el('td', String(v)))); body.append(tr); }
    thead.append(head); box.append(thead, body);
    const wrap = el('div', null, 'scroll'); wrap.append(box);
    s.append(el('h3', title), el('p', note), wrap);
    return s;
  };
  const m = (v) => (v == null ? '-' : v.toFixed(2));
  $('compare').replaceChildren(
    table('미도착은 왜 났나', '보정 후 500회 중 미도착을, 멈춘 자리와 그때 벨트가 가리킨 쪽으로 나눴습니다. BLOCK을 보내 끝난 시험은 뺐습니다.', ['장면', ...STOPPED],
      results.variants.map((v) => [`${v.scene} ${v.label}`, ...v.after.stoppedAt])),
    ...COMPARE.map(([key, title, note]) => table(title, note, ['조건', '성공', '잘못된 도착', '미도착', '전체 가운데 (m)', '전체 나쁜 10% (m)', '도착만 가운데 (m)'],
      results.compare[key].map(({ label, stats: a }) => [label, a.success, a.falseArrival, a.notArrived, m(a.medianM), m(a.p90M), m(a.arrivedMedianM)]))),
  );
  const count = (k) => results.inputs.filter((i) => i.source === k).length;
  text('inputNote', `실측 ${count('실측')}개, 자료 ${count('자료')}개, 임시 ${count('임시')}개, 채점과 계산 기준 ${count('기준')}개. 벨트 코드 버전 ${results.coreTree}. 보정 시험 ${results.calibration.walks}회 중 걸음 간격이 이상해 뺀 시험 ${results.calibration.excluded}회, 남은 시험이 없어 보정하지 못한 사람 ${results.calibration.noValue}명.`);
  $('inputs').replaceChildren(...results.inputs.map((i) => { const tr = el('tr'); tr.append(el('td', `${i.value} ${i.unit === '-' ? '' : i.unit}`), el('td', i.source), el('td', i.note)); return tr; }));
}

$('play').onclick = () => { if (!run) return; if (!playing && t >= endOf()) { seek(0); showEnds.checked = false; } setPlaying(!playing); };
$('seek').oninput = (e) => { if (run) { seek(Number(e.target.value)); if (!playing) setPlaying(false); } };
segment('speeds', [[1, '×1'], [2, '×2'], [4, '×4']], (v) => { speed = Number(v); press($('speeds'), v); });
press($('speeds'), speed);
$('views').onclick = (e) => { const b = e.target.closest('button'); if (b && b.dataset.v) { view = b.dataset.v; press($('views'), view); building?.setMode(view); } };
if ($('guides')) $('guides').onclick = (e) => { const b = e.target.closest('button'); if (b && variant) { guide = b.dataset.v; open(variant.id); } };
if ($('limits')) $('limits').onclick = (e) => { const b = e.target.closest('button'); if (b && results) { limit = b.dataset.v; drawDumb(); } };
$('picks').onclick = (e) => { const b = e.target.closest('button'); if (b && variant) { pick = b.dataset.v; open(variant.id); } };
new ResizeObserver(() => belt.resize()).observe($('beltCanvas').parentElement);
new ResizeObserver(() => building?.resize()).observe($('map').parentElement);

json('results.json').then((r) => {
  results = r;
  segment('scenes', SCENES.map((s) => [s.n, s.name]), (n) => open(firstVariant(results.variants, Number(n)).id));
  try { building = createBuilding3d($('map'), $('mapLabels'), r.building, FONT, () => { const v = $('views'); return [$('title').parentElement.offsetHeight + 4, v.offsetTop > 100 ? v.offsetHeight + 12 : 0]; }); } catch (e) { $('mapError').textContent = `3D 건물을 그리지 못했어요. 결과 숫자는 그대로 볼 수 있어요. (${e.message || e})`; $('mapError').classList.remove('hidden'); }
  if ($('dumb')) { drawDumb(); tables(); }
  const wanted = location.hash.slice(1);
  return load(results.variants.some((v) => v.id === wanted) ? wanted : 's1').then(() => {
    const q = new URLSearchParams(location.search);
    if (['all', 'follow', 'person'].includes(q.get('view'))) { view = q.get('view'); press($('views'), view); building?.setMode(view); }
    const qt = Number(q.get('t'));
    if (Number.isFinite(qt) && qt > 0) { seek(qt); $('seek').value = t; }
  });
}).catch(fail);
requestAnimationFrame(frame);

window.__sim = { get run() { return run; }, get t() { return t; }, get playing() { return playing; }, get results() { return results; }, get variant() { return variant; }, belt, get building() { return building; }, seek(v) { seek(v); $('seek').value = v; }, setSpeed(v) { speed = v; } };
