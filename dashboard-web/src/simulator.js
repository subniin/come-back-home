/** 복귀 시뮬레이터 화면. sim/ 폴더의 결과 파일을 재생만 한다. 벨트 줄은 실시간 화면과 같은 store를 거쳐 3D 벨트에 입힌다. */
import { createBelt3d } from './belt3d.js';
import { createStore } from './store.js';
import { caption, clock, COMPARE, cutAt, endTime, eventTime, firstVariant, frameIndex, pickNote, poseAt, SCENES, scoreNote, STOPPED } from './simView.js';

const $ = (id) => document.getElementById(id);
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const C = Object.fromEntries(['ink', 'mut', 'dim', 'line2', 'accent', 'sim'].map((k) => [k, css(`--${k}`)]));
const FONT = getComputedStyle(document.body).fontFamily;
const VIEW = { x0: -2.5, y0: -2.2, x1: 25, y1: 14.2 };
const SIGHT_M = 1; // 소방관 시야 반경 [임시]. 보이는 것만 바꾸고 계산에는 쓰지 않는다

const store = createStore();
let results, run, variant, t = 0, fed = 0, playing = false, speed = 2, view = 'observer', pick = 'median', token = 0;

let belt;
const modelError = (msg) => { $('modelError').textContent = `3D 벨트를 불러오지 못했어요. 지도와 결과는 그대로 볼 수 있어요. (${msg})`; $('modelError').classList.remove('hidden'); };
try { belt = createBelt3d($('beltCanvas'), $('labelLayer'), { onError: modelError }); } catch (e) { modelError(e.message || e); belt = { resize() {}, applySnapshot() {}, render() {}, state: { status: 'error' } }; }

async function json(name) {
  const r = await fetch(new URL(`../sim/${name}`, import.meta.url));
  if (!r.ok) throw new Error(`${name} ${r.status}`);
  return r.json();
}
function text(id, s) { const e = $(id); if (e.textContent !== s) e.textContent = s; }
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
  const next = await json(`run-${id}-${pick}.json`);
  if (mine !== token) return; // 그 사이 다른 장면을 눌렀다
  run = next;
  t = 0; fed = 0;
  seek(0);
  $('seek').max = endOf();
  $('showEnds').checked = false;
  history.replaceState(null, '', `#${id}`);

  press($('scenes'), variant.scene);
  press($('picks'), pick);
  const many = results.variants.filter((v) => v.scene === variant.scene);
  $('variants').hidden = many.length < 2;
  segment('variants', many.map((v) => [v.id, v.label]), open);
  press($('variants'), id);
  $('marks').replaceChildren(...run.events.map(([at]) => { const i = el('i'); i.style.left = `${(at / endOf()) * 100}%`; return i; }));

  text('scoreN', String(variant.after.n));
  $('score').replaceChildren(...[['보정 전', variant.before], ['보정 후', variant.after]].map(([name, s]) => {
    const tr = el('tr');
    const th = el('th', name); th.scope = 'row';
    tr.append(th, el('td', String(s.success)), el('td', String(s.falseArrival)), el('td', String(s.notArrived)));
    return tr;
  }));
  text('scoreNote', scoreNote(variant));
  text('rule', `${SCENES[variant.scene - 1].about} ${pickNote(variant, run)}`);
  setPlaying(false);
}
const fail = (e) => { text('title', '결과 파일을 읽지 못했어요'); text('sub', `새로고침해 보세요. (${e.message || e})`); };
const open = (id) => load(id).catch(fail);

