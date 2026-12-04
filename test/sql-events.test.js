// Behaviour of events (brainy_events) and their kinds (brainy_event_kinds) in
// sql/setup.sql, run against a real Postgres (PGlite, see test/helpers/pg.js).
// Every rule lives in the database, so these tests talk SQL as a signed-in
// user, the way the CLI and the Supabase dashboard reach it.
const { startDb, SETUP_SQL } = require('./helpers/pg');

jest.setTimeout(60000);

let db;
let today;

const KINDS = ['account_change', 'appointment', 'booking', 'communication', 'job', 'maintenance', 'purchase', 'research'];

beforeAll(async () => {
  db = await startDb();
  [{ today }] = await db.query('select current_date::text as today');
});

afterAll(() => db.close());

// `fn(p_a => $1, ...)` with named arguments.
function named(fn, args) {
  const keys = Object.keys(args);
  return {
    sql: `${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')})`,
    params: keys.map((k) => args[k]),
  };
}

async function complete(as, args) {
  const { sql, params } = named('brainy_complete_todo', args);
  return (await as.query(`select ${sql} as r`, params))[0].r;
}

async function d(expr) {
  return (await db.query(`select (${expr})::date::text as v`))[0].v;
}

async function newUser() {
  const id = await db.newUser();
  return { id, as: db.as(id) };
}

// Insert an event as the user; `fields` override a valid maintenance event.
async function record(as, fields = {}) {
  const row = { kind: 'maintenance', title: 'Oiled the cutting boards', occurred_on: today, ...fields };
  const cols = Object.keys(row);
  const rows = await as.query(
    `insert into brainy_events (user_id, ${cols.join(', ')})
     values (auth.uid(), ${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning *`,
    cols.map((c) => (c === 'details' && row[c] !== null ? JSON.stringify(row[c]) : row[c])),
  );
  return rows[0];
}

async function createTodo(as, name, extra = {}) {
  const cols = ['name', ...Object.keys(extra)];
  await as.query(
    `insert into brainy_todos (user_id, ${cols.join(', ')}) values (auth.uid(), ${cols.map((_, i) => `$${i + 1}`).join(', ')})`,
    [name, ...Object.values(extra)],
  );
}

async function expectCode(promise, code, hint) {
  let err;
  try { await promise; } catch (e) { err = e; }
  expect(err).toBeDefined();
  expect({ code: err.code, message: err.message }).toMatchObject({ code });
  if (hint) expect(err.hint).toMatch(hint);
  return err;
}

describe('event kinds', () => {
  test('the starting vocabulary is seeded, with no catch-all', async () => {
    const { as } = await newUser();
    const rows = await as.query('select kind, description from brainy_event_kinds order by kind');
    expect(rows.map((r) => r.kind)).toEqual(KINDS);
    for (const r of rows) expect(r.description).toBeTruthy();
  });

  test('signed-in users can read kinds but not add, change or remove them', async () => {
    const { as } = await newUser();
    await expect(as.query(`insert into brainy_event_kinds values ('bill', 'A bill')`)).rejects.toThrow(/permission denied/);
    await expect(as.query(`update brainy_event_kinds set description = 'x' where kind = 'job'`)).rejects.toThrow(/permission denied/);
    await expect(as.query(`delete from brainy_event_kinds where kind = 'job'`)).rejects.toThrow(/permission denied/);
    await expect(as.query('truncate brainy_event_kinds cascade')).rejects.toThrow(/permission denied/);
  });

  test('anon cannot read them', async () => {
    await expect(db.as(null).query('select * from brainy_event_kinds')).rejects.toThrow(/permission denied/);
  });
});

