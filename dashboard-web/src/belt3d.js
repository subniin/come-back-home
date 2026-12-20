import * as THREE from '../vendor/three.module.min.js';
import { GLTFLoader } from '../vendor/GLTFLoader.js';
import { AFTERGLOW_MS } from './store.js';

/** 3D 벨트: assets/belt.glb(model/build_belt.py가 만든다)를 읽고 HAP 상태만 입힌다. */
export const STAGE_NAMES = ['앞', '오른앞', '오른쪽', '오른뒤', '뒤', '왼뒤', '왼쪽', '왼앞'];
export const DEFAULT_PITCH = 52;
const MIN_PITCH = 34;
const MAX_PITCH = 82;
const WAVE_Y = 0.2;
const WAVE_PERIOD = 300;
const WAVE_COUNT = 3;
const LABEL_OUT = 0.34;
const LABEL_Y = 0.04;

const ON_RED = new THREE.Color(0xff2d20);
const HOUSE_ON = new THREE.Color(0x4a0d08);
const HOUSE_RED = new THREE.Color(0xff4a3d);
const LENS_OFF = new THREE.Color(0x1b2027);
const STALE_TINT = new THREE.Color(0x5c636c);
const PENDING = 0xf2b53a;
const TIMEOUT = 0xff8a2b;

const reduceMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function glowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,90,70,0.85)');
  grad.addColorStop(0.35, 'rgba(255,50,35,0.28)');
  grad.addColorStop(1, 'rgba(255,40,30,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

/** 반사가 있는 재질이 어두운 배경에서도 윤곽을 갖도록 만드는 작업실 환경. 외부 파일 없음. */
function makeEnvironment(renderer) {
  const env = new THREE.Scene();
  const geo = new THREE.SphereGeometry(20, 32, 16);
  const colors = [];
  const pos = geo.attributes.position;
  const top = new THREE.Color(0x9fb0c4);
  const mid = new THREE.Color(0x39444f);
  const bot = new THREE.Color(0x10151b);
  for (let i = 0; i < pos.count; i++) {
    const t = pos.getY(i) / 20;
    const c = t > 0 ? mid.clone().lerp(top, t) : mid.clone().lerp(bot, -t);
    colors.push(c.r, c.g, c.b);
  }
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  env.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide })));
  const panel = (x, y, z, w, h, s) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(s, s, s * 1.04), side: THREE.DoubleSide }));
    m.position.set(x, y, z);
    m.lookAt(0, 0, 0);
    env.add(m);
  };
  panel(-8, 11, 9, 9, 6, 7);
  panel(9, 7, -8, 8, 5, 5);
  panel(0, 4, 13, 12, 2.2, 2.5);
  const pm = new THREE.PMREMGenerator(renderer);
  const tex = pm.fromScene(env, 0.03).texture;
  pm.dispose();
  return tex;
}

