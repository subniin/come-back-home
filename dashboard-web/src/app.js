import { createBanner } from './banner.js';
import { createBleLink } from './ble.js';
import { createBelt3d } from './belt3d.js';
import { createPlayer, createRecorder, createSimulator, readRecording } from './replay.js';
import { createStore, MOTOR_NAMES } from './store.js';

const store = createStore();
const recorder = createRecorder();
const belt = createBelt3d(document.getElementById('beltCanvas'));
const timeline = document.getElementById('timeline');
const pathCanvas = document.getElementById('pathCanvas');
const motorList = document.getElementById('motorList');
const logView = document.getElementById('logView');
const warnBanner = document.getElementById('warnBanner');

let player = null;
let sim = null;
let replayRecords = [];
let replaySource = 'unknown';
const banner = createBanner();

const ble = createBleLink({
  onLine(line, recvAt) {
    if (store.state.mode !== 'live') return;
    recorder.add(line, recvAt);
    store.onLine(line, recvAt);
  },
  onStatus(text) {
    document.getElementById('connChip').textContent = text;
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
    warn(`명령 전송 실패: ${err.message || err}`);
  },
});

function setMode(mode) {
  store.setMode(mode);
  store.resetSession();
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
  };
}

async function sendCommand(cmd) {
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

function phaseLabel(name) {
  return { RECORDING: '기록 중', RETURNING: '복귀 중', ARRIVED: '도착', NO_ROUTE: '경로 없음' }[name] || '대기';
}

function drawTimeline(snap) {
  const ctx = timeline.getContext('2d');
  const w = timeline.clientWidth;
  const h = timeline.clientHeight;
  timeline.width = w;
  timeline.height = h;
  ctx.fillStyle = '#0b1014';
  ctx.fillRect(0, 0, w, h);
  const now = performance.now();
  const left = 36;
  ctx.font = '12px sans-serif';
  for (let i = 0; i < 8; i++) {
    const y = 8 + i * ((h - 16) / 8);
    ctx.fillStyle = '#9ca3af';
    ctx.fillText(String(i), 8, y + 12);
    ctx.strokeStyle = '#243140';
    ctx.strokeRect(left, y, w - left - 8, 14);
  }
  if (!snap.reportOk && snap.hapHistory.length === 0) return;
  const hist = snap.hapHistory;
  for (let i = 0; i < hist.length; i++) {
    const a = hist[i];
    const b = hist[i + 1] || { recvAt: now, mask: a.mask };
    const x1 = left + ((a.recvAt - (now - 5000)) / 5000) * (w - left - 8);
    const x2 = left + ((b.recvAt - (now - 5000)) / 5000) * (w - left - 8);
    for (let m = 0; m < 8; m++) {
      if (a.mask & (1 << m)) {
        const y = 8 + m * ((h - 16) / 8);
        ctx.fillStyle = snap.stale ? '#6b7280' : '#ff3b30';
        ctx.fillRect(Math.max(left, x1), y, Math.max(2, x2 - x1), 14);
      }
    }
  }
}

function drawPath(snap) {
  const ctx = pathCanvas.getContext('2d');
  const w = pathCanvas.clientWidth;
  const h = pathCanvas.clientHeight;
  pathCanvas.width = w;
  pathCanvas.height = h;
  ctx.fillStyle = '#0b1014';
  ctx.fillRect(0, 0, w, h);
  const pts = snap.steps;
  if (pts.length) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of pts) {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    }
    const spanX = Math.max(maxX - minX, 5);
    const spanY = Math.max(maxY - minY, 5);
    const pad = 24;
    const scale = Math.min((w - 2 * pad) / spanX, (h - 2 * pad) / spanY);
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    ctx.strokeStyle = '#e5e7eb';
    ctx.lineWidth = 2;
    ctx.beginPath();
    pts.forEach((p, i) => {
      const x = w / 2 + (p.x - cx) * scale;
      const y = h / 2 - (p.y - cy) * scale;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    const last = pts[pts.length - 1];
    ctx.fillStyle = '#f59e0b';
    ctx.beginPath();
    ctx.arc(w / 2 + (last.x - cx) * scale, h / 2 - (last.y - cy) * scale, 5, 0, Math.PI * 2);
    ctx.fill();
  }
  if (snap.guide && snap.guide.dir >= 0 && snap.guide.dir <= 7) {
    const cx = w - 36;
    const cy = 36;
    const r = 22;
    const rad = (snap.guide.dir * 45 * Math.PI) / 180;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rad);
    ctx.fillStyle = '#f59e0b';
    ctx.beginPath();
    ctx.moveTo(0, -r);
    ctx.lineTo(r * 0.55, r * 0.6);
    ctx.lineTo(0, r * 0.25);
    ctx.lineTo(-r * 0.55, r * 0.6);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    ctx.fillStyle = '#c5ced6';
    ctx.font = '12px sans-serif';
    ctx.fillText('몸 기준', w - 78, 68);
  }
}

