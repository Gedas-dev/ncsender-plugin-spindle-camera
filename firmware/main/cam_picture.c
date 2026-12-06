/*
 * Picture settings for the CNC spindle camera. See cam_picture.h.
 *
 * Why this exists: the OV5647 tuning file that comes with the camera driver has
 * no automatic white balance, so the picture keeps the raw colour of the sensor
 * under the light in the room (yellow-green under warm lamps). The ESP32-P4
 * image processor has red and blue gains for this; they are set here by hand,
 * or by ncSender's Spindle Camera plugin from a sheet of white paper.
 *
 * Nothing in this file can stop the camera: a setting that the hardware refuses
 * is reported in the answer and the picture goes on as it was.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <fcntl.h>
#include <unistd.h>
#include <sys/ioctl.h>
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "esp_log.h"
#include "nvs.h"
#include "linux/videodev2.h"
#include "esp_video_device.h"
#include "esp_video_isp_ioctl.h"
#include "cam_picture.h"
#include "cam_power.h"

static const char *TAG = "cam_picture";

#define GAIN_MIN        300
#define GAIN_MAX        3999
#define GAIN_NEUTRAL    1000
#define BRIGHT_MIN      (-100)
#define BRIGHT_MAX      100
#define EXPOSURE_MIN    2
#define EXPOSURE_MAX    235
#define EXPOSURE_SENSOR 80      /* OV5647_AE_TARGET_DEFAULT (0x50) */

#define NVS_NAMESPACE   "campic"
#define NVS_KEY         "v1"

typedef struct {
    int32_t red;
    int32_t blue;
    int32_t brightness;
    int32_t exposure;
} cam_picture_t;

static cam_picture_t s_pic = { GAIN_NEUTRAL, GAIN_NEUTRAL, 0, EXPOSURE_SENSOR };
static int s_cam_fd = -1;
static int s_isp_fd = -1;
static SemaphoreHandle_t s_lock;
/* Which settings the hardware took the last time they were applied. */
static bool s_ok_wb = false, s_ok_brightness = false, s_ok_exposure = false;
static bool s_touched_wb = false, s_touched_brightness = false, s_touched_exposure = false;

static int32_t clamp(int32_t v, int32_t lo, int32_t hi)
{
    return v < lo ? lo : (v > hi ? hi : v);
}

static bool set_ctrl(int fd, uint32_t ctrl_class, uint32_t id, int32_t value)
{
    struct v4l2_ext_controls controls = {0};
    struct v4l2_ext_control control[1] = {0};

    if (fd < 0) {
        return false;
    }
    controls.ctrl_class = ctrl_class;
    controls.count      = 1;
    controls.controls   = control;
    control[0].id       = id;
    control[0].value    = value;
    return ioctl(fd, VIDIOC_S_EXT_CTRLS, &controls) == 0;
}

/* Called with s_lock held. Only what was changed from the camera's own picture is sent. */
static void apply(void)
{
    if (s_touched_wb) {
        bool r = set_ctrl(s_isp_fd, V4L2_CTRL_CLASS_USER, V4L2_CID_RED_BALANCE, s_pic.red);
        bool b = set_ctrl(s_isp_fd, V4L2_CTRL_CLASS_USER, V4L2_CID_BLUE_BALANCE, s_pic.blue);
        s_ok_wb = r && b;
        if (!s_ok_wb) {
            ESP_LOGW(TAG, "the image processor did not take the white balance");
        }
    }
    if (s_touched_brightness) {
        /* The image processor's brightness runs from -128 to 127. */
        s_ok_brightness = set_ctrl(s_isp_fd, V4L2_CTRL_CLASS_USER, V4L2_CID_BRIGHTNESS, s_pic.brightness * 127 / 100);
        if (!s_ok_brightness) {
            ESP_LOGW(TAG, "the image processor did not take the brightness");
        }
    }
    if (s_touched_exposure) {
        s_ok_exposure = set_ctrl(s_cam_fd, V4L2_CID_CAMERA_CLASS, V4L2_CID_EXPOSURE, s_pic.exposure);
        if (!s_ok_exposure) {
            ESP_LOGW(TAG, "the sensor did not take the exposure level");
        }
    }
}

/* After the camera rested, the image processor starts fresh: put the picture settings back. */
void cam_picture_reapply(void)
{
    if (!s_lock) {
        return;
    }
    xSemaphoreTake(s_lock, portMAX_DELAY);
    apply();
    xSemaphoreGive(s_lock);
}

static void touch_from_values(void)
{
    s_touched_wb = s_pic.red != GAIN_NEUTRAL || s_pic.blue != GAIN_NEUTRAL;
    s_touched_brightness = s_pic.brightness != 0;
    s_touched_exposure = s_pic.exposure != EXPOSURE_SENSOR;
}

static void load(void)
{
    nvs_handle_t nvs;
    cam_picture_t saved;
    size_t size = sizeof(saved);

    if (nvs_open(NVS_NAMESPACE, NVS_READONLY, &nvs) != ESP_OK) {
        return;
    }
    if (nvs_get_blob(nvs, NVS_KEY, &saved, &size) == ESP_OK && size == sizeof(saved)) {
        s_pic.red = clamp(saved.red, GAIN_MIN, GAIN_MAX);
        s_pic.blue = clamp(saved.blue, GAIN_MIN, GAIN_MAX);
        s_pic.brightness = clamp(saved.brightness, BRIGHT_MIN, BRIGHT_MAX);
        s_pic.exposure = clamp(saved.exposure, EXPOSURE_MIN, EXPOSURE_MAX);
    }
    nvs_close(nvs);
}

