## What's Changed

### Improvements
- **Trace in uneven light**: the edge level is now found at the part's own edges, so dark picture corners, one brighter side, a bright spot, wood grain or a shadow beside the part no longer spoil the outline. On ten hard test scenes the outline now lies within 0.11 mm of the true edge everywhere.
- **Part found by itself**: Trace works out whether the part is darker or lighter than what is round it. Darker part and Lighter part are still there to choose.
- **Fewer clicks after a trace**: closed outlines start kept, while lines cut off by the edge of the picture and outlines on printed tags start left out. The window says what it found, such as a dark part with one outline and one hole.
- **Pictures put together smoothly**: where the pictures of a bigger area overlap they are blended, so darker picture corners no longer leave false edges.

![The Spindle Camera window in version 0.9.0](https://raw.githubusercontent.com/Gedas-dev/ncsender-plugin-spindle-camera/v0.9.0/docs/demo.gif)
