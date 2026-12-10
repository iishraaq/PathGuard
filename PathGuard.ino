

/*
 * ============================================================================
 * PathGuard Complete ESP32-S3 Firmware
 * ============================================================================
 * Hardware Pipeline:
 *   OV3660 Camera (RGB565) -> 96x96 Grayscale -> Edge Impulse FOMO Inference
 *   + Benewake TF-Luna LiDAR (UART Distance) -> BLE JSON Alert Notifications
 *   + Two-Way BLE Settings & Night Mode Flashlight Control (IO3)
 *
 * Arduino IDE Configuration:
 *   - Board:            ESP32S3 Dev Module
 *   - PSRAM:            OPI PSRAM (or QSPI, match your exact board module)
 *   - Partition Scheme: Huge APP (required to fit ML model + BLE stack)
 *   - Serial Monitor:   115200 baud
 * ============================================================================
 */

// --- Required Libraries ---
#include <person-detection_inferencing.h> // Custom Edge Impulse FOMO machine learning library- detects only person class
//#include <pg_ml_inferencing.h>  // Custom Edge Impulse FOMO machine learning library
#include "esp_camera.h"         // Espressif camera driver for OV3660/OV2640
#include <BLEDevice.h>          // Core Bluetooth Low Energy (BLE) functionality
#include <BLEServer.h>          // Allows ESP32 to act as a BLE peripheral server
#include <BLEUtils.h>           // Helper utilities for BLE UUIDs and properties
#include <BLE2902.h>            // Descriptor required for client notifications (CCCD)

// ============================================================================
// 1. CAMERA PIN DEFINITIONS & ORIENTATION (ESP32-S3-CAM)
// ============================================================================
#define PWDN_GPIO_NUM   -1      // Power-down pin (-1 = unused / tied to GND)
#define RESET_GPIO_NUM  -1      // Hardware reset pin (-1 = unused / tied to 3.3V)
#define XCLK_GPIO_NUM   15      // External master clock input to camera
#define SIOD_GPIO_NUM    4      // SCCB (I2C-like) Data line for camera configuration
#define SIOC_GPIO_NUM    5      // SCCB (I2C-like) Clock line for camera configuration

// Parallel 8-bit DVP (Digital Video Port) data bus pins
#define Y9_GPIO_NUM     16      // Data bit 7 (MSB)
#define Y8_GPIO_NUM     17      // Data bit 6
#define Y7_GPIO_NUM     18      // Data bit 5
#define Y6_GPIO_NUM     12      // Data bit 4
#define Y5_GPIO_NUM     10      // Data bit 3
#define Y4_GPIO_NUM      8      // Data bit 2
#define Y3_GPIO_NUM      9      // Data bit 1
#define Y2_GPIO_NUM     11      // Data bit 0 (LSB)

// Camera frame synchronization signals
#define VSYNC_GPIO_NUM   6      // Vertical sync (signals start of a new frame)
#define HREF_GPIO_NUM    7      // Horizontal reference (signals valid row of pixels)
#define PCLK_GPIO_NUM   13      // Pixel clock (ticks once per pixel byte)

// Image orientation adjustments (1 = enabled, 0 = disabled)
#define CAM_VFLIP        1      // Flip image vertically so right-side up
#define CAM_HMIRROR      0      // Do not mirror image horizontally

// Static buffer holding the 96x96 grayscale image fed into the FOMO model
static uint8_t gray96[EI_CLASSIFIER_INPUT_WIDTH * EI_CLASSIFIER_INPUT_HEIGHT];

// ============================================================================
// 2. BENEWAKE TF-LUNA LIDAR CONFIGURATION & PARSER
// ============================================================================
#define LIDAR_RX_PIN     14     // ESP32 RX pin -> connect to TF-Luna TX (Pin 2)
#define LIDAR_TX_PIN     41     // ESP32 TX pin -> connect to TF-Luna RX (Pin 3)
#define LIDAR_TIMEOUT_MS 500    // Max age (ms) before a distance reading is discarded

