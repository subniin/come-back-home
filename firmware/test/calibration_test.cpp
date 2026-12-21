// 보정/테스트 로그 테스트: TEST BEGIN/END, STEPLEN, HEADOFF, CAL
//   빌드:  g++ -std=c++17 -I../src/core calibration_test.cpp ../src/core/*.cpp -o calibration && ./calibration
#include <math.h>
#include <stdio.h>
#include <string.h>
#include <string>
#include <vector>
#include "controller.h"

using namespace chh;

static std::vector<std::string> out;
static void logFn(const char* s) { out.push_back(s); }
static void motorWrite(uint8_t, bool) {}
static int fails = 0;
#define CHECK(cond, msg) do { if (cond) printf("  [PASS] %s\n", msg); else { printf("  [FAIL] %s (%d)\n", msg, __LINE__); fails++; } } while (0)

static bool has(const char* prefix) {
  for (auto& s : out) if (s.rfind(prefix, 0) == 0) return true;
  return false;
}
static std::string last(const char* prefix) {
  for (int i = (int)out.size() - 1; i >= 0; i--) if (out[i].rfind(prefix, 0) == 0) return out[i];
  return "";
}
static float savedLen = -1, savedOff = -1;
static bool saveOk = true;
static bool saver(float l, float o) { savedLen = l; savedOff = o; return saveOk; }

