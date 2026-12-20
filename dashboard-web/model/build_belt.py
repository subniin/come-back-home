"""Come Back Home 햅틱 벨트 3D 모델 생성기.

실행:
  "C:\\Program Files\\Blender Foundation\\Blender 4.5\\blender.exe" --background --python dashboard-web/model/build_belt.py

출력: dashboard-web/assets/belt.glb  (외부 에셋 없음. 형상과 텍스처를 전부 이 스크립트가 만든다)

좌표: Blender Z-up, 몸 앞쪽 = +Y, 착용자의 오른쪽 = +X. glTF로 내보내면 앞쪽이 -Z가 된다.
모터 k는 위에서 볼 때 정면(0)에서 시계방향 k*45도 (docs/haptic_spec.md 2절).

근거와 한계(실물과 다를 수 있는 부분): 저장소와 Notion에는 벨트 사진·도면이 없다. 문서가 주는 것은
모터 8개, 모터마다 작동 확인용 LED, 허리 스위치 4개, ESP32와 Li-Po 배터리를 담는 3D 프린팅 하우징뿐이다.
치수, 버클 형상, 하우징 모양, 케이스 위치는 일반적인 착용형 벨트를 따라 정한 것이다.
"""
import math
import os
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'assets', 'belt.glb')

RX, RY = 1.12, 0.78          # 허리 타원 반지름 (좌우, 앞뒤). 몸통은 앞뒤보다 좌우가 넓다
T = 0.034                   # 띠 두께
H = 0.10                    # 띠 반폭(높이 방향). 폭 0.20. 하우징이 띠보다 살짝 높아 위에서 본체가 보인다
BUCKLE_ANGLE = 23.5         # 모터 0과 1 사이(타원 곡률 때문에 조금 옮김)
CASE_ANGLE = 203.2          # 모터 4와 5 사이(타원 곡률 때문에 호 길이가 같도록 조금 옮김)
MOTOR_ARC = 0.27

# ---------- 재질 ----------
def srgb(hexstr):
    h = hexstr.lstrip('#')
    c = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return tuple((v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4) for v in c) + (1.0,)


def make_normal_image(name, size=256):
    """헤링본 직조 높이장에서 만든 노멀맵. 직물 띠의 결을 만든다."""
    y, x = np.mgrid[0:size, 0:size].astype(np.float32)
    period = size / 8.0
    tri = np.abs(((y / period) % 1.0) * 2 - 1)           # 0..1..0 삼각파
    h = 0.5 + 0.5 * np.sin(2 * np.pi * ((x / period) + tri * 1.0))
    h += 0.15 * np.sin(2 * np.pi * x / (period * 0.5))
    gy, gx = np.gradient(h)
    k = 1.6
    nx, ny, nz = -gx * k, -gy * k, np.ones_like(h)
    n = np.sqrt(nx * nx + ny * ny + nz * nz)
    rgba = np.stack([nx / n * 0.5 + 0.5, ny / n * 0.5 + 0.5, nz / n * 0.5 + 0.5, np.ones_like(h)], axis=-1)
    img = bpy.data.images.new(name, size, size, alpha=False, float_buffer=False)
    img.pixels = rgba.flatten().tolist()
    img.colorspace_settings.name = 'Non-Color'
    img.pack()
    return img


_normal_img = None


