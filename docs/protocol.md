# Come Back Home 통신 규약

| 항목 | 내용 |
|---|---|
| 기준 | GitHub `main` (`c1820a3`, 2026-12-21) + 실시간 헤딩(`HEAD`) PR |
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
- 센싱 앱(Android)은 연결 직후 한 번 연결 우선순위 HIGH(`requestConnectionPriority`)와 MTU 185(`requestMtu`)를 요청한다. 거절·실패하면 지금처럼 진행한다. ESP32는 MTU를 따로 올리지 않으므로 실제 MTU는 기본값(23)일 수 있고, TX는 그대로 20바이트 조각이다. 웹 대시보드(Web Bluetooth)는 연결 우선순위를 정할 수 없다.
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
| `ASSIST ON` / `ASSIST OFF` | 개선 복귀 안내(막힘 추론, 구간 따라가기, 되돌아온 구간 건너뛰기, 끊김 동안 이어 세기). 기본은 꺼짐. 복귀 중에는 거절한다(`ERR,BUSY,ASSIST,RETURNING`). 켜면 `SNAP`은 쓰지 않는다. 켜져 있으면 진입 때도 걸음 박자를 보고 놓친 걸음과 두 번 센 걸음을 바로잡는다(`TEST` 중에는 하지 않음). 사람으로 시험하기 전이다 |
| `SIM STEP <heading> [n]` | 센서 없이 n걸음. n 기본 1 |
| `SIM HEAD <h>` | 헤딩만 바꿈 |
| `SELFTEST` / `SELFTEST 1~4` / `SELFTEST NOISE <deg>` | 내장 시나리오. 현재 미션에 영향 없음 |
| `STATUS` | 단계, 모드, 위치, 헤딩, 노드·간선 수, 안내 방향, 햅틱 |
| `DUMP` | 위치, 노드, 간선, 복귀 경로 CSV |
| `TRACK ON` / `TRACK OFF` | 걸음마다 `STEP` 로그 + 순간 헤딩 `HEAD` 보고. 기본은 꺼짐 |
| `TEST BEGIN <id>` | id는 공백 없는 문자열(BLE로는 8자 이하). `START`처럼 경로 기록을 초기화하고 `TRACK ON`을 켜 `TRACK,ON` + `TESTLOG,BEGIN,<id>,<ms>`. 테스트 중이면 이전 테스트를 `TESTLOG,END,<id>,<ms>,ABORTED`로 끝내고 다시 시작 |
| `TEST END` | `TESTSUM,...` 한 줄 + `TESTLOG,END,<id>,<ms>` + `PHASE,IDLE`(테스트 경로로 복귀하지 않게 IDLE). `TEST BEGIN` 없이 보내면 `ERR` |
| `STEPLEN <m>` | 보폭 설정(0.3~1.2). NVS에 저장, 응답 `CAL,steplen=<m>`. 범위 밖이면 `ERR,STEPLEN 0.3~1.2` |
| `HEADOFF <deg>` | 헤딩 오프셋(-180~180). 모든 헤딩에 더함. NVS에 저장, 응답 `CAL,headoff=<deg>` |
| `SLOWSTEP <0~1.5>` | 느린 걸음(간격 0.7초 초과)을 줄여 세는 세기. 줄일 몫에 곱한다. 1은 v1.6과 같음(기본), 0은 줄이지 않음. NVS에 저장, 응답 `CAL,slow=<값>`. 범위 밖이면 `ERR` |
| `CAL` / `CAL RESET` | 현재 보정값 `CAL,steplen=..,headoff=..,slow=..` 출력 / 기본값(config.h 보폭, 오프셋 0, 느린 걸음 1)으로 복원 후 출력 |

