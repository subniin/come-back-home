"""화면 점검. 개발용이며 앱은 이 파일을 쓰지 않는다.

python tools/check.py <출력 폴더> [--sizes 1920x1080,...] [--base /come-back-home-web/]
- 상위 폴더를 같은 프로세스 안의 정적 서버로 띄운다(끝나면 함께 닫힌다). --base로 하위 경로를 시험한다.
- 크기마다 GPU Chrome 탭을 동시에 연다. 시뮬레이션을 켜고 복귀 상태를 만든 뒤 모터 2가 켜진 순간을 찍는다.
- 가로 넘침, 글자 잘림, 꼬리표·방향 이름 겹침, 머리 막대에 가린 내용, 큰 화면 스크롤, 콘솔 오류, 외부 요청을 적는다.
"""
import asyncio, functools, http.server, json, socketserver, sys, threading
from pathlib import Path
from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parent.parent
args = sys.argv[1:]
OUT = Path(args[0]); OUT.mkdir(parents=True, exist_ok=True)
opt = {a.split('=')[0]: a.split('=', 1)[1] for a in args[1:] if '=' in a}
BASE = opt.get('--base', '/' + ROOT.name + '/')
SIZES = opt.get('--sizes', '360x640,390x844,667x375,844x390,768x1024,1024x768,1280x720,1366x768,1920x1080,2560x1440,3840x2160').split(',')
SERVE = ROOT.parent if BASE != '/' else ROOT

class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
socketserver.ThreadingTCPServer.daemon_threads = True; socketserver.ThreadingTCPServer.request_queue_size = 128
srv = socketserver.ThreadingTCPServer(('127.0.0.1', 0), functools.partial(H, directory=str(SERVE)))
PORT = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()