def mat(name, hexcolor, rough=0.6, metal=0.0, weave=0.0, uv_scale=1.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    bsdf = nt.nodes['Principled BSDF']
    bsdf.inputs['Base Color'].default_value = srgb(hexcolor)
    bsdf.inputs['Roughness'].default_value = rough
    bsdf.inputs['Metallic'].default_value = metal
    if weave > 0:
        global _normal_img
        if _normal_img is None:
            _normal_img = make_normal_image('webbing_normal')
        tex = nt.nodes.new('ShaderNodeTexImage')
        tex.image = _normal_img
        tex.interpolation = 'Linear'
        nmap = nt.nodes.new('ShaderNodeNormalMap')
        nmap.inputs['Strength'].default_value = weave
        nt.links.new(tex.outputs['Color'], nmap.inputs['Color'])
        nt.links.new(nmap.outputs['Normal'], bsdf.inputs['Normal'])
    return m


# ---------- 경로 (허리 타원) ----------
def param_from_polar(alpha_deg):
    a = math.radians(alpha_deg)
    return math.atan2(RY * math.sin(a), RX * math.cos(a))


def frame(phi):
    """타원 위 점, 바깥 법선, 진행 방향(시계방향 접선)."""
    p = Vector((RX * math.sin(phi), RY * math.cos(phi), 0.0))
    n = Vector((math.sin(phi) / RX, math.cos(phi) / RY, 0.0)).normalized()
    t = Vector((RX * math.cos(phi), -RY * math.sin(phi), 0.0)).normalized()
    return p, n, t


def speed(phi):
    return math.hypot(RX * math.cos(phi), RY * math.sin(phi))


def half_phi(phi, arc):
    return (arc / 2) / speed(phi)


Z = Vector((0, 0, 1))


def rrect(zh, d0, d1, r, seg=3):
    """(z, d) 평면의 둥근 사각 단면. 반시계 순서."""
    r = min(r, zh, (d1 - d0) / 2)
    pts = []
    corners = [(zh - r, d1 - r, 0), (-zh + r, d1 - r, 90), (-zh + r, d0 + r, 180), (zh - r, d0 + r, 270)]
    for cz, cd, a0 in corners:
        for s in range(seg + 1):
            a = math.radians(a0 + 90 * s / seg)
            pts.append((cz + r * math.cos(a), cd + r * math.sin(a)))
    return pts


def sweep(bm, phi0, phi1, profile, rings, closed=False, mats=None, flat_caps=True):
    """profile(u) -> [(z, d)]. phi0→phi1을 따라 단면을 쓸어 면을 만든다."""
    verts = []
    for j in range(rings if closed else rings + 1):
        u = j / rings
        phi = phi0 + (phi1 - phi0) * u
        p, n, _ = frame(phi)
        ring = [bm.verts.new(p + n * d + Z * z) for z, d in profile(u)]
        verts.append(ring)
    npts = len(verts[0])
    faces = []
    jmax = rings if closed else rings
    for j in range(jmax):
        a, b = verts[j], verts[(j + 1) % len(verts)]
        for i in range(npts):
            i2 = (i + 1) % npts
            f = bm.faces.new((a[i], a[i2], b[i2], b[i]))
            f.smooth = True
            if mats:
                f.material_index = mats[i]
            faces.append(f)
    if not closed:
        for ring, rev in ((verts[0], True), (verts[-1], False)):
            f = bm.faces.new(list(reversed(ring)) if rev else ring)
            f.smooth = not flat_caps
            if mats:
                f.material_index = mats[0]
            faces.append(f)
    return faces


def uv_project(bm, faces, scale_u, scale_v):
    """띠 표면용 UV: 월드 좌표에서 길이 방향(각도에 따른 호 길이)과 높이."""
    uv = bm.loops.layers.uv.verify()
    for f in faces:
        for lp in f.loops:
            v = lp.vert.co
            ang = math.atan2(v.x / RX, v.y / RY)
            lp[uv].uv = (ang * 0.9 * scale_u, v.z * scale_v)


def box(bm, center, ax, ay, az, hx, hy, hz, mat_index=0):
    """축(ax, ay, az)과 반치수(hx, hy, hz)로 상자를 만든다."""
    vs = []
    for sx in (-1, 1):
        for sy in (-1, 1):
            for sz in (-1, 1):
                vs.append(bm.verts.new(center + ax * hx * sx + ay * hy * sy + az * hz * sz))
    idx = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
    fs = []
    for q in idx:
        f = bm.faces.new([vs[i] for i in q])
        f.material_index = mat_index
        fs.append(f)
    return fs


def cylinder(bm, center, axis, radius, depth, segs=28, mat_index=0, r2=None):
    """axis 방향으로 놓인 원기둥(원뿔대)."""
    res = bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=segs,
                                radius1=radius, radius2=radius if r2 is None else r2, depth=depth)
    vs = res['verts']
    q = Vector((0, 0, 1)).rotation_difference(axis.normalized()).to_matrix().to_4x4()
    bmesh.ops.transform(bm, matrix=Matrix.Translation(center) @ q, verts=vs)
    for v in vs:
        for f in v.link_faces:
            f.material_index = mat_index
    return vs


