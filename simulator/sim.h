// 완성형 시뮬레이터 엔진. 벨트 판단은 firmware/src/core 를 그대로 쓴다(복사하거나 고치지 않음).
//
//  정보가 흐르는 길 (서로 섞이지 않게 나눈다)
//    Body   진짜 위치와 벽. 채점과 장면 진행만 이것을 읽는다
//    Person 가상 사람. Percept(진동, 손에 닿은 벽, 자기가 돈 각도)만 받는다. 좌표도 지도도 벨트 상태도 모른다
//    Controller  벨트. 센서 방향과 걸음만 받는다
#pragma once
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <fstream>
#include <map>
#include <stdexcept>
#include <string>
#include <vector>
#include "controller.h"
#include "step_detector.h"

namespace sim {
using namespace chh;

constexpr double kPi = 3.14159265358979323846;
constexpr uint32_t DT = 20;  // ms. 센싱 앱이 보내는 간격(50 Hz)과 같다

inline double wrap(double d) { d = fmod(d + 180.0, 360.0); return d < 0 ? d + 180.0 : d - 180.0; }
inline double norm360(double d) { d = fmod(d, 360.0); return d < 0 ? d + 360.0 : d; }

// ---------------- 난수: 표준 라이브러리 분포는 컴파일러마다 달라 직접 만든다 ----------------
struct Rng {
  uint64_t s;
  // 시험 번호와 쓰임새마다 다른 줄기를 써서, 조건을 바꿔도 같은 사람이 같은 우연을 겪는다
  Rng(uint64_t seed, uint64_t run, uint64_t use) : s(seed * 0x9E3779B97F4A7C15ull ^ run * 0xD1B54A32D192ED03ull ^ use * 0x94D049BB133111EBull) { next(); }
  uint64_t next() {
    uint64_t z = (s += 0x9E3779B97F4A7C15ull);
    z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9ull;
    z = (z ^ (z >> 27)) * 0x94D049BB133111EBull;
    return z ^ (z >> 31);
  }
  double u() { return (next() >> 11) * (1.0 / 9007199254740992.0); }
  double n() { double a = u(), b = u(); return sqrt(-2 * log(1 - a)) * cos(2 * kPi * b); }
};

// ---------------- 입력값 파일 ----------------
struct Input { std::string key, value, unit, source, note; };
struct Inputs {
  std::vector<Input> rows;
  std::map<std::string, double> v;
  double operator[](const char* k) const {
    auto it = v.find(k);
    if (it == v.end()) throw std::runtime_error(std::string("입력값 없음: ") + k);
    return it->second;
  }
};
inline std::string trim(const std::string& s) {
  size_t a = s.find_first_not_of(" \t\r"), b = s.find_last_not_of(" \t\r");
  return a == std::string::npos ? "" : s.substr(a, b - a + 1);
}
inline Inputs loadInputs(const char* path) {
  std::ifstream f(path);
  if (!f) throw std::runtime_error(std::string("입력값 파일을 열 수 없음: ") + path);
  Inputs in;
  std::string line;
  while (std::getline(f, line)) {
    line = trim(line);
    if (line.empty() || line[0] == '#') continue;
    std::vector<std::string> c;
    size_t p = 0;
    for (size_t q; c.size() < 4 && (q = line.find('|', p)) != std::string::npos; p = q + 1) c.push_back(trim(line.substr(p, q - p)));
    c.push_back(trim(line.substr(p)));
    char* end = nullptr;
    double x = c.size() == 5 ? strtod(c[1].c_str(), &end) : 0;
    bool src = c.size() == 5 && (c[3] == "실측" || c[3] == "자료" || c[3] == "임시" || c[3] == "기준");
    if (!src || c[1].empty() || *end || !isfinite(x) || in.v.count(c[0])) throw std::runtime_error("입력값 줄이 잘못됨: " + line);
    in.rows.push_back({c[0], c[1], c[2], c[3], c[4]});
    in.v[c[0]] = x;
  }
  return in;
}
/** 걸음, 방향, 인지 오차를 모두 없앤 입력값. 시험과 민감도의 기준 */
inline Inputs noErrors(Inputs in) {
  for (const char* k : {"stride_person_sd", "stride_step_sd", "return_ratio_sd", "veer_step_sd", "miss_entry", "miss_return", "extra_step",
                        "mount_deg", "session_deg_sd", "drift_deg_min_sd", "heading_noise_sd", "react_s", "react_sd", "turn_error_sd"})
    in.v.at(k) = 0;
  in.v.at("return_ratio") = 1;
  in.v.at("recognition") = 1;
  in.v.at("stride_mean") = cfg::STEP_LENGTH_M;
  return in;
}

// ---------------- 건물: 축에 나란한 네모들을 합친 것이 걸을 수 있는 바닥이다 ----------------
struct Rect { double x0, y0, x1, y1; };
struct Pt { double x, y; };
struct Building {
  std::vector<Rect> floor;
  std::vector<Pt> path;  // 진입 때 눈으로 보고 걷는 길
  Rect block{0, 0, 0, 0};
  double corner2X = 0, cornerY = 0;
};
/** k: 길이 배율. 복도 너비는 그대로 두고 복도 길이만 바꾼다. roomA: 막다른 방에 들렀다 나오는 진입 */
inline Building makeBuilding(double k, bool roomA) {
  const double y = 12 * k, x = 21 * k, by = y - 8 * k;
  Building b;
  b.floor = {{-1, -1, 1, y + 1}, {-1, y - 1, x + 1, y + 1},                                   // 복도 1, 복도 2·3
             {x - 1, by + 4, x + 1, y + 1}, {x - .6, by + 2, x + .6, by + 5}, {x - 3, by - 2.5, x + 3, by + 3}};  // 통로, 문, 방B
  if (k == 1) { b.floor.push_back({8.4, 9, 9.6, 12}); b.floor.push_back({7, 5, 11, 10}); }     // 방A의 문, 방A
  b.path = {{0, y}};
  if (roomA) for (Pt p : {Pt{9, y}, Pt{9, 7}, Pt{9, y}}) b.path.push_back(p);
  b.path.push_back({x, y});
  b.path.push_back({x, by});
  b.block = {4, y - 1, 5, y + 1};  // 장면 5에서 막히는 자리
  b.corner2X = x;
  b.cornerY = y;
  return b;
}

struct World {
  Building b;
  bool walls = true, blocked = false;
  double r = 0.25;
  bool free(double x, double y) const {
    if (!walls) return true;
    if (blocked && x > b.block.x0 - r && x < b.block.x1 + r && y > b.block.y0 - r && y < b.block.y1 + r) return false;
    for (const Rect& f : b.floor)
      if (x >= f.x0 + r && x <= f.x1 - r && y >= f.y0 + r && y <= f.y1 - r) return true;
    return false;
  }
};

// ---------------- 가상 사람 ----------------
struct Percept {
  uint8_t vib = 0;       // 지금 울리는 모터
  double turned = 0;     // 방금 벽을 따라 저절로 돌아간 각도
  bool front = false;    // 정면이 막힘
  bool felt = false;     // 더듬기 결과가 들어옴
  double opening = NAN;  // 더듬어 찾은 열린 곳(왼쪽 -, 오른쪽 +, m). 없으면 NAN
};
struct Action { double turn = 0, side = 0; bool walk = false, grope = false; };
struct PersonTraits { double recognition, react, reactSd, turnErrorSd, turnRate, gropeS; bool canGrope; };

class Person {
 public:
  Person(PersonTraits t, Rng r) : t_(t), r_(r) {}
  Action act(const Percept& p) {
    clock_ += DT / 1000.0;
    if (p.turned != 0) { left_ = 0; for (Pulse& q : pulses_) q.turned += p.turned; }
    // 모터 하나가 새로 울리면 방향 신호로 느낀다. 잘못 느끼면 대개 바로 옆 모터로 안다 [임시]
    if (p.vib && p.vib != vib_ && !(p.vib & (p.vib - 1))) {
      int k = 0;
      while (!(p.vib >> k & 1)) k++;
      double miss = r_.u(), which = r_.u(), late = r_.n();
      if (miss >= t_.recognition) k += which < .4 ? 1 : which < .8 ? 7 : 2 + (int)((which - .8) * 25);
      double at = clock_ + fmax(0, t_.react + t_.reactSd * late);
      pulses_.push_back({at, wrap((k % 8) * 45.0), 0});
    }
    vib_ = p.vib;
    for (size_t i = 0; i < pulses_.size();) {
      if (pulses_[i].at > clock_) { i++; continue; }
      double err = r_.n() * t_.turnErrorSd;
      left_ = wrap(pulses_[i].want - pulses_[i].turned) + (pulses_[i].want == 0 ? 0 : err);
      pulses_.erase(pulses_.begin() + i);
      moving_ = true;
      waiting_ = false;
    }
    Action a;
    if (p.front && moving_ && !waiting_ && gropeEnd_ < 0) {
      if (t_.canGrope) gropeEnd_ = clock_ + t_.gropeS;
      else waiting_ = true;
    }
    if (gropeEnd_ >= 0) {  // 더듬는 동안은 제자리
      if (p.felt) {
        gropeEnd_ = -1;
        if (isnan(p.opening)) waiting_ = true;  // 다음 진동을 기다린다
        else a.side = p.opening;
      } else if (clock_ >= gropeEnd_) a.grope = true;
      return a;
    }
    if (fabs(left_) > 1e-9) {
      double m = t_.turnRate * DT / 1000.0;
      a.turn = fmax(-m, fmin(m, left_));
      left_ -= a.turn;
      for (Pulse& q : pulses_) q.turned += a.turn;
    }
    a.walk = moving_ && !waiting_ && fabs(left_) < 10;
    return a;
  }

