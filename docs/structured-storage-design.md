# Structured storage design

**Status (2026-12-04):** steps 1 (`knowledge search`), 2 (events and kinds) and 3 (a read-only web view) are built. Step 4 (migration, with Fernando) is next. Bills and accounts are a separate design (TODO `design-bills`).

## Goal
Move record-like data that **grows over time** out of markdown into structured tables. Markdown knowledge entries stay for everything else: prose, research, decisions, how-tos, the detailed findings behind any event, and **the things and people we deal with** (equipment, vendors). Agreed with Fernando on 2026-12-03, after an independent review. Revised the same day.

**Principles**
- **Only data that grows over time gets a table.** Events pile up every month, so they get one. Equipment (assets) and vendors are a bounded set that changes rarely, so they stay as **knowledge entries** (e.g. `home/hvac/condensate-pumps.md` for the Liberty LCU-20S pump and its warranty; `contractors/bright-plumbing.md` for the plumber).
- **Events name things; they don't hold database links to them.** An event's `vendor` and `asset` are plain **names** (text). Looking one up means a text search in knowledge (`knowledge search "Bright Plumbing"`). This isn't checked by the database, and that's accepted: the set is small, and a near-miss name still finds the right entry.
- **TODOs are open work. Events are completed things.** `brainy_events` holds only things that actually happened. Anything still pending (an invoice to chase, a payment to make) is a **TODO**, never a pending event.
- **Not everything that happens is recorded.** An event is worth recording only if it's useful later: what was done to the house and by whom, what was bought, what changed on an account, who was seen. Routine to-dos with nothing to look back on (e.g. "text Natalie about X") complete into the archive with **no** event. When in doubt, don't record.
- **An event's `kind` says what happened, not where it came from.** A contractor job is a `job` whether or not a TODO tracked it. Kind is decided **when the thing is completed** (TODOs and recurrences carry no kind). There's no catch-all kind: if nothing fits, no event is recorded.
- **An event records what's relevant to the event, not a copy of the TODO.** When a TODO's completion is worth recording, the event gets its own view of it: a title saying what happened, the date it happened, the cost and vendor where relevant. The archive keeps its TODO snapshot unchanged. Some values (the date, for instance) end up in both places, and that's accepted.
- Follow the recurrence pattern: invariants in the database (triggers, plpgsql functions, SQLSTATE errors with hints), PGlite tests, a thin CLI, and `audit()` on every write.

## Guidance for agents
This is the **"What to record as an event"** section of `CLAUDE.md`, which `/add-todo`'s completion flow, `/process-captures` and `/process-emails` point to:
- Record when it's one of the kinds below **and** someone would plausibly look it up later (when did we last…, who did…, what did it cost…).
- Don't record routine communication, reminders or anything already captured better as a knowledge entry.
- Use the **same name** the knowledge entry uses for the vendor or asset (search knowledge first), so later text lookups find it. If there's no entry yet and the vendor or asset matters, create one.
- **The name must be the entry's title (H1) or file name, or a run of whole words in it** (a plural "s" is ignored), or the entry's History section won't show the event: "Demo Plumbing" for "# The Demo Plumbing Co LLC". For an asset use the slot's name ("condensate pump"), which survives replacements; the model number goes in the title or notes.
- Put detailed findings in knowledge (and link the write-up in `knowledge_path`), not in `notes`.
- Never record something that hasn't happened yet. That's a TODO.

## Event kinds (starting vocabulary)
Lookup table `brainy_event_kinds` (seeded by `setup.sql`), so adding a kind is a row, not a migration. No `other`.

| Kind | What happened | Examples |
|---|---|---|
| `job` | a vendor or contractor did work | backflow test, condensate pump replaced, Wolf oven repaired |
| `purchase` | bought something notable | new pump, appliance, home gym equipment, a notable gift |
| `maintenance` | upkeep done yourself | oiled the cutting boards, changed the HVAC filters |
| `appointment` | attended something scheduled | dentist second opinion, PT session, Schwab branch visit |
| `account_change` | changed a service, account or plan | Ziply price renegotiated, credit bureaus frozen, Fidelity youth account converted |
| `booking` | reserved travel or lodging | Italy flights booked, a Florence hotel booked |
| `research` | figured something out (findings live in knowledge) | wisdom-teeth research, this storage design |
| `communication` | a contact worth remembering | proposed a spring visit to the cousin |

