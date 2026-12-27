// 시뮬레이터 시험. 빌드와 실행은 run.sh
#include <fstream>
#include <sstream>
#include "sensor_log.h"
using namespace sim;

static int fails = 0;
#define CHECK(cond, ...) do { bool ok_ = (cond); printf("  [%s] ", ok_ ? "PASS" : "FAIL"); printf(__VA_ARGS__); puts(""); fails += !ok_; } while (0)

static Cond scene(int n, bool assist = false) {
  Cond c;
  c.assist = assist;
  if (n == 2) c.roomA = true;
  if (n == 4) { c.outage = Outage::CORNER; c.outageS = 15; }
  if (n == 5) c.block = true;
  return c;
}
static bool same(const Trace& a, const Trace& b) {
  if (a.frames.size() != b.frames.size() || a.lines.size() != b.lines.size()) return false;
  for (size_t i = 0; i < a.frames.size(); i++) if (memcmp(&a.frames[i].x, &b.frames[i].x, 5 * sizeof(double))) return false;
  for (size_t i = 0; i < a.lines.size(); i++) if (a.lines[i].s != b.lines[i].s) return false;
  return true;
}
/** 진짜 위치가 걸을 수 있는 바닥 밖으로 나가거나, 200 ms 사이에 벽을 건너뛰었는지 */
static int wallBreaks(const Trace& t, const Cond& c) {
  World w;
  w.b = makeBuilding(c.scale, c.roomA);
  int bad = 0;
  for (size_t i = 1; i < t.frames.size(); i++) {
    const Frame &a = t.frames[i - 1], &b = t.frames[i];
    if (!w.free(b.x, b.y) || hypot(b.x - a.x, b.y - a.y) > .5) bad++;
    if (c.block && b.x > w.b.block.x0 && b.x < w.b.block.x1 && b.y > 11 && a.x > w.b.block.x1) bad++;
  }
  return bad;
}

/** 시험용 센서 자료: 북쪽으로 n걸음, 동쪽으로 n걸음. 폰을 눕혀 든 자세의 회전 벡터 */
static std::string fakeCsv(int n, double grvShift) {
  std::ostringstream o;
  o.precision(17);
  o << "t_ns,type,v0,v1,v2,v3\n";
  const int still = 250, per = 30;  // 5초 정지, 한 걸음 0.6초
  for (int i = 0; i < still + 2 * n * per + 50; i++) {
    long long t = 5000000000000LL + i * 20000000LL;
    int w = i - still;
    bool walk = w >= 0 && w < 2 * n * per;
    double g = walk ? 1 + .45 * sin(2 * kPi * w / per) : 1, deg = walk && w >= n * per ? 90 : 0;
    auto rv = [&](const char* k, double d) { o << t << "," << k << ",0.0,0.0," << sin(-d * kPi / 360) << "," << cos(-d * kPi / 360) << "\n"; };
    o << t << ",acc,0.0,0.0," << g * 9.80665 << ",\n";
    rv("rv", deg);
    rv("grv", deg + grvShift);
  }
  return o.str();
}

/** 펌웨어의 feedImu를 글자 그대로 옮긴 것. 아래 [10]에서 main.cpp와 글자가 같은지도 본다 */
#define FEED_IMU \
  static uint32_t seenMission = 0; \
  if (ctrl.missions() != seenMission) { seenMission = ctrl.missions(); stepHead.reset(); } \
  ctrl.onHeading(head, now); \
  stepHead.add(head); \
  if (stepDet.update(acc, now)) ctrl.onStep(stepHead.onStep(head, now), now);
