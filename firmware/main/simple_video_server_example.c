/*
 * SPDX-FileCopyrightText: 2024-2025 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: ESPRESSIF MIT
 */

#include <string.h>
#include <fcntl.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/param.h>
#include <sys/errno.h>
#include "sdkconfig.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "cJSON.h"
#include "esp_event.h"
#include "esp_err.h"
#include "esp_check.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "nvs_flash.h"
#include "esp_check.h"
#include "esp_http_server.h"
#include "cam_wifi.h"
#include "cam_power.h"
#include "esp_timer.h"
#include "cam_picture.h"
#include "cam_update.h"
#include "cam_board.h"
#include "cam_focus.h"
#include "mdns.h"
#include "lwip/inet.h"
#include "lwip/apps/netbiosns.h"
#include "example_video_common.h"
#include "esp_video_isp_pipeline.h"

#define EXAMPLE_CAMERA_VIDEO_BUFFER_NUMBER  CONFIG_EXAMPLE_CAMERA_VIDEO_BUFFER_NUMBER

#define EXAMPLE_JPEG_ENC_QUALITY            CONFIG_EXAMPLE_JPEG_COMPRESSION_QUALITY

#define EXAMPLE_MDNS_INSTANCE               CONFIG_EXAMPLE_MDNS_INSTANCE
#define EXAMPLE_MDNS_HOST_NAME              CONFIG_EXAMPLE_MDNS_HOST_NAME

#define EXAMPLE_PART_BOUNDARY               CONFIG_EXAMPLE_HTTP_PART_BOUNDARY

static const char *STREAM_CONTENT_TYPE = "multipart/x-mixed-replace;boundary=" EXAMPLE_PART_BOUNDARY;
static const char *STREAM_BOUNDARY = "\r\n--" EXAMPLE_PART_BOUNDARY "\r\n";
static const char *STREAM_PART = "Content-Type: image/jpeg\r\nContent-Length: %u\r\nX-Timestamp: %d.%06d\r\n\r\n";

/* How many viewers can watch the live stream at the same time (ncSender on
 * the CNC computer, a phone, the camera's own page...). Every viewer gets
 * every frame, so more viewers means a lower frame rate for all of them. */
#define STREAM_MAX_VIEWERS                  4
/* A viewer that takes no data for this long is dropped, so that one viewer
 * that went away without closing cannot freeze the others for long. */
#define STREAM_SEND_TIMEOUT_S               3

extern const uint8_t index_html_gz_start[] asm("_binary_index_html_gz_start");
extern const uint8_t index_html_gz_end[] asm("_binary_index_html_gz_end");
extern const uint8_t loading_jpg_gz_start[] asm("_binary_loading_jpg_gz_start");
extern const uint8_t loading_jpg_gz_end[] asm("_binary_loading_jpg_gz_end");
extern const uint8_t favicon_ico_gz_start[] asm("_binary_favicon_ico_gz_start");
extern const uint8_t favicon_ico_gz_end[] asm("_binary_favicon_ico_gz_end");
extern const uint8_t assets_index_js_gz_start[] asm("_binary_index_js_gz_start");
extern const uint8_t assets_index_js_gz_end[] asm("_binary_index_js_gz_end");
extern const uint8_t assets_index_css_gz_start[] asm("_binary_index_css_gz_start");
extern const uint8_t assets_index_css_gz_end[] asm("_binary_index_css_gz_end");

/**
 * @brief Web cam control structure
 */
typedef struct web_cam_video {
    int fd;
    uint8_t index;

    example_encoder_handle_t encoder_handle;
    uint8_t *jpeg_out_buf;
    uint32_t jpeg_out_size;

    uint8_t *buffer[EXAMPLE_CAMERA_VIDEO_BUFFER_NUMBER];
    uint32_t buffer_size;

    uint32_t width;
    uint32_t height;
    uint32_t pixel_format;
    uint8_t jpeg_quality;

    uint32_t frame_rate;

    SemaphoreHandle_t sem;

    /* Live stream viewers. Each one is an HTTP request that stays open; one
     * task (stream_pump_task) sends every frame to all of them. */
    httpd_req_t *viewer[STREAM_MAX_VIEWERS];
    SemaphoreHandle_t viewer_lock;
    TaskHandle_t pump_task;

    /* Power saving (cam_power.h): the picture pipeline runs only while
     * someone uses it. power_lock guards the fields below and every switch. */
    SemaphoreHandle_t power_lock;
    bool streaming;          /* VIDIOC_STREAMON is in force */
    int users;               /* stream pump with viewers, snapshots in progress */
    int64_t last_use_us;     /* when the last user stopped (esp_timer) */
    int64_t on_since_us;     /* when the pipeline last went on */
    uint32_t buffer_count;
    char frame_rate_str[16];

    uint32_t support_control_jpeg_quality   : 1;

#if CONFIG_EXAMPLE_ENABLE_MIPI_CSI_EVENT && ESP_VIDEO_CSI_DRIVER_HAS_EVENT && EXAMPLE_ENABLE_MIPI_CSI_CAM_SENSOR
    uint32_t video_event_initialized        : 1;
#endif /* EXAMPLE_ENABLE_MIPI_CSI_CAM_SENSOR */
} web_cam_video_t;

typedef struct web_cam {
    uint8_t video_count;
    web_cam_video_t video[0];
} web_cam_t;

typedef struct web_cam_video_config {
    const char *dev_name;
    uint32_t buffer_count;
} web_cam_video_config_t;

typedef struct request_desc {
    int index;
} request_desc_t;

static const char *TAG = "example";

static bool is_valid_web_cam(web_cam_video_t *video)
{
    return video->fd != -1;
}

/* ---- power saving begin ----
 *
 * A user (the stream pump while it has viewers, a snapshot while it is taken)
 * calls cam_use_begin first: the pipeline is switched on if it rests. After a
 * stop, every buffer is queued again before VIDIOC_STREAMON, as V4L2 wants.
 * cam_rest_task switches it off once nobody has used it for CAM_REST_AFTER_S.
 */
static esp_err_t cam_stream_on(web_cam_video_t *video)
{
    int type = V4L2_BUF_TYPE_VIDEO_CAPTURE;

    /* The chip runs at full speed and stays awake from before the camera starts until after it has stopped. */
    cam_power_awake(true);
    for (uint32_t i = 0; i < video->buffer_count; i++) {
        struct v4l2_buffer buf;

        memset(&buf, 0, sizeof(buf));
        buf.type   = V4L2_BUF_TYPE_VIDEO_CAPTURE;
        buf.memory = V4L2_MEMORY_MMAP;
        buf.index  = i;
        /* A buffer still queued from before is refused; that is fine. */
        ioctl(video->fd, VIDIOC_QBUF, &buf);
    }
    if (ioctl(video->fd, VIDIOC_STREAMON, &type) != 0) {
        cam_power_awake(false);
        ESP_LOGW(TAG, "video%d: failed to start the camera", video->index);
        return ESP_FAIL;
    }
    video->streaming = true;
    video->on_since_us = esp_timer_get_time();
    cam_picture_reapply();
    cam_focus_camera_on();
    cam_power_note(true);
    return ESP_OK;
}

