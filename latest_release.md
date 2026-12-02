## What's Changed

### ✨ New: first test version
- **Live view:** the spindle camera inside ncSender under Tools, with a crosshair (cross, circle or both), zoom, turn and mirror
- **Set X/Y zero at the crosshair:** jog the crosshair onto a mark, press one button and confirm. Z is not changed and the machine does not move
- **Camera offset calibration** in two steps: tool on a mark, then crosshair on the same mark
- **Check the calibration:** move the tool over the crosshair point, or the camera over the tool point (X/Y only, on your button press)
- **Measure:** save up to 12 crosshair positions; distance, angle and off-square of the last two; diameter and centre of the circle through the last three; set zero at a saved point or at the circle centre

### ⚠️ Test version
- Tested against a simulated ncSender and a simulated camera only. Not yet run on a machine
- Setting zero needs a grblHAL controller with expressions. On a controller without them the line is rejected and nothing is changed
- First use: follow "First use" in the README, with the machine idle and no job loaded
- The move does not raise Z. Raise Z first so the tool is clear

### 📦 Install
Download `community.spindle-camera_v0.1.0-beta.1.zip` below. In ncSender open Plugins → Install from a ZIP file. Do not unzip it.
