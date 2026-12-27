"""테스트 로그 점검. 개발용. 가짜 Web Bluetooth로 실시간 모드를 돌린다(실제 벨트·시리얼은 쓰지 않는다).

python tools/logflow.py <출력 폴더> [--only=phone,wide,nostore,robust] [--root=<다른 dashboard-web>]
시작 → 지점 → 끊김·재연결 → 멈춤 → 파일 → 결과 채워 다시 저장 → 재생, 새로고침 복구, 탭 두 개, 보정 테스트 연동, 삭제, 보관 실패, 긴 기록
"""
import asyncio, functools, http.server, json, re, socketserver, sys, threading
from pathlib import Path
from playwright.async_api import async_playwright

OPT = dict(a[2:].split('=', 1) for a in sys.argv[2:])
ROOT = Path(OPT.get('root', Path(__file__).resolve().parent.parent))
OUT = Path(sys.argv[1]); OUT.mkdir(parents=True, exist_ok=True)
class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
socketserver.ThreadingTCPServer.daemon_threads = True; socketserver.ThreadingTCPServer.request_queue_size = 128
srv = socketserver.ThreadingTCPServer(('127.0.0.1', 0), functools.partial(H, directory=str(ROOT)))
URL = f'http://127.0.0.1:{srv.server_address[1]}/'
threading.Thread(target=srv.serve_forever, daemon=True).start()

FAKE = r"""
(() => {
  const subs = new Set(); let drop = null; let phase = 'IDLE'; let test = null; let t = 0;
  const out = (l) => { const b = new TextEncoder().encode(l + '\n'); for (const f of [...subs]) f({ target: { value: new DataView(b.buffer) } }); };
  const reply = (c) => {
    if (c === 'CAL') out('CAL,steplen=0.700,headoff=-2.5');
    else if (c === 'STATUS') out(`STATUS,phase=${phase},env=IN,pos=(0.00,0.00),heading=1.0,nodes=0,edges=0,guide=255,haptic=NONE,grad=OFF`);
    else if (c === 'TRACK ON') out('TRACK,ON');
    else if (c === 'START') { phase = 'RECORDING'; out('PHASE,RECORDING'); }
    else if (c.startsWith('TEST BEGIN')) { if (phase === 'RETURNING') return out('ERR,BUSY,TEST,RETURNING'); phase = 'RECORDING'; test = c.slice(11); out('PHASE,RECORDING'); out('TRACK,ON'); out(`TESTLOG,BEGIN,${test},1`); }
    else if (c === 'TEST END') { out(`TESTSUM,${test},steps=6,x=0,y=4.2,head=0,dist=4.2,steplen=0.700,headoff=-2.5,snap=1`); out(`TESTLOG,END,${test},9`); phase = 'IDLE'; out('PHASE,IDLE'); }
  };
  const rx = { async writeValueWithoutResponse(p) { const c = new TextDecoder().decode(p).trim(); window.__belt.got.push(c); setTimeout(() => reply(c), 5); } };
  const tx = { async startNotifications() {}, addEventListener(_t, f) { subs.add(f); }, removeEventListener(_t, f) { subs.delete(f); } };
  const gatt = { connected: false, async connect() { gatt.connected = true; return { getPrimaryService: async () => ({ getCharacteristic: async (u) => (u.includes('6e400002') ? rx : tx) }) }; }, disconnect() { gatt.connected = false; drop && drop(); } };
  window.__belt = { got: [], out, drop: () => gatt.disconnect(), setPhase: (p) => (phase = p),
    walk: (n) => { for (let i = 0; i < n; i++) { t += 550; out(`STEP,${t},0.00,${(i * 0.7).toFixed(2)},1.0`); out(`HAP,${t},00`); out('HEAD,1.0'); } } };
  Object.defineProperty(navigator, 'bluetooth', { value: { requestDevice: async () => ({ id: 'fake', gatt, addEventListener(_t, f) { drop = f; } }) } });
})();
"""
FAILS = []
def ok(name, cond, detail=''):
    print('OK  ' if cond else 'FAIL', name, '' if cond else detail)
    if not cond: FAILS.append(name)