def recalc(bm):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])


def adopt(child, parent):
    """자식의 월드 위치를 유지한 채 부모에 붙인다. matrix_world가 최신이어야 하므로 먼저 갱신한다."""
    bpy.context.view_layer.update()
    child.parent = parent
    child.matrix_parent_inverse = parent.matrix_world.inverted()


def new_object(name, bm, materials, origin=None, parent=None):
    recalc(bm)
    me = bpy.data.meshes.new(name)
    if origin is not None:
        bmesh.ops.translate(bm, vec=-origin, verts=bm.verts[:])
    bm.to_mesh(me)
    bm.free()
    for m in materials:
        me.materials.append(m)
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    if origin is not None:
        ob.location = origin
    if parent is not None:
        adopt(ob, parent)
    return ob


# ---------- 부품 ----------
def build_band(mats):
    bm = bmesh.new()
    bind_w = 0.026            # 가장자리 바인딩 폭
    r = 0.012

    def prof(u):
        return rrect(H, -T / 2, T / 2, r, seg=3)

    pts = prof(0)
    # 단면 점 4모서리×4점 = 16점. 가장자리 쪽(|z| > H - bind_w) 구간은 바인딩 재질(1).
    seg_mats = []
    for i in range(len(pts)):
        z0 = (pts[i][0] + pts[(i + 1) % len(pts)][0]) / 2
        d0 = (pts[i][1] + pts[(i + 1) % len(pts)][1]) / 2
        edge = abs(z0) > H - bind_w
        seg_mats.append(1 if edge else 0)
    faces = sweep(bm, 0, 2 * math.pi, prof, 288, closed=True, mats=seg_mats)
    uv_project(bm, faces, 4.0, 3.2)
    return new_object('belt_band', bm, mats)


def build_stitches(mat_thread):
    bm = bmesh.new()
    pitch = 0.05
    # 띠 가장자리 두 줄
    for zsign in (-1, 1):
        z = zsign * (H - 0.045)
        phi = 0.0
        total = 2 * math.pi
        steps = 0
        while phi < total:
            p, n, t = frame(phi)
            c = p + n * (T / 2 + 0.0015) + Z * z
            box(bm, c, t, n, Z, 0.012, 0.0022, 0.0035)
            phi += pitch / speed(phi)
            steps += 1
    ob = new_object('belt_stitching', bm, [mat_thread])
    return ob


def housing_profiles(zh, d0, d1, r, bevel):
    def prof(u):
        # 양 끝에서 단면을 줄여 모서리를 깎는다
        e = min(u, 1 - u)
        k = min(1.0, 0.72 + e / 0.10 * 0.28) if e < 0.10 else 1.0
        return rrect(zh * k, d0, d1 - (1 - k) * bevel, r, seg=3)
    return prof


