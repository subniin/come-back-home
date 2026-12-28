import * as THREE from '../vendor/three.module.min.js';

/**
 * 시뮬레이터의 3D 건물 모형. 결과 파일의 바닥 네모와 기록된 경로를 그리기만 한다(새로 계산하지 않는다).
 * 단위는 미터. 건물의 북쪽(+y) = -Z, 동쪽(+x) = +X. 그래서 방위 h의 앞은 (sin h, -cos h)이다.
 */
const WALL_H = 1.25, WALL_T = 0.18; // 안이 보이게 낮게 자른 벽
const C = { ink: 0xeef0f2, mut: 0xa9b0b8, accent: 0x7fb0ff, red: 0xff3b28 };
const rad = THREE.MathUtils.degToRad;
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const lin = (hex) => new THREE.Color(hex);
/** 정해진 난수(돌무더기, 연기 자리). 열 때마다 같은 모습이 되게 */
function seeded(s) { return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }

/** 바닥 네모들을 합친 모양의 바깥 테두리를 벽 토막으로 바꾼다. [x0, y0, x1, y1] */
export function wallSegments(floor) {
  const uniq = (v) => [...new Set(v)].sort((a, b) => a - b);
  const xs = uniq(floor.flatMap((r) => [r[0], r[2]])), ys = uniq(floor.flatMap((r) => [r[1], r[3]]));
  const inside = (i, j) => {
    if (i < 0 || j < 0 || i >= xs.length - 1 || j >= ys.length - 1) return false;
    const x = (xs[i] + xs[i + 1]) / 2, y = (ys[j] + ys[j + 1]) / 2;
    return floor.some((r) => x > r[0] && x < r[2] && y > r[1] && y < r[3]);
  };
  const out = [];
  const add = (x0, y0, x1, y1) => {
    const l = out.at(-1);
    if (l && l[0] === l[2] && x0 === x1 && l[0] === x0 && l[3] === y0) l[3] = y1;
    else if (l && l[1] === l[3] && y0 === y1 && l[1] === y0 && l[2] === x0) l[2] = x1;
    else out.push([x0, y0, x1, y1]);
  };
  for (let i = 0; i < xs.length; i++) for (let j = 0; j < ys.length - 1; j++) if (inside(i - 1, j) !== inside(i, j)) add(xs[i], ys[j], xs[i], ys[j + 1]);
  for (let j = 0; j < ys.length; j++) for (let i = 0; i < xs.length - 1; i++) if (inside(i, j - 1) !== inside(i, j)) add(xs[i], ys[j], xs[i + 1], ys[j]);
  return out;
}

/** 바닥에 깔리는 띠. 점 i까지만 보이게 할 수 있다. dash: [길이, 간격] */
function ribbon(points, width, color, { dash = null, opacity = 1, order = 3 } = {}) {
  const pos = [], idx = [], count = [0];
  const quad = (ax, ay, bx, by) => {
    const l = Math.hypot(bx - ax, by - ay);
    if (l < 1e-6) return;
    const ux = (bx - ax) / l * width / 2, uy = (by - ay) / l * width / 2, n = pos.length / 3;
    ax -= ux * 0.6; ay -= uy * 0.6; bx += ux * 0.6; by += uy * 0.6; // 이음매가 벌어지지 않게 조금 겹친다
    pos.push(ax - uy, 0, -(ay + ux), ax + uy, 0, -(ay - ux), bx + uy, 0, -(by - ux), bx - uy, 0, -(by + ux));
    idx.push(n, n + 1, n + 2, n, n + 2, n + 3);
  };
  let s = 0;
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i - 1], [bx, by] = points[i], l = Math.hypot(bx - ax, by - ay);
    if (!dash) quad(ax, ay, bx, by);
    else for (let d = 0; d < l;) {
      const p = (s + d) % (dash[0] + dash[1]), on = p < dash[0], e = Math.min(l, d + (on ? dash[0] : dash[0] + dash[1]) - p + 1e-4);
      if (on) quad(ax + (bx - ax) * d / l, ay + (by - ay) * d / l, ax + (bx - ax) * e / l, ay + (by - ay) * e / l);
      d = e;
    }
    s += l;
    count.push(idx.length);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthTest: false, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }));
  m.renderOrder = order;
  m.frustumCulled = false;
  return { mesh: m, upto(i) { g.setDrawRange(0, count[Math.max(0, Math.min(count.length - 1, i))]); } };
}

