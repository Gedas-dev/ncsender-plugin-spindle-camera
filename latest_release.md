## What's Changed

### New Features
- **Straight lines and true arcs**: traced outlines come out as straight lines and arcs that meet in sharp corners, and the DXF has real lines, arcs and circles. On the test scenes the corners land within 0.01 mm of the true corners. Untick it to get the outline as traced.
- **Click the part you want**: a click inside a part keeps only that part and its holes, and leaves everything else out.
- **Colour tracing**: Trace by Clearest uses brightness or colour, whichever shows the part best, so a part as bright as the bed but of another colour is found. Colour and Brightness can also be chosen.
- **Even out the light**: under Trace, a picture of plain white paper measures the light across the picture, and Trace evens out its pictures with it.

### Improvements
- **Sharper edges**: the edge level is now found between pixels, so outlines no longer sit half a pixel inside the part.

![The Spindle Camera window in version 0.10.0](https://raw.githubusercontent.com/Gedas-dev/ncsender-plugin-spindle-camera/v0.10.0/docs/demo.gif)
