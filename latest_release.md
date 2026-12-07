## What's Changed

### New Features
- **Camera power on the Wireless I/O board**: under Camera power on the Camera tab you can now choose Wireless I/O OUT1 to OUT4. Whenever the board reports that output off, the plugin switches it on again, so the camera always has power. Nothing is sent to the machine for this, and an output used as the tool clamp is never switched. This has only been tested in simulation so far.

### Improvements
- **Camera power**: the list now shows the Wireless I/O board and the machine controller as separate groups, because controller output P2 is not Wireless I/O OUT2.
