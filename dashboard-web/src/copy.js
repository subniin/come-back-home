/** 관객용 안내 문구. 전문 용어(HAP, IDLE, 마스크)는 여기서 쉬운 말로 바꾼다. */
export const DIR_GO = ['앞으로', '오른쪽 앞으로', '오른쪽으로', '오른쪽 뒤로', '뒤로', '왼쪽 뒤로', '왼쪽으로', '왼쪽 앞으로'];
export const DIR_NAME = ['앞', '오른쪽 앞', '오른쪽', '오른쪽 뒤', '뒤', '왼쪽 뒤', '왼쪽', '왼쪽 앞'];
export const PHASE_LABEL = { IDLE: '대기', RECORDING: '기록', RETURNING: '복귀', ARRIVED: '도착', NO_ROUTE: '경로 없음' };

export function freshness(snap) {
  if (snap.lastHap && snap.ageMs != null) {
    return snap.stale ? `${(snap.ageMs / 1000).toFixed(1)}초 전 (오래됨)` : `${Math.round(snap.ageMs)} ms 전`;
  }
  return snap.noHap ? '보고 형식 미지원' : '없음';
}

/** 지금 무슨 진동인지. 항상 title 한 줄 + sub 한 줄. 전체 켜짐도 같은 길이를 넘지 않는다. */
export function describeNow(snap) {
  if (snap.mode === 'live' && !snap.connected) {
    return {
      title: '연결 안 됨',
      sub: snap.hadConnected ? '화면 연결만 끊겼어요. 벨트 상태는 알 수 없어요' : '벨트 연결이나 시뮬레이션을 누르세요',
    };
  }
  if (snap.noHap) return { title: '모터 보고 없음', sub: '구 펌웨어라 켜짐을 표시하지 않아요' };
  if (snap.hapdMissing) return { title: '세기 보고가 끊겼어요', sub: '약한 진동을 구분할 수 없어 켜짐을 표시하지 않아요' };
  if (snap.stale) return { title: '보고가 멈췄어요', sub: `마지막 보고 ${freshness(snap)}` };

  // 세기 차등 모드에서는 강한 모터만 센다. 양옆의 약한 모터가 "모터 3개 진동"으로 읽히지 않게 한다.
  const on = snap.motors.filter((m) => m.on);
  const strong = on.filter((m) => m.grade !== 'weak');
  const lit = (strong.length ? strong : on).map((m) => m.id);
  const sides = strong.length ? on.length - strong.length : 0;
  const n = lit.length;
  const phase = snap.phase;
  if (n === 8) {
    return { title: '전체 진동', sub: phase === 'NO_ROUTE' ? '경로 없음 신호 · 모터 8개 모두' : '모터 8개 모두' };
  }
  if (n === 2 && lit[0] === 2 && lit[1] === 6) return { title: '앞이 막혔어요', sub: '차단 신호 · 양옆 모터(2번·6번)' };
  if (n === 1) {
    const k = lit[0];
    if (phase === 'ARRIVED') return { title: '도착했어요', sub: `도착 신호 · 모터 ${k}번 차례` };
    if (k === 0 && phase !== 'RETURNING') return { title: '명령을 받았어요', sub: '확인 신호 · 정면 모터' };
    return { title: `${DIR_GO[k]} 가세요`, sub: `방향 안내 · 모터 ${k}번${sides ? ' · 양옆 약하게' : ''}` };
  }
  if (n > 1) return { title: `모터 ${n}개 진동`, sub: `${lit.join('·')}번` };

  switch (phase) {
    case 'RECORDING': return { title: '경로 기록 중', sub: `걸음 ${snap.steps.length}개 기록` };
    case 'RETURNING': {
      const g = snap.guide;
      return { title: '복귀 안내 중', sub: g && g.dir >= 0 && g.dir <= 7 ? `다음 방향 ${DIR_NAME[g.dir]} · 신호 사이 쉬는 구간` : '신호 사이 쉬는 구간' };
    }
    case 'ARRIVED': return { title: '도착했어요', sub: '진동 없음' };
    case 'NO_ROUTE': return { title: '갈 수 있는 길이 없어요', sub: '그 자리에서 기다리며 구조 요청' };
    default: return { title: '대기 중', sub: '진동 없음' };
  }
}
