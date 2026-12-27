import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { test } from 'node:test';
import { analyzeTest, combineTests, recommendCommands } from '../src/calibration.js';
import { createStore } from '../src/store.js';
import { wallSegments } from '../src/building3d.js';
import { assistNote, caption, COMPARE, cutAt, endTime, eventTime, failRate, firstVariant, frameIndex, pickNote, poseAt, SCENES, scoreNote, STOPPED } from '../src/simView.js';

const dir = new URL('../sim/', import.meta.url);
const read = (n) => JSON.parse(readFileSync(new URL(n, dir), 'utf8'));
const results = read('results.json');
const runs = readdirSync(dir).filter((n) => n.startsWith('run-')).map(read);

test('결과 파일: 장면 5개, 표시, 횟수 합, 크기', () => {
  assert.deepEqual([...new Set(results.variants.map((v) => v.scene))], SCENES.map((s) => s.n));
  assert.equal(results.evidence, '가정 포함');
  const all = [...results.variants.flatMap((v) => [v.after, v.before, v.oldAfter, v.oldBefore]), ...[...COMPARE.map(([k]) => k), 'assume'].flatMap((k) => results.compare[k].map((r) => r.stats))];
  for (const s of all) assert.equal(s.success + s.falseArrival + s.notArrived, s.n);
  for (const v of results.variants) {
    for (const s of [v.after, v.oldAfter]) {
      assert.equal(s.points.length, s.n);
      assert.equal(s.stoppedAt.length, STOPPED.length);
      assert.equal(s.stoppedAt.reduce((x, y) => x + y), s.notArrived - s.blocked);
      const arrived = s.points.filter((p) => p[2] !== 2).map((p) => Math.hypot(p[0], p[1])).sort((x, y) => x - y);
      if (arrived.length) assert.ok(Math.abs(arrived[(arrived.length - 1) >> 1] - s.arrivedMedianM) < 0.02);
      else assert.equal(s.arrivedMedianM, null);
      assert.equal(s.points.filter((p) => p[2] === 0).length, s.success);
      for (const [x, y, o] of s.points) if (o === 0) assert.ok(Math.hypot(x, y) <= 1.51); // 소수 둘째 자리 반올림
    }
    assert.equal(v.after.success - v.oldAfter.success, v.gained - v.lost);
    assert.equal(v.after.success - v.before.success, v.calGained - v.calLost);
    assert.ok(Math.abs(failRate(v.after, 'success') - (v.after.falseArrival + v.after.notArrived) / 5) < 1e-9);
  }
  const bytes = readdirSync(dir).reduce((a, n) => a + statSync(new URL(n, dir)).size, 0);
  assert.ok(bytes < 2e6);
});

test('막힌 길은 한 번도 성공으로 세지 않는다', () => {
  const v = results.variants.find((x) => x.scene === 5);
  assert.equal(v.after.success + v.before.success + v.oldAfter.success + v.oldBefore.success, 0);
});

test('대표 시험: 조건마다 2회씩 두 안내, 벨트 줄을 store가 읽고 끝 상태가 맞다', () => {
  assert.equal(runs.length, results.variants.length * 4);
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
    if (r.pick === 'median' && r.guide === 'new' && !v.after.noEvent) assert.equal(r.distM, v.after.medianM);
    const twin = runs.find((x) => x.id === r.id && x.pick === r.pick && x.guide !== r.guide);
    assert.equal(twin.run, r.run); // 같은 사람
    const back = frameIndex(r.frames, eventTime(r, '복귀 시작') - 200);
    const walked = (x) => x.frames.slice(0, back).map((f) => f.slice(0, 4)); // 진짜 위치와 방향. 벨트가 계산한 위치는 박자 보정 때문에 다를 수 있다
    assert.deepEqual(walked(twin), walked(r)); // 들어갈 때는 똑같이 걷는다
    assert.ok(r.route.length > 2 && Math.hypot(...r.route.at(-1)) < 0.01);
    assert.equal(r.lines.some(([, s]) => s.startsWith('ASSIST,')) && r.guide === 'old', false);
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
  const r = runs.find((x) => x.id === 's4-corner-long' && x.pick === 'median' && x.guide === 'new');
  const a = eventTime(r, '통신 끊김');
  assert.ok(!cutAt(r, a - 1) && cutAt(r, a) && !cutAt(r, eventTime(r, '통신 다시 연결')));
  const min = Math.min(...results.variants.filter((v) => v.scene === 4).map((v) => v.after.success));
  assert.equal(firstVariant(results.variants, 4).after.success, min);
  for (const v of results.variants) for (const [g, s] of [['new', v.after], ['old', v.oldAfter]]) assert.ok(scoreNote(v, g).includes(`3 m 이내 도착 ${s.within3m}회`));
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
  for (const v of results.variants) for (const [g, name, s] of [['new', '개선', v.after], ['old', '기존', v.oldAfter]]) {
    const n = scoreNote(v, g);
    assert.ok(n.startsWith(`${name} 안내·보정 후`));
    assert.ok(n.includes(`${s.n}회 전체는 멈춘 자리에서 가운데 값 ${s.medianM.toFixed(2)}`));
    if (s.arrivedMedianM != null) assert.ok(n.includes(`${s.success + s.falseArrival}회만`));
  }
});

