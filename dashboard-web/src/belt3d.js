import * as THREE from '../vendor/three.module.min.js';

const ON_COLOR = 0xff3b30;
const OFF_COLOR = 0x8b939c;
const STALE_COLOR = 0x6b7280;
const GLOW_COLOR = 0xff8a80;
const PENDING_COLOR = 0xf5c542;

function makeLabel(text, color = '#f3f4f6', scaleX = 1.05, scaleY = 0.52) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 256, 128);
  ctx.font = 'bold 84px sans-serif';
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 64);
  const tex = new THREE.CanvasTexture(c);
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(scaleX, scaleY, 1);
  return sprite;
}

export function createBelt3d(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
  renderer.setClearColor(0x111827, 1);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 50);
  camera.position.set(0, 5.6, 4.6);
  camera.lookAt(0, 0, 0);

  scene.add(new THREE.AmbientLight(0xffffff, 1.05));
  const key = new THREE.DirectionalLight(0xffffff, 1.1);
  key.position.set(3, 8, 4);
  scene.add(key);

  const belt = new THREE.Mesh(
    new THREE.TorusGeometry(2.15, 0.28, 16, 64),
    new THREE.MeshStandardMaterial({ color: 0x4b5563, roughness: 0.55, metalness: 0.08 }),
  );
  belt.rotation.x = Math.PI / 2;
  scene.add(belt);

  const motors = [];
  const labels = [];
  for (let k = 0; k < 8; k++) {
    const ang = (k * 45 * Math.PI) / 180;
    const x = Math.sin(ang) * 2.15;
    const z = -Math.cos(ang) * 2.15;
    const mat = new THREE.MeshStandardMaterial({
      color: OFF_COLOR,
      roughness: 0.4,
      metalness: 0.1,
      emissive: 0x000000,
    });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.5, 0.86), mat);
    mesh.position.set(x, 0.22, z);
    scene.add(mesh);

    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(0.5, 0.045, 8, 24),
      new THREE.MeshBasicMaterial({ color: 0xffffff }),
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.set(x, 0.44, z);
    ring.visible = false;
    scene.add(ring);

    const edge = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(0.96, 0.58, 0.96)),
      new THREE.LineDashedMaterial({ color: PENDING_COLOR, dashSize: 0.08, gapSize: 0.06 }),
    );
    edge.position.copy(mesh.position);
    edge.computeLineDistances();
    edge.visible = false;
    scene.add(edge);

    const num = makeLabel(String(k), '#f8fafc', 0.92, 0.46);
    num.position.set(x * 1.48, 0.78, z * 1.48);
    scene.add(num);

    motors.push({ mesh, ring, edge, mat });
    labels.push({ k, x, z });
  }

  const front = new THREE.Mesh(
    new THREE.ConeGeometry(0.18, 0.42, 12),
    new THREE.MeshStandardMaterial({ color: 0xf9fafb }),
  );
  front.position.set(0, 0.15, -2.85);
  front.rotation.x = -Math.PI / 2;
  scene.add(front);

  const frontLabel = makeLabel('앞', '#fde68a', 0.72, 0.36);
  frontLabel.position.set(-1.05, 0.95, -2.35);
  scene.add(frontLabel);
  const backLabel = makeLabel('뒤', '#fde68a', 0.72, 0.36);
  backLabel.position.set(1.05, 0.95, 2.55);
  scene.add(backLabel);

  function resize() {
    const w = canvas.clientWidth || 320;
    const h = canvas.clientHeight || 320;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    if (camera.aspect < 1.05) camera.position.set(0, 7.4, 6.6);
    else camera.position.set(0, 5.6, 4.6);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
  }

  function applySnapshot(snap) {
    for (let i = 0; i < 8; i++) {
      const m = snap.motors[i];
      const vis = motors[i];
      vis.edge.visible = false;
      vis.ring.visible = false;
      vis.mat.emissive.setHex(0x000000);
      vis.mesh.scale.set(1, 1, 1);

      if (m.stale || snap.noHap || snap.disconnected) {
        vis.mat.color.setHex(STALE_COLOR);
        continue;
      }
      if (m.on) {
        vis.mat.color.setHex(ON_COLOR);
        vis.mat.emissive.setHex(0x88150f);
        vis.ring.visible = true;
        vis.mesh.scale.set(1.08, 1.15, 1.08);
      } else if (m.afterglow) {
        vis.mat.color.setHex(GLOW_COLOR);
      } else {
        vis.mat.color.setHex(OFF_COLOR);
      }
      if (m.pending) {
        vis.edge.visible = true;
        vis.edge.material.color.setHex(m.pendingState === 'timeout' ? 0xf97316 : PENDING_COLOR);
      }
      if (m.mismatch) {
        vis.edge.visible = true;
        vis.edge.material.color.setHex(0xff3b30);
      }
    }
  }

  function render() {
    renderer.render(scene, camera);
  }

  function motorScreenPositions() {
    const rect = canvas.getBoundingClientRect();
    return labels.map(({ k, x, z }) => {
      const v = new THREE.Vector3(x, 0.22, z).project(camera);
      return {
        id: k,
        x: rect.left + ((v.x + 1) / 2) * rect.width,
        y: rect.top + ((-v.y + 1) / 2) * rect.height,
      };
    });
  }

  resize();
  return { resize, applySnapshot, render, motorScreenPositions, labels };
}
