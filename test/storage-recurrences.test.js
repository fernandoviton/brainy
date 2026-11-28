// Storage layer for recurring TODOs: thin calls into the database functions
// in sql/setup.sql (their behaviour is tested in sql-recurrences.test.js).
const mockSupabase = require('./helpers/mock-supabase');

jest.mock('../backend/supabase-client', () => mockSupabase);

const storage = require('../backend/storage-supabase');

const { supabase } = mockSupabase;

beforeEach(() => {
  jest.clearAllMocks();
  mockSupabase.resetMock();
});

// A thenable chain that records its filters and resolves to `result`.
function chain(result) {
  const c = {};
  for (const m of ['select', 'insert', 'update', 'delete', 'eq', 'neq', 'in', 'order', 'limit', 'not', 'is']) {
    c[m] = jest.fn(() => c);
  }
  c.single = jest.fn(() => Promise.resolve(result));
  c.maybeSingle = jest.fn(() => Promise.resolve(result));
  c.then = (resolve, reject) => Promise.resolve(result).then(resolve, reject);
  return c;
}

// Route supabase.from(table) to a queue of results per table.
function routeTables(byTable) {
  const chains = {};
  supabase.from.mockImplementation((table) => {
    const queue = byTable[table];
    if (!queue || !queue.length) throw new Error(`unexpected query on ${table}`);
    const c = chain(queue.shift());
    (chains[table] = chains[table] || []).push(c);
    return c;
  });
  return chains;
}

describe('completeTodo', () => {
  test('calls brainy_complete_todo and returns its result', async () => {
    const result = { name: 'a', archived: true, year_month: '2026_05', outcome: 'done', next: null };
    supabase.rpc.mockResolvedValue({ data: result, error: null });
    const res = await storage.completeTodo('a', { summaryText: 'done', completionDate: '2026-05-01' });
    expect(supabase.rpc).toHaveBeenCalledWith('brainy_complete_todo', {
      p_name: 'a', p_completed_on: '2026-05-01', p_summary: 'done', p_outcome: 'done',
    });
    expect(res).toEqual(result);
  });

  test('leaves the date to the database when none is given, and passes skipped', async () => {
    supabase.rpc.mockResolvedValue({ data: { name: 'a' }, error: null });
    await storage.completeTodo('a', { outcome: 'skipped' });
    expect(supabase.rpc).toHaveBeenCalledWith('brainy_complete_todo', { p_name: 'a', p_outcome: 'skipped' });
  });

  test('throws the database error (with its code and hint)', async () => {
    const error = { message: 'TODO "a" not found', code: 'P0002', hint: null };
    supabase.rpc.mockResolvedValue({ data: null, error });
    await expect(storage.completeTodo('a', {})).rejects.toBe(error);
  });

  test('archiveTodo is gone: completeTodo is the single archive path', () => {
    expect(storage.archiveTodo).toBeUndefined();
  });
});

describe('getTodo on a recurring TODO', () => {
  test('includes its rule and the last time it was done', async () => {
    routeTables({
      brainy_todos: [{ data: { id: 't1', name: 'fridge', status: 'active', recurrence_id: 'r1', area: 'kitchen', knowledge_path: 'home/fridge.md' }, error: null }],
      brainy_todo_collateral: [{ data: [], error: null }],
      brainy_recurrences: [{ data: { id: 'r1', name: 'fridge', every_n: 6, unit: 'month', anchor: 'completion', lead_days: 7, until: null, status: 'active' }, error: null }],
      brainy_archive_entries: [{ data: [{ completion_date: '2026-05-01' }], error: null }],
    });
    const t = await storage.getTodo('fridge');
    expect(t).toMatchObject({ area: 'kitchen', knowledge_path: 'home/fridge.md', recurrence_id: 'r1' });
    expect(t.recurrence).toEqual({
      name: 'fridge', every_n: 6, unit: 'month', anchor: 'completion', lead_days: 7, until: null, last_done: '2026-05-01',
    });
  });

  test('a one-off TODO has recurrence null and makes no extra queries', async () => {
    const chains = routeTables({
      brainy_todos: [{ data: { id: 't1', name: 'x', status: 'active', recurrence_id: null }, error: null }],
      brainy_todo_collateral: [{ data: [], error: null }],
    });
    const t = await storage.getTodo('x');
    expect(t.recurrence).toBeNull();
    expect(Object.keys(chains).sort()).toEqual(['brainy_todo_collateral', 'brainy_todos']);
  });
});