/** 소방관. 앞 = -Z. 허리의 진동 모터 8개는 벨트가 보고한 대로 켜진다 */
function firefighter() {
  const g = new THREE.Group();
  // 투명 묶음에 넣어 바닥 표시보다 나중에 그린다. 화살표와 고리가 몸을 덮지 않는다
  const mat = (color, roughness = 0.75, metalness = 0) => new THREE.MeshStandardMaterial({ color, roughness, metalness, transparent: true });
  const coat = mat(0x6a675a), pants = mat(0x4c4b44), stripe = new THREE.MeshStandardMaterial({ color: 0xdfe3d2, roughness: 0.35, emissive: 0x6d7064, emissiveIntensity: 0.4, transparent: true });
  const dark = mat(0x17191b, 0.5), tank = mat(0xb7bdc3, 0.3, 0.7), shell = mat(0xd8dbdd, 0.35);
  const add = (parent, geo, m, x = 0, y = 0, z = 0) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.castShadow = true; parent.add(o); return o; };
  const cyl = (a, b, h) => new THREE.CylinderGeometry(a, b, h, 24);

  const legs = [-1, 1].map((s) => {
    const l = new THREE.Group();
    l.position.set(s * 0.1, 0.86, 0);
    add(l, new THREE.CapsuleGeometry(0.085, 0.5, 6, 16), pants, 0, -0.36);
    add(l, cyl(0.097, 0.099, 0.05), stripe, 0, -0.52);
    add(l, new THREE.CapsuleGeometry(0.08, 0.12, 6, 16).rotateX(Math.PI / 2), dark, 0, -0.78, -0.05);
    g.add(l);
    return l;
  });
  const body = new THREE.Group();
  g.add(body);
  const torso = add(body, cyl(0.2, 0.235, 0.62), coat, 0, 1.13); torso.scale.z = 0.76;
  const shoulders = add(body, new THREE.SphereGeometry(0.215, 24, 14), coat, 0, 1.42); shoulders.scale.set(1.12, 0.5, 0.78);
  const band = add(body, cyl(0.222, 0.225, 0.05), stripe, 0, 1.27); band.scale.z = 0.77;
  const hem = add(body, cyl(0.237, 0.239, 0.045), stripe, 0, 0.87); hem.scale.z = 0.77;
  const arms = [-1, 1].map((s) => {
    const a = new THREE.Group();
    a.position.set(s * 0.255, 1.42, 0);
    add(a, new THREE.CapsuleGeometry(0.067, 0.42, 6, 14), coat, 0, -0.24);
    add(a, cyl(0.076, 0.076, 0.045), stripe, 0, -0.36);
    add(a, new THREE.SphereGeometry(0.072, 16, 12), dark, 0, -0.53);
    body.add(a);
    return a;
  });
  add(body, new THREE.CapsuleGeometry(0.085, 0.36, 8, 18), tank, 0, 1.22, 0.26); // 공기통
  add(body, new THREE.BoxGeometry(0.24, 0.42, 0.05), dark, 0, 1.2, 0.175);
  add(body, new THREE.SphereGeometry(0.115, 20, 16), dark, 0, 1.6);
  const visor = add(body, new THREE.SphereGeometry(0.105, 20, 14), mat(0x2a3036, 0.12, 0.4), 0, 1.59, -0.035); visor.scale.y = 0.8;
  add(body, new THREE.LatheGeometry([[0, 0.155], [0.07, 0.148], [0.125, 0.11], [0.148, 0.04], [0.152, 0], [0.2, -0.018], [0.2, -0.032], [0.14, -0.02]].reverse().map(([x, y]) => new THREE.Vector2(x, y)), 32), shell, 0, 1.655, 0.01);
  add(body, new THREE.BoxGeometry(0.022, 0.03, 0.27), shell, 0, 1.81, 0.01);
  const belt = add(body, new THREE.TorusGeometry(0.238, 0.03, 10, 40).rotateX(Math.PI / 2), mat(0x24272b, 0.6), 0, 1.0); belt.scale.set(1, 1.35, 0.79);
  const motors = Array.from({ length: 8 }, (_, k) => {
    const a = rad(k * 45), m = new THREE.MeshStandardMaterial({ color: 0x0f1012, roughness: 0.4, emissive: C.red, emissiveIntensity: 0, transparent: true });
    add(body, new THREE.SphereGeometry(0.043, 16, 12), m, Math.sin(a) * 0.262, 1.0, -Math.cos(a) * 0.21);
    return m;
  });
  g.traverse((o) => { o.renderOrder = 12; });
  return {
    group: g, motors,
    /** phase: 걸은 거리로 정한 다리 각도, blind: 앞을 더듬는 자세 */
    pose(phase, moving, blind) {
      const s = Math.sin(phase) * (moving ? 0.48 : 0);
      legs[0].rotation.x = s; legs[1].rotation.x = -s;
      arms[0].rotation.x = blind ? 1.15 : -s * 0.7; arms[1].rotation.x = blind ? 0.75 + s * 0.12 : s * 0.7;
      body.position.y = Math.abs(Math.cos(phase)) * (moving ? 0.025 : 0);
      body.rotation.x = blind ? -0.07 : 0;
    },
  };
}

