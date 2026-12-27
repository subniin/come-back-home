/** 걷기 테스트 오차 분석·보정 계산(순수 함수). 수식 설명은 docs/protocol.md의 보정 절과 firmware/README.md를 본다. */
import { parseStep } from './lineProtocol.js';

export const STEPLEN_MIN = 0.3;
export const STEPLEN_MAX = 1.2;
export const MIN_HEADING_STEPS = 5;
/** 벨트가 걸음 수의 이 비율 넘게 줄여 센(TESTSUM cut) 시험은 느린 걸음 시험으로 본다 */
export const SLOW_CUT = 0.05;
/** STEP 헤딩 원형 표준편차가 이보다 크면 직선으로 걷지 않은 것으로 보고 HEADOFF를 권장하지 않는다 */
export const MAX_HEADING_STD = 15;

const rad = (d) => (d * Math.PI) / 180;
export const wrap180 = (d) => ((((d + 180) % 360) + 360) % 360) - 180;

export function circMean(degs) {
  const s = degs.reduce((a, d) => a + Math.sin(rad(d)), 0);
  const c = degs.reduce((a, d) => a + Math.cos(rad(d)), 0);
  return ((Math.atan2(s, c) * 180) / Math.PI + 360) % 360;
}

export function circStd(degs) {
  const s = degs.reduce((a, d) => a + Math.sin(rad(d)), 0) / degs.length;
  const c = degs.reduce((a, d) => a + Math.cos(rad(d)), 0) / degs.length;
  const r = Math.min(1, Math.hypot(s, c));
  return r > 0 ? (Math.sqrt(-2 * Math.log(r)) * 180) / Math.PI : 180;
}

function median(v) {
  const s = [...v].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function pstdev(v) {
  const m = v.reduce((a, b) => a + b, 0) / v.length;
  return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length);
}

// ---- 줄 파서 ----
export function parseTestLog(line) {
  const p = String(line ?? '').trim().split(',');
  // 5번째 칸 ABORTED: 테스트 중 START 등으로 TESTSUM 없이 끝남
  const aborted = p.length === 5 && p[1] === 'END' && p[4] === 'ABORTED';
  if ((p.length !== 4 && !aborted) || p[0] !== 'TESTLOG' || (p[1] !== 'BEGIN' && p[1] !== 'END')) return null;
  return { kind: p[1], id: p[2], ms: Number(p[3]), aborted };
}

function parseKv(parts) {
  const out = {};
  for (const kv of parts) {
    const i = kv.indexOf('=');
    if (i < 0) continue;
    const v = Number(kv.slice(i + 1));
    if (Number.isFinite(v)) out[kv.slice(0, i)] = v;
  }
  return out;
}

export function parseTestSum(line) {
  const p = String(line ?? '').trim().split(',');
  if (p[0] !== 'TESTSUM' || p.length < 3) return null;
  return { id: p[1], ...parseKv(p.slice(2)) };
}

/** `CAL,steplen=..,headoff=..` 또는 한 값만 있는 줄. 없는 값은 빠진다. */
export function parseCal(line) {
  const p = String(line ?? '').trim().split(',');
  if (p[0] !== 'CAL' || p.length < 2) return null;
  const kv = parseKv(p.slice(1));
  return 'steplen' in kv || 'headoff' in kv || 'slow' in kv ? kv : null;
}

/**
 * 테스트 구간(TESTLOG BEGIN~END) 줄을 모은다. feed(line)은 시작·끝일 때만 이벤트를 돌려준다.
 * 끝 이벤트의 test = { id, lines }, lines에는 구간 안의 모든 줄(TESTSUM 포함)이 있다.
 */
export function createTestCollector() {
  let cur = null;
  return {
    get active() {
      return cur ? cur.id : null;
    },
    reset() {
      cur = null;
    },
    feed(line) {
      const log = parseTestLog(line);
      if (log && log.kind === 'BEGIN') {
        cur = { id: log.id, lines: [] };
        return { event: 'begin', id: log.id };
      }
      if (log && log.kind === 'END') {
        const test = cur && cur.id === log.id ? cur : null;
        cur = null;
        return test ? { event: 'end', test, aborted: log.aborted } : null;
      }
      if (cur) cur.lines.push(line);
      return null;
    },
  };
}

// ---- 한 테스트 분석 ----
/**
 * input: { lines, trueDistanceM, trueEndX?, trueEndY?, trueHeading?, pathShape? }
 * 값을 만들 수 없으면 해당 필드는 null이고 이유가 notes에 들어간다.
 */