**보정 잠금.** 기록한 경로·테스트 걸음이 한 가지 보폭·오프셋만 쓰도록 단계별로 막는다. 거절하면 값을 바꾸지 않고 `ERR,BUSY,<STEPLEN|HEADOFF|SLOWSTEP|CAL|TEST|RETURN>,<단계>`로 답한다(테스트 중이면 단계 자리에 `TEST`).
- `STEPLEN`, `HEADOFF`, `SLOWSTEP`, `CAL RESET`: **`IDLE`에서만** 받는다. 테스트 중, `RECORDING`, `RETURNING`, `ARRIVED`, `NO_ROUTE`에서는 거절한다(`ARRIVED`/`NO_ROUTE`에서 바꾸고 `CANCEL`하면 같은 기록이 다른 값으로 이어지기 때문). `IDLE`은 부팅 직후와 `TEST END`(또는 테스트 중 BOOT 짧게) 뒤에 된다. 그래서 보정은 "테스트 → `TEST END` → 적용" 순서로 한다. 실제 미션 뒤라면 도착·경로 없음에서 `TEST BEGIN` → `TEST END`로 `IDLE`을 만든다.
- `TEST BEGIN`: `IDLE`, `ARRIVED`, `NO_ROUTE`, 테스트 중(재시작)에 받는다. `RETURNING`과 테스트가 아닌 `RECORDING`에서는 거절한다.
- 테스트 중 `RETURN`(허리 스위치 2번 포함)은 `ERR,BUSY,RETURN,TEST - TEST END 먼저`로 거절한다. 테스트는 `RECORDING` 안에서만 열려 있다.
- `CAL`(조회)은 언제나 받는다.

**테스트 중 START·BOOT.** `START`(허리 스위치 1번)가 테스트 중에 오면 먼저 `TESTLOG,END,<id>,<ms>,ABORTED`를 내고 새 미션을 시작한다. BOOT 짧게는 테스트 중이면 복귀를 시작하지 않고 `TESTLOG,END,<id>,<ms>,ABORTED` + `PHASE,IDLE`로 테스트만 끝낸다. 둘 다 `TESTSUM`은 없고, 대시보드 수집기는 이 줄로 테스트를 닫는다. 새 미션(`START`/`TEST BEGIN`)마다 걸음 헤딩 평균도 비운다.

**NVS.** 저장 실패(`putFloat`)면 `ERR,CAL save failed - 재부팅 후 이전 값`(RAM 값은 적용됨). 부팅 때 읽은 값이 범위 밖이거나 NaN이면 그 값만 기본값으로 쓰고 `WARN,CAL NVS 값이 범위 밖이라 기본값 사용`.

**IMU.** `nan`/`inf` 값의 `IMU` 줄은 버린다. 걸음 헤딩 평균은 첫 걸음이거나 직전 걸음과 1.5초(`STEP_HEADING_GAP_MS`) 넘게 떨어지면 멈춤 동안의 샘플을 버리고 지금 헤딩을 쓴다. 인자 없는 `SIM STEP`은 지금 헤딩으로 걷고 `HEADOFF`를 한 번만 더한다.

그 밖의 명령은 `ERR,unknown command: <명령>`으로 응답한다. `ENV`, `AUTO`, `SIG`가 여기에 해당한다.

### 3.3 앱이 실제로 보내는 줄

- 센싱 앱·대시보드 앱: 연결 직후 `TRACK ON`
- 센싱 앱: `IMU ...`
- 대시보드 앱: `START`, `RETURN`, `CANCEL`
- 대시보드 개발자 메뉴: `AUTO`, `OFF`, `STATUS`, `DIR 0`~`DIR 7`
- 대시보드 실내/실외 토글: `ENV IN`, `ENV OUT`

대시보드의 `ENV IN` / `ENV OUT` / `AUTO`는 현재 펌웨어가 받지 않는다. 실내외 전환은 BOOT 버튼 길게 누르기로만 된다(허리 스위치 3번은 임시로 꺼 둠). 전환되면 `ENV,INDOOR` 또는 `ENV,OUTDOOR`가 나온다. 모드 값만 바뀌고, 안내는 두 모드 모두 PDR 되짚기다.

웹 대시보드(`dashboard-web/`)는 `START`, `RETURN`, `CANCEL`, `BLOCK`, `DIR 0`~`DIR 7`, `OFF`, `SIM STEP`, `SIM HEAD`, 연결 직후 `TRACK ON`, 보정 패널의 `TEST BEGIN`/`TEST END`/`STEPLEN`/`HEADOFF`/`SLOWSTEP`/`CAL`/`CAL RESET`을 보낸다. `ENV`/`AUTO`는 보내지 않는다.

#### 웹 대시보드 보정 패널 (걸음 오차 분석)

