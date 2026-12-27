/** 시뮬레이터 화면의 순수 함수: 결과 파일의 값을 화면 글로 바꾸고, 재생 시각의 상태를 찾는다. */
import { DIR_GO } from './copy.js';

export const SCENES = [
  { n: 1, name: '기본 복귀', about: '눈으로 보고 방 B까지 들어갔다가, 진동만 따라 입구로 돌아옵니다.' },
  { n: 2, name: '막다른 방', about: '방 A에 들렀다 나온 길까지 기록됩니다. 기존 안내는 지나온 길을 그대로 되짚어 방 A에도 다시 들어가게 하고, 개선 안내는 제자리로 돌아온 그 구간을 건너뜁니다.' },
  { n: 3, name: '보폭 변화', about: '돌아올 때 걸음이 10% 짧아지고, 벨트가 걸음을 더 자주 놓칩니다.' },
  { n: 4, name: '통신 끊김', about: '센싱 폰과 벨트가 끊긴 동안 벨트는 걸음도 회전도 모릅니다. 기존 안내는 마지막 방향만 계속 울립니다.' },
  { n: 5, name: '막힌 길', about: '돌아오는 길이 막힙니다. 지금 벨트에는 돌아가는 길 안내가 없어 실패로 셉니다.' },
];

const REASON = { stuck: '10초 동안 나아가지 못했어요', timeout: '정한 시간이 지났어요', blocked: '벨트가 복귀 경로 없음을 알렸어요' };

/** frames: [t,x,y,h,ex,ey]. t 이하의 마지막 칸 번호 */
export function frameIndex(frames, t) {
  let lo = 0, hi = frames.length - 1;
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1;
    if (frames[m][0] <= t) lo = m; else hi = m - 1;
  }
  return lo;
}

/** 두 칸 사이를 이어 부드럽게 움직인다. 방향은 가까운 쪽으로 돈다. 벨트 위치는 걸음마다 바뀌므로 잇지 않는다 */
export function poseAt(frames, t) {
  const i = frameIndex(frames, t);
  const a = frames[i], b = frames[Math.min(i + 1, frames.length - 1)];
  const u = b[0] > a[0] ? Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0]))) : 0;
  const turn = ((b[3] - a[3] + 540) % 360) - 180;
  return { i, u, x: a[1] + (b[1] - a[1]) * u, y: a[2] + (b[2] - a[2]) * u, h: (a[3] + turn * u + 360) % 360, ex: a[4], ey: a[5] };
}

export const eventTime = (run, name) => (run.events.find((e) => e[1] === name) || [Infinity])[0];

/** 끝난 시각: 벨트 도착, 경로 없음, 미도착 중 하나 */
export function endTime(run) {
  return Math.min(eventTime(run, '벨트가 도착을 알림'), eventTime(run, '복귀 경로 없음'), eventTime(run, '미도착으로 끝냄'));
}

/** 끊긴 동안인지 */
export function cutAt(run, t) {
  return t >= eventTime(run, '통신 끊김') && t < Math.min(eventTime(run, '통신 다시 연결'), endTime(run));
}

export function caption(run, t, snap) {
  if (t >= endTime(run)) {
    const d = `진짜 위치는 출발점에서 ${run.distM.toFixed(2)} m`;
    if (run.outcome === 'success') return { title: '성공: 도착했어요', sub: `벨트가 도착을 알렸고, ${d}예요.` };
    if (run.outcome === 'falseArrival') return { title: '실패: 잘못된 도착', sub: `벨트는 도착이라고 했지만, ${d}예요.` };
    return { title: run.reason === 'blocked' ? '실패: 막힌 길' : '실패: 미도착', sub: `${REASON[run.reason] || ''}. ${d}예요.` };
  }
  const back = eventTime(run, '복귀 시작');
  if (t < back) {
    return t >= eventTime(run, '활동 중') ? { title: '방 B에서 활동 중', sub: '제자리에 서 있어요.' } : { title: '들어가며 경로 기록 중', sub: '눈으로 보고 걷고, 벨트는 걸음과 방향을 기록해요.' };
  }
  const g = snap && snap.guide;
  const title = g && g.dir >= 0 && g.dir <= 7 ? `진동: ${DIR_GO[g.dir]}` : '복귀 시작';
  if (cutAt(run, t)) return { title, sub: run.guide === 'new' ? '통신이 끊겼어요. 곧은 길에서는 직전 걸음 속도로 위치를 이어 세요.' : '통신이 끊겼어요. 벨트가 마지막 방향을 계속 울려요.' };
  return { title, sub: assistNote(run, t) || '시야가 막힌 채 진동과 손끝만으로 움직여요.' };
}

const ASSIST = {
  CORNER: '모퉁이 벽에 닿았다고 보고 다음 길을 안내해요.',
  PROBE: '앞이 막혔다고 짐작해 옆으로 옮기며 길을 찾아요.',
  FOUND: '막힌 곳을 비켜 원래 길을 다시 찾았어요.',
};
/** 개선 안내가 방금(4초 안) 무엇을 짐작했는지. 벨트가 낸 ASSIST 줄 그대로 */
export function assistNote(run, t) {
  const l = run.lines.findLast(([at, s]) => at <= t && at > t - 4000 && s.startsWith('ASSIST,'));
  return l ? ASSIST[l[1].split(',')[1]] || '' : '';
}

export const pct = (n, of) => `${Math.round((n / of) * 100)}%`;
/** 실패율(%). within: 'success'(1.5 m 이내 도착) 또는 'within3m'(3 m 이내 도착). 도착 알림이 없으면 모두 실패 */
export const failRate = (s, within) => ((s.n - s[within]) / s.n) * 100;

