// ============================================================================
//  Come Back Home - 구조대원 햅틱 복귀 안내 (ESP32, Arduino 코어)
//  담당: 경로 기록 및 복귀 안내 알고리즘
//
//  - 알고리즘 본체는 src/core/ (하드웨어 독립, PC에서 시뮬레이션 테스트 가능)
//  - 이 파일(src/main.cpp)은 ESP32 하드웨어 연결부: 모터 핀, BLE(휴대폰), 버튼, 센서 어댑터
//  - .ino가 아닌 .cpp라서 PlatformIO/Arduino IDE 모두 변환 과정 없이 그대로 빌드됨
//  - 센서 연결 전에도 시리얼 모니터(115200, 줄바꿈 LF)에서 SIM 명령으로 전체 흐름 확인 가능
// ============================================================================
#include <Arduino.h>
#include <math.h>  // isfinite (Arduino.h에 기대지 않음)
#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
#include <BLE2902.h>
#include <Preferences.h>

#include "core/controller.h"
#include "core/step_detector.h"

using namespace chh;

// ---------------- 핀 배치 (하드웨어 담당과 맞출 것) ----------------
// 모터 번호: 0=정면(배꼽) 1=오른앞 2=오른쪽 3=오른뒤 4=뒤(등) 5=왼뒤 6=왼쪽 7=왼앞
// ※ 모터는 반드시 트랜지스터/드라이버(예: ULN2803)를 거쳐 연결. GPIO 직결 금지
static const uint8_t MOTOR_PINS[8] = {27, 23, 25, 14, 32, 33, 26, 13};
// ※ 각 모터 핀에는 작동 확인용 LED가 같이 연결되어 있다(모터와 함께 켜짐). 코드는 모터만 제어하면 된다.
static const uint8_t BUTTON_PIN = 0;  // DevKit의 BOOT 버튼 (짧게: 시작/복귀/취소, 길게: 실내↔실외)

// 허리 유닛 조작 스위치 4개 (INPUT_PULLUP, 누르면 LOW). 21/22는 ESP32 기본 I2C 핀이므로 I2C 센서를 쓰면 핀을 옮길 것
static const uint8_t SWITCH_PINS[4] = {18, 19, 21, 22};
// 0: 경로 기록 시작(START)  1: 복귀 안내 시작(RETURN)  2: 실내↔실외 전환  3: 복귀 취소(CANCEL)

// ---------------- BLE (Nordic UART Service: 'nRF Connect', 'Serial Bluetooth Terminal' 앱으로 바로 테스트) ----
#define NUS_SERVICE_UUID "6E400001-B5A3-F393-E0A9-E50E24DCCA9E"
#define NUS_RX_UUID      "6E400002-B5A3-F393-E0A9-E50E24DCCA9E"  // 폰 → 장치
#define NUS_TX_UUID      "6E400003-B5A3-F393-E0A9-E50E24DCCA9E"  // 장치 → 폰

Controller   ctrl;
StepDetector stepDet;
StepHeading  stepHead;  // 걸음마다 직전 2걸음 헤딩 평균을 넘긴다

BLEServer*         bleServer = nullptr;
BLECharacteristic* txChar = nullptr;
volatile bool      bleConnected = false;  // 한 대라도 연결되어 있으면 true
volatile uint8_t   bleClients = 0;

struct CmdMsg { char s[96]; };
QueueHandle_t cmdQueue;  // BLE 콜백(다른 태스크) → loop()로 명령 전달

// ============================================================================
//  하드웨어 콜백
// ============================================================================
void motorWrite(uint8_t i, bool on) {
  digitalWrite(MOTOR_PINS[i], on ? HIGH : LOW);
}

