#!/usr/bin/env python3
"""
CNC camera flasher (script version) for the Waveshare ESP32-P4-Module-DEV-KIT.

This does the same job as the web flasher in docs/flasher, from a terminal.
It uses the same firmware files and writes the same settings block.

What it does, in order:
  1. Finds the board on a USB serial port.
  2. Reads the chip revision and picks the matching firmware build.
  3. Asks for the Wi-Fi name and password ON THIS COMPUTER and writes them to
     the board (they are never sent anywhere else and are not kept on disk).
  4. Writes the firmware.

Run it through flash.command (macOS/Linux), which sets up the Python packages
it needs (esptool and pyserial).

Useful options:
  --wifi-only   change the stored Wi-Fi details, leave firmware alone
  --no-wifi     flash without Wi-Fi details (board starts its own access point)
  --log 30      after flashing, print the board's log for 30 seconds
  --log-only    restart the board and print its log; write nothing
  --port NAME   use this serial port instead of auto-detecting
  --dry-run     show what would be done, touch nothing
"""
import argparse
import getpass
import glob
import json
import os
import re
import secrets
import struct
import subprocess
import sys
import tempfile
import time
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
# One copy of the firmware, shared with the web flasher.
WEB_FLASHER_DIR = os.path.normpath(os.path.join(HERE, "..", "docs", "flasher"))
MANIFEST = os.path.join(WEB_FLASHER_DIR, "manifest.json")

CHIP = "esp32p4"
CHIP_FAMILY = "ESP32-P4"      # the name used in manifest.json
BAUD = 460800

SETTINGS_BLOCK_SIZE = 4096
SETTINGS_MAGIC = b"CCCFG1\x00\x00"


def say(msg=""):
    print(msg, flush=True)


def fail(msg):
    say("")
    say("ERROR: " + msg)
    sys.exit(1)


# ----- settings block (same layout as docs/flasher/settings-block.js) -----

def check_settings(ssid, password, ip):
    """Returns a problem as text, or '' when the settings can be used."""
    if not ssid:
        return "Type the Wi-Fi name, or leave the other fields empty too." if (password or ip) else ""
    if len(ssid.encode()) > 32:
        return "The Wi-Fi name is too long (32 characters at most)."
    if len(password.encode()) > 64:
        return "The Wi-Fi password is too long (64 characters at most)."
    if password and len(password.encode()) < 8:
        return "A Wi-Fi password has at least 8 characters."
    if ip:
        m = re.fullmatch(r"(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})", ip)
        if not m or any(int(n) > 255 for n in m.groups()):
            return "The fixed address is not valid. Use four numbers, for example 192.168.1.60, or leave it empty."
    return ""


def build_settings_block(ssid, password, ip, block_id=None):
    """One flash sector: magic, id, three texts, CRC-32; the rest is 0xFF."""
    if block_id is None:
        block_id = secrets.randbits(32)
    body = bytearray(SETTINGS_MAGIC)
    body += struct.pack("<I", block_id & 0xFFFFFFFF)
    for text in (ssid, password, ip or ""):
        raw = text.encode()
        body.append(len(raw))
        body += raw
    body += struct.pack("<I", zlib.crc32(bytes(body)) & 0xFFFFFFFF)
    return bytes(body) + b"\xff" * (SETTINGS_BLOCK_SIZE - len(body))


def blank_settings_block():
    """An erased sector: the camera finds no settings and starts its own access point."""
    return b"\xff" * SETTINGS_BLOCK_SIZE


# ----- firmware list (same manifest as the web flasher) -----

def load_build():
    if not os.path.isfile(MANIFEST):
        fail("Firmware list not found: " + MANIFEST)
    with open(MANIFEST) as f:
        manifest = json.load(f)
    firmware = manifest["firmwares"][0]
    build = firmware["builds"].get(CHIP_FAMILY)
    if not build:
        fail("The firmware list has no build for " + CHIP_FAMILY + ".")
    return firmware, build


def variant_for_revision(build, revision):
    """revision is a number such as 301 for v3.1. Returns None when no build fits."""
    for v in build.get("variants", []):
        if v["minRevision"] <= revision <= v["maxRevision"]:
            return v
    return None