test('시험을 고른 글: 개선 안내는 개선 안내의 전체와 견준다', () => {
  const news = runs.filter((r) => r.guide === 'new');
  assert.ok(news.length);
  for (const r of news) {
    const v = results.variants.find((x) => x.id === r.id), n = pickNote(v, r);
    assert.ok(!n.includes('기존 안내') && n.includes(`${r.run + 1}번째`));
    assert.equal(n.includes(`${v.after.n - v.after.noEvent}회만`), v.scene > 3);
    if (v.scene > 3) assert.ok(n.includes(`전체의 ${(r.pick === 'median' ? v.after.medianM : v.after.p90M).toFixed(2)}`));
    else assert.ok(n.includes('개선 안내·보정 후'));
  }
});

test('시험을 고른 글: 기존 안내는 기존 안내의 전체와 견주고, 순위로 뽑은 것이 아님을 밝힌다', () => {
  const olds = runs.filter((r) => r.guide === 'old');
  assert.ok(olds.length);
  for (const r of olds) {
    const v = results.variants.find((x) => x.id === r.id), n = pickNote(v, r);
    assert.ok(n.includes('순위로 뽑은 것이 아닙니다') && n.includes(`${r.run + 1}번째`));
    assert.ok(n.includes(`이 시험은 ${r.distM.toFixed(2)}`));
    assert.ok(n.includes(`기존 안내·보정 후 ${v.oldAfter.n}회 전체는 가운데 값 ${v.oldAfter.medianM.toFixed(2)}\u00a0m, 나쁜 쪽 10% ${v.oldAfter.p90M.toFixed(2)}`));
    assert.ok(!n.includes('개선 안내·보정 후') && !n.includes('회만 줄 세워'));
  }
});

test('3D 벽: 합친 바닥의 바깥 테두리만 남고, 문과 복도 사이는 뚫려 있다', () => {
  assert.equal(wallSegments([[0, 0, 2, 1]]).reduce((a, [x0, y0, x1, y1]) => a + x1 - x0 + y1 - y0, 0), 6);
  const segs = wallSegments(results.building.floor);
  const on = (x, y) => segs.some(([x0, y0, x1, y1]) => x >= x0 && x <= x1 && y >= y0 && y <= y1);
  assert.ok(on(0, -1) && on(1, 5) && on(4, 11) && !on(9, 11) && !on(9, 10) && !on(21, 7) && !on(21, 11));
  for (const r of runs) for (const [, x, y] of r.frames) assert.ok(results.building.floor.some((f) => x > f[0] && x < f[2] && y > f[1] && y < f[3]), r.id);
});

test('개선 안내의 짐작을 벨트 줄 그대로 4초 동안만 적는다', () => {
  const r = { lines: [[1000, 'ASSIST,CORNER,wp=2'], [2000, 'GUIDE,dir=1']] };
  assert.ok(assistNote(r, 1000).includes('모퉁이') && assistNote(r, 4999) && !assistNote(r, 5000) && !assistNote(r, 999));
});
