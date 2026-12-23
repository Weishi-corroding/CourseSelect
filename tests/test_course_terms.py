"""切换抓取学期时，不得复用或合并其他学期的数据。"""

import unittest
from unittest.mock import patch

from course_query_window import FetchCoursesThread


def saved_courses(term_id):
    data = {
        "meta": {},
        "courses": [{
            "kcbh": "old-course",
            "timetable": {"classes": [{"cttId": "old-class"}]},
        }],
    }
    if term_id is not None:
        data["meta"]["term_id"] = term_id
    return data


class CourseTermTests(unittest.TestCase):
    def test_partial_fetch_only_preserves_courses_from_same_term(self):
        for old_term, should_merge in [(89, True), ("89", True), (88, False), (None, False)]:
            with self.subTest(old_term=old_term):
                worker = FetchCoursesThread("test-cookie", ["new-course"], term_id=89,
                                            skip_polite_wait=True)
                errors = []
                worker.error_signal.connect(errors.append)
                with patch("course_query_window.fetch_course_list", return_value=[
                    {"kcbh": "new-course", "kcmc": "新课程"},
                ]) as course_list, patch("course_query_window.fetch_course_timetable",
                                        return_value={"classes": []}) as timetable, \
                        patch("course_fetcher.load_json_or_none", return_value=saved_courses(old_term)), \
                        patch("course_query_window.save_json") as save, \
                        patch("course_query_window.cleanup_fetch_session"):
                    worker.run()

                self.assertEqual(errors, [])
                course_list.assert_called_once_with("test-cookie", term_id=89)
                timetable.assert_called_once_with("test-cookie", "new-course", term_id=89)
                output = save.call_args.args[0]
                self.assertEqual(output["meta"]["term_id"], 89)
                codes = [course["kcbh"] for course in output["courses"]]
                self.assertEqual(codes, ["old-course", "new-course"] if should_merge else ["new-course"])

    def test_class_ids_are_only_resolved_from_same_term(self):
        for old_term, expected in [(89, {"old-class": "old-course"}), (88, {}), (None, {})]:
            with self.subTest(old_term=old_term):
                worker = FetchCoursesThread("test-cookie", term_id=89)
                with patch("course_query_window.os.path.exists", return_value=True), \
                        patch("course_fetcher.load_json_or_none", return_value=saved_courses(old_term)):
                    self.assertEqual(worker._build_ctt_map(), expected)


if __name__ == "__main__":
    unittest.main()
