## What's Changed

### Improvements
- **Camera power saving**: camera firmware 0.6 for the ESP32-S3-CAM lets the chip sleep between WiFi signals while nobody watches, and lets the autofocus lens go so its motor takes no current. The next view wakes it as before. The saving is there when the camera runs from a charger or power supply, not while it is plugged into a computer. Update the camera on the Devices page. It compiles, but has not run on a camera yet, and the current has not been measured.
- **Devices page**: shows whether the camera's chip sleeps while the camera rests.

### Bug Fixes
- **Autofocus at power-up**: the camera now focuses when it is switched on. Before, the first focus came only after the camera had rested once, or with Focus now.
