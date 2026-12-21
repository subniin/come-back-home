# Come Back Home 통신 규약

| 항목 | 내용 |
|---|---|
| 기준 | GitHub `main` (`14bae76`, 2026-12-21) + PR #13(보정 일관성 수정) |
| 상태 | 현재 코드와 맞춘 규약 |
| 이전 초안 | 2026-09-23 v0.2 손목 2모터·바이너리 GATT. 현재 사양으로 쓰지 않는다 |

이 문서는 앱과 ESP32가 주고받는 현재 인터페이스를 적는다. 구현 위치는 `firmware/src/main.cpp`, `firmware/src/core/controller.cpp`, `android/core/.../BleLink.java`, `android/core/.../LineProtocol.java`다.

---

## 1. 시스템 개요

- 센싱 앱: 몸에 차는 폰. 센서·GPS를 CSV로 기록하고, ESP32에 `IMU` 줄을 보낸다.
- 대시보드 앱: 경로 화면과 명령. IMU는 보내지 않는다.
- ESP32: BLE Peripheral. 걸음 검출, 경로 기록, 복귀 안내, 허리 모터 8개 구동.
- 통신: Nordic UART Service(NUS) 텍스트 한 줄. 폰은 Central.
- 동시 연결: 폰 2대. 센싱 앱과 대시보드 앱이 같이 붙을 수 있다.
- 실외 GPS 안내는 범위에서 뺐다. GPS는 센싱 앱 CSV에만 남고 BLE로 가지 않는다.

단계: `IDLE` → `RECORDING` → `RETURNING` → `ARRIVED` / `NO_ROUTE`.

복귀는 지나온 노드 trail을 역순으로 되짚는다. 웨이포인트는 순서대로만 통과한다. `BLOCK`이 오면 다른 길을 찾지 않고 `NO_ROUTE`가 된다.

---

## 2. BLE

| 구분 | 값 |
|---|---|
| 광고 이름 | `ComeBackHome` |
| Service | `6E400001-B5A3-F393-E0A9-E50E24DCCA9E` |
| RX (폰 → ESP32) | `6E400002-B5A3-F393-E0A9-E50E24DCCA9E` Write / Write Without Response |
| TX (ESP32 → 폰) | `6E400003-B5A3-F393-E0A9-E50E24DCCA9E` Notify |
| CCCD | `00002902-0000-1000-8000-00805f9b34fb` |

- 한 줄은 UTF-8 텍스트이고 `\n`으로 끝난다. `\r`은 무시한다.
- ESP32는 TX를 기본 MTU 20바이트 조각으로 나눈 뒤 `\n`을 따로 notify한다. 앱은 `\n`까지 모아 한 줄로 만든다.
- RX는 반대로 쓰기 한 번을 완성된 줄로만 본다. 펌웨어는 여러 쓰기를 한 줄로 잇지 않으므로, 명령 한 줄은 `\n` 포함 20바이트 이하여야 한다. 웹 대시보드는 넘는 명령을 보내기 전에 거절한다. 그래서 `TEST BEGIN <id>`의 id는 8자 이하다.
- 앱은 연결 후 TX Notify를 켜고 `TRACK ON`을 보낸다.
- 센싱 앱만 20ms마다 `IMU` 줄을 보낸다. 사용자 명령이 IMU보다 먼저 나간다.
- 연결이 끊기면 앱은 같은 기기로 재연결을 반복한다. 펌웨어는 광고를 다시 켠다.
- 한 대라도 연결되어 있으면 로그를 BLE로도 보낸다. 시리얼에는 항상 출력한다.

---

## 3. 폰 → ESP32

명령은 대소문자를 가리지 않는다. 토큰은 공백, 쉼표, 탭으로 나눈다. 시리얼과 BLE가 같은 줄을 받는다.

### 3.1 센서 입력

```
IMU <accG> <headDeg>
```

