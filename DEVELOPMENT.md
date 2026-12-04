# Brainy — Development Guide

Reference for modifying Brainy's own codebase (backend, CLI, tests, schema).

## Setup

See `FIRST-TIME-SETUP.md` for one-time setup after cloning.

## Development Practice

- **TDD first**: Write or update tests before writing the fix/feature. Verify the test fails without the change, then implement the change and confirm the test passes.

## Standalone scripts

| Script | Purpose |
|--------|---------|
| `node tools/convert-capture-pdfs.js` | Batch-convert all unconverted PDF capture media to Markdown (`.pdf.md`) via `marker-pdf`. Run before processing captures. |

## Running the frontend locally

The `frontend/` directory is a **static site** — no build step and no backend server. Everything (Supabase auth, browse pages, deep linking) runs client-side. `frontend/config.local.js` (gitignored) holds the Supabase URL + publishable key that the pages read at load; each `index.html` loads `config.local.js` before `config.js`.

To test working-tree changes, serve `frontend/` over HTTP (opening the files as `file://` breaks the relative `../../config.local.js` script paths and Supabase auth):

```bash
cd frontend && python -m http.server 8080 --bind 127.0.0.1   # python3 on Linux/macOS
```

Then open `http://127.0.0.1:8080/` (browse pages under `/browse/todos/`, `/browse/captures/`, `/browse/knowledge/`, `/browse/history/`, `/browse/jobs/`). It serves working-tree files directly, so edits show up on a browser refresh — no restart needed.

Deep linking: each browse page reads a hash param and auto-opens the matching item — `#todo=<name>`, `#capture=<id>`, `#knowledge=<path>`, `#event=<id>`.

The trip planner view lives at `/views/trip/#entry=<trip>/planner.md` (decisions, options, votes, calendar, map, budget over a knowledge entry; see `frontend/views/trip/README.md`). With no `config.local.js` it runs in **mock mode** on localhost against a fake fixture — handy for UI work without touching real data.

The TODOs page (`/browse/todos/`) is a board: TODOs in columns by status, with a details drawer and an Archived view (see `frontend/README.md`). It also runs in mock mode with no `config.local.js`, against `browse/todos/fixture.js`.

The History page (`/browse/history/`) lists events read-only, with filters in the hash and `#event=<id>` deep links (see `frontend/README.md`). It runs in mock mode too, against `browse/history/fixture.js`.

`scripts/inject-config.js` bakes `SUPABASE_URL` / `SUPABASE_PUBLISHABLE_KEY` env vars into `config.js` for hosted deploys; not needed locally when `config.local.js` is present.

## Project layout

- `backend/storage-supabase.js` — all Supabase CRUD. Every public function is exported from `module.exports` at the bottom. This is the only file that talks to Supabase. **All uploads to the `brainy_files` bucket go through `uploadToStorage()`**, which rejects keys Supabase can't serve (`#`, non-ASCII, etc.). Build filenames for keys with `storageSafeFilename()` from `backend/storage-keys.js`; a test fails if backend code calls `.upload(` directly.
- `backend/cli.js` — CLI routing and output formatting. Commands dispatch under `resource === 'todo'` / `'capture'` / `'knowledge'` branches. Argument parsing converts `--kebab-case` flags to camelCase.
- `backend/capture-service.js` — thin orchestration layer over storage for captures (e.g., joining media to captures). Follow this pattern if a CLI command needs to compose multiple storage calls.
- `backend/backup.js` — backup engine. `exportBackup()` dumps the whole store to a local folder tree (throttled by `minIntervalDays`); depends on storage only via `exportAll()` + `downloadMedia()` so it's unit-testable with a mock. `.claude/hooks/run_backup.js` runs it on session start. Config lives in `backup.config.json` (gitignored).
- **Scheduler** (design: `docs/scheduler-architecture.md`):
  - `backend/scheduler.js` — pure decision logic: what runs on a tick, the capacity gates, starvation, recovering crashed runs. `runTick()` takes every side effect as an injected dependency.
  - `backend/scheduler-host.js` — the real dependencies (clock, pids, hostname), plus `status()` and `startNow()`.
  - `backend/cron.js` — the cron evaluator, in local time. No dependency.
  - `backend/claude-usage.js` — reads plan usage. It never refreshes the OAuth token itself.
  - `backend/job-runner.js` — runs a job's precheck (exit 10 = skip), spawns the job with a timeout that kills the process group, and captures an agent run's stream-json transcript and final report.
  - `backend/job-commands.js` — maps CLI flags to job columns, and text formatting.
  - `scripts/install-scheduler.js` — installs the systemd user units.
  - `backend/agent-digest.js` + `.claude/hooks/agent_digest.js` — the session-start digest of agent reports.
  - `frontend/health.js` — the site-wide scheduler health banner and nav badges, loaded on every page after its `app.js`.
  - `tools/fetch-capture-media.js` — downloads a capture's media to `tmp/` so agent jobs can read it without network tools.
  - **Audit trail:** `audit()` in `cli.js` records every CLI write made while `BRAINY_RUN_ID` is set. A new write command must call it, or agent runs can't be checked.
