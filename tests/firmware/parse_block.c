/* PC-side test helper: parses a settings block file with the firmware's own
 * parser and prints what it found. Texts are printed as hex so any byte is safe. */
#include <stdio.h>
#include <string.h>
#include "cam_settings.h"

static void print_hex(const char *name, const char *s)
{
    printf("%s=", name);
    for (size_t i = 0; i < strlen(s); i++) {
        printf("%02x", (unsigned char)s[i]);
    }
    printf("\n");
}

int main(int argc, char **argv)
{
    static unsigned char buf[CAM_SETTINGS_BLOCK_SIZE];
    if (argc != 2) {
        return 2;
    }
    FILE *f = fopen(argv[1], "rb");
    if (!f) {
        return 2;
    }
    size_t n = fread(buf, 1, sizeof(buf), f);
    fclose(f);

    cam_settings_t s;
    if (!cam_settings_parse(buf, n, &s)) {
        printf("ok=0\n");
        return 0;
    }
    printf("ok=1\nid=%u\n", (unsigned)s.id);
    print_hex("ssid", s.ssid);
    print_hex("pass", s.pass);
    print_hex("ip", s.ip);
    return 0;
}
