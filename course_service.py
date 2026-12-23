# -*- coding: utf-8 -*-
"""课程服务：登录、选课和本地数据读写。"""

import sys
import os
import re
import time
import json
import urllib.request
import urllib.parse

import requests
import threading
from requests.adapters import HTTPAdapter

from atomic_json import atomic_write_json
from webproxy_http import WebProxySession

if sys.stdin is None:
    try:
        sys.stdin = open(os.devnull, 'r')
    except Exception:
        pass

FILES = {
    "accounts": "accounts.json",
    "courses": "courses.json",
    "cookies": "cookies.json",
    "delete_courses": "delete_courses.json",
}
LOG_FILE = "CoureseSelectDebug.log"

_thread_local = threading.local()

def cleanup_thread_session():
    """显式关闭当前线程的 session，释放连接池资源"""
    if hasattr(_thread_local, 'session'):
        try:
            _thread_local.session.close()
        except Exception:
            pass
        try:
            del _thread_local.session
        except Exception:
            pass

def _get_session():
    """返回线程本地的 requests.Session（连接池 + 静态请求头）"""
    try:
        return _thread_local.session
    except AttributeError:
        session = WebProxySession()
        session.headers.update({
            "Accept": "application/json, text/javascript, */*; q=0.01",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8,en-GB;q=0.7,en-US;q=0.6",
            "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
            "Connection": "keep-alive",
            "Origin": "https://jwgl.dhu.edu.cn",
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0",
            "X-Requested-With": "XMLHttpRequest",
            "sec-ch-ua": '"Microsoft Edge";v="143", "Chromium";v="143", "Not A(Brand";v="24"',
            "sec-ch-ua-mobile": "?0",
            "sec-ch-ua-platform": '"Windows"',
        })
        adapter = HTTPAdapter(pool_connections=10, pool_maxsize=20)
        session.mount("https://", adapter)
        session.mount("http://", adapter)
        _thread_local.session = session
        return session

def _requests_post(url, data, cookies, headers_extra=None, timeout=15):
    """requests.post 的统一封装（连接池版），返回响应文本"""
    session = _get_session()
    # 每次请求特有的头部：Cookie（每个worker固定）、Referer（由调用方通过 headers_extra 传入）
    headers = {"Cookie": cookies}
    if headers_extra:
        headers.update(headers_extra)
    try:
        resp = session.post(url, data=data, headers=headers, timeout=timeout)
        return resp.text
    except requests.exceptions.Timeout:
        return "TIMEOUT"
    except Exception:
        return ""

# 教务系统"这门课已经选过"的返回提示语。命中说明目标已达成，工作线程应当
# 结束而不是继续轮询——否则 accessJudge 会一直失败，日志无限刷"权限检查未通过"。
# 只匹配完整短语：像"已选人数"这类消息里也含"已选"，不能用短标记。
ALREADY_SELECTED_MARKERS = ("已经选了", "不允许再次选择")


def is_already_selected(response):
    """判断教务响应是否表示"这门课已经选过了"。"""
    text = str(response)
    return any(marker in text for marker in ALREADY_SELECTED_MARKERS)


def is_explicit_success(response):
    """Only acknowledge an explicit positive JSON response from a mutation."""
    try:
        value = json.loads(response) if isinstance(response, str) else response
    except (TypeError, ValueError):
        return False
    if value is True:
        return True
    return (isinstance(value, dict) and value.get("success") is True
            and value.get("msg") != "F" and value.get("capType") != "Empty")


def is_definite_rejection(response):
    """A known rejection can be retried; unknown mutation responses require a stop."""
    try:
        value = json.loads(response) if isinstance(response, str) else response
    except (TypeError, ValueError):
        return False
    return value is False or (isinstance(value, dict) and (
        value.get("success") is False or value.get("success") == "false"
        or value.get("msg") == "F" or value.get("capType") == "Empty"))


# 登录态失效时教务不会返回业务 JSON，而是把请求跳回统一身份认证：响应体要么是
# 一段带 /dhu/casLogin 的跳转脚本，要么直接就是登录页 HTML。
SESSION_EXPIRED_MARKERS = ("/dhu/casLogin", "cas.dhu.edu.cn")


def is_session_expired(response):
    """判断教务响应是否表示 Cookie 已失效（被跳回统一登录页）。

    只认明确的登录页特征。网络异常时 _requests_post 返回空串，那不是过期，
    不能据此触发重新登录——否则一次超时就会去刷一遍账号密码。
    """
    text = str(response or "").strip()
    if not text:
        return False
    if any(marker in text for marker in SESSION_EXPIRED_MARKERS):
        return True
    lowered = text[:512].lower()
    return "<html" in lowered or "<!doctype html" in lowered


