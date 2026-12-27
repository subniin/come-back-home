#include "return_assist.h"
#include <math.h>
#include "geo.h"

namespace chh {

void ReturnAssist::begin(const PathGraph& g, const uint8_t* route, int len, uint32_t now) {
  // 거의 한 줄로 이어지는 노드는 빼고 꺾이는 점만 남긴다(직선 구간 자동 노드 제거)
  n_ = 0;
  for (int i = 0; i < len; i++) {
    const GNode& p = g.node(route[i]);
    if (n_ > 0 && i < len - 1) {
      const GNode& q = g.node(route[i + 1]);
      const Key& a = key_[n_ - 1];
      if (dist2d(a.x, a.y, p.x, p.y) < 0.1f) continue;
      float bend = wrap180(planarBearing(q.x - p.x, q.y - p.y) - planarBearing(p.x - a.x, p.y - a.y));
      if (fabsf(bend) < cfg::ASSIST_BEND_DEG) continue;
    }
    key_[n_++] = {p.x, p.y, i};
  }
  k_ = 1;
  sector_ = 255;
  startLeg(now);
}

float ReturnAssist::legLen() const { return dist2d(key_[k_ - 1].x, key_[k_ - 1].y, key_[k_].x, key_[k_].y); }
float ReturnAssist::along(float x, float y) const {
  float r = legDir_ * DEG2RAD;
  return (x - key_[k_ - 1].x) * sinf(r) + (y - key_[k_ - 1].y) * cosf(r);
}
float ReturnAssist::across(float x, float y) const {
  float r = legDir_ * DEG2RAD;
  return (x - key_[k_ - 1].x) * cosf(r) - (y - key_[k_ - 1].y) * sinf(r);
}

void ReturnAssist::startLeg(uint32_t now) {
  if (k_ < n_) legDir_ = planarBearing(key_[k_].x - key_[k_ - 1].x, key_[k_].y - key_[k_ - 1].y);
  forward_ = 0;
  probing_ = searching_ = false;
  quietFrom_ = now;
}

void ReturnAssist::probe(int side, float m, uint32_t now) {
  side_ = side;
  probeLeft_ = m;
  probing_ = true;
  quietFrom_ = now;
}

bool ReturnAssist::pass(float x, float y, uint32_t now) {
  while (k_ < n_ && !probing_ && !searching_) {
    const bool last = k_ == n_ - 1;
    if (legLen() - along(x, y) > (last ? cfg::ASSIST_FINISH_M : 0.0f)) return false;
    if (last && dist2d(x, y, key_[k_].x, key_[k_].y) > cfg::ARRIVE_RADIUS_M) {
      // 출발점 옆으로 벗어난 채 지나쳤다: 도착이 아니다. 지금 자리에서 출발점까지를 새 마지막 구간으로 삼는다
      key_[0] = {x, y, key_[k_ - 1].route};
      key_[1] = key_[k_];
      n_ = 2;
      k_ = 1;
      startLeg(now);
      return false;
    }
    if (++k_ < n_) startLeg(now);
  }
  return k_ >= n_;
}

ReturnAssist::Event ReturnAssist::onStep(float m, float heading, float& x, float& y, uint32_t now) {
  quietFrom_ = now;
  if (k_ >= n_) return Event::ARRIVED;
  Event e = Event::NONE;
  float r = legDir_ * DEG2RAD;
  if (probing_) {
    float want = wrap360(legDir_ + side_ * 90);
    if (fabsf(wrap180(heading - want)) <= 45) { probeLeft_ -= m; net_ += side_ * m; }
    if (probeLeft_ <= 0) { probing_ = false; forward_ = 0; }
  } else if (fabsf(wrap180(heading - legDir_)) <= 35) {
    forward_ += m;
    if (searching_ && forward_ >= cfg::ASSIST_FREE_M) {  // 옆으로 옮긴 자리에서 앞이 열렸다
      searching_ = false;
      e = Event::FOUND;
      if (earlyTurn_) {  // 앞 구간의 모퉁이가 생각보다 멀었다: 이 구간을 막 시작한 자리로 맞춘다
        x = key_[k_ - 1].x + forward_ * sinf(r);
        y = key_[k_ - 1].y + forward_ * cosf(r);
      }
    }
    if (!searching_ && forward_ >= cfg::ASSIST_FREE_M) {  // 구간을 따라 잘 걷고 있다: 옆 어긋남을 절반씩 지운다
      float c = across(x, y) * 0.5f;
      x -= c * cosf(r);
      y += c * sinf(r);
    }
  }
  return pass(x, y, now) ? Event::ARRIVED : e;
}

ReturnAssist::Event ReturnAssist::stalled(float& x, float& y, uint32_t now) {
  const float left = legLen() - along(x, y);
  const bool last = k_ == n_ - 1;
  if (probing_) {  // 옆도 막혔다: 반대쪽으로, 시작한 자리를 지나서까지
    if (++flips_ >= cfg::ASSIST_MAX_FLIPS) return Event::LOST;
    probe(-side_, fabsf(net_) + cfg::ASSIST_PROBE_M, now);
    return Event::PROBE;
  }
  float turn = last ? 0 : wrap180(planarBearing(key_[k_ + 1].x - key_[k_].x, key_[k_ + 1].y - key_[k_].y) - legDir_);
  if (!searching_) {
    const float near = cfg::ASSIST_NEAR_M + cfg::ASSIST_NEAR_RATIO * legLen();
    if (last && dist2d(x, y, key_[k_].x, key_[k_].y) <= cfg::ASSIST_END_STOP_M) { k_ = n_; return Event::ARRIVED; }
    if (!last && left <= near) {  // 구간 끝 근처에서 막힘 = 모퉁이 벽에 닿음
      x = key_[k_].x;
      y = key_[k_].y;
      k_++;
      startLeg(now);
      return Event::CORNER;
    }
    searching_ = true;
    flips_ = 0;
    net_ = 0;
    earlyTurn_ = k_ > 1 && forward_ < cfg::ASSIST_EARLY_M;
    // 막 꺾은 뒤면 꺾기 전 방향으로, 아니면 계산한 위치가 구간에서 벗어난 반대쪽으로 먼저 옮긴다
    int side = across(x, y) > 0 ? -1 : 1;
    if (earlyTurn_) side = wrap180(planarBearing(key_[k_ - 1].x - key_[k_ - 2].x, key_[k_ - 1].y - key_[k_ - 2].y) - legDir_) > 0 ? 1 : -1;
    else if (!last && left < 0.4f * legLen()) side = turn > 0 ? 1 : -1;
    probe(side, cfg::ASSIST_PROBE_M, now);
    return Event::PROBE;
  }
  // 옆으로 옮겼는데도 앞이 막힘
  if (!earlyTurn_ && !last && left < 0.4f * legLen() && turn * net_ > 0 && fabsf(net_) >= 2 * cfg::ASSIST_PROBE_M) {
    k_++;  // 다음 구간 방향으로는 계속 열려 있다: 이미 모퉁이를 돌았다고 본다
    float d = fabsf(net_);
    startLeg(now);
    x = key_[k_ - 1].x + d * sinf(legDir_ * DEG2RAD);
    y = key_[k_ - 1].y + d * cosf(legDir_ * DEG2RAD);
    return Event::CORNER;
  }
  if (fabsf(net_) >= cfg::ASSIST_SEARCH_M && net_ * side_ > 0) {
    if (++flips_ >= cfg::ASSIST_MAX_FLIPS) return Event::LOST;
    probe(-side_, fabsf(net_) + cfg::ASSIST_PROBE_M, now);
  } else {
    probe(side_, cfg::ASSIST_PROBE_M, now);
  }
  return Event::PROBE;
}

ReturnAssist::Event ReturnAssist::update(float heading, float& x, float& y, uint32_t now, bool coasting) {
  if (k_ >= n_ || pass(x, y, now)) return Event::ARRIVED;
  Event e = Event::NONE;
  if (coasting) quietFrom_ = now;
  else if (now - quietFrom_ >= cfg::ASSIST_STALL_MS) {
    quietFrom_ = now;
    if (sector_ == 0) e = stalled(x, y, now);  // 가리킨 쪽을 보고 있을 때만 막힘으로 본다
    if (e == Event::ARRIVED || e == Event::LOST) return e;
  }
  float want = legDir_;
  if (probing_) want += side_ * 90;
  else if (!coasting) want -= fmaxf(-20, fminf(20, atan2f(across(x, y), cfg::ASSIST_LOOKAHEAD_M) * RAD2DEG));
  const float rel = wrap180(want - heading);
  uint8_t s = sectorOf(rel, sector_, cfg::SECTOR_HYST_DEG);
  if (s == 0 && sector_ != 0 && fabsf(rel) > cfg::ASSIST_FRONT_DEG) s = rel > 0 ? 1 : 7;
  if (s != sector_) quietFrom_ = now;
  sector_ = s;
  return e;
}

float ReturnAssist::remainingM(float x, float y) const {
  if (k_ >= n_) return 0;
  float d = dist2d(x, y, key_[k_].x, key_[k_].y);
  for (int i = k_; i + 1 < n_; i++) d += dist2d(key_[i].x, key_[i].y, key_[i + 1].x, key_[i + 1].y);
  return d;
}

}  // namespace chh
