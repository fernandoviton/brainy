/**
 * @jest-environment jsdom
 * @jest-environment-options {"url": "http://localhost/browse/todos/"}
 */
// Smoke test: load the TODO board page in mock mode (localhost, no Supabase
// config) and in signed-in mode with a mocked auth. Everything is fake data.
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '../../../frontend/browse/todos');
const LOCAL = ['../../utils.js', '../../views/trip/mock-client.js', 'core.js', 'detail.js', 'fixture.js', 'app.js'];
const flush = async () => { for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0)); };
const B = require('../../../frontend/browse/todos/core');

function loadPage(hash, config) {
  window.CONFIG = config || {};
  const html = fs.readFileSync(path.join(DIR, 'index.html'), 'utf8');
  document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(html)[1].replace(/<script[\s\S]*?<\/script>/g, '');
  window.history.replaceState(null, '', '/browse/todos/' + (hash || ''));
  window.eval(fs.readFileSync(path.join(DIR, '../../config.js'), 'utf8'));
  LOCAL.forEach((f) => window.eval(fs.readFileSync(path.join(DIR, f), 'utf8')));
}

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const card = (name) => $(`.todo-card[data-name="${name}"]`);
const column = (status) => $(`.column[data-status="${status}"]`);
const namesIn = (status) => [...column(status).querySelectorAll('.todo-card')].map((c) => c.dataset.name);
const change = (el, value) => { el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })); };
const rowOf = (client, name) => client.rows.find((r) => r.name === name);

let added = [];
beforeAll(() => {
  [window, document].forEach((target) => {
    const original = target.addEventListener.bind(target);
    target.addEventListener = (type, fn, opts) => { added.push([target, type, fn, opts]); original(type, fn, opts); };
  });
});
beforeEach(() => {
  added.forEach(([target, type, fn, opts]) => target.removeEventListener(type, fn, opts));
  added = [];
  window.sessionStorage.clear();
  Element.prototype.scrollIntoView = () => {};
});

test('index.html loads every local script the page needs, in order', () => {
  const html = fs.readFileSync(path.join(DIR, 'index.html'), 'utf8');
  const srcs = [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]).filter((s) => !/^https?:/.test(s));
  expect(srcs).toEqual(['../../config.local.js', '../../config.js', '../../nav.js', ...LOCAL]);
});

