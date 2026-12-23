"""Offline checks for the selected-courses timetable view."""
import os
import unittest
from unittest.mock import patch

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
if os.path.isdir("C:/Windows/Fonts"):
    os.environ.setdefault("QT_QPA_FONTDIR", "C:/Windows/Fonts")

from PyQt5.QtWidgets import QApplication, QWidget

from courseselect import main_window as ui


class SelectedCoursesTimetableTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = QApplication.instance() or QApplication([])

    def setUp(self):
        self.parent = QWidget()
        self.parent.dark_mode = False
        self.parent.resize(1000, 700)

    def tearDown(self):
        self.parent.close()
        self.parent.deleteLater()
        self.app.processEvents()

    @staticmethod
    def course(course_id, name, teacher, **schedule):
        return {
            "cttId": course_id,
            "courseCode": f"CODE-{course_id}",
            "courseName": name,
            "teachName": teacher,
            **schedule,
        }

    def test_dialog_defaults_to_list_and_switches_views(self):
        dialog = ui.SelectedCoursesDialog(
            self.parent, "测试账号", [self.course("A", "高等数学", "张老师")])
        self.assertEqual(dialog.content_stack.currentIndex(), 0)
        self.assertEqual(dialog.view_mode_toggle.currentIndex(), 0)
        self.assertTrue(dialog.list_mode_button.isChecked())
        dialog.schedule_mode_button.click()
        self.assertEqual(dialog.content_stack.currentIndex(), 1)
        self.assertEqual(dialog.view_mode_toggle.currentIndex(), 1)
        self.assertTrue(dialog.schedule_mode_button.isChecked())
        self.assertFalse(dialog.list_mode_button.isChecked())
        dialog.list_mode_button.click()
        self.assertEqual(dialog.content_stack.currentIndex(), 0)
        dialog.close()

    def test_mode_toggle_animates_one_indicator_between_connected_options(self):
        from PyQt5.QtTest import QTest

        dialog = ui.SelectedCoursesDialog(
            self.parent, "测试账号", [self.course("A", "高等数学", "张老师")])
        dialog.show()
        self.app.processEvents()
        toggle = dialog.view_mode_toggle
        self.assertAlmostEqual(toggle.indicatorPosition, 0.0)
        dialog.schedule_mode_button.click()
        self.assertEqual(toggle._animation.endValue(), 1.0)
        QTest.qWait(toggle._animation.duration() + 30)
        self.assertAlmostEqual(toggle.indicatorPosition, 1.0)
        dialog.close()

    def test_periods_merge_colors_match_and_conflicts_get_lanes(self):
        courses = [
            self.course(
                "A", "高等数学", "张老师",
                classTime1="周一.1.2节", classRoom1="一教101",
                classTime2="星期三第10-12节", classRoom2="二教202",
            ),
            self.course(
                "B", "大学物理", "李老师",
                classTime1="周一.2.3节", classRoom1="一教102",
            ),
        ]
        view = ui.SelectedCoursesScheduleView(courses)
        a_blocks = [block for block in view.blocks if block["course_key"] == "A"]
        b_block = next(block for block in view.blocks if block["course_key"] == "B")
        self.assertEqual([(item["day"], item["start"], item["end"])
                          for item in a_blocks], [(1, 1, 2), (3, 10, 12)])
        self.assertEqual(a_blocks[0]["color"].rgba(), a_blocks[1]["color"].rgba())
        self.assertNotEqual(a_blocks[0]["color"].rgb(), b_block["color"].rgb())
        self.assertEqual(a_blocks[0]["color"].alpha(), 191)
        monday_a = next(item for item in a_blocks if item["day"] == 1)
        self.assertEqual(monday_a["lane_count"], 2)
        self.assertEqual(b_block["lane_count"], 2)
        self.assertNotEqual(monday_a["lane"], b_block["lane"])

    def test_duplicate_slot_merges_rooms_and_tooltip_escapes_values(self):
        course = self.course(
            "A", "<高数&线代>", '张老师 "一"',
            classTime1="周二.4.5节", classRoom1="教室<A>",
            classTime2="周二.4.5节", classRoom2="教室&B",
        )
        view = ui.SelectedCoursesScheduleView([course])
        self.assertEqual(len(view.blocks), 1)
        block = view.blocks[0]
        self.assertEqual(block["rooms"], {"教室<A>", "教室&B"})
        tooltip = block["tooltip"]
        for label in ("课程名称", "任课教师", "上课地点", "课程代码", "课程编号"):
            self.assertIn(label, tooltip)
        self.assertIn("&lt;高数&amp;线代&gt;", tooltip)
        self.assertIn("教室&amp;B", tooltip)
        self.assertNotIn("教室<A>", tooltip)

    def test_aliases_and_unscheduled_area_while_weekends_are_ignored(self):
        courses = [
            {
                "courseId": "U", "kcbh": "UNKNOWN", "kcmc": "待定课程",
                "teacherName": "王老师", "classTime1": "待定", "classRoom1": "待分配",
            },
            self.course("W", "周末课程", "周老师",
                        classTime1="周六.1.2节", classRoom1="体育馆"),
            self.course("E", "空课程", "陈老师"),
        ]
        view = ui.SelectedCoursesScheduleView(courses)
        self.assertFalse(view.blocks)
        self.assertEqual([item["details"]["name"] for item in view.unscheduled_courses],
                         ["待定课程", "空课程"])
        first = view.unscheduled_courses[0]
        self.assertEqual(first["details"]["teacher"], "王老师")
        self.assertIn("待分配", first["tooltip"])
        self.assertNotIn("周末课程", [item["details"]["name"]
                                     for item in view.unscheduled_courses])

    def test_duplicate_course_rows_do_not_create_a_false_unscheduled_item(self):
        scheduled = self.course("A", "高等数学", "张老师",
                                classTime1="周一.1.2节", classRoom1="一教101")
        duplicate_without_time = self.course("A", "高等数学", "张老师")
        view = ui.SelectedCoursesScheduleView([scheduled, duplicate_without_time])
        self.assertEqual(len(view.blocks), 1)
        self.assertFalse(view.unscheduled_courses)

    def test_each_new_view_randomizes_palette(self):
        course = self.course("A", "高等数学", "张老师", classTime1="周一.1节")
        with patch.object(ui.random, "random", side_effect=[0.1, 0.7]):
            first = ui.SelectedCoursesScheduleView([course])
            second = ui.SelectedCoursesScheduleView([course])
        self.assertNotEqual(first.course_colors["A"].rgb(), second.course_colors["A"].rgb())

    def test_empty_and_dark_views_paint_at_zoom_extremes(self):
        controller = ui.install_interface_scale()
        original_scale = controller.scale
        try:
            for dark_mode in (False, True):
                for scale in (0.65, 1.5):
                    with self.subTest(dark=dark_mode, scale=scale):
                        controller.set_scale(scale)
                        view = ui.SelectedCoursesScheduleView([], dark_mode=dark_mode)
                        view.resize(720, view.minimumHeight())
                        view.show()
                        self.app.processEvents()
                        self.assertGreater(view.minimumHeight(), 13 * 20)
                        view.close()
        finally:
            controller.set_scale(original_scale)

    def test_ctrl_wheel_over_timetable_updates_interface_scale(self):
        from PyQt5.QtCore import QPoint, QPointF, Qt
        from PyQt5.QtGui import QWheelEvent

        controller = ui.install_interface_scale()
        original_scale = controller.scale
        dialog = ui.SelectedCoursesDialog(
            self.parent, "测试账号",
            [self.course("A", "高等数学", "张老师", classTime1="周一.1.2节")],
        )
        try:
            controller.set_scale(1.0)
            dialog.show()
            dialog._set_view_mode(1)
            self.app.processEvents()
            before = dialog.schedule_view.minimumHeight()
            event = QWheelEvent(
                QPointF(10, 10), QPointF(10, 10), QPoint(), QPoint(0, 120),
                Qt.NoButton, Qt.ControlModifier, Qt.NoScrollPhase, False,
            )
            self.app.sendEvent(dialog.schedule_view, event)
            self.app.processEvents()
            self.assertAlmostEqual(controller.scale, 1.05)
            self.assertGreater(dialog.schedule_view.minimumHeight(), before)
        finally:
            dialog.close()
            controller.set_scale(original_scale)


if __name__ == "__main__":
    unittest.main()
