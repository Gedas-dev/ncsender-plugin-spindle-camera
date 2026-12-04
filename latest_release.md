## What's Changed

### New Features
- **Vision page**: a new page next to Camera and Devices that measures from the picture itself. This has only been tested in simulation so far.
- **Picture calibration**: lay one printed tag under the camera and the plugin takes 28 pictures, moving X and Y only, to learn millimetres per pixel, the picture's turn and the lens bend. This has only been tested in simulation so far.
- **Find**: click the picture to find a hole (centre and diameter), a corner, a straight edge, or the distance between two spots, then set X/Y zero there, send the crosshair or the tool there, or keep it as a point. This has only been tested in simulation so far.
- **Tags**: print AprilTags from the window and the plugin finds every tag in view, for zero, crosshair moves and Align. This has only been tested in simulation so far.
- **Trace**: trace a part from one picture or from an area the machine photographs, keep the outlines you want, and save them as DXF or SVG or load a profile cut with passes, tabs and climb cut into ncSender. It is loaded, never started. This has only been tested in simulation so far.
- **Align**: turn and move the loaded program onto the part from two points, or one point and an angle, found with Find or Tags, and load the aligned copy. Programs that change offsets or use variables are refused. This has only been tested in simulation so far.

### Improvements
- **Upright screens**: on a monitor turned upright, every Vision section is shown at once with its name over it.
