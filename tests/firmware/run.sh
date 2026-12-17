#!/bin/bash
# Checks that the settings block means the same thing everywhere:
#   - the web flasher (JavaScript) and the script flasher (Python) build
#     byte-identical blocks, and
#   - the firmware's parser (C, compiled for this PC) reads back what was typed
#     and rejects damaged or empty blocks.
# Needs: gcc (or cc), node, python3.
set -e
cd "$(dirname "$0")"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

${CC:-cc} -std=c11 -Wall -Wextra -Werror -I ../../firmware/main -o "$tmp/parse" parse_block.c ../../firmware/main/cam_settings.c

hex() { printf '%s' "$1" | od -An -tx1 | tr -d ' \n'; }
fails=0
check() {  # name, got, want
  if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1"; echo "  got:  $2"; echo "  want: $3"; fails=$((fails + 1)); fi
}

n=0
case_ok() {  # id ssid pass ip
  n=$((n + 1))
  node make_block.mjs "$tmp/js.bin" "$1" "$2" "$3" "$4"
  python3 make_block.py "$tmp/py.bin" "$1" "$2" "$3" "$4"
  if cmp -s "$tmp/js.bin" "$tmp/py.bin"; then echo "ok   case $n: JavaScript and Python blocks are identical"; else echo "FAIL case $n: JavaScript and Python blocks differ"; fails=$((fails + 1)); fi
  check "case $n: block is 4096 bytes" "$(wc -c < "$tmp/js.bin" | tr -d ' ')" "4096"
  want=$(printf 'ok=1\nid=%s\nssid=%s\npass=%s\nip=%s' "$1" "$(hex "$2")" "$(hex "$3")" "$(hex "$4")")
  check "case $n: firmware reads back what was typed" "$("$tmp/parse" "$tmp/js.bin")" "$want"
}

case_ok 1          "MyWifi"                           "password123"   ""
case_ok 4294967295 "Shop WiFi 2.4"                    "p@ss,word \"x\" 12" "192.168.1.60"
case_ok 7          "open-network"                     ""              ""
case_ok 123456     "Café Ünïcödé 网络"                 "pässwörd-密码-1" "10.0.0.250"
case_ok 99         "12345678901234567890123456789012" "1234567890123456789012345678901234567890123456789012345678901234" "255.255.255.255"
case_ok 5          ""                                 ""              ""

# A damaged block must be rejected: change one byte of the Wi-Fi name.
node make_block.mjs "$tmp/bad.bin" 1 "MyWifi" "password123" ""
printf 'X' | dd of="$tmp/bad.bin" bs=1 seek=14 conv=notrunc status=none
check "damaged block is rejected" "$("$tmp/parse" "$tmp/bad.bin")" "ok=0"

# An erased sector (what --no-wifi writes, and a never-flashed board) must be rejected.
python3 -c "import sys; sys.stdout.buffer.write(b'\xff' * 4096)" > "$tmp/blank.bin"
check "erased sector is rejected" "$("$tmp/parse" "$tmp/blank.bin")" "ok=0"

# A Vacuum Gauge block must not be mistaken for a camera block.
python3 -c "import sys; sys.stdout.buffer.write(b'VGCFG2\x00\x00' + b'\x00' * 20 + b'\xff' * 4068)" > "$tmp/other.bin"
check "another project's block is rejected" "$("$tmp/parse" "$tmp/other.bin")" "ok=0"

# A cut-off file must be rejected, not read past its end.
node make_block.mjs "$tmp/full.bin" 1 "MyWifi" "password123" ""
head -c 20 "$tmp/full.bin" > "$tmp/short.bin"
check "cut-off block is rejected" "$("$tmp/parse" "$tmp/short.bin")" "ok=0"

# ---- Firmware update over Wi-Fi: the checks the camera makes before it takes a file ----
${CC:-cc} -std=c11 -Wall -Wextra -Werror -I ../../firmware/main -o "$tmp/upd" update_check.c ../../firmware/main/cam_update_check.c

