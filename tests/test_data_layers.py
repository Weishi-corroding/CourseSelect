"""Offline checks for repositories, configuration, and API client boundaries."""

import json
import shutil
import unittest
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import MagicMock, patch
from uuid import uuid4

from courseselect.api.client import captcha
from courseselect.config import AppSettings, load_app_settings, save_app_settings
from courseselect.repositories import ImportValidationError, import_config_directory
from courseselect.repositories import paths


class RuntimeImportTests(unittest.TestCase):
    def setUp(self):
        self.root = Path("artifacts") / f"test-data-layers-{uuid4().hex}"
        self.source_data = self.root / "source" / "data"
        self.destination = self.root / "destination" / "data"
        self.source_data.mkdir(parents=True)
        self.destination.mkdir(parents=True)
        self.stack = ExitStack()
        self.stack.enter_context(patch.object(paths, "APP_ROOT", self.root / "destination"))
        self.stack.enter_context(patch.object(paths, "DATA_DIR", self.destination))

    def tearDown(self):
        self.stack.close()
        shutil.rmtree(self.root, ignore_errors=True)

    def write_source(self, filename, payload):
        (self.source_data / filename).write_text(
            json.dumps(payload, ensure_ascii=False), encoding="utf-8")

    def test_project_root_imports_all_runtime_files(self):
        fixtures = {
            "accounts.json": {"accounts": [{"name": "演示"}]},
            "cookies.json": {"演示": "mock-cookie"},
            "courses.json": {"演示": ["100"]},
            "delete_courses.json": {"演示": []},
            "selected_courses.json": {"accounts": {"演示": {"courses": []}}},
            "courses_full.json": {"meta": {"term_id": 88}, "courses": []},
            "settings.json": {"dark_mode": False, "future_option": 7},
        }
        for filename, payload in fixtures.items():
            self.write_source(filename, payload)

        result = import_config_directory(self.root / "source")

        self.assertEqual(result.source_directory, self.source_data.resolve())
        self.assertEqual(set(result.imported), set(fixtures))
        self.assertFalse(result.missing)
        for filename, payload in fixtures.items():
            imported = json.loads((self.destination / filename).read_text(encoding="utf-8"))
            self.assertEqual(imported, payload)

    def test_invalid_source_aborts_before_any_write(self):
        original = {"accounts": [{"name": "保留"}]}
        (self.destination / "accounts.json").write_text(
            json.dumps(original, ensure_ascii=False), encoding="utf-8")
        self.write_source("accounts.json", {"accounts": [{"name": "替换"}]})
        (self.source_data / "settings.json").write_text("{broken", encoding="utf-8")

        with self.assertRaises(ImportValidationError):
            import_config_directory(self.source_data)

        stored = json.loads((self.destination / "accounts.json").read_text(encoding="utf-8"))
        self.assertEqual(stored, original)


class PathTests(unittest.TestCase):
    def test_source_root_and_packaged_resource_are_stable_after_layering(self):
        self.assertTrue((paths.APP_ROOT / "pyproject.toml").is_file())
        self.assertTrue(paths.resource_path("assets", "logo.ico").is_file())


class SettingsTests(unittest.TestCase):
    def test_save_preserves_unknown_settings(self):
        root = Path("artifacts") / f"test-data-layers-{uuid4().hex}"
        root.mkdir(parents=True)
        try:
            with ExitStack() as stack:
                stack.enter_context(patch.object(paths, "APP_ROOT", root))
                stack.enter_context(patch.object(paths, "DATA_DIR", root / "data"))
                paths.DATA_DIR.mkdir()
                (paths.DATA_DIR / "settings.json").write_text(
                    json.dumps({"future_option": 7}), encoding="utf-8")

                save_app_settings(AppSettings(push_token="mock", dark_mode=False))
                self.assertEqual(load_app_settings(), AppSettings(push_token="mock", dark_mode=False))
                payload = json.loads((paths.DATA_DIR / "settings.json").read_text(encoding="utf-8"))
                self.assertEqual(payload["future_option"], 7)
        finally:
            shutil.rmtree(root, ignore_errors=True)


class CaptchaClientTests(unittest.TestCase):
    def test_captcha_request_is_owned_by_api_client(self):
        response = MagicMock()
        response.content = b"image"
        response.__enter__.return_value = response
        response.__exit__.return_value = False
        with patch.object(captcha, "WebProxySession") as factory:
            session = factory.return_value.__enter__.return_value
            request = session.get
            request.return_value = response
            self.assertEqual(captcha.fetch_captcha_image({"JSESSIONID": "mock"}), b"image")
        self.assertIn("/dhu/captcha/code", request.call_args.args[0])
        response.raise_for_status.assert_called_once_with()


if __name__ == "__main__":
    unittest.main()
