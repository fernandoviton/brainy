// Query scoping: every storage function must touch only the rows it means to.
//
// These tests run storage-supabase.js against the filter-aware fake in
// helpers/fake-db.js, which really applies .eq/.in/.is/... to seeded rows and
// rejects columns that setup.sql doesn't create. The canned-result mock used
// elsewhere returns the same rows whatever filters are chained on, so it can't
// tell `delete().eq('id', x)` from `delete()`.
//
// - "user scoping" calls every exported function and checks that each query it
//   made was filtered by user_id = the signed-in user (RLS enforces this in
//   production too, but the code relies on it).
// - The per-resource blocks check the key filters: a read returns the right
//   row, and a write changes only its target, with its exact filter set.
const fs = require('fs');
const os = require('os');
const path = require('path');
const mockSupabase = require('./helpers/mock-supabase');
const { createFakeDb, expectQuery } = require('./helpers/fake-db');
const COLUMNS = require('./helpers/brainy-columns');

jest.mock('../backend/supabase-client', () => mockSupabase);

const storage = require('../backend/storage-supabase');

const U = 'test-user-id';
const OTHER = 'other-user';
const byUser = ['eq', 'user_id', U];

const validJob = {
  enabled: true, kind: 'command', command: 'echo hi', prompt: null, trigger: 'schedule', cron: '0 3 * * *',
  timeout_minutes: 30, window_hours: 24, max_weekly_pct: 80, max_session_pct: 50, runs_per_cycle: 1,
  priority: 'P2', starvation_hours: null,
};

