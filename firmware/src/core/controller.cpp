#include "controller.h"
#include <ctype.h>
#include <math.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "geo.h"
#include "pdr_selftest.h"

namespace chh {

const char* phaseName(Phase p) {
  switch (p) {
    case Phase::IDLE:      return "IDLE";
    case Phase::RECORDING: return "RECORDING";
    case Phase::RETURNING: return "RETURNING";
    case Phase::ARRIVED:   return "ARRIVED";
    case Phase::NO_ROUTE:  return "NO_ROUTE";
  }
  return "?";
}

void Controller::logf(const char* fmt, ...) {
  if (!log_) return;
  char buf[160];
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(buf, sizeof(buf), fmt, ap);
  va_end(ap);
  log_(buf);
}

void Controller::begin(MotorWriteFn motor, LogFn log, DutyWriteFn duty) {
  log_ = log;
  belt_.begin(motor, duty);
  lastHapMask_ = 0;
  lastHapMs_ = 0;
  hapReported_ = false;
  logf("COMEBACK HOME ready. 'HELP' 입력 시 명령어 목록");
}

void Controller::reportHaptic(uint32_t now) {
  static constexpr uint32_t HAP_HEARTBEAT_MS = 1000;
  uint8_t mask = belt_.outputMask();
  bool hapDue = !hapReported_ || mask != lastHapMask_ || (now - lastHapMs_) >= HAP_HEARTBEAT_MS;
  if (hapDue) {
    lastHapMask_ = mask;
    lastHapMs_ = now;
    hapReported_ = true;
    logf("HAP,%lu,%02X", (unsigned long)now, (unsigned)mask);
  }
  // 세기 보고(HAPD)는 차등 모드에서만. HAP가 나갈 때는 같은 t_ms로 뒤따르고, 듀티만 바뀌어도 나간다.
  if (!belt_.gradient()) return;
  bool changed = false;
  for (int i = 0; i < 8; i++) if (belt_.duty(i) != lastDuty_[i]) changed = true;
  if (hapDue || changed) {
    char hex[17];
    for (int i = 0; i < 8; i++) {
      lastDuty_[i] = belt_.duty(i);
      snprintf(hex + i * 2, 3, "%02X", (unsigned)lastDuty_[i]);
    }
    logf("HAPD,%lu,%s", (unsigned long)now, hex);
  }
}

// =============================== 루프 ===============================
void Controller::tick(uint32_t now) {
  if (assistOn_ && phase_ == Phase::RETURNING) coast(now);
  if (phase_ == Phase::RETURNING && now - lastGuideMs_ >= cfg::GUIDE_UPDATE_MS) updateGuidance(now);
  belt_.tick(now);
  reportHaptic(now);
}

// =============================== 센서 ===============================
// 순간 헤딩(IMU마다): 안내용 heading_ 갱신 → 복귀 중이면 곧바로 안내 재계산 + HEAD 보고(대시보드 화살표)
void Controller::onHeading(float h, uint32_t now) {
  heading_ = wrap360(h + headOff_);
  lastImuMs_ = now;
  if (coasting_) { coasting_ = false; logf("COAST,END,%.2f,%.2f", x_, y_); }
  if (phase_ == Phase::RETURNING) updateGuidance(now);  // 100ms 타이머를 기다리지 않음. 섹터 히스테리시스는 그대로
  reportHeading(now);
}

// HEAD,<deg>: TRACK ON일 때, 최대 10Hz(HEAD_MIN_MS)이고 2° 이상 바뀌었거나 1초가 지났을 때만
void Controller::reportHeading(uint32_t now) {
  if (!track_) return;
  uint32_t dt = now - lastHeadMs_;
  if (headReported_ && (dt < cfg::HEAD_MIN_MS ||
                        (fabsf(wrap180(heading_ - lastHeadDeg_)) < cfg::HEAD_DEADBAND_DEG && dt < cfg::HEAD_HEARTBEAT_MS)))
    return;
  headReported_ = true;
  lastHeadMs_ = now;
  lastHeadDeg_ = heading_;
  logf("HEAD,%.1f", heading_);
}

// 걸음: h는 걸음 헤딩 평균(기록용). 위치·STEP·경로 기록에만 쓰고, 안내용 heading_은 바꾸지 않는다
void Controller::onStep(float h, uint32_t now) {
  if (phase_ == Phase::IDLE) return;
  float sh = wrap360(h + headOff_);
  const int count = cadence(sh, now);
  if (!count) return;
  float scale = 1.0f;
  if (lastStepMs_ > 0 && now > lastStepMs_) {
    uint32_t dt = (now - lastStepMs_) / count;
    if (dt > cfg::STEP_REF_DT_MS && dt <= cfg::STEP_HEADING_GAP_MS) {
      float s = (float)cfg::STEP_REF_DT_MS / (float)dt;
      scale = s < cfg::STEP_SLOW_MIN_SCALE ? cfg::STEP_SLOW_MIN_SCALE : s;
    } else if (dt > cfg::STEP_HEADING_GAP_MS && dt <= cfg::STEP_HOLD_SCALE_MS) {
      scale = lastStepScale_;  // 느린 걸음 1회 누락 시 최대 보폭(1.0)으로 튀지 않게 직전 비율 유지
    }
  }
  const uint32_t gap = (now - lastStepMs_) / count;
  if (lastStepMs_ && gap <= cfg::STEP_HEADING_GAP_MS) stepGapMs_ = stepGapMs_ ? (stepGapMs_ * 3 + gap) / 4 : gap;
  lastStepHead_ = sh;
  lastStepMs_ = now;
  lastStepScale_ = scale;
  slowCut_ += 1 - scale;
  const bool assist = assistOn_ && phase_ == Phase::RETURNING;
  float stepM = count * stepLen_ * (1 - slowGain_ * (1 - scale));
  float px = x_, py = y_;
  x_ += stepM * sinf(sh * DEG2RAD);
  y_ += stepM * cosf(sh * DEG2RAD);
  steps_++;
  distM_ += stepM;
  // 복귀 중에도 기록 유지: 실제로 걸은 길이므로 그래프에 추가해도 안전 (취소 후 재진입 대비)
  if (phase_ == Phase::RECORDING || phase_ == Phase::RETURNING) {
    rec_.onStep(px, py, x_, y_, sh);
    if (rec_.full()) logf("WARN,graph full - 노드/간선 한도 초과");
  }
  if (assist) assistEvent(assist_.onStep(stepM, heading_, x_, y_), now);
  if (track_) logf("STEP,%lu,%.2f,%.2f,%.1f", (unsigned long)now, x_, y_, sh);
  if (phase_ == Phase::RETURNING) {
    // 누적 오차 보정: 실제로 꺾은 지점이 기록된 모퉁이 근처면 위치를 그 모퉁이 기준으로 맞춤
    float dx = 0, dy = 0;
    int node = -1;
    if (!assist && guide_.cornerSnap(px, py, sh, dx, dy, node) && snapOn_) {
      x_ += dx;
      y_ += dy;
      snapCount_++;
      logf("SNAP,node=%d,shift=(%.2f,%.2f),%.2fm", node, dx, dy, sqrtf(dx * dx + dy * dy));
    }
    updateGuidance(now);
  }
}

// 걸음 박자로 센서의 걸음 실수를 고른다(개선 안내를 켰을 때만. 보정 시험은 센 그대로 둔다).
// 한 번 버리면 CADENCE_STEADY걸음 동안은 버리지 않는다. 박자가 정말 빨라진 것이면 그동안 새 박자를 따라간다
int Controller::cadence(float h, uint32_t now) {
  if (!assistOn_ || testOn_ || !stepGapMs_ || !lastStepMs_) return 1;
  if (coastMs_ > lastStepMs_ + stepGapMs_) return 1;  // 끊긴 동안 이미 이어 셌다
  const float beats = (float)(now - lastStepMs_) / stepGapMs_;
  if (beats < cfg::CADENCE_DOUBLE && steady_ >= cfg::CADENCE_STEADY) { steady_ = 0; return 0; }
  if (steady_ < 255) steady_++;
  if (beats >= cfg::CADENCE_MISS_MIN && beats <= cfg::CADENCE_MISS_MAX && fabsf(wrap180(h - lastStepHead_)) <= cfg::CADENCE_TURN_DEG) return 2;
  return 1;
}

// =============================== 미션 ===============================
void Controller::startMission(uint32_t now) {
  // 테스트 중 START(스위치·버튼 포함): 대시보드 수집기가 BEGIN 상태로 남지 않게 중단 표시를 붙여 끝낸다
  if (testOn_) logf("TESTLOG,END,%s,%lu,ABORTED", testId_, (unsigned long)now);
  missions_++;
  motorTest_ = false;
  belt_.allOff();
  guideDir_ = 255;
  x_ = 0; y_ = 0;
  steps_ = 0; distM_ = 0; lastStepMs_ = 0; steady_ = 0; stepGapMs_ = 0; coastMs_ = 0; lastStepScale_ = 1.0f; slowCut_ = 0; testOn_ = false;
  rec_.begin(&graph_, x_, y_, heading_);  // 0번 노드 = 출발점(탈출구)
  phase_ = Phase::RECORDING;
  belt_.playOnce(Signal::CONFIRM);
  logf("PHASE,RECORDING");
}

void Controller::startReturn(uint32_t now) {
  if (phase_ != Phase::RECORDING) { logf("ERR,RECORDING 상태에서만 복귀 시작 가능"); return; }
  // 테스트는 RECORDING 안에서만 열려 있게 한다. 테스트 경로로는 복귀하지 않는다
  if (testOn_) { logf("ERR,BUSY,RETURN,TEST - TEST END 먼저"); return; }
  rec_.commitNode(x_, y_, true);  // 현재 위치를 마지막 노드로 확정
  phase_ = Phase::RETURNING;
  snapCount_ = 0;
  ReturnGuide::Status st = guide_.begin(&graph_, rec_, heading_);  // 지나온 노드 순서를 역순으로
  assist_.begin(graph_, guide_.route(), guide_.routeLen(), now);
  coasting_ = false;
  logf("PHASE,RETURNING,retrace=%d nodes,dist=%.1fm", guide_.routeLen(), guide_.remainingM(x_, y_));
  if (st == ReturnGuide::Status::NO_ROUTE) { finish(Phase::NO_ROUTE); return; }
  updateGuidance(now);
}

void Controller::cancelReturn() {
  if (phase_ != Phase::RETURNING && phase_ != Phase::NO_ROUTE && phase_ != Phase::ARRIVED) return;
  phase_ = rec_.recording() ? Phase::RECORDING : Phase::IDLE;
  belt_.setBackground(Signal::NONE);
  guideDir_ = 255;
  belt_.playOnce(Signal::CONFIRM);
  logf("PHASE,%s (복귀 취소)", phaseName(phase_));
}

void Controller::finish(Phase p) {
  phase_ = p;
  guideDir_ = 255;
  if (p == Phase::ARRIVED) {
    belt_.setBackground(Signal::NONE);
    belt_.playOnce(Signal::ARRIVED);
    logf("PHASE,ARRIVED,pos=(%.2f,%.2f)", x_, y_);
  } else if (p == Phase::NO_ROUTE) {
    belt_.setBackground(Signal::NO_ROUTE);
    logf("PHASE,NO_ROUTE - 복귀 가능한 경로 없음, 구조 요청 필요");
  }
}

void Controller::setGuideDir(uint8_t d) {
  if (motorTest_) return;  // 모터 시험 중에는 안내 진동을 내보내지 않음
  if (d != guideDir_) logf("GUIDE,dir=%u,wp=%d,remain=%.1fm", d, guide_.nextWaypoint(), remainingM());
  guideDir_ = d;
  belt_.setBackground(Signal::DIRECTION, d);
}

void Controller::updateGuidance(uint32_t now) {
  lastGuideMs_ = now;
  if (phase_ != Phase::RETURNING) return;
  if (assistOn_) {
    assistEvent(assist_.update(heading_, x_, y_, now, silent(now)), now);
    if (phase_ == Phase::RETURNING) setGuideDir(assist_.dir());
    return;
  }
  uint8_t dir = 0;
  ReturnGuide::Status st = guide_.update(x_, y_, heading_, dir);
  if (st == ReturnGuide::Status::ARRIVED)       finish(Phase::ARRIVED);
  else if (st == ReturnGuide::Status::NO_ROUTE) finish(Phase::NO_ROUTE);
  else                                          setGuideDir(dir);
}

void Controller::assistEvent(ReturnAssist::Event e, uint32_t now) {
  using E = ReturnAssist::Event;
  guide_.setRouteIndex(assist_.routeIndex());
  if (e == E::CORNER || e == E::PROBE || e == E::FOUND)
    logf("ASSIST,%s,wp=%d", e == E::CORNER ? "CORNER" : e == E::PROBE ? "PROBE" : "FOUND", guide_.nextWaypoint());
  if (e == E::ARRIVED && !silent(now)) finish(Phase::ARRIVED);  // 센서가 끊긴 동안 센 걸음만으로는 도착이라고 하지 않는다
  if (e == E::LOST) handleBlocked("search");
}

// 추측 항법: 걷던 중에 센서(폰)가 끊기면 사람은 마지막 진동을 따라 계속 걷는다고 보고, 직전 걸음 속도로 위치를 이어 센다.
// "앞"이 울리는 동안만 센다. STEP은 보고하지 않는다
void Controller::coast(uint32_t now) {
  if (!coasting_) {
    if (!lastImuMs_ || !silent(now) || !stepGapMs_ || lastImuMs_ - lastStepMs_ > cfg::STEP_HEADING_GAP_MS) return;
    coasting_ = true;
    coastMs_ = lastStepMs_ + stepGapMs_;
    logf("COAST,BEGIN,%.2f,%.2f", x_, y_);
  }
  // 출발점 바로 앞에서 멈춘다: 도착은 센서가 돌아온 뒤 실제 걸음이나 멈춤으로만 정한다
  while (now >= coastMs_ && remainingM() > 2 * stepLen_ && now - lastImuMs_ <= cfg::COAST_MAX_MS && phase_ == Phase::RETURNING) {
    if (guideDir_ != 0) return;  // 꺾을 자리: 제대로 돌았는지 알 수 없으므로 위치를 더 옮기지 않고 센서를 기다린다
    coastMs_ += stepGapMs_;
    const float m = stepLen_ * (1 - slowGain_ * (1 - lastStepScale_));  // 끊기기 직전 걸음과 같은 보폭
    x_ += m * sinf(heading_ * DEG2RAD);
    y_ += m * cosf(heading_ * DEG2RAD);
    assistEvent(assist_.onStep(m, heading_, x_, y_), now);
    updateGuidance(now);
  }
}

void Controller::handleBlocked(const char* why) {
  if (phase_ != Phase::RETURNING) return;
  int a = guide_.lastPassed(), b = guide_.nextWaypoint();
  if (guide_.onBlocked() == ReturnGuide::BlockResult::IGNORED) return;
  // 되짚을 길이 막힘 → 다른 길은 찾지 않고 경로 없음
  belt_.playOnce(Signal::BLOCKED);
  logf("BLOCK,%s,edge=%d-%d,retrace blocked", why, a, b);
  finish(Phase::NO_ROUTE);
}

// =============================== 버튼 ===============================
void Controller::onButtonShort(uint32_t now) {
  // 테스트 중 BOOT 짧게: 복귀를 시작하지 않고 테스트를 중단(ABORTED)한 뒤 IDLE
  if (testOn_) {
    logf("TESTLOG,END,%s,%lu,ABORTED", testId_, (unsigned long)now);
    testOn_ = false;
    phase_ = Phase::IDLE;
    belt_.playOnce(Signal::CONFIRM);
    logf("PHASE,IDLE");
    return;
  }
  switch (phase_) {
    case Phase::IDLE:      startMission(now); break;
    case Phase::RECORDING: startReturn(now); break;
    default:               cancelReturn(); break;
  }
}

// 길게 누르기: 실내 ↔ 실외 전환
//  ※ 실외 GPS 안내는 범위에서 제외했으므로, 지금은 모드 값만 바뀌고 안내 방식은 둘 다 PDR 되짚기
void Controller::onButtonLong(uint32_t) {
  env_ = (env_ == EnvMode::INDOOR) ? EnvMode::OUTDOOR : EnvMode::INDOOR;
  belt_.playOnce(Signal::CONFIRM);
  logf("ENV,%s", env_ == EnvMode::INDOOR ? "INDOOR" : "OUTDOOR");
}

// =============================== 명령어 ===============================
static bool eq(const char* a, const char* b) {
  if (!a || !b) return false;
  while (*a && *b) { if (toupper((unsigned char)*a) != toupper((unsigned char)*b)) return false; a++; b++; }
  return *a == *b;
}

// 0~255 정수만 받는다. 숫자가 아닌 값, 부호, 소수점, 뒤에 붙은 글자는 거절
static bool isDuty(const char* s) {
  if (!s || !isdigit((unsigned char)*s)) return false;
  char* end;
  long v = strtol(s, &end, 10);
  return *end == 0 && v <= 255;
}

void Controller::onCommand(const char* line, uint32_t now) {
  char buf[128];
  strncpy(buf, line, sizeof(buf) - 1);
  buf[sizeof(buf) - 1] = 0;
  char* tok[8];
  int n = 0;
  for (char* p = strtok(buf, " ,\t\r\n"); p && n < 8; p = strtok(nullptr, " ,\t\r\n")) tok[n++] = p;
  if (n == 0) return;
  const char* c = tok[0];
  auto num = [&](int i, double def) { return i < n ? strtod(tok[i], nullptr) : def; };

  if (eq(c, "HELP")) {
    logf("START | RETURN | CANCEL | MARK | BLOCK");
    logf("SIM STEP heading [n] | SIM HEAD h");
    logf("STATUS | DUMP | TRACK ON/OFF");
    logf("SELFTEST [1-%d] | SELFTEST NOISE deg   (PDR 백트래킹 알고리즘 자가 테스트)", pdrSelfTestCount());
    logf("DIR 0-7 | OFF   (모터 배선 시험: 지정한 방향 모터 진동 / 전체 끄기)");
    logf("SNAP ON/OFF   (복귀 중 모퉁이 자동 맞춤 = 누적 오차 보정)");
    logf("ASSIST ON/OFF   (개선 복귀 안내: 막힘 추론, 구간 따라가기. 기본 꺼짐)");
    logf("GRAD ON/OFF | GRAD WEAK 0-255   (방향 진동 세기 차등: 목표 강하게, 양옆 약하게)");
    logf("TEST BEGIN <id> | TEST END   (테스트 로그: 기록 초기화 + TESTLOG/TESTSUM)");
    logf("STEPLEN <m> | HEADOFF <deg> | SLOWSTEP <0~1.5> | CAL | CAL RESET   (보폭/헤딩 보정, 재부팅 후 유지)");
  }
  // ---- 미션 ----
  else if (eq(c, "START"))  startMission(now);
  else if (eq(c, "RETURN")) startReturn(now);
  else if (eq(c, "CANCEL")) cancelReturn();
  else if (eq(c, "MARK")) {
    if (phase_ == Phase::RECORDING && rec_.recording()) logf("MARK,node=%d", rec_.commitNode(x_, y_, true));
  }
  else if (eq(c, "BLOCK")) handleBlocked("manual");
  // ---- 모터 배선 시험 (대시보드 앱 개발자 메뉴에서도 사용) ----
  else if (eq(c, "DIR") && n >= 2) {
    int d = (int)num(1, -1);
    if (d < 0 || d > 7) { logf("ERR,DIR 0~7"); return; }
    motorTest_ = true;
    belt_.setBackground(Signal::DIRECTION, (uint8_t)d);
    logf("MOTOR,DIR,%d", d);
  }
  else if (eq(c, "OFF")) {
    motorTest_ = false;
    belt_.allOff();
    guideDir_ = 255;  // 복귀 중이었다면 다음 갱신 때 안내 진동이 다시 나옴
    logf("MOTOR,OFF");
  }
  // ---- 책상 위 시뮬레이션 (센서 없이 알고리즘 확인용) ----
  else if (eq(c, "SIM") && n >= 2) {
    const char* s = tok[1];
    // 헤딩을 안 주면 지금 헤딩. heading_에는 오프셋이 이미 들어 있으니 빼고 넘긴다(onStep이 다시 더함)
    // 실제 IMU처럼 순간 헤딩을 먼저 넣고 걸음 (n걸음이면 매 걸음 같은 헤딩)
    if (eq(s, "STEP")) {
      int k = (int)num(3, 1);
      float h = (float)num(2, wrap360(heading_ - headOff_));
      for (int i = 0; i < k; i++) { onHeading(h, now); onStep(h, now); }
    }
    else if (eq(s, "HEAD")) onHeading((float)num(2, 0), now);
  }
  // ---- PDR 백트래킹 자가 테스트 (센서/모터 불필요, 현재 미션에 영향 없음) ----
  else if (eq(c, "SELFTEST")) {
    if (n >= 3 && eq(tok[1], "NOISE")) {
      pdrSelfTestSetNoise((float)num(2, 4));
      logf("SELFTEST,noise=+-%.1f deg", pdrSelfTestNoise());
    } else {
      runPdrSelfTest(log_, n >= 2 ? (int)num(1, 0) : 0);
    }
  }
  // ---- 방향 진동 세기 차등 (기본 꺼짐) ----
  else if (eq(c, "GRAD")) {
    if (n >= 2 && eq(tok[1], "ON")) belt_.setGradient(true);
    else if (n >= 2 && eq(tok[1], "OFF")) belt_.setGradient(false);
    else if (n >= 3 && eq(tok[1], "WEAK") && isDuty(tok[2])) belt_.setWeakDuty((uint8_t)strtol(tok[2], nullptr, 10));
    else if (n != 1) { logf("ERR,GRAD ON|OFF|WEAK 0-255"); return; }
    hapReported_ = false;  // 모드가 바뀌었으니 HAP/HAPD를 새 t_ms로 다시 보고 (옛 HAPD가 자동 무효)
    logf("GRAD,%s,weak=%u", belt_.gradient() ? "ON" : "OFF", (unsigned)belt_.weakDuty());
  }
  // ---- 테스트 로그 / 보정 ----
  else if (eq(c, "TEST") && n >= 2 && eq(tok[1], "BEGIN")) {
    if (n < 3) logf("ERR,TEST BEGIN <id>");
    else if (!calBusy("TEST", true)) testBegin(tok[2], now);
  }
  else if (eq(c, "TEST") && n >= 2 && eq(tok[1], "END")) testEnd(now);
  else if (eq(c, "STEPLEN") && n >= 2) {
    if (calBusy("STEPLEN", false)) return;
    char* e;
    double v = strtod(tok[1], &e);
    if (*e || !(v >= 0.3 && v <= 1.2)) { logf("ERR,STEPLEN 0.3~1.2"); return; }
    stepLen_ = (float)v;
    calChanged();
    logf("CAL,steplen=%.3f", stepLen_);
  }
  else if (eq(c, "HEADOFF") && n >= 2) {
    if (calBusy("HEADOFF", false)) return;
    char* e;
    double v = strtod(tok[1], &e);
    if (*e || !(v >= -180.0 && v <= 180.0)) { logf("ERR,HEADOFF -180~180"); return; }
    headOff_ = (float)v;
    calChanged();
    logf("CAL,headoff=%.1f", headOff_);
  }
  else if (eq(c, "SLOWSTEP") && n >= 2) {
    if (calBusy("SLOWSTEP", false)) return;
    char* e;
    double v = strtod(tok[1], &e);
    if (*e || !(v >= 0 && v <= 1.5)) { logf("ERR,SLOWSTEP 0~1.5"); return; }
    slowGain_ = (float)v;
    calChanged();
    logf("CAL,slow=%.2f", slowGain_);
  }
  else if (eq(c, "CAL")) {
    if (n >= 2 && eq(tok[1], "RESET")) {
      if (calBusy("CAL", false)) return;
      stepLen_ = cfg::STEP_LENGTH_M; headOff_ = 0; slowGain_ = cfg::STEP_SLOW_GAIN; calChanged();
    }
    logf("CAL,steplen=%.3f,headoff=%.1f,slow=%.2f", stepLen_, headOff_, slowGain_);
  }
  // ---- 로그 ----
  else if (eq(c, "SNAP") && n >= 2) { snapOn_ = eq(tok[1], "ON"); logf("SNAP,%s", snapOn_ ? "ON" : "OFF"); }
  else if (eq(c, "ASSIST") && n >= 2) {
    if (phase_ == Phase::RETURNING) { logf("ERR,BUSY,ASSIST,RETURNING"); return; }
    if (!eq(tok[1], "ON") && !eq(tok[1], "OFF")) { logf("ERR,ASSIST ON|OFF"); return; }
    assistOn_ = eq(tok[1], "ON");
    logf("ASSIST,%s", assistOn_ ? "ON" : "OFF");
  }
  else if (eq(c, "STATUS")) status();
  else if (eq(c, "DUMP"))   dump();
  else if (eq(c, "TRACK") && n >= 2) {
    track_ = eq(tok[1], "ON");
    headReported_ = false;  // 켜면 다음 헤딩을 바로 HEAD로 보고
    logf("TRACK,%s", track_ ? "ON" : "OFF");
  }
  else logf("ERR,unknown command: %s", c);
}

void Controller::calChanged() {
  if (calSave_ && !calSave_(stepLen_, headOff_, slowGain_)) logf("ERR,CAL save failed - 재부팅 후 이전 값");
}

// 기록한 경로·테스트 걸음이 한 가지 보폭·오프셋만 쓰도록 막는다. 응답: ERR,BUSY,<명령>,<단계 또는 TEST>
//  - 보정값 변경(STEPLEN/HEADOFF/SLOWSTEP/CAL RESET): IDLE에서만. 테스트 중, ARRIVED/NO_ROUTE(CANCEL로 기록이 이어질 수 있음)도 거절
//  - TEST BEGIN: IDLE/ARRIVED/NO_ROUTE와 테스트 중(재시작)에 허용. 복귀 중과 테스트가 아닌 기록 중은 거절
bool Controller::calBusy(const char* cmd, bool testBegin) {
  bool ok = testBegin ? (phase_ != Phase::RETURNING && !(phase_ == Phase::RECORDING && !testOn_))
                      : phase_ == Phase::IDLE;
  if (ok) return false;
  logf("ERR,BUSY,%s,%s", cmd, testOn_ ? "TEST" : phaseName(phase_));
  return true;
}

// 부팅 때 NVS 값을 넣는다. 범위 밖이거나 NaN이면 그 값만 기본값으로
bool Controller::setCal(float stepLenM, float headOffDeg, float slowGain) {
  bool okLen = stepLenM >= 0.3f && stepLenM <= 1.2f;
  bool okOff = headOffDeg >= -180.0f && headOffDeg <= 180.0f;
  stepLen_ = okLen ? stepLenM : cfg::STEP_LENGTH_M;
  bool okSlow = slowGain >= 0 && slowGain <= 1.5f;
  headOff_ = okOff ? headOffDeg : 0;
  slowGain_ = okSlow ? slowGain : cfg::STEP_SLOW_GAIN;
  return okLen && okOff && okSlow;
}

// 경로 기록을 START와 같이 초기화하고 테스트 시작 (테스트 중이면 이전 테스트를 중단 표시로 끝내고 다시 시작)
// 헤딩 분석에 STEP 줄이 필요하므로 TRACK도 켠다
void Controller::testBegin(const char* id, uint32_t now) {
  startMission(now);
  track_ = true;
  logf("TRACK,ON");
  strncpy(testId_, id, sizeof(testId_) - 1);
  testId_[sizeof(testId_) - 1] = 0;
  testOn_ = true;
  logf("TESTLOG,BEGIN,%s,%lu", testId_, (unsigned long)now);
}

void Controller::testEnd(uint32_t now) {
  if (!testOn_) { logf("ERR,TEST BEGIN 먼저"); return; }
  logf("TESTSUM,%s,steps=%d,x=%.2f,y=%.2f,head=%.1f,dist=%.2f,steplen=%.3f,headoff=%.1f,snap=%d,slow=%.2f,cut=%.2f", testId_, steps_, x_, y_,
       heading_, distM_, stepLen_, headOff_, snapOn_ ? 1 : 0, slowGain_, slowCut_);
  logf("TESTLOG,END,%s,%lu", testId_, (unsigned long)now);
  testOn_ = false;
  // 테스트 경로로 복귀하지 않게 IDLE로. 이제 보정값을 바꿀 수 있다
  phase_ = Phase::IDLE;
  guideDir_ = 255;
  belt_.setBackground(Signal::NONE);
  logf("PHASE,IDLE");
}

void Controller::status() {
  logf("STATUS,phase=%s,env=%s,pos=(%.2f,%.2f),heading=%.1f,nodes=%d,edges=%d,guide=%d,haptic=%s,grad=%s",
       phaseName(phase_), env_ == EnvMode::INDOOR ? "IN" : "OUT", x_, y_, heading_, graph_.nodeCount(), graph_.edgeCount(), guideDir_,
       signalName(belt_.background()), belt_.gradient() ? "ON" : "OFF");
}

// 실험 후 경로 시각화용 CSV (실제 경로와 비교)
void Controller::dump() {
  logf("POS,%.2f,%.2f", x_, y_);
  for (int i = 0; i < graph_.nodeCount(); i++) logf("NODE,%d,%.2f,%.2f", i, graph_.node(i).x, graph_.node(i).y);
  for (int i = 0; i < graph_.edgeCount(); i++) {
    const GEdge& e = graph_.edge(i);
    logf("EDGE,%d,%d,%.2f,%d", e.a, e.b, e.len, e.blocked);
  }
  if (phase_ == Phase::RETURNING)
    for (int i = 0; i < guide_.routeLen(); i++) logf("ROUTE,%d,%d%s", i, guide_.routeAt(i), i == guide_.routeIndex() ? ",next" : "");
}

}  // namespace chh
