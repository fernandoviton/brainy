const mockSupabase = require('./helpers/mock-supabase');

jest.mock('../backend/supabase-client', () => mockSupabase);

const storage = require('../backend/storage-supabase');

beforeEach(() => {
  jest.clearAllMocks();
  mockSupabase.resetMock();
});

// upsertKnowledge (insert vs. update, kept metadata, --if-version) is covered in
// storage-knowledge-versioning.test.js.

describe('listKnowledge', () => {
  // The format column was dropped (58c62da); the rows carry one anyway so the
  // mapping, not just the select list, is what keeps it out.
  test('returns summary in each row, defaulting empty string; no format', async () => {
    mockSupabase.setMockResult([
      { path: 'a.md', topic: 'A', summary: 'summary a', format: 'yaml' },
      { path: 'b.md', topic: 'B', summary: null, format: 'markdown' },
    ]);

    const result = await storage.listKnowledge();

    expect(result).toEqual([
      { path: 'a.md', topic: 'A', summary: 'summary a' },
      { path: 'b.md', topic: 'B', summary: '' },
    ]);

    const chain = mockSupabase.supabase.from.mock.results[0].value;
    expect(chain.select).toHaveBeenCalled();
    expect(chain.select.mock.calls[0][0]).toContain('summary');
    expect(chain.select.mock.calls[0][0]).not.toContain('format');
  });
});

describe('getKnowledge', () => {
  // getKnowledge reads with select('*'), and sql/setup.sql never drops columns, so
  // a database set up before 58c62da can still return the old format column.
  test('returns only the known fields from a select(*) row, no format key', async () => {
    mockSupabase.setMockResult({
      id: 'k1', user_id: 'test-user-id', path: 'a.md', topic: 'A', content: 'body', summary: 'top-line',
      format: 'yaml', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z',
    });

    const result = await storage.getKnowledge('a.md');
    expect(result).toEqual({
      path: 'a.md', topic: 'A', summary: 'top-line', content: 'body', version: '2026-01-02T00:00:00Z',
    });
  });

  test('returns summary: "" when DB value is null', async () => {
    mockSupabase.setMockResult({
      path: 'a.md', topic: 'A', content: 'body', summary: null,
    });

    const result = await storage.getKnowledge('a.md');
    expect(result.summary).toBe('');
  });
});
