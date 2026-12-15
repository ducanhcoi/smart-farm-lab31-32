/*
  LAB 3.1 + LAB 3.2 - SMART FARM + QUAN LY BANG QUANG CAO
  ESP32 DevKit C V4 | Wokwi | 2 OLED SSD1306 | MQTT EMQX demo

  OLED 0x3C: SMART FARM
  OLED 0x3D: Quang cao chu chay

  MQTT topic base phai trung voi server.js:
    smartfarm/lab31/esp32-a7c91f
  Telemetry: .../telemetry
  Command:   .../command

  Chi dung broker cong khai cho mo phong Lab. Khong dung cho he thong that.
*/

#include <WiFi.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <Preferences.h>
#include <DHT.h>
#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>

// -------------------- WIFI / MQTT --------------------
const char* WIFI_SSID = "Wokwi-GUEST";
const char* WIFI_PASS = "";
const char* MQTT_HOST = "broker.emqx.io";
const uint16_t MQTT_PORT = 1883;
const char* TOPIC_TELEMETRY = "smartfarm/lab31/esp32-a7c91f/telemetry";
const char* TOPIC_COMMAND   = "smartfarm/lab31/esp32-a7c91f/command";
const char* BOARD_ID = "FARM-AD-01";
const char* FW_VERSION = "2.0.0-lab31-32";

// -------------------- GPIO: KHOP diagram.json --------------------
const uint8_t PIN_DHT = 4;
const uint8_t PIN_LDR = 34;
const uint8_t PIN_SOIL = 35;
const uint8_t PIN_RELAY_PUMP = 26;
const uint8_t PIN_RELAY_FAN = 27;
const uint8_t PIN_RELAY_LAMP = 25;
const uint8_t PIN_TRIG = 32;
const uint8_t PIN_ECHO = 33;
const uint8_t PIN_SDA = 21;
const uint8_t PIN_SCL = 22;

#define SCREEN_WIDTH 128
#define SCREEN_HEIGHT 64
#define OLED_FARM_ADDR 0x3C
#define OLED_AD_ADDR 0x3D
#define DHT_TYPE DHT22

// Relay module trong mo phong Wokwi: HIGH = bat.
const uint8_t RELAY_ON = HIGH;
const uint8_t RELAY_OFF = LOW;

// Ngưỡng AUTO (hysteresis)
const int SOIL_PUMP_ON_BELOW = 30;
const int SOIL_PUMP_OFF_AT = 60;
const float TEMP_FAN_ON_AT = 32.0;
const float TEMP_FAN_OFF_AT = 29.0;
const int LIGHT_LAMP_ON_BELOW = 30;
const int LIGHT_LAMP_OFF_AT = 45;

// Hieu chuan ADC theo bien tro trong Wokwi: RAW thap = 0%, RAW cao = 100%.
// LDR: RAW cao = toi, RAW thap = sang.
const int SOIL_ADC_DRY = 0;
const int SOIL_ADC_WET = 4095;
const int LDR_ADC_DARK = 4095;
const int LDR_ADC_BRIGHT = 0;
const uint8_t ADC_SAMPLES = 8;

// Chu ky
const unsigned long SENSOR_INTERVAL_MS = 2000;
const unsigned long TELEMETRY_INTERVAL_MS = 5000;
const unsigned long FARM_OLED_REFRESH_MS = 500;
const unsigned long FARM_OLED_PAGE_MS = 3000;
const unsigned long WIFI_RETRY_MS = 10000;
const unsigned long MQTT_RETRY_MS = 5000;
const int AD_MAX_CONTENT_LEN = 160;
const int AD_SCROLL_STEP_PX = 2;

DHT dht(PIN_DHT, DHT_TYPE);
Adafruit_SSD1306 oledFarm(SCREEN_WIDTH, SCREEN_HEIGHT, &Wire, -1);
Adafruit_SSD1306 oledAd(SCREEN_WIDTH, SCREEN_HEIGHT, &Wire, -1);
WiFiClient wifiClient;
PubSubClient mqtt(wifiClient);
Preferences prefs;