describe('mock mode', () => {
  test('renders four columns of fake TODOs, sorted, with counts', async () => {
    loadPage();
    await flush();
    expect($('#mock-banner').hidden).toBe(false);
    expect($('#app').hidden).toBe(false);
    expect($$('.column h2').map((h) => h.textContent)).toEqual([
      expect.stringMatching(/^Inbox/), expect.stringMatching(/^Active/), expect.stringMatching(/^Later/), expect.stringMatching(/^Scheduled/),
    ]);
    const active = namesIn('active');
    expect(active.length).toBeGreaterThan(1);
    expect(column('active').querySelector('.count').textContent).toBe(String(active.length));
    const rows = window.__board.todos().filter((t) => t.status === 'active');
    expect(active).toEqual(B.sortCards(rows).map((t) => t.name));
  });

  test('a card shows name (opening its details), summary, priority, due and category', async () => {
    loadPage();
    await flush();
    const t = window.__board.todos().find((r) => r.due && r.category && r.summary);
    const c = card(t.name);
    // Plain text, not a link: browsers won't drag-select link text, and the name must be copyable.
    const nameEl = c.querySelector('.card-name');
    expect(nameEl.tagName).not.toBe('A');
    expect(nameEl.textContent).toBe(t.name);
    expect(nameEl.getAttribute('role')).toBe('link');
    expect(nameEl.getAttribute('tabindex')).toBe('0');
    expect(c.textContent).toContain(t.summary);
    expect(c.querySelector('.badge.prio').textContent).toBe(t.priority);
    expect(c.querySelector('.category').textContent).toBe(t.category);
    expect(c.querySelector('.due-input').value).toBe(t.due);
  });

  test('overdue cards are highlighted and the due strip lists overdue, today and next 7 days', async () => {
    loadPage();
    await flush();
    const today = B.localToday();
    const buckets = B.dueBuckets(window.__board.todos(), today);
    expect(buckets.overdue.length).toBeGreaterThan(0);
    expect(buckets.today.length).toBeGreaterThan(0);
    expect(buckets.soon.length).toBeGreaterThan(0);
    buckets.overdue.forEach((t) => expect(card(t.name).classList.contains('overdue')).toBe(true));
    expect($$('#due-strip [data-bucket="overdue"] .due-chip').map((a) => a.dataset.name)).toEqual(buckets.overdue.map((t) => t.name));
    expect($$('#due-strip [data-bucket="today"] .due-chip').map((a) => a.dataset.name)).toEqual(buckets.today.map((t) => t.name));
    expect($$('#due-strip [data-bucket="soon"] .due-chip').map((a) => a.dataset.name)).toEqual(buckets.soon.map((t) => t.name));
  });

  test('the status control moves a card and saves it', async () => {
    loadPage();
    await flush();
    const name = namesIn('inbox')[0];
    change(card(name).querySelector('.status-select'), 'active');
    await flush();
    expect(namesIn('active')).toContain(name);
    expect(namesIn('inbox')).not.toContain(name);
    expect($('#toast').hidden).toBe(false);
    expect($('#toast').className).not.toBe('error');
  });

  test('moving to Scheduled asks for a date; cancelling leaves the card where it was', async () => {
    loadPage();
    await flush();
    const name = namesIn('active')[0];
    change(card(name).querySelector('.status-select'), 'scheduled');
    expect($('#date-dialog').hidden).toBe(false);
    $('#date-cancel').click();
    await flush();
    expect($('#date-dialog').hidden).toBe(true);
    expect(namesIn('active')).toContain(name);
    expect(card(name).querySelector('.status-select').value).toBe('active');
  });

  test('moving to Scheduled with a date sets scheduled_date; moving off clears it', async () => {
    loadPage();
    await flush();
    const name = namesIn('active')[0];
    change(card(name).querySelector('.status-select'), 'scheduled');
    $('#date-input').value = '2031-03-04';
    $('#date-ok').click();
    await flush();
    expect(namesIn('scheduled')).toContain(name);
    expect(window.__board.todos().find((t) => t.name === name).scheduled_date).toBe('2031-03-04');
    expect(card(name).textContent).toContain('2031-03-04');

    change(card(name).querySelector('.status-select'), 'later');
    await flush();
    const t = window.__board.todos().find((r) => r.name === name);
    expect(t.status).toBe('later');
    expect(t.scheduled_date).toBeNull();
  });

  test('OK with no date keeps the dialog open', async () => {
    loadPage();
    await flush();
    const name = namesIn('active')[0];
    change(card(name).querySelector('.status-select'), 'scheduled');
    $('#date-input').value = '';
    $('#date-ok').click();
    await flush();
    expect($('#date-dialog').hidden).toBe(false);
    expect(namesIn('active')).toContain(name);
  });

  test('cards are not draggable, so their text can be selected and copied', async () => {
    loadPage();
    await flush();
    $$('.todo-card').forEach((c) => expect(c.getAttribute('draggable')).toBeNull());
    const name = namesIn('later')[0];
    card(name).dispatchEvent(new Event('dragstart', { bubbles: true }));
    const target = column('active');
    target.dispatchEvent(new Event('dragover', { bubbles: true, cancelable: true }));
    target.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }));
    await flush();
    expect(namesIn('later')).toContain(name);
  });

  test('selecting the name text does not open the details', async () => {
    loadPage();
    await flush();
    const link = card('demo-fix-faucet').querySelector('.card-name');
    window.getSelection().selectAllChildren(link);
    link.click();
    await flush();
    expect(window.location.hash).not.toMatch(/todo=/);
    window.getSelection().removeAllRanges();
  });

  test('Enter on the focused name opens the details', async () => {
    loadPage();
    await flush();
    card('demo-fix-faucet').querySelector('.card-name')
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(window.location.hash).toBe('#todo=demo-fix-faucet');
  });

  test('quick edits of priority and due save immediately', async () => {
    loadPage();
    await flush();
    const name = namesIn('inbox')[0];
    change(card(name).querySelector('.prio-select'), 'P0');
    await flush();
    expect(card(name).querySelector('.badge.prio').textContent).toBe('P0');
    change(card(name).querySelector('.due-input'), '2031-01-02');
    await flush();
    expect(window.__board.todos().find((t) => t.name === name).due).toBe('2031-01-02');
    change(card(name).querySelector('.due-input'), '');
    await flush();
    expect(window.__board.todos().find((t) => t.name === name).due).toBeNull();
  });

  test('filters narrow the cards and are stored in the hash', async () => {
    loadPage();
    await flush();
    change($('#f-priority'), 'P1');
    await flush();
    $$('.todo-card').forEach((c) => expect(c.querySelector('.badge.prio').textContent).toBe('P1'));
    expect(window.location.hash).toBe('#priority=P1');
    const q = $('#f-q');
    q.value = 'zzz-no-match';
    q.dispatchEvent(new Event('input', { bubbles: true }));
    expect($$('.todo-card')).toHaveLength(0);
    expect(window.location.hash).toBe('#priority=P1&q=zzz-no-match');
  });

  test('a filter hash in the URL applies on load, and category options come from the data', async () => {
    loadPage('#category=home');
    await flush();
    expect($('#f-category').value).toBe('home');
    expect($$('#f-category option').map((o) => o.value)).toEqual(['', ...B.categories(window.__board.todos())]);
    expect($$('.todo-card').length).toBeGreaterThan(0);
    $$('.todo-card').forEach((c) => expect(c.querySelector('.category').textContent).toBe('home'));
  });
});

