/** 경고 배너 선택. 상태 경고가 우선이고, 일시적 오류는 TRANSIENT_MS 뒤 사라진다. */
export const TRANSIENT_MS = 6000;

export function createBanner() {
  let transient = '';
  let until = 0;
  return {
    flash(text, now) {
      transient = text || '';
      until = now + TRANSIENT_MS;
    },
    clear() {
      transient = '';
    },
    pick(statusWarning, now) {
      if (statusWarning) return statusWarning;
      return transient && now < until ? transient : '';
    },
  };
}
