<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/banner-dark.svg?v=3">
  <img src="assets/banner-light.svg?v=3" width="100%" alt="Dots forming a haptic belt with eight vibration motors">
</picture>

**구조대원 허리 8채널 햅틱 복귀 안내 시스템**

<p>
  <img src="https://img.shields.io/badge/ESP32-PlatformIO-E7352C?style=for-the-badge&logo=espressif&logoColor=white" alt="ESP32">
  <img src="https://img.shields.io/badge/Android-Java-3DDC84?style=for-the-badge&logo=android&logoColor=white" alt="Android">
  <img src="https://img.shields.io/badge/BLE-Nordic_UART-0082FC?style=for-the-badge&logo=bluetooth&logoColor=white" alt="BLE">
  <img src="https://img.shields.io/badge/C++17-Core-00599C?style=for-the-badge&logo=cplusplus&logoColor=white" alt="C++17">
</p>

</div>

## 1. 핵심 아이디어

연기 속에서는 화면을 볼 수 없고, GPS는 실내에서 끊긴다. 그래서 안내를 눈이 아니라
허리의 진동으로 준다. 폰이 센서를 읽어 ESP32에 BLE로 보내고, ESP32가 허리
벨트의 진동 모터 8개를 구동한다. 실외 GPS 안내는 범위에서 뺐다.

- **방향은 가야 할 쪽 모터가 울린다.** "좌회전" 같은 회전 명령이 아니라, 몸에서
  가야 할 방향에 있는 모터가 직접 울려 반응 속도를 줄인다
- **세기는 쓰지 않는다.** 옷 두께마다 세기 인지가 달라서, 신호는 위치·개수·리듬으로만 구분한다
- **방향 신호는 모터 1개, 상황 신호는 2개 이상.** 울린 위치만 느껴도 방향인지
  상황 알림인지 먼저 구분된다
- **복귀는 지나온 길을 그대로 되짚는다.** 최단경로로 가로지르지 않고, 기록한
  노드 순서를 역순으로 따라간다

신호 체계 전체는 [docs/haptic_spec.md](docs/haptic_spec.md)에 표로 정리돼 있다.

## 2. 동작 방식

1. **기록** — 걸음마다 보폭과 헤딩으로 위치를 갱신한다(PDR). 35° 이상 꺾인 상태가
   2걸음 이어지면 꺾인 지점을 노드로 저장하고, 직선 구간에서도 8m마다 노드를 둔다
2. **순서 기록** — 노드를 지날 때마다 그 번호를 trail에 쌓는다. 저장된 노드에서
   1.5m 이내로 다시 오면 기존 노드 번호를 다시 쌓는다
3. **복귀** — trail을 역순으로 뒤집어 지나온 길을 그대로 되짚는다. 막다른 길에
   들어갔다 나온 구간도 다시 지나간다. 웨이포인트는 순서대로만 통과한다
4. **차단** — `BLOCK`이 오면 지금 가던 간선을 막고, 다른 길은 찾지 않고
   `NO_ROUTE` 신호를 준다
5. **모퉁이 맞춤** — 복귀 중 실제로 꺾은 것이 확정되면, 근처 기록 모퉁이에 위치를
   맞춰 PDR 누적 오차를 줄인다
6. **헤딩** — 폰 자세와 무관한 정면 헤딩을 쓰고, 시작 약 2초 동안 자북에 맞춘 뒤
   자이로 헤딩을 유지한다. 펌웨어는 직전 2걸음 헤딩의 원형 평균을 경로 기록에 쓴다

```mermaid
flowchart LR
    A[센싱 앱<br/>IMU · GPS 기록] -->|BLE 텍스트 줄| C[ESP32 펌웨어]
    B[대시보드 앱<br/>경로 · 상태] -->|BLE| C
    C --> D[허리 벨트<br/>진동 모터 8개]
    C -->|GUIDE · PHASE| B
```

GPS는 센싱 앱이 CSV에만 남기고 BLE로는 보내지 않는다. 실내↔실외 전환은 모드 값만
바꾸고, 안내는 두 모드 모두 PDR 되짚기다. 전환은 BOOT 길게 누르기로 한다
(허리 스위치는 임시로 꺼 둠). 대시보드의 `ENV IN` / `ENV OUT`은 현재 펌웨어가 받지 않는다.
통신 줄 형식은 [docs/protocol.md](docs/protocol.md)를 본다.

