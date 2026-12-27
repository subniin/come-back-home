# Come Back Home: 경로 기록 및 복귀 안내 펌웨어 (ESP32)

## 폴더 구조
```
ComebackHome/
├─ platformio.ini          VS Code(PlatformIO) 빌드 설정
├─ src/main.cpp        ESP32 연결부 (setup/loop, 모터 핀, BLE, 버튼, 센서 어댑터)
├─ src/core/               알고리즘 본체 (Arduino 의존성 없음 → PC에서도 빌드됨)
│   ├─ config.h            튜닝 값 모음 (보폭, 회전 판정각, 병합 반경 등)
│   ├─ geo.h               각도 계산, 상대각 → 모터 번호
│   ├─ haptic.*            8채널 햅틱 신호 체계 (docs/haptic_spec.md (저장소 루트의 docs/))
│   ├─ path_graph.*        경로 그래프 + 기록기 (지나온 노드 순서 trail)
│   ├─ return_guide.*      복귀 안내 (trail 역순 되짚기)
│   ├─ return_assist.*     개선 복귀 안내 (ASSIST ON, 기본 꺼짐)
│   ├─ step_detector.h     간단한 걸음 검출, 걸음 헤딩 평균
│   ├─ pdr_selftest.*      SELFTEST 명령: 걸음 데이터 변수로 백트래킹 알고리즘만 확인
│   └─ controller.*        단계 관리(기록→복귀→도착), 버튼·명령어 처리
├─ test/sim_test.cpp       PC 시뮬레이션 테스트 (백트래킹 시나리오는 SELFTEST와 공유)
├─ test/step_heading_test.cpp  걸음 헤딩 평균 테스트
├─ test/calibration_test.cpp   TEST BEGIN/END, STEPLEN, HEADOFF, CAL 테스트
├─ test/realtime_test.cpp      HEAD 보고 제한, 복귀 안내 즉시 재계산, 걸음이 안내 헤딩을 안 바꿈
└─ docs/haptic_spec.md (저장소 루트의 docs/)     햅틱 신호 체계 (다른 팀 공유용)
```
VS Code(PlatformIO)는 폴더를 열고 빌드하면 되고, 보드는 *ESP32 Dev Module*이다. `firmware.ino`는 빈 파일이다. 실제 진입점은 `src/main.cpp`다. BLE만 따로 확인할 때는 `tools/ble_link_test/ble_link_test.ino`를 Arduino IDE로 올린다.

## 범위
이 펌웨어는 **PDR 경로 기록 + 백트래킹 복귀 안내**만 담당한다. 실외 GPS 안내, ToF 장애물 자동 차단, 원격 조종 모드(`SIG`, `AUTO`), 연결 끊김 시 자율 모드, 사전 지도(`MAP`), 햅틱 인지 실험 모드(`TEST`)는 범위에서 제외했다.

- **허리 유닛 스위치(2026-12-27부터 임시로 꺼 둠: GPIO 18 채터링으로 경로가 초기화되는 문제):** GPIO 18/19/21/22 스위치 4개: 경로 기록 시작 / 복귀 시작 / 실내↔실외 전환 / 복귀 취소. 모터 핀에는 작동 확인용 LED가 같이 연결된다.
- **BOOT 버튼:** 짧게 누를 때마다 대기 → 기록 시작 → 복귀 시작 → (복귀 중) 취소, 길게(1.5초) 누르면 실내↔실외 전환. 테스트(`TEST BEGIN`) 중 짧게 누르면 복귀하지 않고 테스트를 중단(`ABORTED`)하고 대기로 간다.
- **모터 배선 시험:** `DIR 0~7`을 보내면 해당 방향 모터만 계속 진동하고, `OFF`를 보내면 전체가 꺼진다. 시험 중에는 복귀 안내가 진동을 덮어쓰지 않으며, `OFF` 뒤에 안내가 다시 나온다.
- **세기 차등(실험용):** `GRAD ON`을 보내면 방향 진동이 목표 모터 강하게 + 양옆 약하게 나온다. 기본은 꺼짐이라 업로드해도 동작이 같다. `GRAD WEAK 0~255`로 약한 세기를 바꾼다. 값은 모두 추정이라 실보드에서 정한다. 설계: `docs/haptic_gradient_design.md`.
- **실내↔실외 전환:** 모드 값만 바뀐다(`ENV,INDOOR/OUTDOOR` 로그, 정면 모터 짧게 1번). 실외 GPS 안내를 제외했으므로 안내 방식은 두 모드 모두 PDR 되짚기다.

