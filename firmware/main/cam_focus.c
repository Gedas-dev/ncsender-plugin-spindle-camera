/*
 * See cam_focus.h.
 *
 * The OV5640 has a small processor of its own for the lens motor. Its program
 * (main/ov5640_af/ov5640_autofocus.bin) is copied into the sensor at 0x8000,
 * then commands go through register 0x3022 and the state is read at 0x3029.
 * The sensor is reached on the camera's own I2C bus with a second handle, so
 * nothing here goes through the camera driver, and nothing here can stop the
 * picture: every failure ends in the state "error" and the camera goes on.
 */
#include <stdio.h>
#include <string.h>
#include "sdkconfig.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "freertos/semphr.h"
#include "esp_log.h"
#include "cam_focus.h"

typedef enum { FOCUS_NONE, FOCUS_STARTING, FOCUS_FOCUSING, FOCUS_FOCUSED, FOCUS_FAILED, FOCUS_ERROR } focus_state_t;

static volatile focus_state_t s_state = FOCUS_NONE;
static volatile unsigned s_runs;

#if CONFIG_IDF_TARGET_ESP32S3
#include "driver/i2c_master.h"

static const char *TAG = "cam_focus";

#define OV5640_ADDR         0x3C
#define REG_SYS_RESET00     0x3000
#define REG_CMD_MAIN        0x3022
#define REG_CMD_ACK         0x3023
#define REG_CMD_PARA0       0x3024
#define REG_FW_STATUS       0x3029
#define REG_FW_BASE         0x8000
#define CMD_FOCUS_ONCE      0x03
#define CMD_RELEASE         0x08
#define STAT_IDLE           0x70
#define STAT_FOCUSED        0x10
#define I2C_WAIT_MS         100
#define CHUNK               254
#define LOAD_WAIT_MS        1500    /* the focus program must report idle within this */
#define RUN_WAIT_MS         6000    /* one focus run */
#define SETTLE_MS           700     /* after the camera starts: let the exposure settle first */

#define NOTE_CAMERA_ON      1u
#define NOTE_RUN            2u

extern const uint8_t af_bin_start[] asm("_binary_ov5640_autofocus_bin_start");
extern const uint8_t af_bin_end[] asm("_binary_ov5640_autofocus_bin_end");

#define OFF_WAIT_MS         1000    /* the longest the camera's stop waits for the lens */

static i2c_master_dev_handle_t s_dev;
static TaskHandle_t s_task;
static SemaphoreHandle_t s_busy;    /* held while the sensor's focus registers are in use */
static bool s_loaded;               /* the sensor has the focus program and it runs */

static bool wr(uint16_t reg, uint8_t value)
{
    uint8_t out[3] = { (uint8_t)(reg >> 8), (uint8_t)reg, value };
    return i2c_master_transmit(s_dev, out, sizeof(out), I2C_WAIT_MS) == ESP_OK;
}

static bool rd(uint16_t reg, uint8_t *value)
{
    uint8_t out[2] = { (uint8_t)(reg >> 8), (uint8_t)reg };
    return i2c_master_transmit_receive(s_dev, out, sizeof(out), value, 1, I2C_WAIT_MS) == ESP_OK;
}

static bool wait_reg(uint16_t reg, uint8_t want, int ms)
{
    uint8_t v = 0xff;
    for (int t = 0; t < ms; t += 10) {
        if (rd(reg, &v) && v == want) {
            return true;
        }
        vTaskDelay(pdMS_TO_TICKS(10));
    }
    return false;
}

/* Copies the focus program into the sensor and starts it. */
static bool load_program(void)
{
    static uint8_t out[2 + CHUNK];
    size_t size = (size_t)(af_bin_end - af_bin_start);

    if (!wr(REG_SYS_RESET00, 0x20)) {       /* hold the sensor's processor in reset */
        return false;
    }
    vTaskDelay(pdMS_TO_TICKS(10));
    for (size_t at = 0; at < size; at += CHUNK) {
        size_t n = size - at < CHUNK ? size - at : CHUNK;
        uint16_t reg = (uint16_t)(REG_FW_BASE + at);
        out[0] = (uint8_t)(reg >> 8);
        out[1] = (uint8_t)reg;
        memcpy(out + 2, af_bin_start + at, n);
        if (i2c_master_transmit(s_dev, out, 2 + n, 500) != ESP_OK) {
            return false;
        }
    }
    for (uint16_t reg = REG_CMD_MAIN; reg < REG_FW_STATUS; reg++) {
        if (!wr(reg, 0x00)) {
            return false;
        }
    }
    if (!wr(REG_FW_STATUS, 0x7f) || !wr(REG_SYS_RESET00, 0x00)) {
        return false;
    }
    return wait_reg(REG_FW_STATUS, STAT_IDLE, LOAD_WAIT_MS);
}

static bool command(uint8_t cmd, int ms)
{
    return wr(REG_CMD_ACK, 0x01) && wr(REG_CMD_MAIN, cmd) && wait_reg(REG_CMD_ACK, 0x00, ms);
}

/* One focus run. The lens holds its place afterwards. */
static focus_state_t focus_once(void)
{
    uint8_t zone = 0, any = 0;

    if (!command(CMD_RELEASE, 1000) || !command(CMD_FOCUS_ONCE, RUN_WAIT_MS)) {
        return FOCUS_ERROR;
    }
    /* Each of the five zones says whether it came out sharp. */
    for (int i = 0; i < 5; i++) {
        if (rd((uint16_t)(REG_CMD_PARA0 + i), &zone)) {
            any |= zone;
        }
    }
    if (wait_reg(REG_FW_STATUS, STAT_FOCUSED, 300) || any) {
        return FOCUS_FOCUSED;
    }
    return FOCUS_FAILED;
}