async def new_page(ctx, errs):
    g = await ctx.new_page()
    g.on('console', lambda m: errs.append(m.text[:200]) if m.type == 'error' else None)
    g.on('pageerror', lambda e: errs.append(str(e)[:200]))
    g.on('request', lambda r: errs.append('external ' + r.url) if not r.url.startswith((URL, 'data:', 'blob:')) else None)
    g.asked = []  # 기록 중 닫기 확인
    async def dialog(d): g.asked.append(d.type); await d.accept()
    g.on('dialog', dialog)
    await g.goto(URL); await g.wait_for_function('window.__cbh')
    return g

async def saving(g, act):
    async with g.expect_download() as d: await act()
    d = await d.value
    path = OUT / 'files' / re.sub(r'\W', '', str(id(g))) / d.suggested_filename; path.parent.mkdir(parents=True, exist_ok=True)
    await d.save_as(path)
    rows = [json.loads(l) for l in path.read_text(encoding='utf8').splitlines()]
    return d.suggested_filename, rows[0], rows[1:], path

async def rows_are(g, n):
    """목록이 n개가 될 때까지 기다린다. 안 되면 화면 상태를 남긴다"""
    try:
        await g.wait_for_function(f"document.querySelectorAll('#logList li').length === {n}", timeout=15000); return True
    except Exception:
        print('     목록', n, '아님:', await g.evaluate("""async () => ({ list: [...document.querySelectorAll('.tlog-name')].map((e) => e.textContent), warn: warnBanner.textContent, status: logStatus.textContent,
          locks: await navigator.locks.query(), runs: await Promise.race([new Promise((ok) => { const r = indexedDB.open('cbh.testlog'); r.onsuccess = () => { const q = r.result.transaction('runs').objectStore('runs').getAll(); q.onsuccess = () => ok(q.result.map((x) => [x.id, x.durationMs, x.rev])); }; }), new Promise((ok) => setTimeout(() => ok('DB 응답 없음'), 3000))]) })""")); return False

async def ctx_of(b, w, h):
    ctx = await b.new_context(viewport={'width': w, 'height': h}, device_scale_factor=2 if w < 900 else 1, has_touch=w < 900, accept_downloads=True)
    await ctx.add_init_script(FAKE)
    return ctx

async def shot(g, name, sel=None):
    if sel: await g.evaluate("s => { document.documentElement.style.scrollBehavior = 'auto'; document.querySelector(s).scrollIntoView(); }", sel)
    else: await g.evaluate("scrollTo({ top: 0, behavior: 'instant' })")
    await g.wait_for_timeout(150)
    await g.screenshot(path=str(OUT / f'{name}.png'))