struct SensorData {
  float temperature = NAN;
  float humidity = NAN;
  int soil = 0;
  int light = 0;
  int soilRaw = 0;
  int lightRaw = 0;
  float waterCm = NAN;
  bool dhtOk = false;
  bool waterOk = false;
};
SensorData sensors;

bool sensorsReady = false;
bool autoMode = true;
bool pumpOn = false;
bool fanOn = false;
bool lampOn = false;
bool farmOledOk = false;
bool adOledOk = false;
uint8_t farmPage = 0;

// Quang cao
char adContent[AD_MAX_CONTENT_LEN + 1] = "WELCOME TO SMART FARM - LAB 3.2";
bool adOn = true;
bool adScroll = true;
uint16_t adSpeedMs = 40;
uint8_t adTextSize = 2;
uint8_t adBrightness = 100;
int16_t adScrollX = SCREEN_WIDTH;
int16_t adTextW = 0;

unsigned long lastSensorMs = 0;
unsigned long lastTelemetryMs = 0;
unsigned long lastFarmOledMs = 0;
unsigned long lastFarmPageMs = 0;
unsigned long lastAdStepMs = 0;
unsigned long lastWifiTryMs = 0;
unsigned long lastMqttTryMs = 0;

// -------------------- UTF-8 tieng Viet -> ASCII khong dau --------------------
const char LATIN1_UP[] = "AAAAAAACEEEEIIIIDNOOOOOxOUUUUYTs";
const char LATIN1_LO[] = "aaaaaaaceeeeiiiidnooooo/ouuuuyty";

char foldCodePoint(uint32_t cp) {
  if (cp < 0x80) return (cp >= 32 && cp < 127) ? (char)cp : ' ';
  if (cp >= 0x0300 && cp <= 0x036F) return 0;
  if (cp >= 0xC0 && cp <= 0xDF) return LATIN1_UP[cp - 0xC0];
  if (cp >= 0xE0 && cp <= 0xFF) return LATIN1_LO[cp - 0xE0];
  switch (cp) {
    case 0x00A0: return ' ';
    case 0x0102: return 'A'; case 0x0103: return 'a';
    case 0x0110: return 'D'; case 0x0111: return 'd';
    case 0x0128: return 'I'; case 0x0129: return 'i';
    case 0x0168: return 'U'; case 0x0169: return 'u';
    case 0x01A0: return 'O'; case 0x01A1: return 'o';
    case 0x01AF: return 'U'; case 0x01B0: return 'u';
    case 0x2018: case 0x2019: return '\'';
    case 0x201C: case 0x201D: return '"';
    case 0x2013: case 0x2014: return '-';
    case 0x2026: return '.';
  }
  if (cp >= 0x1EA0 && cp <= 0x1EF9) {
    bool upper = ((cp - 0x1EA0) % 2) == 0;
    char base;
    if (cp <= 0x1EB7) base = 'a';
    else if (cp <= 0x1EC7) base = 'e';
    else if (cp <= 0x1ECB) base = 'i';
    else if (cp <= 0x1EE3) base = 'o';
    else if (cp <= 0x1EF1) base = 'u';
    else base = 'y';
    return upper ? (char)(base - 32) : base;
  }
  return 0;
}

size_t foldToAscii(const char* input, char* output, size_t outputSize) {
  if (outputSize == 0) return 0;
  size_t j = 0;
  const uint8_t* p = (const uint8_t*)input;
  while (*p && j < outputSize - 1) {
    uint32_t cp;
    if (*p < 0x80) {
      cp = *p++;
    } else if ((p[0] & 0xE0) == 0xC0 && (p[1] & 0xC0) == 0x80) {
      cp = ((uint32_t)(p[0] & 0x1F) << 6) | (p[1] & 0x3F);
      p += 2;
    } else if ((p[0] & 0xF0) == 0xE0 && (p[1] & 0xC0) == 0x80 && (p[2] & 0xC0) == 0x80) {
      cp = ((uint32_t)(p[0] & 0x0F) << 12) | ((uint32_t)(p[1] & 0x3F) << 6) | (p[2] & 0x3F);
      p += 3;
    } else {
      p++;
      while (*p && ((*p & 0xC0) == 0x80)) p++;
      continue;
    }
    char c = foldCodePoint(cp);
    if (c) output[j++] = c;
  }
  output[j] = 0;
  return j;
}