export const clock = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

/** 장면 4처럼 조건이 여럿이면 성공이 가장 적은 것을 먼저 보인다(좋은 결과를 고르지 않게) */
export function firstVariant(variants, scene) {
  return variants.filter((v) => v.scene === scene).reduce((a, b) => (b.after.success < a.after.success ? b : a));
}

/** guide: 화면에서 고른 안내('new' 개선, 'old' 기존). 그 안내의 보정 후 500회로 적는다 */
export function scoreNote(v, guide = 'new') {
  const a = guide === 'old' ? v.oldAfter : v.after;
  const arrived = a.success + a.falseArrival;
  const out = [`${guide === 'old' ? '기존' : '개선'} 안내·보정 후: 3 m 이내 도착 ${a.within3m}회.`];
  if (arrived) out.push(`벨트가 도착을 알린 ${arrived}회만 보면 출발점까지 가운데 값 ${a.arrivedMedianM.toFixed(2)}\u00a0m.`);
  out.push(`미도착까지 넣은 ${a.n}회 전체는 멈춘 자리에서 가운데 값 ${a.medianM.toFixed(2)}\u00a0m, 나쁜 쪽 10% ${a.p90M.toFixed(2)}\u00a0m.`);
  if (v.gained || v.lost) out.push(`같은 사람끼리 보면 안내를 바꿔 새로 성공 ${v.gained}회, 오히려 실패 ${v.lost}회.`);
  if (v.scene === 4 && a.noEvent) out.push(`끊기기 전에 멈춘 ${a.noEvent}회도 들어 있어요.`);
  if (v.scene === 5) out.push(`막힌 곳에서 BLOCK을 보낸 ${a.blocked}회, 그 전에 멈춘 ${a.noEvent}회. 모두 실패로 셌어요.`);
  return out.join(' ');
}

/** 보여 주는 시험을 고른 규칙. 장면 4와 5는 표(전체)와 다른 묶음에서 고르므로 그 차이를 적는다 */
export function pickNote(v, run) {
  const a = v.after, seat = run.pick === 'median' ? '가운데' : '나쁜 쪽 10% 자리';
  if (run.guide === 'old') {
    const o = v.oldAfter;
    return `보여 주는 시험은 개선 안내에서 자동으로 뽑은 ${run.run + 1}번째 시험을 같은 사람, 같은 난수로 두고 기존 안내로 다시 걸은 것입니다. 기존 안내 안에서 순위로 뽑은 것이 아닙니다. 이 시험은 ${run.distM.toFixed(2)}\u00a0m, 기존 안내·보정 후 ${o.n}회 전체는 가운데 값 ${o.medianM.toFixed(2)}\u00a0m, 나쁜 쪽 10% ${o.p90M.toFixed(2)}\u00a0m입니다.`;
  }
  const no = `자동으로 뽑은 ${run.run + 1}번째 시험입니다.`;
  if (v.scene < 4) return `보여 주는 시험은 개선 안내·보정 후 ${a.n}회를 멈춘 자리에서 출발점까지 거리로 줄 세워 ${seat}에서 ${no}`;
  const all = run.pick === 'median' ? a.medianM : a.p90M;
  return `보여 주는 시험은 ${v.scene === 4 ? '끊김이' : 'BLOCK이'} 실제로 일어난 ${a.n - a.noEvent}회만 줄 세워 ${seat}에서 ${no} 결과의 거리는 ${a.n}회 전체로 셌기 때문에 이 시험의 ${run.distM.toFixed(2)}\u00a0m와 전체의 ${all.toFixed(2)}\u00a0m는 다를 수 있습니다.`;
}

/** stoppedAt 배열의 차례. simulator/sim.h 의 stoppedAt 과 같다 */
export const STOPPED = ['모퉁이를 지나침', '모퉁이 전에 꺾음', '방에서 문을 못 찾음', '입구 3 m 안', '그 밖'];

export const COMPARE = [
  ['walls', '벽과 더듬기', '벽은 바른 길에 붙잡아 주기도 하고, 벨트가 벽 너머를 가리키면 사람을 멈추게도 합니다. 실물 평지 시험과 견줄 수 있는 것은 벽 없음뿐입니다.'],
  ['sensitivity', '어떤 오차가 가장 해로운가', '오차를 모두 없앤 뒤 하나씩만 넣었습니다. 오차 없음은 돌아올 때 보폭도 벨트가 세는 만큼 짧아진다고 본 것입니다. 벽 없이, 보정 전 설정의 기존 안내입니다. 오차 없음과 늘 같은 만큼 틀림은 500회가 모두 같은 걸음이라 성공이 0회 아니면 500회입니다. 그 거리도 복도 길이나 도는 속도를 조금만 바꾸면 약 0.1~2.8 m로 달라지므로, 다른 줄에서 빼는 기준으로 쓰지 마세요.'],
  ['recognition', '진동을 맞게 느끼는 비율', '장면 1에서 진동 방향 인지율만 바꿨습니다. 실제 인지율은 사람을 재야 압니다.'],
  ['length', '들어간 길이', '같은 모양의 건물에서 복도 길이만 바꿨습니다.'],
  ['snap', '모퉁이 맞춤', '꺾은 자리를 기록된 모퉁이로 보고 위치를 고치는 기존 안내의 기능을 켜고 껐습니다. 개선 안내는 이 기능을 쓰지 않습니다.'],
];