// Every table holds rows that a missing or wrong filter would pick up: other
// TODOs/entries/captures of the same user, and another user's rows that reuse
// the same names and paths.
function seed() {
  return {
    brainy_todos: [
      { id: 't1', user_id: U, name: 'alpha', status: 'active', created_at: '2026-01-01', event_id: 'eeee1111-aaaa' },
      { id: 't2', user_id: U, name: 'beta', status: 'scheduled', scheduled_date: '2000-01-01', recurrence_id: 'r1', created_at: '2026-01-02' },
      { id: 't3', user_id: U, name: 'gamma', status: 'scheduled', scheduled_date: '2999-01-01', created_at: '2026-01-03' },
      // Legacy row breaking the app-level invariant (the database only checks
      // scheduled => scheduled_date): promoteScheduled must leave it alone.
      { id: 't4', user_id: U, name: 'legacy', status: 'active', scheduled_date: '2000-01-01', created_at: '2026-01-04' },
      { id: 'o1', user_id: OTHER, name: 'alpha', status: 'scheduled', scheduled_date: '2000-01-01', recurrence_id: 'or1', created_at: '2026-01-01', event_id: 'eeee1111-aaaa' },
    ],
    brainy_todo_collateral: [
      { id: 'c1', user_id: U, todo_id: 't1', filename: 'notes.txt', content_type: 'text/plain', text_content: 'alpha notes' },
      { id: 'c2', user_id: U, todo_id: 't1', filename: 'scan.pdf', content_type: 'application/pdf', storage_path: `${U}/t1/scan.pdf` },
      { id: 'c3', user_id: U, todo_id: 't3', filename: 'notes.txt', content_type: 'text/plain', text_content: 'gamma notes' },
      { id: 'oc1', user_id: OTHER, todo_id: 'o1', filename: 'notes.txt', content_type: 'text/plain', text_content: 'theirs' },
    ],
    brainy_recurrences: [
      { id: 'r1', user_id: U, name: 'beta', every_n: 6, unit: 'month', anchor: 'completion', lead_days: 7, status: 'active', category: 'home' },
      { id: 'r2', user_id: U, name: 'filters', every_n: 1, unit: 'year', anchor: 'fixed', lead_days: 7, status: 'active', category: 'car' },
      { id: 'or1', user_id: OTHER, name: 'beta', every_n: 1, unit: 'week', anchor: 'fixed', lead_days: 7, status: 'active', category: 'home' },
    ],
    brainy_archive_entries: [
      { id: 'a1', user_id: U, recurrence_id: 'r1', todo_name: 'beta', outcome: 'done', completion_date: '2026-05-01', event_id: 'eeee1111-aaaa' },
      { id: 'a2', user_id: U, recurrence_id: 'r1', todo_name: 'beta', outcome: 'skipped', completion_date: '2026-06-01' },
      { id: 'a3', user_id: U, recurrence_id: 'r2', todo_name: 'filters', outcome: 'done', completion_date: '2026-07-01' },
      // An earlier one-off TODO that happened to be called 'beta': not part of the rule's history.
      { id: 'a4', user_id: U, recurrence_id: null, todo_name: 'beta', outcome: 'done', completion_date: '2026-09-01' },
      { id: 'oa1', user_id: OTHER, recurrence_id: 'or1', todo_name: 'beta', outcome: 'done', completion_date: '2026-08-01', event_id: 'eeee1111-aaaa' },
      // Completed follow-ups of ev1: the link survives only in the snapshot.
      { id: 'a5', user_id: U, todo_name: 'pay-invoice', outcome: 'done', completion_date: '2026-11-25', todo_snapshot: { name: 'pay-invoice', event_id: 'eeee1111-aaaa' } },
      { id: 'oa2', user_id: OTHER, todo_name: 'theirs', outcome: 'done', completion_date: '2026-11-26', todo_snapshot: { event_id: 'eeee1111-aaaa' } },
    ],
    brainy_archive_summaries: [{ id: 's1', user_id: U, year_month: '2026_05', content: '# May' }],
    brainy_knowledge: [
      { id: 'k1', user_id: U, path: 'home/a.md', topic: 'A', summary: 'sa', content: 'body a', updated_at: 'v1' },
      { id: 'k2', user_id: U, path: 'home/b.md', topic: 'B', summary: 'sb', content: 'body b', updated_at: 'v1' },
      { id: 'k3', user_id: U, path: 'work/c.md', topic: 'C', summary: 'sc', content: 'body c', updated_at: 'v1' },
      // Contains 'home/' but doesn't start with it.
      { id: 'k4', user_id: U, path: 'archive/home/d.md', topic: 'D', summary: 'sd', content: 'body d', updated_at: 'v1' },
      { id: 'ok1', user_id: OTHER, path: 'home/a.md', topic: 'A', summary: 'theirs', content: 'their a', updated_at: 'v1' },
    ],
    brainy_knowledge_attachments: [
      { id: 'ka1', user_id: U, knowledge_id: 'k1', path: 'home/x.pdf', filename: 'x.pdf', storage_path: `${U}/knowledge/home/x.pdf` },
      { id: 'ka2', user_id: U, knowledge_id: 'k1', path: 'home/z.png', filename: 'z.png', storage_path: `${U}/knowledge/home/z.png` },
      { id: 'ka3', user_id: U, knowledge_id: 'k3', path: 'work/x.pdf', filename: 'x.pdf', storage_path: `${U}/knowledge/work/x.pdf` },
    ],
    brainy_captures: [
      { id: 'cap-1', user_id: U, text: 'one', processed_at: null, created_at: '2026-01-01' },
      { id: 'cap-2', user_id: U, text: 'two', processed_at: '2026-02-01', created_at: '2026-01-02' },
      { id: 'cap-3', user_id: U, text: 'three', processed_at: null, created_at: '2026-01-03' },
      { id: 'cap-o', user_id: OTHER, text: 'theirs', processed_at: null, created_at: '2026-01-01' },
    ],
    brainy_capture_media: [
      { id: 'm1', user_id: U, capture_id: 'cap-1', filename: 'p.jpg', content_type: 'image/jpeg', storage_path: `${U}/captures/cap-1/p.jpg` },
      { id: 'm2', user_id: U, capture_id: 'cap-2', filename: 'q.jpg', content_type: 'image/jpeg', storage_path: `${U}/captures/cap-2/q.jpg` },
    ],
    brainy_scheduled_jobs: [
      { ...validJob, id: 'j1', user_id: U, name: 'nightly' },
      { ...validJob, id: 'j2', user_id: U, name: 'weekly', trigger: 'capacity', cron: null },
      { ...validJob, id: 'oj1', user_id: OTHER, name: 'nightly' },
    ],
    brainy_job_runs: [
      { id: 'run1', user_id: U, job_id: 'j1', job_name: 'nightly', status: 'running', reason: 'schedule', started_at: '2026-10-20T03:00:00Z' },
      { id: 'run2', user_id: U, job_id: 'j2', job_name: 'weekly', status: 'succeeded', reason: 'capacity', started_at: '2026-10-18T05:00:00Z', finished_at: '2026-10-18T06:00:00Z', report: 'R2' },
      { id: 'run3', user_id: U, job_id: 'j1', job_name: 'nightly', status: 'succeeded', reason: 'requested', started_at: '2026-10-19T04:00:00Z', finished_at: '2026-10-19T05:00:00Z', report: 'R3' },
    ],
    brainy_run_events: [
      { id: 'e1', user_id: U, run_id: 'run3', action: 'create', target_type: 'todo', target: 'a' },
      { id: 'e2', user_id: U, run_id: 'run2', action: 'update', target_type: 'todo', target: 'b' },
    ],
    brainy_scheduler_state: [
      { user_id: U, host: 'vm', last_tick_at: 't1' },
      { user_id: OTHER, host: 'theirs', last_tick_at: 't2' },
    ],
    brainy_event_kinds: [
      { kind: 'job', description: 'A vendor did work' },
      { kind: 'maintenance', description: 'Upkeep' },
    ],
    // ev1 is the job behind archive row a1 and follow-up TODO t1; another
    // user's event reuses its id prefix, source_ref, vendor and asset.
    brainy_events: [
      { id: 'eeee1111-aaaa', user_id: U, kind: 'job', title: 'Replaced pump', occurred_on: '2026-11-20', vendor: 'Bright Plumbing', asset: 'Liberty LCU-20S', amount: 412, source: 'email', source_ref: 'msg-1', created_at: '2026-11-20T10:00:00Z' },
      { id: 'eeee2222-bbbb', user_id: U, kind: 'maintenance', title: 'Oiled boards', occurred_on: '2026-10-01', asset: 'Cutting boards', source: 'manual', created_at: '2026-10-01T10:00:00Z' },
      { id: 'eeee3333-cccc', user_id: U, kind: 'job', title: 'Backflow test', occurred_on: '2025-11-30', vendor: 'Backflows Northwest', source: 'manual', created_at: '2025-11-30T10:00:00Z' },
      { id: 'eeee1111-ffff', user_id: OTHER, kind: 'job', title: 'Theirs', occurred_on: '2026-11-21', vendor: 'Bright Plumbing', asset: 'Liberty LCU-20S', source: 'email', source_ref: 'msg-1', created_at: '2026-11-21T10:00:00Z' },
    ],
  };
}

let db;
let bucket;

// A fresh fake database from the seed, with some tables replaced.
function useDb(tables = {}) {
  db = createFakeDb({ ...seed(), ...tables }, { columns: COLUMNS });
  mockSupabase.supabase.from.mockImplementation(db.from);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockSupabase.resetMock();
  useDb();
  mockSupabase.supabase.rpc.mockImplementation((fn) =>
    Promise.resolve({ data: fn === 'brainy_create_recurrence' ? { id: 'r1', name: 'beta' } : [], error: null }));
  bucket = {
    upload: jest.fn(() => Promise.resolve({ data: {}, error: null })),
    remove: jest.fn(() => Promise.resolve({ data: null, error: null })),
    createSignedUrls: jest.fn((paths) => Promise.resolve({ data: paths.map((p) => ({ path: p, signedUrl: `https://signed/${p}` })), error: null })),
    download: jest.fn(() => Promise.resolve({ data: { arrayBuffer: async () => new ArrayBuffer(1) }, error: null })),
  };
  mockSupabase.supabase.storage.from.mockImplementation(() => bucket);
});

