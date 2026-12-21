# Come Back Home 통신 규약

| 항목 | 내용 |
|---|---|
| 기준 | GitHub `main` (`aa34cd2`, 2026-12-20) |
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
| `SNAP ON` / `SNAP OFF` | 복귀 중 모퉁이 자동 맞춤. 기본은 켜짐 |
| `SIM STEP <heading> [n]` | 센서 없이 n걸음. n 기본 1 |
| `SIM HEAD <h>` | 헤딩만 바꿈 |
| `SELFTEST` / `SELFTEST 1~4` / `SELFTEST NOISE <deg>` | 내장 시나리오. 현재 미션에 영향 없음 |
| `STATUS` | 단계, 모드, 위치, 헤딩, 노드·간선 수, 안내 방향, 햅틱 |
| `DUMP` | 위치, 노드, 간선, 복귀 경로 CSV |
| `TRACK ON` / `TRACK OFF` | 걸음마다 `STEP` 로그. 기본은 꺼짐 |
| `TEST BEGIN <id>` | id는 공백 없는 문자열. `START`처럼 경로 기록을 초기화하고 `TESTLOG,BEGIN,<id>,<ms>`. `RECORDING` 중이어도 다시 시작 |
| `TEST END` | `TESTSUM,...` 한 줄 + `TESTLOG,END,<id>,<ms>`. `TEST BEGIN` 없이 보내면 `ERR` |
| `STEPLEN <m>` | 보폭 설정(0.3~1.2). NVS에 저장, 응답 `CAL,steplen=<m>`. 범위 밖이면 `ERR,STEPLEN 0.3~1.2` |
| `HEADOFF <deg>` | 헤딩 오프셋(-180~180). 모든 헤딩에 더함. NVS에 저장, 응답 `CAL,headoff=<deg>` |
| `CAL` / `CAL RESET` | 현재 보정값 `CAL,steplen=..,headoff=..` 출력 / 기본값(config.h 보폭, 오프셋 0)으로 복원 후 출력 |

그 밖의 명령은 `ERR,unknown command: <명령>`으로 응답한다. `ENV`, `AUTO`, `SIG`가 여기에 해당한다.

### 3.3 앱이 실제로 보내는 줄

- 센싱 앱·대시보드 앱: 연결 직후 `TRACK ON`
- 센싱 앱: `IMU ...`
- 대시보드 앱: `START`, `RETURN`, `CANCEL`
- 대시보드 개발자 메뉴: `AUTO`, `OFF`, `STATUS`, `DIR 0`~`DIR 7`
- 대시보드 실내/실외 토글: `ENV IN`, `ENV OUT`

대시보드의 `ENV IN` / `ENV OUT` / `AUTO`는 현재 펌웨어가 받지 않는다. 실내외 전환은 허리 스위치 3번(GPIO 21) 또는 BOOT 버튼 길게 누르기로만 된다. 전환되면 `ENV,INDOOR` 또는 `ENV,OUTDOOR`가 나온다. 모드 값만 바뀌고, 안내는 두 모드 모두 PDR 되짚기다.

---

## 4. ESP32 → 폰

앱이 파싱하는 줄은 `STEP`, `GUIDE`, `PHASE`다. 나머지는 대시보드 수신 로그에 그대로 남는다.

| 줄 | 형식 | 언제 |
|---|---|---|
| 준비 | `COMEBACK HOME ready. 'HELP' 입력 시 명령어 목록` | 부팅 |
| 단계 | `PHASE,RECORDING` | `START` |
| 단계 | `PHASE,RETURNING,retrace=<n> nodes,dist=<m>m` | `RETURN` |
| 단계 | `PHASE,ARRIVED,pos=(x,y)` | 도착 |
| 단계 | `PHASE,NO_ROUTE - 복귀 가능한 경로 없음, 구조 요청 필요` | 경로 없음 |
| 단계 | `PHASE,<IDLE\|RECORDING> (복귀 취소)` | `CANCEL` |
| 안내 | `GUIDE,dir=<0-7>,wp=<node>,remain=<m>m` | 복귀 중 모터 방향이 바뀔 때 |
| 걸음 | `STEP,<t_ms>,<x>,<y>,<heading>` | `TRACK ON`이고 걸음이 있을 때 |
| 맞춤 | `SNAP,node=<id>,shift=(dx,dy),<m>m` | 모퉁이 맞춤이 일어났을 때 |
| 맞춤 | `SNAP,ON` / `SNAP,OFF` | `SNAP` 명령 |
| 추적 | `TRACK,ON` / `TRACK,OFF` | `TRACK` 명령 |
| 테스트 | `TESTLOG,BEGIN,<id>,<ms>` / `TESTLOG,END,<id>,<ms>` | `TEST BEGIN` / `TEST END` |
| 테스트 | `TESTSUM,<id>,steps=<n>,x=<m>,y=<m>,head=<deg>,dist=<m>,steplen=<m>,headoff=<deg>,snap=<0\|1>` | `TEST END`. dist = 걸음 누적 이동거리, x/y = 원점 기준 현재 위치 |
| 보정 | `CAL,steplen=<m>` / `CAL,headoff=<deg>` / `CAL,steplen=..,headoff=..` | `STEPLEN` / `HEADOFF` / `CAL` |
| 모드 | `ENV,INDOOR` / `ENV,OUTDOOR` | 스위치·BOOT 길게 |
| 스위치 | `SW,<1-4>,GPIO<pin>` | 허리 스위치 눌림 |
| 모터 | `MOTOR,DIR,<0-7>` / `MOTOR,OFF` | `DIR` / `OFF` |
| 차단 | `BLOCK,manual,edge=<a>-<b>,retrace blocked` | 복귀 중 `BLOCK` |
| 상태 | `STATUS,phase=...,env=IN\|OUT,pos=(x,y),heading=...,nodes=...,edges=...,guide=...,haptic=...` | `STATUS` |
| 덤프 | `POS,...` / `NODE,...` / `EDGE,...` / `ROUTE,...` | `DUMP` |
| 오류 | `ERR,...` | 잘못된 명령, 복귀 조건 실패 |
| 경고 | `WARN,graph full - 노드/간선 한도 초과` | 그래프 한도 |

`PHASE` 파서는 `PHASE,` 다음 첫 토큰만 단계 이름으로 쓴다. `GUIDE` 파서는 `GUIDE,dir=,wp=,remain=m` 형식을 본다.

---

## 5. 하드웨어 입력

| 입력 | 핀 | 동작 |
|---|---|---|
| 모터 0~7 | `{32, 13, 27, 14, 26, 33, 25, 23}` | 정면부터 시계방향. 핀에 확인용 LED가 같이 연결된다는 주석이 있다 |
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
