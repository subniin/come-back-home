import { createBanner } from './banner.js';
import { createBleLink } from './ble.js';
import { createCalPanel } from './calPanel.js';
import { createBelt3d, STAGE_NAMES } from './belt3d.js';
import { describeNow, DIR_NAME, freshness, PHASE_LABEL } from './copy.js';
import { createPlayer, createRecorder, createSimulator, readRecording, saveText } from './replay.js';
import { createStore, MOTOR_NAMES, TIMELINE_MS } from './store.js';

const $ = (id) => document.getElementById(id);
const store = createStore();
const recorder = createRecorder();
const banner = createBanner();
let cal; // 보정 패널. 아래에서 만든다

let player = null;
let sim = null;
let replayRecords = [];
let replaySource = 'unknown';
let lastBleStatus = '';

// ---- 3D (실패해도 나머지 화면은 계속 동작) ----
function showModelError(msg) {
  const el = $('modelError');
  el.textContent = `3D 벨트를 불러오지 못했습니다. 아래 모터 칸은 그대로 동작합니다. (${msg})`;
  el.classList.remove('hidden');
}
let belt;
try {
  belt = createBelt3d($('beltCanvas'), $('labelLayer'), { onError: showModelError });
} catch (err) {
  showModelError(err.message || String(err));
  belt = { resize() {}, applySnapshot() {}, render() {}, resetView() {}, isDefaultView: () => true, state: { status: 'error' }, ready: Promise.resolve(false) };
}

// ---- BLE ----
const ble = createBleLink({
  onLine(line, recvAt) {
    if (store.state.mode !== 'live') return;
    recorder.add(line, recvAt);
    store.onLine(line, recvAt);
    cal.ingest(line);
  },
  onStatus(text) {
    lastBleStatus = text;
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
    }
    if ((text === '끊김' || text === '해제') && store.state.mode === 'live') store.onDisconnect();
    if (text === '재연결 중' || text === '연결 중') store.onConnecting();
  },
  onWriteError(err) {
    warn(`명령을 보내지 못했습니다: ${err.message || err}`);
  },
});

function setMode(mode) {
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
    if (source === 'sim') recorder.add(line, now);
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
    sim.command(cmd);
    return;
  }
  if (store.state.mode !== 'live') return;
  try {
    const ok = await ble.send(cmd);
    if (!ok) warn('ESP32에 연결되지 않았습니다');
  } catch (err) {
    warn(err.message || String(err));
  }
}

function warn(text) {
  banner.flash(text, performance.now());
}

cal = createCalPanel({ $, send: sendCommand, warn });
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

function drawTimeline(snap) {
  const { ctx, w, h } = prepCanvas($('timeline'));
  const empty = !snap.hapHistory.length;
  $('timelineEmpty').classList.toggle('hidden', !empty);
  if (empty) return;
  const now = performance.now();
  const left = 22;
  const right = 8;
  const rowH = (h - 10) / 8;
  const barH = Math.max(3, rowH - 4);
  ctx.font = `${Math.max(10, Math.min(13, rowH * 0.78))}px ${FONT}`;
  ctx.textBaseline = 'middle';
  for (let i = 0; i < 8; i++) {
    const y = 5 + i * rowH;
    ctx.fillStyle = i % 2 ? 'rgba(255,255,255,0.025)' : 'rgba(255,255,255,0.05)';
    ctx.fillRect(left, y, w - left - right, rowH);
    ctx.fillStyle = '#9aa7b5';
    ctx.fillText(String(i), 6, y + rowH / 2);
  }
  const span = w - left - right;
  const hist = snap.hapHistory;
  for (let i = 0; i < hist.length; i++) {
    const a = hist[i];
    const b = hist[i + 1] || { recvAt: now, mask: a.mask };
    const x1 = left + ((a.recvAt - (now - TIMELINE_MS)) / TIMELINE_MS) * span;
    const x2 = left + ((b.recvAt - (now - TIMELINE_MS)) / TIMELINE_MS) * span;
    for (let m = 0; m < 8; m++) {
      if (a.mask & (1 << m)) {
        const y = 5 + m * rowH + (rowH - barH) / 2;
        const xs = Math.max(left, x1);
        ctx.fillStyle = snap.stale ? '#6b7683' : '#ff3b30';
        ctx.fillRect(xs, y, Math.max(2, x2 - xs), barH);
      }
    }
  }
  ctx.fillStyle = '#78848f';
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'right';
  ctx.fillText('지금', w - right, h - 0.5);
  ctx.textAlign = 'left';
}

