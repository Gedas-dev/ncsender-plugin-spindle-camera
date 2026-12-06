/* The camera's autofocus code (firmware/main/cam_focus.c), run on this PC against a
 * fake OV5640: a register memory with the sensor's own small processor, which only
 * answers focus commands when the real focus program was copied in whole and started
 * the way the sensor wants. The stand-in headers are made by run.sh. */
#include <setjmp.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

/* ---- fake FreeRTOS: one task, run until it waits with nothing to do ---- */
static jmp_buf back;
static uint32_t pending;
static void (*task_fn)(void *);
static long slept_ms;
static int fx_task_create(void (*fn)(void *)) { task_fn = fn; return 1; }
static int fx_notify_wait(uint32_t *note) { if (!pending) longjmp(back, 1); *note = pending; pending = 0; return 1; }
static void fx_notify(uint32_t bits) { pending |= bits; }
static void fx_delay(int ms) { slept_ms += ms; }
static bool busy_taken;
static int fx_take(int wait) { if (busy_taken) return 0; (void)wait; return 1; }

/* ---- fake OV5640 ---- */
static uint8_t mem[0x10000];
static bool held, running, has_lens = true, sharp = true, dead_bus;
static int writes, burst_max, focus_runs, loads;
extern const uint8_t blob_start[] __asm__("_binary_ov5640_autofocus_bin_start");
extern const uint8_t blob_end[] __asm__("_binary_ov5640_autofocus_bin_end");
static void sensor_write(const uint8_t *d, size_t n)
{
    uint16_t reg = (uint16_t)((d[0] << 8) | d[1]);
    writes++;
    if ((int)n - 2 > burst_max) burst_max = (int)n - 2;
    for (size_t i = 2; i < n; i++, reg++) {
        mem[reg] = d[i];
        if (reg == 0x3000 && d[i] == 0x20) { held = true; running = false; }
        if (reg == 0x3000 && d[i] == 0x00 && held) {
            held = false;
            /* Starts only with the whole program in place and the command registers cleared. */
            bool ok = memcmp(mem + 0x8000, blob_start, (size_t)(blob_end - blob_start)) == 0 && mem[0x3029] == 0x7f;
            for (int r = 0x3022; r <= 0x3028; r++) ok = ok && mem[r] == 0;
            running = ok; loads++;
            if (ok) mem[0x3029] = 0x70;
        }
        if (reg == 0x3022 && running && mem[0x3023] == 0x01) {
            if (d[i] == 0x08) { mem[0x3029] = 0x70; mem[0x3023] = 0; }
            if (d[i] == 0x03 && has_lens) { focus_runs++; mem[0x3023] = 0; mem[0x3029] = sharp ? 0x10 : 0x70; for (int z = 0; z < 5; z++) mem[0x3024 + z] = sharp && z == 0; }
        }
    }
}
typedef int esp_err_t;
static esp_err_t fx_tx(const uint8_t *d, size_t n) { if (dead_bus) return -1; sensor_write(d, n); return 0; }
static esp_err_t fx_txrx(const uint8_t *d, uint8_t *out) { if (dead_bus) return -1; *out = mem[(d[0] << 8) | d[1]]; return 0; }
/* The camera driver stops or resets the sensor: its processor forgets the program. */
static void sensor_reset(void) { memset(mem + 0x8000, 0, 0x2000); running = false; held = false; mem[0x3029] = 0x7f; }

#include "../../firmware/main/cam_focus.c"

static int fails;
static void check(const char *name, bool ok) { printf("%s focus: %s\n", ok ? "ok  " : "FAIL", name); if (!ok) fails++; }
static void run_task(void) { if (setjmp(back) == 0) { if (task_fn) task_fn(NULL); } }

static const char *ask(const char *query) { httpd_req_t r = { query }; reply[0] = 0; focus_handler(&r); return reply; }

int main(void)
{
    sensor_reset();
    check("before the camera has started it says so and nothing was sent", strstr(ask(""), "\"supported\":true,\"state\":\"none\",\"runs\":0,\"started\":null") && writes == 0);
    cam_focus_camera_on(); run_task();
    check("camera start: the program is copied in whole, started, and one focus run made", running && loads == 1 && focus_runs == 1 && s_state == FOCUS_FOCUSED);
    check("it is sent in pieces the bus takes (at most 254 bytes)", burst_max == 254);
    check("it waits for the exposure before focusing", slept_ms >= 700);
    check("the answer says focused", strstr(ask(""), "\"state\":\"focused\",\"runs\":1,\"started\":null") != NULL);
    check("run=1 starts one more run without copying the program again", strstr(ask("run=1"), "\"started\":true") && (run_task(), focus_runs == 2 && loads == 1 && s_runs == 2));
    check("anything but run=1 starts nothing", (ask("run=0"), ask("run=11"), ask("x=1"), run_task(), focus_runs == 2));
    sharp = false; ask("run=1"); run_task();
    check("a run that finds nothing sharp ends as failed", s_state == FOCUS_FAILED && strstr(ask(""), "\"state\":\"failed\""));
    sharp = true; sensor_reset(); ask("run=1"); run_task();
    check("a sensor that lost the program gets it again, and the run is made", loads == 2 && running && s_state == FOCUS_FOCUSED);
    sensor_reset(); cam_focus_camera_on(); run_task();
    check("after resting the program is put in again and the camera focuses", loads == 3 && s_state == FOCUS_FOCUSED);
    has_lens = false; ask("run=1"); run_task();
    check("a sensor whose focus never answers ends as error, not stuck", s_state == FOCUS_ERROR && strstr(ask(""), "\"state\":\"error\""));
    has_lens = true; dead_bus = true; ask("run=1"); run_task();
    check("a dead bus ends as error", s_state == FOCUS_ERROR);
    dead_bus = false; ask("run=1"); run_task();
    check("and it works again when the sensor is back", s_state == FOCUS_FOCUSED);
    run_task();
    /* Resting: the lens is let go so its motor takes no current. */
    { int before = writes; uint8_t st = mem[0x3029]; cam_focus_camera_off();
      check("before resting the lens is let go (release command), and the state says so", writes > before && st == 0x10 && mem[0x3029] == 0x70 && mem[0x3022] == 0x08 && s_state == FOCUS_NONE); }
    cam_focus_camera_on(); run_task();
    check("the next start focuses again", s_state == FOCUS_FOCUSED);
    busy_taken = true; { int before = writes; cam_focus_camera_off(); check("a focus run still going is not disturbed by resting", writes == before && s_state == FOCUS_FOCUSED); } busy_taken = false;
    dead_bus = true; cam_focus_camera_off(); dead_bus = false;
    check("a dead bus at resting changes nothing and does not hang", s_state == FOCUS_FOCUSED);
    check("the answer always fits its buffer", strlen(ask("run=1")) < 160);
    return fails ? 1 : 0;
}
