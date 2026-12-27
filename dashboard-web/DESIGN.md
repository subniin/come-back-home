---
name: Come Back Home
description: 허리 진동 벨트가 보고한 모터 출력을 보여 주는 어두운 실시간 웹 화면
colors:
  graphite-ground: "#121417"
  slate-surface: "#1a1d21"
  raised-control: "#23272c"
  raised-control-hover: "#2d3238"
  hairline: "#2a2e34"
  hairline-strong: "#3c424a"
  ink: "#eef0f2"
  muted-ink: "#a9b0b8"
  dim-ink: "#9aa2ab"
  guide-blue: "#7fb0ff"
  on-guide-blue: "#0c1624"
  reported-red: "#ff3b28"
  pending-amber: "#f2b53a"
  source-live: "#57c78f"
  source-replay: "#b69cff"
  source-sim: "#e0b54a"
  source-off: "#9aa1a9"
typography:
  headline:
    fontFamily: "Pretendard, Apple SD Gothic Neo, Malgun Gothic, system-ui, sans-serif"
    fontSize: "3.75rem"
    fontWeight: 750
    lineHeight: 1.12
    letterSpacing: "-0.03em"
  headline-present:
    fontFamily: "Pretendard, Apple SD Gothic Neo, Malgun Gothic, system-ui, sans-serif"
    fontSize: "4.5rem"
    fontWeight: 750
    lineHeight: 1.12
    letterSpacing: "-0.03em"
  section:
    fontFamily: "Pretendard, Apple SD Gothic Neo, Malgun Gothic, system-ui, sans-serif"
    fontSize: "2rem"
    fontWeight: 720
    lineHeight: 1.2
    letterSpacing: "-0.025em"
  card-title:
    fontFamily: "Pretendard, Apple SD Gothic Neo, Malgun Gothic, system-ui, sans-serif"
    fontSize: "1.125rem"
    fontWeight: 700
    lineHeight: 1.5
  body:
    fontFamily: "Pretendard, Apple SD Gothic Neo, Malgun Gothic, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 450
    lineHeight: 1.5
    fontFeature: "tnum"
  label:
    fontFamily: "Pretendard, Apple SD Gothic Neo, Malgun Gothic, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 500
    lineHeight: 1.5
rounded:
  control: "0.625rem"
  card: "1rem"
  tile: "0.75rem"
  pill: "99px"
spacing:
  page: "2.5rem"
  page-phone: "1rem"
  gap-stage: "2rem"
  gap-control: "0.6rem"
components:
  button:
    backgroundColor: "{colors.raised-control}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "0.5rem 1.1rem"
    height: "2.75rem"
  button-hover:
    backgroundColor: "{colors.raised-control-hover}"
  button-next:
    backgroundColor: "{colors.guide-blue}"
    textColor: "{colors.on-guide-blue}"
    rounded: "{rounded.control}"
  route-card:
    backgroundColor: "{colors.slate-surface}"
    rounded: "{rounded.card}"
    padding: "1.1rem 1.25rem 1rem"
  motor-chip:
    backgroundColor: "#24282d"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    padding: "0.5em 0.8em"
  motor-tile:
    backgroundColor: "{colors.slate-surface}"
    rounded: "{rounded.tile}"
    padding: "0.8rem 1rem"
---

# Design System: Come Back Home

## Overview
**Creative North Star: "The Quiet Instrument"** (가정: 소유자에게 확인받지 않은 이름이다)

어두운 방에서도 눈이 편한 계기판처럼, 화면은 조용하고 한 가지만 크게 말한다. 첫 화면은 시안 D의 제품 페이지 구성을 그대로 따른다. 가운데 위에 지시문, 그 아래 큰 3D 벨트, 옆(휴대폰에서는 바로 아래)에 지나온 경로, 맨 아래 단계와 조작이다. 최근 5초 기록, 모터 8개 목록, 작동 원리, 개발 도구는 스크롤 아래에 있다.

