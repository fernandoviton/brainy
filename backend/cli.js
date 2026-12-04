#!/usr/bin/env node
/**
 * Brainy CLI — unified interface for both file and Supabase backends.
 * Run with "help" or "<resource> help" for usage details.
 */
const fs = require('fs');
const path = require('path');
const { getStorage } = require('./storage');
const captureService = require('./capture-service');
const jobCommands = require('./job-commands');

const HELP = {
  main: `Usage: node backend/cli.js <resource> [action] [options]

Resources:
  todo                 Manage TODOs (CRUD, archive, collateral)
  capture              Manage captures (list, get, media, process, delete)
  knowledge            Manage knowledge entries (list, get, search, upsert)
  recurrence           Manage recurring TODO rules (create, list, get, update, stop, history)
  event                Record and look up completed things (record, list, get, pay, delete, kinds)
  check-integrity      Run data integrity checks
  promote-scheduled    Promote scheduled TODOs whose date has arrived
  backup               Export the whole store to a local folder [--target <p>] [--force] [--config <p>]
  job                  Manage scheduled jobs (list, get, create, update, delete, run, runs)
  scheduler            Run one scheduler tick, or show what it would do (tick, status)

Run "node backend/cli.js <resource> help" for details on each resource.
All commands support --format json|text (text is the default human output).

Flags are validated: an unknown, misspelled, or single-dash flag (e.g. --priorty,
-status) exits 1 with an error instead of being silently ignored. So does a flag
that needs a value but was given none (--status at the end of the line), a
boolean flag given a value (--all x), an unsupported --format value, and any
extra positional argument the command cannot use (todo update my-task active).`,

  todo: `Usage: node backend/cli.js todo <action> [options]

Actions:
  list [--status <status>] [--all]                 List active TODOs (default); --all for all statuses, --status to filter
  get <name>                                       Get full TODO details (notes, collateral)
  get <name> --out <file>                          Write the TODO's notes to a file (for editing; send back with
                                                   update <name> --field notes --file <file>)
  create --name <n> --summary <s> [--status <s>]   Create a new TODO
           [--priority <p>] [--category <c>]
           [--due <date>] [--scheduled-date <date>]
           [--blocked-by <name>]
           [--event-id <id>]                        The completed event it follows up on (e.g. paying
                                                    a job's invoice); a short id is fine
           [--field notes --file <path>]            Set notes from a UTF-8 file (preferred; encoding-safe)
           [--field notes --stdin]                  Pipe notes via stdin (guarded against '?' corruption)
  update <name> [--summary <s>] [--status <s>]     Update TODO fields (at least one field flag required)
           [--priority <p>] [--category <c>]
           [--due <d>] [--scheduled-date <d>]
           [--blocked-by <name>]
           [--event-id <id>]                        Link to an event ("" unlinks)
           [--field notes --file <path>]            Set notes from a UTF-8 file (preferred; encoding-safe)
           [--field notes --stdin]                  Pipe notes via stdin (guarded against '?' corruption)
           [--field notes --clear]                  Blank the notes deliberately (empty content is otherwise an error)
           [--field notes --append --file <path>]   Add to the end of the notes (no need to re-send them)
  delete <name>                                    Delete a TODO (refused for a recurring TODO whose rule
                                                    is active: complete, skip or stop the rule instead)
  complete <name> [--date <YYYY-MM-DD>]            Finish a TODO: archive it and, if it repeats, create
           [--summary-text <t>]                     its next occurrence (date defaults to today, local time)
           [--event-kind <k> --event-title <t>]     Also record an event (only when it's worth looking up
           [--event-date <d>] [--vendor <v>]        later; see "event help"), in the same transaction.
           [--asset <a>] [--amount <n>]             The event date defaults to the completion date. The
           [--reference <r>] [--event-notes <t>]    title says what happened, written for the history.
           [--event-file <event.json>]              Or the event as a JSON object of event fields
  skip <name> [--summary-text <t>]                 Skip this occurrence of a recurring TODO: archived as
                                                    skipped, and the next occurrence is created (no event)
  archive <name> --summary-text <t>                Same as complete, with the summary required (it is
           [--completion-date <d>]                  the only thing that survives archiving)
  upcoming [--days <n>] [--category <c>]           What's due in the next n days (default 30), overdue
  upcoming --from <d> --to <d> [--category <c>]    included, plus projected repeats; or an exact range
  collateral list <name>                           List collateral files
  collateral add <name> <filepath> [--replace]    Attach a file (--replace to overwrite existing)
  collateral remove <name> <filename>              Remove an attachment
  collateral get <name> <filename>                 Get collateral content

Statuses: inbox, active, later, scheduled
Priorities: P0 (urgent), P1 (high), P2 (medium), P3 (low)

Recurring TODOs (see "recurrence help") are finished with complete or skip, never deleted.`,

  recurrence: `Usage: node backend/cli.js recurrence <action> [options]

A rule repeats a TODO. Each active rule always has exactly one open TODO (named after
the rule); finishing it with "todo complete" or "todo skip" creates the next one.

Actions:
  create --name <n> --summary <s> --every <n>      Create a rule and its first TODO, due on --first-due
           --unit day|week|month|year
           --anchor completion|fixed               completion: next due = done date + interval;
                                                    fixed: next slot of first-due + k * interval
           --first-due <YYYY-MM-DD>
           [--lead-days <n>]                        Show the TODO n days before it is due (default 7);
                                                    until then it is scheduled
           [--until <date>]                         No occurrences due after this date
           [--priority <p>] [--category <c>] [--area <a>] [--knowledge-path <path>]
           [--field notes --file <path>]            Notes copied onto each new occurrence
           [--adopt]                                Attach the existing TODO named --name instead of
                                                    creating one (keeps its notes)
  list [--category <c>] [--all]                    Active rules with their next due date (--all: stopped too)
  get <name>                                       The rule, its next due date and recent completions
  update <name> [create's options, not --name]     Change a rule. Summary, priority, category, area and
           [--recompute]                            knowledge path reach the open TODO at once; schedule
                                                    changes apply from the next completion, or now with
                                                    --recompute. An empty value clears --until/--area/
                                                    --knowledge-path; --field notes --clear the notes.
  stop <name>                                      Stop a rule for good: its open TODO becomes a one-off
  history <name>                                   Every completion and skip of the rule

Rules are never deleted.`,

  event: `Usage: node backend/cli.js event <action> [options]

An event is a completed thing worth looking up later: a contractor job, a purchase, an
account change, ... Only things that already happened (anything pending is a TODO), and
only when someone would plausibly look it up later. Vendor and asset are the NAMES their
knowledge entries use (knowledge search "<name>" first), not links.

Actions:
  record --kind <k> --title <t> [--date <d>]       Record an event (date defaults to today)
           [--vendor <v>] [--asset <a>]             job and purchase need --vendor; purchase --amount
           [--amount <n>] [--reference <r>]         Amount: negative for a refund or credit
           [--notes <t>] [--knowledge-path <p>]     Long findings go in knowledge; link them here
           [--source email|capture|manual|import]   Where it came from (default manual), with
           [--source-ref <r>]                        the Gmail message ID or capture id: recorded once
                                                    per kind (source todo is todo complete's own)
           [--paid-on <d>] [--paid-amount <n>] [--payment-ref <r>]
  record --file <event.json>                       The same as one JSON object of event fields (kind,
                                                    title, occurred_on, vendor, asset, amount, reference,
                                                    notes, knowledge_path, details, source, source_ref,
                                                    paid_on, paid_amount, payment_ref; null = not given).
                                                    Scheduled jobs use this: no free text in the command.
  list [--kind <k>] [--since <d>] [--until <d>]    Events, newest first (default 50). --vendor/--asset
       [--vendor <name>] [--asset <name>]           match part of the name, case-insensitively
       [--limit <n>]
  get <id>                                         One event, the TODO it completed and its follow-up
                                                    TODOs (open and done)
  pay <id> [--paid-on <d>] [--paid-amount <n>]     Record its payment (paid today, for its amount, by
           [--payment-ref <r>]                       default). On a paid event, changes only the given
  pay <id> --clear                                  fields; --clear removes the payment
  delete <id>                                      Delete an event; the archive row and TODOs linked to
                                                    it lose the link. The CLI edits only the payment
                                                    (the database also lets a future attach command set
                                                    the file): to fix anything else, delete and record again
  kinds                                            The kinds of event

<id> is the full id or at least its first 4 characters (list prints 8).
"todo complete <name> --event-kind <k> --event-title <t> ..." records an event while
finishing a TODO.`,

  capture: `Usage: node backend/cli.js capture <action> [options]

Actions:
  list [--all]          List unprocessed captures (--all includes processed)
  get <id>              Get capture details including media
  media <capture_id>    Get signed download URLs for media (1hr expiry)
  process <id>          Mark a capture as processed
  delete <id>           Delete a capture (processed or unprocessed) and its media
  pending               Exit 0 if any captures are unprocessed, 10 if none (a job precheck)`,

  knowledge: `Usage: node backend/cli.js knowledge <action> [options]

Actions:
  list [--prefix <path>]       List knowledge entries, optionally filtered by path prefix
  get <path>                   Get knowledge content
  get <path> --out <file>      Write the exact body to a file and print its version (for editing)
  search <text> [--prefix <path>] [--limit <n>]
                               Entries whose path, summary or content contain every word
                               of <text> (case-insensitive, any order, each word in any
                               field). Several words, quoted or not, are one query
                               (at most 20 words, 500 characters).
                               A word starting with - is read as a flag (-h prints
                               help), so quote it inside a longer string ("x -y").
                               --prefix is a case-sensitive path prefix, matched literally.
  upsert <path> --file <path>  Create or update knowledge from a file (UTF-8; UTF-16 with a BOM is decoded)
  upsert <path> --stdin        Create or update knowledge via stdin (guarded against '?' corruption)
           [--topic <t>] [--summary <s>] [--if-version <v>]
  attachment list <path>                      List files attached to an entry
  attachment add <path> <filepath> [--replace] Attach a file (PDF, image, video, ...) to an entry
  attachment remove <path> <filename>          Remove an attachment
  attachment get <path> <filename>             Get a signed download URL (1hr expiry)

upsert REQUIRES exactly one content source (--file or --stdin), and that source must
carry non-empty content: upsert replaces the whole body, so an empty (or missing)
content source would blank an existing entry.

On an existing entry, --topic and --summary are only changed when given; leaving
them out keeps the current values.

To edit an entry: get <path> --out tmp/x.md, edit that file, then
upsert <path> --file tmp/x.md --if-version <v> (the version get printed). If the
entry changed since you read it, nothing is written and the command exits 3: read
it again and redo the edit.`,

  job: `Usage: node backend/cli.js job <action> [options]

Actions:
  list                                   List jobs with trigger, last run, next run / starvation
  get <name>                             Full job details
  create --name <n> --kind command|agent --trigger schedule|capacity [options]
  update <name> [options] [--enable|--disable]
  delete <name>
  run <name> | --trigger <t> | --all [--now]
                                         Queue a run for the next tick, bypassing schedule and
                                         capacity checks. --now also starts the tick immediately
                                         (on the scheduler host).
  runs [<name>] [--limit <n>]            Recent runs (default 20)
  reports [--since <iso>] [--job <name>] [--limit <n>]
                                         Agent run reports with their audited actions
  log-event --action <a> --type <t> --target <x> [--detail <d>]
  log-event --file <events.json>         Inside a job run: record actions the CLI cannot see
                                         (e.g. Gmail labels). --file takes a JSON array of
                                         {action, type, target, detail?}: one call for a whole
                                         batch. Needs BRAINY_RUN_ID.

Job options (create / update; an empty value clears the clearable ones):
  --kind command|agent                   command: shell command; agent: \`claude -p\` prompt
  --command <cmd>                        Shell command (command jobs; runs via bash -lc)
  --prompt <text> | --file <path>        Agent prompt (agent jobs; --file is encoding-safe)
  --trigger schedule|capacity            schedule: every cron fire; capacity: spare usage only
  --cron <expr>                          5-field cron in the host's local time (schedule jobs)
  --description <text>                   What the job is for
  --priority P0-P3                       Capacity jobs: higher priority runs first (default P2)
  --workdir <path>                       Working directory (default: the Brainy checkout)
  --model <m>                            Agent jobs: --model passed to claude
  --permission-mode <m>                  Agent jobs: default|acceptEdits|plan|bypassPermissions
  --timeout-minutes <n>                  Kill the run after n minutes (default 30)
  --window-hours <n>                     Capacity: only in the last n hours of the weekly cycle (24)
  --max-weekly-pct <n>                   Capacity: only while weekly usage is below n% (80)
  --max-session-pct <n>                  Capacity: only while 5-hour usage is below n% (50)
  --runs-per-cycle <n>                   Capacity: at most n runs per weekly cycle (1)
  --starvation-hours <n>                 Flag as starved after n hours without a success
                                         (default: 2x the cron gap, or 2 weeks for capacity)
  --precheck <cmd>                       Cheap command run first: exit 0 = run the job, exit 10 =
                                         nothing to do (skip, no LLM call), other = failure
  --allowed-tools <a,b,...>              Agent jobs: tools allowed without approval (comma list;
                                         patterns like "Bash(node backend/cli.js todo *)")
  --disallowed-tools <a,b,...>           Agent jobs: tools removed entirely (e.g. Gmail send)
  --disable                              Create disabled / disable (update); --enable re-enables

Every CLI write made during a job run (BRAINY_RUN_ID set) is recorded as an audit event.`,

  scheduler: `Usage: node backend/cli.js scheduler <action>

Actions:
  tick      Run one scheduler tick: recover crashed runs, run what is due, record state,
            and record state. The systemd timer runs this every 15 minutes.
  status    Show usage, what would run right now and why the rest are waiting, and any
            starved jobs. Reads usage but runs nothing.`,
};

