// 전체 상태 관리 (하드웨어 독립 → PC에서도 시뮬레이션 가능)
//
//  담당 범위: PDR 경로 기록 + 백트래킹 복귀 안내 (지나온 길을 역순으로 되짚기)
//  [단계]  IDLE → RECORDING(진입, 경로 기록) → RETURNING(복귀 안내) → ARRIVED / NO_ROUTE
//
//  입력: 걸음(onStep)·헤딩(onHeading)·버튼(onButtonShort)·텍스트 명령(onCommand)
//  출력: HapticBelt를 통한 진동 (방향 1개 모터 / 상황 신호)
#pragma once
#include <stdint.h>
#include "config.h"
#include "haptic.h"
#include "path_graph.h"
#include "pdr_selftest.h"  // LogFn
#include "return_assist.h"
#include "return_guide.h"

namespace chh {

enum class EnvMode : uint8_t { INDOOR, OUTDOOR };
enum class Phase   : uint8_t { IDLE, RECORDING, RETURNING, ARRIVED, NO_ROUTE };

const char* phaseName(Phase p);

class Controller {
 public:
  void begin(MotorWriteFn motor, LogFn log, DutyWriteFn duty = nullptr);
  void tick(uint32_t now);

  // ---- 센서 입력 ----
  void onStep(float headingDeg, uint32_t now);          // 걸음 1회 + 그때 헤딩
  void onHeading(float headingDeg, uint32_t now);       // 순간 헤딩 갱신 (IMU마다). 복귀 중이면 안내 즉시 재계산

  // ---- 버튼 / 명령 ----
  void onCommand(const char* line, uint32_t now);       // 시리얼/BLE 텍스트 명령
  void onButtonShort(uint32_t now);                     // IDLE이면 START, 기록중이면 RETURN, 복귀중이면 취소
  void onButtonLong(uint32_t now);                      // 실내/실외 전환 (현재 안내 방식은 둘 다 PDR 되짚기)

  // ---- 보정값 (런타임 보폭 / 헤딩 오프셋). NVS 저장은 main.cpp가 saver 콜백으로 처리 ----
  //   saver는 저장 성공 여부를 돌려준다. setCal은 부팅 때 NVS 값을 받으며, 범위 밖·NaN이면 기본값으로 바꾸고 false
  using CalSaveFn = bool (*)(float stepLenM, float headOffDeg, float slowGain);
  bool  setCal(float stepLenM, float headOffDeg, float slowGain = cfg::STEP_SLOW_GAIN);
  void  setCalSaver(CalSaveFn f) { calSave_ = f; }
  float stepLen() const { return stepLen_; }
  float slowGain() const { return slowGain_; }
  float headOff() const { return headOff_; }

  // ---- 상태 조회 ----
  Phase    phase() const { return phase_; }
  EnvMode  envMode() const { return env_; }
  bool     assistOn() const { return assistOn_; }
  int      snapCount() const { return snapCount_; }
  uint32_t missions() const { return missions_; }        // START/TEST BEGIN마다 1 증가 (main.cpp가 걸음 헤딩 평균을 비우는 신호)
  bool     testOn() const { return testOn_; }
  uint8_t  guideDir() const { return guideDir_; }       // 255 = 안내 없음
  float    x() const { return x_; }
  float    y() const { return y_; }
  float    heading() const { return heading_; }
  const PathGraph&   graph() const { return graph_; }
  const ReturnGuide& guide() const { return guide_; }
  const ReturnAssist& assist() const { return assist_; }
  const HapticBelt&  belt() const { return belt_; }