const tmpDirs = [];
function tmpFile(name, content = 'DATA') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scoping-'));
  tmpDirs.push(dir);
  const p = path.join(dir, name);
  fs.writeFileSync(p, content);
  return p;
}

afterAll(() => {
  for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
});

const names = (rows) => rows.map((r) => r.name).sort();

// ---------------------------------------------------------------------------
// User scoping, across every exported function
// ---------------------------------------------------------------------------

describe('user scoping', () => {
  // [label, function name, call]. A function with several code paths appears once per path.
  const CALLS = [
    ['listTodos()', 'listTodos', () => storage.listTodos()],
    ['listTodos(status)', 'listTodos', () => storage.listTodos('active')],
    ['getTodo (recurring, with collateral)', 'getTodo', () => storage.getTodo('beta')],
    ['createTodo', 'createTodo', () => storage.createTodo({ name: 'new-one' })],
    ['updateTodo (status change)', 'updateTodo', () => storage.updateTodo('alpha', { status: 'later' })],
    ['deleteTodo', 'deleteTodo', () => storage.deleteTodo('gamma')],
    ['listKnowledge', 'listKnowledge', () => storage.listKnowledge('home/')],
    ['getKnowledge', 'getKnowledge', () => storage.getKnowledge('home/a.md')],
    ['searchKnowledge', 'searchKnowledge', () => storage.searchKnowledge('body', { prefix: 'home/', limit: 5 })],
    ['upsertKnowledge (existing, --if-version)', 'upsertKnowledge', () => storage.upsertKnowledge({ path: 'home/a.md', content: 'new', ifVersion: 'v1' })],
    ['upsertKnowledge (new)', 'upsertKnowledge', () => storage.upsertKnowledge({ path: 'home/new.md', content: 'new' })],
    ['exportAll', 'exportAll', () => storage.exportAll()],
    ['checkIntegrity', 'checkIntegrity', () => storage.checkIntegrity()],
    ['promoteScheduled', 'promoteScheduled', () => storage.promoteScheduled()],
    ['createRecurrence', 'createRecurrence', () => storage.createRecurrence({ name: 'beta', summary: 's' })],
    ['stopRecurrence', 'stopRecurrence', () => storage.stopRecurrence('beta')],
    ['listRecurrences', 'listRecurrences', () => storage.listRecurrences({ category: 'home' })],
    ['getRecurrence', 'getRecurrence', () => storage.getRecurrence('beta')],
    ['recurrenceHistory', 'recurrenceHistory', () => storage.recurrenceHistory('beta')],
    ['upcoming (by rule)', 'upcoming', () => storage.upcoming({ to: '2027-01-01', recurrence: 'beta' })],
    ['listCaptures', 'listCaptures', () => storage.listCaptures(true)],
    ['listCaptureMedia', 'listCaptureMedia', () => storage.listCaptureMedia(['cap-1'])],
    ['resolveCaptureId (prefix)', 'resolveCaptureId', () => storage.resolveCaptureId('cap-1')],
    ['getCapture', 'getCapture', () => storage.getCapture('cap-1')],
    ['processCapture', 'processCapture', () => storage.processCapture('cap-1')],
    ['deleteCapture', 'deleteCapture', () => storage.deleteCapture('cap-1')],
    ['uploadCaptureMedia', 'uploadCaptureMedia', () => storage.uploadCaptureMedia({ captureId: 'cap-1', filename: 'n.jpg', contentType: 'image/jpeg', buffer: Buffer.from('x') })],
    ['listCollateral', 'listCollateral', () => storage.listCollateral('alpha')],
    ['addCollateral (new text)', 'addCollateral', () => storage.addCollateral('alpha', tmpFile('new.md'))],
    ['addCollateral (new binary)', 'addCollateral', () => storage.addCollateral('gamma', tmpFile('scan.pdf'))],
    ['addCollateral (replace text)', 'addCollateral', () => storage.addCollateral('alpha', tmpFile('notes.txt'), { replace: true })],
    ['addCollateral (replace binary)', 'addCollateral', () => storage.addCollateral('alpha', tmpFile('scan.pdf'), { replace: true })],
    ['removeCollateral', 'removeCollateral', () => storage.removeCollateral('alpha', 'scan.pdf')],
    ['getCollateral', 'getCollateral', () => storage.getCollateral('alpha', 'notes.txt')],
    ['listKnowledgeAttachments', 'listKnowledgeAttachments', () => storage.listKnowledgeAttachments('home/a.md')],
    ['addKnowledgeAttachment (new)', 'addKnowledgeAttachment', () => storage.addKnowledgeAttachment('home/a.md', tmpFile('new.pdf'))],
    ['addKnowledgeAttachment (replace)', 'addKnowledgeAttachment', () => storage.addKnowledgeAttachment('home/a.md', tmpFile('x.pdf'), { replace: true })],
    ['removeKnowledgeAttachment', 'removeKnowledgeAttachment', () => storage.removeKnowledgeAttachment('home/a.md', 'x.pdf')],
    ['getKnowledgeAttachment', 'getKnowledgeAttachment', () => storage.getKnowledgeAttachment('home/a.md', 'x.pdf')],
    ['listJobs', 'listJobs', () => storage.listJobs()],
    ['getJob', 'getJob', () => storage.getJob('nightly')],
    ['createJob', 'createJob', () => storage.createJob({ name: 'new-job', kind: 'command', command: 'echo', trigger: 'schedule', cron: '0 3 * * *' })],
    ['updateJob', 'updateJob', () => storage.updateJob('nightly', { cron: '0 4 * * *' })],
    ['deleteJob', 'deleteJob', () => storage.deleteJob('nightly')],
    ['requestJobRuns', 'requestJobRuns', () => storage.requestJobRuns({ all: true })],
    ['updateJobNextRun', 'updateJobNextRun', () => storage.updateJobNextRun('nightly', '2026-10-21T03:00:00Z')],
    ['listJobRuns', 'listJobRuns', () => storage.listJobRuns({ jobName: 'nightly' })],
    ['listRunningJobRuns', 'listRunningJobRuns', () => storage.listRunningJobRuns()],
    ['startJobRun', 'startJobRun', () => storage.startJobRun({ job: { id: 'j1', name: 'nightly' }, reason: 'schedule', host: 'vm', pid: 1 })],
    ['finishJobRun', 'finishJobRun', () => storage.finishJobRun({ id: 'run1', job_id: 'j1', started_at: 's' }, { status: 'succeeded' })],
    ['abandonJobRun', 'abandonJobRun', () => storage.abandonJobRun({ id: 'run1', job_id: 'j1' }, 'gone')],
    ['markJobSkipped', 'markJobSkipped', () => storage.markJobSkipped({ id: 'j1' })],
    ['recordRunEvent', 'recordRunEvent', () => storage.recordRunEvent({ runId: 'run1', action: 'a', targetType: 'todo' })],
    ['recordRunEvents', 'recordRunEvents', () => storage.recordRunEvents([{ runId: 'run1', action: 'a', targetType: 'todo' }])],
    ['listReports', 'listReports', () => storage.listReports({ jobName: 'nightly' })],
    ['countCycleRuns', 'countCycleRuns', () => storage.countCycleRuns('2026-10-01T00:00:00Z')],
    ['createTodo (with event link)', 'createTodo', () => storage.createTodo({ name: 'pay-it', event_id: 'eeee1111-aaaa' })],
    ['updateTodo (event link)', 'updateTodo', () => storage.updateTodo('alpha', { event_id: null })],
    ['recordEvent', 'recordEvent', () => storage.recordEvent({ kind: 'job', title: 't', occurred_on: '2026-12-01', vendor: 'V' })],
    ['listEvents (every filter)', 'listEvents', () => storage.listEvents({ kind: 'job', since: '2026-01-01', until: '2026-12-31', vendor: 'bright', asset: 'lcu', limit: 10 })],
    ['getEvent', 'getEvent', () => storage.getEvent('eeee1111-aaaa')],
    ['resolveEventId (prefix)', 'resolveEventId', () => storage.resolveEventId('eeee1')],
    ['payEvent', 'payEvent', () => storage.payEvent('eeee1111-aaaa', { paid_on: '2026-12-01', paid_amount: 412 })],
    ['deleteEvent', 'deleteEvent', () => storage.deleteEvent('eeee2222-bbbb')],
    ['listEventKinds', 'listEventKinds', () => storage.listEventKinds()],
    ['getSchedulerState', 'getSchedulerState', () => storage.getSchedulerState()],
    ['saveSchedulerState', 'saveSchedulerState', () => storage.saveSchedulerState({ host: 'vm', last_tick_at: 't9' })],
  ];

  // Functions that only call RPCs or file storage, never a table.
  const NO_TABLE_CALLS = [
    ['completeTodo', () => storage.completeTodo('alpha', {})],
    ['updateRecurrence', () => storage.updateRecurrence('beta', { every_n: 2 })],
    ['createSignedMediaUrls', () => storage.createSignedMediaUrls(['p'])],
    ['downloadMedia', () => storage.downloadMedia('p')],
    ['uploadRunTranscript', () => storage.uploadRunTranscript({ id: 'run1' }, tmpFile('t.jsonl'))],
  ];

  // Queries keyed by an id the function has just read under the user's scope,
  // so they carry no user_id filter of their own. Allowed only for that
  // function, table, operation and key.
  const SCOPED_BY_PARENT = [
    { fn: 'getTodo', table: 'brainy_todo_collateral', op: 'select', key: 'todo_id' },
    { fn: 'listCollateral', table: 'brainy_todo_collateral', op: 'select', key: 'todo_id' },
    { fn: 'getCollateral', table: 'brainy_todo_collateral', op: 'select', key: 'todo_id' },
    { fn: 'addCollateral', table: 'brainy_todo_collateral', op: 'select', key: 'todo_id' },
    { fn: 'addCollateral', table: 'brainy_todo_collateral', op: 'update', key: 'id' },
    { fn: 'removeCollateral', table: 'brainy_todo_collateral', op: 'select', key: 'todo_id' },
    { fn: 'removeCollateral', table: 'brainy_todo_collateral', op: 'delete', key: 'id' },
    { fn: 'listKnowledgeAttachments', table: 'brainy_knowledge_attachments', op: 'select', key: 'knowledge_id' },
    { fn: 'getKnowledgeAttachment', table: 'brainy_knowledge_attachments', op: 'select', key: 'knowledge_id' },
    { fn: 'removeKnowledgeAttachment', table: 'brainy_knowledge_attachments', op: 'select', key: 'knowledge_id' },
    { fn: 'removeKnowledgeAttachment', table: 'brainy_knowledge_attachments', op: 'delete', key: 'id' },
    { fn: 'promoteScheduled', table: 'brainy_todos', op: 'update', key: 'id' }, // the ids it just selected
  ];

  // Tables shared by every user (no user_id column), read-only to the CLI.
  const GLOBAL_TABLES = ['brainy_event_kinds'];

  // Describes each query `fn` made that isn't scoped to the user; [] when all are.
  function unscopedQueries(fn) {
    const problems = [];
    for (const q of db.queries) {
      if (GLOBAL_TABLES.includes(q.table) && q.op === 'select') continue;
      const where = `${q.op} ${q.table} ${JSON.stringify(q.filters)}`;
      if (q.op === 'insert' || q.op === 'upsert') {
        if (![].concat(q.payload).every((row) => row.user_id === U)) problems.push(`${where}: row without user_id ${U}`);
        continue;
      }
      if (q.filters.some(([op, col, value]) => op === 'eq' && col === 'user_id' && value === U)) continue;
      const parent = SCOPED_BY_PARENT.find((p) => p.fn === fn && p.table === q.table && p.op === q.op);
      if (parent && q.filters.some(([op, col]) => (op === 'eq' || op === 'in') && col === parent.key)) continue;
      problems.push(`${where}: no user_id filter`);
    }
    return problems;
  }

  test('the tables cover every exported function, each once, under unique labels', () => {
    const tableFns = new Set(CALLS.map(([, fn]) => fn));
    const noTableFns = NO_TABLE_CALLS.map(([fn]) => fn);
    expect(noTableFns.filter((fn) => tableFns.has(fn))).toEqual([]);
    expect([...tableFns, ...noTableFns].sort()).toEqual(Object.keys(storage).sort());
    const labels = CALLS.map(([label]) => label);
    expect(new Set(labels).size).toBe(labels.length);
  });

  test('every parent-keyed exception names a function in the table', () => {
    const tableFns = new Set(CALLS.map(([, fn]) => fn));
    expect(SCOPED_BY_PARENT.filter((p) => !tableFns.has(p.fn))).toEqual([]);
  });

  test.each(CALLS)('%s scopes every query to the user', async (_label, fn, call) => {
    await call();
    expect(db.queries.length).toBeGreaterThan(0);
    expect(unscopedQueries(fn)).toEqual([]);
  });

  test.each(NO_TABLE_CALLS)('%s queries no table', async (_fn, call) => {
    await call();
    expect(mockSupabase.supabase.rpc.mock.calls.length + mockSupabase.supabase.storage.from.mock.calls.length)
      .toBeGreaterThan(0);
    expect(db.queries).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// TODOs
// ---------------------------------------------------------------------------

describe('TODO queries', () => {
  test('listTodos(status) returns only that status', async () => {
    expect(names(await storage.listTodos('active'))).toEqual(['alpha', 'legacy']);
  });

  test('getTodo returns the named TODO with only its own collateral', async () => {
    const t = await storage.getTodo('alpha');
    expect(t.name).toBe('alpha');
    expect(t.collateral.map((c) => c.filename).sort()).toEqual(['notes.txt', 'scan.pdf']);
  });

  test("getTodo on a recurring TODO reads its own rule and that rule's last 'done' date", async () => {
    const t = await storage.getTodo('beta');
    expect(t.recurrence).toMatchObject({ name: 'beta', every_n: 6, last_done: '2026-05-01' });
    expectQuery(db, { table: 'brainy_recurrences', op: 'select', filters: [byUser, ['eq', 'id', 'r1']] });
    expectQuery(db, {
      table: 'brainy_archive_entries', op: 'select',
      filters: [byUser, ['eq', 'recurrence_id', 'r1'], ['eq', 'outcome', 'done']],
    });
  });

  test('updateTodo reads and writes only the named TODO', async () => {
    await storage.updateTodo('alpha', { status: 'later' });
    expectQuery(db, { table: 'brainy_todos', op: 'select', filters: [byUser, ['eq', 'name', 'alpha']] });
    expectQuery(db, { table: 'brainy_todos', op: 'update', filters: [byUser, ['eq', 'name', 'alpha']] });
    const statuses = Object.fromEntries(db.rows('brainy_todos').map((r) => [r.id, r.status]));
    expect(statuses).toEqual({ t1: 'later', t2: 'scheduled', t3: 'scheduled', t4: 'active', o1: 'scheduled' });
  });

  test('deleteTodo deletes only the named TODO', async () => {
    await storage.deleteTodo('gamma');
    expectQuery(db, { table: 'brainy_todos', op: 'delete', filters: [byUser, ['eq', 'name', 'gamma']] });
    expect(db.rows('brainy_todos').map((r) => r.id)).toEqual(['t1', 't2', 't4', 'o1']);
  });

  test('promoteScheduled promotes only scheduled TODOs that are due, by id', async () => {
    expect(await storage.promoteScheduled()).toEqual(['beta']);
    expectQuery(db, { table: 'brainy_todos', op: 'update', filters: [['in', 'id', ['t2']]] });
    const rows = Object.fromEntries(db.rows('brainy_todos').map((r) => [r.id, [r.status, r.scheduled_date]]));
    expect(rows).toEqual({
      t1: ['active', null],
      t2: ['active', null],
      t3: ['scheduled', '2999-01-01'],
      t4: ['active', '2000-01-01'], // not scheduled: untouched
      o1: ['scheduled', '2000-01-01'],
    });
  });
});

// ---------------------------------------------------------------------------
// Collateral
// ---------------------------------------------------------------------------

describe('collateral queries', () => {
  const collateral = () => Object.fromEntries(db.rows('brainy_todo_collateral').map((r) => [r.id, r]));

  test("listCollateral lists only the named TODO's files", async () => {
    const files = await storage.listCollateral('alpha');
    expect(files.map((f) => f.filename).sort()).toEqual(['notes.txt', 'scan.pdf']);
  });

  test('getCollateral reads the named file of the named TODO', async () => {
    expect(await storage.getCollateral('alpha', 'notes.txt')).toMatchObject({ text_content: 'alpha notes' });
    expectQuery(db, { table: 'brainy_todos', op: 'select', filters: [byUser, ['eq', 'name', 'alpha']] });
    expectQuery(db, {
      table: 'brainy_todo_collateral', op: 'select', filters: [['eq', 'todo_id', 't1'], ['eq', 'filename', 'notes.txt']],
    });
  });

  test('addCollateral --replace (text) rewrites only the existing row', async () => {
    await storage.addCollateral('alpha', tmpFile('notes.txt', 'new text'), { replace: true });
    expectQuery(db, { table: 'brainy_todos', op: 'select', filters: [byUser, ['eq', 'name', 'alpha']] });
    expectQuery(db, {
      table: 'brainy_todo_collateral', op: 'select', filters: [['eq', 'todo_id', 't1'], ['eq', 'filename', 'notes.txt']],
    });
    expectQuery(db, { table: 'brainy_todo_collateral', op: 'update', filters: [['eq', 'id', 'c1']] });
    const rows = collateral();
    expect(rows.c1.text_content).toBe('new text');
    expect([rows.c2.text_content, rows.c3.text_content, rows.oc1.text_content]).toEqual([null, 'gamma notes', 'theirs']);
  });

  test('addCollateral --replace (binary) rewrites only the existing row', async () => {
    await storage.addCollateral('alpha', tmpFile('scan.pdf'), { replace: true });
    expectQuery(db, { table: 'brainy_todo_collateral', op: 'update', filters: [['eq', 'id', 'c2']] });
    const rows = collateral();
    expect(rows.c2.storage_path).toBe(`${U}/t1/scan.pdf`);
    expect([rows.c1.text_content, rows.c3.text_content, rows.oc1.text_content]).toEqual(['alpha notes', 'gamma notes', 'theirs']);
  });

  test('addCollateral of a new file is not confused by the same name on another TODO', async () => {
    const res = await storage.addCollateral('gamma', tmpFile('scan.pdf'));
    expect(res.replaced).toBe(false);
  });

  test('removeCollateral deletes only the named file of the named TODO', async () => {
    await storage.removeCollateral('alpha', 'scan.pdf');
    expectQuery(db, {
      table: 'brainy_todo_collateral', op: 'select', filters: [['eq', 'todo_id', 't1'], ['eq', 'filename', 'scan.pdf']],
    });
    expectQuery(db, { table: 'brainy_todo_collateral', op: 'delete', filters: [['eq', 'id', 'c2']] });
    expect(Object.keys(collateral())).toEqual(['c1', 'c3', 'oc1']);
    expect(bucket.remove).toHaveBeenCalledWith([`${U}/t1/scan.pdf`]);
  });
});

// ---------------------------------------------------------------------------
// Knowledge and its attachments
// ---------------------------------------------------------------------------

describe('knowledge queries', () => {
  test('listKnowledge(prefix) lists only entries that start with the prefix', async () => {
    expect((await storage.listKnowledge('home/')).map((k) => k.path)).toEqual(['home/a.md', 'home/b.md']);
  });

  test('searchKnowledge finds only the user\'s entries containing every word', async () => {
    expect((await storage.searchKnowledge('BODY a')).map((k) => k.path)).toEqual(['archive/home/d.md', 'home/a.md']);
    expect((await storage.searchKnowledge('body', { prefix: 'home/' })).map((k) => k.path)).toEqual(['home/a.md', 'home/b.md']);
  });

  test('getKnowledge reads the named entry', async () => {
    expect(await storage.getKnowledge('home/a.md')).toMatchObject({ path: 'home/a.md', content: 'body a' });
  });

  test('upsertKnowledge on an existing entry reads and rewrites only that entry', async () => {
    await storage.upsertKnowledge({ path: 'home/a.md', content: 'new a' });
    expectQuery(db, { table: 'brainy_knowledge', op: 'select', filters: [byUser, ['eq', 'path', 'home/a.md']] });
    expectQuery(db, { table: 'brainy_knowledge', op: 'update', filters: [byUser, ['eq', 'path', 'home/a.md']] });
    expect(db.rows('brainy_knowledge').map((r) => r.content)).toEqual(['new a', 'body b', 'body c', 'body d', 'their a']);
  });

  test('upsertKnowledge --if-version adds the version to the update filters', async () => {
    await storage.upsertKnowledge({ path: 'home/a.md', content: 'new a', ifVersion: 'v1' });
    expectQuery(db, {
      table: 'brainy_knowledge', op: 'update', filters: [byUser, ['eq', 'path', 'home/a.md'], ['eq', 'updated_at', 'v1']],
    });
  });

  test('attachments are looked up on the named entry, by filename', async () => {
    const res = await storage.getKnowledgeAttachment('home/a.md', 'x.pdf');
    expect(res.url).toBe(`https://signed/${U}/knowledge/home/x.pdf`);
    expectQuery(db, { table: 'brainy_knowledge', op: 'select', filters: [byUser, ['eq', 'path', 'home/a.md']] });
    expectQuery(db, {
      table: 'brainy_knowledge_attachments', op: 'select', filters: [['eq', 'knowledge_id', 'k1'], ['eq', 'filename', 'x.pdf']],
    });
  });

  test('listKnowledgeAttachments lists only the named entry', async () => {
    const files = await storage.listKnowledgeAttachments('home/a.md');
    expect(files.map((f) => f.filename)).toEqual(['x.pdf', 'z.png']);
  });

  test('removeKnowledgeAttachment deletes only that attachment', async () => {
    await storage.removeKnowledgeAttachment('home/a.md', 'x.pdf');
    expectQuery(db, { table: 'brainy_knowledge_attachments', op: 'delete', filters: [['eq', 'id', 'ka1']] });
    expect(db.rows('brainy_knowledge_attachments').map((r) => r.id)).toEqual(['ka2', 'ka3']);
  });
});

// ---------------------------------------------------------------------------
// Recurrences
// ---------------------------------------------------------------------------

describe('recurrence queries', () => {
  test('getRecurrence returns the named rule, its open TODO and only its own history', async () => {
    const r = await storage.getRecurrence('beta');
    expect(r).toMatchObject({ id: 'r1', open: { name: 'beta' } });
    expect(r.history.map((h) => h.completion_date)).toEqual(['2026-06-01', '2026-05-01']);
    expectQuery(db, { table: 'brainy_recurrences', op: 'select', filters: [byUser, ['eq', 'name', 'beta']] });
    expectQuery(db, { table: 'brainy_todos', op: 'select', filters: [byUser, ['eq', 'recurrence_id', 'r1']] });
  });

  test("recurrenceHistory lists only the rule's own occurrences", async () => {
    const rows = await storage.recurrenceHistory('beta');
    expect(rows.map((h) => h.completion_date)).toEqual(['2026-06-01', '2026-05-01']);
  });

  test('stopRecurrence stops only the named rule', async () => {
    await storage.stopRecurrence('beta');
    expectQuery(db, { table: 'brainy_recurrences', op: 'update', filters: [byUser, ['eq', 'id', 'r1']] });
    const statuses = Object.fromEntries(db.rows('brainy_recurrences').map((r) => [r.id, r.status]));
    expect(statuses).toEqual({ r1: 'stopped', r2: 'active', or1: 'active' });
  });

  test('listRecurrences fetches the open TODOs of the listed rules only', async () => {
    const rows = await storage.listRecurrences({ category: 'home' });
    expect(rows.map((r) => [r.name, r.open && r.open.name])).toEqual([['beta', 'beta']]);
    expectQuery(db, { table: 'brainy_todos', op: 'select', filters: [byUser, ['in', 'recurrence_id', ['r1']]] });
  });
});

// ---------------------------------------------------------------------------
// Captures
// ---------------------------------------------------------------------------

describe('capture queries', () => {
  test('getCapture returns the capture with only its own media', async () => {
    const c = await storage.getCapture('cap-1');
    expect(c).toMatchObject({ id: 'cap-1', text: 'one' });
    expect(c.media.map((m) => m.id)).toEqual(['m1']);
  });

  test('processCapture marks only that capture', async () => {
    await storage.processCapture('cap-1');
    expectQuery(db, { table: 'brainy_captures', op: 'update', filters: [byUser, ['eq', 'id', 'cap-1']] });
    const processed = Object.fromEntries(db.rows('brainy_captures').map((r) => [r.id, r.processed_at]));
    expect(processed['cap-1']).toEqual(expect.any(String));
    expect(processed).toMatchObject({ 'cap-2': '2026-02-01', 'cap-3': null, 'cap-o': null });
  });

  test('deleteCapture removes only that capture and its own files', async () => {
    await storage.deleteCapture('cap-1');
    expectQuery(db, { table: 'brainy_capture_media', op: 'select', filters: [byUser, ['eq', 'capture_id', 'cap-1']] });
    expectQuery(db, { table: 'brainy_captures', op: 'delete', filters: [byUser, ['eq', 'id', 'cap-1']] });
    expect(bucket.remove).toHaveBeenCalledWith([`${U}/captures/cap-1/p.jpg`]);
    expect(db.rows('brainy_captures').map((r) => r.id)).toEqual(['cap-2', 'cap-3', 'cap-o']);
  });
});

// ---------------------------------------------------------------------------
// Scheduled jobs
// ---------------------------------------------------------------------------

describe('job queries', () => {
  const run = { id: 'run1', job_id: 'j1', started_at: '2026-10-20T03:00:00Z' };
  const JOB_TABLES = ['brainy_scheduled_jobs', 'brainy_job_runs'];

  // Every job and run row, keyed 'table:id'.
  function snapshot() {
    return Object.fromEntries(JOB_TABLES.flatMap((t) => db.rows(t).map((r) => [`${t}:${r.id}`, r])));
  }

  // The 'table:id' keys of rows that were changed or deleted since `before`.
  function changedSince(before) {
    const after = snapshot();
    return Object.keys(before).filter((key) => JSON.stringify(after[key]) !== JSON.stringify(before[key])).sort();
  }

  const jobWrite = (op, filters) => ({ table: 'brainy_scheduled_jobs', op, filters });
  const runWrite = (op, filters) => ({ table: 'brainy_job_runs', op, filters });

  test.each([
    {
      name: 'updateJob', call: () => storage.updateJob('nightly', { cron: '0 4 * * *' }),
      writes: [jobWrite('update', [byUser, ['eq', 'name', 'nightly']])],
      changed: ['brainy_scheduled_jobs:j1'],
    },
    {
      name: 'deleteJob', call: () => storage.deleteJob('nightly'),
      writes: [jobWrite('delete', [byUser, ['eq', 'name', 'nightly']])],
      changed: ['brainy_scheduled_jobs:j1'],
    },
    {
      name: 'requestJobRuns', call: () => storage.requestJobRuns({ names: ['nightly'] }),
      writes: [jobWrite('update', [byUser, ['in', 'id', ['j1']]])],
      changed: ['brainy_scheduled_jobs:j1'],
    },
    {
      name: 'updateJobNextRun', call: () => storage.updateJobNextRun('nightly', 'next'),
      writes: [jobWrite('update', [byUser, ['eq', 'name', 'nightly']])],
      changed: ['brainy_scheduled_jobs:j1'],
    },
    {
      name: 'finishJobRun', call: () => storage.finishJobRun(run, { status: 'succeeded' }),
      writes: [runWrite('update', [byUser, ['eq', 'id', 'run1']]), jobWrite('update', [byUser, ['eq', 'id', 'j1']])],
      changed: ['brainy_job_runs:run1', 'brainy_scheduled_jobs:j1'],
    },
    {
      name: 'abandonJobRun', call: () => storage.abandonJobRun(run, 'gone'),
      writes: [runWrite('update', [byUser, ['eq', 'id', 'run1']]), jobWrite('update', [byUser, ['eq', 'id', 'j1']])],
      changed: ['brainy_job_runs:run1', 'brainy_scheduled_jobs:j1'],
    },
    {
      name: 'markJobSkipped', call: () => storage.markJobSkipped({ id: 'j1' }),
      writes: [jobWrite('update', [byUser, ['eq', 'id', 'j1']])],
      changed: ['brainy_scheduled_jobs:j1'],
    },
  ])('$name writes exactly its target rows', async ({ call, writes, changed }) => {
    const before = snapshot();
    await call();
    for (const write of writes) expectQuery(db, write);
    expect(changedSince(before)).toEqual(changed);
  });

  test('updateJob returns the updated job row', async () => {
    expect(await storage.updateJob('nightly', { cron: '0 4 * * *' }))
      .toMatchObject({ id: 'j1', name: 'nightly', cron: '0 4 * * *' });
  });

  test("createJob inserts under the session user even if the job carries a user_id", async () => {
    await storage.createJob({
      name: 'new-job', kind: 'command', command: 'echo', trigger: 'schedule', cron: '0 3 * * *', user_id: OTHER,
    });
    const created = db.rows('brainy_scheduled_jobs').filter((j) => j.name === 'new-job');
    expect(created.map((j) => j.user_id)).toEqual([U]);
  });

  test('getJob reads the named job', async () => {
    expect(await storage.getJob('nightly')).toMatchObject({ id: 'j1' });
  });

  test('listJobRuns and listRunningJobRuns filter by job and status', async () => {
    expect((await storage.listJobRuns({ jobName: 'weekly' })).map((r) => r.id)).toEqual(['run2']);
    expect((await storage.listRunningJobRuns()).map((r) => r.id)).toEqual(['run1']);
  });

  test("listReports filters by job and attaches only the listed runs' events", async () => {
    const reports = await storage.listReports({ jobName: 'nightly' });
    expect(reports.map((r) => [r.id, r.events.map((e) => e.id)])).toEqual([['run3', ['e1']]]);
    expectQuery(db, { table: 'brainy_job_runs', op: 'select', filters: [byUser, ['not', 'report', 'is', null], ['eq', 'job_name', 'nightly']] });
    expectQuery(db, { table: 'brainy_run_events', op: 'select', filters: [byUser, ['in', 'run_id', ['run3']]] });
  });

  test("getSchedulerState reads the user's own row", async () => {
    expect(await storage.getSchedulerState()).toMatchObject({ user_id: U, host: 'vm' });
  });

  test('getSchedulerState returns null before the first tick', async () => {
    useDb({ brainy_scheduler_state: [{ user_id: OTHER, host: 'theirs' }] });
    expect(await storage.getSchedulerState()).toBeNull();
  });

  test('saveSchedulerState upserts the one row per user', async () => {
    await storage.saveSchedulerState({ host: 'vm2', last_tick_at: 't9' });
    const rows = db.rows('brainy_scheduler_state');
    expect(rows.map((r) => [r.user_id, r.host])).toEqual([[U, 'vm2'], [OTHER, 'theirs']]);
  });
});

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

describe('event queries', () => {
  const ids = (rows) => rows.map((r) => r.id);

  test('listEvents returns only the user\'s events, newest first, filtered', async () => {
    expect(ids(await storage.listEvents())).toEqual(['eeee1111-aaaa', 'eeee2222-bbbb', 'eeee3333-cccc']);
    expect(ids(await storage.listEvents({ kind: 'job' }))).toEqual(['eeee1111-aaaa', 'eeee3333-cccc']);
    expect(ids(await storage.listEvents({ since: '2026-01-01', until: '2026-10-31' }))).toEqual(['eeee2222-bbbb']);
    expect(ids(await storage.listEvents({ vendor: 'bright plumb' }))).toEqual(['eeee1111-aaaa']);
    expect(ids(await storage.listEvents({ asset: 'BOARDS' }))).toEqual(['eeee2222-bbbb']);
    expect(ids(await storage.listEvents({ limit: 1 }))).toEqual(['eeee1111-aaaa']);
  });

  test('getEvent links only the user\'s own archive rows and TODOs', async () => {
    const ev = await storage.getEvent('eeee1111-aaaa');
    expect(ev.title).toBe('Replaced pump');
    expect(ev.archive).toEqual([{ todo_name: 'beta', completion_date: '2026-05-01' }]);
    expect(ev.follow_ups.map((t) => t.name)).toEqual(['alpha']);
    expect(ev.completed_follow_ups).toEqual([{ todo_name: 'pay-invoice', completion_date: '2026-11-25' }]);
    expect(await storage.getEvent('eeee1111-ffff')).toBeNull();
  });

  test('resolveEventId matches only the user\'s ids', async () => {
    // eeee1111-ffff is another user's: no ambiguity, and not found.
    expect(await storage.resolveEventId('eeee1')).toBe('eeee1111-aaaa');
    expect(await storage.resolveEventId('eeee1111-f')).toBeNull();
    await expect(storage.resolveEventId('eeee')).rejects.toThrow(/Ambiguous/);
  });

  test('payEvent writes only that event', async () => {
    await storage.payEvent('eeee1111-aaaa', { paid_on: '2026-12-01', paid_amount: 412, payment_ref: 'chk' });
    expectQuery(db, { table: 'brainy_events', op: 'update', filters: [byUser, ['eq', 'id', 'eeee1111-aaaa']] });
    const paid = db.rows('brainy_events').filter((r) => r.paid_on).map((r) => r.id);
    expect(paid).toEqual(['eeee1111-aaaa']);
  });

  test('deleteEvent deletes only that event', async () => {
    await storage.deleteEvent('eeee2222-bbbb');
    expectQuery(db, { table: 'brainy_events', op: 'delete', filters: [byUser, ['eq', 'id', 'eeee2222-bbbb']] });
    expect(ids(db.rows('brainy_events'))).toEqual(['eeee1111-aaaa', 'eeee3333-cccc', 'eeee1111-ffff']);
    await expect(storage.deleteEvent('eeee1111-ffff')).rejects.toThrow(/not found/);
  });
});