function drawPath(snap) {
  const { ctx, w, h } = prepCanvas($('pathCanvas'));
  const pts = snap.steps;
  const hasGuide = snap.guide && snap.guide.dir >= 0 && snap.guide.dir <= 7;
  $('pathEmpty').classList.toggle('hidden', pts.length > 0);
  if (pts.length) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of pts) {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    }
    const spanX = Math.max(maxX - minX, 5);
    const spanY = Math.max(maxY - minY, 5);
    const pad = 28;
    const scale = Math.min((w - 2 * pad) / spanX, (h - 2 * pad) / spanY);
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const X = (p) => w / 2 + (p.x - cx) * scale;
    const Y = (p) => h / 2 - (p.y - cy) * scale;
    ctx.strokeStyle = '#d6dde5';
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(X(p), Y(p)) : ctx.moveTo(X(p), Y(p))));
    ctx.stroke();
    ctx.strokeStyle = '#7cc4ff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(X(pts[0]), Y(pts[0]), 6, 0, Math.PI * 2);
    ctx.stroke();
    const last = pts[pts.length - 1];
    ctx.fillStyle = '#7cc4ff';
    ctx.beginPath();
    ctx.arc(X(last), Y(last), 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = `12px ${FONT}`;
    ctx.fillStyle = '#9aa7b5';
    ctx.fillText('출발', X(pts[0]) + 10, Y(pts[0]) - 8);
  }
  if (hasGuide) {
    const r = 20;
    const cx = w - 34;
    const cy = 34;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    ctx.beginPath();
    ctx.arc(0, 0, r + 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.rotate((snap.guide.dir * 45 * Math.PI) / 180);
    ctx.fillStyle = '#7cc4ff';
    ctx.beginPath();
    ctx.moveTo(0, -r);
    ctx.lineTo(r * 0.55, r * 0.6);
    ctx.lineTo(0, r * 0.25);
    ctx.lineTo(-r * 0.55, r * 0.6);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    ctx.font = `12px ${FONT}`;
    ctx.fillStyle = '#9aa7b5';
    ctx.textAlign = 'right';
    ctx.fillText('몸 기준', cx + r + 8, cy + r + 22);
    ctx.textAlign = 'left';
  }
}

// ---- 모터 목록 (3D가 없어도 상태를 글자로 보여 준다) ----
const motorItems = [];
for (let i = 0; i < 8; i++) {
  const li = document.createElement('li');
  li.innerHTML = `<b>${i}<small> ${STAGE_NAMES[i]}</small></b><span></span>`;
  $('motorList').appendChild(li);
  motorItems.push({ li, state: li.querySelector('span'), cls: '', text: '' });
}