describe('recording an event', () => {
  test('a valid event gets defaults (manual source, timestamps)', async () => {
    const { as } = await newUser();
    const ev = await record(as, { kind: 'job', vendor: 'Bright Plumbing', asset: 'Liberty LCU-20S', amount: '412.00', reference: '308' });
    expect(ev).toMatchObject({ kind: 'job', source: 'manual', source_ref: null, amount: '412.00', paid_on: null });
    expect(ev.created_at).toBeTruthy();
    expect(ev.updated_at).toBeTruthy();
  });

  test('vendor, asset, reference and knowledge_path are trimmed, and blank ones become null', async () => {
    const { as } = await newUser();
    const ev = await record(as, { vendor: '  Bright Plumbing ', asset: '   ', reference: ' #308 ', knowledge_path: '' });
    expect(ev).toMatchObject({ vendor: 'Bright Plumbing', asset: null, reference: '#308', knowledge_path: null });
  });

  test('an unknown kind is refused with the vocabulary in the hint', async () => {
    const { as } = await newUser();
    const err = await expectCode(record(as, { kind: 'other' }), 'BRE01');
    for (const k of KINDS) expect(err.hint).toContain(k);
  });

  test('a job needs a vendor; a purchase needs a vendor and an amount', async () => {
    const { as } = await newUser();
    await expectCode(record(as, { kind: 'job' }), 'BRE02', /vendor/);
    await expectCode(record(as, { kind: 'job', vendor: '  ' }), 'BRE02');
    await expectCode(record(as, { kind: 'purchase', amount: '10' }), 'BRE02');
    await expectCode(record(as, { kind: 'purchase', vendor: 'Ballard' }), 'BRE03', /amount/);
    await expect(record(as, { kind: 'purchase', vendor: 'Ballard', amount: '-5.25' })).resolves.toMatchObject({ amount: '-5.25' });
  });

  test("can't be in the future: today and yesterday are fine, two days ahead is refused", async () => {
    const { as } = await newUser();
    await expect(record(as, { occurred_on: today })).resolves.toBeDefined();
    await expect(record(as, { occurred_on: await d('current_date - 1') })).resolves.toBeDefined();
    await expectCode(record(as, { occurred_on: await d('current_date + 2') }), 'BRE04', /TODO/);
    await expectCode(record(as, { paid_on: await d('current_date + 2') }), 'BRE04');
  });

  test('needs a title and a date', async () => {
    const { as } = await newUser();
    await expect(record(as, { title: '   ' })).rejects.toThrow(/title/);
    await expect(record(as, { occurred_on: null })).rejects.toThrow(/occurred_on/);
  });

  test('details must be a JSON object', async () => {
    const { as } = await newUser();
    await expect(record(as, { details: [1, 2] })).rejects.toThrow(/details/);
    await expect(record(as, { details: { miles: 120 } })).resolves.toMatchObject({ details: { miles: 120 } });
  });

  test('payment fields need paid_on', async () => {
    const { as } = await newUser();
    await expect(record(as, { paid_amount: '10' })).rejects.toThrow(/brainy_event_paid_needs_paid_on/);
    await expect(record(as, { payment_ref: 'chk 1' })).rejects.toThrow(/brainy_event_paid_needs_paid_on/);
    await expect(record(as, { paid_on: today, paid_amount: '10' })).resolves.toBeDefined();
  });

  test('an unknown source is refused', async () => {
    const { as } = await newUser();
    await expect(record(as, { source: 'fax' })).rejects.toThrow(/source/);
  });

  test('the same source and source_ref is recorded once per kind and user', async () => {
    const alice = await newUser();
    const bob = await newUser();
    await record(alice.as, { source: 'email', source_ref: 'msg-1' });
    await expect(record(alice.as, { source: 'email', source_ref: 'msg-1' })).rejects.toThrow(/unique|duplicate/);
    // One invoice email can carry a job and a purchase.
    await expect(record(alice.as, { kind: 'purchase', vendor: 'B', amount: '1', source: 'email', source_ref: 'msg-1' })).resolves.toBeDefined();
    // The same ref from another source, or for another user, is a different thing.
    await expect(record(alice.as, { source: 'import', source_ref: 'msg-1' })).resolves.toBeDefined();
    await expect(record(bob.as, { source: 'email', source_ref: 'msg-1' })).resolves.toBeDefined();
    // Events without a ref never collide.
    await record(alice.as);
    await record(alice.as);
  });
});

describe('changing a recorded event', () => {
  test('the payment fields and storage_path can be filled in and cleared', async () => {
    const { as } = await newUser();
    const ev = await record(as, { kind: 'job', vendor: 'Bright Plumbing', amount: '412' });
    const [paid] = await as.query(
      `update brainy_events set paid_on = $2, paid_amount = 412, payment_ref = 'chk 1001', storage_path = 'u/inv.pdf'
       where id = $1 returning *`, [ev.id, today],
    );
    expect(paid).toMatchObject({ paid_on: today, paid_amount: '412.00', payment_ref: 'chk 1001', storage_path: 'u/inv.pdf' });
    const [cleared] = await as.query(
      'update brainy_events set paid_on = null, paid_amount = null, payment_ref = null where id = $1 returning *', [ev.id],
    );
    expect(cleared).toMatchObject({ paid_on: null, paid_amount: null, payment_ref: null });
  });

  test.each([
    ['title', "'Something else'"],
    ['vendor', "'Other Plumbing'"],
    ['amount', '1'],
    ['occurred_on', "current_date - 3"],
    ['kind', "'purchase'"],
    ['notes', "'later thoughts'"],
    ['source_ref', "'x'"],
  ])('everything else is fixed once recorded: %s', async (col, value) => {
    const { as } = await newUser();
    const ev = await record(as, { kind: 'job', vendor: 'Bright Plumbing', amount: '412' });
    await expectCode(as.query(`update brainy_events set ${col} = ${value} where id = $1`, [ev.id]), 'BRE05', /delete/);
  });

  test("paying can't be dated in the future", async () => {
    const { as } = await newUser();
    const ev = await record(as);
    await expectCode(as.query('update brainy_events set paid_on = current_date + 2 where id = $1', [ev.id]), 'BRE04');
  });
});

