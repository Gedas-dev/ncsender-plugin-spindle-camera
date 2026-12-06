/*
 * Firmware update over Wi-Fi. See cam_update.h.
 *
 * Nothing here touches the running firmware: the new file goes to the other
 * slot and is only started after its checksum has been verified.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdatomic.h>
#include "sdkconfig.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "esp_log.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "esp_ota_ops.h"
#include "esp_partition.h"
#include "esp_app_desc.h"
#include "hal/efuse_hal.h"
#include "cam_wifi.h"
#include "cam_update.h"
#include "cam_update_check.h"
#include "cam_power.h"

static const char *TAG = "cam_update";

#define UPDATE_HEADER       "X-CncCam-Update"
#define CHUNK_BYTES         4096
#define RECV_TIMEOUTS_MAX   6           /* x the server's receive timeout (5 s) without a byte */
#define RESTART_AFTER_MS    1500        /* time for the answer to reach the browser */
#define CONFIRM_WAIT_S      120         /* new firmware must be on the network within this time */

#if CONFIG_IDF_TARGET_ESP32S3
#define BUILD_NAME "s3"
#elif CONFIG_ESP32P4_SELECTS_REV_LESS_V3
#define BUILD_NAME "rev1"
#else
#define BUILD_NAME "rev3"
#endif

static atomic_bool s_busy;
static volatile bool s_unconfirmed;     /* first start of firmware that came over Wi-Fi, not kept yet */
static volatile bool s_restarting;

static unsigned chip_revision(void)
{
    return efuse_hal_chip_revision();   /* major * 100 + minor */
}

/* Answers a browser on this network may read; a page from elsewhere gets no permission. */
static bool set_cors(httpd_req_t *req, char *origin, size_t origin_len)
{
    origin[0] = '\0';
    if (httpd_req_get_hdr_value_str(req, "Origin", origin, origin_len) != ESP_OK) {
        origin[0] = '\0';
        if (httpd_req_get_hdr_value_len(req, "Origin") > 0) {
            return false;               /* an Origin too long to judge */
        }
        return true;
    }
    if (!cam_update_origin_is_local(origin)) {
        return false;
    }
    httpd_resp_set_hdr(req, "Access-Control-Allow-Origin", origin);
    httpd_resp_set_hdr(req, "Vary", "Origin");
    return true;
}

static esp_err_t send_json(httpd_req_t *req, const char *status, const char *json)
{
    httpd_resp_set_status(req, status);
    httpd_resp_set_type(req, "application/json");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    return httpd_resp_sendstr(req, json);
}

/* {"ok":false,"error":"..."}; the text has no quotes or backslashes in it. */
static esp_err_t send_error(httpd_req_t *req, const char *status, const char *text)
{
    char out[320];
    snprintf(out, sizeof(out), "{\"ok\":false,\"error\":\"%s\"}", text);
    return send_json(req, status, out);
}

static esp_err_t firmware_handler(httpd_req_t *req)
{
    char out[512];
    const esp_partition_t *run = esp_ota_get_running_partition();
    const esp_partition_t *next = esp_ota_get_next_update_partition(NULL);

    snprintf(out, sizeof(out),
             "{\"ok\":true,\"firmware\":\"%s\",\"project\":\"%s\",\"build\":\"%s\",\"chip\":\"%s\",\"chipRevision\":%u,\"chipSleeps\":%s,"
             "\"update\":{\"possible\":%s,\"max\":%u,\"running\":\"%s\",\"next\":\"%s\",\"unconfirmed\":%s,\"busy\":%s}}",
             CAM_FW_VERSION, esp_app_get_description()->project_name, BUILD_NAME, CAM_CHIP_NAME, chip_revision(), cam_power_chip_sleeps() ? "true" : "false",
             next ? "true" : "false", next ? (unsigned)next->size : 0u,
             run ? run->label : "", next ? next->label : "",
             s_unconfirmed ? "true" : "false", (atomic_load(&s_busy) || s_restarting) ? "true" : "false");
    httpd_resp_set_hdr(req, "Access-Control-Allow-Origin", "*");
    return send_json(req, "200 OK", out);
}