/** inset(): 화면 글자가 차지하는 위아래 높이(px). 건물을 그 사이에 맞춘다 */
export function createBuilding3d(canvas, layer, building, font, inset = () => [0, 0]) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setClearColor(0, 0);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.CustomToneMapping; // belt3d.js가 정한 중립 톤
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(24, 1, 0.5, 200);
  const { floor, block } = building;
  const box = { x0: Math.min(...floor.map((r) => r[0])), y0: Math.min(...floor.map((r) => r[1])), x1: Math.max(...floor.map((r) => r[2])), y1: Math.max(...floor.map((r) => r[3])) };
  const mid = new THREE.Vector3((box.x0 + box.x1) / 2, 0, -(box.y0 + box.y1) / 2);

  scene.add(new THREE.HemisphereLight(0xe3eaf2, 0x2b3036, 1.7));
  const sun = new THREE.DirectionalLight(0xf6f5f2, 2.9);
  sun.position.set(mid.x - 11, 21, mid.z + 7); sun.target.position.copy(mid);
  sun.castShadow = true;
  Object.assign(sun.shadow.camera, { left: -17, right: 17, top: 13, bottom: -13, near: 5, far: 45 });
  sun.shadow.mapSize.set(1024, 1024); sun.shadow.bias = -0.0008; sun.shadow.normalBias = 0.03; sun.shadow.radius = 4;
  scene.add(sun, sun.target);

  // ---- 연기 속 시야: 사람에게서 멀수록 연기 색에 묻힌다. 보이는 것만 바꾸고 계산에는 쓰지 않는다 ----
  const uEye = { value: new THREE.Vector3() }, uHaze = { value: 0 }, uSight = { value: 1 }, uSmoke = { value: new THREE.Color() };
  const hazy = (m) => {
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, { uEye, uHaze, uSight, uSmoke });
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vHaze;').replace('#include <project_vertex>', `#include <project_vertex>
        vec4 hazeP = vec4(transformed, 1.);
        #ifdef USE_INSTANCING
          hazeP = instanceMatrix * hazeP;
        #endif
        vHaze = (modelMatrix * hazeP).xyz;`);
      s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vHaze; uniform vec3 uEye; uniform float uHaze; uniform float uSight; uniform vec3 uSmoke;')
        .replace('#include <opaque_fragment>', '#include <opaque_fragment>\ngl_FragColor.rgb = mix(gl_FragColor.rgb, uSmoke, uHaze * smoothstep(uSight, uSight * 2.6, distance(vHaze, uEye)));');
    };
    m.customProgramCacheKey = () => 'hazy';
    return m;
  };
  const mat = (color, roughness = 0.85, more = {}) => hazy(new THREE.MeshStandardMaterial({ color, roughness, ...more }));

  // ---- 받침과 바닥 ----
  const slab = (() => {
    const p = 1.1, r = 0.9, x0 = box.x0 - p, x1 = box.x1 + p, y0 = box.y0 - p, y1 = box.y1 + p, s = new THREE.Shape();
    s.moveTo(x0 + r, y0); s.lineTo(x1 - r, y0); s.quadraticCurveTo(x1, y0, x1, y0 + r); s.lineTo(x1, y1 - r); s.quadraticCurveTo(x1, y1, x1 - r, y1);
    s.lineTo(x0 + r, y1); s.quadraticCurveTo(x0, y1, x0, y1 - r); s.lineTo(x0, y0 + r); s.quadraticCurveTo(x0, y0, x0 + r, y0);
    return new THREE.ExtrudeGeometry(s, { depth: 0.3, bevelSize: 0.06, bevelThickness: 0.06, bevelSegments: 3 }).rotateX(-Math.PI / 2);
  })();
  const base = new THREE.Mesh(slab, mat(0x262c33, 0.95));
  base.position.y = -0.4; base.receiveShadow = true;
  scene.add(base);

  /** 바닥 그림: 1 m 타일, 벽 쪽 그늘, 방 이름 */
  const PX = 64;
  const plan = document.createElement('canvas');
  plan.width = (box.x1 - box.x0) * PX; plan.height = (box.y1 - box.y0) * PX;
  const planTex = new THREE.CanvasTexture(plan);
  planTex.colorSpace = THREE.SRGBColorSpace;
  planTex.anisotropy = 8;
  function paintPlan() {
    const g = plan.getContext('2d'), X = (x) => (x - box.x0) * PX, Y = (y) => (box.y1 - y) * PX;
    const path = new Path2D();
    for (const r of floor) path.rect(X(r[0]), Y(r[3]), (r[2] - r[0]) * PX, (r[3] - r[1]) * PX);
    g.fillStyle = '#59616a'; g.fillRect(0, 0, plan.width, plan.height);
    g.strokeStyle = 'rgb(20 23 27 / 0.33)'; g.lineWidth = 2;
    for (let x = Math.ceil(box.x0); x <= box.x1; x++) { g.beginPath(); g.moveTo(X(x), 0); g.lineTo(X(x), plan.height); g.stroke(); }
    for (let y = Math.ceil(box.y0); y <= box.y1; y++) { g.beginPath(); g.moveTo(0, Y(y)); g.lineTo(plan.width, Y(y)); g.stroke(); }
    // 벽 밑 그늘: 합친 모양의 바깥을 흐리게 번지게 한다
    g.save(); g.shadowColor = 'rgb(0 0 0 / 0.75)'; g.shadowBlur = PX * 0.55; g.strokeStyle = '#14171b'; g.lineWidth = 8;
    for (const [x0, y0, x1, y1] of wallSegments(floor)) { g.beginPath(); g.moveTo(X(x0), Y(y0)); g.lineTo(X(x1), Y(y1)); g.stroke(); }
    g.restore();
    g.fillStyle = 'rgb(238 240 242 / 0.5)'; g.textAlign = 'center'; g.textBaseline = 'middle';
    const word = (s, x, y, size = 0.85) => { g.font = `700 ${size * PX}px ${font}`; g.fillText(s, X(x), Y(y)); };
    word('방 A', 9, 7.2, 1); word('방 B', 19.5, 4.3, 1); word('복도 2', 6.4, 11.5, 0.62); word('복도 3', 15, 11.5, 0.62);
    g.save(); g.translate(X(0.55), Y(5.5)); g.rotate(-Math.PI / 2); g.font = `700 ${0.62 * PX}px ${font}`; g.fillText('복도 1', 0, 0); g.restore();
    planTex.needsUpdate = true;
  }
  paintPlan();
  if (document.fonts) document.fonts.load(`700 40px ${font}`, '방복도').then(paintPlan).catch(() => {});
  const shape = new THREE.BufferGeometry(), sp = [], uv = [], normal = [];
  for (const [x0, y0, x1, y1] of floor) for (const [x, y] of [[x0, y0], [x1, y0], [x1, y1], [x0, y0], [x1, y1], [x0, y1]]) {
    sp.push(x, 0, -y); normal.push(0, 1, 0); uv.push((x - box.x0) / (box.x1 - box.x0), (y - box.y0) / (box.y1 - box.y0));
  }
  shape.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3)); shape.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3)); shape.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  const ground = new THREE.Mesh(shape, mat(0xffffff, 0.8, { map: planTex }));
  ground.receiveShadow = true;
  scene.add(ground);

  // ---- 벽: 몸통은 어둡게, 자른 윗면은 밝게(건축 모형처럼) ----
  const segs = wallSegments(floor), cube = new THREE.BoxGeometry(1, 1, 1), M = new THREE.Matrix4(), Q = new THREE.Quaternion();
  const walls = new THREE.InstancedMesh(cube, mat(0x8b949e, 0.9), segs.length), caps = new THREE.InstancedMesh(cube, mat(0xd5dae0, 0.7), segs.length);
  segs.forEach(([x0, y0, x1, y1], i) => {
    const sx = x1 - x0 + WALL_T, sz = y1 - y0 + WALL_T, p = new THREE.Vector3((x0 + x1) / 2, WALL_H / 2, -(y0 + y1) / 2);
    walls.setMatrixAt(i, M.compose(p, Q, new THREE.Vector3(sx, WALL_H, sz)));
    p.y = WALL_H + 0.02;
    caps.setMatrixAt(i, M.compose(p, Q, new THREE.Vector3(sx + 0.02, 0.05, sz + 0.02)));
  });
  walls.castShadow = walls.receiveShadow = caps.receiveShadow = true;
  scene.add(walls, caps);

  // ---- 문틀, 열린 문, 출구 표지 ----
  const frame = mat(0xb9c0c8, 0.55), leaf = mat(0x6e6257, 0.7), metal = mat(0xc9ced3, 0.35, { metalness: 0.6 });
  const put = (parent, sx, sy, sz, m, x, y, z) => { const o = new THREE.Mesh(cube, m); o.scale.set(sx, sy, sz); o.position.set(x, y, z); o.castShadow = o.receiveShadow = true; parent.add(o); return o; };
  const doorway = (x, y, w, open) => {
    const g = new THREE.Group(), H = 1.95, d = WALL_T + 0.1;
    g.position.set(x, 0, -y);
    put(g, 0.09, H, d, frame, -w / 2 - 0.045, H / 2, 0); put(g, 0.09, H, d, frame, w / 2 + 0.045, H / 2, 0); put(g, w + 0.18, 0.09, d, frame, 0, H, 0);
    const hinge = new THREE.Group();
    hinge.position.set(-w / 2, 0, 0); hinge.rotation.y = open;
    put(hinge, w, H - 0.06, 0.05, leaf, w / 2, H / 2 - 0.02, 0); put(hinge, 0.04, 0.05, 0.16, metal, w - 0.12, 0.95, 0);
    g.add(hinge);
    scene.add(g);
    return g;
  };
  doorway(9, 10, 1.2, rad(-96)); doorway(21, 7, 1.2, rad(-96));
  const exit = doorway(0, box.y0, 1.3, 0); // 시뮬레이션에서는 벽과 같다(복귀는 이 문 앞에서 끝난다)
  const signTex = (() => {
    const c = document.createElement('canvas'); c.width = 512; c.height = 176;
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
    const paint = () => { const g = c.getContext('2d'); g.fillStyle = '#1f7a55'; g.fillRect(0, 0, 512, 176); g.strokeStyle = '#e9f5ee'; g.lineWidth = 8; g.strokeRect(10, 10, 492, 156); g.fillStyle = '#f2fbf6'; g.font = `800 118px ${font}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('출구', 256, 94); t.needsUpdate = true; };
    paint();
    if (document.fonts) document.fonts.load(`800 118px ${font}`, '출구').then(paint).catch(() => {});
    return t;
  })();
  const signFace = new THREE.MeshBasicMaterial({ map: signTex, toneMapped: false, transparent: true });
  const sign = new THREE.Group(); // 위에서 내려다보는 시점에서도 읽히게 뒤로 눕혀 단다
  sign.position.set(0, 2.3, 0.05); sign.rotation.x = -0.75;
  for (const s of [0, Math.PI]) { const m = new THREE.Mesh(new THREE.PlaneGeometry(1.75, 0.6), signFace); m.position.z = s ? -0.05 : 0.05; m.rotation.y = s; m.renderOrder = 11; sign.add(m); }
  put(sign, 1.83, 0.68, 0.08, frame, 0, 0, 0);
  exit.add(sign);

  // ---- 막힌 길(장면 5) ----
  const debris = new THREE.Group();
  {
    const r = seeded(7), stone = mat(0x737a82, 0.95), slabM = mat(0x5a6169, 0.95), beam = mat(0x4b4038, 0.9);
    for (let i = 0; i < 46; i++) {
      const s = 0.16 + r() * 0.42, x = block[0] + 0.12 + r() * (block[2] - block[0] - 0.24), y = block[1] + 0.15 + r() * (block[3] - block[1] - 0.3);
      const o = put(debris, s * (0.8 + r()), s * (0.5 + r() * 0.6), s * (0.7 + r() * 0.8), i % 4 ? stone : slabM, x, s * 0.25 + r() * 0.55 * (1 - Math.abs(x - (block[0] + block[2]) / 2)), -y);
      o.rotation.set(r() * 1.2, r() * 3, r() * 1.2);
    }
    for (const [x, y, a, t] of [[4.4, 11.8, 0.5, 0.5], [4.65, 12.3, -0.35, -0.42], [4.5, 11.5, 1.2, 0.3]]) { const o = put(debris, 2.1, 0.14, 0.14, beam, x, 0.72, -y); o.rotation.set(0, a + Math.PI / 2, t); }
  }
  debris.visible = false;
  scene.add(debris);

  // ---- 출발점: 성공 범위 1.5 m와 보조 기준 3 m ----
  const ring = (r, w, opacity, dash) => { const p = []; for (let i = 0; i <= 96; i++) p.push([Math.sin(i / 48 * Math.PI) * r, Math.cos(i / 48 * Math.PI) * r]); const b = ribbon(p, w, C.ink, { opacity, dash, order: 2 }); b.mesh.position.y = 0.02; return b.mesh; };
  scene.add(ring(1.5, 0.07, 0.85, [0.24, 0.16]), ring(3, 0.045, 0.4, [0.12, 0.2]), ring(0.16, 0.09, 1, null));

  // ---- 사람, 모터 나침반, 안내 화살표, 벨트가 생각하는 위치 ----
  const man = firefighter();
  scene.add(man.group);
  const lamp = new THREE.PointLight(0xfff1dc, 0, 5, 1.6);
  scene.add(lamp);
  const flat = (geo, color, order, opacity = 1) => { const m = new THREE.Mesh(geo.rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthTest: false, depthWrite: false, toneMapped: false })); m.renderOrder = order; return m; };
  const dial = new THREE.Group();
  dial.add(flat(new THREE.RingGeometry(0.7, 0.74, 64), C.ink, 6, 0.4));
  const glow = (() => {
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const g = c.getContext('2d'), r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    r.addColorStop(0, 'rgb(255 59 40 / 0.9)'); r.addColorStop(0.4, 'rgb(255 59 40 / 0.35)'); r.addColorStop(1, 'rgb(255 59 40 / 0)');
    g.fillStyle = r; g.fillRect(0, 0, 64, 64);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
  })();
  const dots = Array.from({ length: 8 }, (_, k) => {
    const a = rad(k * 45), m = flat(new THREE.CircleGeometry(0.095, 24), 0x8d959e, 8), h = flat(new THREE.PlaneGeometry(1, 1), 0xffffff, 7, 0);
    h.material.map = glow;
    m.position.set(Math.sin(a) * 0.72, 0, -Math.cos(a) * 0.72); h.position.copy(m.position);
    dial.add(h, m);
    return { m, h };
  });
  const arrow = flat(new THREE.ShapeGeometry(new THREE.Shape([[0, 0.42], [0.4, -0.18], [0, 0], [-0.4, -0.18]].map(([x, y]) => new THREE.Vector2(x, y)))), C.accent, 9);
  dial.add(arrow);
  scene.add(dial);
  const ghost = new THREE.Group();
  ghost.add(flat(new THREE.RingGeometry(0.3, 0.38, 40), C.mut, 5), flat(new THREE.CircleGeometry(0.1, 24), C.mut, 5));
  const pin = new THREE.Mesh(new THREE.CapsuleGeometry(0.2, 1.1, 6, 20), new THREE.MeshBasicMaterial({ color: C.mut, transparent: true, opacity: 0.2, depthWrite: false }));
  pin.position.y = 0.78; ghost.add(pin);
  const link = flat(new THREE.PlaneGeometry(1, 0.045), C.mut, 4, 0.75);
  scene.add(ghost, link);

  // ---- 500회가 끝난 자리: 모양으로 구분한다(찬 원, 가위표, 빈 원) ----
  const ends = new THREE.Group();
  const cross = (() => { const s = new THREE.Shape(), a = 0.03, b = 0.13; [[-a, a], [-a, b], [a, b], [a, a], [b, a], [b, -a], [a, -a], [a, -b], [-a, -b], [-a, -a], [-b, -a], [-b, a]].forEach(([x, y], i) => (i ? s.lineTo(x, y) : s.moveTo(x, y))); return new THREE.ShapeGeometry(s).rotateZ(Math.PI / 4); })();
  const endKinds = [[new THREE.CircleGeometry(0.085, 18), C.ink, 0.85], [cross, C.ink, 0.95], [new THREE.RingGeometry(0.075, 0.11, 20), C.mut, 0.75]].map(([geo, c, o]) => {
    const m = new THREE.InstancedMesh(geo.rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: o, depthTest: false, depthWrite: false, toneMapped: false }), 500);
    m.renderOrder = 4; m.frustumCulled = false; ends.add(m);
    return m;
  });
  scene.add(ends);
  function setEnds(points) {
    const n = [0, 0, 0];
    for (const [x, y, k] of points) if (n[k] < 500) endKinds[k].setMatrixAt(n[k]++, M.makeTranslation(x, 0.03, -y));
    endKinds.forEach((m, k) => { m.count = n[k]; m.instanceMatrix.needsUpdate = true; });
  }

  // ---- 연기: 복귀 때 차오르고 사람 가까이에서만 걷힌다 ----
  const puff = (() => {
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const g = c.getContext('2d'), r = seeded(3);
    for (let i = 0; i < 26; i++) {
      const a = r() * 6.28, d = r() * 30, x = 64 + Math.cos(a) * d, y = 64 + Math.sin(a) * d, R = 14 + r() * 20, q = g.createRadialGradient(x, y, 0, x, y, R);
      q.addColorStop(0, 'rgb(255 255 255 / 0.17)'); q.addColorStop(1, 'rgb(255 255 255 / 0)');
      g.fillStyle = q; g.fillRect(0, 0, 128, 128);
    }
    return new THREE.CanvasTexture(c);
  })();
  const smoke = [];
  {
    const r = seeded(11), area = floor.map((f) => (f[2] - f[0]) * (f[3] - f[1])), sum = area.reduce((a, b) => a + b), N = innerWidth < 900 ? 32 : 55;
    for (let i = 0; i < N; i++) {
      let u = r() * sum, k = 0;
      while (u > area[k]) u -= area[k++];
      const f = floor[k], s = new THREE.Sprite(new THREE.SpriteMaterial({ map: puff, color: 0x9aa1a9, transparent: true, opacity: 0, depthWrite: false, rotation: r() * 6.28 }));
      s.userData = { x: f[0] + r() * (f[2] - f[0]), z: -(f[1] + r() * (f[3] - f[1])), y: 0.7 + r() * 0.8, p: r() * 6.28, o: 0.38 + r() * 0.42 };
      s.scale.setScalar(2.4 + r() * 2.0);
      s.renderOrder = 10;
      scene.add(s); smoke.push(s);
    }
  }

  // ---- 꼬리표(HTML) ----
  const tags = Object.fromEntries(['start', 'est', 'cut', 'block'].map((k) => { const e = document.createElement('span'); e.className = `tag3d ${k}`; e.hidden = true; layer.append(e); return [k, e]; }));
  tags.start.textContent = '출발점'; tags.est.textContent = '벨트가 생각하는 위치'; tags.cut.textContent = '통신 끊김'; tags.block.textContent = '막힘';

  // ---- 시점 ----
  const HOME = { yaw: -12, pitch: 54 };
  const orbit = { ...HOME };
  let mode = 'all', W = 1, H = 1, fitDist = 40, fitShift = 0, seen = true;
  const eye = new THREE.Vector3(), look = new THREE.Vector3(), want = { eye: new THREE.Vector3(), look: new THREE.Vector3() }, v = new THREE.Vector3();
  const from = (target, yaw, pitch, d, out) => out.set(target.x + Math.sin(rad(yaw)) * Math.cos(rad(pitch)) * d, target.y + Math.sin(rad(pitch)) * d, target.z + Math.cos(rad(yaw)) * Math.cos(rad(pitch)) * d);
  /** 건물 전체가 가장 크게 들어오는 거리 */
  function fit() {
    const [top, bottom] = inset(), room = Math.max(0.5, 1 - (top + bottom) / H);
    camera.aspect = W / H; camera.clearViewOffset(); camera.updateProjectionMatrix();
    const pts = [];
    for (const x of [box.x0 - 1.1, box.x1 + 1.1]) for (const y of [box.y0 - 1.1, box.y1 + 1.1]) for (const h of [-0.3, 1.3]) pts.push(new THREE.Vector3(x, h, -y));
    fitDist = 40; fitShift = 0;
    for (let i = 0; i < 12; i++) {
      const t = mid.clone(); t.z += fitShift;
      from(t, orbit.yaw, orbit.pitch, fitDist, camera.position); camera.lookAt(t); camera.updateMatrixWorld();
      let hx = 0, y0 = 9, y1 = -9;
      for (const p of pts) { v.copy(p).project(camera); hx = Math.max(hx, Math.abs(v.x)); y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y); }
      fitDist *= Math.max(hx, (y1 - y0) / 2 / room) * 1.03;
      fitShift -= (y0 + y1) / 2 * fitDist * 0.2;
    }
    camera.setViewOffset(W, H, 0, (bottom - top) / 2, W, H);
  }
  function resize() {
    W = canvas.clientWidth || 640; H = canvas.clientHeight || 400;
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.5));
    renderer.setSize(W, H, false);
    fit(); snapCam = true; dirty = true;
  }
  let snapCam = true, drag = null, dirty = true, lastKey = '';
  canvas.style.touchAction = 'pan-y'; canvas.tabIndex = 0;
  const turn = (yaw, pitch) => { orbit.yaw = yaw; orbit.pitch = THREE.MathUtils.clamp(pitch, 18, 89); fit(); dirty = true; };
  canvas.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, ...orbit, touch: e.pointerType !== 'mouse', on: false }; });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag || mode === 'person') return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.on) { if (Math.hypot(dx, dy) < 6) return; if (drag.touch && Math.abs(dy) > Math.abs(dx)) { drag = null; return; } drag.on = true; canvas.setPointerCapture(e.pointerId); }
    turn(drag.yaw - dx * 0.3, drag.touch ? drag.pitch : drag.pitch + dy * 0.25);
  });
  for (const k of ['pointerup', 'pointercancel']) canvas.addEventListener(k, () => { drag = null; });
  canvas.addEventListener('dblclick', () => turn(HOME.yaw, HOME.pitch));
  canvas.addEventListener('keydown', (e) => {
    const k = { ArrowLeft: [-10, 0], ArrowRight: [10, 0], ArrowUp: [0, 6], ArrowDown: [0, -6] }[e.key];
    if (k) turn(orbit.yaw + k[0], orbit.pitch + k[1]); else if (e.key === 'Home') turn(HOME.yaw, HOME.pitch); else return;
    e.preventDefault();
  });
  new IntersectionObserver((r) => { seen = r.at(-1).isIntersecting; }).observe(canvas);

  // ---- 시험 하나 ----
  let run = null, lines = null, walked = [], backAt = 0, haze = 0, last = 0;
  function setRun(r, backIndex) {
    if (lines) for (const l of Object.values(lines)) { scene.remove(l.mesh); l.mesh.geometry.dispose(); l.mesh.material.dispose(); }
    run = r; backAt = backIndex;
    const f = r.frames, a = f.slice(0, backIndex + 1), b = f.slice(backIndex), xy = (q) => q.map((p) => [p[1], p[2]]), ex = (q) => q.map((p) => [p[4], p[5]]);
    lines = {
      guide: ribbon(r.route, 0.46, 0x3d5a87, { order: 1 }),
      estIn: ribbon(ex(a), 0.07, C.mut, { dash: [0.22, 0.24], opacity: 0.45 }), trueIn: ribbon(xy(a), 0.09, C.ink, { opacity: 0.35 }),
      estBack: ribbon(ex(b), 0.09, C.mut, { dash: [0.3, 0.22], order: 4 }), trueBack: ribbon(xy(b), 0.14, C.ink, { order: 5 }),
    };
    for (const l of Object.values(lines)) { l.mesh.position.y = 0.025; scene.add(l.mesh); }
    walked = [0];
    for (let i = 1; i < f.length; i++) walked.push(walked[i - 1] + Math.hypot(f[i][1] - f[i - 1][1], f[i][2] - f[i - 1][2]));
    haze = 0; snapCam = true; dirty = true;
  }

  function tag(el, on, x, y, z, dy = 0) {
    el.hidden = !on;
    if (!on) return;
    v.set(x, y, z).project(camera);
    if (Math.abs(v.x) > 1 || Math.abs(v.y) > 1 || v.z > 1) { el.hidden = true; return; }
    const hw = el.offsetWidth / 2, px = Math.max(hw + 6, Math.min(W - hw - 6, (v.x + 1) / 2 * W)), py = Math.max(16, Math.min(H - 16, (1 - v.y) / 2 * H + dy));
    el.style.transform = `translate(${Math.round(px - hw)}px, ${Math.round(py - el.offsetHeight / 2)}px)`;
  }

  /** s: { pose, snap, dir, dark, person, cut, blocked, ends, playing } */
  function render(s, now) {
    if (!run || !seen) return;
    const dt = Math.min(0.1, (now - last) / 1000), calm = still(); last = now;
    const { pose } = s, x = pose.x, z = -pose.y, i = pose.i, f = run.frames, person = s.person;
    const isPersonCam = mode === 'person';
    const key = `${mode}|${i}|${pose.x.toFixed(3)}|${pose.y.toFixed(3)}|${pose.h.toFixed(2)}|${s.dir}|${s.dark}|${person}|${s.cut}|${s.blocked}|${s.ends}|${s.snap?.lastHap?.mask ?? 0}`;
    const hazeTarget = +s.dark;
    const hazeMoving = !calm && Math.abs(haze - hazeTarget) > 0.004;
    const camMoving = eye.distanceToSquared(want.eye) > 1e-4 || look.distanceToSquared(want.look) > 1e-4;
    if (!dirty && !s.playing && !drag?.on && !hazeMoving && !camMoving && !(haze > 0.005 && !calm) && key === lastKey) {
      return;
    }
    dirty = false;
    lastKey = key;

    haze = calm ? hazeTarget : THREE.MathUtils.damp(haze, hazeTarget, 2.2, dt);
    uHaze.value = person ? 1 : haze * 0.42; uSight.value = person ? 1.15 : 1.8; uSmoke.value.setScalar(person ? 0.05 : 0.03); uEye.value.set(x, 0.6, z);

    man.group.position.set(x, 0, z); man.group.rotation.y = -rad(pose.h);
    man.group.scale.setScalar(mode === 'all' ? 1.45 : 1); // 전체 보기에서는 알아보게 크게
    const step = walked[Math.min(i + 1, f.length - 1)] - walked[i];
    man.pose((walked[i] + step * pose.u) / 0.7 * Math.PI, step > 0.03, s.dark);
    lamp.position.set(x + Math.sin(rad(pose.h)) * 0.7, 1.5, z - Math.cos(rad(pose.h)) * 0.7); lamp.intensity = haze * 2.2;
    dial.position.set(x, 0.04, z); dial.rotation.y = -rad(pose.h); dial.scale.setScalar(mode === 'all' ? 1.3 : 1);
    dial.visible = s.dark;
    for (let k = 0; k < 8; k++) {
      const m = s.snap.motors[k], lit = m.on ? (m.level ?? 1) : 0;
      man.motors[k].emissiveIntensity = 2.2 * lit;
      dots[k].m.material.color.setHex(lit ? C.red : 0x8d959e); dots[k].m.scale.setScalar(lit ? 1.35 + 0.4 * lit : 1);
      dots[k].h.scale.setScalar(1.3); dots[k].h.material.opacity = lit;
    }
    arrow.visible = s.dir != null;
    if (arrow.visible) { const a = rad(s.dir * 45); const far = isPersonCam ? 3 : 1.35; arrow.position.set(Math.sin(a) * far, 0, -Math.cos(a) * far); arrow.rotation.y = -a; }

    const back = Math.max(0, i - backAt), mine = !person;
    lines.trueIn.upto(Math.min(i, backAt)); lines.estIn.upto(Math.min(i, backAt)); lines.trueBack.upto(back); lines.estBack.upto(back);
    for (const l of Object.values(lines)) l.mesh.visible = mine;
    lines.guide.mesh.visible = mine && i >= backAt;
    const gx = pose.ex, gz = -pose.ey, gap = Math.hypot(gx - x, gz - z);
    ghost.position.set(gx, 0.03, gz); ghost.visible = mine; link.visible = mine && gap > 0.5;
    link.position.set((gx + x) / 2, 0.03, (gz + z) / 2); link.scale.set(gap, 1, 1); link.rotation.y = -Math.atan2(gz - z, gx - x);
    debris.visible = s.blocked; ends.visible = s.ends && mine;

    if (haze > 0.004) {
      for (const p of smoke) {
        const u = p.userData, t = calm ? 0 : now / 1000, px = u.x + Math.sin(t * 0.16 + u.p) * 0.5, pz = u.z + Math.cos(t * 0.13 + u.p * 2) * 0.5;
        p.position.set(px, u.y + Math.sin(t * 0.21 + u.p) * 0.12, pz);
        if (!calm) p.material.rotation += dt * 0.03;
        p.material.opacity = haze * u.o * (person ? 1.5 : 0.75) * THREE.MathUtils.smoothstep(Math.hypot(px - x, pz - z), 1, 3.4);
        p.visible = p.material.opacity > 0.004;
      }
    } else if (smoke[0] && smoke[0].visible) {
      for (const p of smoke) p.visible = false;
    }

    if (isPersonCam) { want.look.set(x, 1, z); from(want.look, -pose.h, 47, 6.4, want.eye); }
    else if (mode === 'follow') { want.look.set(x, 0.8, z); from(want.look, orbit.yaw, Math.min(orbit.pitch, 46), Math.max(11, 9.5 / Math.min(1, camera.aspect)), want.eye); }
    else { want.look.copy(mid); want.look.z += fitShift; from(want.look, orbit.yaw, orbit.pitch, fitDist, want.eye); }
    const k = snapCam || calm || drag?.on ? 1 : 1 - Math.exp(-dt * 4.5);
    eye.lerp(want.eye, k); if (snapCam) look.copy(want.look); else look.lerp(want.look, k);
    snapCam = false;
    camera.position.copy(eye); camera.lookAt(look); camera.updateMatrixWorld();
    renderer.render(scene, camera);

    tag(tags.start, mine, 0, 0, 1.0 + 1.6, 4);
    tag(tags.est, mine && s.dark && !s.cut && gap > 1.2 && W > 560, gx, 0, gz, 30); // 좁은 화면에서는 사람을 가려 범례에 맡긴다
    tag(tags.cut, s.cut, x, 0, z, 34);
    tag(tags.block, mine && s.blocked, (block[0] + block[2]) / 2, 1.5, -(block[1] + block[3]) / 2, -10);
  }

  resize();
  return { resize, setRun, setEnds, render, setMode(m) { mode = m; dirty = true; }, resetView() { turn(HOME.yaw, HOME.pitch); }, camera, info: () => renderer.info.render };
}
