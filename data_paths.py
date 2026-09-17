"""Canonical locations and backward-compatible migration for local data."""

from __future__ import annotations

import os
import shutil
import sys
from pathlib import Path


APP_ROOT = Path(sys.executable).resolve().parent if getattr(sys, "frozen", False) else Path(__file__).resolve().parent
DATA_DIR = APP_ROOT / "data"

DATA_FILENAMES = (
    "accounts.json",
    "cookies.json",
    "courses.json",
    "delete_courses.json",
    "selected_courses.json",
    "courses_full.json",
    "courses_test.json",
    "settings.json",
)


def data_path(filename: str) -> str:
    """Return the canonical absolute path for a local data file."""
    return str(DATA_DIR / filename)


def ensure_data_file(filename: str) -> str:
    """Return a data-file path, copying a legacy root file on first access.

    Releases before this layout kept these files beside the executable.  Copying
    instead of moving on first access makes the migration safe if the app exits
    part way through startup.  New writes always target ``data/``.
    """
    destination = DATA_DIR / filename
    legacy = APP_ROOT / filename
    if not destination.exists() and legacy.is_file():
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        shutil.copy2(legacy, destination)
    return str(destination)


def ensure_data_dir() -> str:
    os.makedirs(DATA_DIR, exist_ok=True)
    return str(DATA_DIR)
