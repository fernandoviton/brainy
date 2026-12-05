/**
 * @jest-environment jsdom
 * @jest-environment-options {"url": "http://localhost/browse/history/"}
 */
// The History page (browse/history/) in mock mode (localhost, no Supabase
// config) and signed in with a mocked auth. Everything is fake data.
const fs = require('fs');
const path = require('path');
const { createMockClient } = require('../../../frontend/views/trip/mock-client');
const { schemaColumns } = require('../../helpers/schema-columns');

const DIR = path.join(__dirname, '../../../frontend/browse/history');
const LOCAL = ['../../utils.js', '../../views/trip/mock-client.js', 'core.js', 'fixture.js', 'app.js'];
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)); };
const H = require('../../../frontend/browse/history/core');
const fixture = require('../../../frontend/browse/history/fixture');

function loadPage(hash, config) {
  window.CONFIG = config || {};
  const html = fs.readFileSync(path.join(DIR, 'index.html'), 'utf8');
  document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(html)[1].replace(/<script[\s\S]*?<\/script>/g, '');
  window.history.replaceState(null, '', '/browse/history/' + (hash || ''));
  window.eval(fs.readFileSync(path.join(DIR, '../../config.js'), 'utf8'));
  LOCAL.forEach((f) => window.eval(fs.readFileSync(path.join(DIR, f), 'utf8')));
}

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const listIds = () => $$('#events .event-row').map((r) => r.getAttribute('data-id'));
const rowFor = (id) => $$('.event-row').find((r) => r.getAttribute('data-id') === id);
const setInput = (el, value, type) => { el.value = value; el.dispatchEvent(new Event(type || 'input', { bubbles: true })); };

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
  Element.prototype.scrollIntoView = function () { window.__scrolled = this; };
  window.__scrolled = null;
});

test('index.html loads every local script the page needs, in order', () => {
  const html = fs.readFileSync(path.join(DIR, 'index.html'), 'utf8');
  const srcs = [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]).filter((s) => !/^https?:/.test(s));
  expect(srcs).toEqual(['../../config.local.js', '../../config.js', '../../nav.js', ...LOCAL]);
});

test('the fixture is invented: every event and linked row uses demo or example names', () => {
  const rows = fixture.rows();
  expect(rows.length).toBeGreaterThanOrEqual(8);
  expect(new Set(rows.map((r) => r.kind)).size).toBeGreaterThanOrEqual(5);
  rows.forEach((r) => expect([r.vendor, r.asset].filter(Boolean).join(' ') || 'demo').toMatch(/demo|example|sample/i));
  const t = fixture.tables();
  expect(t.brainy_event_kinds.map((k) => k.kind).sort()).toEqual(
    ['account_change', 'appointment', 'booking', 'communication', 'job', 'maintenance', 'purchase', 'research']);
  [...t.brainy_archive_entries, ...t.brainy_todos].forEach((r) => {
    expect(rows.map((e) => e.id)).toContain(r.event_id || r.todo_snapshot.event_id);
    expect(r.todo_name || r.name).toMatch(/^demo-/);
  });
});