/* The browser asks first whether a page of another origin may send the update. */
static esp_err_t update_options_handler(httpd_req_t *req)
{
    char origin[96];

    if (!set_cors(req, origin, sizeof(origin))) {
        return send_error(req, "403 Forbidden", "Updates are only taken from a page on this network.");
    }
    httpd_resp_set_hdr(req, "Access-Control-Allow-Methods", "POST, OPTIONS");
    httpd_resp_set_hdr(req, "Access-Control-Allow-Headers", "Content-Type, " UPDATE_HEADER);
    httpd_resp_set_hdr(req, "Access-Control-Allow-Private-Network", "true");
    httpd_resp_set_hdr(req, "Access-Control-Max-Age", "600");
    httpd_resp_set_status(req, "204 No Content");
    return httpd_resp_send(req, NULL, 0);
}

/* Reads up to want bytes. Returns the number read, or -1 when the sender has gone. */
static int receive(httpd_req_t *req, char *buf, size_t want)
{
    size_t got = 0;
    int timeouts = 0;

    while (got < want) {
        int n = httpd_req_recv(req, buf + got, want - got);
        if (n == HTTPD_SOCK_ERR_TIMEOUT) {
            if (++timeouts >= RECV_TIMEOUTS_MAX) {
                return -1;
            }
            continue;
        }
        if (n <= 0) {
            return -1;
        }
        timeouts = 0;
        got += (size_t)n;
    }
    return (int)got;
}

/* Takes and throws away the rest of the upload, so the browser gets the answer instead of a broken connection. */
static void discard(httpd_req_t *req, char *buf, size_t left)
{
    while (left > 0) {
        size_t want = left < CHUNK_BYTES ? left : CHUNK_BYTES;
        if (receive(req, buf, want) < 0) {
            return;
        }
        left -= want;
    }
}

static void restart_now(void *arg)
{
    (void)arg;
    esp_restart();
}

static esp_err_t update_post_handler(httpd_req_t *req)
{
    char origin[96], flag[8] = "", out[256];
    cam_update_head_t head;
    const esp_partition_t *part;
    esp_ota_handle_t ota = 0;
    bool ota_open = false;
    size_t total = req->content_len, done = 0, first;
    const char *problem = NULL, *status = "400 Bad Request";
    char *buf;
    esp_err_t err;

    if (!set_cors(req, origin, sizeof(origin))) {
        return send_error(req, "403 Forbidden", "Updates are only taken from a page on this network.");
    }
    /* A header a plain web form cannot send: together with the check above it
     * keeps other web sites from pushing firmware to the camera. */
    if (httpd_req_get_hdr_value_str(req, UPDATE_HEADER, flag, sizeof(flag)) != ESP_OK || strcmp(flag, "1") != 0) {
        return send_error(req, "403 Forbidden", "The request is not marked as a firmware update.");
    }
    if (s_restarting || atomic_exchange(&s_busy, true)) {
        return send_error(req, "409 Conflict", "An update is already running.");
    }

    part = esp_ota_get_next_update_partition(NULL);
    buf = malloc(CHUNK_BYTES);
    if (part == NULL) {
        problem = "This camera has one firmware slot only. Flash it once by USB with the camera flasher; after that it updates over Wi-Fi.";
        status = "409 Conflict";
    } else if (buf == NULL) {
        problem = "The camera is out of memory. Restart it and try again.";
        status = "500 Internal Server Error";
    } else if (total == 0) {
        problem = "The file is empty.";
    } else if (total > part->size) {
        problem = "The file is larger than the space for firmware on the camera.";
    }
    if (problem) {
        free(buf);
        atomic_store(&s_busy, false);
        return send_error(req, status, problem);
    }

    /* The head of the file says what it is, before anything is written. */
    first = total < CHUNK_BYTES ? total : CHUNK_BYTES;
    if (receive(req, buf, first) < 0) {
        free(buf);
        atomic_store(&s_busy, false);
        return ESP_FAIL;                /* the sender has gone: nothing to answer */
    }
    problem = cam_update_check_head((const uint8_t *)buf, first, total, part->size,
                                    esp_app_get_description()->project_name, chip_revision(), &head);
    if (problem) {
        ESP_LOGW(TAG, "Update refused: %s", problem);
        discard(req, buf, total - first);
        free(buf);
        atomic_store(&s_busy, false);
        return send_error(req, status, problem);
    }

    ESP_LOGI(TAG, "Update: firmware %s, %u bytes, into slot %s", head.version, (unsigned)total, part->label);
    err = esp_ota_begin(part, OTA_WITH_SEQUENTIAL_WRITES, &ota);
    if (err == ESP_OK) {
        ota_open = true;
        err = esp_ota_write(ota, buf, first);
        done = first;
    }
    while (err == ESP_OK && done < total) {
        size_t want = total - done < CHUNK_BYTES ? total - done : CHUNK_BYTES;
        if (receive(req, buf, want) < 0) {
            ESP_LOGW(TAG, "Update stopped: the upload ended after %u of %u bytes", (unsigned)done, (unsigned)total);
            esp_ota_abort(ota);
            free(buf);
            atomic_store(&s_busy, false);
            return ESP_FAIL;            /* the running firmware is untouched */
        }
        err = esp_ota_write(ota, buf, want);
        done += want;
    }
    free(buf);

    if (err == ESP_OK) {
        ota_open = false;
        err = esp_ota_end(ota);         /* verifies the checksum of what was written */
        if (err == ESP_OK) {
            err = esp_ota_set_boot_partition(part);
        }
    }
    if (err != ESP_OK) {
        if (ota_open) {
            esp_ota_abort(ota);
        }
        ESP_LOGE(TAG, "Update failed: %s", esp_err_to_name(err));
        atomic_store(&s_busy, false);
        if (err == ESP_ERR_OTA_VALIDATE_FAILED || err == ESP_ERR_INVALID_SIZE) {
            return send_error(req, "400 Bad Request", "The file arrived damaged or is not complete. The camera keeps its firmware. Try again.");
        }
        snprintf(out, sizeof(out), "The camera could not store the firmware (%s). It keeps the firmware it has.", esp_err_to_name(err));
        return send_error(req, "500 Internal Server Error", out);
    }

    ESP_LOGI(TAG, "Update stored and verified. Restarting into firmware %s.", head.version);
    s_restarting = true;
    snprintf(out, sizeof(out), "{\"ok\":true,\"bytes\":%u,\"version\":\"%s\",\"slot\":\"%s\",\"restartInMs\":%d}",
             (unsigned)total, head.version, part->label, RESTART_AFTER_MS);
    send_json(req, "200 OK", out);

    {
        esp_timer_handle_t timer = NULL;
        const esp_timer_create_args_t args = { .callback = restart_now, .name = "cam_fw_restart" };
        if (esp_timer_create(&args, &timer) != ESP_OK || esp_timer_start_once(timer, RESTART_AFTER_MS * 1000ULL) != ESP_OK) {
            esp_restart();
        }
    }
    return ESP_OK;
}

