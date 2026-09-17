# -*- coding: utf-8 -*-
"""课程服务：登录、选课和本地数据读写。"""

import sys
import os
import re
import time
import json
import base64
import textwrap
import subprocess
import traceback
import urllib.request
import urllib.parse

import requests
import threading
from requests.adapters import HTTPAdapter
from data_paths import data_path, ensure_data_dir, ensure_data_file

from atomic_json import atomic_write_json

if sys.stdin is None:
    try:
        sys.stdin = open(os.devnull, 'r')
    except Exception:
        pass

FILE_NAMES = {
    "accounts": "accounts.json",
    "courses": "courses.json",
    "cookies": "cookies.json",
    "delete_courses": "delete_courses.json",
}
FILES = {key: data_path(filename) for key, filename in FILE_NAMES.items()}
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
        session = requests.Session()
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
    参数完全复刻 DataTables 的请求格式
    """
    target_url = "https://jwgl.dhu.edu.cn/dhu/selectcourse/initACC"
    
    # 构造 DataTables 所需的巨大参数串 (直接复制你提供的 curl data)
    post_data = (
        "sEcho=1&iColumns=10&sColumns=&iDisplayStart=0&iDisplayLength=-1"
        "&mDataProp_0=cttId&mDataProp_1=classNo&mDataProp_2=maxCnt"
        "&mDataProp_3=applyCnt&mDataProp_4=enrollCnt&mDataProp_5=priorMajors"
        "&mDataProp_6=techName&mDataProp_7=cttId&mDataProp_8=cttId&mDataProp_9=cttId"
        "&iSortCol_0=0&sSortDir_0=asc&iSortingCols=1"
        "&bSortable_0=false&bSortable_1=false&bSortable_2=false&bSortable_3=false"
        "&bSortable_4=false&bSortable_5=false&bSortable_6=false&bSortable_7=false"
        "&bSortable_8=false&bSortable_9=false"
        f"&courseCode={course_code}"
    )

    curl_cmd = [
        "curl", target_url,
        "-H", "Accept: application/json, text/javascript, */*; q=0.01",
        "-H", "Accept-Language: zh-CN,zh;q=0.9,en;q=0.8,en-GB;q=0.7,en-US;q=0.6",
        "-H", "Connection: keep-alive",
        "-H", "Content-Type: application/x-www-form-urlencoded;charset=UTF-8",
        "-H", "Origin: https://jwgl.dhu.edu.cn",
        "-H", "Referer: https://jwgl.dhu.edu.cn/dhu/selectcourse/toSCC",
        "-H", "Sec-Fetch-Dest: empty",
        "-H", "Sec-Fetch-Mode: cors",
        "-H", "Sec-Fetch-Site: same-origin",
        "-H", "User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0",
        "-H", "X-Requested-With: XMLHttpRequest",
        "-H", 'sec-ch-ua: "Microsoft Edge";v="143", "Chromium";v="143", "Not A(Brand";v="24"',
        "-H", "sec-ch-ua-mobile: ?0",
        "-H", 'sec-ch-ua-platform: "Windows"',
        "-H", f"Cookie: {cookies}",
        "--data-raw", post_data,
        "--compressed", "-s", "--max-time", "10"
    ]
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
        return []

    for key in _SELECTED_COURSE_KEYS:
        value = payload.get(key)
        if isinstance(value, dict):
            rows = _selected_course_rows(value)
            if rows:
                return rows
        elif isinstance(value, list):
            # 命中即返回：enrollCourses 为空就是"确实没选课"，不能再去翻其它键
            return value

    # 有些接口在只返回一门课程时会直接把该课程对象放在顶层。
    if any(key in payload for key in ("courseCode", "kcbh", "cttId", "classNo")):
        return [payload]
    return []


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

    return _selected_course_rows(payload), payload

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

_CAS_BASE = "https://cas.dhu.edu.cn/esc-sso"
_JWGL_LOGIN = "https://jwgl.dhu.edu.cn/dhu/casLogin"
_LOGIN_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0"
)


def _build_pem(pub_key_b64):
    """把 CAS 返回的单行 base64 公钥包成 PEM。漏一个换行 load_pem_public_key 就会抛 ValueError。"""
    body = "\n".join(textwrap.wrap(pub_key_b64, 64))
    return f"-----BEGIN PUBLIC KEY-----\n{body}\n-----END PUBLIC KEY-----\n"


def _rsa_encrypt_password(pub_key_b64, password):
    """对齐 DLSF: node-forge 的 RSAES-PKCS1-V1_5 == cryptography 的 PKCS1v15。"""
    # Only login needs RSA; opening the workspace should not initialize it.
    from cryptography.hazmat.primitives.asymmetric import padding as _rsa_padding
    from cryptography.hazmat.primitives.serialization import load_pem_public_key
    pub = load_pem_public_key(_build_pem(pub_key_b64).encode("utf-8"))
    encrypted = pub.encrypt(password.encode("utf-8"), _rsa_padding.PKCS1v15())
    return base64.b64encode(encrypted).decode("ascii")


def _extract_jwgl_cookies(response):
    """
    从 ticket 跳转响应里抠 JSESSIONID 和 newjwgl。
    优先用 response.cookies（urllib3 已分桶），缺了再降级到 raw Set-Cookie 头正则。
    """
    js = response.cookies.get("JSESSIONID")
    nj = response.cookies.get("newjwgl")
    if js and nj:
        return js, nj

    raw_headers = []
    try:
        # urllib3.HTTPHeaderDict.getlist 不会把多个 Set-Cookie 合并
        raw_headers = response.raw.headers.getlist("Set-Cookie")
    except Exception:
        merged = response.headers.get("Set-Cookie") or ""
        if merged:
            raw_headers = [merged]

    for line in raw_headers:
        if js is None:
            m = re.search(r"JSESSIONID=([^;]+)", line)
            if m:
                js = m.group(1)
        if nj is None:
            m = re.search(r"newjwgl=([^;]+)", line)
            if m:
                nj = m.group(1)
    return js, nj


def get_cookies(name, password, report_callback=None, browser_type=None):
    """
    通过 CAS HTTP API + RSA 加密获取教务系统 Session（替代 Selenium 浏览器登录）。

    流程对齐 DLSF (app.js loginGetToken)：
      1) GET  /esc-sso/authn/policy           → 拿 RSA 公钥 + publicKeyId
      2) PKCS1v15 加密密码
      3) POST /esc-sso/authn/login            → 拿 CAS 域 Cookie
      4) GET  /esc-sso/login?service=jwgl/... → 期望 302，从 Location 拿 ticket URL
      5) GET  ticket URL                      → 从 Set-Cookie 抠 JSESSIONID + newjwgl

    参数:
        name         CAS 用户名（学号）
        password     明文密码
        report_callback(msg)  可选，UI 日志回调
        browser_type 已废弃，仅为兼容旧调用保留

    返回:
        [{"name":"JSESSIONID","value":"..."}, {"name":"newjwgl","value":"..."}]

    失败时抛 RuntimeError，外层 update_cookie_dialog 已有 try/except 兜底。
    """
    def _report(msg):
        _log_to_file(msg)
        try:
            if report_callback:
                report_callback(msg)
        except Exception:
            pass

    _report(f"--- 开始 CAS 登录: {name} ---")

    sess = requests.Session()
    sess.headers.update({
        "User-Agent": _LOGIN_UA,
        "Accept": "application/json, text/plain, */*",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    })

    try:
        # ── Step 1: 取 RSA 公钥 ──
        ts = int(time.time() * 1000)
        _report("CAS Step 1/5: 获取登录策略 (RSA 公钥)")
        r = sess.get(f"{_CAS_BASE}/authn/policy",
                     params={"_": ts, "app": "gateway"}, timeout=15)
        try:
            policy = r.json()
            pub_key_b64 = policy["data"]["param"]["publicKey"]
            pub_key_id = policy["data"]["param"]["publicKeyId"]
        except Exception:
            raise RuntimeError(f"获取登录策略失败 (HTTP {r.status_code}): {r.text[:200]}")

        # ── Step 2: RSA 加密密码 ──
        _report("CAS Step 2/5: RSA 加密密码")
        encrypted = _rsa_encrypt_password(pub_key_b64, password)

        # ── Step 3: 提交登录，拿 CAS 域 Cookie 写进 session ──
        _report("CAS Step 3/5: 提交登录请求")
        ts = int(time.time() * 1000)
        login_resp = sess.post(
            f"{_CAS_BASE}/authn/login",
            params={"_": ts},
            json={
                "authType": "webLocalAuth",
                "dataField": {
                    "username": name,
                    "password": encrypted,
                    "publicKeyId": pub_key_id,
                },
                "extendField": {"app": "gateway"},
            },
            timeout=15,
        )
        try:
            result = login_resp.json()
        except Exception:
            raise RuntimeError(f"登录响应非 JSON: {login_resp.text[:200]}")

        if result.get("code") == "IAM031006":
            raise RuntimeError("用户名或密码错误")
        if not result.get("success", True) and result.get("code"):
            # CAS 还会用各种 code 表示其它失败（被锁定/需要二次认证等）
            msg = result.get("message") or result.get("msg") or result.get("code")
            raise RuntimeError(f"CAS 登录失败: {msg}")

        # ── Step 4: 触发 service 跳转，拿 ticket ──
        _report("CAS Step 4/5: 申请教务系统 Ticket")
        r1 = sess.get(f"{_CAS_BASE}/login",
                      params={"service": _JWGL_LOGIN},
                      allow_redirects=False, timeout=15)
        ticket_url = r1.headers.get("Location")
        if not ticket_url:
            # 如果 CAS 没下发 ticket，多半是触发了二次认证（企业微信/手机短信验证码）
            raise RuntimeError(
                "未获取到 Ticket。该账号可能需要企业微信/短信验证码，"
                "请先到教务系统手动登录一次后再试。"
            )

        # ── Step 5: 跟着 ticket URL 走，从 Set-Cookie 抠 JSESSIONID + newjwgl ──
        _report("CAS Step 5/5: 兑换 JSESSIONID")
        r2 = sess.get(ticket_url, allow_redirects=False, timeout=15)
        js, nj = _extract_jwgl_cookies(r2)

        if not js or not nj:
            raise RuntimeError(
                f"未能解析教务系统 Cookie (HTTP {r2.status_code})。"
                f"JSESSIONID={'有' if js else '无'}, newjwgl={'有' if nj else '无'}"
            )

        _report(f"✅ 登录成功: JSESSIONID={js[:8]}..., newjwgl={nj}")
        return [
            {"name": "JSESSIONID", "value": js},
            {"name": "newjwgl", "value": nj},
        ]

    except requests.exceptions.Timeout:
        raise RuntimeError("CAS 登录超时，请检查网络")
    except RuntimeError:
        raise
    except Exception as e:
        _report(f"❌ 登录异常:\n{traceback.format_exc()}")
        raise RuntimeError(f"CAS 登录异常: {e}")
    finally:
        try:
            sess.close()
        except Exception:
            pass
        _report("--- 流程结束 ---")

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
    target_url = "https://jwgl.dhu.edu.cn/dhu/selectcourse/cancelSC"
    post_data = f"courseCode={courseCode}&classNo={classNo}&cancelType=2"
    curl_cmd = [
        "curl", target_url,
        "-H", "User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0",
        "-H", 'sec-ch-ua: "Microsoft Edge";v="143", "Chromium";v="143", "Not A(Brand";v="24"',
        "-H", "sec-ch-ua-mobile: ?0",
        "-H", 'sec-ch-ua-platform: "Windows"',
        "-H", "Accept-Language: zh-CN,zh;q=0.9,en;q=0.8,en-GB;q=0.7,en-US;q=0.6",
        "-H", "Accept: application/json, text/javascript, */*; q=0.01",
        "-H", "Accept-Encoding: gzip, deflate, br, zstd",
        "-H", "Content-Type: application/x-www-form-urlencoded;charset=UTF-8",
        "-H", "X-Requested-With: XMLHttpRequest",
        "-H", "Origin: https://jwgl.dhu.edu.cn",
        "-H", "Referer: https://jwgl.dhu.edu.cn/dhu/selectcourse/toSSC",
        "-H", "Sec-Fetch-Dest: empty",
        "-H", "Sec-Fetch-Mode: cors",
        "-H", "Sec-Fetch-Site: same-origin",
        "-H", "Connection: keep-alive",
        "-H", f"Cookie: {cookies}",
        "--data-raw", post_data,
        "--compressed", "-s", "--max-time", "60"
    ]
    try:
        creationflags = 0
        if hasattr(subprocess, 'CREATE_NO_WINDOW'):
            creationflags = subprocess.CREATE_NO_WINDOW
        result = subprocess.run(curl_cmd, capture_output=True, text=True, encoding="utf-8", timeout=65, creationflags=creationflags, stdin=subprocess.DEVNULL)
        if result.returncode != 0: return f"CURL ERROR: {result.stderr}"
        return result.stdout
    except subprocess.TimeoutExpired: return "TIMEOUT"
    except Exception as e: return f"EXCEPTION: {e}"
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

def sccourse(cookies, courseid):
    target_url = "https://jwgl.dhu.edu.cn/dhu/selectcourse/scSubmit"
    post_data = f"cttId={courseid}&needMaterial=false"
    curl_cmd = [
        "curl", target_url,
        "-H", "User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0",
        "-H", 'sec-ch-ua: "Microsoft Edge";v="143", "Chromium";v="143", "Not A(Brand";v="24"',
        "-H", "sec-ch-ua-mobile: ?0",
        "-H", 'sec-ch-ua-platform: "Windows"',
        "-H", "Origin: https://jwgl.dhu.edu.cn",
        "-H", "Referer: https://jwgl.dhu.edu.cn/dhu/selectcourse/toSCC",
        "-H", "X-Requested-With: XMLHttpRequest",
        "-H", "Sec-Fetch-Dest: empty",
        "-H", "Sec-Fetch-Mode: cors",
        "-H", "Sec-Fetch-Site: same-origin",
        "-H", "Content-Type: application/x-www-form-urlencoded;charset=UTF-8",
        "-H", "Accept: application/json, text/javascript, */*; q=0.01",
        "-H", "Accept-Encoding: gzip, deflate, br, zstd",
        "-H", "Accept-Language: zh-CN,zh;q=0.9,en;q=0.8,en-GB;q=0.7,en-US;q=0.6",
        "-H", "Connection: keep-alive",
        "-H", f"Cookie: {cookies}",
        "--data-raw", post_data,
        "--compressed", "-s", "--max-time", "60"
    ]
    try:
        creationflags = 0
        if hasattr(subprocess, 'CREATE_NO_WINDOW'):
            creationflags = subprocess.CREATE_NO_WINDOW
        result = subprocess.run(curl_cmd, capture_output=True, text=True, encoding="utf-8", timeout=65, creationflags=creationflags, stdin=subprocess.DEVNULL)
        if result.returncode != 0: return f"CURL ERROR: {result.stderr}"
        return result.stdout
    except subprocess.TimeoutExpired: return "TIMEOUT"
    except Exception as e: return f"EXCEPTION: {e}"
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
        with open(ensure_data_file(FILE_NAMES["accounts"]), "r", encoding="utf-8") as f: return json.load(f).get("accounts", [])
    except: return []
def save_accounts(data):
    _write_json({"accounts": data}, FILES["accounts"])
def load_courses():
    try:
        with open(ensure_data_file(FILE_NAMES["courses"]), "r", encoding="utf-8") as f: return json.load(f)
    except: return {}
def save_courses(data):
    _write_json(data, FILES["courses"])
def load_cookies_dict():
    try:
        with open(ensure_data_file(FILE_NAMES["cookies"]), "r", encoding="utf-8") as f: return json.load(f)
    except: return {}
def save_cookies_dict(data):
    _write_json(data, FILES["cookies"])
def load_delete_courses():
    try:
        with open(ensure_data_file(FILE_NAMES["delete_courses"]), "r", encoding="utf-8") as f: return json.load(f)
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
