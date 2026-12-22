"""벨트 질감을 계산으로 만든다. python model/tex.py  (numpy, Pillow)
타일 한 장은 24mm. u는 띠의 폭 방향, v는 둘레 방향이다. 색은 LOOK의 색에 곱하므로 밝은 회색으로 둔다."""
import numpy as np
from pathlib import Path
from PIL import Image
OUT = Path(__file__).resolve().parent.parent / 'tex'
N = 512
v, u = np.mgrid[0:N, 0:N] / N
rng = np.random.default_rng(7)

def noise(su, sv):
    """이어 붙는 잡음. su, sv: 흐림 크기(픽셀)."""
    f = np.fft.fftfreq(N)
    k = np.exp(-2 * np.pi**2 * ((f[None, :] * su)**2 + (f[:, None] * sv)**2))
    a = np.fft.ifft2(np.fft.fft2(rng.standard_normal((N, N))) * k).real
    return a / a.std()

def save(name, h, depth, color=None):
    """h: 높이(0~1), depth: 높이 1이 차지하는 픽셀 수."""
    gx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * depth / 2
    gy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) * depth / 2
    n = np.stack([-gx, gy, np.ones_like(h)], -1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    Image.fromarray(np.uint8(np.clip(n * 127.5 + 127.5, 0, 255))).save(OUT / f'{name}_n.jpg', quality=90, subsampling=0)
    if color is not None:
        Image.fromarray(np.uint8(np.clip(color, 0, 1) * 255)).convert('RGB').save(OUT / f'{name}_c.jpg', quality=88)

# 나일론 웨빙: 둘레 방향 실 24가닥(1mm)이 떴다 가라앉는 헤링본
Y = 24
i = np.floor(u * Y)
zig = np.where(i % 8 < 4, i % 8, 7 - i % 8)
yarn = np.sqrt(np.clip(1 - (2 * (u * Y - i) - 1)**2, 0, 1))
over = .5 + .5 * np.cos(2 * np.pi * (v * 10 + zig / 4))
fib = noise(.8, 9)
h = yarn * (.35 + .65 * over**.7) + .035 * fib
tint = rng.normal(0, .025, Y)[i.astype(int)]
save('web', h, 6, .52 + .40 * np.clip(h, 0, 1) + tint + .02 * fib)

# 가장자리 테이프: 폭 방향 골(1.5mm)
rib = np.abs(np.sin(np.pi * v * 16))**.7
h = rib + .05 * noise(7, .8)
save('tape', h, 7, .62 + .30 * np.clip(h, 0, 1))

# 안감: 구멍 난 3D 메시(3mm 간격, 엇갈린 줄)
d = np.full((N, N), 9.)
for r in range(10):
    for c in range(-1, 9):
        d = np.minimum(d, np.hypot((u * 8 - c - (r % 2) / 2 - .25), (((v * 10 - r - .5 + 5) % 10) - 5) * .8))
hole = 1 / (1 + np.exp(-(d - .27) / .035))
h = hole + .04 * noise(1.2, 1.2)
save('mesh', h, 8, .34 + .56 * hole + .02 * noise(1.5, 1.5))

# 플라스틱 표면의 고운 사출 무늬
save('grain', noise(2.2, 2.2) * .5, .55)
