/** 펌웨어 NUS 텍스트 줄 파서와 조각 줄 조립기. LineProtocol.java와 같은 규칙. */

const GUIDE_RE = /^GUIDE,dir=(\d+),wp=(-?\d+),remain=(-?\d+(?:\.\d+)?)m.*$/s;
const PHASE_RE = /^PHASE,([^\s,]+).*$/s;
const HAP_RE = /^HAP,(\d+),([0-9A-Fa-f]{2})$/;
const HAPD_RE = /^HAPD,(\d+),([0-9A-Fa-f]{16})$/;

export function parseStep(line) {
  if (line == null) return null;
  const p = String(line).trim().split(',');
  if (p.length !== 5 || p[0] !== 'STEP') return null;
  const t = Number(p[1]);
  const x = Number(p[2]);
  const y = Number(p[3]);
  const heading = Number(p[4]);
  if (![t, x, y, heading].every(Number.isFinite)) return null;
  return { t, x, y, heading };
}

/** `HEAD,<deg>`: 펌웨어 순간 헤딩(보정 포함). TRACK ON일 때 최대 10Hz, 2° 이상 변화 또는 1초마다 */
export function parseHead(line) {
  if (line == null) return null;
  const p = String(line).trim().split(',');
  if (p.length !== 2 || p[0] !== 'HEAD' || p[1] === '') return null;
  const heading = Number(p[1]);
  return Number.isFinite(heading) ? { heading } : null;
}

export function parseGuide(line) {
  if (line == null) return null;
  const m = GUIDE_RE.exec(String(line).trim());
  if (!m) return null;
  const dir = Number(m[1]);
  const wp = Number(m[2]);
  const remain = Number(m[3]);
  if (![dir, wp, remain].every(Number.isFinite)) return null;
  return { dir, wp, remain };
}

export function parsePhase(line) {
  if (line == null) return null;
  const s = String(line).trim();
  const m = PHASE_RE.exec(s);
  return m ? { name: m[1], raw: s } : null;
}

export function parseStatus(line) {
  if (line == null) return null;
  const s = String(line).trim();
  if (!s.startsWith('STATUS,')) return null;
  const phase = /(?:^|,)phase=([A-Z_]+)/.exec(s);
  if (!phase) return null;
  const guide = /(?:^|,)guide=(-?\d+)/.exec(s);
  const guideDir = guide ? Number(guide[1]) : null;
  return {
    phase: phase[1],
    raw: s,
    guideDir: Number.isFinite(guideDir) ? guideDir : null,
  };
}

export function parseHap(line) {
  if (line == null) return null;
  const s = String(line).trim();
  if (s.length > 17) return null;
  const m = HAP_RE.exec(s);
  if (!m) return null;
  const tMs = Number(m[1]);
  const mask = Number.parseInt(m[2], 16);
  if (!Number.isFinite(tMs) || !Number.isFinite(mask)) return null;
  return { tMs, mask, hex: m[2].toUpperCase() };
}

/** 세기 보고(차등 모드에서만 나옴). duties[i] = 모터 i가 낸 듀티(0~255). 시동 킥은 들어 있지 않다. */
export function parseHapd(line) {
  if (line == null) return null;
  const s = String(line).trim();
  if (s.length > 32) return null;
  const m = HAPD_RE.exec(s);
  if (!m) return null;
  const tMs = Number(m[1]);
  if (!Number.isFinite(tMs)) return null;
  const duties = [];
  for (let i = 0; i < 8; i++) duties.push(Number.parseInt(m[2].slice(i * 2, i * 2 + 2), 16));
  return { tMs, duties };
}

export function imuLine(accG, headDeg) {
  return `IMU ${accG.toFixed(3)} ${headDeg.toFixed(1)}`;
}

/** UTF-8 바이트 조각을 누적해 '\n'마다 완성된 줄을 돌려준다. '\r' 무시, 빈 줄 버림, 512바이트 초과 폐기. */
export class LineAssembler {
  static MAX = 512;

  constructor() {
    this.buf = [];
    this.skipping = false;
    this.decoder = new TextDecoder('utf-8');
  }

  reset() {
    this.buf = [];
    this.skipping = false;
  }

  feed(chunk) {
    const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
    const out = [];
    for (const b of bytes) {
      if (b === 0x0a) {
        if (!this.skipping && this.buf.length > 0) {
          out.push(this.decoder.decode(Uint8Array.from(this.buf)));
        }
        this.buf = [];
        this.skipping = false;
      } else if (b !== 0x0d && !this.skipping) {
        if (this.buf.length >= LineAssembler.MAX) {
          this.buf = [];
          this.skipping = true;
        } else {
          this.buf.push(b);
        }
      }
    }
    return out;
  }
}
