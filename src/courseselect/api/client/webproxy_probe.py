"""Replay DHU WebProxy login and read-only academic queries, without logging secrets.

python webproxy_probe.py                 # fresh password login, then masked MFA prompt
python webproxy_probe.py --resume        # reuse local, ignored session
python webproxy_probe.py --resume --postman
"""

import argparse
import base64
from datetime import datetime
import getpass
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
from urllib.parse import unquote, urlencode, urljoin, urlsplit

import requests
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import padding
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms
try:
    from cryptography.hazmat.decrepit.ciphers.modes import CFB
except ImportError:
    from cryptography.hazmat.primitives.ciphers.modes import CFB


from ...repositories import APP_ROOT

ROOT = APP_ROOT
BASE = "https://webproxy.dhu.edu.cn"
CAS = "https://cas.dhu.edu.cn"
JW = "https://jwgl.dhu.edu.cn"
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/143.0.0.0 Safari/537.36"
LOCAL = ROOT / "artifacts" / "webproxy"


class ProbeError(Exception):
    pass


class WebProxyProbe:
    def __init__(self, har=None):
        self.session = requests.Session()
        self.session.headers["User-Agent"] = UA
        self.trace = []
        self.key = self.iv = b"DjPa!@#202211DhU"
        self.app = "webproxy443"
        self.username = None
        self.last_url = BASE + "/login"
        if har is None:
            return
        entries = json.loads(har.read_text(encoding="utf-8-sig"))["log"]["entries"]
        # Derive public routing metadata, never HAR cookies, passwords or old tickets.
        info = next(json.loads(e["response"]["content"]["text"]) for e in entries
                    if urlsplit(e["request"]["url"]).path == "/user/info")
        self.key, self.iv = info["wrdvpnKey"].encode(), info["wrdvpnIV"].encode()
        login = next(e for e in entries if urlsplit(e["request"]["url"]).path.endswith("/esc-sso/authn/login"))
        self.app = json.loads(login["request"]["postData"]["text"])["extendField"]["app"]
        expected = urlsplit(login["request"]["url"]).path.split("/esc-sso/")[0]
        if urlsplit(self.proxy_url(CAS)).path != expected:
            raise ProbeError("HAR CAS route does not match its AES-CFB metadata")

    def proxy_url(self, value):
        u = urlsplit(value)
        if u.scheme != "https" or u.username or u.password or u.port not in (None, 443):
            raise ProbeError("Unsupported redirect scheme, credentials or port")
        if u.hostname == "webproxy.dhu.edu.cn":
            return value
        if u.hostname not in ("cas.dhu.edu.cn", "jwgl.dhu.edu.cn"):
            raise ProbeError("Redirect outside the three supported school hosts")
        cipher = Cipher(algorithms.AES(self.key), CFB(self.iv)).encryptor()
        host = self.iv.hex() + (cipher.update(u.hostname.encode()) + cipher.finalize()).hex()
        prefix = "/https-443/" if u.port else "/https/"
        return BASE + prefix + host + u.path + ("?" + u.query if u.query else "")

    def request(self, value, method="GET", **kwargs):
        url = self.proxy_url(value)
        for _ in range(16):
            r = self.session.request(method, url, allow_redirects=False, timeout=25, **kwargs)
            self.trace.append({"method": method, "path": urlsplit(url).path, "status": r.status_code})
            if r.is_redirect:
                url = self.proxy_url(urljoin(url, r.headers["Location"]))
                if r.status_code == 303 or r.status_code in (301, 302) and method == "POST":
                    method = "GET"
                    kwargs.pop("json", None)
                    kwargs.pop("data", None)
                continue
            if not r.ok:
                raise ProbeError(f"HTTP {r.status_code} at {urlsplit(url).path}")
            self.last_url = url
            return r
        raise ProbeError("Too many redirects")

    @staticmethod
    def data(response):
        try:
            return response.json()
        except ValueError:
            raise ProbeError("Expected JSON; session may have expired") from None

    @staticmethod
    def require_success(data):
        if str(data.get("code")) != "0":
            code = re.sub(r"[^A-Za-z0-9_-]", "", str(data.get("code", "unknown")))[:40]
            raise ProbeError(f"Authentication rejected: {code}")

    def api(self, path, body=None):
        return self.data(self.request(CAS + path + "?_=" + str(int(time.time() * 1000)),
                         method="POST" if body is not None else "GET",
                         headers={"Origin": BASE, "Referer": self.last_url},
                         **({"json": body} if body is not None else {})))

    def follow_auth(self, redirect):
        # Enhance response encodes the whole URL once; ordinary URLs retain their query encoding.
        if re.match(r"^https?%3[aA]", redirect):
            redirect = unquote(redirect)
        self.request(urljoin(CAS, redirect))

    def login(self, account, code_provider=None, interactive=True):
        self.username = account["username"]
        self.request(BASE + "/login")
        policy = self.data(self.request(CAS + "/esc-sso/authn/policy?" + urlencode({"app": self.app})))
        self.require_success(policy)
        p = policy["data"]["param"]
        key = serialization.load_der_public_key(base64.b64decode(p["publicKey"]))
        encrypted = base64.b64encode(key.encrypt(account["password"].encode(), padding.PKCS1v15())).decode()
        result = self.api("/esc-sso/authn/login", {
            "authType": "webLocalAuth",
            "dataField": {"username": self.username, "password": encrypted, "publicKeyId": p["publicKeyId"]},
            "extendField": {"app": self.app},
        })
        self.require_success(result)
        print("Password authentication passed.")
        self.follow_auth(result["data"]["redirect"])
        if "/login/mfaLogin.html" in self.last_url:
            policy = self.api("/esc-sso/authn/policy/enhance")
            self.require_success(policy)
            mfa = policy["data"]["config"]["mfaAuth"]
            if "webWorkWechatMsgAuth" not in [a["type"] for a in mfa.get("auths", [])]:
                raise ProbeError("School requires an unsupported MFA method; use its official login page")
            if code_provider is None and not interactive:
                raise ProbeError("WebProxy requires Enterprise WeChat verification; complete login from the account page")
            result = self.api("/esc-sso/message/code", {"username": self.username, "type": "workwechat"})
            self.require_success(result)
            code = code_provider() if code_provider is not None else getpass.getpass("Enterprise WeChat code (6 digits): ")
            if not re.fullmatch(r"\d{6}", code):
                raise ProbeError("Expected a six-digit code")
            result = self.api("/esc-sso/app/enhance/login", {
                "authType": "webWorkWechatMsgAuth",
                "dataField": {"username": self.username, "password": "", "msgCode": code, "vcode": "",
                              "appId": mfa["app"]["appId"], "appUrl": mfa["app"]["appUrl"]},
                "redirectUri": "",
            })
            self.require_success(result)
            self.follow_auth(result["data"]["redirect"])
        self.portal()
        self.request(CAS + "/esc-sso/login?" + urlencode({"service": JW + "/dhu/casLogin"}))

    def portal(self):
        info = self.data(self.request(BASE + "/user/info"))
        if info.get("username") != self.username:
            raise ProbeError("WebProxy portal account mismatch or expired session")
        self.key, self.iv = info["wrdvpnKey"].encode(), info["wrdvpnIV"].encode()

    def save(self, path):
        path.parent.mkdir(parents=True, exist_ok=True)
        state = {"username": self.username, "last_url": BASE, "cookies": [
            {"name": c.name, "value": c.value, "domain": c.domain, "path": c.path,
             "secure": c.secure, "expires": c.expires} for c in self.session.cookies]}
        path.write_text(json.dumps(state), encoding="utf-8")

    def resume(self, path):
        state = json.loads(path.read_text(encoding="utf-8"))
        self.username = state["username"]
        for c in state["cookies"]:
            if c["domain"].lstrip(".") != "webproxy.dhu.edu.cn":
                raise ProbeError("Unexpected cookie domain in saved session")
            self.session.cookies.set(**c)
        self.portal()

    def query(self, path):
        response = self.request(JW + path, method="POST", data={}, headers={
            "Origin": BASE, "Referer": self.proxy_url(JW + "/dhu/index"),
            "X-Requested-With": "XMLHttpRequest"})
        data = self.data(response)
        if data.get("success") is not True:
            raise ProbeError("Academic request did not return success=true")
        return data

    def check(self):
        student = self.query("/dhu/studentui/initstudinfo")
        match = str((student.get("studBasis") or {}).get("basisNo")) == self.username
        if not match:
            raise ProbeError("Academic student identity does not match login account")
        selected = self.query("/dhu/selectcourse/initSelCourses")
        if not isinstance(selected.get("selectedCourses"), list) or not isinstance(selected.get("enrollCourses"), list):
            raise ProbeError("Unexpected selected-course response structure")
        return {"portal_account_matches": True, "academic_account_matches": match,
                "student_info_success": True, "selected_courses_success": True,
                "selected_count": len(selected["selectedCourses"]),
                "enrolled_count": len(selected["enrollCourses"]),
                "selection_semester_id": (selected.get("sct") or {}).get("selectSemester", {}).get("id")}

    def postman(self):
        executable = shutil.which("postman")
        if not executable:
            raise ProbeError("Postman CLI is unavailable")
        prepared = self.session.prepare_request(requests.Request("POST", self.proxy_url(JW + "/dhu/studentui/initstudinfo")))
        values = {"jwBase": self.proxy_url(JW), "vpnCookie": prepared.headers.get("Cookie", ""),
                  "studentNo": self.username}
        # The short-lived environment contains the cookie; remove it even when the CLI fails.
        with tempfile.TemporaryDirectory(prefix="postman-", dir=LOCAL) as directory:
            environment = Path(directory) / "local.environment.yaml"
            environment.write_text(json.dumps({"name": "Local WebProxy session", "values": [
                {"key": k, "value": v} for k, v in values.items()]}), encoding="utf-8")
            result = subprocess.run([executable, "collection", "run",
                str(ROOT / "postman" / "collections" / "webproxy-readonly"),
                "-e", str(environment), "--no-report-events", "--timeout-request", "25000"],
                capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120)
            # Retain only assertion lines and the exit code; never CLI response/cookie dumps.
            lines = [line.strip() for line in result.stdout.splitlines()
                     if re.search(r"WP[1-7]:", line)]
            print("Postman assertions:")
            for line in lines:
                print(line)
            return {"exit_code": result.returncode, "assertion_lines": lines}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--account", default="卫宁远")
    parser.add_argument("--accounts", type=Path, default=ROOT / "accounts.json")
    parser.add_argument("--har", type=Path, help="Optionally verify routing against the private login capture")
    parser.add_argument("--resume", action="store_true")
    parser.add_argument("--postman", action="store_true")
    args = parser.parse_args()
    LOCAL.mkdir(parents=True, exist_ok=True)
    report = {"time": datetime.now().astimezone().isoformat(), "target": BASE, "mode": "live", "read_only": True}
    probe = None
    try:
        probe = WebProxyProbe(args.har)
        accounts = json.loads(args.accounts.read_text(encoding="utf-8-sig"))["accounts"]
        account = next((a for a in accounts if a["name"] == args.account), None)
        if account is None:
            raise ProbeError("Named account not found")
        if args.resume:
            probe.resume(LOCAL / "session.json")
            if probe.username != account["username"]:
                raise ProbeError("Saved session belongs to a different account")
        else:
            probe.login(account)
        report.update(probe.check())
        probe.save(LOCAL / "session.json")
        if args.postman:
            report["postman"] = probe.postman()
            if report["postman"]["exit_code"]:
                raise ProbeError("Postman assertions failed; inspect local session and collection")
        report["passed"] = True
        print("WebProxy portal, student identity and read-only academic queries passed.")
        return 0
    except (ProbeError, requests.RequestException, OSError, ValueError, KeyError, subprocess.TimeoutExpired) as exc:
        report["passed"] = False
        # Network exception text can include URL tickets; report only controlled errors.
        report["error"] = str(exc) if isinstance(exc, ProbeError) else type(exc).__name__
        print("Probe failed:", report["error"])
        return 1
    finally:
        if probe is not None:
            report["requests"] = probe.trace
        (LOCAL / "result.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    raise SystemExit(main())