// -------------------- Relay / sensors --------------------
void setRelay(uint8_t pin, bool &state, bool on, const char* label) {
  digitalWrite(pin, on ? RELAY_ON : RELAY_OFF);
  if (state != on) Serial.printf("[RELAY] %s -> %s\n", label, on ? "ON" : "OFF");
  state = on;
}
void setPump(bool on) { setRelay(PIN_RELAY_PUMP, pumpOn, on, "Bom"); }
void setFan(bool on) { setRelay(PIN_RELAY_FAN, fanOn, on, "Quat"); }
void setLamp(bool on) { setRelay(PIN_RELAY_LAMP, lampOn, on, "Den"); }

int readAdcAverage(uint8_t pin) {
  uint32_t sum = 0;
  for (uint8_t i = 0; i < ADC_SAMPLES; i++) {
    sum += analogRead(pin);
    delayMicroseconds(50);
  }
  return (int)(sum / ADC_SAMPLES);
}
int adcToPercent(int raw, int rawAt0, int rawAt100) {
  long value = map(raw, rawAt0, rawAt100, 0, 100);
  return (int)constrain(value, 0, 100);
}
bool readWaterDistance(float &cm) {
  digitalWrite(PIN_TRIG, LOW);
  delayMicroseconds(2);
  digitalWrite(PIN_TRIG, HIGH);
  delayMicroseconds(10);
  digitalWrite(PIN_TRIG, LOW);
  unsigned long duration = pulseIn(PIN_ECHO, HIGH, 30000UL);
  if (duration == 0) return false;
  cm = duration * 0.0343f / 2.0f;
  return cm >= 2.0f && cm <= 400.0f;
}

void readSensors() {
  float temperature = dht.readTemperature();
  float humidity = dht.readHumidity();
  sensors.dhtOk = !(isnan(temperature) || isnan(humidity));
  if (sensors.dhtOk) {
    sensors.temperature = temperature;
    sensors.humidity = humidity;
  }
  sensors.soilRaw = readAdcAverage(PIN_SOIL);
  sensors.lightRaw = readAdcAverage(PIN_LDR);
  sensors.soil = adcToPercent(sensors.soilRaw, SOIL_ADC_DRY, SOIL_ADC_WET);
  sensors.light = adcToPercent(sensors.lightRaw, LDR_ADC_DARK, LDR_ADC_BRIGHT);
  sensors.waterOk = readWaterDistance(sensors.waterCm);
  sensorsReady = true;

  Serial.printf("[SENSOR] T=%s H=%s | Soil=%d%% (raw %d) | Light=%d%% (raw %d) | Water=%s\n",
    sensors.dhtOk ? String(sensors.temperature, 1).c_str() : "ERR",
    sensors.dhtOk ? String(sensors.humidity, 0).c_str() : "ERR",
    sensors.soil, sensors.soilRaw, sensors.light, sensors.lightRaw,
    sensors.waterOk ? (String(sensors.waterCm, 1) + "cm").c_str() : "ERR");
}

void runAutoControl() {
  if (!autoMode || !sensorsReady) return;
  if (sensors.soil < SOIL_PUMP_ON_BELOW) setPump(true);
  else if (sensors.soil >= SOIL_PUMP_OFF_AT) setPump(false);
  if (sensors.dhtOk) {
    if (sensors.temperature >= TEMP_FAN_ON_AT) setFan(true);
    else if (sensors.temperature <= TEMP_FAN_OFF_AT) setFan(false);
  }
  if (sensors.light < LIGHT_LAMP_ON_BELOW) setLamp(true);
  else if (sensors.light >= LIGHT_LAMP_OFF_AT) setLamp(false);
}

