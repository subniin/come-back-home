# 발표용 대시보드 업데이트 설계 + iOS 설치 방법

| 항목 | 내용 |
|---|---|
| 기준 | GitHub `main` `22f6bd3` (2026-12-20). 이 문서는 조사·설계만 담고, 제품 코드는 바꾸지 않았다 |
| 대상 독자 | 이 대화 없이 구현할 다음 단계 에이전트 |
| 출처 표기 | 파일 경로는 저장소 기준. 웹 출처는 4절 끝 표. 확인하지 못한 것은 "확인 필요" |

## 0. 결론 요약

1. **현재 대시보드는 Android 네이티브(Java)다.** iOS에서 돌릴 방법이 없고, 3D를 넣으려면 새 렌더링 스택이 필요하다. 그래서 **정적 웹 대시보드(Web Bluetooth + Three.js)를 새로 추가**한다. Android 대시보드 앱은 그대로 둔다.
2. **3D 벨트의 표시 근거는 "벨트가 보고한 모터 마스크"만 쓴다.** 현재 프로토콜에는 이 보고가 없다. 펌웨어에 `HAP,<ms>,<hex>` 한 줄(변화 시 + 1초 하트비트)을 추가해야 한다. `GUIDE`로 칠하면 "앱의 추정"일 뿐이라 쓰지 않는다.
3. **보고의 한계.** `HAP`는 ESP32가 GPIO에 출력하라고 지시한 값이다. 모터가 실제로 떨렸는지는 알 수 없다(7절).
4. **모델링은 코드로 만든 단순 형상**(타원 링 + 박스 8개)을 쓴다. Blender 파이프라인은 쓰지 않는다(3.6절).
5. **iOS는 무료·Mac 없음·결제 없음 조건에서 "같은 웹 대시보드를 Bluefy 브라우저에서 연다"를 추천한다.** Safari는 Web Bluetooth를 지원하지 않는다(4절).
6. **발표는 Windows 노트북 Chrome/Edge 한 대로 진행하는 것을 기본**으로 한다(프로젝터 연결, Web Bluetooth 지원, `localhost`는 보안 컨텍스트).

## 1. 현재 대시보드 현황 (파일 근거)

### 1.1 기술 스택·빌드

| 항목 | 값 | 근거 |
|---|---|---|
| 언어/UI | Java, 코드로 만든 View (XML 레이아웃 없음), Canvas 그리기 | `android/dashboard/.../MainActivity.java`(318줄), `PathView.java`(111줄), `core/Ui.java` |
| 모듈 | `:core`(BLE·프로토콜·헤딩), `:sensor`(센싱 앱), `:dashboard`(대시보드 앱) | `android/settings.gradle` |
| 빌드 | AGP 8.7.3, Gradle 8.9, compileSdk/targetSdk 35, minSdk 29, Java 17 | `android/build.gradle`, `android/gradle/wrapper/gradle-wrapper.properties`, `android/dashboard/build.gradle` |
| 통신 | BLE Central, Nordic UART Service(NUS) 텍스트 줄. 광고명 `ComeBackHome`. 외부 라이브러리 없음 | `core/BleLink.java`, `docs/protocol.md` |
| 화면 | 머리줄(연결 칩·연결/해제) → 경로 카드(단계·경유점·남은 거리·경로 캔버스·방향 화살표) → 시작/복귀/취소 → 실내/실외 토글 → 접이식 개발자 메뉴(`AUTO`,`OFF`,`STATUS`,`DIR 0~7`, 수신 로그) | `MainActivity.java` |
| 파싱하는 줄 | `STEP`, `GUIDE`, `PHASE`만. 나머지는 로그에 그대로 | `core/LineProtocol.java` |
| 모터 상태 | **표시하지 않는다.** `GUIDE.dir`의 화살표만 있다 | `PathView.drawArrow` |

### 1.2 빌드·테스트 명령 (이 worktree에서 실제로 돌려 본 것)

```bash
# 펌웨어 PC 시뮬레이션 (g++ 16.2.0, 통과 확인)
cd firmware/test
g++ -std=c++17 -O2 -I../src/core sim_test.cpp ../src/core/*.cpp -o sim && ./sim        # ALL PASSED (0 failures)
g++ -std=c++17 -I../src step_heading_test.cpp -o step_heading && ./step_heading         # ALL PASSED

# Android core 단위 테스트. JUnit이 아니라 main()이 있는 평범한 클래스다 (통과 확인)
cd android/core/src
mkdir out && javac -d out main/java/com/comebackhome/app/core/*.java test/java/com/comebackhome/app/core/*.java
java -ea -cp out com.comebackhome.app.core.LineProtocolTest    # ALL PASSED
java -ea -cp out com.comebackhome.app.core.HeadingTest         # ALL PASSED
```