MEASURE = r"""
() => {
  const R = (e) => e.getBoundingClientRect();
  const vis = (e) => { const r = R(e); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const hit = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
  const out = { overflowX: document.documentElement.scrollWidth - innerWidth, scrollY: document.documentElement.scrollHeight - innerHeight, clipped: [], overlaps: [], under: [] };
  // 글자 잘림: 자기 상자보다 글이 넓거나, 화면 밖으로 나간 글
  for (const e of document.querySelectorAll('h1,h2,p,dt,dd,button,.chip,.dir,.steps li,.badge,.brand,.motor-list li')) {
    if (!vis(e) || e.closest('.dev:not([open])')) continue;
    const r = R(e);
    if (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow !== 'visible') out.clipped.push((e.id || e.className || e.tagName) + ':' + e.textContent.trim().slice(0, 20));
    if (r.right > innerWidth + 1 || r.left < -1) out.clipped.push('offscreen ' + (e.id || e.className || e.tagName) + ':' + e.textContent.trim().slice(0, 20));
  }
  // 고아 글자: 여러 줄인 글의 마지막 줄이 한두 글자뿐인 경우
  out.orphans = [];
  for (const e of document.querySelectorAll('h1,h2,h3,p,dt,dd,li,button,.chip,.dir,small,summary')) {
    if (!vis(e) || e.closest('details:not([open])') && !e.closest('summary') || /flex|grid/.test(getComputedStyle(e).display)) continue;
    const r = document.createRange(); r.selectNodeContents(e);
    const lines = [...r.getClientRects()].filter((q) => q.width > 0);
    const ys = [...new Set(lines.map((q) => Math.round(q.top)))];
    if (ys.length < 2) continue;
    const lastY = Math.max(...ys); const w = lines.filter((q) => Math.round(q.top) === lastY).reduce((a, q) => a + q.width, 0);
    if (w < parseFloat(getComputedStyle(e).fontSize) * 2.2) out.orphans.push((e.id || e.className || e.tagName) + ':' + e.textContent.trim().slice(0, 24));
  }
  // 버튼 글자가 한 글자씩 줄바꿈되는지
  for (const b of document.querySelectorAll('button')) if (vis(b) && R(b).height > parseFloat(getComputedStyle(b).fontSize) * 3.2) out.clipped.push('wrapped ' + b.textContent.trim());
  // 3D 위 표시끼리, 그리고 켜진 모터 몸체와의 겹침
  const labs = [...document.querySelectorAll('#labelLayer span')].filter(vis);
  for (let i = 0; i < labs.length; i++) for (let j = i + 1; j < labs.length; j++) if (hit(R(labs[i]), R(labs[j]))) out.overlaps.push(labs[i].textContent + ' x ' + labs[j].textContent);
  const cv = document.getElementById('beltCanvas').getBoundingClientRect();
  const s = window.__cbh.snapshot();
  out.lit = s.motors.filter((m) => m.on).map((m) => m.id);
  for (const k of out.lit) {
    const m = window.__cbh.belt.motorRect(k); if (!m) continue;
    const mr = { left: cv.left + m.x0, right: cv.left + m.x1, top: cv.top + m.y0, bottom: cv.top + m.y1 };
    out['motor' + k] = Math.round(m.x1 - m.x0) + 'x' + Math.round(m.y1 - m.y0);
    for (const l of labs) { const lr = R(l); const a = Math.max(0, Math.min(lr.right, mr.right) - Math.max(lr.left, mr.left)) * Math.max(0, Math.min(lr.bottom, mr.bottom) - Math.max(lr.top, mr.top)); if (a > 0.25 * (mr.right - mr.left) * (mr.bottom - mr.top)) out.overlaps.push('covers motor ' + k + ': ' + l.textContent); }
  }
  // 머리 막대(붙어 있을 때)가 첫 화면 내용을 가리는지
  const top = document.querySelector('.top'); const tr = R(top);
  for (const e of document.querySelectorAll('.say h1, .belt, .cmds')) if (vis(e) && getComputedStyle(top).position !== 'static' && R(e).top < tr.bottom - 1 && scrollY === 0) out.under.push(e.className || e.tagName);
  // 첫 화면(스크롤 없이) 안에 들어온 것
  const inView = (sel) => { const e = document.querySelector(sel); if (!e || !vis(e)) return false; const r = R(e); return r.top >= 0 && r.bottom <= innerHeight + 1; };
  out.firstView = { title: inView('.say h1'), belt: inView('.belt'), route: inView('.route'), cmds: inView('.cmds') };
  out.fontPx = parseFloat(getComputedStyle(document.documentElement).fontSize);
  return out;
}
"""

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(channel='chrome', headless=True, args=['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--hide-scrollbars'])
        sem = asyncio.Semaphore(6)
        report = {}

        async def one(size, mode):
            w, h = map(int, size.split('x'))
            async with sem:
                ctx = await b.new_context(viewport={'width': w, 'height': h}, device_scale_factor=2 if w < 900 else 1, has_touch=w < 900)
                await ctx.add_init_script(path=str(Path(__file__).with_name('fake_belt.js')))
                g = await ctx.new_page()
                errs, ext = [], []
                g.on('console', lambda m: errs.append(m.text[:200]) if m.type == 'error' else None)
                g.on('pageerror', lambda e: errs.append(str(e)[:200]))
                g.on('requestfailed', lambda r: errs.append('failed ' + r.url))
                g.on('request', lambda r: ext.append(r.url) if not r.url.startswith(f'http://127.0.0.1:{PORT}/') and not r.url.startswith(('data:', 'blob:')) else None)
                try:
                    await g.goto(f'http://127.0.0.1:{PORT}{BASE}')
                    await g.wait_for_function('window.__cbh && window.__cbh.belt.state.status !== "loading"', timeout=20000)
                    if mode == 'warn':  # 발표 중 연결이 끊긴 순간: 경고 배너가 떠도 큰 화면에서 조작이 보여야 한다
                        await g.evaluate("(() => { const c = window.__cbh; c.store.setMode('live'); c.store.state.hadConnected = true; c.store.onDisconnect(); })()")
                        await g.click('#btnPresent'); await g.wait_for_timeout(300)
                    if mode not in ('off', 'warn'):
                        await g.click('#btnConnect'); await g.wait_for_function('window.__cbh.snapshot().connected')
                        await g.evaluate("""async () => { const c = window.__cbh; c.send('START'); await new Promise(r => setTimeout(r, 300));
                          for (const h of [0, 0, 90, 90, 0, 0, 270]) { c.send('SIM STEP ' + h + ' 2'); await new Promise(r => setTimeout(r, 120)); }
                          c.send('RETURN'); }""")
                        if mode == 'present':
                            await g.click('#btnPresent')
                        # 모터 2가 켜진 순간을 기다린다(시뮬레이터 경로가 오른쪽을 가리키게 만들었다)
                        try:
                            await g.wait_for_function('window.__cbh.snapshot().motors.some(m => m.on) && window.__cbh.snapshot().phase === "RETURNING"', timeout=12000, polling='raf')
                        except Exception as e:
                            errs.append('no lit motor: ' + str(e)[:80])
                    await g.evaluate('window.scrollTo(0, 0); window.__cbh.belt.resize()')
                    if mode == 'model':
                        await g.add_style_tag(content='.belt{position:fixed!important;inset:0!important;height:auto!important;z-index:99;background:#121417}.belt-tools{display:none}')
                        await g.wait_for_timeout(50)
                        await g.evaluate('window.__cbh.belt.resize(); window.__cbh.belt.closeup()')
                    await g.wait_for_timeout(30)
                    for _ in range(8):
                        if mode not in ('off', 'warn'):
                            await g.wait_for_function('window.__cbh.snapshot().motors.some(m => m.on)', timeout=4000, polling='raf')
                        await g.screenshot(path=str(OUT / f'{size}-{mode}.png'))
                        m = await g.evaluate(MEASURE)
                        if mode in ('off', 'warn') or m['lit']: break
                    if size == '1920x1080' and mode == 'sim':
                        m['occlusion'] = await g.evaluate('window.__cbh.belt.occlusionScan(10)'); m['occluders'] = await g.evaluate('window.__cbh.belt.occluderCount()')
                    m['errors'] = errs; m['external'] = ext
                    report[f'{size}-{mode}'] = m
                except Exception as e:
                    print(size, mode, 'FAIL', str(e)[:150], errs[:5]); await g.screenshot(path=str(OUT / f'{size}-{mode}-fail.png'))
                await ctx.close()

        jobs = [one(s, 'sim') for s in SIZES] + [one(s, 'present') for s in SIZES if int(s.split('x')[0]) >= 900] + [one(s, 'off') for s in SIZES if s in ('1920x1080', '390x844')] + [one(s, 'warn') for s in SIZES if s in ('1920x1080', '1280x720', '1366x768')] + ([one('1920x1200', 'model')] if '1920x1080' in SIZES else [])
        await asyncio.gather(*jobs)
        await b.close()
    (OUT / 'report.json').write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding='utf8')
    for k in sorted(report):
        r = report[k]
        if 'firstView' not in r: continue
        bad = [x for x in ('clipped', 'overlaps', 'under', 'orphans', 'errors', 'external') if r[x]]
        print(k, 'ox', r['overflowX'], 'sy', r['scrollY'], 'lit', r.get('lit'), {x: r[x] for x in bad}, 'fv', ''.join(n[0] if v else '-' for n, v in r['firstView'].items()), 'm', [r[x] for x in r if x.startswith('motor')], 'occ', len(r.get('occlusion', [])), r.get('occlusion', [])[:4], 'font', r['fontPx'])

asyncio.run(main())
