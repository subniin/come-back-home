"""단독 사이트 점검(창 없이). 먼저 build.mjs를 돌린다. 사이트는 이 파일을 쓰지 않는다.

python simulator-standalone/check.py <출력 폴더> [주소]
주소가 없으면 dist를 루트(/)로 연다. 주소를 주면(배포된 /sim/ 등) 그것을 열고 숫자는 dist와 비교한다.
장면 5개와 조건 8개, 시점, 안내, 시험, 재생, 속도를 눌러 보고 화면 숫자를 결과 파일과 비교한다.
1920x1080, 1280x800, 1280x720에서 스크롤과 잘림, 휴대폰에서 가로 넘침을 재고, 빠진 파일, 콘솔 오류, 외부 요청을 찾는다.
"""
import asyncio, functools, http.server, json, socketserver, sys, threading
from pathlib import Path
from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parent / 'dist'
OUT = Path(sys.argv[1]); OUT.mkdir(parents=True, exist_ok=True)
RES = json.loads((ROOT / 'sim/results.json').read_text(encoding='utf8'))
sys.stdout.reconfigure(encoding='utf8')

class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
socketserver.ThreadingTCPServer.daemon_threads = True; socketserver.ThreadingTCPServer.request_queue_size = 128
srv = socketserver.ThreadingTCPServer(('127.0.0.1', 0), functools.partial(H, directory=str(ROOT)))
URL = sys.argv[2] if len(sys.argv) > 2 else f'http://127.0.0.1:{srv.server_address[1]}/'
ORIGIN = '/'.join(URL.split('/')[:3]) + '/'
threading.Thread(target=srv.serve_forever, daemon=True).start()
bad = []

# 화면 밖으로 나가거나 부모 안에서 잘린 것, 서로 겹친 단추 묶음
FIT = '''() => { const out = [], D = document.documentElement;
  if (D.scrollWidth > innerWidth) out.push(`가로 넘침 ${D.scrollWidth}`);
  if (innerWidth >= 900) {
    if (D.scrollHeight > innerHeight) out.push(`세로 넘침 ${D.scrollHeight}`);
    for (const e of document.querySelectorAll('.solo-top, .tabs button, .seg button, .play, #clock, .belt, .now > div, .score, .score td, .score th')) {
      const r = e.getBoundingClientRect(); if (!r.width) continue;
      if (r.bottom > innerHeight + 1 || r.right > innerWidth + 1 || r.left < 0 || r.top < 0) out.push('화면 밖 ' + (e.id || e.className || e.textContent));
      if (e.scrollWidth > e.clientWidth + 1 && e.tagName !== 'TD' && e.tagName !== 'TH') out.push('잘림 ' + (e.id || e.className || e.textContent));
    }
    if (document.querySelector('.belt').clientHeight < 180) out.push('벨트가 너무 낮음 ' + document.querySelector('.belt').clientHeight);
  }
  const box = ['#variants', '#views', '.sim-say h1'].map((s) => document.querySelector(s).getBoundingClientRect()).filter((r) => r.width);
  for (let i = 0; i < box.length; i++) for (let j = i + 1; j < box.length; j++) { const a = box[i], b = box[j]; if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) out.push('겹침'); }
  const lab = [...document.querySelectorAll('.tag3d:not([hidden])')].map((e) => e.getBoundingClientRect()).filter((r) => r.width);
  for (const a of lab) for (const b of box) if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) out.push('지도 이름표를 가림');
  return out; }'''