def access_judge(cookies, course_code):
    """
    [模拟手工操作步骤1] 访问权限检查
    """
    url = "https://jwgl.dhu.edu.cn/dhu/selectcourse/accessJudge"
    post_data = urllib.parse.urlencode({"courseCode": course_code})
    extra = {"Referer": "https://jwgl.dhu.edu.cn/dhu/selectcourse/toSCC"}
    return _requests_post(url, post_data, cookies, headers_extra=extra, timeout=10)

def query_course_info(cookies, course_code):
    """
    [模拟手工操作步骤2] 获取班级列表 (initACC)
    """
    url = "https://jwgl.dhu.edu.cn/dhu/selectcourse/initACC"
    post_data = (
        "sEcho=1&iColumns=10&sColumns=&iDisplayStart=0&iDisplayLength=-1"
        "&mDataProp_0=cttId&mDataProp_1=classNo&mDataProp_2=maxCnt"
        "&mDataProp_3=applyCnt&mDataProp_4=enrollCnt&mDataProp_5=priorMajors"
        "&mDataProp_6=techName&mDataProp_7=cttId&mDataProp_8=cttId&mDataProp_9=cttId"
        "&iSortCol_0=0&sSortDir_0=asc&iSortingCols=1"
        "&bSortable_0=false&bSortable_1=false&bSortable_2=false&bSortable_3=false"
        "&bSortable_4=false&bSortable_5=false&bSortable_6=false&bSortable_7=false"
        "&bSortable_8=false&bSortable_9=false&"
        + urllib.parse.urlencode({"courseCode": course_code})
    )
    extra = {"Referer": "https://jwgl.dhu.edu.cn/dhu/selectcourse/toSCC"}
    return _requests_post(url, post_data, cookies, headers_extra=extra, timeout=10)


def query_selected_courses(cookies):
    """查询当前 Cookie 对应账号的已选课程。

    ``initSelCourses`` 是已选课程页面（``toSSC``）加载列表时使用的
    XMLHttpRequest 接口。该请求没有表单参数；保留空请求体和页面 Referer，
    使其与浏览器中的请求保持一致。

    返回教务系统原始响应文本，便于界面层统一处理 JSON、登录失效和超时提示。
    """
    url = "https://jwgl.dhu.edu.cn/dhu/selectcourse/initSelCourses"
    extra = {
        "Referer": "https://jwgl.dhu.edu.cn/dhu/selectcourse/toSSC",
        "Content-Length": "0",
        "Sec-Fetch-Dest": "empty",
        "Sec-Fetch-Mode": "cors",
        "Sec-Fetch-Site": "same-origin",
    }
    return _requests_post(url, "", cookies, headers_extra=extra, timeout=15)


# initSelCourses 把已选课程放在 enrollCourses 里。同一响应里的 selectedCourses
# 是"第一次选课志愿"，对应页面上另一张表，不能拿来当已选课程。其余键用于兼容
# 教务端返回结构的调整。
_SELECTED_COURSE_KEYS = (
    "enrollCourses", "aaData", "data", "rows", "result", "courses", "list", "object",
)


def _selected_course_rows(payload):
    """从教务接口常见的 JSON 结构中取出课程行。"""
    if isinstance(payload, list):
        return payload
    if not isinstance(payload, dict):
        return None

    for key in _SELECTED_COURSE_KEYS:
        value = payload.get(key)
        if isinstance(value, dict):
            rows = _selected_course_rows(value)
            if rows is not None:
                return rows
        elif isinstance(value, list):
            # 命中即返回：enrollCourses 为空就是"确实没选课"，不能再去翻其它键
            return value

    # 有些接口在只返回一门课程时会直接把该课程对象放在顶层。
    if any(key in payload for key in ("courseCode", "kcbh", "cttId", "classNo")):
        return [payload]
    return None