static esp_err_t cam_use_begin(web_cam_video_t *video)
{
    esp_err_t ret = ESP_OK;

    xSemaphoreTake(video->power_lock, portMAX_DELAY);
    if (!video->streaming) {
        ret = cam_stream_on(video);
    }
    if (ret == ESP_OK) {
        video->users++;
    }
    xSemaphoreGive(video->power_lock);
    return ret;
}

static void cam_use_end(web_cam_video_t *video)
{
    xSemaphoreTake(video->power_lock, portMAX_DELAY);
    if (video->users > 0) {
        video->users--;
    }
    video->last_use_us = esp_timer_get_time();
    xSemaphoreGive(video->power_lock);
}

/* Right after the camera goes on, its exposure and white balance need a few
 * frames to settle: a snapshot waits for that by dropping frames. */
#define CAM_SETTLE_US       (700 * 1000)

static void cam_settle(web_cam_video_t *video)
{
    struct v4l2_buffer buf;
    int guard = 60;

    while (esp_timer_get_time() - video->on_since_us < CAM_SETTLE_US && guard-- > 0) {
        memset(&buf, 0, sizeof(buf));
        buf.type   = V4L2_BUF_TYPE_VIDEO_CAPTURE;
        buf.memory = V4L2_MEMORY_MMAP;
        if (ioctl(video->fd, VIDIOC_DQBUF, &buf) != 0) {
            return;
        }
        ioctl(video->fd, VIDIOC_QBUF, &buf);
    }
}

/* One look at every camera: the ones nobody used for CAM_REST_AFTER_S go off. */
static void cam_rest_step(web_cam_t *web_cam)
{
    const int64_t rest_after_us = (int64_t)CAM_REST_AFTER_S * 1000 * 1000;

    {
        for (int i = 0; i < web_cam->video_count; i++) {
            web_cam_video_t *video = &web_cam->video[i];
            int type = V4L2_BUF_TYPE_VIDEO_CAPTURE;

            if (!is_valid_web_cam(video) || !video->power_lock) {
                continue;
            }
            xSemaphoreTake(video->power_lock, portMAX_DELAY);
            if (video->streaming && video->users == 0 && esp_timer_get_time() - video->last_use_us > rest_after_us) {
                /* An autofocus lens is let go first: holding it in place takes current all the time. */
                cam_focus_camera_off();
                if (ioctl(video->fd, VIDIOC_STREAMOFF, &type) == 0) {
                    video->streaming = false;
                    cam_power_note(false);
                    cam_power_awake(false);
                } else {
                    ESP_LOGW(TAG, "video%d: failed to stop the camera; trying again later", video->index);
                    video->last_use_us = esp_timer_get_time();
                }
            }
            xSemaphoreGive(video->power_lock);
        }
    }
}
/* ---- power saving end ---- */

static void cam_rest_task(void *arg)
{
    while (1) {
        vTaskDelay(pdMS_TO_TICKS(1000));
        cam_rest_step((web_cam_t *)arg);
    }
}

static esp_err_t decode_request(web_cam_t *web_cam, httpd_req_t *req, request_desc_t *desc)
{
    esp_err_t ret;
    int index = -1;
    char buffer[32];

    if ((ret = httpd_req_get_url_query_str(req, buffer, sizeof(buffer))) != ESP_OK) {
        return ret;
    }
    ESP_LOGD(TAG, "source: %s", buffer);

    for (int i = 0; i < web_cam->video_count; i++) {
        char source_str[16];

        if (snprintf(source_str, sizeof(source_str), "source=%d", i) <= 0) {
            return ESP_FAIL;
        }

        if (strcmp(buffer, source_str) == 0) {
            index = i;
            break;
        }
    }
    if (index == -1) {
        return ESP_ERR_INVALID_ARG;
    }

    desc->index = index;
    return ESP_OK;
}

static esp_err_t capture_video_image_on(httpd_req_t *req, web_cam_video_t *video, bool is_jpeg);

static esp_err_t capture_video_image(httpd_req_t *req, web_cam_video_t *video, bool is_jpeg)
{
    ESP_RETURN_ON_ERROR(cam_use_begin(video), TAG, "video%d: the camera did not start", video->index);
    cam_settle(video);
    esp_err_t ret = capture_video_image_on(req, video, is_jpeg);
    cam_use_end(video);
    return ret;
}

/* ---- snapshot begin ---- */
static esp_err_t capture_video_image_on(httpd_req_t *req, web_cam_video_t *video, bool is_jpeg)
{
    esp_err_t ret = ESP_OK;
    struct v4l2_buffer buf;
    const char *type_str = is_jpeg ? "JPEG" : "binary";
    uint8_t *copy = NULL;
    uint32_t size = 0;

    memset(&buf, 0, sizeof(buf));
    buf.type   = V4L2_BUF_TYPE_VIDEO_CAPTURE;
    buf.memory = V4L2_MEMORY_MMAP;
    ESP_RETURN_ON_ERROR(ioctl(video->fd, VIDIOC_DQBUF, &buf), TAG, "failed to receive video frame");
    if (!(buf.flags & V4L2_BUF_FLAG_DONE)) {
        /* Give the buffer back: there are only a few, and without them the camera has nowhere to put a picture. */
        ioctl(video->fd, VIDIOC_QBUF, &buf);
        return ESP_ERR_INVALID_RESPONSE;
    }

    if (!is_jpeg || video->pixel_format == V4L2_PIX_FMT_JPEG) {
        /* This frame is ours until it is queued again, so it can be sent as it is. */
        size = buf.bytesused;
        ret = httpd_resp_send(req, (char *)video->buffer[buf.index], size);
        ioctl(video->fd, VIDIOC_QBUF, &buf);
    } else {
        /* The encoder's output buffer is shared with the live stream, which writes the next frame into it.
         * Sending takes far longer than that, so the picture is copied while the lock is held and the copy is
         * sent afterwards. Without this a snapshot is put together from several frames. */
        xSemaphoreTake(video->sem, portMAX_DELAY);
        ret = example_encoder_process(video->encoder_handle, video->buffer[buf.index], video->buffer_size,
                                      video->jpeg_out_buf, video->jpeg_out_size, &size);
        if (ret == ESP_OK) {
            copy = malloc(size);
            if (copy) {
                memcpy(copy, video->jpeg_out_buf, size);
            } else {
                ret = ESP_ERR_NO_MEM;
            }
        }
        xSemaphoreGive(video->sem);
        ioctl(video->fd, VIDIOC_QBUF, &buf);
        if (ret == ESP_OK) {
            ret = httpd_resp_send(req, (char *)copy, size);
        }
        free(copy);
    }
    if (ret != ESP_OK) {
        ESP_LOGW(TAG, "video%d: failed to send %s: %s", video->index, type_str, esp_err_to_name(ret));
        return ret;
    }
    /* httpd_resp_send is the whole answer. (An empty chunk after it would be a second answer that nobody asked for.) */
    ESP_LOGD(TAG, "send %s image%d size: %" PRIu32, type_str, video->index, size);
    return ESP_OK;
}
/* ---- snapshot end ---- */

