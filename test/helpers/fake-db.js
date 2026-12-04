/**
 * A filter-aware, in-memory stand-in for the Supabase query builder.
 *
 * Unlike the chain in mock-supabase.js (which returns the same canned result
 * whatever is chained on), this one keeps rows per table and really applies
 * eq / neq / in / is / like / lte / gte / not to them, so a query that drops a
 * filter reads, updates or deletes the wrong rows and the test sees it.
 *
 * Usage (alongside mock-supabase.js, which still provides rpc and storage):
 *   const db = createFakeDb({ brainy_todos: [{ id: 't1', user_id: 'u', name: 'a' }] }, { columns });
 *   mockSupabase.supabase.from.mockImplementation(db.from);
 *   ...
 *   db.rows('brainy_todos')     // current rows of a table
 *   db.queries                  // every query made: { table, op, filters, payload }
 *   expectQuery(db, { table, op, filters })
 *
 * Each table's columns are `columns[table]` when given (see brainy-columns.js),
 * else the keys of its seeded rows. A query on an unknown table, or one that
 * names an unknown column (filter, select list, order, written field), throws,
 * as do misuses the real client would reject or silently mis-run: a filter
 * before the operation, a filter on an insert, `.in()` without an array, and
 * option keys the fake doesn't implement.
 *
 * Semantics follow PostgREST where it matters for scoping:
 * - .single() needs exactly one row (else error PGRST116); .maybeSingle() allows
 *   zero or one. On an update/delete, a .single() that doesn't match exactly one
 *   row changes nothing (PostgREST rolls the statement back).
 * - A comparison with a NULL column never matches (SQL three-valued logic).
 * - Inserted rows get an `id` if the table has one and the row doesn't.
 *
 * Known gaps (nothing relies on them today; extend the fake if you need them):
 * - Inserted rows get no database defaults (created_at, status, ...): unset = null.
 * - upsert accepts any column as onConflict, not just a unique one.
 * - like/ilike follow PostgREST + Postgres LIKE: `*` and `%` match any run,
 *   `_` one character, and `\\` makes the next character literal; a pattern
 *   ending in a lone `\\` returns error 22025, as Postgres does.
 * - .or() parses PostgREST's logic-tree string (`a.eq.x,b.ilike."%y%"`), with
 *   double-quoted values and their \\" / \\\\ escapes, and throws on an
 *   unquoted value holding a reserved character. Only flat lists of
 *   eq/neq/like/ilike conditions are supported (no nested and()/or()).
 * - eq compares strictly (no type coercion).
 * - A second .select() on the same query keeps the first column list.
 * - .not(col, 'in', ...) is unsupported (the real client wants a '(a,b)' string).
 * - Filters take a JSON field as PostgREST's `col->>key` (compared as text).
 */

const FILTERS = ['eq', 'neq', 'in', 'is', 'like', 'ilike', 'lte', 'gte', 'lt', 'gt'];
const OR_OPS = ['eq', 'neq', 'like', 'ilike'];

// Postgres LIKE with its default escape character (backslash). PostgREST first
// turns every `*` in a like/ilike value into `%`.
function matchesLike(value, pattern, caseInsensitive = false) {
  if (value === null || value === undefined) return false;
  let re = '';
  const chars = [...pattern.replace(/\*/g, '%')];
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    if (c === '\\') {
      i++;
      // Postgres: ERROR 22025 "LIKE pattern must not end with escape character"
      if (i >= chars.length) throw Object.assign(new Error('LIKE pattern must not end with escape character'), { pgCode: '22025' });
      re += chars[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    } else if (c === '%') re += '.*';
    else if (c === '_') re += '.';
    else re += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, caseInsensitive ? 'si' : 's').test(String(value));
}

