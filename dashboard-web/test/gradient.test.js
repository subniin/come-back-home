import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHap, parseHapd } from '../src/lineProtocol.js';
import { createStore } from '../src/store.js';
import { describeNow } from '../src/copy.js';
import { createSimulator } from '../src/replay.js';

function liveStore() {
  const store = createStore();
  store.setMode('live');
  store.onConnect();
  return store;
}

test('HAPD parses 8 duties and rejects malformed lines', () => {
  assert.deepEqual(parseHapd('HAPD,5000,96FF960000000000'), { tMs: 5000, duties: [150, 255, 150, 0, 0, 0, 0, 0] });
  assert.equal(parseHapd('HAPD,5000,96FF96000000000'), null); // 15자리
  assert.equal(parseHapd('HAPD,5000,96FF96000000000G'), null);
  assert.equal(parseHapd('HAPD,4294967295,FFFFFFFFFFFFFFFF').duties.length, 8);
  assert.equal(parseHapd('HAPD,12345678901,FFFFFFFFFFFFFFFF'), null); // 32바이트 초과
  assert.equal(parseHapd('HAP,5000,07'), null);
  assert.equal(parseHap('HAPD,5000,96FF960000000000'), null); // 옛 HAP 파서는 세기 줄을 HAP로 읽지 않는다
});

test('old firmware (HAP only): lit motors are strong, no gradient', () => {
  const store = liveStore();
  store.onLine('HAP,5000,04', 1000);
  const snap = store.snapshot(1010);
  assert.equal(snap.motors[2].on, true);
  assert.equal(snap.motors[2].grade, 'strong');
  assert.equal(snap.motors[2].level, 1);
  assert.equal(snap.gradient, false);
  assert.equal(describeNow(snap).title, '오른쪽으로 가세요');
  assert.equal(describeNow(snap).sub, '방향 안내 · 모터 2번');
});

test('HAPD marks neighbours weak and the target strong, from reported duties only', () => {
  const store = liveStore();
  store.onLine('HAP,5000,0E', 1000); // 모터 1,2,3
  let snap = store.snapshot(1005);
  assert.equal(snap.motors[1].grade, 'strong', '차등 보고를 받은 적이 없으면 HAPD 전에는 강함으로 둔다(옛 펌웨어와 같다)');
  store.onLine('HAPD,5000,0096FF9600000000', 1006);
  snap = store.snapshot(1010);
  assert.deepEqual(snap.motors.map((m) => m.grade), [null, 'weak', 'strong', 'weak', null, null, null, null]);
  assert.ok(Math.abs(snap.motors[1].level - 150 / 255) < 1e-9);
  assert.equal(snap.gradient, true);
  assert.equal(snap.weakCount, 2);
  const now = describeNow(snap);
  assert.equal(now.title, '오른쪽으로 가세요');
  assert.match(now.sub, /양옆 약하게/);
  assert.equal(snap.estimated.text, '방향 안내 2번');
});

test('stale or older HAPD never dims a motor', () => {
  const store = liveStore();
  store.onLine('HAP,5000,0E', 1000);
  store.onLine('HAPD,5000,0096FF9600000000', 1001);
  store.onLine('GRAD,OFF,weak=150', 1500);
  store.onLine('HAP,6000,0E', 2000); // 차등이 꺼졌다: 새 HAP에 HAPD가 없다
  assert.equal(store.snapshot(2010).motors[1].grade, 'strong');
  assert.equal(store.snapshot(2010).gradient, false);
  store.onLine('HAPD,5500,0096FF9600000000', 2020); // 더 오래된 HAPD는 버린다
  assert.equal(store.snapshot(2030).motors[1].grade, 'strong');
  store.onLine('HAPD,6000,0096FF9600000000', 2040);
  assert.equal(store.snapshot(2050).motors[1].grade, 'weak');
});

test('belt reboot (t_ms goes back) drops the old duties; reconnect also clears them', () => {
  const store = liveStore();
  store.onLine('HAP,90000,0E', 1000);
  store.onLine('HAPD,90000,0096FF9600000000', 1001);
  store.onLine('HAP,200,0E', 2000);
  assert.equal(store.snapshot(2005).motors[1].grade, 'strong');
  store.onLine('HAPD,200,0096FF9600000000', 2010);
  store.onDisconnect();
  store.onConnect();
  store.onLine('HAP,300,0E', 3000);
  assert.equal(store.snapshot(3005).motors[1].grade, 'strong');
});

