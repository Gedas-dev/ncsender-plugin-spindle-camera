/*
 * Firmware update over Wi-Fi for the CNC spindle camera.
 *
 *   GET  /api/firmware   -> which firmware runs, for which chip revisions, and
 *                           whether an update over Wi-Fi is possible, as JSON
 *   POST /api/update     -> the body is a firmware file (app.bin). It is written
 *                           to the second firmware slot, checked, and the
 *                           camera restarts into it. Needs the request header
 *                           "X-CncCam-Update: 1".
 *   GET  /update         -> a small page to pick a file and send it
 *
 * The flash holds two firmware slots. An update is written to the one that is
 * not running, so a failed or interrupted update leaves the running firmware
 * as it is. New firmware has to get on the network once before it is kept: if
 * it does not, or it crashes first, the camera goes back to the firmware it
 * had (see cam_update_boot_check).
 *
 * A camera flashed by USB before firmware 0.3 has one slot only; it is flashed
 * once more by USB to get the two slots.
 */
#pragma once

#include "esp_err.h"
#include "esp_http_server.h"

/* The firmware version. Must be the same as PROJECT_VER in ../CMakeLists.txt. */
#define CAM_FW_VERSION "0.4"
/* The first firmware that takes updates over Wi-Fi. The plugin asks for at least this one. */
#define CAM_UPDATE_SINCE "0.3"

/* Adds the three addresses above to this server. Register before any catch-all handler. */
esp_err_t cam_update_register(httpd_handle_t server);

/*
 * Call once the camera and the web server run. If this is the first start of
 * firmware that came over Wi-Fi, it is kept as soon as the camera is on the
 * network; if that does not happen in time, the camera restarts into the
 * firmware it had before.
 */
void cam_update_boot_check(void);
