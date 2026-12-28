import * as THREE from '../vendor/three.module.min.js';
import { GLTFLoader } from '../vendor/GLTFLoader.js';
import { AFTERGLOW_MS } from './store.js';

/**
 * 3D 벨트. assets/belt.glb(model/build_d.py가 만든다)를 읽고 HAP 상태만 입힌다.
 * 단위는 미터. 앞 = -Z, 오른쪽 = +X. 기본 시점은 몸 뒤쪽 위(화면 위쪽이 몸의 앞).
 */
export const STAGE_NAMES = ['앞', '오른쪽 앞', '오른쪽', '오른쪽 뒤', '뒤', '왼쪽 뒤', '왼쪽', '왼쪽 앞'];
export const DEFAULT_PITCH = 40;
const MIN_PITCH = 14;
const MAX_PITCH = 80;
const FIT_MARGIN = 10;
const ROOMY = 1.3; // 클수록 벨트가 작게 보인다

const RED = new THREE.Color(0xff2a17);
const HOT = new THREE.Color(0xffe3d6);
const STALE = new THREE.Color(0x2e3034);
// 약한 모터: 채도를 낮춘 어두운 적갈색. 밝은 빨강·발광·빛무리는 목표(강한) 모터만 쓴다
const WEAK = new THREE.Color(0x6a3c3e);
const PENDING = 0xf2b53a;
const TIMEOUT = 0xff8a2b;
const asset = (p) => new URL(`../${p}`, import.meta.url).href;
const reduceMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/* 멀어질수록 흐려지는 그림자. 접촉면은 또렷하고 먼 곳은 부드럽다(시안 D와 같은 계산). */
const PCSS = `
float ign(vec2 p){return fract(52.9829189*fract(dot(p,vec2(.06711056,.00583715))));}
vec2 vogel(int i,float n,float r){float a=float(i)*2.39996323+r;return sqrt((float(i)+.5)/n)*vec2(cos(a),sin(a));}
float pcss(sampler2D m,vec3 c,float size){
  float r=ign(gl_FragCoord.xy)*6.2831853,b=0.,n=0.;
  for(int i=0;i<8;i++){float d=unpackRGBAToDepth(texture2DLodEXT(m,c.xy+vogel(i,8.,r)*size*.05,0.));if(d<c.z){b+=d;n+=1.;}}
  if(n<1.)return 1.;
  float w=clamp((c.z-b/n)*size,.0006,.06),s=0.;
  for(int i=0;i<14;i++)s+=step(c.z,unpackRGBAToDepth(texture2DLodEXT(m,c.xy+vogel(i,14.,r)*w,0.)));
  return s/14.;
}
`;
if (!THREE.ShaderChunk.shadowmap_pars_fragment.includes('float pcss(')) {
  THREE.ShaderChunk.shadowmap_pars_fragment = THREE.ShaderChunk.shadowmap_pars_fragment
    .replace('float getShadow(', PCSS + 'float getShadow(')
    .replace('#if defined( SHADOWMAP_TYPE_PCF )', '#if defined( SHADOWMAP_TYPE_PCF )\nshadow = pcss( shadowMap, shadowCoord.xyz, shadowRadius );\n#elif defined( NEVER_ )');
}

/* NeutralToneMapping은 어두운 색에서 바닥값을 빼서 회색 부품이 검정·남색으로 죽는다. 밝은 쪽만 같은 식으로 누르고 어두운 쪽은 그대로 둔다. */
THREE.ShaderChunk.tonemapping_pars_fragment = THREE.ShaderChunk.tonemapping_pars_fragment.replace('vec3 CustomToneMapping( vec3 color ) { return color; }', `
vec3 CustomToneMapping( vec3 color ) {
  color *= toneMappingExposure;
  float p = max(color.r, max(color.g, color.b));
  if (p < .76) return color;
  float n = 1. - .0576 / (p + .24 - .76);
  color *= n / p;
  return mix(vec3(n), color, 1. / (.15 * (p - n) + 1.));
}`);