export function analyzeTest(input) {
  const { lines = [], trueDistanceM = null, trueEndX = null, trueEndY = null, trueHeading = null, pathShape = 'straight' } = input;
  const r = {
    id: null, notes: [], applied: null,
    measuredDist: null, trueDistance: null, distErrPct: null, endErrM: null,
    steps: 0, headingMean: null, headingStd: null, headingOffsetErr: null,
    gapIntervals: 0, gapOutliers: 0,
    steplenNew: null, headoffNew: null, weight: 0, cut: 0, sumSteps: 0,
  };

  const steps = lines.map(parseStep).filter(Boolean);
  const sum = lines.map(parseTestSum).find(Boolean) || null;
  r.steps = steps.length;

  // 걸음 간격 이상치(중앙값의 0.5배 미만, 1.5배 초과)와 헤딩 흩어짐
  if (steps.length >= 3) {
    const dts = steps.slice(1).map((s, i) => s.t - steps[i].t);
    const med = median(dts);
    r.gapIntervals = dts.length;
    // 중앙값 0(시뮬레이터처럼 여러 걸음이 같은 시각)이면 간격으로 판단할 수 없다
    r.gapOutliers = med > 0 ? dts.filter((d) => d > 1.5 * med || d < 0.5 * med).length : 0;
    if (r.gapOutliers) r.notes.push(`걸음 간격 이상치 ${r.gapOutliers}개(걸음 누락·중복 의심): 이 테스트는 권장값 합산에서 뺍니다`);
  }
  if (steps.length) r.headingStd = circStd(steps.map((s) => s.heading));

  if (!sum) {
    r.notes.push('TESTSUM 없음: 테스트를 종료(TEST END)해야 분석할 수 있습니다');
    return r;
  }
  r.id = sum.id;
  r.applied = { steplen: sum.steplen ?? null, headoff: sum.headoff ?? null };
  r.measuredDist = sum.dist ?? null;
  r.cut = sum.cut ?? 0;
  r.sumSteps = sum.steps ?? 0;

  // 보폭
  const ok = (v) => Number.isFinite(v);
  if (!ok(trueDistanceM) || trueDistanceM <= 0) {
    r.notes.push('실제 걸은 거리 없음: 보폭 권장값을 계산하지 않습니다');
  } else if (!ok(sum.steps) || sum.steps <= 0) {
    r.notes.push('검출 걸음 수가 없거나 0: 보폭 권장값을 계산하지 않습니다');
  } else {
    r.trueDistance = trueDistanceM;
    if (ok(sum.dist) && sum.dist > 0) r.distErrPct = ((sum.dist - trueDistanceM) / trueDistanceM) * 100;
    // 실제 거리 ÷ 걸음 수. 벨트는 느린 걸음을 짧게 세므로(dist) 그만큼 뺀 걸음 수로 나눈다. 반 걸음 안의 차이는 반올림으로 본다
    const full = sum.steplen > 0 && sum.dist > 0 ? sum.dist / sum.steplen : sum.steps;
    const v = trueDistanceM / (sum.steps - full >= 0.5 ? full : sum.steps);
    if (v < STEPLEN_MIN || v > STEPLEN_MAX) {
      r.notes.push(`계산된 보폭 ${v.toFixed(3)} m가 펌웨어 허용 범위(${STEPLEN_MIN}~${STEPLEN_MAX}) 밖입니다: 입력을 확인하세요`);
    } else {
      r.steplenNew = v;
      r.weight = trueDistanceM;
    }
  }

  // 종점 오차
  const hasEnd = ok(trueEndX) && ok(trueEndY);
  if (hasEnd && ok(sum.x) && ok(sum.y)) r.endErrM = Math.hypot(sum.x - trueEndX, sum.y - trueEndY);

  // 헤딩
  if (steps.length) r.headingMean = circMean(steps.map((s) => s.heading));
  if (pathShape !== 'straight') {
    r.notes.push('직선 테스트가 아님: HEADOFF 권장값을 계산하지 않습니다');
  } else if (r.headingStd > MAX_HEADING_STD) {
    r.notes.push(`헤딩 표준편차 ${r.headingStd.toFixed(1)}°가 ${MAX_HEADING_STD}°를 넘음(직선이 아니거나 흔들림): HEADOFF 권장값을 계산하지 않습니다`);
  } else if (steps.length < MIN_HEADING_STEPS) {
    r.notes.push(`STEP 줄 ${steps.length}개(최소 ${MIN_HEADING_STEPS}개): HEADOFF 권장값을 계산하지 않습니다. TRACK ON인지 확인하세요`);
  } else {
    let th = null;
    if (hasEnd && Math.hypot(trueEndX, trueEndY) > 0) th = ((Math.atan2(trueEndX, trueEndY) * 180) / Math.PI + 360) % 360;
    else if (ok(trueHeading)) th = trueHeading;
    if (th == null) {
      r.notes.push('실제 진행 방향 없음(종점 x/y 또는 방향 입력 필요): HEADOFF 권장값을 계산하지 않습니다');
    } else {
      // STEP 헤딩에는 적용된 오프셋이 이미 들어 있다 → 누적 오프셋으로 환산
      r.headingOffsetErr = wrap180(th - r.headingMean);
      r.headoffNew = wrap180((sum.headoff ?? 0) + r.headingOffsetErr);
    }
  }
  return r;
}