 private:
  struct Pulse { double at, want, turned; };
  PersonTraits t_;
  Rng r_;
  std::vector<Pulse> pulses_;
  double clock_ = 0, left_ = 0, gropeEnd_ = -1;
  uint8_t vib_ = 0;
  bool moving_ = false, waiting_ = false;
};

// ---------------- 조건, 결과, 기록 ----------------
enum class Outage { NONE, STRAIGHT, CORNER };
struct Cond {
  bool roomA = false, walls = true, grope = true, calibrated = true, snap = true, block = false;
  double scale = 1, outageS = 0;
  Outage outage = Outage::NONE;
};
enum class Outcome { SUCCESS, FALSE_ARRIVAL, NOT_ARRIVED };
struct Result {
  Outcome outcome = Outcome::NOT_ARRIVED;
  const char* reason = "";  // arrived, stuck, timeout, blocked
  double x = 0, y = 0, dist = 0, estErr = 0, returnWalked = 0, entryWalked = 0;
  bool within = false, outageHappened = false, eventHappened = true;  // eventHappened: 장면 4의 끊김, 장면 5의 BLOCK이 실제로 일어남
  float stepLen = 0, headOff = 0;
};
struct Frame { uint32_t t; double x, y, h, ex, ey; };
struct Line { uint32_t t; std::string s; };
struct Trace {
  std::vector<Frame> frames;
  std::vector<Line> lines, events;
  std::vector<std::pair<Percept, Action>> person;
};

/** 채점: 벨트의 도착 알림과 진짜 거리를 둘 다 본다 */
inline Outcome grade(bool beltArrived, double trueDist, double limit) {
  return !beltArrived ? Outcome::NOT_ARRIVED : trueDist <= limit ? Outcome::SUCCESS : Outcome::FALSE_ARRIVAL;
}

inline Trace*& traceNow() { static thread_local Trace* t = nullptr; return t; }
inline uint32_t& clockNow() { static thread_local uint32_t t = 0; return t; }
inline void onLog(const char* s) {
  if (traceNow() && strncmp(s, "HEAD,", 5) && strncmp(s, "COMEBACK", 8)) traceNow()->lines.push_back({clockNow(), s});
}
inline void onMotor(uint8_t, bool) {}

class Runner {
 public:
  Runner(const Cond& c, const Inputs& in, uint64_t run, Trace* tr)
      : c_(c), in_(in), tr_(tr), body_((uint64_t)in["seed"], run, 1), det_((uint64_t)in["seed"], run, 2), sens_((uint64_t)in["seed"], run, 3),
        who_((uint64_t)in["seed"], run, 4), run_(run) {
    w_.b = makeBuilding(c.scale, c.roomA);
    w_.walls = c.walls;
    w_.r = in["body_radius_m"];
    stride_ = fmax(.35, in["stride_mean"] + in["stride_person_sd"] * who_.n());
    ratio_ = in["return_ratio"] + in["return_ratio_sd"] * who_.n();
    bias_ = in["mount_deg"] + in["session_deg_sd"] * who_.n();
    drift_ = in["drift_deg_min_sd"] * who_.n();
  }

