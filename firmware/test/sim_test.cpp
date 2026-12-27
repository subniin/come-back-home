// PC 시뮬레이션 테스트 (ESP32 없이 알고리즘 검증)
//   빌드:  g++ -std=c++17 -O2 -I../src/core sim_test.cpp ../src/core/*.cpp -o sim && ./sim
//   자세한 로그:  ./sim -v
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <string>
#include <vector>
#include "controller.h"
#include "geo.h"
#include "pdr_selftest.h"

using namespace chh;

static bool verbose = false;
static int fails = 0;
static uint8_t motors = 0;
static std::vector<std::string> capturedHap;
static std::vector<std::string> allCapturedHap;
static bool captureHap = false;

static void motorWrite(uint8_t i, bool on) { if (on) motors |= 1 << i; else motors &= ~(1 << i); }
static uint8_t duties[8] = {0};
static std::vector<std::string> capturedHapd;
static std::vector<std::string> allLines;  // 세기 차등 테스트가 그대로 읽는 전체 로그
static void dutyWrite(uint8_t i, uint8_t d) { duties[i] = d; }
static void logFn(const char* s) {
  if (strncmp(s, "HAPD,", 5) == 0) capturedHapd.emplace_back(s);
  allLines.emplace_back(s);
  if (captureHap && strncmp(s, "HAP,", 4) == 0) {
    capturedHap.emplace_back(s);
    allCapturedHap.emplace_back(s);
  }
  if (verbose) printf("    | %s\n", s);
}
#define CHECK(cond, msg)                                         \
  do {                                                           \
    if (cond) printf("  [PASS] %s\n", msg);                      \
    else { printf("  [FAIL] %s  (%s:%d)\n", msg, __FILE__, __LINE__); fails++; } \
  } while (0)

static uint32_t T = 0;
static float noise(float amp) { return amp * ((rand() / (float)RAND_MAX) * 2 - 1); }

// 실제 펌웨어(main.cpp feedImu)처럼 순간 헤딩을 먼저 넣고 걸음
static void stepAt(Controller& c, float h, uint32_t t) { c.onHeading(h, t); c.onStep(h, t); }

// 진입: heading 방향으로 n걸음 (헤딩 노이즈 포함)
static void walk(Controller& c, float heading, int n, float noiseDeg = 4) {
  for (int i = 0; i < n; i++) { T += 600; stepAt(c, wrap360(heading + noise(noiseDeg)), T); c.tick(T); }
}

// 피험자가 진동만 보고 따라간다고 가정: 울리는 모터 방향으로 몸을 돌리고 한 걸음
static int followGuidance(Controller& c, float& heading, int maxSteps, int blockAtStep = -1) {
  int steps = 0;
  for (; steps < maxSteps; steps++) {
    T += 150; c.tick(T);
    if (c.phase() != Phase::RETURNING) break;
    if (steps == blockAtStep) c.onCommand("BLOCK", T);
    uint8_t d = c.guideDir();
    if (d < 8) heading = wrap360(heading + d * 45.0f + noise(10));
    T += 450;
    stepAt(c, heading, T);
  }
  return steps;
}

static void testSector() {
  printf("\n[1] 상대각 → 모터 번호\n");
  CHECK(sectorOf(0, 255, 7) == 0 && sectorOf(90, 255, 7) == 2 && sectorOf(180, 255, 7) == 4 &&
            sectorOf(270, 255, 7) == 6 && sectorOf(-45, 255, 7) == 7,
        "0/90/180/270/-45도 → 0/2/4/6/7");
  CHECK(sectorOf(25, 0, 7) == 0 && sectorOf(31, 0, 7) == 1, "히스테리시스: 25도는 0 유지, 31도에서 1로 변경");
}

static void testHaptic() {
  printf("\n[2] 햅틱 패턴 타이밍\n");
  HapticBelt b;
  b.begin(motorWrite);
  b.setBackground(Signal::DIRECTION, 2);
  b.tick(1000);
  bool on1 = motors == (1 << 2);
  b.tick(1300);
  bool off = motors == 0;
  b.tick(2200);
  bool on2 = motors == (1 << 2);
  CHECK(on1 && off && on2, "방향 2: 0ms ON → 300ms OFF → 1200ms 다시 ON");
  b.playOnce(Signal::BLOCKED);
  b.tick(2300);
  bool blk = motors == ((1 << 2) | (1 << 6));
  b.tick(5000);
  b.tick(5001);
  CHECK(blk && b.background() == Signal::DIRECTION && motors == (1 << 2),
        "1회성 BLOCKED(양옆) 재생 후 방향 신호 자동 재개");
  b.allOff();
}

// 버튼만으로 기록 → 복귀 → 도착 (Controller 전체 흐름)
static void testButtonFlow() {
  printf("\n[3] 버튼 흐름: 시작 → 기록 → 복귀 → 도착\n");
  Controller c; c.begin(motorWrite, logFn); T = 1000;
  c.onButtonShort(T);
  CHECK(c.phase() == Phase::RECORDING, "버튼 1회 → 기록 시작");
  c.onButtonLong(T);
  bool out = c.envMode() == EnvMode::OUTDOOR;
  c.onButtonLong(T);
  CHECK(out && c.envMode() == EnvMode::INDOOR && c.phase() == Phase::RECORDING,
        "길게 누르기 → 실내↔실외 전환 (기록은 그대로 유지)");
  walk(c, 0, 14); walk(c, 90, 10);  // ㄱ자
  c.onButtonShort(T);
  CHECK(c.phase() == Phase::RETURNING && c.guideDir() < 8, "버튼 2회 → 복귀 안내 시작 (방향 모터 지정)");
  float h = c.heading();
  int steps = followGuidance(c, h, 300);
  printf("    복귀 %d걸음, 종점 오차(추정좌표) %.2fm\n", steps, hypotf(c.x(), c.y()));
  CHECK(c.phase() == Phase::ARRIVED, "출발점 도착");
}

