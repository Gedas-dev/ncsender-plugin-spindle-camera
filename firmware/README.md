# Camera firmware and flasher

The Wi-Fi camera for the [Spindle Camera plugin](../README.md): firmware, web flasher and script flasher.

- **Board:** Waveshare ESP32-P4-Module-DEV-KIT-A (ESP32-P4 + ESP32-C6)
- **Camera:** Raspberry Pi Camera (B), OV5647, manual focus
- **Picture:** 1920x1080, live MJPEG stream and JPEG snapshots over Wi-Fi
- **Cables at the spindle:** power only (USB-C, 5 V)

> **Status:** firmware 0.1 runs on a real camera. Firmware 0.2 (several viewers,
> picture settings) compiles for both chip revisions but has not run on a camera yet.

## Flash from your browser

**[Open the CNC Spindle Camera Flasher](https://gedas-dev.github.io/camflasher/)**
in Chrome or Edge on a computer.

1. Type your Wi-Fi name and password. A fixed address for the camera is optional.
2. Connect the board's USB-C port marked **UART** with a USB data cable.
3. Click **Connect**, pick the board's port, then click **Flash firmware**.

The settings are written to the board with the firmware. They stay in your
browser and are not sent anywhere else.

The page reads the chip revision and picks the right build by itself. There are
two builds because old (v0.x/v1.x) and new (v3.x) ESP32-P4 chips cannot run the
same image.

This is the same kind of flasher as the one in
[ncsender-plugin-vacuum-gauge](https://github.com/Gedas-dev/ncsender-plugin-vacuum-gauge).

### Run the flasher page on your own computer

The page also works from your own computer:

```
cd docs
python3 -m http.server 8000
```

Then open `http://localhost:8000/flasher/` in Chrome or Edge.

## Flash from a terminal

The script does the same job as the page, with the same firmware files.
You need a Mac or Linux computer with Python 3.

```
cd flasher
./flash.command
```

| Command | What it does |
|---|---|
| `./flash.command` | Flash firmware and write the Wi-Fi details |
| `./flash.command --wifi-only` | Change the Wi-Fi details only |
| `./flash.command --no-wifi` | Flash without Wi-Fi details (board starts its own access point) |
| `./flash.command --log-only` | Restart the board and print its log for 30 seconds |
| `./flash.command --log 30` | Flash, then print the log for 30 seconds |
| `./flash.command --dry-run` | Show what would be written, touch nothing |

## See the camera

About 20 seconds after flashing:

| What | Address |
|---|---|
| Web page with live view | `http://cnc-cam.local/` |
| Live video stream (MJPEG) | `http://cnc-cam.local:81/stream` |
| One snapshot (JPEG) | `http://cnc-cam.local/api/capture_image?source=0` |
| Picture settings (firmware 0.2) | `http://cnc-cam.local/api/picture` |
| Camera info (JSON) | `http://cnc-cam.local/api/get_camera_info` |

**Firmware 0.2**

- **Up to 4 viewers at the same time.** The first firmware (0.1) showed its video to one viewer and let the others wait. Every viewer gets every frame, so more viewers means a lower frame rate for all. A viewer that stops taking data is dropped after 3 seconds.
- **Picture settings, kept in the camera.** The OV5647 has no automatic white balance in this firmware, so under warm lamps the picture is yellow. `/api/picture` sets the red and blue gain, the exposure level and the brightness: `?red=1300&blue=1900&exposure=80&brightness=0&save=1` (gains are x 1000; `reset=1` goes back to the camera's own picture). The ncSender Spindle Camera plugin sets the white balance from a sheet of white paper with one button.
- Firmware 0.1 stays in the flasher, to go back to.

Firmware 0.2 compiles for both chip revisions. It has not been run on a camera yet.

With a fixed address, use that address in place of `cnc-cam.local`.
Turn the lens to focus at your real tool distance.

## If something goes wrong

| Problem | Try |
|---|---|
| The page says "This browser cannot flash" | Use Chrome or Edge on a computer |
| The board is not in the port list | Use the UART port and a data cable |
| "Could not connect" | Hold BOOT, tap RESET, release BOOT, click Connect again |
| `cnc-cam.local` does not open | `./flash.command --log-only` and read the address in the log |
| Wrong Wi-Fi name or password | Flash again with the right Wi-Fi |
| No Wi-Fi available | Leave the Wi-Fi empty. The camera starts the network `CNC-CAM-SETUP` (password `cnccam1234`); join it and open `http://192.168.4.1/` |

## Repository layout

| Folder | What it is |
|---|---|
| `docs/flasher/` | Web flasher page and the ready-built firmware. This repository is private, so the live page is served from the public [camflasher](https://github.com/Gedas-dev/camflasher) repository: after a change, copy this folder there |
| `flasher/` | Script flasher (uses the firmware in `docs/flasher/`) |
| `firmware/` | Firmware source (ESP-IDF project) |
| `tests/firmware/` | Check that the page, the script and the firmware agree on the settings format |
| `plugin/` | The ncSender plugin (see the [main README](../README.md)) |

## Build the firmware yourself

Needs ESP-IDF v5.5.x (built with v5.5.4).

```
. $IDF_PATH/export.sh
cd firmware
./build.sh
```

This builds both variants and copies them into `docs/flasher/firmware/`.

### How the firmware is put together

- Based on Espressif's `simple_video_server` example from the `esp_video`
  component (v2.6.0). That code is under the Espressif MIT licence, see
  `firmware/LICENSE.espressif`.
- The flasher writes a 4096-byte settings block into the `camcfg` partition at
  `0x410000`: `"CCCFG1"`, an id, the Wi-Fi name, the password, the fixed
  address, and a CRC-32. `firmware/main/cam_settings.c` reads it. Nothing about
  your Wi-Fi is compiled into the firmware or stored in this repository.
- `firmware/main/cam_wifi.c` replaces the example's network setup. With no
  Wi-Fi name in the block it starts a setup access point. With a fixed address
  it takes the gateway and network mask from the router.
- Wi-Fi runs on the on-module ESP32-C6 through `esp_hosted` over SDIO, on the
  default pins.
- Board settings are in `firmware/sdkconfig.defaults.esp32p4`: camera control
  bus on GPIO7 (SDA) and GPIO8 (SCL), 16 MB flash, 1080p sensor mode.

### Tests

```
tests/firmware/run.sh
```

Builds settings blocks with the page's JavaScript and the script's Python,
checks they are byte-identical, and reads them back with the firmware's own
parser compiled for the PC. Needs `cc`, `node` and `python3`.

## Not done yet

- First run of firmware 0.2 on a camera
- 1080p H.264 stream (smoother than MJPEG)
- Spindle mount and sealed housing
