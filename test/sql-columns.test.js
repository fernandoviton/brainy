// helpers/brainy-columns.js (the schema the fake database enforces) must match
// the tables sql/setup.sql actually creates.
const { startDb } = require('./helpers/pg');
const COLUMNS = require('./helpers/brainy-columns');

let db;

beforeAll(async () => {
  db = await startDb();
});

afterAll(() => db.close());

test('every brainy_* table is listed', async () => {
  const rows = await db.query(
    "select table_name from information_schema.tables where table_schema = 'public' and table_name like 'brainy\\_%' and table_type = 'BASE TABLE'",
  );
  expect(rows.map((r) => r.table_name).sort()).toEqual(Object.keys(COLUMNS).sort());
});

test.each(Object.keys(COLUMNS))('%s has the listed columns', async (table) => {
  const rows = await db.query(
    "select column_name from information_schema.columns where table_schema = 'public' and table_name = $1",
    [table],
  );
  expect(rows.map((r) => r.column_name).sort()).toEqual(COLUMNS[table].slice().sort());
});
