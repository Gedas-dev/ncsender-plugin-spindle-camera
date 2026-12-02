#!/bin/bash
# CNC camera: flash the firmware onto the Waveshare ESP32-P4 board.
#
# macOS: double-click this file, or run it from Terminal:   ./flash.command
# Extra options are passed on, for example:                 ./flash.command --log 30
#
# The first run creates a private Python environment in this folder (.venv) and
# installs two small tools into it. Nothing is installed system-wide.

set -e
cd "$(dirname "$0")"

if ! command -v python3 >/dev/null 2>&1; then
  echo "Python 3 is needed but was not found."
  echo "On macOS, run this once in Terminal and follow the prompt:  xcode-select --install"
  exit 1
fi

if [ ! -x .venv/bin/python ]; then
  echo "First run: setting up the flashing tools (about a minute) ..."
  python3 -m venv .venv
  .venv/bin/python -m pip install --quiet --upgrade pip
  .venv/bin/python -m pip install --quiet -r requirements.txt
fi

exec .venv/bin/python flash_camera.py "$@"