화면 아래 "보정 · 걸음 오차 분석"을 연다. 벨트를 연결했을 때만 단추가 켜진다. `TRACK ON`이어야 `STEP` 줄이 온다(연결 직후 자동).

1. 테스트 이름을 넣고 **보정 테스트 시작** → 직선으로 걷는다(출발점이 원점, x 동쪽, y 북쪽, 헤딩 0=북 시계 방향) → **보정 테스트 종료**.
2. 실제 걸은 거리(m)를 넣는다. 직선이면 실제 종점 x·y 또는 실제 진행 방향(°)도 넣는다. 직선이 아니면 경로를 "직선 아님"으로 둔다(헤딩 권장값 없음).
3. 결과 표: 거리 오차 %, 종점 오차 m, 헤딩 평균·표준편차·오프셋 오차, 걸음 간격 이상치. 입력이 모자라면 값 대신 이유가 나온다.
4. 권장값: `steplen_new = 실제 거리 ÷ 걸음 수`(걸음 수는 TESTSUM `steps`. 느린 걸음을 줄여 세어 `dist ÷ steplen`이 `steps`보다 반 걸음 넘게 작으면 `dist ÷ steplen`을 쓴다), `headoff_new = 적용 오프셋 + (실제 방향 − STEP 헤딩 원형 평균)`. STEP 헤딩 원형 표준편차가 15°를 넘으면 `HEADOFF`를 권장하지 않는다. 느리게 걸은 시험(`cut`이 걸음 수의 5% 넘음)을 보통 시험과 함께 합산하면 `STEPLEN`은 보통 시험만으로 구하고 `SLOWSTEP = (Σ걸음 − Σ거리 ÷ 보폭) ÷ Σcut`(0~1.5)을 더한다. **적용**을 누르면 `STEPLEN`, `HEADOFF`, `SLOWSTEP`, `CAL`을 차례로 보낸다. 벨트가 `IDLE`이 아니라 `ERR,BUSY`로 거절하면 패널 상태와 알림에 이유와 할 일이 나온다. `TEST END` 직후에는 `IDLE`이라 바로 적용된다. `PHASE,IDLE`이 오면 대시보드 지도 경로는 비워지고, 테스트 결과는 보정 패널에 남는다. **CAL RESET**은 기본값으로 되돌린다.
5. **이력에 저장**하면 브라우저 `localStorage`(`cbh.calibration.history.v1`, 최대 30개)에 남는다. 체크한 테스트는 합산해(보폭은 거리 가중 평균, 헤딩은 원형 평균, 표준편차 함께) 권장값을 만든다. 걸음 간격 이상치가 있는 테스트는 합산에서 빼고 그 사실을 권장값 옆에 적는다. **JSON 복사**로 내보낸다(다운로드 없음).

`HEADOFF`의 의미: 폰 센싱 앱은 켤 때마다 약 2초 동안 자북에 다시 맞추므로, 헤딩 오차는 앱 세션마다 달라진다. 센싱 앱을 다시 켰으면 `HEADOFF`를 다시 잰다. 상수 오프셋은 기록과 복귀에 똑같이 들어가 되짚기 안내에서는 상쇄되므로, `HEADOFF`는 주로 화면·지도 방향 맞춤용이다. 자이로 드리프트(시간에 따라 변하는 헤딩 오차)는 보정하지 않는다(알려진 한계).