## 알고리즘 요약
1. **기록:** 걸음마다 `x += 보폭·sin(헤딩)`, `y += 보폭·cos(헤딩)`로 위치를 갱신한다. 걸음 간격이 0.7초를 넘으면 보폭을 `0.7초 ÷ 간격`(최소 0.6배)으로 줄이고, 1.5~3초면 한 걸음을 놓친 것으로 보고 직전 비율을 그대로 쓴다. 경로 기록에는 직전 2걸음 헤딩의 원형 평균을 쓴다. 35° 이상 꺾인 상태가 2걸음 연속 이어지면 꺾인 지점을 노드로 저장한다. 직선 구간에서도 8m마다 노드를 하나씩 둔다.
2. **순서 기록:** 노드를 지날 때마다 그 번호를 지나온 순서대로 쌓는다(trail). 이미 저장된 노드에서 1.5m 이내로 다시 오면 새 노드를 만들지 않고 기존 노드 번호를 다시 쌓는다.
3. **복귀(백트래킹):** trail을 역순으로 뒤집어 지나온 길을 그대로 되짚는다. 막다른 길에 들어갔다 나온 구간도 그대로 다시 지나가며, 되짚는 도중 출발 노드에 닿으면 거기서 끝난다(6번을 켜면 같은 노드로 되돌아온 구간은 건너뛴다). 다음 지점 방향과 내 헤딩의 차이를 모터 번호(0~7)로 바꿔 진동을 준다. 지점은 순서대로만 통과 처리한다.
4. **차단:** `BLOCK` 명령이 오면 지금 가던 간선을 막힌 것으로 표시하고, 다른 길은 찾지 않고 바로 `NO_ROUTE` 신호를 준다(그 자리에서 대기·구조 요청).
5. **누적 오차 보정(모퉁이 자동 맞춤):** PDR은 걸을수록 오차가 쌓인다. 복귀 중 실제로 꺾은 것이 확정되면(35° 이상 2걸음), 그 지점에서 3m 이내에 기록된 모퉁이가 있고 꺾은 뒤 방향이 기록된 다음 구간 방향과 45° 이내로 맞으면, 꺾은 지점을 그 모퉁이로 보고 현재 위치를 평행이동한다. 그래서 오차가 모퉁이를 지날 때마다 리셋되고, 남는 오차는 마지막 모퉁이 이후 구간만큼이다. `SNAP OFF`로 끌 수 있다(비교 실험용).
6. **개선 복귀 안내(`ASSIST ON`, 기본 꺼짐, 사람으로 시험하기 전):** 가리킨 쪽 45° 안을 보면서 걸음이 없던 시간이 합쳐 4초가 되면 앞이 막힌 것으로 본다. 구간 끝 근처면 다음 구간으로 넘어가고, 아니면 옆으로 1.2m씩 옮기며 길을 다시 찾는다. 네 번 방향을 바꿔도 없으면 `NO_ROUTE`다. 도착은 계산한 위치가 마지막 구간의 끝(출발점)을 0.4m 지났고 옆으로 벗어난 거리가 1m 안일 때, 또는 출발점까지 직선 거리 2m 안에서 막혀 멈췄을 때, 또는 1m 안에서 4초 동안 걸음이 없을 때(어느 쪽을 보고 있어도)만 알리고, 옆으로 벗어나 있으면 그 자리에서 출발점 쪽을 다시 가리킨다. 안내는 경유점이 아니라 기록한 구간의 방향을 따르고, 잘 걷고 있으면 옆 어긋남을 지운다. 센서가 끊기면 곧은 길에서만 직전 걸음 속도로 최대 20초 위치를 이어 세며, 그동안 도착이라고 하지 않는다. 막다른 방에 들렀다 같은 노드로 되돌아온 구간은 다시 들어가지 않는다. 켜 두면 진입 때부터 걸음 박자도 본다: 같은 방향으로 걷는데 두 박자가 비면 두 걸음으로 세고, 0.6박자보다 빨리 온 걸음은 버린다(버린 뒤 네 걸음은 다시 버리지 않는다). 켜면 5번(모퉁이 맞춤)은 쓰지 않는다. 시뮬레이션 비교는 `simulator/README.md`에 있다.

