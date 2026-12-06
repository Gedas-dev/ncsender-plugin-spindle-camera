/*
 * Checks for the firmware update over Wi-Fi that need nothing from the chip, so
 * they are also compiled and tested on a PC (tests/firmware).
 */
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* The first bytes of a firmware file that are needed to judge it. */
#define CAM_UPDATE_HEAD_BYTES   288

/* Which chip this firmware is built for. On a PC (the tests) there is no
 * sdkconfig.h: the ESP32-P4 unless CONFIG_IDF_TARGET_ESP32S3 is given. */
#if defined(__has_include)
#if __has_include("sdkconfig.h")
#include "sdkconfig.h"
#endif
#endif
#if CONFIG_IDF_TARGET_ESP32S3
#define CAM_CHIP_ID     0x0009
#define CAM_CHIP_NAME   "ESP32-S3"
#else
#define CAM_CHIP_ID     0x0012
#define CAM_CHIP_NAME   "ESP32-P4"
#endif

/* What the head of a firmware file says about it. */
typedef struct {
    char     version[33];       /* the version written into the file by the build */
    char     project[33];       /* the project name written into the file */
    unsigned min_revision;      /* lowest chip revision it runs on, major * 100 + minor */
    unsigned max_revision;      /* highest chip revision it runs on */
} cam_update_head_t;

/**
 * true when a browser request with this Origin header may start an update:
 * no Origin at all (a script or curl), or a page served from this network
 * (localhost, a .local name, a name without a dot, a private address).
 * A page on the public internet is refused, so a web site the user happens to
 * have open cannot put firmware on the camera.
 */
bool cam_update_origin_is_local(const char *origin);

/**
 * Looks at the first bytes of an uploaded file. Returns NULL when it is a
 * firmware file of this project for this kind of chip and it fits, otherwise a
 * sentence for the user that says what is wrong. head is filled when the file
 * is at least recognisable as firmware.
 *
 * buf, len        the first bytes received (CAM_UPDATE_HEAD_BYTES or the whole file if smaller)
 * total           the size of the whole file
 * max             the space there is for it
 * project         this firmware's own project name
 * chip_revision   this chip's revision, major * 100 + minor
 */
const char *cam_update_check_head(const uint8_t *buf, size_t len, size_t total, size_t max,
                                  const char *project, unsigned chip_revision, cam_update_head_t *head);

#ifdef __cplusplus
}
#endif
