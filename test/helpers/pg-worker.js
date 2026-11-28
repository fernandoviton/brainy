// Child process that hosts an in-memory Postgres (PGlite) for the SQL tests.
// It runs outside Jest because PGlite loads its WASM with a dynamic import,
// which Jest's module sandbox refuses without --experimental-vm-modules.
// Protocol (process IPC): { id, op: 'exec' | 'query', sql, params } ->
// { id, rows } | { id, error: { message, code, detail, hint } }.
const { PGlite } = require('@electric-sql/pglite');

// Dates (OID 1082) stay 'YYYY-MM-DD' strings, as PostgREST returns them.
const db = new PGlite({ parsers: { 1082: (v) => v } });

process.on('message', async ({ id, op, sql, params }) => {
  try {
    if (op === 'close') {
      await db.close();
      process.send({ id, rows: [] }, () => process.exit(0));
      return;
    }
    const result = op === 'exec' ? await db.exec(sql) : await db.query(sql, params || []);
    const rows = op === 'exec' ? (result[result.length - 1] || { rows: [] }).rows : result.rows;
    process.send({ id, rows: JSON.parse(JSON.stringify(rows)) });
  } catch (err) {
    process.send({
      id,
      error: { message: err.message, code: err.code, detail: err.detail, hint: err.hint },
    });
  }
});
