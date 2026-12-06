# OV5640 autofocus program

`ov5640_autofocus.bin` is the program that runs on the small processor inside
the OV5640 sensor and moves the lens of an autofocus (AF) camera module. The
camera firmware only copies it into the sensor at start; it is not part of the
camera firmware's own code and does not run on the ESP32.

It is taken unchanged from
[Adafruit_CircuitPython_OV5640](https://github.com/adafruit/Adafruit_CircuitPython_OV5640)
(`adafruit_ov5640/ov5640_autofocus.bin`), which marks it
`SPDX-FileCopyrightText: 2023 Unknown`, `SPDX-License-Identifier: GPL-2.0-only`.
The licence text is in `LICENSE.GPL-2.0-only.txt`. The steps to load it and to
start a focus run follow the same library and the OV5640 autofocus notes.
