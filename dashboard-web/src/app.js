import { createBanner } from './banner.js';
import { createBleLink } from './ble.js';
import { createCalPanel } from './calPanel.js';
import { createBelt3d, STAGE_NAMES } from './belt3d.js';
import { freshness, PHASE_LABEL } from './copy.js';
import { guideDir, headline } from './headline.js';
import { createLogPanel, download } from './logPanel.js';
import { createPlayer, createRecorder, createSimulator, readRecording, saveText } from './replay.js';
import { createStore, MOTOR_NAMES, STRONG_DUTY, TIMELINE_MS } from './store.js';

const $ = (id) => document.getElementById(id);
const store = createStore();
const recorder = createRecorder();
const banner = createBanner();
let cal; // 보정 패널. 아래에서 만든다
let tlog; // 테스트 로그. 아래에서 만든다

let player = null;
let sim = null;
let replayRecords = [];
let replaySource = 'unknown';
let lastBleStatus = '';

// ---- 3D (실패해도 나머지 화면은 계속 동작) ----
function showModelError(msg) {
  const el = $('modelError');
  el.textContent = `3D 벨트를 불러오지 못했어요. 제목과 아래 모터 목록은 그대로 움직여요. (${msg})`;
  el.classList.remove('hidden');
}
let belt;
try {
  belt = createBelt3d($('beltCanvas'), $('labelLayer'), { onError: showModelError });
} catch (err) {
  showModelError(err.message || String(err));
  belt = { resize() {}, applySnapshot() {}, render() {}, resetView() {}, isDefaultView: () => true, state: { status: 'error' }, ready: Promise.resolve(false), motorRect: () => null, occlusionScan: () => [] };
}

// ---- BLE ----
const ble = createBleLink({
  onLine(line, recvAt) {
    if (store.state.mode !== 'live') return;
    tlog.line(line, recvAt);
    recorder.add(line, recvAt);
    store.onLine(line, recvAt);
    cal.ingest(line);
  },
  onStatus(text) {
    lastBleStatus = text;
    if (store.state.mode === 'live') tlog.link(text);
    if (text === '연결됨') {
      // 다른 모드로 넘어간 뒤 늦게 끝난 연결은 받지 않는다.
      if (store.state.mode !== 'live') {
        ble.disconnect();
        return;
      }
      const id = ble.deviceId;
      const same = !!(id && store.state.deviceId && id === store.state.deviceId);
      const keepPhase = same && store.state.hadConnected;
      if (id && store.state.deviceId && id !== store.state.deviceId) store.resetSession();
      store.setMode('live');
      store.onConnect({ deviceId: id, keepPhase });
      recorder.setSource('live');
      if (tlog.recording) setTimeout(() => sendCommand('CAL')); // 기록 중 (재)연결: 보정값을 다시 물어 남긴다
    }
    if ((text === '끊김' || text === '해제') && store.state.mode === 'live') store.onDisconnect();
    if (text === '재연결 중' || text === '연결 중') store.onConnecting();
  },
  onSend: (cmd) => tlog.sent(cmd),
  onWriteError(err) {
    tlog.sendError(err);
    warn(`명령을 보내지 못했어요: ${err.message || err}`);
  },
});

function setMode(mode) {
  tlog.leave();
  store.setMode(mode);
  store.resetSession();
  cal.reset();
  recorder.reset();
  if (mode === 'live' || mode === 'sim') recorder.setSource(mode);
}

/** 시뮬레이터·재생기 줄은 자기 모드일 때만 store로 들어간다. live store에는 BLE 줄만. */
function feedFrom(source) {
  return (line) => {
    if (store.state.mode !== source) return;
    const now = performance.now();
    if (source === 'sim') {
      tlog.line(line, now);
      recorder.add(line, now);
    }
    store.onLine(line, now);
    cal.ingest(line);
  };
}

function commandsAvailable() {
  const st = store.state;
  return st.mode === 'sim' || (st.mode === 'live' && st.connected);
}