int main() {
  Controller c;
  c.begin(motorWrite, logFn);
  c.setCalSaver(saver);
  uint32_t t = 1000;

  printf("[TEST BEGIN/END]\n");
  c.onCommand("TEST END", t);
  CHECK(has("ERR,TEST BEGIN"), "BEGIN 없이 END → ERR");
  c.onCommand("TEST BEGIN", t);
  CHECK(has("ERR,TEST BEGIN <id>"), "id 없으면 ERR");
  c.onCommand("TEST BEGIN t01", t);
  CHECK(last("TESTLOG,BEGIN,t01,1000") != "" && c.phase() == Phase::RECORDING, "BEGIN → RECORDING + TESTLOG");
  for (int i = 0; i < 10; i++) c.onStep(0, t += 600);    // 북쪽 10걸음
  c.onCommand("TEST BEGIN t02", t);                      // RECORDING 중 재시작: 초기화
  CHECK(c.x() == 0 && c.y() == 0, "재시작 시 위치 초기화");
  for (int i = 0; i < 10; i++) c.onStep(0, t += 600);
  out.clear();
  c.onCommand("TEST END", t);
  std::string sum = last("TESTSUM,t02,steps=10,x=0.00,y=7.00,head=0.0,dist=7.00,steplen=0.700,headoff=0.0,snap=1");
  CHECK(sum != "", "TESTSUM 형식/값");
  CHECK(has("TESTLOG,END,t02,"), "TESTLOG END");

  printf("[STEPLEN]\n");
  c.onCommand("STEPLEN 0.5", t);
  CHECK(c.stepLen() == 0.5f && savedLen == 0.5f && has("CAL,steplen=0.500"), "설정 + 저장 콜백 + 응답");
  c.onCommand("STEPLEN 2", t);
  CHECK(c.stepLen() == 0.5f && has("ERR,STEPLEN"), "범위 밖 거부");
  c.onCommand("STEPLEN abc", t);
  CHECK(c.stepLen() == 0.5f, "숫자 아님 거부");
  c.onCommand("TEST BEGIN t03", t);
  for (int i = 0; i < 10; i++) c.onStep(0, t += 600);
  CHECK(fabsf(c.y() - 5.0f) < 1e-3f, "10걸음 × 0.5m = 5m");

  printf("[HEADOFF]\n");
  c.onCommand("HEADOFF 90", t);
  CHECK(c.headOff() == 90 && savedOff == 90 && has("CAL,headoff=90.0"), "설정 + 저장 + 응답");
  c.onCommand("HEADOFF 181", t);
  CHECK(c.headOff() == 90, "범위 밖 거부");
  c.onCommand("TEST BEGIN t04", t);
  c.onStep(0, t += 600);  // 입력 0° + 오프셋 90° = 동쪽, 오프셋은 한 번만
  CHECK(c.heading() == 90 && fabsf(c.x() - 0.5f) < 1e-3f && fabsf(c.y()) < 1e-3f, "step 헤딩에 오프셋 1회");
  c.onHeading(300);
  CHECK(fabsf(c.heading() - 30) < 1e-3f, "onHeading 0~360 정규화 (300+90=30)");
  c.onCommand("HEADOFF -90", t);
  c.onHeading(10);
  CHECK(fabsf(c.heading() - 280) < 1e-3f, "음수 오프셋 정규화");

  printf("[CAL]\n");
  c.onCommand("CAL", t);
  CHECK(last("CAL,steplen=0.500,headoff=-90.0") != "", "CAL 출력");
  c.onCommand("CAL RESET", t);
  CHECK(c.stepLen() == cfg::STEP_LENGTH_M && c.headOff() == 0 && savedLen == cfg::STEP_LENGTH_M && savedOff == 0, "RESET → 기본값 + 저장");
  CHECK(last("CAL,steplen=0.700,headoff=0.0") != "", "RESET 응답");

  printf("[미션 중 보정 변경 거절]\n");
  c.onCommand("TEST BEGIN t05", t);
  c.onCommand("TEST END", t);
  CHECK(c.phase() == Phase::IDLE && has("PHASE,IDLE"), "TEST END → IDLE");
  c.onCommand("RETURN", t);
  CHECK(c.phase() == Phase::IDLE, "테스트 경로로 복귀 시작 안 됨");
  c.onCommand("STEPLEN 0.6", t);
  c.onCommand("HEADOFF 10", t);
  CHECK(c.stepLen() == 0.6f && c.headOff() == 10, "IDLE에서는 변경 허용");
  c.onCommand("START", t);
  for (int i = 0; i < 4; i++) c.onStep(0, t += 600);
  const char* busy[] = {"STEPLEN 0.8", "HEADOFF 20", "CAL RESET", "TEST BEGIN t06"};
  const char* busyErr[] = {"ERR,BUSY,STEPLEN,RECORDING", "ERR,BUSY,HEADOFF,RECORDING", "ERR,BUSY,CAL,RECORDING",
                           "ERR,BUSY,TEST,RECORDING"};
  for (int k = 0; k < 4; k++) {
    out.clear();
    c.onCommand(busy[k], t);
    CHECK(last(busyErr[k]) != "" && c.phase() == Phase::RECORDING, busyErr[k]);
  }
  CHECK(c.stepLen() == 0.6f && c.headOff() == 10 && fabsf(hypotf(c.x(), c.y()) - 2.4f) < 1e-3f, "기록 중 값·경로 그대로");
  c.onCommand("RETURN", t);
  CHECK(c.phase() == Phase::RETURNING, "복귀 시작");
  const char* busyRet[] = {"ERR,BUSY,STEPLEN,RETURNING", "ERR,BUSY,HEADOFF,RETURNING", "ERR,BUSY,CAL,RETURNING",
                           "ERR,BUSY,TEST,RETURNING"};
  for (int k = 0; k < 4; k++) {
    out.clear();
    c.onCommand(busy[k], t);
    CHECK(last(busyRet[k]) != "" && c.phase() == Phase::RETURNING, busyRet[k]);
  }
  CHECK(c.stepLen() == 0.6f && c.headOff() == 10, "복귀 중 값 그대로");
  out.clear();
  c.onCommand("CAL", t);
  CHECK(last("CAL,steplen=0.600,headoff=10.0") != "", "CAL 조회는 언제나 허용");
  c.onCommand("BLOCK", t);  // 되짚을 길 없음 → NO_ROUTE: 미션이 끝났으니 다시 허용
  CHECK(c.phase() == Phase::NO_ROUTE, "NO_ROUTE");

  printf("[테스트 중 START → 중단 표시]\n");
  c.onCommand("TEST BEGIN t07", t);
  out.clear();
  c.onCommand("STEPLEN 0.65", t);
  CHECK(c.stepLen() == 0.65f, "테스트 중에는 변경 허용");
  c.onCommand("TEST BEGIN t08", t);
  CHECK(last("TESTLOG,END,t07,") != "" && last("TESTLOG,END,t07,").find(",ABORTED") != std::string::npos &&
            has("TESTLOG,BEGIN,t08"), "테스트 재시작: 이전 테스트 ABORTED");
  out.clear();
  c.onCommand("START", t);
  CHECK(last("TESTLOG,END,t08,") == std::string("TESTLOG,END,t08,") + std::to_string(t) + ",ABORTED", "START: TESTLOG END ABORTED");
  out.clear();
  c.onCommand("TEST END", t);
  CHECK(has("ERR,TEST BEGIN") && !has("TESTSUM"), "중단 뒤 TEST END는 ERR");
  c.onCommand("TEST BEGIN t09", t);
  out.clear();
  c.onButtonShort(t);  // 기록 중 버튼 = RETURN (테스트 중이면 복귀 시작)
  c.onCommand("CANCEL", t);
  c.onCommand("TEST END", t);
  c.onCommand("START", t);
  CHECK(!has("TESTLOG,END,t09,") || last("TESTLOG,END,t09,").find("ABORTED") == std::string::npos, "정상 종료 뒤 START는 ABORTED 없음");

  printf("[하드닝]\n");
  c.onCommand("RETURN", t);
  c.onCommand("BLOCK", t);  // 미션 종료(NO_ROUTE)
  c.onCommand("TRACK OFF", t);
  out.clear();
  c.onCommand("TEST BEGIN t10", t);
  CHECK(has("TRACK,ON") && has("TESTLOG,BEGIN,t10"), "TEST BEGIN → TRACK,ON");
  c.onCommand("SIM STEP 0", t);
  CHECK(has("STEP,"), "TRACK 켜짐: STEP 줄");
  c.onCommand("HEADOFF 15", t);
  c.onCommand("SIM HEAD 90", t);  // 보정 후 105
  c.onCommand("SIM STEP", t);
  c.onCommand("SIM STEP", t);
  CHECK(fabsf(c.heading() - 105) < 1e-3f, "인자 없는 SIM STEP: HEADOFF 한 번만 (105 유지)");
  c.onCommand("TEST END", t);
  saveOk = false;
  out.clear();
  c.onCommand("STEPLEN 0.7", t);
  CHECK(has("ERR,CAL save failed") && has("CAL,steplen=0.700"), "저장 실패 → ERR (RAM 값은 적용)");
  saveOk = true;
  CHECK(c.setCal(0.66f, -5) && c.stepLen() == 0.66f && c.headOff() == -5, "setCal 정상 값");
  CHECK(!c.setCal(5.0f, -5) && c.stepLen() == cfg::STEP_LENGTH_M && c.headOff() == -5, "setCal 보폭 범위 밖 → 기본값");
  CHECK(!c.setCal(NAN, 500) && c.stepLen() == cfg::STEP_LENGTH_M && c.headOff() == 0, "setCal NaN/범위 밖 → 기본값");

  printf(fails ? "\n%d FAIL\n" : "\nALL PASS\n", fails);
  return fails ? 1 : 0;
}
