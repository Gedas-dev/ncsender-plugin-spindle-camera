/*
 * Autofocus for an OV5640 camera module with a lens motor (AF module), on the
 * ESP32-S3 camera board. Other builds answer "supported": false.
 *
 *   GET /api/focus          -> {"ok":true,"supported":..,"state":"..","runs":n}
 *   GET /api/focus?run=1    -> starts one focus run (the lens moves, then holds)
 *
 * state: "none" (not this board), "starting", "focusing", "focused",
 *        "failed" (the run ended without a sharp picture), "error" (the sensor's
 *        focus program does not answer).
 *
 * The camera also focuses by itself each time it starts: at power-up and when
 * a viewer wakes it from resting.
 */
#pragma once

#include "esp_err.h"
#include "esp_http_server.h"

/* The first firmware with /api/focus. The plugin asks for at least this one. */
#define CAM_FOCUS_SINCE "0.5"

esp_err_t cam_focus_register(httpd_handle_t server);
/* Call each time the camera has started giving pictures. Returns at once. */
void cam_focus_camera_on(void);
/* Call before the camera is stopped to rest: the lens is let go, so its motor takes no current
 * while nobody watches. Waits at most a second. The next start focuses again. */
void cam_focus_camera_off(void);