describe('details drawer and archive (mock mode)', () => {
  const drawer = () => $('#detail');
  const go = async (hash) => { window.location.hash = hash; window.dispatchEvent(new HashChangeEvent('hashchange')); await flush(); };

  test('clicking a card name opens its details: notes, text and file attachments', async () => {
    loadPage();
    await flush();
    card('demo-fix-faucet').querySelector('.card-name').click();
    await flush();
    expect(window.location.hash).toBe('#todo=demo-fix-faucet');
    expect(drawer().hidden).toBe(false);
    expect($('#detail-title').textContent).toBe('demo-fix-faucet');
    expect($('#detail-body').textContent).toMatch(/Fix the pretend dripping faucet/);
    expect($('#detail-body .card-notes').textContent).toMatch(/Buy a demo washer/);
    expect($('#detail-body .collateral-box-filename').textContent).toBe('parts.md');
    expect($('#detail-body [data-storage-path], #detail-body a.collateral-file-link')).not.toBeNull();
  });

  test('closing the drawer drops #todo= from the hash but keeps the filters', async () => {
    loadPage('#priority=P1&todo=demo-fix-faucet');
    await flush();
    expect(drawer().hidden).toBe(false);
    $('#detail-close').click();
    await flush();
    expect(drawer().hidden).toBe(true);
    expect(window.location.hash).toBe('#priority=P1');
  });

  test('a #todo= hash change (a cross-reference link) opens that TODO without a reload', async () => {
    loadPage();
    await flush();
    await go('#todo=demo-plan-picnic');
    expect($('#detail-title').textContent).toBe('demo-plan-picnic');
  });

  test('a link to an archived TODO falls back to the archive, using its collateral snapshot', async () => {
    loadPage('#todo=demo-old-taxes');
    await flush();
    expect($('#detail-title').textContent).toBe('demo-old-taxes');
    expect($('#detail-body').textContent).toMatch(/Archived/);
    expect($('#detail-body').textContent).toMatch(/Filed the pretend return/);
    expect($('#detail-body').textContent).toMatch(/\(content not preserved\)/);
  });

  test('an unknown name says so', async () => {
    loadPage('#todo=no-such-todo');
    await flush();
    expect($('#detail-body').textContent).toMatch(/not found/i);
  });

  test('the Archived view lists archive entries instead of the board, and search filters them', async () => {
    loadPage();
    await flush();
    expect($('#archived-toggle').getAttribute('href')).toBe('#archived=1');
    await go('#archived=1');
    expect($('#board').hidden).toBe(true);
    expect($('#due-strip').hidden).toBe(true);
    expect($('#archive').hidden).toBe(false);
    expect($$('#archive .archive-item').map((e) => e.dataset.name)).toEqual(['demo-old-taxes', 'demo-old-move']);
    expect($('#archived-toggle').getAttribute('href')).toBe('#');
    await go('#archived=1&q=move');
    expect($$('#archive .archive-item').map((e) => e.dataset.name)).toEqual(['demo-old-move']);
    $('#archive .archive-item a').click();
    await flush();
    expect(window.location.hash).toBe('#q=move&todo=demo-old-move&archived=1');
    expect($('#detail-title').textContent).toBe('demo-old-move');
    await go('');
    expect($('#board').hidden).toBe(false);
    expect($('#archive').hidden).toBe(true);
  });
});

