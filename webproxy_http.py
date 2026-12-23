"""Compatibility entry point for courseselect.api.client.webproxy_http."""
import importlib
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent / "src"))
_module = importlib.import_module("courseselect.api.client.webproxy_http")
sys.modules[__name__] = _module
