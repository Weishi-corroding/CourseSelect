"""Offline checks for term isolation and automatic session renewal."""
import unittest
import os
os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
if os.path.isdir("C:/Windows/Fonts"):
    os.environ.setdefault("QT_QPA_FONTDIR", "C:/Windows/Fonts")
from contextlib import ExitStack
from unittest.mock import patch, MagicMock

from courseselect.api.client import course_catalog as fetcher
from courseselect.api.client import course_selection as service
from courseselect import course_query_window as query
from courseselect.course_query_window import FetchCoursesThread
from courseselect.repositories import runtime_data as repository


class CatalogTermTests(unittest.TestCase):
    def setUp(self):
        self.old = {"kcbh": "shared", "timetable": {"classes": [{"cttId": "old"}]}}
        self.snapshot = {"meta": {"term_id": 88}, "courses": [self.old]}

    def test_only_same_term_preserves_details(self):
        for term, expected_merge in [(88, True), ("88", True), (89, False)]:
            with self.subTest(term=term), patch.object(
                fetcher, "load_json_or_none", return_value=self.snapshot
            ):
                rows, merged = fetcher.merge_with_existing_file(
                    "unused", [{"kcbh": "shared"}], term_id=term,
                    keep_existing_details=True,
                )
                self.assertEqual(merged, expected_merge)
                self.assertEqual("timetable" in rows[0], expected_merge)

    def test_unknown_term_is_not_merged(self):
        for snapshot in ([self.old], {"courses": [self.old]},
                         {"meta": None, "courses": [self.old]}):
            with self.subTest(snapshot=snapshot), patch.object(
                fetcher, "load_json_or_none", return_value=snapshot
            ):
                rows, merged = fetcher.merge_with_existing_file(
                    "unused", [{"kcbh": "new"}], term_id=89)
                self.assertFalse(merged)
                self.assertEqual(rows, [{"kcbh": "new"}])

    def test_cli_partial_modes_do_not_relabel_old_term(self):
        for mode in (["--list-only"], ["--limit", "1"]):
            with self.subTest(mode=mode), ExitStack() as stack:
                stack.enter_context(patch("sys.argv", ["fetch", "--term", "89", *mode]))
                stack.enter_context(patch.object(fetcher, "load_cookies_dict", return_value={"demo": "mock"}))
                stack.enter_context(patch.object(fetcher, "fetch_course_list", return_value=[{"kcbh": "new"}]))
                stack.enter_context(patch.object(fetcher, "fetch_course_timetable", return_value={"classes": []}))
                stack.enter_context(patch.object(fetcher, "load_json_or_none", return_value=self.snapshot))
                stack.enter_context(patch.object(fetcher, "log"))
                save = stack.enter_context(patch.object(fetcher, "save_json"))
                fetcher.main()
                output = save.call_args.args[0]
                self.assertEqual(output["meta"]["term_id"], 89)
                self.assertEqual([row["kcbh"] for row in output["courses"]], ["new"])

    def test_gui_partial_refresh_checks_term(self):
        from courseselect import course_query_window as query
        for term, expected in [(88, ["shared", "new"]), (89, ["new"])]:
            with self.subTest(term=term), ExitStack() as stack:
                stack.enter_context(patch.object(query, "fetch_course_list", return_value=[{"kcbh": "new"}]))
                stack.enter_context(patch.object(query, "fetch_course_timetable", return_value={"classes": []}))
                stack.enter_context(patch.object(fetcher, "load_json_or_none", return_value=self.snapshot))
                save = stack.enter_context(patch.object(query, "save_json"))
                worker = FetchCoursesThread("mock", ["new"], term_id=term, skip_polite_wait=True)
                worker.run()
                output = save.call_args.args[0]
                self.assertEqual([row["kcbh"] for row in output["courses"]], expected)