def build_motor(k, mat_pad, m_house, m_lens, m_bezel, m_thread, root):
    alpha = k * 45
    phi = param_from_polar(alpha)
    p, n, t = frame(phi)
    hp = half_phi(phi, MOTOR_ARC)
    surf = T / 2

    # 1) 바느질 패드(띠에 꿰맨 직물 받침)
    pad_bm = bmesh.new()
    pad_arc = 0.40
    hpp = half_phi(phi, pad_arc)

    def pad_prof(u):
        return rrect(0.092, surf - 0.002, surf + 0.011, 0.01, seg=2)
    pad_faces = sweep(pad_bm, phi - hpp, phi + hpp, pad_prof, 8, mats=None)
    # 패드 테두리 봉제선
    th_bm = bmesh.new()
    zb = 0.074
    for zs in (-1, 1):
        a = phi - hpp + 0.02 / speed(phi)
        while a < phi + hpp - 0.02 / speed(phi):
            pp, nn, tt = frame(a)
            box(th_bm, pp + nn * (surf + 0.0125) + Z * zs * zb, tt, nn, Z, 0.011, 0.002, 0.003)
            a += 0.042 / speed(a)
    for ps in (-1, 1):
        aa = phi + ps * (hpp - 0.02 / speed(phi))
        pp, nn, tt = frame(aa)
        z = -zb + 0.02
        while z < zb - 0.02:
            box(th_bm, pp + nn * (surf + 0.0125) + Z * z, Z, nn, tt, 0.011, 0.002, 0.003)
            z += 0.042
    pad = new_object(f'pad_{k}', pad_bm, [mat_pad])
    th = new_object(f'pad_{k}_stitch', th_bm, [m_thread])

    # 2) 하우징: 밑판 + 뚜껑(분할선). 띠 곡률을 따라 굽어 있다.
    bm = bmesh.new()
    base_d0, base_d1 = surf + 0.011, surf + 0.011 + 0.040
    lid_d1 = base_d1 + 0.030
    zh = 0.108
    sweep(bm, phi - hp, phi + hp, housing_profiles(zh, base_d0, base_d1, 0.016, 0.0), 14)
    sweep(bm, phi - hp * 0.90, phi + hp * 0.90, housing_profiles(zh * 0.86, base_d1 - 0.002, lid_d1, 0.016, 0.014), 14)
    center = p + n * (base_d0 + 0.02)
    mh = new_object(f'motor_{k}', bm, [m_house], origin=center, parent=None)
    out = n
    # glTF 좌표(x, z, -y)로 바깥 방향과 접선을 extras에 남긴다
    mh['outward'] = [out.x, 0.0, -out.y]
    mh['top_offset'] = lid_d1 - (base_d0 + 0.02)

    # 3) LED 렌즈: 뚜껑 위 베젤과 렌즈. 렌즈 재질은 모터마다 따로라 앱이 발광을 켠다.
    top = p + n * lid_d1
    bz = bmesh.new()
    cylinder(bz, top + n * 0.003, n, 0.050, 0.008, 32, 0)
    bez = new_object(f'motor_{k}_bezel', bz, [m_bezel], origin=center)
    lz = bmesh.new()
    cylinder(lz, top + n * 0.0085, n, 0.036, 0.006, 32, 0)
    # 위에서도 보이도록 하우징 윗면(+Z)에 가로로 긴 도광 띠를 둔다. 같은 재질이라 같이 켜진다.
    mid = p + n * ((base_d0 + base_d1) / 2)
    box(lz, mid + Z * (zh + 0.0012), t, n, Z, 0.062, (base_d1 - base_d0) * 0.30, 0.0016)
    lens = new_object(f'motor_{k}_led', lz, [m_lens], origin=center)
    for o in (bez, lens):
        adopt(o, mh)
    return mh


def build_buckle(m_body, m_btn, m_grip):
    """측면 분리형 버클. 암·수 두 쪽 사이에 이음선이 있고, 양옆에 조절 슬라이드가 있다."""
    phi = param_from_polar(BUCKLE_ANGLE)
    p, n, t = frame(phi)
    surf = T / 2
    bm = bmesh.new()
    zh = 0.086
    gap = 0.012
    half_arc = 0.082
    for s in (-1, 1):
        c = phi + s * (gap / 2 + half_arc / 2) / speed(phi)
        hp = (half_arc / 2) / speed(phi)

        def prof(u, _s=s):
            e = min(u, 1 - u)
            k = min(1.0, 0.80 + e / 0.14 * 0.20) if e < 0.14 else 1.0
            return rrect(zh * k, surf + 0.002, surf + 0.062 - (1 - k) * 0.03, 0.014, seg=3)
        sweep(bm, c - hp, c + hp, prof, 8)
    # 그립 홈: 암쪽에 가는 가로 리브
    gb = bmesh.new()
    for i in range(4):
        z = -0.06 + i * 0.04
        for s in (-1,):
            pc = phi + s * (gap / 2 + half_arc / 2) / speed(phi)
            pp, nn, tt = frame(pc)
            box(gb, pp + nn * (surf + 0.064) + Z * z, tt, nn, Z, 0.032, 0.0025, 0.010)
    # 해제 버튼
    bb = bmesh.new()
    pc = phi + (gap / 2 + half_arc / 2) / speed(phi)
    pp, nn, tt = frame(pc)
    box(bb, pp + nn * (surf + 0.064) + Z * 0.0, tt, nn, Z, 0.030, 0.003, 0.050)
    # 조절 슬라이드 (직물이 지나가는 사각 고리)
    sl = bmesh.new()
    for s in (-1, 1):
        pc = phi + s * (gap / 2 + half_arc + 0.045) / speed(phi)
        pp, nn, tt = frame(pc)
        cc = pp + nn * (surf + 0.012)
        box(sl, cc + Z * (zh - 0.004), tt, nn, Z, 0.020, 0.012, 0.008)
        box(sl, cc - Z * (zh - 0.004), tt, nn, Z, 0.020, 0.012, 0.008)
        box(sl, cc + tt * 0.0, tt, nn, Z, 0.007, 0.012, zh)
    center = p + n * surf
    body = new_object('buckle_body', bm, [m_body], origin=center)
    grip = new_object('buckle_grip', gb, [m_grip], origin=center)
    btn = new_object('buckle_button', bb, [m_btn], origin=center)
    slide = new_object('buckle_slides', sl, [m_body], origin=center)
    for o in (grip, btn, slide):
        adopt(o, body)
    return body