## 센서 없이 바로 테스트 (시리얼 모니터 115200, LF)
```
START                 ← 기록 시작
SIM STEP 0 14         ← 북쪽으로 14걸음
SIM STEP 90 10        ← 동쪽으로 10걸음
RETURN                ← 복귀 안내 시작 → GUIDE,dir=... 로그와 진동 확인
SIM HEAD 225          ← 몸을 돌리면 울리는 모터가 바뀜
SIM STEP 225 5
BLOCK                 ← 경로 차단 → NO_ROUTE
DUMP                  ← 노드/간선/경로 CSV (실제 경로와 비교·시각화용)
```
휴대폰은 *nRF Connect*나 *Serial Bluetooth Terminal* 앱으로 `ComeBackHome`에 연결해서 같은 명령을 보내면 된다.

## 알고리즘만 확인 (SELFTEST)
시리얼 모니터에 `SELFTEST`를 입력하면 `src/core/pdr_selftest.cpp` 맨 위에 변수로 정의한 걸음 데이터 4종(ㄱ자, 막다른 길 되짚기, 순환로+차단, 외길+차단)을 알고리즘에 넣고 PASS/FAIL을 출력한다. `SELFTEST NOISE 15`로 헤딩 노이즈를 바꿀 수 있다.

## 보정과 테스트 로그
걸음 기반 PDR의 거리·방향 오차를 로그로 분석해 보정값을 구하고 펌웨어에 적용한다.
```
TEST BEGIN walk01   ← 경로 기록 초기화(START와 동일) + TRACK ON + TESTLOG,BEGIN,walk01,<ms>  (id는 BLE로 8자 이하)
(걷기)
TEST END            ← TESTSUM,walk01,steps=..,x=..,y=..,head=..,dist=..,steplen=..,headoff=..,snap=.. + TESTLOG,END + PHASE,IDLE
STEPLEN 0.66        ← 보폭 0.3~1.2m. NVS 저장(재부팅 후 유지), CAL,steplen=0.660
HEADOFF -8.5        ← 헤딩 오프셋 -180~180°. 모든 헤딩에 한 번 더함. NVS 저장
SLOWSTEP 0.95       ← 느린 걸음 줄이기 세기 0~1.5. 1=그대로(기본), 0=줄이지 않음. NVS 저장
CAL / CAL RESET     ← 현재 보정값 출력 / config.h 기본값(보폭 0.70, 오프셋 0, 느린 걸음 1)으로 복원
```
`dist`는 걸음마다 당시 보폭(느린 걸음이면 줄인 값)을 더한 이동거리다. `STEPLEN`은 간격 0.7초 이하의 걸음 기준이다. 대시보드 보정 패널은 보통 빠르기 시험으로 `STEPLEN`을, 느리게 걸은 시험이 함께 있으면 그것으로 `SLOWSTEP`을 권장한다. `STEP` 로그의 x/y/heading은 보정이 반영된 값이고, 어떤 보정이 적용됐는지는 `TESTSUM`의 `steplen`/`headoff`로 안다. 헤딩 오프셋은 `onHeading`/`onStep` 입력 지점에서 한 번만 더하고 0~360°로 정규화한다. 보폭 기본값은 `config.h`의 `STEP_LENGTH_M`이고, NVS 저장은 `main.cpp`가 맡는다(core는 setter/getter와 부팅 값 범위 검사만).

