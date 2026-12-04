// CLI for recurring TODOs: todo complete / skip / upcoming, the archive alias,
// recurring details on todo get and delete, and the recurrence resource.
// Harness follows test/cli-captures.test.js (DEVELOPMENT.md).
const fs = require('fs');
const os = require('os');
const path = require('path');

const mockStorage = {
  listCaptures: jest.fn(),
  getCapture: jest.fn(),
  processCapture: jest.fn(),
  downloadMedia: jest.fn(),
  uploadCaptureMedia: jest.fn(),
  listTodos: jest.fn(),
  getTodo: jest.fn(),
  createTodo: jest.fn(),
  updateTodo: jest.fn(),
  deleteTodo: jest.fn(),
  completeTodo: jest.fn(),
  listKnowledge: jest.fn(),
  getKnowledge: jest.fn(),
  searchKnowledge: jest.fn(),
  upsertKnowledge: jest.fn(),
  exportAll: jest.fn(),
  checkIntegrity: jest.fn(),
  promoteScheduled: jest.fn(),
  recordEvent: jest.fn(),
  listEvents: jest.fn(),
  resolveEventId: jest.fn(),
  getEvent: jest.fn(),
  payEvent: jest.fn(),
  deleteEvent: jest.fn(),
  listEventKinds: jest.fn(),
  createRecurrence: jest.fn(),
  updateRecurrence: jest.fn(),
  stopRecurrence: jest.fn(),
  listRecurrences: jest.fn(),
  getRecurrence: jest.fn(),
  recurrenceHistory: jest.fn(),
  upcoming: jest.fn(),
  listCollateral: jest.fn(),
  addCollateral: jest.fn(),
  removeCollateral: jest.fn(),
  getCollateral: jest.fn(),
  listKnowledgeAttachments: jest.fn(),
  addKnowledgeAttachment: jest.fn(),
  removeKnowledgeAttachment: jest.fn(),
  getKnowledgeAttachment: jest.fn(),
  recordRunEvent: jest.fn(),
};

jest.mock('../backend/storage', () => ({
  getStorage: () => mockStorage,
}));

jest.mock('../backend/capture-service', () => ({
  listCapturesWithMedia: jest.fn(),
  getCapture: jest.fn(),
  processCapture: jest.fn(),
  getCaptureMediaUrls: jest.fn(),
}));

const { main } = require('../backend/cli.js');
const { runCLI: run } = require('./helpers/run-cli');

function runCLI(args) {
  return run(main, args, { join: true });
}

const tmpFiles = [];
function tmpFile(content) {
  const p = path.join(os.tmpdir(), `brainy-recur-${Date.now()}-${Math.random().toString(36).slice(2)}.md`);
  fs.writeFileSync(p, content);
  tmpFiles.push(p);
  return p;
}
afterAll(() => tmpFiles.forEach((p) => { try { fs.unlinkSync(p); } catch (_) { /* ignore */ } }));