test('afterglow of a weak motor keeps its dimmer level; history keeps duties per entry', () => {
  const store = liveStore();
  store.onLine('HAP,5000,0E', 1000);
  store.onLine('HAPD,5000,0096FF9600000000', 1001);
  store.onLine('HAP,5250,00', 1250);
  store.onLine('HAPD,5250,0000000000000000', 1251);
  const snap = store.snapshot(1300);
  assert.equal(snap.motors[1].afterglow, true);
  assert.ok(snap.motors[1].glowLevel < 0.6);
  assert.equal(snap.motors[2].glowLevel, 1);
  assert.deepEqual(snap.hapHistory.map((h) => h.mask), [0x0e, 0x00]);
  assert.equal(snap.hapHistory[0].duties[1], 150);
});

function simLines(commands) {
  const lines = [];
  const sim = createSimulator((l) => lines.push(l));
  sim.start();
  for (const c of commands) sim.command(c);
  sim.stop();
  return lines;
}

test('simulator default is ON/OFF: DIR 2 gives HAP 04 and no HAPD', () => {
  const lines = simLines(['DIR 2']);
  assert.ok(lines.includes('HAP,50,04'));
  assert.equal(lines.some((l) => l.startsWith('HAPD')), false);
});

test('simulator GRAD ON: DIR 2 gives target strong + neighbours weak, same HAP/HAPD t_ms', () => {
  const lines = simLines(['GRAD ON', 'DIR 2']);
  assert.ok(lines.includes('GRAD,ON,weak=150'));
  const i = lines.indexOf('HAP,50,0E');
  assert.ok(i >= 0, lines.join('|'));
  assert.equal(lines[i + 1], 'HAPD,50,0096FF9600000000');
  // 0과 7이 이웃
  const wrap = simLines(['GRAD ON', 'DIR 0']);
  assert.ok(wrap.includes('HAP,50,83') && wrap.includes('HAPD,50,FF96000000000096'));
});

test('simulator GRAD WEAK and GRAD OFF; other signals stay full', () => {
  const lines = simLines(['GRAD ON', 'GRAD WEAK 100', 'DIR 4', 'GRAD OFF', 'DIR 4']);
  assert.ok(lines.includes('GRAD,ON,weak=100'));
  assert.ok(lines.includes('HAPD,50,00000064FF640000'), lines.join('|'));
  const after = lines.slice(lines.lastIndexOf('GRAD,OFF,weak=100'));
  assert.equal(after.some((l) => l.startsWith('HAPD')), false, 'OFF 뒤에는 HAPD가 없다');
  assert.ok(after.includes('HAP,50,10'));
  const start = simLines(['GRAD ON', 'START']);
  assert.ok(start.includes('HAPD,50,FF00000000000000'), 'CONFIRM은 정면만 완전 켜짐');
  assert.deepEqual(simLines(['GRAD WEAK 300']).filter((l) => l.startsWith('ERR')), ['ERR,GRAD ON|OFF|WEAK 0-255']);
});

test('sim output feeds the store the same way as the belt', () => {
  const store = liveStore();
  const sim = createSimulator((l) => store.onLine(l, performance.now()));
  sim.start();
  sim.command('GRAD ON');
  sim.command('DIR 6');
  sim.stop();
  const snap = store.snapshot(performance.now());
  assert.deepEqual(snap.motors.map((m) => m.grade), [null, null, null, null, null, 'weak', 'strong', 'weak']);
});

// ---- 교차 검토 지적 1~4: 보고 사이 순간, HAPD 끊김, GRAD,OFF 직후, 명령 검증 ----
const lit = (snap) => snap.motors.filter((m) => m.on).map((m) => `${m.id}${m.grade === 'weak' ? 'w' : 's'}`).join(',');