static void focus_task(void *arg)
{
    uint32_t note;

    (void)arg;
    for (;;) {
        xTaskNotifyWait(0, UINT32_MAX, &note, portMAX_DELAY);
        s_state = s_loaded && !(note & NOTE_CAMERA_ON) ? FOCUS_FOCUSING : FOCUS_STARTING;
        if (note & NOTE_CAMERA_ON) {
            /* The sensor was stopped or reset: its focus program is put in again. */
            vTaskDelay(pdMS_TO_TICKS(SETTLE_MS));
        }
        xSemaphoreTake(s_busy, portMAX_DELAY);
        if (note & NOTE_CAMERA_ON) {
            s_loaded = load_program();
        }
        if (!s_loaded) {
            s_loaded = load_program();
        }
        if (!s_loaded) {
            xSemaphoreGive(s_busy);
            ESP_LOGW(TAG, "the sensor's focus program does not start");
            s_state = FOCUS_ERROR;
            continue;
        }
        s_state = FOCUS_FOCUSING;
        focus_state_t got = focus_once();
        if (got == FOCUS_ERROR) {
            /* Once more from the start, in case the sensor lost the program. */
            s_loaded = load_program();
            got = s_loaded ? focus_once() : FOCUS_ERROR;
        }
        xSemaphoreGive(s_busy);
        s_runs++;
        s_state = got;
        ESP_LOGI(TAG, "focus run %u: %s", s_runs, got == FOCUS_FOCUSED ? "sharp" : (got == FOCUS_FAILED ? "not sharp" : "no answer"));
    }
}

static bool focus_setup(void)
{
    i2c_master_bus_handle_t bus = NULL;
    i2c_device_config_t dev = {
        .dev_addr_length = I2C_ADDR_BIT_LEN_7,
        .device_address = OV5640_ADDR,
        .scl_speed_hz = CONFIG_EXAMPLE_DVP_SCCB_FREQ,
    };

    if (s_task) {
        return true;
    }
    if (i2c_master_get_bus_handle(CONFIG_EXAMPLE_DVP_SCCB_PORT, &bus) != ESP_OK || bus == NULL ||
        i2c_master_bus_add_device(bus, &dev, &s_dev) != ESP_OK) {
        ESP_LOGW(TAG, "no I2C bus to the sensor: no autofocus");
        return false;
    }
    s_busy = xSemaphoreCreateMutex();
    if (!s_busy || xTaskCreate(focus_task, "cam_focus", 4096, NULL, 4, &s_task) != pdPASS) {
        s_task = NULL;
        return false;
    }
    return true;
}

static bool focus_ask(uint32_t note)
{
    if (!focus_setup()) {
        s_state = FOCUS_ERROR;
        return false;
    }
    if (s_state == FOCUS_NONE) {
        s_state = FOCUS_STARTING;
    }
    xTaskNotify(s_task, note, eSetBits);
    return true;
}

void cam_focus_camera_on(void)
{
    focus_ask(NOTE_CAMERA_ON);
}

void cam_focus_camera_off(void)
{
    if (!s_task || !s_loaded) {
        return;
    }
    /* A focus run still going is left alone: the camera's stop does not wait for it. */
    if (xSemaphoreTake(s_busy, pdMS_TO_TICKS(OFF_WAIT_MS)) != pdTRUE) {
        return;
    }
    if (command(CMD_RELEASE, OFF_WAIT_MS)) {
        s_state = FOCUS_NONE;       /* the lens is at rest; the next start focuses again */
    }
    xSemaphoreGive(s_busy);
}

#define FOCUS_SUPPORTED true
static bool focus_run(void)
{
    return focus_ask(NOTE_RUN);
}
#else
void cam_focus_camera_on(void)
{
}

void cam_focus_camera_off(void)
{
}

#define FOCUS_SUPPORTED false
static bool focus_run(void)
{
    return false;
}
#endif

static const char *state_name(focus_state_t s)
{
    switch (s) {
    case FOCUS_STARTING: return "starting";
    case FOCUS_FOCUSING: return "focusing";
    case FOCUS_FOCUSED:  return "focused";
    case FOCUS_FAILED:   return "failed";
    case FOCUS_ERROR:    return "error";
    default:             return "none";
    }
}

static esp_err_t focus_handler(httpd_req_t *req)
{
    char query[32] = "", text[8] = "", out[160];
    bool asked = false, started = false;

    if (httpd_req_get_url_query_len(req) > 0 && httpd_req_get_url_query_str(req, query, sizeof(query)) == ESP_OK &&
        httpd_query_key_value(query, "run", text, sizeof(text)) == ESP_OK && strcmp(text, "1") == 0) {
        asked = true;
        started = focus_run();
    }
    snprintf(out, sizeof(out), "{\"ok\":true,\"supported\":%s,\"state\":\"%s\",\"runs\":%u,\"started\":%s}",
             FOCUS_SUPPORTED ? "true" : "false", state_name(s_state), s_runs, asked ? (started ? "true" : "false") : "null");
    httpd_resp_set_type(req, "application/json");
    httpd_resp_set_hdr(req, "Access-Control-Allow-Origin", "*");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    return httpd_resp_sendstr(req, out);
}

esp_err_t cam_focus_register(httpd_handle_t server)
{
    httpd_uri_t uri = {
        .uri = "/api/focus",
        .method = HTTP_GET,
        .handler = focus_handler,
        .user_ctx = NULL
    };

    return httpd_register_uri_handler(server, &uri);
}