describe('mock mode', () => {
  test('shows the banner and every event, newest first', async () => {
    loadPage();
    await flush();
    expect($('#mock-banner').hidden).toBe(false);
    expect($('#app').hidden).toBe(false);
    expect($('#logout-btn').hidden).toBe(true);
    const events = window.__history.events();
    expect(events.length).toBe(fixture.rows().length);
    expect(listIds()).toEqual(H.sortEvents(events).map((e) => e.id));
  });

  test('the kind filter offers the kinds from brainy_event_kinds, with their descriptions', async () => {
    loadPage();
    await flush();
    const opts = $$('#f-kind option');
    expect(opts[0].value).toBe('');
    expect(opts.slice(1).map((o) => o.value)).toEqual(fixture.tables().brainy_event_kinds.map((k) => k.kind).sort());
    expect(opts.find((o) => o.value === 'job').title).toBe('A vendor or contractor did work');
  });

  test('a row shows date, kind badge (described), title, vendor and asset links, amount and payment', async () => {
    loadPage();
    await flush();
    const e = window.__history.events().find((r) => r.vendor && r.asset && Number(r.amount) > 0 && !r.paid_on);
    const row = rowFor(e.id);
    expect(row.querySelector('.event-date').textContent).toBe(e.occurred_on);
    expect(row.querySelector('.badge.kind').textContent).toBe(e.kind);
    expect(row.querySelector('.badge.kind').title).toBe('A vendor or contractor did work');
    expect(row.querySelector('.event-title').textContent).toBe(e.title);
    expect(row.querySelector('a.vendor-link').textContent).toBe(e.vendor);
    expect(row.querySelector('a.vendor-link').getAttribute('href')).toBe(H.hashFor({ vendor: e.vendor }));
    expect(row.querySelector('a.asset-link').getAttribute('href')).toBe(H.hashFor({ asset: e.asset }));
    expect(row.querySelector('.amount').textContent).toBe(H.formatAmount(e.amount));
    expect(row.querySelector('.badge.pay').textContent).toBe('Unpaid');
    expect(row.querySelector('.badge.pay').classList.contains('unpaid')).toBe(true);
  });

  test('a paid event shows its payment; a credit shows a negative amount and no payment badge', async () => {
    loadPage();
    await flush();
    const paid = window.__history.events().find((r) => r.paid_on);
    expect(rowFor(paid.id).querySelector('.badge.pay').textContent).toBe(H.paymentState(paid).text);
    const credit = window.__history.events().find((r) => Number(r.amount) < 0);
    expect(rowFor(credit.id).querySelector('.amount').textContent).toMatch(/^−\$/);
    expect(rowFor(credit.id).querySelector('.badge.pay')).toBeNull();
  });

  test('a vendor with quotes and angle brackets renders as text', async () => {
    loadPage();
    await flush();
    const e = window.__history.events().find((r) => /[<"]/.test(r.vendor || ''));
    expect(e).toBeDefined();
    expect(rowFor(e.id).querySelector('.vendor-link').textContent).toBe(e.vendor);
  });
});

describe('filters', () => {
  test('choosing a kind narrows the rows and writes #kind=', async () => {
    loadPage();
    await flush();
    setInput($('#f-kind'), 'job', 'change');
    const jobs = window.__history.events().filter((e) => e.kind === 'job');
    expect(listIds()).toEqual(H.sortEvents(jobs).map((e) => e.id));
    expect(window.location.hash).toBe('#kind=job');
  });

  test('typing in the search box filters on title and notes', async () => {
    loadPage();
    await flush();
    const e = window.__history.events().find((r) => r.notes);
    const word = e.notes.split(/\s+/)[0];
    setInput($('#f-q'), word);
    expect(listIds()).toContain(e.id);
    expect(listIds()).toEqual(H.sortEvents(H.filterEvents(window.__history.events(), { q: word })).map((r) => r.id));
    expect(window.location.hash).toBe(H.hashFor({ q: word }));
  });

  test('filters in the hash on load are applied and shown in the inputs', async () => {
    const since = fixture.rows()[0].occurred_on;
    loadPage('#vendor=demo%20plumbing&since=' + since);
    await flush();
    const want = H.sortEvents(H.filterEvents(window.__history.events(), { vendor: 'demo plumbing', since }));
    expect(want.length).toBeGreaterThan(0);
    expect(listIds()).toEqual(want.map((e) => e.id));
    expect($('#f-vendor').value).toBe('demo plumbing');
    expect($('#f-since').value).toBe(since);
  });

  test('an unknown kind in the hash is ignored', async () => {
    loadPage('#kind=nonsense');
    await flush();
    expect(listIds()).toHaveLength(fixture.rows().length);
    expect($('#f-kind').value).toBe('');
    expect(window.location.hash).toBe('');
  });

  test('a hash change with invalid or unknown values is rewritten to what was applied', async () => {
    loadPage();
    await flush();
    const changed = new Promise((r) => window.addEventListener('hashchange', r, { once: true }));
    window.location.hash = '#since=2030-02-30&q=demo';
    await changed;
    await flush();
    expect(window.location.hash).toBe('#q=demo');
    expect($('#f-since').value).toBe('');
  });

  test('a date picked in the since filter applies once (change only, not input too)', async () => {
    loadPage();
    await flush();
    const since = fixture.rows()[0].occurred_on;
    const spy = jest.spyOn(window.history, 'replaceState');
    try {
      $('#f-since').value = since;
      $('#f-since').dispatchEvent(new Event('input', { bubbles: true }));
      $('#f-since').dispatchEvent(new Event('change', { bubbles: true }));
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
    expect(window.location.hash).toBe('#since=' + since);
    expect(listIds()).toEqual(H.sortEvents(H.filterEvents(window.__history.events(), { since })).map((e) => e.id));
  });

  test('clicking a vendor link filters to that vendor', async () => {
    loadPage();
    await flush();
    const e = window.__history.events().find((r) => r.vendor === 'Demo Plumbing Co');
    const changed = new Promise((r) => window.addEventListener('hashchange', r, { once: true }));
    window.location.hash = rowFor(e.id).querySelector('a.vendor-link').getAttribute('href');
    await changed;
    await flush();
    expect($('#f-vendor').value).toBe('Demo Plumbing Co');
    expect(listIds()).toEqual(H.sortEvents(window.__history.events().filter((r) => r.vendor === 'Demo Plumbing Co')).map((r) => r.id));
  });

  test('filters that match nothing say so', async () => {
    loadPage('#q=zzz-no-such-thing');
    await flush();
    expect(listIds()).toEqual([]);
    expect($('#message').textContent).toBe('No events match these filters.');
  });
});

describe('expanding an event and deep links', () => {
  const ID = 'demo-ev-1'; // a job with a knowledge path, details, a completed TODO and a follow-up

  test('#event=<id> expands that row, scrolls to it and loads its linked TODOs by event_id', async () => {
    loadPage('#event=' + ID);
    await flush();
    const row = rowFor(ID);
    expect(row.classList.contains('expanded')).toBe(true);
    expect(window.__scrolled).toBe(row);
    const linkCalls = (table) => window.__history.client().calls.filter((c) => c.table === table);
    expect(linkCalls('brainy_archive_entries').map((c) => c.filters)).toEqual([
      [['eq', 'event_id', ID]],
      [['eq', 'todo_snapshot->>event_id', ID]], // follow-ups completed since (getEvent's completed_follow_ups)
    ]);
    expect(linkCalls('brainy_todos').map((c) => c.filters)).toEqual([[['eq', 'event_id', ID]]]);

    const detail = row.querySelector('.event-detail');
    const completed = detail.querySelector('.completed-todo a');
    expect(completed.getAttribute('href')).toBe('../todos/#todo=demo-fix-sump-pump');
    expect(detail.querySelector('.completed-todo').textContent).toMatch(/^Completed TODO demo-fix-sump-pump on \d{4}-\d{2}-\d{2}$/);
    const followUps = [...detail.querySelectorAll('.follow-ups a')];
    expect(followUps.map((a) => a.getAttribute('href'))).toEqual(['../todos/#todo=demo-pay-plumber', '../todos/#todo=demo-mail-receipt']);
    expect(detail.querySelector('.follow-ups').textContent).toMatch(/demo-pay-plumber \(active, due \d{4}-\d{2}-\d{2}\), demo-mail-receipt \(done \d{4}-\d{2}-\d{2}\)$/);
    expect(detail.querySelectorAll('.completed-todo')).toHaveLength(1);
    expect(detail.querySelector('a.knowledge-link').getAttribute('href')).toBe('../knowledge/#knowledge=home/example-sump-pump.md');
    expect(JSON.parse(detail.querySelector('pre.details').textContent)).toEqual(fixture.rows().find((e) => e.id === ID).details);
  });

  test('clicking a row expands it, writes #event=, and collapsing clears it; links load once', async () => {
    loadPage('#kind=job');
    await flush();
    rowFor(ID).querySelector('.event-summary').click();
    await flush();
    expect(rowFor(ID).classList.contains('expanded')).toBe(true);
    expect(window.location.hash).toBe('#kind=job&event=' + ID);
    rowFor(ID).querySelector('.event-summary').click();
    expect(rowFor(ID).classList.contains('expanded')).toBe(false);
    expect(window.location.hash).toBe('#kind=job');
    rowFor(ID).querySelector('.event-summary').click();
    await flush();
    expect(window.__history.client().calls.filter((c) => c.table === 'brainy_archive_entries')).toHaveLength(2); // by event_id and by snapshot, once each
  });

  test('the detail shows notes as text, the source, and a recurring label', async () => {
    loadPage();
    await flush();
    const e = window.__history.events().find((r) => r.recurrence_id);
    rowFor(e.id).querySelector('.event-summary').click();
    await flush();
    const detail = rowFor(e.id).querySelector('.event-detail');
    expect(detail.textContent).toContain('From a recurring TODO');
    expect(detail.textContent).toContain(e.source);
    // A todo source's ref is an archive row id: noise, so hidden.
    expect(e.source).toBe('todo');
    expect(detail.textContent).not.toContain(e.source_ref);
    // Other sources keep it (a Gmail message id, a capture id).
    const email = window.__history.events().find((r) => r.source === 'email');
    rowFor(email.id).querySelector('.event-summary').click();
    await flush();
    expect(rowFor(email.id).querySelector('.event-detail').textContent).toContain('email · ' + email.source_ref);
    const withNotes = window.__history.events().find((r) => r.notes);
    rowFor(withNotes.id).querySelector('.event-summary').click();
    await flush();
    expect(rowFor(withNotes.id).querySelector('.notes').textContent).toBe(withNotes.notes);
  });

  test('an event hidden by the filters is pinned above the list when linked', async () => {
    loadPage('#kind=maintenance&event=' + ID);
    await flush();
    expect(listIds()).not.toContain(ID);
    const pinned = $('#pinned');
    expect(pinned.hidden).toBe(false);
    expect(pinned.textContent).toContain('Shown from link; filters hide it');
    const row = [...pinned.querySelectorAll('.event-row')].find((r) => r.getAttribute('data-id') === ID);
    expect(row.classList.contains('expanded')).toBe(true);
  });

  test('an unknown or hostile event id neither throws nor matches', async () => {
    const errors = [];
    const onError = (e) => errors.push(e.error);
    window.addEventListener('error', onError);
    loadPage('#event=' + encodeURIComponent('x"] , *'));
    await flush();
    window.removeEventListener('error', onError);
    expect(errors).toEqual([]);
    expect($$('.event-row.expanded')).toHaveLength(0);
    expect($('#pinned').textContent).toBe('Event not found.');
    expect(listIds()).toHaveLength(fixture.rows().length);
  });

  test('a file attached to an event becomes a placeholder (no storage in mock mode)', async () => {
    loadPage();
    await flush();
    const e = window.__history.events().find((r) => r.storage_path);
    rowFor(e.id).querySelector('.event-summary').click();
    await flush();
    const ph = rowFor(e.id).querySelector('[data-storage-path]');
    expect(ph.getAttribute('data-storage-path')).toBe(e.storage_path);
    expect(ph.textContent).toBe(e.storage_path.split('/').pop());
  });
});

describe('signed-in mode (Supabase config present)', () => {
  const CONFIG = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'k' };
  let auth;
  let client;

  function useClient(rows, tables) {
    client = createMockClient(rows, { table: 'brainy_events', tables: tables || fixture.tables() });
    auth = { onAuthStateChange: jest.fn(), signInWithOAuth: jest.fn(), signOut: jest.fn() };
    client.auth = auth;
    window.supabase = { createClient: jest.fn(() => client) };
  }
  beforeEach(() => useClient(fixture.rows()));

  const session = (s) => auth.onAuthStateChange.mock.calls[0][0](s ? 'SIGNED_IN' : 'SIGNED_OUT', s);

  test('signed out: shows sign-in and stashes the filters before the OAuth redirect', () => {
    loadPage('#kind=job', CONFIG);
    session(null);
    expect($('#auth-section').hidden).toBe(false);
    expect($('#app').hidden).toBe(true);
    expect($('#mock-banner').hidden).toBe(true);
    $('#login-btn').click();
    expect(auth.signInWithOAuth).toHaveBeenCalledWith({ provider: 'google', options: { redirectTo: 'http://localhost/browse/history/' } });
    expect(window.sessionStorage.getItem('history.hash')).toBe('#kind=job');
  });

  test('a hash change before the first load is applied once it loads, kind included', async () => {
    loadPage('', CONFIG);
    const changed = new Promise((r) => window.addEventListener('hashchange', r, { once: true }));
    window.location.hash = '#kind=job';
    await changed;
    await flush();
    expect(listIds()).toEqual([]);
    session({ user: { id: 'u' } });
    await flush();
    expect(window.location.hash).toBe('#kind=job');
    expect($('#f-kind').value).toBe('job');
    expect(listIds()).toEqual(H.sortEvents(fixture.rows().filter((e) => e.kind === 'job')).map((e) => e.id));
  });

  test('signing out ends only this browser\'s session', () => {
    loadPage('', CONFIG);
    $('#logout-btn').click();
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });

  test('signed in: queries brainy_events with EVENT_COLUMNS, newest first, capped; restores stashed filters', async () => {
    window.sessionStorage.setItem('history.hash', '#kind=job');
    loadPage('#access_token=abc&token_type=bearer', CONFIG);
    session({ user: { id: 'u' } });
    await flush();
    expect(window.location.hash).toBe('#kind=job');
    const q = client.calls.find((c) => c.table === 'brainy_events');
    expect(q.columns).toBe(H.EVENT_COLUMNS);
    expect(listIds().length).toBeGreaterThan(0);
  });

  test('every query selects only columns that exist in sql/setup.sql', async () => {
    loadPage('#event=demo-ev-1', CONFIG);
    session({ user: { id: 'u' } });
    await flush();
    const tables = client.calls.map((c) => c.table).sort();
    expect(tables).toEqual(['brainy_archive_entries', 'brainy_archive_entries', 'brainy_event_kinds', 'brainy_events', 'brainy_todos']);
    // Selected columns, and the columns filtered on (a JSON path by its column).
    const used = (c) => c.columns.split(',').map((s) => s.trim()).concat(c.filters.map((f) => f[1].split('->')[0]));
    const bad = client.calls.flatMap((c) => used(c)
      .filter((col) => !schemaColumns(c.table).includes(col)).map((col) => c.table + '.' + col));
    expect(bad).toEqual([]);
  });

  test('an event with markup in its fields renders as text, injecting nothing', async () => {
    const hostile = '<img src=x onerror="window.__pwned=1">"';
    useClient([{ id: 'e1', kind: 'job', occurred_on: '2030-01-02', title: hostile, notes: hostile, vendor: hostile, asset: hostile,
      knowledge_path: 'a/" onmouseover="x.md', amount: 5, reference: hostile, created_at: '2030-01-02T00:00:00Z' }]);
    loadPage('#event=e1', CONFIG);
    session({ user: { id: 'u' } });
    await flush();
    expect($$('#app img')).toHaveLength(0);
    expect($$('[onerror], [onmouseover]')).toHaveLength(0);
    expect(window.__pwned).toBeUndefined();
    expect(rowFor('e1').querySelector('.event-title').textContent).toBe(hostile);
    expect(rowFor('e1').querySelector('.vendor-link').textContent).toBe(hostile);
  });

  test('a file attached to an event gets a signed URL from brainy_files', async () => {
    const createSignedUrl = jest.fn(() => Promise.resolve({ data: { signedUrl: 'https://signed.example/receipt.pdf' } }));
    client.storage = { from: jest.fn(() => ({ createSignedUrl })) };
    const e = fixture.rows().find((r) => r.storage_path);
    loadPage('#event=' + e.id, CONFIG);
    session({ user: { id: 'u' } });
    await flush();
    expect(client.storage.from).toHaveBeenCalledWith('brainy_files');
    expect(createSignedUrl).toHaveBeenCalledWith(e.storage_path, 3600);
    expect(rowFor(e.id).querySelector('a.collateral-file-link').getAttribute('href')).toBe('https://signed.example/receipt.pdf');
  });

  test('at EVENT_LIMIT rows the limit warning shows', async () => {
    const many = Array.from({ length: 5000 }, (_, i) => ({ id: 'e' + i, kind: 'maintenance', occurred_on: '2030-01-01', title: 'Demo ' + i, created_at: '2030-01-01T00:00:00Z' }));
    useClient(many.concat([{ id: 'extra', kind: 'maintenance', occurred_on: '2029-01-01', title: 'Older demo', created_at: '2029-01-01T00:00:00Z' }]));
    loadPage('', CONFIG);
    session({ user: { id: 'u' } });
    await flush();
    expect($('#limit-warning').hidden).toBe(false);
    expect($('#limit-warning').textContent).toMatch(/Incomplete list/);
    expect(client.calls.find((c) => c.table === 'brainy_events')).toBeDefined();
    expect(listIds()).toHaveLength(5000);
  });

  test('below the limit there is no warning', async () => {
    loadPage('', CONFIG);
    session({ user: { id: 'u' } });
    await flush();
    expect($('#limit-warning').hidden).toBe(true);
  });

  test('no events at all shows how to record one', async () => {
    useClient([]);
    loadPage('', CONFIG);
    session({ user: { id: 'u' } });
    await flush();
    expect($('#message').textContent).toBe('No events recorded yet. Record one with node backend/cli.js event record.');
  });

  test('a failed load shows the error', async () => {
    const from = client.from;
    const failed = Promise.resolve({ data: null, error: { message: 'relation "brainy_events" does not exist' } });
    client.from = (t) => (t === 'brainy_events' ? { select: () => ({ order: () => ({ limit: () => failed }) }) } : from(t));
    loadPage('', CONFIG);
    session({ user: { id: 'u' } });
    await flush();
    expect($('#message').textContent).toMatch(/Could not load events: .*does not exist/);
    expect(listIds()).toEqual([]);
  });

  test('the page still loads when the kinds cannot be read (kinds come from the events instead)', async () => {
    useClient(fixture.rows(), {}); // serves brainy_events only
    loadPage('#event=demo-ev-1', CONFIG);
    session({ user: { id: 'u' } });
    await flush();
    expect(listIds().length).toBe(fixture.rows().length);
    expect($$('#f-kind option').map((o) => o.value)).toContain('job');
    expect(rowFor('demo-ev-1').querySelector('.event-detail').textContent).toContain('Links could not be loaded');
  });

  test('reload re-fetches', async () => {
    loadPage('', CONFIG);
    session({ user: { id: 'u' } });
    await flush();
    const before = client.calls.filter((c) => c.table === 'brainy_events').length;
    $('#reload-btn').click();
    await flush();
    expect(client.calls.filter((c) => c.table === 'brainy_events').length).toBe(before + 1);
  });
});