- 예: `IMU 1.023 87.5`
- `accG`: 가속도 크기, g 단위. 정지 시 약 1.0
- `headDeg`: 0~360, 시계방향
- 센싱 앱이 50Hz로 보낸다. 형식이 `IMU %.3f %.1f`
- 잘못된 `IMU` 줄은 로그 없이 버린다
- ESP32의 `readImu`는 비어 있다. 실제 입력은 이 줄이다

센싱 앱 헤딩: 폰 자세와 무관한 정면 헤딩. 시작 약 2초(100샘플) 동안 `ROTATION_VECTOR`로 자북에 맞춘 뒤 `GAME_ROTATION_VECTOR`를 유지한다. `GAME_ROTATION_VECTOR`가 없으면 `ROTATION_VECTOR`를 그대로 쓴다.

### 3.2 펌웨어가 받는 명령

| 명령 | 동작 |
|---|---|
| `HELP` | 명령 목록 출력 |
| `START` | 기록 시작. 위치를 원점으로 두고 `PHASE,RECORDING` |
| `RETURN` | `RECORDING`에서만 복귀 시작. 아니면 `ERR,RECORDING 상태에서만 복귀 시작 가능` |
| `CANCEL` | 복귀·도착·경로 없음에서 취소. 기록 중이었으면 `RECORDING`으로 돌아감 |
| `MARK` | 기록 중이면 현재 위치를 노드로 확정하고 `MARK,node=...` |
| `BLOCK` | 복귀 중이면 지금 간선을 막고 `NO_ROUTE` |
| `DIR 0~7` | 해당 방향 모터만 계속 진동. 안내 진동은 덮어쓰지 않음 |
| `OFF` | 모터 시험 종료. 복귀 중이면 다음 갱신 때 안내가 다시 나옴 |
| `GRAD ON` / `GRAD OFF` / `GRAD WEAK 0~255` / `GRAD` | 방향 진동 세기 차등. 기본은 꺼짐(기존 ON/OFF). 켜면 DIRECTION이 목표 강하게 + 양옆(±45°) 약하게. `WEAK`는 약한 세기(듀티)로 재부팅하면 `config.h` 값. 설계는 `haptic_gradient_design.md` |
| `SNAP ON` / `SNAP OFF` | 복귀 중 모퉁이 자동 맞춤. 기본은 켜짐 |
| `SIM STEP <heading> [n]` | 센서 없이 n걸음. n 기본 1 |
| `SIM HEAD <h>` | 헤딩만 바꿈 |
| `SELFTEST` / `SELFTEST 1~4` / `SELFTEST NOISE <deg>` | 내장 시나리오. 현재 미션에 영향 없음 |
| `STATUS` | 단계, 모드, 위치, 헤딩, 노드·간선 수, 안내 방향, 햅틱 |
| `DUMP` | 위치, 노드, 간선, 복귀 경로 CSV |
| `TRACK ON` / `TRACK OFF` | 걸음마다 `STEP` 로그. 기본은 꺼짐 |
| `TEST BEGIN <id>` | id는 공백 없는 문자열(BLE로는 8자 이하). `START`처럼 경로 기록을 초기화하고 `TRACK ON`을 켜 `TRACK,ON` + `TESTLOG,BEGIN,<id>,<ms>`. 테스트 중이면 이전 테스트를 `TESTLOG,END,<id>,<ms>,ABORTED`로 끝내고 다시 시작 |
| `TEST END` | `TESTSUM,...` 한 줄 + `TESTLOG,END,<id>,<ms>` + `PHASE,IDLE`(테스트 경로로 복귀하지 않게 IDLE). `TEST BEGIN` 없이 보내면 `ERR` |
| `STEPLEN <m>` | 보폭 설정(0.3~1.2). NVS에 저장, 응답 `CAL,steplen=<m>`. 범위 밖이면 `ERR,STEPLEN 0.3~1.2` |
| `HEADOFF <deg>` | 헤딩 오프셋(-180~180). 모든 헤딩에 더함. NVS에 저장, 응답 `CAL,headoff=<deg>` |
| `CAL` / `CAL RESET` | 현재 보정값 `CAL,steplen=..,headoff=..` 출력 / 기본값(config.h 보폭, 오프셋 0)으로 복원 후 출력 |