// -------------------- OLED SMART FARM 0x3C --------------------
void drawFarmHeader() {
  oledFarm.setTextSize(1);
  oledFarm.setTextColor(SSD1306_WHITE);
  oledFarm.setCursor(0, 0);
  oledFarm.print("SMART FARM");
  const char* mode = autoMode ? "AUTO" : "MANUAL";
  oledFarm.setCursor(SCREEN_WIDTH - 6 * strlen(mode), 0);
  oledFarm.print(mode);
  oledFarm.drawFastHLine(0, 10, SCREEN_WIDTH, SSD1306_WHITE);
}
void farmLine(uint8_t row, const char* text) {
  oledFarm.setCursor(0, 13 + row * 10);
  oledFarm.print(text);
}
void updateFarmOled() {
  if (!farmOledOk) return;
  char line[30];
  oledFarm.clearDisplay();
  drawFarmHeader();
  if (farmPage == 0) {
    if (sensors.dhtOk) snprintf(line, sizeof(line), "Temp : %.1f C", sensors.temperature);
    else snprintf(line, sizeof(line), "Temp : --");
    farmLine(0, line);
    if (sensors.dhtOk) snprintf(line, sizeof(line), "Humi : %.0f %%", sensors.humidity);
    else snprintf(line, sizeof(line), "Humi : --");
    farmLine(1, line);
    snprintf(line, sizeof(line), "Soil : %d %%", sensors.soil); farmLine(2, line);
    snprintf(line, sizeof(line), "Light: %d %%", sensors.light); farmLine(3, line);
    if (sensors.waterOk) snprintf(line, sizeof(line), "Water: %.1f cm", sensors.waterCm);
    else snprintf(line, sizeof(line), "Water: --");
    farmLine(4, line);
  } else {
    snprintf(line, sizeof(line), "Pump : %s", pumpOn ? "ON" : "OFF"); farmLine(0, line);
    snprintf(line, sizeof(line), "Fan  : %s", fanOn ? "ON" : "OFF"); farmLine(1, line);
    snprintf(line, sizeof(line), "Lamp : %s", lampOn ? "ON" : "OFF"); farmLine(2, line);
    snprintf(line, sizeof(line), "Mode : %s", autoMode ? "AUTO" : "MANUAL"); farmLine(3, line);
    snprintf(line, sizeof(line), "WiFi:%s MQTT:%s", WiFi.status() == WL_CONNECTED ? "OK" : "--", mqtt.connected() ? "OK" : "--");
    farmLine(4, line);
  }
  oledFarm.display();
}

