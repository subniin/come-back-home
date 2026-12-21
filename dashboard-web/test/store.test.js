import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore, decideSourceBadge, STALE_MS } from '../src/store.js';

test('badge never reports LIVE for replay or sim', () => {
  assert.equal(decideSourceBadge('live', { connected: true }).id, 'LIVE');
  assert.equal(decideSourceBadge('live', { connected: false }).id, 'OFF');
  assert.equal(decideSourceBadge('replay', { replaySource: 'live' }).id, 'REPLAY');
  assert.equal(decideSourceBadge('sim').id, 'SIM');
  assert.notEqual(decideSourceBadge('replay').id, 'LIVE');
  assert.notEqual(decideSourceBadge('sim').id, 'LIVE');
});

test('LIVE stays off until a real connection, including after a cancelled pick', () => {
  const store = createStore();
  assert.equal(store.snapshot(0).badge.id, 'OFF');
  store.setMode('sim');
  store.onConnect();
  assert.equal(store.snapshot(0).badge.id, 'SIM');

  store.onDisconnect();
  store.setMode('live');
  store.onConnecting();
  let snap = store.snapshot(10);
  assert.equal(snap.badge.id, 'OFF');
  assert.equal(snap.connected, false);
  assert.notEqual(snap.badge.label, 'LIVE');

  store.onDisconnect();
  snap = store.snapshot(20);
  assert.equal(snap.badge.id, 'OFF');
  assert.equal(snap.badge.label, '연결 안 됨');
  assert.equal(snap.badge.note, '실시간 연결 아님');

  store.onConnect({ deviceId: 'belt-a' });
  assert.equal(store.snapshot(30).badge.id, 'LIVE');
});

test('motors light only from HAP mask', () => {
  const store = createStore();
  store.setMode('live');
  store.onConnect();
  store.noteCommand('DIR 2', 1000);
  let snap = store.snapshot(1100);
  assert.equal(snap.motors[2].on, false);
  assert.equal(snap.motors[2].pending, true);

  store.onLine('GUIDE,dir=2,wp=1,remain=3.0m', 1200);
  snap = store.snapshot(1200);
  assert.equal(snap.motors[2].on, false);

  store.onLine('HAP,5000,04', 1300);
  snap = store.snapshot(1300);
  assert.equal(snap.motors[2].on, true);
  assert.equal(snap.motors[0].on, false);
  assert.equal(snap.reportOk, true);
});

test('stale or disconnect turns motors gray', () => {
  const store = createStore();
  store.setMode('live');
  store.onConnect();
  store.onLine('HAP,1000,04', 1000);
  let snap = store.snapshot(1000 + STALE_MS + 1);
  assert.equal(snap.stale, true);
  assert.equal(snap.motors[2].on, false);
  assert.equal(snap.motors[2].stale, true);

  store.onLine('HAP,4000,04', 4000);
  store.onDisconnect();
  snap = store.snapshot(4100);
  assert.equal(snap.disconnected, true);
  assert.equal(snap.motors[2].on, false);
});

test('old firmware without HAP stays unsupported', () => {
  const store = createStore();
  store.setMode('live');
  store.onConnect();
  store.onLine('PHASE,RECORDING', 1000);
  const snap = store.snapshot(1200);
  assert.equal(snap.noHap, true);
  assert.equal(snap.motors.every((m) => !m.on && m.stale), true);
});

test('SIM and REPLAY snapshots keep their badges', () => {
  const store = createStore();
  store.setMode('sim');
  store.onConnect();
  store.onLine('HAP,1,01', 10);
  assert.equal(store.snapshot(20).badge.id, 'SIM');
  store.setMode('replay');
  store.setReplaySource('live');
  assert.equal(store.snapshot(20).badge.id, 'REPLAY');
});

test('reconnect keeps path and marks the previous phase until STATUS', () => {
  const store = createStore();
  store.setMode('live');
  store.onConnect({ deviceId: 'belt-a' });
  store.onLine('PHASE,RECORDING', 100);
  store.onLine('STEP,100,0.00,0.70,0.0', 110);
  store.onLine('STEP,150,0.00,1.40,0.0', 120);
  store.onLine('PHASE,RETURNING,retrace=2', 130);
  store.onLine('GUIDE,dir=4,wp=0,remain=1.4m', 140);
  store.onLine('HAP,200,10', 150);

  store.onDisconnect();
  store.onConnect({ deviceId: 'belt-a', keepPhase: true });
  let snap = store.snapshot(200);
  assert.equal(snap.steps.length, 2);
  assert.equal(snap.phase, 'RETURNING');
  assert.equal(snap.guide.dir, 4);
  assert.equal(snap.phaseStale, true);
  assert.equal(snap.lastHap, null);
  assert.equal(snap.motors[4].on, false);

  store.onLine('STATUS,phase=RETURNING,env=IN,pos=(0.00,1.40),heading=0.0,nodes=1,edges=0,guide=4,haptic=DIRECTION', 220);
  snap = store.snapshot(230);
  assert.equal(snap.phaseStale, false);
  assert.equal(snap.phase, 'RETURNING');
  assert.equal(snap.steps.length, 2);

  store.onDisconnect();
  store.onConnect({ deviceId: 'belt-b', keepPhase: true });
  snap = store.snapshot(300);
  assert.equal(snap.steps.length, 0);
  assert.equal(snap.phase, 'IDLE');
  assert.equal(snap.guide, null);
  assert.equal(snap.phaseStale, false);
});