// PostgREST's `or=(...)` logic tree, flat form only: comma-separated
// `column.operator.value` conditions. A value is either bare (no reserved
// character: , ( ) ") or double-quoted, where \\x stands for x.
function parseOrFilter(text) {
  const conditions = [];
  let i = 0;
  const fail = (why) => { throw new Error(`fake-db: bad .or() filter "${text}": ${why}`); };
  while (i <= text.length) {
    const head = /^([A-Za-z_][A-Za-z0-9_]*)\.([a-z]+)\./.exec(text.slice(i));
    if (!head) fail(`expected column.operator.value at offset ${i}`);
    const [, col, op] = head;
    i += head[0].length;
    let value = '';
    if (text[i] === '"') {
      i++;
      for (;;) {
        if (i >= text.length) fail('unterminated double quote');
        const c = text[i];
        if (c === '\\') { if (i + 1 >= text.length) fail('dangling backslash'); value += text[i + 1]; i += 2; continue; }
        if (c === '"') { i++; break; }
        value += c;
        i++;
      }
      if (i < text.length && text[i] !== ',') fail(`text after a quoted value at offset ${i}`);
    } else {
      const end = text.indexOf(',', i);
      value = end === -1 ? text.slice(i) : text.slice(i, end);
      if (/[()"]/.test(value)) fail(`unquoted value "${value}" holds a reserved character; double-quote it`);
      i += value.length;
    }
    conditions.push([op, col, value]);
    if (i >= text.length) break;
    i++; // the comma
  }
  return conditions;
}

// A column's value, or a JSON field's as text for PostgREST's `col->>key`.
function cell(row, col) {
  const m = /^(\w+)->>(\w+)$/.exec(col);
  if (!m) return row[col];
  const json = row[m[1]];
  const v = json && typeof json === 'object' ? json[m[2]] : undefined;
  return v === undefined || v === null ? null : (typeof v === 'string' ? v : JSON.stringify(v));
}

function test(row, [op, col, a, b]) {
  // .or('a.eq.x,b.ilike.y') is stored as ['or', [[op, col, value], ...]]: any condition
  if (op === 'or') return col.some((cond) => test(row, cond));
  const v = cell(row, col);
  const isNull = v === null || v === undefined;
  switch (op) {
    case 'eq': return !isNull && v === a;
    case 'neq': return !isNull && v !== a;
    case 'in': return !isNull && a.includes(v);
    case 'is': return a === null ? isNull : v === a;
    case 'like': return matchesLike(v, a);
    case 'ilike': return matchesLike(v, a, true);
    case 'lte': return !isNull && v <= a;
    case 'gte': return !isNull && v >= a;
    case 'lt': return !isNull && v < a;
    case 'gt': return !isNull && v > a;
    // .not(col, op, value): e.g. .not('report', 'is', null)
    case 'not': return !test(row, [a, col, b]);
    default: throw new Error(`fake-db: unsupported filter ${op}`);
  }
}

const splitColumns = (list) => list.split(',').map((s) => s.trim()).filter(Boolean);

function project(row, columns) {
  if (columns.trim() === '*') return { ...row };
  return Object.fromEntries(splitColumns(columns).map((c) => [c, row[c]]));
}

function compare(a, b) {
  if (a === b) return 0;
  if (a === null || a === undefined) return 1;
  if (b === null || b === undefined) return -1;
  return a < b ? -1 : 1;
}

function checkOptions(where, opts, allowed) {
  if (opts === undefined) return;
  const unknown = Object.keys(opts).filter((k) => !allowed.includes(k));
  if (unknown.length) throw new Error(`fake-db: ${where} does not support option(s) ${unknown.join(', ')}`);
}

function createFakeDb(seed = {}, { columns = {} } = {}) {
  const schema = {};
  for (const [name, cols] of Object.entries(columns)) schema[name] = new Set(cols);
  for (const [name, rows] of Object.entries(seed)) {
    if (!schema[name]) schema[name] = new Set(rows.flatMap((r) => Object.keys(r)));
  }

  function checkColumn(table, col, where) {
    const json = /^(\w+)->>\w+$/.exec(col);
    if (json) col = json[1];
    if (!schema[table].has(col)) throw new Error(`fake-db: ${table} has no column '${col}' (in ${where})`);
  }
  function checkSelectList(table, list, where) {
    if (typeof list !== 'string') throw new Error(`fake-db: ${where} takes a column list string`);
    if (list.trim() !== '*') for (const c of splitColumns(list)) checkColumn(table, c, where);
  }
  // A row as stored: every column present, unset ones null.
  function fullRow(table, row, where) {
    for (const c of Object.keys(row)) checkColumn(table, c, where);
    return Object.fromEntries([...schema[table]].map((c) => [c, row[c] === undefined ? null : row[c]]));
  }

  let nextId = 1;
  const withId = (table, row) =>
    (schema[table].has('id') && row.id == null ? { ...row, id: `gen-${nextId++}` } : row);

  const tables = {};
  for (const name of Object.keys(schema)) {
    tables[name] = (seed[name] || []).map((r) => fullRow(name, r, `seed of ${name}`));
  }
  const queries = [];

  function run(q, mode) {
    if (q.op === null) throw new Error(`fake-db: query on ${q.table} has no operation`);
    const rows = tables[q.table];
    let matched;
    try {
      matched = rows.filter((r) => q.filters.every((f) => test(r, f)));
    } catch (err) {
      if (!err.pgCode) throw err;
      return { data: null, error: { code: err.pgCode, message: err.message } };
    }
    const cardinalityError = (n) =>
      (mode === 'single' && n !== 1) || (mode === 'maybeSingle' && n > 1)
        ? { code: 'PGRST116', message: `JSON object requested, ${n} rows returned` }
        : null;

    let out;
    switch (q.op) {
      case 'select': {
        out = matched.slice();
        for (const [col, asc] of q.orders.slice().reverse()) {
          out.sort((x, y) => (asc ? 1 : -1) * compare(x[col], y[col]));
        }
        if (q.limit !== null) out = out.slice(0, q.limit);
        out = out.map((r) => project(r, q.columns));
        break;
      }
      case 'insert': {
        out = [].concat(q.payload).map((r) => fullRow(q.table, withId(q.table, r), `insert into ${q.table}`));
        rows.push(...out);
        break;
      }
      case 'upsert': {
        const keys = splitColumns(q.onConflict || 'id');
        out = [].concat(q.payload).map((r) => {
          const hit = rows.find((x) => keys.every((k) => x[k] === r[k]));
          if (hit) return Object.assign(hit, r);
          const row = fullRow(q.table, withId(q.table, r), `upsert into ${q.table}`);
          rows.push(row);
          return row;
        });
        break;
      }
      case 'update': {
        const err = cardinalityError(matched.length);
        if (err) return { data: null, error: err };
        for (const r of matched) Object.assign(r, q.payload);
        out = matched;
        break;
      }
      case 'delete': {
        const err = cardinalityError(matched.length);
        if (err) return { data: null, error: err };
        tables[q.table] = rows.filter((r) => !matched.includes(r));
        out = matched;
        break;
      }
      default:
        throw new Error(`fake-db: unknown operation ${q.op}`);
    }

    // Writes only return rows when .select() was chained after them.
    if (q.op !== 'select') {
      if (q.returning === null) return { data: null, error: null };
      out = out.map((r) => project(r, q.returning));
    }
    if (mode === 'many') return { data: out, error: null };
    const err = cardinalityError(out.length);
    if (err) return { data: null, error: err };
    return { data: out[0] || null, error: null };
  }

  function from(table) {
    if (!schema[table]) throw new Error(`fake-db: unknown table ${table}`);
    const q = { table, op: null, filters: [], payload: undefined, columns: null, returning: null, orders: [], limit: null };
    queries.push(q);

    const setOp = (op, payload) => {
      if (q.op !== null) throw new Error(`fake-db: ${op}() after ${q.op}() on ${table}`);
      q.op = op;
      q.payload = payload;
      if (payload !== undefined) {
        for (const row of [].concat(payload)) for (const c of Object.keys(row)) checkColumn(table, c, `${op} ${table}`);
      }
    };
    const addFilter = (filter) => {
      const [op, col] = filter;
      if (!['select', 'update', 'delete'].includes(q.op)) {
        throw new Error(`fake-db: .${op}('${col}') on ${table} ${q.op === null ? 'before select/update/delete' : `after ${q.op}()`}`);
      }
      checkColumn(table, col, `.${op}() on ${table}`);
      const value = op === 'not' ? filter[3] : filter[2];
      const testOp = op === 'not' ? filter[2] : op;
      if (!FILTERS.includes(testOp)) throw new Error(`fake-db: unsupported filter ${testOp}`);
      if (op === 'not' && testOp === 'in') throw new Error(`fake-db: .not('${col}', 'in', ...) is unsupported`);
      if (testOp === 'in' && !Array.isArray(value)) throw new Error(`fake-db: .in('${col}') needs an array`);
      if (testOp === 'is' && ![null, true, false].includes(value)) throw new Error(`fake-db: .is('${col}') takes null, true or false`);
      q.filters.push(filter);
      return b;
    };

    const b = {
      select(list = '*', opts) {
        checkOptions('select()', opts, []);
        checkSelectList(table, list, `select on ${table}`);
        if (q.op === null) { setOp('select'); q.columns = list; } else q.returning = list;
        return b;
      },
      insert(payload, opts) { checkOptions('insert()', opts, []); setOp('insert', payload); return b; },
      update(payload, opts) { checkOptions('update()', opts, []); setOp('update', payload); return b; },
      delete(opts) { checkOptions('delete()', opts, []); setOp('delete'); return b; },
      upsert(payload, opts = {}) {
        checkOptions('upsert()', opts, ['onConflict']);
        setOp('upsert', payload);
        q.onConflict = opts.onConflict;
        for (const c of splitColumns(q.onConflict || 'id')) checkColumn(table, c, `upsert onConflict on ${table}`);
        return b;
      },
      order(col, opts = {}) {
        if (q.op !== 'select') throw new Error(`fake-db: order() is only supported on a select, not on a ${q.op}'s returning rows (${table})`);
        checkOptions('order()', opts, ['ascending']);
        checkColumn(table, col, `order on ${table}`);
        q.orders.push([col, opts.ascending !== false]);
        return b;
      },
      limit(n, opts) {
        checkOptions('limit()', opts, []);
        if (q.op !== 'select') throw new Error(`fake-db: limit() is only supported on a select, not on a ${q.op}'s returning rows (${table})`);
        if (!Number.isInteger(n)) throw new Error(`fake-db: limit(${n}) on ${table} needs an integer`);
        q.limit = n;
        return b;
      },
      not: (col, op, value) => addFilter(['not', col, op, value]),
      or(filters, opts) {
        checkOptions('or()', opts, []);
        if (!['select', 'update', 'delete'].includes(q.op)) {
          throw new Error(`fake-db: .or() on ${table} ${q.op === null ? 'before select/update/delete' : `after ${q.op}()`}`);
        }
        if (typeof filters !== 'string') throw new Error('fake-db: .or() takes a PostgREST filter string');
        const conditions = parseOrFilter(filters);
        for (const [op, col] of conditions) {
          if (!OR_OPS.includes(op)) throw new Error(`fake-db: unsupported operator ${op} in .or()`);
          checkColumn(table, col, `.or() on ${table}`);
        }
        q.filters.push(['or', conditions]);
        return b;
      },
      single: () => Promise.resolve().then(() => run(q, 'single')),
      maybeSingle: () => Promise.resolve().then(() => run(q, 'maybeSingle')),
      then: (resolve, reject) => Promise.resolve().then(() => run(q, 'many')).then(resolve, reject),
    };
    for (const op of FILTERS) b[op] = (col, value) => addFilter([op, col, value]);
    return b;
  }

  return {
    from,
    queries,
    rows: (name) => {
      if (!tables[name]) throw new Error(`fake-db: unknown table ${name}`);
      return tables[name].map((r) => ({ ...r }));
    },
  };
}

const filterKey = (f) => JSON.stringify(f);
const sortFilters = (filters) => filters.slice().sort((x, y) => (filterKey(x) < filterKey(y) ? -1 : 1));

/**
 * Assert that exactly one `op` query was made on `table`, filtered by exactly
 * `filters` (in any order). Filters are [method, column, value], e.g.
 * ['eq', 'user_id', 'test-user-id'] or ['not', 'report', 'is', null].
 */
function expectQuery(db, { table, op, filters }) {
  const made = db.queries.filter((q) => q.table === table && q.op === op).map((q) => sortFilters(q.filters));
  expect({ table, op, filters: made }).toEqual({ table, op, filters: [sortFilters(filters)] });
}

module.exports = { createFakeDb, expectQuery };