async def phone(b, errs):
        ctx = await ctx_of(b, 390, 844); g = await new_page(ctx, errs)
        await shot(g, '01-390-대기')
        await g.click('#btnConnect'); await g.wait_for_function('window.__cbh.snapshot().connected')
        await g.wait_for_timeout(50); await g.evaluate('window.__belt.got.length = 0')
        size = await g.evaluate("(() => { const r = btnLog.getBoundingClientRect(); return [r.top, r.bottom, r.height]; })()")
        ok('390px 첫 화면에 48px 이상 버튼', size[0] > 0 and size[1] < 844 and size[2] >= 48, size)
        await g.click('#btnLog'); await g.wait_for_timeout(60)
        ok('로그 버튼은 조회(CAL, STATUS)만 보낸다', await g.evaluate('window.__belt.got') == ['CAL', 'STATUS'], await g.evaluate('window.__belt.got'))
        await g.click('[data-cmd=START]'); await g.wait_for_timeout(30)
        await g.evaluate('window.__belt.walk(10)')
        await g.click('#btnPoint'); await g.click('#btnPoint'); await g.click('#btnPointUndo')
        ok('지점 버튼은 벨트에 보내지 않는다', await g.evaluate('window.__belt.got') == ['CAL', 'STATUS', 'START'])
        await g.wait_for_timeout(1100)
        st = await g.inner_text('#logStatus'); ok('경과 시간·줄·걸음 표시', re.match(r'0:0\d · 받은 줄 \d+ · 걸음 10$', st), st)
        await shot(g, '02-390-기록중')
        ok('기록 중 버튼 세 개가 한 줄', await g.evaluate("btnLog.getBoundingClientRect().top === btnPointUndo.getBoundingClientRect().top"))
        for w, h, px in ((390, 844, 24), (320, 720, 24), (360, 640, 16), (195, 422, 16), (844, 390, 16), (667, 375, 16), (390, 844, 16)):
            await g.set_viewport_size({'width': w, 'height': h}); await g.evaluate("px => { document.documentElement.style.fontSize = px === 16 ? '' : px + 'px'; }", px); await g.wait_for_timeout(120)
            ov = await g.evaluate("document.documentElement.scrollWidth - innerWidth"); ok(f'기록 중 넘침 없음 {w}x{h} 글꼴 {px}', ov <= 0, ov)
            if (w, px) in ((667, 16), (360, 16)): await g.screenshot(path=str(OUT / f'10-{w}x{h}-기록중.png'))
        cut = g.wait_for_function("logStatus.textContent.includes('벨트 연결 안 됨')", polling=20, timeout=8000)
        await asyncio.gather(cut, g.evaluate('window.__belt.drop()'))
        ok('끊겨도 기록 유지', await g.inner_text('#btnLog') == '로그 기록 멈춤')
        await g.wait_for_function('window.__cbh.snapshot().connected'); await g.wait_for_timeout(60)
        await g.evaluate('window.__belt.walk(5)')
        name, head, rows, path = await saving(g, lambda: g.click('#btnLog'))
        ok('파일 이름', re.fullmatch(r'\d{8}-\d{4}_기타_01\.jsonl', name), name)
        lines = [r['line'] for r in rows if 'line' in r]
        ok('걸음 15개 전부', sum(l.startswith('STEP') for l in lines) == 15 and head['counts']['steps'] == 15, head['counts'])
        ok('보정값', head['calibration'] and head['calibration']['steplen'] == 0.7 and head['calibration']['headoff'] == -2.5, head['calibration'])
        ok('명령', [r['cmd'] for r in rows if r.get('ev') == 'cmd'][:3] == ['CAL', 'STATUS', 'START'] and 'TRACK ON' in [r.get('cmd') for r in rows])
        links = [r['state'] for r in rows if r.get('ev') == 'link']; ok('끊김·재연결 시각', links == ['끊김', '재연결 중', '연결됨'], links)
        ok('취소 뺀 지점 1개', [q['n'] for q in head['points']] == [1], head['points'])
        await shot(g, '03-390-저장됨')
        await shot(g, '04-390-결과입력', '#logList')
        ov = await g.evaluate("document.documentElement.scrollWidth - innerWidth"); ok('가로 넘침 없음', ov <= 0, ov)
        # 결과 채워 다시 저장
        li = g.locator('#logList li').first
        await li.locator('[name=actualSteps]').fill('16'); await li.locator('[name=alongM]').fill('-0.4'); await li.locator('[name=result]').select_option('성공')
        name2, head2, rows2, path2 = await saving(g, lambda: li.locator('.row button').first.click())
        ok('다시 저장은 새 이름, 같은 줄', name2 == name.replace('.jsonl', '_v2.jsonl') and rows2 == rows, name2)
        ok('채운 값', (head2['info']['actualSteps'], head2['info']['alongM'], head2['info']['result']) == (16, -0.4, '성공'), head2['info'])
        # 값 기억 + 새로고침 복구
        await g.locator('#logForm [name=kind]').select_option('직선'); await g.locator('#logForm [name=distanceM]').fill('10')
        await g.click('#btnLog'); await g.wait_for_timeout(50); await g.evaluate('window.__belt.walk(20)'); await g.click('#btnPoint')
        g2 = await new_page(ctx, errs); await rows_are(g2, 1); await g2.wait_for_timeout(300)
        ok('다른 탭은 기록 중인 로그를 건드리지 않는다', await rows_are(g2, 1)); await g2.close()
        await g.reload(); await rows_are(g, 2)
        ok('복구 안내', '저장하지 않은 기록 1개' in await g.inner_text('#logStatus'))
        await shot(g, '05-390-새로고침복구', '#logList')
        name3, head3, rows3, _ = await saving(g, lambda: g.locator('#logList li').first.locator('.row button').first.click())
        ok('복구 파일: 걸음 20개, 지점, 중단 표시', head3['counts']['steps'] == 20 and len(head3['points']) == 1 and head3['interrupted'], head3['counts'])
        ok('이름에 종류·차수', name3.endswith('_직선_02.jsonl'), name3)
        ok('직전 값 기억', (await g.input_value('#logForm [name=kind]'), await g.input_value('#logForm [name=distanceM]')) == ('직선', '10'))
        ok('결과 칸은 넘어오지 않음', head3['info']['result'] is None and head3['info']['actualSteps'] is None)
        # 탭을 그냥 닫는 경우
        await g.click('#btnConnect'); await g.wait_for_function('window.__cbh.snapshot().connected'); await g.click('#btnLog'); await g.wait_for_timeout(50); await g.evaluate('window.__belt.walk(7)'); await g.wait_for_timeout(200); await g.close()
        g = await new_page(ctx, errs); await rows_are(g, 3)
        ok('탭 종료 복구', '걸음 7' in await g.locator('#logList li').first.inner_text(), await g.locator('#logList li').first.inner_text())
        # 삭제는 확인을 거친다
        first = g.locator('#logList li').first
        await first.get_by_text('삭제').click(); ok('바로 지우지 않음', await g.locator('#logList li').count() == 3)
        await first.get_by_text('지우기').click(); await g.reload(); await g.wait_for_timeout(500)
        ok('삭제 후 새로고침해도 없음', await g.locator('#logList li').count() == 2)
        # 기존 재생 기능으로 열기
        await g.evaluate("document.querySelectorAll('details').forEach(d => d.open = true)")
        await g.set_input_files('#replayFile', str(path2)); await g.wait_for_timeout(500); await g.click('#btnReplay')
        await g.wait_for_function("window.__cbh.snapshot().steps.length >= 10", timeout=8000)
        ok('재생으로 다시 열기', (await g.evaluate('window.__cbh.snapshot().badge.id')) == 'REPLAY')
        await shot(g, '06-390-재생')
        await g.click('#btnLog'); ok('재생 중에는 기록 안 함', await g.inner_text('#btnLog') == '로그 기록 시작')
        await ctx.close()

