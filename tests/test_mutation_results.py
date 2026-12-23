import unittest
from unittest.mock import patch

from course_service import is_explicit_success, is_definite_rejection


class MutationResponseTests(unittest.TestCase):
    def test_explicit_json_success(self):
        for value in ({"success": True}, '{"success":true}', True, 'true'):
            with self.subTest(value=value):
                self.assertTrue(is_explicit_success(value))

    def test_failure_text_cannot_be_mistaken_for_success(self):
        for value in ('{"success":false,"msg":"true"}',
                      '{"success":false,"msg":"未成功"}',
                      '{"message":"上次成功，本次失败"}',
                      'true is not valid JSON', 'TIMEOUT', '', None,
                      {"success": "true"}, {"success": 1}, [], False):
            with self.subTest(value=value):
                self.assertFalse(is_explicit_success(value))

    def test_captcha_is_not_success_even_with_success_flag(self):
        self.assertFalse(is_explicit_success({"success": True, "msg": "F"}))
        self.assertFalse(is_explicit_success({"success": True, "capType": "Empty"}))

    def test_only_explicit_rejections_are_retryable(self):
        for response in ('false', '{"success":false}', '{"success":"false"}', '{"msg":"F"}'):
            self.assertTrue(is_definite_rejection(response))
        for response in ('TIMEOUT', '', '{"renamedSuccess":true}', 'true', '<html>error</html>'):
            self.assertFalse(is_definite_rejection(response))


class UpgradeStopTests(unittest.TestCase):
    def test_unconfirmed_drop_never_submits_replacement_or_repeats_drop(self):
        from PyQt5.QtCore import QCoreApplication
        import main_window
        app = QCoreApplication.instance() or QCoreApplication([])
        for response in ('TIMEOUT', '', '{"success":false,"msg":"未成功"}', '{"message":"true"}'):
            with self.subTest(response=response):
                worker = main_window.UpgradeWorker('fixture-cookie', 'fixture', 'old', ['new'], interval=0)
                old = {"kcbh": "OLD", "kcmc": "旧课", "classNo": "1", "enrollCnt": 1, "maxCnt": 30}
                new = {**old, "kcbh": "NEW", "kcmc": "新课"}
                with patch.object(worker, '_lookup_kcbh', side_effect=[old, new]), \
                     patch.object(worker, 'msleep'), \
                     patch.object(main_window, 'query_course_info', return_value='{"success":true,"aaData":[{"cttId":"new","maxCnt":30,"enrollCnt":1}]}'), \
                     patch.object(main_window, 'cancelSC', return_value=response) as drop, \
                     patch.object(main_window, 'sccourse') as select:
                    worker.run()
                drop.assert_called_once()
                select.assert_not_called()
                self.assertFalse(worker.is_running)


class UnknownSelectionStopTests(unittest.TestCase):
    def test_all_selection_workers_stop_after_one_unknown_mutation(self):
        from PyQt5.QtCore import QCoreApplication
        import main_window
        app = QCoreApplication.instance() or QCoreApplication([])
        for worker_type in ('single', 'pickup', 'upgrade'):
            for response in ('TIMEOUT', '', '{"renamedSuccess":true}', 'broken JSON'):
                with self.subTest(worker=worker_type, response=response):
                    if worker_type == 'single':
                        worker = main_window.SingleCourseWorker('fixture', 'new', 'fixture', interval=0)
                    elif worker_type == 'pickup':
                        worker = main_window.PickUpWorker('fixture', 'NEW', ['new'], 'fixture', interval=0)
                    else:
                        worker = main_window.UpgradeWorker('fixture', 'fixture', 'old', ['new'], interval=0)
                    calls = []
                    logs = []
                    worker.log_signal.connect(logs.append)

                    def submit(*args):
                        calls.append(args)
                        if len(calls) > 1:
                            worker.is_running = False  # Bound a failing regression to two requests.
                        return response

                    lookup = {"kcbh": "NEW", "kcmc": "测试课", "classNo": "1", "enrollCnt": 1, "maxCnt": 30}
                    with patch.object(worker, 'msleep'), \
                         patch.object(main_window, 'access_judge', return_value='{"success":true}'), \
                         patch.object(main_window, 'query_course_info', return_value='{"success":true,"aaData":[{"cttId":"new","maxCnt":30,"enrollCnt":1}]}'), \
                         patch.object(main_window, 'cancelSC', return_value='{"success":true}'), \
                         patch.object(main_window, 'sccourse', side_effect=submit):
                        if worker_type == 'upgrade':
                            with patch.object(worker, '_lookup_kcbh', return_value=lookup):
                                worker.run()
                        else:
                            worker.run()
                    self.assertEqual(len(calls), 1)
                    self.assertFalse(worker.is_running)
                    self.assertTrue(any('回查' in message for message in logs))

    def test_unknown_prework_drop_does_not_start_following_tasks(self):
        from PyQt5.QtCore import QCoreApplication
        import main_window
        app = QCoreApplication.instance() or QCoreApplication([])
        worker = main_window.PreWorkThread('fixture', [{"courseCode": "C1", "classNo": "1"}], interval=0)
        finished = []
        worker.finished_signal.connect(lambda: finished.append(True))
        with patch.object(main_window, 'cancelSC', return_value='TIMEOUT') as drop:
            worker.run()
        drop.assert_called_once()
        self.assertFalse(worker.is_running)
        self.assertEqual(finished, [])
