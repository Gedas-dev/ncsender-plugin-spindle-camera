/* The snapshot code of firmware/main/simple_video_server_example.c, run on the PC beside a thread that does what
 * the live stream does: encode into the same output buffer, under the same lock, all the time. */
#include <inttypes.h>
#include <pthread.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

typedef int esp_err_t; typedef int httpd_req_t; typedef int example_encoder_handle_t; typedef pthread_mutex_t *SemaphoreHandle_t;
#define ESP_OK 0
#define ESP_FAIL -1
#define ESP_ERR_NO_MEM 0x101
#define ESP_ERR_INVALID_RESPONSE 0x108
#define portMAX_DELAY 0
#define V4L2_BUF_TYPE_VIDEO_CAPTURE 1
#define V4L2_MEMORY_MMAP 1
#define V4L2_BUF_FLAG_DONE 4
#define V4L2_PIX_FMT_JPEG 7
#define VIDIOC_DQBUF 1
#define VIDIOC_QBUF 2
#define TAG "t"
#define ESP_RETURN_ON_ERROR(x, t, ...) do { if ((x) != 0) return -1; } while (0)
#define ESP_LOGW(...) ((void)0)
#define ESP_LOGD(t, ...) ((void)type_str)
#define esp_err_to_name(e) ((void)(e), "")
struct v4l2_buffer { int type, memory, index, flags, bytesused; };
#define SZ 300000
typedef struct { int fd, index; example_encoder_handle_t encoder_handle; uint8_t *jpeg_out_buf; uint32_t jpeg_out_size; uint8_t *buffer[2]; uint32_t buffer_size, pixel_format; SemaphoreHandle_t sem; } web_cam_video_t;

static void xSemaphoreTake(SemaphoreHandle_t s, int d) { (void)d; pthread_mutex_lock(s); }
static void xSemaphoreGive(SemaphoreHandle_t s) { pthread_mutex_unlock(s); }
static int queued = 2, double_queued, damaged, send_fails, enc_fails, answers, mixed_answers, locked_while_sending;
static int fake_ioctl(int fd, int c, struct v4l2_buffer *b)
{
    (void)fd;
    if (c == VIDIOC_DQBUF) { if (!queued) return -1; queued--; b->index = 0; b->bytesused = SZ; b->flags = damaged ? 0 : V4L2_BUF_FLAG_DONE; }
    else if (queued == 2) double_queued++; else queued++;
    return 0;
}
#define ioctl fake_ioctl
static volatile int stop; static uint8_t frame_no; static pthread_mutex_t m = PTHREAD_MUTEX_INITIALIZER;
static int example_encoder_process(int h, uint8_t *in, uint32_t is, uint8_t *out, uint32_t os, uint32_t *len)
{
    (void)h; (void)in; (void)is; (void)os;
    if (enc_fails) return -1;
    memset(out, ++frame_no, SZ); *len = SZ; usleep(2000); return 0;
}
/* Slow, as over WiFi: the stream has encoded several new frames before the end is sent. */
static int httpd_resp_send(httpd_req_t *r, const char *p, int len)
{
    (void)r; uint8_t first = (uint8_t)p[0]; int mixed = 0;
    if (send_fails) return -1;
    if (pthread_mutex_trylock(&m) == 0) pthread_mutex_unlock(&m); else locked_while_sending++;
    for (int at = 0; at < len; at += 16384) { for (int i = at; i < len && i < at + 16384; i++) if ((uint8_t)p[i] != first) mixed++; usleep(1500); }
    answers++; if (mixed) mixed_answers++;
    return 0;
}
static int httpd_resp_sendstr_chunk(httpd_req_t *r, const char *s) { (void)r; (void)s; answers++; return 0; }

#include "snapshot_block.inc"

static void *pump(void *a) { web_cam_video_t *v = a; uint32_t l; while (!stop) { xSemaphoreTake(v->sem, 0); example_encoder_process(0, 0, 0, v->jpeg_out_buf, SZ, &l); xSemaphoreGive(v->sem); usleep(1000); } return 0; }
static int fails;
static void check(const char *name, bool ok) { printf("%s %s\n", ok ? "ok  " : "FAIL", name); if (!ok) fails++; }

int main(void)
{
    static uint8_t out[SZ], raw[SZ]; int req = 0; pthread_t t;
    web_cam_video_t v = { .jpeg_out_buf = out, .jpeg_out_size = SZ, .sem = &m, .pixel_format = 1, .buffer = { raw, raw } };
    pthread_create(&t, 0, pump, &v);
    bool ok = true;
    for (int i = 0; i < 12; i++) if (capture_video_image_on(&req, &v, true) != ESP_OK) ok = false;
    stop = 1; pthread_join(t, 0); stop = 0;
    check("snapshot: 12 of 12 taken while the live picture runs are one whole frame", ok && mixed_answers == 0);
    check("snapshot: exactly one answer for each request", answers == 12);
    check("snapshot: every buffer is given back once", queued == 2 && double_queued == 0);
    damaged = 1; ok = true;
    for (int i = 0; i < 5; i++) if (capture_video_image_on(&req, &v, true) != ESP_ERR_INVALID_RESPONSE) ok = false;
    check("snapshot: a damaged frame is refused and its buffer given back, every time", ok && queued == 2 && double_queued == 0);
    damaged = 0; send_fails = 1;
    check("snapshot: a viewer that went away: reported, buffer given back", capture_video_image_on(&req, &v, true) != ESP_OK && queued == 2 && double_queued == 0);
    send_fails = 0; enc_fails = 1;
    check("snapshot: an encoder that fails: reported, buffer and lock given back", capture_video_image_on(&req, &v, true) != ESP_OK && queued == 2 && double_queued == 0 && pthread_mutex_trylock(&m) == 0);
    pthread_mutex_unlock(&m);
    enc_fails = 0; v.pixel_format = V4L2_PIX_FMT_JPEG; answers = 0;
    check("snapshot: a sensor that makes JPEG itself: sent as it is, buffer given back", capture_video_image_on(&req, &v, true) == ESP_OK && answers == 1 && queued == 2 && double_queued == 0);
    return fails ? 1 : 0;
}
