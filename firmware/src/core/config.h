// ============================================================================
//  Come Back Home - 설정값 (실험하면서 여기 숫자만 바꾸면 됨)
// ============================================================================
#pragma once
#include <stdint.h>

namespace chh {
namespace cfg {

// ---------------- 햅틱 (허리 8개 모터) ----------------
constexpr int      MOTOR_COUNT      = 8;
constexpr uint16_t DIR_PULSE_MS     = 250;   // 방향 신호 1회 진동 길이
constexpr uint16_t DIR_PERIOD_MS    = 1200;  // 방향 신호 반복 주기
constexpr float    SECTOR_HYST_DEG  = 7.0f;  // 방향 경계에서 모터가 깜빡이며 바뀌는 것 방지

// ---------------- 방향 진동 세기 차등 (docs/haptic_gradient_design.md) ----------------
// 전부 실측 전 추정값. 기본은 꺼짐(기존 ON/OFF). 'GRAD ON' 명령으로 켠다.
constexpr bool     GRAD_DEFAULT_ON  = false; // 부팅 때 차등 모드. 실측·인지율 비교 전에는 false
constexpr uint8_t  GRAD_WEAK_DUTY   = 150;   // 양옆(±45°) 모터 듀티(0~255). 모터 시작 듀티보다 높아야 함
constexpr uint8_t  GRAD_KICK_DUTY   = 255;   // 약한 모터가 꺼진 상태에서 켜질 때의 시동 듀티
constexpr uint16_t GRAD_KICK_MS     = 30;    // 시동 시간. 0이면 킥 없음 (HAPD 보고에는 넣지 않음)
constexpr uint32_t GRAD_PWM_HZ      = 20000; // LEDC 주파수 (가청 대역 밖)
constexpr uint8_t  GRAD_PWM_BITS    = 8;     // LEDC 해상도 (듀티 0~255)

// ---------------- PDR / 경로 기록 ----------------
constexpr float STEP_LENGTH_M       = 0.70f; // 보폭 기본값 (런타임은 STEPLEN 명령으로 변경, NVS 저장)
constexpr float TURN_DEG            = 35.0f; // 이 각도 이상 꺾이면 방향전환으로 판단
constexpr int   TURN_CONFIRM_STEPS  = 2;     // 연속 N걸음 꺾여 있어야 노드 생성 (흔들림 무시)
constexpr float SEG_HEADING_ALPHA   = 0.2f;  // 직진 구간 기준 헤딩 갱신 비율
constexpr float MAX_SEGMENT_M       = 8.0f;  // 직선이라도 이 거리마다 노드 생성
constexpr float MERGE_RADIUS_M      = 1.5f;  // 기존 노드와 이 거리 이내면 같은 지점으로 병합(루프 인식)

// ---------------- 누적 오차 보정 (모퉁이 자동 맞춤) ----------------
// 복귀 중 실제로 꺾은 지점이 기록된 모퉁이 근처면, 현재 위치를 그 모퉁이 기준으로 다시 맞춘다
constexpr float CORNER_SNAP_RADIUS_M  = 3.0f;   // 꺾은 지점과 모퉁이 노드가 이 거리 이내여야 맞춤
constexpr float CORNER_SNAP_ANGLE_DEG = 45.0f;  // 꺾은 뒤 방향이 기록된 다음 구간 방향과 이 각도 이내여야 맞춤

// 걸음 검출 (가속도 크기, g 단위) - 센서 담당과 함께 튜닝
// 2026-12-27 실측(04_v2, 06_v2): 느린·작은 보행 피크 미달 및 재무장 실패로 걸음 누락 -> 단계적 완화
constexpr float    STEP_HI_G        = 1.035f;
constexpr float    STEP_LO_G        = 1.005f;
constexpr uint32_t STEP_MIN_MS      = 300;
constexpr uint32_t STEP_HEADING_GAP_MS = 1500; // 걸음 사이가 이보다 길면 걸음 헤딩 평균을 새로 시작 (멈춤 동안의 헤딩 제외)
// 느린 걸음 보폭 축소 (2026-12-27 실측 12·13_v2 반영: 선형 비례 700/dt, 하한 0.60)
constexpr uint32_t STEP_REF_DT_MS      = 700;   // 이 간격 이하이면 기본 보폭 1.0배
constexpr uint32_t STEP_HOLD_SCALE_MS  = 3000;  // 1걸음 누락 구간(1.5~3초)은 1.0배로 튀지 않고 직전 축소 보폭 유지
constexpr float    STEP_SLOW_GAIN      = 1.0f;  // 위 축소를 얼마나 적용할지의 기본값(0=안 줄임). 사람마다 달라 런타임은 SLOWSTEP 명령, NVS 저장
constexpr float    STEP_SLOW_MIN_SCALE = 0.60f; // 느린 걸음 보폭 하한 비율 (0.607 × 0.60 ≈ 0.36m)

// ---------------- 복귀 안내 ----------------
constexpr float    ARRIVE_RADIUS_M  = 1.0f;  // 웨이포인트 도달 판정 반경
constexpr uint32_t GUIDE_UPDATE_MS  = 100;   // 안내 방향 재계산 주기 (헤딩이 오면 그때도 바로 재계산)

// ---------------- 개선 복귀 안내 (ASSIST, return_assist.h) ----------------
// 전부 실측 전 추정값. 기본은 꺼짐(기존 되짚기 안내). 'ASSIST ON' 명령으로 켠다.
constexpr bool     ASSIST_DEFAULT_ON  = false; // 사람으로 시험하기 전에는 false
constexpr uint32_t ASSIST_STALL_MS    = 4000;  // 가리킨 쪽을 보는데 이 시간 동안 걸음이 없으면 앞이 막힌 것으로 봄
constexpr float    ASSIST_FACING_DEG  = 45.0f; // 가리킨 쪽과 이 각도 안이면 그쪽을 보는 것으로 보고 위 시간을 셈
constexpr float    ASSIST_FRONT_DEG   = 8.0f;  // 다른 방향에서 "앞"으로 바뀌는 각. 넓으면 비스듬히 선 채 앞으로 걷게 됨
constexpr float    ASSIST_BEND_DEG    = 20.0f; // 이보다 작게 꺾이는 노드는 한 구간으로 이음
constexpr float    ASSIST_LOOKAHEAD_M = 3.0f;  // 구간에서 벗어났을 때 되돌아오는 완만함
constexpr float    ASSIST_FREE_M      = 1.4f;  // 막히지 않고 이만큼 걸으면 구간에 올라선 것으로 봄
constexpr float    ASSIST_NEAR_M      = 1.0f;  // 구간 끝까지 (이 값 + 구간 길이 × RATIO) 안에서 막히면 모퉁이로 봄
constexpr float    ASSIST_NEAR_RATIO  = 0.15f; // 걸은 거리에 비례해 커지는 위치 오차 몫
constexpr float    ASSIST_EARLY_M     = 2.0f;  // 꺾은 뒤 이만큼 걷기 전에 막히면 너무 일찍 꺾은 것으로 봄
constexpr float    ASSIST_PROBE_M     = 1.15f; // 옆으로 한 번 옮기는 거리
constexpr float    ASSIST_SEARCH_M    = 5.0f;  // 한쪽으로 이만큼 찾아도 없으면 반대쪽
constexpr int      ASSIST_MAX_FLIPS   = 6;     // 방향을 이만큼 바꿔도 못 찾으면 경로 없음
constexpr float    ASSIST_FINISH_M    = -0.4f; // 마지막 구간이 이만큼 남으면 도착. 음수면 계산한 출발점을 그만큼 지나서야 알린다: 못 미친 채 도착이라고 하는 것을 줄인다
constexpr float    ASSIST_END_STOP_M  = 2.0f;  // 마지막 구간에서 막혀 멈췄고 출발점까지 직선 거리가 이만큼 안이면 도착
constexpr float    CADENCE_DOUBLE     = 0.6f;  // 걸음 박자의 이 배보다 빨리 온 걸음은 한 걸음을 두 번 센 것으로 봄
constexpr uint8_t  CADENCE_STEADY     = 4;     // 두 번 센 걸음을 버린 뒤 이만큼은 다시 버리지 않음
constexpr float    CADENCE_MISS_MIN   = 1.7f;  // 같은 방향으로 걷는데 박자의 MIN~MAX배가 비면 사이에 한 걸음을 놓친 것으로 봄
constexpr float    CADENCE_MISS_MAX   = 2.3f;
constexpr float    CADENCE_TURN_DEG   = 20.0f; // 그 사이 이보다 많이 돌았으면 놓친 것이 아니라 도느라 멈춘 것으로 봄
constexpr uint32_t COAST_AFTER_MS     = 400;   // 복귀 중 센서가 이만큼 끊기면 직전 걸음 속도로 위치를 이어 셈(추측 항법)
constexpr uint32_t COAST_MAX_MS       = 20000; // 이어 세는 최대 시간

// ---------------- 실시간 헤딩 보고 (HEAD, 대시보드 화살표용) ----------------
constexpr uint32_t HEAD_MIN_MS        = 50;    // 최대 20Hz
constexpr float    HEAD_DEADBAND_DEG  = 1.0f;  // 이만큼 바뀌어야 보고
constexpr uint32_t HEAD_HEARTBEAT_MS  = 1000;  // 안 바뀌어도 이 주기로 한 번

// ---------------- 메모리 ----------------
constexpr int MAX_NODES = 128;
constexpr int MAX_EDGES = 192;
constexpr int MAX_TRAIL = 256;  // 지나온 노드 순서 기록 길이 (같은 노드 재방문 포함)

}  // namespace cfg
}  // namespace chh
