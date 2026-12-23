"""Compatibility entry point for courseselect.api.client.course_catalog."""
import importlib
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent / "src"))
_module = importlib.import_module("courseselect.api.client.course_catalog")
if __name__ == "__main__":
    _module.main()
else:
    sys.modules[__name__] = _module