// 막다른 길 왕복 구간도 지나온 그대로 되짚는지 (최단경로로 건너뛰지 않음)
static void testDeadEndRetrace() {
  printf("\n[4] 막다른 길 왕복도 그대로 되짚기\n");
  Controller c; c.begin(motorWrite, logFn); T = 1000;
  c.onCommand("START", T);
  walk(c, 0, 14);    // 북 ~10m
  walk(c, 90, 11);   // 동 ~8m  (교차점)
  walk(c, 0, 8);     // 북쪽 막다른 길 ~5.6m
  walk(c, 180, 8);   // 되돌아옴 → 교차점 노드 재사용
  walk(c, 90, 8);    // 동 ~5.6m
  int recorded = 14 + 11 + 8 + 8 + 8;
  c.onCommand("RETURN", T);
  printf("    되짚을 노드 순서:");
  for (int i = 0; i < c.guide().routeLen(); i++) printf(" %d", c.guide().routeAt(i));
  printf("\n");
  float h = c.heading();
  int steps = followGuidance(c, h, 400);
  printf("    진입 %d걸음, 복귀 %d걸음\n", recorded, steps);
  CHECK(c.phase() == Phase::ARRIVED, "출발점 도착");
  CHECK(steps >= recorded - 8, "막다른 길 왕복 구간까지 되짚음 (지름길 없음)");
}

// 외길에서 BLOCK 명령 → NO_ROUTE 상태 + 전체 진동 신호 (SELFTEST는 진동 출력을 보지 않으므로 여기서 확인)
static void testNoRouteSignal() {
  printf("\n[5] 외길 차단 → NO_ROUTE 진동 출력\n");
  Controller c; c.begin(motorWrite, logFn); T = 1000;
  c.onCommand("START", T);
  walk(c, 0, 14); walk(c, 90, 14);
  c.onCommand("RETURN", T);
  float h = c.heading();
  followGuidance(c, h, 400, 5);
  CHECK(c.phase() == Phase::NO_ROUTE, "NO_ROUTE 상태");
  CHECK(c.belt().background() == Signal::NO_ROUTE, "NO_ROUTE 진동(전체 길게 반복) 출력");
}

// 모터 배선 시험 명령: DIR k → k번 모터만 진동, OFF → 전체 끄기 (복귀 안내가 덮어쓰지 않음)
static void testMotorCommands() {
  printf("\n[6] 모터 시험 명령 DIR / OFF\n");
  Controller c; c.begin(motorWrite, logFn); T = 1000;
  bool ok = true;
  for (int k = 0; k < 8; k++) {
    char cmd[8]; snprintf(cmd, sizeof(cmd), "DIR %d", k);
    c.onCommand(cmd, T);
    for (int i = 0; i < 4; i++) { T += 20; c.tick(T); }  // 진동 ON 구간
    for (int m = 0; m < 8; m++) if (((motors >> m) & 1) != (m == k)) ok = false;
  }
  CHECK(ok, "DIR 0~7: 지정한 모터 1개만 진동");
  c.onCommand("OFF", T); T += 20; c.tick(T);
  bool off = true; for (int m = 0; m < 8; m++) if ((motors >> m) & 1) off = false;
  CHECK(off && c.belt().background() == Signal::NONE, "OFF: 전체 모터 꺼짐");
  // 복귀 중에도 DIR 시험이 안내 진동에 덮어써지지 않는지
  c.onCommand("START", T); walk(c, 0, 14); c.onCommand("RETURN", T);
  c.onCommand("DIR 3", T);
  for (int i = 0; i < 10; i++) { T += 100; c.tick(T); }
  CHECK(c.belt().background() == Signal::DIRECTION && c.belt().backgroundDir() == 3, "복귀 중 DIR 3 유지 (안내가 덮어쓰지 않음)");
  c.onCommand("OFF", T);
  for (int i = 0; i < 3; i++) { T += 100; c.tick(T); }
  CHECK(c.guideDir() < 8 && c.belt().background() == Signal::DIRECTION, "OFF 뒤 복귀 안내 진동 다시 나옴");
}