static char *get_cameras_json(web_cam_t *web_cam)
{
    cJSON *root = cJSON_CreateObject();
    cJSON *cameras = cJSON_CreateArray();
    cJSON_AddItemToObject(root, "cameras", cameras);

    for (int i = 0; i < web_cam->video_count; i++) {
        char src_str[32];

        if (!is_valid_web_cam(&web_cam->video[i])) {
            continue;
        }

        cJSON *camera = cJSON_CreateObject();
        cJSON_AddNumberToObject(camera, "index", i);
        assert(snprintf(src_str, sizeof(src_str), ":%d/stream", i + 81) > 0);
        cJSON_AddStringToObject(camera, "src", src_str);
        cJSON_AddNumberToObject(camera, "currentFrameRate", web_cam->video[i].frame_rate);
        cJSON_AddNumberToObject(camera, "currentImageFormat", 0);
        assert(snprintf(src_str, sizeof(src_str), "JPEG %" PRIu32 "x%" PRIu32, web_cam->video[i].width, web_cam->video[i].height) > 0);
        cJSON_AddStringToObject(camera, "currentImageFormatDescription", src_str);

        if (web_cam->video[i].support_control_jpeg_quality) {
            cJSON_AddNumberToObject(camera, "currentQuality", web_cam->video[i].jpeg_quality);
        }

        cJSON *current_resolution = cJSON_CreateObject();
        cJSON_AddNumberToObject(current_resolution, "width", web_cam->video[i].width);
        cJSON_AddNumberToObject(current_resolution, "height", web_cam->video[i].height);
        cJSON_AddItemToObject(camera, "currentResolution", current_resolution);

        cJSON *image_formats = cJSON_CreateArray();
        cJSON *image_format = cJSON_CreateObject();
        cJSON_AddNumberToObject(image_format, "id", 0);
        assert(snprintf(src_str, sizeof(src_str), "JPEG %" PRIu32 "x%" PRIu32, web_cam->video[i].width, web_cam->video[i].height) > 0);
        cJSON_AddStringToObject(image_format, "description", src_str);

        if (web_cam->video[i].support_control_jpeg_quality) {
            cJSON *image_format_quality = cJSON_CreateObject();

            int min_quality = 1;
            int max_quality = 100;
            int step_quality = 1;
            int default_quality = EXAMPLE_JPEG_ENC_QUALITY;
            if (web_cam->video[i].pixel_format == V4L2_PIX_FMT_JPEG) {
                struct v4l2_query_ext_ctrl qctrl = {0};

                qctrl.id = V4L2_CID_JPEG_COMPRESSION_QUALITY;
                if (ioctl(web_cam->video[i].fd, VIDIOC_QUERY_EXT_CTRL, &qctrl) == 0) {
                    min_quality = qctrl.minimum;
                    max_quality = qctrl.maximum;
                    step_quality = qctrl.step;
                    default_quality = qctrl.default_value;
                }
            }

            cJSON_AddNumberToObject(image_format_quality, "min", min_quality);
            cJSON_AddNumberToObject(image_format_quality, "max", max_quality);
            cJSON_AddNumberToObject(image_format_quality, "step", step_quality);
            cJSON_AddNumberToObject(image_format_quality, "default", default_quality);
            cJSON_AddItemToObject(image_format, "quality", image_format_quality);
        }
        cJSON_AddItemToArray(image_formats, image_format);

        cJSON_AddItemToObject(camera, "imageFormats", image_formats);
        cJSON_AddItemToArray(cameras, camera);
    }

    char *output = cJSON_Print(root);
    cJSON_Delete(root);
    return output;
}

static esp_err_t set_camera_jpeg_quality(web_cam_video_t *video, int quality)
{
    esp_err_t ret = ESP_OK;
    int quality_reset = quality;

    if (video->pixel_format == V4L2_PIX_FMT_JPEG) {
        struct v4l2_ext_controls controls = {0};
        struct v4l2_ext_control control[1];
        struct v4l2_query_ext_ctrl qctrl = {0};

        qctrl.id = V4L2_CID_JPEG_COMPRESSION_QUALITY;
        if (ioctl(video->fd, VIDIOC_QUERY_EXT_CTRL, &qctrl) == 0) {
            if ((quality > qctrl.maximum) || (quality < qctrl.minimum) ||
                    (((quality - qctrl.minimum) % qctrl.step) != 0)) {

                if (quality > qctrl.maximum) {
                    quality_reset = qctrl.maximum;
                } else if (quality < qctrl.minimum) {
                    quality_reset = qctrl.minimum;
                } else {
                    quality_reset = qctrl.minimum + ((quality - qctrl.minimum) / qctrl.step) * qctrl.step;
                }

                ESP_LOGW(TAG, "video%d: JPEG compression quality=%d is out of sensor's range, reset to %d", video->index, quality, quality_reset);
            }

            controls.ctrl_class = V4L2_CID_JPEG_CLASS;
            controls.count = 1;
            controls.controls = control;
            control[0].id = V4L2_CID_JPEG_COMPRESSION_QUALITY;
            control[0].value = quality_reset;
            ESP_RETURN_ON_ERROR(ioctl(video->fd, VIDIOC_S_EXT_CTRLS, &controls), TAG, "failed to set jpeg compression quality");

            video->jpeg_quality = quality_reset;
            video->support_control_jpeg_quality = 1;
        } else {
            video->support_control_jpeg_quality = 0;
            ESP_LOGW(TAG, "video%d: JPEG compression quality control is not supported", video->index);
        }
    } else {
        ESP_RETURN_ON_ERROR(example_encoder_set_jpeg_quality(video->encoder_handle, quality_reset), TAG, "failed to set jpeg quality");
        video->jpeg_quality = quality_reset;
    }

    if (video->support_control_jpeg_quality) {
        ESP_LOGI(TAG, "video%d: set jpeg quality %d success", video->index, quality_reset);
    }

    return ret;
}

static esp_err_t camera_info_handler(httpd_req_t *req)
{
    esp_err_t ret;
    web_cam_t *web_cam = (web_cam_t *)req->user_ctx;
    char *output = get_cameras_json(web_cam);

    httpd_resp_set_type(req, "application/json");
    ret = httpd_resp_sendstr(req, output);
    free(output);

    return ret;
}