- `backend/self-update.js` + `.claude/hooks/self_update.js` — the first session-start hook: fast-forwards a clean checkout of `main` to `origin/main`, so sessions don't run an older CLI than what was pushed (from a worktree, another machine or an agent). It never merges or touches local changes, and does nothing on other branches, offline, or in a scheduled job run (`BRAINY_RUN_ID`). Tested against throwaway git repos in `test/self-update.test.js`.
- `.claude/hooks/*.js` — Claude Code hooks, plain Node so they run on every OS. `scripts/setup-hooks.js` registers them per checkout; add new hooks there (and to its test), not as `.bat`/shell wrappers. **A Stop hook must never return `decision: "block"` for a condition the agent can't fix itself** (expired login, missing `.env`, anything that needs the owner). A block makes the agent continue, its next stop is blocked again, and the session loops forever. Report it with a `systemMessage` instead, which the owner sees directly. Unit-test the decision logic (see `test/stop-check-hook.test.js`).
- `scripts/google-login.js` — CLI Google sign-in; writes `SUPABASE_REFRESH_TOKEN` to `.env`. `scripts/open-browser.js` is its cross-platform browser launcher.
- `sql/setup.sql` — canonical schema. Idempotent, safe to re-run.

## Test patterns

- Framework: **Jest**. Run with `npm test`.
- CLI tests mock `backend/storage` via `jest.mock` and run the CLI through the shared harness in `test/helpers/run-cli.js` (`runCLI(main, args, { stdin, tty, join })`), which captures stdout/stderr and intercepts `process.exit`. Like a real exit, it stops at the first `process.exit`: that call's code is the exit code, and nothing `main()`'s catch-all does afterwards reaches stdout/stderr. So an exit-1 path's stderr is exactly what the CLI printed. If anything else runs after that first exit (an inner `catch` swallowed it, a `finally` printed, or a `catch` logged and re-threw), `runCLI` rejects and the test fails. A test that passes neither `stdin` nor `tty: true` reads the real stdin, so on error paths of commands that can read stdin (`--stdin`, `knowledge upsert`, `todo create/update` content), pass `tty: true`: otherwise a guard that wrongly falls through hangs until Jest's timeout instead of failing fast. Assert on the real message (`toMatch(/Unknown or unsupported flag .*--priorty/)`), never just "stderr is not empty". See `test/cli-captures.test.js` for the reference pattern — copy that structure for new CLI test files.
- Storage-layer tests mock `backend/supabase-client` using the chain builder in `test/helpers/mock-supabase.js`. See `test/storage-captures.test.js`.
- That chain returns the same result whatever filters are chained on, so it can't check **which rows** a query touches. For that, route `supabase.from` to the in-memory fake in `test/helpers/fake-db.js` (`createFakeDb(seed, { columns })`), which applies `.eq/.in/.is/...` to seeded rows, records every query, and has `expectQuery(db, { table, op, filters })` for a write's exact filter set. It throws on a table or column that `sql/setup.sql` doesn't create (the column list is `test/helpers/brainy-columns.js`; `test/sql-columns.test.js` fails when it drifts from the schema, so update it with any schema change). `test/storage-query-scoping.test.js` uses the fake: it checks every exported storage function scopes its queries to the user, and that key filters (`name`, `id`, `path`, ...) pick the right rows. **A new storage function must be added to its `CALLS` table** (or `NO_TABLE_CALLS`; a test fails otherwise), and a new filtered write should get an `expectQuery` there.
- The mock storage object in CLI tests must list every function exported by `storage-supabase.js` (even if unused in that test file) because `getStorage()` returns the whole object.
- **Database behaviour** (constraints, triggers, RLS, plpgsql functions in `sql/setup.sql`) is tested against a real Postgres: `test/helpers/pg.js` starts PGlite (in-memory Postgres) in a child process, adds a Supabase-like `auth` schema, API roles and default grants, and runs `setup.sql`. `db.as(userId)` runs SQL as the `authenticated` role with `auth.uid() = userId`, like PostgREST (`db.as(null)` is `anon`). See `test/sql-recurrences.test.js`. Invariants belong in the database, so test them there rather than through a mocked client.