def variant_files(variant):
    files = []
    for part in variant["parts"]:
        path = os.path.join(WEB_FLASHER_DIR, part["path"])
        if not os.path.isfile(path):
            fail("Firmware file missing: " + path)
        files.append((part["address"], path))
    return files


# ----- serial port and chip -----

def find_ports():
    """Serial ports that could be the board, most likely first."""
    patterns = [
        "/dev/cu.usbmodem*", "/dev/cu.wchusbserial*", "/dev/cu.usbserial*",
        "/dev/cu.SLAB_USBtoUART*",                 # macOS
        "/dev/ttyACM*", "/dev/ttyUSB*",            # Linux
    ]
    ports = []
    for pat in patterns:
        for p in sorted(glob.glob(pat)):
            if p not in ports:
                ports.append(p)
    if not ports:
        try:
            from serial.tools import list_ports
            ports = [p.device for p in list_ports.comports()
                     if "bluetooth" not in p.device.lower()]
        except Exception:
            pass
    return ports


def choose_port(requested):
    if requested:
        return requested
    ports = find_ports()
    if not ports:
        fail("No USB serial port found.\n"
             "  - Plug the USB-C cable into the board's port marked UART.\n"
             "  - Use a data cable (some USB-C cables only charge).\n"
             "  - Then run this again.")
    if len(ports) == 1:
        say("Found the board on " + ports[0])
        return ports[0]
    say("More than one serial port found:")
    for i, p in enumerate(ports, 1):
        say("  %d) %s" % (i, p))
    while True:
        ans = input("Which one is the board? [1-%d]: " % len(ports)).strip()
        if ans.isdigit() and 1 <= int(ans) <= len(ports):
            return ports[int(ans) - 1]


def run_esptool(args, capture=False):
    cmd = [sys.executable, "-m", "esptool"] + args
    if capture:
        return subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    return subprocess.run(cmd)


def parse_revision(text):
    """Returns the revision as a number (v3.1 -> 301) from esptool output, or None."""
    m = re.search(r"revision v(\d+)\.(\d+)", text)
    return int(m.group(1)) * 100 + int(m.group(2)) if m else None


