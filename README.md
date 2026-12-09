# Spindle Camera for ncSender

**Version 0.7.17** · **[Setup and use guide (PDF)](docs/Spindle-Camera-Guide.pdf)** · [Camera flasher](https://gedas-dev.github.io/ncsender-plugin-spindle-camera/flasher/)

A WiFi camera on the spindle mount, shown inside [ncSender](https://github.com/siganberg/ncSender).

![The Spindle Camera window: jog the crosshair onto a mark, zoom, drag the divider, set X/Y zero, measure a hole, autofocus, camera power, Vision with a file opened for Align and two-sided alignment, Devices and the floating window](docs/demo.gif)

## What it does

- **Shows the work under the spindle**, live, in a window or as a small floating picture on ncSender's main screen.
- **Fits your screen:** drag the divider between the picture and the settings, on a wide or an upright screen.
- **Sets X/Y zero where the crosshair points.** Z is never changed.
- **Moves the tool over the point you were looking at**, or the camera over the tool.
- **Measures** distances and holes.
- **Vision:** click a hole, corner or edge to find it, read AprilTags, and trace a part to DXF, SVG or a profile cut.
- **Aligns a program to the part:** take the program loaded in ncSender or open a file from your computer, click its reference points in its drawing, measure the same points on the part, and load the program turned and moved to fit.
- **Two-sided work:** both sides are lined up on the same corner of the material, with a camera offset check before you cut.
- **Printed tags with an aiming target** to check that the camera aims right.
- **Looks after the camera:** finds it on the network, updates its firmware over WiFi, autofocus, power saving, and keeps its power output on.

## What you need

- ncSender 2.0.225 or newer (Pro 2.0.316 or newer) on a grblHAL controller with expressions.
- A Waveshare ESP32-P4-Module-DEV-KIT-A with the Raspberry Pi Camera (B), a Waveshare ESP32-S3-CAM-OV5640, or any other MJPEG camera.

## Install

1. Program the camera with the [camera flasher](https://gedas-dev.github.io/ncsender-plugin-spindle-camera/flasher/).
2. In ncSender: **Plugins -> Install from a ZIP file**, choose `community.spindle-camera_v0.7.17.zip`.
3. Open **Tools -> Spindle Camera** and follow the **[guide (PDF)](docs/Spindle-Camera-Guide.pdf)**: connect, calibrate, first check.

## Safety

The plugin sends a line to the machine only when you press a button, with the machine idle and no job running. It never moves Z and never starts the spindle. A traced cut program starts the spindle when you run it, so check it in ncSender's preview first.

> Do the first check in the guide before you trust it on your machine.

GPL-3.0, see [LICENSE](LICENSE). Camera firmware: [firmware/README.md](firmware/README.md).