static esp_err_t camera_settings_handler(httpd_req_t *req)
{
    esp_err_t ret;
    char *content;
    web_cam_t *web_cam = (web_cam_t *)req->user_ctx;

    content = (char *)calloc(1, req->content_len + 1);
    ESP_RETURN_ON_FALSE(content, ESP_ERR_NO_MEM, TAG, "failed to allocate memory");

    ESP_GOTO_ON_FALSE(httpd_req_recv(req, content, req->content_len) > 0, ESP_FAIL, fail0, TAG, "failed to recv content");
    ESP_LOGD(TAG, "content: %s", content);

    cJSON *json_root = cJSON_Parse(content);
    free(content);
    content = NULL;
    ESP_GOTO_ON_FALSE(json_root, ESP_FAIL, fail0, TAG, "failed to parse JSON");

    cJSON *json_index = cJSON_GetObjectItem(json_root, "index");
    ESP_GOTO_ON_FALSE(json_index && cJSON_IsNumber(json_index), ESP_ERR_INVALID_ARG, fail1, TAG, "missing or invalid index field");
    int index = json_index->valueint;
    ESP_GOTO_ON_FALSE(index >= 0 && index < web_cam->video_count && is_valid_web_cam(&web_cam->video[index]), ESP_ERR_INVALID_ARG, fail1, TAG, "invalid index");

    cJSON *json_image_format = cJSON_GetObjectItem(json_root, "image_format");
    ESP_GOTO_ON_FALSE(json_image_format && cJSON_IsNumber(json_image_format), ESP_ERR_INVALID_ARG, fail1, TAG, "missing or invalid image_format field");
    int image_format = json_image_format->valueint;

    cJSON *json_jpeg_quality = cJSON_GetObjectItem(json_root, "jpeg_quality");
    ESP_GOTO_ON_FALSE(json_jpeg_quality && cJSON_IsNumber(json_jpeg_quality), ESP_ERR_INVALID_ARG, fail1, TAG, "missing or invalid jpeg_quality field");
    int jpeg_quality = json_jpeg_quality->valueint;

    ESP_LOGI(TAG, "JSON parse success - index:%d, image_format:%d, jpeg_quality:%d", index, image_format, jpeg_quality);
    cJSON_Delete(json_root);
    json_root = NULL;

    ESP_GOTO_ON_ERROR(set_camera_jpeg_quality(&web_cam->video[index], jpeg_quality), fail1, TAG, "failed to set camera jpeg quality");

    httpd_resp_sendstr(req, "OK");
    return ESP_OK;

fail1:
    if (json_root) {
        cJSON_Delete(json_root);
    }
fail0:
    if (ret == HTTPD_SOCK_ERR_TIMEOUT) {
        httpd_resp_send_408(req);
    } else {
        httpd_resp_send_err(req, HTTPD_400_BAD_REQUEST, "Invalid JSON format");
    }
    if (content) {
        free(content);
    }
    return ret;
}

static esp_err_t static_file_handler(httpd_req_t *req)
{
    const char *uri = req->uri;

    /* Route to appropriate static file based on URI */
    if (strcmp(uri, "/") == 0) {
        httpd_resp_set_type(req, "text/html");
        httpd_resp_set_hdr(req, "Content-Encoding", "gzip");
        return httpd_resp_send(req, (const char *)index_html_gz_start, index_html_gz_end - index_html_gz_start);
    } else if (strcmp(uri, "/loading.jpg") == 0) {
        httpd_resp_set_type(req, "image/jpeg");
        httpd_resp_set_hdr(req, "Content-Encoding", "gzip");
        return httpd_resp_send(req, (const char *)loading_jpg_gz_start, loading_jpg_gz_end - loading_jpg_gz_start);
    } else if (strcmp(uri, "/favicon.ico") == 0) {
        httpd_resp_set_type(req, "image/x-icon");
        httpd_resp_set_hdr(req, "Content-Encoding", "gzip");
        return httpd_resp_send(req, (const char *)favicon_ico_gz_start, favicon_ico_gz_end - favicon_ico_gz_start);
    } else if (strcmp(uri, "/assets/index.js") == 0) {
        httpd_resp_set_type(req, "application/javascript");
        httpd_resp_set_hdr(req, "Content-Encoding", "gzip");
        return httpd_resp_send(req, (const char *)assets_index_js_gz_start, assets_index_js_gz_end - assets_index_js_gz_start);
    } else if (strcmp(uri, "/assets/index.css") == 0) {
        httpd_resp_set_type(req, "text/css");
        httpd_resp_set_hdr(req, "Content-Encoding", "gzip");
        return httpd_resp_send(req, (const char *)assets_index_css_gz_start, assets_index_css_gz_end - assets_index_css_gz_start);
    }

    /* If no static file matches, return 404 */
    ESP_LOGW(TAG, "File not found: %s", uri);
    httpd_resp_send_404(req);
    return ESP_FAIL;
}

/* ---- live stream for several viewers --------------------------------------
 *
 * The /stream handler does not send the pictures itself. It hands its request
 * to the list of viewers and returns, which frees the HTTP server for the next
 * viewer. stream_pump_task takes each frame from the camera once and sends it
 * to every viewer in the list.
 */

static int stream_viewer_count(web_cam_video_t *video)
{
    int n = 0;

    xSemaphoreTake(video->viewer_lock, portMAX_DELAY);
    for (int i = 0; i < STREAM_MAX_VIEWERS; i++) {
        if (video->viewer[i]) {
            n++;
        }
    }
    xSemaphoreGive(video->viewer_lock);

    return n;
}

/* Called with viewer_lock held. */
static void stream_drop_viewer(web_cam_video_t *video, int i)
{
    httpd_req_t *req = video->viewer[i];
    httpd_handle_t server = req->handle;
    int sockfd = httpd_req_to_sockfd(req);

    video->viewer[i] = NULL;
    httpd_req_async_handler_complete(req);
    httpd_sess_trigger_close(server, sockfd);
    ESP_LOGI(TAG, "video%d: stream viewer %d left", video->index, i);
}

static esp_err_t stream_send_frame(httpd_req_t *req, const char *part, int part_len, const uint8_t *jpeg, uint32_t jpeg_size)
{
    ESP_RETURN_ON_ERROR(httpd_resp_send_chunk(req, STREAM_BOUNDARY, strlen(STREAM_BOUNDARY)), TAG, "failed to send boundary");
    ESP_RETURN_ON_ERROR(httpd_resp_send_chunk(req, part, part_len), TAG, "failed to send part header");
    ESP_RETURN_ON_ERROR(httpd_resp_send_chunk(req, (const char *)jpeg, jpeg_size), TAG, "failed to send jpeg");
    return ESP_OK;
}