def detect_variant(port, build):
    say("Reading chip revision ...")
    res = run_esptool(["--chip", CHIP, "-p", port, "chip_id"], capture=True)
    revision = parse_revision(res.stdout or "")
    if res.returncode != 0 or revision is None:
        say(res.stdout or "")
        fail("Could not talk to the board on %s.\n"
             "  Hold the BOOT button, press and release RESET, release BOOT, then run this again." % port)
    variant = variant_for_revision(build, revision)
    if variant is None:
        fail("ESP32-P4 revision v%d.%d is not supported by this firmware." % divmod(revision, 100))
    say("Chip is ESP32-P4 revision v%d.%d -> using the build for %s"
        % (revision // 100, revision % 100, variant["label"]))
    return variant


# ----- asking for the settings -----

def ask_settings():
    say("")
    say("Wi-Fi for the camera (2.4 GHz networks only).")
    say("These details stay on this computer and on the board.")
    while True:
        ssid = input("  Wi-Fi name: ").strip()
        if not ssid:
            continue
        password = getpass.getpass("  Wi-Fi password (not shown while typing; empty for an open network): ")
        ip = input("  Fixed address (optional, for example 192.168.1.60; Enter to skip): ").strip()
        problem = check_settings(ssid, password, ip)
        if not problem:
            return ssid, password, ip
        say("  " + problem + " Try again.")


def show_log(port, seconds):
    try:
        import serial
    except ImportError:
        say("(pyserial is not available, cannot show the log)")
        return
    say("")
    say("--- board log for %d seconds (Ctrl-C to stop) ---" % seconds)
    try:
        with serial.Serial(port, 115200, timeout=0.2) as ser:
            # Leave the chip running: do not hold BOOT/RESET lines.
            ser.dtr = False
            ser.rts = False
            end = time.time() + seconds
            while time.time() < end:
                data = ser.read(4096)
                if data:
                    sys.stdout.write(data.decode("utf-8", "replace"))
                    sys.stdout.flush()
    except KeyboardInterrupt:
        pass
    except Exception as e:
        say("(could not read the log: %s)" % e)
    say("")
    say("--- end of log ---")


def main():
    ap = argparse.ArgumentParser(description="Flash the CNC camera firmware.")
    ap.add_argument("--port")
    ap.add_argument("--variant", choices=["rev1", "rev3"],
                    help="skip chip detection and use this firmware build")
    ap.add_argument("--wifi-only", action="store_true")
    ap.add_argument("--no-wifi", action="store_true")
    ap.add_argument("--log", type=int, default=0, metavar="SECONDS")
    ap.add_argument("--log-only", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    opts = ap.parse_args()

    if opts.wifi_only and opts.no_wifi:
        fail("--wifi-only and --no-wifi cannot be used together.")

    say("CNC camera flasher")
    say("==================")

    if opts.log_only:
        if opts.dry_run:
            say("Dry run: would restart the board and print its log.")
            return
        port = choose_port(opts.port)
        # Any esptool command restarts the board when it finishes.
        run_esptool(["--chip", CHIP, "-p", port, "--after", "hard_reset", "chip_id"], capture=True)
        show_log(port, opts.log or 30)
        return

    firmware, build = load_build()
    settings_address = build["settingsAddress"]

    def named_variant(name):
        for v in build["variants"]:
            if v["id"] == name:
                return v
        fail("The firmware list has no build named " + name + ".")

    if opts.dry_run:
        port = opts.port or "(auto-detect)"
        variant = named_variant(opts.variant or "rev3")
        say("Dry run: nothing will be written. Port: %s, build: %s" % (port, variant["id"]))
    else:
        port = choose_port(opts.port)
        variant = named_variant(opts.variant) if opts.variant else (
            None if opts.wifi_only else detect_variant(port, build))

    say("%s v%s" % (firmware["name"], firmware["version"]))
    files = [] if opts.wifi_only else variant_files(variant)

    settings_path = None
    ip = ""
    try:
        if opts.no_wifi:
            block = blank_settings_block()
        elif opts.dry_run:
            block = build_settings_block("example-network", "example-pass", "")
        else:
            ssid, password, ip = ask_settings()
            block = build_settings_block(ssid, password, ip)
        fd, settings_path = tempfile.mkstemp(suffix=".bin")
        with os.fdopen(fd, "wb") as f:
            f.write(block)
        files.append((settings_address, settings_path))

        cmd = ["--chip", CHIP, "-p", port, "-b", str(BAUD),
               "--before", "default_reset", "--after", "hard_reset",
               "write_flash", "--flash_mode", "keep", "--flash_freq", "keep", "--flash_size", "keep"]
        for address, path in sorted(files):
            cmd += [hex(address), path]

        if opts.dry_run:
            say("Would run: esptool " + " ".join(
                "<settings>" if a == settings_path else a for a in cmd))
            for address, path in sorted(files):
                say("  %-9s %8d bytes  %s" % (hex(address), os.path.getsize(path),
                    "<settings>" if path == settings_path else os.path.basename(path)))
            return

        say("")
        say("Writing to the board. Do not unplug it ...")
        res = run_esptool(cmd)
        if res.returncode != 0:
            fail("Writing failed. Check the cable, then hold BOOT, tap RESET, release BOOT and try again.")
    finally:
        if settings_path and os.path.exists(settings_path):
            os.remove(settings_path)

    say("")
    say("Done. The board has restarted.")
    if opts.no_wifi:
        say("No Wi-Fi details stored: join the Wi-Fi network 'CNC-CAM-SETUP' "
            "(password cnccam1234) and open http://192.168.4.1/")
    else:
        say("Give it about 20 seconds to join Wi-Fi, then open: http://%s/" % (ip or "cnc-cam.local"))
        say("If that does not open, run this again with  --log-only  to see the address it got.")

    if opts.log > 0:
        show_log(port, opts.log)


if __name__ == "__main__":
    main()
