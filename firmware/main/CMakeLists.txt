set(srcs "simple_video_server_example.c" "cam_wifi.c" "cam_settings.c" "cam_picture.c" "cam_update.c" "cam_update_check.c" "cam_power.c" "cam_board.c" "cam_focus.c")
set(html_files "../frontend/gzipped/index.html.gz"
               "../frontend/gzipped/loading.jpg.gz"
               "../frontend/gzipped/favicon.ico.gz"
               "../frontend/gzipped/assets/index.js.gz"
               "../frontend/gzipped/assets/index.css.gz")

# The OV5640's own autofocus program, copied into the sensor at start (ESP32-S3 camera board only).
set(bin_files "")
if(IDF_TARGET STREQUAL "esp32s3")
    set(bin_files "ov5640_af/ov5640_autofocus.bin")
endif()

idf_component_register(SRCS "${srcs}"
                       PRIV_INCLUDE_DIRS .
                       EMBED_FILES ${bin_files}
                       EMBED_TXTFILES ${html_files})
