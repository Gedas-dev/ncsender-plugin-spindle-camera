#include "cam_power.h"
#include "cam_wifi.h"
#include "esp_log.h"

static const char *TAG = "cam_power";
static volatile bool s_resting;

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