function pad(n) { return String(n).padStart(2, '0'); }
function localDate(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const NEXT = { name: 'fridge', due: '2027-05-20', status: 'scheduled', scheduled_date: '2027-05-13' };

beforeEach(() => {
  jest.clearAllMocks();
  delete process.env.BRAINY_RUN_ID;
});

describe('todo complete', () => {
  test('calls completeTodo with the date and summary, and reports the next occurrence', async () => {
    mockStorage.completeTodo.mockResolvedValue({ name: 'fridge', year_month: '2026_11', outcome: 'done', next: NEXT, rule_stopped: false });
    const { output, exitCode } = await runCLI(['todo', 'complete', 'fridge', '--date', '2026-11-20', '--summary-text', 'Swapped it']);
    expect(exitCode).toBe(0);
    expect(mockStorage.completeTodo).toHaveBeenCalledWith('fridge', {
      completionDate: '2026-11-20', summaryText: 'Swapped it', outcome: 'done',
    });
    expect(output).toContain('Completed: fridge -> 2026_11');
    expect(output).toContain('Next: fridge due 2027-05-20 [scheduled, shows up 2027-05-13]');
  });

  test('works for a one-off with no flags (the date is local today; the summary defaults in the database)', async () => {
    // Not the database's current_date: that is UTC, a day ahead on a Pacific evening.
    mockStorage.completeTodo.mockResolvedValue({ name: 'x', year_month: '2026_11', outcome: 'done', next: null, rule_stopped: false });
    const { output } = await runCLI(['todo', 'complete', 'x']);
    expect(mockStorage.completeTodo).toHaveBeenCalledWith('x', { completionDate: localDate(), summaryText: undefined, outcome: 'done' });
    expect(output).toBe('Completed: x -> 2026_11');
  });

  test('says so when the rule reached its until date and stopped', async () => {
    mockStorage.completeTodo.mockResolvedValue({ name: 'x', year_month: '2026_11', outcome: 'done', next: null, rule_stopped: true });
    const { output } = await runCLI(['todo', 'complete', 'x']);
    expect(output).toMatch(/until date.*stopped/);
  });

  test('rejects a malformed --date without calling storage', async () => {
    const { errors, exitCode } = await runCLI(['todo', 'complete', 'x', '--date', '20-11-2026']);
    expect(exitCode).toBe(1);
    expect(errors).toMatch(/--date/);
    expect(mockStorage.completeTodo).not.toHaveBeenCalled();
  });

  test('needs a name', async () => {
    const { exitCode, errors } = await runCLI(['todo', 'complete']);
    expect(exitCode).toBe(1);
    expect(errors).toBe('Usage: todo complete <name> [--date <YYYY-MM-DD>] [--summary-text "<text>"]');
    expect(mockStorage.completeTodo).not.toHaveBeenCalled();
  });

  test('json output is the database result', async () => {
    const result = { name: 'x', year_month: '2026_11', outcome: 'done', next: null, rule_stopped: false };
    mockStorage.completeTodo.mockResolvedValue(result);
    const { output } = await runCLI(['todo', 'complete', 'x', '--format', 'json']);
    expect(JSON.parse(output)).toEqual(result);
  });

  test('is audited inside a job run', async () => {
    process.env.BRAINY_RUN_ID = 'run-1';
    mockStorage.completeTodo.mockResolvedValue({ name: 'x', year_month: '2026_11', next: null });
    await runCLI(['todo', 'complete', 'x', '--summary-text', 'ok']);
    expect(mockStorage.recordRunEvent).toHaveBeenCalledWith(expect.objectContaining({ action: 'complete', targetType: 'todo', target: 'x' }));
  });
});

describe('todo skip', () => {
  test('completes with outcome skipped', async () => {
    mockStorage.completeTodo.mockResolvedValue({ name: 'fridge', year_month: '2026_11', outcome: 'skipped', next: NEXT });
    const { output } = await runCLI(['todo', 'skip', 'fridge', '--summary-text', 'Still clean']);
    expect(mockStorage.completeTodo).toHaveBeenCalledWith('fridge', { completionDate: localDate(), summaryText: 'Still clean', outcome: 'skipped' });
    expect(output).toContain('Skipped: fridge -> 2026_11');
    expect(output).toContain('Next: fridge due 2027-05-20');
  });

  test('does not take --date', async () => {
    const { exitCode, errors } = await runCLI(['todo', 'skip', 'fridge', '--date', '2026-11-20']);
    expect(exitCode).toBe(1);
    expect(errors).toContain('--date');
  });
});

describe('todo archive is an alias for complete', () => {
  test('calls completeTodo and keeps its output', async () => {
    mockStorage.completeTodo.mockResolvedValue({ name: 'old', year_month: '2026_04', outcome: 'done', next: null });
    const { output } = await runCLI(['todo', 'archive', 'old', '--summary-text', 'Done.', '--completion-date', '2026-04-11']);
    expect(mockStorage.completeTodo).toHaveBeenCalledWith('old', { summaryText: 'Done.', completionDate: '2026-04-11', outcome: 'done' });
    expect(output).toBe('Archived: old -> 2026_04');
  });

  test('a recurring TODO archived this way still gets its next occurrence reported', async () => {
    mockStorage.completeTodo.mockResolvedValue({ name: 'fridge', year_month: '2026_11', outcome: 'done', next: NEXT });
    const { output } = await runCLI(['todo', 'archive', 'fridge', '--summary-text', 'Done.']);
    expect(output).toContain('Next: fridge due 2027-05-20');
  });
});

describe('todo delete on a recurring TODO', () => {
  test('surfaces the database error and its hint, exit 1', async () => {
    const err = Object.assign(new Error('TODO "fridge" repeats (rule "fridge"), so it cannot be deleted'), {
      code: 'BRR01', hint: 'Finish it with "todo complete fridge" or "todo skip fridge", or end the rule with "recurrence stop fridge".',
    });
    mockStorage.deleteTodo.mockRejectedValue(err);
    const { output, errors, exitCode } = await runCLI(['todo', 'delete', 'fridge']);
    expect(exitCode).toBe(1);
    expect(errors).toContain('repeats');
    expect(errors).toContain('todo skip fridge');
    expect(errors).toContain('recurrence stop fridge');
    expect(output).not.toContain('Deleted');
  });
});

describe('todo get on a recurring TODO', () => {
  const base = {
    name: 'fridge', summary: 's', status: 'active', priority: 'P2', category: 'home', due: '2027-05-20',
    scheduled_date: null, blocked_by: [], notes: null, collateral: [], area: 'kitchen', knowledge_path: 'home/fridge.md',
  };

  test('shows the rule and the last completion', async () => {
    mockStorage.getTodo.mockResolvedValue({
      ...base, recurrence: { name: 'fridge', every_n: 12, unit: 'month', anchor: 'completion', lead_days: 7, until: null, last_done: '2026-05-01' },
    });
    const { output } = await runCLI(['todo', 'get', 'fridge']);
    expect(output).toContain('Repeats every 12 months (from completion), last done 2026-05-01');
    expect(output).toContain('Area: kitchen');
    expect(output).toContain('Knowledge: home/fridge.md');
  });

  test('fixed schedules, singular units, never done, until', async () => {
    mockStorage.getTodo.mockResolvedValue({
      ...base, recurrence: { name: 'other-rule', every_n: 1, unit: 'year', anchor: 'fixed', lead_days: 30, until: '2030-01-01', last_done: null },
    });
    const { output } = await runCLI(['todo', 'get', 'fridge']);
    expect(output).toContain('Repeats every year (fixed schedule), not done yet, until 2030-01-01 (rule: other-rule)');
  });

  test('a one-off shows no Repeats line', async () => {
    mockStorage.getTodo.mockResolvedValue({ ...base, area: null, knowledge_path: null, recurrence: null });
    const { output } = await runCLI(['todo', 'get', 'fridge']);
    expect(output).not.toContain('Repeats');
    expect(output).not.toContain('Area:');
  });
});

describe('todo upcoming', () => {
  const rows = [
    { name: 'late', summary: 'Late one', due: '2026-11-01', status: 'active', priority: 'P1', projected: false, overdue: true },
    { name: 'soon', summary: 'Soon', due: '2026-12-01', status: 'scheduled', priority: 'P2', projected: false, overdue: false },
    { name: 'soon', summary: 'Soon', due: '2027-06-01', status: null, priority: 'P2', projected: true, overdue: false },
  ];

  test('defaults to the next 30 days, overdue included', async () => {
    mockStorage.upcoming.mockResolvedValue(rows);
    const { output, exitCode } = await runCLI(['todo', 'upcoming']);
    expect(exitCode).toBe(0);
    expect(mockStorage.upcoming).toHaveBeenCalledWith({ from: null, to: localDate(30), category: undefined });
    const lines = output.split('\n');
    expect(lines[0]).toBe('- 2026-11-01 OVERDUE late — Late one [active] P1');
    expect(lines[1]).toBe('- 2026-12-01 soon — Soon [scheduled] P2');
    expect(lines[2]).toBe('- 2027-06-01 (projected) soon — Soon P2');
  });

  test('--days and --category', async () => {
    mockStorage.upcoming.mockResolvedValue([]);
    const { output } = await runCLI(['todo', 'upcoming', '--days', '90', '--category', 'home']);
    expect(mockStorage.upcoming).toHaveBeenCalledWith({ from: null, to: localDate(90), category: 'home' });
    expect(output).toBe('Nothing due.');
  });

  test('--from/--to give an exact range', async () => {
    mockStorage.upcoming.mockResolvedValue([]);
    await runCLI(['todo', 'upcoming', '--from', '2027-01-01', '--to', '2027-03-31']);
    expect(mockStorage.upcoming).toHaveBeenCalledWith({ from: '2027-01-01', to: '2027-03-31', category: undefined });
  });

  test.each([
    [['--days', '0'], 'todo upcoming: --days must be a whole number of at least 1, got "0"'],
    [['--days', 'ten'], 'todo upcoming: --days must be a whole number of at least 1, got "ten"'],
    [['--days', '5', '--to', '2027-01-01'], 'todo upcoming: use either --days or --from/--to, not both.'],
    [['--from', '2027-01-01'], 'todo upcoming: --from needs --to (or use --days <n>).'],
    [['--from', '2027-02-01', '--to', '2027-01-01'], 'todo upcoming: --from 2027-02-01 is after --to 2027-01-01'],
    [['--to', '2027-13-01'], 'todo upcoming: --to must be a date (YYYY-MM-DD), got "2027-13-01"'],
  ])('rejects %j without calling storage', async (flags, message) => {
    const { exitCode, errors } = await runCLI(['todo', 'upcoming', ...flags]);
    expect(exitCode).toBe(1);
    expect(errors).toBe(message);
    expect(mockStorage.upcoming).not.toHaveBeenCalled();
  });
});

describe('recurrence create', () => {
  const required = ['--name', 'boards', '--summary', 'Oil the boards', '--every', '6', '--unit', 'month', '--anchor', 'completion', '--first-due', '2027-01-01'];

  test('maps the flags onto createRecurrence and reports the first TODO', async () => {
    mockStorage.createRecurrence.mockResolvedValue({ name: 'boards', every_n: 6, unit: 'month', anchor: 'completion', open: { name: 'boards', due: '2027-01-01', status: 'scheduled', scheduled_date: '2026-12-25' } });
    const notes = tmpFile('- mineral oil');
    const { output, exitCode } = await runCLI(['recurrence', 'create', ...required,
      '--lead-days', '7', '--until', '2030-01-01', '--priority', 'P3', '--category', 'home', '--area', 'kitchen',
      '--knowledge-path', 'home/kitchen.md', '--field', 'notes', '--file', notes]);
    expect(exitCode).toBe(0);
    expect(mockStorage.createRecurrence).toHaveBeenCalledWith({
      name: 'boards', summary: 'Oil the boards', every_n: 6, unit: 'month', anchor: 'completion', first_due: '2027-01-01',
      lead_days: 7, until: '2030-01-01', priority: 'P3', category: 'home', area: 'kitchen', knowledge_path: 'home/kitchen.md',
      notes_template: '- mineral oil', adopt: false,
    });
    expect(output).toContain('Created rule: boards, every 6 months (from completion)');
    expect(output).toContain('First TODO: boards due 2027-01-01 [scheduled, shows up 2026-12-25]');
  });

  test('--adopt attaches the existing TODO', async () => {
    mockStorage.createRecurrence.mockResolvedValue({ name: 'boards', every_n: 6, unit: 'month', anchor: 'completion', open: { name: 'boards', due: '2027-01-01', status: 'active' } });
    const { output } = await runCLI(['recurrence', 'create', ...required, '--adopt']);
    expect(mockStorage.createRecurrence.mock.calls[0][0].adopt).toBe(true);
    expect(output).toContain('Adopted TODO: boards due 2027-01-01 [active]');
  });

  test.each([
    ['--name', /--name/],
    ['--summary', /--summary/],
    ['--every', /--every/],
    ['--unit', /--unit/],
    ['--anchor', /--anchor/],
    ['--first-due', /--first-due/],
  ])('requires %s', async (flag, message) => {
    const i = required.indexOf(flag);
    const args = [...required.slice(0, i), ...required.slice(i + 2)];
    const { exitCode, errors } = await runCLI(['recurrence', 'create', ...args]);
    expect(exitCode).toBe(1);
    expect(errors).toMatch(message);
    expect(mockStorage.createRecurrence).not.toHaveBeenCalled();
  });

  test.each([
    [['--every', '0'], /--every/],
    [['--every', '1.5'], /--every/],
    [['--unit', 'fortnight'], /--unit/],
    [['--anchor', 'whenever'], /--anchor/],
    [['--first-due', 'tomorrow'], /--first-due/],
    [['--lead-days', '-1'], /--lead-days/],
    [['--until', '2027-02-30'], /--until/],
    [['--priority', 'P9'], /--priority/],
  ])('rejects %j', async (override, message) => {
    const args = [...required];
    const i = args.indexOf(override[0]);
    if (i === -1) args.push(...override); else args[i + 1] = override[1];
    const { exitCode, errors } = await runCLI(['recurrence', 'create', ...args]);
    expect(exitCode).toBe(1);
    expect(errors).toMatch(message);
    expect(mockStorage.createRecurrence).not.toHaveBeenCalled();
  });

  test('is audited inside a job run', async () => {
    process.env.BRAINY_RUN_ID = 'run-1';
    mockStorage.createRecurrence.mockResolvedValue({ name: 'boards', every_n: 6, unit: 'month', anchor: 'completion', open: null });
    await runCLI(['recurrence', 'create', ...required]);
    expect(mockStorage.recordRunEvent).toHaveBeenCalledWith(expect.objectContaining({ action: 'create', targetType: 'recurrence', target: 'boards' }));
  });
});

describe('recurrence update', () => {
  test('maps the flags onto changes, empty values clear, --recompute passes through', async () => {
    mockStorage.updateRecurrence.mockResolvedValue({ name: 'boards' });
    const { output, exitCode } = await runCLI(['recurrence', 'update', 'boards', '--every', '3', '--area', '', '--until', '', '--lead-days', '0', '--recompute']);
    expect(exitCode).toBe(0);
    expect(mockStorage.updateRecurrence).toHaveBeenCalledWith('boards', { every_n: 3, area: null, until: null, lead_days: 0 }, { recompute: true });
    expect(output).toContain('Updated rule: boards');
  });

  test('--field notes --file sets the notes template; --clear blanks it', async () => {
    mockStorage.updateRecurrence.mockResolvedValue({ name: 'boards' });
    await runCLI(['recurrence', 'update', 'boards', '--field', 'notes', '--file', tmpFile('new')]);
    expect(mockStorage.updateRecurrence).toHaveBeenLastCalledWith('boards', { notes_template: 'new' }, { recompute: false });
    await runCLI(['recurrence', 'update', 'boards', '--field', 'notes', '--clear']);
    expect(mockStorage.updateRecurrence).toHaveBeenLastCalledWith('boards', { notes_template: null }, { recompute: false });
  });

  test('--recompute alone is allowed', async () => {
    mockStorage.updateRecurrence.mockResolvedValue({ name: 'boards' });
    await runCLI(['recurrence', 'update', 'boards', '--recompute']);
    expect(mockStorage.updateRecurrence).toHaveBeenCalledWith('boards', {}, { recompute: true });
  });

  test('nothing to update is an error', async () => {
    const { exitCode, errors } = await runCLI(['recurrence', 'update', 'boards']);
    expect(exitCode).toBe(1);
    expect(errors).toMatch(/^Usage: recurrence update .*\nNothing to update: pass at least one rule option/);
    expect(mockStorage.updateRecurrence).not.toHaveBeenCalled();
  });

  test('takes no --name (rules are not renamed)', async () => {
    const { exitCode, errors } = await runCLI(['recurrence', 'update', 'boards', '--name', 'x']);
    expect(exitCode).toBe(1);
    expect(errors).toContain('--name');
  });
});

describe('recurrence stop', () => {
  test('reports the TODO that became a one-off', async () => {
    mockStorage.stopRecurrence.mockResolvedValue({ name: 'boards', stopped: true, detached_todo: 'boards' });
    const { output } = await runCLI(['recurrence', 'stop', 'boards']);
    expect(mockStorage.stopRecurrence).toHaveBeenCalledWith('boards');
    expect(output).toContain('Stopped rule: boards');
    expect(output).toContain("'boards' is now a one-off TODO");
  });
});

describe('recurrence list / get / history', () => {
  const rule = {
    id: 'r1', name: 'boards', summary: 'Oil', every_n: 6, unit: 'month', anchor: 'fixed', lead_days: 7, first_due: '2026-05-15',
    until: null, status: 'active', priority: 'P3', category: 'home', area: 'kitchen', knowledge_path: null, notes_template: null,
  };

  test('list: one line per rule with its next due date', async () => {
    mockStorage.listRecurrences.mockResolvedValue([
      { ...rule, open: { name: 'boards', due: '2027-05-15', status: 'scheduled' } },
      { ...rule, name: 'old', status: 'stopped', open: null },
    ]);
    const { output } = await runCLI(['recurrence', 'list', '--all', '--category', 'home']);
    expect(mockStorage.listRecurrences).toHaveBeenCalledWith({ category: 'home', all: true });
    expect(output).toContain('- **boards** — Oil · every 6 months (fixed schedule) · next due 2027-05-15 [P3] (kitchen)');
    expect(output).toContain('- **old** — Oil · every 6 months (fixed schedule) · stopped [P3] (kitchen)');
  });

  test('list: empty', async () => {
    mockStorage.listRecurrences.mockResolvedValue([]);
    const { output } = await runCLI(['recurrence', 'list']);
    expect(output).toBe('No recurrence rules.');
  });

  test('get: the rule, next due (overdue flagged) and recent completions', async () => {
    mockStorage.getRecurrence.mockResolvedValue({
      ...rule, open: { name: 'boards', due: '2001-01-01', status: 'active' },
      history: [{ todo_name: 'boards', completion_date: '2000-07-01', outcome: 'skipped', summary_text: 'Not needed' }],
    });
    const { output } = await runCLI(['recurrence', 'get', 'boards']);
    expect(output).toContain('# boards');
    expect(output).toContain('Repeats every 6 months (fixed schedule) from 2026-05-15, shows up 7 days before');
    expect(output).toContain('Next due: 2001-01-01 (OVERDUE) — TODO boards [active]');
    expect(output).toContain('- 2000-07-01 skipped — Not needed');
  });

  test('get: unknown rule', async () => {
    mockStorage.getRecurrence.mockResolvedValue(null);
    const { exitCode, errors } = await runCLI(['recurrence', 'get', 'nope']);
    expect(exitCode).toBe(1);
    expect(errors).toContain("Recurrence rule 'nope' not found");
  });

  test('history: every completion', async () => {
    mockStorage.recurrenceHistory.mockResolvedValue([
      { todo_name: 'boards', completion_date: '2026-07-01', outcome: 'done', summary_text: 'Oiled\n\nmore' },
    ]);
    const { output } = await runCLI(['recurrence', 'history', 'boards']);
    expect(output).toBe('- 2026-07-01 done — Oiled');
  });
});

describe('recurrence help', () => {
  test('is listed in the main help and has its own', async () => {
    expect((await runCLI(['help'])).output).toContain('recurrence');
    const { output } = await runCLI(['recurrence', 'help']);
    expect(output).toContain('create --name');
    expect(output).toContain('--adopt');
  });
});

describe('recurrence error paths', () => {
  test('an unknown recurrence action is reported, with the recurrence help on stdout', async () => {
    const { exitCode, errors, output } = await runCLI(['recurrence', 'explode']);
    expect(exitCode).toBe(1);
    expect(errors).toBe('Unknown recurrence action: explode\n');
    expect(output).toMatch(/^Usage: node backend\/cli\.js recurrence /);
    const called = Object.keys(mockStorage).filter((k) => mockStorage[k].mock.calls.length);
    expect(called).toEqual([]);
  });
});
