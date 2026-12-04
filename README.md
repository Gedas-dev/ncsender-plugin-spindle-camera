# Spindle Camera for ncSender

**Version 0.6.0** · [Camera flasher](https://gedas-dev.github.io/ncsender-plugin-spindle-camera/flasher/)

A WiFi camera on the spindle mount, shown inside [ncSender](https://github.com/siganberg/ncSender). Watch the cut, set X/Y zero at the point under the crosshair, and measure by jogging the crosshair.

![Jog the crosshair onto a mark, zoom, set X/Y zero, then measure a hole from three points](docs/demo.gif)

> **Tested in simulation.** The animations are the real plugin, running against a simulated ncSender and a simulated camera. Setting zero, the move, the floating window, the colour settings and the firmware update over Wi-Fi have not been proven on a machine or a real camera yet. Do "First use" before you trust it on yours.

## How it works

![The tool touches a mark, the crosshair goes onto the mark, then onto a corner, and X0 Y0 is set there](docs/how-it-works.svg)

Touch a mark with the tool, then jog the crosshair onto the same mark: now the plugin knows where the camera is. After that, X0 Y0 goes wherever the crosshair points. Z is never changed.

## Jog buttons

![The Jog tab: X and Y arrows, step 0.1, 1 or 10 mm, and the feed](docs/jog.png)

Under **Jog**, one press moves one step in X or Y, the same as ncSender's own jog panel: steps 0.1, 1 or 10 mm, feed 500, 1000 or 2000 mm/min. Press and hold an arrow to keep moving until you let go, like ncSender's own jog panel: the machine stops the moment you release, and it also stops by itself within about a second if the window is closed or stops answering. While the Jog tab is open, the arrow keys on the keyboard do the same (a tap is one step, Shift and a tap is 10 mm, held they keep moving); in a text field or on another tab they do nothing.

Z is not on this pad: raise or lower Z in ncSender.

## Find, the status line and the top bar

![No picture yet: the status line at the top says so, a click opens the camera address with the setup steps, Find searches the network and lists the camera, Use saves its address and the picture comes up. Then the arrow keys jog X and Y, held so the machine keeps moving.](docs/demo-find-keys.gif)

- **Find** (Camera tab, or **Find my camera** on the picture) asks every address of your home network for the camera, a few seconds in all, and lists the ones it finds. **Use** saves the address. Nothing else is changed.
- **Setup steps:** while there is no picture, the Camera tab shows what to do: power and WiFi, Find, Save.
- **Status line:** next to the name at the top, one line says if the camera is ready, or what needs attention first (no picture, not calibrated, a job running, a firmware update). Click it to go there.
- **Close** is a big button at the top right, the same in every one of these plugins.

## Update the plugin from its window

![A bar under the top of the window: version 0.6.0 of the plugin is ready, What's new shows the release notes, Update now installs it, and then it says to close the window and open it again.](docs/update.gif)

- When ncSender finds a newer version on GitHub, a bar under the top of the window says so. **What's new** shows the release notes and **Update now** installs it, the same as Settings → Plugins. Your settings are kept.
- It won't update while a job is running or paused.
- After the update, close the window and open it again to use the new version.

## Floating window

![Switch the floating window on, close the plugin, and the camera stays on top of ncSender in four sizes](docs/demo-float.gif)

A small camera window on top of ncSender. Switch it on under **View**. Needs ncSender Pro 2.0.317 or newer.

## Yellow picture

![White paper under the crosshair, one press, and the yellow picture turns right](docs/demo-colour.gif)

Under **Colour**, put white paper under the crosshair and press **Set white balance from white paper**. Needs camera firmware 0.2 or newer.

## Camera firmware over Wi-Fi

Choose **Devices** at the top. Like ncSender's own Accessories window, it shows the camera with a green dot when it answers, its connection, the firmware it runs and the newest one, and its chip and firmware space. **Update to v…** asks first, then shows the download, the sending and the restart until the camera is back on the new firmware. Updates wait while a job is running. The same update is still under **Camera** as **Look for new firmware** and **Update the camera**.

![The Devices page: the spindle camera on the left with its dot, its firmware 0.3 and 0.4 on offer. Update is confirmed, and the page shows the sending and the restart, then the camera on 0.4.](docs/demo-devices.gif)

The camera checks the file first, and goes back to the firmware it had if the new one does not start. Needs camera firmware 0.3 or newer, flashed once by USB with the camera flasher. Without internet on the ncSender computer, send the file from the camera's own page, `http://cnc-cam.local/update`.

## Install

1. **Camera:** program a Waveshare ESP32-P4-Module-DEV-KIT-A with the [camera flasher](https://gedas-dev.github.io/ncsender-plugin-spindle-camera/flasher/). Another MJPEG camera works too.
2. **Plugin:** in ncSender open **Plugins -> Install from a ZIP file** and choose `community.spindle-camera_v0.6.0.zip`. Do not unzip it.
3. **Open it:** **Tools -> Spindle Camera**. Under **Camera**, type the camera address. Under **Calibrate**, do the two steps with the camera pointing straight down.

Needs ncSender 2.0.225 or newer (Pro 2.0.316 or newer) on a grblHAL controller with expressions.

## First use

With the machine idle and no job loaded:

1. Jog the crosshair onto a mark and press **Set X/Y zero at the crosshair**. "Crosshair, work" under the picture should read 0, 0. If the console shows an error, the controller has no expressions and nothing was changed.
2. Raise Z well clear and press **Move the tool over the crosshair point** (Zero tab). The tool should stop over the mark.

## Safety

- A line is sent only when you press a button, with the machine connected, idle, and no job running or paused. Set zero and the two moves ask you to confirm first; a jog button does not, like ncSender's own (a jog press is also sent while the last jog still runs).
- Only three kinds of line: `G10 L20 P0 X.. Y..` (set X/Y zero), one `$J=` jog in X and Y by the camera offset (at most 400 mm), and one `$J=` jog step in X or Y (at most 10 mm). Never Z, never the spindle.
- The move does not raise Z for you. Raise Z first.

## In this repo

- `plugin/`: the ncSender plugin.
- `firmware/`: the camera firmware, with its own [README](firmware/README.md) for flashing and building.
- `docs/flasher/` and `flasher/`: the web flasher and the script flasher. This repo is private, but the `docs/` folder is published as a web page, so the [web flasher](https://gedas-dev.github.io/ncsender-plugin-spindle-camera/flasher/) works for anyone with the link.

GPL-3.0. See [LICENSE](LICENSE). Tests: `npm install`, `npm test`, `npm run test:page`, `tests/firmware/run.sh`; `npm run demo` records the animations.
