// E-LIGTAS wearable: reference client for the campus API (ESP32, Arduino core 3.x).
//
//   SOS button / vibration sensor -> POST /api/device/alert/
//   every 5 s                      -> POST /api/device/status/  (GPS + LED state)
//
// Talks HTTPS only; the server's certificate is checked against the root
// certificates built into the ESP32 core. The free Render API sleeps when
// idle and needs up to about a minute to wake, so an alert is retried for
// up to 90 seconds (and the button press is never lost while it waits).
//
// Setup: copy config.example.h to config.h and fill it in. Needs the
// ArduinoJson library (Library Manager). Board: "ESP32 Dev Module".

#include <WiFi.h>
#include <NetworkClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include "config.h"

extern const uint8_t rootca_crt_bundle_start[] asm("_binary_x509_crt_bundle_start");
extern const uint8_t rootca_crt_bundle_end[] asm("_binary_x509_crt_bundle_end");

const unsigned long STATUS_EVERY_MS = 5000;     // the API expects about 5 s
const unsigned long ALERT_RETRY_FOR_MS = 90000; // Render cold start is ~1 min

// ---------------------------------------------------------------- GPS
// Reads the module's NMEA "RMC" sentence (any talker: GP, GN, GL...).
HardwareSerial gpsSerial(2);
bool gpsFix = false;
double gpsLat = 0, gpsLng = 0;
String nmeaLine;

static double nmeaToDegrees(const String &value, const String &hemisphere) {
  if (value.length() < 4) return 0;
  int dot = value.indexOf('.');
  int degreeDigits = (dot > 4) ? 3 : 2;               // dddmm.mmmm or ddmm.mmmm
  double degrees = value.substring(0, degreeDigits).toDouble();
  double minutes = value.substring(degreeDigits).toDouble();
  double result = degrees + minutes / 60.0;
  return (hemisphere == "S" || hemisphere == "W") ? -result : result;
}

static void parseNmea(const String &line) {
  if (line.length() < 7 || line.substring(3, 6) != "RMC") return;
  String fields[13];
  int count = 0, start = 0;
  for (int i = 0; i <= (int)line.length() && count < 13; i++) {
    if (i == (int)line.length() || line[i] == ',' || line[i] == '*') {
      fields[count++] = line.substring(start, i);
      start = i + 1;
    }
  }
  if (count < 7) return;
  if (fields[2] != "A") { gpsFix = false; return; }   // A = valid fix
  gpsLat = nmeaToDegrees(fields[3], fields[4]);
  gpsLng = nmeaToDegrees(fields[5], fields[6]);
  gpsFix = (gpsLat != 0 || gpsLng != 0);
}

static void readGps() {
  while (gpsSerial.available()) {
    char c = gpsSerial.read();
    if (c == '\n') { parseNmea(nmeaLine); nmeaLine = ""; }
    else if (c != '\r' && nmeaLine.length() < 120) nmeaLine += c;
  }
}

// ---------------------------------------------------------------- HTTPS
NetworkClientSecure tls;

static void ensureWifi() {
  if (WiFi.status() == WL_CONNECTED) return;
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  unsigned long started = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - started < 15000) delay(250);
}

// POSTs JSON; returns the HTTP code (negative = network error) and the body.
static int postJson(const char *path, const String &body, String &reply, uint16_t timeoutMs) {
  ensureWifi();
  if (WiFi.status() != WL_CONNECTED) return -100;
  HTTPClient http;
  http.setTimeout(timeoutMs);
  http.setConnectTimeout(10000);
  if (!http.begin(tls, String(API_BASE) + path)) return -101;
  http.addHeader("Content-Type", "application/json");
  int code = http.POST(body);
  reply = code > 0 ? http.getString() : "";
  http.end();
  return code;
}

static void addLocation(JsonDocument &doc) {
  if (gpsFix) {
    doc["latitude"] = serialized(String(gpsLat, 6));
    doc["longitude"] = serialized(String(gpsLng, 6));
  }
}

