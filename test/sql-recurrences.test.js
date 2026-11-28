// Behaviour of recurring TODOs in sql/setup.sql, run against a real Postgres
// (PGlite, see test/helpers/pg.js). Every invariant lives in the database, so
// these tests talk SQL as a signed-in user, the way the CLI, the board and the
// Supabase dashboard all reach it.
const { startDb, SETUP_SQL } = require('./helpers/pg');

jest.setTimeout(60000);

let db;
let today;

beforeAll(async () => {
  db = await startDb();
  [{ today }] = await db.query('select current_date::text as today');
});

afterAll(() => db.close());

// `select fn(p_a => $1, ...)` with named arguments.
function named(fn, args) {
  const keys = Object.keys(args);
  return {
    sql: `${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')})`,
    params: keys.map((k) => args[k]),
  };
}

async function createRule(as, args) {
  const { sql, params } = named('brainy_create_recurrence', {
    p_summary: 'Do the thing', p_every_n: 6, p_unit: 'month', p_anchor: 'completion', p_first_due: today, ...args,
  });
  return (await as.query(`select * from ${sql}`, params))[0];
}

async function complete(as, args) {
  const { sql, params } = named('brainy_complete_todo', args);
  return (await as.query(`select ${sql} as r`, params))[0].r;
}

async function updateRule(as, args) {
  const { sql, params } = named('brainy_update_recurrence', args);
  return (await as.query(`select * from ${sql}`, params))[0];
}

async function upcoming(as, args) {
  const { sql, params } = named('brainy_upcoming', args);
  return as.query(`select * from ${sql}`, params);
}

// Date arithmetic done by Postgres, so expectations use its month rules.
async function d(expr, ...params) {
  return (await db.query(`select (${expr})::date::text as v`, params))[0].v;
}

async function todo(as, name) {
  return (await as.query('select * from brainy_todos where name = $1', [name]))[0];
}

async function rule(as, name) {
  return (await as.query('select * from brainy_recurrences where name = $1', [name]))[0];
}

async function newUser() {
  const id = await db.newUser();
  return db.as(id);
}

describe('creating a rule', () => {
  test('creates its first TODO in the same call, with the template fields', async () => {
    const me = await newUser();
    const due = await d("current_date + 3");
    const r = await createRule(me, {
      p_name: 'oil-boards', p_summary: 'Oil the boards', p_priority: 'P3', p_category: 'home',
      p_area: 'kitchen', p_knowledge_path: 'home/kitchen.md', p_notes_template: '- mineral oil', p_first_due: due,
    });
    expect(r).toMatchObject({ name: 'oil-boards', status: 'active', lead_days: 7, every_n: 6, unit: 'month' });
    const t = await todo(me, 'oil-boards');
    expect(t).toMatchObject({
      recurrence_id: r.id, summary: 'Oil the boards', priority: 'P3', category: 'home', area: 'kitchen',
      knowledge_path: 'home/kitchen.md', notes: '- mineral oil', due, status: 'active', scheduled_date: null,
    });
  });

  test('lead-days boundary: due exactly lead_days away is active, one day further is scheduled', async () => {
    const me = await newUser();
    await createRule(me, { p_name: 'at-boundary', p_first_due: await d('current_date + 7') });
    await createRule(me, { p_name: 'past-boundary', p_first_due: await d('current_date + 8') });
    expect(await todo(me, 'at-boundary')).toMatchObject({ status: 'active', scheduled_date: null });
    expect(await todo(me, 'past-boundary')).toMatchObject({
      status: 'scheduled', scheduled_date: await d('current_date + 1'), due: await d('current_date + 8'),
    });
  });

  test('a plain insert into brainy_recurrences also creates the TODO', async () => {
    const me = await newUser();
    await me.query(
      `insert into brainy_recurrences (user_id, name, summary, every_n, unit, anchor, first_due)
       values (auth.uid(), 'direct', 's', 1, 'year', 'fixed', current_date)`,
    );
    expect(await todo(me, 'direct')).toMatchObject({ due: today, status: 'active' });
  });

  test('rejects bad schedules', async () => {
    const me = await newUser();
    await expect(createRule(me, { p_name: 'zero', p_every_n: 0 })).rejects.toThrow(/every_n/);
    await expect(createRule(me, { p_name: 'unit', p_unit: 'fortnight' })).rejects.toThrow(/unit/);
    await expect(createRule(me, { p_name: 'anchor', p_anchor: 'whenever' })).rejects.toThrow(/anchor/);
    await expect(createRule(me, { p_name: 'lead', p_lead_days: -1 })).rejects.toThrow(/lead_days/);
    await expect(createRule(me, { p_name: 'until', p_until: await d('current_date - 1') })).rejects.toThrow(/until/);
    expect(await me.query('select * from brainy_recurrences')).toEqual([]);
    expect(await me.query('select * from brainy_todos')).toEqual([]);
  });

  test('a name already used by a TODO is refused unless adopting it', async () => {
    const me = await newUser();
    await me.query(
      `insert into brainy_todos (user_id, name, summary, notes, created_date, status, scheduled_date)
       values (auth.uid(), 'filters', 'old summary', 'keep these notes', '2026-01-02', 'scheduled', '2030-01-01')`,
    );
    await expect(createRule(me, { p_name: 'filters' })).rejects.toThrow(/unique|duplicate/);
    expect(await rule(me, 'filters')).toBeUndefined();

    const due = await d('current_date + 30');
    const r = await createRule(me, { p_name: 'filters', p_summary: 'Change filters', p_first_due: due, p_lead_days: 10, p_adopt: true });
    const t = await todo(me, 'filters');
    expect(t).toMatchObject({
      recurrence_id: r.id, summary: 'Change filters', notes: 'keep these notes', created_date: '2026-01-02',
      due, status: 'scheduled', scheduled_date: await d('current_date + 20'),
    });
    expect(await me.query('select count(*)::int as n from brainy_todos')).toEqual([{ n: 1 }]);
  });

  test('adopting needs an unattached TODO of that name', async () => {
    const me = await newUser();
    await expect(createRule(me, { p_name: 'nothing-here', p_adopt: true })).rejects.toThrow(/no TODO/i);
  });
});

