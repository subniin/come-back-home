<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/banner-dark.svg?v=3">
  <img src="assets/banner-light.svg?v=3" width="100%" alt="Dots forming a haptic belt with eight vibration motors">
</picture>

**구조대원 허리 8채널 햅틱 복귀 안내 시스템 — 들어간 길을 기록하고, 진동으로 되돌려 보낸다**

<p>
  <img src="https://img.shields.io/badge/ESP32-PlatformIO-E7352C?style=for-the-badge&logo=espressif&logoColor=white" alt="ESP32">
  <img src="https://img.shields.io/badge/Android-Java-3DDC84?style=for-the-badge&logo=android&logoColor=white" alt="Android">
  <img src="https://img.shields.io/badge/BLE-Nordic_UART-0082FC?style=for-the-badge&logo=bluetooth&logoColor=white" alt="BLE">
  <img src="https://img.shields.io/badge/C++17-Core-00599C?style=for-the-badge&logo=cplusplus&logoColor=white" alt="C++17">
</p>

</div>

## 1. 핵심 아이디어

연기 속에서는 화면을 볼 수 없고, GPS는 실내에서 끊긴다. 그래서 안내를 눈이 아니라
허리의 진동으로 준다. 폰이 센서와 GPS를 읽어 ESP32에 BLE로 보내고, ESP32가 허리
벨트의 진동 모터 8개를 구동한다.

- **방향은 가야 할 쪽 모터가 울린다.** "좌회전" 같은 회전 명령이 아니라, 몸에서
  가야 할 방향에 있는 모터가 직접 울려 반응 속도를 줄인다
- **세기는 쓰지 않는다.** 옷 두께마다 세기 인지가 달라서, 신호는 위치·개수·리듬으로만 구분한다
- **방향 신호는 모터 1개, 상황 신호는 2개 이상.** 울린 위치만 느껴도 방향인지
  상황 알림인지 먼저 구분된다
- **연결이 끊기면 스스로 안내한다.** 지휘부 연결이 끊기면 자율 모드로 바뀌어
  기록해둔 경로로 복귀 안내를 시작한다

신호 체계 전체는 [docs/haptic_spec.md](docs/haptic_spec.md)에 표로 정리돼 있다.

## 2. 동작 방식

1. **기록** — 걸음마다 보폭과 헤딩으로 위치를 갱신한다(PDR). 35° 이상 꺾인 상태가
   2걸음 이어지면 꺾인 지점을 노드로 저장하고, 직선 구간에서도 8m마다 노드를 둔다
2. **병합** — 저장된 노드에서 1.5m 이내로 다시 오면 기존 노드에 연결한다. 막다른 길을
   갔다가 되돌아온 구간은 복귀할 때 자동으로 건너뛴다
3. **복귀** — 현재 노드에서 출발 노드까지 Dijkstra 최단경로를 구하고, 다음 웨이포인트
   방향과 내 헤딩의 차이를 모터 번호(0~7)로 바꿔 진동을 준다
4. **차단** — 앞이 막히면 그 간선을 막힌 것으로 표시하고, 마지막 노드로 되돌아가
   다른 경로를 다시 계산한다. 경로가 없으면 `NO_ROUTE` 신호를 준다
5. **실외** — GPS가 살아 있으면 안전지점 방위각으로, 3초 이상 끊기면 PDR 그래프
   안내로 자동 대체한다

```mermaid
flowchart LR
    A[센싱 앱<br/>IMU · GPS] -->|BLE 텍스트 줄| C[ESP32 펌웨어]
    B[대시보드 앱<br/>경로 · 상태] -->|BLE| C
    C --> D[허리 벨트<br/>진동 모터 8개]
    C -->|GUIDE · PHASE| B
```

## 3. 구성

```
come-back-home/
├─ android/
│  ├─ core/       BLE 연결, 프로토콜, 헤딩 계산 (공유 모듈)
│  ├─ sensor/     센싱 앱 — 몸에 차는 폰, 센서 기록과 ESP32 연결 소유
│  └─ dashboard/  대시보드 앱 — 경로 화면, 시작/복귀/취소
├─ firmware/
│  ├─ src/core/   경로 기록, 백트래킹, 햅틱 알고리즘 (Arduino 무의존, PC 테스트 가능)
│  ├─ src/main.cpp  BLE, 모터 핀, 스위치 등 하드웨어 연결부
│  └─ test/       PC 시뮬레이션 테스트
├─ docs/          통신 규약(protocol.md), 햅틱 신호 체계(haptic_spec.md)
└─ TIMELINE.md    시행착오 기록
```

폰을 2대 쓸 수 있다. 센싱 폰은 몸에 차고, 대시보드 폰은 손에 든다. 펌웨어가
동시 연결을 받는다. 허리 유닛 스위치 4개로 폰 없이도 시작/복귀/실내외 전환/취소가 된다.

## 4. 검증

- 펌웨어 알고리즘은 PC에서 시뮬레이션 테스트 9개 시나리오를 돌린다
  (`firmware/test/sim_test.cpp`)
- `SELFTEST` 명령으로 ㄱ자, 막다른 길, 순환로+차단, 외길+차단 걸음 데이터를
  알고리즘에 넣어 PASS/FAIL을 확인한다. 헤딩 노이즈도 바꿔 넣을 수 있다
- 햅틱 인지 실험 모드가 장치에 내장돼 있다. 8방향 자극을 랜덤 순서로 제시하고
  혼동 행렬, 인지율, 반응시간이 CSV로 바로 나온다. 목표는 방향 인지율 90% 이상

한계도 분명하다. PDR은 걸을수록 오차가 쌓여 50m 정도가 현실적인 범위이고,
시뮬레이션은 사용자가 진동을 그대로 따라간다고 가정한 논리 검증이다. 실제 복귀
성공률과 햅틱 인지율은 필드 테스트와 피험자 실험으로 측정해야 한다.

## 5. 개발 기록

바이너리 패킷에서 텍스트 통신으로 바꾼 이유, 앱을 둘로 쪼갠 이유, 헤딩 보정
세 가지는 [TIMELINE.md](TIMELINE.md)에 날짜별로 적어뒀다. 팀 작업 규칙과
업로드 방법은 [CONTRIBUTING.md](CONTRIBUTING.md)를 본다.
