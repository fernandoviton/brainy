// searchKnowledge: every query word must appear (case-insensitively) in the
// entry's path, summary or content, in any order. Runs against the
// filter-aware fake (helpers/fake-db.js), which parses the PostgREST `.or()`
// string the way PostgREST does, so a word with a comma, parenthesis, quote or
// LIKE wildcard that isn't escaped/quoted properly fails here.
const mockSupabase = require('./helpers/mock-supabase');
const { createFakeDb } = require('./helpers/fake-db');
const COLUMNS = require('./helpers/brainy-columns');

jest.mock('../backend/supabase-client', () => mockSupabase);

const storage = require('../backend/storage-supabase');

const U = 'test-user-id';

const entry = (id, path, summary, content, updated_at = '2026-01-01') =>
  ({ id, user_id: U, path, topic: path.split('/').pop().replace(/\.md$/, ''), summary, content, updated_at });

function seed() {
  return {
    brainy_knowledge: [
      entry('k1', 'contractors/bright-plumbing.md', 'Plumber we use', 'Replaced the condensate pump in 2025.'),
      entry('k2', 'home/hvac/condensate-pumps.md', 'Liberty LCU-20S', 'Installed by Bright Plumbing. Warranty to 2029-11.'),
      entry('k3', 'finance/discounts.md', 'Coupons', 'Got 100% off, then 10 % back. Ratio 50_50. Path C:\\temp. Odd: a,b (c) "quoted" it.'),
      entry('k4', 'finance/other.md', null, 'Got 1000 points and a 50x50 grid; C:temp; a b c.'),
      entry('k5', 'notes/empty.md', 'No body', null),
      { ...entry('o1', 'contractors/bright-plumbing.md', 'theirs', 'Bright Plumbing pump'), user_id: 'other-user' },
    ],
  };
}

let db;
beforeEach(() => {
  jest.clearAllMocks();
  mockSupabase.resetMock();
  db = createFakeDb(seed(), { columns: COLUMNS });
  mockSupabase.supabase.from.mockImplementation(db.from);
});

const paths = async (query, opts) => (await storage.searchKnowledge(query, opts)).map((r) => r.path);

describe('searchKnowledge', () => {
  test('matches a word in the path, the summary or the content, case-insensitively', async () => {
    expect(await paths('BRIGHT')).toEqual(['contractors/bright-plumbing.md', 'home/hvac/condensate-pumps.md']);
    expect(await paths('liberty')).toEqual(['home/hvac/condensate-pumps.md']);
    expect(await paths('hvac')).toEqual(['home/hvac/condensate-pumps.md']);
    expect(await paths('body')).toEqual(['notes/empty.md']);
  });

  test('requires every word, in any order and in any field', async () => {
    expect(await paths('plumbing pump')).toEqual(['contractors/bright-plumbing.md', 'home/hvac/condensate-pumps.md']);
    expect(await paths('warranty bright')).toEqual(['home/hvac/condensate-pumps.md']);
    // "liberty" is only in k2's summary, "plumbing" in its content
    expect(await paths('plumbing liberty')).toEqual(['home/hvac/condensate-pumps.md']);
    expect(await paths('plumbing nonexistent')).toEqual([]);
  });

  test('extra whitespace between and around words is ignored', async () => {
    expect(await paths('  warranty \t  bright ')).toEqual(['home/hvac/condensate-pumps.md']);
  });

  test('% _ and \\ in a word are literal, not wildcards', async () => {
    expect(await paths('100%')).toEqual(['finance/discounts.md']);
    expect(await paths('50_50')).toEqual(['finance/discounts.md']);
    expect(await paths('C:\\temp')).toEqual(['finance/discounts.md']);
  });

  test('words holding PostgREST reserved characters (, ( ) " .) are searched literally', async () => {
    expect(await paths('a,b')).toEqual(['finance/discounts.md']);
    expect(await paths('(c)')).toEqual(['finance/discounts.md']);
    expect(await paths('"quoted"')).toEqual(['finance/discounts.md']);
    expect(await paths('2029-11.')).toEqual(['home/hvac/condensate-pumps.md']);
    expect(await paths('bright-plumbing.md')).toEqual(['contractors/bright-plumbing.md']);
  });

  test('a * in a word matches exactly one character', async () => {
    expect(await paths('50*50')).toEqual(['finance/discounts.md', 'finance/other.md']);
  });

  test('a * in a word does not match any run of characters', async () => {
    expect(await paths('Got*points')).toEqual([]);
  });

  test('returns path, topic, summary and updated_at, ordered by path, never another user\'s rows', async () => {
    const rows = await storage.searchKnowledge('bright');
    expect(rows).toEqual([
      { path: 'contractors/bright-plumbing.md', topic: 'bright-plumbing', summary: 'Plumber we use', updated_at: '2026-01-01' },
      { path: 'home/hvac/condensate-pumps.md', topic: 'condensate-pumps', summary: 'Liberty LCU-20S', updated_at: '2026-01-01' },
    ]);
  });

  test('a missing summary or topic comes back as an empty string', async () => {
    expect(await storage.searchKnowledge('1000')).toEqual([
      { path: 'finance/other.md', topic: 'other', summary: '', updated_at: '2026-01-01' },
    ]);
  });

  test('prefix limits the search to paths that start with it (taken literally)', async () => {
    expect(await paths('bright', { prefix: 'home/' })).toEqual(['home/hvac/condensate-pumps.md']);
    expect(await paths('got', { prefix: 'finance/' })).toEqual(['finance/discounts.md', 'finance/other.md']);
    expect(await paths('got', { prefix: 'f_nance/' })).toEqual([]);
  });

  test('limit caps the number of rows', async () => {
    expect(await paths('got', { limit: 1 })).toEqual(['finance/discounts.md']);
  });

  test('an empty or whitespace-only query is refused without a query', async () => {
    await expect(storage.searchKnowledge('   ')).rejects.toThrow(/at least one word/);
    await expect(storage.searchKnowledge('')).rejects.toThrow(/at least one word/);
    expect(db.queries).toEqual([]);
  });
});
