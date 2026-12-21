import assert from 'node:assert/strict';
import test from 'node:test';
import { createStore } from '../src/store.js';
import { guideDir, headline } from '../src/headline.js';

test('복귀 중 쉬는 구간에도 제목은 GUIDE 방향을 유지하고, 보고가 끊기면 화살표를 끈다', () => {
  const s = createStore();
  s.setMode('sim');
  s.onConnect();
  s.onLine('PHASE,RETURNING', 0);
  s.onLine('GUIDE,dir=2,wp=1,remain=4.2m', 1);
  s.onLine('HAP,10,04', 2);
  assert.equal(headline(s.snapshot(10)).title, '오른쪽으로 가세요');
  s.onLine('HAP,300,00', 300);
  const rest = s.snapshot(600);
  assert.equal(headline(rest).title, '오른쪽으로 가세요');
  assert.equal(headline(rest).sub, '1.2초마다 짧게 울려요');
  assert.equal(guideDir(rest), 2);
  assert.equal(guideDir(s.snapshot(300 + 5000)), null);
});