  Result go() {
    traceNow() = tr_;
    clockNow() = 0;
    k_.begin(onMotor, onLog);
    k_.onCommand("TRACK ON", 0);
    k_.onCommand(c_.snap ? "SNAP ON" : "SNAP OFF", 0);
    if (c_.calibrated) calibrate();
    h_ = 0;
    for (int i = 0; i < 25; i++) tick();
    k_.onCommand("START", t_);
    event("진입 시작");
    enter();
    const uint32_t entryMs = t_;
    event("활동 중");
    for (int i = 0; i < in_["activity_s"] * 1000 / DT; i++) tick();
    if (c_.block) { w_.blocked = true; event("복도 2가 막힘"); }
    res_.entryWalked = walked_;
    walked_ = 0;
    back(entryMs);
    traceNow() = nullptr;
    return res_;
  }

 private:
  void event(const char* s) { if (tr_) tr_->events.push_back({t_, s}); }

  /** 센서 한 줄(20 ms)과 벨트 한 바퀴. main.cpp의 feedImu와 같은 순서. 끊긴 동안은 벨트에 아무것도 넣지 않는다 */
  void tick() {
    t_ += DT;
    clockNow() = t_;
    double m = norm360(h_ + bias_ + drift_ * t_ / 60000.0 + in_["heading_noise_sd"] * sens_.n());
    linked_ = t_ >= outUntil_;
    if (linked_) {
      if (k_.missions() != seen_) { seen_ = k_.missions(); head_.reset(); }
      last_ = (float)m;
      k_.onHeading(last_, t_);
      head_.add(last_);
    }
    k_.tick(t_);
    if (tr_ && t_ % 200 == 0) tr_->frames.push_back({t_, x_, y_, h_, k_.x(), k_.y()});
  }
  void detected() { if (linked_) k_.onStep(head_.onStep(last_, t_), t_); }