# Who may start an update: no Origin (a script), or a page on this network. Never a page on the internet.
for o in - "http://localhost:8090" "http://127.0.0.1:8090" "http://cnc-cam.local" "http://CNC-CAM.local" "http://shop-pc:8090" \
         "http://192.168.1.50:8090" "http://10.0.0.7" "http://172.16.0.1" "http://172.31.255.255:81" "http://169.254.3.4" "http://100.100.1.2:8090" \
         "https://ncsender.lan" "http://box.home.arpa" "http://[::1]:8090" "http://[fe80::1]" "http://[fd12:3456::1]:8090" "http://app.localhost:3000"; do
  check "update allowed from $o" "$("$tmp/upd" origin "$o")" "local=1"
done
for o in "https://gedas-dev.github.io" "http://example.com" "https://evil.example/local" "http://8.8.8.8" "http://172.32.0.1" "http://172.15.0.1" \
         "http://192.169.1.1" "http://11.0.0.1" "http://100.128.0.1" "http://1.2.3" "http://192.168.1" "http://192.168.1.50.evil.com" "http://999.1.1.1" \
         "http://local.evil.com" "http://cnc-cam.local.evil.com" "http://localhost.evil.com" "null" "file://" "chrome-extension://abc" "" \
         "http://" "http://:8090" "http://[2001:db8::1]" "http://[::1" "ftp://192.168.1.5" "http://192.168.1.5@evil.com" \
         "http://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.local"; do
  want="local=0"; [ -z "$o" ] && want="local=1"      # an empty Origin is the same as none
  check "update refused from '$o'" "$("$tmp/upd" origin "$o")" "$want"
done

# The real firmware files: each is taken by its own chip revisions and refused by the other.
fw=../../docs/flasher/firmware
latest=$(sed -n 's/^VERSION=//p' ../../firmware/build.sh)
MAX=4194304
for dir in "$fw"/cnccam-*/; do
  v=$(basename "$dir")
  check "$v rev3 file on a v3.1 chip" "$("$tmp/upd" head "$dir/ESP32-P4-rev3/app.bin" $MAX 301 | cut -d' ' -f1,3-)" "ok project=cnc_cam min=300 max=399"
  check "$v rev1 file on a v1.3 chip" "$("$tmp/upd" head "$dir/ESP32-P4-rev1/app.bin" $MAX 103 | cut -d' ' -f1,3-)" "ok project=cnc_cam min=0 max=199"
  check "$v rev3 file on a v1.3 chip is refused" "$("$tmp/upd" head "$dir/ESP32-P4-rev3/app.bin" $MAX 103)" "refused: This firmware is for a newer chip revision than this camera has. Use the other file (for chip revisions older than v3.0)."
  check "$v rev1 file on a v3.0 chip is refused" "$("$tmp/upd" head "$dir/ESP32-P4-rev1/app.bin" $MAX 300)" "refused: This firmware is for an older chip revision than this camera has. Use the other file (for chip revision v3.0 or newer)."
