"""Generate banner-light.svg / banner-dark.svg.

Same mechanism as the profile banner (subniin/subniin assets/build.py):
480 dots, one 6s slot = one full turn, shape forms in the first 20%,
holds until 78%, dissolves in the last 22%, faces front mid-slot.
The model is a haptic belt: strap rings, 8 motor discs, front control box.
"""

import math
import random
from pathlib import Path

N = 480
SLOT = 6
STEPS = 20
PITCH, SCALE, COLOR = 18, 118, "#e8871e"
CX, CY = 965, 182


def ring(cx, cy, cz, r, axis="z", n=40):
    pts = []
    for i in range(n + 1):
        a = 2 * math.pi * i / n
        c, s = r * math.cos(a), r * math.sin(a)
        pts.append({"z": (cx + c, cy + s, cz), "y": (cx + c, cy, cz + s)}[axis])
    return pts


def flat(points, z, close=True):
    p = [(x, y, z) for x, y in points]
    return p + p[:1] if close else p


def rect(x0, y0, x1, y1, z):
    return flat([(x0, y0), (x1, y0), (x1, y1), (x0, y1)], z)


def extrude(points, d):
    return [flat(points, d), flat(points, -d)] + [[(x, y, d), (x, y, -d)] for x, y in points]


def belt():
    out = []
    # Strap: two elliptical rings (top/bottom edges) + verticals
    for y in (-.28, .28):
        out.append([(1.35 * math.cos(a), y, .95 * math.sin(a))
                    for a in [2 * math.pi * i / 64 for i in range(65)]])
    for i in range(16):
        a = 2 * math.pi * i / 16
        x, z = 1.35 * math.cos(a), .95 * math.sin(a)
        out.append([(x, -.28, z), (x, .28, z)])
    # 8 vibration motors around the waist, discs facing outward
    for k in range(8):
        a = 2 * math.pi * k / 8 + math.pi / 2
        cx, cz = 1.38 * math.cos(a), .98 * math.sin(a)
        # disc in the tangent plane
        tx, tz = -math.sin(a), math.cos(a)
        for r in (.17, .09):
            out.append([(cx + r * math.cos(t) * tx, r * math.sin(t), cz + r * math.cos(t) * tz)
                        for t in [2 * math.pi * i / 24 for i in range(25)]])
    # Control box at the front
    out += extrude([(-.3, -.34), (.3, -.34), (.3, .34), (-.3, .34)], .12)
    out = [[(x, y, z + 1.0) if abs(x) <= .3 and abs(y) <= .34 and abs(z) <= .12 else (x, y, z)
            for x, y, z in line] for line in out]
    return out


def sample(lines, n):
    seg = [(a, b, math.dist(a, b)) for line in lines for a, b in zip(line, line[1:], strict=False)]
    total, out, k, acc = sum(s[2] for s in seg), [], 0, 0.0
    for i in range(n):
        d = (i + .5) * total / n
        while k < len(seg) - 1 and acc + seg[k][2] < d:
            acc += seg[k][2]
            k += 1
        a, b, length = seg[k]
        t = (d - acc) / length if length else 0
        out.append(tuple(p + (q - p) * t for p, q in zip(a, b, strict=True)))
    return out


def project(p, theta, pitch, cx, cy, scale):
    x, y, z = p
    x, z = x * math.cos(theta) + z * math.sin(theta), z * math.cos(theta) - x * math.sin(theta)
    f = math.radians(pitch)
    y, z = y * math.cos(f) - z * math.sin(f), y * math.sin(f) + z * math.cos(f)
    k = scale * 5 / (5 - z)
    return cx + x * k, cy - y * k


def path(pts):
    return "".join(f"M{x:.0f} {y:.0f}h0" for x, y in pts)


def ease(t):
    return t * t * (3 - 2 * t)


rnd = random.Random(7)
CLOUD = []
while len(CLOUD) < N:
    p = [rnd.uniform(-1, 1) for _ in range(3)]
    if sum(v * v for v in p) <= 1:
        CLOUD.append((p[0] * 1.75, p[1] * 1.35, p[2] * 1.2))
MODEL = sample(belt(), N)
rnd.shuffle(MODEL)


def build(theme: str) -> str:
    frames = []
    for s in range(STEPS):
        u = s / STEPS
        theta = 2 * math.pi * (u - .5)
        a = ease(min(1, u / .2)) if u < .2 else 1 - ease(max(0, (u - .78) / .22))
        pc, sc = 12 + (PITCH - 12) * a, 115 + (SCALE - 115) * a
        frames.append([
            project(tuple(c + (m - c) * a for c, m in zip(cp, mp, strict=True)), theta, pc, CX, CY, sc)
            for cp, mp in zip(CLOUD, MODEL, strict=True)
        ])
    frames.append(frames[0])
    timing = f'dur="{SLOT}s" begin="-{SLOT * .4:.1f}s" repeatCount="indefinite"'
    cut = N * 2 // 3
    moving = ""
    for lo, hi, w, op in ((0, cut, 4.4, 1), (cut, N, 3.2, .65)):
        vals = ";".join(path(f[lo:hi]) for f in frames)
        moving += (
            f'<path fill="none" stroke="{COLOR}" stroke-width="{w}" stroke-linecap="round" '
            f'opacity="{op}" d="{path(frames[STEPS // 2][lo:hi])}">'
            f'<animate attributeName="d" values="{vals}" {timing}/></path>'
        )
    if theme == "light":
        bg, border, title, sub = "#f6f8fa", "#d1d9e0", "#1f2328", "#59636e"
    else:
        bg, border, title, sub = "#0f141b", "#2a313c", "#f0f6fc", "#9198a1"
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="400" viewBox="0 0 1280 400" font-family="-apple-system,'Segoe UI',Helvetica,Arial,sans-serif" role="img" aria-label="Come Back Home">
<rect x=".5" y=".5" width="1279" height="399" rx="24" fill="{bg}" stroke="{border}"/>
{moving}
<text x="70" y="150" font-size="52" font-weight="700" fill="{title}">Come Back Home</text>
<text x="72" y="205" font-size="21" fill="{sub}">Haptic belt that guides rescuers back out</text>
<text x="72" y="245" font-size="17" font-family="monospace" fill="{sub}">ESP32 · BLE · PDR · 8-channel haptic</text>
</svg>
'''


if __name__ == "__main__":
    here = Path(__file__).parent
    for theme in ("light", "dark"):
        (here / f"banner-{theme}.svg").write_text(build(theme), encoding="utf-8")
        print(theme, (here / f"banner-{theme}.svg").stat().st_size)
