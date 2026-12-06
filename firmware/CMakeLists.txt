# The following lines of boilerplate have to be in your project's
# CMakeLists in this exact order for cmake to work correctly
cmake_minimum_required(VERSION 3.16)

# The firmware version. Must be the same as CAM_FW_VERSION in main/cam_update.h.
set(PROJECT_VER "0.4")

include($ENV{IDF_PATH}/tools/cmake/project.cmake)
# The ESP32-S3 build (Waveshare ESP32-S3-CAM-OV5640) keeps its own list of
# component versions, so it does not change the one of the ESP32-P4 builds.
if("${IDF_TARGET}" STREQUAL "esp32s3")
    idf_build_set_property(DEPENDENCIES_LOCK "${CMAKE_CURRENT_LIST_DIR}/dependencies.lock.esp32s3")
endif()
project(cnc_cam)