// -------------------- OLED QUANG CAO 0x3D --------------------
bool adNeedScroll() { return adScroll || adTextW > SCREEN_WIDTH; }
void adMeasureText() {
  int16_t x1, y1; uint16_t width, height;
  oledAd.setTextSize(adTextSize);
  oledAd.getTextBounds(adContent, 0, 0, &x1, &y1, &width, &height);
  adTextW = (int16_t)width;
  adScrollX = adNeedScroll() ? SCREEN_WIDTH : 0;
}
bool setAdContent(const char* text) {
  char safeText[AD_MAX_CONTENT_LEN + 1];
  foldToAscii(text, safeText, sizeof(safeText));
  if (!safeText[0]) strcpy(safeText, "SMART FARM ADVERTISEMENT");
  if (strcmp(safeText, adContent) == 0) return false;
  strncpy(adContent, safeText, AD_MAX_CONTENT_LEN);
  adContent[AD_MAX_CONTENT_LEN] = 0;
  adMeasureText();
  return true;
}
void saveAdSettings() {
  prefs.begin("adboard", false);
  prefs.putString("content", adContent);
  prefs.putUShort("speed", adSpeedMs);
  prefs.putUChar("size", adTextSize);
  prefs.putUChar("bri", adBrightness);
  prefs.putBool("on", adOn);
  prefs.putBool("scroll", adScroll);
  prefs.end();
}
void applyAdPower() {
  if (!adOledOk) return;
  if (adOn) oledAd.ssd1306_command(SSD1306_DISPLAYON);
  else {
    oledAd.clearDisplay();
    oledAd.display();
    oledAd.ssd1306_command(SSD1306_DISPLAYOFF);
  }
}
void applyAdBrightness() {
  if (!adOledOk) return;
  oledAd.ssd1306_command(SSD1306_SETCONTRAST);
  oledAd.ssd1306_command((uint8_t)map(adBrightness, 0, 100, 0, 255));
}
void drawAdStatusBar() {
  oledAd.setTextSize(1);
  oledAd.setTextColor(SSD1306_WHITE);
  oledAd.setCursor(0, 0); oledAd.print(BOARD_ID);
  char status[8];
  snprintf(status, sizeof(status), "W%c M%c", WiFi.status() == WL_CONNECTED ? '+' : '-', mqtt.connected() ? '+' : '-');
  oledAd.setCursor(SCREEN_WIDTH - 6 * strlen(status), 0); oledAd.print(status);
  oledAd.drawFastHLine(0, 10, SCREEN_WIDTH, SSD1306_WHITE);
}
void drawAdFrame() {
  if (!adOledOk || !adOn) return;
  oledAd.clearDisplay();
  drawAdStatusBar();
  oledAd.setTextSize(adTextSize);
  oledAd.setTextColor(SSD1306_WHITE);
  const int16_t areaTop = 12;
  int16_t y = areaTop + (SCREEN_HEIGHT - areaTop - 8 * adTextSize) / 2;
  int16_t x = adNeedScroll() ? adScrollX : (SCREEN_WIDTH - adTextW) / 2;
  oledAd.setCursor(x, y);
  oledAd.print(adContent);
  oledAd.display();
}
void applyAdSettings(JsonObjectConst object) {
  bool changed = false;
  if (object.containsKey("content")) changed |= setAdContent(object["content"] | "");
  if (object.containsKey("speedMs")) {
    uint16_t value = (uint16_t)constrain(object["speedMs"].as<int>(), 10, 300);
    if (value != adSpeedMs) { adSpeedMs = value; changed = true; }
  }
  if (object.containsKey("textSize")) {
    uint8_t value = (uint8_t)constrain(object["textSize"].as<int>(), 1, 4);
    if (value != adTextSize) { adTextSize = value; adMeasureText(); changed = true; }
  }
  if (object.containsKey("brightness")) {
    uint8_t value = (uint8_t)constrain(object["brightness"].as<int>(), 0, 100);
    if (value != adBrightness) { adBrightness = value; applyAdBrightness(); changed = true; }
  }
  if (object.containsKey("scroll")) {
    bool value = object["scroll"].as<bool>();
    if (value != adScroll) { adScroll = value; adMeasureText(); changed = true; }
  }
  if (object.containsKey("on")) {
    bool value = object["on"].as<bool>();
    if (value != adOn) { adOn = value; applyAdPower(); changed = true; }
  }
  if (changed) {
    adMeasureText();
    applyAdBrightness();
    applyAdPower();
    saveAdSettings();
    Serial.printf("[AD] Updated: '%s' speed=%u size=%u brightness=%u scroll=%d on=%d\n", adContent, adSpeedMs, adTextSize, adBrightness, adScroll, adOn);
  }
  drawAdFrame();
}