function showHelp(resource) {
  console.log(HELP[resource] || HELP.main);
}

function parseArgs(argv) {
  const args = {};
  // camelCase key -> the flag exactly as the user typed it, so validation can
  // echo back `--scheduled-date` rather than the internal `scheduledDate`.
  const rawFlags = {};
  const positional = [];
  let i = 0;
  while (i < argv.length) {
    if (argv[i] === '-h') {
      args.help = true;
      rawFlags.help = '-h';
      i += 1;
    } else if (argv[i].startsWith('--')) {
      // Both `--flag value` and `--flag=value` are accepted. Split on the FIRST
      // '=' only, so `--summary=a=b` keeps the value `a=b`.
      const raw = argv[i];
      const eq = raw.indexOf('=');
      const flag = eq === -1 ? raw : raw.slice(0, eq);
      const inlineValue = eq === -1 ? undefined : raw.slice(eq + 1);
      const key = flag.replace(/^--/, '').replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      rawFlags[key] = flag;
      if (inlineValue !== undefined) {
        args[key] = inlineValue;
        i += 1;
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        args[key] = argv[i + 1];
        i += 2;
      } else {
        args[key] = true;
        i += 1;
      }
    } else {
      positional.push(argv[i]);
      i += 1;
    }
  }
  return { args, positional, rawFlags };
}

// `knowledge search` query caps (see the search action).
const KNOWLEDGE_SEARCH_MAX_WORDS = 20;
const KNOWLEDGE_SEARCH_MAX_CHARS = 500;

const KNOWN_RESOURCES = ['todo', 'capture', 'knowledge', 'recurrence', 'event', 'job', 'scheduler'];

// Flags accepted by every command. `--format` selects output shape; `--help`/`-h`
// short-circuits to usage text before anything else runs.
const GLOBAL_FLAGS = ['format', 'help'];

// Flags that carry notes content into a todo (create and update use the same
// readContentInput path, so the encoding handling and '?'-corruption guard behave
// identically on both). `--clear` is update-only: there is nothing to clear on a
// todo that does not exist yet.
const NOTES_FLAGS = ['field', 'file', 'stdin'];

// Flags on `todo update` that actually change something. A bare
// `todo update <name>` has nothing to write, so reporting "Updated:" for it is a
// false success (and a pointless network round trip).
const UPDATE_FIELD_FLAGS = [
  'summary', 'status', 'priority', 'category', 'due', 'scheduledDate', 'blockedBy', 'eventId',
  'field', 'file', 'stdin', 'clear',
];

// Event fields: `event record` flags and `todo complete` flags, as camelCase
// flag keys mapped to their columns, and the columns a JSON file may set.
const EVENT_RECORD_FLAGS = {
  kind: 'kind',
  title: 'title',
  date: 'occurred_on',
  vendor: 'vendor',
  asset: 'asset',
  amount: 'amount',
  reference: 'reference',
  notes: 'notes',
  knowledgePath: 'knowledge_path',
  source: 'source',
  sourceRef: 'source_ref',
  paidOn: 'paid_on',
  paidAmount: 'paid_amount',
  paymentRef: 'payment_ref',
};
const COMPLETION_EVENT_FLAGS = {
  eventKind: 'kind',
  eventTitle: 'title',
  eventDate: 'occurred_on',
  vendor: 'vendor',
  asset: 'asset',
  amount: 'amount',
  reference: 'reference',
  eventNotes: 'notes',
};
// No storage_path until there is a command that uploads the file: a path that
// isn't in brainy_files can't be fixed afterwards from the CLI.
const EVENT_FILE_FIELDS = [
  'kind', 'title', 'occurred_on', 'notes', 'vendor', 'asset', 'knowledge_path', 'amount', 'reference',
  'paid_on', 'paid_amount', 'payment_ref', 'details', 'source', 'source_ref',
];
// A completion's event gets its source from the TODO (source todo, the archive row).
const COMPLETION_EVENT_FILE_FIELDS = EVENT_FILE_FIELDS.filter((f) => f !== 'source' && f !== 'source_ref');

// Rule fields settable on `recurrence create` and `recurrence update`, as
// camelCase flag keys mapped to their column names.
const RECURRENCE_FIELDS = {
  summary: 'summary',
  every: 'every_n',
  unit: 'unit',
  anchor: 'anchor',
  firstDue: 'first_due',
  leadDays: 'lead_days',
  until: 'until',
  priority: 'priority',
  category: 'category',
  area: 'area',
  knowledgePath: 'knowledge_path',
};
const RECURRENCE_FIELD_FLAGS = Object.keys(RECURRENCE_FIELDS);

// Every command's contract, keyed by resource then by action ('' for resources
// that take no action):
//   flags          — the flags it legitimately accepts, as the camelCase keys
//                    parseArgs produces. Anything not listed (a typo like
//                    --priorty, or a flag the command would simply ignore) is
//                    rejected rather than silently discarded.
//   maxPositional  — how many positional words the whole invocation can consume,
//                    INCLUDING the resource and action. Anything beyond that is
//                    an argument the command cannot use, and is reported for the
//                    same reason an unknown flag is: `todo update my-task active`
//                    (a forgotten --status) used to print "Updated:" and change
//                    nothing.
//   usage          — the one-line shape quoted back in error messages.
const FLAG_SPEC = {
  todo: {
    list: { flags: ['status', 'all'], maxPositional: 2, usage: 'todo list [--status <status>] [--all]' },
    get: { flags: ['name', 'out'], maxPositional: 3, usage: 'todo get <name> [--out <file>]' },
    create: {
      flags: ['name', 'summary', 'status', 'priority', 'category', 'due', 'scheduledDate', 'blockedBy', 'eventId', ...NOTES_FLAGS],
      maxPositional: 2,
      usage: 'todo create --name <name> --summary <summary> [options]',
    },
    update: {
      flags: ['name', 'summary', 'status', 'priority', 'category', 'due', 'scheduledDate', 'blockedBy', 'eventId', ...NOTES_FLAGS, 'clear', 'append'],
      maxPositional: 3,
      usage: 'todo update <name> --<field> <value> [...]',
    },
    delete: { flags: ['name'], maxPositional: 3, usage: 'todo delete <name>' },
    archive: {
      flags: ['name', 'summaryText', 'completionDate'],
      maxPositional: 3,
      usage: 'todo archive <name> --summary-text "<text>" [--completion-date <YYYY-MM-DD>]',
    },
    complete: {
      flags: ['name', 'date', 'summaryText', ...Object.keys(COMPLETION_EVENT_FLAGS), 'eventFile'],
      maxPositional: 3,
      usage: 'todo complete <name> [--date <YYYY-MM-DD>] [--summary-text "<text>"]',
    },
    skip: { flags: ['name', 'summaryText'], maxPositional: 3, usage: 'todo skip <name> [--summary-text "<text>"]' },
    upcoming: {
      flags: ['days', 'from', 'to', 'category'],
      maxPositional: 2,
      usage: 'todo upcoming [--days <n> | --from <date> --to <date>] [--category <c>]',
    },
    'collateral list': { flags: [], maxPositional: 4, usage: 'todo collateral list <name>' },
    'collateral add': { flags: ['replace'], maxPositional: 5, usage: 'todo collateral add <name> <filepath> [--replace]' },
    'collateral remove': { flags: [], maxPositional: 5, usage: 'todo collateral remove <name> <filename>' },
    'collateral get': { flags: [], maxPositional: 5, usage: 'todo collateral get <name> <filename>' },
  },
  capture: {
    list: { flags: ['all'], maxPositional: 2, usage: 'capture list [--all]' },
    get: { flags: [], maxPositional: 3, usage: 'capture get <id>' },
    media: { flags: [], maxPositional: 3, usage: 'capture media <capture_id>' },
    process: { flags: [], maxPositional: 3, usage: 'capture process <id>' },
    delete: { flags: [], maxPositional: 3, usage: 'capture delete <id>' },
    pending: { flags: [], maxPositional: 2, usage: 'capture pending' },
  },
  knowledge: {
    list: { flags: ['prefix'], maxPositional: 2, usage: 'knowledge list [--prefix <path>]' },
    get: { flags: ['path', 'out'], maxPositional: 3, usage: 'knowledge get <path> [--out <file>]' },
    // Every word after `search` is part of the query, so there is no surplus
    // positional to report (and none that could be a forgotten flag's value:
    // an extra word only narrows a read-only search).
    search: { flags: ['prefix', 'limit'], maxPositional: Infinity, usage: 'knowledge search <text> [--prefix <path>] [--limit <n>]' },
    upsert: {
      flags: ['path', 'topic', 'summary', 'file', 'stdin', 'ifVersion'],
      maxPositional: 3,
      usage: 'knowledge upsert <path> --file <path> | --stdin [--if-version <v>]',
    },
    'attachment list': { flags: [], maxPositional: 4, usage: 'knowledge attachment list <path>' },
    'attachment add': { flags: ['replace'], maxPositional: 5, usage: 'knowledge attachment add <path> <filepath> [--replace]' },
    'attachment remove': { flags: [], maxPositional: 5, usage: 'knowledge attachment remove <path> <filename>' },
    'attachment get': { flags: [], maxPositional: 5, usage: 'knowledge attachment get <path> <filename>' },
  },
  recurrence: {
    create: {
      flags: ['name', ...RECURRENCE_FIELD_FLAGS, ...NOTES_FLAGS, 'adopt'],
      maxPositional: 2,
      usage: 'recurrence create --name <n> --summary <s> --every <n> --unit <u> --anchor completion|fixed --first-due <date> [options]',
    },
    list: { flags: ['category', 'all'], maxPositional: 2, usage: 'recurrence list [--category <c>] [--all]' },
    get: { flags: [], maxPositional: 3, usage: 'recurrence get <name>' },
    update: {
      flags: [...RECURRENCE_FIELD_FLAGS, ...NOTES_FLAGS, 'clear', 'recompute'],
      maxPositional: 3,
      usage: 'recurrence update <name> --<field> <value> [...] [--recompute]',
    },
    stop: { flags: [], maxPositional: 3, usage: 'recurrence stop <name>' },
    history: { flags: [], maxPositional: 3, usage: 'recurrence history <name>' },
  },
  event: {
    record: {
      flags: [...Object.keys(EVENT_RECORD_FLAGS), 'file'],
      maxPositional: 2,
      usage: 'event record --kind <k> --title <t> [--date <d>] [options] | --file <event.json>',
    },
    list: {
      flags: ['kind', 'since', 'until', 'vendor', 'asset', 'limit'],
      maxPositional: 2,
      usage: 'event list [--kind <k>] [--since <d>] [--until <d>] [--vendor <v>] [--asset <a>] [--limit <n>]',
    },
    get: { flags: [], maxPositional: 3, usage: 'event get <id>' },
    pay: {
      flags: ['paidOn', 'paidAmount', 'paymentRef', 'clear'],
      maxPositional: 3,
      usage: 'event pay <id> [--paid-on <d>] [--paid-amount <n>] [--payment-ref <r>] | --clear',
    },
    delete: { flags: [], maxPositional: 3, usage: 'event delete <id>' },
    kinds: { flags: [], maxPositional: 2, usage: 'event kinds' },
  },
  'check-integrity': { '': { flags: [], maxPositional: 1, usage: 'check-integrity' } },
  'promote-scheduled': { '': { flags: [], maxPositional: 1, usage: 'promote-scheduled' } },
  backup: { '': { flags: ['target', 'config', 'force'], maxPositional: 1, usage: 'backup [--target <path>] [--force] [--config <path>]' } },
  job: {
    list: { flags: [], maxPositional: 2, usage: 'job list' },
    get: { flags: [], maxPositional: 3, usage: 'job get <name>' },
    create: {
      flags: ['name', ...jobCommands.FLAG_NAMES, 'file', 'disable'],
      maxPositional: 2,
      usage: 'job create --name <name> --kind command|agent --trigger schedule|capacity [options]',
    },
    update: {
      flags: [...jobCommands.FLAG_NAMES, 'file', 'enable', 'disable'],
      maxPositional: 3,
      usage: 'job update <name> --<field> <value> [...]',
    },
    delete: { flags: [], maxPositional: 3, usage: 'job delete <name>' },
    run: { flags: ['trigger', 'all', 'now'], maxPositional: 3, usage: 'job run <name> | --trigger <t> | --all [--now]' },
    runs: { flags: ['limit'], maxPositional: 3, usage: 'job runs [<name>] [--limit <n>]' },
    reports: { flags: ['since', 'job', 'limit'], maxPositional: 2, usage: 'job reports [--since <iso>] [--job <name>] [--limit <n>]' },
    'log-event': {
      flags: ['action', 'type', 'target', 'detail', 'file'],
      maxPositional: 2,
      usage: 'job log-event --action <a> --type <t> --target <x> [--detail <d>] | --file <events.json>',
    },
  },
  scheduler: {
    tick: { flags: [], maxPositional: 2, usage: 'scheduler tick' },
    status: { flags: [], maxPositional: 2, usage: 'scheduler status' },
  },
};