done
app="$fw/cnccam-$latest/ESP32-P4-rev3/app.bin"
check "the newest firmware file carries its version" "$("$tmp/upd" head "$app" $MAX 300 | cut -d' ' -f2)" "version=$latest"
check "a file larger than the slot is refused" "$("$tmp/upd" head "$app" 1000000 300)" "refused: The file is larger than the space for firmware on the camera."
check "firmware of another project is refused" "$("$tmp/upd" head "$app" $MAX 300 vacuum_gauge)" "refused: This firmware is for another device, not the CNC spindle camera."
check "a project name that only starts the same is refused" "$("$tmp/upd" head "$app" $MAX 300 cnc_ca)" "refused: This firmware is for another device, not the CNC spindle camera."
check "the bootloader is not taken as firmware" "$("$tmp/upd" head "$fw/cnccam-$latest/ESP32-P4-rev3/bootloader.bin" $MAX 300)" "refused: This is not a firmware file. Use the file named app.bin."
check "the partition table is not taken as firmware" "$("$tmp/upd" head "$fw/cnccam-$latest/ESP32-P4-rev3/partitions.bin" $MAX 300)" "refused: This is not a firmware file. Use the file named app.bin."
: > "$tmp/empty.bin"
check "an empty file is refused" "$("$tmp/upd" head "$tmp/empty.bin" $MAX 300)" "refused: The file is empty."
head -c 100 "$app" > "$tmp/cut.bin"
check "a file cut off in its head is refused" "$("$tmp/upd" head "$tmp/cut.bin" $MAX 300)" "refused: This is not a firmware file (it is too small)."
head -c 4096 /dev/urandom > "$tmp/noise.bin"; printf '\000' | dd of="$tmp/noise.bin" bs=1 seek=0 conv=notrunc status=none
check "random bytes are refused" "$("$tmp/upd" head "$tmp/noise.bin" $MAX 300)" "refused: This is not a firmware file. Use the file named app.bin."
cp "$app" "$tmp/chip.bin"; printf '\011' | dd of="$tmp/chip.bin" bs=1 seek=12 conv=notrunc status=none
check "firmware for another kind of chip is refused" "$("$tmp/upd" head "$tmp/chip.bin" $MAX 300)" "refused: This firmware is for another kind of chip, not the ESP32-P4."
printf '<html><body>Not Found</body></html>' > "$tmp/page.bin"
check "a web page saved as app.bin is refused" "$("$tmp/upd" head "$tmp/page.bin" $MAX 300)" "refused: This is not a firmware file (it is too small)."

# The ESP32-S3 build (Waveshare ESP32-S3-CAM-OV5640): the same checks, compiled the way that firmware is.
${CC:-cc} -std=c11 -Wall -Wextra -Werror -DCONFIG_IDF_TARGET_ESP32S3=1 -I ../../firmware/main -o "$tmp/upd_s3" update_check.c ../../firmware/main/cam_update_check.c
s3app="$fw/cnccam-$latest/ESP32-S3/app.bin"
check "the S3 file is taken by an S3 camera (chip v0.2)" "$("$tmp/upd_s3" head "$s3app" $MAX 2 | cut -d' ' -f1,2,3)" "ok version=$latest project=cnc_cam"
check "the S3 file is refused by a P4 camera" "$("$tmp/upd" head "$s3app" $MAX 300)" "refused: This firmware is for another kind of chip, not the ESP32-P4."
check "a P4 file is refused by an S3 camera" "$("$tmp/upd_s3" head "$app" $MAX 2)" "refused: This firmware is for another kind of chip, not the ESP32-S3."
check "the S3 file says it runs on every S3 chip revision" "$("$tmp/upd_s3" head "$s3app" $MAX 0 | cut -d' ' -f4,5)" "min=0 max=99"
check "the S3 build in the flasher list: addresses, files, settings block" "$(node -e '
  const m = require("../../docs/flasher/manifest.json").firmwares[0], csv = require("fs").readFileSync("../../firmware/partitions.csv", "utf8");
  const at = (name) => parseInt(new RegExp("^" + name + ",[^,]*,[^,]*,\\s*(0x[0-9a-fA-F]+)", "m").exec(csv)[1], 16);
  const b = m.builds["ESP32-S3"], v = b.variants[0], p = Object.fromEntries(v.parts.map((x) => [x.path.split("/").pop(), x.address]));
  const o = require("fs").readFileSync("../../docs/flasher/firmware/cnccam-" + m.version + "/ESP32-S3/otadata.bin");
  console.log(b.variants.length, v.id, b.settingsAddress === at("camcfg"), p["bootloader.bin"] === 0, p["partitions.bin"] === 0x8000, p["app.bin"] === at("ota_0"), p["otadata.bin"] === at("otadata"),
    v.parts.every((x) => x.path.includes("cnccam-" + m.version + "/ESP32-S3/") && require("fs").existsSync("../../docs/flasher/" + x.path)), o.length === 8192 && o.every((x) => x === 0xff));')" "1 s3 true true true true true true true"
check "the S3 bootloader and partition table are for the ESP32-S3" "$(od -An -tx1 -j12 -N2 "$fw/cnccam-$latest/ESP32-S3/bootloader.bin" | tr -d ' ') $(cmp -s "$fw/cnccam-$latest/ESP32-S3/partitions.bin" "$fw/cnccam-$latest/ESP32-P4-rev3/partitions.bin" && echo same-table)" "0900 same-table"