발표용 웹 대시보드는 `dashboard-web/`에 있다. 저장소 루트에서
`python -m http.server 8000`을 실행한 뒤 Chrome/Edge로
`http://localhost:8000/dashboard-web/`를 연다. 보드 없이 복귀 과정을 보려면
[복귀 시뮬레이터](dashboard-web/simulator.html)를 연다. 빨간 점등은 벨트가 보낸 `HAP` 마스크만 쓰며, GPIO 출력 보고이지 실제 진동의
증거는 아니다. iOS Safari는 Web Bluetooth가 없어 Bluefy 같은 브라우저가 필요하고,
폰에서 열려면 HTTPS가 필요하다.

3D 벨트(`dashboard-web/assets/belt.glb`)는 Blender 4.5로 다시 만들 수 있다.
`"C:\Program Files\Blender Foundation\Blender 4.5\blender.exe" --background --python dashboard-web/model/build_belt.py`
실물 사진·도면이 없어 문서의 부품 정보로 만든 모델이며, 실물과 다를 수 있다.
화면은 기기 이름이 아니라 화면 크기와 가로세로 비율로 배치가 바뀐다(휴대폰 세로·가로, 태블릿, 노트북~4K). 큰 화면 모드는 가로로 넓은 화면에서 스크롤 없이 한 화면에 들어간다.
글꼴 Pretendard(SIL OFL)와 three.js(MIT) 로더는 `dashboard-web/fonts`, `vendor`에 로컬로 들어 있다.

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
│  ├─ firmware.ino  빈 파일. 실제 진입점은 src/main.cpp
│  └─ test/       PC 시뮬레이션 테스트
├─ docs/          통신 규약(protocol.md), 햅틱 신호 체계(haptic_spec.md)
└─ TIMELINE.md    시행착오 기록
```

폰을 2대 쓸 수 있다. 센싱 폰은 몸에 차고, 대시보드 폰은 손에 든다. 펌웨어가
동시 연결을 받는다. 허리 유닛 스위치 4개(시작/복귀/실내외 전환/취소)는
채터링 문제로 임시로 꺼 두었고, 폰 없이는 BOOT 버튼으로 조작한다.

## 4. 검증

- 펌웨어 알고리즘은 PC에서 시뮬레이션 테스트를 돌린다
  (`firmware/test/sim_test.cpp`)
- 걸음 헤딩 평균은 `firmware/test/step_heading_test.cpp`로 확인한다
- 가상 건물에서 진입부터 복귀까지 돌려 보는 시뮬레이터는 [simulator/](simulator/README.md)에 있다. 이것만 따로 여는 화면은 https://subniin.github.io/come-back-home/sim/ 이고 [simulator-standalone/](simulator-standalone/README.md)에 있다.
  지금 결과는 모두 가정값이 들어간 계산이다
- 웹 대시보드 파서·상태 테스트는 `dashboard-web`에서 `node --test`로 돌린다
- `SELFTEST` 명령으로 ㄱ자, 막다른 길, 순환로+차단, 외길+차단 걸음 데이터를
  알고리즘에 넣어 PASS/FAIL을 확인한다. 헤딩 노이즈도 바꿔 넣을 수 있다
- 모터 배선은 `DIR 0~7` / `OFF`로 한 방향씩 확인할 수 있다

한계도 분명하다. PDR은 걸을수록 오차가 쌓여 50m 정도가 현실적인 범위이고,
시뮬레이션은 사용자가 진동을 그대로 따라간다고 가정한 논리 검증이다. 실제 복귀
성공률과 햅틱 인지율은 필드 테스트와 피험자 실험으로 측정해야 한다.

## 5. 개발 기록

바이너리 패킷에서 텍스트 통신으로 바꾼 이유, 앱을 둘로 쪼갠 이유, 헤딩 보정,
지나온 길 되짚기는 [TIMELINE.md](TIMELINE.md)에 날짜별로 적어뒀다. 팀 작업 규칙과
업로드 방법은 [CONTRIBUTING.md](CONTRIBUTING.md)를 본다.
