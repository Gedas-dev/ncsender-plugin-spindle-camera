## What's Changed

### Improvements
- **Camera power saving**: camera firmware 0.4 switches the camera off when nobody has watched for about 20 seconds and lets WiFi save power, so the camera draws much less while idle. The next view starts it again in about a second. Update the camera on the Devices page. It compiles, but has not run on a camera yet.
- **Devices page**: shows whether the camera's firmware saves power when nobody watches.
- **Laptops and tablets**: when a computer other than the main one gets no picture, the window now says why for that device: it cannot find a .local name (use the number address: Find, then Use), it is not on the camera's network, or the camera already has as many viewers as it can take. This has only been tested in simulation so far.
