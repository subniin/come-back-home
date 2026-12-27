"""시뮬레이션 시나리오 점검. 개발용.

python tools/flow.py <출력 폴더>
- DIR 0~7(1920, 390), 시작·기록·복귀·차단·경로 없음·취소·도착, 녹화 저장과 재생, 큰 화면 토글(좁은 폭 포함),
  터치 세로 끌기, 기본 글꼴 24px, 320px, 200% 확대에 해당하는 크기를 돌린다.
- 콘솔 오류, 실패한 요청, 127.0.0.1 밖 요청을 모두 적는다. 서버와 브라우저는 이 프로세스가 닫는다.
"""
import asyncio, functools, http.server, json, socketserver, sys, threading
from pathlib import Path
from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parent.parent
OUT = Path(sys.argv[1]); OUT.mkdir(parents=True, exist_ok=True)
class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
socketserver.ThreadingTCPServer.daemon_threads = True; socketserver.ThreadingTCPServer.request_queue_size = 128
srv = socketserver.ThreadingTCPServer(('127.0.0.1', 0), functools.partial(H, directory=str(ROOT.parent)))
PORT = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f'http://127.0.0.1:{PORT}/{ROOT.name}/'
LOG = []
def log(*a): LOG.append(' '.join(str(x) for x in a)); print(*a)

SNAP = "() => { const s = window.__cbh.snapshot(); return { phase: s.phase, badge: s.badge.label, lit: s.motors.filter(m => m.on).map(m => m.id), steps: s.steps.length, title: document.getElementById('nowTitle').textContent, chips: [...document.querySelectorAll('#labelLayer .chip')].filter(e => !e.hidden).map(e => e.textContent) }; }"

async def page(b, w, h, touch=False, dpr=1, font=None):
    ctx = await b.new_context(viewport={'width': w, 'height': h}, device_scale_factor=dpr, has_touch=touch, accept_downloads=True)
    await ctx.add_init_script(path=str(Path(__file__).with_name('fake_belt.js')))
    g = await ctx.new_page()
    errs = []
    g.on('console', lambda m: errs.append(m.text[:200]) if m.type == 'error' else None)
    g.on('pageerror', lambda e: errs.append(str(e)[:200]))
    g.on('requestfailed', lambda r: errs.append('failed ' + r.url))
    g.on('request', lambda r: errs.append('external ' + r.url) if not r.url.startswith(f'http://127.0.0.1:{PORT}/') and not r.url.startswith(('data:', 'blob:')) else None)
    if font:  # 브라우저 기본 글꼴 크기 설정과 같은 효과: 루트 글꼴을 바꾼다
        await g.add_init_script(f"document.addEventListener('DOMContentLoaded', () => document.documentElement.style.setProperty('font-size', 'max({font}px, .8333vw)'))")
    await g.goto(URL)
    await g.wait_for_function('window.__cbh && window.__cbh.belt.state.status !== "loading"', timeout=20000)
    return ctx, g, errs

async def until(g, js, t=8000):
    await g.wait_for_function(js, timeout=t, polling='raf')

async def dirs(b, w, h, dpr):
    ctx, g, errs = await page(b, w, h, touch=w < 900, dpr=dpr)
    await g.click('#btnConnect'); await g.wait_for_function('window.__cbh.snapshot().connected')
    for k in range(8):
        await g.evaluate(f"window.__cbh.send('DIR {k}')")
        await g.evaluate('window.scrollTo(0,0)')
        for _ in range(6):
            await until(g, f'window.__cbh.snapshot().motors[{k}].on')
            await g.screenshot(path=str(OUT / f'dir{k}-{w}.png'))
            s = await g.evaluate(SNAP)
            if {k} == set(s['lit']): break
        log(f'DIR {k} @{w}', s['lit'], s['chips'])
        await g.evaluate("window.__cbh.send('OFF')")
        await g.wait_for_timeout(250)
    log(f'dirs {w} errors', errs); await ctx.close()

