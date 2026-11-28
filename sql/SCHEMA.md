# Brainy Database Schema

All tables are prefixed with `brainy_` for safe co-existence in a shared Supabase project.
Every table has RLS enabled — users can only access their own rows (`auth.uid() = user_id`).

## Entity Relationship Diagram

```
 ┌─────────────────────────┐
 │       auth.users         │  (Supabase built-in)
 │─────────────────────────│
 │  id  uuid  PK           │
 └────────┬────┬───────────┘
          │    │
          │    │  user_id FK (on all tables)
          │    │
  ┌───────┘    └──────────────────┐
  │                               │
  ▼                               ▼
┌──────────────────────────┐  ┌───────────────────────┐
│      brainy_todos        │  │    brainy_knowledge   │
│──────────────────────────│  │───────────────────────│
│ *id         uuid PK      │  │ *id        uuid PK    │
│  user_id    uuid FK NN   │  │  user_id   uuid FK NN │
│  name       text NN      │  │  path      text NN    │
│  summary    text         │  │  topic     text       │
│  status     text NN      │  │  summary   text       │
│    {inbox,active,        │  │  content   text       │
│     later,scheduled}     │  │  created_at tstz      │
│  priority   text         │  │  updated_at tstz      │
│    {P0,P1,P2,P3}         │  │                       │
│  category   text         │  │  UQ(user_id, path)    │
│  created_date date       │  └───────────┬───────────┘
│  due          date       │              │
│  scheduled_date date     │              │
│  blocked_by text[]       │              │ knowledge_id FK
│  notes      text         │              │ (cascade delete)
│  created_at timestamptz  │  ┌────────────────────────────────┐
│  updated_at timestamptz  │  │  brainy_knowledge_attachments  │
│                          │  │────────────────────────────────│
│  UQ(user_id, name)       │  │ *id            uuid PK         │
└────────────┬─────────────┘  │  user_id       uuid FK NN      │
             │                │  knowledge_id  uuid FK NN      │
             │ todo_id FK     │  path          text NN         │
             │ (cascade del)  │  filename      text NN         │
             ▼                │  storage_path  text NN ──────┐ │
┌──────────────────────────┐  │  created_at    timestamptz   │ │
│  brainy_todo_collateral  │  │                              │ │
│──────────────────────────│  │  IDX(knowledge_id)           │ │
│ *id           uuid PK    │  └──────────────────────────────│─┘                                 │
│  user_id      uuid FK NN │                                 │
│  todo_id      uuid FK NN │         ┌──────────────────┐    │
│  filename     text NN    │         │   brainy_files    │    │
│  content_type text       │         │   (storage bucket)│    │
│  text_content text       │         │──────────────────│    │
│  storage_path text ───────────────▶│  Private bucket   │◀───┘
│  created_at   timestamptz│         │  RLS: uid folder  │
│  updated_at   timestamptz│         └──────────────────┘
│                          │
│  UQ(todo_id, filename)   │
│  CHK: text OR storage    │
└──────────────────────────┘


┌──────────────────────────┐  ┌───────────────────────────────┐
│    brainy_captures       │  │    brainy_capture_media        │
│──────────────────────────│  │───────────────────────────────│
│ *id         uuid PK      │  │ *id           uuid PK          │
│  user_id    uuid FK NN   │  │  user_id      uuid FK NN       │
│  text       text         │  │  capture_id   uuid FK NN       │
│  processed_at tstz       │  │  filename     text NN          │
│  created_at  tstz        │  │  content_type text             │
│                          │  │  storage_path text NN ──────┐  │
│  IDX(user_id,            │  │  created_at   tstz          │  │
│      processed_at)       │  │                             │  │
└────────────┬─────────────┘  │  IDX(capture_id)            │  │
             │ capture_id FK  └─────────────────────────────│──┘
             │ (cascade del)                                │
             └────────────────────────────────────────┐     │
                                                      ▼     │
                                                brainy_files │
                                                  (bucket)◀──┘


┌──────────────────────────┐  ┌───────────────────────────────┐
│  brainy_archive_entries  │  │  brainy_archive_summaries     │
│──────────────────────────│  │───────────────────────────────│
│ *id           uuid PK    │  │ *id          uuid PK          │
│  user_id      uuid FK NN │  │  user_id     uuid FK NN       │
│  todo_name    text NN    │  │  year_month  text NN          │
│  completion_date date    │  │  content     text             │
│  year_month   text NN    │  │  created_at  timestamptz      │
│  summary_text text       │  │  updated_at  timestamptz      │
│  todo_snapshot    jsonb  │  │                               │
│  collateral_snapshot jsonb│  └───────────────────────────────┘
│  created_at   timestamptz│
│                          │
│  IDX(user_id, year_month)│
└──────────────────────────┘
```