/* The page at /update: pick app.bin, send it, watch it go. */
static const char UPDATE_PAGE[] =
    "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
    "<title>CNC camera firmware</title><style>"
    "body{font:16px/1.5 system-ui,sans-serif;margin:0;background:#12181e;color:#e6ecf2}"
    "main{max-width:34rem;margin:0 auto;padding:1.5rem}h1{font-size:1.3rem}"
    "button,input{font:inherit}button{padding:.6rem 1.1rem;border:0;border-radius:.5rem;background:#2f81f7;color:#fff;cursor:pointer}"
    "button:disabled{opacity:.5;cursor:default}progress{width:100%;height:1rem}p{margin:.8rem 0}"
    "#msg{min-height:3rem}.bad{color:#ff8a8a}.good{color:#7ee787}small{color:#9fb0c0}a{color:#79b8ff}"
    "</style></head><body><main><h1>CNC camera firmware</h1>"
    "<p id=\"now\">Asking the camera &hellip;</p>"
    "<p>Pick the firmware file <b>app.bin</b> for this camera's chip revision and send it. The camera checks the file, restarts, and goes back to the firmware it had if the new one does not start.</p>"
    "<p><input id=\"file\" type=\"file\" accept=\".bin\"></p>"
    "<p><button id=\"go\" disabled>Send to the camera</button></p>"
    "<progress id=\"bar\" value=\"0\" max=\"1\" hidden></progress>"
    "<p id=\"msg\" role=\"status\"></p>"
    "<p><small>Do not switch the camera off while this runs. <a href=\"/\">Back to the camera</a></small></p>"
    "</main><script>"
    "var $=function(i){return document.getElementById(i)},busy=false;"
    "function say(t,c){$('msg').textContent=t;$('msg').className=c||''}"
    "function info(){return fetch('/api/firmware',{cache:'no-store'}).then(function(r){return r.json()})}"
    "function show(){info().then(function(f){$('now').textContent='This camera runs firmware '+f.firmware+' ('+(f.build==='rev1'?'for chip revisions older than v3.0':'for chip revision v3.0 or newer')+').'"
    "+(f.update&&f.update.possible?'':' It has one firmware slot only: flash it once by USB first.')}).catch(function(){$('now').textContent='The camera did not answer.'})}"
    "$('file').onchange=function(){$('go').disabled=busy||!this.files.length};"
    "$('go').onclick=function(){var f=$('file').files[0];if(!f||busy)return;busy=true;$('go').disabled=true;$('bar').hidden=false;$('bar').value=0;say('Sending '+f.name+' ...');"
    "var x=new XMLHttpRequest();x.open('POST','/api/update');x.setRequestHeader('X-CncCam-Update','1');x.setRequestHeader('Content-Type','application/octet-stream');"
    "x.upload.onprogress=function(e){if(e.lengthComputable)$('bar').value=e.loaded/e.total};"
    "x.onerror=function(){busy=false;$('go').disabled=false;say('The connection to the camera was lost. The camera keeps its firmware. Try again.','bad')};"
    "x.onload=function(){var r=null;try{r=JSON.parse(x.responseText)}catch(e){}"
    "if(x.status!==200||!r||!r.ok){busy=false;$('go').disabled=false;say(r&&r.error?r.error:'The camera refused the file.','bad');return}"
    "say('Stored and checked. The camera restarts now ...');var n=0;"
    "var t=setInterval(function(){n++;info().then(function(f){if(n<3)return;clearInterval(t);busy=false;show();"
    "say('Done. The camera runs firmware '+f.firmware+'.','good')}).catch(function(){if(n>40){clearInterval(t);busy=false;say('The camera has not come back yet. Give it a minute, then reload this page.','bad')}})},2000)};"
    "x.send(f)};show();"
    "</script></body></html>";

