#!/bin/bash
# Where everything lives, for the shell scripts. Source this; don't run it.
#
#   . "$(dirname "${BASH_SOURCE[0]}")/paths.sh"
#
# The shell counterpart to paths.js and paths.py.

_PATHS_SH_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# This file sits one level below the checkout root.
PROJECT_ROOT="$(cd "$_PATHS_SH_DIR/.." && pwd)"

APP_DIR="$PROJECT_ROOT/app"
DATA_DIR="$PROJECT_ROOT/data"
TOOLS_DIR="$PROJECT_ROOT/tools"
BIN_DIR="$PROJECT_ROOT/bin"
# Copied wholesale into the .app, so only the loader may live here.
SHELL_DIR="$APP_DIR/shell"

OCR_SRC="$PROJECT_ROOT/ocr/Sources"
OCR_BIN="$BIN_DIR/yomi"
DICT_BIN="$BIN_DIR/yomi-dict"

export PROJECT_ROOT APP_DIR DATA_DIR TOOLS_DIR BIN_DIR SHELL_DIR \
       OCR_SRC OCR_BIN DICT_BIN
