"""Compatibility entry point for courseselect.repositories.json_store."""
import importlib
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent / "src"))
_module = importlib.import_module("courseselect.repositories.json_store")
sys.modules[__name__] = _module
