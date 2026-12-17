/*
 * CNC camera Wi-Fi bring-up. See cam_wifi.h.
 *
 * On the ESP32-P4 there is no radio in the chip itself: the esp_wifi_* calls
 * below are forwarded to the on-module ESP32-C6 by esp_wifi_remote/esp_hosted.
 */
#include <stdlib.h>
#include <string.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "freertos/event_groups.h"
#include "esp_log.h"
#include "esp_check.h"
#include "esp_event.h"
#include "esp_netif.h"
#include "esp_partition.h"
#include "esp_wifi.h"
#include "cam_settings.h"
#include "cam_wifi.h"

#define GOT_IP_BIT              BIT0
#define FIRST_CONNECT_WAIT_MS   30000
#define RECONNECT_DELAY_MS      3000

static const char *TAG = "cam_wifi";

static EventGroupHandle_t s_events;
static TaskHandle_t s_reconnect_task;
static esp_netif_t *s_sta_netif;
static cam_settings_t s_settings;
static bool s_static_ip_done;
static bool s_ap_mode;

static volatile bool s_wifi_started;

void cam_wifi_set_saving(bool on)
{
    /* Power saving with an access point of our own would make phones drop it. */
    if (!s_wifi_started || s_ap_mode) {
        return;
    }
    esp_err_t err = esp_wifi_set_ps(on ? WIFI_PS_MIN_MODEM : WIFI_PS_NONE);
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "Wi-Fi power saving %s: %s", on ? "on" : "off", esp_err_to_name(err));
    }
}

bool cam_wifi_is_ap_mode(void)
{
    return s_ap_mode;
}

bool cam_wifi_has_ip(void)
{
    return s_events != NULL && (xEventGroupGetBits(s_events) & GOT_IP_BIT) != 0;
}

/* Reads the block the flasher wrote. Leaves empty settings when there is none. */
static void load_settings(void)
{
    memset(&s_settings, 0, sizeof(s_settings));

    const esp_partition_t *part = esp_partition_find_first(ESP_PARTITION_TYPE_DATA, ESP_PARTITION_SUBTYPE_ANY,
                                                           CAM_SETTINGS_PARTITION_LABEL);
    if (part == NULL) {
        ESP_LOGW(TAG, "No \"%s\" partition in this build", CAM_SETTINGS_PARTITION_LABEL);
        return;
    }

    uint8_t *buf = malloc(CAM_SETTINGS_BLOCK_SIZE);
    if (buf == NULL) {
        ESP_LOGE(TAG, "Out of memory reading the settings");
        return;
    }
    esp_err_t err = esp_partition_read(part, 0, buf, CAM_SETTINGS_BLOCK_SIZE);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "Could not read the settings: %s", esp_err_to_name(err));
    } else if (!cam_settings_parse(buf, CAM_SETTINGS_BLOCK_SIZE, &s_settings)) {
        ESP_LOGW(TAG, "No settings from the flasher on this board");
    } else {
        ESP_LOGI(TAG, "Settings from the flasher: Wi-Fi \"%s\", fixed address %s",
                 s_settings.ssid, s_settings.ip[0] ? s_settings.ip : "not set");
    }
    free(buf);
}

/* Switch to the fixed address once the router has told us the gateway and mask,
 * so the user only has to give one number. */
static void apply_static_ip(const esp_netif_ip_info_t *from_router)
{
    if (s_static_ip_done || s_settings.ip[0] == '\0' || s_sta_netif == NULL) {
        return;
    }
    s_static_ip_done = true;

    esp_netif_ip_info_t info = *from_router;
    if (esp_netif_str_to_ip4(s_settings.ip, &info.ip) != ESP_OK) {
        ESP_LOGW(TAG, "Fixed address \"%s\" is not valid, using the router's", s_settings.ip);
        return;
    }
    if (info.ip.addr == from_router->ip.addr) {
        return;
    }
    if ((info.ip.addr & info.netmask.addr) != (from_router->ip.addr & from_router->netmask.addr)) {
        ESP_LOGW(TAG, "Fixed address %s is not on this network, using the router's", s_settings.ip);
        return;
    }

    esp_err_t err = esp_netif_dhcpc_stop(s_sta_netif);
    if (err != ESP_OK && err != ESP_ERR_ESP_NETIF_DHCP_ALREADY_STOPPED) {
        ESP_LOGW(TAG, "Could not stop DHCP (%s), keeping the router's address", esp_err_to_name(err));
        return;
    }
    err = esp_netif_set_ip_info(s_sta_netif, &info);
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "Could not set the fixed address (%s)", esp_err_to_name(err));
        esp_netif_dhcpc_start(s_sta_netif);
        return;
    }
    ESP_LOGI(TAG, "Fixed address set, camera address: http://%s/", s_settings.ip);
}

