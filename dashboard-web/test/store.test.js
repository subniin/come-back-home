import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore, decideSourceBadge, STALE_MS } from '../src/store.js';

test('badge never reports LIVE for replay or sim', () => {
  assert.equal(decideSourceBadge('live').id, 'LIVE');
  assert.equal(decideSourceBadge('replay').id, 'REPLAY');
  assert.equal(decideSourceBadge('sim').id, 'SIM');
  assert.notEqual(decideSourceBadge('replay').id, 'LIVE');
  assert.notEqual(decideSourceBadge('sim').id, 'LIVE');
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
  assert.equal(store.snapshot(20).badge.id, 'REPLAY');
});
