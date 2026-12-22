# Come Back Home · 진동 벨트 실시간 웹 화면

허리 진동 벨트(모터 8개)가 BLE로 보고한 모터 출력(HAP), 단계, 걸음을 보여 주는 정적 웹 페이지입니다. 빌드 도구, CDN, 외부 요청이 없습니다.

## 실행

```sh
# 이 폴더에서
python -m http.server 8000
# http://localhost:8000/ 을 연다. 벨트 연결은 Web Bluetooth가 되는 Chrome·Edge(Android, 데스크톱) 또는 iOS Bluefy에서 된다.
```

GitHub Pages처럼 하위 경로(`/저장소이름/`)에 올려도 됩니다. 모든 자산은 상대 경로이고, 모듈 안 자산은 `import.meta.url` 기준으로 찾습니다.

## 필요한 펌웨어

HAP(모터 출력 보고)가 있는 펌웨어가 필요합니다. 없으면 화면은 "모터 보고 없음"을 표시하고 점등하지 않습니다.

세기 차등(선택): 펌웨어가 `GRAD ON`을 받으면 방향 신호가 목표 강하게 + 양옆 약하게 나오고 `HAPD,<t_ms>,<모터 8개 듀티 16자리 16진>` 줄을 `HAP`에 덧붙여 보냅니다. 화면은 이 듀티만 근거로 약한 모터를 어두운 적갈색(밝은 빨강·빛무리 없음), 글자 "약함"과 절반 두께 막대로 보입니다. 차등 보고를 받던 중 `HAPD`가 끊기면 켜짐을 표시하지 않고 이유를 말합니다. `HAPD`가 없으면(차등 꺼짐, `HAP`만 있는 옛 펌웨어) 켜진 모터는 모두 강함이라 지금까지와 같습니다. 보고된 값은 출력 듀티이며 실제 진동 세기는 별도로 확인해야 합니다. 개발·점검 도구의 "세기 차등 켜기/끄기"가 `GRAD ON`/`GRAD OFF`를 보내고, 시뮬레이터도 같은 패턴과 보고를 냅니다. 설계: come-back-home-dashboard `docs/haptic_gradient_design.md`.

- 저장소: `come-back-home-dashboard`
- 브랜치: `subniin/dashboard-presentation`
- 커밋: HAP 보고는 `c1ffc66`, 세기 차등과 `HAPD` 보고는 `subniin/dashboard-presentation`의 세기 차등 커밋(`64c1a05` 이후)에서 추가. `5b92589`는 HAP만 있는 옛 펌웨어. 이 웹 프로젝트의 기능 원본은 같은 브랜치의 `4d89a76` `dashboard-web`입니다.

## 화면

- 첫 화면: 지시문, 3D 벨트, 지나온 경로, 단계와 조작(시작, 복귀, 차단, 취소). 머리 막대에 데이터 출처(LIVE, REPLAY, SIM 녹화, 출처 불명, SIM, 연결 안 됨)가 늘 보입니다.
- 스크롤 아래: 최근 5초, 모터 8개 목록, 작동 원리, 보정 · 걸음 오차 분석 패널(테스트 시작·종료, 실제 값 입력, 분석 결과, `STEPLEN`/`HEADOFF` 적용, 이력·JSON 복사; 사용법은 `docs/protocol.md` §3.3), 개발·점검 도구(모터 하나씩 시험, SIM STEP/HEAD, 녹화 저장·재생, 카메라 지연 입력, 수신 로그).
- 큰 화면: 첫 화면만 남기고 스크롤을 막습니다. 모든 폭에서 켜고 끌 수 있습니다.

빨간 점등은 벨트가 보고한 HAP만 근거로 합니다. 연결이 끊기거나 2.5초 동안 보고가 없으면 즉시 꺼지고, 잔광은 OFF 보고 뒤 150ms입니다. HAP는 GPIO 출력의 증거이지 실제 진동의 증거가 아닙니다.

## 구조

```
index.html, styles.css
src/
  app.js          화면 연결(가져온 원본을 D 화면에 맞게 고침)
  belt3d.js       3D 벨트(새로 씀): GLB 로드, HAP 반영, 꼬리표, 끌어서 돌리기
  headline.js     복귀 중 큰 제목을 GUIDE 방향으로 고정(새로 씀)
  calibration.js  걸음 오차 분석·보정 계산(순수 함수)
  calPanel.js     보정 패널 화면 연결, 이력(localStorage)
  store.js ble.js replay.js lineProtocol.js banner.js   원본 그대로 (copy.js는 부제 문구 두 개만 줄임)
test/             node --test (원본 39개 + headline 1개 + gradient 15개 + calibration 10개)
assets/belt.glb   벨트 모델(2.8MB, KHR_mesh_quantization)
tex/              웨빙·메시·테이프·플라스틱 질감(model/tex.py), 바닥 그림자
model/            tex.py(질감, numpy·Pillow), build_d.py(Blender 4.5), kit.py, run.sh
vendor/           three.js r170, GLTFLoader, BufferGeometryUtils (MIT, THREE-LICENSE.txt)
fonts/            Pretendard 가변 부분 글꼴 (OFL, PRETENDARD-LICENSE.txt)
tools/            check.py(크기별 점검, 고아 글자 포함), flow.py(시나리오), dirs.py(DIR 0~7 보이는 정도), fit.py(큰 글꼴·확대·짧은 화면), fps.py(프레임) — 개발용, Playwright 필요
```

## 확인

```sh
node --test
python tools/check.py <출력 폴더>          # 11개 크기, 일반·큰 화면, 가림 검사
python tools/flow.py <출력 폴더>           # DIR 0~7, 단계 전환, 녹화·재생, 큰 글꼴, 좁은 폭, 터치 끌기
sh model/run.sh                            # 모델 다시 만들기(Python, Blender, npx gltfpack)
```
