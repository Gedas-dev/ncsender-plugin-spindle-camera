/*
 * Picture settings for the CNC spindle camera: white balance (red and blue
 * gain), brightness and exposure level. They are set over HTTP, kept in flash
 * and put back after a restart.
 *
 *   GET /api/picture                         -> the settings now, as JSON
 *   GET /api/picture?red=1450&blue=1600      -> change some, then the same JSON
 *       &brightness=0&exposure=80&save=1        (save=1 also stores them in flash)
 *   GET /api/picture?reset=1                 -> back to the camera's own picture
 *
 * red, blue      gain x 1000, 300 to 3999. 1000 = no change.
 * brightness     -100 to 100. 0 = no change.
 * exposure       the level the sensor's automatic exposure aims for, 2 to 235. 80 is the sensor's own.
 */
#pragma once

#include "esp_err.h"
#include "esp_http_server.h"
#include "cam_update.h"

/* The first firmware with these settings. The plugin asks for at least this one. */
#define CAM_PICTURE_SINCE "0.2"
/* The "firmware" in the answer is the firmware that runs. */
#define CAM_PICTURE_FW_VERSION CAM_FW_VERSION

/* cam_fd: the open camera (sensor) video device. Loads the saved settings and applies them. */
esp_err_t cam_picture_start(int cam_fd);

/* Adds GET /api/picture to this server. Register before any catch-all handler. */
esp_err_t cam_picture_register(httpd_handle_t server);

/* Puts the picture settings back on the camera, after it rested. */
void cam_picture_reapply(void);
