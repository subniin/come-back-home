import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeTest, combineTests, createTestCollector, parseCal, parseTestSum, recommendCommands, wrap180,
} from '../src/calibration.js';

/** 진짜 보폭 0.7 m, 진짜 방향 trueHead로 n걸음 걸은 로그. 센서 오차: 보폭 ×1.2, 헤딩 +15°. */
function synth({ n = 20, trueHead = 90, applied = { steplen: 0.84, headoff: 0 }, headErr = 15, id = 't1' } = {}) {
  const lines = [`TESTLOG,BEGIN,${id},1000`];
  let x = 0;
  let y = 0;
  const h = (((trueHead + headErr + applied.headoff) % 360) + 360) % 360;
  for (let i = 1; i <= n; i++) {
    x += applied.steplen * Math.sin((h * Math.PI) / 180);
    y += applied.steplen * Math.cos((h * Math.PI) / 180);
    lines.push(`STEP,${1000 + i * 600},${x.toFixed(2)},${y.toFixed(2)},${h.toFixed(1)}`);
  }
  lines.push(`TESTSUM,${id},steps=${n},x=${x.toFixed(2)},y=${y.toFixed(2)},head=${h.toFixed(1)},dist=${(n * applied.steplen).toFixed(2)},steplen=${applied.steplen},headoff=${applied.headoff},snap=0`);
  return lines;
}

test('+20% step length and +15 deg heading error are recovered', () => {
  const r = analyzeTest({ lines: synth(), trueDistanceM: 14, trueHeading: 90, pathShape: 'straight' });
  assert.ok(Math.abs(r.steplenNew - 0.7) < 0.005);
  assert.ok(Math.abs(r.headoffNew - -15) < 0.2);
  assert.ok(Math.abs(r.distErrPct - 20) < 0.5);
  assert.equal(r.gapOutliers, 0);
  assert.deepEqual(recommendCommands(combineTests([r])), ['STEPLEN 0.700', 'HEADOFF -15.0']);
});

test('true end position gives end error and replaces true heading', () => {
  const r = analyzeTest({ lines: synth(), trueDistanceM: 14, trueEndX: 14, trueEndY: 0 });
  assert.ok(Math.abs(r.headoffNew - -15) < 0.2);
  assert.ok(r.endErrM > 2);
});

test('already applied offsets are accumulated, not replaced', () => {
  const lines = synth({ applied: { steplen: 0.6, headoff: -10 }, headErr: 15 }); // 남은 오차 +5°
  const r = analyzeTest({ lines, trueDistanceM: 14, trueHeading: 90 });
  assert.ok(Math.abs(r.steplenNew - 0.7) < 0.005);
  assert.ok(Math.abs(r.headoffNew - -15) < 0.2);
});

test('heading wraps across north', () => {
  const r = analyzeTest({ lines: synth({ trueHead: 355 }), trueDistanceM: 14, trueHeading: 355 });
  assert.ok(Math.abs(r.headoffNew - -15) < 0.2);
  assert.equal(wrap180(190), -170);
});

test('missing data gives reasons, never invented values', () => {
  const lines = synth();
  const noTrue = analyzeTest({ lines, pathShape: 'straight' });
  assert.equal(noTrue.steplenNew, null);
  assert.equal(noTrue.headoffNew, null);
  assert.ok(noTrue.notes.some((n) => n.includes('실제 걸은 거리')));
  assert.ok(noTrue.notes.some((n) => n.includes('진행 방향')));

  const noSum = analyzeTest({ lines: lines.filter((l) => !l.startsWith('TESTSUM')), trueDistanceM: 14, trueHeading: 90 });
  assert.equal(noSum.steplenNew, null);
  assert.ok(noSum.notes[0].includes('TESTSUM'));

  const few = analyzeTest({ lines: synth({ n: 3 }), trueDistanceM: 2, trueHeading: 90 });
  assert.notEqual(few.steplenNew, null);
  assert.equal(few.headoffNew, null);
  assert.ok(few.notes.some((n) => n.includes('STEP 줄')));

  const curve = analyzeTest({ lines, trueDistanceM: 14, trueHeading: 90, pathShape: 'L' });
  assert.equal(curve.headoffNew, null);
  assert.ok(curve.notes.some((n) => n.includes('직선')));

  const out = combineTests([noTrue]);
  assert.equal(out.steplen, null);
  assert.equal(out.headoff, null);
  assert.deepEqual(recommendCommands(out), []);
});