int current_distance_cm = -1;   // Latest valid distance in cm (-1 = no valid target)
unsigned long last_lidar_ms = 0;// Timestamp of the last valid LiDAR packet
uint8_t lidar_buf[9];           // Buffer to assemble a 9-byte TF-Luna data frame
int lidar_idx = 0;              // Current write index inside lidar_buf

/**
 * Reads incoming bytes from Serial1 and parses standard 9-byte TF-Luna frames.
 * Frame format: [0x59, 0x59, Dist_L, Dist_H, Strength_L, Strength_H, Temp_L, Temp_H, Checksum]
 */
static void updateLidar() {
  while (Serial1.available() > 0) {
    uint8_t b = Serial1.read();

    if (lidar_idx == 0 && b != 0x59) {
      continue;
    }
    if (lidar_idx == 1 && b != 0x59) {
      lidar_idx = 0;
      continue;
    }

    lidar_buf[lidar_idx++] = b;

    if (lidar_idx == 9) {
      uint8_t checksum = 0;
      for (int i = 0; i < 8; i++) {
        checksum += lidar_buf[i];
      }

      if (checksum == lidar_buf[8]) {
        int dist = lidar_buf[2] + (lidar_buf[3] << 8);
        int strength = lidar_buf[4] + (lidar_buf[5] << 8);

        if (strength >= 100 && dist > 0 && dist < 800) {
          current_distance_cm = dist;
          last_lidar_ms = millis();
        }
      }
      lidar_idx = 0;
    }
  }
}

// ============================================================================
// 3. BLUETOOTH LOW ENERGY (BLE) SERVER & FLASHLIGHT SETUP
// ============================================================================
#define SERVICE_UUID        "4fafc201-1fb5-459e-8fcc-c5c9c331914b"
#define CHARACTERISTIC_UUID "beb5483e-36e1-4688-b7f5-ea07361b26a8"
#define SETTINGS_CHAR_UUID  "1c95d5e3-d8f7-413a-bf3d-7a2e5d7be87e"
#define FLASH_LED_PIN       3   // Official Flashlight pin (IO3) on ESP32-S3-CAM

BLECharacteristic *pCharacteristic = nullptr;         // Telemetry notify characteristic
BLECharacteristic *pSettingsCharacteristic = nullptr; // Settings & Night Mode write characteristic
bool deviceConnected = false;

/**
 * Handles BLE connection and disconnection events.
 */
class MyServerCallbacks : public BLEServerCallbacks {
  void onConnect(BLEServer *pServer) {
    deviceConnected = true;
    Serial.println("[BLE] Phone connected!");
  }

  void onDisconnect(BLEServer *pServer) {
    deviceConnected = false;
    Serial.println("[BLE] Phone disconnected. Restarting advertising...");
    pServer->getAdvertising()->start();
  }
};

/**
 * Handles incoming settings & Night Mode flashlight commands from the phone app.
 */
class MySettingsCallbacks : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic *pChar) {
    String rxValue = pChar->getValue();
    if (rxValue.length() > 0) {
      uint8_t cmd = (uint8_t)rxValue[0];
      Serial.printf("[BLE] Received setting byte: %d\n", cmd);

      if (cmd == 201) {
        digitalWrite(FLASH_LED_PIN, HIGH); // Turn IO3 Flashlight ON
        Serial.println("[LED] Night Mode Flashlight ON");
      } else if (cmd == 200) {
        digitalWrite(FLASH_LED_PIN, LOW);  // Turn IO3 Flashlight OFF
        Serial.println("[LED] Night Mode Flashlight OFF");
      }
    }
  }
};