describe('createRecurrence', () => {
  test('maps the fields onto brainy_create_recurrence and returns the rule with its open TODO', async () => {
    supabase.rpc.mockResolvedValue({ data: { id: 'r1', name: 'boards', first_due: '2027-01-01' }, error: null });
    routeTables({ brainy_todos: [{ data: { name: 'boards', due: '2027-01-01', status: 'scheduled', scheduled_date: '2026-12-25' }, error: null }] });
    const res = await storage.createRecurrence({
      name: 'boards', summary: 'Oil', every_n: 6, unit: 'month', anchor: 'completion', first_due: '2027-01-01',
      lead_days: 7, priority: 'P3', category: 'home', area: 'kitchen', knowledge_path: 'home/k.md',
      notes_template: '- oil', adopt: true,
    });
    expect(supabase.rpc).toHaveBeenCalledWith('brainy_create_recurrence', {
      p_name: 'boards', p_summary: 'Oil', p_every_n: 6, p_unit: 'month', p_anchor: 'completion', p_first_due: '2027-01-01',
      p_lead_days: 7, p_priority: 'P3', p_category: 'home', p_area: 'kitchen', p_knowledge_path: 'home/k.md',
      p_notes_template: '- oil', p_adopt: true,
    });
    expect(res).toMatchObject({ name: 'boards', open: { name: 'boards', status: 'scheduled' } });
  });

  test('omits unset optional fields so the database defaults apply', async () => {
    supabase.rpc.mockResolvedValue({ data: { id: 'r1', name: 'b' }, error: null });
    routeTables({ brainy_todos: [{ data: null, error: null }] });
    await storage.createRecurrence({ name: 'b', summary: 's', every_n: 1, unit: 'year', anchor: 'fixed', first_due: '2027-01-01' });
    expect(supabase.rpc.mock.calls[0][1]).toEqual({
      p_name: 'b', p_summary: 's', p_every_n: 1, p_unit: 'year', p_anchor: 'fixed', p_first_due: '2027-01-01',
    });
  });
});

describe('updateRecurrence', () => {
  test('passes the changes object and the recompute flag', async () => {
    supabase.rpc.mockResolvedValue({ data: { name: 'b', every_n: 3 }, error: null });
    const res = await storage.updateRecurrence('b', { every_n: 3, area: null }, { recompute: true });
    expect(supabase.rpc).toHaveBeenCalledWith('brainy_update_recurrence', {
      p_name: 'b', p_changes: { every_n: 3, area: null }, p_recompute_open: true,
    });
    expect(res).toEqual({ name: 'b', every_n: 3 });
  });
});

describe('stopRecurrence', () => {
  test('sets the rule to stopped and reports the TODO it detached', async () => {
    const chains = routeTables({
      brainy_recurrences: [
        { data: { id: 'r1', name: 'b', status: 'active' }, error: null },
        { data: [{ id: 'r1', name: 'b', status: 'stopped', stopped_at: 'now' }], error: null },
      ],
      brainy_todos: [{ data: { name: 'b' }, error: null }],
    });
    const res = await storage.stopRecurrence('b');
    expect(chains.brainy_recurrences[1].update).toHaveBeenCalledWith({ status: 'stopped' });
    expect(chains.brainy_recurrences[1].eq).toHaveBeenCalledWith('id', 'r1');
    expect(res).toEqual({ name: 'b', stopped: true, detached_todo: 'b' });
  });

  test('unknown or already stopped rules are errors', async () => {
    routeTables({ brainy_recurrences: [{ data: null, error: null }] });
    await expect(storage.stopRecurrence('nope')).rejects.toThrow(/not found/);
    routeTables({ brainy_recurrences: [{ data: { id: 'r1', name: 'b', status: 'stopped' }, error: null }] });
    await expect(storage.stopRecurrence('b')).rejects.toThrow(/already stopped/);
  });
});