// Arity of every flag the CLI knows, so a missing or surplus value is caught by
// one general mechanism instead of a per-flag special case. (`--file`/`--stdin`
// used to have their own guard; it lives here now.)
//
//   boolean   — present or absent; giving it a value means a positional was
//               swallowed (`--stdin a/b.md` loses the path).
//   value     — needs a non-empty value; without one parseArgs yields boolean
//               `true`, which used to reach storage as the field's new value
//               (`todo update a --status` wrote status: true).
//   clearable — needs a value token, but an empty one is meaningful: the CLI
//               maps `--due ""` to null to clear the field. (Notes are NOT
//               clearable this way — see `--clear`, which is explicit because
//               blanking a body is destructive.)
//
// Every flag named in FLAG_SPEC (plus the globals) must appear here; the CLI
// test suite asserts the two tables stay in sync.
const FLAG_ARITY = {
  // boolean
  adopt: 'boolean',
  recompute: 'boolean',
  all: 'boolean',
  append: 'boolean',
  clear: 'boolean',
  disable: 'boolean',
  enable: 'boolean',
  force: 'boolean',
  now: 'boolean',
  help: 'boolean',
  replace: 'boolean',
  stdin: 'boolean',
  // value (non-empty required)
  action: 'value',
  title: 'value',
  vendor: 'value',
  asset: 'value',
  amount: 'value',
  reference: 'value',
  notes: 'value',
  source: 'value',
  sourceRef: 'value',
  paidOn: 'value',
  paidAmount: 'value',
  paymentRef: 'value',
  eventKind: 'value',
  eventTitle: 'value',
  eventDate: 'value',
  eventNotes: 'value',
  eventFile: 'value',
  anchor: 'value',
  date: 'value',
  days: 'value',
  every: 'value',
  firstDue: 'value',
  from: 'value',
  leadDays: 'value',
  to: 'value',
  unit: 'value',
  category: 'value',
  detail: 'value',
  job: 'value',
  since: 'value',
  target: 'value',
  type: 'value',
  command: 'value',
  kind: 'value',
  limit: 'value',
  maxSessionPct: 'value',
  maxWeeklyPct: 'value',
  prompt: 'value',
  runsPerCycle: 'value',
  timeoutMinutes: 'value',
  trigger: 'value',
  windowHours: 'value',
  completionDate: 'value',
  config: 'value',
  field: 'value',
  file: 'value',
  format: 'value',
  ifVersion: 'value',
  out: 'value',
  name: 'value',
  path: 'value',
  prefix: 'value',
  priority: 'value',
  status: 'value',
  summaryText: 'value',
  target: 'value',
  topic: 'value',
  // clearable (empty value allowed, and means "clear this field")
  eventId: 'clearable',
  area: 'clearable',
  knowledgePath: 'clearable',
  until: 'clearable',
  blockedBy: 'clearable',
  allowedTools: 'clearable',
  cron: 'clearable',
  disallowedTools: 'clearable',
  precheck: 'clearable',
  description: 'clearable',
  model: 'clearable',
  permissionMode: 'clearable',
  starvationHours: 'clearable',
  workdir: 'clearable',
  due: 'clearable',
  scheduledDate: 'clearable',
  summary: 'clearable',
};

// Example values quoted back when a flag is missing one.
const VALUE_HINTS = {
  file: 'tmp/content.md',
  out: 'tmp/entry.md',
  format: 'json',
  status: 'active',
  priority: 'P1',
  name: 'my-task',
  field: 'notes',
  due: '2026-01-01',
  scheduledDate: '2026-01-01',
  completionDate: '2026-01-01',
  date: '2026-01-01',
  firstDue: '2026-01-01',
  until: '2026-01-01',
  from: '2026-01-01',
  to: '2026-01-31',
  days: '30',
  every: '6',
  unit: 'month',
  anchor: 'completion',
  leadDays: '7',
  path: 'category/topic.md',
  prefix: 'tools/',
  kind: 'job',
  eventKind: 'job',
  eventFile: 'tmp/event.json',
  eventDate: '2026-01-01',
  paidOn: '2026-01-01',
  amount: '412.00',
  paidAmount: '412.00',
};

// The accepted `--format` values. `text` is the explicit spelling of the default
// human output; anything else is a typo (`--format jsonn` silently printing the
// human table is the same class of bug as `--priorty`).
const FORMATS = ['json', 'text'];

// Actions that take a sub-action word (`todo collateral add`, `knowledge attachment get`).
function hasSubActions(resource, action) {
  return (resource === 'todo' && action === 'collateral') ||
    (resource === 'knowledge' && action === 'attachment');
}

function flagSpecFor(resource, action, rest) {
  const byAction = FLAG_SPEC[resource];
  if (!byAction) return null;
  // Action-less resources (check-integrity, promote-scheduled, backup) own their
  // single spec regardless of what follows: a word in the action slot is an
  // unexpected positional, not a different command.
  if (byAction['']) return byAction[''];
  const key = hasSubActions(resource, action)
    ? `${action} ${rest[0] || ''}`
    : (action || '');
  return byAction[key] || null;
}

// The command name quoted in error messages.
function commandLabel(resource, action, rest) {
  const byAction = FLAG_SPEC[resource];
  if (byAction && byAction['']) return resource;
  if (hasSubActions(resource, action)) {
    return [resource, action, rest[0]].filter(Boolean).join(' ');
  }
  return [resource, action].filter(Boolean).join(' ');
}

function helpPointer(resource) {
  const helpTarget = KNOWN_RESOURCES.includes(resource) ? `${resource} help` : 'help';
  return `Run "node backend/cli.js ${helpTarget}" for the supported options.`;
}

// Reject unknown/unsupported flags instead of dropping them on the floor. Runs
// after the --help short-circuit and before any storage call. An unrecognised
// resource/action has no spec — those are left to the dispatcher's own "Unknown
// <x> action" error so the more useful message wins.
function validateFlags(spec, resource, command, args, rawFlags) {
  const permitted = new Set([...spec.flags, ...GLOBAL_FLAGS]);
  const offenders = Object.keys(args)
    .filter((key) => !permitted.has(key))
    .map((key) => rawFlags[key] || `--${key}`);
  if (!offenders.length) return;

  console.error(
    `Unknown or unsupported flag for '${command}': ${offenders.join(', ')}\n` +
    `${helpPointer(resource)}`,
  );
  process.exit(1);
}

// parseArgs turns a valueless flag into boolean `true`, so `--status` at the end
// of the line used to be handed to storage as the field's new value, and `--file`
// reached fs.readFileSync as a boolean. The mirror image is a boolean flag given
// a value, which means a positional was swallowed.
function validateFlagArity(resource, command, args, rawFlags) {
  const problems = [];
  for (const [key, value] of Object.entries(args)) {
    const arity = FLAG_ARITY[key];
    if (!arity) continue; // unknown flags are validateFlags' business
    const flag = rawFlags[key] || `--${key}`;
    if (arity === 'boolean') {
      if (value !== true) {
        const extra = key === 'stdin'
          ? ' — pipe the content in instead, or use --file <path>'
          : '';
        problems.push(
          `${flag} takes no value (got ${flag} ${value})${extra}. ` +
          `If "${value}" was meant as a positional argument, move it before the flag.`,
        );
      }
    } else if (value === true) {
      const hint = VALUE_HINTS[key] ? ` (e.g. ${flag} ${VALUE_HINTS[key]})` : '';
      problems.push(`${flag} requires a value${hint}`);
    } else if (arity === 'value' && value === '') {
      problems.push(`${flag} requires a non-empty value`);
    }
  }
  if (!problems.length) return;
  console.error(
    `Invalid flag usage for '${command}':\n` +
    problems.map((p) => `  - ${p}`).join('\n') + '\n' +
    `${helpPointer(resource)}`,
  );
  process.exit(1);
}

// An argument the command cannot consume is reported for the same reason an
// unknown flag is: `todo update my-task active` (a forgotten --status) used to
// print "Updated:" and change nothing, and `todo list inbox` silently listed
// active todos.
function validatePositionals(spec, resource, command, positional) {
  if (positional.length <= spec.maxPositional) return;
  const extra = positional.slice(spec.maxPositional);
  console.error(
    `Unexpected argument${extra.length > 1 ? 's' : ''} for '${command}': ${extra.join(', ')}\n` +
    `Usage: ${spec.usage}\n` +
    `Did you mean to pass a flag (e.g. --status ${extra[0]})? Positional arguments are not ` +
    `shorthand for flags.\n` +
    `${helpPointer(resource)}`,
  );
  process.exit(1);
}

function validateFormat(resource, command, args) {
  if (args.format === undefined || FORMATS.includes(args.format)) return;
  console.error(
    `${command}: unsupported --format value "${args.format}" — expected one of: ${FORMATS.join(', ')} ` +
    `(text is the default human output).\n` +
    `${helpPointer(resource)}`,
  );
  process.exit(1);
}

// A single-dash flag (`-status active`) does not match the `--` branch of
// parseArgs, so it lands in `positional` where validateFlags never sees it — and
// the command then runs with the flag silently dropped (`todo update x -status
// active` printed "Updated" and changed nothing). Catch it here instead.
//
// Safe against real positionals: everything that legitimately lands in
// `positional` is a resource, an action/sub-action, a kebab-case TODO name, a
// capture UUID (or its hex prefix), a `category/topic.md` knowledge path, or a
// collateral filename/filepath. None of those begin with a dash, and the pattern
// requires a LETTER right after the dash, so `-5`, `--`, `-.`, `./x`, `C:\x` and
// every dash-containing-but-not-dash-leading name (`build-auth-system`,
// `tools/claude-code/hooks.yml`, `design-notes-v2.md`) are untouched. A file
// literally named `-foo.md` is the one theoretical collision; pass it as
// `./-foo.md`.
const SHORT_FLAG_RE = /^-[a-zA-Z]/;

function assertNoShortFlags(positional) {
  const offenders = positional.filter((arg) => arg !== '-h' && SHORT_FLAG_RE.test(arg));
  if (!offenders.length) return;
  const fixes = offenders.map((o) => `-${o}`).join(', ');
  console.error(
    `Single-dash flags are not supported: ${offenders.join(', ')}\n` +
    `Use the double-dash form instead (${fixes}). A single dash parses as a positional ` +
    `argument, so the flag would be silently ignored.\n` +
    `Run "node backend/cli.js help" for the supported options.`,
  );
  process.exit(1);
}

// Exactly one content source. `--file` and `--stdin` together used to pick a
// silent winner (--file), so the other body was discarded without a word;
// `--clear` conflicts with both because it means "write nothing at all".
function assertSingleContentSource(args, command) {
  const given = [];
  if (args.file !== undefined) given.push('--file');
  if (args.stdin !== undefined) given.push('--stdin');
  if (args.clear !== undefined) given.push('--clear');
  if (given.length <= 1) return;
  console.error(
    `${command}: ${given.join(' and ')} are mutually exclusive — pass exactly one content source.\n` +
    `Only one body can be written, so accepting both would silently discard the other.`,
  );
  process.exit(1);
}

// `knowledge upsert` writes `content` into the row unconditionally, so an
// invocation with no content source would overwrite a live entry's entire body
// with an empty string and still report success. Require an explicit source.
// (There is deliberately no `--clear` here: blanking a knowledge body destroys
// the whole record, which is a delete, not an edit.)
function assertKnowledgeContentFlags(args, command) {
  if (args.file === undefined && args.stdin === undefined) {
    console.error(
      `${command}: content is required — pass --file <path> (preferred; encoding-safe) or --stdin.\n` +
      `Upserting with no content source would replace the entry's existing body with an empty string.`,
    );
    process.exit(1);
  }
  assertSingleContentSource(args, command);
}

// --field/--file/--stdin/--clear only mean anything as the trio
// "--field notes --file|--stdin|--clear". A half-specified trio used to be
// dropped silently, losing the content.
function assertNotesFlags(args, command, { allowClear } = {}) {
  const sources = allowClear ? '--file <path>, --stdin, or --clear' : '--file <path> or --stdin';
  const settersGiven = args.file !== undefined || args.stdin !== undefined
    || (allowClear && args.clear !== undefined);
  if (args.field === undefined && !settersGiven) return;
  if (args.field !== 'notes') {
    const got = args.field && args.field !== true ? ` (got --field ${args.field})` : '';
    const names = allowClear ? '--file/--stdin/--clear' : '--file/--stdin';
    console.error(`${command}: ${names} set notes content and require "--field notes"${got}`);
    process.exit(1);
  }
  if (!settersGiven) {
    console.error(`${command}: --field notes requires ${sources}`);
    process.exit(1);
  }
  assertSingleContentSource(args, command);
}

// cp1252 0x80-0x9F → Unicode (rest of the range is identical to ISO-8859-1).
const CP1252_C1 = {
  0x80: 0x20AC, 0x82: 0x201A, 0x83: 0x0192, 0x84: 0x201E, 0x85: 0x2026,
  0x86: 0x2020, 0x87: 0x2021, 0x88: 0x02C6, 0x89: 0x2030, 0x8A: 0x0160,
  0x8B: 0x2039, 0x8C: 0x0152, 0x8E: 0x017D,
  0x91: 0x2018, 0x92: 0x2019, 0x93: 0x201C, 0x94: 0x201D, 0x95: 0x2022,
  0x96: 0x2013, 0x97: 0x2014, 0x98: 0x02DC, 0x99: 0x2122, 0x9A: 0x0161,
  0x9B: 0x203A, 0x9C: 0x0153, 0x9E: 0x017E, 0x9F: 0x0178,
};

function decodeCp1252(buf) {
  let out = '';
  for (const b of buf) {
    out += String.fromCharCode(CP1252_C1[b] !== undefined ? CP1252_C1[b] : b);
  }
  return out;
}

