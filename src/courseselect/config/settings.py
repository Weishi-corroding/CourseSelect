"""Application settings model and persistence orchestration."""

from __future__ import annotations

from dataclasses import dataclass

from ..repositories import load_runtime_json, save_runtime_json


@dataclass(frozen=True)
class AppSettings:
    push_token: str = ""
    dark_mode: bool = True


def load_app_settings() -> AppSettings:
    payload = load_runtime_json("settings.json", {})
    if not isinstance(payload, dict):
        return AppSettings()
    push_token = payload.get("push_token", "")
    dark_mode = payload.get("dark_mode", True)
    return AppSettings(
        push_token=push_token if isinstance(push_token, str) else "",
        dark_mode=dark_mode if isinstance(dark_mode, bool) else True,
    )


def save_app_settings(settings: AppSettings) -> None:
    payload = load_runtime_json("settings.json", {})
    if not isinstance(payload, dict):
        payload = {}
    payload.update({
        "push_token": settings.push_token,
        "dark_mode": settings.dark_mode,
    })
    save_runtime_json("settings.json", payload)
