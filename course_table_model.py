"""Compatibility entry point for courseselect.course_table_model."""
import importlib
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent / "src"))
_module = importlib.import_module("courseselect.course_table_model")
sys.modules[__name__] = _module