async def size(b, w, h):
    ctx = await b.new_context(viewport={'width': w, 'height': h}, device_scale_factor=2 if w < 900 else 1, has_touch=w < 900)
    g = await ctx.new_page(); at = f'{w}x{h}'
    say = lambda s: bad.append(f'{at} {s}')
    g.on('console', lambda m: say(f'console {m.text[:200]}') if m.type in ('error', 'warning') and 'GPU stall' not in m.text else None)
    g.on('pageerror', lambda e: say(f'pageerror {str(e)[:200]}'))
    g.on('request', lambda r: say(f'외부 요청 {r.url}') if not r.url.startswith((ORIGIN, 'data:', 'blob:')) else None)
    g.on('response', lambda r: say(f'{r.status} {r.url}') if r.status >= 400 else None)
    await g.goto(URL)
    await g.wait_for_function('window.__sim?.run && window.__sim.building && window.__sim.belt.state.status === "ok"', timeout=30000)
    body = await g.inner_text('body')
    if '[가정 포함]' not in body: say('가정 표시 없음')
    for word in ('실시간 화면', '이 결과를 읽는 법', '무엇을 바꿨나', '입력값과 출처', '보여 주는 시험은'):
        if word in body: say(f'빼기로 한 글이 남음: {word}')

    for v in RES['variants']:
        await g.click(f'#scenes [data-v="{v["scene"]}"]')
        await g.wait_for_function(f'window.__sim.variant.scene === {v["scene"]} && window.__sim.run')
        if v['scene'] == 4:
            await g.click(f'#variants [data-v="{v["id"]}"]')
        for guide in ('old', 'new'):
            await g.click(f'#guides [data-v={guide}]')
            for pick in ('p90', 'median'):
                await g.click(f'#picks [data-v={pick}]')
                run = json.loads((ROOT / f'sim/run-{v["id"]}-{pick}{"-old" if guide == "old" else ""}.json').read_text(encoding='utf8'))
                await g.wait_for_function(f'(() => {{ const r = window.__sim.run; return window.__sim.variant.id === "{v["id"]}" && r.pick === "{pick}" && r.guide === "{guide}" && r.distM === {run["distM"]}; }})()', timeout=8000)
                # 끝으로 옮기면 결과 제목이 결과 파일과 같아야 한다
                await g.evaluate('window.__sim.seek(1e9)')
                want = {'success': '성공', 'falseArrival': '잘못된 도착', 'notArrived': '막힌 길' if run['reason'] == 'blocked' else '미도착'}[run['outcome']]
                # 컴퓨터가 바쁘면 화면이 늦게 그려지므로 제목이 바뀔 때까지 기다린다. 끝내 다르면 아래에서 걸린다
                try: await g.wait_for_function(f'document.querySelector("#title").textContent.includes("{want}")', timeout=3000)
                except Exception: pass
                title = await g.inner_text('#title')
                if want not in title: say(f'{v["id"]} {guide} {pick} 제목 {title} != {want}')
        rows = await g.evaluate('[...document.querySelectorAll("#score tr")].filter(r => r.offsetHeight).map(r => [...r.querySelectorAll("td")].filter(d => d.offsetWidth).map(d => +d.textContent))')
        if rows != [[v[k][c] for c in ('success', 'falseArrival', 'notArrived')] for k in ('oldAfter', 'after')]: say(f'{v["id"]} 표 {rows}')
        for f in await g.evaluate(FIT): say(f'{v["id"]} {f}')
        if v['id'] == 's4-corner-short': await g.evaluate('window.__sim.seek(window.__sim.run.events.find(e => e[1] === "통신 끊김")[0] + 3000)'); await g.wait_for_timeout(400); await g.screenshot(path=str(OUT / f'{at}-scene4-cut.png'))

    # 장면 1을 실제로 눌러 끝까지 재생
    await g.click('#scenes [data-v="1"]'); await g.wait_for_function('window.__sim.variant.id === "s1"'); await g.wait_for_timeout(200)
    await g.screenshot(path=str(OUT / f'{at}-start.png'))
    await g.click('#speeds [data-v="4"]'); await g.click('#play')
    await g.wait_for_function('window.__sim.t > 2000', timeout=20000)
    back = await g.evaluate('window.__sim.run.events.find(e => e[1] === "복귀 시작")[0]')
    await g.evaluate(f'window.__sim.seek({back + 11000})')
    try: await g.wait_for_function('document.querySelector(".chip[data-kind=on]:not([hidden])")', timeout=8000, polling='raf')
    except Exception: say('울리는 모터 표시가 안 보임')
    await g.click('#play')
    if await g.evaluate('window.__sim.playing'): say('멈춤이 안 됨')
    for view in ('all', 'follow', 'person'):
        await g.click(f'#views [data-v={view}]'); await g.wait_for_timeout(2500)
        if (await g.inner_text('#trueDist') == '-') != (view == 'person'): say(f'{view} 진짜 거리 표시')
        await g.screenshot(path=str(OUT / f'{at}-{view}.png'))
    await g.click('#views [data-v=all]')
    await g.evaluate('window.__sim.setSpeed(12)'); await g.click('#play')
    await g.wait_for_function('!window.__sim.playing', timeout=60000)
    await g.wait_for_timeout(300); await g.screenshot(path=str(OUT / f'{at}-end.png'), full_page=w < 900)
    for f in await g.evaluate(FIT): say(f'끝 {f}')
    print(at, await g.inner_text('#title'), await g.inner_text('#play'), await g.inner_text('#trueDist'))
    await ctx.close()

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(channel='chrome', headless=True, args=['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio'])
        await asyncio.gather(*[size(b, w, h) for w, h in ((1920, 1080), (1280, 800), (1280, 720), (390, 844))])
        await b.close()
try: asyncio.run(main())
except Exception as e: bad.append('중단: ' + str(e)[:400])
print('문제:', *(bad or ['없음']), sep='\n  ')
sys.exit(bool(bad))
