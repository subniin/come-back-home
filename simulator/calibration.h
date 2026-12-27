// 대시보드 보정 패널의 계산(dashboard-web/src/calibration.js 의 analyzeTest, combineTests, recommendCommands)을 옮긴 것.
// 직선 시험, 거리와 실제 방향을 모두 넣은 경우만 다룬다. 두 계산이 같은지는 dashboard-web/test/simulator.test.js 가 확인한다.
#pragma once
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <algorithm>
#include <string>
#include <vector>

namespace sim {

inline double wrap(double d) { d = fmod(d + 180.0, 360.0); return d < 0 ? d + 180.0 : d - 180.0; }

namespace cal {

struct Test { std::vector<std::string> lines; double distM, headingDeg; };  // TEST BEGIN~END 사이 벨트 줄, 줄자로 잰 값
struct Analysis { double stepLen = NAN, headOff = NAN, weight = 0, cut = 0; int gapOutliers = 0, steps = 0; };  // NAN: 권장값 없음
struct Combined { double stepLen = NAN, headOff = NAN, slow = NAN; int excluded = 0; };
constexpr double SLOW_CUT = .05;  // 벨트가 걸음 수의 5% 넘게 줄여 센 시험은 느린 걸음 시험으로 본다

inline void circ(const std::vector<double>& deg, double& mean, double& sd) {
  double s = 0, c = 0;
  for (double d : deg) { s += sin(d * 0.017453292519943295); c += cos(d * 0.017453292519943295); }
  mean = atan2(s, c) * 57.29577951308232;
  double r = fmin(1, hypot(s, c) / deg.size());
  sd = r > 0 ? sqrt(-2 * log(r)) * 57.29577951308232 : 180;
}

inline Analysis analyze(const Test& in) {
  Analysis r;
  std::vector<double> t, head;
  int steps = 0;
  double applied = 0, dist = 0, stepLen = 0;
  bool sum = false;
  for (const std::string& l : in.lines) {
    double ms, x, y, h;
    if (sscanf(l.c_str(), "STEP,%lf,%lf,%lf,%lf", &ms, &x, &y, &h) == 4) { t.push_back(ms); head.push_back(h); }
    size_t a = l.find(",steps="), b = l.find(",headoff=");
    if (!sum && !l.compare(0, 8, "TESTSUM,") && a != std::string::npos && b != std::string::npos) {
      sum = true;
      steps = atoi(l.c_str() + a + 7);
      applied = atof(l.c_str() + b + 9);
      size_t k = l.find(",cut=");
      if (k != std::string::npos) r.cut = atof(l.c_str() + k + 5);
      r.steps = steps;
      size_t d = l.find(",dist="), s = l.find(",steplen=");
      if (d != std::string::npos && s != std::string::npos) { dist = atof(l.c_str() + d + 6); stepLen = atof(l.c_str() + s + 9); }
    }
  }
  if (t.size() >= 3) {  // 걸음 간격이 중앙값의 0.5배 미만이거나 1.5배 초과면 누락이나 중복으로 본다
    std::vector<double> dt;
    for (size_t i = 1; i < t.size(); i++) dt.push_back(t[i] - t[i - 1]);
    std::vector<double> s = dt;
    std::sort(s.begin(), s.end());
    double med = s.size() % 2 ? s[s.size() / 2] : (s[s.size() / 2 - 1] + s[s.size() / 2]) / 2;
    for (double d : dt) r.gapOutliers += med > 0 && (d > 1.5 * med || d < .5 * med);
  }
  if (!sum) return r;
  if (in.distM > 0 && steps > 0) {
    double full = stepLen > 0 && dist > 0 ? dist / stepLen : steps;  // 벨트가 느린 걸음을 짧게 센 만큼 뺀 걸음 수
    double v = in.distM / (steps - full >= .5 ? full : steps);
    if (v >= .3 && v <= 1.2) { r.stepLen = v; r.weight = in.distM; }
  }
  if (head.size() >= 5) {
    double mean, sd;
    circ(head, mean, sd);
    if (sd <= 15) r.headOff = wrap(applied + wrap(in.headingDeg - mean));
  }
  return r;
}

/** 거리 가중 평균 보폭, 원형 평균 방향. 보통 걸음 시험이 있으면 느린 걸음 시험은 보폭에 넣지 않고, 벨트가 느린 걸음을 얼마나 줄여야 거리가 맞는지(SLOWSTEP)에 쓴다. 걸음 간격 이상치가 있는 시험은 통째로 뺀다 */
inline Combined combine(const std::vector<Analysis>& all) {
  Combined c;
  double sum = 0, weight = 0, sd, steps = 0, dist = 0, cut = 0;
  auto slow = [](const Analysis& a) { return a.cut > SLOW_CUT * a.steps; };
  bool normal = false;
  for (const Analysis& a : all) normal = normal || (!a.gapOutliers && !isnan(a.stepLen) && !slow(a));
  std::vector<double> head;
  for (const Analysis& a : all) {
    if (a.gapOutliers) { c.excluded++; continue; }
    if (!isnan(a.stepLen) && normal && slow(a)) { steps += a.steps; dist += a.weight; cut += a.cut; }
    else if (!isnan(a.stepLen)) { sum += a.stepLen * a.weight; weight += a.weight; }
    if (!isnan(a.headOff)) head.push_back(a.headOff);
  }
  if (weight > 0) c.stepLen = sum / weight;
  if (cut > 0) c.slow = fmax(0, fmin(1.5, (steps - dist / c.stepLen) / cut));
  if (!head.empty()) { circ(head, c.headOff, sd); c.headOff = wrap(c.headOff); }
  return c;
}

inline std::vector<std::string> commands(const Combined& c) {
  std::vector<std::string> out;
  char s[48];
  if (!isnan(c.stepLen)) { snprintf(s, sizeof s, "STEPLEN %.3f", c.stepLen); out.push_back(s); }
  if (!isnan(c.slow)) { snprintf(s, sizeof s, "SLOWSTEP %.2f", c.slow); out.push_back(s); }
  if (!isnan(c.headOff)) { snprintf(s, sizeof s, "HEADOFF %.1f", c.headOff); out.push_back(s); }
  return out;
}

}  // namespace cal
}  // namespace sim
