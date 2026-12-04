/*
 * CNC camera Wi-Fi bring-up.
 *
 * Wi-Fi name, password and the optional fixed address are NOT compiled into
 * the firmware. They are read at boot from the settings block that the
 * flasher writes into the "camcfg" partition (see cam_settings.h).
 *
 * If no Wi-Fi name is stored, the board starts its own access point so the
 * camera can still be viewed directly (see CAM_WIFI_AP_* below).
 */
#pragma once

#include <stdbool.h>
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

/* Fallback access point, used only when no Wi-Fi name has been stored. */
#define CAM_WIFI_AP_SSID        "CNC-CAM-SETUP"
#define CAM_WIFI_AP_PASS        "cnccam1234"
#define CAM_WIFI_AP_CHANNEL     6

/**
 * Start Wi-Fi. Returns once the station has an IP address, the fallback
 * access point is up, or the first-connect timeout has passed (the station
 * keeps retrying in the background in that case).
 *
 * esp_netif_init() and esp_event_loop_create_default() must already have run.
 */
esp_err_t cam_wifi_start(const char *hostname);

/** true when running as the fallback access point instead of joining Wi-Fi. */
bool cam_wifi_is_ap_mode(void);

/** true while the camera is joined to the Wi-Fi network and has an address. */
bool cam_wifi_has_ip(void);

/* Modem power saving on (the camera rests) or off (pictures are being sent). Station mode only. */
void cam_wifi_set_saving(bool on);

#ifdef __cplusplus
}
#endif