// 누적 오차 보정: 복귀 중 걸음 길이·헤딩이 틀어져 오차가 쌓여도, 실제로 꺾는 모퉁이마다 위치를 맞추면 오차가 리셋되는지
//  실제 사람은 복도를 따라 걷는다(벽 때문에 실제 모퉁이에서 꺾음). 추정 위치만 틀어진다.
static float driftReturn(bool snap, int& snaps, bool& arrived) {
  Controller c; c.begin(motorWrite, logFn); T = 1000;
  c.onCommand(snap ? "SNAP ON" : "SNAP OFF", T);
  // 진입: 계단식 복도 (북 15 → 동 15 → 북 15 → 동 15 → 북 15걸음, 구간당 10.5m)
  const float legH[5] = {0, 90, 0, 90, 0};
  c.onCommand("START", T);
  for (int l = 0; l < 5; l++) walk(c, legH[l], 15, 0);
  c.onCommand("RETURN", T);
  // 복귀: 같은 복도를 거꾸로. 실제 보폭 0.8m(추정 0.7m) + 헤딩 6° 치우침 → 추정 위치가 점점 틀어짐
  const float TRUE_STEP = 0.8f, BIAS = 6.0f;
  float tx = c.x(), ty = c.y();  // 실제 위치 (복귀 시작 시점엔 추정과 같다고 둠)
  for (int l = 4; l >= 0; l--) {
    float back = wrap360(legH[l] + 180);
    float legLen = 15 * 0.7f, done = 0;
    while (done + TRUE_STEP / 2 < legLen) {
      tx += TRUE_STEP * sinf(back * DEG2RAD);
      ty += TRUE_STEP * cosf(back * DEG2RAD);
      done += TRUE_STEP;
      T += 500;
      stepAt(c, wrap360(back + BIAS), T);
      c.tick(T);
    }
  }
  snaps = c.snapCount();
  arrived = c.phase() == Phase::ARRIVED;
  // 실제로 출발점(0,0)에 돌아왔을 때 장치가 추정한 위치의 오차
  float ex = c.x() - tx, ey = c.y() - ty;
  return sqrtf(ex * ex + ey * ey);
}

static void testCornerSnap() {
  printf("\n[7] 누적 오차 보정: 모퉁이 자동 맞춤\n");
  int sOff = 0, sOn = 0;
  bool aOff = false, aOn = false;
  float eOff = driftReturn(false, sOff, aOff);
  float eOn  = driftReturn(true,  sOn,  aOn);
  printf("    보정 끔: 최종 위치 오차 %.2fm (도착 판정 %s)\n", eOff, aOff ? "O" : "X");
  printf("    보정 켬: 최종 위치 오차 %.2fm (도착 판정 %s, 모퉁이 맞춤 %d회)\n", eOn, aOn ? "O" : "X", sOn);
  CHECK(sOn >= 4, "복귀 중 모퉁이마다 위치 맞춤 (4곳 이상)");
  CHECK(eOn < eOff * 0.5f, "보정 켜면 최종 오차가 절반 이하로 줄어듦");
  CHECK(eOn <= 2.0f, "남는 오차는 마지막 구간(모퉁이 이후)에 쌓인 만큼뿐 (2m 이하)");
}

static bool parseHapLine(const std::string& line, uint32_t& outMs, uint8_t& outMask) {
  if (line.size() > 17) return false;
  if (line.rfind("HAP,", 0) != 0) return false;
  size_t c2 = line.find(',', 4);
  if (c2 == std::string::npos || c2 == 4) return false;
  if (line.size() != c2 + 3) return false;
  for (size_t i = 4; i < c2; i++) {
    if (line[i] < '0' || line[i] > '9') return false;
  }
  auto isHex = [](char ch) {
    return (ch >= '0' && ch <= '9') || (ch >= 'A' && ch <= 'F');
  };
  if (!isHex(line[c2 + 1]) || !isHex(line[c2 + 2])) return false;
  outMs = (uint32_t)strtoul(line.c_str() + 4, nullptr, 10);
  outMask = (uint8_t)strtoul(line.c_str() + c2 + 1, nullptr, 16);
  return true;
}

static void testHapReport() {
  printf("\n[9] HAP 출력 보고 (변화 시 1줄 + 1초 하트비트 + 형식<=17B)\n");
  capturedHap.clear();
  allCapturedHap.clear();
  captureHap = true;

  Controller c; c.begin(motorWrite, logFn);
  T = 100;
  c.tick(T);  // 초기 보고: 00. now=100이면 하트비트(1000ms)로는 아직 안 나간다.
  CHECK(capturedHap.size() == 1 && capturedHap[0] == "HAP,100,00", "초기 tick에서 HAP,100,00 1줄 발송");

  // 변화 없으면 1초 미만 구간에서 추가 발송 없음
  for (uint32_t dt : {100u, 400u, 999u}) c.tick(T + dt);
  CHECK(capturedHap.size() == 1, "마스크 변화 없고 1초 미만이면 추가 HAP 없음");

  // 정확히 1000ms 경과 시 하트비트 1줄
  T = 1100;
  c.tick(T);
  CHECK(capturedHap.size() == 2 && capturedHap[1] == "HAP,1100,00", "변화 없으면 1초 뒤 하트비트 1줄");

  // DIR 2: ON 250ms / OFF 950ms
  capturedHap.clear();
  T = 2000;
  c.onCommand("DIR 2", T);
  c.tick(T + 10);   // 04로 변화 -> 1줄
  c.tick(T + 100);  // 변화 없음 -> 0줄
  c.tick(T + 200);  // 변화 없음 -> 0줄
  c.tick(T + 270);  // OFF(00)로 변화 -> 1줄
  CHECK(capturedHap.size() == 2 && capturedHap[0] == "HAP,2010,04" && capturedHap[1] == "HAP,2270,00",
        "DIR 2: 켜짐(04) 1줄, 유지 중 무발송, 꺼짐(00) 1줄");
  c.onCommand("OFF", T + 280);
  c.tick(T + 280);

  // NO_ROUTE: BLOCKED 후 전체(FF) 출력 보고
  capturedHap.clear();
  T = 5000;
  c.onCommand("START", T);
  walk(c, 0, 14, 0);
  c.onCommand("RETURN", T);
  c.onCommand("BLOCK", T);
  bool sawBlocked = false, sawNoRoute = false;
  for (int i = 0; i < 60; i++) {
    T += 50;
    c.tick(T);
  }
  for (const auto& line : capturedHap) {
    uint32_t ms = 0; uint8_t mask = 0;
    if (parseHapLine(line, ms, mask)) {
      if (mask == 0x44) sawBlocked = true;
      if (mask == 0xFF) sawNoRoute = true;
    }
  }
  CHECK(sawBlocked && sawNoRoute, "BLOCK/NO_ROUTE에서 0x44(양옆) 및 0xFF(전체) HAP 보고");

  // ARRIVED: 0~7 순차 회전 보고
  capturedHap.clear();
  c.onCommand("CANCEL", T);
  c.onCommand("START", T);
  walk(c, 0, 8, 0);
  c.onCommand("RETURN", T);
  float h = c.heading();
  followGuidance(c, h, 200);
  uint8_t arrivedSeen = 0;
  capturedHap.clear();
  for (int i = 0; i < 40; i++) {
    T += 45;
    c.tick(T);
  }
  for (const auto& line : capturedHap) {
    uint32_t ms = 0; uint8_t mask = 0;
    if (parseHapLine(line, ms, mask) && mask != 0 && (mask & (mask - 1)) == 0) {
      arrivedSeen |= mask;
    }
  }
  CHECK(c.phase() == Phase::ARRIVED && arrivedSeen == 0xFF, "ARRIVED에서 모터 0~7 순차 HAP 보고");

  // 모든 캡처 줄 형식 및 길이(<=17B) 검증
  bool allValid = !allCapturedHap.empty();
  for (const auto& line : allCapturedHap) {
    uint32_t ms = 0; uint8_t mask = 0;
    if (!parseHapLine(line, ms, mask)) { allValid = false; break; }
  }
  CHECK(allValid, "모든 HAP 줄이 HAP,<ms>,<2자리 16진> 형식이고 17바이트 이하");

  captureHap = false;
  capturedHap.clear();
  allCapturedHap.clear();
}


