#!/usr/bin/env python3
"""Download DHU public teaching plans for one admissions year.

Credentials are deliberately supplied at run time rather than stored in this
repository.  Set ``DHU_JSESSIONID`` and (optionally) ``DHU_NEWJWGL``, or pass
their equivalent command-line flags before running the script.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path
from typing import Any

import requests


BASE_URL = "https://jwgl.dhu.edu.cn/dhu/PublicQuery"
REFERER = f"{BASE_URL}/toPage"
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/152.0.0.0 Safari/537.36 Edg/152.0.0.0"
)


def browser_headers(accept: str) -> dict[str, str]:
    """Return the browser-like headers expected by the public-query service."""
    return {
        "Accept": accept,
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8,en-GB;q=0.7,en-US;q=0.6",
        "Origin": "https://jwgl.dhu.edu.cn",
        "Referer": REFERER,
        "X-Requested-With": "XMLHttpRequest",
        "sec-ch-ua": '"Chromium";v="152", "Not?A_Brand";v="24", "Microsoft Edge";v="152"',
        "sec-ch-ua-mobile": "?0",
        "sec-ch-ua-platform": '"Windows"',
    }


def decode_json(response: requests.Response, endpoint: str) -> Any:
    # The service labels its JSON as UTF-8, but its Chinese text is GBK in
    # practice.  Decode the bytes ourselves so saved filenames/data retain
    # readable professional names.
    try:
        text = response.content.decode("utf-8")
        if "\ufffd" in text:
            text = response.content.decode("gb18030")
    except UnicodeDecodeError:
        text = response.content.decode("gb18030")
    try:
        return json.loads(text)
    except json.JSONDecodeError as exc:
        preview = text[:500].replace("\n", " ")
        raise RuntimeError(f"{endpoint} did not return JSON: {preview!r}") from exc


def find_major_records(payload: Any) -> list[dict[str, Any]]:
    """Locate the list returned by getMajorByRxn without assuming its wrapper."""
    if isinstance(payload, list):
        return [item for item in payload if isinstance(item, dict)]
    if isinstance(payload, dict):
        for key in ("list", "data", "rows", "result"):
            value = payload.get(key)
            if isinstance(value, list):
                return [item for item in value if isinstance(item, dict)]
    raise RuntimeError(f"Unexpected major-list response: {payload!r}")


def major_code(record: dict[str, Any]) -> str:
    for key in ("majorCode", "ZYDM", "zydm", "value", "ID", "id"):
        value = record.get(key)
        if value not in (None, ""):
            return str(value)
    raise RuntimeError(f"A major record has no recognizable code: {record!r}")


def write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--year-name", default="2026a", help="yearName sent to getMajorByRxn")
    parser.add_argument("--rxn-name", default="2026", help="rxnName sent to showPageTable")
    parser.add_argument("--output-dir", type=Path, default=Path("data/teaching_plans/2026a"))
    parser.add_argument("--jsessionid", default=os.environ.get("DHU_JSESSIONID"))
    parser.add_argument("--newjwgl", default=os.environ.get("DHU_NEWJWGL"))
    parser.add_argument("--delay", type=float, default=0.2, help="seconds between plan requests")
    parser.add_argument("--timeout", type=float, default=30, help="request timeout in seconds")
    parser.add_argument("--resume", action="store_true", help="do not re-fetch existing plan files")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    if not args.jsessionid:
        print("DHU_JSESSIONID (or --jsessionid) is required.", file=sys.stderr)
        return 2

    session = requests.Session()
    session.headers.update({"User-Agent": USER_AGENT})
    session.cookies.set("JSESSIONID", args.jsessionid, domain="jwgl.dhu.edu.cn", path="/")
    if args.newjwgl:
        session.cookies.set("newjwgl", args.newjwgl, domain="jwgl.dhu.edu.cn", path="/")

    major_response = session.post(
        f"{BASE_URL}/getMajorByRxn",
        data={"yearName": args.year_name},
        headers=browser_headers("*/*"),
        timeout=args.timeout,
    )
    major_response.raise_for_status()
    major_payload = decode_json(major_response, "getMajorByRxn")
    records = find_major_records(major_payload)
    unique_majors = {major_code(record): record for record in records}
    majors = [unique_majors[code] for code in sorted(unique_majors)]

    write_json(args.output_dir / "majors.json", majors)
    write_json(args.output_dir / "majors.raw.json", major_payload)
    print(f"Saved {len(majors)} majors to {args.output_dir / 'majors.json'}")

    plans_dir = args.output_dir / "plans"
    manifest: list[dict[str, Any]] = []
    failures: list[dict[str, str]] = []
    for index, record in enumerate(majors, start=1):
        code = major_code(record)
        destination = plans_dir / f"{code}.json"
        if args.resume and destination.exists():
            manifest.append({"majorCode": code, "file": str(destination.relative_to(args.output_dir)), "status": "existing"})
            continue
        try:
            response = session.post(
                f"{BASE_URL}/showPageTable",
                data={"rxnName": args.rxn_name, "majorCode": code},
                headers=browser_headers("application/json, text/javascript, */*; q=0.01"),
                timeout=args.timeout,
            )
            response.raise_for_status()
            plan = decode_json(response, f"showPageTable ({code})")
            write_json(destination, plan)
            manifest.append({"majorCode": code, "file": str(destination.relative_to(args.output_dir)), "status": "downloaded"})
            print(f"[{index}/{len(majors)}] {code}")
        except (requests.RequestException, RuntimeError) as exc:
            failures.append({"majorCode": code, "error": str(exc)})
            print(f"[{index}/{len(majors)}] {code}: {exc}", file=sys.stderr)
        if args.delay > 0 and index < len(majors):
            time.sleep(args.delay)

    write_json(args.output_dir / "manifest.json", manifest)
    write_json(args.output_dir / "failures.json", failures)
    print(f"Finished: {len(manifest)} saved/existing, {len(failures)} failed.")
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
