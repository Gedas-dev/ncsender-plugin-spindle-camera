# Camera firmware and flasher

The Wi-Fi camera for the [Spindle Camera plugin](../README.md): firmware, web flasher and script flasher.

- **Board:** Waveshare ESP32-P4-Module-DEV-KIT-A (ESP32-P4 + ESP32-C6)
- **Camera:** Raspberry Pi Camera (B), OV5647, manual focus
- **Picture:** 1920x1080, live MJPEG stream and JPEG snapshots over Wi-Fi
- **Second board (firmware 0.4):** Waveshare ESP32-S3-CAM-OV5640 (ESP32-S3R8, OV5640 on the 24-pin DVP connector). Picture 800x600 at about 10 frames a second, which is the only DVP mode of the OV5640 driver. No image processor on this chip: `/api/picture` answers, but white balance, brightness and exposure are reported as not applied. From firmware 0.5 the lens of an OV5640 autofocus (AF) module is focused (see below). Pins and the I/O expander setup are from Waveshare's own example for this board. The build compiles but has not run on the board yet.
- **Cables at the spindle:** power only (USB-C, 5 V)

> **Status:** firmware 0.1 runs on a real camera. Firmware 0.2 (several viewers,
> picture settings), 0.3 (updates over Wi-Fi), 0.4 (the camera rests when
> nobody watches) and 0.6 (the chip sleeps while the camera rests) compile for every
> board but have not run on a camera yet. Firmware 0.5 has given a picture on a real
> ESP32-S3-CAM; its autofocus has not been confirmed there.

## Flash from your browser