// ---------------------------------------------------------------------------
//  방향 진동 세기 차등 (docs/haptic_gradient_design.md)
// ---------------------------------------------------------------------------
static uint8_t bitOf(int i) { return (uint8_t)(1u << (i & 7)); }
static bool samePattern(const HapticPattern& a, const HapticPattern& b) {
  if (a.n != b.n || a.repeat != b.repeat) return false;
  for (int i = 0; i < a.n; i++) if (a.mask[i] != b.mask[i] || a.ms[i] != b.ms[i] || a.weak[i] != b.weak[i]) return false;
  return true;
}
static bool lastLineIs(const char* prefix, std::string& out) {
  for (int i = (int)allLines.size() - 1; i >= 0; i--) if (allLines[i].rfind(prefix, 0) == 0) { out = allLines[i]; return true; }
  return false;
}

static void testGradientPattern() {
  printf("\n[10] 세기 차등 패턴 (DIRECTION만 강 1 + 약 2, 나머지 신호는 그대로)\n");
  bool ok = true;
  for (int k = 0; k < 8; k++) {
    HapticPattern g = makePattern(Signal::DIRECTION, k, true);
    HapticPattern o = makePattern(Signal::DIRECTION, k, false);
    uint8_t side = bitOf(k + 7) | bitOf(k + 1);
    ok = ok && g.n == 2 && g.mask[0] == (bitOf(k) | side) && g.weak[0] == side && g.mask[1] == 0 && g.weak[1] == 0;
    ok = ok && g.ms[0] == o.ms[0] && g.ms[1] == o.ms[1] && g.repeat && o.n == 2 && o.mask[0] == bitOf(k) && o.weak[0] == 0;
  }
  CHECK(ok, "DIR 0~7: 목표 강 + (k±1)%8 약, 타이밍은 ON/OFF와 같음 (0과 7은 서로 이웃)");
  bool same = true;
  for (Signal sg : {Signal::CONFIRM, Signal::BLOCKED, Signal::MODE_AUTO, Signal::ARRIVED, Signal::STOP, Signal::NO_ROUTE})
    same = same && samePattern(makePattern(sg, 0, true), makePattern(sg, 0, false));
  CHECK(same, "CONFIRM/BLOCKED/MODE_AUTO/ARRIVED/STOP/NO_ROUTE 패턴은 차등 모드와 무관하게 동일");
}

