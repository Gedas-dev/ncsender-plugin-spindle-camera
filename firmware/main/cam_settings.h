/*
 * Settings written by the flasher.
 *
 * The web flasher (docs/flasher) and the script flasher (flasher/) both write
 * one small block into the "camcfg" partition, next to the firmware:
 *
 *   "CCCFG1\0\0"   8 bytes
 *   id             4 bytes, a random number, new for every flash
 *   3 texts        Wi-Fi name, password, fixed address: 1 length byte + the text
 *   checksum       4 bytes, CRC-32 of everything before it
 *
 * Unused space in the block is 0xFF. This is the same scheme as the Vacuum
 * Gauge flasher (ncsender-plugin-vacuum-gauge), without its pin bytes.
 *
 * This file has no ESP-IDF dependencies so the parser can be tested on a PC.
 */
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define CAM_SETTINGS_PARTITION_LABEL "camcfg"
#define CAM_SETTINGS_BLOCK_SIZE      4096

#define CAM_SETTINGS_SSID_MAX        32
#define CAM_SETTINGS_PASS_MAX        64
#define CAM_SETTINGS_IP_MAX          15

typedef struct {
    uint32_t id;
    char ssid[CAM_SETTINGS_SSID_MAX + 1];
    char pass[CAM_SETTINGS_PASS_MAX + 1];
    char ip[CAM_SETTINGS_IP_MAX + 1];   /* "" = let the router choose */
} cam_settings_t;

/** Standard CRC-32 (the same one the flasher page computes). */
uint32_t cam_settings_crc32(const uint8_t *data, size_t len);

/**
 * Reads a settings block. Returns false when there is none or it is damaged;
 * *out is then left with empty texts.
 */
bool cam_settings_parse(const uint8_t *buf, size_t size, cam_settings_t *out);

#ifdef __cplusplus
}
#endif
