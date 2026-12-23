"""Validated import of a complete application-data directory."""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .runtime_data import RUNTIME_FILENAMES, save_runtime_json


@dataclass(frozen=True)
class ImportResult:
    source_directory: Path
    imported: tuple[str, ...]
    missing: tuple[str, ...]


class ImportValidationError(ValueError):
    """Raised before any destination is changed when source files are invalid."""

    def __init__(self, errors: dict[str, str]):
        self.errors = errors
        details = "；".join(f"{name}: {message}" for name, message in errors.items())
        super().__init__(f"配置目录包含无效文件：{details}")


def resolve_import_directory(selected_directory: str | Path) -> Path:
    """Accept either the data directory itself or its project/application root."""
    selected = Path(selected_directory).expanduser().resolve()
    nested = selected / "data"
    direct_count = sum((selected / name).is_file() for name in RUNTIME_FILENAMES)
    nested_count = sum((nested / name).is_file() for name in RUNTIME_FILENAMES)
    return nested if nested_count > direct_count else selected


def _normalize_payload(filename: str, payload: Any) -> Any:
    if filename == "accounts.json":
        accounts = payload.get("accounts") if isinstance(payload, dict) else payload
        if not isinstance(accounts, list) or not all(isinstance(item, dict) for item in accounts):
            raise ValueError("应为账号列表或包含 accounts 列表的对象")
        return {"accounts": accounts}
    if not isinstance(payload, dict):
        raise ValueError("顶层应为 JSON 对象")
    if filename == "courses_full.json" and not isinstance(payload.get("courses"), list):
        raise ValueError("缺少 courses 列表")
    if filename == "selected_courses.json" and not isinstance(payload.get("accounts", {}), dict):
        raise ValueError("accounts 应为对象")
    return payload


def import_config_directory(selected_directory: str | Path) -> ImportResult:
    """Validate every source first, then atomically write each available file."""
    source = resolve_import_directory(selected_directory)
    payloads: dict[str, Any] = {}
    errors: dict[str, str] = {}
    missing: list[str] = []

    for filename in RUNTIME_FILENAMES:
        source_file = source / filename
        if not source_file.is_file():
            missing.append(filename)
            continue
        try:
            with source_file.open("r", encoding="utf-8") as handle:
                payloads[filename] = _normalize_payload(filename, json.load(handle))
        except (OSError, UnicodeError, json.JSONDecodeError, ValueError) as exc:
            errors[filename] = str(exc)

    if errors:
        raise ImportValidationError(errors)
    if not payloads:
        raise FileNotFoundError(f"所选目录中没有可导入的配置文件：{source}")

    for filename, payload in payloads.items():
        # Repository writes target the canonical data directory and never expose
        # account, cookie, or settings content through logs.
        save_runtime_json(filename, payload)

    return ImportResult(source, tuple(payloads), tuple(missing))