// ---------------------------------------------------------------- Alerts
// "Medical" from the button (Level 1), "Earthquake" from the vibration
// sensor (Level 2). Retries until the server answers or 90 s have passed.
static bool sendAlert(const char *triggerType, int level) {
  JsonDocument doc;
  doc["node_id"] = NODE_ID;
  doc["device_key"] = DEVICE_KEY;
  doc["trigger_type"] = triggerType;
  doc["level"] = level;
  addLocation(doc);   // no fix: the server uses the last reported position
  String body, reply;
  serializeJson(doc, body);

  unsigned long started = millis();
  unsigned long waitMs = 2000;
  while (millis() - started < ALERT_RETRY_FOR_MS) {
    int code = postJson("/api/device/alert/", body, reply, 30000);
    Serial.printf("alert %s L%d -> %d %s\n", triggerType, level, code, reply.c_str());
    if (code == 200 || code == 201) return true;       // 200 = already received
    if (code == 400 || code == 403) return false;      // wrong key / node disabled: retrying won't help
    // Sleeping server (timeout, 502/503), no Wi-Fi, or 429 (too many): wait and retry
    digitalWrite(PIN_LED, !digitalRead(PIN_LED));
    delay(waitMs);
    readGps();
    waitMs = min(waitMs * 2, 10000UL);
  }
  return false;
}

// ---------------------------------------------------------------- Status / LED
String alertStatus = "idle";

static void sendStatus() {
  JsonDocument doc;
  doc["node_id"] = NODE_ID;
  doc["device_key"] = DEVICE_KEY;
  addLocation(doc);
  String body, reply;
  serializeJson(doc, body);
  int code = postJson("/api/device/status/", body, reply, 15000);
  if (code != 200) { Serial.printf("status -> %d\n", code); return; }
  JsonDocument answer;
  if (!deserializeJson(answer, reply) && answer["status"].is<const char *>()) {
    alertStatus = answer["status"].as<String>();
  }
}

// idle: off. pending: fast blink (sent, not yet seen). verified / escalated /
// drrm_confirmed: slow blink (being handled). dispatched: on (help is coming).
static void showStatus() {
  unsigned long t = millis();
  bool on = false;
  if (alertStatus == "pending") on = (t / 150) % 2;
  else if (alertStatus == "dispatched") on = true;
  else if (alertStatus != "idle") on = (t / 600) % 2;
  digitalWrite(PIN_LED, on);
}

// ---------------------------------------------------------------- Main
volatile bool sosPressed = false;
volatile bool quakeTripped = false;
void IRAM_ATTR onSos() { sosPressed = true; }
void IRAM_ATTR onQuake() { quakeTripped = true; }

void setup() {
  Serial.begin(115200);
  pinMode(PIN_LED, OUTPUT);
  pinMode(PIN_SOS_BUTTON, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(PIN_SOS_BUTTON), onSos, FALLING);
  if (PIN_QUAKE_INPUT >= 0) {
    pinMode(PIN_QUAKE_INPUT, INPUT_PULLUP);
    attachInterrupt(digitalPinToInterrupt(PIN_QUAKE_INPUT), onQuake, FALLING);
  }
  gpsSerial.begin(GPS_BAUD, SERIAL_8N1, GPS_RX_PIN, GPS_TX_PIN);
  tls.setCACertBundle(rootca_crt_bundle_start, rootca_crt_bundle_end - rootca_crt_bundle_start);
  ensureWifi();
}

unsigned long lastStatus = 0;

void loop() {
  readGps();

  if (sosPressed || quakeTripped) {
    bool quake = quakeTripped;
    sosPressed = quakeTripped = false;
    if (sendAlert(quake ? "Earthquake" : "Medical", quake ? 2 : 1)) alertStatus = "pending";
    lastStatus = 0;   // ask for the status right away
  }

  if (millis() - lastStatus >= STATUS_EVERY_MS || lastStatus == 0) {
    lastStatus = millis();
    sendStatus();
  }

  showStatus();
  delay(20);
}
