# -*- coding: utf-8 -*-
"""Cookie 过期自动续期（登录态自愈）的单元测试。

背景：教务系统在登录态失效时会把请求跳回统一登录页，抢课/捡漏线程以前只会
一直刷"权限检查未通过"。现在这类响应会被判定为 Cookie 过期并触发热登录。
"""

import sys
import time
import unittest
from unittest import mock

import course_service

NEW_COOKIES = [
    {"name": "JSESSIONID", "value": "NEW"},
    {"name": "newjwgl", "value": "newjwgl_02"},
]
NEW_COOKIE_STR = "JSESSIONID=NEW; newjwgl=newjwgl_02"
EXPIRED_PAGE = "/dhu/casLogin?ticket=ST-fixture-only"


def _ensure_qt_app():
    """QThread 需要一个 QCoreApplication 才能安全构造（测试里不启动事件循环）。"""
    from PyQt5.QtCore import QCoreApplication
    return QCoreApplication.instance() or QCoreApplication([])


class SessionExpiredDetectionTests(unittest.TestCase):
    def test_cas_login_redirect_is_expired(self):
        self.assertTrue(course_service.is_session_expired(EXPIRED_PAGE))
        self.assertTrue(course_service.is_session_expired(
            "<script>location.href='/dhu/casLogin?ticket=ST-1'</script>"))

    def test_login_page_html_is_expired(self):
        self.assertTrue(course_service.is_session_expired(
            '<!doctype html><html><form action="https://cas.dhu.edu.cn/login"></form></html>'))

    def test_business_json_is_not_expired(self):
        self.assertFalse(course_service.is_session_expired('{"success":true,"aaData":[]}'))
        self.assertFalse(course_service.is_session_expired('{"success":false,"msg":"选课人数已满"}'))

    def test_empty_response_is_not_expired(self):
        # 空串来自网络异常/超时，不能据此去刷账号密码
        self.assertFalse(course_service.is_session_expired(""))
        self.assertFalse(course_service.is_session_expired(None))
        self.assertFalse(course_service.is_session_expired("TIMEOUT"))


class RefreshCookiesForUserTests(unittest.TestCase):
    """refresh_cookies_for_user：重新登录一次，把新 Cookie 写回 cookies.json。"""

    def setUp(self):
        course_service._cookie_refresh_state.clear()
        self.cookies_file = {"张三": "旧Cookie"}
        self.saved = []
        self.accounts = [{"name": "张三", "username": "251310625", "password": "pw"}]

        def _save(data):
            self.saved.append(dict(data))
            self.cookies_file = dict(data)

        self.get_cookies = self._patch("get_cookies", return_value=NEW_COOKIES)
        self._patch("load_accounts", return_value=self.accounts)
        self._patch("load_cookies_dict", side_effect=lambda: dict(self.cookies_file))
        self._patch("save_cookies_dict", side_effect=_save)
        self._patch("_log_to_file")

    def _patch(self, name, **kwargs):
        patcher = mock.patch.object(course_service, name, **kwargs)
        self.addCleanup(patcher.stop)
        return patcher.start()

    def test_success_writes_new_cookie_back(self):
        result = course_service.refresh_cookies_for_user("张三")

        self.assertEqual(result, NEW_COOKIE_STR)
        self.assertEqual(self.cookies_file["张三"], NEW_COOKIE_STR)
        self.assertEqual(self.saved[-1]["张三"], NEW_COOKIE_STR)

    def test_parallel_threads_share_one_login(self):
        """同一个账号的多个线程同时撞上过期，只应真正登录一次。"""
        first = course_service.refresh_cookies_for_user("张三")
        second = course_service.refresh_cookies_for_user("张三")

        self.assertEqual((first, second), (NEW_COOKIE_STR, NEW_COOKIE_STR))
        self.assertEqual(self.get_cookies.call_count, 1)

    def test_failure_enters_cooldown_and_skips_login(self):
        self.get_cookies.side_effect = RuntimeError("用户名或密码错误")

        self.assertIsNone(course_service.refresh_cookies_for_user("张三"))
        self.assertIsNone(course_service.refresh_cookies_for_user("张三"))
        # 冷却期内不再重试，避免连续输错密码把账号撞锁
        self.assertEqual(self.get_cookies.call_count, 1)

    def test_retries_once_cooldown_expires(self):
        course_service._cookie_refresh_state["张三"] = {
            "time": time.monotonic() - course_service._COOKIE_REFRESH_FAIL_COOLDOWN - 1,
            "ok": False,
            "cookies": "",
        }

        self.assertEqual(course_service.refresh_cookies_for_user("张三"), NEW_COOKIE_STR)
        self.assertEqual(self.get_cookies.call_count, 1)

    def test_missing_account_never_logs_in(self):
        self.accounts.clear()  # mock 持有的是同一个列表对象，要原地清空

        self.assertIsNone(course_service.refresh_cookies_for_user("张三"))
        self.assertEqual(self.get_cookies.call_count, 0)