  /** 직선을 눈 뜨고 몇 번 걸어 보폭과 방향을 정한다. 계산은 대시보드 보정 패널과 같다(거리 / 감지 걸음, 방향 평균 차이).
   *  앱을 다시 켠 뒤 실제로 쓰므로 session 오차는 따로 뽑는다 */
  void calibrate() {
    Rng r((uint64_t)in_["seed"], run_, 5);
    int n = (int)in_["cal_walks"], count = 0;
    double sum = 0, walked = 0;
    for (int i = 0; i < n; i++) {
      for (double end = walked + in_["cal_distance_m"]; walked < end;) {  // 멈춘 자리까지 줄자로 잰 거리를 쓴다
        walked += fmax(.2, stride_ + in_["stride_step_sd"] * r.n());
        count += r.u() >= in_["miss_entry"];
        count += r.u() < in_["extra_step"];
      }
      sum += in_["mount_deg"] + in_["session_deg_sd"] * r.n();
    }
    char s[48];
    snprintf(s, sizeof s, "STEPLEN %.3f", walked / count);
    k_.onCommand(s, 0);
    snprintf(s, sizeof s, "HEADOFF %.1f", -sum / n);
    k_.onCommand(s, 0);
    res_.stepLen = k_.stepLen();
    res_.headOff = k_.headOff();
  }