/* Reconnecting from a task (not from the event handler) lets us wait between
 * attempts without blocking the system event loop. */
/* ---- reconnect begin ---- */
static void reconnect_step(void)
{
    ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
    for (;;) {
        vTaskDelay(pdMS_TO_TICKS(RECONNECT_DELAY_MS));
        if (cam_wifi_has_ip()) {
            return;
        }
        esp_err_t err = esp_wifi_connect();
        if (err == ESP_OK) {
            return;         /* an attempt that comes to nothing ends in a new "disconnected" event */
        }
        /* An attempt that did not even start brings no event, so nobody would ask again: keep trying here. */
        ESP_LOGW(TAG, "esp_wifi_connect failed: %s, trying again", esp_err_to_name(err));
    }
}
/* ---- reconnect end ---- */

static void reconnect_task(void *arg)
{
    for (;;) {
        reconnect_step();
    }
}

static void on_event(void *arg, esp_event_base_t base, int32_t id, void *data)
{
    if (base == WIFI_EVENT && id == WIFI_EVENT_STA_START) {
        if (esp_wifi_connect() != ESP_OK && s_reconnect_task) {
            xTaskNotifyGive(s_reconnect_task);
        }
    } else if (base == WIFI_EVENT && id == WIFI_EVENT_STA_DISCONNECTED) {
        wifi_event_sta_disconnected_t *ev = (wifi_event_sta_disconnected_t *)data;
        xEventGroupClearBits(s_events, GOT_IP_BIT);
        ESP_LOGW(TAG, "Wi-Fi disconnected (reason %d), retrying in %d ms",
                 ev ? ev->reason : -1, RECONNECT_DELAY_MS);
        if (s_reconnect_task) {
            xTaskNotifyGive(s_reconnect_task);
        }
    } else if (base == IP_EVENT && id == IP_EVENT_STA_GOT_IP) {
        ip_event_got_ip_t *ev = (ip_event_got_ip_t *)data;
        ESP_LOGI(TAG, "Wi-Fi connected, camera address: http://" IPSTR "/", IP2STR(&ev->ip_info.ip));
        apply_static_ip(&ev->ip_info);
        xEventGroupSetBits(s_events, GOT_IP_BIT);
    } else if (base == WIFI_EVENT && id == WIFI_EVENT_AP_STACONNECTED) {
        ESP_LOGI(TAG, "A device joined the setup access point");
    }
}

