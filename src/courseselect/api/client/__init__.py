"""HTTP clients for DHU academic-system endpoints."""

from .captcha import fetch_captcha_image
from .course_catalog import (
    SessionExpired,
    cleanup_fetch_session,
    fetch_course_list,
    fetch_course_timetable,
)
from .course_selection import (
    access_judge,
    cancelSC,
    cleanup_thread_session,
    get_cookies,
    is_already_selected,
    is_explicit_success,
    is_definite_rejection,
    is_session_expired,
    parse_selected_courses_response,
    query_course_info,
    query_selected_courses,
    refresh_cookies_for_user,
    sccourse,
    send_push_notification,
)

__all__ = [
    "SessionExpired", "access_judge", "cancelSC", "cleanup_fetch_session",
    "cleanup_thread_session", "fetch_captcha_image", "fetch_course_list",
    "fetch_course_timetable", "get_cookies", "is_already_selected",
    "is_session_expired", "parse_selected_courses_response",
    "query_course_info", "query_selected_courses", "refresh_cookies_for_user",
    "sccourse", "send_push_notification",
]