// ---- 여러 테스트 합산 ----
/**
 * 거리 가중 평균 보폭, 원형 평균 헤딩 오프셋. 보통 걸음 시험이 있으면 느린 걸음 시험은 보폭에 넣지 않고,
 * 벨트가 느린 걸음을 얼마나 줄여야 거리가 맞는지(slow, SLOWSTEP)에 쓴다. 표본이 없으면 값은 null이고 이유를 준다.
 */
export function combineTests(results) {
  // 걸음 간격 이상치가 있는 테스트는 검출이 틀렸을 수 있어 통째로 뺀다
  const bad = results.filter((r) => r.gapOutliers > 0);
  const good = results.filter((r) => !(r.gapOutliers > 0));
  const isSlow = (r) => r.cut > SLOW_CUT * r.sumSteps;
  const len = good.filter((r) => r.steplenNew != null);
  const normal = len.filter((r) => !isSlow(r));
  const sl = normal.length ? normal : len;
  const slow = normal.length ? len.filter(isSlow) : [];
  const ho = good.filter((r) => r.headoffNew != null);
  const out = { steplen: null, steplenStd: null, steplenN: sl.length, slow: null, slowN: slow.length, headoff: null, headoffStd: null, headoffN: ho.length, excluded: bad.length, notes: [] };
  if (bad.length) out.notes.push(`걸음 간격 이상치가 있는 테스트 ${bad.length}개 제외(${bad.map((r) => r.id ?? '?').join(', ')})`);
  if (sl.length) {
    out.steplen = sl.reduce((a, r) => a + r.steplenNew * r.weight, 0) / sl.reduce((a, r) => a + r.weight, 0);
    out.steplenStd = sl.length > 1 ? pstdev(sl.map((r) => r.steplenNew)) : 0;
    const add = (k) => slow.reduce((a, r) => a + r[k], 0);
    if (slow.length) out.slow = Math.max(0, Math.min(1.5, (add('sumSteps') - add('weight') / out.steplen) / add('cut')));
  } else out.notes.push('보폭을 계산할 수 있는 테스트가 없습니다');
  if (ho.length) {
    const v = ho.map((r) => r.headoffNew);
    out.headoff = wrap180(circMean(v));
    out.headoffStd = ho.length > 1 ? circStd(v) : 0;
  } else out.notes.push('헤딩 오프셋을 계산할 수 있는 직선 테스트가 없습니다');
  return out;
}

/** 권장 명령 문자열 목록. 계산 못 한 값은 빠진다. */
export function recommendCommands(combined) {
  const cmds = [];
  if (combined.steplen != null) cmds.push(`STEPLEN ${combined.steplen.toFixed(3)}`);
  if (combined.slow != null) cmds.push(`SLOWSTEP ${combined.slow.toFixed(2)}`);
  if (combined.headoff != null) cmds.push(`HEADOFF ${combined.headoff.toFixed(1)}`);
  return cmds;
}

// ---- 저장된 테스트 로그(IndexedDB / JSONL) 자동 보정 분석 ----
function checkGapOutliers(steps) {
  if (steps.length < 3) return { gapIntervals: 0, gapOutliers: 0 };
  const dts = steps.slice(1).map((s, i) => s.t - steps[i].t);
  const med = median(dts);
  return {
    gapIntervals: dts.length,
    gapOutliers: med > 0 ? dts.filter((d) => d > 1.5 * med || d < 0.5 * med).length : 0,
  };
}

/** STEP 좌표로 센 기본 보폭 걸음 수. 첫 걸음은 1로 보고, 좌표 반올림(1 cm)과 모퉁이 맞춤(SNAP)으로 길어진 걸음도 1로 본다 */
function fullStepsFromXY(steps, steplen) {
  return steps.slice(1).reduce((n, s, i) => {
    const k = Math.hypot(s.x - steps[i].x, s.y - steps[i].y) / steplen;
    return n + (k > 0.98 ? 1 : k);
  }, 1);
}

