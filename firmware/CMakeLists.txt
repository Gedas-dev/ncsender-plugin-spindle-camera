# The following lines of boilerplate have to be in your project's
# CMakeLists in this exact order for cmake to work correctly
cmake_minimum_required(VERSION 3.16)

# The firmware version. Must be the same as CAM_FW_VERSION in main/cam_update.h.
set(PROJECT_VER "0.3")

include($ENV{IDF_PATH}/tools/cmake/project.cmake)
project(cnc_cam)
