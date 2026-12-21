import test from 'node:test';
import assert from 'node:assert/strict';
import { describeNow, DIR_GO } from '../src/copy.js';
import { createStore } from '../src/store.js';

function snapFor(lines, { mode = 'sim', now = 100 } = {}) {
  const s = createStore();
  s.setMode(mode);
  s.onConnect({});
  lines.forEach((l, i) => s.onLine(l, 10 + i));
  return s.snapshot(now);
}

test('all eight motors on reads as one short line', () => {
  const d = describeNow(snapFor(['PHASE,NO_ROUTE', 'HAP,1,FF']));
  assert.equal(d.title, '전체 진동');
  assert.ok(d.sub.length < 30);
  assert.ok(!/HAP|GPIO|IDLE|0x/.test(d.title + d.sub));
});

test('single motor gives a direction sentence for each motor', () => {
  for (let k = 0; k < 8; k++) {
    const d = describeNow(snapFor(['PHASE,RETURNING', `HAP,1,${(1 << k).toString(16).padStart(2, '0')}`]));
    assert.equal(d.title, `${DIR_GO[k]} 가세요`);
  }
});

test('blocked, confirm, arrived and idle', () => {
  assert.equal(describeNow(snapFor(['PHASE,RETURNING', 'HAP,1,44'])).title, '앞이 막혔어요');
  assert.equal(describeNow(snapFor(['PHASE,RECORDING', 'HAP,1,01'])).title, '명령을 받았어요');
  assert.equal(describeNow(snapFor(['PHASE,ARRIVED', 'HAP,1,10'])).title, '도착했어요');
  assert.equal(describeNow(snapFor(['HAP,1,00'])).title, '대기 중');
});

test('disconnected live mode says so, without developer words', () => {
  const s = createStore();
  const d = describeNow(s.snapshot(10));
  assert.equal(d.title, '연결 안 됨');
});
