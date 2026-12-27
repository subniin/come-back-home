"""복귀 시뮬레이터 화면 점검. 개발용이며 페이지는 이 파일을 쓰지 않는다.

python tools/simcheck.py <출력 폴더> [조건 id ...]
- 조건마다 처음부터 끝까지 재생하고, 끝난 글과 화면 숫자가 결과 파일과 같은지, 콘솔 오류와 외부 요청이 없는지 본다.
- 개선 안내의 가운데·나쁜 쪽 10%와 기존 안내, 시점 3가지, 넓은 화면 1920x1080, 1280x720, 휴대폰 390x844에서 가로 넘침을 재고 사진을 남긴다.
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

async def play(b, sem, w, h, vid, pick, guide='new'):
    async with sem:
        ctx, g = await page(b, w, h, vid)
        if pick == 'p90':
            await g.click('#picks [data-v=p90]')
            await g.wait_for_function('window.__sim.run.pick === "p90"')
        if guide == 'old':
            await g.click('#guides [data-v=old]')
            await g.wait_for_function('window.__sim.run.guide === "old"')
        run = json.loads((ROOT / f'sim/run-{vid}-{pick}{"-old" if guide == "old" else ""}.json').read_text(encoding='utf8'))
        v = next(x for x in RES['variants'] if x['id'] == vid)
        name = f'{vid}-{pick}-{guide}-{w}'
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
        if w == 1920 and pick == 'median' and guide == 'new':
            for view in ('follow', 'person', 'all'):
                await g.click(f'#views [data-v={view}]')
                await g.wait_for_timeout(300)
                hidden = await g.evaluate('trueDist.textContent === "-" && document.querySelector(".tag3d.est").hidden')
                if view == 'person' and not hidden: bad.append(f'{name} 소방관 시야에 진짜 위치가 보임')
                if view != 'all': await g.screenshot(path=str(OUT / f'{name}-{view}.png'))
        await g.evaluate('window.__sim.setSpeed(8)')
        await g.wait_for_function('!window.__sim.playing', timeout=60000)
        got = await g.evaluate('''() => ({ title: title.textContent, sub: sub.textContent, note: scoreNote.textContent, rule: rule.textContent, dist: trueDist.textContent,
          rows: [...document.querySelectorAll('#score tr')].map(r => [...r.querySelectorAll('td')].map(d => +d.textContent)),
          cmp: [...document.querySelectorAll('#compare section')].map(s => [...s.querySelectorAll('tbody tr')].map(r => [...r.children].map(c => c.textContent))),
          dumb: [...document.querySelectorAll('#dumb .row:not(.head) strong')].map(e => e.textContent), assume: [...document.querySelectorAll('#assume tbody tr')].map(r => [...r.children].slice(1).map(c => c.textContent)),
          three: !!window.__sim.building && document.querySelector('#mapError').classList.contains('hidden'),
          ox: document.documentElement.scrollWidth - innerWidth, cut: [...document.querySelectorAll('#compare .scroll')].some(d => d.scrollWidth > d.clientWidth), evidence: document.querySelector('.badge').textContent.includes('[가정 포함]') })''')
        fail = lambda a: f"{(a['n'] - a['success']) / a['n'] * 100:.1f}%"
        s = lambda k: [v[k]['success'], v[k]['falseArrival'], v[k]['notArrived']]
        want = {'success': '성공', 'falseArrival': '잘못된 도착', 'notArrived': '막힌 길' if run['reason'] == 'blocked' else '미도착'}[run['outcome']]
        mine = 'oldAfter' if guide == 'old' else 'after'
        checks = {'제목': want in got['title'], '거리': f"{run['distM']:.2f} m" in got['sub'], '표': got['rows'] == [[*s(k), v[k]['within3m']] for k in ('oldBefore', 'oldAfter', 'before', 'after')],
                  '3m': f"{('기존' if guide == 'old' else '개선')} 안내·보정 후: 3 m 이내 도착 {v[mine]['within3m']}회" in got['note'],
                  '고른 규칙': (f"기존 안내·보정 후 {v[mine]['n']}회 전체는 가운데 값 {v[mine]['medianM']:.2f}" in got['rule'].replace('\u00a0', ' ')) == (guide == 'old'), '가로 넘침': got['ox'] <= 0, '비교표 잘림': not got['cut'], '가정 표시': got['evidence'], '3D 건물': got['three'],
                  '실패율': got['dumb'] == [fail(x['after']) for x in RES['variants']],
                  '가정 효과': got['assume'] == [[fail(x['oldAfter']), fail(x['after']), fail(RES['compare']['assume'][2 * i]['stats']), fail(RES['compare']['assume'][2 * i + 1]['stats'])] for i, x in enumerate(RES['variants'])],
                  '까닭표': got['cmp'][0] == [[f"{x['scene']} {x['label']}", *map(str, x['after']['stoppedAt'])] for x in RES['variants']],
                  '비교표': got['cmp'][1:] == [[[r['label'], str(r['stats']['success']), str(r['stats']['falseArrival']), str(r['stats']['notArrived']), *[f"{x:.2f}" if x is not None else '-' for x in (r['stats']['medianM'], r['stats']['p90M'], r['stats']['arrivedMedianM'])]] for r in RES['compare'][k]] for k in ('walls', 'sensitivity', 'recognition', 'length', 'snap')]}
        for k, ok in checks.items():
            if not ok: bad.append(f'{name} {k} 다름: {got["title"]} | {got["sub"]} | {got["rows"]} | ox {got["ox"]}')
        await g.screenshot(path=str(OUT / f'{name}-end.png'))
        if vid == IDS[0] and pick == 'median' and guide == 'new': await g.screenshot(path=str(OUT / f'{name}-full.png'), full_page=True)
        print(name, got['title'], '|', got['sub'])
        await ctx.close()

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(channel='chrome', headless=True, args=['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'])
        sem = asyncio.Semaphore(4)
        await asyncio.gather(*[play(b, sem, w, h, i, k, u) for i in IDS for w, h, k, u in ((1920, 1080, 'median', 'new'), (1920, 1080, 'p90', 'new'), (1280, 720, 'median', 'old'), (390, 844, 'median', 'new'))])
        await b.close()
    print('문제:', *(bad or ['없음']), sep='\n  ')
    sys.exit(bool(bad))
try: asyncio.run(main())
except Exception as e: print('중단:', str(e)[:300], *bad, sep='\n  '); sys.exit(1)
