"""DIR 0~7을 차례로 켜서 찍고, 켜진 모터가 화면에서 얼마나 보이는지(빨간 화소 수) 비교한다. 개발용.

python tools/dirs.py <출력 폴더> [WxH[:present] ...]   기본: 1920x1080:present 390x844
"""
import asyncio, functools, http.server, socketserver, sys, threading
from pathlib import Path
from PIL import Image
from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parent.parent
OUT = Path(sys.argv[1]); OUT.mkdir(parents=True, exist_ok=True)
JOBS = sys.argv[2:] or ['1920x1080:present', '390x844']
class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
socketserver.ThreadingTCPServer.daemon_threads = True; socketserver.ThreadingTCPServer.request_queue_size = 128
srv = socketserver.ThreadingTCPServer(('127.0.0.1', 0), functools.partial(H, directory=str(ROOT)))
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f'http://127.0.0.1:{srv.server_address[1]}/'

def red(path, box):
    im = Image.open(path).convert('RGB').crop(box)
    return sum(1 for r, g, b in im.getdata() if r > 170 and g < 110 and b < 100 and r - g > 110)

async def job(b, spec):
    size, _, mode = spec.partition(':')
    w, h = map(int, size.split('x'))
    dpr = 2 if w < 900 else 1
    ctx = await b.new_context(viewport={'width': w, 'height': h}, device_scale_factor=dpr)
    await ctx.add_init_script(path=str(Path(__file__).with_name('fake_belt.js')))
    g = await ctx.new_page()
    errs = []
    g.on('pageerror', lambda e: errs.append(str(e)))
    g.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    await g.goto(URL)
    await g.wait_for_function('window.__cbh && window.__cbh.belt.state.status === "ok"', timeout=20000)
    await g.click('#btnConnect'); await g.wait_for_function('window.__cbh.snapshot().connected')
    if mode == 'present':
        await g.click('#btnPresent')
    await g.wait_for_timeout(300)
    r = await g.evaluate("(() => { const r = document.getElementById('beltCanvas').getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; })()")
    box = tuple(int(v * dpr) for v in r)
    counts, shots = [], []
    for k in range(8):
        await g.evaluate(f"window.__cbh.send('DIR {k}')")
        p = OUT / f'dir{k}-{size}{"-" + mode if mode else ""}.png'
        for _ in range(8):
            await g.wait_for_function(f'window.__cbh.snapshot().motors[{k}].on', timeout=5000, polling='raf')
            await g.screenshot(path=str(p))
            lit = await g.evaluate('window.__cbh.snapshot().motors.filter(m => m.on).map(m => m.id)')
            if lit == [k]: break
        counts.append(red(p, box)); shots.append(p)
        await g.evaluate("window.__cbh.send('OFF')"); await g.wait_for_timeout(300)
    # 벨트 영역만 모아 한 장으로
    tiles = [Image.open(s).convert('RGB').crop(box) for s in shots]
    tw = 480; th = int(tiles[0].height * tw / tiles[0].width)
    sheet = Image.new('RGB', (tw * 4, th * 2), '#121417')
    for i, t in enumerate(tiles): sheet.paste(t.resize((tw, th)), ((i % 4) * tw, (i // 4) * th))
    sheet.save(OUT / f'dirs-{size}{"-" + mode if mode else ""}.png')
    lo, hi = min(counts), max(counts)
    print(spec, 'red px per DIR', counts, 'min/max', round(lo / hi, 2) if hi else 0, 'errors', errs)
    await ctx.close()

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(channel='chrome', headless=True, args=['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--hide-scrollbars'])
        await asyncio.gather(*(job(b, s) for s in JOBS))
        await b.close()

asyncio.run(main())
