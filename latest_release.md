## What's Changed

### Bug Fixes
- **Jog buttons**: letting go of a jog button just after the hold began could leave the machine moving for about a second, because the "let go" could reach the plugin before the "hold". Now the held jog is not started at all once the button has been let go, so a tap moves one step (0.1, 1 or 10 mm), a hold moves until you let go, and letting go always stops it. This has only been tested in simulation so far.