def build_control(m_pad, m_pack, m_case, m_lid, m_btn, m_dark):
    """ESP32 제어부 케이스와 Li-Po 배터리 팩. 문서의 '3D 프린팅 보호 하우징'. 스위치 4개."""
    phi = param_from_polar(CASE_ANGLE)
    p, n, t = frame(phi)
    surf = T / 2
    hp_pack = half_phi(phi, 0.30)
    hp_case = half_phi(phi, 0.29)

    pad_bm = bmesh.new()
    sweep(pad_bm, phi - half_phi(phi, 0.40), phi + half_phi(phi, 0.40),
          lambda u: rrect(0.10, surf - 0.002, surf + 0.011, 0.01, seg=2), 8)
    pad = new_object('control_pad', pad_bm, [m_pad], origin=p + n * surf)

    bm = bmesh.new()
    pack_d0, pack_d1 = surf + 0.011, surf + 0.011 + 0.040
    sweep(bm, phi - hp_pack, phi + hp_pack, housing_profiles(0.09, pack_d0, pack_d1, 0.016, 0), 14)
    pack = new_object('control_battery', bm, [m_pack], origin=p + n * surf)

    cm = bmesh.new()
    case_d0 = pack_d1 - 0.002
    case_d1 = case_d0 + 0.058
    sweep(cm, phi - hp_case, phi + hp_case, housing_profiles(0.084, case_d0, case_d1, 0.014, 0.010), 14)
    case = new_object('control_case', cm, [m_case], origin=p + n * surf)

    lm = bmesh.new()
    lid_d1 = case_d1 + 0.016
    sweep(lm, phi - hp_case * 0.88, phi + hp_case * 0.88,
          housing_profiles(0.07, case_d1 - 0.002, lid_d1, 0.012, 0.010), 14)
    lid = new_object('control_lid', lm, [m_lid], origin=p + n * surf)

    # 스위치 4개(START, RETURN, 모드, CANCEL): 뚜껑 위 일렬
    sm = bmesh.new()
    for i in range(4):
        a = phi + (i - 1.5) * 0.058 / speed(phi)
        pp, nn, tt = frame(a)
        cylinder(sm, pp + nn * (lid_d1 + 0.006), nn, 0.017, 0.012, 20, 0)
    sw = new_object('control_switches', sm, [m_btn], origin=p + n * surf)

    # 통풍 홈과 USB 포트
    dm = bmesh.new()
    for i in range(5):
        a = phi + (i - 2) * 0.034 / speed(phi)
        pp, nn, tt = frame(a)
        box(dm, pp + nn * (lid_d1 - 0.001) + Z * 0.060, tt, nn, Z, 0.006, 0.0015, 0.016)
    pp, nn, tt = frame(phi + hp_case)
    box(dm, pp + nn * ((case_d0 + case_d1) / 2) + Z * 0.0, tt, nn, Z, 0.002, 0.012, 0.022)
    dark = new_object('control_ports', dm, [m_dark], origin=p + n * surf)

    for o in (pack, case, lid, sw, dark):
        adopt(o, pad)
    return pad


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def bbox_xy(ob):
    from mathutils import Vector as V
    pts = [ob.matrix_world @ V(c) for c in ob.bound_box]
    xs = [q.x for q in pts]
    ys = [q.y for q in pts]
    return min(xs), max(xs), min(ys), max(ys)