static void stream_pump_task(void *arg)
{
    web_cam_video_t *video = (web_cam_video_t *)arg;
    struct v4l2_buffer buf;
    char part[128];
    bool using = false;

    while (1) {
        int part_len;
        struct timespec ts;
        uint32_t jpeg_encoded_size;
        const uint8_t *jpeg;
        bool locked = false;

        if (stream_viewer_count(video) == 0) {
            /* Nobody is watching: let the camera rest, and sleep until a viewer arrives. */
            if (using) {
                cam_use_end(video);
                using = false;
            }
            ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
            continue;
        }
        if (!using) {
            if (cam_use_begin(video) != ESP_OK) {
                vTaskDelay(pdMS_TO_TICKS(500));
                continue;
            }
            using = true;
        }

        memset(&buf, 0, sizeof(buf));
        buf.type   = V4L2_BUF_TYPE_VIDEO_CAPTURE;
        buf.memory = V4L2_MEMORY_MMAP;
        if (ioctl(video->fd, VIDIOC_DQBUF, &buf) != 0) {
            ESP_LOGW(TAG, "video%d: failed to receive video frame", video->index);
            vTaskDelay(pdMS_TO_TICKS(100));
            continue;
        }
        if (!(buf.flags & V4L2_BUF_FLAG_DONE)) {
            ioctl(video->fd, VIDIOC_QBUF, &buf);
            continue;
        }

        if (video->pixel_format == V4L2_PIX_FMT_JPEG) {
            jpeg = video->buffer[buf.index];
            jpeg_encoded_size = buf.bytesused;
        } else {
            /* The JPEG encoder and its output buffer are shared with the snapshot handler. */
            xSemaphoreTake(video->sem, portMAX_DELAY);
            locked = true;
            if (example_encoder_process(video->encoder_handle, video->buffer[buf.index], video->buffer_size,
                                        video->jpeg_out_buf, video->jpeg_out_size, &jpeg_encoded_size) != ESP_OK) {
                ESP_LOGW(TAG, "video%d: failed to encode video frame", video->index);
                xSemaphoreGive(video->sem);
                ioctl(video->fd, VIDIOC_QBUF, &buf);
                vTaskDelay(pdMS_TO_TICKS(20));
                continue;
            }
            jpeg = video->jpeg_out_buf;
        }

        clock_gettime(CLOCK_MONOTONIC, &ts);
        part_len = snprintf(part, sizeof(part), STREAM_PART, jpeg_encoded_size, ts.tv_sec, ts.tv_nsec);

        xSemaphoreTake(video->viewer_lock, portMAX_DELAY);
        for (int i = 0; i < STREAM_MAX_VIEWERS; i++) {
            if (video->viewer[i] && stream_send_frame(video->viewer[i], part, part_len, jpeg, jpeg_encoded_size) != ESP_OK) {
                stream_drop_viewer(video, i);
            }
        }
        xSemaphoreGive(video->viewer_lock);

        if (locked) {
            xSemaphoreGive(video->sem);
        }
        ioctl(video->fd, VIDIOC_QBUF, &buf);
    }
}

static esp_err_t image_stream_handler(httpd_req_t *req)
{
    web_cam_video_t *video = (web_cam_video_t *)req->user_ctx;
    httpd_req_t *viewer = NULL;
    int slot = -1;

    /* The server keeps pointers to these strings until the first frame is
     * sent, so they must not live on this function's stack. */
    ESP_RETURN_ON_ERROR(httpd_resp_set_type(req, STREAM_CONTENT_TYPE), TAG, "failed to set content type");
    ESP_RETURN_ON_ERROR(httpd_resp_set_hdr(req, "Access-Control-Allow-Origin", "*"), TAG, "failed to set access control allow origin");
    ESP_RETURN_ON_ERROR(httpd_resp_set_hdr(req, "Cache-Control", "no-store"), TAG, "failed to set cache control");
    ESP_RETURN_ON_ERROR(httpd_resp_set_hdr(req, "X-Framerate", video->frame_rate_str), TAG, "failed to set x framerate");

    xSemaphoreTake(video->viewer_lock, portMAX_DELAY);
    for (int i = 0; i < STREAM_MAX_VIEWERS; i++) {
        if (!video->viewer[i]) {
            slot = i;
            break;
        }
    }
    if (slot >= 0 && httpd_req_async_handler_begin(req, &viewer) == ESP_OK) {
        video->viewer[slot] = viewer;
    } else {
        slot = -1;
    }
    xSemaphoreGive(video->viewer_lock);

    if (slot < 0) {
        ESP_LOGW(TAG, "video%d: stream viewer refused, %d are watching already", video->index, STREAM_MAX_VIEWERS);
        httpd_resp_set_type(req, "text/plain");
        httpd_resp_set_status(req, "503 Service Unavailable");
        return httpd_resp_sendstr(req, "Too many viewers are watching the camera. Close one and try again.");
    }

    ESP_LOGI(TAG, "video%d: stream viewer %d joined", video->index, slot);
    xTaskNotifyGive(video->pump_task);

    return ESP_OK;
}

static esp_err_t capture_image_handler(httpd_req_t *req)
{
    web_cam_t *web_cam = (web_cam_t *)req->user_ctx;

    request_desc_t desc;
    ESP_RETURN_ON_ERROR(decode_request(web_cam, req, &desc), TAG, "failed to decode request");

    char type_ptr[32];
    ESP_RETURN_ON_FALSE(snprintf(type_ptr, sizeof(type_ptr), "image/jpeg;name=image%d.jpg", desc.index) > 0, ESP_FAIL, TAG, "failed to format buffer");
    ESP_RETURN_ON_ERROR(httpd_resp_set_type(req, type_ptr), TAG, "failed to set content type");
    /* So that a page from another address (ncSender) may read the picture, to set the white balance from it. */
    ESP_RETURN_ON_ERROR(httpd_resp_set_hdr(req, "Access-Control-Allow-Origin", "*"), TAG, "failed to set access control allow origin");
    ESP_RETURN_ON_ERROR(httpd_resp_set_hdr(req, "Cache-Control", "no-store"), TAG, "failed to set cache control");

    return capture_video_image(req, &web_cam->video[desc.index], true);
}

static esp_err_t capture_binary_handler(httpd_req_t *req)
{
    web_cam_t *web_cam = (web_cam_t *)req->user_ctx;

    request_desc_t desc;
    ESP_RETURN_ON_ERROR(decode_request(web_cam, req, &desc), TAG, "failed to decode request");

    char type_ptr[56];
    ESP_RETURN_ON_FALSE(snprintf(type_ptr, sizeof(type_ptr), "application/octet-stream;name=image_binary%d.bin", desc.index) > 0, ESP_FAIL, TAG, "failed to format buffer");
    ESP_RETURN_ON_ERROR(httpd_resp_set_type(req, type_ptr), TAG, "failed to set content type");

    return capture_video_image(req, &web_cam->video[desc.index], false);
}