// -------------------- MQTT telemetry / command --------------------
void publishTelemetry() {
  if (!mqtt.connected() || !sensorsReady) return;
  StaticJsonDocument<640> doc;
  if (sensors.dhtOk) {
    doc["temperature"] = roundf(sensors.temperature * 10.0f) / 10.0f;
    doc["humidity"] = roundf(sensors.humidity * 10.0f) / 10.0f;
  } else {
    doc["temperature"] = nullptr;
    doc["humidity"] = nullptr;
  }
  doc["soil"] = sensors.soil;
  doc["light"] = sensors.light;
  if (sensors.waterOk) doc["water_distance"] = roundf(sensors.waterCm * 10.0f) / 10.0f;
  else doc["water_distance"] = nullptr;
  doc["pump"] = pumpOn;
  doc["fan"] = fanOn;
  doc["lightOn"] = lampOn;
  doc["autoMode"] = autoMode;
  doc["rssi"] = WiFi.RSSI();
  doc["ad_current_content"] = adContent;
  doc["ad_current_on"] = adOn;
  doc["board_id"] = BOARD_ID;
  doc["fw"] = FW_VERSION;
  char payload[640];
  size_t length = serializeJson(doc, payload, sizeof(payload));
  bool ok = mqtt.publish(TOPIC_TELEMETRY, payload, length);
  Serial.printf("[MQTT] Telemetry %s: %s\n", ok ? "OK" : "FAIL", payload);
}
void handleCommand(char* topic, byte* payload, unsigned int length) {
  StaticJsonDocument<768> doc;
  DeserializationError error = deserializeJson(doc, payload, length);
  if (error) {
    Serial.printf("[MQTT] Command JSON error: %s\n", error.c_str());
    return;
  }
  const char* type = doc["type"] | "";
  if (strcmp(type, "mode") == 0) {
    const char* value = doc["value"] | "";
    if (strcmp(value, "AUTO") == 0) { autoMode = true; runAutoControl(); }
    else if (strcmp(value, "MANUAL") == 0) autoMode = false;
  } else if (strcmp(type, "device") == 0) {
    const char* device = doc["device"] | "";
    bool value = doc["value"] | false;
    autoMode = false;
    if (strcmp(device, "pump") == 0) setPump(value);
    else if (strcmp(device, "fan") == 0) setFan(value);
    else if (strcmp(device, "light") == 0) setLamp(value);
  } else if (strcmp(type, "ad") == 0) {
    const char* incomingBoard = doc["boardId"] | BOARD_ID;
    if (strcmp(incomingBoard, BOARD_ID) == 0) applyAdSettings(doc.as<JsonObjectConst>());
    else Serial.printf("[AD] Ignore boardId=%s\n", incomingBoard);
  } else {
    Serial.printf("[MQTT] Unknown command type: %s\n", type);
    return;
  }
  publishTelemetry();
  updateFarmOled();
  Serial.println("[MQTT] Da xu ly lenh tu website.");
}

// -------------------- Ket noi --------------------
void maintainConnections() {
  const unsigned long now = millis();
  if (WiFi.status() != WL_CONNECTED) {
    if (now - lastWifiTryMs >= WIFI_RETRY_MS) {
      lastWifiTryMs = now;
      Serial.println("[WIFI] Dang ket noi lai Wokwi-GUEST...");
      WiFi.disconnect();
      WiFi.begin(WIFI_SSID, WIFI_PASS);
    }
    return;
  }
  if (!mqtt.connected() && now - lastMqttTryMs >= MQTT_RETRY_MS) {
    lastMqttTryMs = now;
    String clientId = "smartfarm-esp32-" + String((uint32_t)ESP.getEfuseMac(), HEX);
    Serial.printf("[MQTT] Ket noi %s:%u ... ", MQTT_HOST, MQTT_PORT);
    if (mqtt.connect(clientId.c_str())) {
      Serial.println("OK");
      mqtt.subscribe(TOPIC_COMMAND);
      publishTelemetry();
    } else {
      Serial.printf("LOI rc=%d\n", mqtt.state());
    }
  }
  if (mqtt.connected()) mqtt.loop();
}

