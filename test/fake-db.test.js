// The filter-aware fake (helpers/fake-db.js) must itself be strict, or the
// scoping tests built on it could pass against queries the real client rejects.
const { createFakeDb } = require('./helpers/fake-db');

const db = () => createFakeDb(
  { t: [{ id: '1', user_id: 'u', name: 'a' }, { id: '2', user_id: 'u', name: 'b' }] },
  { columns: { empty: ['id', 'user_id'] } },
);

test('applies filters to the rows', async () => {
  const { data } = await db().from('t').select('name').eq('user_id', 'u').in('id', ['2']);
  expect(data).toEqual([{ name: 'b' }]);
});

test('.single() needs exactly one row; an update under it that matches two changes nothing', async () => {
  const d = db();
  const { error } = await d.from('t').update({ name: 'z' }).eq('user_id', 'u').select('id').single();
  expect(error).toMatchObject({ code: 'PGRST116' });
  expect(d.rows('t').map((r) => r.name)).toEqual(['a', 'b']);
});

test('a declared empty table can be queried', async () => {
  expect((await db().from('empty').select('*').eq('user_id', 'u')).data).toEqual([]);
});

test.each([
  ['an unknown table', (d) => d.from('nope')],
  ['an unknown filter column', (d) => d.from('t').select('*').eq('nmae', 'a')],
  ['an unknown select column', (d) => d.from('t').select('id, nmae')],
  ['an unknown column in a write', (d) => d.from('t').update({ nmae: 'a' })],
  ['an unknown order column', (d) => d.from('t').select('*').order('nmae')],
  ['a filter before the operation', (d) => d.from('t').eq('id', '1')],
  ['a filter on an insert', (d) => d.from('t').insert({ id: '3' }).eq('id', '3')],
  ['.in() without an array', (d) => d.from('t').select('*').in('id', '1')],
  ['.is() with a non-null/boolean value', (d) => d.from('t').select('*').is('id', '1')],
  ['.not(col, \'in\', ...)', (d) => d.from('t').select('*').not('id', 'in', ['1'])],
  ['limit() on a write\'s returning rows', (d) => d.from('t').update({ name: 'z' }).eq('id', '1').select('id').limit(1)],
  ['an unknown order option', (d) => d.from('t').select('*').order('id', { ascending: true, nullsFirst: true })],
  ['an unknown upsert option', (d) => d.from('t').upsert({ id: '1' }, { onConflict: 'id', ignoreDuplicates: true })],
  ['select options', (d) => d.from('t').select('*', { count: 'exact' })],
  ['insert options', (d) => d.from('t').insert({ id: '3' }, { defaultToNull: false })],
  ['a second operation', (d) => d.from('t').select('*').delete()],
])('throws on %s', (_what, build) => {
  expect(() => build(db())).toThrow(/fake-db/);
});

test('throws on a query with no operation', async () => {
  await expect(db().from('t').single()).rejects.toThrow(/no operation/);
});

// like/ilike follow PostgREST + Postgres: `*` and `%` match any run, `_` one
// character, and a backslash makes the next character literal.
describe('like / ilike patterns', () => {
  const words = () => createFakeDb({
    t: [
      { id: '1', name: 'Bright Plumbing' },
      { id: '2', name: '100% done' },
      { id: '3', name: '1000 done' },
      { id: '4', name: 'a_b' },
      { id: '5', name: 'axb' },
      { id: '6', name: 'C:\\x' },
    ],
  });
  const names = async (q) => (await q).data.map((r) => r.id);

  test('ilike is case-insensitive, like is not', async () => {
    expect(await names(words().from('t').select('id').ilike('name', '%bright%'))).toEqual(['1']);
    expect(await names(words().from('t').select('id').like('name', '%bright%'))).toEqual([]);
  });

  test('* is a wildcard like %', async () => {
    expect(await names(words().from('t').select('id').ilike('name', '*plumb*'))).toEqual(['1']);
  });

  test('a backslash makes %, _ and \\ literal', async () => {
    expect(await names(words().from('t').select('id').like('name', '%0\\%%'))).toEqual(['2']);
    expect(await names(words().from('t').select('id').like('name', 'a\\_b'))).toEqual(['4']);
    expect(await names(words().from('t').select('id').like('name', 'a_b'))).toEqual(['4', '5']);
    expect(await names(words().from('t').select('id').like('name', '%:\\\\%'))).toEqual(['6']);
  });

  test('a pattern ending in a lone backslash is an error, as in Postgres', async () => {
    const { data, error } = await words().from('t').select('id').like('name', 'abc\\');
    expect(data).toBeNull();
    expect(error).toMatchObject({ code: '22025' });
  });
});

// .or() takes a PostgREST logic-tree string; the fake parses it the way
// PostgREST does, so a value that needed quoting and didn't get it fails here.
describe('.or() filter strings', () => {
  const d = () => createFakeDb({
    t: [
      { id: '1', user_id: 'u', name: 'alpha', note: 'x, (y)' },
      { id: '2', user_id: 'u', name: 'beta', note: 'say "hi"' },
      { id: '3', user_id: 'v', name: 'alpha', note: null },
    ],
  });
  const ids = async (q) => (await q).data.map((r) => r.id);

  test('matches a row when any condition holds, ANDed with the other filters', async () => {
    expect(await ids(d().from('t').select('id').eq('user_id', 'u').or('name.eq.alpha,name.eq.beta'))).toEqual(['1', '2']);
    expect(await ids(d().from('t').select('id').or('name.eq.alpha,note.ilike.*HI*'))).toEqual(['1', '2', '3']);
  });

  test('two .or() calls are ANDed', async () => {
    expect(await ids(d().from('t').select('id').or('name.eq.alpha,name.eq.beta').or('note.ilike."*(y)*"'))).toEqual(['1']);
  });

  test('double-quoted values may hold reserved characters, with \\" and \\\\ escapes', async () => {
    expect(await ids(d().from('t').select('id').or('note.eq."x, (y)"'))).toEqual(['1']);
    expect(await ids(d().from('t').select('id').or('note.ilike."%\\"hi\\"%"'))).toEqual(['2']);
  });

  test('records the parsed conditions as an or filter', async () => {
    const db = d();
    await db.from('t').select('id').or('name.eq.alpha,note.ilike."%a,b%"');
    expect(db.queries[0].filters).toEqual([['or', [['eq', 'name', 'alpha'], ['ilike', 'note', '%a,b%']]]]);
  });

  test.each([
    ['an unquoted value with a reserved character', 'note.eq.x(y)'],
    ['an unquoted value with a double quote', 'note.eq.a"b'],
    ['an unterminated quote', 'note.eq."abc'],
    ['an unknown column', 'nmae.eq.a'],
    ['an unsupported operator', 'name.fts.a'],
    ['a missing operator', 'name'],
    ['trailing text after a quoted value', 'note.eq."a"b'],
  ])('throws on %s', (_what, filter) => {
    expect(() => d().from('t').select('id').or(filter)).toThrow(/fake-db/);
  });
});
