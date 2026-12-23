import os
os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

import copy
import unittest
from unittest.mock import patch
from PyQt5.QtWidgets import QApplication
from PyQt5.QtCore import Qt
from PyQt5.QtTest import QTest
from course_fetcher import _parse_timetable_html, normalize_course_snapshot
from course_query_window import CourseQueryEngine, CourseQueryUI, parse_time_slot


def response_row(identifier, number, admitted, room="松1346", time="周二.3.4节"):
    return f'<tr><td>130101</td><td>数据结构</td><td>学院</td><td>{identifier}</td><td>{number}</td><td>95</td><td>0</td><td>{admitted}</td><td></td><td>教师{number}</td><td><table><tr><td>1-16周</td><td>{time}</td><td>{room}</td></tr></table></td></tr>'


def snapshot():
    html = response_row("294277", "1", 89) + response_row("294278", "2", 95)
    return {"meta": {"term_id": 89}, "courses": [{"kcbh": "130101", "kcmc": "数据结构", "xf": "3", "orgname": "学院",
        "timetable": {"raw_html": html, "classes": [{"cttId": "294277", "classNo": "1", "maxCnt": 95, "enrollCnt": 0, "applyCnt": 89, "teacher_name": "教师1", "schedule": [{"weeks": "1-16周", "time_slot": "周二.3.4节", "classroom": "松1346"}]},
            {"cttId": "294278", "classNo": "2", "maxCnt": 95, "enrollCnt": 0, "applyCnt": 95, "teacher_name": "教师2", "schedule": [{"weeks": "1-16周", "time_slot": "周二.3.4节", "classroom": "松1346"}]}]}}]}


class CountCompatibilityTests(unittest.TestCase):
    def test_official_parser_and_old_snapshot_are_normalized_once(self):
        parsed = _parse_timetable_html(response_row("294277", "1", 89))
        self.assertEqual((parsed[0]["maxCnt"], parsed[0]["applyCnt"], parsed[0]["enrollCnt"]), (95, 0, 89))
        data = normalize_course_snapshot(snapshot())
        self.assertEqual(data["courses"][0]["timetable"]["classes"][0]["enrollCnt"], 89)
        before = copy.deepcopy(data)
        self.assertEqual(normalize_course_snapshot(data), before)

    def test_legacy_file_without_html_is_upgraded_once(self):
        data = snapshot()
        del data["courses"][0]["timetable"]["raw_html"]
        normalize_course_snapshot(data)
        row = data["courses"][0]["timetable"]["classes"][0]
        self.assertEqual((row["applyCnt"], row["enrollCnt"]), (0, 89))
        normalize_course_snapshot(data)
        self.assertEqual((row["applyCnt"], row["enrollCnt"]), (0, 89))

    def test_available_filter_uses_admissions_and_time_filters_share_a_lesson(self):
        engine = CourseQueryEngine(snapshot())
        self.assertEqual([row["cttId"] for row in engine.query(only_available=True)], ["294277"])
        self.assertEqual(len(engine.query(day_filter=2, period_filter=3, campus="松江")), 2)
        self.assertEqual(engine.query(day_filter=1, period_filter=3), [])
        section = engine.courses[0]["timetable"]["classes"][0]
        section["schedule"].append({"weeks": "1-16周", "time_slot": "周三.5.6节", "classroom": "延101"})
        self.assertEqual(len(engine.query(campus="延安路", day_filter=3, period_filter=5)), 1)
        self.assertEqual(len(engine.query(campus="延安路")), 1)
        self.assertEqual(engine.query(campus="松江", day_filter=3, period_filter=5), [])

    def test_unknown_campus_and_discontinuous_or_ranged_periods(self):
        engine = CourseQueryEngine(snapshot())
        engine.courses[0]["timetable"]["classes"][0]["schedule"] = []
        self.assertEqual([row["cttId"] for row in engine.query(campus="unknown")], ["294277"])
        self.assertEqual(parse_time_slot("周一.1.2.5.6节"), (1, [1, 2, 5, 6]))
        self.assertEqual(parse_time_slot("星期天 9-11节"), (7, [9, 10, 11]))


class GroupedQueryUITests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = QApplication.instance() or QApplication([])

    def setUp(self):
        self.added = []
        self.ui = CourseQueryUI(course_add_callback=lambda identifier: self.added.append(identifier) or True)
        self.ui.data = snapshot()
        self.ui.engine = CourseQueryEngine(self.ui.data)
        self.ui._do_query()

    def tearDown(self):
        self.ui.close()
        self.ui.deleteLater()
        self.app.processEvents()

    def test_course_expands_and_child_identifier_drives_plan_addition(self):
        self.ui.show()
        self.app.processEvents()
        model, tree = self.ui.table_model, self.ui.table
        self.assertEqual(model.rowCount(), 1)
        parent = model.index(0, 0)
        self.assertEqual(model.rowCount(parent), 2)
        self.assertFalse(tree.isExpanded(parent))
        QTest.mouseClick(tree.viewport(), Qt.LeftButton, pos=tree.visualRect(parent).center())
        self.assertTrue(tree.isExpanded(parent))
        self.assertEqual(model.index(0, 2, parent).data(), "294277")
        self.assertEqual(model.index(0, 7, parent).data(), "89 / 95")
        self.assertEqual(model.index(0, 8, parent).data(), "6")
        tree.setCurrentIndex(parent)
        with patch("course_query_window.QMessageBox.information"):
            self.ui._add_selected_course()
        self.assertEqual(self.added, [])
        tree.setCurrentIndex(model.index(1, 0, parent))
        self.ui._add_selected_course()
        self.assertEqual(self.added, ["294278"])

    def test_pagination_never_splits_courses_and_preserves_expansion(self):
        records = self.ui.engine.query()
        records += [{**records[0], "kcbh": f"200{i:03}", "kcmc": f"课程{i}", "cttId": str(300000 + i)} for i in range(20)]
        self.ui._populate_table(records)
        self.assertEqual(self.ui.table_model.rowCount(), 20)
        parent = self.ui.table_model.index(0, 0)
        self.ui.table.setExpanded(parent, True)
        self.assertEqual(self.ui.table_model.rowCount(parent), 2)
        self.ui._change_query_page(1)
        self.assertEqual(self.ui.table_model.rowCount(), 1)
        self.ui._change_query_page(-1)
        self.assertTrue(self.ui.table.isExpanded(self.ui.table_model.index(0, 0)))


if __name__ == "__main__":
    unittest.main()