`STEPLEN`/`HEADOFF`/`SLOWSTEP`/`CAL RESET`은 대기(`IDLE`)에서만 받고, 그 밖의 단계(테스트 중, 기록·복귀 중, 도착·경로 없음)에서는 `ERR,BUSY,<명령>,<단계>`로 거절한다. 기록한 경로와 복귀, 한 테스트의 걸음이 다른 보폭·오프셋을 쓰면 안 되기 때문이다. `TEST END`가 `IDLE`로 가므로 "테스트 → `TEST END` → 보정 적용" 순서로 쓴다. `TEST BEGIN`은 복귀 중과 테스트가 아닌 기록 중에만 거절하고, 테스트 중 `RETURN`도 거절한다. 테스트 중 `START`(스위치 1번)는 `TESTLOG,END,<id>,<ms>,ABORTED`를 낸 뒤 새 미션을 시작하고, BOOT 짧게는 같은 줄을 낸 뒤 `IDLE`로 간다. 새 미션마다 `main.cpp`가 걸음 헤딩 평균(`StepHeading`)을 비운다. 자세한 규칙은 `docs/protocol.md` 3.2.

`HEADOFF` 주의: 폰 센싱 앱은 켤 때마다 자북에 다시 맞추므로 헤딩 오차가 앱 세션마다 다르다. 센싱 앱을 다시 켰으면 다시 잰다. 상수 오프셋은 기록과 복귀에 같이 들어가 되짚기에서는 상쇄되므로 주로 화면·지도 방향 맞춤용이다. 자이로 드리프트는 보정하지 않는다(아래 한계).

## PC 테스트
```
cd test
g++ -std=c++17 -O2 -I../src/core sim_test.cpp ../src/core/*.cpp -o sim && ./sim   # -v: 자세한 로그
g++ -std=c++17 -I../src step_heading_test.cpp -o step_heading && ./step_heading
g++ -std=c++17 -I../src/core calibration_test.cpp ../src/core/*.cpp -o calibration && ./calibration
g++ -std=c++17 -I../src/core realtime_test.cpp ../src/core/*.cpp -o realtime && ./realtime
```

## 팀원과 맞춰야 할 것
- **센서/앱 담당:** 폰 앱이 BLE로 `IMU <accG> <headDeg>`를 50Hz로 보내면 된다. ESP32에 센서를 직접 달 경우에는 `src/main.cpp`의 `readImu`를 채운다. 헤딩은 0~360° 시계방향이다. 센싱 앱은 폰 자세와 무관한 정면 헤딩을 쓰고, 시작 약 2초 동안 자북에 맞춘 뒤 `GAME_ROTATION_VECTOR`를 유지한다.
- **하드웨어 담당:** `MOTOR_PINS` 핀 번호를 맞춰야 한다. 모터는 드라이버를 거쳐 연결해야 하며, 전체 진동(STOP, NO_ROUTE) 신호에서는 8개가 동시에 켜지므로 전류 용량을 확인해야 한다.
- **앱 담당:** 펌웨어가 받는 줄은 `IMU`와 명령 `HELP`, `START`, `RETURN`, `CANCEL`, `MARK`, `BLOCK`, `DIR`, `OFF`, `SNAP`, `ASSIST`, `SIM`, `SELFTEST`, `STATUS`, `DUMP`, `TRACK`, `TEST`, `STEPLEN`, `HEADOFF`, `SLOWSTEP`, `CAL`이다. 그 밖의 명령(`ENV`, `AUTO`, `SIG` 등)은 `ERR,unknown command`로 응답한다. 대시보드 앱은 아직 `ENV IN` / `ENV OUT` / `AUTO`를 보낸다. 실내외 전환은 BOOT 길게 누르기로만 된다(허리 스위치는 임시로 꺼 둠). 통신 줄 형식은 저장소 `docs/protocol.md`를 본다.

## 한계
- PDR은 걸을수록 오차가 쌓인다. 50m 정도까지는 현실적인 범위지만, 그 이상은 UWB 같은 보정 수단이 필요하다.
- 자이로 헤딩 드리프트(시간에 따라 변하는 헤딩 오차)는 보정하지 않는다. `HEADOFF`는 상수라 드리프트를 못 따라가고, 모퉁이 맞춤은 위치만 옮긴다.
- 노드 병합은 PDR 좌표 기준이라서, 드리프트가 크면 실제로는 다른 지점인데 같은 노드로 합쳐질 수 있다. `MERGE_RADIUS_M`을 실험으로 조정해야 한다.
- 시뮬레이션은 사용자가 진동을 그대로 따라간다고 가정한 논리 검증이다. 실제 복귀 성공률은 필드 테스트로 측정해야 한다.
