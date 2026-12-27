// 사용법은 README.md
//   sim run <inputs.txt> <출력 폴더> <벨트 코드 버전>
//   sim rates <inputs.txt> [난수 번호]      기존 안내와 개선 안내의 횟수만 표로
//   sim replay <sensors.csv> <출력.jsonl> [초:명령 ...]
#include <algorithm>
#include <thread>
#include "sensor_log.h"

using namespace sim;

static std::string jstr(const std::string& s) {
  std::string o = "\"";
  for (char c : s) { if (c == '"' || c == '\\') o += '\\'; o += c; }
  return o + "\"";
}
static std::string num(double v, int d = 2) { char b[32]; snprintf(b, sizeof b, "%.*f", d, v); return b; }

struct Batch { std::vector<Result> r; };
static Batch many(const Cond& c, const Inputs& in) {
  Batch b;
  b.r.resize((size_t)in["runs"]);
  std::vector<std::thread> t;  // 시험마다 난수가 따로라 나눠 돌려도 결과가 같다
  for (size_t k = 0; k < 4; k++) t.emplace_back([&, k] { for (size_t i = k; i < b.r.size(); i += 4) b.r[i] = simulate(c, in, i); });
  for (std::thread& x : t) x.join();
  return b;
}
/** 도착 거리 순서에서 q 자리의 시험 번호. 대표 장면을 손으로 고르지 않기 위한 규칙이다.
 *  onlyEvent: 그 장면의 사건(끊김, BLOCK)이 실제로 일어난 시험만 줄 세운다 */
static int rankRun(const Batch& b, double q, bool onlyEvent = false) {
  std::vector<int> id;
  for (size_t i = 0; i < b.r.size(); i++) if (!onlyEvent || b.r[i].eventHappened) id.push_back((int)i);
  if (id.empty()) return 0;
  std::stable_sort(id.begin(), id.end(), [&](int x, int y) { return b.r[x].dist < b.r[y].dist; });
  return id[(size_t)(q * (id.size() - 1))];
}
static std::string stats(const Batch& b, bool points) {
  int where[5] = {0};
  std::vector<double> err;      // 끝났을 때 벨트가 생각한 위치와 진짜 위치의 차이
  std::vector<double> arrived;  // 벨트가 도착을 알린 시험만
  int o[3] = {0}, within = 0, stuck = 0, timeout = 0, blocked = 0, missed = 0;
  std::string pts;
  for (const Result& r : b.r) {
    o[(int)r.outcome]++;
    within += r.within;
    stuck += !strcmp(r.reason, "stuck");
    timeout += !strcmp(r.reason, "timeout");
    blocked += !strcmp(r.reason, "blocked");
    missed += !r.eventHappened;
    err.push_back(r.estErr);
    if (r.where >= 0) where[r.where]++;
    if (r.outcome != Outcome::NOT_ARRIVED) arrived.push_back(r.dist);
    if (points) pts += (pts.empty() ? "[" : ",[") + num(r.x) + "," + num(r.y) + "," + std::to_string((int)r.outcome) + "]";
  }
  std::sort(arrived.begin(), arrived.end());
  std::sort(err.begin(), err.end());
  std::string s = "{\"n\":" + std::to_string(b.r.size()) + ",\"success\":" + std::to_string(o[0]) + ",\"falseArrival\":" + std::to_string(o[1]) +
                  ",\"notArrived\":" + std::to_string(o[2]) + ",\"within3m\":" + std::to_string(within) + ",\"stuck\":" + std::to_string(stuck) +
                  ",\"timeout\":" + std::to_string(timeout) + ",\"blocked\":" + std::to_string(blocked) + ",\"noEvent\":" + std::to_string(missed) +
                  ",\"medianM\":" + num(b.r[rankRun(b, .5)].dist) + ",\"p90M\":" + num(b.r[rankRun(b, .9)].dist) +
                  ",\"arrivedMedianM\":" + (arrived.empty() ? "null" : num(arrived[(arrived.size() - 1) / 2])) +
                  ",\"estErrMedianM\":" + num(err[(err.size() - 1) / 2]);
  if (points) {
    s += ",\"stoppedAt\":[";
    for (int i = 0; i < 5; i++) s += (i ? "," : "") + std::to_string(where[i]);
    s += "],\"points\":[" + pts + "]";
  }
  return s + "}";
}
static const char* outcomeName(Outcome o) { return o == Outcome::SUCCESS ? "success" : o == Outcome::FALSE_ARRIVAL ? "falseArrival" : "notArrived"; }