색은 세 가지 역할만 한다. 짙은 중립 회색이 바탕과 위계를 만들고, 파랑 하나가 "가야 할 쪽"과 "다음에 누를 단추"를 말하고, 빨강은 벨트가 보고한 모터 출력에만 쓴다. 장식용 질감, 원색 배경, 실험적인 배치, 화면을 덮는 초대형 글자는 쓰지 않는다(소유자 지시 "도전적인 디자인은 시도하지마").

**Key Characteristics:**
- 짙은 중립 바탕(#121417), 카드와 바탕은 명도 차이로만 나눈다
- 강조색은 파랑 하나, 빨강은 보고된 진동 전용
- 벨트가 주인공. 경로는 읽을 수 있는 크기의 카드 하나
- 글꼴은 Pretendard 한 가족, 숫자는 고정폭 숫자
- 움직임은 누를 때 0.97 축소와 시점 복귀뿐

## Colors
짙은 흑연 바탕 위에 회색 웨빙 벨트가 놓이고, 상태를 말하는 색만 채도를 갖는다.

### Primary
- **Guide Blue** (#7fb0ff): 고리 가운데 GUIDE 화살표, 경로의 "지금" 화살표, 다음에 누를 조작 단추, 현재 단계 밑줄, 포커스 고리. 단추 위 글자는 On Guide Blue(#0c1624).

### Neutral
- **Graphite Ground** (#121417): 페이지 바탕. 순수 검정이 아니다.
- **Slate Surface** (#1a1d21): 경로 카드, 모터 칸, 로그 상자.
- **Raised Control** (#23272c) / hover (#2d3238): 버튼.
- **Hairline** (#2a2e34) / **Hairline Strong** (#3c424a): 구분선, 격자, 버튼 테두리.
- **Ink** (#eef0f2), **Muted Ink** (#a9b0b8, 바탕 위 8.4:1), **Dim Ink** (#9aa2ab, 유리 카드 위 5.1:1 이상): 본문, 보조 글자, 비활성.

### Semantic
- **Reported Red** (#ff3b28): 벨트가 HAP로 보고한 켜진 모터, 그 꼬리표의 점.
- **Pending Amber** (#f2b53a): 명령을 보냈지만 보고가 없는 상태. 3D에서는 모터 아래 고리, 꼬리표에서는 마름모.
- **Source** 녹색(실시간), 보라(재생), 황색(시뮬레이션 녹화·복귀 시뮬레이터), 회색(연결 안 됨·출처 불명). 출처 배지는 색과 함께 모양(● ▶ ◆ ○ □)과 글자로 구분한다.

### Named Rules
**The Reported Red Rule.** 빨강은 벨트가 보고한 출력에만 쓴다. 명령, 안내, 경고, 장식에는 쓰지 않는다.
**The One Accent Rule.** 파랑은 안내 방향과 다음 행동에만 쓴다. 두 번째 강조색을 만들지 않는다.
**The Glass Edge Rule.** 유리는 경계(머리줄, 카드, 버튼, 배지, 꼬리표)에만 쓰고, 유리 위에 또 유리를 겹치지 않는다.

## Typography
**Body Font:** Pretendard(가변, 한글 2350자 부분 글꼴, 로컬), 대체 Apple SD Gothic Neo, Malgun Gothic.

### Hierarchy
- **Headline** (750, 3.75rem, 1.12, -0.03em): 지시문 하나. 큰 화면에서 4.5rem, 휴대폰 2.25rem.
- **Section** (720, 2rem, 1.2): 스크롤 아래 구역 제목.
- **Card Title** (700, 1.125rem): 경로 카드 제목.
- **Body** (450, 1rem, 1.5, tabular-nums): 본문과 수치.
- **Label** (500, 0.875rem): 카드 보조 설명, 축 눈금, 사실 항목 이름.

루트 글꼴은 `max(100%, 0.8333vw)`이다. 사용자 기본 글꼴 설정을 지키고, 1920보다 넓은 화면에서만 화면 폭을 따라 커진다.

## Layout
- 첫 화면(900px 이상, 가로가 긴 화면): `100dvh - 머리 막대` 높이. 벨트:경로 = 1.65fr : minmax(19rem, 1fr), 사이 2rem, 최대 폭 110rem.
- 1200px 이하에서는 머리 막대의 쪽 안 이동 링크를 숨긴다.
- 899px 이하 또는 세로가 긴 1100px 이하: 한 줄로 쌓는다. 지시문, 벨트(clamp(14rem, 66vw, 28rem)), 경로, 출처 안내, 조작, 단계 순서.
- 휴대폰 가로(560~1100px, 높이 520px 이하, 3:2 이상): 머리 막대 한 줄, 벨트와 경로를 나란히.
- 359px 이하: 조작 2x2.
- 큰 화면 모드: 첫 화면만 남기고 스크롤을 막는다. 모든 폭에서 켜고 끌 수 있다.
- 머리 막대는 900px 이상에서만 위에 붙는다. 휴대폰에서는 내용을 가리지 않도록 붙이지 않는다.

## Elevation & Depth
Liquid Glass(소유자 요청, study_web과 같은 원칙). 배치와 움직임은 그대로 두고, 머리줄·경로 카드·모터 칸·버튼·출처 배지·꼬리표·경고의 색과 경계에만 유리 재질을 쓴다. 바탕에는 강조색 계열의 아주 옅은 빛(최대 10%)을 깔아 유리가 비칠 거리를 만든다.
- **Chrome** (`rgb(18 20 24 / 0.72)`, `blur(20px) saturate(170%)`): 머리줄. 아래쪽 1px 밝은 선.
- **Card** (`rgb(34 38 45 / 0.52)` + 윗면 하이라이트 5%, 같은 흐림): 경로 카드, 모터 칸, 로그.
- **Control** (`rgb(255 255 255 / 0.07)`, `blur(12px)`): 버튼. 테두리 `rgb(255 255 255 / 0.13)`, 윗면 안쪽 하이라이트.
- **Glass shadow** (`0 18px 42px -14px rgb(0 0 0 / 0.6), 0 3px 10px -2px rgb(0 0 0 / 0.3)`): 큰 면일수록 두꺼운 그림자.
- 흐림이 없는 브라우저, `prefers-reduced-transparency`, `prefers-contrast: more`에서는 같은 명도의 불투명 재질로 바뀐다. iPhone Bluefy(WebKit)를 위해 `-webkit-backdrop-filter`를 함께 쓴다.
- 3D 벨트 표시와 빨강 규칙에는 유리를 쓰지 않는다. 켜진 모터 둘레의 빨간 빛(바닥 원과 후광)은 보고된 진동 표시의 일부다.

## Shapes
버튼 0.625rem, 경로 카드 1rem, 모터 칸 0.75rem, 배지와 꼬리표는 알약 모양. 벨트 모터는 가운데가 얕게 파인 원형 하우징(지름 38mm, 두께 약 7mm)과 얇은 금속 받침, 제어부는 둥근 사각(50×46mm, 두께 13mm, 스위치 4개)으로 오른뒤–뒤 사이에 있다.

## Components
- **Buttons**: 차분한 회색 버튼. hover는 포인터 장치에서만. 누르면 0.97로 160ms 축소. 비활성은 투명 바탕과 흐린 글자. 다음 단계에 맞는 조작 하나만 파랑.
- **Source Badge**: 알약. 색, 모양, 글자 세 가지로 출처를 말한다. 휴대폰에서는 짧은 설명을 숨기고 이름만.
- **Motor Chip**: 3D 위 꼬리표. "오른쪽 진동 중", "잔광", "명령 대기", "무응답", "불일치". 켜진 모터 몸체를 덮으면 위(아래쪽 모터는 아래)로 비켜 선다. 세 개 이상 함께 켜지면 꼬리표 대신 제목이 말한다.
- **Route Card**: 기록한 걸음을 잇는 선, 1m 격자, 출발 고리, 지금 위치의 방위 화살표, 아래 걸음·남은 길·다음 경유점.
- **Test Log Button**: 첫 화면 맨 위의 글자색(Ink)으로 채운 큰 버튼. 파랑(다음 조작)과 빨강(보고된 진동)을 쓰지 않는다. 시작은 ●, 멈춤은 ■와 글자로 구분한다. 큰 화면 모드에서는 기록 중일 때만 보인다.
- **Motor Tile**: 번호, 위치 이름, 상태 글자. 켜지면 빨간 테두리와 ● 표시.
- **Belt (signature)**: 회색 나일론 웨빙 띠와 메시 안감, 짙은 반광 플라스틱 원형 모터, 사이드 릴리스 버클. 왼쪽 위 주 조명이 바닥에 그림자를 만들고, 바닥 빛은 캔버스 가장자리 전에 사라진다. 치수와 생김새는 실물 자료 없이 정한 추정이다. 몸 뒤쪽 위 40도에서 본다. 켜진 모터는 빨간 몸체에 바닥 빛과 후광이 붙는다. 옆을 향한 좌우 모터는 빛을 더 크게, 반대쪽을 향한 앞 모터는 빛을 고리 안쪽 바닥에 둬 8개가 비슷하게 보인다. 터치는 가로로만 돌고, 세로로 끌면 페이지가 스크롤된다.

## 복귀 시뮬레이터의 3D 건물
`simulator.html`의 주인공은 자른 벽(1.25 m)의 건축 모형이다. 코드는 `src/building3d.js`이고 외부 모델이나 그림을 쓰지 않는다.
- **색 역할은 그대로:** 진짜 경로는 Ink 실선, 벨트가 생각하는 경로는 Muted Ink 점선, 되짚으려는 길과 안내 화살표는 Guide Blue 계열, 빨강은 벨트가 보고한 모터(허리와 발밑 고리)에만.
- 출구 표지의 녹색은 실물 표지의 색이며 상태를 뜻하지 않는다. 화면 글자나 조작에는 쓰지 않는다.
- 연기, 문, 표지, 잔해는 그림이고 계산에 쓰지 않는다. 화면에도 그렇게 적는다. 건물 전체 보기에서만 사람을 1.45배로 그린다.
- 시점은 건물 전체, 따라가기, 소방관 시야 세 가지. 소방관 시야에서는 진짜 위치와 경로를 숨긴다.
- `prefers-reduced-motion`이면 연기가 흐르지 않고 시점이 바로 바뀐다.
- 결과는 큰 숫자 둘(기존, 개선)과 표, 실패율은 한 줄에 빈 원(기존)과 찬 원(개선)으로 견준다. 성공·잘못된 도착·미도착은 명도와 빗금, 점의 모양으로 구분하고 색을 더하지 않는다.

## Do's and Don'ts
### Do:
- **Do** 빨강(#ff3b28)은 HAP로 보고된 출력에만 쓴다.
- **Do** 출처 배지를 모든 화면 크기와 모드에서 보이게 둔다.
- **Do** 상태를 색과 함께 글자나 모양으로 말한다(꼬리표 문구, 배지 모양, 모터 칸 글자).
- **Do** 새 화면 요소는 Graphite Ground / Slate Surface 두 단의 명도로 위계를 만든다.
### Don't:
- **Don't** 원색 배경, 장식 질감, 은유적 시점, 실험적 배치를 쓰지 않는다(소유자 지시).
- **Don't** 파랑 외의 두 번째 강조색을 만들지 않는다.
- **Don't** 고정된 아래 막대로 조작을 띄우지 않는다. 좁은 화면과 큰 글꼴에서 내용을 가린다.
- **Don't** 제어부나 버클을 모터 사이 좁은 옆구리에 두지 않는다. `tools/check.py`의 가림 검사가 0이어야 한다.
