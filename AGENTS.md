# Repository guidance

## Teaching-plan data

`fetch_teaching_plans.py` downloads the DHU public teaching plans for an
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
python fetch_teaching_plans.py --year-name 2026a --rxn-name 2026
```

Use `--resume` to retain existing plan files during a retry, and inspect
`failures.json` before treating a refresh as complete.  The script's default
output path is `data/teaching_plans/2026a`; choose a different `--output-dir`
for a different year so snapshots remain separate.

## Runtime data

All mutable application JSON lives directly under `data/` (for example
`data/accounts.json`, `data/cookies.json`, and `data/courses_full.json`).  Use
the helpers in `data_paths.py` instead of hard-coding root-level JSON paths.
They migrate a legacy root-level file on first access and ensure all future
writes use `data/`.  Runtime data is intentionally ignored by Git; the
versioned teaching-plan snapshots under `data/teaching_plans/` are the
exception.

## Validation

After modifying the downloader or data, run:

```powershell
python -m compileall -q fetch_teaching_plans.py
python -c "import json; from pathlib import Path; [json.loads(p.read_text(encoding='utf-8')) for p in Path('data/teaching_plans/2026a').rglob('*.json')]"
```

Never add `JSESSIONID`, `newjwgl`, account passwords, or other session tokens
to source, fixtures, logs, or commits.