export function createBelt3d(canvas, labelLayer, { onLoad, onError } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'default' });
  renderer.setClearColor(0x0a0e13, 1);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  const scene = new THREE.Scene();
  scene.environment = makeEnvironment(renderer);
  scene.environmentIntensity = 1.25;
  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 60);

  scene.add(new THREE.HemisphereLight(0xdde6f0, 0x2a3038, 1.2));
  const key = new THREE.DirectionalLight(0xfff4e6, 2.8);
  key.position.set(-3, 6, 4);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0xb9cdea, 1.5);
  rim.position.set(3, 3, -5);
  scene.add(rim);
  // 카메라 쪽에서 비추는 보조광: 돌려 보아도 가까운 면이 어둡게 가라앉지 않는다
  const fill = new THREE.DirectionalLight(0xe6eef8, 1.4);
  scene.add(fill, fill.target);

  // 바닥: 벨트가 허공에 뜬 것처럼 보이지 않게 하는 옅은 원판
  const floorTex = (() => {
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(128, 128, 20, 128, 128, 128);
    grad.addColorStop(0, 'rgba(120,140,165,0.17)');
    grad.addColorStop(0.7, 'rgba(120,140,165,0.06)');
    grad.addColorStop(1, 'rgba(120,140,165,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 256, 256);
    return new THREE.CanvasTexture(c);
  })();
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(4.6, 4.6), new THREE.MeshBasicMaterial({ map: floorTex, transparent: true, depthWrite: false }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.3;
  scene.add(floor);

  const motors = [];
  for (let k = 0; k < 8; k++) motors.push({ k, node: null, house: null, lens: null, center: new THREE.Vector3(), out: new THREE.Vector3(0, 0, -1) });
  const waveGeo = new THREE.RingGeometry(0.93, 1, 72);
  waveGeo.rotateX(-Math.PI / 2);
  const markGeo = new THREE.RingGeometry(0.2, 0.235, 48);
  markGeo.rotateX(-Math.PI / 2);
  const glowTex = glowTexture();
  const fx = motors.map(() => {
    const rings = [];
    for (let j = 0; j < WAVE_COUNT; j++) {
      const m = new THREE.Mesh(waveGeo, new THREE.MeshBasicMaterial({ color: 0xff3b2e, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
      m.visible = false;
      m.renderOrder = 5;
      scene.add(m);
      rings.push(m);
    }
    const mark = new THREE.Mesh(markGeo, new THREE.MeshBasicMaterial({ color: PENDING, transparent: true, depthWrite: false }));
    mark.visible = false;
    mark.renderOrder = 4;
    scene.add(mark);
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    glow.visible = false;
    glow.renderOrder = 6;
    scene.add(glow);
    return { rings, mark, glow };
  });

  // ---- HTML 번호표: 3D 위치를 화면에 투영해 따라다닌다 ----
  const labels = motors.map(({ k }) => {
    const el = document.createElement('div');
    el.className = 'mlabel';
    el.innerHTML = `<b>${k}</b><span>${STAGE_NAMES[k]}</span><em></em>`;
    labelLayer.appendChild(el);
    return el;
  });

  // ---- 시점 ----
  const view = { yaw: 0, pitch: DEFAULT_PITCH, dist: 9 };
  let tween = null;
  let beltRx = 1.05;
  let beltRz = 0.85;

  function placeCamera() {
    const yaw = THREE.MathUtils.degToRad(view.yaw);
    const pitch = THREE.MathUtils.degToRad(view.pitch);
    camera.position.set(Math.sin(yaw) * Math.cos(pitch) * view.dist, Math.sin(pitch) * view.dist, Math.cos(yaw) * Math.cos(pitch) * view.dist);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    fill.position.copy(camera.position).multiplyScalar(0.9).add(new THREE.Vector3(0, 2, 0));
  }

  /** 기본 시점에서 번호표와 띠 전체가 여백 안에 들어오는 거리를 구한다. */
  function fit() {
    const w = canvas.clientWidth || 320;
    const h = canvas.clientHeight || 320;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    const lw = labels[0].offsetWidth || 56;
    const lh = labels[0].offsetHeight || 44;
    const padX = (lw / 2 + 12) / w * 2;
    const padY = (lh / 2 + 12 + 8) / h * 2;
    const limX = 1 - padX;
    const limY = 1 - padY;
    const pts = [];
    for (const m of motors) {
      if (!m.node) continue;
      pts.push(new THREE.Vector3(m.center.x + m.out.x * LABEL_OUT, LABEL_Y, m.center.z + m.out.z * LABEL_OUT));
    }
    for (let a = 0; a < 360; a += 10) {
      const r = THREE.MathUtils.degToRad(a);
      for (const y of [-0.16, 0.16]) pts.push(new THREE.Vector3(Math.sin(r) * beltRx, y, Math.cos(r) * beltRz));
    }
    const savedYaw = view.yaw;
    const savedPitch = view.pitch;
    view.yaw = 0;
    view.pitch = DEFAULT_PITCH;
    let dist = 9;
    for (let it = 0; it < 8; it++) {
      view.dist = dist;
      placeCamera();
      let worst = 0.01;
      for (const p of pts) {
        const v = p.clone().project(camera);
        worst = Math.max(worst, Math.abs(v.x) / limX, Math.abs(v.y) / limY);
      }
      dist *= worst;
    }
    view.yaw = savedYaw;
    view.pitch = savedPitch;
    view.dist = dist;
    placeCamera();
  }

  function setView(yaw, pitch) {
    view.yaw = yaw;
    view.pitch = THREE.MathUtils.clamp(pitch, MIN_PITCH, MAX_PITCH);
    placeCamera();
  }

  function resetView() {
    if (reduceMotion()) {
      setView(0, DEFAULT_PITCH);
      return;
    }
    const from = { yaw: ((view.yaw + 180) % 360 + 360) % 360 - 180, pitch: view.pitch };
    tween = { t0: performance.now(), from, dur: 320 };
  }

  let drag = null;
  canvas.style.touchAction = 'pan-y';
  canvas.addEventListener('pointerdown', (e) => {
    drag = { x: e.clientX, y: e.clientY, yaw: view.yaw, pitch: view.pitch, moved: false, id: e.pointerId };
    tween = null;
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (!drag.moved && Math.abs(dx) < 4 && Math.abs(dy) < 4) return;
    if (!drag.moved) {
      drag.moved = true;
      canvas.setPointerCapture(e.pointerId);
    }
    setView(drag.yaw - dx * 0.45, drag.pitch + dy * 0.25);
    canvas.dispatchEvent(new CustomEvent('viewchange'));
  });
  const endDrag = () => { drag = null; };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('dblclick', () => { resetView(); canvas.dispatchEvent(new CustomEvent('viewchange')); });
  canvas.tabIndex = 0;
  canvas.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 30 : 12;
    if (e.key === 'ArrowLeft') setView(view.yaw - step, view.pitch);
    else if (e.key === 'ArrowRight') setView(view.yaw + step, view.pitch);
    else if (e.key === 'ArrowUp') setView(view.yaw, view.pitch - 6);
    else if (e.key === 'ArrowDown') setView(view.yaw, view.pitch + 6);
    else if (e.key === 'Home' || e.key === '0') resetView();
    else return;
    e.preventDefault();
    canvas.dispatchEvent(new CustomEvent('viewchange'));
  });

  // ---- 모델 로드 ----
  const state = { status: 'loading', error: '' };
  const ready = new Promise((resolve) => {
    new GLTFLoader().load(
      new URL('../assets/belt.glb', import.meta.url).href,
      (gltf) => {
        scene.add(gltf.scene);
        gltf.scene.updateMatrixWorld(true);
        for (const m of motors) {
          const node = gltf.scene.getObjectByName(`motor_${m.k}`);
          const led = gltf.scene.getObjectByName(`motor_${m.k}_led`);
          if (!node || !led) throw new Error(`motor_${m.k} 노드가 모델에 없습니다`);
          m.node = node;
          m.house = node.material;
          m.lens = led.material;
          m.houseBase = m.house.color.clone();
          m.lensBase = m.lens.color.clone();
          m.lens.emissive = new THREE.Color(0x000000);
          m.house.emissive = new THREE.Color(0x000000);
          node.getWorldPosition(m.center);
          const o = node.userData.outward || [m.center.x, 0, m.center.z];
          m.out.set(o[0], 0, o[2]).normalize();
          m.top = m.center.clone().add(m.out.clone().multiplyScalar((node.userData.top_offset || 0.1)));
          beltRx = Math.max(beltRx, Math.abs(m.center.x) + 0.12);
          beltRz = Math.max(beltRz, Math.abs(m.center.z) + 0.12);
        }
        state.status = 'ok';
        fit();
        if (onLoad) onLoad();
        resolve(true);
      },
      undefined,
      (err) => {
        state.status = 'error';
        state.error = String((err && err.message) || err || '모델을 읽지 못했습니다');
        if (onError) onError(state.error);
        resolve(false);
      },
    );
  }).catch((err) => {
    state.status = 'error';
    state.error = String((err && err.message) || err);
    if (onError) onError(state.error);
  });

  function resize() {
    const w = canvas.clientWidth || 320;
    const h = canvas.clientHeight || 320;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    fit();
  }

  // ---- HAP 상태 반영 ----
  const track = motors.map(() => ({ onAt: null, offAt: null, wasOn: false, on: false, glow: false }));

  function applySnapshot(snap, now) {
    for (let i = 0; i < 8; i++) {
      const m = snap.motors[i];
      const t = track[i];
      const gray = !!(m.stale || snap.noHap || snap.disconnected);
      const on = !gray && m.on;
      const glow = !gray && !m.on && m.afterglow;
      if (on && !t.wasOn) t.onAt = now;
      if (!on && t.wasOn) t.offAt = now;
      t.wasOn = on;
      t.on = on;
      t.glow = glow;
      t.gray = gray;
      t.pending = !gray && m.pending ? m.pendingState : null;
      t.mismatch = !gray && m.mismatch;
      const el = labels[i];
      el.dataset.state = gray ? 'stale' : on ? 'on' : glow ? 'glow' : 'off';
      const note = el.querySelector('em');
      const text = m.mismatch ? '불일치' : m.pending ? (m.pendingState === 'timeout' ? '무응답' : '대기') : '';
      if (note.textContent !== text) note.textContent = text;
      el.dataset.note = text ? (m.pendingState === 'timeout' || m.mismatch ? 'warn' : 'wait') : '';
    }
  }

  const tmp = new THREE.Vector3();

  function updateVisuals(now) {
    for (let i = 0; i < 8; i++) {
      const m = motors[i];
      const t = track[i];
      const f = fx[i];
      if (!m.node) continue;
      let k = 0;                                  // 0..1 발광 세기
      if (t.on) k = 1;
      else if (t.glow && t.offAt != null) k = Math.max(0, 1 - (now - t.offAt) / AFTERGLOW_MS);
      else if (t.glow) k = 0.5;
      // 발광
      m.lens.emissive.copy(ON_RED).multiplyScalar(k * 3.2);
      m.lens.color.copy(m.lensBase).lerp(ON_RED, k * 0.5);
      m.house.emissive.copy(HOUSE_ON).multiplyScalar(k * 1.6);
      if (t.gray) {
        m.house.color.copy(m.houseBase).lerp(STALE_TINT, 0.55);
        m.lens.color.copy(LENS_OFF);
      } else {
        m.house.color.copy(m.houseBase).lerp(HOUSE_RED, k * 0.62);
      }
      // 파동: 보고된 ON 동안과 잔광 안에서만. 켜진 시각부터 시작한다.
      const live = k > 0;
      for (let j = 0; j < WAVE_COUNT; j++) {
        const ring = f.rings[j];
        if (!live || reduceMotion()) {
          ring.visible = false;
          continue;
        }
        const born = (t.onAt ?? now) + j * (WAVE_PERIOD / WAVE_COUNT);
        const age = now - born;
        if (age < 0) {
          ring.visible = false;
          continue;
        }
        const phase = (age % WAVE_PERIOD) / WAVE_PERIOD;
        const ease = 1 - (1 - phase) * (1 - phase);
        const s = 0.12 + 0.24 * ease;
        ring.visible = true;
        ring.position.set(m.center.x, WAVE_Y, m.center.z);
        ring.scale.set(s, 1, s);
        ring.material.opacity = (1 - phase) * 0.85 * k;
      }
      if (live) {
        f.glow.visible = true;
        f.glow.position.copy(m.top);
        f.glow.scale.setScalar(0.42 + 0.1 * k);
        f.glow.material.opacity = 0.8 * k;
      } else {
        f.glow.visible = false;
      }
      // 명령 대기 / 무응답 / 불일치 표식 (노랑·주황, 빨강 아님)
      if (t.pending || t.mismatch) {
        f.mark.visible = true;
        f.mark.position.set(m.center.x, WAVE_Y - 0.02, m.center.z);
        f.mark.scale.setScalar(t.pending === 'timeout' || t.mismatch ? 1.35 : 1.2);
        f.mark.material.color.setHex(t.pending === 'timeout' || t.mismatch ? TIMEOUT : PENDING);
        f.mark.material.opacity = 0.95;
      } else {
        f.mark.visible = false;
      }
    }
  }

  function updateLabels() {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    for (let i = 0; i < 8; i++) {
      const m = motors[i];
      if (!m.node) {
        labels[i].style.visibility = 'hidden';
        continue;
      }
      tmp.copy(m.center).addScaledVector(m.out, LABEL_OUT);
      tmp.y += LABEL_Y;
      tmp.project(camera);
      // 돌려 보는 동안에도 번호표가 화면 밖으로 잘리지 않게 가장자리에서 멈춘다
      const el = labels[i];
      const hw = el.offsetWidth / 2 + 6;
      const hh = el.offsetHeight / 2 + 6;
      const x = Math.min(w - hw, Math.max(hw, ((tmp.x + 1) / 2) * w));
      const y = Math.min(h - hh, Math.max(hh, ((1 - tmp.y) / 2) * h));
      el.style.visibility = 'visible';
      el.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
    }
  }

  function render(now = performance.now()) {
    if (tween) {
      const u = Math.min(1, (now - tween.t0) / tween.dur);
      const e = 1 - Math.pow(1 - u, 3);
      setView(tween.from.yaw * (1 - e), tween.from.pitch + (DEFAULT_PITCH - tween.from.pitch) * e);
      if (u >= 1) tween = null;
    }
    updateVisuals(now);
    renderer.render(scene, camera);
    updateLabels();
  }

  placeCamera();
  resize();
  return {
    resize,
    applySnapshot,
    render,
    resetView,
    setView,
    state,
    ready,
    view,
    /** 화면 확인용: 모터 라벨의 화면 위치 */
    labelRects: () => labels.map((el) => el.getBoundingClientRect()),
    isDefaultView: () => Math.abs(view.yaw) < 0.5 && Math.abs(view.pitch - DEFAULT_PITCH) < 0.5,
  };
}