 private:
  void startMission(uint32_t now);
  void startReturn(uint32_t now);
  void cancelReturn();
  void updateGuidance(uint32_t now);
  void handleBlocked(const char* why);
  void setGuideDir(uint8_t d);
  void finish(Phase p);
  void dump();
  void status();
  void reportHaptic(uint32_t now);
  void logf(const char* fmt, ...);
  void testBegin(const char* id, uint32_t now);
  void testEnd(uint32_t now);
  void calChanged();
  void reportHeading(uint32_t now);
  bool calBusy(const char* cmd, bool testBegin);
  void assistEvent(ReturnAssist::Event e, uint32_t now);
  bool silent(uint32_t now) const { return now - lastImuMs_ >= cfg::COAST_AFTER_MS; }  // 센서가 끊김. 이어 세는 중인지와 무관하다
  int  cadence(float headingDeg, uint32_t now);  // 이 걸음을 몇 걸음으로 셀지: 0(두 번 셈), 1, 2(하나 놓침)
  void coast(uint32_t now);
  float remainingM() const { return assistOn_ ? assist_.remainingM(x_, y_) : guide_.remainingM(x_, y_); }

  HapticBelt   belt_;
  PathGraph    graph_;
  PathRecorder rec_;
  ReturnGuide  guide_;
  ReturnAssist assist_;
  LogFn        log_ = nullptr;

  Phase   phase_ = Phase::IDLE;
  EnvMode env_   = EnvMode::INDOOR;

  float x_ = 0, y_ = 0, heading_ = 0;
  uint8_t guideDir_ = 255;
  uint32_t lastGuideMs_ = 0;
  uint8_t lastHapMask_ = 0;
  uint8_t lastDuty_[8] = {0};  // 마지막으로 HAPD로 보고한 듀티
  uint32_t lastHapMs_ = 0;
  bool hapReported_ = false;
  bool track_ = false;
  bool motorTest_ = false;
  bool snapOn_ = true;      // 모퉁이 자동 맞춤(누적 오차 보정) 켜기/끄기 — SNAP ON/OFF
  bool assistOn_ = cfg::ASSIST_DEFAULT_ON;  // 개선 복귀 안내 — ASSIST ON/OFF (복귀 중에는 바꿀 수 없음)
  uint32_t lastImuMs_ = 0, stepGapMs_ = 0, coastMs_ = 0;  // 추측 항법
  bool coasting_ = false;
  uint8_t steady_ = 0;                    // 걸음을 버린 뒤 이어서 센 걸음 수. 적으면 다시 버리지 않는다
  float lastStepHead_ = 0;
  float stepLen_ = cfg::STEP_LENGTH_M;  // 런타임 보폭 (STEPLEN)
  float headOff_ = 0;                   // 헤딩 오프셋(도) (HEADOFF) - 센서 입력 지점에서 한 번만 더함
  float slowGain_ = cfg::STEP_SLOW_GAIN;  // 느린 걸음 보폭 축소를 적용하는 정도 (SLOWSTEP)
  CalSaveFn calSave_ = nullptr;
  bool     headReported_ = false;  // HEAD 보고 (reportHeading)
  uint32_t lastHeadMs_ = 0;
  float    lastHeadDeg_ = 0;
  uint32_t missions_ = 0;
  bool  testOn_ = false;                // TEST BEGIN ~ END 사이
  char  testId_[32] = {0};
  int   steps_ = 0;                     // 미션 시작 후 걸음 수
  float distM_ = 0;                     // 걸음 누적 이동거리 (걸음마다 당시 보폭 합)
  uint32_t lastStepMs_ = 0;             // 직전 걸음 시각 (느린 걸음 보폭 축소, 추측 항법)
  float    lastStepScale_ = 1.0f;       // 직전 걸음 축소 비율, slowGain_ 적용 전 (1걸음 누락 시 1.0으로 튀는 것 방지)
  float    slowCut_ = 0;                // 걸음마다 (1 - 축소 비율)의 합. TESTSUM의 cut
  int  snapCount_ = 0;  // DIR 시험 중: 복귀 안내가 진동을 덮어쓰지 않도록 잠시 멈춤 (OFF로 해제)
};

}  // namespace chh
