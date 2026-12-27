#!/bin/sh
# 시뮬레이터를 빌드해 시험하고 결과 파일(dashboard-web/sim/)을 다시 만든다. g++만 있으면 된다.
set -e
cd "$(dirname "$0")/.."
B=simulator/build
mkdir -p "$B" dashboard-web/sim
for n in test main; do g++ -static -std=c++17 -O2 -Wall -Ifirmware/src/core simulator/$n.cpp firmware/src/core/*.cpp -o "$B/$n" & done
wait
"$B/test" dashboard-web/test/simCalibration.json
# 결과에 벨트 코드의 버전(git 내용 번호)을 적는다. 고친 채 커밋하지 않았으면 표시한다
V=$(git rev-parse --short HEAD:firmware/src/core)
git diff --quiet HEAD -- firmware/src/core || V="$V-dirty"
"$B/main" run simulator/inputs.txt dashboard-web/sim "$V"
# 보정 계산이 대시보드와 같은지, 결과 파일을 화면이 읽는지 확인한다(node가 있을 때만)
if command -v node >/dev/null; then (cd dashboard-web && node --test test/simulator.test.js); fi