// 듀티 출력 (세기 차등 모드용, docs/haptic_gradient_design.md).
// 0과 255는 지금처럼 디지털 출력이고, 그 사이 값일 때만 그 핀을 LEDC(PWM)에 붙인다.
// → 차등 모드를 켜지 않으면 LEDC는 한 번도 쓰이지 않는다.
// LEDC API: platformio.ini가 버전을 고정하지 않아 레지스트리 정식판(Arduino-ESP32 코어 2.x)을 기준으로 하고, 3.x도 빌드되게 분기한다. (ESP32 빌드는 아직 확인 못 함)
static bool motorPwm[8] = {false};
void motorDuty(uint8_t i, uint8_t duty) {
  uint8_t pin = MOTOR_PINS[i];
  if (duty == 0 || duty == 255) {
    if (motorPwm[i]) {
      // 핀이 순간적으로 꺼지지 않게 목표 레벨을 먼저 레지스터에 써 두고 PWM을 뗀다
      digitalWrite(pin, duty ? HIGH : LOW);
#if ESP_ARDUINO_VERSION_MAJOR >= 3
      ledcDetach(pin);
#else
      ledcDetachPin(pin);
#endif
      pinMode(pin, OUTPUT);
      motorPwm[i] = false;
    }
    digitalWrite(pin, duty ? HIGH : LOW);
    return;
  }
  if (!motorPwm[i]) {
    bool ok;
#if ESP_ARDUINO_VERSION_MAJOR >= 3
    ok = ledcAttach(pin, cfg::GRAD_PWM_HZ, cfg::GRAD_PWM_BITS);
    if (ok) ledcWrite(pin, duty);  // 3.x는 붙이면서 핀이 연결되므로 곧바로 쓴다
#else
    ok = ledcSetup(i, cfg::GRAD_PWM_HZ, cfg::GRAD_PWM_BITS) != 0;  // 채널 번호 = 모터 번호 (0~7). 실패하면 0
    if (ok) {
      ledcWrite(i, duty);          // 핀에 붙이기 전에 채널 듀티를 먼저 정해 둔다
      ledcAttachPin(pin, i);
    }
#endif
    if (!ok) {  // LEDC 실패: 켜짐/꺼짐으로 대신하고 다음 변경 때 다시 시도한다
      digitalWrite(pin, duty >= 128 ? HIGH : LOW);
      return;
    }
    motorPwm[i] = true;
    return;
  }
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcWrite(pin, duty);
#else
  ledcWrite(i, duty);
#endif
}

void logLine(const char* s) {
  Serial.println(s);
  if (bleConnected && txChar) {  // 기본 MTU(20바이트) 단위로 쪼개서 전송
    size_t len = strlen(s);
    for (size_t off = 0; off < len; off += 20) {
      size_t n = (len - off > 20) ? 20 : len - off;
      txChar->setValue((uint8_t*)(s + off), n);
      txChar->notify();
    }
    txChar->setValue((uint8_t*)"\n", 1);
    txChar->notify();
  }
}

class ServerCB : public BLEServerCallbacks {
  // 폰 2대(센싱 앱 + 대시보드 앱)가 동시에 붙는다. 연결 수를 세고 광고를 계속 켜 둔다.
  void onConnect(BLEServer* s) override {
    bleClients++;
    bleConnected = true;
    s->startAdvertising();  // 이미 한 대 붙어도 다음 폰이 찾을 수 있게
  }
  void onDisconnect(BLEServer* s) override {
    if (bleClients > 0) bleClients--;
    bleConnected = bleClients > 0;
    s->startAdvertising();  // 재연결 허용
  }
};

class RxCB : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic* c) override {
    String v = c->getValue().c_str();  // 코어 2.x(std::string) / 3.x(String) 모두 호환
    int start = 0;
    while (start < (int)v.length()) {
      int end = v.indexOf('\n', start);
      if (end < 0) end = v.length();
      String line = v.substring(start, end);
      line.trim();
      if (line.length()) {
        CmdMsg m;
        strncpy(m.s, line.c_str(), sizeof(m.s) - 1);
        m.s[sizeof(m.s) - 1] = 0;
        xQueueSend(cmdQueue, &m, 0);
      }
      start = end + 1;
    }
  }
};