# 넓은 화면: 보정 테스트 연동, 모드 전환, 긴 기록
async def wide(b, errs):
        ctx = await ctx_of(b, 1366, 768); g = await new_page(ctx, errs)
        await g.click('#btnConnect'); await g.wait_for_function('window.__cbh.snapshot().connected')
        await g.evaluate("calPanel.open = true")
        await g.click('#btnTestBegin'); await g.wait_for_timeout(60)
        ok('보정 테스트가 로그를 함께 켬', await g.inner_text('#btnLog') == '로그 기록 멈춤')
        await shot(g, '07-1366-보정테스트중'); await g.evaluate('window.__belt.walk(6)')
        _, h, rows, _ = await saving(g, lambda: g.click('#btnTestEnd'))
        ls = [r['line'] for r in rows if 'line' in r]
        ok('보정 종료 때 자동 저장, TESTSUM·PHASE,IDLE 포함', ls[-1] == 'PHASE,IDLE' and any(l.startswith('TESTSUM') for l in ls), ls[-3:])
        await shot(g, '08-1366-저장됨')
        # 끝난 직후(저장 대기 0.5초 안) 다시 시작하면 앞 로그는 저장하고 새 로그는 끊기지 않는다
        await g.click('#btnTestBegin'); await g.wait_for_timeout(60); await g.click('#btnTestEnd'); await g.wait_for_timeout(60)
        await saving(g, lambda: g.click('#btnTestBegin')); await g.wait_for_timeout(900)
        ok('곧바로 다시 시작한 보정 테스트가 끊기지 않음', await g.inner_text('#btnLog') == '로그 기록 멈춤')
        await saving(g, lambda: g.click('#btnTestEnd')); await g.wait_for_timeout(100)
        for _ in range(2):
            li = g.locator('#logList li').first; await li.get_by_text('삭제', exact=True).click(); await li.get_by_text('지우기').click()
        await shot(g, '09-1366-목록', '#testlog')
        await g.evaluate("window.__belt.setPhase('RETURNING')"); await g.click('#btnTestBegin'); await g.wait_for_function("btnLog.textContent === '로그 기록 시작'", timeout=8000)
        ok('벨트가 거절하면 로그를 남기지 않음', await g.inner_text('#btnLog') == '로그 기록 시작' and await g.locator('#logList li').count() == 1)
        await g.evaluate("window.__belt.setPhase('IDLE')"); await g.click('#btnLog'); await g.click('#btnTestBegin'); await g.wait_for_timeout(50); await g.click('#btnTestEnd'); await g.wait_for_timeout(800)
        ok('직접 켠 로그는 보정 종료에도 계속', await g.inner_text('#btnLog') == '로그 기록 멈춤')
        for _ in range(20): await g.evaluate('window.__belt.walk(300)')
        other = OUT / 'other.jsonl'; other.write_text('{"source":"live"}\n{"t":0,"line":"PHASE,IDLE"}\n', encoding='utf8')
        await g.set_input_files('#replayFile', str(other)); await g.wait_for_timeout(100)
        _, h, rows, _ = await saving(g, lambda: g.evaluate('btnReplay.click()'))
        ok('모드 전환 때 저장, 걸음 6000개 안 잘림', h['counts']['steps'] == 6000 and h['source'] == 'live', h['counts'])
        # 브라우저 보관에서 다시 내려받아도 같은 내용(1만 8천 줄을 한꺼번에 넣었으므로 다 쓸 때까지 기다린다)
        ms = await g.evaluate("""async (n) => { const t = performance.now(); const db = await new Promise((ok) => { const r = indexedDB.open('cbh.testlog'); r.onsuccess = () => ok(r.result); });
          for (;;) { const c = await new Promise((ok) => { const r = db.transaction('entries').objectStore('entries').count(); r.onsuccess = () => ok(r.result); });
            if (c >= n) return Math.round(performance.now() - t); if (performance.now() - t > 25000) return `시간 초과 ${c}`; await new Promise((r) => setTimeout(r, 200)); } }""", len(rows))
        print('     보관 완료까지(ms)', ms); await g.wait_for_timeout(300)
        await g.reload(); await g.wait_for_function("document.querySelectorAll('#logList li').length === 2")
        _, h2, rows2, _ = await saving(g, lambda: g.locator('#logList li').first.locator('.row button').first.click())
        ok('보관본에서 다시 내려받기', rows2 == rows, (len(rows), len(rows2)))
        await g.click('#btnConnect'); await g.wait_for_function('window.__cbh.snapshot().connected'); await g.click('#btnLog'); await g.evaluate('window.__belt.walk(3)')
        # 보관된 줄이 모자라면 다시 저장할 때 알린다
        await g.evaluate("""() => new Promise((ok) => { const r = indexedDB.open('cbh.testlog'); r.onsuccess = () => { const t = r.result.transaction('entries', 'readwrite'); const s = t.objectStore('entries');
          s.getAllKeys().onsuccess = (e) => { for (const k of e.target.result.filter((k) => k[1] > 5000 && k[1] < 5100)) s.delete(k); }; t.oncomplete = ok; }; })""")
        _, hp, _, _ = await saving(g, lambda: g.locator('#logList li').first.locator('.row button').first.click())
        ok('모자란 보관본을 알림', hp['missing'] == {'possible': True, 'lines': 99} and '남아 있어요' in (await g.inner_text('#warnBanner') or await g.wait_for_function("warnBanner.textContent") and await g.inner_text('#warnBanner')))
        await ctx.close()