#define TEXT_(...) #__VA_ARGS__
#define TEXT(...) TEXT_(__VA_ARGS__)
struct FixedStep { bool on = false; bool update(float, uint32_t) { return on; } };
static std::string squeeze(std::string s) { s.erase(std::remove_if(s.begin(), s.end(), [](char c) { return isspace((unsigned char)c); }), s.end()); return s; }
/** 기록한 센서 값을 펌웨어 순서로 다시 넣어 벨트가 낸 줄을 돌려준다 */
static std::vector<Line> asFirmware(const Trace& t, bool assist) {
  Trace out;
  traceNow() = &out;
  clockNow() = 0;
  Controller ctrl;
  StepHeading stepHead;
  FixedStep stepDet;
  ctrl.begin(onMotor, onLog);
  for (const char* c : {"TRACK ON", "SNAP ON"}) ctrl.onCommand(c, 0);
  if (assist) ctrl.onCommand("ASSIST ON", 0);
  auto feedImu = [&](float acc, float head, uint32_t now) { FEED_IMU };
  size_t e = 0;
  for (const Imu& s : t.imu) {
    for (; e < t.events.size() && t.events[e].t < s.t; e++) {
      clockNow() = t.events[e].t;
      if (t.events[e].s == "진입 시작") ctrl.onCommand("START", t.events[e].t);
      if (t.events[e].s == "복귀 시작") ctrl.onCommand("RETURN", t.events[e].t);
    }
    clockNow() = s.t;
    stepDet.on = s.step;
    if (s.linked) feedImu(0, s.deg, s.t);
    ctrl.tick(s.t);
  }
  traceNow() = nullptr;
  return out.lines;
}
static std::string js(const std::string& s) { return "\"" + s + "\""; }
static std::string js(double v) { char b[32]; snprintf(b, sizeof b, "%.17g", v); return isnan(v) ? "null" : b; }