static esp_err_t update_page_handler(httpd_req_t *req)
{
    httpd_resp_set_type(req, "text/html; charset=utf-8");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    return httpd_resp_send(req, UPDATE_PAGE, HTTPD_RESP_USE_STRLEN);
}

esp_err_t cam_update_register(httpd_handle_t server)
{
    const httpd_uri_t uris[] = {
        { .uri = "/api/firmware", .method = HTTP_GET,     .handler = firmware_handler },
        { .uri = "/api/update",   .method = HTTP_POST,    .handler = update_post_handler },
        { .uri = "/api/update",   .method = HTTP_OPTIONS, .handler = update_options_handler },
        { .uri = "/update",       .method = HTTP_GET,     .handler = update_page_handler },
    };

    for (size_t i = 0; i < sizeof(uris) / sizeof(uris[0]); i++) {
        esp_err_t err = httpd_register_uri_handler(server, &uris[i]);
        if (err != ESP_OK) {
            return err;
        }
    }
    return ESP_OK;
}

/* First start of firmware that came over Wi-Fi: keep it once the camera is on the network. */
static void confirm_task(void *arg)
{
    (void)arg;
    for (int s = 0; s < CONFIRM_WAIT_S; s++) {
        if (cam_wifi_has_ip() || cam_wifi_is_ap_mode()) {
            if (esp_ota_mark_app_valid_cancel_rollback() == ESP_OK) {
                s_unconfirmed = false;
                ESP_LOGI(TAG, "The new firmware is on the network and is kept.");
            }
            vTaskDelete(NULL);
            return;
        }
        vTaskDelay(pdMS_TO_TICKS(1000));
    }
    ESP_LOGE(TAG, "The new firmware did not get on the network in %d s. Going back to the previous firmware.", CONFIRM_WAIT_S);
    esp_ota_mark_app_invalid_rollback_and_reboot();
    vTaskDelete(NULL);
}

void cam_update_boot_check(void)
{
    esp_ota_img_states_t state;
    const esp_partition_t *run = esp_ota_get_running_partition();

    ESP_LOGI(TAG, "Firmware %s (%s), slot %s", CAM_FW_VERSION, BUILD_NAME, run ? run->label : "?");
    if (run == NULL || esp_ota_get_state_partition(run, &state) != ESP_OK || state != ESP_OTA_IMG_PENDING_VERIFY) {
        return;
    }
    s_unconfirmed = true;
    if (xTaskCreate(confirm_task, "cam_fw_ok", 4096, NULL, 5, NULL) != pdPASS) {
        /* Cannot watch it: keep it, the web server is already running. */
        esp_ota_mark_app_valid_cancel_rollback();
        s_unconfirmed = false;
    }
}