# One version everywhere, and the flasher writes what the partition table expects.
check "the version in CMakeLists.txt is the version in build.sh" "$(sed -n 's/^set(PROJECT_VER "\(.*\)")$/\1/p' ../../firmware/CMakeLists.txt)" "$latest"
check "the version in cam_update.h is the version in build.sh" "$(sed -n 's/^#define CAM_FW_VERSION "\(.*\)"$/\1/p' ../../firmware/main/cam_update.h)" "$latest"
check "the flasher's newest firmware is that version, with the right addresses" "$(node -e '
  const m = require("../../docs/flasher/manifest.json").firmwares[0], csv = require("fs").readFileSync("../../firmware/partitions.csv", "utf8");
  const at = (name) => parseInt(new RegExp("^" + name + ",[^,]*,[^,]*,\\s*(0x[0-9a-fA-F]+)", "m").exec(csv)[1], 16);
  const b = m.builds["ESP32-P4"], out = [m.version, b.settingsAddress === at("camcfg")];
  for (const v of b.variants) { const p = Object.fromEntries(v.parts.map((x) => [x.path.split("/").pop(), x.address])); out.push(v.id, p["app.bin"] === at("ota_0"), p["otadata.bin"] === at("otadata"), p["partitions.bin"] === 0x8000, p["bootloader.bin"] === 0x2000, v.parts.every((x) => x.path.includes("cnccam-" + m.version + "/") && require("fs").existsSync("../../docs/flasher/" + x.path))); }
  console.log(out.join(" "));')" "$latest true rev3 true true true true true rev1 true true true true true"
check "the blank otadata the flasher writes is the size of its partition, all erased" "$(node -e '
  const fs = require("fs"); const out = [];
  for (const v of ["rev3", "rev1"]) { const b = fs.readFileSync("../../docs/flasher/firmware/cnccam-'"$latest"'/ESP32-P4-" + v + "/otadata.bin"); out.push(b.length, b.every((x) => x === 0xff)); }
  console.log(out.join(" "));')" "8192 true 8192 true"
check "the firmware slots do not overlap and fit the 16 MB flash" "$(node -e '
  const rows = require("fs").readFileSync("../../firmware/partitions.csv", "utf8").split("\n").filter((l) => l && l[0] !== "#").map((l) => l.split(",").map((x) => x.trim()));
  const size = (s) => /M$/.test(s) ? parseInt(s) * 1048576 : parseInt(s, 16);
  const p = rows.map((r) => ({ name: r[0], type: r[1], at: parseInt(r[3], 16), end: parseInt(r[3], 16) + size(r[4]) })).sort((a, b) => a.at - b.at);
  let ok = p[0].at >= 0x9000 && p[p.length - 1].end <= 16 * 1048576;
  for (let i = 1; i < p.length; i++) ok = ok && p[i].at >= p[i - 1].end;
  ok = ok && p.filter((x) => x.type === "app").every((x) => x.at % 0x10000 === 0);
  console.log(ok, p.filter((x) => x.type === "app").map((x) => x.name + "=" + (x.end - x.at)).join(" "));')" "true ota_0=4194304 ota_1=4194304"

# The camera rests when nobody watches: its power code, run on this PC against a fake video driver.
sed -n '/power saving begin/,/power saving end/p' ../../firmware/main/simple_video_server_example.c > "$tmp/power_block.inc"
${CC:-cc} -std=c11 -Wall -Wextra -Werror -Wno-unused-function -DCAM_REST_AFTER_S="$(sed -n 's/^#define CAM_REST_AFTER_S *\([0-9]*\).*/\1/p' ../../firmware/main/cam_power.h)" -I "$tmp" -o "$tmp/power" power.c
if "$tmp/power" > "$tmp/power.out"; then grep '^ok' "$tmp/power.out"; else cat "$tmp/power.out"; fails=$((fails + 1)); fi
check "the camera rests after the time cam_power.h names, as the README says" "$(sed -n 's/^#define CAM_REST_AFTER_S *\([0-9]*\).*/\1/p' ../../firmware/main/cam_power.h) $(grep -c 'needed a picture for 20 seconds' ../../firmware/README.md)" "20 1"

