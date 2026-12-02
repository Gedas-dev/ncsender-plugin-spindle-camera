/*
 * Settings written by the flasher. See cam_settings.h for the layout.
 */
#include <string.h>
#include "cam_settings.h"

static const uint8_t MAGIC[8] = { 'C', 'C', 'C', 'F', 'G', '1', 0, 0 };

/* magic + id + three empty texts + checksum */
#define MIN_BLOCK_SIZE (8 + 4 + 3 + 4)

uint32_t cam_settings_crc32(const uint8_t *data, size_t len)
{
    uint32_t crc = 0xFFFFFFFF;
    for (size_t i = 0; i < len; i++) {
        crc ^= data[i];
        for (int b = 0; b < 8; b++) {
            crc = (crc >> 1) ^ (0xEDB88320 & (uint32_t)(-(int32_t)(crc & 1)));
        }
    }
    return ~crc;
}

static uint32_t read_u32_le(const uint8_t *p)
{
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

bool cam_settings_parse(const uint8_t *buf, size_t size, cam_settings_t *out)
{
    cam_settings_t parsed;
    memset(&parsed, 0, sizeof(parsed));
    memset(out, 0, sizeof(*out));

    if (buf == NULL || size < MIN_BLOCK_SIZE || memcmp(buf, MAGIC, sizeof(MAGIC)) != 0) {
        return false;
    }

    char *const texts[3] = { parsed.ssid, parsed.pass, parsed.ip };
    const size_t max_len[3] = { CAM_SETTINGS_SSID_MAX, CAM_SETTINGS_PASS_MAX, CAM_SETTINGS_IP_MAX };

    size_t pos = 12;
    for (int f = 0; f < 3; f++) {
        if (pos + 1 > size) {
            return false;
        }
        size_t len = buf[pos++];
        /* Keep room for the checksum after the last text. */
        if (len > max_len[f] || pos + len + 4 > size) {
            return false;
        }
        /* A text must not contain a zero byte: it would be cut short silently. */
        if (memchr(buf + pos, 0, len) != NULL) {
            return false;
        }
        memcpy(texts[f], buf + pos, len);
        texts[f][len] = '\0';
        pos += len;
    }

    if (pos + 4 > size || cam_settings_crc32(buf, pos) != read_u32_le(buf + pos)) {
        return false;
    }

    parsed.id = read_u32_le(buf + 8);
    *out = parsed;
    return true;
}
