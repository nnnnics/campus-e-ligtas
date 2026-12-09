// Copy this file to config.h (same folder) and fill it in.
// config.h is ignored by git: the device key must never be committed.
#pragma once

#define WIFI_SSID     "your-wifi-name"
#define WIFI_PASSWORD "your-wifi-password"

// From the Django admin > Nodes > this wearable ("Device key" is shown there)
#define NODE_ID    "ELN-001"
#define DEVICE_KEY "paste-the-32-character-device-key"

// The Render API (README.md, "Point the wearables at the new server")
#define API_BASE "https://campus-eligtas-api-ex5j.onrender.com"

// Pins (change to match your board)
#define PIN_SOS_BUTTON  4    // to GND when pressed (internal pull-up)
#define PIN_QUAKE_INPUT 15   // to GND when the vibration sensor trips; -1 if none
#define PIN_LED         2    // status LED
#define GPS_RX_PIN      16   // ESP32 pin wired to the GPS module's TX
#define GPS_TX_PIN      17   // ESP32 pin wired to the GPS module's RX
#define GPS_BAUD        9600
