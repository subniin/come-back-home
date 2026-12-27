import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeLogRun, analyzeTest, combineTests, createTestCollector, parseCal, parseTestSum, recommendCommands, summarizeLogRuns, wrap180,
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
  const { createSimulator } = await import('./fakeSim.js');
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

test('steplen = true distance / detected steps, even if STEPLEN changed mid-test', () => {
  // 0.7 m로 10걸음, 도중에 0.5 m로 바꿔 10걸음: dist=12, 종료 시 steplen=0.5, 실제 14 m / 20걸음
  const lines = ['TESTLOG,BEGIN,m1,0'];
  for (let i = 1; i <= 20; i++) lines.push(`STEP,${i * 600},0.00,${(i <= 10 ? i * 0.7 : 7 + (i - 10) * 0.5).toFixed(2)},90.0`);
  lines.push('TESTSUM,m1,steps=20,x=0.00,y=12.00,head=90.0,dist=12.00,steplen=0.500,headoff=0.0,snap=0');
  const r = analyzeTest({ lines, trueDistanceM: 14, trueHeading: 90 });
  assert.ok(Math.abs(r.steplenNew - 0.7) < 1e-9); // 옛 식이면 0.5×14/12 = 0.583
  const noSteps = analyzeTest({ lines: ['TESTSUM,z,steps=0,dist=0,steplen=0.7,headoff=0'], trueDistanceM: 5 });
  assert.equal(noSteps.steplenNew, null);
  assert.ok(noSteps.notes.some((n) => n.includes('걸음 수')));
});

test('heading std above 15 deg blocks HEADOFF but keeps STEPLEN', () => {
  // 60°와 120°를 번갈아: 원형 평균 90°, 원형 표준편차 약 30°
  const lines = ['TESTLOG,BEGIN,w1,0'];
  for (let i = 1; i <= 20; i++) lines.push(`STEP,${i * 600},0,0,${i % 2 ? 60 : 120}`);
  lines.push('TESTSUM,w1,steps=20,x=0,y=0,head=90.0,dist=14.00,steplen=0.700,headoff=0.0,snap=0');
  const r = analyzeTest({ lines, trueDistanceM: 14, trueHeading: 90 });
  assert.ok(r.headingStd > 15);
  assert.equal(r.headoffNew, null);
  assert.ok(r.notes.some((n) => n.includes('표준편차')));
  assert.ok(Math.abs(r.steplenNew - 0.7) < 1e-9);
  // 기본 합성 테스트(흔들림 없음)는 그대로 HEADOFF가 나온다
  assert.notEqual(analyzeTest({ lines: synth(), trueDistanceM: 14, trueHeading: 90 }).headoffNew, null);
});

test('tests with gap outliers are excluded from combine with a note', () => {
  const good = analyzeTest({ lines: synth({ id: 'ok' }), trueDistanceM: 14, trueHeading: 90 });
  const gapLines = synth({ id: 'gap' });
  const i = gapLines.findIndex((l) => l.startsWith('STEP,'));
  gapLines.splice(i + 5, 3);
  const gap = analyzeTest({ lines: gapLines, trueDistanceM: 50, trueHeading: 90 }); // 보폭 2.9 → 범위 밖이지만 헤딩은 나옴
  assert.equal(gap.gapOutliers, 1);
  assert.ok(gap.notes.some((n) => n.includes('합산에서 뺍니다')));
  const c = combineTests([good, gap]);
  assert.equal(c.excluded, 1);
  assert.equal(c.steplenN, 1);
  assert.equal(c.headoffN, 1);
  assert.ok(c.notes[0].includes('gap'));
  const only = combineTests([gap]);
  assert.equal(only.headoff, null);
  assert.deepEqual(recommendCommands(only), []);
});

test('aborted TESTLOG END closes the collector', () => {
  const col = createTestCollector();
  col.feed('TESTLOG,BEGIN,a1,5');
  col.feed('STEP,6,0,1,0');
  const ev = col.feed('TESTLOG,END,a1,9,ABORTED');
  assert.equal(ev.event, 'end');
  assert.equal(ev.aborted, true);
  assert.equal(col.active, null);
  assert.equal(col.feed('TESTLOG,END,a1,9,OTHER'), null);
});