static esp_err_t init_web_cam_video(web_cam_video_t *video, const web_cam_video_config_t *config, int index)
{
    int fd;
    int ret;
    struct v4l2_format format;
    struct v4l2_streamparm sparm;
    struct v4l2_requestbuffers req;
    struct v4l2_captureparm *cparam = &sparm.parm.capture;
    struct v4l2_fract *timeperframe = &cparam->timeperframe;

    fd = open(config->dev_name, O_RDWR);
    ESP_RETURN_ON_FALSE(fd >= 0, ESP_ERR_NOT_FOUND, TAG, "Open video device %s failed", config->dev_name);

#if CONFIG_EXAMPLE_ENABLE_MIPI_CSI_EVENT && ESP_VIDEO_CSI_DRIVER_HAS_EVENT && EXAMPLE_ENABLE_MIPI_CSI_CAM_SENSOR
    bool video_event_initialized = false;

    if (strcmp(config->dev_name, ESP_VIDEO_MIPI_CSI_DEVICE_NAME) == 0) {
        ESP_GOTO_ON_ERROR(example_video_event_init(EXAMPLE_VIDEO_EVENT_TARGET_MIPI_CSI, fd), fail0, TAG, "failed to initialize video event");
        video_event_initialized = true;
    }

    video->video_event_initialized = video_event_initialized ? 1 : 0;
#endif

#if CONFIG_EXAMPLE_ENABLE_MIPI_CSI_CROP
    /**
     * Command VIDIOC_S_SELECTION should be called before VIDIOC_REQBUFS and VIDIOC_G_FMT, because the output format resolution will be changed after the selection.
     */

    struct v4l2_selection selection;

    memset(&selection, 0, sizeof(selection));
    selection.type = V4L2_BUF_TYPE_VIDEO_CAPTURE;
    selection.target = V4L2_SEL_TGT_CROP;
    selection.r.left = CONFIG_EXAMPLE_MIPI_CSI_CROP_TOP_LEFT_H;
    selection.r.width = CONFIG_EXAMPLE_MIPI_CSI_CROP_WIDTH;
    selection.r.top = CONFIG_EXAMPLE_MIPI_CSI_CROP_TOP_LEFT_V;
    selection.r.height = CONFIG_EXAMPLE_MIPI_CSI_CROP_HEIGHT;
    if (ioctl(fd, VIDIOC_S_SELECTION, &selection) != 0) {
        ESP_LOGE(TAG, "failed to set selection");
    }
#endif

    memset(&format, 0, sizeof(struct v4l2_format));
    format.type = V4L2_BUF_TYPE_VIDEO_CAPTURE;
    ESP_GOTO_ON_ERROR(ioctl(fd, VIDIOC_G_FMT, &format), fail0, TAG, "Failed get fmt from %s", config->dev_name);

#if CONFIG_EXAMPLE_SELECT_JPEG_HW_DRIVER
    if (format.fmt.pix.pixelformat == V4L2_PIX_FMT_RGB565X) {
#if CONFIG_ESP_VIDEO_ENABLE_SWAP_BYTE
        ESP_LOGW(TAG, "The hardware JPEG encoder does not support RGB565 big endian. Instead, use RGB565 little endian by enabling the byte swap function.");

        format.type = V4L2_BUF_TYPE_VIDEO_CAPTURE;
        format.fmt.pix.pixelformat = V4L2_PIX_FMT_RGB565;
        ESP_GOTO_ON_ERROR(ioctl(fd, VIDIOC_S_FMT, &format), fail0, TAG, "failed to set fmt to %s", config->dev_name);
#else
        ESP_GOTO_ON_ERROR(ESP_FAIL, fail0, TAG, "The hardware JPEG encoder does not support RGB565 big endian. Please enable the byte swap function ESP_VIDEO_ENABLE_SWAP_BYTE in menuconfig.");
#endif
    }
#endif

    memset(&sparm, 0, sizeof(sparm));
    sparm.type = V4L2_BUF_TYPE_VIDEO_CAPTURE;
    ESP_GOTO_ON_ERROR(ioctl(fd, VIDIOC_G_PARM, &sparm), fail0, TAG, "failed to get frame rate from %s", config->dev_name);
    video->frame_rate = timeperframe->denominator / timeperframe->numerator;

    memset(&req, 0, sizeof(req));
    req.count  = EXAMPLE_CAMERA_VIDEO_BUFFER_NUMBER;
    req.type   = V4L2_BUF_TYPE_VIDEO_CAPTURE;
    req.memory = V4L2_MEMORY_MMAP;
    ESP_GOTO_ON_ERROR(ioctl(fd, VIDIOC_REQBUFS, &req), fail0, TAG, "failed to req buffers from %s", config->dev_name);

    for (int i = 0; i < EXAMPLE_CAMERA_VIDEO_BUFFER_NUMBER; i++) {
        struct v4l2_buffer buf;

        memset(&buf, 0, sizeof(buf));
        buf.type        = V4L2_BUF_TYPE_VIDEO_CAPTURE;
        buf.memory      = V4L2_MEMORY_MMAP;
        buf.index       = i;
        ESP_GOTO_ON_ERROR(ioctl(fd, VIDIOC_QUERYBUF, &buf), fail0, TAG, "failed to query vbuf from %s", config->dev_name);

        video->buffer[i] = mmap(NULL, buf.length, PROT_READ | PROT_WRITE, MAP_SHARED, fd, buf.m.offset);
        ESP_GOTO_ON_FALSE(video->buffer[i] != MAP_FAILED, ESP_ERR_NO_MEM, fail0, TAG, "failed to mmap buffer");
        video->buffer_size = buf.length;

        ESP_GOTO_ON_ERROR(ioctl(fd, VIDIOC_QBUF, &buf), fail0, TAG, "failed to queue frame vbuf from %s", config->dev_name);
    }

    video->fd = fd;
    video->width = format.fmt.pix.width;
    video->height = format.fmt.pix.height;
    video->pixel_format = format.fmt.pix.pixelformat;
    video->jpeg_quality = EXAMPLE_JPEG_ENC_QUALITY;

    if (video->pixel_format == V4L2_PIX_FMT_JPEG) {
        ESP_GOTO_ON_ERROR(set_camera_jpeg_quality(video, EXAMPLE_JPEG_ENC_QUALITY), fail0, TAG, "failed to set jpeg quality");
    } else {
        example_encoder_config_t encoder_config = {0};

        encoder_config.width = video->width;
        encoder_config.height = video->height;
        encoder_config.pixel_format = video->pixel_format;
        encoder_config.quality = EXAMPLE_JPEG_ENC_QUALITY;
        ESP_GOTO_ON_ERROR(example_encoder_init(&encoder_config, &video->encoder_handle), fail0, TAG, "failed to init encoder");

        ESP_GOTO_ON_ERROR(example_encoder_alloc_output_buffer(video->encoder_handle, &video->jpeg_out_buf, &video->jpeg_out_size),
                          fail1, TAG, "failed to alloc jpeg output buf");

        video->support_control_jpeg_quality = 1;
    }

    video->sem = xSemaphoreCreateBinary();
    ESP_GOTO_ON_FALSE(video->sem, ESP_ERR_NO_MEM, fail2, TAG, "failed to create semaphore");
    xSemaphoreGive(video->sem);

    return ESP_OK;

fail2:
    if (video->pixel_format != V4L2_PIX_FMT_JPEG) {
        example_encoder_free_output_buffer(video->encoder_handle, video->jpeg_out_buf);
        video->jpeg_out_buf = NULL;
    }
fail1:
    if (video->pixel_format != V4L2_PIX_FMT_JPEG) {
        example_encoder_deinit(video->encoder_handle);
        video->encoder_handle = NULL;
    }
fail0:
#if CONFIG_EXAMPLE_ENABLE_MIPI_CSI_EVENT && ESP_VIDEO_CSI_DRIVER_HAS_EVENT && EXAMPLE_ENABLE_MIPI_CSI_CAM_SENSOR
    if (video_event_initialized) {
        example_video_event_deinit(EXAMPLE_VIDEO_EVENT_TARGET_MIPI_CSI);
    }
#endif
    close(fd);
    video->fd = -1;
    return ret;
}