async function sendCommand(cmd) {
  if (!commandsAvailable()) return;
  const now = performance.now();
  store.noteCommand(cmd, now);
  if (store.state.mode === 'sim' && sim) {
    tlog.sent(cmd);
    sim.command(cmd);
    return;
  }
  if (store.state.mode !== 'live') return;
  try {
    const ok = await ble.send(cmd);
    if (!ok) warn('벨트(ESP32)에 연결되어 있지 않아요');
  } catch (err) {
    warn(err.message || String(err));
  }
}

function warn(text) {
  banner.flash(text, performance.now());
}

tlog = createLogPanel({
  $,
  mode: () => store.state.mode,
  startState: () => ({ connected: commandsAvailable(), phase: store.state.phase, phaseStale: store.state.phaseStale }),
  send: sendCommand,
  warn,
});
tlog.init();
cal = createCalPanel({ $, send: sendCommand, warn, onTestBegin: () => tlog.testBegin() });
cal.init();

// ---- 캔버스 ----
function prepCanvas(canvas) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

const FONT = '"Pretendard", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const rem = () => parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;

/** 최근 5초: 왼쪽에 방향 이름, 아래에 시간 눈금. 빨강은 벨트 보고(HAP)로 켜진 구간만 */
function drawTimeline(snap) {
  const { ctx, w, h } = prepCanvas($('timeline'));
  const empty = !snap.hapHistory.length;
  $('timelineEmpty').classList.toggle('hidden', !empty);
  const now = performance.now();
  const fs = Math.max(12, Math.min(rem() * 0.875, h / 11));
  const narrow = w < 520;
  const names = narrow ? STAGE_NAMES.map((n, i) => `${i} ${n.replace('오른쪽 ', '오른').replace('왼쪽 ', '왼')}`) : STAGE_NAMES.map((n, i) => `${i}  ${n}`);
  ctx.font = `500 ${fs}px ${FONT}`;
  const x0 = Math.ceil(Math.max(...names.map((n) => ctx.measureText(n).width)) + fs * 1.2);
  const axis = fs * 2;
  // 빈 기록 안내는 방향 이름 칸과 시간 눈금을 비켜 그래프 영역 가운데에 둔다
  $('timelineEmpty').style.inset = `0 0 ${axis}px ${x0}px`;
  const span = w - x0 - 4;
  const rowH = (h - axis) / 8;
  const line = css('--line');
  const mut = css('--mut');
  ctx.textBaseline = 'middle';
  // 눈금 사이가 글자보다 좁으면(첫 글자는 왼쪽 정렬이라 1.5배가 필요) 2초 간격 글자만 쓴다
  const thin = span / 5 < ctx.measureText('5초 전').width * 1.5 + fs * 0.5;
  for (let i = 0; i <= 5; i++) {
    const x = Math.round(x0 + (span * i) / 5) + 0.5;
    ctx.fillStyle = line;
    ctx.fillRect(x, 0, 1, h - axis);
    if (thin && i % 2 === 0) continue;
    ctx.fillStyle = mut;
    ctx.textAlign = i === 5 ? 'right' : i ? 'center' : 'left';
    ctx.fillText(i === 5 ? '지금' : `${5 - i}초 전`, i === 5 ? w - 2 : x, h - fs * 0.8);
  }
  const lit = new Set(snap.motors.filter((m) => m.on).map((m) => m.id));
  for (let i = 0; i < 8; i++) {
    const y = i * rowH;
    ctx.textAlign = 'left';
    ctx.font = `${lit.has(i) ? 700 : 500} ${fs}px ${FONT}`;
    ctx.fillStyle = lit.has(i) ? css('--ink') : mut;
    ctx.fillText(names[i], 0, y + rowH / 2);
    ctx.fillStyle = line;
    ctx.fillRect(x0, Math.round(y + rowH / 2), span, 1);
  }
  if (empty) return;
  const hist = snap.hapHistory;
  const barH = Math.max(4, Math.min(rowH * 0.56, 16));
  for (let i = 0; i < hist.length; i++) {
    const a = hist[i];
    const b = hist[i + 1] || { recvAt: now, mask: a.mask };
    const xa = x0 + ((a.recvAt - (now - TIMELINE_MS)) / TIMELINE_MS) * span;
    const xb = x0 + ((b.recvAt - (now - TIMELINE_MS)) / TIMELINE_MS) * span;
    const xs = Math.max(x0, xa);
    if (xb <= x0) continue;
    for (let m = 0; m < 8; m++) {
      if (!(a.mask & (1 << m))) continue;
      // 지금도 켜져 있는 막대만 빨강, 끝난 막대는 글자색(색만으로 구분하지 않도록 굵기도 다르다)
      const current = !hist[i + 1] && !snap.stale;
      ctx.fillStyle = snap.stale ? css('--dim') : current ? css('--red') : css('--ink');
      // 약한 출력은 막대를 절반 두께로 그린다(색이 아니라 두께로도 구분). 보고가 없으면 강함으로 본다.
      const d = a.duties && a.duties[m] > 0 ? a.duties[m] : 255;
      const bh = (current ? barH : barH * 0.7) * (d >= STRONG_DUTY ? 1 : 0.5);
      ctx.beginPath();
      ctx.roundRect(xs, m * rowH + (rowH - bh) / 2, Math.max(3, xb - xs), bh, 2);
      ctx.fill();
    }
  }
}

