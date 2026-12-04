// Storage layer for events: thin calls over brainy_events and
// brainy_complete_todo (their rules are tested in sql-events.test.js; which
// rows each query touches in storage-query-scoping.test.js).
const mockSupabase = require('./helpers/mock-supabase');

jest.mock('../backend/supabase-client', () => mockSupabase);

const storage = require('../backend/storage-supabase');

const { supabase } = mockSupabase;

beforeEach(() => {
  jest.clearAllMocks();
  mockSupabase.resetMock();
});

// A thenable chain that records every call and resolves to `result`.
function chain(result) {
  const c = { calls: [] };
  for (const m of ['select', 'insert', 'update', 'delete', 'eq', 'in', 'ilike', 'gte', 'lte', 'order', 'limit']) {
    c[m] = jest.fn((...args) => { c.calls.push([m, ...args]); return c; });
  }
  c.single = jest.fn(() => Promise.resolve(result));
  c.maybeSingle = jest.fn(() => Promise.resolve(result));
  c.then = (resolve, reject) => Promise.resolve(result).then(resolve, reject);
  return c;
}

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

describe('completeTodo with an event', () => {
  test('passes the event as p_event, and leaves it out when there is none', async () => {
    supabase.rpc.mockResolvedValue({ data: { name: 'a', event_id: 'e1' }, error: null });
    const event = { kind: 'job', title: 'Replaced pump', vendor: 'Bright Plumbing', amount: 412 };
    await storage.completeTodo('a', { completionDate: '2026-12-01', event });
    expect(supabase.rpc).toHaveBeenLastCalledWith('brainy_complete_todo', {
      p_name: 'a', p_completed_on: '2026-12-01', p_outcome: 'done', p_event: event,
    });
    await storage.completeTodo('a', { completionDate: '2026-12-01' });
    expect(supabase.rpc.mock.calls[1][1]).not.toHaveProperty('p_event');
  });
});

