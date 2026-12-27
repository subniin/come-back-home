#!/bin/sh
# 개선 안내의 요소를 하나씩 꺼서 무엇이 얼마나 기여하는지 본다. 결과 파일과 펌웨어는 건드리지 않는다(상수만 바꾼 사본을 빌드).
#   sh simulator/ablation.sh [난수 번호]
set -e
cd "$(dirname "$0")/.."
one() {  # 이름 상수 값
  D=simulator/build/abl-$2; mkdir -p "$D"; cp firmware/src/core/* "$D/"
  if [ "$3" ]; then
    sed -i -E "s/(constexpr [a-z0-9_]+ +$2 *= )[^;]+;/\1$3;/" "$D/config.h"
    grep -q "$2 *= $3;" "$D/config.h"
  fi
  g++ -static -std=c++17 -O2 -I"$D" simulator/main.cpp "$D"/*.cpp -o "$D/main"
  { echo "== $1"; "$D/main" rates simulator/inputs.txt $SEED; } > "$D/out.txt"
}
SEED=$1
one "전부 켬" NONE & one "막힘 추론 끔" ASSIST_STALL_MS 4000000 & one "추측 항법 끔" COAST_MAX_MS 0 & wait
one "앞 신호 각 넓게(기존)" ASSIST_FRONT_DEG 30.0f
for k in NONE ASSIST_STALL_MS COAST_MAX_MS ASSIST_FRONT_DEG; do cat simulator/build/abl-$k/out.txt; done
