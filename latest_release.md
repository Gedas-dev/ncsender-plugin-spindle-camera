## What's Changed

### Bug Fixes
- **Align, inch and mm in one program**: a program that changes between inch and mm could be turned to the wrong place. It is now turned right.
- **Align, machine positions**: after a move to a machine position (G53, G28 or G30) a turned program could go on from the wrong place. Such a program is now turned right, or refused with the line that needs both X and Y.
- **Align, codes that cannot be turned**: programs with splines, polar coordinates, scaling or macro calls (G5, G16, G51, G65, G66) are now refused with the line number.
- **Zero right after a move**: zero can no longer be set in the moment after a move was sent, when the position shown is still the old one.

![The Spindle Camera window in version 0.9.1](https://raw.githubusercontent.com/Gedas-dev/ncsender-plugin-spindle-camera/v0.9.1/docs/demo.gif)