static esp_err_t deinit_web_cam_video(web_cam_video_t *video)
{
    if (video->sem) {
        vSemaphoreDelete(video->sem);
        video->sem = NULL;
    }

    if (video->pixel_format != V4L2_PIX_FMT_JPEG) {
        example_encoder_free_output_buffer(video->encoder_handle, video->jpeg_out_buf);
        example_encoder_deinit(video->encoder_handle);
    }

#if CONFIG_EXAMPLE_ENABLE_MIPI_CSI_EVENT && ESP_VIDEO_CSI_DRIVER_HAS_EVENT && EXAMPLE_ENABLE_MIPI_CSI_CAM_SENSOR
    if (video->video_event_initialized) {
        example_video_event_deinit(EXAMPLE_VIDEO_EVENT_TARGET_MIPI_CSI);
    }
#endif

    close(video->fd);
    return ESP_OK;
}

static esp_err_t new_web_cam(const web_cam_video_config_t *config, int config_count, web_cam_t **ret_wc)
{
    int i;
    web_cam_t *wc;
    esp_err_t ret = ESP_FAIL;
    int type = V4L2_BUF_TYPE_VIDEO_CAPTURE;

    wc = calloc(1, sizeof(web_cam_t) + config_count * sizeof(web_cam_video_t));
    ESP_RETURN_ON_FALSE(wc, ESP_ERR_NO_MEM, TAG, "failed to alloc web cam");
    wc->video_count = config_count;

    for (i = 0; i < config_count; i++) {
        wc->video[i].index = i;
        wc->video[i].fd = -1;

        ret = init_web_cam_video(&wc->video[i], &config[i], i);
        if (ret == ESP_ERR_NOT_FOUND) {
            ESP_LOGW(TAG, "failed to find web_cam %d", i);
            continue;
        } else if (ret != ESP_OK) {
            ESP_LOGE(TAG, "failed to initialize web_cam %d", i);
            goto fail0;
        }

        ESP_LOGI(TAG, "video%d: width=%" PRIu32 " height=%" PRIu32 " format=" V4L2_FMT_STR, i, wc->video[i].width,
                 wc->video[i].height, V4L2_FMT_STR_ARG(wc->video[i].pixel_format));
    }

    for (i = 0; i < config_count; i++) {
        if (is_valid_web_cam(&wc->video[i])) {
            wc->video[i].buffer_count = EXAMPLE_CAMERA_VIDEO_BUFFER_NUMBER;
            wc->video[i].power_lock = xSemaphoreCreateMutex();
            ESP_GOTO_ON_FALSE(wc->video[i].power_lock, ESP_ERR_NO_MEM, fail1, TAG, "failed to create power lock");
            cam_power_awake(true);
            ESP_GOTO_ON_ERROR(ioctl(wc->video[i].fd, VIDIOC_STREAMON, &type), fail1, TAG, "failed to start stream");
            /* On at power-up, so the first look is quick; it rests after CAM_REST_AFTER_S unused. */
            wc->video[i].streaming = true;
            cam_focus_camera_on();
            wc->video[i].on_since_us = esp_timer_get_time();
            wc->video[i].last_use_us = esp_timer_get_time();
        }
    }
    ESP_GOTO_ON_FALSE(xTaskCreate(cam_rest_task, "cam_rest", 1024 * 3, wc, 3, NULL) == pdPASS, ESP_ERR_NO_MEM, fail1, TAG, "failed to create rest task");

    *ret_wc = wc;

    return ESP_OK;

fail1:
    for (int j = i - 1; j >= 0; j--) {
        if (is_valid_web_cam(&wc->video[j])) {
            ioctl(wc->video[j].fd, VIDIOC_STREAMOFF, &type);
        }
    }
    i = config_count; // deinit all web_cam
fail0:
    for (int j = i - 1; j >= 0; j--) {
        if (is_valid_web_cam(&wc->video[j])) {
            deinit_web_cam_video(&wc->video[j]);
        }
    }
    free(wc);
    return ret;
}

static void free_web_cam(web_cam_t *web_cam)
{
    for (int i = 0; i < web_cam->video_count; i++) {
        if (is_valid_web_cam(&web_cam->video[i])) {
            deinit_web_cam_video(&web_cam->video[i]);
        }
    }
    free(web_cam);
}