void setupBle() {
  BLEDevice::init("ComeBackHome");
  bleServer = BLEDevice::createServer();
  bleServer->setCallbacks(new ServerCB());
  BLEService* svc = bleServer->createService(NUS_SERVICE_UUID);
  txChar = svc->createCharacteristic(NUS_TX_UUID, BLECharacteristic::PROPERTY_NOTIFY);
  txChar->addDescriptor(new BLE2902());
  BLECharacteristic* rx = svc->createCharacteristic(
      NUS_RX_UUID, BLECharacteristic::PROPERTY_WRITE | BLECharacteristic::PROPERTY_WRITE_NR);
  rx->setCallbacks(new RxCB());
  svc->start();
  bleServer->getAdvertising()->addServiceUUID(NUS_SERVICE_UUID);
  bleServer->getAdvertising()->start();
}

// 보정값(보폭/헤딩 오프셋/느린 걸음 축소 정도) NVS 저장: STEPLEN/HEADOFF/SLOWSTEP/CAL RESET 때 core가 호출
Preferences prefs;
bool saveCal(float stepLen, float headOff, float slowGain) {
  if (!prefs.begin("cbh", false)) return false;
  bool ok = prefs.putFloat("steplen", stepLen) == sizeof(float);
  ok = prefs.putFloat("headoff", headOff) == sizeof(float) && ok;
  ok = prefs.putFloat("slow", slowGain) == sizeof(float) && ok;
  prefs.end();
  return ok;  // 실패하면 core가 ERR,CAL save failed를 낸다
}

// ============================================================================
//  센서 어댑터  ← 센서 담당 코드와 연결할 부분 (지금은 비어 있음 → SIM 명령으로 테스트)
// ============================================================================
// accMagG : 가속도 벡터 크기 (g 단위, 정지 시 약 1.0)
// headingDeg : 0~360, 시계방향. 실내는 철골 때문에 지자기가 틀어지므로 자이로 적분/센서 융합 헤딩 권장
// (현재는 폰 앱이 BLE로 'IMU <accG> <headDeg>'를 보내므로 이 함수는 비어 있어도 됨)
bool readImu(float& accMagG, float& headingDeg) {
  // TODO: 예) BNO055/MPU9250 등에서 읽기
  (void)accMagG; (void)headingDeg;
  return false;
}

// ============================================================================
void setup() {
  Serial.begin(115200);
  for (uint8_t p : MOTOR_PINS) { pinMode(p, OUTPUT); digitalWrite(p, LOW); }
  pinMode(BUTTON_PIN, INPUT_PULLUP);
  for (uint8_t p : SWITCH_PINS) pinMode(p, INPUT_PULLUP);

  cmdQueue = xQueueCreate(8, sizeof(CmdMsg));
  ctrl.begin(motorWrite, logLine, motorDuty);
  prefs.begin("cbh", true);  // 저장된 보정값 불러오기 (없으면 config.h 기본값)
  bool calOk = ctrl.setCal(prefs.getFloat("steplen", cfg::STEP_LENGTH_M), prefs.getFloat("headoff", 0), prefs.getFloat("slow", cfg::STEP_SLOW_GAIN));
  prefs.end();
  if (!calOk) logLine("WARN,CAL NVS 값이 범위 밖이라 기본값 사용");
  ctrl.setCalSaver(saveCal);
  setupBle();
}

void handleButton(uint32_t now) {
  static bool last = HIGH;
  static uint32_t downAt = 0;
  static bool longFired = false;
  bool cur = digitalRead(BUTTON_PIN);
  if (cur != last) {
    delay(15);  // 간단 디바운스
    cur = digitalRead(BUTTON_PIN);
    if (cur != last) {
      if (cur == LOW) { downAt = now; longFired = false; }
      else if (!longFired) ctrl.onButtonShort(now);
      last = cur;
    }
  }
  if (cur == LOW && !longFired && now - downAt > 1500) {
    longFired = true;
    ctrl.onButtonLong(now);
  }
}