// ============================================================================
// 4. CAMERA INITIALIZATION
// ============================================================================
static bool cameraInit() {
  camera_config_t config = {};
  config.ledc_channel = LEDC_CHANNEL_0;
  config.ledc_timer   = LEDC_TIMER_0;
  config.pin_d0       = Y2_GPIO_NUM;
  config.pin_d1       = Y3_GPIO_NUM;
  config.pin_d2       = Y4_GPIO_NUM;
  config.pin_d3       = Y5_GPIO_NUM;
  config.pin_d4       = Y6_GPIO_NUM;
  config.pin_d5       = Y7_GPIO_NUM;
  config.pin_d6       = Y8_GPIO_NUM;
  config.pin_d7       = Y9_GPIO_NUM;
  config.pin_xclk     = XCLK_GPIO_NUM;
  config.pin_pclk     = PCLK_GPIO_NUM;
  config.pin_vsync    = VSYNC_GPIO_NUM;
  config.pin_href     = HREF_GPIO_NUM;
  config.pin_sccb_sda = SIOD_GPIO_NUM;
  config.pin_sccb_scl = SIOC_GPIO_NUM;
  config.pin_pwdn     = PWDN_GPIO_NUM;
  config.pin_reset    = RESET_GPIO_NUM;

  config.xclk_freq_hz = 20000000;
  config.pixel_format = PIXFORMAT_RGB565;
  config.frame_size   = FRAMESIZE_QVGA;
  config.jpeg_quality = 12;
  config.fb_count     = 1;
  config.fb_location  = CAMERA_FB_IN_PSRAM;
  config.grab_mode    = CAMERA_GRAB_LATEST;

  esp_err_t err = esp_camera_init(&config);
  if (err != ESP_OK) {
    Serial.printf("Camera init failed: 0x%x\n", err);
    return false;
  }

  sensor_t *s = esp_camera_sensor_get();
  if (s) {
    s->set_vflip(s, CAM_VFLIP);
    s->set_hmirror(s, CAM_HMIRROR);
  }
  return true;
}

// ============================================================================
// 5. IMAGE PREPROCESSING (QVGA RGB565 -> 96x96 GRAYSCALE)
// ============================================================================
static bool captureToGray() {
  camera_fb_t *fb = esp_camera_fb_get();
  if (!fb) {
    Serial.println("Camera capture failed");
    return false;
  }

  const int srcW = fb->width;
  const int srcH = fb->height;
  const int side = (srcW < srcH) ? srcW : srcH;
  const int offX = (srcW - side) / 2;
  const int offY = (srcH - side) / 2;
  const uint8_t *buf = fb->buf;

  for (int y = 0; y < EI_CLASSIFIER_INPUT_HEIGHT; y++) {
    int sy = offY + (y * side) / EI_CLASSIFIER_INPUT_HEIGHT;

    for (int x = 0; x < EI_CLASSIFIER_INPUT_WIDTH; x++) {
      int sx = offX + (x * side) / EI_CLASSIFIER_INPUT_WIDTH;

      uint32_t sum = 0;
      for (int dy = 0; dy < 2; dy++) {
        for (int dx = 0; dx < 2; dx++) {
          int px = sx + dx;
          if (px >= srcW) px = srcW - 1;
          int py = sy + dy;
          if (py >= srcH) py = srcH - 1;

          int idx = (py * srcW + px) * 2;
          uint16_t p = ((uint16_t)buf[idx] << 8) | buf[idx + 1];

          uint8_t r = ((p >> 11) & 0x1F) << 3;
          uint8_t g = ((p >> 5)  & 0x3F) << 2;
          uint8_t b = (p & 0x1F) << 3;

          sum += (r * 77 + g * 150 + b * 29) >> 8;
        }
      }

      gray96[y * EI_CLASSIFIER_INPUT_WIDTH + x] = sum >> 2;
    }
  }

  esp_camera_fb_return(fb);
  return true;
}

static int getImageData(size_t offset, size_t length, float *out_ptr) {
  for (size_t i = 0; i < length; i++) {
    uint8_t v = gray96[offset + i];
    out_ptr[i] = (float)((v << 16) | (v << 8) | v);
  }
  return 0;
}

