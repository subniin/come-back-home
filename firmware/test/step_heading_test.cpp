// 실행: g++ -std=c++17 -I src test/step_heading_test.cpp -o /tmp/sh && /tmp/sh
#include <assert.h>
#include <math.h>
#include <stdio.h>
#include "core/step_detector.h"

static float diff(float a, float b) { return fabsf(fmodf(a - b + 540.0f, 360.0f) - 180.0f); }

int main() {
  chh::StepHeading h;
  uint32_t t = 10000;
  assert(h.onStep(42, t) == 42);  // 첫 걸음은 fallback
  // 350~10° 사이로 좌우 흔들림 → 평균은 0° 근처 (360 경계). 걸음 간격 500ms = 50Hz 25샘플
  for (int step = 0; step < 4; step++) {
    for (int i = 0; i < 25; i++) h.add(step % 2 ? 350 + i * 0.8f : 10 - i * 0.8f);
    float d = h.onStep(-1, t += 500);
    assert(diff(d, 0) < 1.0f);
  }
  // 90° 회전 후 2걸음이 지나면 새 방향으로 수렴
  for (int step = 0; step < 2; step++) {
    for (int i = 0; i < 25; i++) h.add(90);
    float d = h.onStep(-1, t += 500);
    assert(step == 0 ? (d > 30 && d < 60) : diff(d, 90) < 0.1f);
  }
  // 멈춤: 0°로 5초 서 있다가 90°로 돌아 1초 뒤 첫 걸음 → 멈춤 동안의 0°가 섞이지 않고 지금 헤딩(fallback)
  for (int i = 0; i < 250; i++) h.add(0);
  for (int i = 0; i < 50; i++) h.add(90);
  float d = h.onStep(90, t += 6000);
  assert(d == 90);
  // 다음 걸음은 멈춤 이후 샘플만 평균
  for (int i = 0; i < 25; i++) h.add(90);
  d = h.onStep(-1, t += 500);
  assert(diff(d, 90) < 0.1f);
  // 경계: 간격이 STEP_HEADING_GAP_MS 이하면 평균 유지
  for (int i = 0; i < 25; i++) h.add(90);
  d = h.onStep(-1, t += chh::cfg::STEP_HEADING_GAP_MS);
  assert(diff(d, 90) < 0.1f);
  // 미션 시작 reset: 0° 걸음 직후(400ms) 새 미션의 90° 첫 걸음에 이전 0°가 섞이지 않는다
  for (int i = 0; i < 25; i++) h.add(0);
  h.onStep(0, t += 500);
  for (int i = 0; i < 20; i++) h.add(0);
  h.reset();
  for (int i = 0; i < 20; i++) h.add(90);
  d = h.onStep(90, t += 400);
  assert(d == 90);  // reset 없으면 0°/90° 평균 45°
  for (int i = 0; i < 25; i++) h.add(90);
  d = h.onStep(-1, t += 500);
  assert(diff(d, 90) < 0.1f);
  // millis 넘침: 마지막 걸음 0xFFFFFF00, 지금 100 → 간격 356ms로 평균 유지
  chh::StepHeading w;
  w.onStep(90, 0xFFFFFF00u);
  for (int i = 0; i < 18; i++) w.add(90);
  assert(diff(w.onStep(-1, 100), 90) < 0.1f);
  printf("ALL PASSED\n");
}