**미션 중 거절.** 기록한 경로와 복귀가 같은 보폭·오프셋을 쓰도록, `RETURNING`이거나 테스트가 아닌 `RECORDING`이면 `STEPLEN`, `HEADOFF`, `CAL RESET`, `TEST BEGIN`을 바꾸지 않고 `ERR,BUSY,<STEPLEN|HEADOFF|CAL|TEST>,<단계>`로 답한다. `IDLE`, `ARRIVED`, `NO_ROUTE`, 테스트 중에는 받는다. `CAL`(조회)은 언제나 받는다. 테스트가 아닌 기록 중에 보정하려면 미션을 끝내야 한다(복귀해서 도착, 또는 `BLOCK`으로 경로 없음).

**테스트 중 START.** `START`(허리 스위치 1번, BOOT 짧게 포함)가 테스트 중에 오면 먼저 `TESTLOG,END,<id>,<ms>,ABORTED`를 내고 새 미션을 시작한다. `TESTSUM`은 없다. 대시보드 수집기는 이 줄로 테스트를 닫는다.

**NVS.** 저장 실패(`putFloat`)면 `ERR,CAL save failed - 재부팅 후 이전 값`(RAM 값은 적용됨). 부팅 때 읽은 값이 범위 밖이거나 NaN이면 그 값만 기본값으로 쓰고 `WARN,CAL NVS 값이 범위 밖이라 기본값 사용`.

**IMU.** `nan`/`inf` 값의 `IMU` 줄은 버린다. 걸음 헤딩 평균은 첫 걸음이거나 직전 걸음과 1.5초(`STEP_HEADING_GAP_MS`) 넘게 떨어지면 멈춤 동안의 샘플을 버리고 지금 헤딩을 쓴다. 인자 없는 `SIM STEP`은 지금 헤딩으로 걷고 `HEADOFF`를 한 번만 더한다.

그 밖의 명령은 `ERR,unknown command: <명령>`으로 응답한다. `ENV`, `AUTO`, `SIG`가 여기에 해당한다.

### 3.3 앱이 실제로 보내는 줄

- 센싱 앱·대시보드 앱: 연결 직후 `TRACK ON`
- 센싱 앱: `IMU ...`
- 대시보드 앱: `START`, `RETURN`, `CANCEL`
- 대시보드 개발자 메뉴: `AUTO`, `OFF`, `STATUS`, `DIR 0`~`DIR 7`
- 대시보드 실내/실외 토글: `ENV IN`, `ENV OUT`

대시보드의 `ENV IN` / `ENV OUT` / `AUTO`는 현재 펌웨어가 받지 않는다. 실내외 전환은 허리 스위치 3번(GPIO 21) 또는 BOOT 버튼 길게 누르기로만 된다. 전환되면 `ENV,INDOOR` 또는 `ENV,OUTDOOR`가 나온다. 모드 값만 바뀌고, 안내는 두 모드 모두 PDR 되짚기다.

웹 대시보드(`dashboard-web/`)는 `START`, `RETURN`, `CANCEL`, `BLOCK`, `DIR 0`~`DIR 7`, `OFF`, `SIM STEP`, `SIM HEAD`, 연결 직후 `TRACK ON`, 보정 패널의 `TEST BEGIN`/`TEST END`/`STEPLEN`/`HEADOFF`/`CAL`/`CAL RESET`을 보낸다. `ENV`/`AUTO`는 보내지 않는다.

#### 웹 대시보드 보정 패널 (걸음 오차 분석)

화면 아래 "보정 · 걸음 오차 분석"을 연다. 벨트를 연결하거나 시뮬레이션 중에만 단추가 켜진다. `TRACK ON`이어야 `STEP` 줄이 온다(연결 직후 자동).