/** 재질 이름 -> 색과 성질. 무광 나일론, 반광 플라스틱, 실리콘, 아노다이징 금속을 거칠기와 반사로 구분한다. */
const LOOK = {
  band: { c: 0x989ba0, t: 'web', ns: 1, roughness: 0.82, sheen: 0.35, sheenRoughness: 0.5, sheenColor: 0xb0b0b0, spill: true },
  lining: { c: 0x7c7f84, t: 'mesh', ns: 0.8, roughness: 0.95, spill: true },
  edge: { c: 0x55585c, t: 'tape', ns: 0.7, roughness: 0.75, spill: true },
  thread: { c: 0x909397, roughness: 0.7, spill: true },
  pod: { c: 0x131416, t: 'grain', ns: 0.3, roughness: 0.34, clearcoat: 0.35, clearcoatRoughness: 0.22 },
  puck: { c: 0x191a1c, roughness: 0.5 },
  led: { c: 0x111214, roughness: 0.12 },
  ring: { c: 0x9a9da1, metalness: 1, roughness: 0.32, spill: true },
  box: { c: 0x1b1c1f, t: 'grain', ns: 0.6, roughness: 0.46, spill: true },
  button: { c: 0xa9acb0, roughness: 0.5 },
  buckle: { c: 0x101113, t: 'grain', ns: 0.35, roughness: 0.3, spill: true },
};

/** 부품을 비추는 가상 스튜디오. 벨트 옆면은 위에서 보면 수평선 아래를 비추므로 아래쪽에도 반사판을 둘러 둔다. */
function studio(renderer) {
  const s = new THREE.Scene();
  const g = new THREE.SphereGeometry(20, 32, 24);
  const p = g.attributes.position;
  const col = [];
  const sky = new THREE.Color(0x73777c), ground = new THREE.Color(0x35373a), c = new THREE.Color();
  for (let i = 0; i < p.count; i++) { c.copy(ground).lerp(sky, THREE.MathUtils.smoothstep(p.getY(i) / 20, -0.35, 0.5)); col.push(c.r, c.g, c.b); }
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  s.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide })));
  const card = (x, y, z, w, h, k) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(k, k, k), side: THREE.DoubleSide }));
    m.position.set(x, y, z);
    m.lookAt(0, 0, 0);
    s.add(m);
  };
  card(-6, 9, 4, 8, 5, 6); card(8, 6, 2, 4, 7, 2.4); card(0, 5, -11, 14, 2.5, 2.6); card(0, 4, 12, 12, 2, 1.6);
  // 아래쪽 반사판: 어느 쪽으로 돌려도 하우징 옆면에 밝고 어두운 결이 생긴다
  for (let i = 0; i < 6; i++) { const a = (i + 0.3) * Math.PI / 3; card(Math.sin(a) * 9, -5.5 - (i % 2) * 2, Math.cos(a) * 9, 5, 2.2, 1.5 - (i % 3) * 0.3); }
  const pm = new THREE.PMREMGenerator(renderer);
  const t = pm.fromScene(s, 0.015).texture;
  pm.dispose();
  return t;
}

/** 켜진 모터의 빨간 빛이 옆의 천과 바닥에 번지는 정도. xyz 위치, w 세기. 조명을 8개 늘리는 대신 셰이더에서 더한다. */
const uMotor = { value: Array.from({ length: 8 }, () => new THREE.Vector4()) };
const uCanvas = { value: new THREE.Vector2(1, 1) };
function addSpill(m, floor) {
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uMotor = uMotor;
    sh.uniforms.uCanvas = uCanvas;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vSpill;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvSpill = (modelMatrix * vec4(transformed, 1.)).xyz;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vSpill;\nuniform vec4 uMotor[8];\nuniform vec2 uCanvas;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        for (int i = 0; i < 8; i++) { vec3 q = vSpill - uMotor[i].xyz; float k = 1. + dot(q, q) / .0005; totalEmissiveRadiance += (diffuseColor.rgb + .03) * vec3(1., .035, .015) * uMotor[i].w / (k * k); }`);
    // 빛 웅덩이는 캔버스 네모 가장자리에 닿기 전에 사라진다
    if (floor) sh.fragmentShader = sh.fragmentShader.replace('#include <opaque_fragment>', `
        vec2 e = gl_FragCoord.xy / uCanvas * 2. - 1.;
        diffuseColor.a = smoothstep(.46, .14, length(vSpill.xz)) * smoothstep(1., .5, length(e));
        #include <opaque_fragment>`);
  };
  m.customProgramCacheKey = () => (floor ? 'spill-floor' : 'spill');
}

