# AQS-Vision — ESP32 Wi-Fi Audio Speaker (GPIO25 DAC + UDP 12345)

Uncompressed **44.1 kHz 16-bit Mono PCM** audio streaming over Wi-Fi UDP from the AQS-Vision MES backend directly to an ESP32 DevKit V1 — zero Bluetooth dropouts and zero external libraries required.

## Hardware Wiring

| ESP32 Pin | Connection | Notes |
| :--- | :--- | :--- |
| **D25 (GPIO 25)** | `--[10 uF capacitor]-->` Amplifier / Powered Speaker AUX (+) | Built-in DAC1 output |
| **GND** | `-------------------->` Amplifier / Speaker GND | Common ground |

## Arduino IDE Settings

- **Board**: `ESP32 Dev Module`
- **Partition Scheme**: `Default 4MB with spiffs`
- **External Libraries**: **None** (built-in `WiFi`, `WiFiUdp`, `WebServer`, `driver/i2s.h`)

## Network Protocol Used by AQS-Vision Backend

- **Audio Stream**: UDP port `12345` — 44,100 Hz signed 16-bit little-endian mono PCM (`<= 512` samples / `1024` bytes per packet, real-time paced at `11.61 ms/packet`).
- **Live Status Check**: `GET http://<esp32-ip>/`
- **Live Volume Control (0–100%)**: `GET http://<esp32-ip>/vol?v=80`
