// upsertKnowledge keeps metadata it wasn't given and supports an optimistic
// version check (--if-version), so a stale full-body write is refused instead of
// silently overwriting an edit made since the caller read the entry.
const mockSupabase = require('./helpers/mock-supabase');

jest.mock('../backend/supabase-client', () => mockSupabase);

const storage = require('../backend/storage-supabase');

// Queue one result per supabase.from() call, in order.
function queueResults(...results) {
  for (const r of results) {
    mockSupabase.supabase.from.mockImplementationOnce(() => {
      const chain = {};
      for (const m of ['select', 'insert', 'update', 'upsert', 'eq']) chain[m] = jest.fn(() => chain);
      chain.single = jest.fn(() => Promise.resolve(r));
      chain.maybeSingle = jest.fn(() => Promise.resolve(r));
      chain.then = (resolve) => resolve(r);
      return chain;
    });
  }
}
const chainAt = (i) => mockSupabase.supabase.from.mock.results[i].value;

beforeEach(() => {
  jest.clearAllMocks();
  mockSupabase.resetMock();
});

describe('getKnowledge', () => {
  test('returns the row version (updated_at)', async () => {
    queueResults({ data: { path: 'a.md', topic: 't', summary: 's', content: 'c', updated_at: '2026-12-03T10:00:00.123456+00:00' }, error: null });
    const k = await storage.getKnowledge('a.md');
    expect(k.version).toBe('2026-12-03T10:00:00.123456+00:00');
  });
});

describe('upsertKnowledge on an existing entry', () => {
  test('updates only content when topic/summary are omitted (keeps existing metadata)', async () => {
    queueResults(
      { data: { id: 'k1', updated_at: 'v1' }, error: null },
      { data: [{ updated_at: 'v2' }], error: null },
    );
    const r = await storage.upsertKnowledge({ path: 'a.md', content: 'new body' });
    const patch = chainAt(1).update.mock.calls[0][0];
    expect(patch).toEqual({ content: 'new body' });
    expect(r).toMatchObject({ path: 'a.md', created: false, version: 'v2' });
  });

  test('writes topic/summary when given', async () => {
    queueResults(
      { data: { id: 'k1', updated_at: 'v1' }, error: null },
      { data: [{ updated_at: 'v2' }], error: null },
    );
    await storage.upsertKnowledge({ path: 'a.md', content: 'b', topic: 'T', summary: 'S' });
    expect(chainAt(1).update.mock.calls[0][0]).toEqual({ content: 'b', topic: 'T', summary: 'S' });
  });

  test('--if-version adds an updated_at guard to the update', async () => {
    queueResults(
      { data: { id: 'k1', updated_at: 'v1' }, error: null },
      { data: [{ updated_at: 'v2' }], error: null },
    );
    await storage.upsertKnowledge({ path: 'a.md', content: 'b', ifVersion: 'v1' });
    expect(chainAt(1).eq).toHaveBeenCalledWith('updated_at', 'v1');
  });

  test('a stale --if-version (no row matched) throws a VERSION_CONFLICT naming the current version', async () => {
    queueResults(
      { data: { id: 'k1', updated_at: 'v9' }, error: null },
      { data: [], error: null },
    );
    await expect(storage.upsertKnowledge({ path: 'a.md', content: 'b', ifVersion: 'v1' }))
      .rejects.toMatchObject({ code: 'VERSION_CONFLICT', currentVersion: 'v9' });
  });
});

describe('upsertKnowledge on a new entry', () => {
  test('inserts with the default topic and null summary', async () => {
    queueResults(
      { data: null, error: null },
      { data: { updated_at: 'v1' }, error: null },
    );
    const r = await storage.upsertKnowledge({ path: 'home/new-thing.md', content: 'x' });
    const row = chainAt(1).insert.mock.calls[0][0];
    expect(row).toMatchObject({ path: 'home/new-thing.md', content: 'x', topic: 'new-thing', summary: null });
    expect(r).toMatchObject({ created: true, version: 'v1' });
  });

  test('--if-version on a missing entry is a conflict (it was deleted since the read)', async () => {
    queueResults({ data: null, error: null });
    await expect(storage.upsertKnowledge({ path: 'gone.md', content: 'x', ifVersion: 'v1' }))
      .rejects.toMatchObject({ code: 'VERSION_CONFLICT', currentVersion: null });
  });
});