describe('recurring TODOs', () => {
  test('a recurring card has a "repeats" label from its rule; one-offs have none', async () => {
    loadPage();
    await flush();
    const fixture = require('../../../frontend/browse/todos/fixture');
    const rule = fixture.tables().brainy_recurrences[0];
    const recurring = window.__board.todos().find((t) => t.recurrence_id === rule.id);
    const badge = card(recurring.name).querySelector('.badge.repeats');
    expect(badge.textContent).toBe('↻ ' + B.repeatsLabel(rule));
    expect(badge.getAttribute('title')).toBe(B.repeatsTitle(rule));
    const oneOff = window.__board.todos().find((t) => !t.recurrence_id);
    expect(card(oneOff.name).querySelector('.badge.repeats')).toBeNull();
  });

  test('the details drawer shows the label too', async () => {
    const fixture = require('../../../frontend/browse/todos/fixture');
    const rule = fixture.tables().brainy_recurrences[0];
    loadPage('#todo=' + rule.name);
    await flush();
    await flush();
    expect($('#detail-body .badge.repeats').textContent).toBe('↻ ' + B.repeatsLabel(rule));
  });
});

describe('the Repeats section in the details drawer (mock mode)', () => {
  const fixture = require('../../../frontend/browse/todos/fixture');
  const D = require('../../../frontend/browse/todos/detail');
  const rule = () => fixture.tables(B.localToday()).brainy_recurrences[0];
  const section = () => $('#detail-body .rule');
  const form = () => $('#detail-body .rule-form');
  const field = (n) => form().elements.namedItem(n);
  const open = async (name) => { loadPage('#todo=' + name); await flush(); await flush(); };
  const editRule = () => $('#detail-body .rule-edit').click();
  const save = async () => { form().dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); await flush(); await flush(); };

  test('a recurring TODO shows its rule: schedule, lead time, until, area, knowledge path, notes template, status', async () => {
    const r = rule();
    await open(r.name);
    const text = section().textContent;
    expect(section().querySelector('h3').textContent).toBe('Repeats');
    expect(text).toContain(D.describeSchedule(r));
    const facts = Object.fromEntries($$('#detail-body .rule-facts dt').map((dt) => [dt.textContent, dt.nextElementSibling.textContent]));
    expect(facts['Shows up']).toBe(D.describeLead(r));
    expect(facts.Schedule).toBe(D.describeSchedule(r));
    expect(text).toContain(r.until ? r.until : 'No end date');
    expect(text).toContain(r.area);
    expect(section().querySelector('a.rule-knowledge').getAttribute('href')).toBe('../knowledge/#knowledge=' + encodeURIComponent(r.knowledge_path));
    expect(section().querySelector('.rule-template').textContent).toBe(r.notes_template);
    expect(section().querySelector('.rule-status').textContent).toBe('Active');
    expect(form().hidden).toBe(true);
  });

  test('one-off and archived TODOs have no Repeats section', async () => {
    await open('demo-fix-faucet');
    expect($('#detail-body .card-notes')).not.toBeNull();
    expect(section()).toBeNull();
    await open('demo-old-taxes');
    expect($('#detail-body').textContent).toMatch(/Archived/);
    expect(section()).toBeNull();
  });

  test('Edit rule opens a form filled from the rule, with the anchors explained', async () => {
    const r = rule();
    await open(r.name);
    editRule();
    expect(form().hidden).toBe(false);
    expect(field('every_n').value).toBe(String(r.every_n));
    expect(field('unit').value).toBe(r.unit);
    expect(field('anchor').value).toBe(r.anchor);
    expect(field('first_due').type).toBe('date');
    expect(field('until').type).toBe('date');
    expect(field('notes_template').tagName).toBe('TEXTAREA');
    expect(field('recompute').checked).toBe(false);
    expect(form().textContent).toMatch(/From completion: /);
    expect(form().textContent).toMatch(/Fixed schedule: /);
    expect(form().textContent).toMatch(/from the next completion/);
    field('every_n').value = '9';
    field('recompute').checked = true;
    $('#detail-body .rule-cancel').click();
    expect(form().hidden).toBe(true);
    editRule();
    expect(field('every_n').value).toBe(String(r.every_n));
    expect(field('summary').value).toBe(r.summary);
    expect(field('recompute').checked).toBe(false);
  });

  test('saving a schedule change with recompute updates the rule, the label and the drawer', async () => {
    const r = rule();
    await open(r.name);
    editRule();
    field('every_n').value = '3';
    field('unit').value = 'week';
    field('recompute').checked = true;
    await save();
    expect($('#toast').className).not.toBe('error');
    expect($('#toast').textContent).toBe(r.name + ': ' + D.ruleSavedText({ every_n: 3, unit: 'week' }, true));
    expect(section().textContent).toContain('Every 3 weeks, fixed schedule from ' + r.first_due);
    expect(card(r.name).querySelector('.badge.repeats').textContent).toBe('↻ every 3 weeks');
    expect(form().hidden).toBe(true);
  });

  test('a template change is copied onto the open TODO', async () => {
    const r = rule();
    await open(r.name);
    editRule();
    field('summary').value = 'A new demo summary';
    field('priority').value = 'P0';
    await save();
    expect(card(r.name).textContent).toContain('A new demo summary');
    expect(card(r.name).querySelector('.badge.prio').textContent).toBe('P0');
    expect($('#detail-body .summary').textContent).toBe('A new demo summary');
  });

  test('an invalid value is shown in the form and nothing is saved', async () => {
    const r = rule();
    await open(r.name);
    editRule();
    field('every_n').value = '0';
    await save();
    expect($('#detail-body .rule-error').hidden).toBe(false);
    expect($('#detail-body .rule-error').textContent).toMatch(/whole number, 1 or more/);
    expect(form().hidden).toBe(false);
    expect(section().textContent).toContain(D.describeSchedule(r));
  });

  test('Stop repeating asks first; confirming makes the TODO a one-off', async () => {
    const r = rule();
    await open(r.name);
    $('#detail-body .rule-stop').click();
    const confirmBox = $('#detail-body .rule-confirm');
    expect(confirmBox.hidden).toBe(false);
    expect(confirmBox.textContent).toMatch(/for good/);
    expect(confirmBox.textContent).toMatch(/one-off/);
    $('#detail-body .rule-stop-cancel').click();
    expect(confirmBox.hidden).toBe(true);
    expect(card(r.name).querySelector('.badge.repeats')).not.toBeNull();

    $('#detail-body .rule-stop').click();
    $('#detail-body .rule-stop-confirm').click();
    await flush();
    await flush();
    expect($('#toast').className).not.toBe('error');
    expect($('#toast').textContent).toMatch(/stopped repeating/);
    expect(section()).toBeNull();
    expect(card(r.name)).not.toBeNull();
    expect(card(r.name).querySelector('.badge.repeats')).toBeNull();
  });
});