/** 지나온 경로: 기록한 걸음(위쪽이 북쪽). 1m 격자, 출발점과 지금 위치 */
function drawPath(snap) {
  const { ctx, w, h } = prepCanvas($('pathCanvas'));
  const pts = snap.steps;
  $('pathEmpty').classList.toggle('hidden', pts.length > 0);
  if (!pts.length) return;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
  }
  const fs = Math.max(12, Math.min(rem() * 0.875, 18));
  const pad = fs * 2.4;
  const scale = Math.min((w - 2 * pad) / Math.max(maxX - minX, 4), (h - 2 * pad) / Math.max(maxY - minY, 4));
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const X = (x) => w / 2 + (x - cx) * scale;
  const Y = (y) => h / 2 - (y - cy) * scale;
  ctx.fillStyle = css('--line');
  for (let gx = Math.ceil(cx - w / 2 / scale); gx <= cx + w / 2 / scale; gx++) ctx.fillRect(Math.round(X(gx)), 0, 1, h);
  for (let gy = Math.ceil(cy - h / 2 / scale); gy <= cy + h / 2 / scale; gy++) ctx.fillRect(0, Math.round(Y(gy)), w, 1);
  ctx.strokeStyle = css('--ink');
  ctx.lineWidth = Math.max(2.5, fs * 0.2);
  ctx.lineJoin = ctx.lineCap = 'round';
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(X(p.x), Y(p.y)) : ctx.moveTo(X(p.x), Y(p.y))));
  ctx.stroke();
  const s = pts[0];
  const e = pts[pts.length - 1];
  const r = fs * 0.42;
  ctx.fillStyle = css('--surface');
  ctx.strokeStyle = css('--ink');
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(X(s.x), Y(s.y), r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  // 지금 위치: 방위 화살표(강조색)
  ctx.save();
  ctx.translate(X(e.x), Y(e.y));
  // 방향은 순간 헤딩(HEAD)이 있으면 그것, 없으면 마지막 걸음 헤딩. 위치는 걸음(STEP) 기준 그대로
  ctx.rotate(((snap.liveHeading ?? e.heading ?? 0) * Math.PI) / 180);
  ctx.fillStyle = css('--accent');
  ctx.beginPath();
  ctx.moveTo(0, -r * 2.1); ctx.lineTo(r * 1.4, r * 1.4); ctx.lineTo(0, r * 0.6); ctx.lineTo(-r * 1.4, r * 1.4);
  ctx.closePath(); ctx.fill();
  ctx.restore();
  ctx.font = `600 ${fs}px ${FONT}`;
  ctx.textBaseline = 'middle';
  // 글자 자리: 위·아래·오른쪽·왼쪽 순으로 시도해 이미 쓴 자리와 겹치지 않는 곳을 고른다(짧은 경로에서 출발·지금이 겹치지 않게)
  const used = [];
  const tag = (text, x, y, prefer) => {
    const tw = ctx.measureText(text).width;
    const spots = [[0, prefer], [0, -prefer], [tw / 2 + fs * 1.2, 0], [-tw / 2 - fs * 1.2, 0]];
    let pick = null;
    for (const [dx, dy] of spots) {
      const tx = Math.max(4, Math.min(w - tw - 4, x + dx - tw / 2));
      const ty = Math.max(fs, Math.min(h - fs, y + dy));
      const r = { x0: tx - 3, x1: tx + tw + 3, y0: ty - fs * 0.7, y1: ty + fs * 0.7 };
      pick = pick || r;
      if (!used.some((u) => r.x0 < u.x1 && u.x0 < r.x1 && r.y0 < u.y1 && u.y0 < r.y1)) { pick = r; break; }
    }
    used.push(pick);
    ctx.lineWidth = 5; ctx.strokeStyle = css('--surface'); ctx.strokeText(text, pick.x0 + 3, (pick.y0 + pick.y1) / 2);
    ctx.fillStyle = css('--mut'); ctx.fillText(text, pick.x0 + 3, (pick.y0 + pick.y1) / 2);
  };
  // 지금 위치 화살표 자리는 비워 둔다
  used.push({ x0: X(e.x) - r * 2.2, x1: X(e.x) + r * 2.2, y0: Y(e.y) - r * 2.2, y1: Y(e.y) + r * 2.2 });
  tag('출발', X(s.x), Y(s.y), Y(s.y) > h / 2 ? fs * 1.4 : -fs * 1.4);
  if (pts.length > 1) tag('지금', X(e.x), Y(e.y), Y(e.y) > h / 2 ? -fs * 1.9 : fs * 1.9);
}