static void write(const std::string& path, const std::string& s) {
  std::ofstream f(path, std::ios::binary);
  f << s << "\n";
  if (!f) throw std::runtime_error("쓸 수 없음: " + path);
}
static void writeRun(const std::string& path, const std::string& id, const char* pick, const Cond& c, const Inputs& in, int run) {
  Trace t;
  Result r = simulate(c, in, run, &t);
  std::string s = "{\"format\":\"cbh-sim/1\",\"source\":\"sim\",\"evidence\":\"가정 포함\",\"id\":" + jstr(id) + ",\"pick\":" + jstr(pick) + ",\"guide\":" + jstr(c.assist ? "new" : "old") + ",\"run\":" +
                  std::to_string(run) + ",\"outcome\":" + jstr(outcomeName(r.outcome)) + ",\"reason\":" + jstr(r.reason) + ",\"distM\":" + num(r.dist) +
                  ",\"estErrM\":" + num(r.estErr) + ",\"entryM\":" + num(r.entryWalked, 1) + ",\"returnM\":" + num(r.returnWalked, 1) +
                  ",\"stepLen\":" + num(r.stepLen, 3) + ",\"headOff\":" + num(r.headOff, 1) + ",\n\"route\":[";
  for (size_t i = 0; i < t.route.size(); i++) s += std::string(i ? "," : "") + "[" + num(t.route[i].x) + "," + num(t.route[i].y) + "]";
  s += "],\n\"frames\":[";
  for (size_t i = 0; i < t.frames.size(); i++) {
    const Frame& f = t.frames[i];
    s += std::string(i ? "," : "") + "[" + std::to_string(f.t) + "," + num(f.x) + "," + num(f.y) + "," + num(norm360(f.h), 0) + "," + num(f.ex) + "," + num(f.ey) + "]";
  }
  auto list = [&](const char* k, const std::vector<Line>& v) {
    s += std::string("],\n\"") + k + "\":[";
    for (size_t i = 0; i < v.size(); i++) s += std::string(i ? "," : "") + "[" + std::to_string(v[i].t) + "," + jstr(v[i].s) + "]";
  };
  list("events", t.events);
  list("lines", t.lines);
  write(path, s + "]}");
}

struct Variant { const char *id, *label; int scene; Cond c; Inputs in; };
static std::vector<Variant> variants(const Inputs& in) {
  Cond base;
  base.assist = true;  // 개선 안내. 기존 안내는 같은 조건에서 assist만 끈다
  Cond room = base, block = base;
  room.roomA = true;
  block.block = true;
  Inputs s3 = in;
  s3.v["slow_ratio"] = in["return_ratio"];  // 보정 때는 돌아올 때 보폭이 더 짧아질 것을 모른다
  s3.v["return_ratio"] = in["s3_return_ratio"];
  s3.v["miss_return"] = in["s3_miss_return"];
  auto cut = [&](Outage o, const char* k) { Cond c = base; c.outage = o; c.outageS = in[k]; return c; };
  return {{"s1", "기본 복귀", 1, base, in},
          {"s2", "막다른 방 왕복", 2, room, in},
          {"s3", "보폭 변화", 3, base, s3},
          {"s4-straight-short", "직선에서 5초", 4, cut(Outage::STRAIGHT, "s4_short_s"), in},
          {"s4-straight-long", "직선에서 15초", 4, cut(Outage::STRAIGHT, "s4_long_s"), in},
          {"s4-corner-short", "모퉁이에서 5초", 4, cut(Outage::CORNER, "s4_short_s"), in},
          {"s4-corner-long", "모퉁이에서 15초", 4, cut(Outage::CORNER, "s4_long_s"), in},
          {"s5", "막힌 길", 5, block, in}};
}

static Cond oldGuide(Cond c) { c.assist = false; return c; }
/** 같은 사람끼리 견줘 a에서만 성공한 횟수 */
static int onlyIn(const Batch& a, const Batch& b) {
  int n = 0;
  for (size_t k = 0; k < a.r.size(); k++) n += a.r[k].outcome == Outcome::SUCCESS && b.r[k].outcome != Outcome::SUCCESS;
  return n;
}

static int cmdRates(const char* inputs, const char* seed) {
  Inputs in = loadInputs(inputs);
  if (seed) in.v["seed"] = atof(seed);
  puts("장면                | 안내 | 성공 | 잘못된 도착 | 미도착 | 3 m 이내");
  for (const Variant& v : variants(in))
    for (bool on : {false, true}) {
      int o[3] = {0}, within = 0;
      for (const Result& r : many(on ? v.c : oldGuide(v.c), v.in).r) { o[(int)r.outcome]++; within += r.within; }
      printf("%-19s | %s | %4d | %4d | %4d | %4d\n", v.id, on ? "개선" : "기존", o[0], o[1], o[2], within);
    }
  return 0;
}