describe('signed-in mode (Supabase config present)', () => {
  const CONFIG = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'k' };
  let auth;
  let client;

  beforeEach(() => {
    const { createMockClient } = require('../../../frontend/views/trip/mock-client');
    const fixture = require('../../../frontend/browse/todos/fixture');
    client = createMockClient(fixture.rows(B.localToday()), {
      table: 'brainy_todos',
      check: (r) => (r.status === 'scheduled' && !r.scheduled_date ? 'violates brainy_scheduled_needs_date' : null),
    });
    auth = { onAuthStateChange: jest.fn(), signInWithOAuth: jest.fn(), signOut: jest.fn() };
    client.auth = auth;
    window.supabase = { createClient: jest.fn(() => client) };
  });

  const session = (s) => auth.onAuthStateChange.mock.calls[0][0](s ? 'SIGNED_IN' : 'SIGNED_OUT', s);

  test('signed out: shows sign-in and stashes the filters before the OAuth redirect', () => {
    loadPage('#priority=P1', CONFIG);
    expect(window.supabase.createClient).toHaveBeenCalledWith(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_PUBLISHABLE_KEY);
    session(null);
    expect($('#auth-section').hidden).toBe(false);
    expect($('#app').hidden).toBe(true);
    expect($('#mock-banner').hidden).toBe(true);
    $('#login-btn').click();
    expect(auth.signInWithOAuth).toHaveBeenCalledWith({ provider: 'google', options: { redirectTo: 'http://localhost/browse/todos/' } });
    expect(window.sessionStorage.getItem('board.hash')).toBe('#priority=P1');
  });

  test('signed in: loads brainy_todos with the TODOs page columns and a row cap, restoring stashed filters', async () => {
    window.sessionStorage.setItem('board.hash', '#priority=P1');
    loadPage('#access_token=abc&token_type=bearer', CONFIG);
    session({ user: { id: 'u' } });
    await flush();
    expect(window.location.hash).toBe('#priority=P1');
    expect(window.sessionStorage.getItem('board.hash')).toBeNull();
    expect(client.calls[0].op).toBe('select');
    expect(client.calls[0].columns).toBe('id, name, status, priority, summary, category, due, scheduled_date, created_at, recurrence_id');
    expect($$('.todo-card').length).toBeGreaterThan(0);
  });

  test('a write updates only that row by id', async () => {
    loadPage('', CONFIG);
    session({ user: { id: 'u' } });
    await flush();
    const name = namesIn('inbox')[0];
    const id = rowOf(client, name).id;
    change(card(name).querySelector('.status-select'), 'active');
    await flush();
    const upd = client.calls.find((c) => c.op === 'update');
    expect(upd.values).toEqual({ status: 'active', scheduled_date: null });
    expect(upd.filters).toEqual([['eq', 'id', id]]);
    expect(rowOf(client, name).status).toBe('active');
  });

  test('a database refusal shows its hint in the error toast', async () => {
    loadPage('', CONFIG);
    session({ user: { id: 'u' } });
    await flush();
    const name = namesIn('inbox')[0];
    client.failNext = { message: 'TODO "x" repeats (rule "x"), so it cannot be deleted', hint: 'Finish it with "todo complete x".' };
    change(card(name).querySelector('.prio-select'), 'P0');
    await flush();
    expect($('#toast').className).toBe('error');
    expect($('#toast').textContent).toBe('Not saved: TODO "x" repeats (rule "x"), so it cannot be deleted. Finish it with "todo complete x".');
  });

  test('the board still loads when the rules cannot be read', async () => {
    // This client serves brainy_todos only, so reading brainy_recurrences fails.
    loadPage('', CONFIG);
    session({ user: { id: 'u' } });
    await flush();
    expect($$('.todo-card').length).toBeGreaterThan(0);
    expect($('#message').textContent).toBe('');
  });

  test('a failed save shows an error toast and re-fetches so the board matches the DB', async () => {
    loadPage('', CONFIG);
    session({ user: { id: 'u' } });
    await flush();
    const name = namesIn('inbox')[0];
    const selects = client.calls.filter((c) => c.op === 'select').length;
    client.failNext = { message: 'boom' };
    change(card(name).querySelector('.prio-select'), 'P0');
    await flush();
    expect($('#toast').className).toBe('error');
    expect($('#toast').textContent).toMatch(/boom/);
    expect(client.calls.filter((c) => c.op === 'select').length).toBe(selects + 1);
    expect(card(name).querySelector('.badge.prio').textContent).toBe(rowOf(client, name).priority);
  });

  test('an update that matches no row (archived meanwhile) is reported as a failure', async () => {
    loadPage('', CONFIG);
    session({ user: { id: 'u' } });
    await flush();
    const name = namesIn('inbox')[0];
    client.rows = client.rows.filter((r) => r.name !== name);
    change(card(name).querySelector('.status-select'), 'later');
    await flush();
    expect($('#toast').className).toBe('error');
    expect(card(name)).toBeNull();
  });

  test('reload button re-fetches', async () => {
    loadPage('', CONFIG);
    session({ user: { id: 'u' } });
    await flush();
    const before = client.calls.length;
    $('#reload-btn').click();
    await flush();
    expect(client.calls.length).toBe(before + 1);
  });

  test('file attachments get signed URLs from the brainy_files bucket', async () => {
    const fixture = require('../../../frontend/browse/todos/fixture');
    const { createMockClient } = require('../../../frontend/views/trip/mock-client');
    client = createMockClient(fixture.rows(B.localToday()), { table: 'brainy_todos', tables: fixture.tables() });
    client.auth = auth;
    const createSignedUrl = jest.fn(() => Promise.resolve({ data: { signedUrl: 'https://signed.example/photo.jpg' } }));
    client.storage = { from: jest.fn(() => ({ createSignedUrl })) };
    loadPage('#todo=demo-fix-faucet', CONFIG);
    session({ user: { id: 'u' } });
    await flush();
    await flush();
    expect(client.storage.from).toHaveBeenCalledWith('brainy_files');
    expect(createSignedUrl).toHaveBeenCalledWith('todos/demo-4/photo.jpg', 3600);
    expect($('#detail-body a.collateral-file-link').getAttribute('href')).toBe('https://signed.example/photo.jpg');
  });

  describe('the Repeats section', () => {
    const fixture = require('../../../frontend/browse/todos/fixture');
    const D = require('../../../frontend/browse/todos/detail');
    const form = () => $('#detail-body .rule-form');
    const field = (n) => form().elements.namedItem(n);
    const submit = async () => { form().dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); await flush(); await flush(); };
    let r;

    beforeEach(() => {
      const { createMockClient } = require('../../../frontend/views/trip/mock-client');
      client = createMockClient(fixture.rows(B.localToday()), fixture.mockOptions(B.localToday()));
      client.auth = auth;
      r = fixture.tables(B.localToday()).brainy_recurrences[0];
    });

    const openSignedIn = async () => {
      loadPage('#todo=' + r.name, CONFIG);
      session({ user: { id: 'u' } });
      await flush();
      await flush();
      $('#detail-body .rule-edit').click();
    };

    test('reads the rule by id with every column the section shows', async () => {
      await openSignedIn();
      const read = client.calls.find((c) => c.table === 'brainy_recurrences' && c.columns === D.RULE_DETAIL_COLUMNS);
      expect(read.filters).toEqual([['eq', 'id', r.id]]);
    });

    test('save sends only the changed fields and the recompute flag', async () => {
      await openSignedIn();
      field('lead_days').value = '3';
      field('area').value = '';
      await submit();
      expect(client.calls.filter((c) => c.op === 'rpc')).toEqual([{
        table: null, op: 'rpc', fn: 'brainy_update_recurrence',
        args: { p_name: r.name, p_changes: { lead_days: 3, area: null }, p_recompute_open: false },
      }]);
      $('#detail-body .rule-edit').click();
      field('until').value = '2099-01-01';
      field('recompute').checked = true;
      await submit();
      expect(client.calls.filter((c) => c.op === 'rpc')[1].args)
        .toEqual({ p_name: r.name, p_changes: { until: '2099-01-01' }, p_recompute_open: true });
    });

    test('after a save the board and the drawer are re-fetched', async () => {
      await openSignedIn();
      const before = client.calls.filter((c) => c.table === 'brainy_todos' && c.op === 'select').length;
      field('category').value = 'demo-other';
      await submit();
      const after = client.calls.filter((c) => c.table === 'brainy_todos' && c.op === 'select').length;
      expect(after).toBeGreaterThan(before);
      expect(client.calls.filter((c) => c.table === 'brainy_recurrences' && c.columns === D.RULE_DETAIL_COLUMNS)).toHaveLength(2);
      expect(card(r.name).querySelector('.category').textContent).toBe('demo-other');
    });

    test('an unchanged form saves nothing', async () => {
      await openSignedIn();
      await submit();
      expect(client.calls.filter((c) => c.op === 'rpc')).toHaveLength(0);
      expect($('#toast').textContent).toMatch(/Nothing changed/);
    });

    test('a database error shows its hint in the toast and keeps the form open', async () => {
      await openSignedIn();
      field('every_n').value = '2';
      client.failNext = { message: 'new row violates check constraint "x".', hint: 'Check the field name.' };
      await submit();
      expect($('#toast').className).toBe('error');
      expect($('#toast').textContent).toBe('Rule not saved: new row violates check constraint "x". Check the field name.');
      expect(form().hidden).toBe(false);
      expect(field('every_n').value).toBe('2');
    });

    test('stop asks for confirmation, then updates only that rule\'s status', async () => {
      await openSignedIn();
      $('#detail-body .rule-stop').click();
      expect(client.calls.filter((c) => c.op === 'update')).toHaveLength(0);
      $('#detail-body .rule-stop-confirm').click();
      await flush();
      await flush();
      const upd = client.calls.filter((c) => c.op === 'update');
      expect(upd).toHaveLength(1);
      expect(upd[0].table).toBe('brainy_recurrences');
      expect(upd[0].values).toEqual({ status: 'stopped' });
      expect(upd[0].filters).toEqual([['eq', 'id', r.id]]);
      expect($('#detail-body .rule')).toBeNull();
    });

    test('a refused stop shows the error and keeps the rule', async () => {
      await openSignedIn();
      $('#detail-body .rule-stop').click();
      client.failNext = { message: 'permission denied for table brainy_recurrences' };
      $('#detail-body .rule-stop-confirm').click();
      await flush();
      expect($('#toast').className).toBe('error');
      expect($('#toast').textContent).toMatch(/Not stopped: permission denied/);
      expect($('#detail-body .rule')).not.toBeNull();
    });

    test('if the rule cannot be read, the drawer still shows the TODO and says so', async () => {
      const { createMockClient } = require('../../../frontend/views/trip/mock-client');
      const tables = fixture.tables(B.localToday());
      delete tables.brainy_recurrences;
      client = createMockClient(fixture.rows(B.localToday()), { table: 'brainy_todos', tables });
      client.auth = auth;
      loadPage('#todo=' + r.name, CONFIG);
      session({ user: { id: 'u' } });
      await flush();
      await flush();
      expect($('#detail-title').textContent).toBe(r.name);
      expect($('#detail-body .rule').textContent).toMatch(/Could not load its rule/);
      expect($('#detail-body .rule-edit')).toBeNull();
    });
  });

  test('sign out ends only this browser session', () => {
    loadPage('', CONFIG);
    $('#logout-btn').click();
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });
});

test('fixture is fake and covers every status', () => {
  const fixture = require('../../../frontend/browse/todos/fixture');
  const rows = fixture.rows('2030-01-10');
  expect(new Set(rows.map((r) => r.status))).toEqual(new Set(B.STATUSES));
  rows.forEach((r) => expect(r.status === 'scheduled').toBe(!!r.scheduled_date));
});