  // ---- 몸: 진짜 위치를 바꾸는 곳은 여기뿐이다 ----
  /** 이번 20 ms 동안 d(m)만큼 앞으로. 비스듬한 벽이면 벽을 따라가고, 정면이면 멈춘다 */
  bool advance(double d, Percept& p) {
    double s = sin(h_ * kPi / 180), c = cos(h_ * kPi / 180);
    if (w_.free(x_ + d * s, y_ + d * c)) { x_ += d * s; y_ += d * c; walked_ += d; return true; }
    bool alongX = fabs(s) > fabs(c);
    double sx = alongX ? (s > 0 ? 1 : -1) : 0, cy = alongX ? 0 : (c > 0 ? 1 : -1);
    double wall = norm360(atan2(sx, cy) * 180 / kPi), off = wrap(wall - h_);
    if (fabs(off) > .5 && w_.free(x_ + d * sx, y_ + d * cy)) {
      h_ = wall;
      p.turned += off;
      x_ += d * sx; y_ += d * cy; walked_ += d;
      return true;
    }
    p.front = true;
    return false;
  }
  /** 걸음 진행. 절반 넘게 움직인 걸음만 벨트가 걸음으로 알아챈다 [임시] */
  void stepping(bool walk, bool returning, Percept& p) {
    if (walk && left_ <= 0) {
      len_ = left_ = fmax(.2, stride_ * (returning ? ratio_ : 1) + in_["stride_step_sd"] * body_.n());
      h_ += in_["veer_step_sd"] * body_.n();
    }
    if (left_ <= 0) return;
    double period = returning ? in_["return_period_s"] : in_["entry_period_s"];
    double d = fmin(left_, len_ * DT / 1000.0 / period);
    bool ok = advance(d, p);  // 내디딘 걸음은 몸을 돌리는 중에도 끝까지 딛는다
    if (ok) left_ -= d;
    if (ok && left_ > 1e-9) return;
    double miss = det_.u(), extra = det_.u();
    if (len_ - left_ > len_ / 2 && miss >= in_[returning ? "miss_return" : "miss_entry"]) {
      detected();
      if (extra < in_["extra_step"]) detected();
    }
    left_ = 0;
  }

  /** 진입: 눈이 보이므로 길을 보고 걷는다 */
  void enter() {
    size_t i = 0;
    while (i < w_.b.path.size()) {
      const Pt& g = w_.b.path[i];
      if (left_ <= 0 && hypot(g.x - x_, g.y - y_) < .45) { i++; continue; }
      double off = wrap(atan2(g.x - x_, g.y - y_) * 180 / kPi - h_), m = in_["turn_rate"] * DT / 1000.0;
      bool turning = left_ <= 0 && fabs(off) > 8;
      if (turning) h_ += fmax(-m, fmin(m, off));
      else if (left_ <= 0) h_ += off;
      Percept p;
      stepping(!turning, false, p);
      if (p.front) {  // 문틀에 걸리면 눈으로 보고 옆으로 비켜 선다(1 cm씩)
        double dx = g.x - x_, dy = g.y - y_;
        if (fabs(dx) > fabs(dy)) y_ += w_.free(x_, y_ + copysign(.01, dy)) ? copysign(.01, dy) : 0;
        else x_ += w_.free(x_ + copysign(.01, dx), y_) ? copysign(.01, dx) : 0;
      }
      tick();
      if (t_ > 600000) throw std::runtime_error("진입이 끝나지 않음");
    }
  }