**[Open the CNC Spindle Camera Flasher](https://gedas-dev.github.io/ncsender-plugin-spindle-camera/flasher/)**
in Chrome or Edge on a computer.

1. Type your Wi-Fi name and password. A fixed address for the camera is optional.
2. Connect the board with a USB data cable: on the ESP32-P4 board the USB-C port marked **UART**, on the ESP32-S3-CAM its only USB-C port.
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
You need a Mac or Linux computer with Python 3. The script is for the ESP32-P4 board only; flash the ESP32-S3-CAM from the browser.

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
| Picture settings (firmware 0.2 and newer; `resting` from 0.4) | `http://cnc-cam.local/api/picture` |
| Focus (firmware 0.5; `?run=1` starts one focus run) | `http://cnc-cam.local/api/focus` |
| Update page (firmware 0.3) | `http://cnc-cam.local/update` |
| Which firmware runs (firmware 0.3) | `http://cnc-cam.local/api/firmware` |
| Camera info (JSON) | `http://cnc-cam.local/api/get_camera_info` |

**Firmware 0.6: the chip sleeps while the camera rests (ESP32-S3 board)**

- **Before:** while the camera rested, the sensor was stopped and Wi-Fi saved power, but the ESP32-S3 itself kept running at 240 MHz, and an autofocus lens was held in place by its motor all the time.
- **Now, while resting:** the processor drops to 80 MHz and goes into light sleep between Wi-Fi beacons (ESP-IDF power management with tickless idle), waking for each beacon and for any request. The camera clock stops with it. Before the camera stops, the autofocus lens is let go (focus command "release"), so its motor takes no current; the next start focuses again.
- **While someone watches:** nothing changes. The chip runs at full speed and stays awake from before the camera starts until after it has stopped.
- **With a computer on the USB port** the chip stays awake, so the log and the flasher keep working. The saving is there when the camera is powered from a charger or a power supply.
- **Also fixed:** the camera now focuses at power-up too. In 0.5 the first focus run came only after the camera had rested once, or with Focus now.
- **What it says:** `GET /api/firmware` has `"chipSleeps": true` on a build that does this.
- **ESP32-P4 board:** unchanged. Its Wi-Fi runs on a second chip, and sleeping the two together is not done yet.
- **Not measured.** I have no figures from a real board; the current has to be measured on one with a USB power meter.

**Firmware 0.5: autofocus (ESP32-S3 board with the OV5640 AF module)**

- **What it does:** each time the camera starts (the first viewer after power-up, or after resting), the firmware copies the OV5640's own focus program into the sensor, waits 0.7 seconds for the exposure, and makes one focus run. The lens then holds its place. `GET /api/focus?run=1` makes one more run; the plugin's **Focus now** button does that.
- **What it says:** `GET /api/focus` answers `supported` (true on the ESP32-S3 board, false on the ESP32-P4 one) and `state`: `starting`, `focusing`, `focused`, `failed` (nothing sharp found) or `error` (the sensor's focus does not answer, for example a module without a lens motor).
- **The focus program:** `main/ov5640_af/ov5640_autofocus.bin` runs inside the sensor, not on the ESP32. It comes from Adafruit's OV5640 library, which marks it GPL-2.0-only; see `main/ov5640_af/README.md`.
- **Not run on a camera yet.** It is checked on a PC against a stand-in sensor that only answers when the whole program was copied in and started the right way.

**Firmware 0.4: the camera rests when nobody watches**

- **Why:** up to 0.3 the camera, its MIPI link and the image processor ran at 1920x1080, 30 frames a second, from power-up on, all day, even with nobody looking; only the sending stopped. Wi-Fi power saving was off too.
- **Now:** when no live viewer and no snapshot has needed a picture for 20 seconds, the firmware stops the camera (sensor, MIPI CSI and image processor) and turns on Wi-Fi modem power saving. The next viewer or snapshot starts it again: the first picture comes about a second later, and a snapshot waits 0.7 seconds after the start so the exposure settles. The picture settings (`/api/picture`) are put back after each start.
- **See it:** `/api/picture` answers `"resting":true` while the camera rests. The camera's log says `camera resting` and `camera on`.
- **What keeps it awake:** any open live view, such as the plugin window, the floating window, the camera's own page or a phone.
- Update from 0.3 over Wi-Fi from the plugin's Devices page. The flasher keeps 0.3 to go back to.

**Firmware 0.3: new firmware over Wi-Fi**

- **Flash 0.3 once by USB.** It changes the layout of the flash to two firmware slots. From then on new firmware goes over Wi-Fi and the USB cable stays in the drawer.
- **From ncSender:** in the Spindle Camera plugin, under Setup, press **Look for new firmware** and then **Update the camera**. The plugin gets the file for the camera's chip revision from this project's page and sends it.
- **Without the plugin:** open `http://cnc-cam.local/update`, pick `app.bin` for the camera's chip revision (from `docs/flasher/firmware/cnccam-<version>/ESP32-P4-rev3` or `-rev1`) and send it. With curl: `curl -H "X-CncCam-Update: 1" --data-binary @app.bin http://cnc-cam.local/api/update`.
- **What the camera does:** it writes the file into the slot that is not running, so the running firmware is never touched. It refuses a file that is not this project's firmware, is for another chip revision, is too large, or arrives damaged. Then it restarts into the new firmware. If the new firmware crashes or does not get on the network within 2 minutes, the camera restarts into the firmware it had before.
- **Who can send firmware:** anything on your network. There is no password. A web page on the internet cannot do it: the camera only takes an update from a page served on the local network, and only with the `X-CncCam-Update` header. Do not put the camera on a network you do not trust.

Firmware 0.3 compiles for both chip revisions. It has not been run on a camera yet, so the first update over Wi-Fi on a real camera is still to be seen.

**Firmware 0.2**

- **Up to 4 viewers at the same time.** The first firmware (0.1) showed its video to one viewer and let the others wait. Every viewer gets every frame, so more viewers means a lower frame rate for all. A viewer that stops taking data is dropped after 3 seconds.
- **Picture settings, kept in the camera.** The OV5647 has no automatic white balance in this firmware, so under warm lamps the picture is yellow. `/api/picture` sets the red and blue gain, the exposure level and the brightness: `?red=1300&blue=1900&exposure=80&brightness=0&save=1` (gains are x 1000; `reset=1` goes back to the camera's own picture). The ncSender Spindle Camera plugin sets the white balance from a sheet of white paper with one button.
- Firmware 0.2 and 0.1 stay in the flasher, to go back to. Going back to one of them by USB also puts back the old flash layout with one firmware slot.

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
| `docs/flasher/` | Web flasher page and the ready-built firmware. The `docs/` folder is published with GitHub Pages, so the page is public although the repository is private |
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
- The flash has two firmware slots of 4 MB (`ota_0` at `0x10000`, `ota_1` at
  `0x420000`) and `otadata` at `0x411000`, which says which slot starts. The
  USB flasher writes `ota_0` and a blank `otadata`. `firmware/main/cam_update.c`
  takes an update over Wi-Fi into the other slot; the checks it makes first are
  in `cam_update_check.c`.
- The flasher writes a 4096-byte settings block into the `camcfg` partition at
  `0x410000`: `"CCCFG1"`, an id, the Wi-Fi name, the password, the fixed
  address, and a CRC-32. `firmware/main/cam_settings.c` reads it. Nothing about
  your Wi-Fi is compiled into the firmware or stored in this repository.
- `firmware/main/cam_wifi.c` replaces the example's network setup. With no
  Wi-Fi name in the block it starts a setup access point. With a fixed address
  it takes the gateway and network mask from the router.
- Wi-Fi runs on the on-module ESP32-C6 through `esp_hosted` over SDIO, on the
  default pins.
- `firmware/main/cam_power.c` and the power part of `simple_video_server_example.c`
  switch the camera off and on (`VIDIOC_STREAMOFF` / `VIDIOC_STREAMON`, with
  every buffer queued again) and Wi-Fi power saving with it.
- Board settings are in `firmware/sdkconfig.defaults.esp32p4`: camera control
  bus on GPIO7 (SDA) and GPIO8 (SCL), 16 MB flash, 1080p sensor mode.

### Tests

```
tests/firmware/run.sh
```

Builds settings blocks with the page's JavaScript and the script's Python,
checks they are byte-identical, and reads them back with the firmware's own
parser compiled for the PC. It also runs the camera's checks for an update
over Wi-Fi on the PC: who may send one, and which files are refused (the real
firmware files of every version are tried on both chip revisions). Needs `cc`,
`node` and `python3`.

## Not done yet

- First run of firmware 0.2, 0.3, 0.4 and 0.6 on a camera, a current measurement of the ESP32-S3 board resting with firmware 0.6, the first focus run on a real OV5640 AF module, the first update over Wi-Fi on a real camera, and a current measurement of the camera resting and watching
- 1080p H.264 stream (smoother than MJPEG)
- Spindle mount and sealed housing
