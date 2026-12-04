/*
 * Power saving: the camera rests when nobody looks.
 *
 * The picture pipeline (sensor, MIPI CSI, ISP) is switched off when no stream
 * viewer and no snapshot has needed it for CAM_REST_AFTER_S seconds, and
 * switched on again by the next viewer or snapshot. While it rests, Wi-Fi uses
 * modem power saving; while pictures are sent it runs at full speed.
 */
#pragma once

#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Seconds without a viewer or a snapshot before the camera rests. */
#define CAM_REST_AFTER_S    20

/* Called by the video code when the picture pipeline goes on or off. */
void cam_power_note(bool camera_on);

/* True while the picture pipeline is switched off. */
bool cam_power_resting(void);

#ifdef __cplusplus
}
#endif
