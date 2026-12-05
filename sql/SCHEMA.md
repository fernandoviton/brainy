# Brainy Database Schema

All tables are prefixed with `brainy_` for safe co-existence in a shared Supabase project.
Every table has RLS enabled — users can only access their own rows (`auth.uid() = user_id`).
The one exception is `brainy_event_kinds`, a shared vocabulary with no `user_id`: signed-in
users can read it, and only `setup.sql` writes it.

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
│  event_id     uuid FK ───────────┐
│  created_at   timestamptz│       │
│                          │       │ (brainy_todos.event_id too;
│  IDX(user_id, year_month)│       │  both on delete set null)
└──────────────────────────┘       ▼
┌──────────────────────────┐  ┌───────────────────────────────┐
│  brainy_event_kinds      │  │        brainy_events          │
│  (global, read-only)     │  │───────────────────────────────│
│──────────────────────────│  │ *id            uuid PK        │
│ *kind        text PK ◀──────│  kind          text FK NN     │
│  description text NN     │  │  occurred_on   date NN        │
└──────────────────────────┘  │  title         text NN        │
                              │  vendor, asset text (names)   │
                              │  amount, reference            │
                              │  paid_on, paid_amount,        │
                              │  payment_ref                  │
                              │  source {todo,email,capture,  │
                              │   manual,import}, source_ref  │
                              │  recurrence_id uuid FK        │
                              │  notes, knowledge_path,       │
                              │  details jsonb, storage_path  │
                              │                               │
                              │  UQ(user_id, source,          │
                              │     source_ref, kind)         │
                              └───────────────────────────────┘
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
- `brainy_complete_todo(p_name, p_completed_on date = current_date, p_summary text, p_outcome = 'done', p_event jsonb = null)` → jsonb `{name, year_month, outcome, recurrence_id, rule_stopped, event_id, next}`. The only archive path, for one-off and recurring TODOs alike. One transaction: record the event if `p_event` is given, snapshot the TODO and its collateral into `brainy_archive_entries` (linked to the event), append to `brainy_archive_summaries`, delete the TODO, and if its rule is active insert the next occurrence. Collateral and `event_id` aren't copied to the next occurrence. `current_date` is the server's (UTC on Supabase), so the CLI always passes the local date.
  - `p_event`: an object of event fields (`kind`, `title`, `occurred_on`, `notes`, `vendor`, `asset`, `knowledge_path`, `amount`, `reference`, `paid_on`, `paid_amount`, `payment_ref`, `details`, `storage_path`; any other key is refused, and a value that doesn't cast is `BRE09`). `occurred_on` defaults to `p_completed_on`; `source` is `todo` (allowed only here, through the transaction-local setting `brainy.recording_completion_event`), `source_ref` the archive row's id, and `recurrence_id` the TODO's rule. A rule violation rolls the whole completion back. With `p_outcome = 'skipped'` it raises `BRE06`.
  - Before events it had four arguments. `setup.sql` drops that signature by name before creating this one, since `create or replace` with a new argument list would add an overload and make named calls ambiguous.
  - Next due, `anchor = completion`: `p_completed_on + every_n unit`.
  - Next due, `anchor = fixed`: the first slot `first_due + k * every_n unit` after the finished occurrence's due date, the completion date and today. Finishing early doesn't recreate the same slot, and finishing late creates one TODO, not a backlog. Slots are always counted from `first_due`, so month ends don't drift.
  - Past `until`: no TODO, and the rule is stopped.
  - The new TODO is `due = next_due`, and `scheduled` with `scheduled_date = next_due - lead_days` while that date is in the future, otherwise `active`.
- `brainy_create_recurrence(p_name, p_summary, p_every_n, p_unit, p_anchor, p_first_due, p_lead_days = 7, p_until, p_priority = 'P2', p_category = 'uncategorized', p_area, p_knowledge_path, p_notes_template, p_adopt = false)` → the rule row.
- `brainy_update_recurrence(p_name, p_changes jsonb, p_recompute_open = false)` → the rule row. `p_changes` holds the fields to set (null clears a nullable one); unknown fields, `status` and `name` are refused. `p_recompute_open` re-derives the open TODO's `due`/`status`/`scheduled_date` from the last completion under the new schedule (or `first_due` if never done).
- `brainy_upcoming(p_from date, p_to date, p_recurrence_id uuid, p_category text)` → `(name, summary, due, status, priority, category, area, recurrence_id, projected, overdue)`, ordered by due. Open TODOs with `due` in range (`p_from` null = no lower bound), plus up to 100 projected occurrences per active rule after its open TODO (`projected = true`, `status` null), stopping at `p_to` and `until`. Projections are counted from the open TODO's due date (or today if it's overdue), so for `anchor = completion` they're estimates.
- Helpers: `brainy_require_user`, `brainy_recurrence_step`, `brainy_next_fixed_due`, `brainy_recurrence_next_due`, `brainy_set_occurrence_due`, `brainy_insert_occurrence`, `brainy_recompute_open`, `brainy_project_dues`.

