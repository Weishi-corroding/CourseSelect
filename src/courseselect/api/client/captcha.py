"""Client for the DHU course-selection captcha endpoint."""

from __future__ import annotations

from .webproxy_http import WebProxySession


CAPTCHA_URL = "https://jwgl.dhu.edu.cn/dhu/captcha/code"


def fetch_captcha_image(cookies, timeout: float = 15) -> bytes:
    """Fetch one captcha image using the active course-selection session."""
    with WebProxySession() as session, session.get(
        CAPTCHA_URL,
        headers={
            "User-Agent": (
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 (KHTML, like Gecko) "
                "Chrome/149.0.0.0 Safari/537.36 Edg/149.0.0.0"
            ),
            "Referer": "https://jwgl.dhu.edu.cn/dhu/selectcourse/toSH",
        },
        cookies=cookies,
        timeout=timeout,
    ) as response:
        response.raise_for_status()
        return response.content