static void testGradientMode() {
  printf("\n[11] 모드 전환, 듀티 출력, HAPD 보고, 옛 형식 호환\n");
  capturedHap.clear(); capturedHapd.clear(); allLines.clear();
  captureHap = true;
  memset(duties, 0, sizeof(duties));
  Controller c; c.begin(motorWrite, logFn, dutyWrite);
  T = 1000;
  c.tick(T);
  CHECK(!c.belt().gradient(), "기본값은 기존 ON/OFF");

  // 기본 ON/OFF: 듀티는 0/255뿐이고 HAPD는 없다
  c.onCommand("DIR 2", T);
  bool binary = true;
  for (int dt = 10; dt < 400; dt += 10) {
    c.tick(T + dt);
    for (int i = 0; i < 8; i++) binary = binary && (duties[i] == 0 || duties[i] == 255);
  }
  CHECK(binary && capturedHapd.empty(), "ON/OFF 모드: 듀티 0/255뿐, HAPD 줄 없음");
  c.onCommand("OFF", T + 400);
  c.tick(T + 400);

  // GRAD ON
  T = 3000;
  c.onCommand("GRAD ON", T);
  std::string g;
  CHECK(lastLineIs("GRAD,", g) && g == "GRAD,ON,weak=150", "GRAD ON 응답: GRAD,ON,weak=150");
  capturedHap.clear(); capturedHapd.clear();
  c.tick(T + 1);
  CHECK(capturedHapd.size() == 1 && capturedHapd[0] == "HAPD,3001,0000000000000000", "GRAD ON 직후 HAP/HAPD 재보고 (모두 0)");
  capturedHap.clear(); capturedHapd.clear();
  T = 4000;
  c.onCommand("DIR 0", T);
  c.tick(T + 5);   // 시동 킥 구간
  CHECK(duties[0] == 255 && duties[1] == 255 && duties[7] == 255, "약한 모터는 켜질 때 킥(255)으로 시작");
  CHECK(capturedHap.size() == 1 && capturedHap[0] == "HAP,4005,83", "HAP 마스크: 7·0·1번 켜짐(83)");
  CHECK(capturedHapd.size() == 1 && capturedHapd[0] == "HAPD,4005,FF96000000000096", "HAPD: 0번 FF, 1·7번 96(150), 킥은 보고하지 않음");
  c.tick(T + 40);  // 킥 30ms 지남
  CHECK(duties[0] == 255 && duties[1] == 150 && duties[7] == 150 && duties[2] == 0, "킥 뒤 약한 모터는 150, 목표는 255, 나머지 0");
  CHECK(capturedHapd.size() == 1, "킥이 끝나도 보고는 늘지 않음 (HAPD는 지시값만)");
  c.tick(T + 270);
  CHECK(capturedHap.back() == "HAP,4270,00" && capturedHapd.back() == "HAPD,4270,0000000000000000", "펄스 끝: HAP/HAPD 모두 0");
  bool allOff = true;
  for (int i = 0; i < 8; i++) allOff = allOff && duties[i] == 0;
  CHECK(allOff, "펄스 사이에 모든 듀티 0");

  // 형식: HAPD 모든 줄 32B 이하, 16자리 대문자 16진
  bool fmt = !capturedHapd.empty();
  for (auto& l : capturedHapd) {
    fmt = fmt && l.size() <= 32 && l.size() > 5 && l.rfind("HAPD,", 0) == 0;
    size_t c2 = l.find(',', 5);
    fmt = fmt && c2 != std::string::npos && l.size() - c2 - 1 == 16;
    for (size_t i = c2 + 1; i < l.size(); i++) fmt = fmt && ((l[i] >= '0' && l[i] <= '9') || (l[i] >= 'A' && l[i] <= 'F'));
  }
  CHECK(fmt, "HAPD,<t_ms>,<16자리 16진> 형식, 32바이트 이하");
  CHECK(strlen("HAPD,4294967295,FFFFFFFFFFFFFFFF") == 32, "최대 길이 32바이트(notify 3번)");
  bool oldParse = true;  // 옛 HAP 파서 규칙(HAP, 로 시작)은 HAPD를 받지 않는다
  for (auto& l : capturedHapd) { uint32_t ms = 0; uint8_t mk = 0; oldParse = oldParse && !parseHapLine(l, ms, mk); }
  CHECK(oldParse, "옛 HAP 파서는 HAPD 줄을 HAP로 읽지 않음");

  // 방향이 바뀌면(DIR 3) 새 목표로, 0↔7 순환
  c.onCommand("DIR 7", T + 300);
  c.tick(T + 300);
  c.tick(T + 340);
  CHECK(duties[7] == 255 && duties[6] == 150 && duties[0] == 150, "DIR 7: 6·0번이 양옆 (순환)");

  // 진행 중인 펄스에서 GRAD OFF: 리듬 유지, 약한 모터가 꺼짐
  c.onCommand("GRAD OFF", T + 350);
  c.tick(T + 360);
  CHECK(duties[7] == 255 && duties[6] == 0 && duties[0] == 0, "GRAD OFF: 같은 펄스에서 목표만 남음");
  CHECK(lastLineIs("GRAD,", g) && g == "GRAD,OFF,weak=150", "GRAD OFF 응답");
  size_t nHapd = capturedHapd.size();
  c.tick(T + 700);
  c.tick(T + 1700);
  CHECK(capturedHapd.size() == nHapd, "차등이 꺼지면 HAPD가 더 나오지 않음");
  CHECK(capturedHap.back().rfind("HAP,", 0) == 0 && capturedHap.back() != "HAP,4270,00", "GRAD OFF 뒤 HAP는 새 t_ms로 계속 나옴(옛 HAPD 무효화)");
  c.onCommand("OFF", T + 1800);
  c.tick(T + 1800);

  // 약한 세기 조정과 오류
  c.onCommand("GRAD ON", T + 2000);
  c.onCommand("GRAD WEAK 100", T + 2000);
  CHECK(lastLineIs("GRAD,", g) && g == "GRAD,ON,weak=100", "GRAD WEAK 100 응답");
  c.onCommand("DIR 4", T + 2010);
  c.tick(T + 2010);
  c.tick(T + 2060);
  CHECK(duties[3] == 100 && duties[5] == 100 && duties[4] == 255, "GRAD WEAK 100: 양옆 100");
  c.onCommand("GRAD WEAK 300", T + 2070);
  CHECK(lastLineIs("ERR,", g) && g == "ERR,GRAD ON|OFF|WEAK 0-255", "범위 밖 값은 ERR");
  for (const char* bad : {"GRAD WEAK abc", "GRAD WEAK 150abc", "GRAD WEAK 12.9", "GRAD WEAK 1e2", "GRAD WEAK -0", "GRAD WEAK -1", "GRAD WEAK", "GRAD WEAK 256"}) {
    allLines.clear();  // 이전 줄을 다시 읽지 않도록
    c.onCommand(bad, T + 2070);
    char msg[64];
    snprintf(msg, sizeof(msg), "'%s'는 ERR이고 약한 세기는 그대로", bad);
    CHECK(lastLineIs("ERR,", g) && g == "ERR,GRAD ON|OFF|WEAK 0-255" && c.belt().weakDuty() == 100, msg);
  }
  c.onCommand("GRAD WEAK 0", T + 2071);
  CHECK(c.belt().weakDuty() == 0, "GRAD WEAK 0은 정상 값");
  c.onCommand("GRAD WEAK 255", T + 2071);
  CHECK(c.belt().weakDuty() == 255, "GRAD WEAK 255는 정상 값");
  c.onCommand("GRAD WEAK 100", T + 2072);
  c.onCommand("GRAD BAD", T + 2070);
  CHECK(lastLineIs("ERR,", g) && c.belt().weakDuty() == 100, "알 수 없는 인자는 ERR, 값은 그대로");
  c.onCommand("GRAD", T + 2080);
  CHECK(lastLineIs("GRAD,", g) && g == "GRAD,ON,weak=100", "인자 없는 GRAD는 상태만 응답");
  c.onCommand("STATUS", T + 2090);
  CHECK(lastLineIs("STATUS,", g) && g.find(",grad=ON") != std::string::npos, "STATUS 줄 끝에 grad=ON");
  c.onCommand("OFF", T + 2100);
  c.tick(T + 2100);
  c.tick(T + 2200);  // 하트비트 직후라 보고할 이유가 없는 상태
  capturedHap.clear(); capturedHapd.clear();
  c.onCommand("GRAD OFF", T + 2250);
  c.tick(T + 2251);
  CHECK(capturedHap.size() == 1 && capturedHap[0] == "HAP,6251,00", "GRAD OFF 직후 마스크가 같아도 HAP를 새 t_ms로 다시 보고");
  capturedHap.clear();
  c.onCommand("GRAD ON", T + 2300);
  c.tick(T + 2301);
  CHECK(capturedHap.size() == 1 && capturedHapd.size() == 1 && capturedHapd[0] == "HAPD,6301,0000000000000000", "GRAD ON 직후도 HAP와 HAPD를 같은 t_ms로 보고");
  captureHap = false;
}