describe('guards on the open TODO', () => {
  test('one open TODO per rule', async () => {
    const me = await newUser();
    const r = await createRule(me, { p_name: 'solo' });
    await expect(me.query(
      `insert into brainy_todos (user_id, name, recurrence_id) values (auth.uid(), 'solo-2', $1)`, [r.id],
    )).rejects.toThrow(/unique|duplicate/);
    await me.query(`insert into brainy_todos (user_id, name) values (auth.uid(), 'other')`);
    await expect(me.query(`update brainy_todos set recurrence_id = $1 where name = 'other'`, [r.id]))
      .rejects.toThrow(/unique|duplicate/);
  });

  test('deleting it is blocked while the rule is active', async () => {
    const me = await newUser();
    await createRule(me, { p_name: 'keep-me' });
    const err = await me.query(`delete from brainy_todos where name = 'keep-me'`).catch((e) => e);
    expect(err.code).toBe('BRR01');
    expect(err.message).toMatch(/keep-me/);
    expect(err.hint).toMatch(/todo skip/);
    expect(err.hint).toMatch(/recurrence stop/);
    expect(await todo(me, 'keep-me')).toBeDefined();
  });

  test('detaching or re-pointing it is blocked while the rule is active', async () => {
    const me = await newUser();
    await createRule(me, { p_name: 'stuck' });
    const other = await createRule(me, { p_name: 'other-rule' });
    await me.query(`update brainy_recurrences set status = 'stopped' where id = $1`, [other.id]);
    const err = await me.query(`update brainy_todos set recurrence_id = null where name = 'stuck'`).catch((e) => e);
    expect(err.code).toBe('BRR01');
    await expect(me.query(`update brainy_todos set recurrence_id = $1 where name = 'stuck'`, [other.id]))
      .rejects.toThrow();
    expect((await todo(me, 'stuck')).recurrence_id).toBe((await rule(me, 'stuck')).id);
  });

  test('other edits (a snooze, notes, status) are allowed', async () => {
    const me = await newUser();
    await createRule(me, { p_name: 'snooze' });
    const later = await d('current_date + 20');
    await me.query(
      `update brainy_todos set due = $1, status = 'scheduled', scheduled_date = $2, notes = 'n' where name = 'snooze'`,
      [later, await d('current_date + 15')],
    );
    expect(await todo(me, 'snooze')).toMatchObject({ due: later, status: 'scheduled', notes: 'n' });
  });

  test('a TODO cannot be attached to a stopped rule', async () => {
    const me = await newUser();
    const r = await createRule(me, { p_name: 'gone' });
    await me.query(`update brainy_recurrences set status = 'stopped' where id = $1`, [r.id]);
    const err = await me.query(
      `insert into brainy_todos (user_id, name, recurrence_id) values (auth.uid(), 'late', $1)`, [r.id],
    ).catch((e) => e);
    expect(err.message).toMatch(/active rule/);
  });
});