// ---- 모터 목록 (3D가 없어도 상태를 글자로 보여 준다) ----
const motorItems = [];
for (let i = 0; i < 8; i++) {
  const li = document.createElement('li');
  li.innerHTML = `<b>${i}</b><small>${STAGE_NAMES[i]}</small><span></span>`;
  $('motorList').appendChild(li);
  motorItems.push({ li, state: li.querySelector('span'), cls: '', text: '' });
}

function renderMotors(snap) {
  snap.motors.forEach((m, i) => {
    const it = motorItems[i];
    const gray = m.stale || snap.noHap || snap.disconnected;
    const weak = !gray && m.on && m.grade === 'weak';
    let text = gray ? '보고 없음' : weak ? `약하게 ${Math.round(m.level * 100)}%` : m.on ? '켜짐' : m.afterglow ? '잔광' : '꺼짐';
    if (!gray && m.mismatch) text = '불일치';
    else if (!gray && m.pending) text = m.pendingState === 'timeout' ? '무응답' : '명령 대기';
    const cls = gray ? 'stale' : m.on ? (weak ? 'on weak' : 'on') : m.pending ? (m.pendingState === 'timeout' ? 'timeout' : 'pending') : '';
    if (it.cls !== cls) {
      it.li.className = cls;
      it.cls = cls;
    }
    if (it.text !== text) {
      it.state.textContent = text;
      it.text = text;
    }
  });
}

function setText(id, text) {
  const el = $(id);
  if (el.textContent !== text) el.textContent = text;
}