def parse_selected_courses_response(response):
    """解析 ``initSelCourses`` 响应并返回 ``(courses, payload)``。

    ``courses`` 始终是列表；异常响应会抛出带有可直接展示给用户的 ``ValueError``。
    """
    if isinstance(response, (dict, list)):
        payload = response
    else:
        text = str(response or "").strip()
        if not text:
            raise ValueError("服务器没有返回内容，请检查网络或更新 Cookie 后重试。")
        if text == "TIMEOUT":
            raise ValueError("查询超时，请稍后重试。")
        if is_session_expired(text):
            raise ValueError("登录状态可能已失效，请更新 Cookie 后重试。")
        try:
            payload = json.loads(text)
        except json.JSONDecodeError as exc:
            raise ValueError("服务器返回的数据格式无法识别，请更新 Cookie 后重试。") from exc

    if isinstance(payload, dict):
        success = payload.get("success")
        if success is False or str(success).lower() == "false":
            message = payload.get("msg") or payload.get("message") or payload.get("error") or "教务系统拒绝了查询"
            raise ValueError(f"查询失败：{message}")
    elif not isinstance(payload, list):
        raise ValueError("服务器返回的数据格式无法识别，请更新 Cookie 后重试。")

    rows = _selected_course_rows(payload)
    if rows is None:
        raise ValueError("服务器返回的数据格式无法识别，已保留原有课程，请稍后重试。")
    return rows, payload

def _log_to_file(msg):
    try:
        if getattr(sys, 'frozen', False):
            base_path = os.path.dirname(sys.executable)
        else:
            base_path = os.path.dirname(os.path.abspath(__file__))
        
        log_path = os.path.join(base_path, LOG_FILE)
        timestamp = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime())
        
        with open(log_path, "a", encoding="utf-8") as f:
            f.write(f"[{timestamp}] [CORE] {msg}\n")
    except:
        pass

def get_cookies(name, password, report_callback=None, browser_type=None, otp_callback=None):
    """Only WebProxy password + Enterprise WeChat MFA; never direct CAS/JW login.

    Interactive UI supplies otp_callback. Background refresh stops before sending
    a verification message when no callback is available.
    """
    from webproxy_probe import WebProxyProbe, ProbeError
    report = report_callback or (lambda message: None)
    probe = WebProxyProbe()
    try:
        report("正在通过 WebProxy 验证账号。")
        probe.login({"username": name, "password": password},
                    code_provider=otp_callback, interactive=False)
        probe.check()
        report("WebProxy 门户与教务身份验证成功。")
        return [{"name": c.name, "value": c.value, "domain": c.domain,
                 "path": c.path, "secure": c.secure, "expires": c.expires}
                for c in probe.session.cookies]
    except ProbeError as exc:
        raise RuntimeError(str(exc)) from None
    except requests.RequestException:
        raise RuntimeError("WebProxy 网络请求未完成，请稍后重试。") from None
    finally:
        probe.session.close()

# ── Cookie 自动续期 ───────────────────────────────────────────────
# 抢课/捡漏线程会并行跑好几个，它们手里的 Cookie 是同一份，往往在同一时刻一起
# 过期。若每个线程各自登录一遍，既浪费又会撞上 CAS 的登录风控（连续失败可能锁号）。
# 所以这里用一把全局锁 + 冷却窗口：一个账号在一个窗口内只真正登录一次，其余
# 线程直接复用刚拿到的新 Cookie；登录失败则进入更长的冷却期，避免狂试密码。
_cookie_refresh_lock = threading.Lock()
_cookie_refresh_state = {}  # 账号名 -> {"time": 时间戳, "ok": 是否成功, "cookies": Cookie 串}
_COOKIE_REFRESH_REUSE_WINDOW = 30   # 秒：刚成功刷新过就复用，不再登录
_COOKIE_REFRESH_FAIL_COOLDOWN = 60  # 秒：刷新失败后的冷静期