  /** 복귀: 사람은 진동과 손끝만 쓴다 */
  void back(uint32_t entryMs) {
    PersonTraits tr{in_["recognition"], in_["react_s"], in_["react_sd"], in_["turn_error_sd"], in_["turn_rate"], in_["grope_s"], c_.grope};
    Person man(tr, Rng((uint64_t)in_["seed"], run_, 6));
    k_.onCommand("RETURN", t_);
    event("복귀 시작");
    const uint32_t t0 = t_;
    double ax = x_, ay = y_, side = 0;
    uint32_t at = t_, sideAt = 0;
    Percept p;
    while (k_.phase() == Phase::RETURNING) {
      // 장면 진행(관찰자): 진짜 위치를 보고 끊김과 BLOCK 시점을 정한다. 가상 사람에게는 알려 주지 않는다
      if (c_.outage != Outage::NONE && !res_.outageHappened) {
        double left = w_.b.corner2X - x_;
        bool hit = c_.outage == Outage::STRAIGHT ? left > 6 * c_.scale
                                                 : hypot(left, w_.b.cornerY - y_) < 2 && k_.guideDir() >= 5 && k_.guideDir() <= 7;
        if (hit) { res_.outageHappened = true; outUntil_ = t_ + (uint32_t)(c_.outageS * 1000); event("통신 끊김"); reconnect_ = true; }
      }
      if (reconnect_ && t_ >= outUntil_) { reconnect_ = false; event("통신 다시 연결"); }
      if (hypot(x_ - ax, y_ - ay) > .5) { ax = x_; ay = y_; at = t_; }
      // 관찰자는 막힌 자리 앞(1.5 m 안)에서 멈춘 것을 봤을 때만 보낸다. 다른 곳에서 멈추면 그냥 미도착이다
      if (c_.block && t_ - at >= in_["s5_observer_s"] * 1000 && x_ < w_.b.block.x1 + 1.5 && y_ > w_.b.block.y0) { event("관찰자가 BLOCK 전송"); k_.onCommand("BLOCK", t_); break; }
      if (t_ - at >= in_["stall_s"] * 1000) { res_.reason = "stuck"; break; }
      if (t_ - t0 >= in_["timeout_ratio"] * entryMs) { res_.reason = "timeout"; break; }

      p.vib = k_.belt().outputMask();
      Action a = man.act(p);
      if (tr_) tr_->person.push_back({p, a});
      p = Percept();
      if (a.grope) { p.felt = true; p.opening = feel(); }
      if (a.side != 0) { side = a.side; sideAt = t_; }
      if (side != 0) {  // 벽을 짚고 옆걸음 35 cm/s. 몸 방향은 그대로
        double d = fmax(-.35 * DT / 1000, fmin(.35 * DT / 1000, side)), rad = (facing() + 90) * kPi / 180;
        if (w_.free(x_ + d * sin(rad), y_ + d * cos(rad))) { x_ += d * sin(rad); y_ += d * cos(rad); walked_ += fabs(d); side -= d; }
        else side = 0;
        if (fabs(side) < 1e-9 || t_ - sideAt >= 1000) { sideAt = t_; if (det_.u() < in_["shuffle_detect"]) detected(); if (fabs(side) < 1e-9) side = 0; }
      } else {
        h_ += a.turn;
        stepping(a.walk, true, p);
      }
      tick();
    }
    const bool arrived = k_.phase() == Phase::ARRIVED;
    if (arrived) { res_.reason = "arrived"; event("벨트가 도착을 알림"); }
    else if (k_.phase() == Phase::NO_ROUTE) { res_.reason = "blocked"; event("복귀 경로 없음"); }
    else event("미도착으로 끝냄");
    if (c_.outage != Outage::NONE) res_.eventHappened = res_.outageHappened;
    if (c_.block) res_.eventHappened = k_.phase() == Phase::NO_ROUTE;
    res_.x = x_; res_.y = y_;
    res_.dist = hypot(x_, y_);
    res_.estErr = hypot(x_ - k_.x(), y_ - k_.y());
    res_.returnWalked = walked_;
    res_.outcome = grade(arrived, res_.dist, in_["success_m"]);
    res_.within = arrived && res_.dist <= in_["within_m"];
    if (tr_) for (int i = 0; i < 3000 / (int)DT; i++) tick();  // 마지막 진동까지 보여 준다. 사람은 멈춰 있다
  }

  /** 마주 보는 벽의 방향. 벽은 모두 축에 나란하므로 몸 방향에서 가장 가까운 축이다 */
  double facing() const { return round(h_ / 90) * 90; }

  /** 손으로 더듬기: 벽을 따라 좌우 grope_m 안에서, 옆으로 갈 수 있고 그 자리에서 앞이 50 cm 비어 있는 가장 가까운 곳 */
  double feel() {
    double s = sin(facing() * kPi / 180), c = cos(facing() * kPi / 180);
    bool ok[2] = {true, true};
    int first = body_.u() < .5 ? 0 : 1;
    for (double d = .05; d <= in_["grope_m"] + 1e-9; d += .05)
      for (int j = 0; j < 2; j++) {
        int e = (first + j) % 2;
        double g = e ? d : -d, x = x_ + g * c, y = y_ - g * s;
        if (!ok[e] || !(ok[e] = w_.free(x, y))) continue;
        bool open = true;
        for (double f = .05; f <= .5; f += .05) open = open && w_.free(x + f * s, y + f * c);
        if (open) return g;
      }
    return NAN;
  }

  Cond c_;
  const Inputs& in_;
  Trace* tr_;
  Rng body_, det_, sens_, who_;
  uint64_t run_;
  World w_;
  Controller k_;
  StepHeading head_;
  Result res_;
  double x_ = 0, y_ = 0, h_ = 0, stride_, ratio_, bias_, drift_, left_ = 0, len_ = 0, walked_ = 0;
  uint32_t t_ = 0, outUntil_ = 0, seen_ = 0;
  float last_ = 0;
  bool linked_ = true, reconnect_ = false;
};

inline Result simulate(const Cond& c, const Inputs& in, uint64_t run, Trace* tr = nullptr) { return Runner(c, in, run, tr).go(); }

}  // namespace sim
