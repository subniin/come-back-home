// 센싱 앱의 sensors.csv(t_ns,type,v0,v1,v2,v3)를 벨트 코드에 넣어 돌린다.
// 형식과 계산은 SensorCollector.java, Heading.java, LineProtocol.imuLine, main.cpp feedImu 를 읽고 맞췄다.
// 아직 실측 로그가 없어 실제 벨트와 같은 결과가 나오는지는 확인하지 못했다.
#pragma once
#include <algorithm>
#include "sim.h"

namespace sim {

/** Heading.forwardDeg: 회전 벡터 -> 몸 정면 방향(0~360). 정할 수 없는 자세면 NaN */
inline double forwardDeg(double x, double y, double z, double w) {
  if (isnan(w)) w = sqrt(fmax(0, 1 - x * x - y * y - z * z));
  double east = 2 * (x * y - z * w) - 2 * (x * z + y * w);
  double north = 1 - 2 * (x * x + z * z) - 2 * (y * z - x * w);
  if (hypot(east, north) < 0.3) return NAN;
  return norm360(atan2(east, north) * 180 / kPi);
}

struct LogCommand { double atS; std::string text; };  // 첫 센서 줄부터 센 초
struct LogReplay { std::vector<Line> lines; int steps = 0, imu = 0, badRows = 0; double x = 0, y = 0, seconds = 0; };

inline LogReplay replaySensorLog(std::istream& in, std::vector<LogCommand> cmds) {
  std::string line;
  if (!std::getline(in, line) || trim(line) != "t_ns,type,v0,v1,v2,v3") throw std::runtime_error("sensors.csv 머리줄이 다름");
  struct Row { double t; std::string type; double v[4]; };
  std::vector<Row> rows;
  LogReplay out;
  bool hasGrv = false;
  while (std::getline(in, line)) {
    line = trim(line);
    if (line.empty()) continue;
    std::vector<std::string> c;
    size_t p = 0;
    for (size_t q; (q = line.find(',', p)) != std::string::npos; p = q + 1) c.push_back(line.substr(p, q - p));
    c.push_back(line.substr(p));
    Row r{0, "", {NAN, NAN, NAN, NAN}};
    bool ok = c.size() == 6;
    for (int i = 0; ok && i < 5; i++) {
      const std::string& s = c[i == 0 ? 0 : i + 1];
      char* e = nullptr;
      double v = strtod(s.c_str(), &e);
      if (s.empty() && i == 4) continue;  // 값이 3개뿐인 센서
      ok = !s.empty() && !*e && isfinite(v);
      (i == 0 ? r.t : r.v[i - 1]) = v;
    }
    if (!ok) { out.badRows++; continue; }  // 앱이 강제로 꺼지면 마지막 줄이 잘릴 수 있다
    r.type = c[1];
    r.t /= 1e9;
    hasGrv = hasGrv || r.type == "grv";
    rows.push_back(r);
  }
  if (rows.empty()) throw std::runtime_error("센서 줄이 없음");
  std::stable_sort(rows.begin(), rows.end(), [](const Row& a, const Row& b) { return a.t < b.t; });
  std::stable_sort(cmds.begin(), cmds.end(), [](const LogCommand& a, const LogCommand& b) { return a.atS < b.atS; });

  Trace tr;
  traceNow() = &tr;
  Controller k;
  StepDetector det;
  StepHeading head;
  clockNow() = 0;
  k.begin(onMotor, onLog);
  k.onCommand("TRACK ON", 0);
  double acc = NAN, deg = NAN, rv = NAN, s = 0, c = 0, offset = NAN;
  int aligned = 0;
  uint32_t seen = 0;
  size_t i = 0, j = 0;
  const double t0 = rows.front().t, end = rows.back().t - t0;
  for (uint32_t t = 0; t / 1000.0 <= end + DT / 1000.0; t += DT) {
    clockNow() = t;
    for (; i < rows.size() && rows[i].t - t0 <= t / 1000.0; i++) {
      const Row& r = rows[i];
      if (r.type == "acc") acc = sqrt(r.v[0] * r.v[0] + r.v[1] * r.v[1] + r.v[2] * r.v[2]) / 9.80665;
      else if (r.type == "rv" || r.type == "grv") {
        double d = forwardDeg(r.v[0], r.v[1], r.v[2], r.v[3]);
        if (isnan(d)) continue;
        if (r.type == "rv") { rv = d; if (!hasGrv) deg = d; continue; }
        if (isnan(offset) && !isnan(rv)) {  // 시작 100개 동안 자북과의 차이를 평균해 고정한다
          s += sin((rv - d) * kPi / 180); c += cos((rv - d) * kPi / 180);
          if (++aligned >= 100) offset = atan2(s, c) * 180 / kPi;
        }
        if (!isnan(offset)) deg = norm360(d + offset);
      }
    }
    for (; j < cmds.size() && cmds[j].atS <= t / 1000.0; j++) k.onCommand(cmds[j].text.c_str(), t);
    if (!isnan(acc) && !isnan(deg)) {
      char buf[48];
      snprintf(buf, sizeof buf, "%.3f %.1f", acc, deg);  // IMU 줄의 자릿수까지 같게
      char* e;
      float a = strtof(buf, &e), h = strtof(e, nullptr);
      if (k.missions() != seen) { seen = k.missions(); head.reset(); }
      k.onHeading(h, t);
      head.add(h);
      out.imu++;
      if (det.update(a, t)) { k.onStep(head.onStep(h, t), t); }
    }
    k.tick(t);
  }
  traceNow() = nullptr;
  for (const Line& l : tr.lines) out.steps += !l.s.compare(0, 5, "STEP,");
  out.lines = tr.lines;
  out.x = k.x(); out.y = k.y(); out.seconds = end;
  return out;
}

}  // namespace sim
