"""Backward-compatible entry point for the course-catalog client."""

from .api.client.course_catalog import *  # noqa: F401,F403
from .api.client.course_catalog import main


if __name__ == "__main__":
    main()
