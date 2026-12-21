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
static void saver(float l, float o) { savedLen = l; savedOff = o; }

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

  printf(fails ? "\n%d FAIL\n" : "\nALL PASS\n", fails);
  return fails ? 1 : 0;
}
