// 점검 도구용 가짜 벨트. 화면의 '벨트 연결'이 test/fakeSim.js에 붙는다. 페이지에는 싣지 않는다.
(() => {
  const subs = new Set(); let sim = null; let drop = null;
  const out = (line) => { const b = new TextEncoder().encode(line + '\n'); for (const f of [...subs]) f({ target: { value: new DataView(b.buffer) } }); };
  const rx = { async writeValueWithoutResponse(p) {
    const c = new TextDecoder().decode(p).trim();
    if (c === 'TRACK ON') out('TRACK,ON'); else if (c !== 'STATUS') sim.command(c);
  } };
  const tx = { async startNotifications() {
    const { createSimulator } = await import(new URL('./test/fakeSim.js', document.baseURI).href);
    sim = createSimulator(out);
    setTimeout(() => sim.start());
  }, addEventListener(_t, f) { subs.add(f); }, removeEventListener(_t, f) { subs.delete(f); } };
  const gatt = { connected: false,
    async connect() { gatt.connected = true; return { getPrimaryService: async () => ({ getCharacteristic: async (u) => (u.includes('6e400002') ? rx : tx) }) }; },
    disconnect() { gatt.connected = false; sim && sim.stop(); drop && drop(); } };
  Object.defineProperty(navigator, 'bluetooth', { value: { requestDevice: async () => ({ id: 'fake', gatt, addEventListener(_t, f) { drop = f; } }) } });
})();