1. 테스트 이름을 넣고 **테스트 시작** → 직선으로 걷는다(출발점이 원점, x 동쪽, y 북쪽, 헤딩 0=북 시계 방향) → **테스트 종료**.
2. 실제 걸은 거리(m)를 넣는다. 직선이면 실제 종점 x·y 또는 실제 진행 방향(°)도 넣는다. 직선이 아니면 경로를 "직선 아님"으로 둔다(헤딩 권장값 없음).
3. 결과 표: 거리 오차 %, 종점 오차 m, 헤딩 평균·표준편차·오프셋 오차, 걸음 간격 이상치. 입력이 모자라면 값 대신 이유가 나온다.
4. 권장값: `steplen_new = 실제 거리 ÷ 검출 걸음 수(TESTSUM steps)`(보폭이 일정하면 `적용 보폭 × 실제 거리 ÷ 측정 거리`와 같고, 테스트 중 보폭이 바뀌어도 맞다), `headoff_new = 적용 오프셋 + (실제 방향 − STEP 헤딩 원형 평균)`. STEP 헤딩 원형 표준편차가 15°를 넘으면 `HEADOFF`를 권장하지 않는다. **적용**을 누르면 `STEPLEN`, `HEADOFF`, `CAL`을 차례로 보낸다. 벨트가 미션 중이라 `ERR,BUSY`로 거절하면 패널 상태와 알림에 이유가 나온다. **CAL RESET**은 기본값으로 되돌린다.
5. **이력에 저장**하면 브라우저 `localStorage`(`cbh.calibration.history.v1`, 최대 30개)에 남는다. 체크한 테스트는 합산해(보폭은 거리 가중 평균, 헤딩은 원형 평균, 표준편차 함께) 권장값을 만든다. 걸음 간격 이상치가 있는 테스트는 합산에서 빼고 그 사실을 권장값 옆에 적는다. **JSON 복사**로 내보낸다(다운로드 없음).

`HEADOFF`의 의미: 폰 센싱 앱은 켤 때마다 약 2초 동안 자북에 다시 맞추므로, 헤딩 오차는 앱 세션마다 달라진다. 센싱 앱을 다시 켰으면 `HEADOFF`를 다시 잰다. 상수 오프셋은 기록과 복귀에 똑같이 들어가 되짚기 안내에서는 상쇄되므로, `HEADOFF`는 주로 화면·지도 방향 맞춤용이다. 자이로 드리프트(시간에 따라 변하는 헤딩 오차)는 보정하지 않는다(알려진 한계).

시뮬레이션에서도 같은 명령이 동작한다(기본 보폭 0.7 m, `SIM STEP <방위> [n]`의 방위에 `HEADOFF`가 더해져 `STEP` 헤딩이 된다). 시뮬레이터 센서는 오차가 없으므로 권장값은 적용 중인 값과 같게 나온다. 계산식은 `dashboard-web/src/calibration.js`에 있다.

---

## 4. ESP32 → 폰

Android 대시보드가 파싱하는 줄은 `STEP`, `GUIDE`, `PHASE`다. 웹 대시보드는 여기에 `HAP`를 더한다. 나머지는 수신 로그에 그대로 남는다.