class SessionRefreshMixinTests(unittest.TestCase):
    """Mixin 负责把新 Cookie 应用到工作线程自身。"""

    @classmethod
    def setUpClass(cls):
        try:
            import main_window
        except ImportError as exc:  # pragma: no cover - 仅在无 GUI 依赖时跳过
            raise unittest.SkipTest(f"无法导入 main_window: {exc}")
        cls.main_window = main_window

    def _worker(self, **attrs):
        class _Signal:
            def __init__(self):
                self.messages = []

            def emit(self, message):
                self.messages.append(message)

        worker = self.main_window.SessionRefreshMixin()
        worker.user_name = ""
        worker.cookies = "旧Cookie"
        worker.log_signal = _Signal()
        for key, value in attrs.items():
            setattr(worker, key, value)
        return worker

    def test_refresh_replaces_worker_cookies(self):
        worker = self._worker(user_name="张三")
        with mock.patch.object(self.main_window, "refresh_cookies_for_user",
                               return_value=NEW_COOKIE_STR) as refresh:
            self.assertTrue(worker.refresh_session())

        refresh.assert_called_once_with("张三", report_callback=worker.log_signal.emit)
        self.assertEqual(worker.cookies, NEW_COOKIE_STR)

    def test_single_course_worker_falls_back_to_user_display_name(self):
        worker = self._worker(user_display_name="张三")
        with mock.patch.object(self.main_window, "refresh_cookies_for_user",
                               return_value=NEW_COOKIE_STR) as refresh:
            self.assertTrue(worker.refresh_session())

        self.assertEqual(refresh.call_args[0][0], "张三")

    def test_failed_refresh_keeps_old_cookies_and_warns(self):
        worker = self._worker(user_name="张三")
        with mock.patch.object(self.main_window, "refresh_cookies_for_user",
                               return_value=None):
            self.assertFalse(worker.handle_expired_session("军事理论"))

        self.assertEqual(worker.cookies, "旧Cookie")
        self.assertTrue(any("自动更新未成功" in m for m in worker.log_signal.messages))


class WorkerSessionExpiryRegressionTests(unittest.TestCase):
    """回归：响应被跳回登录页时应自动续 Cookie，而不是空刷"权限检查未通过"。"""

    def setUp(self):
        _ensure_qt_app()
        import main_window
        self.main_window = main_window
        course_service._cookie_refresh_state.clear()

    def _run_pickup(self, judge_response, new_cookies):
        worker = self.main_window.PickUpWorker(
            "旧Cookie", "KC001", ["123"], "张三", interval=0)
        logs = []
        worker.log_signal.connect(logs.append)

        def fake_judge(cookies, course_code):
            worker.stop()  # 只跑一轮，跑完自行退出
            return judge_response

        with mock.patch.object(self.main_window, "access_judge", side_effect=fake_judge), \
                mock.patch.object(self.main_window, "refresh_cookies_for_user",
                                  return_value=new_cookies) as refresh:
            worker.run()
        return worker, logs, refresh

    def test_expired_judge_triggers_relogin_not_warning(self):
        worker, logs, refresh = self._run_pickup(EXPIRED_PAGE, NEW_COOKIE_STR)

        refresh.assert_called_once()
        self.assertEqual(worker.cookies, NEW_COOKIE_STR)
        self.assertFalse([m for m in logs if "权限检查未通过" in m])

    def test_failed_relogin_warns_but_does_not_report_permission_denied(self):
        worker, logs, _refresh = self._run_pickup(EXPIRED_PAGE, None)

        self.assertEqual(worker.cookies, "旧Cookie")
        self.assertTrue(any("自动更新未成功" in m for m in logs))
        self.assertFalse([m for m in logs if "权限检查未通过" in m])

    def test_normal_json_failure_still_reports_permission_denied(self):
        """真正的权限失败（返回 JSON 但没有 success）不该被误判成过期。"""
        worker, logs, refresh = self._run_pickup('{"success":false,"msg":"不在选课范围"}', None)

        refresh.assert_not_called()
        self.assertTrue(any("权限检查未通过" in m for m in logs))


if __name__ == "__main__":
    unittest.main()