int main(int argc, char** argv) {
  const Inputs in = loadInputs("simulator/inputs.txt"), zero = noErrors(in);

  puts("[1] 오차가 없으면 장면마다 출발점에 도착한다");
  for (int n = 1; n <= 5; n++) {
    Cond c = scene(n);
    c.outage = Outage::NONE;  // 장면 4와 5는 방해를 뺀 같은 조건
    c.block = false;
    c.walls = false;  // 기존 안내는 벽을 어느 쪽으로 더듬느냐는 우연에 갈리므로 벽 없이 본다
    Result r = simulate(c, zero, 0);
    CHECK(r.outcome == Outcome::SUCCESS, "장면 %d, 벽 없음: %s, 진짜 거리 %.2f m", n, r.reason, r.dist);
    c.walls = c.assist = true;
    int ok = 0;
    for (int i = 0; i < 100; i++) ok += simulate(c, zero, i).outcome == Outcome::SUCCESS;
    CHECK(ok == 100, "장면 %d, 개선 안내: 100회 중 %d회 성공", n, ok);
  }

  puts("[2] 방해를 넣으면 그 일이 실제로 일어난다");
  {
    Result cut = simulate(scene(4), zero, 0), block = simulate(scene(5), zero, 0);
    CHECK(cut.outageHappened, "장면 4: 끊김이 일어남 (%s, %.2f m)", cut.reason, cut.dist);
    CHECK(!strcmp(block.reason, "blocked") && block.outcome == Outcome::NOT_ARRIVED, "장면 5: BLOCK 뒤 복귀 경로 없음, 실패로 셈");
    Trace t;
    simulate(scene(4), zero, 0, &t);
    uint32_t a = 0, b = 0;
    int steps = 0;
    for (const Line& e : t.events) { if (e.s == "통신 끊김") a = e.t; if (e.s == "통신 다시 연결") b = e.t; }
    for (const Line& l : t.lines) steps += !l.s.compare(0, 5, "STEP,") && l.t > a && l.t < (b ? b : a + 15000);
    CHECK(a && steps == 0, "장면 4: 끊긴 동안 벨트가 걸음을 하나도 받지 않음");
  }

  puts("[3] 같은 난수면 같은 결과, 다른 난수면 다른 결과");
  for (int n = 1; n <= 5; n++) {
    Trace a, b, d;
    simulate(scene(n), in, 7, &a); simulate(scene(n), in, 7, &b); simulate(scene(n), in, 8, &d);
    CHECK(same(a, b) && !same(a, d), "장면 %d", n);
  }

  puts("[4] 보정 전과 후는 같은 사람이 똑같이 들어간다");
  {
    Cond c, z;
    z.calibrated = false;
    Trace a, b;
    simulate(c, in, 3, &a); simulate(z, in, 3, &b);
    bool ok = true;
    for (size_t i = 0; i < a.frames.size() && a.frames[i].t < a.events[2].t; i++) ok = ok && a.frames[i].x == b.frames[i].x && a.frames[i].y == b.frames[i].y;
    CHECK(ok && a.events[2].s == "복귀 시작", "복귀 전까지 진짜 경로가 같음");
  }

  puts("[5] 가상 사람은 벽과 막힌 길을 통과하지 않는다");
  for (int n = 1; n <= 5; n++) {
    int bad = 0, seen = 0;
    for (int r = 0; r < 120; r++) { const Cond c = scene(n, r % 2); Trace t; simulate(c, in, r / 2, &t); bad += wallBreaks(t, c); seen += (int)t.frames.size(); }
    CHECK(bad == 0, "장면 %d: 기존·개선 안내 60회씩, 위치 %d개", n, seen);
  }
  {
    Cond c;
    c.walls = false;
    int bad = 0;
    for (int r = 0; r < 20; r++) { Trace t; simulate(c, in, r, &t); bad += wallBreaks(t, c); }
    CHECK(bad > 0, "이 검사는 벽을 끄면 실제로 걸린다(%d개)", bad);
  }

  puts("[6] 가상 사람은 진동과 손끝만 쓴다");
  // Person은 Percept 말고는 받는 것이 없다. 기록해 둔 Percept만 새 사람에게 주었을 때 똑같이 움직이면,
  // 진짜 위치, 지도, 벨트의 추정 위치가 판단에 들어가지 않은 것이다
  for (bool assist : {false, true}) for (int n = 1; n <= 5; n++) {
    Trace t;
    simulate(scene(n, assist), in, 11, &t);
    PersonTraits tr{in["recognition"], in["react_s"], in["react_sd"], in["turn_error_sd"], in["turn_rate"], in["grope_s"], true};
    Person twin(tr, Rng((uint64_t)in["seed"], 11, 6));
    bool ok = !t.person.empty();
    for (auto& p : t.person) {
      Action a = twin.act(p.first);
      ok = ok && a.turn == p.second.turn && a.side == p.second.side && a.walk == p.second.walk && a.grope == p.second.grope;
    }
    CHECK(ok, "장면 %d, %s 안내: 판단 %zu번이 모두 같음", n, assist ? "개선" : "기존", t.person.size());
  }
  {
    PersonTraits tr{1, .5, 0, 0, 90, 2, true};
    Person p(tr, Rng(1, 1, 1));
    bool still = true;
    for (int i = 0; i < 500; i++) { Action a = p.act(Percept()); still = still && !a.walk && a.turn == 0; }
    CHECK(still, "진동이 없으면 움직이지 않음");
  }

  puts("[7] 채점은 벨트의 도착 알림만 믿지 않는다");
  CHECK(grade(true, 1.5, 1.5) == Outcome::SUCCESS, "알림 + 1.5 m = 성공");
  CHECK(grade(true, 1.51, 1.5) == Outcome::FALSE_ARRIVAL, "알림 + 1.51 m = 잘못된 도착");
  CHECK(grade(false, 0, 1.5) == Outcome::NOT_ARRIVED, "출발점에 서 있어도 알림이 없으면 미도착");
  {
    Cond c;
    c.walls = false;
    Inputs s = zero;
    s.v["slow_ratio"] = 1;  // 보정 때는 몰랐던 변화
    s.v["return_ratio"] = .8;
    Result r = simulate(c, s, 0);
    CHECK(!strcmp(r.reason, "arrived") && r.outcome == Outcome::FALSE_ARRIVAL, "보폭이 20%% 짧으면 벨트는 도착이라 하지만 %.2f m 떨어져 있어 실패", r.dist);
  }

  {
    cal::Test slow{{"TESTSUM,s,steps=20,x=0.00,y=10.01,head=0.0,dist=10.01,steplen=0.700,headoff=0.0,snap=0"}, .6 * (1 + 19 * .7), 0};
    CHECK(fabs(cal::analyze(slow).stepLen - .6) < .001, "느린 걸음을 줄여 센 보정 시험도 원래 보폭 0.60 m를 얻음");
  }

  puts("[8] 입력값 파일");
  {
    std::ofstream("simulator/build/bad.txt") << "runs | 많이 | 회 | 임시 | x\n";
    bool threw = false;
    try { loadInputs("simulator/build/bad.txt"); } catch (const std::exception&) { threw = true; }
    CHECK(threw, "숫자가 아닌 값은 거절");
    bool measured = false;
    for (const Input& r : in.rows) measured = measured || r.source == "실측";
    CHECK(!measured, "지금은 실측 값이 없음(실측을 넣으면 이 줄과 [가정 포함] 표시를 함께 다시 본다)");
  }

  puts("[9] 센싱 폰 로그 재생: 시험용으로 만든 자료(실측 아님)");
  {
    std::istringstream f(fakeCsv(10, 37) + "50099999");  // 끝이 잘린 줄
    LogReplay r = replaySensorLog(f, {{4, "START"}, {17.5, "RETURN"}});
    CHECK(r.steps == 20, "20걸음 중 %d걸음 감지", r.steps);
    // 벨트는 직전 두 걸음의 방향을 평균하므로 꺾은 직후 한두 걸음은 늦게 돈다: 많아야 한 걸음은 그대로 북쪽, 한 걸음은 45도(0.70 + 0.49 m)
    CHECK(fabs(r.x - 7) < 1.2 && fabs(r.y - 7) < 1.2, "북 7 m, 동 7 m 근처 (%.2f, %.2f). 시작 정렬이 37도 차이를 없앰", r.x, r.y);
    CHECK(r.badRows == 1, "잘린 줄은 건너뜀");
    bool ret = false, dir = false;
    for (const Line& l : r.lines) { ret = ret || !l.s.compare(0, 15, "PHASE,RETURNING"); dir = dir || !l.s.compare(0, 6, "GUIDE,"); }
    CHECK(ret && dir, "RETURN 뒤 방향 안내가 나옴");
    bool threw = false;
    try { std::istringstream g("time,x\n1,2\n"); replaySensorLog(g, {}); } catch (const std::exception&) { threw = true; }
    CHECK(threw, "머리줄이 다르면 거절");
    CHECK(fabs(forwardDeg(0, 0, sin(-kPi / 4), cos(-kPi / 4)) - 90) < 1e-6 && isnan(forwardDeg(sin(-kPi / 8), 0, 0, cos(-kPi / 8))) , "몸 정면 방향: 눕힌 폰의 동쪽 90도, 정할 수 없는 자세는 NaN");
  }

  puts("[10] 벨트에 넣는 순서가 펌웨어와 같다");
  {
    std::ifstream f("firmware/src/main.cpp");
    std::stringstream b;
    b << f.rdbuf();
    std::string src = b.str(), body;
    size_t a = src.find("void feedImu("), z = src.find("\n}", a);
    if (a != std::string::npos) { a = src.find('{', a) + 1; body = src.substr(a, z - a); }
    CHECK(!body.empty() && squeeze(body) == squeeze(TEXT(FEED_IMU)), "비교에 쓰는 feedImu가 firmware/src/main.cpp와 글자까지 같음");
    for (bool assist : {false, true}) for (int n : {1, 4}) {
      Cond c = scene(n, assist);
      c.calibrated = false;
      int diff = 0, lines = 0;
      for (int r = 0; r < 20; r++) {
        Trace t;
        simulate(c, in, r, &t);
        std::vector<Line> fw = asFirmware(t, assist);
        lines += (int)fw.size();
        diff += fw.size() != t.lines.size();
        for (size_t i = 0; i < fw.size() && i < t.lines.size(); i++) diff += fw[i].t != t.lines[i].t || fw[i].s != t.lines[i].s;
      }
      CHECK(!diff && lines > 1000, "장면 %d, %s 안내: 20회, 벨트가 낸 %d줄의 시각과 내용이 펌웨어 순서와 같음", n, assist ? "개선" : "기존", lines);
    }
  }

  puts("[11] 걸음 중복과 통신 끊김이 실제로 일어날 수 있는 시각에만 들어간다");
  {
    Inputs twice = zero;
    twice.v["extra_step"] = 1;
    Trace t;
    simulate(Cond(), twice, 0, &t);
    uint32_t last = 0, least = 1e9;
    int steps = 0;
    for (const Imu& s : t.imu) if (s.step) { if (steps++) least = std::min(least, s.t - last); last = s.t; }
    CHECK(steps > 100 && least >= cfg::STEP_MIN_MS, "모든 걸음을 두 번 세도 간격이 %u ms 아래로 내려가지 않음(%d걸음)", least, steps);
    Trace o;
    uint32_t a = 0, b = 0;
    for (int r = 0; r < 50 && !b; r++) {  // 끊긴 채로 끝나지 않은 첫 시험
      o = Trace();
      simulate(scene(4), in, r, &o);
      for (const Line& e : o.events) { if (e.s == "통신 끊김") a = e.t; if (e.s == "통신 다시 연결") b = e.t; }
    }
    bool ok = a && b == a + 15000;
    for (const Imu& s : o.imu) ok = ok && s.linked == !(s.t > a && s.t < b);
    CHECK(ok, "끊긴 바로 다음 센서 값부터 막히고, 다시 연결된 시각부터 들어감");
  }

  puts("[12] 보정 시험");
  {
    Trace z;
    Result r = simulate(Cond(), zero, 0, &z);
    CHECK(fabs(r.stepLen - .7) < .002 && fabs(r.headOff) < .11 && z.tests.size() == 6, "오차가 없으면 STEPLEN %.3f, HEADOFF %.1f", r.stepLen, r.headOff);
    std::vector<std::vector<cal::Test>> people;
    for (int i = 0; i < 6; i++) { Trace t; simulate(Cond(), in, i, &t); people.push_back(t.tests); }
    // 패널이 거절하는 경우: 걸음 누락, 흔들린 방향, 짧은 시험, TESTSUM 없음, 말이 안 되는 보폭
    const cal::Test& g = z.tests[0];
    std::vector<size_t> at;
    for (size_t i = 0; i < g.lines.size(); i++) if (!g.lines[i].compare(0, 5, "STEP,")) at.push_back(i);
    cal::Test gap = g, wild = g, brief = g, noSum = g, far = g;
    gap.lines.erase(gap.lines.begin() + at[5]);
    for (size_t i = 0; i < at.size(); i++) { std::string& l = wild.lines[at[i]]; l = l.substr(0, l.rfind(',') + 1) + (i % 2 ? "25.0" : "335.0"); }
    brief.lines.erase(brief.lines.begin() + at[4], brief.lines.begin() + at.back() + 1);
    noSum.lines.erase(std::remove_if(noSum.lines.begin(), noSum.lines.end(), [](const std::string& l) { return !l.compare(0, 7, "TESTSUM"); }), noSum.lines.end());
    far.distM = 40;
    CHECK(cal::analyze(gap).gapOutliers == 1 && isnan(cal::analyze(wild).headOff) && isnan(cal::analyze(brief).headOff) && isnan(cal::analyze(noSum).stepLen) && isnan(cal::analyze(far).stepLen), "패널이 거절할 시험은 여기서도 거절");
    CHECK(cal::commands(cal::combine({cal::analyze(gap)})).empty(), "남는 시험이 없으면 벨트 값을 바꾸지 않음");
    for (const cal::Test& t : {gap, wild, brief, noSum, far}) people.push_back({g, t});
    people.push_back({gap});
    if (argc > 1) {  // dashboard-web 시험이 같은 줄을 calibration.js로 다시 계산해 견준다
      std::string s = "[";
      for (size_t i = 0; i < people.size(); i++) {
        std::vector<cal::Analysis> all;
        s += std::string(i ? ",\n" : "\n") + "{\"tests\":[";
        for (size_t j = 0; j < people[i].size(); j++) {
          const cal::Test& t = people[i][j];
          cal::Analysis a = cal::analyze(t);
          all.push_back(a);
          s += std::string(j ? "," : "") + "{\"distM\":" + js(t.distM) + ",\"headingDeg\":" + js(t.headingDeg) + ",\"stepLen\":" + js(a.stepLen) + ",\"headOff\":" + js(a.headOff) + ",\"gapOutliers\":" + std::to_string(a.gapOutliers) + ",\"lines\":[";
          bool first = true;
          for (const std::string& l : t.lines) if (!l.compare(0, 4, "STEP") || !l.compare(0, 7, "TESTSUM")) { s += (first ? "" : ",") + js(l); first = false; }
          s += "]}";
        }
        cal::Combined c = cal::combine(all);
        s += "],\"excluded\":" + std::to_string(c.excluded) + ",\"commands\":[";
        std::vector<std::string> cmd = cal::commands(c);
        for (size_t j = 0; j < cmd.size(); j++) s += (j ? "," : "") + js(cmd[j]);
        s += "]}";
      }
      std::ofstream(argv[1], std::ios::binary) << s << "\n]\n";
    }
  }

  puts("[13] 미도착의 까닭 나누기");
  CHECK(stoppedAt(-.75, 11.4, 3) == 0 && stoppedAt(21, 12.75, 0) == 0 && stoppedAt(5, 11.25, 2) == 1 && stoppedAt(20.3, 9, 3) == 1 && stoppedAt(18.3, 6.7, 0) == 2 &&
        stoppedAt(7.3, 8, 3) == 2 && stoppedAt(.7, 1, 1) == 3 && stoppedAt(.7, 8, 1) == 4, "자리와 가리킨 쪽마다 정한 까닭");

  puts("[14] 개선 안내(ASSIST)");
  {
    // 북쪽 10걸음, 동쪽 20걸음을 기록하고 되돌아가다 west걸음 뒤에 멈춘다. 멈춘 뒤 ms 동안 벨트가 낸 줄
    auto stopAfter = [](int west, uint32_t ms, bool assist, bool turned = true) {
      Trace out;
      traceNow() = &out;
      Controller k;
      uint32_t t = 0;
      auto idle = [&](float h, uint32_t d) { for (uint32_t e = t + d; t < e;) { t += DT; clockNow() = t; k.onHeading(h, t); k.tick(t); } };
      auto walk = [&](float h, int n) { for (int i = 0; i < n; i++) { idle(h, 600); k.onStep(h, t); } };
      k.begin(onMotor, onLog);
      k.onCommand(assist ? "ASSIST ON" : "ASSIST OFF", 0);
      k.onCommand("START", 0);
      walk(0, 10); walk(90, 20);
      k.onCommand("RETURN", t);
      k.onCommand("ASSIST OFF", t);  // 복귀 중에는 거절해야 한다
      walk(270, west);
      out.lines.clear();
      idle(turned ? 270.f : 180.f, ms);
      traceNow() = nullptr;
      std::string s;
      for (const Line& l : out.lines) s += l.s + "\n";
      return s + (k.assistOn() == assist ? "" : "바뀜");
    };
    auto has = [](const std::string& s, const char* w) { return s.find(w) != std::string::npos; };
    CHECK(has(stopAfter(18, 5000, true), "ASSIST,CORNER"), "모퉁이 근처에서 앞을 보고 멈추면 모퉁이로 보고 다음 구간을 안내");
    CHECK(has(stopAfter(8, 5000, true), "ASSIST,PROBE"), "구간 한가운데서 멈추면 옆으로 옮겨 찾게 함");
    CHECK(!has(stopAfter(8, 3000, true), "ASSIST,"), "잠깐(3초) 멈춘 것은 막힘으로 보지 않음");
    CHECK(!has(stopAfter(8, 9000, true, false), "ASSIST,"), "가리킨 쪽을 보고 있지 않으면 막힘으로 보지 않음");
    CHECK(!has(stopAfter(18, 9000, false), "ASSIST,"), "끄면 아무것도 하지 않음");
    CHECK(!has(stopAfter(3, 100, true), "바뀜"), "복귀 중에는 ASSIST OFF를 거절");
    CHECK(!Controller().assistOn(), "벨트 기본값은 꺼짐");
    // 북쪽 10걸음을 기록하고 되돌아가다 back걸음 뒤 stand ms 서 있고, cut ms 끊겼다가, 방향만 after ms 들어온다(걸음 없음)
    auto cutOff = [](int back, uint32_t stand, uint32_t cut, uint32_t after) {
      Trace out;
      traceNow() = &out;
      Controller k;
      uint32_t t = 0;
      auto idle = [&](float h, uint32_t d, bool linked = true) { for (uint32_t e = t + d; t < e;) { t += DT; clockNow() = t; if (linked) k.onHeading(h, t); k.tick(t); } };
      auto walk = [&](float h, int n) { for (int i = 0; i < n; i++) { idle(h, 600); k.onStep(h, t); } };
      k.begin(onMotor, onLog);
      k.onCommand("ASSIST ON", 0);
      k.onCommand("START", 0);
      walk(0, 10);
      k.onCommand("RETURN", t);
      walk(180, back);
      idle(180, stand);
      out.lines.clear();
      idle(180, cut, false);
      idle(180, after);
      traceNow() = nullptr;
      std::string s;
      for (const Line& l : out.lines) s += l.s + "\n";
      return s;
    };
    const std::string stood = cutOff(8, 2000, 10000, 0), passed = cutOff(5, 0, 10000, 1000);
    CHECK(!has(stood, "ARRIVED") && !has(stood, "ASSIST,"), "출발점 근처에 서 있다가 끊기면 도착도 막힘도 짐작하지 않음");
    CHECK(has(passed, "COAST,BEGIN") && has(passed, "COAST,END") && !has(passed, "ARRIVED"), "이어 센 위치만으로는 다시 연결된 순간에도 도착이라 하지 않음");
    CHECK(has(cutOff(5, 0, 10000, 5000), "ARRIVED"), "다시 연결된 뒤 출발점 근처에서 실제로 멈춰 있으면 도착을 알림");
    // 북쪽 10걸음을 기록하고, 돌아올 때 140도로 비스듬히 걸어 옆으로 크게 벗어난다. 그 뒤 then(벨트, 방향으로 걷기, 서 있기)
    auto drift = [](int steps, auto then) {
      Trace out;
      traceNow() = &out;
      Controller k;
      uint32_t t = 0;
      auto idle = [&](float h, uint32_t d) { for (uint32_t e = t + d; t < e;) { t += DT; clockNow() = t; k.onHeading(h, t); k.tick(t); } };
      auto walk = [&](float h, int n) { for (int i = 0; i < n && k.phase() == Phase::RETURNING; i++) { idle(h, 600); k.onStep(h, t); } };
      k.begin(onMotor, onLog);
      k.onCommand("ASSIST ON", 0);
      k.onCommand("START", 0);
      for (int i = 0; i < 10; i++) { idle(0, 600); k.onStep(0, t); }
      k.onCommand("RETURN", t);
      walk(140, steps);
      const bool ok = then(k, walk, idle);
      traceNow() = nullptr;
      return ok;
    };
    auto off = [](const Controller& k) { return hypot(k.x(), k.y()); };
    auto home = [](const Controller& k) { return norm360(atan2(-k.x(), -k.y()) * 180 / kPi); };
    CHECK(drift(14, [&](Controller& k, auto&, auto&) { return off(k) > 5 && fabs(k.y()) < .6 && k.phase() == Phase::RETURNING; }), "출발점 줄에 닿아도 옆으로 5 m 넘게 벗어나 있으면 도착이 아님");
    CHECK(drift(14, [&](Controller& k, auto&, auto& idle) { idle((float)home(k), 5000); return k.phase() != Phase::ARRIVED; }), "그 자리에서 출발점 쪽을 보고 멈춰도 도착이 아님");
    CHECK(drift(11, [&](Controller& k, auto&, auto& idle) { idle(200, 5000); return k.guideDir() != 255 && fabs(k.y()) < 2 && off(k) > 4 && k.phase() != Phase::ARRIVED; }), "출발점 줄 2 m 안에서 멈춰도 옆으로 벗어나 있으면 도착이 아님");
    CHECK(drift(14, [&](Controller& k, auto& walk, auto& idle) {
      idle((float)home(k), 200);
      const bool front = k.guideDir() == 0;
      walk((float)home(k), 12);
      return front && k.phase() == Phase::ARRIVED && off(k) <= cfg::ARRIVE_RADIUS_M;
    }), "벗어난 뒤에는 출발점 쪽을 가리키고, 실제로 가까워져야 도착");
    int told = 0, far = 0;
    for (int n = 1; n <= 4; n++) for (int r = 0; r < 150; r++) {
      Trace t;
      if (strcmp(simulate(scene(n, true), in, r, &t).reason, "arrived")) continue;
      told++;
      far += hypot(t.frames.back().ex, t.frames.back().ey) > cfg::ASSIST_END_STOP_M + .01;
    }
    CHECK(told > 200 && !far, "도착을 알린 %d회 모두 벨트가 계산한 위치가 출발점 %.0f m 안", told, cfg::ASSIST_END_STOP_M);
    int early = 0, coasted = 0;
    for (int r = 0; r < 60; r++) {
      Cond c = scene(4, true);
      c.outage = Outage::STRAIGHT;
      Trace t;
      simulate(c, in, r, &t);
      uint32_t a = 0, b = 0;
      for (const Line& e : t.events) { if (e.s == "통신 끊김") a = e.t; if (e.s == "통신 다시 연결") b = e.t; }
      if (!b) b = a + 15000;
      for (const Line& l : t.lines) {
        const bool cut = a && l.t > a && l.t < b;
        early += cut && (!l.s.compare(0, 13, "PHASE,ARRIVED") || !l.s.compare(0, 5, "STEP,"));
        coasted += cut && !l.s.compare(0, 11, "COAST,BEGIN");
      }
    }
    CHECK(!early && coasted > 30, "끊긴 동안 위치만 이어 세고(%d회), 도착 알림과 STEP 줄은 내지 않음", coasted);
  }

  printf(fails ? "\n%d개 실패\n" : "\nALL PASSED\n", fails);
  return fails != 0;
}