describe('stopping and deleting rules', () => {
  test('stopping detaches the open TODO, which then behaves like a one-off', async () => {
    const me = await newUser();
    await createRule(me, { p_name: 'retire' });
    await me.query(`update brainy_recurrences set status = 'stopped' where name = 'retire'`);
    const r = await rule(me, 'retire');
    expect(r.status).toBe('stopped');
    expect(r.stopped_at).not.toBeNull();
    expect((await todo(me, 'retire')).recurrence_id).toBeNull();
    await me.query(`delete from brainy_todos where name = 'retire'`);
    expect(await todo(me, 'retire')).toBeUndefined();
  });

  test('a stopped rule cannot be restarted', async () => {
    const me = await newUser();
    await createRule(me, { p_name: 'once-stopped' });
    await me.query(`update brainy_recurrences set status = 'stopped' where name = 'once-stopped'`);
    await expect(me.query(`update brainy_recurrences set status = 'active' where name = 'once-stopped'`))
      .rejects.toThrow(/stopped/);
  });

  test('rules can never be deleted, active or stopped', async () => {
    const me = await newUser();
    await createRule(me, { p_name: 'forever' });
    const err = await me.query(`delete from brainy_recurrences where name = 'forever'`).catch((e) => e);
    expect(err.message).toMatch(/cannot be deleted/);
    await me.query(`update brainy_recurrences set status = 'stopped' where name = 'forever'`);
    await expect(me.query(`delete from brainy_recurrences where name = 'forever'`)).rejects.toThrow(/cannot be deleted/);
    expect(await rule(me, 'forever')).toBeDefined();
  });
});

