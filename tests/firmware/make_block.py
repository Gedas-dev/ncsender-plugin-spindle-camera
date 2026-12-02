"""Test helper: writes a settings block built by the script flasher's own code.
Usage: python3 make_block.py <out file> <id> <ssid> <pass> <ip>"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "flasher"))
import flash_camera

out, block_id, ssid, password, ip = sys.argv[1:6]
with open(out, "wb") as f:
    f.write(flash_camera.build_settings_block(ssid, password, ip, int(block_id)))