| 줄 | 형식 | 언제 |
|---|---|---|
| 준비 | `COMEBACK HOME ready. 'HELP' 입력 시 명령어 목록` | 부팅 |
| 단계 | `PHASE,RECORDING` | `START` |
| 단계 | `PHASE,RETURNING,retrace=<n> nodes,dist=<m>m` | `RETURN` |
| 단계 | `PHASE,ARRIVED,pos=(x,y)` | 도착 |
| 단계 | `PHASE,NO_ROUTE - 복귀 가능한 경로 없음, 구조 요청 필요` | 경로 없음 |
| 단계 | `PHASE,<IDLE\|RECORDING> (복귀 취소)` | `CANCEL` |
| 안내 | `GUIDE,dir=<0-7>,wp=<node>,remain=<m>m` | 복귀 중 모터 방향이 바뀔 때 |
| 햅틱 보고 | `HAP,<t_ms>,<mask 2자리 16진>` | 모터 GPIO 마스크가 바뀔 때, 그리고 변화가 없어도 1초마다 |
| 햅틱 세기 보고 | `HAPD,<t_ms>,<16자리 16진>` | **차등 모드에서만.** 모터 0~7의 듀티(0~255)를 모터당 2자리로 이어 쓴다. `HAP`가 나갈 때 같은 `t_ms`로 뒤따르고, 듀티만 바뀌어도 나간다. 값은 핀에 낸 **지시 듀티**이며, 약한 모터가 꺼진 상태에서 켜질 때의 시동 킥(30 ms, 최대 듀티)은 넣지 않는다(핀의 순간 듀티와 30 ms 동안 다르다). 최대 32바이트 |
| 차등 | `GRAD,<ON\|OFF>,weak=<n>` | `GRAD` 명령 응답 |
| 걸음 | `STEP,<t_ms>,<x>,<y>,<heading>` | `TRACK ON`이고 걸음이 있을 때 |
| 맞춤 | `SNAP,node=<id>,shift=(dx,dy),<m>m` | 모퉁이 맞춤이 일어났을 때 |
| 맞춤 | `SNAP,ON` / `SNAP,OFF` | `SNAP` 명령 |
| 추적 | `TRACK,ON` / `TRACK,OFF` | `TRACK` 명령 |
| 테스트 | `TESTLOG,BEGIN,<id>,<ms>` / `TESTLOG,END,<id>,<ms>` | `TEST BEGIN` / `TEST END` |
| 테스트 | `TESTLOG,END,<id>,<ms>,ABORTED` | 테스트 중 `START`·`TEST BEGIN`. `TESTSUM` 없음 |
| 테스트 | `TESTSUM,<id>,steps=<n>,x=<m>,y=<m>,head=<deg>,dist=<m>,steplen=<m>,headoff=<deg>,snap=<0\|1>` | `TEST END`. dist = 걸음 누적 이동거리, x/y = 원점 기준 현재 위치 |
| 보정 | `CAL,steplen=<m>` / `CAL,headoff=<deg>` / `CAL,steplen=..,headoff=..` | `STEPLEN` / `HEADOFF` / `CAL` |
| 모드 | `ENV,INDOOR` / `ENV,OUTDOOR` | 스위치·BOOT 길게 |
| 스위치 | `SW,<1-4>,GPIO<pin>` | 허리 스위치 눌림 |
| 모터 | `MOTOR,DIR,<0-7>` / `MOTOR,OFF` | `DIR` / `OFF` |
| 차단 | `BLOCK,manual,edge=<a>-<b>,retrace blocked` | 복귀 중 `BLOCK` |
| 상태 | `STATUS,phase=...,env=IN\|OUT,pos=(x,y),heading=...,nodes=...,edges=...,guide=...,haptic=...,grad=ON\|OFF` | `STATUS` |
| 덤프 | `POS,...` / `NODE,...` / `EDGE,...` / `ROUTE,...` | `DUMP` |
| 오류 | `ERR,...` | 잘못된 명령, 복귀 조건 실패 |
| 오류 | `ERR,BUSY,<명령>,<단계>` | 미션 중 `STEPLEN`/`HEADOFF`/`CAL RESET`/`TEST BEGIN` |
| 오류 | `ERR,CAL save failed - 재부팅 후 이전 값` | NVS 저장 실패 |
| 경고 | `WARN,graph full - 노드/간선 한도 초과` | 그래프 한도 |
| 경고 | `WARN,CAL NVS 값이 범위 밖이라 기본값 사용` | 부팅 때 NVS 값 이상 |