# A snapshot while the live picture runs is one frame, and every buffer goes back to the camera.
sed -n '/snapshot begin/,/snapshot end/p' ../../firmware/main/simple_video_server_example.c > "$tmp/snapshot_block.inc"
${CC:-cc} -std=gnu11 -Wall -Wextra -Werror -Wno-unused-function -pthread -I "$tmp" -o "$tmp/snapshot" snapshot.c
if "$tmp/snapshot" > "$tmp/snapshot.out"; then cat "$tmp/snapshot.out"; else cat "$tmp/snapshot.out"; fails=$((fails + 1)); fi
# WiFi: an attempt that cannot start is tried again.
sed -n '/reconnect begin/,/reconnect end/p' ../../firmware/main/cam_wifi.c > "$tmp/reconnect_block.inc"
${CC:-cc} -std=gnu11 -Wall -Wextra -Werror -I "$tmp" -o "$tmp/reconnect" reconnect.c
if "$tmp/reconnect" > "$tmp/reconnect.out"; then cat "$tmp/reconnect.out"; else cat "$tmp/reconnect.out"; fails=$((fails + 1)); fi

# Autofocus: the firmware's focus code against a fake OV5640 that needs the real focus program.
mkdir -p "$tmp/fx/freertos" "$tmp/fx/driver"
cat > "$tmp/fx/sdkconfig.h" <<'FX'
#define CONFIG_IDF_TARGET_ESP32S3 1
#define CONFIG_EXAMPLE_DVP_SCCB_PORT 0
#define CONFIG_EXAMPLE_DVP_SCCB_FREQ 100000
FX
cat > "$tmp/fx/freertos/FreeRTOS.h" <<'FX'
typedef void *TaskHandle_t;
#define pdMS_TO_TICKS(ms) (ms)
#define portMAX_DELAY 0
#define pdPASS 1
#define eSetBits 0
#define vTaskDelay(ms) fx_delay(ms)
#define xTaskNotifyWait(a, b, note, d) fx_notify_wait(note)
#define xTaskNotify(t, bits, how) fx_notify(bits)
#define xTaskCreate(fn, name, stack, arg, prio, handle) (*(handle) = (void *)1, fx_task_create(fn))
FX
: > "$tmp/fx/freertos/task.h"
cat > "$tmp/fx/freertos/semphr.h" <<'FX'
typedef void *SemaphoreHandle_t;
#define pdTRUE 1
#define xSemaphoreCreateMutex() ((void *)1)
#define xSemaphoreTake(s, wait) fx_take(wait)
#define xSemaphoreGive(s) ((void)(s))
FX
: > "$tmp/fx/_unused"
cat > "$tmp/fx/esp_log.h" <<'FX'
#define ESP_LOGW(tag, ...) ((void)(tag))
#define ESP_LOGI(tag, ...) ((void)(tag))
FX
cat > "$tmp/fx/esp_err.h" <<'FX'
#define ESP_OK 0
FX
cat > "$tmp/fx/driver/i2c_master.h" <<'FX'
typedef void *i2c_master_bus_handle_t; typedef void *i2c_master_dev_handle_t;
typedef struct { int dev_addr_length, device_address, scl_speed_hz; } i2c_device_config_t;
#define I2C_ADDR_BIT_LEN_7 0
#define i2c_master_get_bus_handle(port, bus) (*(bus) = (void *)1, 0)
#define i2c_master_bus_add_device(bus, cfg, dev) ((cfg)->device_address == 0x3C ? (*(dev) = (void *)1, 0) : -1)
#define i2c_master_transmit(dev, d, n, ms) fx_tx(d, n)
#define i2c_master_transmit_receive(dev, d, n, out, m, ms) fx_txrx(d, out)
FX
cat > "$tmp/fx/esp_http_server.h" <<'FX'
typedef struct { const char *query; } httpd_req_t; typedef void *httpd_handle_t;
typedef struct { const char *uri; int method; esp_err_t (*handler)(httpd_req_t *); void *user_ctx; } httpd_uri_t;
#define HTTP_GET 0
static char reply[256];
static size_t httpd_req_get_url_query_len(httpd_req_t *r) { return strlen(r->query); }
static esp_err_t httpd_req_get_url_query_str(httpd_req_t *r, char *out, size_t n) { if (strlen(r->query) >= n) return -1; strcpy(out, r->query); return 0; }
static esp_err_t httpd_query_key_value(const char *q, const char *key, char *out, size_t n) { size_t k = strlen(key); if (strncmp(q, key, k) || q[k] != '=' || strlen(q + k + 1) >= n) return -1; strcpy(out, q + k + 1); return 0; }
static void httpd_resp_set_type(httpd_req_t *r, const char *t) { (void)r; (void)t; }
static void httpd_resp_set_hdr(httpd_req_t *r, const char *a, const char *b) { (void)r; (void)a; (void)b; }
static esp_err_t httpd_resp_sendstr(httpd_req_t *r, const char *s) { (void)r; strncpy(reply, s, sizeof(reply) - 1); return 0; }
static esp_err_t httpd_register_uri_handler(httpd_handle_t h, const httpd_uri_t *u) { (void)h; (void)u; return 0; }
FX
cat > "$tmp/af.S" <<'FX'
.data
.globl _binary_ov5640_autofocus_bin_start
.globl _binary_ov5640_autofocus_bin_end
_binary_ov5640_autofocus_bin_start:
.incbin "ov5640_autofocus.bin"
_binary_ov5640_autofocus_bin_end:
.byte 0
#ifdef __linux__
.section .note.GNU-stack,"",%progbits
#endif
FX
(cd ../../firmware/main/ov5640_af && ${CC:-cc} -c -o "$tmp/af.o" "$tmp/af.S")
if ${CC:-cc} -std=gnu11 -Wall -Wextra -Werror -Wno-unused-function -Wno-unused-variable -I "$tmp/fx" -I ../../firmware/main -o "$tmp/focus" focus.c "$tmp/af.o" && "$tmp/focus" > "$tmp/focus.out"; then cat "$tmp/focus.out"; else cat "$tmp/focus.out" 2>/dev/null; echo "FAIL focus checks"; fails=$((fails + 1)); fi
check "the focus program is the 4077-byte file, with its licence note beside it" "$(wc -c < ../../firmware/main/ov5640_af/ov5640_autofocus.bin | tr -d ' ') $(ls ../../firmware/main/ov5640_af | tr '\n' ' ')" "4077 LICENSE.GPL-2.0-only.txt README.md ov5640_autofocus.bin "
check "the P4 firmware has no focus program in it, the S3 one has" "$(for v in ESP32-P4-rev3 ESP32-P4-rev1 ESP32-S3; do python3 -c "import sys;print(int(open(sys.argv[2],'rb').read()[:64] in open(sys.argv[1],'rb').read()))" "$fw/cnccam-$latest/$v/app.bin" ../../firmware/main/ov5640_af/ov5640_autofocus.bin; done | tr '\n' ' ')" "0 0 1 "

# What the firmware README promises is what the code does.
check "new firmware has 2 minutes to get on the network, as the README says" "$(sed -n 's/^#define CONFIRM_WAIT_S *\([0-9]*\).*/\1/p' ../../firmware/main/cam_update.c) $(grep -c 'does not get on the network within 2 minutes' ../../firmware/README.md)" "120 1"
check "the update needs the header the README names" "$(grep -c '#define UPDATE_HEADER       "X-CncCam-Update"' ../../firmware/main/cam_update.c) $(grep -c 'curl -H "X-CncCam-Update: 1" --data-binary @app.bin http://cnc-cam.local/api/update' ../../firmware/README.md)" "1 1"

echo
if [ "$fails" -eq 0 ]; then echo "All firmware checks passed."; else echo "$fails check(s) FAILED."; exit 1; fi
