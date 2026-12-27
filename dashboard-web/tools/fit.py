"""첫 화면 맞춤 점검(검토 지적 2~5). 개발용. python tools/fit.py <출력 폴더>"""
import asyncio, functools, http.server, json, socketserver, sys, tempfile, threading
from pathlib import Path
from playwright.async_api import async_playwright
ROOT = Path(__file__).resolve().parent.parent
OUT = Path(sys.argv[1]); OUT.mkdir(parents=True, exist_ok=True)
class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
socketserver.ThreadingTCPServer.daemon_threads = True; socketserver.ThreadingTCPServer.request_queue_size = 128
srv = socketserver.ThreadingTCPServer(('127.0.0.1', 0), functools.partial(H, directory=str(ROOT)))
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f'http://127.0.0.1:{srv.server_address[1]}/'
# (이름, 폭, 높이, 루트 글꼴px 또는 None, CSS zoom 또는 None, 큰 화면)
ONLY = [a for a in sys.argv[2:] if not a.startswith('--')]
CASES = [('360x640', 360, 640, None, None, False), ('font24-390x844', 390, 844, 24, None, False), ('font24-1280x720', 1280, 720, 24, None, False),
         ('font24-1920x1080', 1920, 1080, 24, None, False), ('font24-320x720', 320, 720, 24, None, False), ('font24-844x390', 844, 390, 24, None, False),
         ('zoom200-390x844', 390, 844, None, 2, False), ('zoom200-844x390', 844, 390, None, 2, False),
         ('present-360x640', 360, 640, None, None, True), ('present-667x375', 667, 375, None, None, True), ('present-844x390', 844, 390, None, None, True),
         ('present-768x1024', 768, 1024, None, None, True), ('present-390x844', 390, 844, None, None, True), ('667x375', 667, 375, None, None, False)]
PROBE = r"""() => {
  // CSS zoom이 걸리면 getBoundingClientRect는 확대된 화면 좌표, 계산된 글꼴 크기는 확대 전 값이다
  const z = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
  const R = (s) => { const e = document.querySelector(s); return e ? e.getBoundingClientRect() : null; };
  const H = innerHeight, W = innerWidth, inV = (s) => { const r = R(s); return !!r && r.width > 0 && r.top >= -1 && r.bottom <= H + 1; };
  const bad = []; let right = 0, bottom = 0;
  for (const e of document.querySelectorAll('body *')) { if (e.closest('details:not([open])') && !e.closest('summary')) continue; const r = e.getBoundingClientRect(); if (r.width) { right = Math.max(right, r.right); bottom = Math.max(bottom, r.bottom + scrollY); } }
  for (const b of document.querySelectorAll('button')) { if (b.closest('details:not([open])')) continue; const r = b.getBoundingClientRect(); if (r.width && r.height > parseFloat(getComputedStyle(b).fontSize) * z * 3.2) bad.push('wrapped ' + b.textContent.trim()); if (r.width && r.right > W + 1) bad.push('off ' + b.textContent.trim()); }
  return { overflowX: Math.round(right - W), scroll: Math.round(bottom - H),
    view: { title: inV('.say h1'), belt: inV('.belt'), route: inV('.route'), routeCanvas: inV('.route-view'), cmds: inV('.cmds') },
    routeBottom: Math.round((R('.route') || {}).bottom || 0), tall: [...document.querySelectorAll('body *')].map((e) => [e.getBoundingClientRect().height, (e.id || e.className || e.tagName) + '']).sort((a, b) => b[0] - a[0]).slice(0, 4).map((x) => x[1] + ' ' + Math.round(x[0])).join(', '), parts: ['.top', '.say', '.belt', '.route', '.act'].map((q) => { const r = R(q); return r && r.height ? q + ' ' + Math.round(r.top) + '-' + Math.round(r.bottom) : q + ' -'; }).join('  '), H, bad, font: getComputedStyle(document.documentElement).fontSize };
}"""
ARGS = ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--hide-scrollbars']
async def one(p, b, name, w, h, font, zoom, present):
    opts = dict(viewport={'width': w, 'height': h}, device_scale_factor=2 if w < 900 else 1, has_touch=w < 900)
    if font:  # 실제 브라우저 설정(기본 글꼴 크기)을 프로필 Preferences에 넣고 띄운다
        d = Path(tempfile.mkdtemp(prefix='cbh-font')); (d / 'Default').mkdir()
        (d / 'Default' / 'Preferences').write_text(json.dumps({'webkit': {'webprefs': {'default_font_size': font}}}))
        ctx = await p.chromium.launch_persistent_context(str(d), channel='chrome', headless=True, args=ARGS, **opts)
    else:
        ctx = await b.new_context(**opts)
        await ctx.add_init_script(path=str(Path(__file__).with_name('fake_belt.js')))
    g = await ctx.new_page(); errs = []
    g.on('pageerror', lambda e: errs.append(str(e))); g.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    if zoom: await g.add_init_script(f"document.addEventListener('DOMContentLoaded', () => document.documentElement.style.zoom = '{zoom}')")
    await g.goto(URL)
    await g.wait_for_function('window.__cbh && window.__cbh.belt.state.status === "ok"', timeout=20000)
    await g.click('#btnConnect'); await g.wait_for_function('window.__cbh.snapshot().connected')
    await g.evaluate("""async () => { const c = window.__cbh; c.send('START'); await new Promise(r => setTimeout(r, 300));
      for (const h of [0, 0, 90, 90, 0, 0, 270]) { c.send('SIM STEP ' + h + ' 2'); await new Promise(r => setTimeout(r, 120)); } c.send('RETURN'); }""")
    if present: await g.evaluate("document.getElementById('btnPresent').click()")
    await g.wait_for_timeout(900); await g.evaluate('window.scrollTo(0, 0)'); await g.wait_for_timeout(100)
    r = await g.evaluate(PROBE); r['errors'] = errs
    await g.screenshot(path=str(OUT / f'{name}.png'))
    await ctx.close(); return name, r
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(channel='chrome', headless=True, args=ARGS)
        res = await asyncio.gather(*(one(p, b, *c) for c in CASES if not ONLY or c[0] in ONLY)); await b.close()
    for n, r in res: print(n, 'ox', r['overflowX'], 'scroll', r['scroll'], ''.join(k[0] if v else '-' for k, v in r['view'].items()), 'routeBottom', r['routeBottom'], '/', r['H'], r['font'], r['bad'], r['errors'])
    if '--parts' in sys.argv: [print(n, r['parts'], '|', r['tall']) for n, r in res]
    (OUT / 'fit.json').write_text(json.dumps(dict(res), ensure_ascii=False, indent=1), encoding='utf8')
asyncio.run(main())