static void testGradientSignals() {
  printf("\n[12] 차등 모드에서도 상황 신호는 그대로, 복귀 안내는 강 1 + 약 2\n");
  allLines.clear(); capturedHapd.clear();
  memset(duties, 0, sizeof(duties));
  Controller c; c.begin(motorWrite, logFn, dutyWrite);
  T = 100000;
  c.onCommand("GRAD ON", T);
  c.onCommand("START", T);
  bool confirmFull = false;
  for (int i = 0; i < 6; i++) { T += 10; c.tick(T); if (duties[0] == 255) confirmFull = true; }
  CHECK(confirmFull && duties[1] == 0 && duties[7] == 0, "CONFIRM: 정면만 완전 켜짐(양옆 없음)");
  walk(c, 0, 14, 0);
  c.onCommand("RETURN", T);
  T += 5; c.tick(T);
  T += 60; c.tick(T);
  uint8_t d = c.guideDir();
  int strong = 0, weak = 0;
  for (int i = 0; i < 8; i++) { if (duties[i] == 255) strong++; if (duties[i] == 150) weak++; }
  CHECK(d < 8 && strong == 1 && weak == 2 && duties[d] == 255 && duties[(d + 1) & 7] == 150 && duties[(d + 7) & 7] == 150,
        "복귀 안내: 가야 할 방향 강, 양옆 약");
  c.onCommand("BLOCK", T);
  uint8_t sawBlocked = 0, sawAll = 0;
  for (int i = 0; i < 80; i++) {
    T += 50; c.tick(T);
    int full = 0, part = 0;
    for (int m = 0; m < 8; m++) { if (duties[m] == 255) full++; else if (duties[m] > 0) part++; }
    if (full == 2 && duties[2] == 255 && duties[6] == 255) sawBlocked = 1;
    if (full == 8) sawAll = 1;
    if (part) sawBlocked = 0, sawAll = 0;
  }
  CHECK(sawBlocked && sawAll, "BLOCKED(2+6)와 NO_ROUTE(전체)는 약한 세기 없이 완전 켜짐");
  std::string last;
  bool fullLine = false;
  for (auto& l : capturedHapd) if (l.size() > 11 && l.find("FFFFFFFFFFFFFFFF") != std::string::npos) fullLine = true;
  CHECK(fullLine, "NO_ROUTE 전체 켜짐은 HAPD에도 FF 16개로 보고");

  // 듀티 출력이 없는 보드(옛 begin)에서 GRAD ON: 약한 모터도 켜짐으로만 나간다(문서화된 동작)
  allLines.clear();
  motors = 0;
  Controller o; o.begin(motorWrite, logFn);
  T += 1000;
  o.onCommand("GRAD ON", T);
  o.onCommand("DIR 1", T);
  o.tick(T + 5);
  CHECK(motors == 0x07, "듀티 함수 없이 GRAD ON이면 양옆도 켜짐(on/off만)");
}

static void testSelfTest() {
  printf("\n[8] SELFTEST 명령 (내장 PDR 백트래킹 시나리오 4개)\n");
  CHECK(runPdrSelfTest(logFn, 0) == 0, "4개 시나리오 모두 PASS");
}