function renderMotors(snap) {
  snap.motors.forEach((m, i) => {
    const it = motorItems[i];
    const gray = m.stale || snap.noHap || snap.disconnected;
    let text = gray ? '보고 없음' : m.on ? '켜짐' : m.afterglow ? '잔광' : '꺼짐';
    if (!gray && m.mismatch) text = '불일치';
    else if (!gray && m.pending) text = m.pendingState === 'timeout' ? '무응답' : '명령 대기';
    const cls = gray ? 'stale' : m.on ? 'on' : m.pending ? (m.pendingState === 'timeout' ? 'timeout' : 'pending') : '';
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
    return '화면 연결만 끊겼습니다. 벨트가 지금 어떤지는 이 화면으로 알 수 없어요.';
  }
  if (snap.noHap) return '벨트 펌웨어가 모터 보고(HAP)를 지원하지 않아 켜짐을 표시하지 않습니다.';
  if (snap.stale && snap.mode === 'live' && snap.connected) return `벨트 보고가 오래됐습니다. 지금 표시는 믿을 수 없어요. (마지막 보고 ${freshness(snap)})`;
  if (snap.mismatch) return '복귀 안내 방향의 모터가 보고에서 확인되지 않습니다.';
  if (snap.mode === 'live' && snap.pendingState === 'timeout') return '명령을 보냈지만 벨트 보고가 없습니다.';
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

  const now_ = describeNow(snap);
  setText('nowTitle', now_.title);
  setText('nowSub', now_.sub);
  const idx = { IDLE: 0, RECORDING: 1, RETURNING: 2, ARRIVED: 3, NO_ROUTE: 4 }[snap.phase];
  $('phaseSteps').querySelectorAll('li').forEach((li, i) => {
    if (i === idx && !snap.phaseStale) li.setAttribute('aria-current', 'step');
    else li.removeAttribute('aria-current');
  });
  setText('phaseNote', snap.phaseStale ? `이전 단계(${PHASE_LABEL[snap.phase] || snap.phase}). 새 보고를 기다리는 중` : snap.phase === 'NO_ROUTE' ? '갈 수 있는 길이 없어요 · 구조 요청 필요' : '');

  const g = snap.guide;
  setText('guideMeta', g && g.dir >= 0 && g.dir <= 7
    ? [`가야 할 쪽 ${DIR_NAME[g.dir]}`, g.wp != null ? `경유점 ${g.wp}` : null, g.remain != null ? `남은 ${g.remain.toFixed(1)} m` : null].filter(Boolean).join(' · ')
    : '');

  const lit = snap.motors.filter((m) => m.on);
  setText('devFacts', [
    `단계 코드: ${snap.phaseRaw || snap.phase}`,
    `HAP 마스크: ${snap.lastHap ? `0x${snap.lastHap.hex}` : '없음'}${lit.length ? ` (켜짐 ${lit.map((m) => `${m.id} ${MOTOR_NAMES[m.id]}`).join(', ')})` : ''}`,
    `RTT: ${snap.showRtt && snap.rttCount ? `중앙 ${snap.rttMedian.toFixed(0)} ms · 최대 ${snap.rttMax.toFixed(0)} ms · 편도 추정 ${(snap.rttMedian / 2).toFixed(0)} ms` : '없음'}`,
    `BLE: ${lastBleStatus || '-'}`,
  ].join('\n'));

  const warning = banner.pick(statusWarning(snap), now);
  setText('warnBanner', warning);
  $('warnBanner').classList.toggle('hidden', !warning);

  // 조작 단추: 사용할 수 없을 땐 이유를 보여 준다
  const can = commandsAvailable();
  document.querySelectorAll('[data-cmd]').forEach((b) => { if (b.disabled === can) b.disabled = !can; });
  cal.setAvailable(can);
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

  belt.applySnapshot(snap, now);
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
  $('btnPresent').textContent = on ? '작은 화면' : '큰 화면';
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
    warn('저장할 녹화가 없습니다. 연결하거나 시뮬레이션을 시작한 뒤 저장하세요');
    return;
  }
  const blob = new Blob([text], { type: 'application/jsonl' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'come-back-home-log.jsonl';
  a.click();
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
new ResizeObserver((es) => {
  const st = document.querySelector('.stage');
  if (es[0].contentRect.width < 760) st.setAttribute('data-narrow', '');
  else st.removeAttribute('data-narrow');
}).observe(document.querySelector('.stage-view'));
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
