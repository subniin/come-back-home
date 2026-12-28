#include "return_assist.h"
#include <math.h>
#include "geo.h"

namespace chh {

void ReturnAssist::begin(const PathGraph& g, const uint8_t* route, int len, uint32_t now) {
  // 거의 한 줄로 이어지는 노드는 빼고 꺾이는 점만 남긴다(직선 구간 자동 노드 제거)
  // 기록에서 같은 노드로 되돌아온 고리(막다른 방에 들렀다 나온 길)는 건너뛴다. 남는 길도 모두 실제로 걸었던 길이다
  uint8_t keep[cfg::MAX_TRAIL];  // route의 몇 번째를 쓸지
  int m = 0;
  for (int i = 0; i < len; i++) {
    for (int j = len - 1; j > i; j--) if (route[j] == route[i]) { i = j; break; }
    keep[m++] = (uint8_t)i;
  }
  n_ = 0;
  for (int i = 0; i < m; i++) {
    const GNode& p = g.node(route[keep[i]]);
    if (n_ > 0 && i < m - 1) {
      const GNode& q = g.node(route[keep[i + 1]]);
      const Key& a = key_[n_ - 1];
      if (dist2d(a.x, a.y, p.x, p.y) < 0.1f) continue;
      float bend = wrap180(planarBearing(q.x - p.x, q.y - p.y) - planarBearing(p.x - a.x, p.y - a.y));
      if (fabsf(bend) < cfg::ASSIST_BEND_DEG) continue;
    }
    key_[n_++] = {p.x, p.y, keep[i]};
  }
  k_ = 1;
  sector_ = 255;
  stillMs_ = 0;
  scale_ = 1.0f;
  lastMs_ = now;
  startLeg();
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

void ReturnAssist::startLeg() {
  if (k_ < n_) legDir_ = planarBearing(key_[k_].x - key_[k_ - 1].x, key_[k_].y - key_[k_ - 1].y);
  forward_ = 0;
  legWalked_ = 0;
  coastedLeg_ = false;
  probing_ = searching_ = false;
  quietMs_ = 0;
}

void ReturnAssist::probe(int side, float m) {
  side_ = side;
  probeLeft_ = m;
  probing_ = true;
  quietMs_ = 0;
}

bool ReturnAssist::pass(float x, float y) {
  while (k_ < n_ && !probing_ && !searching_) {
    const bool last = k_ == n_ - 1;
    if (legLen() - along(x, y) > (last ? cfg::ASSIST_FINISH_M : 0.0f)) return false;
    if (last && fabsf(across(x, y)) > cfg::ARRIVE_RADIUS_M) {
      // 출발점 옆으로 벗어난 채 지나쳤다: 도착이 아니다. 지금 자리에서 출발점까지를 새 마지막 구간으로 삼는다
      key_[0] = {x, y, key_[k_ - 1].route};
      key_[1] = key_[k_];
      n_ = 2;
      k_ = 1;
      startLeg();
      return false;
    }
    if (++k_ < n_) startLeg();
  }
  return k_ >= n_;
}

ReturnAssist::Event ReturnAssist::onStep(float m, float heading, float& x, float& y) {
  quietMs_ = stillMs_ = 0;
  if (k_ >= n_) return Event::ARRIVED;
  if (scale_ != 1.0f) {
    float adj = (scale_ - 1.0f) * m;
    x += adj * sinf(heading * DEG2RAD);
    y += adj * cosf(heading * DEG2RAD);
    m *= scale_;
  }
  Event e = Event::NONE;
  float r = legDir_ * DEG2RAD;
  if (probing_) {
    float want = wrap360(legDir_ + side_ * 90);
    if (fabsf(wrap180(heading - want)) <= 45) { probeLeft_ -= m; net_ += side_ * m; }
    if (probeLeft_ <= 0) { probing_ = false; forward_ = 0; }
  } else if (fabsf(wrap180(heading - legDir_)) <= 35) {
    forward_ += m;
    legWalked_ += m;
    if (searching_ && forward_ >= cfg::ASSIST_FREE_M) {  // 옆으로 옮긴 자리에서 앞이 열렸다
      searching_ = false;
      e = Event::FOUND;
      if (earlyTurn_) {  // 앞 구간의 모퉁이가 생각보다 멀었다: 이 구간을 막 시작한 자리로 맞춘다
        if (!coastedLeg_ && k_ >= 2 && fabsf(net_) >= 0.5f) {
          float prevLen = dist2d(key_[k_ - 2].x, key_[k_ - 2].y, key_[k_ - 1].x, key_[k_ - 1].y);
          if (prevLen >= 5.0f) {
            float obs = prevLen / (prevLen + fabsf(net_));
            scale_ = fmaxf(0.78f, fminf(1.15f, scale_ * (0.15f + 0.85f * obs)));
          }
        }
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
  return pass(x, y) ? Event::ARRIVED : e;
}

ReturnAssist::Event ReturnAssist::stalled(float& x, float& y) {
  const float left = legLen() - along(x, y);
  const bool last = k_ == n_ - 1;
  if (probing_) {  // 옆도 막혔다: 반대쪽으로, 시작한 자리를 지나서까지
    if (++flips_ >= cfg::ASSIST_MAX_FLIPS) return Event::LOST;
    probe(-side_, fabsf(net_) + cfg::ASSIST_PROBE_M);
    return Event::PROBE;
  }
  float turn = last ? 0 : wrap180(planarBearing(key_[k_ + 1].x - key_[k_].x, key_[k_ + 1].y - key_[k_].y) - legDir_);
  if (!searching_) {
    const float near = cfg::ASSIST_NEAR_M + cfg::ASSIST_NEAR_RATIO * legLen();
    if (last && dist2d(x, y, key_[k_].x, key_[k_].y) <= cfg::ASSIST_END_STOP_M) { k_ = n_; return Event::ARRIVED; }
    if (!last && left <= near) {  // 구간 끝 근처에서 막힘 = 모퉁이 벽에 닿음
      float L = legLen();
      if (!coastedLeg_ && L >= 6.0f && legWalked_ >= 4.0f && left >= 0.6f && left < 0.35f * L) {
        float obs = L / (L - left);
        scale_ = fmaxf(0.78f, fminf(1.15f, scale_ * (0.5f + 0.5f * obs)));
      }
      x = key_[k_].x;
      y = key_[k_].y;
      k_++;
      startLeg();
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
    probe(side, cfg::ASSIST_PROBE_M);
    return Event::PROBE;
  }
  // 옆으로 옮겼는데도 앞이 막힘
  if (!earlyTurn_ && !last && left < 0.4f * legLen() && turn * net_ > 0 && fabsf(net_) >= 2 * cfg::ASSIST_PROBE_M) {
    k_++;  // 다음 구간 방향으로는 계속 열려 있다: 이미 모퉁이를 돌았다고 본다
    float d = fabsf(net_);
    startLeg();
    x = key_[k_ - 1].x + d * sinf(legDir_ * DEG2RAD);
    y = key_[k_ - 1].y + d * cosf(legDir_ * DEG2RAD);
    return Event::CORNER;
  }
  if (fabsf(net_) >= cfg::ASSIST_SEARCH_M && net_ * side_ > 0) {
    if (++flips_ >= cfg::ASSIST_MAX_FLIPS) return Event::LOST;
    probe(-side_, fabsf(net_) + cfg::ASSIST_PROBE_M);
  } else {
    probe(side_, cfg::ASSIST_PROBE_M);
  }
  return Event::PROBE;
}

ReturnAssist::Event ReturnAssist::update(float heading, float& x, float& y, uint32_t now, bool coasting) {
  if (k_ >= n_ || pass(x, y)) return Event::ARRIVED;
  Event e = Event::NONE;
  stillMs_ = coasting ? 0 : stillMs_ + (now - lastMs_);
  // 계산한 출발점에 와서 멈췄다: 어느 쪽을 보고 있어도 도착이다. 안내 방향을 볼 때까지 기다리면 영영 알리지 못할 수 있다
  if (stillMs_ >= cfg::ASSIST_STALL_MS && k_ == n_ - 1 && dist2d(x, y, key_[k_].x, key_[k_].y) <= cfg::ARRIVE_RADIUS_M) {
    k_ = n_;
    return Event::ARRIVED;
  }
  if (coasting) { quietMs_ = 0; coastedLeg_ = true; }
  else if (facing_) quietMs_ += now - lastMs_;  // 가리킨 쪽을 대체로 보고 있을 때만 센다. 벽 앞에서 방향이 흔들려도 0으로 돌리지 않는다
  lastMs_ = now;
  if (quietMs_ >= cfg::ASSIST_STALL_MS) {
    quietMs_ = 0;
    e = stalled(x, y);
    if (e == Event::ARRIVED || e == Event::LOST) return e;
  }
  float want = legDir_;
  if (probing_) want += side_ * 90;
  else if (!coasting) want -= fmaxf(-20, fminf(20, atan2f(across(x, y), cfg::ASSIST_LOOKAHEAD_M) * RAD2DEG));
  const float rel = wrap180(want - heading);
  uint8_t s = sectorOf(rel, sector_, cfg::SECTOR_HYST_DEG);
  if (s == 0 && sector_ != 0 && fabsf(rel) > cfg::ASSIST_FRONT_DEG) s = rel > 0 ? 1 : 7;
  facing_ = fabsf(rel) <= cfg::ASSIST_FACING_DEG;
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
