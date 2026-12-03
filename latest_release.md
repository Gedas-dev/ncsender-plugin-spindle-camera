## What's Changed

### New Features
- **Live camera view**: the spindle camera is shown in a window under Tools, with a crosshair, zoom, rotate and mirror.
- **Zero at the crosshair**: after a two-step calibration, one button sets X0 Y0 at the point under the crosshair, and Z is never changed. This has only been tested in simulation so far.
- **Move the tool over the point**: one button jogs X and Y by the camera offset, only with the machine idle and no job running. This has only been tested in simulation so far.
- **Measure**: saved crosshair points give distances, angles and circle sizes.
- **Motion window**: a small window in the corner shows how the plugin works, or a live map of the tool, the camera and the saved points from above.
- **Floating window**: a small camera window stays on top of ncSender, in four sizes, and needs ncSender Pro 2.0.317 or newer. This has only been tested in simulation so far.
- **Colour settings**: one button sets the white balance from white paper, and sliders set red, blue, exposure and brightness, with camera firmware 0.2. This has only been tested in simulation so far.

### Improvements
- **Unknown job state**: zero and move are refused when ncSender reports a job state the plugin does not know.
- **ncSender not answering**: positions are cleared and the buttons switch off within two seconds, and the window carries on by itself when ncSender answers again.
- **Slow or quiet camera**: the colour controls say when the camera is being asked, when it does not answer, and when it could not store a setting.

### Bug Fixes
- **Floating window buttons**: Size and Hide no longer save when the saved settings cannot be read, which could wipe the calibration and the saved points.
- **Damaged settings**: saved settings with nonsense in them no longer stop the plugin loading.
- **Colour sliders**: a slider no longer jumps back while it is moved on a touch screen, and a late answer from the camera no longer puts it back.
- **White balance**: it stops with a message when the camera address is changed or the camera goes quiet, and the controls work again afterwards.
- **Request with no answer**: after a zero or move request with no answer, the window says to look at the machine position and no longer claims that nothing was sent.