def refresh_cookies_for_user(user_name, report_callback=None):
    """用 accounts.json 里的账号密码重新登录，把新 Cookie 写回 cookies.json。

    返回最新 Cookie 串；账号缺失、登录失败或还在冷却期内时返回 None，
    调用方应当退避几秒后重试（下一轮循环会再调一次）。
    """
    def _report(msg):
        _log_to_file(msg)
        try:
            if report_callback:
                report_callback(msg)
        except Exception:
            pass

    now = time.time()
    with _cookie_refresh_lock:
        state = _cookie_refresh_state.get(user_name)

        # 1) 刚有线程刷新成功 → 直接复用那份，不重复登录
        if state and state["ok"] and now - state["time"] < _COOKIE_REFRESH_REUSE_WINDOW:
            return state["cookies"]

        # 2) 上次失败还在冷却期 → 本轮放弃，避免连续输错密码把账号撞锁
        if state and not state["ok"] and now - state["time"] < _COOKIE_REFRESH_FAIL_COOLDOWN:
            return None

        account = next((a for a in load_accounts() if a.get("name") == user_name), None)
        if not account or not account.get("username") or not account.get("password"):
            _cookie_refresh_state[user_name] = {"time": now, "ok": False, "cookies": ""}
            _report(f"⚠️ [{user_name}] 未在 accounts.json 找到账号密码，无法自动更新 Cookie")
            return None

        _report(f"🔄 [{user_name}] 检测到 Cookie 已失效，正在自动重新登录…")
        try:
            cookies = get_cookies(account["username"], account["password"],
                                  report_callback=_report)
            if not cookies:
                raise RuntimeError("未获取到有效 Cookie")
        except Exception as exc:
            _cookie_refresh_state[user_name] = {"time": now, "ok": False, "cookies": ""}
            _report(f"❌ [{user_name}] 自动更新 Cookie 失败: {exc}")
            return None

        cookie_str = "; ".join(f"{c['name']}={c['value']}" for c in cookies)
        saved = load_cookies_dict()
        saved[user_name] = cookie_str
        save_cookies_dict(saved)
        _cookie_refresh_state[user_name] = {"time": now, "ok": True, "cookies": cookie_str}
        _report(f"✅ [{user_name}] Cookie 已自动更新，继续执行")
        return cookie_str


def cancelSC(cookies, courseCode, classNo):
    url = "https://jwgl.dhu.edu.cn/dhu/selectcourse/cancelSC"
    post_data = urllib.parse.urlencode({
        "courseCode": courseCode,
        "classNo": classNo,
        "cancelType": "2",
    })
    extra = {"Referer": "https://jwgl.dhu.edu.cn/dhu/selectcourse/toSSC"}
    result = _requests_post(url, post_data, cookies, headers_extra=extra, timeout=60)
    if result == "TIMEOUT":
        return "TIMEOUT"
    if not result:
        return "CURL ERROR: empty response"
    return result

def sccourse(cookies, courseid, cap_code=""):
    url = "https://jwgl.dhu.edu.cn/dhu/selectcourse/scSubmit"
    data = {"cttId": courseid, "needMaterial": "false"}
    if cap_code:
        data["capCode"] = cap_code
    post_data = urllib.parse.urlencode(data)
    extra = {"Referer": "https://jwgl.dhu.edu.cn/dhu/selectcourse/toSCC"}
    result = _requests_post(url, post_data, cookies, headers_extra=extra, timeout=60)
    if result == "TIMEOUT":
        return "TIMEOUT"
    if not result:
        return "CURL ERROR: empty response"
    return result

def _write_json(data, filepath):
    """原子写入单个数据文件（临时文件 + os.replace，见 atomic_json）。

    这些文件都是"整体状态"（账号表 / cookie / 待选待退清单），没有增量合并
    的语义，但同样不能写到一半失败把原文件截断——这几个文件丢了就没有备份。
    """
    atomic_write_json(data, filepath, indent=4)
def load_accounts():
    try:
        with open(FILES["accounts"], "r", encoding="utf-8") as f: return json.load(f).get("accounts", [])
    except: return []
def save_accounts(data):
    _write_json({"accounts": data}, FILES["accounts"])
def load_courses():
    try:
        with open(FILES["courses"], "r", encoding="utf-8") as f: return json.load(f)
    except: return {}
def save_courses(data):
    _write_json(data, FILES["courses"])
def load_cookies_dict():
    try:
        with open(FILES["cookies"], "r", encoding="utf-8") as f: return json.load(f)
    except: return {}
def save_cookies_dict(data):
    _write_json(data, FILES["cookies"])
def load_delete_courses():
    try:
        with open(FILES["delete_courses"], "r", encoding="utf-8") as f: return json.load(f)
    except: return {}
def save_delete_courses(data):
    _write_json(data, FILES["delete_courses"])

# === PushPlus 推送 ===
def send_push_notification(token, title, content):
    """发送 PushPlus 微信通知"""
    if not token: return
    url = "http://www.pushplus.plus/send"
    data = {"token": token, "title": title, "content": content, "template": "html"}
    try:
        json_data = json.dumps(data).encode('utf-8')
        req = urllib.request.Request(url, data=json_data, headers={'Content-Type': 'application/json'})
        with urllib.request.urlopen(req) as response:
            result = response.read().decode('utf-8')
            _log_to_file(f"PushPlus 响应: {result}")
    except Exception as e:
        _log_to_file(f"PushPlus 发送失败: {e}")
