# Brainy — Your Second Brain

A lightweight personal knowledge and TODO management system designed to work with Claude/AI assistants.

## What is Brainy?

Brainy helps you:
- **Track TODOs** across inbox, active, later, and scheduled lists
- **Capture knowledge** in an organized database
- **Archive completed work** with learnings and context

All data lives in Supabase (PostgreSQL + Storage) — no local files, works across devices.

## Setup

### Prerequisites

- [Node.js](https://nodejs.org/) (v18+) on Windows, macOS or Linux
- A [Supabase](https://supabase.com/) project

### 1. Install dependencies

```bash
npm install
```

### 2. Create the database schema

Open the Supabase SQL Editor for your project and run the contents of `sql/setup.sql`. This creates all tables, RLS policies, indexes, and a storage bucket.

### 3. Enable Google Auth

In the Supabase dashboard:

1. Go to **Authentication > Providers > Google**
2. Enable Google and configure your OAuth credentials
3. Under **Authentication > URL Configuration > Redirect URLs**, add:
   - `http://localhost:3000/auth/callback` (for the CLI login)
   - `https://<your-github-username>.github.io/brainy/**` (for the web UI — the `**` wildcard matches all subpaths like `/capture/` and `/browse/*/`)

### 4. Configure environment

```bash
cp .env.example .env
```

Fill in `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` from your Supabase project settings (Settings > API).

### 5. Authenticate

Run the Google login flow:

```bash
node scripts/google-login.js
```

This opens your browser for Google sign-in and writes `SUPABASE_REFRESH_TOKEN` into `.env` automatically. Each machine should sign in separately rather than copying the token. If you see "Invalid Refresh Token" later, re-run the same command. See [`FIRST-TIME-SETUP.md`](FIRST-TIME-SETUP.md#3-authenticate-per-machine) for signing in on a remote machine (VM over VNC, or an SSH tunnel) and for what ends a login.

### 6. Verify

```bash
node scripts/smoke-test.js
```

This tests auth, CRUD operations on the `brainy_todos` table, and RLS isolation.

### 7. (Optional) Enable local backups

Brainy can export the entire store — todos, knowledge, captures, archives, and binary files — to a **local git repo** on a backed-up drive. Each run commits a snapshot, so you get local version history; point a service like Carbonite at the folder for off-site/DR coverage.

**Prerequisite:** `git` must be on your PATH (the backup writes and commits a git repo). Verify with `git --version`.

1. Copy the example config and edit it:

   ```bash
   cp backup.config.example.json backup.config.json
   ```

   - `targetPath` — an **empty** folder on a backed-up drive (e.g. `D:/brainy-backup`). If it's empty and not yet a repo, Brainy runs `git init` and drops a `.brainy-backup` sentinel file. It refuses to write into a non-empty non-repo folder, or into an existing git repo that lacks the sentinel — so it can never take over an unrelated repo.
   - `minIntervalDays` — throttle; a backup runs at most this often (default `3`).

2. Run a first backup manually:

   ```bash
   node backend/cli.js backup --force
   ```

3. It also runs automatically on session start (see Hooks). `backup.config.json` is gitignored (machine-specific). Restore by browsing/checking out the target repo; binaries live under `files/`.

### 8. (Optional) Scheduled jobs and agents

On an always-on Linux host, Brainy can run scheduled jobs. A job is either a shell command (such as the backup) or a headless `claude -p` agent run (email triage, capture processing, an end-of-week proactive review). It runs on a cron schedule, or only on spare Claude subscription capacity near the end of the weekly usage cycle. Agent jobs are restricted by per-job tool allowlists. Every Brainy write they make is audited, and their reports appear on the web UI's **Activity** page and in a session-start digest. Run `node scripts/install-scheduler.js` to install a 15-minute systemd user timer, then create jobs with `node backend/cli.js job create`. See [`docs/scheduler-architecture.md`](docs/scheduler-architecture.md) for the design and setup.

## CLI Usage

**Arguments are validated.** The CLI never silently ignores something you typed. Each of
these exits **1** with an error naming the offender, before any storage call:

| Mistake | Example |
|---|---|
| Unknown or misspelled flag | `todo create --priorty P1` |
| Flag the command doesn't support | `todo delete --priority P1` |
| Single-dash flag | `todo update my-task -status active` |
| Value-taking flag with no value | `todo update my-task --status` (used to write `status: true`) |
| Boolean flag given a value | `knowledge upsert --stdin a/b.md` (used to swallow the path) |
| Unsupported `--format` value | `todo list --format jsonn` |
| Extra positional argument | `todo update my-task active`, `todo list inbox` |
| Empty content from `--file`/`--stdin` | an empty or truncated `tmp/notes.md` |
| Missing required argument | `todo create` with no `--name`, `todo archive` with no `--summary-text` |
| Nothing to do | `todo update my-task` with no field flag |

A non-zero exit therefore means **nothing was written** — fix the argument and re-run.

`--format` accepts `json` or `text` (`text` is the default human output), and is honoured
on every command including `todo create`, `capture process`, `check-integrity` and
`promote-scheduled`. All commands accept `--flag value` and `--flag=value`
interchangeably, plus `--help`/`-h`.

Positional arguments are never shorthand for flags: `todo list inbox` is an error, not
`--status inbox`.

### TODOs

```bash
# List all TODOs
node backend/cli.js todo list

# List by status (inbox, active, later, scheduled)
node backend/cli.js todo list --status active

# JSON output (for scripting)
node backend/cli.js todo list --format json

# Get full details on a TODO (notes, collateral, metadata)
node backend/cli.js todo get <name>

# Create a TODO
node backend/cli.js todo create --name "my-task" --summary "Do the thing" --status inbox --priority P2

# Create a TODO with notes in one call (--file is the encoding-safe path)
node backend/cli.js todo create --name "my-task" --summary "Do the thing" --field notes --file tmp/notes.md

# Update fields
node backend/cli.js todo update my-task --status active --priority P1

# Update notes via stdin
echo "Made progress on X" | node backend/cli.js todo update my-task --field notes --stdin

# Blank the notes deliberately (empty --file/--stdin content is an error, not a wipe)
node backend/cli.js todo update my-task --field notes --clear

# Archive a completed TODO (--summary-text is required)
node backend/cli.js todo archive my-task --summary-text "Done, learned Y"

# Finish a TODO (archives it; a recurring one gets its next occurrence)
node backend/cli.js todo complete my-task --summary-text "Done" --date 2026-11-20
node backend/cli.js todo skip oil-cutting-boards --summary-text "Still fine"

# What's due in the next 60 days, overdue first, with projected repeats
node backend/cli.js todo upcoming --days 60

# A recurring TODO: every 6 months, counted from when it's done
node backend/cli.js recurrence create --name oil-cutting-boards --summary "Oil the cutting boards" \
  --every 6 --unit month --anchor completion --first-due 2026-12-01 --area kitchen
node backend/cli.js recurrence list
node backend/cli.js recurrence stop oil-cutting-boards   # the open TODO becomes a one-off

# Delete a TODO (refused for a recurring TODO whose rule is active)
node backend/cli.js todo delete my-task
```

### TODO Collateral

Attach files (notes, images, PDFs) to any TODO. Text files are stored inline; binary files are uploaded to Supabase Storage. Filenames are cleaned the same way as knowledge attachments (`#` dropped, other unsafe characters become `_`); the stored name is printed.

```bash
# List collateral for a TODO
node backend/cli.js todo collateral list my-task

# Add a file as collateral
node backend/cli.js todo collateral add my-task /path/to/notes.md

# Get collateral content (text) or signed download URL (binary)
node backend/cli.js todo collateral get my-task notes.md

# Remove collateral (deletes storage object for binary files)
node backend/cli.js todo collateral remove my-task notes.md
```

### Knowledge Attachments

Attach files (invoices, contracts, photos, videos) to a knowledge entry. Files are uploaded to Supabase Storage under `<user>/knowledge/<entry folder>/<filename>` and show up in the browse UI. The entry must exist first; filenames must be unique within the entry's folder. Characters that break storage download links are cleaned on attach (`#` is dropped, other unsafe characters become `_`, so `Invoice #123.pdf` is stored as `Invoice 123.pdf`); the stored name is printed.

```bash
# Attach a file (--replace to overwrite one with the same name)
node backend/cli.js knowledge attachment add home/hvac/leak.md "/path/to/Invoice 123.pdf"

# List attachments (knowledge get also lists them after the content)
node backend/cli.js knowledge attachment list home/hvac/leak.md

# Get a signed download URL (1hr expiry)
node backend/cli.js knowledge attachment get home/hvac/leak.md "Invoice 123.pdf"

# Remove an attachment (deletes the stored file)
node backend/cli.js knowledge attachment remove home/hvac/leak.md "Invoice 123.pdf"
```

### Captures

```bash
# List unprocessed captures
node backend/cli.js capture list

# List all captures (including processed)
node backend/cli.js capture list --all

# JSON output (includes media[] array with filenames, content types, storage paths)
node backend/cli.js capture list --format json

# Get full details on a capture (always includes media[])
node backend/cli.js capture get <id>

# Get signed download URLs for a capture's media (1hr expiry)
node backend/cli.js capture media <capture_id>

# JSON output for media URLs
node backend/cli.js capture media <capture_id> --format json

# Mark a capture as processed
node backend/cli.js capture process <id>

# Batch-convert all unconverted PDF media to Markdown (.pdf.md)
node tools/convert-capture-pdfs.js
```

### Knowledge

```bash
# List all knowledge files
node backend/cli.js knowledge list

# Filter by path prefix
node backend/cli.js knowledge list --prefix "tools/"

# Read a knowledge file
node backend/cli.js knowledge get tools/docker/networking.md

# Create or update a knowledge file
echo "# My topic" | node backend/cli.js knowledge upsert "category/my-topic.md" --topic my-topic --summary "one-line summary" --stdin

# Same, from a UTF-8 file (preferred — no console encoding in the way)
node backend/cli.js knowledge upsert "category/my-topic.md" --summary "one-line summary" --file tmp/content.md
```

`upsert` **requires exactly one content source** — `--file <path>` or `--stdin` — and that
source must carry non-empty content. It replaces the entry's whole body, so an upsert with
no content (no source, an empty file, or `--stdin` typed with nothing piped in) would blank
an existing entry; every one of those is an error (exit 1) instead of a silent wipe.
Passing both `--file` and `--stdin` is also an error rather than a silent winner.
Metadata-only edits are not supported: re-send the full body alongside `--topic`/`--summary`.

There is no `--clear` on `knowledge upsert` — blanking a knowledge body destroys the whole
record, which is a delete rather than an edit. (`todo update --field notes --clear` exists
because a TODO survives losing its notes.)

### Scheduled jobs

```bash
# A nightly command job
node backend/cli.js job create --name nightly-backup --kind command \
  --command "node backend/cli.js backup --force" --trigger schedule --cron "0 3 * * *"

# An agent job that only runs on leftover capacity at the end of the week
node backend/cli.js job create --name weekly-research --kind agent --trigger capacity --file tmp/prompt.md

# What would run now, and why the rest are waiting
node backend/cli.js scheduler status

# List jobs / recent runs
node backend/cli.js job list
node backend/cli.js job runs weekly-research

# Run on demand (skips cron and capacity checks); --now starts a tick immediately
node backend/cli.js job run --trigger capacity --now
```

### Maintenance

```bash
# Run integrity checks (same as the post-session hook)
node backend/cli.js check-integrity

# Promote scheduled items dated today or earlier to active
node backend/cli.js promote-scheduled
```

## AI Commands

Use these slash commands when working with Claude:

- `/add-todo <description>` — Create a new TODO with proper structure
- `/triage` — Process all items in inbox
- `/work-on <task> [details]` — Make progress, complete, or start work on a task
- `/review` — Review all open tasks
- `/focus` — Get recommended next task to work on
- `/breakdown <task>` — Decompose a TODO into sub-tasks
- `/capture <info>` — Capture knowledge into the database

## Hooks

Brainy includes Claude Code hooks (in `.claude/hooks/`) that run automatically:
- **SessionStart**: Promotes scheduled TODOs that are due; exports a backup if configured (throttled by `minIntervalDays`, reports via a session message — see [Backups](#7-optional-enable-local-backups))
- **Stop**: Runs integrity checks after each session, and blocks with a re-login reminder if the refresh token has expired

The hooks are plain Node scripts, so they work on Windows, macOS and Linux. Register them for your checkout with `node scripts/setup-hooks.js` (see [`FIRST-TIME-SETUP.md`](FIRST-TIME-SETUP.md)).

## Schema

See `sql/SCHEMA.md` for the full database entity-relationship diagram and table descriptions.
