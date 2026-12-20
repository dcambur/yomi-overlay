# yomi-dict: dictionary import and lookup on hoshidicts (GPL-3.0), for the app.
cmake_minimum_required(VERSION 3.22.1)
project(yomi_dict LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 23)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

add_subdirectory(vendor/hoshidicts EXCLUDE_FROM_ALL)

add_executable(yomi-dict yomi-dict.cpp)
target_link_libraries(yomi-dict PRIVATE hoshidicts glaze::glaze)
