/* The camera's power saving (firmware/main/simple_video_server_example.c, between
 * "power saving begin" and "power saving end"), run on the PC against a fake
 * video driver that behaves like esp_video: STREAMOFF empties every queue, a
 * buffer can be queued once, DQBUF needs the stream on and a queued buffer. */
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

typedef int esp_err_t;
#define ESP_OK 0
#define ESP_FAIL -1
#define ESP_ERR_NO_MEM 0x101
#define TAG "test"
#define portMAX_DELAY 0
#define ESP_LOGW(tag, ...) ((void)0)
#define ESP_RETURN_ON_FALSE(c, err, tag, ...) do { if (!(c)) return (err); } while (0)
#ifndef CAM_REST_AFTER_S   /* run.sh passes the firmware's own value from cam_power.h */
#define CAM_REST_AFTER_S 20
#endif
#define EXAMPLE_CAMERA_VIDEO_BUFFER_NUMBER 2
#define V4L2_BUF_TYPE_VIDEO_CAPTURE 1
#define V4L2_MEMORY_MMAP 1
#define VIDIOC_QBUF 1
#define VIDIOC_DQBUF 2
#define VIDIOC_STREAMON 3
#define VIDIOC_STREAMOFF 4
struct v4l2_buffer { int type, memory; uint32_t index, flags, bytesused; };
typedef int SemaphoreHandle_t;

static int64_t now_us;
static int64_t esp_timer_get_time(void) { return now_us; }
static int locks_held;
static void xSemaphoreTake(SemaphoreHandle_t s, int t) { (void)s; (void)t; locks_held++; }
static void xSemaphoreGive(SemaphoreHandle_t s) { (void)s; locks_held--; }

/* The fake driver. */
static bool drv_on, drv_queued[EXAMPLE_CAMERA_VIDEO_BUFFER_NUMBER], drv_fail_on;
static int drv_ons, drv_offs, drv_frames;
static int ioctl(int fd, int req, void *arg)
{
    (void)fd;
    struct v4l2_buffer *b = arg;
    switch (req) {
    case VIDIOC_QBUF:
        if (b->index >= EXAMPLE_CAMERA_VIDEO_BUFFER_NUMBER || drv_queued[b->index]) return -1;
        drv_queued[b->index] = true; return 0;
    case VIDIOC_DQBUF:
        if (!drv_on) return -1;
        for (uint32_t i = 0; i < EXAMPLE_CAMERA_VIDEO_BUFFER_NUMBER; i++) if (drv_queued[i]) { drv_queued[i] = false; b->index = i; drv_frames++; now_us += 33000; return 0; }
        return -1;
    case VIDIOC_STREAMON:
        if (drv_fail_on) return -1;
        drv_on = true; drv_ons++; return 0;
    case VIDIOC_STREAMOFF:
        drv_on = false; drv_offs++; memset(drv_queued, 0, sizeof(drv_queued)); return 0;
    }
    return -1;
}

static int notes_on, notes_off, reapplied;
static void cam_power_note(bool on) { if (on) notes_on++; else notes_off++; }
static void cam_picture_reapply(void) { reapplied++; }
static int focused_on_start, lens_let_go, awake = 1 /* awake at power-up, as new_web_cam leaves it */, awake_ons, awake_offs, off_order_bad;
static void cam_focus_camera_on(void) { focused_on_start++; }
/* The lens is let go while the camera still runs, and the chip may sleep only once the camera has stopped. */
static void cam_focus_camera_off(void) { lens_let_go++; if (!drv_on || !awake) off_order_bad++; }
static void cam_power_awake(bool on) { if (on) { if (drv_on) off_order_bad++; awake_ons += !awake; } else { if (drv_on) off_order_bad++; awake_offs += awake; } awake = on; }

typedef struct web_cam_video {
    int fd; uint8_t index;
    SemaphoreHandle_t power_lock;
    bool streaming; int users; int64_t last_use_us; int64_t on_since_us; uint32_t buffer_count;
} web_cam_video_t;
typedef struct web_cam { uint8_t video_count; web_cam_video_t video[1]; } web_cam_t;
static bool is_valid_web_cam(web_cam_video_t *v) { return v->fd != -1; }

#include "power_block.inc"

static int fails;
static void check(const char *name, bool ok) { printf("%s %s\n", ok ? "ok  " : "FAIL", name); if (!ok) fails++; }