**Next due needs no function:** `select due from brainy_todos where recurrence_id = ?` returns exactly one row for an active rule, and it's overdue when `due < current_date`.

### Events

Design and guidance: `docs/structured-storage-design.md`; when to record one: "What to record as an event" in `CLAUDE.md`.

An event is a **completed** thing worth looking up later (a contractor job, a purchase, an account change, ...). Anything still pending is a TODO. Vendors and assets stay knowledge entries: an event names them (`vendor`, `asset` are plain text, the name the knowledge entry uses), it doesn't link to them.

**`brainy_event_kinds`**: `kind` PK (CHK `^[a-z][a-z_]*$`), `description`. Global (no `user_id`), seeded by `setup.sql` (`job`, `purchase`, `maintenance`, `appointment`, `account_change`, `booking`, `research`, `communication`; no catch-all). Adding a kind is a row in that seed; re-running it updates descriptions and never deletes a kind. Signed-in users only `select` it (a `for select to authenticated` policy, and insert/update/delete/truncate revoked).

**`brainy_events`**: one row per completed thing.
- `kind` FK → `brainy_event_kinds`, `occurred_on` (NN), `title` (NN, not blank), `notes`, `vendor`, `asset`, `knowledge_path` (a detailed write-up), `recurrence_id` FK → `brainy_recurrences` (set when it came from a recurring TODO)
- `amount` numeric (at most 2 decimals and under 10 billion, checked by the trigger; plain `numeric` so 12.345 is refused rather than rounded; negative for credits and refunds), `reference` (invoice or order #)
- `paid_on`, `paid_amount`, `payment_ref`: filled in when paid; empty = not paid (chasing it is a TODO). CHK `brainy_event_paid_needs_paid_on`.
- `details` jsonb (CHK: an object), `source` {todo, email, capture, manual, import} (default manual; constraint `brainy_events_source_check`, re-created by `setup.sql`), `source_ref` (the archive row's id, a Gmail message ID, a capture id, ...), `storage_path` (e.g. the invoice PDF in `brainy_files`, under `<user_id>/`; the CLI can't set it yet)
- Partial unique index `(user_id, source, source_ref, kind)` where `source_ref` is not null: nothing is recorded twice from the same source, while one email can still carry, say, a job and a purchase.
- No index on `vendor`/`asset`: lookups are case-insensitive substring matches over a few hundred rows, which a btree can't serve. `pg_trgm` if it's ever needed.

**On `brainy_todos`**: `event_id` FK → `brainy_events` (on delete set null): the completed event a TODO follows up on (the pay-the-invoice TODO → the job). **On `brainy_archive_entries`**: `event_id` (on delete set null): the event recorded when it was completed. The archive's `todo_snapshot` is unchanged.

**Rules** (`brainy_events_before_write`, before insert or update; each error has a hint):
- Trims `title`, `vendor`, `asset`, `reference`, `knowledge_path`, `storage_path`; blank becomes null.
- `BRE08`: no title. `BRE09`: no date (or, in `p_event`, a value that doesn't cast).
- `BRE01`: unknown kind (the hint lists the kinds).
- `BRE02`: `job` and `purchase` need a `vendor`. `BRE03`: `purchase` needs an `amount`.
- `BRE04`: `occurred_on` (on insert) and `paid_on` can't be in the future. "Future" is after the latest calendar date anywhere on Earth (`brainy_latest_today()`: UTC + 14 h), so a real "today" is never refused, whatever the server's or client's timezone. The CLI checks the exact local date itself.
- `BRE05`: once recorded, only `paid_on`, `paid_amount`, `payment_ref` and `storage_path` change. A wrong event is deleted and recorded again. (The CLI edits only the payment; `storage_path` is for a future attach command.)
- `BRE07`: `recurrence_id` must be one of the user's own rules; and (`brainy_guard_event_link`, on `brainy_todos` and `brainy_archive_entries`) `event_id` must be one of the user's own events.
- `BRE10`: `amount` / `paid_amount` with more than 2 decimals, or 10 billion or more.
- `paid_on` may be before `occurred_on` (deposits, prepayments); `BRE11` is unused.
- `BRE12`: `storage_path` not under `<user_id>/`.
- `BRE13`: source `todo` outside `brainy_complete_todo`.

**Completed follow-ups:** completing a follow-up TODO keeps its `event_id` only in the archive's `todo_snapshot`; `event get` finds those with `todo_snapshot->>'event_id'` (deleting the event doesn't clear that JSON).

**Recording one while completing a TODO**: `brainy_complete_todo(..., p_event jsonb)` (below). `BRE06`: a skipped occurrence records no event.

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
| `auth.users`            | `brainy_events`                  | `user_id`      | —         |
| `brainy_event_kinds`    | `brainy_events`                  | `kind`         | — (kinds are never deleted) |
| `brainy_recurrences`    | `brainy_events`                  | `recurrence_id` (nullable) | — |
| `brainy_events`         | `brainy_todos`                   | `event_id` (nullable) | SET NULL |
| `brainy_events`         | `brainy_archive_entries`         | `event_id` (nullable) | SET NULL |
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
| `brainy_archive_entries` | `idx_brainy_archive_entries_event` | `(event_id)` WHERE event_id IS NOT NULL |
| `brainy_todos`   | `idx_brainy_todos_event`             | `(event_id)` WHERE event_id IS NOT NULL |
| `brainy_events`  | `idx_brainy_events_source`           | UNIQUE `(user_id, source, source_ref, kind)` WHERE source_ref IS NOT NULL |
| `brainy_events`  | `idx_brainy_events_user_occurred`    | `(user_id, occurred_on desc)` |
| `brainy_events`  | `idx_brainy_events_user_kind`        | `(user_id, kind, occurred_on desc)` |

## Privileges

Besides RLS: `anon` holds nothing on any table or function, and signed-in users hold no TRUNCATE (it skips RLS and cascades); both are enforced by `test/schema-hardening.test.js`.

## Triggers

All tables with `updated_at` use the `brainy_update_updated_at()` function to auto-set the timestamp on update.

Recurring TODOs add `brainy_recurrences_before_write`, `brainy_recurrences_after_insert`, `brainy_recurrences_after_update`, `brainy_recurrences_no_delete` and `brainy_todos_guard_recurrence` (see **Recurring TODOs** above).

Events add `brainy_events_before_write` and `brainy_guard_event_link` (as `brainy_todos_guard_event_link` and `brainy_archive_entries_guard_event_link`); see **Events** above. `brainy_events_before_write` sorts before `brainy_events_updated_at`, and Postgres fires same-event triggers in name order.

Behaviour tests: `test/sql-recurrences.test.js` and `test/sql-events.test.js` run `setup.sql` in an in-memory Postgres (PGlite, `test/helpers/pg.js`) with a Supabase-like `auth` schema and API roles.

## Storage

- **Bucket:** `brainy_files` (private)
- **RLS:** users can only read/write objects under their own `{uid}/` folder prefix.