function statusWarning(snap) {
  if (snap.mode === 'live' && snap.disconnected && snap.hadConnected) {
    return '화면 연결만 끊겼어요. 벨트 상태는 이 화면으로 알 수 없어요.';
  }
  if (snap.hapdMissing) return '벨트가 세기 보고(HAPD)를 보내지 않아요. 켜짐 표시를 믿을 수 없어요.';
  if (snap.noHap) return '이 펌웨어는 모터 보고(HAP)가 없어 켜짐을 표시하지 않아요.';
  if (snap.stale && snap.mode === 'live' && snap.connected) return `벨트 보고가 끊겼어요. 지금 표시는 믿을 수 없어요. (마지막 보고 ${freshness(snap)})`;
  if (snap.mismatch) return '안내 방향의 모터가 보고에 보이지 않아요.';
  if (snap.mode === 'live' && snap.pendingState === 'timeout') return '명령을 보냈지만 벨트 보고가 없어요.';
  return '';
}

function render() {
  const now = performance.now();
  const snap = store.snapshot(now);

  const badge = $('sourceBadge');
  const cls = `badge ${snap.badge.id.toLowerCase()}`;
  if (badge.className !== cls) badge.className = cls;
  setText('badgeLabel', snap.badge.label);
  setText('badgeNote', snap.badge.note);

  const mode = store.state.mode;
  setText('connChip', mode === 'sim' ? '시뮬레이션 (벨트 없음)' : mode === 'replay' ? '녹화 재생 (벨트 없음)'
    : snap.connected ? '연결됨' : snap.connecting ? '연결 중…' : '연결 안 됨');
  setText('freshChip', freshness(snap));
  setText('rttChip', !snap.showRtt ? '해당 없음' : snap.rttCount ? `${snap.rttMedian.toFixed(0)} ms (최대 ${snap.rttMax.toFixed(0)})` : '측정 전');

  const now_ = headline(snap);
  setText('nowTitle', now_.title);
  setText('nowSub', now_.sub);
  const dir = guideDir(snap);
  const idx = { IDLE: 0, RECORDING: 1, RETURNING: 2, ARRIVED: 3, NO_ROUTE: 4 }[snap.phase];
  $('phaseSteps').querySelectorAll('li').forEach((li, i) => {
    if (i === idx && !snap.phaseStale) li.setAttribute('aria-current', 'step');
    else li.removeAttribute('aria-current');
  });
  setText('phaseNote', snap.phaseStale ? `이전 단계(${PHASE_LABEL[snap.phase] || snap.phase}). 새 보고를 기다리는 중` : snap.phase === 'NO_ROUTE' ? '갈 수 있는 길이 없어요 · 구조 요청 필요' : '');

  const g = snap.guide;
  const gOk = g && g.dir >= 0 && g.dir <= 7 && snap.phase === 'RETURNING';
  setText('stepCount', String(snap.steps.length));
  setText('remainView', gOk && g.remain != null ? `${g.remain.toFixed(1)} m` : '-');
  setText('wpView', gOk && g.wp != null ? `${g.wp}번` : '-');

  const lit = snap.motors.filter((m) => m.on);
  setText('devFacts', [
    `단계 코드: ${snap.phaseRaw || snap.phase}`,
    `HAP 마스크: ${snap.lastHap ? `0x${snap.lastHap.hex}` : '없음'}${lit.length ? ` (켜짐 ${lit.map((m) => `${m.id} ${MOTOR_NAMES[m.id]}${m.grade === 'weak' ? ' 약함' : ''}`).join(', ')})` : ''}`,
    `HAPD 듀티: ${snap.lastDuty ? snap.lastDuty.duties.join(' ') : '없음(ON/OFF 모드이거나 구 펌웨어)'}`,
    `RTT: ${snap.showRtt && snap.rttCount ? `중앙 ${snap.rttMedian.toFixed(0)} ms · 최대 ${snap.rttMax.toFixed(0)} ms · 편도 추정 ${(snap.rttMedian / 2).toFixed(0)} ms` : '없음'}`,
    `BLE: ${lastBleStatus || '-'}`,
  ].join('\n'));

  $('gradTruth').hidden = !snap.gradient;
  // 좁은 화면에서는 벨트 위 양옆 꼬리표를 생략하므로 벨트 아래 한 줄로 말한다
  $('sideNote').hidden = !(snap.weakCount > 0 && $('beltCanvas').clientWidth < 560);
  const warning = banner.pick(statusWarning(snap), now);
  setText('warnBanner', warning);
  $('warnBanner').classList.toggle('hidden', !warning);

  // 조작 단추: 사용할 수 없을 땐 이유를 보여 준다
  const can = commandsAvailable();
  document.querySelectorAll('[data-cmd]').forEach((b) => { if (b.disabled === can) b.disabled = !can; });
  cal.setAvailable(can);
  tlog.render(now, can);
  setText('dockHint', can ? '' : '벨트를 연결하거나 시뮬레이션을 시작하면 쓸 수 있어요');
  // 지금 상태에서 쓸 수 있는 단추만 보인다
  const live = mode === 'live';
  const linked = live && (snap.connected || snap.connecting);
  $('btnConnect').classList.toggle('hidden-btn', linked);
  $('btnSim').classList.toggle('hidden-btn', mode === 'sim');
  $('btnDisconnect').classList.toggle('hidden-btn', live && !linked);
  setText('btnDisconnect', live ? '연결 끊기' : mode === 'sim' ? '시뮬레이션 끝내기' : '재생 끝내기');
  // 다음에 누를 단추를 현재 단계에 맞춰 강조한다
  const next = { IDLE: 'START', RECORDING: 'RETURN', RETURNING: null, ARRIVED: 'START', NO_ROUTE: 'CANCEL' }[snap.phase] || null;
  document.querySelectorAll('[data-cmd]').forEach((b) => b.classList.toggle('primary', !snap.phaseStale && b.dataset.cmd === next));
  $('btnResetView').disabled = belt.isDefaultView();

  belt.applySnapshot(snap, now, dir);
  belt.render(now);
  drawTimeline(snap);
  drawPath(snap);
  renderMotors(snap);
  const log = snap.log.join('\n');
  if ($('logView').textContent !== log && $('logView').offsetParent) $('logView').textContent = log;
  requestAnimationFrame(render);
}

