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