function readStdin() {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) {
      resolve('');
      return;
    }
    const chunks = [];
    process.stdin.on('data', (chunk) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    process.stdin.on('end', () => {
      let buf = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
      if (buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) {
        buf = buf.subarray(3);
      }
      try {
        resolve(new TextDecoder('utf-8', { fatal: true }).decode(buf));
      } catch (_) {
        console.error(`[cli] stdin was not valid UTF-8; decoded as cp1252 (${buf.length} bytes)`);
        resolve(decodeCp1252(buf));
      }
    });
  });
}

// Signature of PowerShell's lossy console down-conversion: when [Console]::
// OutputEncoding is not UTF-8, non-ASCII chars (en-dash 23–25, em-dash, bullets
// ••••) are flattened to literal '?' (0x3F) BEFORE they reach the CLI, so the
// data is already destroyed — no decoder can recover it. We can only detect the
// telltale pattern and refuse to persist it. Matches digit?digit ranges, runs of
// '?', and space-?-space (flattened dashes); deliberately ignores a lone trailing
// '?' and URL query strings (a?b / p?q) to avoid false positives on real prose.
const ENCODING_CORRUPTION_RE = /\?{2,}|\d\s?\?\s?\d|\s\?\s/;

function detectEncodingCorruption(text) {
  return typeof text === 'string' && ENCODING_CORRUPTION_RE.test(text);
}

function stripBom(s) {
  return s.charCodeAt(0) === 0xFEFF ? s.slice(1) : s;
}

// Decode a --file the way Windows tools actually save text. PowerShell 5's
// Out-File / Set-Content default to UTF-16LE with a BOM (or the ANSI code page),
// so reading every file as UTF-8 stored mojibake. UTF-16 (either byte order, by
// BOM) is decoded; UTF-8 has its BOM stripped; anything that is not valid UTF-8
// is rejected rather than guessed at. Returns { text } or { error }.
function decodeTextFile(buf) {
  if (buf.length >= 2 && buf[0] === 0xFF && buf[1] === 0xFE) {
    return { text: buf.subarray(2).toString('utf16le') };
  }
  if (buf.length >= 2 && buf[0] === 0xFE && buf[1] === 0xFF) {
    const le = Buffer.from(buf.subarray(2));
    le.swap16();
    return { text: le.toString('utf16le') };
  }
  try {
    return { text: stripBom(new TextDecoder('utf-8', { fatal: true }).decode(buf)) };
  } catch {
    return { error: 'is not valid UTF-8 (it looks like a Windows "ANSI"/code-page file)' };
  }
}

// Write a body to --out exactly as stored (no added newline), creating the
// parent folder, so it can be edited and sent back with --file.
function writeOutFile(file, content, command) {
  try {
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    fs.writeFileSync(file, content, 'utf8');
  } catch (err) {
    console.error(`${command}: could not write --out ${file} — ${err.message}`);
    process.exit(1);
  }
}

// Resolve text content for --stdin / --file inputs. --file is the encoding-safe
// path (fs read never touches the Windows console code page), so it is trusted as
// authored. --stdin is guarded: corrupted content is rejected, steering the
// author to re-write to a UTF-8 file and pass --file instead.
//
// Empty content is an error on every content command. The old guards asked
// whether a flag had been *typed*, not whether there was anything to write, so a
// truncated file or a `--stdin` typed at an interactive prompt blanked a live
// body and printed success. `clearHint` names the deliberate way to blank the
// field, where one exists.
async function readContentInput(args, label, command, clearHint) {
  // Arity validation already rejected a valueless --file, but re-check the type
  // so a boolean `true` can never reach fs.readFileSync.
  let content;
  if (typeof args.file === 'string' && args.file !== '') {
    let buf;
    try {
      buf = fs.readFileSync(args.file);
    } catch (err) {
      console.error(
        `${command}: --file ${args.file} could not be read — ${err.message}\n` +
        `Check the path (it is resolved relative to the current directory).`,
      );
      process.exit(1);
    }
    const decoded = decodeTextFile(buf);
    if (decoded.error) {
      console.error(
        `${command}: --file ${args.file} ${decoded.error}. Nothing was written.\n` +
        `Re-save it as UTF-8 (the Write tool does; in PowerShell use ` +
        `Set-Content -Encoding utf8) and run the command again.`,
      );
      process.exit(1);
    }
    content = decoded.text;
  } else {
    // readStdin() resolves '' on a TTY, so asking to read a pipe when none is
    // attached would otherwise look like "the user piped in nothing".
    if (process.stdin.isTTY) {
      console.error(
        `${command}: --stdin was given but nothing is piped in.\n` +
        `Pipe the content (e.g. type it into a file and use --file <path>, which is the ` +
        `encoding-safe path anyway).`,
      );
      process.exit(1);
    }
    content = await readStdin();
    if (detectEncodingCorruption(content)) {
      console.error(
        `[cli] Refusing to write ${label}: the piped content contains '?' runs that look like ` +
        `encoding corruption (e.g. an en-dash/bullet flattened to '?' by PowerShell's console ` +
        `encoder). The original characters are already lost in the pipe and cannot be recovered.\n` +
        `Fix: write the content to a UTF-8 file (e.g. under tmp/) and pass --file <path> instead of --stdin. ` +
        `If the '?' are genuinely intended, --file bypasses this check.`,
      );
      process.exit(1);
    }
  }
  if (content.trim() === '') {
    console.error(
      `${command}: refusing to write empty ${label} — the content source resolved to nothing.\n` +
      (clearHint
        ? `${clearHint}\n`
        : '') +
      `A blank body would replace whatever is stored today and still report success.`,
    );
    process.exit(1);
  }
  return content;
}

// Shared by `todo create` and `todo update` so both go through the identical
// UTF-8 handling and '?'-corruption guard. Returns undefined when the caller did
// not ask to set notes at all (so create/update can leave the field alone), and
// null for an explicit `--clear`.
async function readNotesInput(args, command) {
  if (args.clear) return null;
  if (args.field === 'notes' && (args.stdin !== undefined || args.file !== undefined)) {
    return readContentInput(
      args,
      'notes',
      command,
      'To blank the notes deliberately, use: todo update <name> --field notes --clear',
    );
  }
  return undefined;
}

// Audit trail: inside a scheduled job run, record every write so the run's
// report can be checked against what actually happened. Never fails the write.
async function audit(storage, action, targetType, target, detail) {
  const runId = process.env.BRAINY_RUN_ID;
  if (!runId) return;
  try {
    await storage.recordRunEvent({
      runId,
      jobName: process.env.BRAINY_JOB_NAME || null,
      action,
      targetType,
      target: target || null,
      detail: detail || null,
    });
  } catch (err) {
    console.error(`[cli] audit event not recorded: ${err.message}`);
  }
}

function output(data, format) {
  if (format === 'json') {
    console.log(JSON.stringify(data, null, 2));
  } else if (Array.isArray(data)) {
    for (const item of data) {
      if (item.name && item.summary) {
        console.log(`- **${item.name}** — ${item.summary} [${item.status}] ${item.priority || ''}`);
      } else if (item.id && item.text !== undefined) {
        const short = item.id.substring(0, 8);
        const text = (item.text || '').length > 80 ? item.text.substring(0, 80) + '...' : (item.text || '(empty)');
        const status = item.processed_at ? 'processed' : 'unprocessed';
        const mediaCount = item.media?.length ? ` [${item.media.length} file${item.media.length !== 1 ? 's' : ''}]` : '';
        console.log(`- [${short}] ${text} [${status}]${mediaCount} ${item.created_at}`);
      } else if (item.path) {
        console.log(`  ${item.path}`);
      } else {
        console.log(JSON.stringify(item));
      }
    }
  } else if (data && typeof data === 'object') {
    if (data.name && data.notes !== undefined) {
      // Full TODO view
      console.log(`# ${data.name}`);
      console.log(`Status: ${data.status} | Priority: ${data.priority} | Category: ${data.category}`);
      if (data.due) console.log(`Due: ${data.due}`);
      if (data.scheduled_date) console.log(`Scheduled: ${data.scheduled_date}`);
      if (data.recurrence) console.log(describeTodoRecurrence(data));
      if (data.area) console.log(`Area: ${data.area}`);
      if (data.knowledge_path) console.log(`Knowledge: ${data.knowledge_path}`);
      if (data.event_id) {
        const short = data.event_id.substring(0, 8);
        console.log(`Follows up on event: ${short} (event get ${short})`);
      }
      if (data.blocked_by?.length) console.log(`Blocked by: ${data.blocked_by.join(', ')}`);
      if (data.collateral?.length) {
        const names = data.collateral.map((c) => typeof c === 'string' ? c : c.filename);
        console.log(`Collateral: ${names.join(', ')}`);
      }
      if (data.notes) console.log(`\n${data.notes}`);
    } else if (data.id && data.text !== undefined) {
      // Capture detail view
      console.log(`ID: ${data.id}`);
      console.log(`Text: ${data.text || '(empty)'}`);
      console.log(`Status: ${data.processed_at ? 'processed' : 'unprocessed'}`);
      if (data.processed_at) console.log(`Processed at: ${data.processed_at}`);
      console.log(`Created: ${data.created_at}`);
      if (data.media?.length) {
        console.log(`Media: ${data.media.map((m) => m.filename).join(', ')}`);
      }
    } else if (data.content !== undefined) {
      // Knowledge view
      console.log(data.content);
    } else {
      console.log(JSON.stringify(data, null, 2));
    }
  } else {
    console.log(data);
  }
}

// ---------------------------------------------------------------------------
// Recurring TODOs
// ---------------------------------------------------------------------------

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const RECURRENCE_UNITS = ['day', 'week', 'month', 'year'];
const RECURRENCE_ANCHORS = ['completion', 'fixed'];
const PRIORITIES = ['P0', 'P1', 'P2', 'P3'];

