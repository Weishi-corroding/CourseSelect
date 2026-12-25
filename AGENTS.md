# Repository guidance (Cadence)

## Architecture & branching

- Project brand name: **Cadence** (repository/systemd/env identifiers retain `courseselect` / `COURSESELECT_*` for production compatibility).
- All active development happens on `main`.
- The application is Node.js / TypeScript only (`desktop/` for the React workbench and HTTP backend, `typescript/` for the shared DHU academic client, parser, timetable, and scheduler core). The legacy Python desktop client has been removed.

## Client / Server mode & feature toggles

The backend resolves its runtime mode and feature flags in `desktop/server/config.ts` from environment variables:

- `COURSESELECT_MODE`: `client` (default when `COURSESELECT_PUBLIC_ORIGIN` is unset) or `server` (default when `COURSESELECT_PUBLIC_ORIGIN` is set).
- `COURSESELECT_MIN_INTERVAL`: Minimum task retry/poll interval floor in seconds (defaults to `0.5` in `server` mode, `0` in `client` mode). Set `0` to disable the floor.
- `COURSESELECT_ADMIN_EXEMPT_MIN_INTERVAL`: Whether CAS admin users bypass `COURSESELECT_MIN_INTERVAL` (defaults to `true` in `server` mode, `false` in `client` mode).
- `COURSESELECT_ENABLE_VPN`: Enable local shared `isec2socks` VPN routing (defaults to `true` on Windows or when `COURSESELECT_ISEC2SOCKS_URL` is set in `client` mode; `false` in `server` mode).
- `COURSESELECT_ENABLE_DIRECT_LOGIN`: Allow direct CAS/JW login in addition to WebProxy (defaults to `true` in `client` mode, `false` in `server` mode).

## Course-selection HTTP API

All DHU HTTP/CAS calls live under `typescript/src/` and `desktop/server/student-exams.ts`.

`cancelSC` is a known trap. Its `cancelType` selects *which table* the drop applies to:
`1` for `enrollCourses` (已选课程 / enrolled), `2` for `selectedCourses` (选课申请 / applications).
The wrong value does not error — the server looks in the other table, finds nothing, returns `{"success": true}`, and drops nothing. Keep `cancelType=1` for enrolled drops/upgrades and `cancelType=2` only for withdrawing applications.

## Server deployment guide (brief)

Production runs on `course.wishsite.xyz` behind Nginx + Wishsite CAS gateway (`127.0.0.1:4330`), using Node.js 22.12+ and systemd (`courseselect.service`).

1. **Local build & verification** (from repo root):
   ```powershell
   cd typescript; npm ci; npm run check
   cd ..\desktop; npm ci; npm run check; npm run build
   npx vitest run tests/runtime-config.test.ts tests/runtime.test.ts tests/cas-policy.test.ts tests/cas-deployment.test.ts
   ```
2. **Package release** (`<YYYYMMDD-HHMMSS-shortsha>`):
   Include only `desktop/server`, `desktop/shared`, `desktop/dist`, `desktop/package.json`, `desktop/package-lock.json`, `typescript/src`, `typescript/package.json`, `typescript/package-lock.json` (plus `release.sha256`). Never include `.runtime/`, `data/`, `.env`, cookies, HARs, or logs.
3. **Server environment (`/etc/courseselect.env`)**:
   - `COURSESELECT_MODE=server`
   - `PORT=4330`
   - `COURSESELECT_DATA_DIR=/var/lib/courseselect`
   - `COURSESELECT_PUBLIC_ORIGIN=https://course.wishsite.xyz`
   - `COURSESELECT_GATEWAY_KEY=<64-hex shared with CAS>`
   - `COURSESELECT_CAS_POLICY_URL=http://127.0.0.1:4317/internal/cas/access`
   - Optional overrides: `COURSESELECT_MIN_INTERVAL=0.5`, `COURSESELECT_ADMIN_EXEMPT_MIN_INTERVAL=true`, `COURSESELECT_ENABLE_DIRECT_LOGIN=false`, `COURSESELECT_ENABLE_VPN=false`
   - Outbound WebProxy traffic uses `/etc/systemd/system/courseselect.service.d/egress.conf` (Node.js env proxy via SSH CONNECT egress).
4. **Install, preflight, and atomic switch**:
   - Extract tarball to `/opt/courseselect/releases/<tag>/`, verify `sha256sum -c release.sha256`.
   - Install production deps in both dirs:
     `npm ci --omit=dev --ignore-scripts --no-audit --no-fund` in `typescript/` and `desktop/`.
   - Run an isolated preflight smoke check against a temporary `COURSESELECT_DATA_DIR` (`port: 0`, verify `/api/health`, `/api/state` catalog count, `/` and `/assets/*`).
   - Back up `/var/lib/courseselect`, `/etc/courseselect.env`, systemd units, and the previous `/opt/courseselect/current` target into `/opt/courseselect/backups/<tag>/`.
   - Stop service, atomically switch `/opt/courseselect/current` (`ln -s ... current.next && mv -Tf current.next current`), and `systemctl start courseselect`.
5. **Post-deploy verification & rollback**:
   - Loopback: `curl -fsS -H 'Host: course.wishsite.xyz' http://127.0.0.1:4330/api/health` returns `{"ok":true,...}`; `/api/state` returns `401`/`403`.
   - Public: `https://course.wishsite.xyz/api/health` -> `200`, `/` -> `303` (CAS redirect), `/api/state` -> `401`.
   - Rollback: re-point `/opt/courseselect/current` to the previous release path and `systemctl restart courseselect`.

## Teaching-plan data

`scripts/fetch_teaching_plans.py` is a standalone script that downloads DHU public teaching plans for an admissions year. The checked-in 2026a snapshot is under `data/teaching_plans/2026a/`:

- `majors.json` / `majors.raw.json`: major records returned by `getMajorByRxn`.
- `plans/<major-code>.json`: one `showPageTable` response per major (HTML table in `content`).
- `manifest.json` / `failures.json`: download manifest and any failures.

The public-query service sends Chinese content encoded as GBK/GB18030 despite declaring UTF-8. Preserve the explicit decoding in `decode_json`.

Supply a session only through environment variables or transient CLI flags:

```powershell
$env:DHU_JSESSIONID = '<current session id>'
$env:DHU_NEWJWGL = '<optional newjwgl cookie>'
python scripts/fetch_teaching_plans.py --year-name 2026a --rxn-name 2026
```

## Validation & security

- After modifying Node.js code: run `npm run check` in `typescript/` and `desktop/`, `npm run build` in `desktop/`, and the relevant Vitest suites.
- After modifying `scripts/fetch_teaching_plans.py` or teaching-plan data:
  ```powershell
  python -m compileall -q scripts/fetch_teaching_plans.py
  python -c "import json; from pathlib import Path; [json.loads(p.read_text(encoding='utf-8')) for p in Path('data/teaching_plans/2026a').rglob('*.json')]"
  ```
- Never add `JSESSIONID`, `newjwgl`, account passwords, `COURSESELECT_GATEWAY_KEY`, or other session tokens to source, fixtures, logs, or commits.
