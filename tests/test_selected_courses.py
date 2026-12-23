# -*- coding: utf-8 -*-
"""查询已选课程（initSelCourses）的解析与展示测试。

响应结构取自教务系统真实返回：字段名原样保留，值做了替换。之前这里用的是
现实中不存在的合成 ``aaData`` 结构，所以"取错字段 → 永远显示未查询到课程"
这个 bug 一直没被测出来。
"""

import json
import unittest
from unittest.mock import patch

import course_service


def enroll_course(**overrides):
    """一条真实结构的已选课程记录（对应 enrollCourses 里的元素）。"""
    row = {
        "teachName": "任采璇", "courseCode": "016011", "jxbdm": "288496",
        "catetory": "通识教育", "credit": 4.0, "courseName": "文科数学（上）",
        "classNo": 1, "teachNo": "10145252", "allowSC": 1, "pd": "0", "delStatus": "",
        "useWeek1": "3-18周", "useWeek2": "3-18周", "useWeek3": "", "useWeek4": "",
        "classRoom1": "松2109", "classRoom2": "松2109", "classRoom3": "", "classRoom4": "",
        "classTime1": "周三.7.8节", "classTime2": "周五.1.2节",
        "classTime3": None, "classTime4": None,
        "email": "", "phone": "",
    }
    row.update(overrides)
    return row


def selected_courses_response(enroll=None, selected=None):
    """真实结构的 initSelCourses 响应。

    enrollCourses 是已选课程；同一响应里的 selectedCourses 是"第一次选课志愿"，
    对应页面上另一张表。
    """
    return json.dumps({
        "selectedCourses": selected if selected is not None else [],
        "credits": [19.5, 0.0],
        "sct": {"selectCourseStatus": "2", "selectSemester": {"id": 88}},
        "success": True,
        "enrollCourses": enroll if enroll is not None else [enroll_course()],
    }, ensure_ascii=False)


class SelectedCoursesServiceTests(unittest.TestCase):
    def test_query_uses_selected_courses_endpoint_with_empty_body(self):
        cookies = "JSESSIONID=test; newjwgl=test"
        with patch("course_service._requests_post", return_value="{}") as request_post:
            self.assertEqual(course_service.query_selected_courses(cookies), "{}")

        request_post.assert_called_once_with(
            "https://jwgl.dhu.edu.cn/dhu/selectcourse/initSelCourses",
            "",
            cookies,
            headers_extra={
                "Referer": "https://jwgl.dhu.edu.cn/dhu/selectcourse/toSSC",
                "Content-Length": "0",
                "Sec-Fetch-Dest": "empty",
                "Sec-Fetch-Mode": "cors",
                "Sec-Fetch-Site": "same-origin",
            },
            timeout=15,
        )

    def test_parse_reads_enroll_courses(self):
        courses, payload = course_service.parse_selected_courses_response(
            selected_courses_response())

        self.assertEqual(payload["success"], True)
        self.assertEqual(len(courses), 1)
        self.assertEqual(courses[0]["courseCode"], "016011")
        self.assertEqual(courses[0]["courseName"], "文科数学（上）")

    def test_parse_keeps_every_enrolled_course(self):
        courses, _payload = course_service.parse_selected_courses_response(
            selected_courses_response(enroll=[
                enroll_course(courseCode="016011"),
                enroll_course(courseCode="320002", courseName="军训"),
                enroll_course(courseCode="236001", courseName="锦绣中国"),
            ]))

        self.assertEqual([c["courseCode"] for c in courses],
                         ["016011", "320002", "236001"])

    def test_parse_ignores_first_choice_intent_list(self):
        """selectedCourses 是选课志愿，不是已选课程，不能拿来当查询结果。"""
        courses, _payload = course_service.parse_selected_courses_response(
            selected_courses_response(
                enroll=[],
                selected=[{"courseCode": "999999", "courseName": "某志愿课程"}]))

        self.assertEqual(courses, [])

    def test_parse_treats_empty_enroll_courses_as_no_course(self):
        courses, _payload = course_service.parse_selected_courses_response(
            selected_courses_response(enroll=[]))

        self.assertEqual(courses, [])

    def test_parse_rejects_expired_login_page(self):
        with self.assertRaisesRegex(ValueError, "登录状态"):
            course_service.parse_selected_courses_response('<!doctype html><html><form action="https://cas.dhu.edu.cn/login"></form></html>')

    def test_nested_authoritative_empty_roster_does_not_fall_through(self):
        courses, _ = course_service.parse_selected_courses_response({
            "enrollCourses": {"rows": []}, "data": [enroll_course()]})
        self.assertEqual(courses, [])

    def test_unknown_success_shape_cannot_erase_existing_roster(self):
        with self.assertRaisesRegex(ValueError, "无法识别"):
            course_service.parse_selected_courses_response({"success": True, "newLayout": []})

    def test_parse_rejects_bare_cas_login_marker(self):
        # 教务对过期请求就是回这一行 13 个字符，不是完整登录页
        with self.assertRaisesRegex(ValueError, "登录状态"):
            course_service.parse_selected_courses_response("/dhu/casLogin")

    def test_parse_surfaces_server_failure_message(self):
        with self.assertRaisesRegex(ValueError, "没有选课权限"):
            course_service.parse_selected_courses_response({"success": False, "msg": "没有选课权限"})


