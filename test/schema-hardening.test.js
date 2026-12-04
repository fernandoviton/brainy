// Guards for defense-in-depth settings that live outside the JS code:
// the canonical schema (run against PGlite, see test/helpers/pg.js) and the
// deploy workflow.
const fs = require('fs');
const path = require('path');
const { startDb, SETUP_SQL } = require('./helpers/pg');

jest.setTimeout(60000);

const root = path.join(__dirname, '..');

// Named here so each gets its own test. The first test checks that schema
// `public` holds exactly these (whatever their names), so an object added
// later without a revoke can't be missed.
const names = (re) => [...new Set([...SETUP_SQL.matchAll(re)].map((m) => m[1].toLowerCase()))];
const tables = names(/create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?(\w+)/gi);
const views = names(/create\s+(?:or\s+replace\s+)?(?:materialized\s+)?view\s+(?:if\s+not\s+exists\s+)?(?:public\.)?(\w+)/gi);
const sequences = names(/create\s+sequence\s+(?:if\s+not\s+exists\s+)?(?:public\.)?(\w+)/gi);
const functions = names(/create\s+(?:or\s+replace\s+)?(?:function|procedure)\s+(?:public\.)?(\w+)/gi);

// Tables shared by every user (no user_id): a vocabulary seeded by setup.sql
// that signed-in users read. Keep this list exact: anything else is per-user.
const GLOBAL_TABLES = ['brainy_event_kinds'];

const TABLE_PRIVS = ['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger'];
// Column-level grants (`grant select (id) on t to anon`) don't show in
// has_table_privilege, so check them separately.
const COLUMN_PRIVS = ['select', 'insert', 'update', 'references'];
const SEQUENCE_PRIVS = ['usage', 'select', 'update'];

let db;
let anon;
let alice;
// { tables, views, sequences: { name: { owner } }, firstColumn: { table: col },
//   functions: { name: { argTypes } } }
let catalog;

// Privileges anon holds on a table or view: [] when it is closed.
async function anonRelationPrivileges(rel) {
  const checks = [
    ...TABLE_PRIVS.map((p) => [`table ${p}`, `has_table_privilege('anon', $1, '${p}')`]),
    ...COLUMN_PRIVS.map((p) => [`column ${p}`, `has_any_column_privilege('anon', $1, '${p}')`]),
  ];
  const [row] = await db.query(`select ${checks.map(([, sql], i) => `${sql} as p${i}`).join(', ')}`, [rel]);
  return checks.filter((_, i) => row[`p${i}`]).map(([label]) => label);
}

beforeAll(async () => {
  db = await startDb();
  anon = db.as(null);
  alice = db.as(await db.newUser());
  const rels = await db.query(`
    select c.relname as name, c.relkind as kind,
           (select a.attname from pg_attribute a
             where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
             order by a.attnum limit 1) as col,
           (select t.relname from pg_depend d join pg_class t on t.oid = d.refobjid
             where d.classid = 'pg_class'::regclass and d.objid = c.oid
               and d.refclassid = 'pg_class'::regclass and d.deptype in ('a', 'i')
             limit 1) as owner
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f')`);
  const fnRows = await db.query(`
    select p.proname as name,
           array(select format_type(t, null) from unnest(p.proargtypes) t) as arg_types
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'`);
  const of = (kinds) => rels.filter((r) => kinds.includes(r.kind));
  catalog = {
    tables: of(['r', 'p', 'f']).map((r) => r.name),
    views: of(['v', 'm']).map((r) => r.name),
    sequences: Object.fromEntries(of(['S']).map((r) => [r.name, { owner: r.owner }])),
    firstColumn: Object.fromEntries(rels.map((r) => [r.name, r.col])),
    functions: Object.fromEntries(fnRows.map((r) => [r.name, { argTypes: r.arg_types }])),
  };
});

afterAll(() => db && db.close());

