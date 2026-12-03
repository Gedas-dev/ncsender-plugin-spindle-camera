/*
 * Runs the firmware's update checks (firmware/main/cam_update_check.c) on a PC.
 *
 *   update_check origin <origin>|-        -> local=1 or local=0   ("-" = no Origin header)
 *   update_check head <file> <max> <chip revision> [project]
 *                                         -> ok version=.. project=.. min=.. max=..
 *                                            or: refused: <sentence>
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "cam_update_check.h"

int main(int argc, char **argv)
{
    if (argc == 3 && strcmp(argv[1], "origin") == 0) {
        printf("local=%d\n", cam_update_origin_is_local(strcmp(argv[2], "-") == 0 ? NULL : argv[2]) ? 1 : 0);
        return 0;
    }
    if (argc >= 5 && strcmp(argv[1], "head") == 0) {
        static unsigned char buf[4096];
        cam_update_head_t head;
        const char *problem;
        size_t len, total;
        FILE *f = fopen(argv[2], "rb");
        if (!f) {
            printf("cannot open\n");
            return 2;
        }
        len = fread(buf, 1, sizeof(buf), f);
        fseek(f, 0, SEEK_END);
        total = (size_t)ftell(f);
        fclose(f);
        problem = cam_update_check_head(buf, len, total, (size_t)strtoul(argv[3], NULL, 10),
                                        argc > 5 ? argv[5] : "cnc_cam", (unsigned)strtoul(argv[4], NULL, 10), &head);
        if (problem) {
            printf("refused: %s\n", problem);
        } else {
            printf("ok version=%s project=%s min=%u max=%u\n", head.version, head.project, head.min_revision, head.max_revision);
        }
        return 0;
    }
    return 2;
}