test('simulator refuses calibration mid-mission like the firmware', async () => {
  const { createSimulator } = await import('./fakeSim.js');
  const lines = [];
  const sim = createSimulator((l) => lines.push(l));
  sim.start();
  try {
  sim.command('START');
  for (const cmd of ['STEPLEN 0.8', 'HEADOFF 5', 'CAL RESET', 'TEST BEGIN x']) sim.command(cmd);
  assert.deepEqual(lines.filter((l) => l.startsWith('ERR,BUSY')), [
    'ERR,BUSY,STEPLEN,RECORDING', 'ERR,BUSY,HEADOFF,RECORDING', 'ERR,BUSY,CAL,RECORDING', 'ERR,BUSY,TEST,RECORDING']);
  sim.command('SIM STEP 0 2');
  sim.command('RETURN');
  sim.command('STEPLEN 0.8');
  assert.equal(lines.at(-1), 'ERR,BUSY,STEPLEN,RETURNING');
  sim.command('SIM STEP 180 2'); // 출발점 도착 → ARRIVED
  assert.ok(lines.some((l) => l.startsWith('PHASE,ARRIVED')));
  sim.command('HEADOFF 5'); // ARRIVED에서도 보정값은 거절 (CANCEL로 기록이 이어질 수 있음)
  assert.equal(lines.at(-1), 'ERR,BUSY,HEADOFF,ARRIVED');
  lines.length = 0;
  sim.command('TEST BEGIN t2'); // TEST BEGIN은 새 경로라 ARRIVED에서 허용
  assert.ok(lines.includes('TRACK,ON'));
  assert.ok(lines.some((l) => l.startsWith('TESTLOG,BEGIN,t2,')));
  sim.command('STEPLEN 0.65'); // 테스트 중에도 거절
  assert.equal(lines.at(-1), 'ERR,BUSY,STEPLEN,TEST');
  sim.command('RETURN'); // 테스트 경로로 복귀 안 함
  assert.equal(lines.at(-1), 'ERR,BUSY,RETURN,TEST - TEST END 먼저');
  sim.command('TEST BEGIN t2b'); // 테스트 재시작 → 이전 테스트 중단 표시
  assert.ok(lines.some((l) => /^TESTLOG,END,t2,\d+,ABORTED$/.test(l)));
  sim.command('TEST END');
  assert.equal(lines.at(-1), 'PHASE,IDLE');
  sim.command('HEADOFF 3');
  assert.equal(lines.at(-1), 'CAL,headoff=3.0');
  sim.command('TEST BEGIN t3');
  sim.command('START'); // 테스트 중 START → 중단 표시
  assert.ok(lines.some((l) => /^TESTLOG,END,t3,\d+,ABORTED$/.test(l)));
  sim.command('TEST END');
  assert.equal(lines.at(-1), 'ERR,TEST BEGIN 먼저');
  sim.command('TEST BEGIN t4'); // 이제 테스트가 아닌 기록 중
  assert.equal(lines.at(-1), 'ERR,BUSY,TEST,RECORDING');
  } finally {
    sim.stop();
  }
});

test('same-timestamp STEP batches (median gap 0) are not gap outliers', () => {
  const lines = ['TESTLOG,BEGIN,b1,0'];
  for (let i = 1; i <= 10; i++) lines.push(`STEP,${i <= 5 ? 50 : 350},0,${(i * 0.7).toFixed(2)},90`);
  lines.push('TESTSUM,b1,steps=10,x=0,y=7.00,head=90.0,dist=7.00,steplen=0.700,headoff=0.0,snap=0');
  const r = analyzeTest({ lines, trueDistanceM: 7, trueHeading: 90 });
  assert.equal(r.gapOutliers, 0);
  assert.equal(combineTests([r]).excluded, 0);
  assert.deepEqual(recommendCommands(combineTests([r])), ['STEPLEN 0.700', 'HEADOFF 0.0']);
});