describe('recordEvent', () => {
  test('inserts under the session user, manual by default, and returns the row', async () => {
    const row = { id: 'e1', kind: 'maintenance', title: 'Oiled boards' };
    const chains = routeTables({ brainy_events: [{ data: row, error: null }] });
    const res = await storage.recordEvent({ kind: 'maintenance', title: 'Oiled boards', occurred_on: '2026-12-01', user_id: 'someone-else' });
    expect(res).toEqual(row);
    expect(chains.brainy_events[0].insert).toHaveBeenCalledWith({
      kind: 'maintenance', title: 'Oiled boards', occurred_on: '2026-12-01', user_id: 'test-user-id', source: 'manual',
    });
    expect(chains.brainy_events[0].select).toHaveBeenCalledWith('*');
  });

  test('keeps a given source', async () => {
    const chains = routeTables({ brainy_events: [{ data: { id: 'e1' }, error: null }] });
    await storage.recordEvent({ kind: 'job', title: 't', source: 'email', source_ref: 'msg-1' });
    expect(chains.brainy_events[0].insert.mock.calls[0][0]).toMatchObject({ source: 'email', source_ref: 'msg-1' });
  });

  test('a duplicate source_ref becomes a friendly error', async () => {
    routeTables({ brainy_events: [{ data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "idx_brainy_events_source"' } }] });
    await expect(storage.recordEvent({ kind: 'job', title: 't', source: 'email', source_ref: 'msg-1' }))
      .rejects.toThrow('Already recorded: a job event from email msg-1');
  });

  test('other database errors pass through with their hint', async () => {
    const error = { code: 'BRE02', message: 'A job event needs a vendor', hint: 'Use the name' };
    routeTables({ brainy_events: [{ data: null, error }] });
    await expect(storage.recordEvent({ kind: 'job', title: 't' })).rejects.toBe(error);
  });
});

describe('listEvents', () => {
  test('applies every filter, newest first, with a default limit', async () => {
    const chains = routeTables({ brainy_events: [{ data: [{ id: 'e1' }], error: null }] });
    const rows = await storage.listEvents({ kind: 'job', since: '2026-01-01', until: '2026-12-31', vendor: 'Bright', asset: 'pump' });
    expect(rows).toEqual([{ id: 'e1' }]);
    expect(chains.brainy_events[0].calls).toEqual([
      ['select', '*'],
      ['eq', 'user_id', 'test-user-id'],
      ['eq', 'kind', 'job'],
      ['gte', 'occurred_on', '2026-01-01'],
      ['lte', 'occurred_on', '2026-12-31'],
      ['ilike', 'vendor', '%Bright%'],
      ['ilike', 'asset', '%pump%'],
      ['order', 'occurred_on', { ascending: false }],
      ['order', 'created_at', { ascending: false }],
      ['limit', 50],
    ]);
  });

  test('vendor and asset are matched literally (LIKE wildcards escaped)', async () => {
    const chains = routeTables({ brainy_events: [{ data: [], error: null }] });
    await storage.listEvents({ vendor: '100%_A', limit: 5 });
    expect(chains.brainy_events[0].calls).toContainEqual(['ilike', 'vendor', '%100\\%\\_A%']);
    expect(chains.brainy_events[0].calls).toContainEqual(['limit', 5]);
  });
});

describe('getEvent', () => {
  test('returns the event with the archive rows it came from and its follow-up TODOs', async () => {
    const chains = routeTables({
      brainy_events: [{ data: { id: 'e1', title: 'Replaced pump' }, error: null }],
      brainy_archive_entries: [
        { data: [{ todo_name: 'fix-pump', completion_date: '2026-11-20' }], error: null },
        { data: [{ todo_name: 'pay-invoice-307', completion_date: '2026-11-25' }], error: null },
      ],
      brainy_todos: [{ data: [{ name: 'pay-invoice', status: 'active', due: '2026-12-10' }], error: null }],
    });
    expect(await storage.getEvent('e1')).toEqual({
      id: 'e1', title: 'Replaced pump',
      archive: [{ todo_name: 'fix-pump', completion_date: '2026-11-20' }],
      follow_ups: [{ name: 'pay-invoice', status: 'active', due: '2026-12-10' }],
      completed_follow_ups: [{ todo_name: 'pay-invoice-307', completion_date: '2026-11-25' }],
    });
    // Completed follow-ups are found by the link kept in their snapshot.
    expect(chains.brainy_archive_entries[1].calls).toContainEqual(['eq', 'todo_snapshot->>event_id', 'e1']);
  });

  test('returns null when there is no such event', async () => {
    routeTables({ brainy_events: [{ data: null, error: null }] });
    expect(await storage.getEvent('nope')).toBeNull();
  });
});

describe('resolveEventId', () => {
  test('a full id is returned (lowercased), a prefix is matched, an ambiguous one is an error', async () => {
    expect(await storage.resolveEventId('0F8E2C1A-1111-2222-3333-444455556666')).toBe('0f8e2c1a-1111-2222-3333-444455556666');
    routeTables({ brainy_events: [
      { data: [{ id: 'abc12345-x' }, { id: 'abc00000-y' }], error: null },
      { data: [{ id: 'abc12345-x' }, { id: 'abc00000-y' }], error: null },
      { data: [{ id: 'abc12345-x' }], error: null },
    ] });
    expect(await storage.resolveEventId('ABC1')).toBe('abc12345-x');
    await expect(storage.resolveEventId('abc0')).resolves.toBe('abc00000-y');
    expect(await storage.resolveEventId('ffff')).toBeNull();
  });

  test('ambiguous prefixes are an error', async () => {
    routeTables({ brainy_events: [{ data: [{ id: 'abcd1111-x' }, { id: 'abcd2222-y' }], error: null }] });
    await expect(storage.resolveEventId('abcd')).rejects.toThrow(/Ambiguous event ID prefix 'abcd'/);
  });

  test('a prefix needs 4 characters; a non-hex or malformed id matches nothing, without a query', async () => {
    await expect(storage.resolveEventId('0f8')).rejects.toThrow(/at least 4 characters/);
    expect(await storage.resolveEventId('zzzz')).toBeNull();
    expect(await storage.resolveEventId('0f8e2c1a-1111-2222-3333-44445555666x')).toBeNull();
    expect(await storage.resolveEventId('0f8e2c1a11112222333344445555666612ab')).toBeNull();
    expect(supabase.from).not.toHaveBeenCalled();
  });
});

describe('payEvent', () => {
  test('writes only the payment fields of the one event, and returns the row', async () => {
    const chains = routeTables({ brainy_events: [{ data: { id: 'e1', paid_on: '2026-12-01' }, error: null }] });
    const res = await storage.payEvent('e1', { paid_on: '2026-12-01', paid_amount: 412, payment_ref: 'chk 1', title: 'sneaky' });
    expect(res).toEqual({ id: 'e1', paid_on: '2026-12-01' });
    expect(chains.brainy_events[0].update).toHaveBeenCalledWith({ paid_on: '2026-12-01', paid_amount: 412, payment_ref: 'chk 1' });
    expect(chains.brainy_events[0].calls).toContainEqual(['eq', 'id', 'e1']);
  });

  test('not found is an error', async () => {
    routeTables({ brainy_events: [{ data: null, error: { code: 'PGRST116', message: 'JSON object requested, 0 rows returned' } }] });
    await expect(storage.payEvent('e9', { paid_on: '2026-12-01' })).rejects.toThrow("Event 'e9' not found");
  });
});

describe('deleteEvent', () => {
  test('deletes the one event and reports its title', async () => {
    const chains = routeTables({ brainy_events: [{ data: [{ id: 'e1', title: 'Replaced pump' }], error: null }] });
    expect(await storage.deleteEvent('e1')).toEqual({ id: 'e1', title: 'Replaced pump', deleted: true });
    expect(chains.brainy_events[0].calls).toEqual([
      ['delete'], ['eq', 'user_id', 'test-user-id'], ['eq', 'id', 'e1'], ['select', 'id, title'],
    ]);
  });

  test('not found is an error', async () => {
    routeTables({ brainy_events: [{ data: [], error: null }] });
    await expect(storage.deleteEvent('e9')).rejects.toThrow("Event 'e9' not found");
  });
});

describe('listEventKinds', () => {
  test('reads the shared vocabulary in order', async () => {
    const kinds = [{ kind: 'job', description: 'A vendor did work' }];
    const chains = routeTables({ brainy_event_kinds: [{ data: kinds, error: null }] });
    expect(await storage.listEventKinds()).toEqual(kinds);
    expect(chains.brainy_event_kinds[0].calls).toEqual([['select', 'kind, description'], ['order', 'kind']]);
  });
});

describe('TODO event links', () => {
  test('createTodo and updateTodo write event_id; getTodo returns it', async () => {
    let chains = routeTables({ brainy_todos: [{ data: null, error: null }] });
    await storage.createTodo({ name: 'pay-it', event_id: 'e1' });
    expect(chains.brainy_todos[0].insert.mock.calls[0][0]).toMatchObject({ event_id: 'e1' });

    chains = routeTables({ brainy_todos: [{ data: { name: 'pay-it', status: 'inbox' }, error: null }] });
    await storage.updateTodo('pay-it', { event_id: null });
    expect(chains.brainy_todos[0].update).toHaveBeenCalledWith({ event_id: null });

    routeTables({
      brainy_todos: [{ data: { id: 't1', name: 'pay-it', status: 'inbox', event_id: 'e1' }, error: null }],
      brainy_todo_collateral: [{ data: [], error: null }],
    });
    expect((await storage.getTodo('pay-it')).event_id).toBe('e1');
  });
});