계산식은 `dashboard-web/src/calibration.js`에 있다.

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
| 걸음 | `STEP,<t_ms>,<x>,<y>,<heading>` | `TRACK ON`이고 걸음이 있을 때. heading은 직전 2걸음 평균(기록용). `ASSIST`가 켜져 있으면 두 번 센 것으로 보아 버린 걸음은 줄이 없고, 놓친 걸음을 채운 줄은 두 걸음만큼 움직인다 |
| 헤딩 | `HEAD,<deg>` | `TRACK ON`일 때 순간 헤딩(`HEADOFF` 포함, 0~360, 소수 1자리). 최대 20Hz(50 ms 간격), 직전 보고보다 1° 이상 바뀌었거나 1초가 지났을 때만. 최대 11바이트(`HEAD,359.9`) |
| 맞춤 | `SNAP,node=<id>,shift=(dx,dy),<m>m` | 모퉁이 맞춤이 일어났을 때 |
| 맞춤 | `SNAP,ON` / `SNAP,OFF` | `SNAP` 명령 |
| 개선 안내 | `ASSIST,ON` / `ASSIST,OFF` | `ASSIST` 명령 |
| 개선 안내 | `ASSIST,<CORNER\|PROBE\|FOUND>,wp=<id>` | 모퉁이에 닿았다고 봄 / 앞이 막혔다고 보고 옆으로 옮김 / 길을 다시 찾음 |
| 개선 안내 | `COAST,<BEGIN\|END>,<x>,<y>` | 복귀 중 센서가 0.4초 넘게 끊겨 위치를 이어 세기 시작함 / 센서가 돌아옴 |
| 추적 | `TRACK,ON` / `TRACK,OFF` | `TRACK` 명령 |
| 테스트 | `TESTLOG,BEGIN,<id>,<ms>` / `TESTLOG,END,<id>,<ms>` | `TEST BEGIN` / `TEST END` |
| 테스트 | `TESTLOG,END,<id>,<ms>,ABORTED` | 테스트 중 `START`·`TEST BEGIN`·BOOT 짧게. `TESTSUM` 없음 |
| 테스트 | `TESTSUM,<id>,steps=<n>,x=<m>,y=<m>,head=<deg>,dist=<m>,steplen=<m>,headoff=<deg>,snap=<0\|1>,slow=<값>,cut=<걸음>` | `TEST END`. dist = 걸음 누적 이동거리, x/y = 원점 기준 현재 위치, cut = 느린 걸음이라 줄일 몫의 합(걸음 수, `SLOWSTEP`을 곱하기 전) |
| 보정 | `CAL,steplen=<m>` / `CAL,headoff=<deg>` / `CAL,slow=<값>` / `CAL,steplen=..,headoff=..,slow=..` | `STEPLEN` / `HEADOFF` / `SLOWSTEP` / `CAL` |
| 모드 | `ENV,INDOOR` / `ENV,OUTDOOR` | 스위치·BOOT 길게 |
| 스위치 | `SW,<1-4>,GPIO<pin>` | 허리 스위치 눌림 |
| 모터 | `MOTOR,DIR,<0-7>` / `MOTOR,OFF` | `DIR` / `OFF` |
| 차단 | `BLOCK,manual,edge=<a>-<b>,retrace blocked` | 복귀 중 `BLOCK` |
| 상태 | `STATUS,phase=...,env=IN\|OUT,pos=(x,y),heading=...,nodes=...,edges=...,guide=...,haptic=...,grad=ON\|OFF` | `STATUS` |
| 덤프 | `POS,...` / `NODE,...` / `EDGE,...` / `ROUTE,...` | `DUMP` |
| 오류 | `ERR,...` | 잘못된 명령, 복귀 조건 실패 |
| 오류 | `ERR,BUSY,<명령>,<단계>` | `IDLE` 밖의 `STEPLEN`/`HEADOFF`/`SLOWSTEP`/`CAL RESET`, 복귀·기록 중 `TEST BEGIN`, 테스트 중 `RETURN` |
| 오류 | `ERR,CAL save failed - 재부팅 후 이전 값` | NVS 저장 실패 |
| 경고 | `WARN,graph full - 노드/간선 한도 초과` | 그래프 한도 |
| 경고 | `WARN,CAL NVS 값이 범위 밖이라 기본값 사용` | 부팅 때 NVS 값 이상 |

`PHASE` 파서는 `PHASE,` 다음 첫 토큰만 단계 이름으로 쓴다. `GUIDE` 파서는 `GUIDE,dir=,wp=,remain=m` 형식을 본다.

`HAPD` 예: `HAPD,5000,96FF960000000000`(`DIR 1`, 모터 0 약 0x96, 1 강 0xFF, 2 약 0x96). 옛 대시보드는 이 줄을 로그로만 남기고, `HAP` 의미(켜짐 비트)는 그대로다. 새 대시보드는 `HAPD`가 없으면 켜진 모터를 모두 강함으로 본다.

