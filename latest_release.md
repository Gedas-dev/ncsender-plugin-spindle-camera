## What's Changed

### New Features
- **Camera power from the controller**: for a camera that gets its 5 V through a switched output of the machine controller. On the Camera tab, open Camera power from the controller, choose the output (P0 to P7) and the plugin keeps it on: it sends M64 with that number when the machine connects, and again after an alarm, a reset, a lost connection or a job. Only while the machine is idle, never in a job, and it never switches the output off. Off until you choose an output and confirm it. This has only been tested in simulation so far.