class SessionRenewalTests(unittest.TestCase):
    def test_generic_html_does_not_trigger_login(self):
        for response in ("", "TIMEOUT", "<html>503 Service Unavailable</html>",
                         "<!DOCTYPE html><title>502 Bad Gateway</title>",
                         '{"success": false, "msg": "Full"}'):
            with self.subTest(response=response):
                self.assertFalse(service.is_session_expired(response))
        for response in ('<script>location="/dhu/casLogin"</script>',
                         '<SCRIPT>location="/DHU/CASLOGIN"</SCRIPT>',
                         '<html><form action="https://cas.dhu.edu.cn/login"></form></html>'):
            self.assertTrue(service.is_session_expired(response))

    def test_transport_preserves_login_redirect_url_for_workers(self):
        response = MagicMock()
        response.url = "https://jwgl.dhu.edu.cn/DHU/CASLOGIN"
        response.text = "<html>login</html>"
        session = MagicMock()
        session.post.return_value = response
        with patch.object(service, "_get_session", return_value=session):
            result = service._requests_post("https://example.test", "", "stale")
        self.assertTrue(service.is_session_expired(result))

    def test_catalog_refresh_uses_current_account_and_retries_once(self):
        calls = []

        def fetch(cookie):
            calls.append(cookie)
            if cookie == "stale":
                raise query.SessionExpired("redirect")
            return ["ok"]

        worker = query.FetchCoursesThread("stale", user_name="甲")
        with patch.object(query, "refresh_cookies_for_user", return_value="fresh") as refresh:
            self.assertEqual(worker._call_with_relogin(fetch), ["ok"])
        refresh.assert_called_once()
        self.assertEqual(refresh.call_args.args[0], "甲")
        self.assertEqual(calls, ["stale", "fresh"])

    def test_slow_login_windows_start_at_completion(self):
        for success, duration, window in [(True, 35, 30), (False, 65, 60)]:
            with self.subTest(success=success), ExitStack() as stack:
                clock = [1000]
                stack.enter_context(patch.object(service.time, "monotonic", side_effect=lambda: clock[0]))
                stack.enter_context(patch.object(service, "_cookie_refresh_state", {}))
                stack.enter_context(patch.object(service, "load_accounts", return_value=[
                    {"name": "demo", "username": "demo", "password": "unused"}]))
                stack.enter_context(patch.object(service, "load_cookies_dict", return_value={}))
                stack.enter_context(patch.object(service, "save_cookies_dict"))
                stack.enter_context(patch.object(service, "_log_to_file"))

                def slow_login(*args, **kwargs):
                    clock[0] += duration
                    if not success:
                        raise RuntimeError("simulated failure")
                    return [{"name": "mock", "value": "unused"}]

                login = stack.enter_context(patch.object(service, "get_cookies", side_effect=slow_login))
                first = service.refresh_cookies_for_user("demo")
                finished = clock[0]
                clock[0] = finished + window - 1
                self.assertEqual(service.refresh_cookies_for_user("demo"), first)
                self.assertEqual(login.call_count, 1)
                clock[0] = finished + window
                service.refresh_cookies_for_user("demo")
                self.assertEqual(login.call_count, 2)


class SelectedCourseCacheTests(unittest.TestCase):
    def test_accounts_share_one_file_without_overwriting_each_other(self):
        stored = {"accounts": {}}

        def write(data, _path):
            stored.clear()
            stored.update(data)

        with patch.object(repository, "load_selected_courses", side_effect=lambda: stored.copy()), \
             patch.object(repository, "save_runtime_json",
                          side_effect=lambda _filename, data: write(data, None)):
            repository.save_selected_courses_for_user("甲", [{"courseCode": "A"}])
            repository.save_selected_courses_for_user("乙", [])
            self.assertEqual(repository.selected_courses_for_user("甲"), [{"courseCode": "A"}])
            self.assertEqual(repository.selected_courses_for_user("乙"), [])
            self.assertIsNone(repository.selected_courses_for_user("未查询"))

    def test_successful_worker_query_saves_before_emitting_result(self):
        from courseselect import main_window as ui
        courses = [{"courseCode": "A", "classTime1": "周一.1.2节"}]
        events = []
        worker = ui.SelectedCoursesWorker("cookie", user_name="甲")
        worker.result_signal.connect(lambda rows: events.append(("result", rows)))
        with patch.object(ui, "query_selected_courses", return_value="response"), \
             patch.object(ui, "parse_selected_courses_response", return_value=(courses, {})), \
             patch.object(ui, "save_selected_courses_for_user",
                          side_effect=lambda user, rows: events.append(("save", user, rows))):
            worker.run()
        self.assertEqual(events, [("save", "甲", courses), ("result", courses)])

    def test_selected_course_redirect_refreshes_and_retries(self):
        from courseselect import main_window as ui
        events = []
        worker = ui.SelectedCoursesWorker("stale", user_name="甲")
        worker.result_signal.connect(lambda rows: events.append(rows))
        responses = ['<script>location="/dhu/casLogin"</script>',
                     '{"success": true, "enrollCourses": []}']
        with patch.object(ui, "query_selected_courses", side_effect=responses) as request, \
             patch.object(ui, "refresh_cookies_for_user", return_value="fresh") as refresh, \
             patch.object(ui, "save_selected_courses_for_user"):
            worker.run()
        refresh.assert_called_once()
        self.assertEqual(request.call_args_list[1].args, ("fresh",))
        self.assertEqual(events, [[]])


