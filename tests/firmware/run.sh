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

echo
if [ "$fails" -eq 0 ]; then echo "All settings block checks passed."; else echo "$fails check(s) FAILED."; exit 1; fi