function renderMotors(snap) {
  motorList.innerHTML = snap.motors.map((m) => {
    const cls = [
      m.stale ? 'stale' : m.on ? 'on' : 'off',
      m.pending ? (m.pendingState === 'timeout' ? 'timeout' : 'pending') : '',
    ].join(' ');
    const state = m.stale ? '오래됨/회색' : m.on ? 'ON 켜짐' : m.afterglow ? '잔광' : 'OFF 꺼짐';
    const extra = m.pending ? (m.pendingState === 'timeout' ? ' · 무응답' : ' · 명령 대기') : '';
    const mis = m.mismatch ? ' · 불일치' : '';
    return `<li class="${cls}"><b>${m.id} ${m.name}</b><br>${state}${extra}${mis}</li>`;
  }).join('');
}

function render() {
  const now = performance.now();
  const snap = store.snapshot(now);
  const badge = document.getElementById('sourceBadge');
  badge.className = `badge ${snap.badge.id.toLowerCase()}`;
  document.getElementById('badgeLabel').textContent = snap.badge.label;
  document.getElementById('badgeNote').textContent = snap.badge.note;

  if (store.state.mode === 'live') {
    document.getElementById('connChip').textContent = snap.connected
      ? '연결됨'
      : snap.connecting
        ? '재연결 중'
        : '연결 안 됨';
  } else if (store.state.mode === 'sim') {
    document.getElementById('connChip').textContent = 'SIM · 벨트 없음';
  } else {
    document.getElementById('connChip').textContent = 'REPLAY · 벨트 없음';
  }
  document.getElementById('freshChip').textContent = snap.freshnessText;
  const rttChip = document.getElementById('rttChip');
  if (!snap.showRtt) {
    rttChip.textContent = '';
    rttChip.classList.add('hidden');
  } else {
    rttChip.classList.remove('hidden');
    rttChip.textContent = snap.rttCount
      ? `RTT 중앙 ${snap.rttMedian.toFixed(0)} ms · 최대 ${snap.rttMax.toFixed(0)} ms · 편도 추정 ${(snap.rttMedian / 2).toFixed(0)} ms`
      : 'RTT 없음';
  }
  document.getElementById('phaseChip').textContent = snap.phaseStale
    ? `이전 단계 · ${phaseLabel(snap.phase)} · ${snap.phase}`
    : `${phaseLabel(snap.phase)} · ${snap.phase}`;

  const lit = snap.motors.filter((m) => m.on);
  document.getElementById('litNow').textContent = lit.length
    ? `켜짐: ${lit.map((m) => `${m.id} ${m.name}`).join(', ')}`
    : '켜짐: 없음';
  document.getElementById('estLabel').textContent = `추정 라벨: ${snap.estimated.text}`;
  document.getElementById('guideMeta').textContent = snap.guide
    ? [
        snap.guide.wp != null ? `경유점 ${snap.guide.wp}` : null,
        snap.guide.remain != null ? `남은 ${snap.guide.remain.toFixed(1)} m` : null,
        `방향 ${snap.guide.dir}`,
      ].filter(Boolean).join(' · ')
    : '경유점 · 남은 거리 없음';

  let warning = '';
  if (snap.mode === 'live' && snap.disconnected && snap.hadConnected) {
    warning = '화면 연결만 끊김. 벨트 동작 여부는 이 화면으로 알 수 없음.';
  } else if (snap.noHap) warning = 'HAP 미지원(구 펌웨어). 명령으로 모터를 칠하지 않습니다.';
  else if (snap.stale && snap.mode === 'live' && snap.connected) warning = `보고가 오래됐습니다. ${snap.freshnessText}`;
  else if (snap.mismatch) warning = '불일치: 복귀 안내 방향이 HAP에서 확인되지 않습니다.';
  else if (snap.mode === 'live' && snap.pendingState === 'timeout') warning = '무응답: 명령 후 HAP 보고가 없습니다.';
  const shown = banner.pick(warning, now);
  warnBanner.textContent = shown;
  warnBanner.classList.toggle('hidden', !shown);

  belt.applySnapshot(snap);
  belt.render();
  drawTimeline(snap);
  drawPath(snap);
  renderMotors(snap);
  logView.textContent = snap.log.join('\n');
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

document.getElementById('btnConnect').onclick = async () => {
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
document.getElementById('btnDisconnect').onclick = async () => {
  await ble.disconnect();
  store.onDisconnect();
};
document.getElementById('btnSim').onclick = () => {
  stopReplay();
  stopSim();
  ble.disconnect();
  setMode('sim');
  store.onConnect();
  recorder.setSource('sim');
  sim = createSimulator(feedFrom('sim'));
  sim.start();
};
document.getElementById('btnPresent').onclick = () => {
  document.body.classList.toggle('present');
};
document.querySelectorAll('[data-cmd]').forEach((btn) => {
  btn.onclick = () => sendCommand(btn.getAttribute('data-cmd'));
});
document.getElementById('btnSimStep').onclick = () => {
  const h = document.getElementById('simHead').value || '0';
  const n = document.getElementById('simN').value || '1';
  sendCommand(`SIM STEP ${h} ${n}`);
};
document.getElementById('btnSimHead').onclick = () => {
  const h = document.getElementById('simHead').value || '0';
  sendCommand(`SIM HEAD ${h}`);
};
const dirRow = document.getElementById('dirRow');
for (let i = 0; i < 8; i++) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = `DIR ${i}`;
  b.onclick = () => sendCommand(`DIR ${i}`);
  dirRow.appendChild(b);
}
const off = document.createElement('button');
off.type = 'button';
off.textContent = 'OFF';
off.onclick = () => sendCommand('OFF');
dirRow.appendChild(off);

document.getElementById('btnSave').onclick = () => {
  const blob = new Blob([recorder.toJsonl()], { type: 'application/jsonl' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'come-back-home-log.jsonl';
  a.click();
};
document.getElementById('replayFile').onchange = async (ev) => {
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
document.getElementById('btnReplay').onclick = () => {
  if (!replayRecords.length) {
    warn('재생할 JSONL이 없습니다');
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
document.getElementById('btnReplayStop').onclick = () => {
  stopReplay();
};
document.getElementById('cameraDelay').onchange = (ev) => {
  const v = ev.target.value === '' ? null : Number(ev.target.value);
  store.setCameraDelay(Number.isFinite(v) ? v : null);
  document.getElementById('cameraDelayView').textContent =
    store.state.cameraDelayMs == null ? '카메라 측정값: 없음' : `카메라 측정값: ${store.state.cameraDelayMs} ms`;
};

window.addEventListener('resize', () => belt.resize());
window.__cbh = {
  store,
  belt,
  MOTOR_NAMES,
  snapshot: () => store.snapshot(performance.now()),
};

belt.resize();
render();