// 스위치 4개: 누르는 순간(LOW) 한 번만 동작, 30ms 디바운스. 눌림도 시리얼/BLE 로그로 남김
void handleSwitches(uint32_t now) {
  static bool stable[4] = {HIGH, HIGH, HIGH, HIGH}, raw[4] = {HIGH, HIGH, HIGH, HIGH};
  static uint32_t changedAt[4] = {0};
  for (int i = 0; i < 4; i++) {
    bool r = digitalRead(SWITCH_PINS[i]);
    if (r != raw[i]) { raw[i] = r; changedAt[i] = now; }
    if (now - changedAt[i] < 30 || raw[i] == stable[i]) continue;
    stable[i] = raw[i];
    if (stable[i] != LOW) continue;
    char msg[32];
    snprintf(msg, sizeof(msg), "SW,%d,GPIO%d", i + 1, SWITCH_PINS[i]);
    logLine(msg);
    if (i == 0) ctrl.onCommand("START", now);
    else if (i == 1) ctrl.onCommand("RETURN", now);
    else if (i == 2) ctrl.onButtonLong(now);
    else ctrl.onCommand("CANCEL", now);
  }
}

// IMU 샘플 하나: 새 미션(START/TEST BEGIN)이 시작됐으면 걸음 헤딩 평균부터 비운다
void feedImu(float acc, float head, uint32_t now) {
  static uint32_t seenMission = 0;
  if (ctrl.missions() != seenMission) { seenMission = ctrl.missions(); stepHead.reset(); }
  ctrl.onHeading(head, now);
  stepHead.add(head);
  if (stepDet.update(acc, now)) ctrl.onStep(stepHead.onStep(head, now), now);
}

// 줄 하나 처리 (시리얼/BLE 공용)
// IMU <accG> <headDeg>: 50Hz 센서 입력이라 로그 없이 조용히 처리, 잘못된 줄은 무시
// 그 외 줄: 텍스트 명령으로 ctrl에 넘김
void handleLine(const char* line, uint32_t now) {
  if (strncmp(line, "IMU", 3) == 0 && (line[3] == ' ' || line[3] == 0)) {
    const char* p = line + 3;
    char* end;
    float acc = strtof(p, &end);
    if (end == p) return;
    p = end;
    float head = strtof(p, &end);
    if (end == p || !isfinite(acc) || !isfinite(head)) return;  // nan/inf가 위치를 망가뜨리지 않게
    feedImu(acc, head, now);
    return;
  }
  ctrl.onCommand(line, now);
}

void readSerial(uint32_t now) {
  static char buf[96];
  static int len = 0;
  while (Serial.available()) {
    char ch = (char)Serial.read();
    if (ch == '\n' || ch == '\r') {
      if (len) { buf[len] = 0; handleLine(buf, now); len = 0; }
    } else if (len < (int)sizeof(buf) - 1) {
      buf[len++] = ch;
    }
  }
}

void loop() {
  uint32_t now = millis();

  // 1) 명령 (시리얼 / BLE)
  readSerial(now);
  CmdMsg m;
  while (xQueueReceive(cmdQueue, &m, 0) == pdTRUE) handleLine(m.s, now);

  // 2) 센서 (50Hz)
  static uint32_t lastImu = 0;
  if (now - lastImu >= 20) {
    lastImu = now;
    float acc, head;
    if (readImu(acc, head)) {
      feedImu(acc, head, now);
    }
  }
  // 3) 버튼
  handleButton(now);
  // handleSwitches(now);  // 임시 비활성화: 스위치 1번(GPIO 18) 오작동/채터링으로 경로가 초기화되는 문제 방지

  // 4) 상태 갱신 + 진동 출력
  ctrl.tick(now);
}