describe('links from TODOs and the archive', () => {
  test('a TODO can follow up on an event, which shows in to_jsonb', async () => {
    const { as } = await newUser();
    const ev = await record(as, { kind: 'job', vendor: 'Bright Plumbing' });
    await createTodo(as, 'pay-invoice-308', { event_id: ev.id });
    const [t] = await as.query(`select event_id from brainy_todos where name = 'pay-invoice-308'`);
    expect(t.event_id).toBe(ev.id);
  });

  test("a TODO can't link to someone else's event, or one that doesn't exist", async () => {
    const alice = await newUser();
    const bob = await newUser();
    const ev = await record(alice.as);
    await expectCode(createTodo(bob.as, 'sneaky', { event_id: ev.id }), 'BRE07');
    await createTodo(bob.as, 'later-link');
    await expectCode(bob.as.query(`update brainy_todos set event_id = $1 where name = 'later-link'`, [ev.id]), 'BRE07');
    await expectCode(bob.as.query(`update brainy_todos set event_id = gen_random_uuid() where name = 'later-link'`), 'BRE07');
  });

  test('deleting an event unlinks the archive row and the follow-up TODO, and keeps them', async () => {
    const { as } = await newUser();
    await createTodo(as, 'fix-pump');
    const r = await complete(as, {
      p_name: 'fix-pump', p_event: JSON.stringify({ kind: 'job', title: 'Replaced pump', vendor: 'Bright Plumbing' }),
    });
    await createTodo(as, 'pay-it', { event_id: r.event_id });
    await as.query('delete from brainy_events where id = $1', [r.event_id]);
    const [a] = await as.query(`select event_id from brainy_archive_entries where todo_name = 'fix-pump'`);
    const [t] = await as.query(`select event_id from brainy_todos where name = 'pay-it'`);
    expect(a).toEqual({ event_id: null });
    expect(t).toEqual({ event_id: null });
  });
});

describe('row level security', () => {
  test("users see and change only their own events", async () => {
    const alice = await newUser();
    const bob = await newUser();
    const ev = await record(alice.as);
    expect(await bob.as.query('select * from brainy_events')).toEqual([]);
    expect(await bob.as.query('delete from brainy_events where id = $1 returning id', [ev.id])).toEqual([]);
    expect(await alice.as.query('select id from brainy_events')).toEqual([{ id: ev.id }]);
    await expect(bob.as.query(
      `insert into brainy_events (user_id, kind, title, occurred_on) values ($1, 'maintenance', 'x', current_date)`, [alice.id],
    )).rejects.toThrow(/row-level security/);
  });
});