def _ensure_qt_app():
    """QThread 需要一个 QCoreApplication 才能安全构造（测试里不启动事件循环）。"""
    from PyQt5.QtCore import QCoreApplication
    return QCoreApplication.instance() or QCoreApplication([])


class SelectedCoursesDialogTests(unittest.TestCase):
    """表格只展示已知字段，不再把原始英文键名平铺成几十列。"""

    @classmethod
    def setUpClass(cls):
        _ensure_qt_app()
        import main_window
        cls.dialog = main_window.SelectedCoursesDialog

    def test_columns_follow_real_field_names(self):
        columns = self.dialog._build_columns([enroll_course()])

        self.assertEqual([label for label, _key in columns],
                         ["课程代码", "课程名称", "学分", "课程类别", "班序", "教师", "上课时间地点"])

    def test_unknown_fields_are_not_flattened_into_columns(self):
        columns = self.dialog._build_columns([enroll_course()])
        labels = {label for label, _key in columns}

        for noise in ("jxbdm", "teachNo", "allowSC", "pd", "delStatus", "email", "phone"):
            self.assertNotIn(noise, labels)

    def test_row_matches_column_order(self):
        columns = self.dialog._build_columns([enroll_course()])
        values = self.dialog._row_values(enroll_course(), columns)

        self.assertEqual(values[:6], ["016011", "文科数学（上）", "4.0", "通识教育", "1", "任采璇"])

    def test_schedule_joins_week_time_and_room(self):
        values = self.dialog._row_values(
            enroll_course(), self.dialog._build_columns([enroll_course()]))

        self.assertEqual(values[-1], "3-18周 周三.7.8节 松2109\n3-18周 周五.1.2节 松2109")

    def test_schedule_tolerates_missing_slots(self):
        course = enroll_course(classTime1=None, classRoom1="", useWeek1="",
                               classTime2="", classRoom2="", useWeek2="")

        self.assertEqual(self.dialog._format_schedule(course), "")

    def test_unknown_shape_falls_back_to_raw_keys(self):
        """教务整份改了字段名时，退回平铺，至少不丢数据。"""
        columns = self.dialog._build_columns([{"foo": 1, "bar": 2}])

        self.assertEqual([label for label, _key in columns], ["foo", "bar"])


class SelectedCoursesWorkerTests(unittest.TestCase):
    """Cookie 过期时，只读查询也应自动重登而不是让用户手动更新。"""

    def setUp(self):
        _ensure_qt_app()
        import main_window
        self.main_window = main_window

    def _worker(self):
        worker = self.main_window.SelectedCoursesWorker("旧Cookie", user_name="张三")
        self.results, self.errors = [], []
        worker.result_signal.connect(self.results.append)
        worker.error_signal.connect(self.errors.append)
        return worker

    def test_expired_cookie_triggers_relogin_and_retry(self):
        responses = iter(["/dhu/casLogin", selected_courses_response()])

        worker = self._worker()
        with patch.object(self.main_window, "query_selected_courses",
                          side_effect=lambda cookies: next(responses)) as query, \
                patch.object(self.main_window, "refresh_cookies_for_user",
                             return_value="新Cookie") as refresh:
            worker.run()

        refresh.assert_called_once()
        self.assertEqual(query.call_count, 2)
        # 重试必须用刚换上的 Cookie，不能拿旧的再查一遍
        self.assertEqual(query.call_args_list[1][0][0], "新Cookie")
        self.assertEqual(len(self.results[0]), 1)
        self.assertEqual(self.errors, [])

    def test_failed_relogin_still_reports_expired_session(self):
        worker = self._worker()
        with patch.object(self.main_window, "query_selected_courses",
                          return_value="/dhu/casLogin") as query, \
                patch.object(self.main_window, "refresh_cookies_for_user", return_value=None):
            worker.run()

        self.assertEqual(query.call_count, 1)
        self.assertEqual(self.results, [])
        self.assertRegex(self.errors[0], "登录状态")


if __name__ == "__main__":
    unittest.main()