function stopSim() {
  if (sim) sim.stop();
  sim = null;
}

function stopReplay() {
  if (player) player.stop();
  player = null;
}

$('btnConnect').onclick = async () => {
  if (store.state.mode === 'live' && (ble.busy || ble.connected)) return;
  const leavingLocal = store.state.mode !== 'live';
  if (leavingLocal) tlog.leave();
  stopSim();
  stopReplay();
  if (leavingLocal) {
    store.resetSession();
    store.state.deviceId = null;
    store.state.hadConnected = false;
  }
  store.onDisconnect();
  store.setMode('live');
  store.onConnecting();
  recorder.reset();
  recorder.setSource('live');
  try {
    await ble.connect();
    if (store.state.mode === 'live' && !ble.connected && !ble.busy) store.onDisconnect();
  } catch (err) {
    store.onDisconnect();
    warn(err.message || String(err));
  }
};
$('btnDisconnect').onclick = async () => {
  if (store.state.mode === 'live') {
    await ble.disconnect();
    store.onDisconnect();
    return;
  }
  // 시뮬레이션·재생을 끝내고 연결 안 됨 상태로 돌아간다
  stopSim();
  stopReplay();
  await ble.disconnect();
  setMode('live');
  store.onDisconnect();
};
$('btnSim').onclick = () => {
  stopReplay();
  stopSim();
  ble.disconnect();
  setMode('sim');
  store.onConnect();
  recorder.setSource('sim');
  sim = createSimulator(feedFrom('sim'));
  sim.start();
};
$('btnPresent').onclick = () => {
  const on = document.documentElement.classList.toggle('present');
  $('btnPresent').setAttribute('aria-pressed', String(on));
  $('btnPresent').textContent = on ? '기본 화면' : '큰 화면';
  if (on) {
    window.scrollTo(0, 0);
    $('logSaved').replaceChildren(); // 앞서 본 저장 안내는 큰 화면으로 가져가지 않는다
  }
};
$('btnResetView').onclick = () => belt.resetView();
document.querySelectorAll('[data-cmd]').forEach((btn) => {
  btn.onclick = () => sendCommand(btn.getAttribute('data-cmd'));
});
$('btnSimStep').onclick = () => {
  sendCommand(`SIM STEP ${$('simHead').value || '0'} ${$('simN').value || '1'}`);
};
$('btnSimHead').onclick = () => {
  sendCommand(`SIM HEAD ${$('simHead').value || '0'}`);
};
const dirRow = $('dirRow');
for (let i = 0; i < 8; i++) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'btn small';
  b.textContent = `DIR ${i}`;
  b.onclick = () => sendCommand(`DIR ${i}`);
  dirRow.appendChild(b);
}
const off = document.createElement('button');
off.type = 'button';
off.className = 'btn small';
off.textContent = 'OFF';
off.onclick = () => sendCommand('OFF');
dirRow.appendChild(off);

