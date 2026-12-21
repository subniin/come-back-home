import { describeNow, DIR_GO } from './copy.js';

/** 복귀 안내가 유효한지: 새 보고가 있고, 복귀 단계이고, GUIDE 방향이 0~7일 때만 */
export function guideDir(snap) {
  const g = snap.guide;
  const ok = snap.phase === 'RETURNING' && !snap.phaseStale && !snap.stale && !snap.noHap && !snap.disconnected;
  return ok && g && g.dir >= 0 && g.dir <= 7 ? g.dir : null;
}

/**
 * 큰 제목. 복귀 중에는 1.2초마다 켜졌다 꺼지는 신호 때문에 제목이 깜빡이지 않도록
 * 쉬는 구간에도 GUIDE 방향 문장을 유지하고, 부제는 신호 리듬만 짧게 말한다.
 */
export function headline(snap) {
  const now = describeNow(snap);
  const dir = guideDir(snap);
  if (dir == null || now.title !== '복귀 안내 중') return now;
  return { title: `${DIR_GO[dir]} 가세요`, sub: '1.2초마다 짧게 울려요' };
}