test('analyzeLogRun & summarizeLogRuns compute STEPLEN from accumulated live test logs', () => {
  // 1) 일반 테스트 로그(TESTSUM 없음): CAL + STEP 20개, 실제 14m -> 권장 보폭 0.700, 적용 0.840 대비 오차 +20%
  const normalEntries = [
    { t: 0, line: 'CAL,steplen=0.840,headoff=0.0' },
    ...Array.from({ length: 20 }, (_, i) => ({ t: (i + 1) * 600, line: `STEP,${(i + 1) * 600},0,${((i + 1) * 0.84).toFixed(2)},90.0` })),
  ];
  const normalRun = { id: 'live-1', source: 'live', info: { kind: '직선', course: 'S14', distanceM: 14, purpose: '보정용' } };
  const r1 = analyzeLogRun(normalRun, normalEntries);
  assert.equal(r1.used, true);
  assert.ok(Math.abs(r1.result.steplenNew - 0.7) < 0.005);
  assert.ok(Math.abs(r1.result.distErrPct - 20) < 0.5);
  assert.equal(r1.result.headoffNew, null);

  // 2) TESTSUM이 있는 보정 테스트 로그: 실제 7m, 10걸음 -> 권장 보폭 0.700
  const sumEntries = synth({ n: 10, applied: { steplen: 0.77, headoff: 0 }, id: 's1' }).map((line, i) => ({ t: i * 100, line }));
  const sumRun = { id: 'live-2', source: 'live', info: { kind: '직선', course: 'S7', distanceM: 7, purpose: null } };
  const r2 = analyzeLogRun(sumRun, sumEntries);
  assert.equal(r2.used, true);
  assert.ok(Math.abs(r2.result.steplenNew - 0.7) < 0.005);

  // 3) 제외 대상: SIM, 검증용, 거리 미입력
  const simRec = { run: { id: 'sim-1', source: 'sim', info: { kind: '직선', distanceM: 14 } }, entries: normalEntries };
  const valRec = { run: { id: 'val-1', source: 'live', info: { kind: '직선', distanceM: 14, purpose: '검증용' } }, entries: normalEntries };
  const noDistRec = { run: { id: 'nd-1', source: 'live', info: { kind: '직선', distanceM: null } }, entries: normalEntries };

  const summary = summarizeLogRuns([
    { run: normalRun, entries: normalEntries },
    { run: sumRun, entries: sumEntries },
    simRec,
    valRec,
    noDistRec,
  ]);
  assert.equal(summary.total, 5);
  assert.equal(summary.used.length, 2);
  assert.equal(summary.excluded.length, 3);
  assert.deepEqual(summary.commands, ['STEPLEN 0.700']);
  assert.ok(Math.abs(summary.meanDistErrPct - 15) < 0.5);
});

test('느린 걸음을 줄여 센 시험도 원래 보폭을 권한다 (TESTSUM이 있을 때와 없을 때, 옛 펌웨어)', () => {
  const walk = (slow) => {  // 적용 보폭 0.70, 실제로는 기본 0.60 m. 1초마다 걸으면 벨트도 사람도 0.7배
    const lines = [];
    let y = 0;
    for (let i = 0; i < 20; i++) { y += 0.7 * (i ? slow : 1); lines.push(`STEP,${1000 + i * 1000},0.00,${y.toFixed(2)},0.0`); }
    return { lines, dist: y, trueDistanceM: 0.6 * (1 + 19 * slow) };
  };
  for (const slow of [0.7, 1]) {
    const { lines, dist, trueDistanceM } = walk(slow);
    const sum = `TESTSUM,s,steps=20,x=0.00,y=${dist.toFixed(2)},head=0.0,dist=${dist.toFixed(2)},steplen=0.700,headoff=0.0,snap=0`;
    const withSum = analyzeTest({ lines: [...lines, sum], trueDistanceM, trueHeading: 0 });
    assert.ok(Math.abs(withSum.steplenNew - 0.6) < 0.001, `${withSum.steplenNew}`);
    const log = analyzeLogRun({ id: 'l', source: 'live', info: { kind: '직선', distanceM: trueDistanceM } }, ['CAL,steplen=0.700,headoff=0.0', ...lines].map((line) => ({ line })));
    assert.ok(log.used && Math.abs(log.result.steplenNew - 0.6) < 0.005, `${log.result.steplenNew}`);
    assert.ok(Math.abs(log.result.measuredDist - dist) < 0.05);
  }
});

test('느린 걸음 시험은 보폭에 섞지 않고 SLOWSTEP을 정한다', () => {
  const sum = (id, dist, extra) => analyzeTest({ lines: [`TESTSUM,${id},steps=20,x=0.00,y=${dist},head=0.0,dist=${dist},steplen=0.700,headoff=0.0,snap=0,${extra}`], trueDistanceM: id === 'n' ? 12 : 11 });
  const n = sum('n', 14, 'slow=1.00,cut=0.00');      // 보통 걸음: 실제 0.60 m
  const s = sum('s', 11.2, 'slow=1.00,cut=4.00');    // 1초 걸음: 벨트는 4걸음 몫을 줄였지만 실제로는 0.55 m씩 걸었다
  const c = combineTests([n, s]);
  assert.ok(Math.abs(c.steplen - 0.6) < 1e-9 && c.steplenN === 1 && c.slowN === 1);
  assert.ok(Math.abs(0.6 * (20 - c.slow * 4) - 11) < 1e-9); // 새 값으로 다시 세면 줄자 거리와 같다
  assert.deepEqual(recommendCommands(c), ['STEPLEN 0.600', `SLOWSTEP ${c.slow.toFixed(2)}`]);
  assert.equal(combineTests([s]).slow, null);        // 보통 걸음 시험이 없으면 정하지 않는다
  assert.equal(combineTests([n]).slow, null);
  assert.deepEqual(parseCal('CAL,slow=0.42'), { slow: 0.42 });
});