// 개선 안내: 옆으로 크게 벗어난 채 출발점 줄에 닿은 것은 도착이 아니다
static void testAssistArrival() {
  printf("\n[13] ASSIST 도착: 출발점까지의 실제 거리\n");
  Controller c; c.begin(motorWrite, logFn);
  auto go = [&](float h, int n) {  // 센서가 끊기지 않게 헤딩을 50ms마다 넣는다
    for (int i = 0; i < n && c.phase() != Phase::ARRIVED; i++) {
      for (int j = 0; j < 12; j++) { T += 50; c.onHeading(h, T); c.tick(T); }
      c.onStep(h, T);
    }
  };
  c.onCommand("ASSIST ON", T);
  c.onCommand("START", T);
  go(0, 10);
  c.onCommand("RETURN", T);
  go(140, 14);
  CHECK(c.phase() == Phase::RETURNING && fabsf(c.y()) < 0.6f && dist2d(c.x(), c.y(), 0, 0) > 5, "옆으로 5 m 넘게 벗어나 출발점 줄에 닿으면 도착이 아님");
  go(planarBearing(-c.x(), -c.y()), 12);
  CHECK(c.phase() == Phase::ARRIVED && dist2d(c.x(), c.y(), 0, 0) <= cfg::ARRIVE_RADIUS_M, "출발점 쪽으로 걸어 1 m 안에 들어오면 도착");
}

// 개선 안내: 벽 앞에서 몸이 조금씩 흔들려도 막힌 시간을 이어 세고, 들렀다 나온 방에는 다시 들어가지 않는다
static void testAssistStallAndLoop() {
  printf("\n[15] ASSIST 막힘 시간과 고리 건너뛰기\n");
  auto idle = [](Controller& c, float h, int ms) { for (int e = 0; e < ms; e += 50) { T += 50; c.onHeading(h, T); c.tick(T); } };
  auto go = [&](Controller& c, float h, int n) { for (int i = 0; i < n; i++) { idle(c, h, 600); c.onStep(h, T); } };
  auto probed = [] { for (auto& l : allLines) if (l.rfind("ASSIST,PROBE", 0) == 0) return true; return false; };
  {
    Controller c; c.begin(motorWrite, logFn);
    c.onCommand("ASSIST ON", T); c.onCommand("START", T);
    go(c, 0, 20); c.onCommand("RETURN", T); go(c, 180, 5);
    allLines.clear();
    for (int i = 0; i < 6; i++) idle(c, i % 2 ? 165 : 195, 1000);  // 걸음 없이 6초, 1초마다 좌우로 15도
    CHECK(probed(), "가리킨 쪽에서 15도씩 흔들려도 막힘을 알아챔");
    Controller d; d.begin(motorWrite, logFn);
    d.onCommand("ASSIST ON", T); d.onCommand("START", T);
    go(d, 0, 20); d.onCommand("RETURN", T); go(d, 180, 5);
    allLines.clear();
    idle(d, 0, 8000);
    CHECK(!probed(), "반대쪽을 보고 서 있는 시간은 막힘으로 세지 않음");
  }
  for (bool on : {false, true}) {
    Controller c; c.begin(motorWrite, logFn);
    c.onCommand(on ? "ASSIST ON" : "ASSIST OFF", T); c.onCommand("START", T);
    go(c, 0, 15); go(c, 90, 12); go(c, 180, 8); go(c, 0, 8); go(c, 90, 12);  // 동쪽으로 가다 남쪽 방에 들렀다 나옴
    c.onCommand("RETURN", T);
    const float left = on ? c.assist().remainingM(c.x(), c.y()) : c.guide().remainingM(c.x(), c.y()), straight = 39 * cfg::STEP_LENGTH_M;
    CHECK(on ? fabsf(left - straight) < 2.5f : left > straight + 8, on ? "개선 안내: 방을 건너뛴 길이" : "기존 안내: 지나온 그대로 방까지 되짚음");
  }
}

// 느린 걸음 보폭 축소가 위치, 거리, 끊긴 동안의 추측 항법에 똑같이 쓰인다
static void testSlowStep() {
  printf("\n[14] 느린 걸음 보폭 축소\n");
  Controller c; c.begin(motorWrite, logFn);
  auto go = [&](float h, int n, int ms) {
    for (int i = 0; i < n; i++) {
      for (int j = 0; j < ms / 50; j++) { T += 50; c.onHeading(h, T); c.tick(T); }
      c.onStep(h, T);
    }
  };
  const float L = c.stepLen();
  c.onCommand("START", T);
  go(0, 1, 600); go(0, 10, 700);
  CHECK(fabsf(c.y() - 11 * L) < 0.01f, "0.7초 이하 간격은 기본 보폭");
  go(0, 10, 1000);
  CHECK(fabsf(c.y() - 18 * L) < 0.01f, "1.0초 간격은 0.7배");
  go(0, 1, 1400); go(0, 1, 2000);
  CHECK(fabsf(c.y() - 19.2f * L) < 0.01f, "1.4초 간격은 하한 0.6배, 한 걸음 놓친 간격은 직전 비율 유지");
  go(0, 9, 600);
  c.onCommand("ASSIST ON", T);
  c.onCommand("RETURN", T);
  go(180, 6, 1000);
  const float y0 = c.y();
  allLines.clear();
  for (int i = 0; i < 200; i++) { T += 20; c.tick(T); }  // 4초 끊김
  int n = (int)lroundf((y0 - c.y()) / (0.7f * L));
  CHECK(n >= 2 && fabsf(y0 - c.y() - n * 0.7f * L) < 0.01f, "끊긴 동안에도 직전 느린 걸음과 같은 보폭으로 이어 셈");
}

