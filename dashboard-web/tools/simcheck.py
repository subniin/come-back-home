"""복귀 시뮬레이터 화면 점검. 개발용이며 페이지는 이 파일을 쓰지 않는다.

python tools/simcheck.py <출력 폴더> [조건 id ...]
- 조건마다 처음부터 끝까지 재생하고, 끝난 글과 화면 숫자가 결과 파일과 같은지, 콘솔 오류와 외부 요청이 없는지 본다.
- 넓은 화면 1920x1080, 휴대폰 390x844에서 가로 넘침을 재고 사진을 남긴다.
"""
import asyncio, functools, http.server, json, socketserver, sys, threading
from pathlib import Path
from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parent.parent
OUT = Path(sys.argv[1]); OUT.mkdir(parents=True, exist_ok=True)
RES = json.loads((ROOT / 'sim/results.json').read_text(encoding='utf8'))
IDS = sys.argv[2:] or [v['id'] for v in RES['variants']]
sys.stdout.reconfigure(encoding='utf8')

class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
socketserver.ThreadingTCPServer.daemon_threads = True; socketserver.ThreadingTCPServer.request_queue_size = 128
srv = socketserver.ThreadingTCPServer(('127.0.0.1', 0), functools.partial(H, directory=str(ROOT)))
URL = f'http://127.0.0.1:{srv.server_address[1]}/'
threading.Thread(target=srv.serve_forever, daemon=True).start()
bad = []

async def page(b, w, h, vid):
    ctx = await b.new_context(viewport={'width': w, 'height': h}, device_scale_factor=2 if w < 900 else 1, has_touch=w < 900)
    g = await ctx.new_page()
    g.on('console', lambda m: bad.append(f'{vid} {w} console {m.text[:200]}') if m.type in ('error', 'warning') and 'GPU stall' not in m.text else None)
    g.on('pageerror', lambda e: bad.append(f'{vid} {w} pageerror {str(e)[:200]}'))
    g.on('request', lambda r: bad.append(f'외부 요청 {r.url}') if not r.url.startswith((URL, 'data:', 'blob:')) else None)
    await g.goto(f'{URL}simulator.html#{vid}')
    await g.wait_for_function('window.__sim?.run && window.__sim.belt.state.status === "ok"', timeout=12000)
    return ctx, g

async def play(b, sem, w, h, vid, pick):
    async with sem:
        ctx, g = await page(b, w, h, vid)
        if pick == 'p90':
            await g.click('#picks [data-v=p90]')
            await g.wait_for_function('window.__sim.run.pick === "p90"')
        run = json.loads((ROOT / f'sim/run-{vid}-{pick}.json').read_text(encoding='utf8'))
        v = next(x for x in RES['variants'] if x['id'] == vid)
        name = f'{vid}-{pick}-{w}'
        await g.evaluate('window.__sim.setSpeed(8)')
        await g.click('#play')
        mid = next(e[0] for e in run['events'] if e[1] == '복귀 시작') + 12000
        cut = [e[0] for e in run['events'] if e[1] == '통신 끊김']
        if cut: mid = cut[0] + 3000
        await g.wait_for_function(f'window.__sim.t > {mid}', timeout=60000)
        await g.evaluate('window.__sim.setSpeed(1)')
        try: await g.wait_for_function('document.querySelector(".chip[data-kind=on]:not([hidden])")', timeout=4000, polling='raf')
        except Exception: pass
        await g.screenshot(path=str(OUT / f'{name}-mid.png'))
        await g.evaluate('window.__sim.setSpeed(8)')
        await g.wait_for_function('!window.__sim.playing', timeout=60000)
        got = await g.evaluate('''() => ({ title: title.textContent, sub: sub.textContent, note: scoreNote.textContent, dist: trueDist.textContent,
          rows: [...document.querySelectorAll('#score tr')].map(r => [...r.querySelectorAll('td')].map(d => +d.textContent)),
          cmp: [...document.querySelectorAll('#compare section')].map(s => [...s.querySelectorAll('tbody tr')].map(r => [...r.children].map(c => c.textContent))),
          ox: document.documentElement.scrollWidth - innerWidth, cut: [...document.querySelectorAll('#compare .scroll')].some(d => d.scrollWidth > d.clientWidth), evidence: document.querySelector('.badge').textContent.includes('[가정 포함]') })''')
        s = lambda k: [v[k]['success'], v[k]['falseArrival'], v[k]['notArrived']]
        want = {'success': '성공', 'falseArrival': '잘못된 도착', 'notArrived': '막힌 길' if run['reason'] == 'blocked' else '미도착'}[run['outcome']]
        checks = {'제목': want in got['title'], '거리': f"{run['distM']:.2f} m" in got['sub'], '표': got['rows'] == [s('before'), s('after')],
                  '3m': f"{v['after']['within3m']}회" in got['note'], '가로 넘침': got['ox'] <= 0, '비교표 잘림': not got['cut'], '가정 표시': got['evidence'],
                  '까닭표': got['cmp'][0] == [[f"{x['scene']} {x['label']}", *map(str, x['after']['stoppedAt'])] for x in RES['variants']],
                  '비교표': got['cmp'][1:] == [[[r['label'], str(r['stats']['success']), str(r['stats']['falseArrival']), str(r['stats']['notArrived']), *[f"{x:.2f}" if x is not None else '-' for x in (r['stats']['medianM'], r['stats']['p90M'], r['stats']['arrivedMedianM'])]] for r in RES['compare'][k]] for k in ('walls', 'sensitivity', 'recognition', 'length', 'snap')]}
        for k, ok in checks.items():
            if not ok: bad.append(f'{name} {k} 다름: {got["title"]} | {got["sub"]} | {got["rows"]} | ox {got["ox"]}')
        await g.screenshot(path=str(OUT / f'{name}-end.png'))
        if vid == IDS[0] and pick == 'median': await g.screenshot(path=str(OUT / f'{name}-full.png'), full_page=True)
        print(name, got['title'], '|', got['sub'])
        await ctx.close()

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(channel='chrome', headless=True, args=['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'])
        sem = asyncio.Semaphore(4)
        await asyncio.gather(*[play(b, sem, w, h, i, k) for i in IDS for w, h, k in ((1920, 1080, 'median'), (1920, 1080, 'p90'), (390, 844, 'median'))])
        await b.close()
    print('문제:', *(bad or ['없음']), sep='\n  ')
    sys.exit(bool(bad))
try: asyncio.run(main())
except Exception as e: print('중단:', str(e)[:300], *bad, sep='\n  '); sys.exit(1)