### Recurring TODOs

**`brainy_recurrences`**: one row per rule. `UQ(user_id, name)`. Rules are never deleted (a `before delete` trigger raises).
- Template, copied onto each occurrence: `name` (also the TODO's name), `summary`, `priority` {P0..P3}, `category`, `area` (room or zone), `knowledge_path`, `notes_template` (the new TODO's notes)
- Schedule: `every_n` (> 0), `unit` {day, week, month, year}, `anchor` {completion, fixed}, `lead_days` (>= 0, default 7), `first_due`, `until` (CHK: `until >= first_due`)
- `status` {active, stopped}, `stopped_at` (CHK: set if and only if stopped). There is no pause state, and a stopped rule stays stopped.

**On `brainy_todos`**: `recurrence_id` FK → `brainy_recurrences`, plus `area` and `knowledge_path` (copied from the rule). A partial unique index on `recurrence_id` means at most one open TODO per rule (only open TODOs live in `brainy_todos`).

**On `brainy_archive_entries`**: `recurrence_id` FK → `brainy_recurrences` and `outcome` {done, skipped} (default done): a rule's history.

**The invariant: every active rule has exactly one open TODO.** It holds in the database, whatever the client:
- Inserting a rule creates its first TODO (after-insert trigger). Inside `brainy_create_recurrence(p_adopt => true)` it attaches the existing, unattached TODO of the same name instead.
- `brainy_todos_guard_recurrence` (before insert / delete / update of `recurrence_id`): a TODO whose rule is active can't be deleted (SQLSTATE `BRR01`, with a hint to use `todo complete`/`todo skip` or `recurrence stop`), detached or re-pointed. A TODO can only be attached to an active rule of its own user. `brainy_complete_todo` gets past the delete guard by naming the TODO in the transaction-local setting `brainy.completing_todo`.
- Stopping a rule clears `recurrence_id` on its open TODO, which becomes a one-off.
- Template edits (`summary`, `priority`, `category`, `area`, `knowledge_path`) are copied onto the open TODO at once, only the fields that changed. Schedule edits apply from the next completion.

**Functions** (all `security invoker`, so RLS applies; executable by `authenticated` only):
- `brainy_complete_todo(p_name, p_completed_on date = current_date, p_summary text, p_outcome = 'done')` → jsonb `{name, year_month, outcome, recurrence_id, rule_stopped, next}`. The only archive path, for one-off and recurring TODOs alike. One transaction: snapshot the TODO and its collateral into `brainy_archive_entries`, append to `brainy_archive_summaries`, delete the TODO, and if its rule is active insert the next occurrence. Collateral isn't copied to the next occurrence.
  - Next due, `anchor = completion`: `p_completed_on + every_n unit`.
  - Next due, `anchor = fixed`: the first slot `first_due + k * every_n unit` after the finished occurrence's due date, the completion date and today. Finishing early doesn't recreate the same slot, and finishing late creates one TODO, not a backlog. Slots are always counted from `first_due`, so month ends don't drift.
  - Past `until`: no TODO, and the rule is stopped.
  - The new TODO is `due = next_due`, and `scheduled` with `scheduled_date = next_due - lead_days` while that date is in the future, otherwise `active`.
