"""Python HTTP integration checks against the local Postman simulation only."""
import unittest
from urllib.parse import urlsplit

import requests
from requests.adapters import HTTPAdapter

from webproxy_probe import WebProxyProbe, ProbeError
from webproxy_http import WebProxySession

SIMULATION = "http://127.0.0.1:4900/academic"


class SimulationAdapter(HTTPAdapter):
    def send(self, request, **kwargs):
        original = request.url
        url = urlsplit(original)
        if url.hostname != "webproxy.dhu.edu.cn":
            raise AssertionError("A request escaped WebProxy")
        request.url = SIMULATION + url.path + ("?" + url.query if url.query else "")
        try:
            response = super().send(request, **kwargs)
            response.url = original
            return response
        finally:
            request.url = original


class WebProxyChecks(unittest.TestCase):
    def setUp(self):
        requests.post(SIMULATION + "/__control", json={"mode": "mfa", "reset": True}, timeout=5).raise_for_status()
        self.probe = WebProxyProbe()
        self.probe.session.trust_env = False
        self.probe.session.mount("https://", SimulationAdapter())

    def tearDown(self):
        self.probe.session.close()

    def calls(self):
        return requests.post(SIMULATION + "/__control", json={}, timeout=5).json()["calls"]

    def test_password_mfa_portal_and_student_identity(self):
        self.probe.login({"username": "202500001", "password": "fixture-password"}, code_provider=lambda: "123456", interactive=False)
        self.assertTrue(self.probe.check()["academic_account_matches"])
        cookie = "; ".join(c.name + "=" + c.value for c in self.probe.session.cookies)
        with WebProxySession() as session:
            session.trust_env = False
            session.mount("https://", SimulationAdapter())
            data = session.post("https://jwgl.dhu.edu.cn/dhu/selectcourse/initSelCourses", headers={"Cookie": cookie}, timeout=5).json()
            self.assertTrue(data["success"])
        self.assertEqual(self.calls()["/esc-sso/message/code"], 1)
        self.assertNotIn("/dhu/selectcourse/scSubmit", self.calls())

    def test_background_refresh_stops_before_sending_mfa_message(self):
        with self.assertRaises(ProbeError):
            self.probe.login({"username": "202500001", "password": "fixture-password"}, interactive=False)
        self.assertNotIn("/esc-sso/message/code", self.calls())

    def test_legacy_cookie_never_reaches_the_network(self):
        with WebProxySession() as session:
            session.mount("https://", SimulationAdapter())
            with self.assertRaises(requests.RequestException):
                session.post("https://jwgl.dhu.edu.cn/dhu/selectcourse/scSubmit", headers={"Cookie": "JSESSIONID=old-direct"})
        self.assertEqual(self.calls(), {})


if __name__ == "__main__":
    unittest.main()