// ============================================================================
// 6. SYSTEM SETUP (RUNS ONCE ON BOOT)
// ============================================================================
void setup() {
  Serial.begin(115200);
  while (!Serial && millis() < 3000) {
    delay(10);
  }
  Serial.println("\n=== PathGuard Full System Starting ===");

  // Initialize IO3 onboard flashlight to OFF
  pinMode(FLASH_LED_PIN, OUTPUT);
  digitalWrite(FLASH_LED_PIN, LOW);

  // Initialize hardware UART1 for TF-Luna LiDAR
  Serial1.setRxBufferSize(1024);
  Serial1.begin(115200, SERIAL_8N1, LIDAR_RX_PIN, LIDAR_TX_PIN);
  Serial.println("[OK] TF-Luna UART initialized.");

  if (!psramFound()) {
    Serial.println("WARNING: PSRAM not found. Enable OPI PSRAM in Tools menu.");
  }

  if (!cameraInit()) {
    Serial.println("Halting: fix camera pins / wiring.");
    while (true) {
      delay(1000);
    }
  }
  Serial.println("[OK] Camera initialized.");

  // Initialize BLE Server
  BLEDevice::init("PathGuard_ESP32");
  BLEDevice::setMTU(185);
  BLEServer *pServer = BLEDevice::createServer();
  pServer->setCallbacks(new MyServerCallbacks());

  // Create BLE Service and readable/notifiable Telemetry Characteristic
  BLEService *pService = pServer->createService(SERVICE_UUID);
  pCharacteristic = pService->createCharacteristic(
    CHARACTERISTIC_UUID,
    BLECharacteristic::PROPERTY_READ | BLECharacteristic::PROPERTY_NOTIFY
  );
  pCharacteristic->addDescriptor(new BLE2902());

  // Create writable Settings Characteristic for Night Mode Flashlight
  pSettingsCharacteristic = pService->createCharacteristic(
    SETTINGS_CHAR_UUID,
    BLECharacteristic::PROPERTY_WRITE | BLECharacteristic::PROPERTY_WRITE_NR
  );
  pSettingsCharacteristic->setCallbacks(new MySettingsCallbacks());

  pService->start();

  // Start advertising
  BLEAdvertising *adv = pServer->getAdvertising();
  adv->addServiceUUID(SERVICE_UUID);
  adv->start();
  Serial.println("[OK] BLE Advertising as 'PathGuard_ESP32'.");
}

// ============================================================================
// 7. MAIN EXECUTION LOOP (SENSOR FUSION & BLE ALERTS)
// ============================================================================
void loop() {
  updateLidar();

  if (!captureToGray()) {
    delay(50);
    return;
  }

  updateLidar();

  signal_t signal;
  signal.total_length = EI_CLASSIFIER_INPUT_WIDTH * EI_CLASSIFIER_INPUT_HEIGHT;
  signal.get_data = &getImageData;

  ei_impulse_result_t result = {};
  EI_IMPULSE_ERROR err = run_classifier(&signal, &result, false);
  if (err != EI_IMPULSE_OK) {
    Serial.printf("run_classifier failed (%d)\n", err);
    return;
  }

  updateLidar();

  if (millis() - last_lidar_ms > LIDAR_TIMEOUT_MS) {
    current_distance_cm = -1;
  }

  String best_label = "none";
  float best_conf = 0.0;
  String position = "center";

  for (uint32_t i = 0; i < result.bounding_boxes_count; i++) {
    ei_impulse_result_bounding_box_t bb = result.bounding_boxes[i];

    if (bb.value > best_conf) {
      best_conf = bb.value;
      best_label = String(bb.label);

      int center_x = bb.x + (bb.width / 2);
      if (center_x < 32) {
        position = "left";
      } else if (center_x > 64) {
        position = "right";
      } else {
        position = "center";
      }
    }
  }

  String alert_level = "clear";
  if (current_distance_cm > 0 && current_distance_cm <= 80) {
    alert_level = "danger";
  } else if (current_distance_cm > 80 && current_distance_cm <= 180) {
    alert_level = "caution";
  } else if (best_conf >= 0.50) {
    alert_level = "detected";
  }

  String payload = "{\"obj\":\"" + best_label +
                   "\",\"conf\":" + String(best_conf, 2) +
                   ",\"pos\":\"" + position +
                   "\",\"dist\":" + String(current_distance_cm) +
                   ",\"alert\":\"" + alert_level + "\"}";

  Serial.println(payload);

  if (deviceConnected) {
    pCharacteristic->setValue(payload.c_str());
    pCharacteristic->notify();
  }

  delay(20);
}