# 브라우저 보관이 막혀도 파일은 저장된다
async def nostore(b, errs):
        ctx = await ctx_of(b, 390, 844); await ctx.add_init_script("Object.defineProperty(window, 'indexedDB', { value: { open() { throw new Error('막힘'); } } })")
        g = await new_page(ctx, errs); await g.click('#btnConnect'); await g.wait_for_function('window.__cbh.snapshot().connected'); await g.click('#btnLog'); await g.evaluate('window.__belt.walk(4)')
        await g.wait_for_function("warnBanner.textContent.includes('보관하지 못했어요')", timeout=8000); ok('보관 실패를 알림', True)
        _, h, _, _ = await saving(g, lambda: g.click('#btnLog')); ok('보관 실패여도 파일 저장', h['counts']['steps'] == 4 and h['storageError'], h['counts'])
        # 큰 화면에서도 저장 안내가 보인다. 받은 줄이 없는 기록은 목록에서 알린다
        await g.click('#btnPresent'); ok('큰 화면: 대기 중에는 숨김', not await g.is_visible('#rec'))
        await g.click('#btnPresent'); await g.click('#btnLog'); await g.click('#btnPresent'); await saving(g, lambda: g.click('#btnLog')); ok('큰 화면: 멈춘 뒤 저장 안내', await g.is_visible('#logSaved p'))
        await g.click('#btnPresent'); await g.click('#btnDisconnect'); await g.click('#btnLog'); await saving(g, lambda: g.click('#btnLog'))
        ok('줄 없는 기록 안내', '재생으로는 열 수 없어요' in await g.locator('#logList li').first.inner_text())
        await ctx.close()

