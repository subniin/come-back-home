import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { test } from 'node:test';
import { analyzeTest, combineTests, recommendCommands } from '../src/calibration.js';
import { createStore } from '../src/store.js';
import { caption, COMPARE, cutAt, endTime, eventTime, firstVariant, frameIndex, pickNote, poseAt, SCENES, scoreNote, STOPPED } from '../src/simView.js';

const dir = new URL('../sim/', import.meta.url);
const read = (n) => JSON.parse(readFileSync(new URL(n, dir), 'utf8'));
const results = read('results.json');
const runs = readdirSync(dir).filter((n) => n.startsWith('run-')).map(read);

test('결과 파일: 장면 5개, 표시, 횟수 합, 크기', () => {
  assert.deepEqual([...new Set(results.variants.map((v) => v.scene))], SCENES.map((s) => s.n));
  assert.equal(results.evidence, '가정 포함');
  const all = [...results.variants.flatMap((v) => [v.after, v.before]), ...COMPARE.flatMap(([k]) => results.compare[k].map((r) => r.stats))];
  for (const s of all) assert.equal(s.success + s.falseArrival + s.notArrived, s.n);
  for (const v of results.variants) {
    for (const s of [v.after, v.before]) {
      assert.equal(s.points.length, s.n);
      assert.equal(s.stoppedAt.length, STOPPED.length);
      assert.equal(s.stoppedAt.reduce((x, y) => x + y), s.notArrived - s.blocked);
      const arrived = s.points.filter((p) => p[2] !== 2).map((p) => Math.hypot(p[0], p[1])).sort((x, y) => x - y);
      if (arrived.length) assert.ok(Math.abs(arrived[(arrived.length - 1) >> 1] - s.arrivedMedianM) < 0.02);
      else assert.equal(s.arrivedMedianM, null);
      assert.equal(s.points.filter((p) => p[2] === 0).length, s.success);
      for (const [x, y, o] of s.points) if (o === 0) assert.ok(Math.hypot(x, y) <= 1.51); // 소수 둘째 자리 반올림
    }
    assert.equal(v.after.success - v.before.success, v.gained - v.lost);
  }
  const bytes = readdirSync(dir).reduce((a, n) => a + statSync(new URL(n, dir)).size, 0);
  assert.ok(bytes < 2e6);
});

test('막힌 길은 한 번도 성공으로 세지 않는다', () => {
  const v = results.variants.find((x) => x.scene === 5);
  assert.equal(v.after.success + v.before.success, 0);
});

test('대표 시험: 조건마다 2회, 벨트 줄을 store가 읽고 끝 상태가 맞다', () => {
  assert.equal(runs.length, results.variants.length * 2);
  for (const r of runs) {
    const store = createStore();
    store.setMode('sim');
    for (const [t, line] of r.lines) store.onLine(line, t);
    const end = r.lines.at(-1)[0];
    const phase = store.snapshot(end).phase;
    assert.equal(phase, { arrived: 'ARRIVED', blocked: 'NO_ROUTE' }[r.reason] || 'RETURNING', r.id);
    const p = poseAt(r.frames, r.frames.at(-1)[0]);
    assert.ok(Math.abs(Math.hypot(p.x, p.y) - r.distM) < 0.02, r.id);
    assert.ok(Number.isFinite(endTime(r)) && endTime(r) > eventTime(r, '복귀 시작'));
    const v = results.variants.find((x) => x.id === r.id);
    if (r.pick === 'median' && !v.after.noEvent) assert.equal(r.distM, v.after.medianM);
  }
});

test('끝난 뒤의 글은 벨트 알림이 아니라 채점을 따른다', () => {
  for (const r of runs) {
    const c = caption(r, endTime(r), null);
    assert.equal(c.title.startsWith('성공'), r.outcome === 'success');
    assert.ok(c.sub.includes(`${r.distM.toFixed(2)} m`));
  }
});

test('재생 위치: 칸 찾기와 잇기', () => {
  const f = [[0, 0, 0, 350, 0, 0], [200, 1, 0, 10, 5, 5]];
  assert.equal(frameIndex(f, 199), 0);
  assert.equal(frameIndex(f, 200), 1);
  const p = poseAt(f, 100);
  assert.deepEqual([p.x, p.h, p.ex], [0.5, 0, 0]); // 방향은 짧은 쪽으로, 벨트 위치는 잇지 않음
});

test('통신 끊김 구간과 처음 보일 조건', () => {
  const r = runs.find((x) => x.id === 's4-corner-long' && x.pick === 'median');
  const a = eventTime(r, '통신 끊김');
  assert.ok(!cutAt(r, a - 1) && cutAt(r, a) && !cutAt(r, eventTime(r, '통신 다시 연결')));
  const min = Math.min(...results.variants.filter((v) => v.scene === 4).map((v) => v.after.success));
  assert.equal(firstVariant(results.variants, 4).after.success, min);
  for (const v of results.variants) assert.ok(scoreNote(v).includes(`${v.after.within3m}회`));
});

test('시뮬레이터의 보정 계산(C++)이 calibration.js와 같다', () => {
  const people = JSON.parse(readFileSync(new URL('./simCalibration.json', import.meta.url), 'utf8'));
  const near = (a, b) => (a == null || b == null ? assert.equal(a, b) : assert.ok(Math.abs(a - b) < 1e-9, `${a} ${b}`));
  let rejected = 0;
  for (const p of people) {
    const all = p.tests.map((t) => analyzeTest({ lines: t.lines, trueDistanceM: t.distM, trueHeading: t.headingDeg }));
    all.forEach((r, i) => {
      near(r.steplenNew, p.tests[i].stepLen);
      near(r.headoffNew, p.tests[i].headOff);
      assert.equal(r.gapOutliers, p.tests[i].gapOutliers);
      rejected += r.gapOutliers > 0 || r.steplenNew == null || r.headoffNew == null;
    });
    const c = combineTests(all);
    assert.equal(c.excluded, p.excluded);
    assert.deepEqual(recommendCommands(c), p.commands);
  }
  assert.ok(people.length >= 12 && rejected >= 6);
});

test('거리 글: 전체와 도착만을 나눠 적고, 장면 4·5는 고른 묶음을 밝힌다', () => {
  for (const v of results.variants) {
    const n = scoreNote(v);
    assert.ok(n.includes(`${v.after.n}회 전체`));
    if (v.after.arrivedMedianM != null) assert.ok(n.includes('도착을 알린'));
  }
  for (const r of runs) {
    const v = results.variants.find((x) => x.id === r.id);
    assert.equal(pickNote(v, r).includes(`${v.after.n - v.after.noEvent}회만`), v.scene > 3);
  }
});
