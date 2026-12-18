"""Where everything lives, for the Python build scripts.

Every root derives from this file's location; if it moves, change PROJECT_ROOT only.
"""

from pathlib import Path

# This file sits one level below the checkout root.
PROJECT_ROOT = Path(__file__).resolve().parent.parent

APP_DIR = PROJECT_ROOT / "app"
DATA_DIR = PROJECT_ROOT / "data"
TOOLS_DIR = PROJECT_ROOT / "tools"
BIN_DIR = PROJECT_ROOT / "bin"

DICTS = DATA_DIR / "dicts"
INDEX_DB = DATA_DIR / "index.db"
MANIFEST = DATA_DIR / "dictionaries.json"
CONFIG = DATA_DIR / "config.json"
OCR_BIN = BIN_DIR / "yomi"
