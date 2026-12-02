## What's Changed

### ✨ New: full-width window with a motion window
- **Full size:** the window fills the screen but for an even gap all round, like ncSender's Settings, with the camera picture as the largest part
- **Motion window:** a small window in the bottom corner of the side column. It opens on a looping "How it works" animation (tool on a mark, crosshair on the mark, crosshair on a corner, X0 Y0 set). One button switches it to a live map of the tool, the camera, saved points and the work zero from above; the head glides as the machine moves and leaves a trail. Pause either one
- **Position line:** one line under the picture with the work position of the point under the crosshair (it reads 0, 0 after a zero there), the tool's work position and the camera offset
- **Scales with the screen:** text, buttons and the gap grow with the monitor (about 13 px text on a small screen, 16 px on 1920 x 1080, 20 px on 2560 x 1440). A monitor turned upright gets the picture on top and all four sections together under it, a small screen scrolls, and a touch screen gets bigger buttons
- **Buttons at the bottom:** Save this point, Set X/Y zero at the crosshair and Close are in a bar at the bottom, and the plugin asks its questions there
- **The camera picture stays a plain picture:** only the live video and the crosshair, nothing animated on it. Rings for "zero set" and "point saved", and "Moving" while the machine jogs, are shown in the motion window
- All motion is off when the computer is set to reduce motion. No button waits for an animation

### ✨ New: floating window, and colour settings
- **Floating camera window:** a small camera window on top of ncSender (View, "Floating window"). Four sizes, with a size button and a hide button on it. While the Spindle Camera window is open it waits, so the camera has one viewer from this ncSender. Needs ncSender Pro 2.0.317 or newer; off by default
- **Colour and brightness:** "Set white balance from white paper" fixes a yellow or blue picture with one press, and sliders set red, blue, exposure and brightness. The camera keeps them. Needs camera firmware 0.2
- **A busy camera says so:** when the camera takes the connection but sends no picture for 8 seconds, the window says it may be busy with another viewer

### 🔧 Fixed
- ncSender's own dialog styles no longer reach into the window. In 0.1.0-beta.1 they turned every button and tab into a filled accent button, took the space above headings away and held the window to 85% of the screen height
- Lines and button outlines are now visible in ncSender's dark and light themes
- The points table is no longer rebuilt every 0.4 s, so a click on "Zero here" is not lost when it lands during a refresh

### ⚠️ Test version
- Tested against a simulated ncSender and a simulated camera only. Not yet run on a machine
- Setting zero needs a grblHAL controller with expressions. On a controller without them the line is rejected and nothing is changed
- First use: follow "First use" in the README, with the machine idle and no job loaded
- The move does not raise Z. Raise Z first so the tool is clear

### 📦 Install
Download `community.spindle-camera_v0.1.0-beta.2.zip` below. In ncSender open Plugins → Install from a ZIP file. Do not unzip it.
