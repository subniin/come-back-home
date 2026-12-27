#!/bin/sh
# 출발점 뒤가 트인 조건. 출발점 뒤쪽 벽(y = -1 m)을 없애고 복도를 같은 너비로 10 m 더 잇는다(y = -11 m까지).
# 가상 사람, 난수, 입력값, 채점은 그 커밋 그대로다. 결과 파일과 저장소는 건드리지 않는다(사본을 빌드).
#   sh simulator/open-exit.sh [커밋] [난수 번호]    기본: HEAD, inputs.txt의 seed
# "못 미친 채"는 잘못된 도착 가운데 출발점 안쪽(y > 0)에서 난 횟수다. 나머지는 지나쳐서 알린 것이다.
set -e
cd "$(dirname "$0")/.."
C=$(git rev-parse --short "${1:-HEAD}"); D=simulator/build/open-$C; mkdir -p "$D"
git archive "$C" firmware/src/core simulator | tar -x -C "$D"
sed -i 's/^    w_\.walls = c\.walls;/&  w_.b.floor.push_back({-1, -11, 1, 0});/' "$D/simulator/sim.h"
sed -i -e 's/within += r\.within;/within += r.outcome == Outcome::FALSE_ARRIVAL \&\& r.y > 0;/' -e 's/| 3 m 이내"/| 못 미친 채"/' "$D/simulator/main.cpp"
grep -q 'push_back({-1, -11, 1, 0})' "$D/simulator/sim.h" && grep -q 'r\.y > 0' "$D/simulator/main.cpp"
cd "$D"
g++ -static -std=c++17 -O2 -Ifirmware/src/core simulator/main.cpp firmware/src/core/*.cpp -o main
./main rates simulator/inputs.txt $2