// 개선 안내: 못 미친 채 도착이라고 하던 원인마다 하나씩(놓친 걸음, 두 번 센 걸음, 이른 알림)
static void testAssistShortArrival() {
  printf("\n[16] ASSIST 걸음 박자와 도착 시점\n");
  const float L = cfg::STEP_LENGTH_M;
  struct Walk {
    Controller c;
    Walk(bool on) { c.begin(motorWrite, logFn); c.onCommand(on ? "ASSIST ON" : "ASSIST OFF", T); c.onCommand("START", T); }
    void idle(float h, int ms) { for (int e = 0; e < ms; e += 50) { T += 50; c.onHeading(h, T); c.tick(T); } }
    void go(float h, int n, int ms = 600) { for (int i = 0; i < n && c.phase() != Phase::ARRIVED; i++) { idle(h, ms); c.onStep(h, T); } }
  };
  { Walk w(true), o(false);
    for (Walk* k : {&w, &o}) { k->go(0, 8); k->idle(0, 600); k->go(0, 8); }  // 17걸음 중 9번째를 센서가 놓침
    CHECK(fabsf(w.c.y() - 17 * L) < 0.01f, "놓친 한 걸음을 채워 17걸음 거리");
    CHECK(o.c.y() < 16.7f * L, "기존 안내는 전과 같이 센 걸음만 씀"); }
  { Walk w(true);
    w.go(0, 8); w.idle(90, 600); w.go(90, 1);  // 도느라 한 박자 쉼
    CHECK(w.c.x() < 1.01f * L, "꺾느라 멈춘 시간은 놓친 걸음으로 세지 않음"); }
  { Walk w(true);
    w.go(0, 8); w.go(0, 1, 300); w.go(0, 1, 300); w.go(0, 7);  // 9번째 신호는 앞 걸음의 메아리
    CHECK(fabsf(w.c.y() - 16 * L) < 0.01f, "박자의 절반에 온 신호는 걸음으로 세지 않음");
    const float y = w.c.y();
    w.go(0, 40, 300);
    CHECK(w.c.y() - y > 37 * L, "정말 빨리 걸으면 곧 새 박자를 따라감"); }
  { Walk w(true);
    w.go(0, 20); w.c.onCommand("RETURN", T); w.go(180, 6);
    const float y = w.c.y();
    for (int i = 0; i < 12; i++) { T += 50; w.c.tick(T); }  // 0.6초 끊김: 그동안 한 걸음을 이어 셈
    T += 50; w.c.onHeading(180, T);
    w.idle(180, 550); w.c.onStep(180, T);
    CHECK(y - w.c.y() > 1.5f * L && y - w.c.y() < 2.01f * L, "끊긴 동안 이어 센 걸음을 놓친 걸음으로 또 세지 않음"); }
  { Walk w(true);
    w.go(0, 20); w.c.onCommand("RETURN", T);
    float before = 9;
    while (w.c.phase() == Phase::RETURNING && w.c.y() > -3) { before = w.c.y(); w.go(180, 1); }
    CHECK(w.c.phase() == Phase::ARRIVED && w.c.y() < -0.39f && before > -0.4f, "계산한 출발점을 0.4 m 지나서야 도착을 알림"); }
  { Walk w(true);
    w.go(0, 20); w.c.onCommand("RETURN", T); w.go(180, 19);
    w.idle(180, 4500);
    CHECK(w.c.phase() == Phase::ARRIVED, "출발점에 못 미쳐도 벽에 막혀 멈추면 도착을 알림"); }
  { Walk w(true);
    w.go(0, 20); w.c.onCommand("RETURN", T); w.go(180, 20); w.go(120, 1); w.go(180, 1);  // 옆으로 0.6 m, 앞으로 1 m 지나침
    CHECK(w.c.phase() == Phase::ARRIVED, "지나친 거리를 옆으로 벗어난 것으로 보고 되돌려 보내지 않음"); }
  for (float face : {180.0f, 90.0f, 0.0f, 270.0f}) {
    Walk w(true);
    w.go(0, 20); w.c.onCommand("RETURN", T); w.go(180, 20);  // 계산한 출발점에 딱 섰다
    w.idle(face, 3000);
    CHECK(w.c.phase() == Phase::RETURNING, "잠깐(3초) 선 것으로는 도착이라고 하지 않음");
    w.idle(face, 3000);
    CHECK(w.c.phase() == Phase::ARRIVED, "출발점에 와서 멈추면 어느 쪽을 보고 있어도 도착을 알림"); }
  { Walk w(true);
    w.go(0, 20); w.c.onCommand("RETURN", T); w.go(180, 17);  // 2.1 m 앞
    w.idle(0, 60000);
    CHECK(w.c.phase() == Phase::RETURNING, "출발점에 못 미친 채 다른 쪽을 보고 서 있으면 도착이 아님"); }
}

int main(int argc, char** argv) {
  if (argc > 1 && !strcmp(argv[1], "-v")) verbose = true;
  srand(42);
  testSector();
  testHaptic();
  testButtonFlow();
  testDeadEndRetrace();
  testNoRouteSignal();
  testMotorCommands();
  testCornerSnap();
  testSelfTest();
  testHapReport();
  testGradientPattern();
  testGradientMode();
  testGradientSignals();
  testAssistArrival();
  testSlowStep();
  testAssistStallAndLoop();
  testAssistShortArrival();
  printf("\n==== %s (%d failures) ====\n", fails ? "FAILED" : "ALL PASSED", fails);
  return fails ? 1 : 0;
}
