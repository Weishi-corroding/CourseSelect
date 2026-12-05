"""WebProxy-only transport for the historical Python client and course fetcher."""
from urllib.parse import urlsplit

import requests
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms
try:
    from cryptography.hazmat.decrepit.ciphers.modes import CFB
except ImportError:
    from cryptography.hazmat.primitives.ciphers.modes import CFB

BASE = "https://webproxy.dhu.edu.cn"
ROUTING = b"DjPa!@#202211DhU"  # Public URL-routing metadata, not a credential.


def webproxy_url(value):
    u = urlsplit(value)
    if u.scheme != "https" or u.username or u.password or u.port not in (None, 443):
        raise requests.RequestException("Unsupported school redirect")
    if u.hostname == "webproxy.dhu.edu.cn":
        return value
    if u.hostname not in ("cas.dhu.edu.cn", "jwgl.dhu.edu.cn"):
        raise requests.RequestException("Unsupported school host")
    cipher = Cipher(algorithms.AES(ROUTING), CFB(ROUTING)).encryptor()
    host = ROUTING.hex() + (cipher.update(u.hostname.encode()) + cipher.finalize()).hex()
    return BASE + "/https/" + host + u.path + ("?" + u.query if u.query else "")


class WebProxySession(requests.Session):
    def request(self, method, url, **kwargs):
        target = webproxy_url(url)
        headers = requests.structures.CaseInsensitiveDict(self.headers)
        headers.update(kwargs.pop("headers", None) or {})
        headers["Origin"] = BASE
        if headers.get("Referer"):
            headers["Referer"] = webproxy_url(headers["Referer"])
        cookie = headers.get("Cookie", "")
        if not cookie and kwargs.get("cookies"):
            jar = requests.cookies.merge_cookies(requests.cookies.RequestsCookieJar(), kwargs["cookies"])
            cookie = requests.cookies.get_cookie_header(jar, requests.Request(method, target).prepare()) or ""
        if "wengine_vpn_ticketwebproxy_dhu_edu_cn=" not in cookie:
            raise requests.RequestException("WebProxy session required; refresh the account login")
        kwargs["allow_redirects"] = False
        # A redirect never replays an enrollment mutation or sends a request to a direct host.
        response = super().request(method, target, headers=headers, **kwargs)
        if response.is_redirect:
            response._content = b"/dhu/casLogin"
        return response