export function createBelt3d(canvas, labelLayer, { onLoad, onError, accent = 0x7fb0ff } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setClearColor(0, 0);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.CustomToneMapping;
  renderer.toneMappingExposure = 1;
  const scene = new THREE.Scene();
  scene.environment = studio(renderer);
  scene.environmentIntensity = 0.8;
  const camera = new THREE.PerspectiveCamera(18, 1, 0.05, 20);

  // 열쇠 조명: 왼쪽 위, 보는 사람 쪽에서 비스듬히. 그림자가 오른쪽 뒤로 떨어져 띠의 높이가 읽힌다
  const sun = new THREE.DirectionalLight(0xfffaf3, 4.4);
  sun.position.set(-0.75, 1.25, 0.5);
  sun.castShadow = true;
  const sc = sun.shadow.camera;
  sc.left = sc.bottom = -0.3; sc.right = sc.top = 0.3; sc.near = 0.8; sc.far = 2.4;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 0.0004;
  sun.shadow.radius = 0.14;
  scene.add(sun, sun.target);
  // 가장자리 빛: 짙은 바탕에서 띠 윗단이 묻히지 않게
  const rim = new THREE.DirectionalLight(0xf4f2ef, 1.1);
  rim.position.set(0.5, 0.6, -1.2);
  scene.add(rim);

  // 바닥: 빛을 실제로 받는 면이라 그림자가 보인다. 바깥으로 갈수록 투명해져 페이지 바탕과 이어진다
  const flat = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const floorMat = new THREE.MeshStandardMaterial({ color: 0x1b1d21, roughness: 0.8, transparent: true, depthWrite: false });
  addSpill(floorMat, true);
  const floor = new THREE.Mesh(flat, floorMat);
  floor.scale.set(1.2, 1, 1.2);
  floor.receiveShadow = true;
  floor.position.y = -0.0004;
  floor.renderOrder = -2;
  scene.add(floor);
  const aoTex = new THREE.TextureLoader().load(asset('tex/shadow.png'));
  const ao = new THREE.Mesh(flat, new THREE.MeshBasicMaterial({ map: aoTex, transparent: true, opacity: 0.85, depthWrite: false, toneMapped: false }));
  ao.scale.set(1.2, 1, 1.2);
  ao.renderOrder = -1;
  scene.add(ao);

  // 고리 가운데 안내 화살표: GUIDE 방향(강조색). 빨강이 아니고 HAP와도 무관하다
  const arrow = new THREE.Group();
  const am = new THREE.MeshBasicMaterial({ color: accent, toneMapped: false });
  const stroke = (x0, y0, x1, y1, w = 0.0052) => {
    const l = Math.hypot(x1 - x0, y1 - y0);
    const s = new THREE.Shape();
    s.absarc(l, 0, w, -Math.PI / 2, Math.PI / 2).absarc(0, 0, w, Math.PI / 2, Math.PI * 1.5);
    const m = new THREE.Mesh(new THREE.ShapeGeometry(s, 24), am);
    m.rotation.z = Math.atan2(y1 - y0, x1 - x0);
    m.position.set(x0, y0, 0);
    arrow.add(m);
  };
  stroke(0, -0.056, 0, 0.056); stroke(-0.031, 0.025, 0, 0.056); stroke(0.031, 0.025, 0, 0.056);
  arrow.position.y = 0.0006;
  arrow.visible = false;
  scene.add(arrow);

  const markGeo = new THREE.RingGeometry(0.85, 1, 48).rotateX(-Math.PI / 2);
  // 켜진 모터 둘레의 빛: 바닥에 번지는 원과 몸체 둘레의 후광. 옆에서 비스듬히 보이는 좌우 모터도 면적이 생긴다
  const glowTex = (() => {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d');
    const r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    r.addColorStop(0, 'rgba(255,48,28,1)'); r.addColorStop(0.45, 'rgba(255,40,24,0.55)'); r.addColorStop(1, 'rgba(255,40,24,0)');
    g.fillStyle = r; g.fillRect(0, 0, 128, 128);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
  })();
  const glowMat = () => new THREE.MeshBasicMaterial({ map: glowTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, opacity: 0 });

  const motors = Array.from({ length: 8 }, (_, k) => ({
    k, ready: false, body: [], puck: [], led: null, center: new THREE.Vector3(), out: new THREE.Vector3(0, 0, -1), bodyOff: null, ledOff: null,
    pool: (() => { const m = new THREE.Mesh(flat, glowMat()); m.visible = false; m.renderOrder = 2; scene.add(m); return m; })(),
    halo: (() => { const m = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, opacity: 0 })); m.visible = false; m.renderOrder = 3; scene.add(m); return m; })(),
    mark: (() => { const m = new THREE.Mesh(markGeo, new THREE.MeshBasicMaterial({ color: PENDING, transparent: true, depthWrite: false, toneMapped: false })); m.visible = false; scene.add(m); return m; })(),
  }));
  const occluders = [];

  // ---- HTML 표시: 방향 이름 4개와 상태 꼬리표 ----
  const words = [0, 2, 4, 6].map((k) => {
    const el = document.createElement('span');
    el.className = 'dir';
    el.textContent = STAGE_NAMES[k];
    el.dataset.k = k;
    labelLayer.appendChild(el);
    return el;
  });
  const chips = motors.map(({ k }) => {
    const el = document.createElement('span');
    el.className = 'chip';
    el.dataset.k = k;
    el.hidden = true;
    labelLayer.appendChild(el);
    return el;
  });

  // ---- 시점 ----
  const view = { yaw: 0, pitch: DEFAULT_PITCH, dist: 1.2 };
  let tween = null;
  let closeView = false;
  let ring = { rx: 0.18, rz: 0.15 };

  function placeCamera() {
    const yaw = THREE.MathUtils.degToRad(view.yaw);
    const pitch = THREE.MathUtils.degToRad(view.pitch);
    camera.position.set(Math.sin(yaw) * Math.cos(pitch) * view.dist, Math.sin(pitch) * view.dist, Math.cos(yaw) * Math.cos(pitch) * view.dist);
    camera.lookAt(0, 0.01, 0);
    camera.updateMatrixWorld();
  }

  const v = new THREE.Vector3();
  const tmpPt = new THREE.Vector3();
  let dirty = true;
  const markDirty = () => { dirty = true; };
  const toScreen = (p, w, h) => { v.copy(p).project(camera); return [((v.x + 1) / 2) * w, ((1 - v.y) / 2) * h]; };
  /** 고리 바깥 r만큼 떨어진 k번 방향의 점 */
  const around = (k, r, y = 0.02) => {
    const m = motors[k];
    return tmpPt.set(m.center.x + m.out.x * r, y, m.center.z + m.out.z * r);
  };

  /** 기본 시점에서 띠와 방향 이름이 캔버스 안에 들어오는 가장 가까운 거리. 위아래 여백을 같게 맞춘다. */
  function fit() {
    const w = canvas.clientWidth || 320;
    const h = canvas.clientHeight || 320;
    camera.aspect = w / h;
    camera.clearViewOffset();
    camera.updateProjectionMatrix();
    const pts = [];
    for (let a = 0; a < 360; a += 10) {
      const r = THREE.MathUtils.degToRad(a);
      for (const y of [0, 0.045]) pts.push(new THREE.Vector3(Math.sin(r) * (ring.rx + 0.012), y, Math.cos(r) * (ring.rz + 0.012)));
      // 켜진 좌우 모터의 바닥 빛이 캔버스 끝에서 잘리지 않게
      if (Math.abs(Math.sin(r)) > 0.9) pts.push(new THREE.Vector3(Math.sin(r) * (ring.rx + 0.058), 0, Math.cos(r) * (ring.rz + 0.058)));
    }
    const saved = { yaw: view.yaw, pitch: view.pitch };
    view.yaw = 0;
    view.pitch = DEFAULT_PITCH;
    const lab = parseFloat(getComputedStyle(labelLayer).fontSize) || 14;
    let dist = 1.2;
    let ext = { y0: 0, y1: h };
    for (let it = 0; it < 14; it++) {
      view.dist = dist;
      placeCamera();
      let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
      for (const p of pts) { const [x, y] = toScreen(p, w, h); x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
      // 방향 이름과 꼬리표 자리(글자 크기 기준)
      x0 -= lab * 2.9; x1 += lab * 2.9; y0 -= lab * 1.7; y1 += lab * 1.5;
      ext = { y0, y1 };
      const halfW = Math.max(w / 2 - x0, x1 - w / 2) + FIT_MARGIN;
      const halfH = (y1 - y0) / 2 + FIT_MARGIN;
      dist *= Math.pow(Math.max(0.05, halfW / (w / 2), halfH / (h / 2)), 0.9);
    }
    // 넓은 화면에서는 꽉 채우지 않고 여백을 둔다. 휴대폰은 이미 작아서 그대로 둔다
    const roomy = w >= 560 ? ROOMY : 1;
    view.dist = dist * roomy;
    camera.setViewOffset(w, h, 0, ((ext.y0 + ext.y1) / 2 - h / 2) / roomy, w, h);
    view.yaw = saved.yaw;
    view.pitch = saved.pitch;
    placeCamera();
  }

  function setView(yaw, pitch) {
    view.yaw = yaw;
    view.pitch = THREE.MathUtils.clamp(pitch, MIN_PITCH, MAX_PITCH);
    placeCamera();
    markDirty();
  }

  function resetView() {
    if (reduceMotion()) { setView(0, DEFAULT_PITCH); return; }
    tween = { t0: performance.now(), from: { yaw: ((view.yaw + 180) % 360 + 360) % 360 - 180, pitch: view.pitch }, dur: 320 };
    markDirty();
  }

  // ---- 끌어서 돌려 보기. 터치는 처음 움직인 방향으로 잠근다: 가로면 회전, 세로면 페이지 스크롤 ----
  let drag = null;
  canvas.style.touchAction = 'pan-y';
  canvas.addEventListener('pointerdown', (e) => {
    drag = { x: e.clientX, y: e.clientY, yaw: view.yaw, pitch: view.pitch, axis: null, id: e.pointerId, touch: e.pointerType !== 'mouse' };
    tween = null;
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (!drag.axis) {
      if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
      drag.axis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
      if (drag.touch && drag.axis === 'y') { drag = null; return; }
      canvas.setPointerCapture(e.pointerId);
    }
    setView(drag.yaw - dx * 0.45, drag.touch ? drag.pitch : drag.pitch + dy * 0.25);
  });
  const endDrag = () => { drag = null; };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('dblclick', resetView);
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
  });

  // ---- 모델 로드 ----
  const texLoader = new THREE.TextureLoader();
  const texCache = {};
  const tex = (name, kind) => {
    const key = `${name}_${kind}`;
    if (texCache[key]) return texCache[key];
    const t = texLoader.load(asset(`tex/${key}.jpg`));
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    if (kind === 'c') t.colorSpace = THREE.SRGBColorSpace;
    return (texCache[key] = t);
  };
  const make = (key, vertexColors) => {
    const { t, ns = 1, c = 0x888888, sheenColor, spill, ...rest } = LOOK[key] || LOOK.pod;
    const m = new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.6, vertexColors, ...rest });
    if (sheenColor) m.sheenColor = new THREE.Color(sheenColor);
    if (t) { if (t !== 'grain') m.map = tex(t, 'c'); m.normalMap = tex(t, 'n'); m.normalScale.set(ns, ns); }
    if (spill) addSpill(m, false);
    m.name = key;
    return m;
  };
  const state = { status: 'loading', error: '' };
  const ready = new GLTFLoader().loadAsync(asset('assets/belt.glb')).then((gltf) => {
    const cache = {};
    gltf.scene.traverse((o) => {
      if (!o.isMesh) return;
      const raw = o.material.name;
      const mt = raw.match(/^(pod|puck|led)_(\d)$/);
      const vc = !!o.geometry.attributes.color;
      o.castShadow = o.receiveShadow = true;
      if (mt) {
        const k = +mt[2];
        o.material = cache[raw] ??= make(mt[1], vc);
        // 몸체(바깥 하우징)는 모터 색을 그대로, 안쪽 패드는 옅게만 칠한다(안쪽이 밝으면 벨트 구멍 안에 빨간 번짐이 떠 보인다)
        if (mt[1] === 'pod' && !motors[k].body.includes(o.material)) motors[k].body.push(o.material);
        if (mt[1] === 'puck' && !motors[k].puck.includes(o.material)) motors[k].puck.push(o.material);
        if (mt[1] === 'led') motors[k].led = o.material;
      } else {
        o.material = cache[`${raw}:${vc}`] ??= make(raw, vc);
      }
      if (/^(box|boxi|b|button|bk|seam)/.test(o.name) || /^(box|button|buckle)$/.test(raw)) occluders.push(o);
    });
    scene.add(gltf.scene);
    gltf.scene.updateMatrixWorld(true);
    let rx = 0, rz = 0;
    for (const m of motors) {
      const node = gltf.scene.getObjectByName(`motor_${m.k}`);
      if (!node || !m.body.length || !m.led) throw new Error(`motor_${m.k} 노드가 모델에 없습니다`);
      const box = new THREE.Box3().setFromObject(node);
      box.getCenter(m.center);
      m.boxCorners = [
        new THREE.Vector3(box.min.x, box.min.y, box.min.z), new THREE.Vector3(box.min.x, box.min.y, box.max.z),
        new THREE.Vector3(box.min.x, box.max.y, box.min.z), new THREE.Vector3(box.min.x, box.max.y, box.max.z),
        new THREE.Vector3(box.max.x, box.min.y, box.min.z), new THREE.Vector3(box.max.x, box.min.y, box.max.z),
        new THREE.Vector3(box.max.x, box.max.y, box.min.z), new THREE.Vector3(box.max.x, box.max.y, box.max.z),
      ];
      const o = node.userData.outward;
      if (o) m.out.set(o[0], 0, o[2]).normalize(); else m.out.set(m.center.x, 0, m.center.z).normalize();
      m.bodyOff = m.body.map((b) => b.color.clone());
      m.puckOff = m.puck.map((b) => b.color.clone());
      m.ledOff = m.led.color.clone();
      m.node = node;
      m.ready = true;
      rx = Math.max(rx, Math.abs(m.center.x));
      rz = Math.max(rz, Math.abs(m.center.z));
    }
    ring = { rx: rx + 0.01, rz: rz + 0.01 };
    state.status = 'ok';
    resize();
    if (onLoad) onLoad();
    return true;
  }).catch((err) => {
    state.status = 'error';
    state.error = String((err && err.message) || err || '모델을 읽지 못했습니다');
    if (onError) onError(state.error);
    return false;
  });

  function resize() {
    const w = canvas.clientWidth || 320;
    const h = canvas.clientHeight || 320;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false);
    renderer.getDrawingBufferSize(uCanvas.value);
    if (!closeView) fit();
    markDirty();
    render();
  }

  // ---- HAP 상태 반영 ----
  const track = motors.map(() => ({ k: 0, gray: false, pending: null, mismatch: false, chip: '' }));
  let guideDir = null;

  /** snap: store.snapshot(). guide: 화살표로 보일 방향(0~7) 또는 null */
  function applySnapshot(snap, now, guide = null) {
    if (guideDir !== guide) { guideDir = guide; markDirty(); }
    let active = 0;
    for (let i = 0; i < 8; i++) {
      const m = snap.motors[i];
      const t = track[i];
      const gray = !!(m.stale || snap.noHap || snap.disconnected);
      const on = !gray && m.on;
      const glow = !gray && !on && m.afterglow;
      const lvl = m.level == null ? 1 : m.level; // 벨트가 보고한 듀티 비율(강함 1, 약함 그보다 작음)
      const weak = on && m.grade === 'weak';
      const glowWeak = glow && (m.glowLevel == null ? 1 : m.glowLevel) < 0.98;
      const k = on ? 1 : glow ? Math.min(1, (m.afterglowLeft || 0) / AFTERGLOW_MS) : 0;
      const pending = !gray && m.pending ? m.pendingState : null;
      const mismatch = !gray && m.mismatch;
      if (t.k !== k || t.gray !== gray || t.weak !== weak || t.glowWeak !== glowWeak || t.lvl !== lvl || t.pending !== pending || t.mismatch !== mismatch) {
        markDirty();
      }
      t.weak = weak;
      t.glowWeak = glowWeak;
      t.k = k;
      t.lvl = lvl;
      t.gray = gray;
      t.pending = pending;
      t.mismatch = mismatch;
      t.chip = on ? (t.weak ? '약함' : '진동 중') : glow ? '잔광' : t.mismatch ? '불일치' : t.pending === 'timeout' ? '무응답' : t.pending ? '명령 대기' : '';
      t.kind = on || glow ? 'on' : t.chip ? 'warn' : '';
      if (t.chip && !t.weak) active++;
    }
    // 여러 개가 함께 켜지면(경로 없음 전체 진동 등) 꼬리표 대신 제목이 말한다
    for (let i = 0; i < 8; i++) {
      const t = track[i];
      const el = chips[i];
      // 약한 모터의 꼬리표는 좁은 화면에서 이웃 꼬리표와 겹치므로 생략한다. 벨트 아래 "양옆 약하게 진동 중" 줄과 제목 부제이 글자로 말한다
      const hideWeak = t.weak && canvas.clientWidth < 560;
      const text = active <= 2 && t.chip && !hideWeak ? `${STAGE_NAMES[i]} ${t.chip}` : '';
      if (el.textContent !== text) el.textContent = text;
      el.hidden = !text;
      el.dataset.kind = t.weak ? 'weak' : t.kind;
    }
  }

  function updateVisuals(now) {
    for (let i = 0; i < 8; i++) {
      const m = motors[i];
      const t = track[i];
      if (!m.ready) continue;
      const wk = t.weak || t.glowWeak; // 보고된 듀티가 낮은 모터
      if (t.gray) {
        m.body.forEach((b, j) => { b.color.copy(m.bodyOff[j]).lerp(STALE, 0.5); b.emissive.setRGB(0, 0, 0); });
        m.puck.forEach((b, j) => { b.color.copy(m.puckOff[j]).lerp(STALE, 0.5); b.emissive.setRGB(0, 0, 0); });
        m.led.color.copy(m.ledOff);
        m.led.emissive.setRGB(0, 0, 0);
      } else if (wk) {
        // 약함: 어두운 적갈색, 발광 없음. 강한 모터와 색 하나가 아니라 밝기·발광·크기가 모두 다르다
        const kk = 0.8 * t.k * t.lvl;
        m.body.forEach((b, j) => { b.color.copy(m.bodyOff[j]).lerp(WEAK, kk); b.emissive.setRGB(0, 0, 0); });
        m.puck.forEach((b, j) => { b.color.copy(m.puckOff[j]).lerp(WEAK, kk * 0.4); b.emissive.setRGB(0, 0, 0); });
        m.led.color.copy(m.ledOff).lerp(HOT, 0.2 * t.k);
        m.led.emissive.copy(HOT).multiplyScalar(0.3 * t.k);
      } else {
        m.body.forEach((b, j) => { b.color.copy(m.bodyOff[j]).lerp(RED, t.k); b.emissive.copy(RED).multiplyScalar(0.3 * t.k); });
        m.puck.forEach((b, j) => { b.color.copy(m.puckOff[j]).lerp(RED, 0.3 * t.k); b.emissive.setRGB(0, 0, 0); });
        m.led.color.copy(m.ledOff).lerp(HOT, t.k);
        m.led.emissive.copy(HOT).multiplyScalar(1.6 * t.k);
      }
      const warn = t.pending || t.mismatch;
      const lit = t.k > 0 && !t.gray && !wk; // 바닥 빛과 빛무리는 목표(강한) 모터만
      m.pool.visible = m.halo.visible = lit;
      uMotor.value[i].set(m.center.x, m.center.y, m.center.z, lit ? 5 * t.k : 0);
      if (lit) {
        // 모터 바깥면이 카메라 반대쪽이면(먼 쪽 모터) 띠가 바닥 빛을 가리므로 고리 안쪽 바닥에 둔다
        // face: 1이면 바깥면이 카메라를 향함, 0이면 옆으로 비스듬함, -1이면 반대쪽. 옆일수록 빛을 크게 해 8개가 비슷하게 보이게 한다
        const cx = camera.position.x - m.center.x, cz = camera.position.z - m.center.z;
        const face = (m.out.x * cx + m.out.z * cz) / (Math.hypot(cx, cz) || 1);
        const off = face < -0.3 ? -0.03 : 0.014;
        const side = face < -0.3 ? 0.6 : 1 - Math.abs(face);
        m.pool.position.set(m.center.x + m.out.x * off, 0.0008, m.center.z + m.out.z * off);
        m.pool.scale.setScalar((0.058 + 0.026 * side)).setY(1);
        m.pool.material.opacity = (0.6 + 0.4 * side) * t.k;
        m.halo.position.set(m.center.x + m.out.x * 0.012, m.center.y, m.center.z + m.out.z * 0.012);
        m.halo.scale.setScalar(0.05);
        m.halo.material.opacity = 0.55 * t.k;
      }
      m.mark.visible = !!warn;
      if (warn) {
        m.mark.position.set(m.center.x, 0.0012, m.center.z);
        m.mark.scale.setScalar(0.03);
        m.mark.material.color.setHex(t.pending === 'timeout' || t.mismatch ? TIMEOUT : PENDING);
      }
    }
    arrow.visible = guideDir != null && motors[0].ready;
    if (arrow.visible) arrow.rotation.set(-Math.PI / 2, 0, -guideDir * Math.PI / 4);
  }

  function place(el, k, r, y, avoid = null) {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const [x, yy] = toScreen(around(k, r, y), w, h);
    const hw = el.offsetWidth / 2;
    const hh = el.offsetHeight / 2;
    let cx = Math.max(hw + 4, Math.min(w - hw - 4, x));
    // 아래 왼쪽의 '원위치' 줄 높이만큼은 비운다
    const tools = canvas.parentElement.querySelector('.belt-tools');
    const floor = h - (tools && tools.offsetHeight && cx - hw < tools.offsetLeft + tools.offsetWidth ? tools.offsetHeight + 6 : 4);
    let cy = Math.max(hh + 4, Math.min(floor - hh, yy));
    // 좌우 모터의 꼬리표는 바닥 빛을 가리지 않게 모터 바로 위에 둔다
    if (avoid && Math.abs(motors[k].out.x) > 0.9) {
      cx = Math.max(hw + 4, Math.min(w - hw - 4, (avoid.x0 + avoid.x1) / 2));
      cy = Math.max(hh + 4, avoid.y0 - hh - 8);
    }
    // 꼬리표가 켜진 모터 몸체를 덮으면 모터 위쪽으로 비켜 놓는다(아래쪽 모터는 아래로)
    else if (avoid && cx - hw < avoid.x1 && avoid.x0 < cx + hw && cy - hh < avoid.y1 && avoid.y0 < cy + hh) {
      const below = (avoid.y0 + avoid.y1) / 2 > h * 0.62;
      cy = below ? avoid.y1 + hh + 6 : avoid.y0 - hh - 6;
      if (cy - hh < 4 || cy + hh > h - 4) cy = below ? avoid.y0 - hh - 6 : avoid.y1 + hh + 6;
    }
    el.style.transform = `translate(${Math.round(cx - hw)}px, ${Math.round(cy - hh)}px)`;
  }

  function updateLabels() {
    if (closeView) return;
    if (!motors[0].ready) { labelLayer.hidden = true; return; }
    labelLayer.hidden = false;
    const lit = new Set(track.map((t, i) => (t.chip ? i : -1)));
    for (const el of words) {
      const k = +el.dataset.k;
      el.hidden = lit.has(k) && !chips[k].hidden;
      if (!el.hidden) place(el, k, 0.04, k === 0 ? 0.05 : 0.02);
    }
    chips.forEach((el, k) => { if (!el.hidden) place(el, k, 0.05, 0.02, api.motorRect(k)); });
  }

  function render(now = performance.now(), force = false) {
    if (tween) {
      const u = Math.min(1, (now - tween.t0) / tween.dur);
      const e = 1 - Math.pow(1 - u, 3);
      setView(tween.from.yaw * (1 - e), tween.from.pitch + (DEFAULT_PITCH - tween.from.pitch) * e);
      if (u >= 1) tween = null;
      dirty = true;
    }
    if (!dirty && !force) return false;
    dirty = false;
    updateVisuals(now);
    renderer.render(scene, camera);
    updateLabels();
    return true;
  }

  /** 점검용: 여러 시점에서 카메라 -> 모터 중심 광선이 제어부·버클에 먼저 맞는지 본다 */
  function occlusionScan(step = 15) {
    const ray = new THREE.Raycaster();
    const saved = { yaw: view.yaw, pitch: view.pitch };
    const hits = [];
    for (let yaw = 0; yaw < 360; yaw += step) {
      for (let pitch = MIN_PITCH; pitch <= MAX_PITCH; pitch += 6) {
        setView(yaw, pitch);
        for (const m of motors) {
          const top = m.center.clone().addScaledVector(m.out, 0.004);
          const dir = top.clone().sub(camera.position);
          const len = dir.length();
          ray.set(camera.position, dir.normalize());
          ray.far = len - 0.002;
          const hit = ray.intersectObjects(occluders, false)[0];
          // 모터 바깥면이 카메라를 향할 때만 센다(반대편 모터는 띠가 가리는 것이 정상)
          const facing = m.out.dot(camera.position.clone().sub(m.center).setY(0).normalize()) > 0.15;
          if (hit && facing) hits.push({ yaw, pitch, motor: m.k, by: hit.object.name });
        }
      }
    }
    setView(saved.yaw, saved.pitch);
    return hits;
  }

  placeCamera();
  const api = {
    resize,
    applySnapshot,
    render,
    resetView,
    setView,
    state,
    ready,
    view,
    occlusionScan,
    occluderCount: () => occluders.length,
    /** 점검용: 켜진 모터 몸체의 화면 범위(캔버스 픽셀) */
    motorRect(k) {
      const m = motors[k];
      if (!m.ready || !m.boxCorners) return null;
      const w = canvas.clientWidth, h = canvas.clientHeight;
      let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
      for (const c of m.boxCorners) {
        const [px, py] = toScreen(c, w, h);
        x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
      }
      return { x0, x1, y0, y1 };
    },
    isDefaultView: () => Math.abs(view.yaw) < 0.5 && Math.abs(view.pitch - DEFAULT_PITCH) < 0.5,
    /** 점검용 근접 시점 */
    closeup(pos = [0.40, 0.17, 0.26], target = [0.10, 0.02, 0.03], fov = 26) {
      camera.clearViewOffset(); camera.fov = fov; camera.position.set(...pos); camera.lookAt(...target); camera.updateProjectionMatrix(); camera.updateMatrixWorld();
      labelLayer.hidden = true; closeView = true;
    },
  };
  resize();
  return api;
}