describe('brainy_complete_todo', () => {
  test('one-off TODO: archives it with its collateral and appends the month summary', async () => {
    const me = await newUser();
    await me.query(`insert into brainy_todos (user_id, name, summary, notes) values (auth.uid(), 'one-off', 's', 'n')`);
    await me.query(
      `insert into brainy_todo_collateral (user_id, todo_id, filename, content_type, text_content)
       select auth.uid(), id, 'plan.md', 'text/markdown', '# plan' from brainy_todos where name = 'one-off'`,
    );
    await me.query(`insert into brainy_todos (user_id, name) values (auth.uid(), 'second')`);
    const r = await complete(me, { p_name: 'one-off', p_completed_on: '2026-03-05', p_summary: 'Did it.' });
    expect(r).toMatchObject({ name: 'one-off', year_month: '2026_03', outcome: 'done', next: null });
    await complete(me, { p_name: 'second', p_completed_on: '2026-03-09', p_summary: 'Also.' });

    expect(await todo(me, 'one-off')).toBeUndefined();
    const [entry] = await me.query(`select * from brainy_archive_entries where todo_name = 'one-off'`);
    expect(entry).toMatchObject({
      completion_date: '2026-03-05', year_month: '2026_03', summary_text: 'Did it.', outcome: 'done', recurrence_id: null,
    });
    expect(entry.todo_snapshot).toMatchObject({ name: 'one-off', notes: 'n' });
    expect(entry.todo_snapshot).not.toHaveProperty('id');
    expect(entry.todo_snapshot).not.toHaveProperty('user_id');
    expect(entry.collateral_snapshot).toEqual([
      { filename: 'plan.md', content_type: 'text/markdown', storage_path: null, text_content: '# plan' },
    ]);
    const [summary] = await me.query(`select content from brainy_archive_summaries where year_month = '2026_03'`);
    expect(summary.content).toBe(
      '# Archive — 2026-03\n\n## one-off (completed 2026-03-05)\n\nDid it.\n\n## second (completed 2026-03-09)\n\nAlso.\n',
    );
  });

  test('defaults: today, "Completed." and outcome done', async () => {
    const me = await newUser();
    await me.query(`insert into brainy_todos (user_id, name) values (auth.uid(), 'plain')`);
    await complete(me, { p_name: 'plain' });
    const [entry] = await me.query(`select completion_date::text, summary_text, outcome from brainy_archive_entries`);
    expect(entry).toEqual({ completion_date: today, summary_text: 'Completed.', outcome: 'done' });
  });

  test('unknown TODO or bad outcome: an error, and nothing is written', async () => {
    const me = await newUser();
    await expect(complete(me, { p_name: 'nope' })).rejects.toThrow(/not found/);
    await me.query(`insert into brainy_todos (user_id, name) values (auth.uid(), 'x')`);
    await expect(complete(me, { p_name: 'x', p_outcome: 'abandoned' })).rejects.toThrow(/outcome/);
    expect(await todo(me, 'x')).toBeDefined();
    expect(await me.query('select * from brainy_archive_entries')).toEqual([]);
  });

  test('anchor completion: next due counts from the completion date', async () => {
    const me = await newUser();
    const r = await createRule(me, { p_name: 'fridge', p_every_n: 6, p_unit: 'month', p_anchor: 'completion' });
    await me.query(
      `insert into brainy_todo_collateral (user_id, todo_id, filename, text_content)
       select auth.uid(), id, 'receipt.txt', 'paid' from brainy_todos where name = 'fridge'`,
    );
    const doneOn = await d('current_date - 10');
    const res = await complete(me, { p_name: 'fridge', p_completed_on: doneOn, p_summary: 'Swapped it.' });
    const next = await d(`$1::date + interval '6 months'`, doneOn);
    expect(res.next).toMatchObject({ name: 'fridge', due: next, status: 'scheduled' });

    const t = await todo(me, 'fridge');
    expect(t).toMatchObject({
      recurrence_id: r.id, due: next, status: 'scheduled', scheduled_date: await d(`$1::date - 7`, next),
    });
    const [entry] = await me.query(`select * from brainy_archive_entries where todo_name = 'fridge'`);
    expect(entry).toMatchObject({ recurrence_id: r.id, outcome: 'done', completion_date: doneOn });
    expect(entry.collateral_snapshot).toHaveLength(1);
    // Collateral stays with the archived occurrence.
    expect(await me.query(`select * from brainy_todo_collateral`)).toEqual([]);
  });

  test('anchor completion: a back-dated completion can create an overdue (active) TODO', async () => {
    const me = await newUser();
    await createRule(me, { p_name: 'weekly', p_every_n: 1, p_unit: 'week' });
    await complete(me, { p_name: 'weekly', p_completed_on: await d('current_date - 20') });
    expect(await todo(me, 'weekly')).toMatchObject({ due: await d('current_date - 13'), status: 'active', scheduled_date: null });
  });

  test('anchor fixed, several periods behind: one TODO at the first slot after today, no backlog', async () => {
    const me = await newUser();
    const first = await d(`current_date - interval '25 months'`);
    await createRule(me, { p_name: 'slots', p_every_n: 6, p_unit: 'month', p_anchor: 'fixed', p_first_due: first });
    await complete(me, { p_name: 'slots' });
    // Slots: first, +6, +12, +18, +24 months (all on or before today), then +30.
    const expected = await d(`$1::date + interval '30 months'`, first);
    const rows = await me.query(`select due::text from brainy_todos where name = 'slots'`);
    expect(rows).toEqual([{ due: expected }]);
  });

  test('anchor fixed, completed early: the next slot comes after the one just done', async () => {
    const me = await newUser();
    const first = await d('current_date + 5');
    await createRule(me, { p_name: 'early', p_every_n: 1, p_unit: 'year', p_anchor: 'fixed', p_first_due: first });
    await complete(me, { p_name: 'early' });
    expect((await todo(me, 'early')).due).toBe(await d(`$1::date + interval '1 year'`, first));
  });

  test('anchor fixed, month ends do not drift: each slot is first_due + k periods', async () => {
    const me = await newUser();
    await createRule(me, { p_name: 'eom', p_every_n: 1, p_unit: 'month', p_anchor: 'fixed', p_first_due: '2020-01-31' });
    await complete(me, { p_name: 'eom' });
    const due = (await todo(me, 'eom')).due;
    expect(due > today).toBe(true);
    // Every slot is the 31st clamped to month length: 28-31, never drifting to the 28th forever.
    const [{ ok }] = await db.query(
      `select exists (select 1 from generate_series(0, 2000) k
         where ('2020-01-31'::date + make_interval(months => k::int))::date = $1::date) as ok`, [due],
    );
    expect(ok).toBe(true);
  });

  test('until: when the next due date passes it, no TODO is created and the rule stops', async () => {
    const me = await newUser();
    await createRule(me, { p_name: 'ending', p_every_n: 1, p_unit: 'month', p_until: await d('current_date + 10') });
    const res = await complete(me, { p_name: 'ending' });
    expect(res.next).toBeNull();
    expect(res.rule_stopped).toBe(true);
    expect(await todo(me, 'ending')).toBeUndefined();
    expect(await rule(me, 'ending')).toMatchObject({ status: 'stopped' });
  });

  test('skip records outcome skipped and still creates the next occurrence', async () => {
    const me = await newUser();
    const r = await createRule(me, { p_name: 'skippable', p_every_n: 2, p_unit: 'week' });
    const res = await complete(me, { p_name: 'skippable', p_outcome: 'skipped' });
    expect(res.outcome).toBe('skipped');
    const [entry] = await me.query(`select outcome, summary_text, recurrence_id from brainy_archive_entries`);
    expect(entry).toEqual({ outcome: 'skipped', summary_text: 'Skipped.', recurrence_id: r.id });
    expect((await todo(me, 'skippable')).due).toBe(await d('current_date + 14'));
    const [summary] = await me.query(`select content from brainy_archive_summaries`);
    expect(summary.content).toMatch(/## skippable \(skipped \d{4}-\d\d-\d\d\)/);
  });

  test('completing a detached TODO of a stopped rule creates nothing', async () => {
    const me = await newUser();
    await createRule(me, { p_name: 'detached' });
    await me.query(`update brainy_recurrences set status = 'stopped' where name = 'detached'`);
    const res = await complete(me, { p_name: 'detached' });
    expect(res.next).toBeNull();
    expect(await todo(me, 'detached')).toBeUndefined();
  });

  test('every active rule keeps exactly one open TODO through several completions', async () => {
    const me = await newUser();
    const r = await createRule(me, { p_name: 'loop', p_every_n: 1, p_unit: 'day' });
    for (let i = 0; i < 3; i++) await complete(me, { p_name: 'loop' });
    expect(await me.query('select count(*)::int as n from brainy_todos where recurrence_id = $1', [r.id])).toEqual([{ n: 1 }]);
    expect(await me.query('select count(*)::int as n from brainy_archive_entries where recurrence_id = $1', [r.id])).toEqual([{ n: 3 }]);
  });
});

describe('brainy_update_recurrence', () => {
  test('template edits are copied onto the open TODO straight away', async () => {
    const me = await newUser();
    await createRule(me, { p_name: 'tmpl', p_summary: 'old', p_priority: 'P2', p_category: 'home' });
    await me.query(`update brainy_todos set category = 'custom' where name = 'tmpl'`);
    const r = await updateRule(me, {
      p_name: 'tmpl', p_changes: JSON.stringify({ summary: 'new', priority: 'P1', area: 'garage', knowledge_path: 'home/g.md' }),
    });
    expect(r).toMatchObject({ summary: 'new', priority: 'P1', area: 'garage' });
    // Only the fields that changed are copied; the TODO's own category edit survives.
    expect(await todo(me, 'tmpl')).toMatchObject({
      summary: 'new', priority: 'P1', area: 'garage', knowledge_path: 'home/g.md', category: 'custom',
    });
  });

  test('a plain table update of the template is copied too', async () => {
    const me = await newUser();
    await createRule(me, { p_name: 'tmpl2', p_summary: 'old' });
    await me.query(`update brainy_recurrences set summary = 'direct' where name = 'tmpl2'`);
    expect((await todo(me, 'tmpl2')).summary).toBe('direct');
  });

  test('schedule edits wait for the next completion unless recomputed', async () => {
    const me = await newUser();
    const first = await d('current_date + 3');
    await createRule(me, { p_name: 'sched', p_first_due: first, p_every_n: 6, p_unit: 'month' });
    await updateRule(me, { p_name: 'sched', p_changes: JSON.stringify({ first_due: await d('current_date + 40'), lead_days: 3 }) });
    expect(await todo(me, 'sched')).toMatchObject({ due: first, status: 'active' });

    await updateRule(me, { p_name: 'sched', p_changes: JSON.stringify({}), p_recompute_open: true });
    expect(await todo(me, 'sched')).toMatchObject({
      due: await d('current_date + 40'), status: 'scheduled', scheduled_date: await d('current_date + 37'),
    });
  });

  test('recompute after a completion counts from the last completion', async () => {
    const me = await newUser();
    await createRule(me, { p_name: 'recomp', p_every_n: 6, p_unit: 'month' });
    const doneOn = await d('current_date - 2');
    await complete(me, { p_name: 'recomp', p_completed_on: doneOn });
    await updateRule(me, { p_name: 'recomp', p_changes: JSON.stringify({ every_n: 1, lead_days: 0 }), p_recompute_open: true });
    expect(await todo(me, 'recomp')).toMatchObject({
      due: await d(`$1::date + interval '1 month'`, doneOn), status: 'scheduled',
    });
  });

  test('recompute for a fixed rule keeps the slot after the last one done', async () => {
    const me = await newUser();
    const first = await d('current_date + 5');
    await createRule(me, { p_name: 'fixed-recomp', p_every_n: 1, p_unit: 'year', p_anchor: 'fixed', p_first_due: first });
    await complete(me, { p_name: 'fixed-recomp' });
    await updateRule(me, { p_name: 'fixed-recomp', p_changes: JSON.stringify({ every_n: 2 }), p_recompute_open: true });
    expect((await todo(me, 'fixed-recomp')).due).toBe(await d(`$1::date + interval '2 years'`, first));
  });

  test('unknown fields, status and name changes are refused', async () => {
    const me = await newUser();
    await createRule(me, { p_name: 'strict' });
    await expect(updateRule(me, { p_name: 'strict', p_changes: JSON.stringify({ evry_n: 2 }) })).rejects.toThrow(/evry_n/);
    await expect(updateRule(me, { p_name: 'strict', p_changes: JSON.stringify({ status: 'stopped' }) })).rejects.toThrow(/status/);
    await expect(updateRule(me, { p_name: 'nope', p_changes: JSON.stringify({ summary: 'x' }) })).rejects.toThrow(/not found/);
  });

  test('null clears a nullable field', async () => {
    const me = await newUser();
    await createRule(me, { p_name: 'clear', p_area: 'attic', p_until: await d('current_date + 400') });
    const r = await updateRule(me, { p_name: 'clear', p_changes: JSON.stringify({ area: null, until: null }) });
    expect(r).toMatchObject({ area: null, until: null });
    expect((await todo(me, 'clear')).area).toBeNull();
  });
});

describe('brainy_upcoming', () => {
  test('open TODOs in range plus projected occurrences, overdue flagged', async () => {
    const me = await newUser();
    await createRule(me, { p_name: 'monthly', p_every_n: 1, p_unit: 'month', p_anchor: 'completion', p_first_due: await d('current_date + 2'), p_category: 'home', p_area: 'kitchen' });
    await createRule(me, { p_name: 'late', p_every_n: 1, p_unit: 'year', p_first_due: await d('current_date - 3') });
    await me.query(`insert into brainy_todos (user_id, name, due) values (auth.uid(), 'one-off', current_date + 5)`);
    await me.query(`insert into brainy_todos (user_id, name, due) values (auth.uid(), 'far', current_date + 400)`);
    await me.query(`insert into brainy_todos (user_id, name) values (auth.uid(), 'no-due')`);

    // Ends 10 days after the second projection, well before the third.
    const rows = await upcoming(me, { p_from: await d('current_date - 30'), p_to: await d(`current_date + 2 + interval '2 months' + interval '10 days'`) });
    const summary = rows.map((r) => [r.name, r.due, r.projected, r.overdue]);
    expect(summary).toEqual([
      ['late', await d('current_date - 3'), false, true],
      ['monthly', await d('current_date + 2'), false, false],
      ['one-off', await d('current_date + 5'), false, false],
      ['monthly', await d(`current_date + 2 + interval '1 month'`), true, false],
      ['monthly', await d(`current_date + 2 + interval '2 months'`), true, false],
    ].sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)));
    const projected = rows.find((r) => r.projected);
    expect(projected).toMatchObject({ category: 'home', area: 'kitchen', status: null });
    expect(projected.recurrence_id).toBe((await rule(me, 'monthly')).id);
  });

  test('filters by rule and category, and stops projecting at until', async () => {
    const me = await newUser();
    const a = await createRule(me, { p_name: 'a', p_every_n: 1, p_unit: 'week', p_until: await d('current_date + 15'), p_category: 'car' });
    await createRule(me, { p_name: 'b', p_every_n: 1, p_unit: 'week', p_category: 'home' });
    const to = await d('current_date + 60');
    const byRule = await upcoming(me, { p_from: today, p_to: to, p_recurrence_id: a.id });
    expect(byRule.map((r) => r.due)).toEqual([today, await d('current_date + 7'), await d('current_date + 14')]);
    const byCategory = await upcoming(me, { p_from: today, p_to: to, p_category: 'home' });
    expect(new Set(byCategory.map((r) => r.name))).toEqual(new Set(['b']));
  });

  test('a null p_from means no lower bound (overdue included)', async () => {
    const me = await newUser();
    await me.query(`insert into brainy_todos (user_id, name, due) values (auth.uid(), 'ancient', '2001-01-01')`);
    const rows = await upcoming(me, { p_from: null, p_to: today });
    expect(rows.map((r) => [r.name, r.overdue])).toEqual([['ancient', true]]);
  });

  test('caps the projections per rule', async () => {
    const me = await newUser();
    await createRule(me, { p_name: 'daily', p_every_n: 1, p_unit: 'day' });
    const rows = await upcoming(me, { p_from: today, p_to: await d('current_date + 3650') });
    expect(rows.filter((r) => r.projected).length).toBe(100);
  });

  test('fixed-anchor projections follow the series', async () => {
    const me = await newUser();
    await createRule(me, { p_name: 'fx', p_every_n: 6, p_unit: 'month', p_anchor: 'fixed', p_first_due: '2026-05-15' });
    const rows = await upcoming(me, { p_from: null, p_to: await d(`current_date + interval '13 months'`) });
    const dues = rows.map((r) => r.due);
    expect(dues[0]).toBe('2026-05-15');
    for (const due of dues.slice(1)) expect(due.slice(5)).toMatch(/^(05|11)-15$/);
    expect(dues.slice(1).every((x) => x > today)).toBe(true);
  });
});