Payments aren't a kind. A payment fills in the payment fields on the job or purchase it pays for (see below).

## Scenarios
| Scenario | Event | Archive row (only when a TODO was completed) |
|---|---|---|
| A contractor job was completed (backflow test; Bright Plumbing pump, invoice #308) | `job`: date, title, vendor, asset, amount, invoice #; payment fields when paid | as today + `event_id`, if a TODO tracked it |
| Upkeep done yourself (oiled the boards, changed filters) | `maintenance`: date, title, asset if any | as today + `event_id` |
| Something notable bought | `purchase`: date, title, vendor, asset, amount, order # | as today + `event_id`, if tracked |
| Equipment replaced (CP-22 pump → Liberty LCU-20S) | a `job` (and/or `purchase`) whose `asset` is the slot's name ("condensate pump"), with the new model in the title or notes; the equipment's knowledge entry is updated (new model and warranty; old one noted as retired) | as today + `event_id`, if tracked |
| A service changed (Ziply renegotiated) | `account_change`: date, title, vendor, notes (new terms) | as today + `event_id` |
| A routine to-do completed (text Natalie) | **none**: not worth recording | as today |
| An invoice arrives and still needs paying | **TODO** ("pay Bright Plumbing invoice #308"), linked to the job event via `todos.event_id` | (when done) as today |
| The invoice is paid | the job event's `paid_on`, `paid_amount`, `payment_ref` are filled in | the pay TODO is archived as today |

**Not events (kept in knowledge):**
- **Equipment / assets** (the Liberty LCU-20S pump with its warranty to ~2029-11, the Wolf oven, the backflow device): knowledge entries, as today. An asset's history is the events that name it.
- **Vendors** (Bright Plumbing, Backflows Northwest, Ballard): `contractors/*.md`, as today. Their job history moves into events that name them.
- **Decisions and prose** (claim 5500055 dropped): knowledge entries, found with `knowledge search`.

## Deferred: bills and accounts → TODO `design-bills`
Autopay emails only give a partial view, since not every biller emails. Fernando plans to collect all bills from credit-card payments, so **bills, billing accounts and their anomaly checks get their own design**: **TODO `design-bills`** (https://fernandoviton.github.io/brainy/browse/todos/#todo=design-bills).
- Until then, the PSE bill history stays in `finance/bills/pse-energy.md` and email triage keeps updating it.
- Out of this design: an accounts table, the `bill` kind, bill/payment matching functions, the bill-history view, the PSE migration, and promotion/review dates for services.

## Tables

**`brainy_event_kinds`**: `kind` (PK), `description`. Seeded with the vocabulary above.

**`brainy_events`** (one row per completed thing worth recording):

| Column | Notes |
|---|---|
| `id`, `user_id` | |
| `kind` | FK to `brainy_event_kinds` |
| `occurred_on` | required; when it happened |
| `title` | required; what happened, written for the history ("Replaced crawlspace condensate pump") |
| `notes` | short context; long findings go in knowledge |
| `vendor` | text, the vendor's **name** as used in its knowledge entry (required for `job` and `purchase`). Not a database link |
| `asset` | text, the equipment's **name** as used in its knowledge entry, optional. Not a database link |
| `knowledge_path` | optional link to a detailed write-up of this event |
| `recurrence_id` | set when it came from a recurring TODO |
| `amount` | cost; negative for credits and refunds |
| `reference` | invoice or order # |
| `paid_on`, `paid_amount`, `payment_ref` | filled in when paid (the only fields edited after the fact); empty = not paid yet, and chasing that is a TODO |
| `details` | JSON for data specific to a kind |
| `source`, `source_ref` | todo / email / capture / manual / import, plus the Gmail **message** ID, capture id or archive entry; unique per user and kind, so nothing is recorded twice |
| `storage_path` | invoice PDF, optional |

Database rules:
- **Job:** `vendor` required.
- **Purchase:** `vendor` and `amount` required.
- **`occurred_on` can't be in the future** (completed things only).
- `vendor` and `asset` are **not** validated against knowledge (accepted trade-off).

**Changes to existing tables**
- **`brainy_archive_entries`:** unchanged except a new `event_id` (set when the completion was worth an event).
- **`brainy_todos`:** add `event_id` (the completed event this TODO follows up on, e.g. the pay-the-invoice TODO → the job).
- **`brainy_recurrences`:** no change.
- **`brainy_complete_todo`:** unchanged by default. An optional `p_event` (a JSON object of event fields: kind, title, vendor, asset, amount, …) lets the completer also record an event in the same transaction, and link it from the archive row. With no event, none is written.

**Backfill:** one agent pass over existing archive rows proposes events **only for the ones worth recording**, with kinds, vendors and assets. Fernando reviews the list before it's written. The rest stay archive-only.

**Lookups** (plain queries on `brainy_events`; no database views needed, since vendor and asset are text on the event and there's nothing to join)
- **History:** all events, newest first, filterable by kind and date (`event list`).
- **A vendor's or asset's history:** events whose `vendor` / `asset` matches the name (case-insensitive): `event list --vendor "Bright Plumbing"`, and a "History" section on the knowledge page.
- Add a database view later only if a query gets complex enough to share between the CLI and the web UI.
- **Archive readers stay untouched:** the board's Archived view, recurrence history, `brainy_recompute_open`, backup and the link index. Backup/`exportAll` add the new tables.

## Order
1. **`knowledge search <text>`** (no schema): case-insensitive `ilike` over path, summary and content, with every query word required, in any order. Email triage and capture processing search before opening anything; it's also how event vendor/asset names are looked up.
2. **Events + kinds.**
   - `brainy_event_kinds` (seeded) and `brainy_events` with their rules.
   - `event_id` on the archive and on TODOs; extend `brainy_complete_todo` with optional event parameters.
   - CLI: `event record` and `todo complete … --event-kind … [--vendor …] [--asset …] [--amount …]`.
   - **The history lookups ship here** as `event list` (newest first, `--kind`, `--since`, `--vendor <name>`, `--asset <name>`, `--format json`), so history is usable from the CLI right away. Step 3's web view uses the same queries.
   - Export/backup, `SCHEMA.md`, PGlite tests.
   - Add the "What to record as an event" guidance to CLAUDE.md and the skills.
3. **A read-only web view** of the step-2 lookups: a history page (newest first, filter by kind), plus a "History" section on vendor and equipment knowledge pages. Data Fernando can't see gets distrusted.
4. **Migration, done together with Fernando** (not autonomously), once the web view exists so the results can be checked there:
   - the job histories in `contractors/*.md` → job events naming the contractor (reviewed JSON import, `source = import`); replace each history table with a pointer line and keep the rest of the entry's prose;
   - backfill events from the archive (an agent proposes only the ones worth recording; reviewed one by one).

Not in this plan: bills (TODO `design-bills`, which Fernando will start) and full-text search (TODO `knowledge-full-text-search`, when its signals show up).

## Risks
- Data that can't be seen gets distrusted, so a web view is needed early.
- Over-recording: agents logging everything. The guidance and "when in doubt, don't record" are the guard; review agent-created events in the job reports.
- Name drift ("Bright Plumbing" vs "The Bright Plumbing Co LLC"): accepted. The guidance says to reuse the knowledge entry's name, and a case-insensitive text match still finds most variants. The knowledge page's History section is stricter (whole words of the entry's H1 or file name), so an asset recorded by its model number doesn't show on the entry for its slot (`home/demo-sump-pumps.md`); the naming rule above is the guard, checked during the step-4 migration.
- A period where contractor history lives in both markdown and events: keep it short by doing the migration in one sitting with Fernando, per vendor, replacing each markdown table with a pointer as it's verified in the web view.

## Where it lives
- This design: `docs/structured-storage-design.md`.
- Schema: `sql/setup.sql` (re-runnable), documented in `sql/SCHEMA.md` (**Events**). Each phase needs Fernando to run `setup.sql` in the Supabase SQL Editor after it's pushed.
- Tests: `test/sql-events.test.js` (the database rules, PGlite), `test/storage-events.test.js` and `test/storage-query-scoping.test.js` (storage), `test/cli-events.test.js` (CLI), `test/backup.test.js`.
- Code: `backend/storage-supabase.js` (events section), `backend/cli.js` (`event` resource, `todo complete` event flags), `backend/backup.js` (`events/`).

### As built (step 2)
- `brainy_event_kinds` is **global** (no `user_id`): signed-in users read it; only `setup.sql` writes it.
- The rules live in one trigger with a SQLSTATE and hint each: `BRE01` unknown kind, `BRE02` job/purchase without a vendor, `BRE03` purchase without an amount, `BRE04` a future date (checked against the latest date on Earth, UTC+14, so a real "today" is never refused; the CLI checks the exact local date), `BRE05` an edit to anything but `paid_on`/`paid_amount`/`payment_ref`/`storage_path`, `BRE06` an event on a skipped occurrence, `BRE07` a link to someone else's event or rule, `BRE08` no title, `BRE09` no date or a bad value in `p_event`, `BRE10` an amount with more than 2 decimals or of 10 billion or more, `BRE12` a `storage_path` outside the user's folder, `BRE13` source `todo` outside a completion.
- `source` + `source_ref` is unique **per kind** (`(user_id, source, source_ref, kind)`), so one invoice email can carry a job and a purchase.
- `brainy_complete_todo` gained `p_event jsonb` (source `todo`, `source_ref` = the archive row's id, `recurrence_id` from the TODO).
- CLI: `event record|list|get|pay|delete|kinds`, `todo complete --event-kind … --event-title …` (or `--event-file`), `todo create/update --event-id`. `event pay` defaults to today and the event's amount. `todo complete`/`skip`/`archive` now default to the local date rather than the database's UTC date.
- Completed follow-up TODOs keep their `event_id` in the archive snapshot; `event get` lists them.
- Not built yet: attaching or uploading an event's file. The database lets `storage_path` change later for that command; the CLI doesn't set it at all for now, since a bad path couldn't be fixed and would break backups.

### As built (step 3)
- **History page** `frontend/browse/history/` (nav: History): every event newest first, read-only, loaded once (capped at 5000, with an "Incomplete list" warning) and filtered client-side by kind, vendor, asset, search text and since date, all kept in the hash (`#kind=job&vendor=…`). Vendor and asset filters match part of the name, like `event list --vendor`. A row expands in place (`#event=<id>`) to every field, notes, `details` JSON, the knowledge write-up, the attached file, and lazily the TODO it completed and its follow-up TODOs, open (`event_id`) and done (`todo_snapshot->>event_id`, like `event get`). Only a `job` with an amount and no `paid_on` shows as Unpaid. A linked event the filters hide is pinned above the list. Mock mode on localhost uses `browse/history/fixture.js`.
- **Knowledge page History section:** an expanded entry lists the events whose `vendor` or `asset` matches it, each linking to `#event=<id>`. The match runs the other way from the CLI's: the event's name (normalised: lowercase, punctuation to spaces, at least 3 characters, a plural "s" ignored on both sides) must be a run of whole words inside the entry's first H1 (outside code fences) or its file name. Real H1s decorate the name ("# The Demo Plumbing Co LLC", "# Demo sump pump (basement)"), so "the entry's name contains the event's" is the direction that works. If events can't be read, the section doesn't appear.
- No SQL, storage or CLI changes: both read `brainy_events`, `brainy_event_kinds`, `brainy_archive_entries` and `brainy_todos` directly under RLS. Logic in `frontend/browse/history/core.js`; tests in `test/frontend/browse/history-core.test.js`, `history-page.test.js` and `knowledge.test.js`.

## Gaps knowingly left open
Bills and accounts (`design-bills`), full-text search (`knowledge-full-text-search`), inventory counts, people and places tables, monitoring-style schedules, usage-based or conditional recurrences, notifications.