async def scenario(b):
    ctx, g, errs = await page(b, 1920, 1080)
    await g.click('#btnConnect'); await g.wait_for_function('window.__cbh.snapshot().connected')
    send = lambda c: g.evaluate(f"window.__cbh.send('{c}')")
    await send('START'); await until(g, 'window.__cbh.snapshot().phase === "RECORDING"'); log('시작 ->', await g.evaluate(SNAP))
    for hd in (0, 0, 90, 90, 0):
        await send(f'SIM STEP {hd} 2'); await g.wait_for_timeout(120)
    log('기록 ->', await g.evaluate(SNAP))
    await send('CANCEL'); await g.wait_for_timeout(400); log('기록 중 취소 ->', await g.evaluate(SNAP))
    await send('RETURN'); await until(g, 'window.__cbh.snapshot().phase === "RETURNING"'); log('복귀 ->', await g.evaluate(SNAP))
    await send('BLOCK'); await until(g, 'window.__cbh.snapshot().motors[2].on && window.__cbh.snapshot().motors[6].on', 4000); log('차단 ->', await g.evaluate(SNAP))
    await g.screenshot(path=str(OUT / 'block-1920.png'))
    await until(g, 'window.__cbh.snapshot().phase === "NO_ROUTE"', 8000); log('경로 없음 ->', await g.evaluate(SNAP))
    await until(g, 'window.__cbh.snapshot().motors.every(m => m.on)', 6000); await g.screenshot(path=str(OUT / 'noroute-1920.png')); log('경로 없음 전체 ->', await g.evaluate(SNAP))
    await send('CANCEL'); await g.wait_for_timeout(600); log('취소 ->', await g.evaluate(SNAP))
    await send('RETURN'); await until(g, 'window.__cbh.snapshot().phase === "RETURNING"')
    # 시뮬레이터가 경로 끝까지 되짚으면 도착한다
    for _ in range(40):
        if await g.evaluate('window.__cbh.snapshot().phase') == 'ARRIVED': break
        await g.evaluate("(() => { const s = window.__cbh.snapshot(); const d = s.guide ? s.guide.dir : 0; window.__cbh.send('SIM STEP ' + (((s.steps.length ? s.steps[s.steps.length-1].heading : 0) + d * 45) % 360) + ' 2'); })()")
        await g.wait_for_timeout(150)
    log('도착 시도 ->', await g.evaluate(SNAP))
    await g.screenshot(path=str(OUT / 'arrive-1920.png'))
    # 녹화 저장 -> 재생
    async with g.expect_download() as dl:
        await g.click('#btnSave') if await g.is_visible('#btnSave') else await g.evaluate("document.getElementById('btnSave').click()")
    d = await dl.value; path = OUT / 'rec.jsonl'; await d.save_as(str(path))
    log('녹화 저장 바이트', path.stat().st_size)
    await g.set_input_files('#replayFile', str(path))
    await g.evaluate("document.getElementById('btnReplay').click()")
    await g.wait_for_timeout(800); log('재생 ->', await g.evaluate(SNAP))
    await g.evaluate("document.getElementById('btnReplayStop').click()")
    await g.click('#btnDisconnect'); await g.wait_for_timeout(300); log('끝내기 ->', await g.evaluate(SNAP))
    await g.screenshot(path=str(OUT / 'disconnected-1920.png'))
    log('scenario errors', errs); await ctx.close()

