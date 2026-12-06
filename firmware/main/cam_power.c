#include "cam_power.h"
#include "cam_wifi.h"
#include "sdkconfig.h"
#include "esp_log.h"

static const char *TAG = "cam_power";
static volatile bool s_resting;

#if CONFIG_PM_ENABLE
#include "esp_pm.h"
#include "driver/gpio.h"

#define CAM_SLEEP_MIN_MHZ   80      /* slowest speed that keeps Wi-Fi and the camera clock steady */

static esp_pm_lock_handle_t s_fast, s_no_sleep;
static bool s_awake;

void cam_power_init(void)
{
    esp_pm_config_t pm = {
        .max_freq_mhz = CONFIG_ESP_DEFAULT_CPU_FREQ_MHZ,
        .min_freq_mhz = CAM_SLEEP_MIN_MHZ,
        .light_sleep_enable = true,
    };

    if (esp_pm_lock_create(ESP_PM_CPU_FREQ_MAX, 0, "cam_fast", &s_fast) != ESP_OK ||
        esp_pm_lock_create(ESP_PM_NO_LIGHT_SLEEP, 0, "cam_on", &s_no_sleep) != ESP_OK) {
        ESP_LOGW(TAG, "no power locks: the chip stays awake");
        s_fast = NULL;
        s_no_sleep = NULL;
        return;
    }
#if CONFIG_EXAMPLE_ENABLE_DVP_CAM_SENSOR
    /* In light sleep the chip lets its pins float. The camera's clock and its control bus (which also
     * carries the board's I/O expander) keep their normal state instead, so nothing on them floats. */
    gpio_sleep_sel_dis(CONFIG_EXAMPLE_DVP_XCLK_PIN);
    gpio_sleep_sel_dis(CONFIG_EXAMPLE_DVP_SCCB_SCL_PIN);
    gpio_sleep_sel_dis(CONFIG_EXAMPLE_DVP_SCCB_SDA_PIN);
#endif
    if (esp_pm_configure(&pm) != ESP_OK) {
        ESP_LOGW(TAG, "chip sleep could not be switched on");
        return;
    }
    ESP_LOGI(TAG, "chip sleep on: %d MHz and light sleep while the camera rests", CAM_SLEEP_MIN_MHZ);
}

/* Called with the camera's own lock held, so on and off never overlap. */
void cam_power_awake(bool on)
{
    if (!s_fast || !s_no_sleep || on == s_awake) {
        return;
    }
    if (on) {
        esp_pm_lock_acquire(s_fast);
        esp_pm_lock_acquire(s_no_sleep);
    } else {
        esp_pm_lock_release(s_no_sleep);
        esp_pm_lock_release(s_fast);
    }
    s_awake = on;
}

bool cam_power_chip_sleeps(void)
{
    return s_fast != NULL && s_no_sleep != NULL;
}
#else
void cam_power_init(void)
{
}

void cam_power_awake(bool on)
{
    (void)on;
}

bool cam_power_chip_sleeps(void)
{
    return false;
}
#endif

void cam_power_note(bool camera_on)
{
    s_resting = !camera_on;
    cam_wifi_set_saving(!camera_on);
    if (camera_on) {
        ESP_LOGI(TAG, "camera on: someone is watching");
    } else {
        ESP_LOGI(TAG, "camera resting: nobody watched for %d s", CAM_REST_AFTER_S);
    }
}

bool cam_power_resting(void)
{
    return s_resting;
}
