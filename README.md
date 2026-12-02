# Spindle Camera for ncSender

**Version 0.1.0-beta.1 (test version)** · [Camera flasher](https://gedas-dev.github.io/camflasher/)

A WiFi camera on the spindle mount, shown inside [ncSender](https://github.com/siganberg/ncSender). Watch the cut, set X/Y zero at the point under the crosshair, and measure by jogging the crosshair.

![Demo: jog the crosshair onto a mark, zoom, set X/Y zero, then measure a hole from three points](docs/demo.gif)

The demo is the real plugin window, running against a simulated ncSender and a simulated camera.

> **Test version.** Tested against a simulated ncSender and a simulated camera only. It has not yet run on a machine. Do "First use" before you trust it.

## How it works

![Three steps: tool on a mark, crosshair on the mark, then zero where you look](docs/how-it-works.svg)

- **View:** live picture, crosshair, zoom, turn and mirror.
- **Zero:** X0 Y0 at the crosshair, a saved point or a circle centre. Z is never changed.
- **Measure:** distance and angle between two points; diameter and centre of a circle through three.

## Install

1. **Camera:** program a Waveshare ESP32-P4-Module-DEV-KIT-A with the [camera flasher](https://gedas-dev.github.io/camflasher/). Another MJPEG camera works too.
2. **Plugin:** in ncSender open **Plugins -> Install from a ZIP file** and choose `community.spindle-camera_v0.1.0-beta.1.zip`. Do not unzip it.
3. **Open it:** **Tools -> Spindle Camera**.

Needs ncSender 2.0.225 or newer (Pro 2.0.316 or newer) on a grblHAL controller with expressions.

## Set up

![Setup: camera address and the two calibration steps](docs/window-setup.png)

1. **Setup:** type the camera address (`cnc-cam.local` or its IP address) and save.
2. **View:** turn and mirror the picture until jogging X+ moves the work left and Y+ moves it down.
3. **Setup:** point the camera straight down and do the two calibration steps. Calibrate again after you move or tilt the bracket.

## First use

With the machine idle and no job loaded:

1. Jog the crosshair onto a mark and press **Set X/Y zero at the crosshair**. X and Y in ncSender should now read the camera offset shown under Setup. If the console shows an error, the controller has no expressions and nothing was changed.
2. Raise Z well clear and press **Move the tool over the crosshair point**. The tool should stop over the mark, with X/Y at 0.

## Safety

- A line is sent only when you press a button and confirm, with the machine connected, idle, and no job running or paused.
- Only two kinds of line: `G10 L20 P0 X.. Y..` (set X/Y zero) and one `$J=` jog in X and Y by the camera offset (at most 400 mm).
- Never Z, never the spindle, never a change to a job.
- The move does not raise Z for you. Raise Z first.

## Tests

```
npm install
npm test            # 29 tests of plugin/commands.js
npm run test:page   # the window in Chrome against a simulated ncSender
```

GPL-3.0. See [LICENSE](LICENSE).