test('SIM and REPLAY do not show RTT or command pending', () => {
  const store = createStore();
  store.setMode('sim');
  store.onConnect();
  store.noteCommand('DIR 2', 1000);
  store.onLine('HAP,10,00', 1010);
  let snap = store.snapshot(3000);
  assert.equal(snap.pending, null);
  assert.equal(snap.pendingState, null);
  assert.equal(snap.showRtt, false);
  assert.equal(snap.rttCount, 0);
  assert.equal(snap.motors[2].pending, false);

  store.setMode('replay');
  store.setReplaySource('sim');
  store.noteCommand('RETURN', 4000);
  snap = store.snapshot(6000);
  assert.equal(snap.badge.id, 'SIMREC');
  assert.equal(snap.pendingState, null);
  assert.equal(snap.showRtt, false);
});

test('D: guide recovered from STATUS has unknown wp/remain, not -1/0', () => {
  const store = createStore();
  store.onConnect({});
  store.onLine('STATUS,phase=RETURNING,guide=3', 100);
  assert.deepEqual(store.state.guide, { dir: 3, wp: null, remain: null });
  store.onLine('GUIDE,dir=3,wp=-1,remain=-1.0m', 200);
  assert.deepEqual(store.state.guide, { dir: 3, wp: null, remain: null });
  store.onLine('GUIDE,dir=3,wp=2,remain=4.5m', 300);
  assert.deepEqual(store.state.guide, { dir: 3, wp: 2, remain: 4.5 });
});

test('D: STATUS arriving right after connect is not marked as a previous phase', () => {
  const store = createStore();
  store.onConnect({ deviceId: 'a' });
  store.onDisconnect();
  store.onConnect({ deviceId: 'a', keepPhase: true });
  store.onLine('STATUS,phase=RECORDING', 100);
  assert.equal(store.snapshot(150).phaseStale, false);
});

test('afterglow counts 150ms from the OFF report, so a 250ms pulse still glows after it ends', () => {
  const store = createStore();
  store.onConnect({});
  store.onLine('HAP,1,04', 1000);
  store.onLine('HAP,2,00', 1250);
  assert.equal(store.snapshot(1260).motors[2].on, false);
  assert.equal(store.snapshot(1260).motors[2].afterglow, true);
  assert.equal(store.snapshot(1399).motors[2].afterglow, true);
  assert.equal(store.snapshot(1401).motors[2].afterglow, false);
  store.onLine('HAP,3,00', 1300); // 하트비트가 OFF 시각을 늦추지 않는다
  assert.equal(store.snapshot(1401).motors[2].afterglow, false);
});

test('afterglow ends at once on disconnect or stale report', () => {
  const store = createStore();
  store.onConnect({});
  store.onLine('HAP,1,04', 1000);
  store.onLine('HAP,2,00', 1250);
  assert.equal(store.snapshot(1300).motors[2].afterglow, true);
  assert.equal(store.snapshot(1250 + 2600).motors[2].afterglow, false);
  store.onDisconnect();
  assert.equal(store.snapshot(1300).motors[2].afterglow, false);
});

test('cancel keeps the recorded path; only a new START clears it', () => {
  const store = createStore();
  store.onConnect({});
  store.onLine('PHASE,RECORDING', 10);
  store.onLine('STEP,1,0.0,0.7,0.0', 20);
  store.onLine('STEP,2,0.0,1.4,0.0', 30);
  store.onLine('PHASE,RETURNING,retrace=3 nodes,dist=1.4m', 40);
  store.onLine('PHASE,RECORDING (복귀 취소)', 50);
  assert.equal(store.state.steps.length, 2);
  store.onLine('PHASE,RECORDING', 60);
  assert.equal(store.state.steps.length, 0);
});

test('PHASE,IDLE (test end or abort) clears the path like a new START', () => {
  const store = createStore();
  store.onConnect({});
  store.onLine('PHASE,RECORDING', 10);
  store.onLine('STEP,1,0.0,0.7,0.0', 20);
  store.onLine('STEP,2,0.0,1.4,0.0', 30);
  assert.equal(store.state.steps.length, 2);
  store.onLine('PHASE,IDLE', 40);
  assert.equal(store.state.phase, 'IDLE');
  assert.equal(store.state.steps.length, 0);
});

test('HEAD turns the arrow without a step; STEP heading is the fallback', () => {
  const store = createStore();
  store.onConnect({});
  store.onLine('PHASE,RECORDING', 10);
  store.onLine('STEP,1,0.0,0.7,0.0', 20);
  assert.equal(store.snapshot(30).liveHeading, null); // HEAD가 없으면(옛 펌웨어) STEP 헤딩을 쓴다
  store.onLine('HEAD,90.0', 40);
  let snap = store.snapshot(50);
  assert.equal(snap.liveHeading, 90);
  assert.equal(snap.steps.length, 1); // 경로 점은 STEP만
  store.onLine('HEAD,180.0', 60);
  assert.equal(store.snapshot(70).liveHeading, 180);
  assert.equal(store.snapshot(60 + STALE_MS + 1).liveHeading, null); // 오래되면 STEP 헤딩으로
  store.resetSession();
  assert.equal(store.snapshot(80).liveHeading, null);
});

test('disconnect clears the live heading', () => {
  const store = createStore();
  store.onConnect({});
  store.onLine('HEAD,45.0', 10);
  assert.equal(store.snapshot(20).liveHeading, 45);
  store.onDisconnect();
  assert.equal(store.snapshot(30).liveHeading, null);
});
