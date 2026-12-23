// 시뮬레이터 시험. 빌드와 실행은 run.sh
#include <fstream>
#include <sstream>
#include "sensor_log.h"
using namespace sim;

static int fails = 0;
#define CHECK(cond, ...) do { bool ok_ = (cond); printf("  [%s] ", ok_ ? "PASS" : "FAIL"); printf(__VA_ARGS__); puts(""); fails += !ok_; } while (0)

static Cond scene(int n) {
  Cond c;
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

int main() {
  const Inputs in = loadInputs("simulator/inputs.txt"), zero = noErrors(in);

  puts("[1] 오차가 없으면 장면마다 출발점에 도착한다");
  for (int n = 1; n <= 5; n++) {
    Cond c = scene(n);
    c.outage = Outage::NONE;  // 장면 4와 5는 방해를 뺀 같은 조건
    c.block = false;
    Result r = simulate(c, zero, 0);
    CHECK(r.outcome == Outcome::SUCCESS, "장면 %d: %s, 진짜 거리 %.2f m", n, r.reason, r.dist);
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
    for (int r = 0; r < 60; r++) { Trace t; simulate(scene(n), in, r, &t); bad += wallBreaks(t, scene(n)); seen += (int)t.frames.size(); }
    CHECK(bad == 0, "장면 %d: 60회, 위치 %d개", n, seen);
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
  for (int n = 1; n <= 5; n++) {
    Trace t;
    simulate(scene(n), in, 11, &t);
    PersonTraits tr{in["recognition"], in["react_s"], in["react_sd"], in["turn_error_sd"], in["turn_rate"], in["grope_s"], true};
    Person twin(tr, Rng((uint64_t)in["seed"], 11, 6));
    bool ok = !t.person.empty();
    for (auto& p : t.person) {
      Action a = twin.act(p.first);
      ok = ok && a.turn == p.second.turn && a.side == p.second.side && a.walk == p.second.walk && a.grope == p.second.grope;
    }
    CHECK(ok, "장면 %d: 판단 %zu번이 모두 같음", n, t.person.size());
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
    s.v["return_ratio"] = .8;
    Result r = simulate(c, s, 0);
    CHECK(!strcmp(r.reason, "arrived") && r.outcome == Outcome::FALSE_ARRIVAL, "보폭이 20%% 짧으면 벨트는 도착이라 하지만 %.2f m 떨어져 있어 실패", r.dist);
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
    // 벨트는 직전 두 걸음의 방향을 평균하므로 꺾은 직후 한두 걸음은 늦게 돈다
    CHECK(fabs(r.x - 7) < 1.1 && fabs(r.y - 7) < 1.1, "북 7 m, 동 7 m 근처 (%.2f, %.2f). 시작 정렬이 37도 차이를 없앰", r.x, r.y);
    CHECK(r.badRows == 1, "잘린 줄은 건너뜀");
    bool ret = false, dir = false;
    for (const Line& l : r.lines) { ret = ret || !l.s.compare(0, 15, "PHASE,RETURNING"); dir = dir || !l.s.compare(0, 6, "GUIDE,"); }
    CHECK(ret && dir, "RETURN 뒤 방향 안내가 나옴");
    bool threw = false;
    try { std::istringstream g("time,x\n1,2\n"); replaySensorLog(g, {}); } catch (const std::exception&) { threw = true; }
    CHECK(threw, "머리줄이 다르면 거절");
    CHECK(fabs(forwardDeg(0, 0, sin(-kPi / 4), cos(-kPi / 4)) - 90) < 1e-6 && isnan(forwardDeg(sin(-kPi / 8), 0, 0, cos(-kPi / 8))) , "몸 정면 방향: 눕힌 폰의 동쪽 90도, 정할 수 없는 자세는 NaN");
  }

  printf(fails ? "\n%d개 실패\n" : "\nALL PASSED\n", fails);
  return fails != 0;
}