/**
 * 테스트 로그 한 건({ run, entries })을 보정 분석 결과로 바꾼다.
 * TESTSUM이 있으면 기존 analyzeTest를 그대로 쓰고, 없으면 STEP·CAL·info.distanceM으로 보폭을 계산한다.
 * 헤딩 오프셋(HEADOFF)은 센싱 앱 세션마다 달라지고 로그 info에 실제 진행 방향이 없어 자동 계산하지 않는다.
 */
export function analyzeLogRun(run, entries = []) {
  const info = run?.info || {};
  const label = run?.id || '?';
  const lines = entries.filter((e) => e && e.line != null).map((e) => e.line);
  const base = { id: label, source: run?.source ?? null, kind: info.kind ?? null, course: info.course ?? null, purpose: info.purpose ?? null, used: false, reason: null, result: null };

  if (run?.source !== 'live') return { ...base, reason: '실제(LIVE) 기록이 아님(SIM 제외)' };
  if (info.purpose === '검증용') return { ...base, reason: '검증용 기록(보정 합산 제외)' };
  const trueDistanceM = Number(info.distanceM);
  if (!Number.isFinite(trueDistanceM) || trueDistanceM <= 0) return { ...base, reason: '줄자로 잰 거리(distanceM) 미입력' };

  const hasSum = lines.some((l) => parseTestSum(l) != null);
  const pathShape = info.kind === '직선' ? 'straight' : 'other';
  let result;
  if (hasSum) {
    result = analyzeTest({ lines, trueDistanceM, pathShape });
  } else {
    const steps = lines.map(parseStep).filter(Boolean);
    const calLine = lines.map(parseCal).find((c) => c && 'steplen' in c && 'headoff' in c) || null;
    const { gapIntervals, gapOutliers } = checkGapOutliers(steps);
    result = {
      id: label, notes: [], applied: calLine ? { steplen: calLine.steplen, headoff: calLine.headoff } : null,
      measuredDist: null, trueDistance: trueDistanceM, distErrPct: null, endErrM: null,
      steps: steps.length, headingMean: null, headingStd: null, headingOffsetErr: null,
      gapIntervals, gapOutliers, steplenNew: null, headoffNew: null, weight: 0,
    };
    if (gapOutliers) result.notes.push(`걸음 간격 이상치 ${gapOutliers}개(걸음 누락·중복 의심): 합산에서 제외`);
    if (steps.length) {
      result.headingMean = circMean(steps.map((s) => s.heading));
      result.headingStd = circStd(steps.map((s) => s.heading));
    }
    if (steps.length === 0) {
      result.notes.push('STEP 줄 없음: 보폭을 계산할 수 없습니다');
    } else {
      let full = steps.length;
      if (calLine && Number.isFinite(calLine.steplen) && calLine.steplen > 0) {
        full = fullStepsFromXY(steps, calLine.steplen);
        result.measuredDist = full * calLine.steplen;
        result.distErrPct = ((result.measuredDist - trueDistanceM) / trueDistanceM) * 100;
      }
      const v = trueDistanceM / full;
      if (v < STEPLEN_MIN || v > STEPLEN_MAX) {
        result.notes.push(`계산된 보폭 ${v.toFixed(3)} m가 허용 범위(${STEPLEN_MIN}~${STEPLEN_MAX}) 밖입니다`);
      } else {
        result.steplenNew = v;
        result.weight = trueDistanceM;
      }
    }
  }

  if (result.gapOutliers > 0) return { ...base, result, reason: `걸음 간격 이상치 ${result.gapOutliers}개` };
  if (result.steplenNew == null) return { ...base, result, reason: result.notes[0] || '보폭 계산 불가' };
  return { ...base, result, used: true };
}

/** 저장된 여러 테스트 로그를 한꺼번에 분석해 합산 권장값과 포함/제외 내역을 돌려준다. */
export function summarizeLogRuns(records = []) {
  const used = [];
  const excluded = [];
  for (const rec of records) {
    const item = analyzeLogRun(rec.run, rec.entries);
    if (item.used) used.push(item);
    else excluded.push(item);
  }
  const combined = combineTests(used.map((u) => u.result));
  const commands = recommendCommands(combined);
  const errs = used.map((u) => u.result.distErrPct).filter((v) => Number.isFinite(v));
  const meanDistErrPct = errs.length ? errs.reduce((a, b) => a + b, 0) / errs.length : null;
  return { total: records.length, used, excluded, combined, commands, meanDistErrPct };
}
