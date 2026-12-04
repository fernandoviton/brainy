// Columns of a table as declared in sql/setup.sql: its `create table` body plus
// any later `alter table <t> add column if not exists <c>`. Frontend tests use
// it to check that every column a page selects exists (a missing one is a 400
// from PostgREST in production, which the fake clients would never notice).
const fs = require('fs');
const path = require('path');

const setupSql = fs.readFileSync(path.join(__dirname, '../../sql/setup.sql'), 'utf8');

function schemaColumns(table) {
  const m = new RegExp('create table if not exists ' + table + ' \\(([\\s\\S]*?)\\n\\);', 'i').exec(setupSql);
  if (!m) throw new Error('table not found in setup.sql: ' + table);
  const columns = m[1].split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^(constraint|primary key|unique|check|--)/i.test(l))
    .map((l) => l.split(/\s+/)[0]);
  const added = new RegExp('alter table\\s+' + table + '\\s+add column if not exists\\s+(\\w+)', 'gi');
  for (const a of setupSql.matchAll(added)) columns.push(a[1]);
  return columns;
}

module.exports = { schemaColumns };
