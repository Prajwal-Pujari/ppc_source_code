/*
 * ============================================================================
 *  ESP32 Wi-Fi Uncompressed Audio Speaker (MES Vision NC Alarm & Voice)
 *  ZERO Bluetooth -> 44.1 kHz Mono 16-bit PCM over Wi-Fi UDP, out of GPIO25
 *
 *  Hardware : ESP32 DevKit V1 + any amplifier / powered speaker (AUX input)
 *  Wiring   :
 *      ESP32 D25 (GPIO 25) --[10uF cap]--> amplifier / speaker audio input (+)
 *      ESP32 GND           -------------> amplifier GND
 *      (No MAX98357A, no GPIO26 / GPIO27 needed. Uses the built-in 8-bit DAC1.)
 *
 *  Arduino IDE Settings:
 *      Board            : ESP32 Dev Module
 *      Partition Scheme : Default 4MB with spiffs
 *      External Libs    : NONE! Uses only built-in ESP32 libraries.
 * ============================================================================
 */

#include <Arduino.h>
#include <WiFi.h>
#include <WiFiUdp.h>
#include <WebServer.h>
#include "driver/i2s.h"

// -------- 1. PUT YOUR WI-FI DETAILS HERE ---------------------------------
const char* WIFI_SSID     = "TP-Link_01CA";
const char* WIFI_PASSWORD = "54530874";

// -------- 2. STREAMING SETTINGS ------------------------------------------
const uint16_t UDP_PORT    = 12345;
const uint32_t SAMPLE_RATE = 44100;

// Maximum gain at 100% volume (1.0 = normal, 1.4 = louder). Volume slider scales 0..this.
const float MAX_GAIN = 1.4f;

// Current volume 0..100 (change live from the web page: http://<esp32-ip>/)
volatile int volumePercent = 60;
volatile float audioGain   = 0.0f;   // computed from volumePercent

void applyVolume(int v) {
    if (v < 0) v = 0;
    if (v > 100) v = 100;
    volumePercent = v;
    float x = v / 100.0f;
    audioGain = x * x * MAX_GAIN;    // squared curve = feels smoother to the ear
}

// -------- 3. OUTPUT: GPIO25 = built-in DAC1 (I2S DAC mode, right channel) -
#define I2S_PORT        I2S_NUM_0

WiFiUDP udp;
WebServer server(80);

// Up to 512 mono 16-bit samples per UDP packet (1024 bytes, fits in 1 Wi-Fi frame)
#define MAX_MONO_SAMPLES 512
static int16_t  mono_buf[MAX_MONO_SAMPLES];
static uint16_t dac_buf[MAX_MONO_SAMPLES * 2];   // interleaved L/R slots, unsigned
static uint16_t idle_buf[128 * 2];               // mid-scale (silence) block

static unsigned long lastPacketMs = 0;
static bool isSilenced = true;

// Safe volume boost without wrap-around distortion
static inline int16_t boostAndClamp(int16_t sample) {
    float v = (float)sample * audioGain;
    if (v > 32767.0f)  return 32767;
    if (v < -32768.0f) return -32768;
    return (int16_t)v;
}

void initI2S() {
    i2s_config_t i2s_config = {};
    i2s_config.mode                 = (i2s_mode_t)(I2S_MODE_MASTER | I2S_MODE_TX | I2S_MODE_DAC_BUILT_IN);
    i2s_config.sample_rate          = SAMPLE_RATE;
    i2s_config.bits_per_sample      = I2S_BITS_PER_SAMPLE_16BIT;
    i2s_config.channel_format       = I2S_CHANNEL_FMT_RIGHT_LEFT;
    i2s_config.communication_format = (i2s_comm_format_t)I2S_COMM_FORMAT_STAND_MSB;
    i2s_config.intr_alloc_flags     = ESP_INTR_FLAG_LEVEL1;
    i2s_config.dma_buf_count        = 16;     // Smooth jitter buffer for Wi-Fi audio
    i2s_config.dma_buf_len          = 512;
    i2s_config.use_apll             = false;
    i2s_config.tx_desc_auto_clear   = true;

    i2s_driver_install(I2S_PORT, &i2s_config, 0, NULL);
    i2s_set_pin(I2S_PORT, NULL);                       // NULL = internal DAC pins
    i2s_set_dac_mode(I2S_DAC_CHANNEL_RIGHT_EN);        // RIGHT = DAC1 = GPIO25 only

    for (int i = 0; i < 128 * 2; i++) idle_buf[i] = 0x8000;   // DAC mid-scale = silence
}