void loadAdSettings() {
  prefs.begin("adboard", true);
  String savedContent = prefs.getString("content", adContent);
  adSpeedMs = constrain(prefs.getUShort("speed", 40), 10, 300);
  adTextSize = constrain(prefs.getUChar("size", 2), 1, 4);
  adBrightness = constrain(prefs.getUChar("bri", 100), 0, 100);
  adOn = prefs.getBool("on", true);
  adScroll = prefs.getBool("scroll", true);
  prefs.end();
  setAdContent(savedContent.c_str());
}

void setup() {
  Serial.begin(115200);
  pinMode(PIN_RELAY_PUMP, OUTPUT);
  pinMode(PIN_RELAY_FAN, OUTPUT);
  pinMode(PIN_RELAY_LAMP, OUTPUT);
  digitalWrite(PIN_RELAY_PUMP, RELAY_OFF);
  digitalWrite(PIN_RELAY_FAN, RELAY_OFF);
  digitalWrite(PIN_RELAY_LAMP, RELAY_OFF);
  pinMode(PIN_TRIG, OUTPUT);
  pinMode(PIN_ECHO, INPUT);
  digitalWrite(PIN_TRIG, LOW);
  analogReadResolution(12);
  dht.begin();

  loadAdSettings();
  Wire.begin(PIN_SDA, PIN_SCL);
  Wire.setClock(400000);
  farmOledOk = oledFarm.begin(SSD1306_SWITCHCAPVCC, OLED_FARM_ADDR);
  adOledOk = oledAd.begin(SSD1306_SWITCHCAPVCC, OLED_AD_ADDR);
  if (!farmOledOk) Serial.println("[OLED] Khong tim thay OLED SMART FARM 0x3C.");
  if (!adOledOk) Serial.println("[OLED] Khong tim thay OLED QUANG CAO 0x3D.");
  if (farmOledOk) {
    oledFarm.clearDisplay(); oledFarm.setTextColor(SSD1306_WHITE); oledFarm.setTextSize(2);
    oledFarm.setCursor(10, 10); oledFarm.println("SMART");
    oledFarm.setCursor(10, 32); oledFarm.println("FARM"); oledFarm.display();
  }
  if (adOledOk) {
    oledAd.setTextWrap(false);
    adMeasureText(); applyAdBrightness(); applyAdPower(); drawAdFrame();
  }

  mqtt.setServer(MQTT_HOST, MQTT_PORT);
  mqtt.setCallback(handleCommand);
  mqtt.setBufferSize(1024);
  mqtt.setKeepAlive(60);
  mqtt.setSocketTimeout(3);

  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  lastWifiTryMs = millis();
  Serial.println("================================================");
  Serial.println("SMART FARM LAB 3.1 + ADVERTISEMENT LAB 3.2");
  Serial.println("OLED Farm: 0x3C | OLED Advertising: 0x3D");
  Serial.printf("MQTT telemetry: %s\n", TOPIC_TELEMETRY);
  Serial.printf("MQTT command:   %s\n", TOPIC_COMMAND);
  Serial.println("No ThingsBoard token is required in this version.");
  Serial.println("================================================");
}

void loop() {
  const unsigned long now = millis();
  maintainConnections();

  if (now - lastSensorMs >= SENSOR_INTERVAL_MS) {
    lastSensorMs = now;
    readSensors();
    runAutoControl();
  }
  if (now - lastTelemetryMs >= TELEMETRY_INTERVAL_MS) {
    lastTelemetryMs = now;
    publishTelemetry();
  }
  if (now - lastFarmPageMs >= FARM_OLED_PAGE_MS) {
    lastFarmPageMs = now;
    farmPage = (farmPage + 1) % 2;
  }
  if (now - lastFarmOledMs >= FARM_OLED_REFRESH_MS) {
    lastFarmOledMs = now;
    updateFarmOled();
  }
  if (adOn && now - lastAdStepMs >= adSpeedMs) {
    lastAdStepMs = now;
    if (adNeedScroll()) {
      adScrollX -= AD_SCROLL_STEP_PX;
      if (adScrollX < -adTextW) adScrollX = SCREEN_WIDTH;
    }
    drawAdFrame();
  }
}