describe('sql/setup.sql: no anonymous access', () => {
  test('schema public holds exactly the tables, views, sequences and functions setup.sql creates', () => {
    expect(tables).toContain('brainy_todos');
    expect(functions).toContain('brainy_complete_todo');
    expect([...catalog.tables].sort()).toEqual([...tables].sort());
    expect([...catalog.views].sort()).toEqual([...views].sort());
    expect(Object.keys(catalog.functions).sort()).toEqual([...functions].sort());
    // A sequence is either created by name or belongs to a serial/identity
    // column of one of those tables.
    const strays = Object.entries(catalog.sequences)
      .filter(([name, { owner }]) => !sequences.includes(name) && !tables.includes(owner))
      .map(([name]) => name);
    expect(strays).toEqual([]);
  });

  // RLS already hides every row from anon; revoking the grants means a table
  // whose policy is ever dropped or broken still refuses anonymous requests.
  test.each(tables)('anon cannot select, insert, update, delete or truncate %s', async (table) => {
    const col = catalog.firstColumn[table];
    const denied = new RegExp(`permission denied for table ${table}\\b`);
    // A signed-in user reaches it, so the denial below is anon's alone. A
    // per-user table shows a new user nothing; a global, seeded one shows rows.
    const rows = await alice.query(`select * from ${table}`);
    if (GLOBAL_TABLES.includes(table)) expect(rows.length).toBeGreaterThan(0);
    else expect(rows).toEqual([]);

    for (const sql of [
      `select * from ${table}`,
      `insert into ${table} default values`,
      // `= default` parses even for a generated-always identity column.
      `update ${table} set ${col} = default`,
      `delete from ${table}`,
      `truncate ${table}`,
    ]) {
      await expect(anon.query(sql)).rejects.toThrow(denied);
    }
    expect(await anonRelationPrivileges(table)).toEqual([]);
  });

  test('the global tables exist and are the only tables without a user_id column', async () => {
    const rows = await db.query(`
      select c.table_name from information_schema.tables c
       where c.table_schema = 'public' and c.table_type = 'BASE TABLE'
         and not exists (select 1 from information_schema.columns k
                          where k.table_schema = 'public' and k.table_name = c.table_name and k.column_name = 'user_id')`);
    expect(rows.map((r) => r.table_name).sort()).toEqual([...GLOBAL_TABLES].sort());
  });

  // TRUNCATE skips RLS (and cascades), so a signed-in user holding it could
  // empty a table for everyone. PostgREST never sends it; nobody needs it.
  test.each(tables)('signed-in users cannot truncate %s', async (table) => {
    const [{ can }] = await db.query(`select has_table_privilege('authenticated', $1, 'truncate') as can`, [table]);
    expect(can).toBe(false);
    await expect(alice.query(`truncate ${table} cascade`)).rejects.toThrow(/permission denied/);
  });

  test('anon holds no privilege on any view', async () => {
    for (const view of catalog.views) {
      expect({ view, privileges: await anonRelationPrivileges(view) }).toEqual({ view, privileges: [] });
    }
  });

  test('anon holds no privilege on any sequence', async () => {
    for (const seq of Object.keys(catalog.sequences)) {
      const [row] = await db.query(
        `select ${SEQUENCE_PRIVS.map((p) => `has_sequence_privilege('anon', $1, '${p}') as ${p}`).join(', ')}`,
        [seq],
      );
      const held = SEQUENCE_PRIVS.filter((p) => row[p]);
      expect({ seq, held }).toEqual({ seq, held: [] });
    }
  });

  test.each(functions)('anon cannot call %s', async (fn) => {
    const { argTypes } = catalog.functions[fn];
    // Trigger functions are revoked too: Postgres would refuse a direct call
    // anyway, but the EXECUTE check comes first, so anon is denied outright.
    // Arguments come from a subquery (offset 0 keeps it from being flattened)
    // so the planner can't fold a call with constant NULLs away unchecked.
    const cols = argTypes.map((t, i) => `null::${t} as a${i}`);
    const from = cols.length ? ` from (select ${cols.join(', ')} offset 0) s` : '';
    const call = `select ${fn}(${argTypes.map((_, i) => `s.a${i}`).join(', ')})${from}`;

    await expect(anon.query(call)).rejects.toThrow(new RegExp(`permission denied for function ${fn}\\b`));
    const [{ can }] = await db.query(
      `select bool_or(has_function_privilege('anon', p.oid, 'execute')) as can
         from pg_proc p where p.proname = $1`, [fn],
    );
    expect(can).toBe(false);
  });
});

describe('deploy workflow', () => {
  const workflow = fs.readFileSync(path.join(root, '.github/workflows/deploy-frontend.yml'), 'utf8');

  test('builds on a supported Node.js line (not the EOL 20.x)', () => {
    const versions = [...workflow.matchAll(/node-version:\s*['"]?(\d+)/g)].map(m => Number(m[1]));
    expect(versions.length).toBeGreaterThan(0);
    for (const v of versions) expect(v).toBeGreaterThanOrEqual(24);
  });
});