void connectWiFi() {
    WiFi.mode(WIFI_STA);
    WiFi.setSleep(false);  // CRITICAL: prevents Wi-Fi power-save audio stutters!
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

    Serial.printf("[WiFi] Connecting to %s", WIFI_SSID);
    while (WiFi.status() != WL_CONNECTED) {
        delay(400);
        Serial.print(".");
    }
    Serial.println("\n[WiFi] CONNECTED!");
    Serial.print("[WiFi] ESP32 IP Address: ");
    Serial.println(WiFi.localIP());
    Serial.printf("[UDP]  Listening on port %u for MES audio...\n", UDP_PORT);
}

// ---- Volume web page: open http://<esp32-ip>/ on your phone ----------------
void handleRoot() {
    String html = "<!DOCTYPE html><html><head><meta name='viewport' content='width=device-width,initial-scale=1'>";
    html += "<title>ESP32 Speaker</title><style>body{font-family:system-ui;background:#0f172a;color:#f8fafc;";
    html += "text-align:center;padding:40px}input{width:90%;max-width:420px;height:40px}</style></head><body>";
    html += "<h2>ESP32 Speaker Volume</h2><h1 id='v'>" + String(volumePercent) + "%</h1>";
    html += "<input type='range' min='0' max='100' value='" + String(volumePercent) + "' ";
    html += "oninput=\"document.getElementById('v').innerText=this.value+'%';fetch('/vol?v='+this.value)\">";
    html += "</body></html>";
    server.send(200, "text/html", html);
}

void handleVol() {
    if (server.hasArg("v")) applyVolume(server.arg("v").toInt());
    server.send(200, "text/plain", String(volumePercent));
}

void setup() {
    Serial.begin(115200);
    delay(500);
    Serial.println("\n=============================================");
    Serial.println("  ESP32 Wi-Fi Music Speaker (GPIO25 DAC out)");
    Serial.println("=============================================");

    applyVolume(volumePercent);
    initI2S();
    connectWiFi();
    udp.begin(UDP_PORT);
    server.on("/", handleRoot);
    server.on("/vol", handleVol);
    server.begin();
}

void loop() {
    server.handleClient();

    // Reconnect automatically if Wi-Fi drops
    if (WiFi.status() != WL_CONNECTED) {
        size_t w = 0;
        i2s_write(I2S_PORT, idle_buf, sizeof(idle_buf), &w, portMAX_DELAY);
        connectWiFi();
        udp.begin(UDP_PORT);
        return;
    }

    int packetSize = udp.parsePacket();
    if (packetSize > 0) {
        if (packetSize > (int)sizeof(mono_buf)) {
            packetSize = sizeof(mono_buf);
        }

        int bytesRead = udp.read((uint8_t*)mono_buf, packetSize);
        int sampleCount = bytesRead / 2;

        if (sampleCount > 0) {
            // Apply gain, convert signed -> unsigned for the DAC, duplicate to both slots
            for (int i = 0; i < sampleCount; i++) {
                uint16_t s = (uint16_t)((int32_t)boostAndClamp(mono_buf[i]) + 32768);
                dac_buf[i * 2]     = s;
                dac_buf[i * 2 + 1] = s;
            }

            size_t bytesWritten = 0;
            i2s_write(I2S_PORT, dac_buf, sampleCount * 4, &bytesWritten, portMAX_DELAY);

            lastPacketMs = millis();
            isSilenced = false;
        }
    } else {
        if (!isSilenced && (millis() - lastPacketMs > 250)) {
            isSilenced = true;   // Audio stopped/paused
        }
        if (isSilenced) {
            // Keep DAC parked at mid-scale (no click, no hum). Blocks ~3 ms per chunk.
            size_t w = 0;
            i2s_write(I2S_PORT, idle_buf, sizeof(idle_buf), &w, portMAX_DELAY);
        }
    }
}