`PHASE` 파서는 `PHASE,` 다음 첫 토큰만 단계 이름으로 쓴다. `GUIDE` 파서는 `GUIDE,dir=,wp=,remain=m` 형식을 본다.

`HAPD` 예: `HAPD,5000,96FF960000000000`(`DIR 1`, 모터 0 약 0x96, 1 강 0xFF, 2 약 0x96). 옛 대시보드는 이 줄을 로그로만 남기고, `HAP` 의미(켜짐 비트)는 그대로다. 새 대시보드는 `HAPD`가 없으면 켜진 모터를 모두 강함으로 본다.

`HAP` 예: `HAP,1234567,04`. `t_ms`는 펌웨어 `millis()`, `mask`의 bit i는 모터 i GPIO가 지금 ON이라는 뜻이다. 최대 길이 `HAP,4294967295,FF`는 17바이트다. 이 값은 펌웨어가 핀에 내라고 지시한 상태이며, 모터가 실제로 떨렸다는 증거가 아니다. 하트비트는 기존 `logLine` 경로를 그대로 써서 시리얼과 BLE에 같이 낸다. 분기를 두지 않는 편이 단순하고, 초당 1줄은 시리얼 확인에도 쓸 수 있다.

---

## 5. 하드웨어 입력

| 입력 | 핀 | 동작 |
|---|---|---|
| 모터 0~7 | `{27, 23, 25, 14, 32, 33, 26, 13}` | 정면부터 시계방향. 핀에 확인용 LED가 같이 연결된다는 주석이 있다 |
| 스위치 1 | GPIO 18 | `START` |
| 스위치 2 | GPIO 19 | `RETURN` |
| 스위치 3 | GPIO 21 | 실내↔실외 전환 |
| 스위치 4 | GPIO 22 | `CANCEL` |
| BOOT | GPIO 0 | 짧게: 대기→기록→복귀→취소. 길게 1.5초: 실내↔실외 |

시리얼: 115200, 줄 끝 LF.

---

## 6. 앱이 기록만 하고 보내지 않는 것

센싱 앱 CSV:

- `sensors.csv`: `t_ns,type,v0,v1,v2,v3` — acc, gyro, mag, rv, grv
- `gps.csv`: `t_ns,lat,lon,acc_m,speed_mps,bearing_deg,alt_m`

GPS는 BLE로 보내지 않는다.

---

## 개정 이력

| 버전 | 날짜 | 내용 |
|---|---|---|
| v0.1 | 2026-09-23 | 초안. ESP32 손목당 1개, 무선 2연결 |
| v0.2 | 2026-09-23 | ESP32 허리 통합, 손목 2모터, 바이너리 GATT |
| v1.0 | 2026-12-20 | `main` 코드 기준. NUS 텍스트, 허리 8모터, 센싱/대시보드 분리 |
| v1.1 | 2026-12-20 | `HAP` 모터 GPIO 보고 추가. 웹 대시보드용 |
| v1.2 | 2026-12-21 | `GRAD` 명령과 `HAPD` 세기 보고 추가(기본 꺼짐, 기존 줄은 그대로) |
| v1.3 | 2026-12-21 | PR #11: `TEST BEGIN/END`, `TESTLOG`/`TESTSUM`, `STEPLEN`, `HEADOFF`, `CAL`(NVS 저장). PR #12: 새 웹 대시보드에 보정 패널 이식 |
| v1.4 | 2026-12-21 | PR #13: 미션 중 보정 변경 거절(`ERR,BUSY`), `TEST END` 후 `IDLE`, 테스트 중 `START`는 `TESTLOG,END,..,ABORTED`, `TEST BEGIN`이 `TRACK ON`, NVS 저장 실패·부팅 값 검증, `IMU` nan/inf 무시, 테스트 id 8자(BLE 20바이트), 보폭 권장식 `실제 거리 ÷ 걸음 수`, 헤딩 표준편차·걸음 간격 이상치 게이트 |
