/* The reconnecting of firmware/main/cam_wifi.c, run on the PC: attempts that cannot start bring no event. */
#include <stdbool.h>
#include <stdio.h>
typedef int esp_err_t;
#define ESP_OK 0
#define pdTRUE 1
#define portMAX_DELAY 0
#define RECONNECT_DELAY_MS 3000
#define pdMS_TO_TICKS(ms) (ms)
#define TAG "t"
#define ESP_LOGW(t, ...) printf_none(__VA_ARGS__)
static void printf_none(const char *f, ...) { (void)f; }
static const char *esp_err_to_name(esp_err_t e) { (void)e; return ""; }
static int waits, refuse, tries, ms; static bool ip;
static int ulTaskNotifyTake(int a, int b) { (void)a; (void)b; waits++; return 1; }
static void vTaskDelay(int t) { ms += t; }
static bool cam_wifi_has_ip(void) { return ip; }
static esp_err_t esp_wifi_connect(void) { tries++; if (refuse > 0) { refuse--; return -1; } return ESP_OK; }
#include "reconnect_block.inc"
static int fails;
static void check(const char *name, bool ok) { printf("%s %s\n", ok ? "ok  " : "FAIL", name); if (!ok) fails++; }
int main(void)
{
    reconnect_step();
    check("reconnect: one lost connection, one attempt, 3 s later", waits == 1 && tries == 1 && ms == 3000);
    refuse = 7; tries = ms = waits = 0; reconnect_step();
    check("reconnect: an attempt that cannot start is tried again until one does, without waiting for an event", waits == 1 && tries == 8 && ms == 24000);
    ip = true; tries = 0; reconnect_step();
    check("reconnect: back on the network already, nothing is disturbed", tries == 0);
    return fails ? 1 : 0;
}
