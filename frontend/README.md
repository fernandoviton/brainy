# Brainy Capture — Frontend

A PWA for capturing thoughts from mobile. Deployed via GitHub Pages.

## Local Development

1. **Create `config.local.js`** (gitignored) with your Supabase credentials:
   ```js
   var CONFIG = {
       SUPABASE_URL: 'https://your-project.supabase.co',
       SUPABASE_PUBLISHABLE_KEY: 'your-anon-key',
   };
   ```

2. **Start a local server** from the `frontend/` directory:
   ```bash
   # Python
   python -m http.server 8000

   # Node (npx, no install)
   npx serve .
   ```

3. **Open** `http://localhost:8000` in your browser.

4. **Google OAuth redirect**: For sign-in to work locally, add `http://localhost:8000` as an allowed redirect URL in your Supabase dashboard (Authentication > URL Configuration).

## Deep links

The browse pages support hash-based deep links (they work on static hosting — no server routing needed):

| Page | Format | Example |
|------|--------|---------|
| TODOs | `browse/todos/#todo=<name>` (opens the details drawer; also `priority`, `category`, `q`, `archived=1`) | `browse/todos/#todo=fix-bug`, `browse/todos/#priority=P1&q=roof` |
| Captures | `browse/captures/#capture=<id>` | `browse/captures/#capture=3f2a…` |
| Knowledge | `browse/knowledge/#knowledge=<path>` | `browse/knowledge/#knowledge=tools/git/rebase.md` |
| History | `browse/history/#event=<id>` (expands that event; also `kind`, `vendor`, `asset`, `q`, `since`) | `browse/history/#event=3f2a…`, `browse/history/#kind=job&vendor=demo%20plumbing` |
| Trip planner | `views/trip/#entry=<trip>/planner.md[&tab=<tab>][&decision=<id>]` | `views/trip/#entry=travel/trips/demo/planner.md&tab=budget` |

HTML attachments (knowledge attachments, TODO collateral, capture media) open in `browse/viewer/#path=<storage path>&name=<filename>` rather than at their signed URL: Supabase Storage serves HTML as `text/plain` + `nosniff`, so the raw link shows source. The viewer downloads the file with the signed-in client and renders it in an `<iframe sandbox="allow-scripts …">` via `srcdoc` — never `allow-same-origin`, so the attachment's scripts can't read the Supabase session. A "Download original" link serves the raw file.

On load the linked item is opened (todos: in the details drawer; knowledge: expanded) or highlighted (captures) and scrolled into view. A linked TODO that isn't live is looked up in the archive; a linked capture outside the default filter is fetched directly and shown on top. Opening a TODO or expanding a knowledge card updates the URL hash so the current view can be copied as a link.

The trip planner (`views/trip/`) reads and writes its knowledge entry directly; see `views/trip/README.md`. Its `#entry=` hash is lost in the Google OAuth redirect, so the page stashes it in `sessionStorage` before signing in and restores it afterwards.

The TODOs page (`browse/todos/`) is a board: live TODOs in Inbox / Active / Later / Scheduled columns, a per-card status control (no drag and drop, so card text can be selected and copied), quick priority and due edits, filters in the hash, and a due strip. It writes `brainy_todos` directly, so `core.js` enforces the CLI's rules in the browser: `scheduled_date` is set if and only if the status is `scheduled` (moving to Scheduled asks for a date, moving off clears it), and only status, priority and due are editable (no archive or delete). Failed saves re-fetch the board, and the error toast includes the database's hint. A recurring TODO's card carries a "↻ every 6 months" label from its rule in `brainy_recurrences` (the board still loads without the rules). A card's name opens a details drawer (`#todo=<name>`) with the notes and attachments (`detail.js`); names not on the board fall back to the archive. For a live recurring TODO the drawer has a **Repeats** section: the rule's schedule in words, how many days early it shows up, until, area, knowledge path, notes template and status. **Edit rule** sends only the changed fields to `brainy_update_recurrence` (empty clears summary, area, knowledge path, notes template and until; an optional "recompute this TODO's due date now", otherwise schedule changes apply from the next completion), then re-fetches the board and the drawer. **Stop repeating** asks first, then sets the rule's status to `stopped`: that's permanent, and the TODO becomes a one-off. `detail.js` validates the form and builds the changes, but the database is the real guard, so its errors (with hints) show in the toast. `#archived=1` lists archived TODOs. Mock mode on localhost uses `fixture.js` (including fake stand-ins for the rule functions) and the trip view's `mock-client.js`.

The History page (`browse/history/`) is a read-only list of events (`brainy_events`: jobs, purchases, upkeep, …; see `docs/structured-storage-design.md`), newest first. It loads every event once (capped at 5000, with a warning at the cap) and filters client-side by kind, vendor, asset, search text (title, notes, vendor, asset, reference) and a since date; the filters live in the hash. Vendor and asset filters match part of the name, like `event list --vendor`, and a row's vendor and asset are links that filter on them. Clicking a row expands it in place (`#event=<id>`): every field, notes as plain text, `details` as JSON, the knowledge write-up, the attached file (a signed URL), and, loaded on first expand, the TODO it completed and its follow-up TODOs (open ones, and done ones whose archived snapshot kept the link). Only a `job` with an amount and no `paid_on` gets the Unpaid badge; a purchase is usually paid on the spot. A linked event that the filters hide is pinned above the list. Pure logic is in `core.js` (`HistoryCore`); everything is rendered as text or attributes, never HTML. Mock mode on localhost uses `fixture.js` (invented events) and `mock-client.js`.

The knowledge page shows a **History** section on an expanded entry when events name it: each event whose `vendor` or `asset`, normalised (lowercase, punctuation to spaces, at least 3 characters, a plural "s" ignored on both sides), is a run of whole words inside the entry's first H1 (ignoring code fences) or its file name. So "Demo Plumbing" shows on `contractors/demo-plumbing.md` titled "# The Demo Plumbing Co LLC", but "Demo Plumb" doesn't. This deliberately differs from the CLI's `event list --vendor <name>`, which looks for the query inside the event's name: entry titles are the longer, decorated form, so here the entry's name has to contain the event's. Events load once per sign-in; if they can't be read, the section doesn't appear.

## Tests

From the project root:
```bash
npx jest test/frontend/
```