static bool save(void)
{
    nvs_handle_t nvs;
    bool ok;

    if (nvs_open(NVS_NAMESPACE, NVS_READWRITE, &nvs) != ESP_OK) {
        return false;
    }
    ok = nvs_set_blob(nvs, NVS_KEY, &s_pic, sizeof(s_pic)) == ESP_OK && nvs_commit(nvs) == ESP_OK;
    nvs_close(nvs);
    return ok;
}

esp_err_t cam_picture_start(int cam_fd)
{
    s_lock = xSemaphoreCreateMutex();
    if (!s_lock) {
        return ESP_ERR_NO_MEM;
    }
    s_cam_fd = cam_fd;
#ifdef ESP_VIDEO_ISP1_DEVICE_NAME
    s_isp_fd = open(ESP_VIDEO_ISP1_DEVICE_NAME, O_RDWR);
#else
    /* ESP32-S3: no image processor. The OV5640 does its own white balance. */
    s_isp_fd = -1;
#endif
    if (s_isp_fd < 0) {
        ESP_LOGW(TAG, "no image processor device: white balance and brightness cannot be set");
    }

    load();
    touch_from_values();
    xSemaphoreTake(s_lock, portMAX_DELAY);
    apply();
    xSemaphoreGive(s_lock);
    ESP_LOGI(TAG, "picture: red %d blue %d brightness %d exposure %d", (int)s_pic.red, (int)s_pic.blue, (int)s_pic.brightness, (int)s_pic.exposure);

    return ESP_OK;
}

/* Reads "key=number" from the query. Returns false when the key is absent or not a number. */
static bool query_int(const char *query, const char *key, int32_t *out)
{
    char text[16];
    char *end;
    long v;

    if (!query || httpd_query_key_value(query, key, text, sizeof(text)) != ESP_OK || text[0] == '\0') {
        return false;
    }
    v = strtol(text, &end, 10);
    if (*end != '\0') {
        return false;
    }
    *out = (int32_t)v;
    return true;
}

static esp_err_t picture_handler(httpd_req_t *req)
{
    char query[128] = "";
    char out[420];
    int32_t v;
    bool changed = false, stored = false, want_save = false;

    if (!s_lock) {
        httpd_resp_send_err(req, HTTPD_500_INTERNAL_SERVER_ERROR, "picture settings are not ready");
        return ESP_OK;
    }
    if (httpd_req_get_url_query_len(req) > 0 && httpd_req_get_url_query_str(req, query, sizeof(query)) != ESP_OK) {
        query[0] = '\0';
    }

    xSemaphoreTake(s_lock, portMAX_DELAY);
    if (query_int(query, "reset", &v) && v == 1) {
        s_pic.red = GAIN_NEUTRAL;
        s_pic.blue = GAIN_NEUTRAL;
        s_pic.brightness = 0;
        s_pic.exposure = EXPOSURE_SENSOR;
        /* Put the hardware back too, where a setting was changed before. */
        apply();
        touch_from_values();
        changed = true;
        want_save = true;
    } else {
        if (query_int(query, "red", &v)) {
            s_pic.red = clamp(v, GAIN_MIN, GAIN_MAX);
            s_touched_wb = true;
            changed = true;
        }
        if (query_int(query, "blue", &v)) {
            s_pic.blue = clamp(v, GAIN_MIN, GAIN_MAX);
            s_touched_wb = true;
            changed = true;
        }
        if (query_int(query, "brightness", &v)) {
            s_pic.brightness = clamp(v, BRIGHT_MIN, BRIGHT_MAX);
            s_touched_brightness = true;
            changed = true;
        }
        if (query_int(query, "exposure", &v)) {
            s_pic.exposure = clamp(v, EXPOSURE_MIN, EXPOSURE_MAX);
            s_touched_exposure = true;
            changed = true;
        }
        if (changed) {
            apply();
        }
        want_save = query_int(query, "save", &v) && v == 1;
    }
    if (want_save) {
        stored = save();
    }
    snprintf(out, sizeof(out),
             "{\"ok\":true,\"firmware\":\"%s\",\"red\":%d,\"blue\":%d,\"brightness\":%d,\"exposure\":%d,"
             "\"applied\":{\"whiteBalance\":%s,\"brightness\":%s,\"exposure\":%s},"
             "\"saved\":%s,\"resting\":%s,"
             "\"limits\":{\"gain\":[%d,%d],\"brightness\":[%d,%d],\"exposure\":[%d,%d]},"
             "\"neutral\":{\"red\":%d,\"blue\":%d,\"brightness\":0,\"exposure\":%d}}",
             CAM_PICTURE_FW_VERSION, (int)s_pic.red, (int)s_pic.blue, (int)s_pic.brightness, (int)s_pic.exposure,
             (!s_touched_wb || s_ok_wb) ? "true" : "false",
             (!s_touched_brightness || s_ok_brightness) ? "true" : "false",
             (!s_touched_exposure || s_ok_exposure) ? "true" : "false",
             want_save ? (stored ? "true" : "false") : "null", cam_power_resting() ? "true" : "false",
             GAIN_MIN, GAIN_MAX, BRIGHT_MIN, BRIGHT_MAX, EXPOSURE_MIN, EXPOSURE_MAX,
             GAIN_NEUTRAL, GAIN_NEUTRAL, EXPOSURE_SENSOR);
    xSemaphoreGive(s_lock);

    httpd_resp_set_type(req, "application/json");
    httpd_resp_set_hdr(req, "Access-Control-Allow-Origin", "*");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    return httpd_resp_sendstr(req, out);
}

esp_err_t cam_picture_register(httpd_handle_t server)
{
    httpd_uri_t uri = {
        .uri = "/api/picture",
        .method = HTTP_GET,
        .handler = picture_handler,
        .user_ctx = NULL
    };

    return httpd_register_uri_handler(server, &uri);
}