static esp_err_t http_server_init(web_cam_t *web_cam)
{
    httpd_handle_t stream_httpd;
    httpd_config_t config = HTTPD_DEFAULT_CONFIG();
    config.uri_match_fn = httpd_uri_match_wildcard;

    /* Unified static file handler for all static resources */
    httpd_uri_t static_file_uri = {
        .uri = "/*",
        .method = HTTP_GET,
        .handler = static_file_handler,
        .user_ctx = (void *)web_cam
    };

    /* API handlers */
    httpd_uri_t capture_image_uri = {
        .uri = "/api/capture_image",
        .method = HTTP_GET,
        .handler = capture_image_handler,
        .user_ctx = (void *)web_cam
    };

    httpd_uri_t capture_binary_uri = {
        .uri = "/api/capture_binary",
        .method = HTTP_GET,
        .handler = capture_binary_handler,
        .user_ctx = (void *)web_cam
    };

    httpd_uri_t camera_info_uri = {
        .uri = "/api/get_camera_info",
        .method = HTTP_GET,
        .handler = camera_info_handler,
        .user_ctx = (void *)web_cam
    };

    httpd_uri_t camera_settings_uri = {
        .uri = "/api/set_camera_config",
        .method = HTTP_POST,
        .handler = camera_settings_handler,
        .user_ctx = (void *)web_cam
    };

    /* The firmware update checks a whole firmware file in this server's task. */
    config.stack_size = 1024 * 10;
    config.max_uri_handlers = 16;
    ESP_LOGI(TAG, "Starting stream server on port: '%d'", config.server_port);
    if (httpd_start(&stream_httpd, &config) == ESP_OK) {
        /* Register API handlers (more specific URIs) */
        httpd_register_uri_handler(stream_httpd, &capture_image_uri);
        httpd_register_uri_handler(stream_httpd, &capture_binary_uri);
        httpd_register_uri_handler(stream_httpd, &camera_info_uri);
        httpd_register_uri_handler(stream_httpd, &camera_settings_uri);
        cam_picture_register(stream_httpd);
        cam_update_register(stream_httpd);
        cam_focus_register(stream_httpd);

        /* Register wildcard static file handler to catch all other requests */
        httpd_register_uri_handler(stream_httpd, &static_file_uri);
    }

    for (int i = 0; i < web_cam->video_count; i++) {
        if (!is_valid_web_cam(&web_cam->video[i])) {
            continue;
        }

        httpd_uri_t stream_0_uri = {
            .uri = "/stream",
            .method = HTTP_GET,
            .handler = image_stream_handler,
            .user_ctx = (void *) &web_cam->video[i]
        };

        web_cam_video_t *video = &web_cam->video[i];

        snprintf(video->frame_rate_str, sizeof(video->frame_rate_str), "%" PRIu32, video->frame_rate);
        video->viewer_lock = xSemaphoreCreateMutex();
        ESP_RETURN_ON_FALSE(video->viewer_lock, ESP_ERR_NO_MEM, TAG, "failed to create viewer lock");
        ESP_RETURN_ON_FALSE(xTaskCreate(stream_pump_task, "stream_pump", 1024 * 6, video, 5, &video->pump_task) == pdPASS,
                            ESP_ERR_NO_MEM, TAG, "failed to create stream task");

        config.stack_size = 1024 * 6;
        config.server_port += 1;
        config.ctrl_port += 1;
        /* Room for every viewer plus two spare connections, so that one viewer
         * too many gets a clear answer instead of waiting. */
        config.max_open_sockets = STREAM_MAX_VIEWERS + 2;
        config.lru_purge_enable = false;
        config.send_wait_timeout = STREAM_SEND_TIMEOUT_S;
        if (httpd_start(&stream_httpd, &config) == ESP_OK) {
            httpd_register_uri_handler(stream_httpd, &stream_0_uri);
        }
    }

    return ESP_OK;
}

static esp_err_t start_cam_web_server(const web_cam_video_config_t *config, int config_count)
{
    esp_err_t ret;
    web_cam_t *web_cam;

    ESP_RETURN_ON_ERROR(new_web_cam(config, config_count, &web_cam), TAG, "Failed to new web cam");
    /* White balance, brightness and exposure level: put the saved ones back. A camera
     * that refuses them still gives its picture, so this cannot fail the start. */
    for (int i = 0; i < web_cam->video_count; i++) {
        if (is_valid_web_cam(&web_cam->video[i])) {
            cam_picture_start(web_cam->video[i].fd);
            break;
        }
    }
    ESP_GOTO_ON_ERROR(http_server_init(web_cam), fail0, TAG, "Failed to init http server");

    return ESP_OK;

fail0:
    free_web_cam(web_cam);
    return ret;
}

static void initialise_mdns(void)
{
    ESP_ERROR_CHECK(mdns_init());
    ESP_ERROR_CHECK(mdns_hostname_set(EXAMPLE_MDNS_HOST_NAME));
    ESP_ERROR_CHECK(mdns_instance_name_set(EXAMPLE_MDNS_INSTANCE));

    mdns_txt_item_t serviceTxtData[] = {
        {"board", CONFIG_IDF_TARGET},
        {"path", "/"}
    };

    ESP_ERROR_CHECK(mdns_service_add("ESP32-WebServer", "_http", "_tcp", 80, serviceTxtData,
                                     sizeof(serviceTxtData) / sizeof(serviceTxtData[0])));
}

void app_main(void)
{
    esp_err_t ret = nvs_flash_init();
    if (ret == ESP_ERR_NVS_NO_FREE_PAGES || ret == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        // NVS partition was truncated and needs to be erased
        // Retry nvs_flash_init
        ESP_ERROR_CHECK(nvs_flash_erase());
        ESP_ERROR_CHECK(nvs_flash_init());
    }

    /*For camera devices that require the host to provide XCLK, the video_init() must be called immediately after the device is restarted,
    otherwise the camera device may not be able to start due to the lack of the main clock.*/
    ESP_ERROR_CHECK(example_video_init());

    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());

    initialise_mdns();
    netbiosns_init();
    netbiosns_set_name(EXAMPLE_MDNS_HOST_NAME);

    /* Wi-Fi name and password come from the settings block the flasher writes
     * next to the firmware, not from the firmware image. With nothing stored,
     * the board starts its own setup access point instead. */
    ESP_ERROR_CHECK(cam_wifi_start(EXAMPLE_MDNS_HOST_NAME));

    web_cam_video_config_t config[] = {
#if EXAMPLE_ENABLE_MIPI_CSI_CAM_SENSOR
        {
            .dev_name = ESP_VIDEO_MIPI_CSI_DEVICE_NAME,
        },
#endif /* EXAMPLE_ENABLE_MIPI_CSI_CAM_SENSOR */
#if EXAMPLE_ENABLE_DVP_CAM_SENSOR
        {
            .dev_name = ESP_VIDEO_DVP_DEVICE_NAME,
        },
#endif /* EXAMPLE_ENABLE_DVP_CAM_SENSOR */
#if EXAMPLE_ENABLE_SPI_CAM_0_SENSOR
        {
            .dev_name = ESP_VIDEO_SPI_DEVICE_NAME,
        },
#endif /* EXAMPLE_ENABLE_SPI_CAM_0_SENSOR */
#if EXAMPLE_ENABLE_SPI_CAM_1_SENSOR
        {
            .dev_name = ESP_VIDEO_SPI_DEVICE_1_NAME,
        },
#endif /* EXAMPLE_ENABLE_SPI_CAM_1_SENSOR */
#if EXAMPLE_ENABLE_USB_UVC_CAM_SENSOR
        {
            .dev_name = ESP_VIDEO_USB_UVC_DEVICE_NAME(0),
        },
#endif /* EXAMPLE_ENABLE_USB_UVC_CAM_SENSOR */
    };

    int config_count = sizeof(config) / sizeof(config[0]);

    assert(config_count > 0);
    cam_power_init();
    ESP_ERROR_CHECK(start_cam_web_server(config, config_count));
    cam_board_init();

    /* Firmware that came over Wi-Fi is kept once the camera is on the network. */
    cam_update_boot_check();

#if CONFIG_EXAMPLE_DISABLE_ISP_PIPELINE_AGC
    ESP_ERROR_CHECK(esp_video_isp_pipeline_set_agc_status(ESP_VIDEO_ISP_PIPELINE_AGC_DISABLE));
#endif /* CONFIG_EXAMPLE_DISABLE_ISP_PIPELINE_AGC */

    ESP_LOGI(TAG, "Camera web server starts");
}