static int cmdRun(const char* inputs, const std::string& dir, const char* version) {
  const Inputs in = loadInputs(inputs);
  std::string s = "{\"format\":\"cbh-sim-results/1\",\"source\":\"sim\",\"evidence\":\"가정 포함\",\"coreTree\":" + jstr(version) + ",\n\"inputs\":[";
  for (size_t i = 0; i < in.rows.size(); i++) {
    const Input& r = in.rows[i];
    s += std::string(i ? ",\n" : "") + "{\"key\":" + jstr(r.key) + ",\"value\":" + r.value + ",\"unit\":" + jstr(r.unit) + ",\"source\":" + jstr(r.source) + ",\"note\":" + jstr(r.note) + "}";
  }
  const Building b = makeBuilding(1, true);
  auto rect = [](const Rect& f) { return "[" + num(f.x0) + "," + num(f.y0) + "," + num(f.x1) + "," + num(f.y1) + "]"; };
  s += "],\n\"building\":{\"floor\":[";
  for (size_t i = 0; i < b.floor.size(); i++) s += (i ? "," : "") + rect(b.floor[i]);
  s += "],\"block\":" + rect(b.block) + "},\n\"variants\":[";

  const std::vector<Variant> vs = variants(in);
  std::string calibration;
  for (size_t i = 0; i < vs.size(); i++) {
    const Variant& v = vs[i];
    Cond before = v.c;
    before.calibrated = false;
    Batch a = many(v.c, v.in), z = many(before, v.in);
    if (!i) {  // 보정 시험은 모든 장면에서 같다
      int out = 0, none = 0;
      for (const Result& r : a.r) { out += r.calExcluded; none += r.calNoLen || r.calNoHead; }
      calibration = "{\"walks\":" + std::to_string(a.r.size() * (size_t)(in["cal_walks"] + in["cal_slow_walks"])) + ",\"excluded\":" + std::to_string(out) + ",\"noValue\":" + std::to_string(none) + "}";
    }
    const Batch oa = many(oldGuide(v.c), v.in), oz = many(oldGuide(before), v.in);
    s += std::string(i ? ",\n" : "") + "{\"id\":" + jstr(v.id) + ",\"label\":" + jstr(v.label) + ",\"scene\":" + std::to_string(v.scene) + ",\"after\":" + stats(a, true) +
         ",\"before\":" + stats(z, false) + ",\"oldAfter\":" + stats(oa, true) + ",\"oldBefore\":" + stats(oz, false) +
         ",\"gained\":" + std::to_string(onlyIn(a, oa)) + ",\"lost\":" + std::to_string(onlyIn(oa, a)) +
         ",\"calGained\":" + std::to_string(onlyIn(a, z)) + ",\"calLost\":" + std::to_string(onlyIn(z, a)) + "}";
    for (auto& p : {std::make_pair("median", .5), std::make_pair("p90", .9)}) {  // 기존 안내는 같은 사람(같은 번호)의 시험이다
      const int run = rankRun(a, p.second, true);
      const std::string path = dir + "/run-" + v.id + "-" + p.first;
      writeRun(path + ".json", v.id, p.first, v.c, v.in, run);
      writeRun(path + "-old.json", v.id, p.first, oldGuide(v.c), v.in, run);
    }
    fprintf(stderr, "%s\n", v.id);
  }

  // ---- 비교: 따로 적지 않으면 개선 안내, 보정 후, 같은 난수 ----
  s += "],\n\"calibration\":" + calibration + ",\n\"compare\":{";
  bool first = true, inner = true;
  auto group = [&](const char* k) { s += std::string(first ? "" : "],\n") + jstr(k) + ":["; first = false; inner = true; };
  auto row = [&](const std::string& label, const Cond& c, const Inputs& i) { s += std::string(inner ? "" : ",\n") + "{\"label\":" + jstr(label) + ",\"stats\":" + stats(many(c, i), false) + "}"; inner = false; };
  group("assume");  // 알고리즘 효과와 가정값 효과를 나눠 본다. 기본 결과에는 쓰지 않는다
  for (const Variant& v : vs) {
    Inputs i = v.in;
    i.v["recognition"] = .95;
    row(std::string(v.label) + " · 기존 안내", oldGuide(v.c), i);
    row(std::string(v.label) + " · 개선 안내", v.c, i);
  }
  group("walls");
  for (int k = 0; k < 3; k++) {
    Cond c = vs[k].c;
    const std::string n = vs[k].label;
    row(n + " · 벽 있음", c, vs[k].in);
    c.grope = false; row(n + " · 더듬기 끔", c, vs[k].in);
    c.walls = false; row(n + " · 벽 없음", c, vs[k].in);
  }
  group("recognition");
  for (int p : {70, 80, 90, 100}) { Inputs i = in; i.v["recognition"] = p / 100.0; row(std::to_string(p) + "%", vs[0].c, i); }
  group("length");
  for (int m : {20, 40, 80}) { Cond c = vs[0].c; c.scale = m / 41.0; row(std::to_string(m) + " m", c, in); }
  group("snap");
  for (int k = 0; k < 3; k++)
    for (bool on : {true, false}) { Cond c = oldGuide(vs[k].c); c.snap = on; row(std::string(vs[k].label) + (on ? " · 맞춤 켬" : " · 맞춤 끔"), c, vs[k].in); }
  group("sensitivity");  // 오차를 모두 없앤 뒤 한 가지만 되살린다. 벽이 오차를 가리지 않게 벽 없이 돌린다
  Cond open;  // 기존 안내: 막힘 추론은 벽이 있어야 쓰인다
  open.walls = false;
  open.calibrated = false;
  row("오차 없음", open, noErrors(in));
  auto only = [&](const char* label, std::vector<const char*> keys) { Inputs i = noErrors(in); for (const char* k : keys) i.v.at(k) = in[k]; row(label, open, i); };
  { Inputs i = noErrors(in); i.v["return_ratio"] *= in["s3_return_ratio"]; i.v["return_ratio_sd"] = in["return_ratio_sd"]; row("복귀 보폭이 짧아짐(장면 3)", open, i); }
  { Inputs i = noErrors(in); i.v["miss_return"] = in["s3_miss_return"]; i.v["miss_entry"] = in["miss_entry"]; i.v["extra_step"] = in["extra_step"]; row("걸음 누락(장면 3)", open, i); }
  only("벨트 보폭 설정이 틀림", {"stride_mean", "stride_person_sd"});
  only("방향이 늘 같은 만큼 틀림", {"mount_deg", "session_deg_sd"});
  only("방향이 시간에 따라 밀림", {"drift_deg_min_sd"});
  only("걸음이 흔들림", {"veer_step_sd", "stride_step_sd", "turn_error_sd"});
  only("진동을 잘못 느낌", {"recognition"});
  only("진동에 늦게 반응", {"react_s", "react_sd"});
  write(dir + "/results.json", s + "]}}");
  return 0;
}