test('차등 중 HAP가 HAPD보다 먼저 와도 양옆이 강하게 보이거나 제목이 "모터 3개"가 되지 않는다', () => {
  const store = liveStore();
  store.onLine('HAP,5000,0E', 1000);
  store.onLine('HAPD,5000,0096FF9600000000', 1001);
  store.onLine('HAP,5250,00', 1250);
  store.onLine('HAPD,5250,0000000000000000', 1251);
  store.onLine('HAP,6200,0E', 2200); // 다음 펄스의 HAP만 먼저 도착
  let snap = store.snapshot(2205);
  assert.ok(!snap.motors.some((m) => m.on && m.grade === 'strong' && (m.id === 1 || m.id === 3)), `HAP만 온 순간: ${lit(snap)}`);
  assert.notEqual(describeNow(snap).title, '모터 3개 진동');
  store.onLine('HAPD,6200,0096FF9600000000', 2206);
  snap = store.snapshot(2210);
  assert.equal(lit(snap), '1w,2s,3w');
  assert.equal(describeNow(snap).title, '오른쪽으로 가세요');
  // 하트비트 HAP(마스크 같음)도 마찬가지
  store.onLine('HAP,7200,0E', 3200);
  assert.equal(lit(store.snapshot(3205)), '1w,2s,3w');
  store.onLine('HAPD,7200,0096FF9600000000', 3206);
  assert.equal(lit(store.snapshot(3210)), '1w,2s,3w');
});

test('차등 중 HAPD가 끊기면 양옆이 강한 채로 남지 않고 모터를 끄고 이유를 말한다', () => {
  const store = liveStore();
  store.onLine('HAP,5000,0E', 1000);
  store.onLine('HAPD,5000,0096FF9600000000', 1001);
  store.onLine('HAP,6000,0E', 2000);
  store.onLine('HAP,7000,0E', 3000);
  const snap = store.snapshot(3400);
  assert.equal(snap.hapdMissing, true);
  assert.equal(snap.motors.some((m) => m.on), false, '세기를 모르면 켜짐으로 그리지 않는다');
  assert.equal(snap.motors[1].stale, true);
  assert.equal(describeNow(snap).title, '세기 보고가 끊겼어요');
  store.onLine('HAPD,7000,0096FF9600000000', 3500); // 돌아오면 정상
  const back = store.snapshot(3510);
  assert.equal(back.hapdMissing, false);
  assert.equal(lit(back), '1w,2s,3w');
});

test('GRAD,OFF를 받은 뒤 새 HAP 전에도 세 모터가 모두 강하게 보이지 않는다', () => {
  const store = liveStore();
  store.onLine('HAP,5000,0E', 1000);
  store.onLine('HAPD,5000,0096FF9600000000', 1001);
  store.onLine('GRAD,OFF,weak=150', 1100);
  assert.equal(lit(store.snapshot(1105)), '1w,2s,3w', '새 HAP가 올 때까지 직전 표시를 유지');
  store.onLine('HAP,5100,04', 1120);
  assert.equal(lit(store.snapshot(1125)), '2s');
  store.onLine('HAP,6100,0E', 2120); // 옛 HAPD와 t_ms가 같은 경우도 옛 세기를 쓰지 않는다
  assert.equal(lit(store.snapshot(2125)), '1s,2s,3s');
});

test('HAPD가 처음부터 없는 옛 펌웨어는 HAP 즉시 강함으로 표시한다', () => {
  const store = liveStore();
  store.onLine('HAP,5000,04', 1000);
  assert.equal(lit(store.snapshot(1001)), '2s');
  store.onLine('HAP,5250,00', 1250);
  store.onLine('HAP,6000,04', 2000);
  assert.equal(lit(store.snapshot(2001)), '2s');
  assert.equal(store.snapshot(3400).hapdMissing, false);
});

test('시뮬레이터 GRAD 인자 검증이 펌웨어와 같다', () => {
  for (const bad of ['GRAD WEAK abc', 'GRAD WEAK -1', 'GRAD WEAK 150abc', 'GRAD WEAK 12.9', 'GRAD WEAK 1e2', 'GRAD WEAK 300', 'GRAD BAD']) {
    assert.deepEqual(simLines([bad]).filter((l) => l.startsWith('ERR')), ['ERR,GRAD ON|OFF|WEAK 0-255'], bad);
  }
  assert.ok(simLines(['GRAD WEAK 0']).includes('GRAD,OFF,weak=0'));
});
