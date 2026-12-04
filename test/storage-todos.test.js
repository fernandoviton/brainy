const mockSupabase = require('./helpers/mock-supabase');

jest.mock('../backend/supabase-client', () => mockSupabase);

const storage = require('../backend/storage-supabase');

beforeEach(() => {
  jest.clearAllMocks();
  mockSupabase.resetMock();
});

// archiveTodo's collateral snapshot now happens inside brainy_complete_todo:
// see test/sql-recurrences.test.js.

// A todo carries a scheduled_date iff its status is 'scheduled'; `due` is always optional.
describe('createTodo - schedule invariant', () => {
  test('rejects status=scheduled without a scheduled_date', async () => {
    await expect(storage.createTodo({ name: 'a', status: 'scheduled' }))
      .rejects.toThrow(/scheduled_date/);
  });

  test('rejects a scheduled_date when status is not scheduled', async () => {
    await expect(storage.createTodo({ name: 'a', status: 'active', scheduled_date: '2026-08-31' }))
      .rejects.toThrow(/scheduled/);
  });

  test('rejects a scheduled_date when status defaults to inbox', async () => {
    await expect(storage.createTodo({ name: 'a', scheduled_date: '2026-08-31' }))
      .rejects.toThrow(/scheduled/);
  });

  test('allows status=scheduled with a scheduled_date', async () => {
    const res = await storage.createTodo({ name: 'a', status: 'scheduled', scheduled_date: '2026-08-31' });
    expect(res.status).toBe('scheduled');
  });
});

describe('createTodo - notes', () => {
  function captureInsert() {
    const chain = {
      select: jest.fn().mockReturnThis(),
      insert: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
    };
    chain.then = function (resolve) { return resolve({ data: null, error: null }); };
    mockSupabase.supabase.from.mockImplementation(() => chain);
    return chain;
  }

  test('persists notes when supplied', async () => {
    const chain = captureInsert();
    await storage.createTodo({ name: 'a', summary: 's', notes: 'Oct 23–25 — hello' });
    expect(chain.insert.mock.calls[0][0].notes).toBe('Oct 23–25 — hello');
  });

  test('stores null when no notes are supplied', async () => {
    const chain = captureInsert();
    await storage.createTodo({ name: 'a', summary: 's' });
    expect(chain.insert.mock.calls[0][0].notes).toBeNull();
  });
});

describe('updateTodo - schedule invariant', () => {
  test('rejects moving to scheduled with no scheduled_date provided or existing', async () => {
    mockSupabase.setMockSingle({ status: 'active', scheduled_date: null });
    await expect(storage.updateTodo('t', { status: 'scheduled' }))
      .rejects.toThrow(/scheduled_date/);
  });

  test('rejects setting a scheduled_date on a todo that stays non-scheduled', async () => {
    mockSupabase.setMockSingle({ status: 'active', scheduled_date: null });
    await expect(storage.updateTodo('t', { scheduled_date: '2026-08-31' }))
      .rejects.toThrow(/scheduled/);
  });

  test('allows moving to scheduled when a scheduled_date is provided', async () => {
    mockSupabase.setMockSingle({ name: 't', status: 'scheduled', scheduled_date: '2026-08-31' });
    const res = await storage.updateTodo('t', { status: 'scheduled', scheduled_date: '2026-08-31' });
    expect(res.status).toBe('scheduled');
  });

  test('clears the scheduled_date when moving off scheduled', async () => {
    const payloads = [];
    let call = 0;
    mockSupabase.supabase.from.mockImplementation(() => {
      call++;
      if (call === 1) {
        return {
          select: jest.fn().mockReturnThis(),
          eq: jest.fn().mockReturnThis(),
          single: jest.fn(() => Promise.resolve({ data: { status: 'scheduled', scheduled_date: '2026-08-31' }, error: null })),
        };
      }
      const c = {
        update: jest.fn((p) => { payloads.push(p); return c; }),
        eq: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        single: jest.fn(() => Promise.resolve({ data: { name: 't', status: 'active' }, error: null })),
      };
      return c;
    });

    await storage.updateTodo('t', { status: 'active' });
    expect(payloads[0]).toHaveProperty('scheduled_date', null);
  });

  test('skips validation when neither status nor scheduled_date changes', async () => {
    mockSupabase.setMockSingle({ name: 't', status: 'scheduled' });
    const res = await storage.updateTodo('t', { priority: 'P1' });
    expect(res.name).toBe('t');
  });
});

describe('promoteScheduled - clears scheduled_date', () => {
  test('promotes due todos to active and nulls their scheduled_date', async () => {
    const payloads = [];
    let call = 0;
    mockSupabase.supabase.from.mockImplementation(() => {
      call++;
      if (call === 1) {
        const c = { select: jest.fn().mockReturnThis(), eq: jest.fn().mockReturnThis(), lte: jest.fn().mockReturnThis() };
        c.then = (resolve) => resolve({ data: [{ id: '1', name: 'x' }], error: null });
        return c;
      }
      const c = { update: jest.fn((p) => { payloads.push(p); return c; }), in: jest.fn().mockReturnThis() };
      c.then = (resolve) => resolve({ data: null, error: null });
      return c;
    });

    const names = await storage.promoteScheduled();
    expect(names).toEqual(['x']);
    expect(payloads[0]).toHaveProperty('scheduled_date', null);
  });
});

// has_folder was dropped from brainy_todos (eb9ac5b), but sql/setup.sql only
// creates tables, it never drops columns, so a database set up before then can
// still have it, and getTodo reads with select('*'). Only the explicit field
// mapping here keeps it (and id, user_id, timestamps) out of the CLI's JSON.
describe('getTodo / listTodos return only the known fields', () => {
  function routeTables(byTable) {
    mockSupabase.supabase.from.mockImplementation((table) => {
      const result = byTable[table];
      if (!result) throw new Error(`unexpected query on ${table}`);
      const c = {};
      for (const m of ['select', 'eq', 'order']) c[m] = jest.fn(() => c);
      c.single = jest.fn(() => Promise.resolve(result));
      c.then = (resolve, reject) => Promise.resolve(result).then(resolve, reject);
      return c;
    });
  }

  const row = {
    id: 't1', user_id: 'test-user-id', name: 'fix-bug', summary: 'Fix the bug', status: 'active',
    priority: 'P1', category: 'dev', created_date: '2026-01-01', due: null, scheduled_date: null,
    blocked_by: [], notes: 'some notes', area: null, knowledge_path: null, recurrence_id: null,
    created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z',
    has_folder: true,
  };

  test('getTodo returns exactly the known fields from a select(*) row (e.g. not the dropped has_folder)', async () => {
    routeTables({
      brainy_todos: { data: row, error: null },
      brainy_todo_collateral: { data: [], error: null },
    });

    const todo = await storage.getTodo('fix-bug');

    expect(todo).toEqual({
      name: 'fix-bug', summary: 'Fix the bug', status: 'active', priority: 'P1', category: 'dev',
      created_date: '2026-01-01', due: null, scheduled_date: null, blocked_by: [], notes: 'some notes',
      area: null, knowledge_path: null, recurrence_id: null, recurrence: null, event_id: null, collateral: [],
    });
  });

  test('listTodos returns exactly the known fields (e.g. not has_folder)', async () => {
    routeTables({ brainy_todos: { data: [row], error: null } });

    const todos = await storage.listTodos('active');

    expect(todos).toEqual([{
      name: 'fix-bug', summary: 'Fix the bug', status: 'active', priority: 'P1', category: 'dev',
      created_date: '2026-01-01', due: null, scheduled_date: null, blocked_by: [],
    }]);
  });
});