- `brainy_create_recurrence(p_name, p_summary, p_every_n, p_unit, p_anchor, p_first_due, p_lead_days = 7, p_until, p_priority = 'P2', p_category = 'uncategorized', p_area, p_knowledge_path, p_notes_template, p_adopt = false)` → the rule row.
- `brainy_update_recurrence(p_name, p_changes jsonb, p_recompute_open = false)` → the rule row. `p_changes` holds the fields to set (null clears a nullable one); unknown fields, `status` and `name` are refused. `p_recompute_open` re-derives the open TODO's `due`/`status`/`scheduled_date` from the last completion under the new schedule (or `first_due` if never done).
- `brainy_upcoming(p_from date, p_to date, p_recurrence_id uuid, p_category text)` → `(name, summary, due, status, priority, category, area, recurrence_id, projected, overdue)`, ordered by due. Open TODOs with `due` in range (`p_from` null = no lower bound), plus up to 100 projected occurrences per active rule after its open TODO (`projected = true`, `status` null), stopping at `p_to` and `until`. Projections are counted from the open TODO's due date (or today if it's overdue), so for `anchor = completion` they're estimates.
- Helpers: `brainy_require_user`, `brainy_recurrence_step`, `brainy_next_fixed_due`, `brainy_recurrence_next_due`, `brainy_set_occurrence_due`, `brainy_insert_occurrence`, `brainy_recompute_open`, `brainy_project_dues`.

**Next due needs no function:** `select due from brainy_todos where recurrence_id = ?` returns exactly one row for an active rule, and it's overdue when `due < current_date`.

### Scheduler tables

Design: `docs/scheduler-architecture.md`.

**`brainy_scheduled_jobs`**: one row per job. `UQ(user_id, name)`.
- Definition: `id` PK, `user_id`, `name`, `description`, `enabled`, `kind` {command, agent}, `command` / `prompt` (CHK: the one matching `kind` is required), `workdir`, `model`, `permission_mode`, `timeout_minutes`, `priority` {P0..P3}, `starvation_hours`
- Trigger: `trigger` {schedule, capacity}, `cron` (CHK: required for schedule), and the capacity gates `window_hours`, `max_weekly_pct`, `max_session_pct`, `runs_per_cycle`
- Agent controls: `precheck` (exit 10 = skip), `allowed_tools`, `disallowed_tools` (text[])
- Bookkeeping (written by the tick): `run_requested_at`, `last_run_at`, `last_finished_at`, `last_status`, `last_success_at`, `next_run_at`

**`brainy_job_runs`**: one row per run. `job_id` FK → `brainy_scheduled_jobs` (cascade).
- `job_name`, `reason` {schedule, capacity, requested}, `status` {running, succeeded, failed, timed_out, abandoned}
- `started_at`, `finished_at`, `exit_code`, `output_tail` (last 4,000 chars), `host`, `pid`, `usage_before` / `usage_after` (jsonb)
- Agent runs: `report` (the final message, in full), `transcript_path` (stream-json in `brainy_files`), `permission_denials` (jsonb)

**`brainy_run_events`**: the audit trail. `run_id` FK → `brainy_job_runs` (cascade).
- `job_name`, `action` (e.g. `create`, `update`, `label ai-done`), `target_type` (`todo`, `knowledge`, `capture`, `email`), `target`, `detail`
- Written by the CLI for every write made while `BRAINY_RUN_ID` is set, and by `job log-event` for actions the CLI can't see

**`brainy_scheduler_state`**: one row per user (`user_id` PK), overwritten every tick.
- `last_tick_at`, `host`, `usage` (jsonb, the latest plan usage reading), `usage_error`, `waiting` (jsonb: why each job is waiting), `starved` (jsonb)

## Relationships Summary