# 보관이 느리거나 실패할 때, 탭이 여럿일 때 기록이 빠지거나 덮이지 않는지
FAILPUT = """(() => { window.__fail = 0; const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (...a) { if (window.__fail > 0) { window.__fail--; throw new DOMException('시험용 실패', 'UnknownError'); } return put.apply(this, a); }; })()"""
DB = """() => new Promise((ok) => { const r = indexedDB.open('cbh.testlog'); r.onsuccess = () => { const t = r.result.transaction(['runs', 'entries']); const a = t.objectStore('runs').getAll(); const b = t.objectStore('entries').getAll();
  t.oncomplete = () => { r.result.close(); ok({ runs: a.result, entries: b.result }); }; }; })"""
# 다른 탭이 쓰기 트랜잭션을 ms 동안 쥐어 저장소를 느리게 만든다
BLOCK = """(ms) => new Promise((ok) => { const r = indexedDB.open('cbh.testlog'); r.onsuccess = () => { const t = r.result.transaction(['runs', 'entries'], 'readwrite'); const s = t.objectStore('runs'); const end = performance.now() + ms;
  const spin = () => { s.count().onsuccess = () => { if (performance.now() < end) spin(); }; }; spin(); t.oncomplete = () => r.result.close(); setTimeout(ok, 50); }; })"""
