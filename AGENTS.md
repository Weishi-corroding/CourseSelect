# Repository guidance

## Teaching-plan data

`scripts/fetch_teaching_plans.py` downloads the DHU public teaching plans for an
admissions year.  The checked-in 2026a snapshot is under
`data/teaching_plans/2026a/`:

- `majors.json` contains the 139 major records and codes returned by
  `getMajorByRxn`.
- `majors.raw.json` retains the endpoint response without normalization.
- `plans/<major-code>.json` contains one complete `showPageTable` response per
  major; the teaching-plan table is in its `content` field as HTML.
- `manifest.json` records the downloaded files and `failures.json` records any
  request failures.

The public-query service sends Chinese content encoded as GBK/GB18030 despite
declaring UTF-8.  Preserve the explicit decoding in `decode_json`; otherwise
professional names and table text will be corrupted.

## Refreshing a snapshot

Do not commit authentication material.  Supply a current session only through
environment variables or transient command-line arguments:

```powershell
$env:DHU_JSESSIONID = '<current session id>'
$env:DHU_NEWJWGL = '<optional newjwgl cookie>'
python scripts/fetch_teaching_plans.py --year-name 2026a --rxn-name 2026
```

Use `--resume` to retain existing plan files during a retry, and inspect
`failures.json` before treating a refresh as complete.  The script's default
output path is `data/teaching_plans/2026a`; choose a different `--output-dir`
for a different year so snapshots remain separate.

## Runtime data

All mutable application JSON lives directly under `data/` (for example
`data/accounts.json`, `data/cookies.json`, and `data/courses_full.json`).  Use
the repository helpers in `src/courseselect/repositories/` instead of hard-coding root-level JSON paths.
They migrate a legacy root-level file on first access and ensure all future
writes use `data/`.  Runtime data is intentionally ignored by Git; the
versioned teaching-plan snapshots under `data/teaching_plans/` are the
exception.

## Course-selection HTTP API

All DHU HTTP/CAS calls belong under `src/courseselect/api/client/`. The endpoints
under `/dhu/selectcourse/` are mirrored from the pages' own scripts in
`dhu/`. Treat those scripts as the authority when a request parameter is unclear —
guessing a value can fail silently rather than raise.

`cancelSC` is the known trap. Its `cancelType` selects *which table* the drop applies to:
`1` for `enrollCourses` (已选课程), `2` for `selectedCourses` (第一次选课志愿), matching
the `cancelSC(this, N)` calls in `dhu/seeselectedcourse.js`. The wrong value does not
error — the server looks in the other table, finds nothing, returns `{"success": true}`,
and drops nothing, so a broken drop looks successful in the logs and only shows up as a
course that refuses to go away. Everything this application drops is an enrolled course,
so `cancelType` is hard-coded to `1`.

`cancelType=2` was shipped in release 1.3.0 (introduced by `cce0360`, 2025-12-30), after
being correct in 1.0 / 1.2.1. Verify a drop end-to-end against the live system, not just
by its `success` field, whenever this call site changes.

## Validation

After modifying the downloader or data, run:

```powershell
python -m compileall -q scripts/fetch_teaching_plans.py
python -c "import json; from pathlib import Path; [json.loads(p.read_text(encoding='utf-8')) for p in Path('data/teaching_plans/2026a').rglob('*.json')]"
```

Never add `JSESSIONID`, `newjwgl`, account passwords, or other session tokens
to source, fixtures, logs, or commits.
