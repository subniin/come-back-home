import test from 'node:test';
import assert from 'node:assert/strict';
import { createBleLink, createWriteQueue, encodeCommand, isUserCancel, MAX_CMD_BYTES } from '../src/ble.js';
import { createBanner, TRANSIENT_MS } from '../src/banner.js';

test('write queue continues after one failure', async () => {
  const seen = [];
  const errors = [];
  const enqueue = createWriteQueue(async (payload) => {
    seen.push(payload);
    if (payload === 'bad') throw new Error('write failed');
    return payload;
  }, (err) => errors.push(err.message));

  const first = enqueue('ok1');
  const second = enqueue('bad');
  const third = enqueue('ok2');

  assert.equal(await first, 'ok1');
  await assert.rejects(second, /write failed/);
  assert.equal(await third, 'ok2');
  assert.deepEqual(seen, ['ok1', 'bad', 'ok2']);
  assert.deepEqual(errors, ['write failed']);
});

test('commands longer than 20 bytes are rejected', () => {
  const short = encodeCommand('START');
  assert.equal(short.length <= MAX_CMD_BYTES, true);
  assert.throws(() => encodeCommand('SIM STEP 1234567890 12'), /20바이트/);
});

// ---- 가짜 Web Bluetooth ----
function fakeBluetooth({ id = 'dev-1' } = {}) {
  const listeners = new Set();
  const rx = { writes: [], async writeValueWithoutResponse(p) { this.writes.push(new TextDecoder().decode(p).trim()); } };
  const tx = {
    async startNotifications() {},
    addEventListener(_t, fn) { listeners.add(fn); },
    removeEventListener(_t, fn) { listeners.delete(fn); },
  };
  const gate = { connect: null };
  const gattEvents = {};
  const device = {
    id,
    gatt: {
      connected: false,
      async connect() {
        if (gate.connect) await gate.connect;
        device.gatt.connected = true;
        return {
          async getPrimaryService() {
            return { async getCharacteristic(u) { return u.includes('6e400002') ? rx : tx; } };
          },
        };
      },
      disconnect() { device.gatt.connected = false; if (gattEvents.cb) gattEvents.cb(); },
    },
    addEventListener(_t, fn) { gattEvents.cb = fn; },
  };
  let picks = 0;
  let pickGate = null;
  const bt = {
    async requestDevice() {
      picks++;
      if (pickGate) await pickGate;
      if (bt.cancel) { const e = new Error('User cancelled the requestDevice() chooser.'); e.name = 'NotFoundError'; throw e; }
      return device;
    },
  };
  return {
    bt, device, rx, listeners, gate,
    get picks() { return picks; },
    holdPick() { let r; pickGate = new Promise((f) => (r = f)); return () => { pickGate = null; r(); }; },
    holdGatt() { let r; gate.connect = new Promise((f) => (r = f)); return () => { gate.connect = null; r(); }; },
    emit(text) {
      const bytes = new TextEncoder().encode(`${text}\n`);
      for (const fn of [...listeners]) fn({ target: { value: new DataView(bytes.buffer) } });
    },
  };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test('A: disconnect during an in-flight connect invalidates it; no 연결됨 and GATT dropped', async () => {
  const f = fakeBluetooth();
  const statuses = [];
  const link = createBleLink({ onLine() {}, onStatus: (s) => statuses.push(s), bluetooth: f.bt });
  const release = f.holdGatt();
  const p = link.connect();
  await tick();
  await link.disconnect(); // SIM/REPLAY 시작이 하는 일
  release();
  await p;
  await tick();
  assert.equal(statuses.includes('연결됨'), false);
  assert.equal(f.device.gatt.connected, false);
  assert.equal(f.listeners.size, 0);
});

test('A: disconnect while the device chooser is open drops the pick', async () => {
  const f = fakeBluetooth();
  const statuses = [];
  const link = createBleLink({ onLine() {}, onStatus: (s) => statuses.push(s), bluetooth: f.bt });
  const release = f.holdPick();
  const p = link.connect();
  await tick();
  await link.disconnect();
  release();
  await p;
  assert.equal(statuses.includes('연결됨'), false);
  assert.equal(f.device.gatt.connected, false);
});

test('B: second connect while connected or connecting does not duplicate listeners', async () => {
  const f = fakeBluetooth();
  const lines = [];
  const link = createBleLink({ onLine: (l) => lines.push(l), onStatus() {}, bluetooth: f.bt });
  const a = link.connect();
  const b = link.connect();
  await Promise.all([a, b]);
  await link.connect();
  assert.equal(f.picks, 1);
  assert.equal(f.listeners.size, 1);
  f.emit('HAP,1,01');
  assert.deepEqual(lines, ['HAP,1,01']);
});

test('B: auto-reconnect after drop keeps one listener and no stray retry timer', async () => {
  const f = fakeBluetooth();
  const lines = [];
  const link = createBleLink({ onLine: (l) => lines.push(l), onStatus() {}, bluetooth: f.bt });
  await link.connect();
  f.device.gatt.disconnect();
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(f.listeners.size, 1);
  f.emit('HAP,2,02');
  assert.deepEqual(lines, ['HAP,2,02']);
  await link.disconnect();
  await new Promise((r) => setTimeout(r, 1200));
  assert.equal(f.device.gatt.connected, false);
});

test('B: manual disconnect cancels the pending retry timer', async () => {
  const f = fakeBluetooth();
  const link = createBleLink({ onLine() {}, onStatus() {}, bluetooth: f.bt });
  await link.connect();
  f.device.gatt.disconnect();
  await link.disconnect();
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(f.device.gatt.connected, false);
});

test('C: user cancelling the chooser is not an error', async () => {
  const f = fakeBluetooth();
  f.bt.cancel = true;
  const statuses = [];
  const link = createBleLink({ onLine() {}, onStatus: (s) => statuses.push(s), bluetooth: f.bt });
  await link.connect(); // throw 하지 않는다
  assert.equal(statuses.at(-1), '연결 안 됨');
  assert.equal(isUserCancel(new Error('x')), false);
  const noAdapter = new Error('Bluetooth adapter not available.');
  noAdapter.name = 'NotFoundError';
  assert.equal(isUserCancel(noAdapter), false);
});

test('D: 연결됨 is announced before the STATUS command goes out', async () => {
  const f = fakeBluetooth();
  const order = [];
  const link = createBleLink({
    onLine() {},
    onStatus: (s) => { if (s === '연결됨') order.push(`status:${f.rx.writes.length}`); },
    bluetooth: f.bt,
  });
  await link.connect();
  assert.deepEqual(order, ['status:0']);
  assert.deepEqual(f.rx.writes, ['TRACK ON', 'STATUS']);
});

test('C: banner prefers status warning and expires transient errors', () => {
  const b = createBanner();
  b.flash('명령 전송 실패', 1000);
  assert.equal(b.pick('', 2000), '명령 전송 실패');
  assert.equal(b.pick('보고가 오래됐습니다', 2000), '보고가 오래됐습니다');
  assert.equal(b.pick('', 1000 + TRANSIENT_MS + 1), '');
});
