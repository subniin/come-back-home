#!/bin/sh
# 질감, 모델, 바닥 그림자를 다시 만든다. 인자: 가림 샘플 수(기본 96, 시험용 8). Blender 4.5, npx gltfpack 필요(빌드 때만).
cd "$(dirname "$0")/.." || exit 1
B="${BLENDER:-/c/Program Files/Blender Foundation/Blender 4.5/blender.exe}"
python model/tex.py || exit 1
"$B" -b -P model/build_d.py -- "${1:-96}" 2>&1 | grep -E "^OK|Error|File \"" || exit 1
# 정점 양자화(KHR_mesh_quantization)만 쓴다. meshopt 압축(-cc)은 디코더가 필요해 쓰지 않는다.
npx -y gltfpack -i assets/belt_raw.glb -o assets/belt.glb -kn -km -kv -ke -vp 15 -vn 10 -vtf -vc 8 >/dev/null && rm assets/belt_raw.glb && ls -la assets
