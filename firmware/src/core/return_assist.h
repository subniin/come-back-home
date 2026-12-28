// 개선 복귀 안내(ASSIST). 기본은 꺼짐. 'ASSIST ON'으로 켠다. 실제 사람으로는 아직 시험하지 않았다
//
//  기존 안내의 약점: 벨트가 계산한 위치가 1~2 m만 어긋나도 벽 너머를 "앞"이라고 계속 울리고,
//  사람이 막혀 멈춰도(걸음이 끊겨도) 그 사실을 쓰지 않는다.
//
//  여기서 쓰는 값은 벨트가 원래 받는 것뿐이다: 헤딩, 걸음, 시간, 기록한 경로.
//   1) 구간 따라가기   점(경유점)이 아니라 기록한 구간의 방향으로 안내한다. 구간을 따라 잘 걷고 있으면 옆 어긋남을 지운다
//   2) 막힘 추론       가리킨 쪽을 보는데 STALL_MS 동안 걸음이 없으면 앞이 막힌 것으로 본다
//        - 벽 앞에서 가리키는 방향이 조금 흔들려도 그 시간을 이어서 센다
//        - 구간 끝 근처   모퉁이에 닿았다고 보고 다음 구간으로
//        - 그 밖          옆으로 PROBE_M씩 옮기며 원래 방향이 열리는지 다시 본다(너무 일찍 꺾은 경우 포함)
//   3) 고리 건너뛰기   같은 노드로 되돌아온 길(막다른 방에 들렀다 나온 길)은 다시 들어가지 않는다
#pragma once
#include <stdint.h>
#include "config.h"
#include "path_graph.h"

namespace chh {

class ReturnAssist {
 public:
  enum class Event : uint8_t { NONE, CORNER, PROBE, FOUND, ARRIVED, LOST };

  // route: 현재 → 출발 순서의 노드 번호
  void begin(const PathGraph& g, const uint8_t* route, int len, uint32_t now);
  // 걸음 1회(위치는 이미 더해진 뒤). x, y를 고칠 수 있다
  Event onStep(float stepM, float headingDeg, float& x, float& y);
  // 헤딩 갱신·주기마다. 막힘 추론도 여기서 한다. coasting: 센서가 끊겨 걸음을 모르는 동안
  Event update(float headingDeg, float& x, float& y, uint32_t now, bool coasting);

  uint8_t dir() const { return sector_; }
  int     routeIndex() const { return k_ < n_ ? key_[k_].route : -1; }  // 지금 향하는 노드가 route의 몇 번째인지
  float   remainingM(float x, float y) const;
  int     keyCount() const { return n_; }  // 되짚을 꺾임점(현재 → 출발)
  float   keyX(int i) const { return key_[i].x; }
  float   keyY(int i) const { return key_[i].y; }

 private:
  struct Key { float x, y; int route; };
  float legLen() const;
  float along(float x, float y) const;
  float across(float x, float y) const;  // 오른쪽 +
  void  startLeg();
  void  probe(int side, float m);
  Event stalled(float& x, float& y);
  bool  pass(float x, float y);  // 구간 끝을 지났으면 다음 구간으로. 끝까지 왔으면 true

  Key   key_[cfg::MAX_TRAIL];
  int   n_ = 0, k_ = 1;           // k_: 지금 향하는 꺾임점
  float legDir_ = 0;
  float forward_ = 0;             // 이 구간에서 막히지 않고 앞으로 걸은 거리
  float legWalked_ = 0;           // 현재 구간에서 정방향으로 누적한 추정 거리
  float scale_ = 1.0f;            // 구간 끝(모퉁이) 실측 대조로 학습한 복귀 보폭 보정 배율
  bool  coastedLeg_ = false;      // 현재 구간에서 통신 끊김(추측 항법)이 있었는지
  bool  probing_ = false, searching_ = false, earlyTurn_ = false;
  int   side_ = 1, flips_ = 0;
  float probeLeft_ = 0, net_ = 0; // net_: 찾기 시작한 자리에서 옆으로 옮긴 거리(오른쪽 +)
  uint8_t  sector_ = 255;
  bool     facing_ = false;       // 가리킨 쪽을 대체로 보고 있음
  uint32_t quietMs_ = 0, lastMs_ = 0;  // 가리킨 쪽을 보면서 걸음이 없던 시간의 합
  uint32_t stillMs_ = 0;               // 어느 쪽을 보든 마지막 걸음 뒤로 멈춰 있던 시간
};

}  // namespace chh
