#!/bin/bash
# Builds both firmware variants and copies them into ../docs/flasher/firmware,
# where the web flasher and the script flasher both read them.
# Needs ESP-IDF v5.5.x set up in this shell first:   . $IDF_PATH/export.sh
#
# When the version changes, change VERSION here, PROJECT_VER in CMakeLists.txt,
# CAM_FW_VERSION in main/cam_update.h, and the "version" and "path" entries in
# ../docs/flasher/manifest.json to match (tests/firmware checks that they do).
set -e
cd "$(dirname "$0")"
VERSION=0.3

if ! command -v idf.py >/dev/null 2>&1; then
  echo "idf.py not found. Run '. \$IDF_PATH/export.sh' first (ESP-IDF v5.5.x)."
  exit 1
fi

# rev3: ESP32-P4 chip revision v3.0 and newer
idf.py -B build_rev3 -D SDKCONFIG=build_rev3/sdkconfig -D IDF_TARGET=esp32p4 build

# rev1: ESP32-P4 chip revisions older than v3.0
idf.py -B build_rev1 -D SDKCONFIG=build_rev1/sdkconfig -D IDF_TARGET=esp32p4 \
       -D "SDKCONFIG_DEFAULTS=sdkconfig.defaults;sdkconfig.rev1" build

for v in rev3 rev1; do
  out=../docs/flasher/firmware/cnccam-$VERSION/ESP32-P4-$v
  mkdir -p "$out"
  cp build_$v/bootloader/bootloader.bin           "$out/bootloader.bin"
  cp build_$v/partition_table/partition-table.bin "$out/partitions.bin"
  cp build_$v/cnc_cam.bin                         "$out/app.bin"
  cp build_$v/ota_data_initial.bin                "$out/otadata.bin"
done
echo "Done. Firmware copied to ../docs/flasher/firmware/cnccam-$VERSION"