describe('listRecurrences', () => {
  test('active rules by default, each with its open TODO', async () => {
    const chains = routeTables({
      brainy_recurrences: [{ data: [{ id: 'r1', name: 'a' }, { id: 'r2', name: 'b' }], error: null }],
      brainy_todos: [{ data: [{ recurrence_id: 'r1', name: 'a', due: '2027-01-01', status: 'scheduled' }], error: null }],
    });
    const rows = await storage.listRecurrences({ category: 'home' });
    expect(chains.brainy_recurrences[0].eq).toHaveBeenCalledWith('status', 'active');
    expect(chains.brainy_recurrences[0].eq).toHaveBeenCalledWith('category', 'home');
    expect(chains.brainy_todos[0].in).toHaveBeenCalledWith('recurrence_id', ['r1', 'r2']);
    expect(rows).toEqual([
      { id: 'r1', name: 'a', open: { name: 'a', due: '2027-01-01', status: 'scheduled' } },
      { id: 'r2', name: 'b', open: null },
    ]);
  });

  test('--all includes stopped rules', async () => {
    const chains = routeTables({ brainy_recurrences: [{ data: [], error: null }] });
    await storage.listRecurrences({ all: true });
    expect(chains.brainy_recurrences[0].eq).not.toHaveBeenCalledWith('status', 'active');
  });
});

describe('getRecurrence and recurrenceHistory', () => {
  test('getRecurrence returns the rule, its open TODO and the last few completions', async () => {
    const chains = routeTables({
      brainy_recurrences: [{ data: { id: 'r1', name: 'a' }, error: null }],
      brainy_todos: [{ data: { name: 'a', due: '2027-01-01', status: 'active' }, error: null }],
      brainy_archive_entries: [{ data: [{ completion_date: '2026-07-01', outcome: 'done' }], error: null }],
    });
    const r = await storage.getRecurrence('a');
    expect(r).toEqual({
      id: 'r1', name: 'a', open: { name: 'a', due: '2027-01-01', status: 'active' },
      history: [{ completion_date: '2026-07-01', outcome: 'done' }],
    });
    expect(chains.brainy_archive_entries[0].limit).toHaveBeenCalledWith(5);
  });

  test('getRecurrence returns null for an unknown rule', async () => {
    routeTables({ brainy_recurrences: [{ data: null, error: null }] });
    expect(await storage.getRecurrence('nope')).toBeNull();
  });

  test('recurrenceHistory lists every archived occurrence, newest first', async () => {
    const chains = routeTables({
      brainy_recurrences: [{ data: { id: 'r1', name: 'a' }, error: null }],
      brainy_archive_entries: [{ data: [{ completion_date: '2026-07-01' }, { completion_date: '2026-01-01' }], error: null }],
    });
    const rows = await storage.recurrenceHistory('a');
    expect(rows).toHaveLength(2);
    expect(chains.brainy_archive_entries[0].eq).toHaveBeenCalledWith('recurrence_id', 'r1');
    expect(chains.brainy_archive_entries[0].order).toHaveBeenCalledWith('completion_date', { ascending: false });
  });
});

describe('upcoming', () => {
  test('calls brainy_upcoming with the range and filters', async () => {
    supabase.rpc.mockResolvedValue({ data: [{ name: 'a' }], error: null });
    const rows = await storage.upcoming({ from: null, to: '2027-01-01', category: 'home' });
    expect(supabase.rpc).toHaveBeenCalledWith('brainy_upcoming', {
      p_from: null, p_to: '2027-01-01', p_category: 'home', p_recurrence_id: null,
    });
    expect(rows).toEqual([{ name: 'a' }]);
  });
});

describe('exportAll', () => {
  test('includes brainy_recurrences', async () => {
    supabase.from.mockImplementation((table) => chain({ data: table === 'brainy_recurrences' ? [{ name: 'r' }] : [], error: null }));
    const data = await storage.exportAll();
    expect(data.recurrences).toEqual([{ name: 'r' }]);
  });
});
