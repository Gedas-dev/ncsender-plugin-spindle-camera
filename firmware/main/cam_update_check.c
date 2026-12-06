/*
 * See cam_update_check.h. Plain C, no chip headers: the layout of a firmware
 * file is written out here (it is fixed by the ESP-IDF image format).
 *
 *   0    0xE9                     image magic
 *   12   chip id, 2 bytes         0x0012 = ESP32-P4, 0x0009 = ESP32-S3
 *   15   lowest chip revision, 2 bytes, major * 100 + minor
 *   17   highest chip revision, 2 bytes
 *   24   first segment header, 8 bytes
 *   32   application description: magic 0xABCD5432, then at +16 the version
 *        (32 bytes) and at +48 the project name (32 bytes)
 */
#include <string.h>
#include "cam_update_check.h"

#define IMAGE_MAGIC         0xE9
#define DESC_OFFSET         32
#define DESC_MAGIC          0xABCD5432u
#define DESC_VERSION        (DESC_OFFSET + 16)
#define DESC_PROJECT        (DESC_OFFSET + 48)

static unsigned le16(const uint8_t *p)
{
    return (unsigned)p[0] | ((unsigned)p[1] << 8);
}

static uint32_t le32(const uint8_t *p)
{
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

static char lower(char c)
{
    return (c >= 'A' && c <= 'Z') ? (char)(c - 'A' + 'a') : c;
}

static bool ends_with(const char *s, size_t len, const char *tail)
{
    size_t n = strlen(tail);
    return len > n && memcmp(s + len - n, tail, n) == 0;
}

/* One number of a dotted address, 0 to 255. Moves *p past it. -1 when there is none. */
static int octet(const char **p, const char *end)
{
    int v = 0, digits = 0;
    while (*p < end && **p >= '0' && **p <= '9' && digits < 4) {
        v = v * 10 + (**p - '0');
        (*p)++;
        digits++;
    }
    return (digits == 0 || digits > 3 || v > 255) ? -1 : v;
}

bool cam_update_origin_is_local(const char *origin)
{
    char host[80];
    size_t n = 0;
    const char *p;

    if (origin == NULL || origin[0] == '\0') {
        return true;                        /* not sent by a page of another site */
    }
    if (strncmp(origin, "http://", 7) == 0) {
        p = origin + 7;
    } else if (strncmp(origin, "https://", 8) == 0) {
        p = origin + 8;
    } else {
        return false;                       /* "null", file://, an extension ... */
    }

    if (*p == '[') {                        /* an IPv6 address: this device, link-local or unique-local */
        while (p[n] && p[n] != ']' && n < sizeof(host) - 1) {
            host[n] = lower(p[n]);
            n++;
        }
        host[n] = '\0';
        if (p[n] != ']') {
            return false;
        }
        return strcmp(host, "[::1") == 0 || strncmp(host, "[fe80:", 6) == 0 ||
               strncmp(host, "[fc", 3) == 0 || strncmp(host, "[fd", 3) == 0;
    }

    while (p[n] && p[n] != ':' && p[n] != '/' && n < sizeof(host) - 1) {
        host[n] = lower(p[n]);
        n++;
    }
    host[n] = '\0';
    if (n == 0 || (p[n] && p[n] != ':' && p[n] != '/')) {
        return false;                       /* empty or too long to judge */
    }

    /* A dotted address? Then only the private ranges count. */
    {
        const char *q = host, *end = host + n;
        int a = octet(&q, end), b = -1, c = -1, d = -1;
        if (a >= 0 && q < end && *q == '.') { q++; b = octet(&q, end); }
        if (b >= 0 && q < end && *q == '.') { q++; c = octet(&q, end); }
        if (c >= 0 && q < end && *q == '.') { q++; d = octet(&q, end); }
        if (d >= 0 && q == end) {
            return a == 10 || a == 127 || (a == 192 && b == 168) || (a == 172 && b >= 16 && b <= 31) ||
                   (a == 169 && b == 254) || (a == 100 && b >= 64 && b <= 127);
        }
        if (host[n - 1] >= '0' && host[n - 1] <= '9' && strspn(host, "0123456789.") == n) {
            return false;                   /* numbers and dots, but not an address */
        }
    }

    if (strcmp(host, "localhost") == 0 || ends_with(host, n, ".localhost") || ends_with(host, n, ".local") ||
        ends_with(host, n, ".lan") || ends_with(host, n, ".home.arpa")) {
        return true;
    }
    return strchr(host, '.') == NULL;       /* a plain name on this network, such as "shop-pc" */
}

static void copy_text(char *dst, const uint8_t *src)
{
    size_t i;
    for (i = 0; i < 32 && src[i] >= 0x20 && src[i] < 0x7f; i++) {
        dst[i] = (char)src[i];
    }
    dst[i] = '\0';
}

const char *cam_update_check_head(const uint8_t *buf, size_t len, size_t total, size_t max,
                                  const char *project, unsigned chip_revision, cam_update_head_t *head)
{
    if (head) {
        memset(head, 0, sizeof(*head));
    }
    if (total == 0) {
        return "The file is empty.";
    }
    if (total > max) {
        return "The file is larger than the space for firmware on the camera.";
    }
    if (buf == NULL || len < CAM_UPDATE_HEAD_BYTES || total < CAM_UPDATE_HEAD_BYTES) {
        return "This is not a firmware file (it is too small).";
    }
    if (buf[0] != IMAGE_MAGIC || le32(buf + DESC_OFFSET) != DESC_MAGIC) {
        return "This is not a firmware file. Use the file named app.bin.";
    }
    if (le16(buf + 12) != CAM_CHIP_ID) {
        return "This firmware is for another kind of chip, not the " CAM_CHIP_NAME ".";
    }
    if (head) {
        copy_text(head->version, buf + DESC_VERSION);
        copy_text(head->project, buf + DESC_PROJECT);
        head->min_revision = le16(buf + 15);
        head->max_revision = le16(buf + 17);
    }
    if (project == NULL || strncmp((const char *)(buf + DESC_PROJECT), project, 32) != 0 ||
        strlen(project) > 31 || buf[DESC_PROJECT + strlen(project)] != 0) {
        return "This firmware is for another device, not the CNC spindle camera.";
    }
#if CONFIG_IDF_TARGET_ESP32S3
    if (chip_revision < le16(buf + 15) || chip_revision > le16(buf + 17)) {
        return "This firmware is not for the chip revision this camera has.";
    }
#else
    if (chip_revision < le16(buf + 15)) {
        return "This firmware is for a newer chip revision than this camera has. Use the other file (for chip revisions older than v3.0).";
    }
    if (chip_revision > le16(buf + 17)) {
        return "This firmware is for an older chip revision than this camera has. Use the other file (for chip revision v3.0 or newer).";
    }
#endif
    return NULL;
}