$('btnSave').onclick = () => {
  const text = saveText(recorder, replayRecords, replaySource);
  if (!text) {
    warn('저장할 녹화가 없어요. 연결하거나 시뮬레이션을 켠 뒤 저장하세요');
    return;
  }
  download(text, 'come-back-home-log.jsonl');
};
$('replayFile').onchange = async (ev) => {
  const file = ev.target.files[0];
  if (!file) return;
  const loaded = readRecording(await file.text());
  if (!loaded.ok) {
    replayRecords = [];
    replaySource = 'unknown';
    warn(loaded.error);
    return;
  }
  replayRecords = loaded.records;
  replaySource = loaded.source;
  banner.clear();
};
$('btnReplay').onclick = () => {
  if (!replayRecords.length) {
    warn('재생할 JSONL 파일을 먼저 고르세요');
    return;
  }
  stopSim();
  ble.disconnect();
  setMode('replay');
  store.setReplaySource(replaySource);
  store.onConnect();
  player = createPlayer(replayRecords, feedFrom('replay'));
  player.start();
};
$('btnReplayStop').onclick = () => {
  stopReplay();
};
$('cameraDelay').onchange = (ev) => {
  const v = ev.target.value === '' ? null : Number(ev.target.value);
  store.setCameraDelay(Number.isFinite(v) ? v : null);
  $('cameraDelayView').textContent =
    store.state.cameraDelayMs == null ? '카메라 측정값: 없음' : `카메라 측정값: ${store.state.cameraDelayMs} ms`;
};

// 큰 화면 전환, 회전, 글꼴 로드로 크기가 바뀌면 3D와 번호표를 다시 맞춘다
new ResizeObserver(() => belt.resize()).observe($('beltCanvas'));
// 머리 막대의 실제 높이(경고가 뜨거나 줄이 접혀도)를 첫 화면 높이 계산에 쓴다. 휴대폰 세로에서는 .bar가 contents라 .top이 붙는다
const setTopH = () => {
  const bar = document.querySelector('.bar');
  const el = getComputedStyle(bar).display === 'contents' ? document.querySelector('.top') : bar;
  document.documentElement.style.setProperty('--top-h', `${el.offsetHeight}px`); // offsetHeight: CSS zoom과 무관한 레이아웃 높이
};
const topRo = new ResizeObserver(setTopH);
topRo.observe(document.querySelector('.bar'));
topRo.observe(document.querySelector('.top'));
if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => belt.resize());
window.__cbh = {
  store,
  belt,
  MOTOR_NAMES,
  snapshot: () => store.snapshot(performance.now()),
  send: sendCommand,
};

belt.resize();
render();
