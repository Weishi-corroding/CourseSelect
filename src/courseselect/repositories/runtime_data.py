"""Repositories for mutable application JSON data."""

from __future__ import annotations

import threading
import time
from copy import deepcopy
from typing import Any

from .json_store import atomic_write_json, load_json_or_none
from .paths import data_path, ensure_data_file


RUNTIME_FILENAMES = (
    "accounts.json",
    "cookies.json",
    "courses.json",
    "delete_courses.json",
    "selected_courses.json",
    "courses_full.json",
    "settings.json",
)

_selected_courses_file_lock = threading.Lock()


def load_runtime_json(filename: str, default: Any = None) -> Any:
    """Load one runtime JSON file, returning an isolated default on failure."""
    payload = load_json_or_none(ensure_data_file(filename))
    return deepcopy(default) if payload is None else payload


def save_runtime_json(filename: str, payload: Any, *, indent: int = 4) -> None:
    """Atomically replace one runtime JSON file."""
    atomic_write_json(payload, data_path(filename), indent=indent)


def load_accounts() -> list[dict[str, Any]]:
    payload = load_runtime_json("accounts.json", {"accounts": []})
    accounts = payload.get("accounts", []) if isinstance(payload, dict) else []
    return accounts if isinstance(accounts, list) else []


def save_accounts(accounts: list[dict[str, Any]]) -> None:
    save_runtime_json("accounts.json", {"accounts": accounts})


def _load_mapping(filename: str) -> dict[str, Any]:
    payload = load_runtime_json(filename, {})
    return payload if isinstance(payload, dict) else {}


def load_courses() -> dict[str, Any]:
    return _load_mapping("courses.json")


def save_courses(courses: dict[str, Any]) -> None:
    save_runtime_json("courses.json", courses)


def load_cookies_dict() -> dict[str, Any]:
    return _load_mapping("cookies.json")


def save_cookies_dict(cookies: dict[str, Any]) -> None:
    save_runtime_json("cookies.json", cookies)


def load_delete_courses() -> dict[str, Any]:
    return _load_mapping("delete_courses.json")


def save_delete_courses(courses: dict[str, Any]) -> None:
    save_runtime_json("delete_courses.json", courses)


def load_selected_courses() -> dict[str, Any]:
    payload = _load_mapping("selected_courses.json")
    return payload if isinstance(payload.get("accounts", {}), dict) else {"accounts": {}}


def save_selected_courses_for_user(user_name: str, courses: list[dict[str, Any]]) -> dict[str, Any]:
    """Atomically update one account while preserving other cached accounts."""
    if not user_name:
        raise ValueError("账号名称不能为空")
    with _selected_courses_file_lock:
        payload = load_selected_courses()
        accounts = payload.setdefault("accounts", {})
        accounts[user_name] = {
            "updated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
            "courses": list(courses or []),
        }
        save_runtime_json("selected_courses.json", payload)
        return payload


def selected_courses_for_user(user_name: str) -> list[dict[str, Any]] | None:
    """Return cached courses, or ``None`` if the account has never been cached."""
    accounts = load_selected_courses().get("accounts", {})
    entry = accounts.get(user_name)
    if not isinstance(entry, dict) or "courses" not in entry:
        return None
    courses = entry.get("courses")
    return courses if isinstance(courses, list) else []