describe('completing a TODO with an event', () => {
  test('without p_event no event is written (the old named calls still work)', async () => {
    const { as } = await newUser();
    await createTodo(as, 'text-natalie');
    const r = await complete(as, { p_name: 'text-natalie', p_completed_on: today, p_summary: 'Done.' });
    expect(r).toMatchObject({ name: 'text-natalie', archived: true, event_id: null });
    expect(await as.query('select * from brainy_events')).toEqual([]);
    const [a] = await as.query('select event_id from brainy_archive_entries');
    expect(a.event_id).toBeNull();
  });

  test('records the event in the same call and links it from the archive row', async () => {
    const { as } = await newUser();
    const yesterday = await d('current_date - 1');
    await createTodo(as, 'fix-pump');
    const r = await complete(as, {
      p_name: 'fix-pump', p_completed_on: yesterday,
      p_event: JSON.stringify({
        kind: 'job', title: 'Replaced crawlspace condensate pump', vendor: 'Bright Plumbing',
        asset: 'Liberty LCU-20S', amount: 412, reference: '308', notes: 'Old CP-22 retired', details: { warranty_years: 3 },
      }),
    });
    expect(r.event_id).toBeTruthy();
    const [ev] = await as.query('select * from brainy_events');
    const [a] = await as.query('select * from brainy_archive_entries');
    expect(ev).toMatchObject({
      id: r.event_id, kind: 'job', title: 'Replaced crawlspace condensate pump', occurred_on: yesterday,
      vendor: 'Bright Plumbing', asset: 'Liberty LCU-20S', amount: '412.00', reference: '308', notes: 'Old CP-22 retired',
      details: { warranty_years: 3 }, source: 'todo', source_ref: a.id, recurrence_id: null,
    });
    expect(a.event_id).toBe(r.event_id);
    // The archive keeps its TODO snapshot unchanged.
    expect(a.todo_snapshot.name).toBe('fix-pump');
  });

  test('the event date can differ from the completion date', async () => {
    const { as } = await newUser();
    const earlier = await d('current_date - 10');
    await createTodo(as, 'book-flights');
    const r = await complete(as, {
      p_name: 'book-flights', p_completed_on: today,
      p_event: JSON.stringify({ kind: 'booking', title: 'Italy flights booked', occurred_on: earlier }),
    });
    const [ev] = await as.query('select occurred_on from brainy_events where id = $1', [r.event_id]);
    expect(ev.occurred_on).toBe(earlier);
  });

  test("a recurring TODO's event carries its rule, and the next occurrence carries no event link", async () => {
    const { as } = await newUser();
    const { sql, params } = named('brainy_create_recurrence', {
      p_name: 'oil-boards', p_summary: 'Oil the boards', p_every_n: 6, p_unit: 'month', p_anchor: 'completion', p_first_due: today,
    });
    const [rule] = await as.query(`select * from ${sql}`, params);
    const r = await complete(as, { p_name: 'oil-boards', p_event: JSON.stringify({ kind: 'maintenance', title: 'Oiled the boards' }) });
    const [ev] = await as.query('select recurrence_id from brainy_events where id = $1', [r.event_id]);
    expect(ev.recurrence_id).toBe(rule.id);
    const [next] = await as.query(`select event_id from brainy_todos where name = 'oil-boards'`);
    expect(next.event_id).toBeNull();
  });

  test('an event rule failure rolls the whole completion back', async () => {
    const { as } = await newUser();
    await createTodo(as, 'fix-pump');
    await expectCode(complete(as, { p_name: 'fix-pump', p_event: JSON.stringify({ kind: 'job', title: 'No vendor' }) }), 'BRE02');
    expect(await as.query(`select name from brainy_todos`)).toEqual([{ name: 'fix-pump' }]);
    expect(await as.query('select * from brainy_archive_entries')).toEqual([]);
    expect(await as.query('select * from brainy_archive_summaries')).toEqual([]);
    expect(await as.query('select * from brainy_events')).toEqual([]);
  });

  test("a skipped occurrence didn't happen, so it records no event", async () => {
    const { as } = await newUser();
    await createTodo(as, 'skip-me');
    await expectCode(complete(as, {
      p_name: 'skip-me', p_outcome: 'skipped', p_event: JSON.stringify({ kind: 'maintenance', title: 'x' }),
    }), 'BRE06');
    expect(await as.query(`select name from brainy_todos`)).toEqual([{ name: 'skip-me' }]);
  });

  test.each(['source', 'source_ref', 'recurrence_id', 'user_id', 'id', 'colour'])('refuses the key %s in p_event', async (key) => {
    const { as } = await newUser();
    await createTodo(as, 'k');
    await expect(complete(as, {
      p_name: 'k', p_event: JSON.stringify({ kind: 'maintenance', title: 'x', [key]: 'v' }),
    })).rejects.toThrow(new RegExp(`"${key}"`));
    expect(await as.query('select * from brainy_events')).toEqual([]);
  });

  test('p_event must be an object', async () => {
    const { as } = await newUser();
    await createTodo(as, 'k');
    await expect(complete(as, { p_name: 'k', p_event: '[1]' })).rejects.toThrow(/object/);
  });
});

describe('setup.sql stays idempotent', () => {
  test('re-running it replaces the old 4-argument brainy_complete_todo and keeps events, kinds and links', async () => {
    const { as } = await newUser();
    await createTodo(as, 'fix-pump');
    const r = await complete(as, {
      p_name: 'fix-pump', p_event: JSON.stringify({ kind: 'job', title: 'Replaced pump', vendor: 'Bright Plumbing' }),
    });
    await createTodo(as, 'pay-it', { event_id: r.event_id });
    // The live database still has the signature from before events.
    await db.exec(`
      create function brainy_complete_todo(p_name text, p_completed_on date default current_date,
        p_summary text default null, p_outcome text default 'done')
      returns jsonb language sql as $$ select null::jsonb $$;`);

    await db.exec(SETUP_SQL);

    const fns = await db.query(`select pronargs from pg_proc where proname = 'brainy_complete_todo'`);
    expect(fns).toEqual([{ pronargs: 5 }]);
    expect((await db.query('select kind from brainy_event_kinds order by kind')).map((x) => x.kind)).toEqual(KINDS);
    const [ev] = await as.query('select id from brainy_events');
    expect(ev.id).toBe(r.event_id);
    expect((await as.query('select event_id from brainy_archive_entries'))[0].event_id).toBe(r.event_id);
    expect((await as.query(`select event_id from brainy_todos where name = 'pay-it'`))[0].event_id).toBe(r.event_id);
    // And named calls resolve to the one function.
    await createTodo(as, 'after');
    await expect(complete(as, { p_name: 'after' })).resolves.toMatchObject({ archived: true });
  });
});
