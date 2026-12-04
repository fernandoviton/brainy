# /add-todo

Add a new TODO from freeform text.

## Usage
`/add-todo <freeform text describing the TODO>`

## Instructions

1. Parse the freeform input to extract:
   - A `kebab-case` name (short, descriptive)
   - A one-line summary
   - Category (infer from context, default `uncategorized`)
   - Due date (if mentioned)

2. Ask the user clarifying questions using `AskUserQuestion`:
   - **Priority**: P0 (urgent), P1 (high), P2 (medium), P3 (low)
   - **Destination**: inbox, active, later, or scheduled?
   - If **scheduled**: ask for a date (YYYY-MM-DD) — when should this appear?
   - Only ask about due date or blocked_by if not already clear from the input.
   - Present sensible defaults based on what you inferred (put the best guess first).

3. Create the TODO via CLI:
   ```bash
   node backend/cli.js todo create --name "<name>" --summary "<summary>" --status <status> --priority <priority> --category <category>
   ```
   Add `--due <date>` if a due date was specified.
   Add `--scheduled-date <date>` if status is scheduled.
   Add `--event-id <id>` if it follows up on something that already happened and was recorded as an event (e.g. "pay Bright Plumbing invoice #308" → the job event; find it with `event list --vendor "Bright Plumbing"`). Something that hasn't happened yet is never an event: it's this TODO.

4. If the TODO needs notes or additional context from the input, update it:
   ```bash
   echo "<notes content>" | node backend/cli.js todo update <name> --field notes --stdin
   ```

5. Confirm what was created and suggest next actions (e.g., "Run `/breakdown todo-name` to decompose").

## When the TODO is completed

Finish it with `todo complete <name> --summary-text "<t>"`. If what was done is worth looking up later (a contractor job, a purchase, an account change, ...), record the event in the same call with `--event-kind <k> --event-title "<what happened>"` (plus `--vendor`, `--asset`, `--amount`, ... or `--event-file tmp/event.json`). Most completions record none. See **What to record as an event** in `CLAUDE.md`.

## Allowed Tools
Bash, AskUserQuestion
