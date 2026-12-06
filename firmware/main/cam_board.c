/*
 * Board setup that is not the camera itself.
 *
 * Waveshare ESP32-S3-CAM-OVxxxx: a CH32V003 I/O expander on the camera's I2C
 * bus (SDA GPIO8, SCL GPIO7) drives the board's power and side lines. It is set
 * the way Waveshare's own camera example for this board sets it: EXIO0, 1, 2,
 * 5 (battery power hold) and 6 high, EXIO4 low. Called after the camera has
 * started, which has made the I2C bus.
 *
 * Other boards: nothing to do.
 */
#include "sdkconfig.h"
#include "esp_log.h"
#include "cam_board.h"

#if CONFIG_IDF_TARGET_ESP32S3
#include "driver/i2c_master.h"
#include "custom_io_expander_ch32v003.h"

static const char *TAG = "cam_board";

void cam_board_init(void)
{
    i2c_master_bus_handle_t bus = NULL;
    esp_io_expander_handle_t io = NULL;

    if (i2c_master_get_bus_handle(CONFIG_EXAMPLE_DVP_SCCB_PORT, &bus) != ESP_OK || bus == NULL) {
        ESP_LOGW(TAG, "no I2C bus for the board's I/O expander");
        return;
    }
    if (custom_io_expander_new_i2c_ch32v003(bus, CUSTOM_IO_EXPANDER_I2C_CH32V003_ADDRESS, &io) != ESP_OK || io == NULL) {
        ESP_LOGW(TAG, "the board's I/O expander did not answer");
        return;
    }
    esp_io_expander_set_dir(io, IO_EXPANDER_PIN_NUM_0 | IO_EXPANDER_PIN_NUM_1 | IO_EXPANDER_PIN_NUM_2 |
                            IO_EXPANDER_PIN_NUM_4 | IO_EXPANDER_PIN_NUM_5 | IO_EXPANDER_PIN_NUM_6, IO_EXPANDER_OUTPUT);
    esp_io_expander_set_level(io, IO_EXPANDER_PIN_NUM_0 | IO_EXPANDER_PIN_NUM_1 | IO_EXPANDER_PIN_NUM_2 |
                              IO_EXPANDER_PIN_NUM_5 | IO_EXPANDER_PIN_NUM_6, 1);
    esp_io_expander_set_level(io, IO_EXPANDER_PIN_NUM_4, 0);
    ESP_LOGI(TAG, "board I/O expander set");
}
#else
void cam_board_init(void)
{
}
#endif