def main():
    clear_scene()
    m_webbing = mat('webbing', '#56616d', rough=0.92, weave=0.8)
    m_binding = mat('webbing_binding', '#8e99a6', rough=0.88, weave=0.5)
    m_pad = mat('sewn_pad', '#69747f', rough=0.9, weave=0.6)
    m_thread = mat('thread', '#e8e2d4', rough=0.7)
    m_body = mat('buckle_polymer', '#20252b', rough=0.42)
    m_btn_buckle = mat('buckle_button', '#8d959f', rough=0.35, metal=0.5)
    m_grip = mat('buckle_grip', '#3a4047', rough=0.5)
    m_pack = mat('battery_pack', '#1a1e23', rough=0.55)
    m_case = mat('case_body', '#2e353d', rough=0.5)
    m_lid = mat('case_lid', '#454e58', rough=0.45)
    m_sw = mat('switch_cap', '#c9cfd6', rough=0.4)
    m_dark = mat('port_dark', '#0b0d10', rough=0.8)

    band = build_band([m_webbing, m_binding])
    build_stitches(m_thread)

    motors = []
    for k in range(8):
        m_house = mat(f'housing_{k}', '#c4cbd3', rough=0.5)
        m_bez = mat(f'bezel_{k}', '#12161a', rough=0.35)
        m_lens = mat(f'lens_{k}', '#1b2027', rough=0.2)
        motors.append(build_motor(k, m_pad, m_house, m_lens, m_bez, m_thread, band))

    buckle = build_buckle(m_body, m_btn_buckle, m_grip)
    control = build_control(m_pad, m_pack, m_case, m_lid, m_sw, m_dark)

    # 검증: 버클·제어부가 모터 하우징과 겹치지 않는다 (띠를 따라 잰 호 길이 틈)
    bpy.context.view_layer.update()

    def phi_range(objs, ref):
        vals = []
        for o in objs:
            for v in o.data.vertices:
                w = o.matrix_world @ v.co
                d = math.atan2(w.x / RX, w.y / RY) - ref
                vals.append((d + math.pi) % (2 * math.pi) - math.pi)
        return min(vals), max(vals)

    def parts(root, skip_pad=True):
        objs = [root] + list(root.children_recursive)
        return [o for o in objs if o.type == 'MESH' and not o.name.startswith('control_pad')]

    problems = []
    for root in motors + [buckle, control]:
        for ch in root.children_recursive:
            dist = (ch.matrix_world.translation - root.matrix_world.translation).length
            if dist > 0.3:
                problems.append(f'{ch.name} is {dist:.2f} from {root.name}')
    groups = [('buckle', parts(buckle), param_from_polar(BUCKLE_ANGLE)),
              ('control', parts(control), param_from_polar(CASE_ANGLE))]
    for name, objs, ref in groups:
        lo, hi = phi_range(objs, ref)
        for k, m in enumerate(motors):
            mref = param_from_polar(k * 45)
            mlo, mhi = phi_range(parts(m), ref)
            # 두 구간 [lo,hi], [mlo,mhi]의 틈(호 길이로 환산)
            gap_phi = max(lo - mhi, mlo - hi)
            gap_arc = gap_phi * speed(ref)
            if gap_arc < 0.03:
                problems.append(f'{name} vs motor_{k}: gap {gap_arc:.3f}')
    if problems:
        print('PLACEMENT PROBLEMS', problems)
        sys.exit(2)

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=os.path.abspath(OUT), export_format='GLB', export_apply=True, export_yup=True,
        export_extras=True, export_materials='EXPORT', export_image_format='AUTO',
        export_cameras=False, export_lights=False,
    )
    print('WROTE', os.path.abspath(OUT), os.path.getsize(OUT), 'bytes')


main()