static int cmdReplay(int argc, char** argv) {
  std::ifstream f(argv[2]);
  if (!f) throw std::runtime_error("파일을 열 수 없음");
  std::vector<LogCommand> cmds;
  for (int i = 4; i < argc; i++) {
    char* e;
    double t = strtod(argv[i], &e);
    if (e == argv[i] || *e != ':') throw std::runtime_error("명령은 '초:명령' 이어야 함. 예: 3:START");
    cmds.push_back({t, e + 1});
  }
  LogReplay r = replaySensorLog(f, cmds);
  std::string s;
  for (const Line& l : r.lines) s += "{\"t\":" + std::to_string(l.t) + ",\"line\":" + jstr(l.s) + "}\n";
  write(argv[3], s);
  printf("%.1f초, 벨트에 넣은 IMU %d줄, 걸음 %d, 벨트 추정 위치 (%.2f, %.2f), 읽지 못한 줄 %d\n실제 벨트와 같은지는 확인되지 않은 PC 재생이다.\n", r.seconds, r.imu, r.steps, r.x, r.y, r.badRows);
  return 0;
}

int main(int argc, char** argv) {
  try {
    if (argc == 5 && !strcmp(argv[1], "run")) return cmdRun(argv[2], argv[3], argv[4]);
    if (argc >= 3 && !strcmp(argv[1], "rates")) return cmdRates(argv[2], argc > 3 ? argv[3] : nullptr);
    if (argc >= 4 && !strcmp(argv[1], "replay")) return cmdReplay(argc, argv);
    fprintf(stderr, "sim run <inputs.txt> <출력 폴더> <벨트 코드 버전>\nsim rates <inputs.txt> [난수 번호]\nsim replay <sensors.csv> <출력.jsonl> [초:명령 ...]\n");
    return 2;
  } catch (const std::exception& e) { fprintf(stderr, "오류: %s\n", e.what()); return 1; }
}