async def narrow(b):
    # 좁은 폭에서도 큰 화면을 켜고 끌 수 있는지, 끄면 원래대로 돌아오는지
    for w, h in ((360, 640), (320, 720), (195, 422), (422, 195)):
        ctx, g, errs = await page(b, w, h, touch=True, dpr=2)
        await g.click('#btnConnect'); await g.wait_for_function('window.__cbh.snapshot().connected')
        vis = await g.is_visible('#btnPresent')
        await g.click('#btnPresent'); on = await g.evaluate("document.documentElement.classList.contains('present')")
        await g.screenshot(path=str(OUT / f'present-{w}x{h}.png'))
        await g.click('#btnPresent'); off = await g.evaluate("document.documentElement.classList.contains('present')")
        cut = await g.evaluate("""() => { const c = document.querySelector('.cmds').getBoundingClientRect(); const bad = [];
          for (const b of document.querySelectorAll('button')) { const r = b.getBoundingClientRect(); if (r.width && r.height > parseFloat(getComputedStyle(b).fontSize) * 3.2) bad.push('wrapped ' + b.textContent); }
          for (const e of document.querySelectorAll('h1,p,dd,dt,.badge,.motor-list li')) { if (e.closest('details:not([open])')) continue; const r = e.getBoundingClientRect(); if (r.width && (r.right > innerWidth + 1 || r.left < -1)) bad.push('off ' + e.textContent.slice(0, 15)); }
          return { overflowX: document.documentElement.scrollWidth - innerWidth, bad }; }""")
        await g.screenshot(path=str(OUT / f'narrow-{w}x{h}.png'), full_page=True)
        log(f'{w}x{h} present button visible', vis, 'on', on, 'off', not off, cut, errs)
        await ctx.close()

async def bigfont(b):
    for w, h in ((390, 844), (1280, 720), (320, 720), (844, 390), (1920, 1080)):
        ctx, g, errs = await page(b, w, h, touch=w < 900, dpr=2 if w < 900 else 1, font=24)
        await g.click('#btnConnect'); await g.wait_for_function('window.__cbh.snapshot().connected')
        r = await g.evaluate("""() => { const q = (s) => document.querySelector(s).getBoundingClientRect(); const bad = [];
          for (const b of document.querySelectorAll('button')) { const r = b.getBoundingClientRect(); if (r.width && r.height > parseFloat(getComputedStyle(b).fontSize) * 3.2) bad.push('wrapped ' + b.textContent); }
          for (const e of document.querySelectorAll('h1,p,dd,dt,.badge,.motor-list li,.chip,.dir')) { if (e.closest('details:not([open])')) continue; const r = e.getBoundingClientRect(); if (r.width && (r.right > innerWidth + 1 || r.left < -1)) bad.push('off ' + e.textContent.slice(0, 15)); }
          const top = document.querySelector('.top'); const sticky = getComputedStyle(top).position === 'sticky';
          return { font: getComputedStyle(document.documentElement).fontSize, overflowX: document.documentElement.scrollWidth - innerWidth, sticky, topH: Math.round(q('.top').height), beltTop: Math.round(q('.belt').top), beltBottom: Math.round(q('.belt').bottom), h: innerHeight, bad }; }""")
        await g.screenshot(path=str(OUT / f'font24-{w}x{h}.png'))
        log(f'font24 {w}x{h}', r, errs)
        await ctx.close()

async def touchdrag(b):
    ctx, g, errs = await page(b, 390, 844, touch=True, dpr=2)
    cdp = await ctx.new_cdp_session(g)
    async def drag(dx, dy):
        x, y = await g.evaluate("(() => { const r = document.getElementById('beltCanvas').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()")
        await cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': x, 'y': y}]})
        for i in range(1, 11):
            await cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': x + dx * i / 10, 'y': y + dy * i / 10}]})
            await g.wait_for_timeout(16)
        await cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
        await g.wait_for_timeout(200)
        return await g.evaluate('({ yaw: Math.round(window.__cbh.belt.view.yaw), pitch: Math.round(window.__cbh.belt.view.pitch), scroll: Math.round(scrollY) })')
    log('touch vertical drag', await drag(0, -160))
    log('touch horizontal drag', await drag(-140, 0))
    log('touch errors', errs); await ctx.close()

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(channel='chrome', headless=True, args=['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--hide-scrollbars'])
        await asyncio.gather(dirs(b, 1920, 1080, 1), dirs(b, 390, 844, 2), scenario(b), narrow(b), bigfont(b), touchdrag(b))
        await b.close()
    (OUT / 'flow.txt').write_text('\n'.join(LOG), encoding='utf8')

asyncio.run(main())