int main(void)
{
    web_cam_t wc = { .video_count = 1 };
    web_cam_video_t *v = &wc.video[0];
    v->fd = 3; v->power_lock = 1; v->buffer_count = EXAMPLE_CAMERA_VIDEO_BUFFER_NUMBER;
    /* As at power-up: on, both buffers queued, last used now. */
    drv_on = true; drv_queued[0] = drv_queued[1] = true; v->streaming = true;

    for (int s = 0; s < 19; s++) { now_us += 1000000; cam_rest_step(&wc); }
    check("on at power-up, still on after 19 s unused", drv_on && v->streaming && drv_offs == 0);
    for (int s = 0; s < 2; s++) { now_us += 1000000; cam_rest_step(&wc); }
    check("after 20 s with nobody watching the camera rests", !drv_on && !v->streaming && drv_offs == 1 && notes_off == 1);
    check("resting: the lens was let go first, then the chip may sleep", lens_let_go == 1 && !awake && awake_offs == 1 && off_order_bad == 0);

    /* A viewer arrives: on again, with every buffer queued again. */
    check("a viewer starts it again", cam_use_begin(v) == ESP_OK && drv_on && v->streaming && drv_ons == 1 && v->users == 1 && notes_on == 1);
    check("the chip was woken before the camera started, and focuses again", awake && off_order_bad == 0 && focused_on_start >= 1);
    check("every buffer is queued again before the start", drv_queued[0] && drv_queued[1]);
    check("the picture settings are put back after the start", reapplied == 1);
    struct v4l2_buffer b = {0};
    bool frames_ok = true;
    for (int f = 0; f < 50; f++) { if (ioctl(3, VIDIOC_DQBUF, &b) != 0 || ioctl(3, VIDIOC_QBUF, &b) != 0) frames_ok = false; }
    check("pictures keep coming after the restart", frames_ok);
    now_us += 600LL * 1000 * 1000;
    for (int s = 0; s < 5; s++) { now_us += 1000000; cam_rest_step(&wc); }
    check("never rests while someone watches, however long", drv_on && drv_offs == 1);
    cam_use_end(v);
    for (int s = 0; s < 19; s++) { now_us += 1000000; cam_rest_step(&wc); }
    check("still on 19 s after the last viewer left", drv_on);
    for (int s = 0; s < 2; s++) { now_us += 1000000; cam_rest_step(&wc); }
    check("rests 20 s after the last viewer left", !drv_on && drv_offs == 2);

    /* A snapshot on a resting camera waits until the exposure has settled. */
    check("a snapshot wakes it", cam_use_begin(v) == ESP_OK && drv_on);
    int64_t woke = v->on_since_us; int before = drv_frames;
    cam_settle(v);
    check("and drops pictures for 0.7 s first", now_us - woke >= 700000 && drv_frames - before >= 20);
    check("then a picture can be taken", ioctl(3, VIDIOC_DQBUF, &b) == 0 && ioctl(3, VIDIOC_QBUF, &b) == 0);
    cam_use_end(v);
    before = drv_frames;
    check("a second use while on does not start it twice", cam_use_begin(v) == ESP_OK && drv_ons == 2);
    cam_settle(v);
    check("and does not drop pictures again", drv_frames == before);
    cam_use_end(v);

    /* Two users: the camera stays on until both are done. */
    cam_use_begin(v); cam_use_begin(v); cam_use_end(v);
    for (int s = 0; s < 30; s++) { now_us += 1000000; cam_rest_step(&wc); }
    check("two users: on while one of them still uses it", drv_on && v->users == 1);
    cam_use_end(v); cam_use_end(v);
    check("users never go below zero", v->users == 0);
    for (int s = 0; s < 21; s++) { now_us += 1000000; cam_rest_step(&wc); }
    check("then it rests", !drv_on);

    /* The camera does not start: reported, and nobody is counted as using it. */
    drv_fail_on = true;
    check("a camera that does not start is reported", cam_use_begin(v) != ESP_OK && v->users == 0 && !v->streaming);
    drv_fail_on = false;
    check("and the next try works", cam_use_begin(v) == ESP_OK && drv_on);
    cam_use_end(v);
    check("every lock was given back", locks_held == 0);

    printf("\n%s\n", fails ? "Some power checks FAILED." : "All power checks passed.");
    return fails ? 1 : 0;
}
