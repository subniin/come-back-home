// 실시간 헤딩 테스트: HEAD 보고 제한(20Hz·1°·1초), 복귀 안내 즉시 재계산, onStep이 안내 헤딩을 안 바꿈
//   빌드:  g++ -std=c++17 -I../src/core realtime_test.cpp ../src/core/*.cpp -o realtime && ./realtime
#include <math.h>
#include <stdio.h>
#include <string>
#include <vector>
#include "controller.h"

using namespace chh;

static std::vector<std::string> out;
static void logFn(const char* s) { out.push_back(s); }
static void motorWrite(uint8_t, bool) {}
static int fails = 0;
#define CHECK(cond, msg) do { if (cond) printf("  [PASS] %s\n", msg); else { printf("  [FAIL] %s (%d)\n", msg, __LINE__); fails++; } } while (0)

static int count(const char* prefix) {
  int n = 0;
  for (auto& s : out) if (s.rfind(prefix, 0) == 0) n++;
  return n;
}
static std::string last(const char* prefix) {
  for (int i = (int)out.size() - 1; i >= 0; i--) if (out[i].rfind(prefix, 0) == 0) return out[i];
  return "";
}

int main() {
  Controller c;
  c.begin(motorWrite, logFn);
  uint32_t t = 1000;

  printf("[HEAD 보고 제한]\n");
  c.onHeading(10, t += 20);
  CHECK(count("HEAD,") == 0, "TRACK OFF면 HEAD 없음");
  c.onCommand("TRACK ON", t);
  out.clear();
  c.onHeading(10, t += 20);
  CHECK(last("HEAD,") == "HEAD,10.0", "TRACK ON 직후 첫 헤딩은 바로 보고");
  // 제자리에서 초당 180° 회전, 50Hz 입력 2초 → 최대 10Hz
  out.clear();
  float h = 10;
  for (int i = 0; i < 100; i++) { h += 3.6f; c.onHeading(h, t += 20); }
  int n = count("HEAD,");
  CHECK(n >= 33 && n <= 34, "빠른 회전 2초: 50ms 간격 제한 (20ms 입력이라 60ms마다, 33~34줄)");
  // 정지: 1초마다 한 번
  out.clear();
  for (int i = 0; i < 150; i++) c.onHeading(h, t += 20);  // 3초
  n = count("HEAD,");
  CHECK(n == 3, "정지 3초: 1초 하트비트 3줄");
  // 데드밴드: 0.5° 변화는 무시, 1.5°는 보고 (50ms 지난 뒤)
  c.onHeading(h += 10, t += 200);  // 하트비트 시점을 지금으로 맞춤
  out.clear();
  c.onHeading(h + 0.5f, t += 200);
  CHECK(count("HEAD,") == 0, "0.5° 변화는 보고 안 함");
  c.onHeading(h + 1.5f, t += 200);
  CHECK(count("HEAD,") == 1, "1.5° 변화는 보고");
  // 359.8 ↔ 0.3 경계는 0.5° 변화
  c.onHeading(359.8f, t += 200);
  out.clear();
  c.onHeading(0.3f, t += 200);
  CHECK(count("HEAD,") == 0, "북쪽 경계 0.5° 변화는 보고 안 함");
  // 50ms 안의 큰 변화는 다음 입력까지 미룸
  c.onHeading(90, t += 200);
  out.clear();
  c.onHeading(180, t += 30);
  CHECK(count("HEAD,") == 0, "50ms 안이면 큰 변화도 대기");
  c.onHeading(180, t += 30);
  CHECK(last("HEAD,") == "HEAD,180.0", "50ms 지나면 보고");

  printf("[복귀 안내 즉시 재계산]\n");
  c.onCommand("START", t);
  for (int i = 0; i < 10; i++) { c.onHeading(0, t += 600); c.onStep(0, t); c.tick(t); }  // 북쪽 7m
  c.onCommand("RETURN", t);
  CHECK(c.phase() == Phase::RETURNING && c.guideDir() == 4, "북쪽을 보고 있으면 출발점은 뒤(모터 4)");
  c.onHeading(180, t += 20);  // tick 없이, 100ms 안
  CHECK(c.guideDir() == 0, "남쪽으로 돌자마자(20ms, tick 없음) 앞(모터 0)");
  c.onHeading(95, t += 20);
  CHECK(c.guideDir() == 2, "95°: 출발점은 오른쪽(모터 2)");
  c.onHeading(114, t += 20);  // 상대각 66°: 히스테리시스 없으면 모터 1, 중심 90°에서 24° ≤ 22.5+7 → 모터 2 유지
  CHECK(c.guideDir() == 2, "섹터 경계 히스테리시스 유지 (66°도 모터 2)");

  printf("[onStep은 안내 헤딩을 안 바꿈]\n");
  c.onHeading(180, t += 20);
  out.clear();
  c.onStep(150, t += 20);  // 걸음 평균 헤딩 150 (흔들림)
  CHECK(fabsf(c.heading() - 180) < 1e-3f, "걸음 뒤에도 안내 헤딩은 순간값 180");
  CHECK(c.guideDir() == 0, "안내 방향도 순간 헤딩 기준 (모터 0)");
  std::string st = last("STEP,");
  CHECK(st.size() > 6 && st.substr(st.rfind(',') + 1) == "150.0", "STEP 로그는 걸음 평균 헤딩 150");

  printf(fails ? "\n%d FAIL\n" : "\nALL PASS\n", fails);
  return fails ? 1 : 0;
}