- **Android 앱 전체 빌드는 이 환경에서 못 했다.** 저장소에 `gradlew`가 없고, `gradle`이 PATH에 없으며, `ANDROID_HOME`이 비어 있고, JDK가 26이라 AGP 8.7.3/Gradle 8.9와 맞는지 확인되지 않았다. → **확인 필요.** 이번 계획은 Android 앱을 수정하지 않으므로 필수 경로에 넣지 않았다.
- 현재 `.github/` 워크플로가 없다(CI 없음). 열린 이슈·PR도 없다(`gh issue list`, `gh pr list` 모두 PR #1~#8 병합 완료만 표시).

### 1.3 이미 알려진 어긋남 (문서와 코드, 둘 다 적는다)

| # | 문서 | 코드/현실 | 처리 |
|---|---|---|---|
| 1 | 대시보드 `ENV IN/OUT`, `AUTO` 버튼 | 펌웨어는 `ERR,unknown command`. `docs/protocol.md` 3.3, `STATUS.md` 이슈 5 | 새 웹 대시보드에는 두 명령을 **넣지 않는다**. Android 앱은 이번 범위 밖 |
| 2 | `docs/haptic_spec.md` 3절 BLOCKED: "이어서 NO_ROUTE" | `haptic.h` 주석: "경로 차단 → 재탐색". 실제는 `NO_ROUTE`(`controller.cpp handleBlocked`) | 주석이 낡음. 후속 정리 |
| 3 | `haptic.h` 주석이 `docs/HAPTIC_SPEC.md` 참조 | 실제 파일은 `docs/haptic_spec.md`(소문자) | 후속 정리 |
| 4 | `haptic_spec.md`: `MODE_AUTO`, `STOP` 신호 정의 | 정의만 있고 출력하지 않는다(문서 4절도 인정) | 3D 범례에서 "미사용"으로 표시 |
| 5 | `haptic_spec.md` CONFIRM: ON 80ms | 코드는 ON 80 + OFF 150(`haptic.cpp`), ARRIVED·BLOCKED·MODE_AUTO도 끝에 쉼 구간이 붙음 | 표시 타이밍은 보고된 마스크 변화 시각을 쓰므로 영향 없음. 범례는 코드 기준으로 적는다 |
| 6 | `PathView` 화살표 | 몸 기준 `dir`(0=정면)을 북쪽이 위인 지도 옆에 그린다. 좌표계가 섞인다 | 3D 벨트는 몸 기준이라 맞다. 지도 쪽 화살표는 "몸 기준" 라벨을 붙인다 |
| 7 | Notion `시스템 통신 아키텍처 정의서`(2026-10-02): 손목 2모터·바이너리 GATT | 현재: 허리 8모터·NUS 텍스트 | 쓰지 않는다(`AGENTS.md`도 같은 지침) |

## 2. 모터 개수·배치·ID·방향 매핑 (문서 = 코드 확인)

| 모터 ID | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 |
|---|---|---|---|---|---|---|---|---|
| 위치 | 정면 | 오른앞 | 오른쪽 | 오른뒤 | 뒤 | 왼뒤 | 왼쪽 | 왼앞 |
| 각도(몸 기준, 시계방향) | 0° | 45° | 90° | 135° | 180° | 225° | 270° | 315° |
| ESP32 GPIO | 32 | 13 | 27 | 14 | 26 | 33 | 25 | 23 |

- 근거: `docs/haptic_spec.md` 2절, `firmware/src/main.cpp` `MOTOR_PINS`, `core/config.h` `MOTOR_COUNT = 8`. 문서와 코드가 일치한다.
- 각 모터 핀에 **작동 확인용 LED가 같이 연결**돼 있다(`main.cpp` 주석). LED는 GPIO 출력 상태를 보여 줄 뿐, 모터가 돌았다는 증거가 아니다.
- 방향 선택: 목표 방위와 헤딩의 차를 45° 구간으로 나눈다. 경계 ±7° 히스테리시스(`SECTOR_HYST_DEG`).
- 신호 패턴(`haptic.cpp`, 모터 비트마스크 `bit i = 모터 i`):

| 신호 | 마스크 | 패턴(ms) | 반복 | 현재 출력 여부 |
|---|---|---|---|---|
| DIRECTION k | `1<<k` | ON 250 / OFF 950 | 1.2초 주기 | 복귀 중, 또는 `DIR k` 시험 |
| CONFIRM | `0x01` | ON 80 / OFF 150 | 1회 | START·CANCEL·ENV 전환 |
| BLOCKED | `0x44`(2+6) | (ON 150 / OFF 150)×2 + OFF 400 | 1회 | `BLOCK` |
| ARRIVED | 0→7 순차 | 각 90ms ×2바퀴 + OFF 300 | 1회 | 도착 |
| NO_ROUTE | `0xFF` | ON 800 / OFF 2200 | 반복 | 경로 없음 |
| MODE_AUTO(`0x11`), STOP(`0xFF`) | | | | **출력 안 함** |

- 기본 모드(`GRAD OFF`)는 세기(PWM)를 쓰지 않는다. 모터는 ON/OFF만 있다 → 3D에서도 "세기" 대신 **위치·개수·리듬·지속시간**만 표현한다. 차등 모드(`GRAD ON`)에서만 벨트가 `HAPD`로 보고한 듀티를 약함(어두운 적갈색, 글자 "약함", 절반 두께 막대)으로 보인다. 설계는 `haptic_gradient_design.md`.

## 3. 실시간 3D 벨트 설계

### 3.1 데이터 출처: "명령"과 "보고"를 구분한다

현재 프로토콜(`docs/protocol.md` 4절)에서 모터와 관련된 줄:

| 줄 | 성격 | 3D 근거로 쓸 수 있나 |
|---|---|---|
| 앱이 보낸 `DIR k` / `OFF` / `START` / `RETURN` | **명령** | 아니오. 앱이 보낸 것일 뿐 |
| `MOTOR,DIR,k` / `MOTOR,OFF` | 펌웨어가 명령을 **접수**했다는 응답 | 아니오. 접수 확인이지 출력 상태가 아님. 시험 명령에만 나옴 |
| `GUIDE,dir=k,...` | 안내 방향이 **바뀔 때만** 한 줄. `DIR` 시험 중에는 안 나옴(`setGuideDir`의 `motorTest_` 검사) | 아니오. 리듬(250/950ms), CONFIRM·BLOCKED·ARRIVED·NO_ROUTE가 빠진다 |
| `STATUS,...haptic=<신호명>` | 요청할 때만, 신호 이름만. 마스크 없음 | 아니오 |

→ **현재 프로토콜에는 모터 실행 상태 보고가 없다.** 지금 있는 줄로 3D를 칠하면 "작동이 확인된 것처럼" 보이므로 금지한다. 펌웨어 변경이 필요하다.

### 3.2 최소 펌웨어·프로토콜 변경안 (`HAP` 줄)

모든 모터 출력은 `HapticBelt::apply(mask)` 한 곳을 지난다. `HapticBelt::outputMask()`가 이미 있다(`haptic.h`). 변경:

```
HAP,<t_ms>,<mask 2자리 16진>        예: HAP,1234567,04
```

- `t_ms` = 펌웨어 `millis()`. `mask` bit i = 모터 i가 지금 ON.
- **발송 시점:** (a) `Controller::tick`에서 `belt_.outputMask()`가 직전 값과 달라진 순간, (b) 1초마다 현재 값을 다시(하트비트). (b)는 notify가 유실돼도 최대 1초 뒤 바로잡고, IDLE/RECORDING 중에도 연결 끊김을 판정하게 해 준다(현재는 이 단계에서 수신이 없어 끊김을 알 수 없다).
- **길이:** 최대 `HAP,4294967295,FF` = 17바이트 < 기본 MTU 조각(20) → notify 1회 + 개행 1회. 펌웨어는 `logLine`으로 이미 이렇게 보낸다.
- **빈도:** 가장 빠른 신호는 ARRIVED(90ms 스텝)로 초당 약 11줄. DIRECTION은 초당 약 1.7줄(켜짐·꺼짐). 하트비트 1줄/초. 실기에서 notify 유실·큐 포화가 없는지는 **확인 필요**.
- **시리얼 영향:** `logLine`은 시리얼에도 쓴다. 하트비트 1줄/초가 시리얼 모니터에 섞인다. 거슬리면 하트비트만 BLE로 보내도록 `main.cpp`에서 분기한다(구현 시 결정).
- **호환:** 옛 펌웨어에는 `HAP`가 없다. 웹 앱은 `HAP`를 한 번도 못 받으면 3D를 **"보고 없음(구 펌웨어)"** 회색으로 둔다. 명령 기반으로 칠하지 않는다.
- 변경 파일: `firmware/src/core/controller.h/.cpp`(마지막 마스크·마지막 하트비트 시각 멤버, `tick`에서 발송), `docs/protocol.md`(4절 표에 `HAP` 추가), `firmware/test/sim_test.cpp`(마스크가 바뀔 때만 `HAP` 1줄, 변화 없으면 1초 뒤 하트비트 1줄을 확인하는 assert 추가).

### 3.3 화면 상태와 색 (보고된 상태 vs 명령 vs 끊김)

| 상태 | 3D 모터 표현 | 조건 |
|---|---|---|
| **보고: ON** | 빨강(`#ff3b30`) 채움 + 발광. 윗면에 "ON" 링 | 마지막 `HAP`의 해당 비트 = 1 |
| **보고: OFF** | 짙은 회색 | 마지막 `HAP`의 해당 비트 = 0 |
| **명령만 보냄(대기)** | 노란 점선 윤곽. 채움 없음 | 앱이 `DIR k`/`RETURN`을 보냈고 `HAP`가 아직 안 옴. 일정 시간(예: 1.5초) 안에 안 오면 **"무응답"** 주황 경고로 바뀜 |
| **불일치** | 해당 모터 빨강 점멸 테두리 + 상단 경고 | `PHASE=RETURNING`·`GUIDE.dir=k`인데 몇 주기 동안 `HAP`에 k가 한 번도 안 켜짐 |
| **오래됨/끊김** | 전체 회색 + 대각선 해치, "마지막 보고 N초 전" | 마지막 `HAP`(하트비트 포함) 이후 2.5초 초과, 또는 BLE `gattserverdisconnected` |
| **보고 없음(구 펌웨어)** | 전체 회색 + "HAP 미지원" | 연결 후 `HAP` 0건 |

- **지속시간:** 마스크가 ON으로 바뀐 시각부터 시간 막대를 채운다. 250ms 펄스가 프로젝터에서 안 보이므로 OFF 뒤 **150ms 잔광**(표시용)을 둔다. 잔광이 표시용임을 범례에 쓴다.
- **세기:** 기본 모드에서는 표현하지 않는다(PWM 없음). 차등 모드에서만 벨트가 보고한 듀티를 약함/강함으로 표시하고, 실제 진동 세기의 증거가 아님을 범례에 쓴다.
- **타임라인(래스터):** 벨트 3D 옆에 모터 8줄 × 최근 5초. `HAP` 변화점으로 켜진 구간을 칠한다. 리듬(250/950)과 ARRIVED의 순차 회전이 한눈에 보인다.
- **신호 이름 표시:** 마스크 패턴과 `PHASE`/`BLOCK` 줄로 라벨("방향 안내 2번", "차단", "도착")을 붙이되 **"추정 라벨"**로 구분한다. 색·점등 근거는 마스크뿐이다.
- 3D 좌표: 벨트 상단에서 내려다본 원형. 모터 k는 각도 `45°×k`(0=앞, 시계방향). `docs/haptic_spec.md` 2절 그림과 같은 방향. 정면 화살표와 "앞/뒤" 글자를 표시해 관객이 방향을 오해하지 않게 한다.

### 3.4 연결 끊김·지연 표시

- **연결 상태 칩:** 연결됨 / 재연결 중 / 끊김 / 보고 지연(마지막 `HAP` 후 N ms). Web Bluetooth는 `gattserverdisconnected` 이벤트로 끊김을 알린다. 재연결은 사용자 제스처 없이도 같은 장치에 `gatt.connect()`를 재시도할 수 있다(장치 객체 유지). 실기 동작은 **확인 필요**.
- **지연 두 가지를 구분해 표시한다.**
  1. **명령→보고 지연(RTT):** 앱이 `DIR k`를 쓴 시각(`performance.now()`)부터 해당 비트가 켜진 `HAP`를 받은 시각까지. 편도는 RTT/2 추정이며 "추정"으로 표시한다. 최근 20회의 중앙값·최댓값을 보인다.
  2. **실물↔화면 동기:** 1번은 BLE+펌웨어 구간만 잰다. 화면 렌더링과 실물 모터/LED까지는 카메라로 잰다(아래).
- **카메라 측정법(발표 전 1회):** 240fps 슬로모션으로 한 프레임 안에 **벨트의 LED(모터 핀 병렬)**와 **화면**을 같이 담는다. `DIR 2`를 켜고, LED가 켜진 프레임과 화면 모터 2가 켜진 프레임의 차를 센다(1프레임 ≈ 4.2ms). 10회 반복해 중앙값을 기록한다. **한계:** LED는 GPIO 출력이라 모터 기동 지연(관성)은 포함되지 않는다.

### 3.5 모델링 방식 비교와 선택

| 방식 | 장점 | 단점 |
|---|---|---|
| **코드로 만든 단순 형상 (선택)** | 에셋 파일·변환 단계 없음. 모터별 재질을 코드로 바로 바꿈. 파일이 작아 오프라인 번들이 쉬움 | 외형이 단순함 |
| Blender 4.5 헤드리스 → glTF | 외형을 다듬을 수 있음 | 이 용도에 필요한 건 "8개 위치가 켜지는 것"뿐. 스크립트·익스포트·로더·노드 이름 매핑이 늘어난다 |

**결정(2단계 변경):** 벨트 외형을 제품처럼 다듬어 달라는 요청에 따라 Blender 4.5.10 LTS 헤드리스(`--version`으로 확인함)로 모델을 만들고 GLB로 내보낸다. 생성 스크립트는 `dashboard-web/model/build_belt.py`, 결과는 `dashboard-web/assets/belt.glb`(약 0.9 MB)다. 노드 이름은 `motor_0`~`motor_7`(하우징), `motor_k_led`(렌즈·도광 띠, 모터마다 별도 재질)이고, 화면 코드는 이 재질의 발광만 바꾼다. 로더는 three.js r170의 `GLTFLoader`를 `dashboard-web/vendor/`에 로컬로 두었다(import map 없이 동작하도록 import 경로만 고침).

**실물과 다를 수 있는 부분:** 저장소와 Notion에는 벨트 사진·도면이 없다. 문서에서 얻은 것은 모터 8개, 모터마다 확인용 LED, 허리 스위치 4개, Li-Po와 ESP32를 담는 3D 프린팅 하우징뿐이다. 띠 폭·두께, 하우징 모양, 버클 형상, 제어부 위치(모터 4와 5 사이), 버클 위치(모터 0과 1 사이)는 일반적인 착용형 벨트를 따라 정한 추정이다. 실물과 다르면 스크립트 상단 상수와 `build_*` 함수를 고치고 다시 만든다.

## 4. iOS 설치 방법

### 4.1 사실 확인

| 사실 | 출처 |
|---|---|
| Web Bluetooth는 실험적 기능이고 보안 컨텍스트(HTTPS 또는 `localhost`)에서만 쓴다. Baseline 아님 | MDN Web Bluetooth API (페이지 수정일 2025-05-27, 원문 확인) |
| iOS Safari는 Web Bluetooth를 지원하지 않는다. WebKit 쪽 답변도 "현재 구현을 검토하지 않는다"였다 | caniuse·테스트 사이트 요약, WebKit bugzilla(검색 요약). **최신 iOS 26 Safari 상태는 확인 필요**. 원문 표는 이번에 못 읽음 |
| Bluefy: App Store 무료, iOS 12.0 이상, Web Bluetooth 지원 브라우저, 사이트는 HTTPS여야 함 | https://apps.apple.com/us/app/bluefy-web-ble-browser/id1492822055 (원문 확인). 제작사 PNN SOFT(3rd party) |
| 무료 Apple 계정: 기기 3대, 프로비저닝 프로파일 발급 7일 후 만료, 기기당 앱 3개 | https://developer.apple.com/support/compare-memberships/ (원문 확인) |
| Apple Developer Program 연 $99, TestFlight는 유료 멤버십에 속함 | https://developer.apple.com/programs/ (원문 확인) |
| GitHub-hosted 표준 러너는 public 저장소에서 무료. 단, 원문이 macOS를 이름으로 명시하지는 않는다 | https://docs.github.com/en/billing/concepts/product-billing/github-actions (원문 확인). macOS 표준 러너 무료 여부는 **확인 필요** |
| 이 저장소는 PUBLIC | `gh repo view subniin/come-back-home` (isPrivate=false) |
| AltStore Windows: iTunes 필요(Microsoft Store 버전), iCloud는 더 이상 불필요, iOS 16+는 개발자 모드 필요 | https://faq.altstore.io/altstore-classic/how-to-install-altstore-windows (원문 확인). 7일 갱신은 이 페이지에 없음 → Apple 7일 규칙에서 유추, **확인 필요** |
| Sideloadly: 무료 Apple ID로 재서명 가능(검색 요약) | Corellium Sideloadly 지원 페이지. 원문 미확인 |

### 4.2 선택지 비교 (소유자 PC = Windows, 결제 금지)

| 선택지 | Mac 필요 | 비용 | 서명 유효기간 | 현재 통신(BLE/NUS) | 판단 |
|---|---|---|---|---|---|
| **A. 웹 대시보드 + Bluefy (추천)** | 아니오 | 0원. Apple ID·서명 없음 | 해당 없음(웹 페이지) | Bluefy의 Web Bluetooth로 NUS 접속. 실기 검증 필요 | 재작성이 아니라 새 웹 코드 하나로 노트북·Android·iOS를 모두 덮는다 |
| B. iOS 네이티브(Swift/SwiftUI) | 개발·서명에 사실상 Mac(Xcode) 필요. 빌드만은 GitHub macOS 러너로 가능할 수 있음 | Mac이 없으면 비용·시간 큼. 설치용 서명은 Apple ID | 무료 7일, 3대 | CoreBluetooth로 NUS 가능 | 무료 서명 앱을 Windows에서 설치하려면 Sideloadly/AltStore에 Apple ID를 넣어야 한다. 7일마다 갱신해야 하고 발표 직전 만료 위험이 있다 |
| C. Flutter/React Native 등 | 빌드·서명에 Mac 필요(CI로 대체 가능) | B와 같음 | B와 같음 | 가능 | 앱 전체 재작성. 요청 범위를 넘고 B의 서명 문제도 그대로 |
| D. TestFlight | 업로드에 Xcode/서명 환경 필요 | **연 $99** | 빌드 90일(확인 필요) | 가능 | **Hard Stop(유료 결제) 때문에 불가.** 소유자가 결제를 결정하는 경우에만 |
| E. PWA를 Safari에서 | 아니오 | 0 | 해당 없음 | **Web Bluetooth 불가.** 실시간 연결 안 됨 | 재생(REPLAY)/시뮬레이션 보기 용도로만 가능 |

### 4.3 추천: A (웹 대시보드 + Bluefy)

- 무료이고, Mac·Apple ID·7일 만료가 없다. Android 크롬, Windows 크롬/엣지, iOS Bluefy에서 같은 코드가 돈다.
- **위험(소유자에게 알린다):** (1) Bluefy는 3rd party(PNN SOFT) 앱이다. 발표 당일 앱스토어 정책·업데이트로 동작이 바뀔 수 있다. (2) Web Bluetooth 자체가 실험적 API다. (3) iOS 백그라운드에서는 BLE가 끊길 수 있다 — 화면을 켠 채 쓴다. (4) 폰에서 열 HTTPS 주소가 필요하다(5절).
- **안전장치:** 발표의 주 화면은 노트북이다. iOS는 보조(소유자 요청). iOS 시연이 실패해도 REPLAY로 대체한다(화면에 "녹화 재생" 표시가 켜진다).
- **iOS에서 확인할 것(구현 후 실기):** Bluefy에서 `ComeBackHome` 스캔·NUS notify 수신·20바이트 조각 줄 조립이 되는지. → 확인 필요.
- **Mac이 생기면:** 네이티브 Swift(CoreBluetooth)로 갈 수 있다. 그때도 무료 서명은 7일이라는 점을 감안한다.

### 4.4 GitHub Pages 호스팅 (소유자 결정)

폰에서는 HTTPS가 필요하다. 저장소가 public이라 GitHub Pages로 `dashboard-web/`를 공개할 수 있다. 다만 이는 **외부에 공개하는 행위**이고 저장소 설정 변경이므로 소유자가 정한다. 대안은 노트북에서 `localhost`로만 쓰기(폰 설치 포기), 또는 로컬 HTTPS 터널이다. 이번 단계에서는 설정하지 않았다.

## 5. 웹 대시보드 구조 (신규 `dashboard-web/`)

```
dashboard-web/
├─ index.html              한 페이지. 모듈 스크립트 로드
├─ src/
│  ├─ lineProtocol.js      줄 조립기 + STEP/GUIDE/PHASE/HAP 파서 (LineProtocol.java와 같은 규칙)
│  ├─ ble.js               Web Bluetooth NUS 연결, 재연결, 명령 쓰기
│  ├─ store.js             상태(마지막 HAP, 단계, 경로, 끊김, RTT)
│  ├─ belt3d.js            Three.js 장면. store 읽기만 함
│  ├─ replay.js            원본 줄 JSONL 녹화/재생, 시뮬레이터
│  └─ app.js               화면 조립
├─ vendor/three.module.min.js   로컬 번들(오프라인). 버전·라이선스 파일 포함
└─ test/lineProtocol.test.js    node --test
```

- 의존성은 Three.js 하나. **CDN을 쓰지 않는다**(발표장 인터넷에 기대지 않기 위해). 빌드 도구 없이 정적 파일만.
- 줄 조립기는 `LineProtocol.LineAssembler`와 같은 동작: 20바이트 조각을 모아 `\n`에서 완성, `\r` 무시, 빈 줄 버림, 512바이트 초과 줄 폐기.
- 연결 직후 `TRACK ON` 전송(기존 앱과 동일). 쓰기는 `\n` 종료 한 줄.
- 연결 수: 펌웨어 문서상 폰 2대 동시 연결이다. **웹 대시보드는 Android 대시보드를 "대체"하는 구성**(센싱 폰 + 웹)으로 설계한다. 센싱 폰 + Android 대시보드 + 웹의 **3대 동시 연결은 미검증**이다 → 확인 필요.

## 6. 발표용 기능 구상

발표 흐름 가정: ① 문제(연기 속 복귀) → ② 시스템(폰→ESP32→벨트 8모터) → ③ 시연: 기록→복귀→방향 진동→차단→도착 → ④ 검증과 한계(PDR 오차, 실측 지연) → ⑤ 향후.

### 필수

| 기능 | 이유 |
|---|---|
| 3D 벨트(보고된 `HAP` 기반) + 타임라인 | 소유자 요청의 핵심. "방향이 모터로 전달된다"를 관객이 눈으로 확인 |
| 출처 배지 항상 표시: `LIVE` / `REPLAY(녹화)` / `SIM(시뮬레이션)` | 실제 데이터와 아닌 것을 섞어 보이면 안 된다. 화면 가장자리에 크게, 끌 수 없게 |
| 연결·보고 신선도·지연(RTT) 표시 | 시연 실패 원인을 현장에서 바로 구분(BLE 문제인지 모터 문제인지) |
| 시연 제어 패널: START·RETURN·CANCEL·BLOCK, 책상용 `SIM STEP`/`SIM HEAD` | 센서·보행 없이 펌웨어 `SIM` 명령으로 전체 흐름을 재현(`firmware/README.md`의 방법). 보드에 연결돼 있으면 이것도 `LIVE` |
| 신호 범례(방향/확인/차단/도착/경로없음) + "미사용" 표시(MODE_AUTO·STOP) | 관객이 "무슨 진동이 무슨 뜻인지" 알게 함. `haptic_spec.md`와 코드 기준 일치 |
| 단계·경유점·남은 거리·경로 지도 이식(`PHASE`/`GUIDE`/`STEP`) | 기존 Android 대시보드의 핵심 기능 유지 |
| 녹화(원본 줄+수신 시각 JSONL) 저장 | 하드웨어 실패 대비 재생 소스이자 사후 분석 자료 |

### 있으면 좋음

| 기능 | 이유 |
|---|---|
| 녹화 재생(REPLAY) | 보드 불량·BLE 혼선 때 최후 수단. 반드시 `REPLAY` 배지·"실제 실시간이 아님" 문구와 함께 |
| 순수 시뮬레이터(SIM) | 가짜 데이터로 화면 확인용. 배지 `SIM`. 연결 없이 리허설 |
| `SNAP`(모퉁이 맞춤) 이벤트 표시, 복귀 전 `DUMP` 기록 경로 vs 실제 경로 비교 | 중간 발표 피드백(PDR 노이즈·중간 보정, Notion `중간 발표` 2026-11-24)에 대한 답. 단, 실기 측정 결과가 없으므로 "시뮬레이션 기준 오차 5.95m→1.63m"(`STATUS.md`)는 출처를 밝혀 표기 |
| 큰 화면(프레젠테이션) 모드: 로그·개발자 메뉴 숨김, 글자 확대 | 프로젝터 가독성 |
| 지연 측정 도우미(카메라 측정 결과 입력 칸) | 3.4절 측정값을 화면에 같이 표시 |

### 제외

| 항목 | 이유 |
|---|---|
| 명령(`DIR`/`GUIDE`)만으로 모터를 칠하는 "예상" 표시 | "작동 확인"으로 오인된다. 명령 대기 상태는 윤곽만 허용 |
| `ENV IN/OUT`, `AUTO` 버튼 | 펌웨어가 `ERR`를 낸다(1.3절 1번) |
| 진동 세기 표현 | 기본 모드는 PWM 미사용(`haptic_spec.md` 원칙 1). 차등 모드(`GRAD ON`)의 `HAPD` 듀티만 약함/강함으로 표시 |
| GPS 지도·실외 안내 | 범위에서 제외된 기능 |
| QR/UWB 오차 보정 UI | 구현 근거 없음(중간 발표 피드백일 뿐) |
| 건물 평면도 3D·실제 벨트 포토리얼 모델 | 요구 대비 비용 큼 |
| 4모터 vs 8모터 비교 화면 | 시험 결과가 없다(8차 회의 후보 항목) |
| 로그인·서버·클라우드 저장 | 필요 없고 개인 데이터가 나갈 수 있음 |

## 7. 한계 (반드시 발표 자료·화면에 반영)

- **`HAP`는 "펌웨어가 모터 핀을 켜라고 지시한 상태"다.** 모터 드라이버(트랜지스터/ULN2803) 불량, 전원 처짐(Li-Po 동시 구동 시 전압 강하는 아직 미확인 — `STATUS.md`), 배선 불량, 모터 고장은 `HAP`로 알 수 없다.
- LED도 같은 GPIO에서 구동되므로 **GPIO 출력의 증거일 뿐 진동의 증거가 아니다.**
- 사람이 진동을 인지했는지는 별도 문제다(햅틱 인지율 90% 실험 결과 없음).
- 물리 진동까지 확인하려면 하드웨어 추가가 필요하다: 모터 전원 라인 전류 센서(INA219 등)로 모터별 전류를 읽거나, 모터에 가속도 센서/마이크를 붙인다. **이번 범위에 넣지 않는다.** 제안만 하고 소유자(하드웨어 담당)가 정한다.
- 화면 라벨 문구(제안): "벨트 보고(GPIO 출력). 실제 진동은 별도 확인". 발표 시 손으로 벨트를 만져 진동을 보여 주는 절차를 병행한다.

## 8. 구현 계획 (다음 단계 에이전트용)

작업 브랜치: `subniin/dashboard-presentation`(worktree `come-back-home-dashboard`). 요청 범위를 넘는 리팩터링과 Android 앱 수정은 넣지 않는다.

| # | 작업 | 건드릴 파일 | 완료 기준 | 검증 명령 |
|---|---|---|---|---|
| 1 | 펌웨어 `HAP` 보고 | `firmware/src/core/controller.h/.cpp`. 필요하면 `firmware/src/main.cpp`(하트비트를 BLE에만 보낼 때) | 마스크 변화 시 `HAP,<ms>,<hex>` 1줄, 변화 없으면 1초마다 1줄. 시험 중(`DIR`)·`ARRIVED`·`NO_ROUTE`에서도 출력. 기존 `sim_test` 전부 통과 | `cd firmware/test && g++ -std=c++17 -O2 -I../src/core sim_test.cpp ../src/core/*.cpp -o sim && ./sim` |
| 2 | 펌웨어 테스트 | `firmware/test/sim_test.cpp` | `HAP` 1줄/변화, 하트비트, 형식(≤17B) assert 추가. 구현을 깨면 실패해야 함 | 위와 동일. 추가 후 일부러 발송 조건을 깨 보고 실패하는지 확인 |
| 3 | 프로토콜 문서 | `docs/protocol.md`(4절 표, 3.3 문장), `docs/haptic_spec.md`(4절에 "보고 방법" 한 줄) | `HAP` 형식·빈도·한계가 문서에 있음 | 눈으로 확인 |
| 4 | 웹 파서 | `dashboard-web/src/lineProtocol.js`, `dashboard-web/test/lineProtocol.test.js` | `STEP`/`GUIDE`/`PHASE`/`HAP` 파싱, 조각 줄 조립(20바이트 분할, `\r`, 빈 줄, 512바이트 초과), 잘못된 줄은 `null`. `LineProtocolTest.java`의 케이스를 옮긴다 | `node --test dashboard-web/test` |
| 5 | BLE 연결 | `dashboard-web/src/ble.js` | NUS 스캔·연결·notify 구독·`TRACK ON`·명령 쓰기·끊김 감지·재연결. 실기 필요(Chrome) | 노트북에서 `python -m http.server`(localhost) → 실보드 연결 |
| 6 | 상태·3D | `dashboard-web/src/store.js`, `belt3d.js`, `index.html` | 3.3절 상태표 전부 구현(보고 ON/OFF, 명령 대기, 무응답, 불일치, 끊김, 구 펌웨어). 모터 0~7 위치가 `haptic_spec.md` 그림과 일치 | 파서에 `HAP` 줄을 넣어 보는 수동 점검 + store 상태 전이 `node --test` |
| 7 | 재생·시뮬레이션 | `dashboard-web/src/replay.js` | 녹화 저장(원본 줄+시각)·재생. 배지 `LIVE`/`REPLAY`/`SIM`이 항상 보이고 끌 수 없음. 재생/SIM 중 `LIVE`로 보이는 경로가 없음 | `node --test`로 배지 결정 함수 테스트 |
| 8 | 지연 표시 | `store.js`/`app.js` | RTT 중앙값·최댓값, 보고 신선도. 카메라 측정값 입력 칸 | 수동 |
| 9 | Three.js 로컬 번들 | `dashboard-web/vendor/` | 오프라인(비행기 모드)에서 페이지가 뜸. 버전·라이선스 파일 포함 | 브라우저에서 네트워크 끄고 확인 |
| 10 | 문서 | `README.md`에 실행법 한 단락, `docs/STATUS.md`(상위 폴더) 갱신은 후속 | 실행 방법이 있음 | 눈으로 확인 |
| 11 | 호스팅 | 소유자 결정 후 GitHub Pages 또는 로컬만 | 폰에서 HTTPS로 열림(Bluefy) | iPhone Bluefy 실기 |

**실기 체크리스트(구현 후 소유자와 함께):**
1. 보드에 `HAP` 펌웨어를 올린다(PlatformIO 업로드는 소유자 작업).
2. 노트북 Chrome에서 연결 → `DIR 0`~`DIR 7`을 눌러 3D와 LED가 일치하는지.
3. `START` → `SIM STEP` → `RETURN` → 방향 전환 → `BLOCK` → `NO_ROUTE` 확인.
4. 카메라 슬로모션으로 지연 측정.
5. 보드 전원을 뽑아 "끊김/오래됨"이 뜨는지. 옛 펌웨어에서 "HAP 미지원"이 뜨는지.
6. iPhone Bluefy 연결·재현.
7. 센싱 폰 + 웹 대시보드(+Android 대시보드) 동시 연결 수 확인.

**주의:** 구현 에이전트는 `git push`·병합·이슈/PR 작성·Pages 활성화를 소유자 승인 없이 하지 않는다.

## 9. 소유자만 정할 수 있는 결정

1. **펌웨어 `HAP` 추가를 승인하고 보드에 업로드할 것인가.** 이게 없으면 3D는 "보고 없음"으로만 뜬다(정직한 대안은 없다).
2. **웹 공개 방식:** GitHub Pages(폰·Bluefy 가능, 외부 공개) vs 노트북 `localhost`만(iOS 포기).
3. **iOS 목표 수준:** Bluefy 3rd party 의존을 받아들일지. 네이티브 앱/TestFlight를 원하면 Mac 확보 또는 연 $99 결제(Hard Stop 해제)가 필요하다.
4. **발표 기기:** 블루투스가 되는 Windows 노트북(Chrome/Edge)을 쓸지.
5. **물리 진동 검증 하드웨어**(전류 센서 등)를 추가할지.
6. **하트비트를 시리얼에도 낼지**(디버깅 편의 vs 소음).

## 10. 확인 필요 목록

- 최신 iOS Safari(iOS 26 포함)의 Web Bluetooth 지원 상태. MDN/caniuse 표 원문을 읽지 못했다.
- Bluefy에서 NUS 접속·notify·재연결 실기 동작.
- 2대 이상 동시 연결(센싱 폰 + Android + 웹 = 3대) 가능 여부.
- Android 전체 빌드(gradlew 없음, ANDROID_HOME 비어 있음, JDK 26 호환).
- GitHub macOS 표준 러너 무료 범위(원문이 macOS를 명시하지 않음).
- AltStore/Sideloadly 7일 갱신 절차의 공식 원문, TestFlight 빌드 유효기간.
- `HAP` 발송 시 notify 유실·큐 포화(특히 ARRIVED 구간, 클라이언트 2대).
- 모터 전원 처짐·실제 진동·인지율(기존 미확인 항목).
- Blender 4.5.10 LTS 여부(`--version` 미실행).
- 8차 회의록(Notion, 2026-12-20 수정) 전문. 검색 결과 요약만 확인했고 "4/8모터 정확도 비교, PDR 오차 보완 추후 구성"이 보였다.

## 11. 조사 범위와 한계

- 읽은 것: `README.md`, `TIMELINE.md`, `CONTRIBUTING.md`, `docs/*`, `firmware/**`(`main.cpp`, `core/*`), `android/**`(대시보드·core), 상위 폴더 `AGENTS.md`·`docs/STATUS.md`·`docs/PROJECT.md`, `gh`로 이슈·PR·최근 커밋, Notion 메인 페이지·`중간 발표`·`8차 회의록` 검색 요약. `SKILL.md`/`CLAUDE.md`는 저장소에 없다.
- Notion은 읽기만 했다. 유료 결제·계정 등록·push는 하지 않았다. 비밀값은 옮기지 않았다.

## 출처 URL

- MDN Web Bluetooth API: https://developer.mozilla.org/en-US/docs/Web/API/Web_Bluetooth_API
- caniuse Web Bluetooth: https://caniuse.com/web-bluetooth (표 원문 미확인)
- Bluefy: https://apps.apple.com/us/app/bluefy-web-ble-browser/id1492822055
- Apple 멤버십 비교: https://developer.apple.com/support/compare-memberships/
- Apple Developer Program: https://developer.apple.com/programs/
- GitHub Actions 과금: https://docs.github.com/en/billing/concepts/product-billing/github-actions
- AltStore Windows: https://faq.altstore.io/altstore-classic/how-to-install-altstore-windows
- Sideloadly(Corellium 지원): https://support.corellium.com/features/apps/sideloadly (원문 미확인)
