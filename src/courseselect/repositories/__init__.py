"""Persistence boundary for CourseSelect runtime data."""

from .importer import ImportResult, ImportValidationError, import_config_directory
from .json_store import atomic_write_json, load_json_or_none, read_json
from .paths import APP_ROOT, DATA_DIR, data_path, ensure_data_dir, ensure_data_file, resource_path
from .runtime_data import (
    RUNTIME_FILENAMES,
    load_accounts,
    load_cookies_dict,
    load_courses,
    load_delete_courses,
    load_runtime_json,
    load_selected_courses,
    save_accounts,
    save_cookies_dict,
    save_courses,
    save_delete_courses,
    save_runtime_json,
    save_selected_courses_for_user,
    selected_courses_for_user,
)

__all__ = [
    "APP_ROOT", "DATA_DIR", "ImportResult", "ImportValidationError",
    "RUNTIME_FILENAMES", "atomic_write_json", "data_path", "ensure_data_dir",
    "ensure_data_file", "import_config_directory", "load_accounts",
    "load_cookies_dict", "load_courses", "load_delete_courses",
    "load_json_or_none", "load_runtime_json", "load_selected_courses", "read_json",
    "resource_path", "save_accounts", "save_cookies_dict", "save_courses",
    "save_delete_courses", "save_runtime_json", "save_selected_courses_for_user",
    "selected_courses_for_user",
]