static esp_err_t start_station(const char *hostname)
{
    s_sta_netif = esp_netif_create_default_wifi_sta();
    ESP_RETURN_ON_FALSE(s_sta_netif, ESP_FAIL, TAG, "failed to create station interface");
    if (hostname && hostname[0]) {
        esp_netif_set_hostname(s_sta_netif, hostname);
    }

    wifi_config_t cfg = { 0 };
    /* Lengths were checked by the settings parser (32 and 64 at most), and the
     * driver accepts a name or password that fills its field with no ending zero. */
    memcpy(cfg.sta.ssid, s_settings.ssid, strnlen(s_settings.ssid, sizeof(cfg.sta.ssid)));
    memcpy(cfg.sta.password, s_settings.pass, strnlen(s_settings.pass, sizeof(cfg.sta.password)));
    /* Accept open networks only when no password was given. */
    cfg.sta.threshold.authmode = s_settings.pass[0] ? WIFI_AUTH_WPA_PSK : WIFI_AUTH_OPEN;
    cfg.sta.scan_method = WIFI_ALL_CHANNEL_SCAN;
    cfg.sta.sort_method = WIFI_CONNECT_AP_BY_SIGNAL;

    ESP_RETURN_ON_ERROR(esp_wifi_set_mode(WIFI_MODE_STA), TAG, "set mode");
    ESP_RETURN_ON_ERROR(esp_wifi_set_config(WIFI_IF_STA, &cfg), TAG, "set config");
    ESP_RETURN_ON_ERROR(esp_wifi_start(), TAG, "start");
    /* Video streaming needs low latency more than it needs power saving. When
     * the camera rests (nobody watching), cam_power turns modem saving on. */
    esp_wifi_set_ps(WIFI_PS_NONE);
    s_wifi_started = true;

    ESP_LOGI(TAG, "Joining Wi-Fi network \"%s\" ...", s_settings.ssid);
    EventBits_t bits = xEventGroupWaitBits(s_events, GOT_IP_BIT, pdFALSE, pdFALSE,
                                           pdMS_TO_TICKS(FIRST_CONNECT_WAIT_MS));
    if (!(bits & GOT_IP_BIT)) {
        ESP_LOGW(TAG, "No Wi-Fi connection after %d s. Check the Wi-Fi name and password "
                 "(2.4 GHz only). Still retrying in the background.", FIRST_CONNECT_WAIT_MS / 1000);
    }
    return ESP_OK;
}

static esp_err_t start_access_point(void)
{
    esp_netif_t *netif = esp_netif_create_default_wifi_ap();
    ESP_RETURN_ON_FALSE(netif, ESP_FAIL, TAG, "failed to create access point interface");

    wifi_config_t cfg = { 0 };
    strlcpy((char *)cfg.ap.ssid, CAM_WIFI_AP_SSID, sizeof(cfg.ap.ssid));
    cfg.ap.ssid_len = strlen(CAM_WIFI_AP_SSID);
    strlcpy((char *)cfg.ap.password, CAM_WIFI_AP_PASS, sizeof(cfg.ap.password));
    cfg.ap.channel = CAM_WIFI_AP_CHANNEL;
    cfg.ap.max_connection = 2;
    cfg.ap.authmode = WIFI_AUTH_WPA2_PSK;

    ESP_RETURN_ON_ERROR(esp_wifi_set_mode(WIFI_MODE_AP), TAG, "set mode");
    ESP_RETURN_ON_ERROR(esp_wifi_set_config(WIFI_IF_AP, &cfg), TAG, "set config");
    ESP_RETURN_ON_ERROR(esp_wifi_start(), TAG, "start");

    s_ap_mode = true;
    ESP_LOGW(TAG, "No Wi-Fi name stored. Started setup access point \"%s\". "
             "Join it and open http://192.168.4.1/", CAM_WIFI_AP_SSID);
    return ESP_OK;
}

esp_err_t cam_wifi_start(const char *hostname)
{
    load_settings();

    s_events = xEventGroupCreate();
    ESP_RETURN_ON_FALSE(s_events, ESP_ERR_NO_MEM, TAG, "event group");

    wifi_init_config_t init_cfg = WIFI_INIT_CONFIG_DEFAULT();
    ESP_RETURN_ON_ERROR(esp_wifi_init(&init_cfg), TAG, "esp_wifi_init (is the ESP32-C6 responding?)");
    /* Keep the flasher's settings as the only source of truth. */
    esp_wifi_set_storage(WIFI_STORAGE_RAM);

    ESP_RETURN_ON_ERROR(esp_event_handler_instance_register(WIFI_EVENT, ESP_EVENT_ANY_ID, on_event, NULL, NULL),
                        TAG, "register wifi handler");
    ESP_RETURN_ON_ERROR(esp_event_handler_instance_register(IP_EVENT, IP_EVENT_STA_GOT_IP, on_event, NULL, NULL),
                        TAG, "register ip handler");

    if (s_settings.ssid[0] == '\0') {
        return start_access_point();
    }

    if (xTaskCreate(reconnect_task, "cam_wifi_rc", 4096, NULL, 5, &s_reconnect_task) != pdPASS) {
        return ESP_ERR_NO_MEM;
    }
    return start_station(hostname);
}