// ---- 2D 건물 ----
function drawMap(snap, pose) {
  const cv = $('map');
  const dpr = Math.min(devicePixelRatio || 1, 2), w = cv.clientWidth, h = cv.clientHeight;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const s = Math.min(w / (VIEW.x1 - VIEW.x0), h / (VIEW.y1 - VIEW.y0));
  const ox = (w - s * (VIEW.x1 - VIEW.x0)) / 2, oy = (h - s * (VIEW.y1 - VIEW.y0)) / 2;
  const X = (x) => ox + (x - VIEW.x0) * s, Y = (y) => h - oy - (y - VIEW.y0) * s;
  const fs = Math.max(11, Math.min(17, s * 0.55));
  const rect = (r) => g.rect(X(r[0]), Y(r[3]), (r[2] - r[0]) * s, (r[3] - r[1]) * s);
  const back = eventTime(run, '복귀 시작'), dark = t >= back && t < endTime(run), person = personView();

  // 벽: 바닥 네모를 두껍게 두른 뒤 바닥을 덮으면 합친 모양의 테두리만 남는다
  const { floor, block } = results.building;
  g.strokeStyle = C.line2; g.lineWidth = Math.max(3, s * 0.24); g.lineJoin = 'miter';
  for (const r of floor) { g.beginPath(); rect(r); g.stroke(); }
  g.fillStyle = '#1d2125';
  for (const r of floor) { g.beginPath(); rect(r); g.fill(); }
  const blocked = t >= eventTime(run, '복도 2가 막힘');
  if (blocked) {
    g.save(); g.beginPath(); rect(block); g.fillStyle = '#3a3f46'; g.fill(); g.clip();
    g.strokeStyle = C.mut; g.lineWidth = 2;
    for (let k = -4; k < 8; k++) { g.beginPath(); g.moveTo(X(block[0]) + k * 9, Y(block[1])); g.lineTo(X(block[0]) + k * 9 + 60, Y(block[1]) - 60); g.stroke(); }
    g.restore();
  }
  const label = (str, x, y, color = C.dim, align = 'center') => { g.font = `600 ${fs}px ${FONT}`; g.textAlign = align; g.textBaseline = 'middle'; g.lineWidth = 4; g.strokeStyle = '#121417'; g.strokeText(str, X(x), Y(y)); g.fillStyle = color; g.fillText(str, X(x), Y(y)); };

  // 출발점과 성공 범위
  g.setLineDash([4, 4]); g.strokeStyle = C.dim; g.lineWidth = 1.5;
  g.beginPath(); g.arc(X(0), Y(0), 1.5 * s, 0, 7); g.stroke();
  g.setLineDash([]); g.strokeStyle = C.ink; g.lineWidth = 2;
  g.beginPath(); g.arc(X(0), Y(0), Math.max(4, s * 0.22), 0, 7); g.stroke();

  // 경로: 진입은 흐리게, 복귀는 또렷하게
  const upto = frameIndex(run.frames, t), mid = Math.min(upto, frameIndex(run.frames, back));
  const path = (from, to, a, b, last) => { g.beginPath(); for (let i = from; i <= to; i++) { const f = run.frames[i]; if (i === from) g.moveTo(X(f[a]), Y(f[b])); else g.lineTo(X(f[a]), Y(f[b])); } if (last) g.lineTo(X(last[0]), Y(last[1])); g.stroke(); };
  g.lineJoin = g.lineCap = 'round';
  g.setLineDash([s * 0.28, s * 0.32]); g.strokeStyle = C.mut; g.lineWidth = Math.max(1.6, s * 0.09);
  g.globalAlpha = 0.45; path(0, mid, 4, 5);
  if (upto > mid) { g.globalAlpha = 1; path(mid, upto, 4, 5); }
  g.setLineDash([]); g.strokeStyle = C.ink; g.lineWidth = Math.max(2, s * 0.12);
  g.globalAlpha = 0.35; path(0, mid, 1, 2, upto > mid ? null : [pose.x, pose.y]);
  if (upto > mid) { g.globalAlpha = 1; path(mid, upto, 1, 2, [pose.x, pose.y]); }
  g.globalAlpha = 1;

  if ($('showEnds').checked) {
    const r = Math.max(2, s * 0.1);
    for (const [x, y, o] of variant.after.points) {
      const px = X(x), py = Y(y);
      g.globalAlpha = 0.7; g.lineWidth = 1.4; g.beginPath();
      if (o === 0) { g.fillStyle = C.ink; g.arc(px, py, r, 0, 7); g.fill(); }
      else if (o === 1) { g.strokeStyle = C.ink; g.moveTo(px - r, py - r); g.lineTo(px + r, py + r); g.moveTo(px + r, py - r); g.lineTo(px - r, py + r); g.stroke(); }
      else { g.strokeStyle = C.dim; g.arc(px, py, r * 1.15, 0, 7); g.stroke(); }
    }
    g.globalAlpha = 1;
  }

  // 시야: 복귀 중에는 주변 1 m만 밝다. 관찰자는 나머지도 흐리게 본다
  if (dark) {
    g.save();
    g.beginPath(); g.rect(0, 0, w, h); g.arc(X(pose.x), Y(pose.y), SIGHT_M * s, 0, Math.PI * 2);
    g.fillStyle = person ? '#08090a' : 'rgb(8 9 10 / 0.42)'; g.fill('evenodd');
    g.restore();
  }
  if (!person) {
    label('방 A', 9, 5.7); label('방 B', 21, 2.1); label('입구', 1.75, 0, C.ink, 'left');
    label('복도 1', 1.5, 5, C.dim, 'left'); label('복도 2', 5, 13.45 + 0.15); label('복도 3', 15, 13.45 + 0.15);
    if (blocked) label('막힘', (block[0] + block[2]) / 2, 12, C.ink);
    // 벨트가 생각하는 위치
    g.setLineDash([3, 3]); g.strokeStyle = C.mut; g.lineWidth = 2;
    g.beginPath(); g.arc(X(pose.ex), Y(pose.ey), s * 0.36, 0, 7); g.stroke(); g.setLineDash([]);
  }
  // 진동이 가리키는 쪽(파랑)과 사람
  const dir = snap.phase === 'RETURNING' && t < endTime(run) && snap.guide ? snap.guide.dir : null;
  g.save(); g.translate(X(pose.x), Y(pose.y));
  if (dir != null) {
    g.save(); g.rotate(((pose.h + dir * 45) * Math.PI) / 180); g.fillStyle = C.accent; const a = s * 0.62;
    g.beginPath(); g.moveTo(0, -a * 2); g.lineTo(a * 0.55, -a * 0.95); g.lineTo(0, -a * 1.2); g.lineTo(-a * 0.55, -a * 0.95); g.closePath(); g.fill(); g.restore();
  }
  g.rotate((pose.h * Math.PI) / 180); g.fillStyle = C.ink; g.strokeStyle = '#121417'; g.lineWidth = 2; const p = Math.max(6, s * 0.36);
  g.beginPath(); g.moveTo(0, -p * 1.25); g.lineTo(p * 0.85, p * 0.8); g.lineTo(0, p * 0.4); g.lineTo(-p * 0.85, p * 0.8); g.closePath(); g.stroke(); g.fill(); g.restore();
  if (cutAt(run, t)) label('통신 끊김', pose.x, pose.y - 1.5, C.sim);
}

