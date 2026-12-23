"""Backward-compatible imports for the API and repository layers.

New code should import from :mod:`courseselect.api.client` or
:mod:`courseselect.repositories` directly.
"""

from .api.client.course_selection import *  # noqa: F401,F403
from .repositories import (  # noqa: F401
    load_accounts,
    load_cookies_dict,
    load_courses,
    load_delete_courses,
    load_selected_courses,
    save_accounts,
    save_cookies_dict,
    save_courses,
    save_delete_courses,
    save_selected_courses_for_user,
    selected_courses_for_user,
)
