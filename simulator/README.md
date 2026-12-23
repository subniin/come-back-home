# 복귀 시뮬레이터

가상 건물에 들어갔다가 진동만 따라 돌아오는 과정을 처음부터 끝까지 돌린다. 경로 기록, 되짚기, 진동은
`firmware/src/core/`를 **그대로** 묶어 쓴다. 웹 화면(`dashboard-web/simulator.html`)은 그 결과를 재생만 한다.

**지금 결과는 모두 [가정 포함]이다.** 걸음, 방향 오차, 진동 인지, 벽을 더듬는 행동을 아직 재지 않았다.
실제 성공률로 쓰지 않고, 같은 가정 안에서 조건을 비교하는 데만 쓴다.

## 보기

- GitHub Pages: 병합 뒤 `/dashboard-web/simulator.html`
- PC: `dashboard-web`에서 `python -m http.server 8000` → `http://localhost:8000/simulator.html`
  (파일을 두 번 눌러 열면 브라우저가 결과 파일을 읽지 못한다)

## 다시 계산하기

```sh
sh simulator/run.sh    # g++만 필요. 빌드 → 시험 → dashboard-web/sim/ 갱신. 시험이 실패하면 결과를 바꾸지 않는다
```

값은 [inputs.txt](inputs.txt)에서만 고친다. 줄마다 출처(실측, 자료, 임시, 기준)를 적는다.
같은 입력과 같은 벨트 코드면 결과 파일도 같다. 벨트 코드를 고치면 다시 계산해야 하며, 어느 코드로 계산했는지는
`results.json`의 `coreTree`(= `git rev-parse --short HEAD:firmware/src/core`)에 남는다.

## 가상 사람의 규칙

- 아는 것은 진동과 손끝에 닿은 벽뿐이다. 진짜 위치, 지도, 벨트의 계산은 받지 않는다.
- 진동이 울린 쪽으로 돌고 걷는다. 늦게 반응하거나 방향을 잘못 느낄 수 있다.
- 벽을 통과하지 못한다. 비스듬히(45도 안쪽) 닿으면 벽을 따라간다.
- 정면이 막히면 벽을 따라 좌우 1 m까지만 더듬는다. 열린 곳이 없으면 다음 진동을 기다린다.
- 벨트에는 20 ms마다 새 방향, 걸음, tick을 펌웨어(`feedImu`, `loop`)와 같은 순서로 넣는다. 로그 재생도 같은 함수를 쓴다.
- 10초 동안 0.5 m도 못 움직이면 미도착이다. **그래서 벽 너머를 가리키는 안내를 만나면 쉽게 미도착이 된다.**
  실제 사람은 더 찾아볼 수 있으므로 미도착 횟수는 이 규칙에 크게 좌우된다.

채점: 도착 알림이 있고 진짜 거리가 1.5 m 이내면 성공, 알림이 있는데 더 멀면 잘못된 도착, 알림이 없으면 미도착.
막힌 길은 모두 실패로 센다.

## 보정 전과 후

보정 후는 사람마다 직선 10 m를 세 번 `TEST`로 걷고, 벨트가 낸 `STEP`, `TESTSUM` 줄을 대시보드 보정 패널과 같은 계산
(`calibration.h`, 원본은 `dashboard-web/src/calibration.js`)에 넣어 `STEPLEN`과 `HEADOFF`를 정한 것이다. 두 계산이 같은지는
`dashboard-web/test/simCalibration.json`으로 `node --test`가 확인한다. 패널이 빼는 시험은 여기서도 빼고, 남는 시험이 없으면 벨트
기본값을 쓴다. 보정 뒤 센싱 앱을 다시 켠다고 보아 시작 방향 오차는 새로 뽑는다.

## 센싱 폰 로그 넣기

센싱 앱이 남기는 `sensors.csv`(`t_ns,type,v0,v1,v2,v3`)를 벨트 코드에 넣어 돌린다.

```sh
simulator/build/main replay sensors.csv out.jsonl 3:START 60:RETURN
```

- `3:START`는 첫 센서 줄에서 3초 뒤에 START를 넣는다는 뜻이다. `sensors.csv`에는 명령 시각이 없어 직접 적는다.
- `out.jsonl`은 실시간 화면의 "재생 파일"로 열 수 있고, 출처 불명으로 표시된다.
- 블루투스 지연과 누락은 흉내 내지 않는다.
- **시험용으로 만든 자료로만 확인했다.** 실제 벨트와 같은 걸음 수와 위치가 나오는지는 실측 로그로 확인해야 한다.
- 로그 파일(`*.csv`)은 저장소에 올리지 않는다.

## 파일

| 파일 | 하는 일 |
|---|---|
| `sim.h` | 건물, 가상 사람, 진행과 채점 |
| `calibration.h` | 대시보드 보정 계산을 옮긴 것 |
| `sensor_log.h` | `sensors.csv` 재생 |
| `main.cpp` | 500회 계산, 비교, 결과 파일 쓰기 |
| `test.cpp` | 시험 |
| `../dashboard-web/tools/simcheck.py` | 브라우저에서 끝까지 재생하며 화면 숫자를 결과 파일과 비교 |
