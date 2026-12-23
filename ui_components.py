"""Compatibility entry point for courseselect.ui_components."""
import importlib
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent / "src"))
_module = importlib.import_module("courseselect.ui_components")
sys.modules[__name__] = _module