class CourseConflictTests(unittest.TestCase):
    @staticmethod
    def engine(weeks="1-16周", time_slot="周一.1.2节"):
        return query.CourseQueryEngine({"courses": [{
            "kcbh": "NEW", "kcmc": "候选课", "timetable": {"classes": [{
                "cttId": "1", "maxCnt": 10, "applyCnt": 0,
                "schedule": [{"weeks": weeks, "time_slot": time_slot, "classroom": "松100"}],
            }]},
        }]})

    @staticmethod
    def selected(weeks="1-16周", time_slot="周一.2.3节"):
        return [{"useWeek1": weeks, "classTime1": time_slot}]

    def test_overlapping_day_period_and_week_is_filtered(self):
        self.assertEqual(self.engine().query(selected_courses=self.selected()), [])

    def test_disjoint_week_period_or_day_is_kept(self):
        cases = [
            ("1-8周", "周一.1.2节", "9-16周", "周一.2.3节"),
            ("1-16周", "周一.1.2节", "1-16周", "周一.3.4节"),
            ("1-16周", "周一.1.2节", "1-16周", "周二.1.2节"),
            ("1-16周(单)", "周一.1.2节", "1-16周(双)", "周一.1.2节"),
        ]
        for candidate_weeks, candidate_time, selected_weeks, selected_time in cases:
            with self.subTest(candidate=(candidate_weeks, candidate_time)):
                results = self.engine(candidate_weeks, candidate_time).query(
                    selected_courses=self.selected(selected_weeks, selected_time))
                self.assertEqual(len(results), 1)

    def test_unparseable_time_is_not_treated_as_conflict(self):
        self.assertEqual(len(self.engine(time_slot="待定").query(
            selected_courses=self.selected())), 1)
        self.assertEqual(len(self.engine().query(
            selected_courses=[{"classTime1": "待定", "useWeek1": "1-16周"}])), 1)

    def test_time_parser_accepts_ranges(self):
        self.assertEqual(query.parse_time_slot("星期三第10-12节"), (3, [10, 11, 12]))


class ResponsiveInterfaceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from PyQt5.QtWidgets import QApplication
        cls.app = QApplication.instance() or QApplication([])

    def setUp(self):
        from courseselect import main_window as ui
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.stack.enter_context(patch.object(ui.ProductionGlassmorphismUI, 'load_settings'))
        for name, value in [('load_accounts', []), ('load_courses', {}),
                            ('load_delete_courses', {}), ('load_cookies_dict', {})]:
            self.stack.enter_context(patch.object(ui, name, return_value=value))
        self.window = ui.ProductionGlassmorphismUI()
        self.controller = self.window.interface_scale
        self.controller.set_scale(1.0)
        self.window.show()
        self.app.processEvents()

    def tearDown(self):
        self.window.close()
        self.window.deleteLater()
        self.app.processEvents()

    def test_ctrl_wheel_over_combo_zooms_without_changing_selection(self):
        from PyQt5.QtCore import QPoint, QPointF, Qt
        from PyQt5.QtGui import QWheelEvent
        combo = self.window.query_panel.day_combo
        before = combo.currentIndex()
        event = QWheelEvent(QPointF(10, 10), QPointF(10, 10), QPoint(), QPoint(0, 120),
                            Qt.NoButton, Qt.ControlModifier, Qt.NoScrollPhase, False)
        self.app.sendEvent(combo, event)
        self.assertAlmostEqual(self.controller.scale, 1.05)
        self.assertEqual(combo.currentIndex(), before)
        regular = QWheelEvent(QPointF(10, 10), QPointF(10, 10), QPoint(), QPoint(0, 120),
                              Qt.NoButton, Qt.NoModifier, Qt.NoScrollPhase, False)
        self.assertFalse(self.controller.eventFilter(combo, regular))

    def test_small_window_and_zoom_keep_content_scrollable(self):
        from PyQt5.QtWidgets import QScrollArea
        for width, height in [(1920, 1000), (1280, 680), (960, 500)]:
            for scale in (0.65, 1.0, 1.5):
                with self.subTest(size=(width, height), scale=scale):
                    self.window.resize(width, height)
                    self.controller.set_scale(scale)
                    self.window.tabs.setCurrentIndex(self.window.query_tab_index)
                    self.app.processEvents()
                    self.assertLessEqual(self.window.width(), width)
                    self.assertLessEqual(self.window.height(), height)
                    self.assertGreater(self.window.query_panel.table.height(), 0)
                    panel = self.window.query_panel
                    self.assertLessEqual(panel.code_input.geometry().bottom(), panel.day_combo.geometry().top())
                    self.assertLessEqual(panel.day_combo.geometry().bottom(), panel.teacher_input.geometry().top())
                    self.window.tabs.setCurrentIndex(0)
                    self.app.processEvents()
                    area = self.window.workspace_scroll
                    self.assertIsInstance(area, QScrollArea)
                    area.ensureWidgetVisible(self.window.start_stop_button)
                    self.app.processEvents()
                    point = self.window.start_stop_button.mapTo(area.viewport(), self.window.start_stop_button.rect().center())
                    self.assertTrue(area.viewport().rect().contains(point))

    def test_dialog_inherits_zoom_and_fits_available_screen(self):
        from courseselect import main_window as ui
        from PyQt5.QtCore import QEvent
        from PyQt5.QtWidgets import QScrollArea
        self.controller.set_scale(1.5)
        dialog = ui.StyledInputDialog(self.window, 'Test', 'Input')
        dialog.show()
        self.app.processEvents()
        self.assertTrue(dialog.findChildren(QScrollArea))
        available = dialog.screen().availableGeometry()
        self.assertLessEqual(dialog.height(), available.height())
        self.assertLessEqual(dialog.width(), available.width())
        dialog.close()
        dialog.deleteLater()
        self.app.sendPostedEvents(None, QEvent.DeferredDelete)

    def test_fetch_confirmation_keeps_native_layout_and_readable_size(self):
        from PyQt5.QtCore import QEvent
        from PyQt5.QtWidgets import QScrollArea

        self.controller.set_scale(1.0)
        dialog, checkbox = self.window.query_panel._build_fetch_confirmation(
            "即将从教务系统重新抓取全部课程的详细开课信息。")
        self.controller.eventFilter(dialog, QEvent(QEvent.Show))
        self.assertFalse(dialog.property("responsiveDialog"))
        self.assertFalse(dialog.findChildren(QScrollArea))
        self.assertGreaterEqual(dialog.minimumWidth(), 460)
        self.assertGreaterEqual(dialog.minimumHeight(), 210)
        self.assertIs(checkbox.parent(), dialog)
        available = dialog.screen().availableGeometry()
        self.assertLessEqual(dialog.minimumWidth(), round(available.width() * 0.9))
        self.assertLessEqual(dialog.minimumHeight(), round(available.height() * 0.9))
        dialog.deleteLater()
        self.app.sendPostedEvents(None, QEvent.DeferredDelete)

    def test_config_directory_import_refreshes_settings_accounts_and_catalog(self):
        from pathlib import Path
        from courseselect import main_window as ui
        from courseselect.repositories import ImportResult, RUNTIME_FILENAMES

        result = ImportResult(Path("mock/data"), tuple(RUNTIME_FILENAMES), ())
        with patch.object(ui.QFileDialog, "getExistingDirectory", return_value="mock"), \
             patch.object(ui, "import_data_directory", return_value=result), \
             patch.object(ui.QMessageBox, "information"), \
             patch.object(self.window, "load_settings") as load_settings, \
             patch.object(self.window, "apply_glassmorphism_style") as apply_style, \
             patch.object(self.window, "load_initial_data") as load_data, \
             patch.object(self.window.query_panel, "reload_default_data") as reload_catalog:
            self.window.import_config_directory()

        load_settings.assert_called_once_with()
        apply_style.assert_called_once_with()
        load_data.assert_called_once_with()
        reload_catalog.assert_called_once_with()

    def test_custom_dialogs_remain_usable_and_fit_the_screen(self):
        from courseselect import course_query_window as course_query
        from courseselect import main_window as ui
        from PyQt5.QtCore import QEvent
        from PyQt5.QtWidgets import QScrollArea

        with patch.object(ui.CaptchaDialog, "_fetch_captcha_image"):
            dialogs = [
                ui.StyledInputDialog(self.window, "输入", "请输入内容"),
                ui.CaptchaDialog(self.window, "cookie"),
                ui.SelectAccountsDialog(self.window, []),
                ui.AccountEditorDialog(self.window),
                ui.ManageAccountsDialog(self.window, []),
                ui.SelectCoursesDialog(self.window, {}),
                ui.SelectedCoursesDialog(self.window, "测试", []),
                course_query.FetchProgressDialog(self.window.query_panel, MagicMock()),
            ]
        for dialog in dialogs:
            with self.subTest(dialog=type(dialog).__name__):
                dialog.show()
                self.app.processEvents()
                available = dialog.screen().availableGeometry()
                self.assertGreaterEqual(dialog.width(), 300)
                self.assertGreaterEqual(dialog.height(), 180)
                self.assertLessEqual(dialog.width(), round(available.width() * 0.9))
                self.assertLessEqual(dialog.height(), round(available.height() * 0.9))
                self.assertTrue(dialog.findChildren(QScrollArea))
                dialog.close()
                dialog.deleteLater()
                self.app.sendPostedEvents(None, QEvent.DeferredDelete)
