## What's Changed

### New Features
- **Camera firmware 0.7**: on the ESP32-P4 camera a snapshot is now always one whole picture. Before, it could be mixed from several while the live picture was open, and Vision measures in snapshots. Update the camera on the Devices page.
- **Stop on the Trace tab**: tracing a bigger area can now be stopped from the tab where you started it.
- **Warnings before you load a cut**: the window tells you when an outline runs off the edge of the picture and when a small part has no room for all its tabs.

### Improvements
- **Calibrate and Trace**: they now also work on machines with coarse steps that never report exactly the position they were sent to.
- **Align**: the window tells you when a program uses G55 to G59.3, because the points are measured from the work zero that is active now.
- **Tabs**: a small part now gets as many tabs as fit on it, instead of none.

### Bug Fixes
- **Loading without a connection**: with the machine not connected, a traced or aligned program was loaded as if the work zero were the machine zero, so the cut was in the wrong place. Loading now needs a known work zero, and nothing is loaded if the zero changes while the question is open.
- **Climb cut**: Climb ran the paths the conventional way round, and without it they climbed. A part is now cut clockwise and a hole anticlockwise when Climb is on.
- **Two-sided work**: an edge was accepted as the corner, and the old corner was kept when you chose another reference corner.
- **Closing the window while tracing**: the machine could still make one more move.
- **A picture that has stopped**: the window kept saying Camera live. It now notices, says so and connects again.
- **A failed save**: zero and the moves stayed blocked after one failed save. The window now tries again until the settings are saved.
- **Use its height**: pressing it twice for a tag gave a wrong work surface height.
- **Align and variables**: a move written with variables, such as X#1 Y#2, was left where it was while the rest was turned. Such a program is now refused.
- **Camera WiFi**: the camera could stay offline after a failed attempt to reconnect, and stop after damaged pictures. Both are fixed in camera firmware 0.7.

![The Spindle Camera window in version 0.8.0](https://raw.githubusercontent.com/Gedas-dev/ncsender-plugin-spindle-camera/v0.8.0/docs/demo.gif)