| Parent                  | Child                            | FK Column      | On Delete |
|-------------------------|----------------------------------|----------------|-----------|
| `auth.users`            | `brainy_todos`                   | `user_id`      | —         |
| `auth.users`            | `brainy_todo_collateral`         | `user_id`      | —         |
| `auth.users`            | `brainy_knowledge`               | `user_id`      | —         |
| `auth.users`            | `brainy_knowledge_attachments`   | `user_id`      | —         |
| `auth.users`            | `brainy_archive_entries`         | `user_id`      | —         |
| `auth.users`            | `brainy_archive_summaries`       | `user_id`      | —         |
| `brainy_todos`          | `brainy_todo_collateral`         | `todo_id`      | CASCADE   |
| `auth.users`            | `brainy_recurrences`             | `user_id`      | —         |
| `brainy_recurrences`    | `brainy_todos`                   | `recurrence_id` (nullable, UQ) | — (rules are never deleted) |
| `brainy_recurrences`    | `brainy_archive_entries`         | `recurrence_id` (nullable) | — |
| `brainy_knowledge`      | `brainy_knowledge_attachments`   | `knowledge_id` | CASCADE   |
| `auth.users`            | `brainy_captures`                | `user_id`      | —         |
| `auth.users`            | `brainy_capture_media`           | `user_id`      | —         |
| `brainy_captures`       | `brainy_capture_media`           | `capture_id`   | CASCADE   |
| `auth.users`            | `brainy_scheduled_jobs`          | `user_id`      | —         |
| `auth.users`            | `brainy_job_runs`                | `user_id`      | —         |
| `auth.users`            | `brainy_scheduler_state`         | `user_id` (PK) | —         |
| `brainy_scheduled_jobs` | `brainy_job_runs`                | `job_id`       | CASCADE   |
| `brainy_job_runs`       | `brainy_run_events`              | `run_id`       | CASCADE   |

*Note: `brainy_goals` was intentionally removed — goals are not tracked in the database.*

## Indexes

| Table            | Index                                | Columns / Filter                           |
|------------------|--------------------------------------|--------------------------------------------|
| `brainy_todos`   | `idx_brainy_todos_user_status`       | `(user_id, status)`                        |
| `brainy_todos`   | `idx_brainy_todos_user_name`         | `(user_id, name)`                          |
| `brainy_todos`   | `idx_brainy_todos_scheduled`         | `(scheduled_date)` WHERE status='scheduled'|
| `brainy_todos`   | `idx_brainy_todos_one_open_per_rule` | UNIQUE `(recurrence_id)` WHERE recurrence_id IS NOT NULL |
| `brainy_archive_entries` | `idx_brainy_archive_entries_recurrence` | `(recurrence_id, completion_date desc)` WHERE recurrence_id IS NOT NULL |
| `brainy_knowledge` | `idx_brainy_knowledge_user_path`   | `(user_id, path text_pattern_ops)`         |
| `brainy_knowledge_attachments` | `idx_brainy_knowledge_attachments_knowledge` | `(knowledge_id)` |
| `brainy_captures` | `idx_brainy_captures_user_processed` | `(user_id, processed_at)` |
| `brainy_capture_media` | `idx_brainy_capture_media_capture` | `(capture_id)` |
| `brainy_job_runs` | `idx_brainy_job_runs_job_started` | `(job_id, started_at desc)` |
| `brainy_job_runs` | `idx_brainy_job_runs_user_started` | `(user_id, started_at desc)` |
| `brainy_job_runs` | `idx_brainy_job_runs_running` | `(user_id)` WHERE status='running' |
| `brainy_archive_entries` | `idx_brainy_archive_entries_user_month` | `(user_id, year_month)` |

## Triggers

All tables with `updated_at` use the `brainy_update_updated_at()` function to auto-set the timestamp on update.

Recurring TODOs add `brainy_recurrences_before_write`, `brainy_recurrences_after_insert`, `brainy_recurrences_after_update`, `brainy_recurrences_no_delete` and `brainy_todos_guard_recurrence` (see **Recurring TODOs** above).

Behaviour tests: `test/sql-recurrences.test.js` runs `setup.sql` in an in-memory Postgres (PGlite, `test/helpers/pg.js`) with a Supabase-like `auth` schema and API roles.

## Storage

- **Bucket:** `brainy_files` (private)
- **RLS:** users can only read/write objects under their own `{uid}/` folder prefix.