describe('row level security and grants', () => {
  test('users see only their own rules, and cannot attach to someone else\'s', async () => {
    const aliceId = await db.newUser();
    const alice = db.as(aliceId);
    const bob = await newUser();
    const r = await createRule(alice, { p_name: 'private' });
    expect(await bob.query('select * from brainy_recurrences')).toEqual([]);
    await expect(bob.query(
      `insert into brainy_todos (user_id, name, recurrence_id) values (auth.uid(), 'sneaky', $1)`, [r.id],
    )).rejects.toThrow();
    await expect(complete(bob, { p_name: 'private' })).rejects.toThrow(/not found/);
    expect(await upcoming(bob, { p_from: null, p_to: today })).toEqual([]);
  });

  test('anon can neither read the tables nor run the functions', async () => {
    const anon = db.as(null);
    await expect(anon.query('select * from brainy_recurrences')).rejects.toThrow(/permission denied/);
    await expect(complete(anon, { p_name: 'x' })).rejects.toThrow(/permission denied/);
    await expect(upcoming(anon, { p_from: null, p_to: today })).rejects.toThrow(/permission denied/);
  });

  test('functions refuse to run without a signed-in user', async () => {
    await expect(db.query(`select brainy_complete_todo(p_name => 'x')`)).rejects.toThrow(/signed-in/);
  });
});

describe('setup.sql stays idempotent', () => {
  test('re-running it keeps rules, TODOs and the guards', async () => {
    const me = await newUser();
    await createRule(me, { p_name: 'survivor' });
    await db.exec(SETUP_SQL);
    expect(await rule(me, 'survivor')).toBeDefined();
    expect((await todo(me, 'survivor')).recurrence_id).not.toBeNull();
    await expect(me.query(`delete from brainy_todos where name = 'survivor'`)).rejects.toThrow(/repeats/);
  });
});
