#include "haptic.h"
#include "config.h"

namespace chh {

const char* signalName(Signal s) {
  switch (s) {
    case Signal::NONE:      return "NONE";
    case Signal::DIRECTION: return "DIRECTION";
    case Signal::CONFIRM:   return "CONFIRM";
    case Signal::BLOCKED:   return "BLOCKED";
    case Signal::MODE_AUTO: return "MODE_AUTO";
    case Signal::ARRIVED:   return "ARRIVED";
    case Signal::STOP:      return "STOP";
    case Signal::NO_ROUTE:  return "NO_ROUTE";
  }
  return "?";
}

static inline uint8_t bit(int i) { return (uint8_t)(1u << (i & 7)); }

HapticPattern makePattern(Signal s, uint8_t dir, bool gradient) {
  HapticPattern p;
  const uint8_t ALL = 0xFF;
  switch (s) {
    case Signal::DIRECTION:
      if (gradient) {
        uint8_t side = bit(dir + 7) | bit(dir + 1);  // bit()가 &7 해서 0↔7 순환
        p.add(bit(dir) | side, cfg::DIR_PULSE_MS, side);
      } else {
        p.add(bit(dir), cfg::DIR_PULSE_MS);
      }
      p.add(0, cfg::DIR_PERIOD_MS - cfg::DIR_PULSE_MS);
      p.repeat = true;
      break;
    case Signal::CONFIRM:
      p.add(bit(0), 80);
      p.add(0, 150);
      break;
    case Signal::BLOCKED:
      for (int k = 0; k < 2; k++) { p.add(bit(2) | bit(6), 150); p.add(0, 150); }
      p.add(0, 400);
      break;
    case Signal::MODE_AUTO:
      for (int k = 0; k < 2; k++) { p.add(bit(0) | bit(4), 400); p.add(0, 200); }
      p.add(0, 400);
      break;
    case Signal::ARRIVED:
      for (int r = 0; r < 2; r++)
        for (int i = 0; i < 8; i++) p.add(bit(i), 90);
      p.add(0, 300);
      break;
    case Signal::STOP:
      for (int k = 0; k < 3; k++) { p.add(ALL, 100); p.add(0, 100); }
      p.add(0, 900);
      p.repeat = true;
      break;
    case Signal::NO_ROUTE:
      p.add(ALL, 800);
      p.add(0, 2200);
      p.repeat = true;
      break;
    case Signal::NONE:
      break;
  }
  return p;
}

void HapticBelt::begin(MotorWriteFn fn, DutyWriteFn dfn) {
  write_ = fn;
  dwrite_ = dfn;
  gradient_ = cfg::GRAD_DEFAULT_ON;
  weakDuty_ = cfg::GRAD_WEAK_DUTY;
  out_ = 0xFF;  // 강제로 전부 OFF 쓰기
  for (int i = 0; i < 8; i++) duty_[i] = 0xFF;
  apply(0, 0, 0);
}

void HapticBelt::setGradient(bool on) {
  gradient_ = on;
  if (bgSig_ == Signal::DIRECTION && bg_.active) {
    bg_.p = makePattern(Signal::DIRECTION, bgDir_, gradient_);  // 단계 수가 같아 리듬(i, t0)은 유지
  }
}

void HapticBelt::setBackground(Signal s, uint8_t dir) {
  dir &= 7;
  if (s == bgSig_ && (s != Signal::DIRECTION || dir == bgDir_) && (bg_.active || s == Signal::NONE))
    return;  // 같은 신호 → 리듬 유지
  bgSig_ = s;
  bgDir_ = dir;
  if (s == Signal::NONE) {
    bg_.active = false;
  } else {
    bg_.p = makePattern(s, dir, gradient_);
    bg_.active = true;
    bg_.started = false;  // 방향 바뀌면 즉시 새 방향으로 진동
  }
}

void HapticBelt::playOnce(Signal s, uint8_t dir) {
  if (s == Signal::NONE) return;
  fg_.p = makePattern(s, dir, gradient_);
  fg_.p.repeat = false;
  fg_.active = true;
  fg_.started = false;
  bg_.started = false;
}

void HapticBelt::allOff() {
  fg_.active = false;
  bg_.active = false;
  bgSig_ = Signal::NONE;
  apply(0, 0, 0);
}

bool HapticBelt::step(Player& pl, uint32_t now) {
  if (!pl.started) { pl.started = true; pl.i = 0; pl.t0 = now; }
  if (pl.p.n == 0) return false;
  if (now - pl.t0 > 10000) pl.t0 = now;  // 오래 멈춰 있었으면 따라잡지 않고 리셋
  while (now - pl.t0 >= pl.p.ms[pl.i]) {
    pl.t0 += pl.p.ms[pl.i];
    if (++pl.i >= pl.p.n) {
      if (!pl.p.repeat) return false;
      pl.i = 0;
    }
  }
  apply(pl.p.mask[pl.i], pl.p.weak[pl.i], now);
  return true;
}

void HapticBelt::tick(uint32_t now) {
  if (fg_.active) {
    if (step(fg_, now)) return;
    fg_.active = false;
    bg_.started = false;
  }
  if (bg_.active) {
    if (!step(bg_, now)) { bg_.active = false; apply(0, 0, now); }
  } else {
    apply(0, 0, now);
  }
}

void HapticBelt::apply(uint8_t mask, uint8_t weak, uint32_t now) {
  uint8_t outMask = 0;
  for (int i = 0; i < cfg::MOTOR_COUNT; i++) {
    uint8_t want = !(mask & bit(i)) ? 0 : (weak & bit(i)) ? weakDuty_ : 255;
    rep_[i] = want;
    if (want) outMask |= bit(i);
    if (!dwrite_) {  // 듀티 출력이 없으면 켜짐/꺼짐만 쓴다 (기존 동작)
      bool was = out_ & bit(i);
      if (write_ && was != (want > 0)) write_((uint8_t)i, want > 0);
      continue;
    }
    uint8_t eff = want;
    if (want > 0 && want < 255 && cfg::GRAD_KICK_MS) {  // 약한 모터는 꺼진 상태에서 켤 때 잠깐 세게
      if (duty_[i] == 0) kickUntil_[i] = now + cfg::GRAD_KICK_MS;
      if ((int32_t)(kickUntil_[i] - now) > 0 && cfg::GRAD_KICK_DUTY > want) eff = cfg::GRAD_KICK_DUTY;
    }
    if (eff != duty_[i]) { dwrite_((uint8_t)i, eff); duty_[i] = eff; }
  }
  out_ = outMask;
}

}  // namespace chh