test('out-of-range steplen is refused with a reason', () => {
  const r = analyzeTest({ lines: synth(), trueDistanceM: 100, trueHeading: 90 });
  assert.equal(r.steplenNew, null);
  assert.ok(r.notes.some((n) => n.includes('허용 범위')));
});

test('gap outliers are counted', () => {
  const lines = synth();
  const i = lines.findIndex((l) => l.startsWith('STEP,'));
  lines.splice(i + 5, 3); // 걸음 3개 누락 → 간격 1개가 크게 벌어짐
  const r = analyzeTest({ lines, trueDistanceM: 14, trueHeading: 90 });
  assert.equal(r.gapOutliers, 1);
});

test('combine: distance-weighted steplen, circular headoff, std', () => {
  const a = analyzeTest({ lines: synth({ n: 10, id: 'a' }), trueDistanceM: 7, trueHeading: 90 });
  const b = analyzeTest({ lines: synth({ n: 20, id: 'b', applied: { steplen: 0.77, headoff: 0 }, headErr: 17 }), trueDistanceM: 14, trueHeading: 90 });
  const c = combineTests([a, b]);
  assert.equal(c.steplenN, 2);
  assert.ok(Math.abs(c.steplen - (0.7 * 7 + 0.7 * 14) / 21) < 0.01);
  assert.ok(Math.abs(c.headoff - -16) < 0.3);
  assert.ok(c.headoffStd > 0.5 && c.headoffStd < 2);
  // 359°와 1°의 평균은 0° 근처
  const wrap = combineTests([{ steplenNew: null, headoffNew: -179 }, { steplenNew: null, headoffNew: 179 }]);
  assert.ok(Math.abs(Math.abs(wrap.headoff) - 180) < 0.5);
});

test('line parsers and collector', () => {
  assert.deepEqual(parseCal('CAL,steplen=0.700,headoff=-3.5'), { steplen: 0.7, headoff: -3.5 });
  assert.deepEqual(parseCal('CAL,headoff=2.0'), { headoff: 2 });
  assert.equal(parseCal('CAL,x'), null);
  assert.equal(parseTestSum('TESTSUM,a,steps=3,x=1.00,y=2.00,head=5.0,dist=2.10,steplen=0.700,headoff=0.0,snap=1').dist, 2.1);
  assert.equal(parseTestSum('STEP,1,2,3,4'), null);

  const col = createTestCollector();
  assert.equal(col.feed('STEP,1,0,0,0'), null); // 시작 전 줄은 버림
  assert.deepEqual(col.feed('TESTLOG,BEGIN,x1,5'), { event: 'begin', id: 'x1' });
  col.feed('STEP,2,0,1,0');
  col.feed('TESTSUM,x1,steps=1,x=0.00,y=1.00,head=0.0,dist=0.70,steplen=0.700,headoff=0.0,snap=0');
  const end = col.feed('TESTLOG,END,x1,9');
  assert.equal(end.event, 'end');
  assert.equal(end.test.lines.length, 2);
  assert.equal(col.active, null);
});

test('simulator answers TEST/STEPLEN/HEADOFF/CAL and its log feeds the analysis', async () => {
  const { createSimulator } = await import('../src/replay.js');
  const lines = [];
  const sim = createSimulator((l) => lines.push(l));
  sim.start();
  sim.command('HEADOFF 15');
  sim.command('STEPLEN 0.84');
  sim.command('TEST BEGIN s1');
  sim.command('SIM STEP 90 10'); // 센서가 90°를 알려 주면 보정 후 105°로 나온다
  sim.command('TEST END');
  sim.command('CAL');
  sim.command('STEPLEN 5');
  sim.command('CAL RESET');
  sim.stop();
  assert.ok(lines.includes('CAL,steplen=0.840'));
  assert.ok(lines.includes('ERR,STEPLEN 0.3~1.2'));
  assert.equal(lines.at(-1), 'CAL,steplen=0.700,headoff=0.0');
  const col = createTestCollector();
  let test = null;
  for (const l of lines) {
    const ev = col.feed(l);
    if (ev && ev.event === 'end') test = ev.test;
  }
  assert.equal(test.id, 's1');
  const r = analyzeTest({ lines: test.lines, trueDistanceM: 7, trueHeading: 90 });
  assert.equal(r.steps, 10);
  assert.ok(Math.abs(r.steplenNew - 0.7) < 0.005);
  assert.ok(Math.abs(r.headoffNew - 0) < 0.2); // 15 적용 중 + 남은 오차 -15
});