let lastNow = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(100, now - lastNow);
  lastNow = now;
  if (!run) { belt.render(now); return; }
  if (playing) {
    const before = t;
    seek(t + dt * speed);
    if (before < endTime(run) && t >= endTime(run)) $('showEnds').checked = true; // 끝나면 500회와 견준다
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
  drawMap(snap, pose);
}

function personView() { return view === 'person' && t >= eventTime(run, '복귀 시작') && t < endTime(run); }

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

$('play').onclick = () => { if (!run) return; if (!playing && t >= endOf()) { seek(0); $('showEnds').checked = false; } setPlaying(!playing); };
$('seek').oninput = (e) => { if (run) { seek(Number(e.target.value)); if (!playing) setPlaying(false); } };
segment('speeds', [[1, '×1'], [2, '×2'], [4, '×4']], (v) => { speed = Number(v); press($('speeds'), v); });
press($('speeds'), speed);
$('views').onclick = (e) => { const b = e.target.closest('button'); if (b) { view = b.dataset.v; press($('views'), view); } };
$('picks').onclick = (e) => { const b = e.target.closest('button'); if (b && variant) { pick = b.dataset.v; open(variant.id); } };
new ResizeObserver(() => belt.resize()).observe($('beltCanvas').parentElement);

json('results.json').then((r) => {
  results = r;
  segment('scenes', SCENES.map((s) => [s.n, `${s.n} ${s.name}`]), (n) => open(firstVariant(results.variants, Number(n)).id));
  tables();
  const wanted = location.hash.slice(1);
  return load(results.variants.some((v) => v.id === wanted) ? wanted : 's1');
}).catch(fail);
requestAnimationFrame(frame);

window.__sim = { get run() { return run; }, get t() { return t; }, get playing() { return playing; }, get results() { return results; }, get variant() { return variant; }, belt, setSpeed(v) { speed = v; } };