function isValidDate(s) {
  const m = DATE_RE.exec(s || '');
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

// Today (+ offset days) on this machine's calendar, as YYYY-MM-DD.
function localDate(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

function assertDateFlag(command, flag, value) {
  if (value !== undefined && value !== '' && !isValidDate(value)) {
    fail(`${command}: ${flag} must be a date (YYYY-MM-DD), got "${value}"`);
  }
}

// "every 6 months (from completion)", "every year (fixed schedule)".
function describeSchedule(r) {
  const n = Number(r.every_n);
  const every = n === 1 ? `every ${r.unit}` : `every ${n} ${r.unit}s`;
  return `${every} (${r.anchor === 'completion' ? 'from completion' : 'fixed schedule'})`;
}

function describeTodoRecurrence(todo) {
  const r = todo.recurrence;
  let line = `Repeats ${describeSchedule(r)}, ${r.last_done ? `last done ${r.last_done}` : 'not done yet'}`;
  if (r.until) line += `, until ${r.until}`;
  if (r.name !== todo.name) line += ` (rule: ${r.name})`;
  return line;
}

// "boards due 2027-01-01 [scheduled, shows up 2026-12-25]"
function describeOccurrence(t) {
  const state = t.status === 'scheduled' && t.scheduled_date
    ? `scheduled, shows up ${t.scheduled_date}`
    : t.status;
  return `${t.name} due ${t.due} [${state}]`;
}

function firstParagraph(text) {
  return String(text || '').split(/\n\s*\n/)[0].replace(/\s+/g, ' ').trim();
}

function printCompletion(verb, result) {
  console.log(`${verb}: ${result.name} -> ${result.year_month}`);
  if (result.next) console.log(`Next: ${describeOccurrence(result.next)}`);
  if (result.rule_stopped) {
    console.log('Its rule has passed its until date and is now stopped: no next occurrence.');
  }
}

// Flags -> rule columns. Empty values clear the clearable fields; numbers and
// enums are checked here so a typo fails before any network call (the
// database enforces the same rules).
function recurrenceFieldsFromArgs(args, command) {
  const fields = {};
  for (const [flag, column] of Object.entries(RECURRENCE_FIELDS)) {
    if (args[flag] === undefined) continue;
    fields[column] = args[flag] === '' ? null : args[flag];
  }
  if (fields.every_n !== undefined) {
    if (!/^\d+$/.test(fields.every_n) || Number(fields.every_n) < 1) {
      fail(`${command}: --every must be a whole number of at least 1, got "${args.every}"`);
    }
    fields.every_n = Number(fields.every_n);
  }
  if (fields.lead_days !== undefined) {
    if (!/^\d+$/.test(fields.lead_days)) {
      fail(`${command}: --lead-days must be a whole number of days (0 or more), got "${args.leadDays}"`);
    }
    fields.lead_days = Number(fields.lead_days);
  }
  if (fields.unit !== undefined && !RECURRENCE_UNITS.includes(fields.unit)) {
    fail(`${command}: --unit must be one of ${RECURRENCE_UNITS.join(', ')}, got "${fields.unit}"`);
  }
  if (fields.anchor !== undefined && !RECURRENCE_ANCHORS.includes(fields.anchor)) {
    fail(`${command}: --anchor must be completion or fixed, got "${fields.anchor}"`);
  }
  if (fields.priority !== undefined && !PRIORITIES.includes(fields.priority)) {
    fail(`${command}: --priority must be one of ${PRIORITIES.join(', ')}, got "${fields.priority}"`);
  }
  assertDateFlag(command, '--first-due', args.firstDue);
  assertDateFlag(command, '--until', args.until);
  return fields;
}

async function readNotesTemplate(args, command) {
  assertNotesFlags(args, command, { allowClear: command === 'recurrence update' });
  if (args.clear) return null;
  if (args.field === 'notes') {
    return readContentInput(args, 'notes template', command,
      'To blank the notes template deliberately, use: recurrence update <name> --field notes --clear');
  }
  return undefined;
}

function formatUpcoming(row) {
  const flags = `${row.overdue ? ' OVERDUE' : ''}${row.projected ? ' (projected)' : ''}`;
  const summary = row.summary ? ` — ${row.summary}` : '';
  const status = row.projected || !row.status ? '' : ` [${row.status}]`;
  const priority = row.priority ? ` ${row.priority}` : '';
  return `- ${row.due}${flags} ${row.name}${summary}${status}${priority}`;
}

function formatRuleLine(r) {
  let next;
  if (r.status === 'stopped') next = 'stopped';
  else if (!r.open) next = 'no open TODO';
  else next = `next due ${r.open.due || '(none)'}${r.open.due && r.open.due < localDate() ? ' (OVERDUE)' : ''}`;
  const summary = r.summary ? ` — ${r.summary}` : '';
  const area = r.area ? ` (${r.area})` : '';
  return `- **${r.name}**${summary} · ${describeSchedule(r)} · ${next} [${r.priority}]${area}`;
}

function formatHistoryLine(h) {
  const summary = firstParagraph(h.summary_text);
  return `- ${h.completion_date} ${h.outcome || 'done'}${summary ? ` — ${summary}` : ''}`;
}

function printRule(r) {
  console.log(`# ${r.name}`);
  if (r.summary) console.log(r.summary);
  const lead = Number(r.lead_days) === 0
    ? 'shows up when due'
    : `shows up ${r.lead_days} day${Number(r.lead_days) === 1 ? '' : 's'} before`;
  console.log(`Repeats ${describeSchedule(r)} from ${r.first_due}, ${lead}${r.until ? `, until ${r.until}` : ''}`);
  console.log(`Status: ${r.status}${r.stopped_at ? ` (since ${r.stopped_at})` : ''} | Priority: ${r.priority} | ` +
    `Category: ${r.category}${r.area ? ` | Area: ${r.area}` : ''}`);
  if (r.knowledge_path) console.log(`Knowledge: ${r.knowledge_path}`);
  if (r.open) {
    const overdue = r.open.due && r.open.due < localDate() ? ' (OVERDUE)' : '';
    console.log(`Next due: ${r.open.due || '(none)'}${overdue} — TODO ${r.open.name} [${r.open.status}]`);
  } else {
    console.log(r.status === 'stopped' ? 'No open TODO (the rule is stopped).' : 'No open TODO.');
  }
  if (r.history && r.history.length) {
    console.log('\nRecent completions:');
    for (const h of r.history) console.log(formatHistoryLine(h));
  } else {
    console.log('\nNot done yet.');
  }
  if (r.notes_template) console.log(`\nNotes template:\n${r.notes_template}`);
}

async function handleRecurrence(storage, action, rest, args, format) {
  if (!action || action === 'help') { showHelp('recurrence'); return; }
  const name = rest[0];
  const needName = (usage) => { if (!name) fail(`Usage: ${usage}`); };
  if (action === 'create') {
    const missing = ['name', 'summary', 'every', 'unit', 'anchor', 'firstDue']
      .filter((f) => args[f] === undefined || args[f] === '')
      .map((f) => `--${f.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`);
    if (missing.length) {
      fail(`Usage: ${FLAG_SPEC.recurrence.create.usage}\nrecurrence create: missing ${missing.join(', ')}`);
    }
    const fields = recurrenceFieldsFromArgs(args, 'recurrence create');
    const notes = await readNotesTemplate(args, 'recurrence create');
    const rule = await storage.createRecurrence({
      name: args.name,
      ...fields,
      ...(notes !== undefined ? { notes_template: notes } : {}),
      adopt: !!args.adopt,
    });
    await audit(storage, 'create', 'recurrence', rule.name, describeSchedule(rule));
    if (format === 'json') { output(rule, format); return; }
    console.log(`Created rule: ${rule.name}, ${describeSchedule(rule)}`);
    if (rule.open) console.log(`${args.adopt ? 'Adopted' : 'First'} TODO: ${describeOccurrence(rule.open)}`);
  } else if (action === 'list') {
    const rules = await storage.listRecurrences({ category: args.category, all: !!args.all });
    if (format === 'json') { output(rules, format); return; }
    if (!rules.length) { console.log('No recurrence rules.'); return; }
    for (const r of rules) console.log(formatRuleLine(r));
  } else if (action === 'get') {
    needName('recurrence get <name>');
    const rule = await storage.getRecurrence(name);
    if (!rule) fail(`Recurrence rule '${name}' not found`);
    if (format === 'json') output(rule, format);
    else printRule(rule);
  } else if (action === 'update') {
    needName(FLAG_SPEC.recurrence.update.usage);
    const fields = recurrenceFieldsFromArgs(args, 'recurrence update');
    const notes = await readNotesTemplate(args, 'recurrence update');
    if (notes !== undefined) fields.notes_template = notes;
    if (!Object.keys(fields).length && !args.recompute) {
      fail(`Usage: ${FLAG_SPEC.recurrence.update.usage}\n` +
        'Nothing to update: pass at least one rule option (see "recurrence help") or --recompute.');
    }
    const rule = await storage.updateRecurrence(name, fields, { recompute: !!args.recompute });
    await audit(storage, 'update', 'recurrence', name,
      Object.keys(fields).join(', ') + (args.recompute ? ' (recompute)' : ''));
    if (format === 'json') { output(rule, format); return; }
    console.log(`Updated rule: ${rule.name}${args.recompute ? ' (open TODO recomputed)' : ''}`);
  } else if (action === 'stop') {
    needName('recurrence stop <name>');
    const result = await storage.stopRecurrence(name);
    await audit(storage, 'stop', 'recurrence', name);
    if (format === 'json') { output(result, format); return; }
    console.log(`Stopped rule: ${name}`);
    if (result.detached_todo) {
      console.log(`'${result.detached_todo}' is now a one-off TODO: complete or delete it as usual.`);
    }
  } else if (action === 'history') {
    needName('recurrence history <name>');
    const rows = await storage.recurrenceHistory(name);
    if (format === 'json') { output(rows, format); return; }
    if (!rows.length) { console.log('Not done yet.'); return; }
    for (const h of rows) console.log(formatHistoryLine(h));
  } else {
    console.error(`Unknown recurrence action: ${action}\n`);
    showHelp('recurrence');
    process.exit(1);
  }
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

// 'todo' is set by todo complete only (the database refuses it elsewhere).
const EVENT_LIST_DEFAULT_LIMIT = 50; // storage.listEvents' default
const EVENT_SOURCES = ['email', 'capture', 'manual', 'import'];
const MAX_AMOUNT = 1e10; // amounts stay under 10 billion (the database's rule)
const AMOUNT_RE = /^-?\d+(\.\d{1,2})?$/;

const flagName = (key) => `--${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
const shortId = (id) => String(id || '').substring(0, 8);

// "$412.00", "-$5.25".
function formatMoney(n) {
  const v = Number(n);
  return `${v < 0 ? '-' : ''}$${Math.abs(v).toFixed(2)}`;
}

function parseAmount(command, name, value) {
  const text = typeof value === 'number' ? String(value) : value;
  if (typeof text !== 'string' || !AMOUNT_RE.test(text) || !Number.isFinite(Number(text))) {
    fail(`${command}: ${name} must be a number with at most 2 decimals (e.g. 412.00, or -12.50 for a credit), got "${value}"`);
  }
  if (Math.abs(Number(text)) >= MAX_AMOUNT) fail(`${command}: ${name} must be under 10 billion, got "${value}"`);
  return Number(text);
}

// A date that has already come, on this machine's calendar.
function assertPastDate(command, name, value) {
  if (typeof value !== 'string' || !isValidDate(value)) {
    fail(`${command}: ${name} must be a date (YYYY-MM-DD), got "${value}"`);
  }
  if (value > localDate()) {
    fail(`${command}: ${name} ${value} is in the future. Events record things that already happened; ` +
      'something still to do is a TODO.');
  }
}

// Check event fields (column names) before any network call: the database
// enforces the same rules, these just fail fast with the flag's name.
// nameOf(column) is how the user spelled that field (a flag or a JSON key).
function checkEventFields(fields, command, nameOf) {
  if (fields.title !== undefined) {
    fields.title = String(fields.title).trim();
    if (!fields.title) fail(`${command}: ${nameOf('title')} is blank: say what happened, written for the history.`);
  }
  for (const col of ['amount', 'paid_amount']) {
    if (fields[col] !== undefined && fields[col] !== null) fields[col] = parseAmount(command, nameOf(col), fields[col]);
  }
  for (const col of ['occurred_on', 'paid_on']) {
    if (fields[col] !== undefined && fields[col] !== null) assertPastDate(command, nameOf(col), fields[col]);
  }
  if (fields.source === 'todo') {
    fail(`${command}: ${nameOf('source')} todo is only for todo complete, which records the event with the ` +
      'completion (todo complete <name> --event-kind ... --event-title ...).');
  }
  if (fields.source !== undefined && !EVENT_SOURCES.includes(fields.source)) {
    fail(`${command}: ${nameOf('source')} must be one of ${EVENT_SOURCES.join(', ')}, got "${fields.source}"`);
  }
  if (fields.details !== undefined && fields.details !== null
      && (typeof fields.details !== 'object' || Array.isArray(fields.details))) {
    fail(`${command}: details must be a JSON object`);
  }
  const payment = ['paid_amount', 'payment_ref'].filter((c) => fields[c] !== undefined && fields[c] !== null);
  if (payment.length && !fields.paid_on) {
    fail(`${command}: ${payment.map(nameOf).join(' and ')} ${payment.length === 1 ? 'needs' : 'need'} ` +
      `${nameOf('paid_on')} (the date it was paid).`);
  }
  return fields;
}

// One JSON object of event fields from a UTF-8 file, with only `allowed` keys.
async function readEventFile(file, command, flag, allowed) {
  const text = await readContentInput({ file }, 'event', command);
  let obj;
  try {
    obj = JSON.parse(text);
  } catch (err) {
    fail(`${command}: ${flag} ${file} is not valid JSON (${err.message})`);
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    fail(`${command}: ${flag} ${file} must hold one JSON object of event fields`);
  }
  const unknown = Object.keys(obj).filter((k) => !allowed.includes(k));
  if (unknown.length) {
    fail(`${command}: Unknown event field "${unknown[0]}" in ${flag} (allowed: ${allowed.join(', ')})`);
  }
  // null means "not given", as a missing key does.
  for (const key of Object.keys(obj)) if (obj[key] === null) delete obj[key];
  return obj;
}

// The event fields given as flags, by column.
function eventFieldsFromFlags(args, flagMap) {
  const fields = {};
  for (const [flag, column] of Object.entries(flagMap)) {
    if (args[flag] !== undefined && args[flag] !== '') fields[column] = args[flag];
  }
  return fields;
}

const flagNamer = (flagMap) => {
  const byColumn = Object.fromEntries(Object.entries(flagMap).map(([flag, col]) => [col, flagName(flag)]));
  return (col) => byColumn[col] || col;
};

// The event `todo complete` should record, or undefined. completionDate is
// what the event date defaults to (the database does the defaulting).
async function completionEventFromArgs(args, completionDate) {
  const command = 'todo complete';
  const given = Object.keys(COMPLETION_EVENT_FLAGS).filter((f) => args[f] !== undefined);
  let event;
  let nameOf;
  if (args.eventFile !== undefined) {
    if (given.length) {
      fail(`${command}: --event-file and ${given.map(flagName).join(', ')} are mutually exclusive: ` +
        'put every event field in the file.');
    }
    event = await readEventFile(args.eventFile, command, '--event-file', COMPLETION_EVENT_FILE_FIELDS);
    if (!event.kind || !event.title) fail(`${command}: --event-file needs kind and title`);
    nameOf = (col) => col;
  } else if (given.length) {
    if (args.eventKind === undefined) {
      const missing = ['--event-kind', ...(args.eventTitle === undefined ? ['--event-title'] : [])].join(' and ');
      const one = given.length === 1;
      fail(`${command}: ${given.map(flagName).join(', ')} ${one ? 'describes' : 'describe'} an event and ` +
        `${one ? 'needs' : 'need'} ${missing}. See "event help" for when an event is worth recording.`);
    }
    if (args.eventTitle === undefined) {
      fail(`${command}: --event-kind needs --event-title: what happened, written for the history ` +
        '(not the TODO\'s name).');
    }
    event = eventFieldsFromFlags(args, COMPLETION_EVENT_FLAGS);
    nameOf = flagNamer(COMPLETION_EVENT_FLAGS);
  } else {
    return undefined;
  }
  checkEventFields(event, command, nameOf);
  if (event.occurred_on === undefined && completionDate > localDate()) {
    fail(`${command}: --date ${completionDate} is in the future, and the event would be dated then. ` +
      'Events record things that already happened.');
  }
  return event;
}

async function resolveEventArg(storage, id) {
  const resolved = await storage.resolveEventId(id);
  if (!resolved) fail(`Event '${id}' not found`);
  return resolved;
}

// "- 2026-11-20 job  Replaced pump · Bright Plumbing · LCU-20S · $412.00 (paid 2026-12-01) [0f8e2c1a]"
function formatEventLine(ev) {
  const money = [
    ev.amount !== null && ev.amount !== undefined ? formatMoney(ev.amount) : '',
    ev.paid_on ? `(paid ${ev.paid_on})` : '',
  ].filter(Boolean).join(' ');
  const parts = [ev.title, ev.vendor, ev.asset, money].filter(Boolean).join(' · ');
  return `- ${ev.occurred_on} ${ev.kind}  ${parts} [${shortId(ev.id)}]`;
}

function printEvent(ev) {
  const has = (v) => v !== null && v !== undefined && v !== '';
  console.log(`# ${ev.title}`);
  console.log(`Kind: ${ev.kind} | Date: ${ev.occurred_on} | ID: ${ev.id}`);
  if (has(ev.vendor)) console.log(`Vendor: ${ev.vendor}`);
  if (has(ev.asset)) console.log(`Asset: ${ev.asset}`);
  const cost = [has(ev.amount) ? `Amount: ${formatMoney(ev.amount)}` : '', has(ev.reference) ? `Reference: ${ev.reference}` : '']
    .filter(Boolean).join(' | ');
  if (cost) console.log(cost);
  if (ev.paid_on) {
    console.log(`Paid: ${ev.paid_on}${has(ev.paid_amount) ? `, ${formatMoney(ev.paid_amount)}` : ''}` +
      `${has(ev.payment_ref) ? ` (${ev.payment_ref})` : ''}`);
  } else if (has(ev.amount)) {
    console.log('Not paid');
  }
  if (has(ev.knowledge_path)) console.log(`Knowledge: ${ev.knowledge_path}`);
  if (has(ev.storage_path)) console.log(`File: ${ev.storage_path}`);
  if (ev.source && (ev.source !== 'manual' || has(ev.source_ref))) {
    console.log(`Source: ${ev.source}${has(ev.source_ref) ? ` ${ev.source_ref}` : ''}`);
  }
  if (ev.details && Object.keys(ev.details).length) console.log(`Details: ${JSON.stringify(ev.details)}`);
  for (const a of ev.archive || []) console.log(`Completed TODO: ${a.todo_name} (${a.completion_date})`);
  for (const t of ev.follow_ups || []) {
    console.log(`Follow-up TODO: ${t.name} [${t.status}]${t.due ? ` due ${t.due}` : ''}`);
  }
  for (const a of ev.completed_follow_ups || []) console.log(`Follow-up TODO: ${a.todo_name} [done ${a.completion_date}]`);
  if (has(ev.notes)) console.log(`\n${ev.notes}`);
}

async function handleEvent(storage, action, rest, args, format) {
  if (!action || action === 'help') { showHelp('event'); return; }
  const id = rest[0];
  const needId = (usage) => { if (!id) fail(`Usage: ${usage}`); };
  if (action === 'record') {
    const command = 'event record';
    let fields;
    let nameOf;
    if (args.file !== undefined) {
      const given = Object.keys(EVENT_RECORD_FLAGS).filter((f) => args[f] !== undefined);
      if (given.length) {
        fail(`${command}: --file and ${given.map(flagName).join(', ')} are mutually exclusive: ` +
          'put every field in the file.');
      }
      fields = await readEventFile(args.file, command, '--file', EVENT_FILE_FIELDS);
      nameOf = (col) => col;
    } else {
      fields = eventFieldsFromFlags(args, EVENT_RECORD_FLAGS);
      nameOf = flagNamer(EVENT_RECORD_FLAGS);
    }
    const missing = ['kind', 'title'].filter((c) => !fields[c]).map(nameOf);
    if (missing.length) fail(`Usage: ${FLAG_SPEC.event.record.usage}\n${command}: missing ${missing.join(', ')}`);
    if (fields.occurred_on === undefined || fields.occurred_on === null) fields.occurred_on = localDate();
    checkEventFields(fields, command, nameOf);
    const ev = await storage.recordEvent(fields);
    await audit(storage, 'record', 'event', ev.id, `${ev.kind}: ${ev.title}`);
    if (format === 'json') { output(ev, format); return; }
    console.log(`Recorded: ${ev.kind} ${ev.occurred_on} ${ev.title} [${shortId(ev.id)}]`);
  } else if (action === 'list') {
    const command = 'event list';
    if (args.until === '') fail(`${command}: --until requires a non-empty value`);
    assertDateFlag(command, '--since', args.since);
    assertDateFlag(command, '--until', args.until);
    if (args.since && args.until && args.since > args.until) {
      fail(`${command}: --since ${args.since} is after --until ${args.until}`);
    }
    const filters = {};
    for (const key of ['kind', 'since', 'until', 'vendor', 'asset']) {
      if (args[key] !== undefined) filters[key] = args[key];
    }
    if (args.limit !== undefined) {
      if (!/^\d+$/.test(args.limit) || Number(args.limit) < 1) {
        fail(`${command}: --limit must be a whole number of at least 1, got "${args.limit}"`);
      }
      filters.limit = Number(args.limit);
    }
    const events = await storage.listEvents(filters);
    if (format === 'json') { output(events, format); return; }
    if (!events.length) { console.log('No events.'); return; }
    for (const ev of events) console.log(formatEventLine(ev));
    const limit = filters.limit || EVENT_LIST_DEFAULT_LIMIT;
    if (events.length >= limit) {
      console.log(`(Showing the newest ${limit} events: use --limit or --since for more.)`);
    }
  } else if (action === 'get') {
    needId(FLAG_SPEC.event.get.usage);
    const ev = await storage.getEvent(await resolveEventArg(storage, id));
    if (!ev) fail(`Event '${id}' not found`);
    if (format === 'json') output(ev, format);
    else printEvent(ev);
  } else if (action === 'pay') {
    const command = 'event pay';
    needId(FLAG_SPEC.event.pay.usage);
    const fieldFlags = ['paidOn', 'paidAmount', 'paymentRef'].filter((f) => args[f] !== undefined);
    if (args.clear && fieldFlags.length) {
      fail(`${command}: --clear removes the payment, so it can't be combined with ${fieldFlags.map(flagName).join(', ')}`);
    }
    if (args.paidOn !== undefined) assertPastDate(command, '--paid-on', args.paidOn);
    const paidAmount = args.paidAmount !== undefined ? parseAmount(command, '--paid-amount', args.paidAmount) : undefined;
    const eventId = await resolveEventArg(storage, id);
    const ev = await storage.getEvent(eventId);
    if (!ev) fail(`Event '${id}' not found`);
    let changes;
    if (args.clear) {
      if (!ev.paid_on && ev.paid_amount == null && ev.payment_ref == null) {
        fail(`${command}: "${ev.title}" isn't paid: nothing to clear.`);
      }
      changes = { paid_on: null, paid_amount: null, payment_ref: null };
    } else if (ev.paid_on) {
      // A correction: change only what was given.
      if (!fieldFlags.length) {
        fail(`${command}: "${ev.title}" is already paid on ${ev.paid_on}. Pass --paid-on, --paid-amount or ` +
          '--payment-ref to correct it, or --clear to remove the payment.');
      }
      changes = {};
      if (args.paidOn !== undefined) changes.paid_on = args.paidOn;
      if (paidAmount !== undefined) changes.paid_amount = paidAmount;
      if (args.paymentRef !== undefined) changes.payment_ref = args.paymentRef;
    } else {
      changes = { paid_on: args.paidOn || localDate() };
      const amount = paidAmount !== undefined ? paidAmount : ev.amount;
      if (amount !== null && amount !== undefined) changes.paid_amount = Number(amount);
      if (args.paymentRef !== undefined) changes.payment_ref = args.paymentRef;
    }
    const paid = await storage.payEvent(eventId, changes);
    await audit(storage, 'pay', 'event', eventId, args.clear ? 'cleared' : Object.keys(changes).join(', '));
    if (format === 'json') { output(paid, format); return; }
    if (args.clear) {
      console.log(`Cleared the payment of: ${paid.title} [${shortId(eventId)}]`);
    } else {
      const amount = paid.paid_amount !== null && paid.paid_amount !== undefined ? `, ${formatMoney(paid.paid_amount)}` : '';
      console.log(`Paid: ${paid.title} on ${paid.paid_on}${amount} [${shortId(eventId)}]`);
    }
  } else if (action === 'delete') {
    needId(FLAG_SPEC.event.delete.usage);
    const result = await storage.deleteEvent(await resolveEventArg(storage, id));
    await audit(storage, 'delete', 'event', result.id, result.title);
    if (format === 'json') { output(result, format); return; }
    console.log(`Deleted event: ${result.title} [${shortId(result.id)}]`);
  } else if (action === 'kinds') {
    const kinds = await storage.listEventKinds();
    if (format === 'json') { output(kinds, format); return; }
    for (const k of kinds) console.log(`- ${k.kind} — ${k.description}`);
  } else {
    console.error(`Unknown event action: ${action}\n`);
    showHelp('event');
    process.exit(1);
  }
}

async function readJobFields(args, command) {
  if (args.prompt !== undefined && args.file !== undefined) {
    console.error(`${command}: --prompt and --file are mutually exclusive — pass exactly one prompt source.`);
    process.exit(1);
  }
  if (args.enable && args.disable) {
    console.error(`${command}: --enable and --disable are mutually exclusive.`);
    process.exit(1);
  }
  let fields;
  try {
    fields = jobCommands.jobFieldsFromArgs(args);
  } catch (err) {
    console.error(`${command}: ${err.message}`);
    process.exit(1);
  }
  if (args.file !== undefined) fields.prompt = await readContentInput(args, 'prompt', command);
  return fields;
}

async function handleJob(storage, action, rest, args, format) {
  if (!action || action === 'help') { showHelp('job'); return; }
  const name = rest[0];
  if (action === 'list') {
    const jobs = await storage.listJobs();
    if (format === 'json') { output(jobs, format); return; }
    if (!jobs.length) { console.log('No scheduled jobs.'); return; }
    const now = new Date();
    for (const j of jobs) console.log(jobCommands.formatJobLine(j, now));
  } else if (action === 'get') {
    if (!name) { console.error('Usage: job get <name>'); process.exit(1); }
    const job = await storage.getJob(name);
    if (!job) { console.error(`Job '${name}' not found`); process.exit(1); }
    if (format === 'json') output(job, format);
    else console.log(jobCommands.formatJobDetail(job));
  } else if (action === 'create') {
    if (!args.name) {
      console.error('Usage: job create --name <name> --kind command|agent --trigger schedule|capacity [options]');
      process.exit(1);
    }
    const fields = await readJobFields(args, 'job create');
    const job = await storage.createJob({ name: args.name, ...fields });
    if (format === 'json') output(job, format);
    else console.log(`Created job: ${job.name} [${job.kind}, ${job.trigger}]${job.enabled ? '' : ' (disabled)'}`);
  } else if (action === 'update') {
    if (!name) { console.error('Usage: job update <name> --<field> <value> [...]'); process.exit(1); }
    const fields = await readJobFields(args, 'job update');
    if (!Object.keys(fields).length) {
      console.error(
        'Usage: job update <name> --<field> <value> [...]\n' +
        'Nothing to update: pass at least one job option, --enable or --disable (see "job help").',
      );
      process.exit(1);
    }
    const job = await storage.updateJob(name, fields);
    if (format === 'json') output(job, format);
    else console.log(`Updated job: ${job.name}${job.enabled ? '' : ' (disabled)'}`);
  } else if (action === 'delete') {
    if (!name) { console.error('Usage: job delete <name>'); process.exit(1); }
    await storage.deleteJob(name);
    console.log(`Deleted job: ${name}`);
  } else if (action === 'run') {
    const selectors = [name, args.trigger, args.all].filter((v) => v !== undefined);
    if (selectors.length !== 1) {
      console.error(
        'Usage: job run <name> | --trigger schedule|capacity | --all [--now]\n' +
        (selectors.length ? 'Pass exactly one of: a job name, --trigger, or --all.' : 'Say which jobs to run.'),
      );
      process.exit(1);
    }
    const { TRIGGERS } = require('./scheduler');
    if (args.trigger !== undefined && !TRIGGERS.includes(args.trigger)) {
      console.error(`job run: --trigger must be one of: ${TRIGGERS.join(', ')} (got "${args.trigger}")`);
      process.exit(1);
    }
    const request = name ? { names: [name] } : args.trigger ? { trigger: args.trigger } : { all: true };
    const names = await storage.requestJobRuns(request);
    const kicked = names.length && args.now ? require('./scheduler-host').startNow() : null;
    if (format === 'json') { output({ queued: names, started: kicked ? kicked.started : false }, format); return; }
    if (!names.length) { console.log('No enabled jobs matched — nothing queued.'); return; }
    console.log(`Queued for the next scheduler tick: ${names.join(', ')}`);
    if (kicked && kicked.started) {
      console.log('Scheduler started — runs begin now (scheduler status / job runs to follow).');
    } else if (kicked) {
      console.log(`Could not start the scheduler now (${kicked.reason}); the next timer tick (<=15 min) will run them.`);
    } else {
      console.log('They run on the next timer tick (<=15 min). Add --now on the scheduler host to start immediately.');
    }
  } else if (action === 'runs') {
    let limit = 20;
    if (args.limit !== undefined) {
      if (!/^\d+$/.test(args.limit) || Number(args.limit) < 1) {
        console.error(`job runs: --limit must be a positive whole number (got "${args.limit}")`);
        process.exit(1);
      }
      limit = Number(args.limit);
    }
    const runs = await storage.listJobRuns({ jobName: name, limit });
    if (format === 'json') { output(runs, format); return; }
    if (!runs.length) { console.log('No runs yet.'); return; }
    for (const r of runs) console.log(jobCommands.formatRun(r));
  } else if (action === 'reports') {
    if (args.since !== undefined && Number.isNaN(Date.parse(args.since))) {
      console.error(`job reports: --since must be a date/time (e.g. 2026-10-17 or 2026-10-17T08:00:00Z), got "${args.since}"`);
      process.exit(1);
    }
    let limit = 20;
    if (args.limit !== undefined) {
      if (!/^\d+$/.test(args.limit) || Number(args.limit) < 1) {
        console.error(`job reports: --limit must be a positive whole number (got "${args.limit}")`);
        process.exit(1);
      }
      limit = Number(args.limit);
    }
    const reports = await storage.listReports({ since: args.since, jobName: args.job, limit });
    if (format === 'json') { output(reports, format); return; }
    if (!reports.length) { console.log('No reports.'); return; }
    for (const r of reports) console.log(jobCommands.formatReport(r));
  } else if (action === 'log-event') {
    if (!process.env.BRAINY_RUN_ID) {
      console.error('job log-event: only valid inside a scheduled job run (BRAINY_RUN_ID is not set).');
      process.exit(1);
    }
    const runId = process.env.BRAINY_RUN_ID;
    const jobName = process.env.BRAINY_JOB_NAME || null;
    if (args.file !== undefined) {
      if (args.action !== undefined || args.type !== undefined || args.target !== undefined || args.detail !== undefined) {
        console.error('job log-event: pass either --file or --action/--type/--target, not both.');
        process.exit(1);
      }
      let entries;
      try {
        entries = JSON.parse(fs.readFileSync(args.file, 'utf8'));
      } catch (err) {
        console.error(`job log-event: --file ${args.file} is not readable JSON — ${err.message}`);
        process.exit(1);
      }
      if (!Array.isArray(entries) || !entries.length) {
        console.error('job log-event: --file must contain a non-empty JSON array of {action, type, target, detail?}');
        process.exit(1);
      }
      const bad = entries
        .map((e, i) => (e && e.action && e.type && e.target ? null : i + 1))
        .filter(Boolean);
      if (bad.length) {
        console.error(`job log-event: entry ${bad.join(', ')} is missing action, type or target — nothing was logged.`);
        process.exit(1);
      }
      await storage.recordRunEvents(entries.map((e) => ({
        runId, jobName, action: e.action, targetType: e.type, target: e.target, detail: e.detail || null,
      })));
      console.log(`Logged ${entries.length} events`);
      return;
    }
    if (!args.action || !args.type || !args.target) {
      console.error('Usage: job log-event --action <a> --type <t> --target <x> [--detail <d>] | --file <events.json>');
      process.exit(1);
    }
    await storage.recordRunEvent({
      runId: process.env.BRAINY_RUN_ID,
      jobName: process.env.BRAINY_JOB_NAME || null,
      action: args.action,
      targetType: args.type,
      target: args.target,
      detail: args.detail || null,
    });
    console.log(`Logged: ${args.action} ${args.type} ${args.target}`);
  } else {
    console.error(`Unknown job action: ${action}\n`);
    showHelp('job');
    process.exit(1);
  }
}

async function handleScheduler(storage, action, args, format) {
  if (!action || action === 'help') { showHelp('scheduler'); return; }
  const host = require('./scheduler-host');
  if (action === 'tick') {
    const result = await host.tick(storage);
    if (format === 'json') { output(result, format); return; }
    if (result.skipped) { console.log(`Tick skipped: ${result.skipped}`); return; }
    if (!result.ran.length) console.log('Nothing due.');
    for (const r of result.ran) console.log(`${r.name} (${r.reason}): ${r.status}`);
    if (result.usage_error) console.log(`Usage unavailable: ${result.usage_error}`);
    for (const s of result.starved) {
      console.log(`STARVED: ${s.name} — ${s.hours_since_success}h since last success (limit ${s.threshold_hours}h)`);
    }
  } else if (action === 'status') {
    const report = await host.status(storage);
    if (format === 'json') { output(report, format); return; }
    console.log(`Last tick: ${jobCommands.fmtTime(report.last_tick_at)}${report.host ? ` on ${report.host}` : ''}`);
    console.log(report.usage_error ? `Usage: unavailable (${report.usage_error})` : jobCommands.formatUsage(report.usage));
    const waitingBy = Object.fromEntries(report.waiting.map((w) => [w.name, w.reason]));
    const runBy = Object.fromEntries(report.would_run.map((r) => [r.name, r.reason]));
    if (!report.jobs.length) console.log('No scheduled jobs.');
    for (const j of report.jobs) {
      const note = runBy[j.name] ? `would run now (${runBy[j.name]})` : waitingBy[j.name];
      console.log(jobCommands.formatJobLine(j, new Date(report.now), note));
    }
  } else {
    console.error(`Unknown scheduler action: ${action}\n`);
    showHelp('scheduler');
    process.exit(1);
  }
}

// PostgREST couldn't find an events function, table or column: the code was
// pushed before setup.sql was run on the database.
function isSchemaBehind(err) {
  if (!err || !['PGRST202', 'PGRST204', 'PGRST205', '42P01', '42703'].includes(err.code)) return false;
  return /brainy_event|p_event|event_id/.test(`${err.message || ''} ${err.details || ''} ${err.hint || ''}`);
}

async function main() {
  const { args, positional, rawFlags } = parseArgs(process.argv.slice(2));
  const [resource, action, ...rest] = positional;
  const storage = getStorage();
  const format = args.format;

  // Help short-circuit: a `--help`/`-h` flag anywhere, an explicit `help`
  // action, or a missing resource shows the relevant help and exits 0 BEFORE
  // any storage/network call — so e.g. `todo create --help` never mutates data.
  try {
    if (!resource || resource === 'help') {
      showHelp('main');
      return;
    }
    if (args.help) {
      showHelp(KNOWN_RESOURCES.includes(resource) ? resource : 'main');
      return;
    }

    assertNoShortFlags(positional);
    const spec = flagSpecFor(resource, action, rest);
    const command = commandLabel(resource, action, rest);
    // No spec means an unrecognised resource/action: leave it to the
    // dispatcher's own "Unknown <x> action" error, which is the more useful one.
    if (spec) {
      validateFlags(spec, resource, command, args, rawFlags);
      validateFlagArity(resource, command, args, rawFlags);
      validatePositionals(spec, resource, command, positional);
      validateFormat(resource, command, args);
    }

    if (resource === 'todo') {
      if (!action || action === 'help') { showHelp('todo'); return; }
      if (action === 'list') {
        const status = args.status || (args.all ? undefined : 'active');
        const result = await storage.listTodos(status);
        output(result, format);
      } else if (action === 'get') {
        const name = rest[0] || args.name;
        if (!name) { console.error('Usage: todo get <name>'); process.exit(1); }
        const result = await storage.getTodo(name);
        if (!result) { console.error(`TODO '${name}' not found`); process.exit(1); }
        if (typeof args.out === 'string') {
          writeOutFile(args.out, result.notes || '', 'todo get');
          if (format === 'json') { output({ name, file: args.out }, format); return; }
          console.log(
            `Wrote the notes of '${name}' to ${args.out}. Edit the file, then:\n` +
            `  node backend/cli.js todo update ${name} --field notes --file ${args.out}`,
          );
          return;
        }
        output(result, format);
      } else if (action === 'create') {
        if (!args.name) {
          console.error('Usage: todo create --name <name> --summary <summary> [options]');
          process.exit(1);
        }
        assertNotesFlags(args, 'todo create');
        const fields = {
          name: args.name,
          summary: args.summary || '',
          status: args.status,
          priority: args.priority,
          category: args.category,
          due: args.due,
          scheduled_date: args.scheduledDate,
          blocked_by: args.blockedBy,
          notes: await readNotesInput(args, 'todo create'),
        };
        if (args.eventId === '') fail('todo create: --event-id requires a non-empty value (there is no link to clear yet)');
        if (args.eventId) fields.event_id = await resolveEventArg(storage, args.eventId);
        const result = await storage.createTodo(fields);
        await audit(storage, 'create', 'todo', result.name, args.summary);
        if (format === 'json') {
          output(result, format);
        } else {
          console.log(`Created: ${result.name} [${result.status}]`);
        }
      } else if (action === 'update') {
        const name = rest[0] || args.name;
        if (!name) { console.error('Usage: todo update <name> --<field> <value> [...]'); process.exit(1); }
        if (!UPDATE_FIELD_FLAGS.some((f) => args[f] !== undefined)) {
          console.error(
            `Usage: todo update <name> --<field> <value> [...]\n` +
            `Nothing to update: no field flag was given, so this would be a no-op write ` +
            `reported as success. Pass at least one of ` +
            `--summary/--status/--priority/--category/--due/--scheduled-date/--blocked-by/--event-id, ` +
            `or --field notes with --file/--stdin/--clear.`,
          );
          process.exit(1);
        }
        assertNotesFlags(args, 'todo update', { allowClear: true });
        if (args.append && (args.clear || (args.file === undefined && args.stdin === undefined))) {
          console.error(
            'todo update: --append adds to the notes and needs content: --field notes --append --file <path>.\n' +
            '(--append with --clear is contradictory.)',
          );
          process.exit(1);
        }
        const changes = {};
        if (args.summary !== undefined) changes.summary = args.summary;
        if (args.status) changes.status = args.status;
        if (args.priority) changes.priority = args.priority;
        if (args.category) changes.category = args.category;
        if (args.due !== undefined) changes.due = args.due || null;
        if (args.scheduledDate !== undefined) changes.scheduled_date = args.scheduledDate || null;
        if (args.blockedBy !== undefined) changes.blocked_by = args.blockedBy || null;
        if (args.eventId !== undefined) {
          changes.event_id = args.eventId === '' ? null : await resolveEventArg(storage, args.eventId);
        }
        const notes = await readNotesInput(args, 'todo update');
        if (notes !== undefined && args.append) {
          // Append without making the caller re-send (and risk mangling) the existing body.
          const current = await storage.getTodo(name);
          if (!current) { console.error(`TODO '${name}' not found`); process.exit(1); }
          changes.notes = current.notes ? `${current.notes.replace(/\s+$/, '')}\n\n${notes}` : notes;
        } else if (notes !== undefined) {
          changes.notes = notes;
        }
        const result = await storage.updateTodo(name, changes);
        await audit(storage, 'update', 'todo', name, Object.keys(changes).join(', ') + (args.append ? ' (append)' : ''));
        console.log(`Updated: ${result.name} [${result.status}]`);
      } else if (action === 'delete') {
        const name = rest[0] || args.name;
        if (!name) { console.error('Usage: todo delete <name>'); process.exit(1); }
        await storage.deleteTodo(name);
        await audit(storage, 'delete', 'todo', name);
        console.log(`Deleted: ${name}`);
      } else if (action === 'collateral') {
        const [subAction, ...subRest] = rest;
        if (subAction === 'list') {
          const name = subRest[0];
          if (!name) { console.error('Usage: todo collateral list <name>'); process.exit(1); }
          const result = await storage.listCollateral(name);
          if (format === 'json') {
            output(result, format);
          } else {
            for (const c of result) {
              console.log(`- ${c.filename} (${c.content_type}) [${c.is_text ? 'text' : 'binary'}]`);
            }
          }
        } else if (subAction === 'add') {
          const name = subRest[0];
          const filepath = subRest[1];
          if (!name || !filepath) { console.error('Usage: todo collateral add <name> <filepath> [--replace]'); process.exit(1); }
          const result = await storage.addCollateral(name, filepath, { replace: !!args.replace });
          await audit(storage, 'add collateral', 'todo', name, result.filename);
          const verb = result.replaced ? 'Replaced' : 'Added';
          console.log(`${verb}: ${result.filename} (${result.content_type}) [${result.is_text ? 'text' : 'binary'}]`);
        } else if (subAction === 'remove') {
          const name = subRest[0];
          const filename = subRest[1];
          if (!name || !filename) { console.error('Usage: todo collateral remove <name> <filename>'); process.exit(1); }
          const result = await storage.removeCollateral(name, filename);
          await audit(storage, 'remove collateral', 'todo', name, filename);
          console.log(`Removed: ${result.filename}`);
        } else if (subAction === 'get') {
          const name = subRest[0];
          const filename = subRest[1];
          if (!name || !filename) { console.error('Usage: todo collateral get <name> <filename>'); process.exit(1); }
          const result = await storage.getCollateral(name, filename);
          if (format === 'json') {
            output(result, format);
          } else if (result.text_content !== undefined) {
            console.log(result.text_content);
          } else {
            console.log(`${result.filename} (${result.content_type}): ${result.url}`);
          }
        } else {
          console.error(`Unknown collateral action: ${subAction}`);
          process.exit(1);
        }
      } else if (action === 'archive') {
        const name = rest[0] || args.name;
        if (!name) { console.error('Usage: todo archive <name> --summary-text "<text>"'); process.exit(1); }
        // Archiving deletes the todo row and keeps only the summary, so an
        // archive with no summary throws away everything the record was worth.
        if (!args.summaryText) {
          console.error(
            `Usage: todo archive <name> --summary-text "<text>" [--completion-date <YYYY-MM-DD>]\n` +
            `--summary-text is required: archiving removes the TODO and keeps only this summary.`,
          );
          process.exit(1);
        }
        assertDateFlag('todo archive', '--completion-date', args.completionDate);
        // An alias for complete: one database transaction, which also creates
        // a recurring TODO's next occurrence.
        const result = await storage.completeTodo(name, {
          summaryText: args.summaryText,
          // Local today, not the database's UTC current_date.
          completionDate: args.completionDate || localDate(),
          outcome: 'done',
        });
        await audit(storage, 'archive', 'todo', name, args.summaryText);
        if (format === 'json') output(result, format);
        else printCompletion('Archived', result);
      } else if (action === 'complete' || action === 'skip') {
        const name = rest[0] || args.name;
        if (!name) { console.error(`Usage: ${FLAG_SPEC.todo[action].usage}`); process.exit(1); }
        assertDateFlag('todo complete', '--date', args.date);
        const outcome = action === 'skip' ? 'skipped' : 'done';
        // The date is local today unless given: the database's current_date
        // is UTC, already tomorrow on a Pacific evening.
        const completionDate = (action === 'complete' && args.date) || localDate();
        const event = action === 'complete' ? await completionEventFromArgs(args, completionDate) : undefined;
        const options = { completionDate, summaryText: args.summaryText, outcome };
        if (event) options.event = event;
        const result = await storage.completeTodo(name, options);
        await audit(storage, action, 'todo', name, args.summaryText);
        if (result.event_id) await audit(storage, 'record', 'event', result.event_id, `${event.kind}: ${event.title}`);
        if (format === 'json') { output(result, format); return; }
        printCompletion(action === 'skip' ? 'Skipped' : 'Completed', result);
        if (result.event_id) console.log(`Event: ${event.kind} "${event.title}" [${shortId(result.event_id)}]`);
      } else if (action === 'upcoming') {
        let from = null;
        let to;
        if (args.days !== undefined) {
          if (args.from !== undefined || args.to !== undefined) {
            fail('todo upcoming: use either --days or --from/--to, not both.');
          }
          if (!/^\d+$/.test(args.days) || Number(args.days) < 1) {
            fail(`todo upcoming: --days must be a whole number of at least 1, got "${args.days}"`);
          }
          to = localDate(Number(args.days));
        } else if (args.from !== undefined || args.to !== undefined) {
          assertDateFlag('todo upcoming', '--from', args.from);
          assertDateFlag('todo upcoming', '--to', args.to);
          if (args.to === undefined) fail('todo upcoming: --from needs --to (or use --days <n>).');
          if (args.from !== undefined && args.from > args.to) {
            fail(`todo upcoming: --from ${args.from} is after --to ${args.to}`);
          }
          from = args.from === undefined ? null : args.from;
          to = args.to;
        } else {
          to = localDate(30);
        }
        const rows = await storage.upcoming({ from, to, category: args.category });
        if (format === 'json') { output(rows, format); return; }
        if (!rows.length) { console.log('Nothing due.'); return; }
        for (const row of rows) console.log(formatUpcoming(row));
      } else {
        console.error(`Unknown todo action: ${action}\n`);
        showHelp('todo');
        process.exit(1);
      }
    } else if (resource === 'capture') {
      if (!action || action === 'help') { showHelp('capture'); return; }
      if (action === 'list') {
        const all = args.all || undefined;
        const result = await captureService.listCapturesWithMedia(all);
        output(result, format);
      } else if (action === 'get') {
        const id = rest[0];
        if (!id) { console.error('Usage: capture get <id>'); process.exit(1); }
        const result = await captureService.getCapture(id);
        if (!result) { console.error(`Capture '${id}' not found`); process.exit(1); }
        output(result, format);
      } else if (action === 'media') {
        const id = rest[0];
        if (!id) { console.error('Usage: capture media <capture_id>'); process.exit(1); }
        const result = await captureService.getCaptureMediaUrls(id);
        if (result === null) { console.error(`Capture '${id}' not found`); process.exit(1); }
        if (!result.length) { console.log('No media attached to this capture.'); return; }
        if (format === 'json') {
          console.log(JSON.stringify(result, null, 2));
        } else {
          for (const m of result) {
            console.log(`${m.filename} (${m.content_type}): ${m.url}`);
          }
        }
      } else if (action === 'process') {
        const id = rest[0];
        if (!id) { console.error('Usage: capture process <id>'); process.exit(1); }
        const result = await captureService.processCapture(id);
        await audit(storage, 'process', 'capture', result.id || id);
        if (format === 'json') {
          output(result, format);
        } else {
          console.log(`Processed: ${result.id}`);
        }
      } else if (action === 'delete') {
        const id = rest[0];
        if (!id) { console.error('Usage: capture delete <id>'); process.exit(1); }
        const result = await captureService.deleteCapture(id);
        if (result === null) { console.error(`Capture '${id}' not found`); process.exit(1); }
        await audit(storage, 'delete', 'capture', result.id || id);
        console.log(`Deleted: ${result.id}`);
      } else if (action === 'pending') {
        const pending = await captureService.listCapturesWithMedia(undefined);
        console.log(`${pending.length} unprocessed capture${pending.length === 1 ? '' : 's'}`);
        if (!pending.length) process.exit(10);
      } else {
        console.error(`Unknown capture action: ${action}\n`);
        showHelp('capture');
        process.exit(1);
      }
    } else if (resource === 'knowledge') {
      if (!action || action === 'help') { showHelp('knowledge'); return; }
      if (action === 'list') {
        const result = await storage.listKnowledge(args.prefix || undefined);
        output(result, format);
      } else if (action === 'get') {
        const kPath = rest[0] || args.path;
        if (!kPath) { console.error('Usage: knowledge get <path>'); process.exit(1); }
        const result = await storage.getKnowledge(kPath);
        if (!result) { console.error(`Knowledge '${kPath}' not found`); process.exit(1); }
        if (typeof args.out === 'string') {
          // The edit round trip: exact body to a file, plus the version to hand
          // back so a stale write is refused instead of clobbering a newer edit.
          writeOutFile(args.out, result.content || '', 'knowledge get');
          if (format === 'json') {
            output({ path: kPath, file: args.out, version: result.version || null }, format);
            return;
          }
          const guard = result.version ? ` --if-version ${result.version}` : '';
          console.log(
            `Wrote '${kPath}' to ${args.out} (version ${result.version || 'unknown'}). Edit the file, then:\n` +
            `  node backend/cli.js knowledge upsert ${kPath} --file ${args.out}${guard}`,
          );
          return;
        }
        const attachments = ((await storage.listKnowledgeAttachments(kPath)) || []).map((a) => a.filename);
        if (format === 'json') {
          output({ ...result, attachments }, format);
        } else {
          output(result, format);
          if (attachments.length) console.log(`\nAttachments: ${attachments.join(', ')}`);
        }
      } else if (action === 'search') {
        const text = rest.join(' ').trim();
        if (!text) {
          console.error(
            'knowledge search: give the text to search for\n' +
            'Usage: knowledge search <text> [--prefix <path>] [--limit <n>]',
          );
          process.exit(1);
        }
        // Every word becomes three ilike conditions in the request URL, so an
        // oversized query fails at the proxy with an unreadable HTML error.
        const wordCount = text.split(/\s+/).length;
        if (wordCount > KNOWLEDGE_SEARCH_MAX_WORDS) {
          console.error(`knowledge search: too many words (${wordCount}; at most ${KNOWLEDGE_SEARCH_MAX_WORDS}). Search for the few most distinctive words.`);
          process.exit(1);
        }
        if (text.length > KNOWLEDGE_SEARCH_MAX_CHARS) {
          console.error(`knowledge search: query too long (${text.length} characters; at most ${KNOWLEDGE_SEARCH_MAX_CHARS}). Search for the few most distinctive words.`);
          process.exit(1);
        }
        let limit;
        if (args.limit !== undefined) {
          if (!/^\d+$/.test(args.limit) || !Number.isSafeInteger(Number(args.limit)) || Number(args.limit) < 1) {
            console.error(`knowledge search: --limit must be a positive whole number (got "${args.limit}")`);
            process.exit(1);
          }
          limit = Number(args.limit);
        }
        const prefix = args.prefix || undefined;
        const rows = await storage.searchKnowledge(text, { prefix, limit });
        if (format === 'json') {
          output(rows, format);
        } else if (!rows.length) {
          console.log(`No knowledge entries match "${text}"${prefix ? ` under ${prefix}` : ''}`);
        } else {
          for (const r of rows) console.log(`  ${r.path}${r.summary ? ` — ${r.summary}` : ''}`);
        }
      } else if (action === 'upsert') {
        const upsertPath = rest[0] || args.path;
        if (!upsertPath) { console.error('Usage: knowledge upsert <path> --file <path> | --stdin'); process.exit(1); }
        assertKnowledgeContentFlags(args, 'knowledge upsert');
        const content = await readContentInput(args, 'knowledge content', 'knowledge upsert');
        let result;
        try {
          result = await storage.upsertKnowledge({
            path: upsertPath,
            content,
            topic: args.topic,
            summary: args.summary,
            ifVersion: args.ifVersion,
          });
        } catch (err) {
          if (err && err.code === 'VERSION_CONFLICT') {
            console.error(
              `knowledge upsert: nothing written. ${err.message}.\n` +
              (err.currentVersion
                ? `Someone (or the web page) changed it since you read it. Re-read it with\n` +
                  `  node backend/cli.js knowledge get ${upsertPath} --out ${args.file || 'tmp/entry.md'}\n` +
                  `redo your edit on that copy, and upsert again with the new --if-version.`
                : `It was deleted or moved since you read it. Check with: node backend/cli.js knowledge list`),
            );
            process.exit(3);
          }
          throw err;
        }
        await audit(storage, 'upsert', 'knowledge', result.path);
        console.log(`Upserted: ${result.path}`);
      } else if (action === 'attachment') {
        const [subAction, kPath, target] = rest;
        if (subAction === 'list') {
          if (!kPath) { console.error('Usage: knowledge attachment list <path>'); process.exit(1); }
          const result = await storage.listKnowledgeAttachments(kPath);
          if (format === 'json') {
            output(result, format);
          } else {
            for (const a of result) console.log(`- ${a.filename} (${a.content_type})`);
          }
        } else if (subAction === 'add') {
          if (!kPath || !target) { console.error('Usage: knowledge attachment add <path> <filepath> [--replace]'); process.exit(1); }
          const result = await storage.addKnowledgeAttachment(kPath, target, { replace: !!args.replace });
          await audit(storage, 'add attachment', 'knowledge', kPath, result.filename);
          console.log(`${result.replaced ? 'Replaced' : 'Added'}: ${result.filename} (${result.content_type})`);
        } else if (subAction === 'remove') {
          if (!kPath || !target) { console.error('Usage: knowledge attachment remove <path> <filename>'); process.exit(1); }
          const result = await storage.removeKnowledgeAttachment(kPath, target);
          await audit(storage, 'remove attachment', 'knowledge', kPath, target);
          console.log(`Removed: ${result.filename}`);
        } else if (subAction === 'get') {
          if (!kPath || !target) { console.error('Usage: knowledge attachment get <path> <filename>'); process.exit(1); }
          const result = await storage.getKnowledgeAttachment(kPath, target);
          if (format === 'json') {
            output(result, format);
          } else {
            console.log(`${result.filename} (${result.content_type}): ${result.url}`);
          }
        } else {
          console.error(`Unknown attachment action: ${subAction}`);
          process.exit(1);
        }
      } else {
        console.error(`Unknown knowledge action: ${action}\n`);
        showHelp('knowledge');
        process.exit(1);
      }
    } else if (resource === 'check-integrity') {
      const result = await storage.checkIntegrity();
      if (format === 'json') {
        // The whole result, so a caller can branch on `ok` and read the errors
        // rather than scrape a sentence.
        output(result, format);
        if (!result.ok) process.exit(2);
      } else if (result.ok) {
        console.log('Integrity check passed.');
      } else {
        console.log('Integrity check failed:');
        for (const err of result.errors) {
          console.log(`  - ${err}`);
        }
        process.exit(2);
      }
    } else if (resource === 'promote-scheduled') {
      const promoted = await storage.promoteScheduled();
      if (format === 'json') {
        // The names, not a sentence: a hook wants to act on what moved.
        output({ promoted, count: promoted.length }, format);
      } else if (promoted.length === 0) {
        console.log('No scheduled items to promote.');
      } else {
        console.log(`Promoted ${promoted.length} item(s): ${promoted.join(', ')}`);
      }
    } else if (resource === 'backup') {
      const { exportBackup, loadConfig, formatBackupResult } = require('./backup');
      const configPath = args.config || path.join(__dirname, '..', 'backup.config.json');
      const config = loadConfig(configPath);
      const targetPath = args.target || config.targetPath;
      if (!targetPath) {
        console.log(
          'Backup not configured — no target set. To enable local backups, copy ' +
          'backup.config.example.json to backup.config.json and set "targetPath" to an ' +
          'empty folder on a backed-up drive. See the "Backups" section in README.md.'
        );
        return;
      }
      const result = await exportBackup({
        storage,
        targetPath,
        minIntervalDays: config.minIntervalDays,
        force: !!args.force,
      });
      console.log(formatBackupResult(result));
    } else if (resource === 'recurrence') {
      await handleRecurrence(storage, action, rest, args, format);
    } else if (resource === 'event') {
      await handleEvent(storage, action, rest, args, format);
    } else if (resource === 'job') {
      await handleJob(storage, action, rest, args, format);
    } else if (resource === 'scheduler') {
      await handleScheduler(storage, action, args, format);
    } else {
      console.error(`Unknown resource: ${resource}\n`);
      showHelp('main');
      process.exit(1);
    }
  } catch (err) {
    if (isSchemaBehind(err)) {
      console.error(`Error: Database schema is behind: run sql/setup.sql in the Supabase SQL editor. (${err.message})`);
      process.exit(1);
    }
    console.error(`Error: ${err.message}`);
    // Database errors carry a hint (e.g. how to finish a recurring TODO
    // instead of deleting it).
    if (err.hint) console.error(`Hint: ${err.hint}`);
    process.exit(1);
  }
}

module.exports = { main, detectEncodingCorruption, FLAG_SPEC, FLAG_ARITY, GLOBAL_FLAGS };
if (require.main === module) {
  main();
}
