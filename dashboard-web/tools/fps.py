"""프레임 측정. 유리 흐림 켬(기본)과 끔(prefers-contrast: more로 흐림 없음)을 비교한다. 개발용.
python tools/fps.py [초]"""
import asyncio, functools, http.server, socketserver, sys, threading
from pathlib import Path
from playwright.async_api import async_playwright
ROOT = Path(__file__).resolve().parent.parent
SEC = float(sys.argv[1]) if len(sys.argv) > 1 else 8
class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
socketserver.ThreadingTCPServer.daemon_threads = True
srv = socketserver.ThreadingTCPServer(('127.0.0.1', 0), functools.partial(H, directory=str(ROOT)))
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f'http://127.0.0.1:{srv.server_address[1]}/'
MEASURE = """async (sec) => { const t = []; await new Promise((res) => { const f = (n) => { t.push(n); if (n - t[0] < sec * 1000) requestAnimationFrame(f); else res(); }; requestAnimationFrame(f); });
  const d = t.slice(1).map((v, i) => v - t[i]).sort((a, b) => a - b); const avg = d.reduce((a, b) => a + b, 0) / d.length;
  return { frames: d.length, fps: +(1000 / avg).toFixed(1), avg: +avg.toFixed(2), p95: +d[Math.floor(d.length * 0.95)].toFixed(2), max: +d[d.length - 1].toFixed(2), over20: d.filter((x) => x > 20).length }; }"""
async def run(p, w, h, contrast, present):
    b = await p.chromium.launch(channel='chrome', headless=False, args=['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--window-position=-3000,0', f'--window-size={w},{h}'])
    ctx = await b.new_context(viewport={'width': w, 'height': h}, contrast=contrast)
    await ctx.add_init_script(path=str(Path(__file__).with_name('fake_belt.js')))
    g = await ctx.new_page(); await g.goto(URL)
    await g.wait_for_function('window.__cbh && window.__cbh.belt.state.status === "ok"', timeout=20000)
    await g.click('#btnConnect'); await g.wait_for_function('window.__cbh.snapshot().connected')
    await g.evaluate("""async () => { const c = window.__cbh; c.send('START'); await new Promise(r => setTimeout(r, 300));
      for (const h of [0, 0, 90, 90, 0]) { c.send('SIM STEP ' + h + ' 2'); await new Promise(r => setTimeout(r, 100)); } c.send('RETURN'); }""")
    if present: await g.click('#btnPresent')
    await g.wait_for_timeout(1000)
    r = await g.evaluate(MEASURE, SEC)
    blur = await g.evaluate("getComputedStyle(document.querySelector('.route')).backdropFilter")
    print(f'{w}x{h}', 'present' if present else 'normal', 'glass' if contrast == 'no-preference' else 'no-blur', blur, r)
    await b.close()
async def main():
    async with async_playwright() as p:
        for w, h in ((1920, 1080), (3840, 2160)):
            for present in (False, True):
                for c in ('no-preference', 'more'):
                    await run(p, w, h, c, present)
asyncio.run(main())
