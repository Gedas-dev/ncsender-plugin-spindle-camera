# Spindle Camera for ncSender

**Version 0.7.10** · [Camera flasher](https://gedas-dev.github.io/ncsender-plugin-spindle-camera/flasher/)

A WiFi camera on the spindle mount, shown inside [ncSender](https://github.com/siganberg/ncSender). Watch the cut, set X/Y zero at the point under the crosshair, and measure by jogging the crosshair. On the Vision page: click a hole, corner or edge to find it, read AprilTags, trace a part to DXF, SVG or a profile cut, and align a program to the part.

![Jog the crosshair onto a mark, zoom, set X/Y zero, then measure a hole from three points](docs/demo.gif)

> **Tested in simulation.** The animations are the real plugin, running against a simulated ncSender and a simulated camera. Setting zero, the move, the floating window, the colour settings and the firmware update over Wi-Fi have not been proven on a machine or a real camera yet. Do "First use" before you trust it on yours.

## How it works

![The tool touches a mark, the crosshair goes onto the mark, then onto a corner, and X0 Y0 is set there](docs/how-it-works.svg)

Touch a mark with the tool, then jog the crosshair onto the same mark: now the plugin knows where the camera is. After that, X0 Y0 goes wherever the crosshair points. Z is never changed.

## Vision: find, tags, trace and align

![The Vision page: tags found on the bed, a plate traced from the picture, the cut path drawn round it and loaded into ncSender](docs/vision.gif)

**Vision** (top of the window, next to Camera and Devices) measures from the picture itself, so you click a feature instead of jogging the crosshair onto it.

- **Scale (do this first):** print the tags (Tags tab, **Print tags**, at 100 %), lay one flat under the camera and press **Calibrate the picture**. The machine takes 28 pictures of the tag, moving X and Y only, and works out the lens: millimetres per pixel, the picture's turn and the lens bend. It shows how well it fits. Calibrate at the Z you work at. For thicker material, **Measure the camera height** (raise Z 10 mm first) and enter how far the work surface is above the sheet the tag lay on.
- **Find:** pick Point, Hole, Corner, Edge or Measure, then click the picture. Hole finds the circle round the click (centre and diameter), Corner finds where two straight edges meet (and the part's turn), Edge finds the straight edge nearest the click, Measure gives the distance between two clicks. A click where there is no clear edge says so instead of guessing. Then: **Set X/Y zero here**, **Crosshair here**, **Tool here**, **Save point** or **Use for Align**.
- **Tags:** AprilTags (tag36h11, printed 10 to 40 mm). **Look for tags** lists every tag in view with its position; any of them can be the X/Y zero, a crosshair target or an Align point. **Keep looking** follows them live.
- **Trace:** 1 **Pictures**: this view, or an area between two corners you jog to (the machine takes the pictures and comes back). 2 **Outline**: part darker or lighter than its background, the split level, and small specks left out; click an outline to keep it or leave it out. 3 **Save or cut**: **Save DXF** or **Save SVG** (millimetres, work coordinates), or a profile cut: outside, inside or on the line, tool, depth, passes, feeds, spindle, tabs and climb cut, shown over the picture, then **Load into ncSender**.
- **Align:** **Get the loaded program**, enter two points of the program (or one point and an angle) and find the same points on the part with Find or Tags. **Load the aligned program** loads a turned and moved copy, named "(aligned)". Programs that change offsets (G10, G52, G92, G68), use variables or subprograms, home through a point, or have arcs off the X/Y plane are refused, not guessed.

Good to know: sharp inside corners of a traced part come out slightly rounded; **Leave on** keeps a little extra material for a finishing pass. Trace sees the part's outline as the camera sees its top edge, so a part with sloped or chamfered sides traces at its widest visible edge. Light that is even and a background that differs from the part help most.

> **Vision has only been tested in simulation**, against a simulated camera with a known lens, where calibration was within 0.01 mm across the picture, a 10 mm hole read 10.000 mm, and the trace cut ran within 0.04 mm along the sides. It has not been tried on a real camera or machine yet. Check every loaded program in ncSender's preview before you run it, and cut air first.

## Jog buttons

![The Jog tab with ncSender's own step, feed and jog buttons: X, Y, the diagonals, Z and Stop in the middle (ncSender's buttons drawn here by a stand-in with ncSender's sizes, as in the tests)](docs/jog.png)

Under **Jog** are ncSender's own jog buttons, the same ones as in its jog panel, so jogging works exactly as there: a tap moves one step, press and hold keeps moving until you let go, X, Y, the diagonals and Z, and the middle button is ncSender's Stop / Soft Reset. The step and feed are ncSender's too (long-press a step for more sizes), and so are its jog keys. With an ncSender that does not offer its jog buttons to plugins, the tab shows the window's own X and Y pad instead: steps 0.1, 1 or 10 mm, feed 500, 1000 or 2000 mm/min, press and hold to keep moving, and the arrow keys while the tab is open.

The window's own pad has no Z: raise or lower Z in ncSender.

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

![The Devices page with the ESP32-S3 camera: on firmware 0.5, the update to 0.6 is confirmed and sent over Wi-Fi, and the camera comes back on 0.6 with Power saving saying it rests 20 s after nobody watches and the chip sleeps then. Recorded against a simulated camera.](docs/demo-devices-s3.gif)

The camera checks the file first, and goes back to the firmware it had if the new one does not start. Needs camera firmware 0.3 or newer, flashed once by USB with the camera flasher. Without internet on the ncSender computer, send the file from the camera's own page, `http://cnc-cam.local/update`.

## On a laptop or a tablet

The camera window works on every computer, laptop or tablet that opens ncSender, not only the one the machine is connected to. Each one gets the picture straight from the camera, so on each one:

- **Use the camera's number address.** Some computers and most phones and tablets do not find a name such as cnc-cam.local. On the Camera tab press **Find**, then **Use**: that saves the number address (for example 192.168.1.60), which works everywhere.
- **Be on the camera's network**, not on a guest WiFi or through the internet.
- **Up to 4 viewers at once** with camera firmware 0.2 or newer (one with 0.1). Every open camera window, the floating window and the camera's own web page counts.

When a device gets no picture, the window says which of these it is, for that device.

## Focus

With the Waveshare ESP32-S3-CAM, the OV5640 autofocus (AF) camera module and camera firmware 0.5, the camera focuses by itself each time it starts. **Focus now** on the Colour tab focuses again; use it after you change the height of the camera. The lens holds its place between runs, so the picture does not hunt while you work. The button shows only for a camera that can focus. This has only been tested against a simulated camera so far.

![The Colour tab with the Focus now button: the picture is soft, Focus now is pressed, the button says Focusing while the lens moves, and the picture comes out sharp. Recorded against a simulated camera.](docs/demo-focus.gif)

## Camera power from an output

If the camera gets its 5 V through a switched output, the plugin can keep that output on. On the Camera tab, open **Camera power from an output**, choose the output and confirm. It is off until you do, and the plugin never switches an output off. **Switch on now** switches it on once more by hand.

**Wireless I/O board (OUT1 to OUT4).** For a camera on an output of the [ncWirelessIO](https://docs.ncsender.xyz/accessories/ncwirelessio/) board. The board reports its outputs every couple of seconds; whenever it reports the camera's output off, the plugin switches it on again, at most every 5 seconds. Nothing is sent to the machine controller, so this works whatever the machine is doing. An output the Pneumatic ATC uses as the tool clamp is never switched. If you also have a main-screen switch for the same output, the plugin switches it back on when you switch it off there: set Camera power to Off first if you want the camera off.

**Machine controller (P0 to P7).** For a camera on a controller output. The plugin sends `M64 P<number>` when the machine connects, and again after an alarm, a reset, a lost connection or a job, because any of those can switch the output off. Only while the machine is idle with no job active, never in Check mode. On grblHAL the output has to be free for M62 to M65. **A controller output P2 is not Wireless I/O OUT2**: they are different outputs.

- **Choose only the output the camera is wired to.** Anything else on that output is switched on too.
- **Check the current.** A camera board can draw a few hundred mA while streaming.

This has only been tested against a simulated ncSender so far.

![The Camera tab: Camera power from an output is opened, Wireless I/O OUT2 is chosen, the plugin asks before switching it, and after Keep OUT2 on the heading says Wireless I/O OUT2 is kept on and the board reports it on. Recorded against a simulated ncSender.](docs/demo-power.gif)

## Power saving

With camera firmware 0.6 on the ESP32-S3-CAM, the chip itself also sleeps while the camera rests, and an autofocus lens is let go, so the idle draw drops further (not measured on a real board yet). With camera firmware 0.4 or newer, the camera rests when nobody watches: about 20 seconds after the last live view closes (this window, the floating window, the camera's own page), it switches the camera off and Wi-Fi saves power, so it draws much less while idle. The next view starts it again in about a second. The Devices page says whether your camera's firmware does this. Leave the floating window off when you don't need it: while it is open the camera is always watching. Camera firmware 0.4 compiles for both chip revisions but has not run on a camera yet.

## Install

1. **Camera:** program one of these boards with the [camera flasher](https://gedas-dev.github.io/ncsender-plugin-spindle-camera/flasher/). The flasher sees which board is connected and picks its firmware. Another MJPEG camera works too.
   - **Waveshare ESP32-P4-Module-DEV-KIT-A** with the Raspberry Pi Camera (B): Full HD picture.
   - **Waveshare ESP32-S3-CAM-OV5640** (new, camera firmware 0.4): 800x600 picture at about 10 frames a second. The white balance, brightness and exposure settings do not work on this board; the OV5640 sets its own colour and light. With the autofocus (AF) camera module and camera firmware 0.5, the camera focuses by itself each time it starts, and **Focus now** on the Colour tab focuses again, for example after you change the height. This firmware compiles, but has not run on this board yet.
2. **Plugin:** in ncSender open **Plugins -> Install from a ZIP file** and choose `community.spindle-camera_v0.7.10.zip`. Do not unzip it.
3. **Open it:** **Tools -> Spindle Camera**. Under **Camera**, type the camera address. Under **Calibrate**, do the two steps with the camera pointing straight down.

Needs ncSender 2.0.225 or newer (Pro 2.0.316 or newer) on a grblHAL controller with expressions.

## First use

With the machine idle and no job loaded:

1. Jog the crosshair onto a mark and press **Set X/Y zero at the crosshair**. "Crosshair, work" under the picture should read 0, 0. If the console shows an error, the controller has no expressions and nothing was changed.
2. Raise Z well clear and press **Move the tool over the crosshair point** (Zero tab). The tool should stop over the mark.

## Safety

- A line is sent only when you press a button, with the machine connected, idle, and no job running or paused. Set zero and the two moves ask you to confirm first; a jog button does not, like ncSender's own (a jog press is also sent while the last jog still runs).
- Only four kinds of line: `G10 L20 P0 X.. Y..` (set X/Y zero), one `$J=` jog in X and Y by the camera offset (at most 400 mm), one `$J=` jog step in X or Y (at most 10 mm), and on the Vision page one `$J=` jog in X and Y to a point in the picture or the next calibration or trace picture (at most 400 mm, feed 1500 mm/min). Never Z, never the spindle.
- Trace and Align load a program into ncSender (it replaces the loaded program, after you confirm) but never start it. Loading is refused while a job is running or paused, or when ncSender cannot say. A traced cut program starts the spindle when you run it (M3, unless Spindle is 0), so check it in the preview first.
- The move does not raise Z for you. Raise Z first.

## In this repo

- `plugin/`: the ncSender plugin.
- `firmware/`: the camera firmware, with its own [README](firmware/README.md) for flashing and building.
- `docs/flasher/` and `flasher/`: the web flasher and the script flasher. This repo is private, but the `docs/` folder is published as a web page, so the [web flasher](https://gedas-dev.github.io/ncsender-plugin-spindle-camera/flasher/) works for anyone with the link.

GPL-3.0. See [LICENSE](LICENSE). The AprilTag tag36h11 code table in `plugin/config.html` comes from the [AprilTag library](https://github.com/AprilRobotics/apriltag) (BSD 2-Clause, The Regents of The University of Michigan); its notice is kept with the table. Tests: `npm install`, `npm test`, `npm run test:page`, `npm run test:all` (every suite, including the Vision ones), `tests/firmware/run.sh`; `npm run demo` records the animations, `node tests/vision-demo.mjs` the Vision one.