`HEAD`와 `STEP`의 차이: `HEAD`는 IMU마다 바뀌는 순간 헤딩으로, 복귀 안내 모터와 대시보드 화살표가 쓴다. `STEP`의 heading은 허리 흔들림을 줄인 직전 2걸음 평균으로, 위치·경로 기록·보정 분석이 쓴다. 대시보드는 `HEAD`가 2.5초 넘게 없으면(옛 펌웨어, `TRACK OFF`) 마지막 `STEP` 헤딩으로 화살표를 그린다. BLE 부담: 최악 초당 10줄 × (10바이트 + 개행 1바이트) = 110 B/s, notify 20회/s(줄 본문 1회 + 개행 1회).

`HAP` 예: `HAP,1234567,04`. `t_ms`는 펌웨어 `millis()`, `mask`의 bit i는 모터 i GPIO가 지금 ON이라는 뜻이다. 최대 길이 `HAP,4294967295,FF`는 17바이트다. 이 값은 펌웨어가 핀에 내라고 지시한 상태이며, 모터가 실제로 떨렸다는 증거가 아니다. 하트비트는 기존 `logLine` 경로를 그대로 써서 시리얼과 BLE에 같이 낸다. 분기를 두지 않는 편이 단순하고, 초당 1줄은 시리얼 확인에도 쓸 수 있다.

---

## 5. 하드웨어 입력

| 입력 | 핀 | 동작 |
|---|---|---|
| 모터 0~7 | `{27, 23, 25, 14, 32, 33, 26, 13}` | 정면부터 시계방향. 핀에 확인용 LED가 같이 연결된다는 주석이 있다 |
| 스위치 1~4 | | **2026-12-27부터 임시로 꺼 둠**(`main.cpp`에서 호출 안 함, `SW` 줄도 안 나옴). 아래는 켰을 때의 동작 |
| 스위치 1 | GPIO 18 | `START` |
| 스위치 2 | GPIO 19 | `RETURN` |
| 스위치 3 | GPIO 21 | 실내↔실외 전환 |
| 스위치 4 | GPIO 22 | `CANCEL` |
| BOOT | GPIO 0 | 짧게: 대기→기록→복귀→취소(테스트 중이면 테스트 중단 → 대기). 길게 1.5초: 실내↔실외 |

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
| v1.4 | 2026-12-21 | PR #13: 보정값 변경은 `IDLE`에서만(`ERR,BUSY`), `TEST END` 후 `IDLE`, 테스트 중 `START`·BOOT 짧게는 `TESTLOG,END,..,ABORTED`(BOOT는 `IDLE`로), 테스트 중 `RETURN` 거절, 미션 시작 때 걸음 헤딩 평균 초기화, `TEST BEGIN`이 `TRACK ON`, NVS 저장 실패·부팅 값 검증, `IMU` nan/inf 무시, 테스트 id 8자(BLE 20바이트), 보폭 권장식 `실제 거리 ÷ 걸음 수`, 헤딩 표준편차·걸음 간격 이상치 게이트 |
| v1.5 | 2026-12-21 | 실시간 헤딩 `HEAD,<deg>` 추가(대시보드 화살표용, 없으면 대시보드는 `STEP` 헤딩 사용). 복귀 중 `IMU` 헤딩이 오면 안내를 바로 다시 계산(100 ms 타이머는 그대로 둠). 걸음은 안내용 헤딩을 바꾸지 않음 |
| v1.6 | 2026-12-27 | PR #24: 느린 걸음 보폭 축소(`STEP`의 x/y와 `TESTSUM`의 `dist`에 반영, 줄 형식은 그대로), 걸음 검출 기준 완화, 보폭 권장식이 줄여 센 걸음을 반영, 허리 스위치 임시 비활성화 |
| v1.7 | 2026-12-27 | `SLOWSTEP` 명령 추가, `CAL`에 `slow`, `TESTSUM` 끝에 `slow`와 `cut` 추가(앞 항목은 그대로, 기본값이면 걸음 계산도 그대로). 개선 안내(`ASSIST`)의 막힘 시간, 되돌아온 구간, 도착 시점 변경 |
| v1.8 | 2026-12-27 | 개선 안내(`ASSIST`)를 켰을 때만: 걸음 박자로 놓친 걸음과 두 번 센 걸음을 바로잡음, 도착은 계산한 출발점을 0.4 m 지나거나 그 근처에서 멈추면 알림. 명령과 줄 형식은 그대로이고, 꺼져 있으면(기본) 동작도 그대로 |