async def robust(b, errs):
        async def begin(ctx):
            g = await new_page(ctx, errs); await g.click('#btnConnect'); await g.wait_for_function('window.__cbh.snapshot().connected'); await g.click('#btnLog'); await g.wait_for_timeout(300); return g
        async def fresh():
            ctx = await ctx_of(b, 390, 844); await ctx.add_init_script(FAILPUT); return ctx
        async def quick(g):
            t = asyncio.get_running_loop().time(); got = await saving(g, lambda: g.click('#btnLog')); return got, asyncio.get_running_loop().time() - t

        # 2. 잠깐 실패하면 순서대로 다시 쓴다
        ctx = await fresh(); g = await begin(ctx)
        await g.evaluate('window.__fail = 2; window.__belt.walk(5)'); await g.wait_for_timeout(300); await g.evaluate('window.__belt.walk(5)')
        (_, h, rows, _), _ = await quick(g); await g.wait_for_timeout(1500)
        d = await g.evaluate(DB); ok('일시 실패 뒤 보관본 = 파일(순서·중복·빠짐 없음)', [e['e'] for e in d['entries']] == rows, (len(d['entries']), len(rows)))
        await ctx.close()

        # 2. 끝내 실패: 파일은 바로, 목록과 다시 연 화면에 표시
        ctx = await fresh(); g = await begin(ctx)
        await g.evaluate('window.__fail = 1e9; window.__belt.walk(5)'); await g.wait_for_function("logStatus.textContent.includes('보관 안 됨')", timeout=8000)
        (_, h, rows, _), sec = await quick(g); ok('보관 실패 중에도 멈추면 바로 온전한 파일', h['counts']['steps'] == 5 and sec < 2, (h['counts'], sec))
        ok('목록에 보관 실패 표시', '보관' in await g.locator('#logList li .tlog-state').first.inner_text())
        await g.wait_for_timeout(300); await g.reload(); await rows_are(g, 1)
        ok('다시 열어도 보관 실패 표시', '보관' in await g.locator('#logList li .tlog-state').first.inner_text(), await g.locator('#logList li').first.inner_text())
        await ctx.close()

        # 1. 저장소가 밀린 채 새로고침: 빠졌을 수 있음을 화면과 파일에 남긴다
        ctx = await fresh(); g = await begin(ctx); c = await ctx.new_page(); await c.goto(URL + 'package.json')
        await g.bring_to_front(); await g.evaluate('window.__belt.walk(3)'); await g.wait_for_timeout(300)
        await c.evaluate(BLOCK, 2500); await g.evaluate('window.__belt.walk(20)'); await g.reload()
        ok('기록 중 닫기 전에 브라우저 확인', g.asked == ['beforeunload'], g.asked)
        await rows_are(g, 1); text = await g.locator('#logList li').first.inner_text()
        _, h, _, _ = await saving(g, lambda: g.locator('#logList li .row button').first.click())
        print('     새로고침 뒤 남은 걸음', h['counts']['steps'], '/ 23')
        lost = (23 - h['counts']['steps']) * 3
        ok('빠진 줄 수를 화면에 표시', lost == 0 or f'마지막 {lost}줄이 빠졌어요' in text, text)
        ok('빠진 줄 수를 파일에 표시', h.get('missing') == {'possible': lost > 0, 'lines': lost}, h.get('missing'))
        await ctx.close()
        # 닫히는 순간을 알 수 없는 강제 종료: 수를 지어내지 않고 null
        ctx = await fresh(); g = await begin(ctx); await g.evaluate('window.__belt.walk(3)'); await g.wait_for_timeout(400)
        cdp = await ctx.new_cdp_session(g); crashed = asyncio.create_task(cdp.send('Page.crash')); await asyncio.sleep(1); crashed.cancel()
        g = await new_page(ctx, errs); await rows_are(g, 1); text = await g.locator('#logList li').first.inner_text()
        _, h, _, _ = await saving(g, lambda: g.locator('#logList li .row button').first.click())
        ok('강제 종료: 빠졌을 수 있음 표시, 모르는 수는 null', '빠졌을 수' in text and h.get('missing') == {'possible': True, 'lines': None} and h['counts']['steps'] == 3, (text, h.get('missing')))
        await ctx.close()

        # 3. 보관이 밀린 채 멈춤: 파일은 바로, 다른 탭은 중단된 기록으로 덮지 않는다
        ctx = await fresh(); g = await begin(ctx); g2 = await new_page(ctx, errs); await g2.wait_for_timeout(300); c = await ctx.new_page(); await c.goto(URL + 'package.json')
        await g.bring_to_front(); await c.evaluate(BLOCK, 2500); await g.evaluate('window.__belt.walk(4)')
        (_, h, rows, _), sec = await quick(g); ok('보관이 느려도 멈추면 바로 파일', h['counts']['steps'] == 4 and sec < 2, (h['counts'], sec))
        await rows_are(g2, 1); await g2.wait_for_timeout(500); d = await g.evaluate(DB)
        ok('다른 탭이 끝난 기록을 중단으로 덮지 않음', not d['runs'][0].get('interrupted') and '중단' not in await g2.locator('#logList li').first.inner_text(), d['runs'][0])
        ok('덮이지 않은 보관본 = 파일', [e['e'] for e in d['entries']] == rows and d['runs'][0]['rev'] == 1)
        await ctx.close()

        # 4. 탭 두 개가 동시에 시작. localStorage는 탭(프로세스) 사이에 늦게 퍼지므로 옛 값을 읽는 상황을 만든다
        ctx = await fresh(); await ctx.add_init_script("const get = Storage.prototype.getItem; Storage.prototype.getItem = function (k) { return k === 'cbh.testlog.no' ? null : get.call(this, k); }")
        a, c = await begin(ctx), await begin(ctx); (n1, h1, _, _), _ = await quick(a); (n2, h2, _, _), _ = await quick(c)
        ok('동시에 시작한 두 탭의 차수가 다름', h1['number'] != h2['number'] and n1 != n2, (n1, n2)); await ctx.close()

async def main():
    async with async_playwright() as p:
        # 긴 기록 시험이 줄을 한꺼번에 쏟아 저장소를 붙잡으므로 시험마다 브라우저를 따로 띄운다
        errs = []
        async def run(fn):
            b = await p.chromium.launch(channel='chrome', headless=True, args=['--use-angle=d3d11', '--hide-scrollbars'])
            await fn(b, errs); await b.close()
        tests = {'phone': phone, 'wide': wide, 'nostore': nostore, 'robust': robust}
        two = asyncio.Semaphore(2)  # 브라우저는 한 번에 두 개까지
        async def one(k):
            async with two: await run(tests[k])
        await asyncio.gather(*[one(k) for k in OPT.get('only', ','.join(tests)).split(',')])
        ok('콘솔 오류·외부 요청 없음', not errs, errs)
    print('실패:', FAILS or '없음'); sys.exit(bool(FAILS))

asyncio.run(main())
