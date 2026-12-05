const fs = require('fs');
const path = require('path');
const vm = require('vm');

const flushPromises = () => new Promise(process.nextTick);

const utilsCode = fs.readFileSync(
  path.join(__dirname, '../../../frontend/utils.js'),
  'utf8'
);
const historyCoreCode = fs.readFileSync(
  path.join(__dirname, '../../../frontend/browse/history/core.js'),
  'utf8'
);
const appCode = fs.readFileSync(
  path.join(__dirname, '../../../frontend/browse/knowledge/app.js'),
  'utf8'
);

function buildMockQuery(data) {
  const rows = data || [];
  const mock = {
    select: jest.fn().mockReturnThis(),
    order: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    like: jest.fn().mockReturnThis(),
    eq: jest.fn().mockReturnThis(),
    then: jest.fn().mockImplementation(function (cb) {
      cb({ data: rows, error: null });
      return Promise.resolve();
    }),
  };
  return mock;
}

function buildMockDOM() {
  const elements = {};
  const listeners = {};

  function makeEl(id, extra) {
    const el = {
      style: {},
      value: '',
      textContent: '',
      disabled: false,
      className: '',
      innerHTML: '',
      querySelectorAll: jest.fn(() => []),
      querySelector: jest.fn(() => null),
      addEventListener: jest.fn((event, handler) => {
        listeners[`${id}:${event}`] = handler;
      }),
      getAttribute: jest.fn(),
      classList: {
        contains: jest.fn(() => false),
        remove: jest.fn(),
        add: jest.fn(),
        toggle: jest.fn(),
      },
      ...extra,
    };
    elements[id] = el;
    return el;
  }

  makeEl('auth-section');
  makeEl('content-section');
  makeEl('login-btn');
  makeEl('logout-btn');
  makeEl('cards');
  makeEl('status-msg');
  makeEl('text-search');

  return {
    elements,
    listeners,
    getElementById: jest.fn((id) => elements[id]),
    createElement: jest.fn(() => ({ innerHTML: '', className: '', appendChild: jest.fn(), querySelectorAll: jest.fn(() => []) })),
    createTextNode: jest.fn((text) => ({ _text: String(text) })),
  };
}

function loadApp(rows, opts) {
  const mockFrom = jest.fn().mockImplementation(() => buildMockQuery(rows || []));
  let authCallback;
  const mockAuth = {
    onAuthStateChange: jest.fn((cb) => { authCallback = cb; }),
    signInWithOAuth: jest.fn(),
    signOut: jest.fn().mockResolvedValue({}),
  };
  const mockCreateClient = jest.fn().mockReturnValue({
    auth: mockAuth,
    from: mockFrom,
    storage: { from: jest.fn().mockReturnValue({ createSignedUrl: jest.fn().mockResolvedValue({ data: null }) }) },
  });

  const dom = buildMockDOM();
  const ctx = {
    CONFIG: { SUPABASE_URL: 'https://test.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'test-key' },
    supabase: { createClient: mockCreateClient },
    document: dom,
    window: {
      location: { origin: 'https://example.com', pathname: '/browse/knowledge/', hash: (opts && opts.hash) || '' },
      history: { replaceState: jest.fn() },
    },
    console: { error: jest.fn() },
    clearTimeout: () => {},
    setTimeout: (fn) => fn(),
  };
  vm.createContext(ctx);
  vm.runInContext(utilsCode, ctx);
  vm.runInContext(historyCoreCode, ctx);
  vm.runInContext(appCode, ctx);

  return { ctx, dom, mockAuth, mockFrom, getAuthCallback: () => authCallback };
}

describe('browse knowledge - live search', () => {
  const sampleRows = [
    { id: '1', path: 'tools/docker/networking.md', topic: 'Docker networking', summary: 'How docker networks work', updated_at: '2026-04-01T00:00:00Z' },
    { id: '2', path: 'tools/git/rebase.md', topic: 'Git rebase', summary: 'Rebase patterns', updated_at: '2026-04-02T00:00:00Z' },
    { id: '3', path: 'food/recipes/pasta.md', topic: 'Pasta', summary: 'Italian pasta', updated_at: '2026-04-03T00:00:00Z' },
  ];

  test('typing in #text-search filters cards client-side without re-querying', async () => {
    const env = loadApp(sampleRows);
    env.getAuthCallback()('SIGNED_IN', { user: { id: 'u' } });
    await flushPromises();

    const beforeCount = env.mockFrom.mock.calls.filter((c) => c[0] === 'brainy_knowledge').length;

    const searchEl = env.dom.elements['text-search'];
    searchEl.value = 'docker';
    const handler = env.dom.listeners['text-search:input'];
    handler();

    const afterCount = env.mockFrom.mock.calls.filter((c) => c[0] === 'brainy_knowledge').length;
    expect(afterCount).toBe(beforeCount);

    // The stub DOM has no parser, so count cards by class marker in the markup
    const cardCount = (s) => (s.match(/class="card"/g) || []).length;
    expect(cardCount(env.dom.elements['cards'].innerHTML)).toBe(1);
  });

  test('knowledge gets the large cap: entries are never deleted, only upserted', async () => {
    // There is no `knowledge delete` command — the store only ever grows, so
    // it takes the unbounded-store cap rather than the live-TODO one.
    const env = loadApp([]);
    env.getAuthCallback()('SIGNED_IN', { user: { id: 'u' } });
    await flushPromises();
    expect(env.ctx.KNOWLEDGE_LIMIT).toBe(5000);
  });

  test('truncation warning renders when row count hits the limit', async () => {
    const rows = [];
    for (let i = 0; i < 5000; i++) {
      rows.push({ id: String(i), path: 'a/' + i, topic: 't', summary: 's', updated_at: '2026-04-01T00:00:00Z' });
    }
    const env = loadApp(rows);
    env.getAuthCallback()('SIGNED_IN', { user: { id: 'u' } });
    await flushPromises();

    const html = env.dom.elements['cards'].innerHTML;
    expect(html).toContain('limit-warning');
    expect(html).toContain('5000');
    expect(html).toContain('⚠');
    expect(html.toLowerCase()).toContain('incomplete');
  });

  test('does not call .like (server-side prefix search removed)', async () => {
    const env = loadApp(sampleRows);
    env.getAuthCallback()('SIGNED_IN', { user: { id: 'u' } });
    await flushPromises();

    // The chain.like spy should never have been invoked
    const chain = env.mockFrom.mock.results[0].value;
    expect(chain.like).not.toHaveBeenCalled();
  });
});

describe('browse knowledge - deep linking', () => {
  const sampleRows = [
    { id: '1', path: 'tools/docker/networking.md', topic: 'Docker networking', summary: 'How docker networks work', updated_at: '2026-04-01T00:00:00Z' },
    { id: '2', path: 'tools/git/rebase.md', topic: 'Git rebase', summary: 'Rebase patterns', updated_at: '2026-04-02T00:00:00Z' },
  ];

  function makeCard() {
    return {
      classList: { add: jest.fn(), contains: jest.fn(() => false), toggle: jest.fn(() => true) },
      querySelector: jest.fn(() => null),
      appendChild: jest.fn(),
      scrollIntoView: jest.fn(),
    };
  }

  test('cards render with an anchor id matching the deep link hash', async () => {
    const env = loadApp(sampleRows);
    env.getAuthCallback()('SIGNED_IN', { user: { id: 'u' } });
    await flushPromises();

    expect(env.dom.elements['cards'].innerHTML).toContain('id="knowledge=tools/git/rebase.md"');
  });

  test('expanding a card writes #knowledge=<path> to the URL', async () => {
    const env = loadApp(sampleRows);
    env.getAuthCallback()('SIGNED_IN', { user: { id: 'u' } });
    await flushPromises();

    const card = makeCard();
    card.getAttribute = jest.fn(() => 'tools/git/rebase.md');
    const toggle = {
      classList: { contains: jest.fn(() => true) },
      closest: jest.fn(() => card),
    };
    env.dom.listeners['cards:click']({ target: toggle });
    await flushPromises();

    expect(env.ctx.window.history.replaceState).toHaveBeenCalledWith(null, '', '#knowledge=tools/git/rebase.md');
  });

  test('collapsing a card clears the URL hash', async () => {
    const env = loadApp(sampleRows);
    env.getAuthCallback()('SIGNED_IN', { user: { id: 'u' } });
    await flushPromises();

    const card = makeCard();
    card.classList.toggle = jest.fn(() => false);
    card.getAttribute = jest.fn(() => 'tools/git/rebase.md');
    const toggle = {
      classList: { contains: jest.fn(() => true) },
      closest: jest.fn(() => card),
    };
    env.dom.listeners['cards:click']({ target: toggle });
    await flushPromises();

    expect(env.ctx.window.history.replaceState).toHaveBeenCalledWith(null, '', '/browse/knowledge/');
  });
});

describe('browse knowledge - auth-event dedupe', () => {
  test('repeated auth events for same user do not re-fetch knowledge', async () => {
    const { mockFrom, getAuthCallback } = loadApp();
    const session = { user: { id: 'user-1' } };

    getAuthCallback()('INITIAL_SESSION', session);
    await flushPromises();
    getAuthCallback()('SIGNED_IN', session);
    await flushPromises();
    getAuthCallback()('TOKEN_REFRESHED', session);
    await flushPromises();

    const knowledgeCalls = mockFrom.mock.calls.filter((c) => c[0] === 'brainy_knowledge');
    expect(knowledgeCalls).toHaveLength(1);
  });

  test('signing in as a different user does re-fetch', async () => {
    const { mockFrom, getAuthCallback } = loadApp();

    getAuthCallback()('SIGNED_IN', { user: { id: 'user-1' } });
    await flushPromises();
    getAuthCallback()('SIGNED_OUT', null);
    await flushPromises();
    getAuthCallback()('SIGNED_IN', { user: { id: 'user-2' } });
    await flushPromises();

    const knowledgeCalls = mockFrom.mock.calls.filter((c) => c[0] === 'brainy_knowledge');
    expect(knowledgeCalls).toHaveLength(2);
  });
});

describe('logout', () => {
  test('signs out with local scope so the CLI session survives', () => {
    // Default scope is 'global', which revokes every refresh token for the
    // user — including the one the CLI stores in .env.
    const { dom, mockAuth } = loadApp([]);

    dom.listeners['logout-btn:click']();

    expect(mockAuth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });
});

// ── Real-DOM harness ─────────────────────────────────────────────
// The harness above stubs the DOM, so nothing is parsed and nothing can be
// clicked. The tests below run the same real utils.js + app.js inside jsdom,
// with the page's own index.html markup and a fake Supabase client that
// answers each query from a fixture and records what was asked for.

const { JSDOM } = require('jsdom');

const pageBody = /<body>([\s\S]*)<\/body>/
  .exec(fs.readFileSync(path.join(__dirname, '../../../frontend/browse/knowledge/index.html'), 'utf8'))[1]
  .replace(/<script[\s\S]*?<\/script>/g, '');

const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };

const { schemaColumns } = require('../../helpers/schema-columns');

const selectColumns = (q) => q.select.split(',').map((s) => s.trim());

// fixture: {
//   rows,                                  the list query's rows
//   content: { [id]: content },            detail rows; an id missing here returns no row
//   attachments: { [knowledgeId]: [...] },
//   refs: { knowledge: [paths], todos: [names] },  what the reference index sees
//   events: [...],                         brainy_events rows (the History section)
//   errors: { list, detail, attachments, events },  an error object to return (data still sent)
//   late: { events: true },                answer that kind after the others (a few ticks later)
// }
function buildFakeClient(fixture) {
  const queries = [];
  const signedUrlRequests = [];
  const buckets = [];
  const refs = fixture.refs || {};

  function kind(q) {
    if (q.table === 'brainy_events') return 'events';
    if (q.table === 'brainy_knowledge' && /\bcontent\b/.test(q.select)) return 'detail';
    if (q.table === 'brainy_knowledge' && /\bsummary\b/.test(q.select)) return 'list';
    if (q.table === 'brainy_knowledge_attachments') return 'attachments';
    return 'refs';
  }

  function respond(q) {
    const eq = Object.fromEntries(q.eq);
    switch (kind(q)) {
      case 'detail':
        return Object.prototype.hasOwnProperty.call(fixture.content || {}, eq.id)
          ? [{ id: eq.id, content: fixture.content[eq.id] }]
          : [];
      case 'list': return fixture.rows || [];
      case 'attachments': return (fixture.attachments || {})[eq.knowledge_id] || [];
      case 'events': return fixture.events || [];
      default:
        if (q.table === 'brainy_knowledge') return (refs.knowledge || []).map((p) => ({ path: p }));
        if (q.table === 'brainy_todos') return (refs.todos || []).map((n) => ({ name: n }));
        return [];
    }
  }

  return {
    queries,
    signedUrlRequests,
    buckets,
    kind,
    client: {
      auth: {
        onAuthStateChange(cb) { this._cb = cb; },
        signInWithOAuth() {},
        signOut() { return Promise.resolve({}); },
      },
      from(table) {
        const q = { table, select: null, eq: [], order: [], limit: [] };
        queries.push(q);
        const chain = {
          select(cols) { q.select = cols; return chain; },
          order(...args) { q.order.push(args); return chain; },
          limit(...args) { q.limit.push(args); return chain; },
          eq(col, val) { q.eq.push([col, val]); return chain; },
          then(ok, fail) {
            const error = (fixture.errors || {})[kind(q)] || null;
            const result = { data: respond(q), error };
            const wait = (fixture.late || {})[kind(q)]
              ? new Promise((r) => setImmediate(() => setImmediate(r)))
              : Promise.resolve();
            return wait.then(() => result).then(ok, fail);
          },
        };
        return chain;
      },
      storage: {
        from(bucket) {
          buckets.push(bucket);
          return {
            createSignedUrl(storagePath) {
              signedUrlRequests.push(storagePath);
              return new Promise(() => {}); // keep the placeholder in place
            },
          };
        },
      },
    },
  };
}

const openWindows = [];
afterEach(() => {
  while (openWindows.length) openWindows.pop().close();
});

// opts: { hash, marked, DOMPurify, signedOut } — signedOut skips the initial sign-in.
async function loadPage(fixture, opts) {
  opts = opts || {};
  const dom = new JSDOM('<!DOCTYPE html><html><body>' + pageBody + '</body></html>', {
    url: 'https://example.com/browse/knowledge/' + (opts.hash || ''),
    runScripts: 'outside-only',
  });
  const win = dom.window;
  openWindows.push(win);
  const fake = buildFakeClient(fixture);
  win.CONFIG = { SUPABASE_URL: 'https://test.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'test-key' };
  win.supabase = { createClient: () => fake.client };
  if (opts.marked) win.marked = opts.marked;
  if (opts.DOMPurify) win.DOMPurify = opts.DOMPurify;
  win.eval(utilsCode);
  win.eval(historyCoreCode);
  win.eval(appCode);
  const auth = async (session) => { fake.client.auth._cb(session ? 'SIGNED_IN' : 'SIGNED_OUT', session); await settle(); };
  if (!opts.signedOut) await auth({ user: { id: 'u' } });

  const doc = win.document;
  const cardFor = (p) => [...doc.querySelectorAll('#cards .card')].find((c) => c.getAttribute('data-knowledge-path') === p);
  const search = doc.getElementById('text-search');
  return {
    win,
    doc,
    fake,
    auth,
    cards: () => [...doc.querySelectorAll('#cards .card')],
    cardFor,
    queriesOf: (k) => fake.queries.filter((q) => fake.kind(q) === k),
    search(text) {
      search.value = text;
      search.dispatchEvent(new win.Event('input'));
    },
    async expand(p) {
      cardFor(p).querySelector('.card-toggle').click();
      await settle();
      return cardFor(p).querySelector('.card-detail');
    },
  };
}

const entry = (id, p, extra) => Object.assign({ id, path: p, topic: null, summary: null, updated_at: '2026-04-01T00:00:00Z' }, extra);

describe('browse knowledge - card rendering (real DOM)', () => {
  test('a card has an Expand toggle, its path as data-knowledge-path and anchor id, and no format badge', async () => {
    const page = await loadPage({ rows: [entry('1', 'tools/docker/networking.md')] });
    const card = page.cards()[0];
    const toggle = card.querySelector('button.card-toggle');
    expect(toggle).not.toBeNull();
    expect(toggle.getAttribute('aria-label')).toBe('Expand');
    expect(card.getAttribute('data-knowledge-path')).toBe('tools/docker/networking.md');
    expect(card.id).toBe('knowledge=tools/docker/networking.md');
    expect(card.querySelector('.badge-format')).toBeNull();
  });

  test('the path renders as a breadcrumb: one segment per part, a separator between parts', async () => {
    const page = await loadPage({ rows: [entry('1', 'tools/docker/networking.md')] });
    const crumb = page.cards()[0].querySelector('.card-path');
    expect([...crumb.querySelectorAll('.path-segment')].map((s) => s.textContent)).toEqual(['tools', 'docker', 'networking.md']);
    expect([...crumb.querySelectorAll('.path-separator')].map((s) => s.textContent)).toEqual(['/', '/']);
    expect(crumb.textContent).toBe('tools/docker/networking.md');
  });

  test('topic and summary show when present, summary truncated to 200 characters', async () => {
    const longSummary = 'x'.repeat(250);
    const page = await loadPage({ rows: [entry('1', 'tools/a.md', { topic: 'Docker Networking', summary: longSummary })] });
    const card = page.cards()[0];
    expect(card.querySelector('.card-topic').textContent).toBe('Docker Networking');
    expect(card.querySelector('.card-summary').textContent).toBe('x'.repeat(200) + '…');
  });

  test('topic and summary are omitted when absent', async () => {
    const page = await loadPage({ rows: [entry('1', 'tools/a.md')] });
    const card = page.cards()[0];
    expect(card.querySelector('.card-topic')).toBeNull();
    expect(card.querySelector('.card-summary')).toBeNull();
  });

  test('path, topic and summary are escaped, not parsed as HTML', async () => {
    const page = await loadPage({
      rows: [entry('1', 'tools/<img src=x onerror=1>.md', { topic: '<b>bold</b>', summary: '<script>s()</script>' })],
    });
    const card = page.cards()[0];
    expect(card.querySelector('img, b, script')).toBeNull();
    expect(card.querySelector('.card-topic').textContent).toBe('<b>bold</b>');
    expect(card.querySelector('.card-summary').textContent).toBe('<script>s()</script>');
    expect(card.getAttribute('data-knowledge-path')).toBe('tools/<img src=x onerror=1>.md');
  });

  test('path attributes and breadcrumb are entity-escaped: a literal "&amp;" in a path survives the round trip', async () => {
    // Unescaped, the parser would decode &amp; in the attribute back to "&".
    const p = 'tools/a&amp;b.md';
    const page = await loadPage({ rows: [entry('1', p)] });
    const card = page.cards()[0];
    expect(card.getAttribute('data-knowledge-path')).toBe(p);
    expect(card.id).toBe('knowledge=' + p);
    expect(card.querySelector('.card-path').textContent).toBe(p);
  });

  test('a path with quotes round-trips through data-knowledge-path and id, and injects no attribute', async () => {
    const p = 'notes/x" onmouseover="alert(1) \'y\'.md';
    const page = await loadPage({ rows: [entry('1', p)] });
    const card = page.cards()[0];
    expect(page.cards()).toHaveLength(1);
    expect(card.getAttribute('data-knowledge-path')).toBe(p);
    expect(card.id).toBe('knowledge=' + p);
    expect(card.getAttributeNames().sort()).toEqual(['class', 'data-knowledge-path', 'id']);
    expect(page.doc.querySelectorAll('[onmouseover]')).toHaveLength(0);
  });

  test('no entries shows the empty state', async () => {
    const page = await loadPage({ rows: [] });
    expect(page.cards()).toHaveLength(0);
    expect(page.doc.querySelector('#cards .empty-state').textContent).toBe('No knowledge entries found.');
  });

  test('a search that matches nothing shows the empty state', async () => {
    const page = await loadPage({ rows: [entry('1', 'tools/a.md')] });
    page.search('zzz-no-match');
    expect(page.cards()).toHaveLength(0);
    expect(page.doc.querySelector('#cards .empty-state')).not.toBeNull();
  });
});

describe('browse knowledge - grouping (real code)', () => {
  test('groupByTopLevel groups by first path segment, in order of first appearance', async () => {
    const page = await loadPage({ rows: [] });
    // Not alphabetical, so a sorted grouping would fail this.
    // JSON round trip: arrays built in the jsdom window fail toEqual against this realm's arrays.
    const items = [{ path: 'tools/docker/b.md' }, { path: 'home/a.md' }, { path: 'tools/c.md' }];
    expect(JSON.parse(JSON.stringify(page.win.groupByTopLevel(items)))).toEqual([
      { group: 'tools', items: [{ path: 'tools/docker/b.md' }, { path: 'tools/c.md' }] },
      { group: 'home', items: [{ path: 'home/a.md' }] },
    ]);
  });

  test('groupByTopLevel puts single-segment paths in an "Other" group', async () => {
    const page = await loadPage({ rows: [] });
    const items = [{ path: 'notes.md' }, { path: 'tools/a.md' }, { path: 'readme.md' }];
    expect(JSON.parse(JSON.stringify(page.win.groupByTopLevel(items)))).toEqual([
      { group: 'Other', items: [{ path: 'notes.md' }, { path: 'readme.md' }] },
      { group: 'tools', items: [{ path: 'tools/a.md' }] },
    ]);
  });

  test('groupByTopLevel returns [] for empty or null input', async () => {
    const page = await loadPage({ rows: [] });
    expect(page.win.groupByTopLevel([])).toHaveLength(0);
    expect(page.win.groupByTopLevel(null)).toHaveLength(0);
  });

  test('the page renders one section-group per top-level folder, with a capitalised heading over its cards', async () => {
    const page = await loadPage({
      rows: [
        entry('1', 'tools/b.md'),
        entry('2', 'notes.md'),
        entry('3', 'home/a.md'),
        entry('4', 'tools/git/c.md'),
      ],
    });
    const groups = [...page.doc.querySelectorAll('#cards > .section-group')];
    expect(groups.map((g) => g.querySelector('h2.section-heading').textContent)).toEqual(['Tools', 'Other', 'Home']);
    expect(groups.map((g) => [...g.querySelectorAll('.card')].map((c) => c.getAttribute('data-knowledge-path')))).toEqual([
      ['tools/b.md', 'tools/git/c.md'],
      ['notes.md'],
      ['home/a.md'],
    ]);
  });

  test('a section heading shows a folder name containing markup as text', async () => {
    const page = await loadPage({ rows: [entry('1', '<i>/a.md')] });
    const heading = page.doc.querySelector('#cards .section-heading');
    expect(heading.querySelector('i')).toBeNull();
    expect(heading.textContent).toBe('<i>');
  });
});

describe('browse knowledge - expanding a card (real DOM)', () => {
  test('expanding each card shows that entry\'s own content even when grouping reorders cards (regression: pillowcases showed window-coverings content)', async () => {
    // Path-sorted, as the query returns them. Grouping moves the single-segment
    // entries into "Other", so a card's on-screen position no longer matches
    // its index in this array (the pillowcases card renders where
    // window-coverings sits in the array).
    const rows = [
      entry('fam', 'family.md'),
      entry('pil', 'home/bedding/pillowcases.md'),
      entry('win', 'home/window-coverings/window-coverings.md'),
      entry('rdm', 'README.md'),
    ];
    const content = { fam: 'FAMILY CONTENT', pil: 'PILLOWCASES CONTENT', win: 'WINDOW COVERINGS CONTENT', rdm: 'README CONTENT' };
    const page = await loadPage({ rows, content });
    expect(page.cards().map((c) => c.getAttribute('data-knowledge-path'))).not.toEqual(rows.map((r) => r.path));

    const detail = await page.expand('home/bedding/pillowcases.md');
    expect(detail.querySelector('.card-content').textContent).toBe('PILLOWCASES CONTENT');

    for (const r of rows) {
      const d = r.path === 'home/bedding/pillowcases.md' ? detail : await page.expand(r.path);
      expect(d.querySelector('.card-content').textContent).toBe(content[r.id]);
    }
    const detailIds = page.queriesOf('detail').map((q) => Object.fromEntries(q.eq).id);
    expect(detailIds).toEqual(['pil', 'fam', 'win', 'rdm']);
  });

  test('without marked and DOMPurify, content is shown as escaped text', async () => {
    const raw = '**bold** <script>alert(1)</script><img src=x onerror=alert(2)>';
    const page = await loadPage({ rows: [entry('1', 'a/b.md')], content: { 1: raw } });
    const contentEl = (await page.expand('a/b.md')).querySelector('.card-content');
    expect(contentEl.textContent).toBe(raw);
    expect(contentEl.querySelector('script, img, strong')).toBeNull();
  });

  test('with marked but no DOMPurify, content is still escaped rather than rendered unsanitised', async () => {
    const marked = { parse: jest.fn((t) => '<p>' + t + '</p>') };
    const page = await loadPage({ rows: [entry('1', 'a/b.md')], content: { 1: '<img src=x>' } }, { marked });
    const contentEl = (await page.expand('a/b.md')).querySelector('.card-content');
    expect(contentEl.textContent).toBe('<img src=x>');
    expect(contentEl.querySelector('img, p')).toBeNull();
  });

  test('with marked and DOMPurify, content is parsed as markdown and the result sanitised', async () => {
    const marked = { parse: jest.fn((t) => '<p><strong>' + t + '</strong></p><script>bad()</script>') };
    const DOMPurify = { sanitize: jest.fn((h) => h.replace(/<script>[\s\S]*?<\/script>/g, '')) };
    const page = await loadPage({ rows: [entry('1', 'a/b.md')], content: { 1: 'hello' } }, { marked, DOMPurify });
    const contentEl = (await page.expand('a/b.md')).querySelector('.card-content');
    expect(marked.parse).toHaveBeenCalledWith('hello');
    expect(DOMPurify.sanitize).toHaveBeenCalledWith('<p><strong>hello</strong></p><script>bad()</script>');
    expect(contentEl.innerHTML).toBe('<p><strong>hello</strong></p>');
  });

  test.each([
    ['empty content', { 1: '' }],
    ['null content', { 1: null }],
    ['no row returned', {}],
  ])('%s shows "No content."', async (_label, content) => {
    const page = await loadPage({ rows: [entry('1', 'a/b.md')], content });
    const detail = await page.expand('a/b.md');
    expect(detail.querySelector('.card-content')).toBeNull();
    expect(detail.querySelector('.detail-empty').textContent).toBe('No content.');
  });
});

describe('browse knowledge - deep linking (real DOM)', () => {
  const rows = [entry('1', 'tools/docker/networking.md'), entry('2', 'tools/git/rebase.md')];

  async function openFromHash(fixture, hash) {
    const page = await loadPage(fixture, { hash, signedOut: true });
    page.win.Element.prototype.scrollIntoView = jest.fn(function () { page.scrolled = this; });
    const errors = [];
    page.win.addEventListener('error', (e) => errors.push(e.error));
    await page.auth({ user: { id: 'u' } });
    page.errors = errors;
    return page;
  }

  test('hash #knowledge=<path> expands the matching card on load, loads its detail and scrolls to it', async () => {
    const page = await openFromHash({ rows, content: { 2: 'REBASE' } }, '#knowledge=tools/git/rebase.md');
    const card = page.cardFor('tools/git/rebase.md');
    expect(card.classList.contains('card-expanded')).toBe(true);
    expect(page.cardFor('tools/docker/networking.md').classList.contains('card-expanded')).toBe(false);
    expect(page.queriesOf('detail').map((q) => q.eq)).toEqual([[['id', '2']]]);
    expect(card.querySelector('.card-content').textContent).toBe('REBASE');
    expect(page.scrolled).toBe(card);
  });

  test('URL-encoded path in the hash is decoded before lookup', async () => {
    const page = await openFromHash({ rows }, '#knowledge=tools%2Fgit%2Frebase.md');
    expect(page.cardFor('tools/git/rebase.md').classList.contains('card-expanded')).toBe(true);
  });

  test.each([
    ['a double quote', 'notes/say "hi".md'],
    ['an attribute injection attempt', 'notes/x" onmouseover="alert(1).md'],
    ['a backslash', 'notes/back\\slash.md'],
    ['a single quote and brackets', "notes/it's [a] (b).md"],
  ])('a deep link to a path with %s opens that card without throwing', async (_, p) => {
    const page = await openFromHash(
      { rows: [entry('1', 'notes/plain.md'), entry('2', p)], content: { 2: 'FOUND' } },
      '#knowledge=' + encodeURIComponent(p),
    );
    expect(page.errors).toEqual([]);
    const card = page.cardFor(p);
    expect(card).toBeDefined();
    expect(card.classList.contains('card-expanded')).toBe(true);
    expect(card.querySelector('.card-content').textContent).toBe('FOUND');
    expect(page.scrolled).toBe(card);
  });

  test('a hash change to a path with a double quote opens that card without throwing', async () => {
    const p = 'notes/say "hi".md';
    const page = await openFromHash({ rows: [entry('1', 'notes/plain.md'), entry('2', p)], content: { 2: 'FOUND' } }, '');
    const changed = new Promise((r) => page.win.addEventListener('hashchange', r, { once: true }));
    page.win.location.hash = '#knowledge=' + encodeURIComponent(p);
    await changed;
    await settle();
    expect(page.errors).toEqual([]);
    expect(page.cardFor(p).classList.contains('card-expanded')).toBe(true);
  });
});

describe('browse knowledge - attachments (real DOM)', () => {
  test('attachments are queried by the entry\'s knowledge_id', async () => {
    const page = await loadPage({ rows: [entry('k1', 'a/b.md')], content: { k1: 'x' } });
    await page.expand('a/b.md');
    const q = page.queriesOf('attachments');
    expect(q).toHaveLength(1);
    expect(q[0].eq).toEqual([['knowledge_id', 'k1']]);
  });

  test('each attachment renders a placeholder carrying its storage path, which is handed to the bucket for a signed URL', async () => {
    const page = await loadPage({
      rows: [entry('k1', 'a/b.md')],
      content: { k1: 'x' },
      attachments: {
        k1: [
          { id: 'a1', filename: 'doc.pdf', storage_path: 'files/u/doc.pdf' },
          { id: 'a2', filename: 'img.png', storage_path: 'files/u/img 1 &amp; 2.png' },
          { id: 'a3', filename: 'orphan.txt', storage_path: null },
        ],
      },
    });
    const detail = await page.expand('a/b.md');
    expect(detail.querySelector('.card-content').textContent).toBe('x');
    const links = [...detail.querySelectorAll('.card-attachments .collateral-box-link [data-storage-path]')];
    expect(links.map((l) => [l.textContent, l.getAttribute('data-storage-path')])).toEqual([
      ['doc.pdf', 'files/u/doc.pdf'],
      ['img.png', 'files/u/img 1 &amp; 2.png'],
    ]);
    expect(page.fake.signedUrlRequests).toEqual(['files/u/doc.pdf', 'files/u/img 1 &amp; 2.png']);
    expect(page.fake.buckets).toEqual(['brainy_files']);
  });

  test('attachment filenames are escaped, not parsed as HTML', async () => {
    const page = await loadPage({
      rows: [entry('k1', 'a/b.md')],
      content: { k1: 'x' },
      attachments: { k1: [{ id: 'a1', filename: '<img src=x onerror=alert(1)>.txt', storage_path: 'files/bad.txt' }] },
    });
    const detail = await page.expand('a/b.md');
    const attachments = detail.querySelector('.card-attachments');
    expect(attachments.querySelector('img')).toBeNull();
    expect(attachments.querySelector('[data-storage-path]').textContent).toBe('<img src=x onerror=alert(1)>.txt');
  });

  test('a storage path with quotes round-trips through data-storage-path and injects no attribute', async () => {
    const storagePath = 'files/u/x" onmouseover="alert(1).pdf';
    const page = await loadPage({
      rows: [entry('k1', 'a/b.md')],
      content: { k1: 'x' },
      attachments: { k1: [{ id: 'a1', filename: 'x.pdf', storage_path: storagePath }] },
    });
    const detail = await page.expand('a/b.md');
    const link = detail.querySelector('.card-attachments [data-storage-path]');
    expect(link.getAttribute('data-storage-path')).toBe(storagePath);
    expect(detail.querySelectorAll('[onmouseover]')).toHaveLength(0);
    expect(page.fake.signedUrlRequests).toEqual([storagePath]);
  });

  test('an entry without attachments renders no attachments block', async () => {
    const page = await loadPage({ rows: [entry('k1', 'a/b.md')], content: { k1: 'x' } });
    const detail = await page.expand('a/b.md');
    expect(detail.querySelector('.card-attachments')).toBeNull();
  });
});

describe('browse knowledge - queries (real code)', () => {
  test('schemaColumns reads both create table and later add column statements', () => {
    expect(schemaColumns('brainy_knowledge_attachments')).toEqual(
      expect.arrayContaining(['id', 'knowledge_id', 'filename', 'storage_path']));
    // knowledge_path is added to brainy_todos by an `alter table ... add column`.
    expect(schemaColumns('brainy_todos')).toEqual(expect.arrayContaining(['name', 'knowledge_path']));
  });

  test('every query the page makes selects only columns that exist in sql/setup.sql (regression: 400 from content_type)', async () => {
    const page = await loadPage({
      rows: [entry('k1', 'a/b.md')],
      content: { k1: 'x' },
      attachments: { k1: [{ id: 'a1', filename: 'f.pdf', storage_path: 'files/f.pdf' }] },
    });
    await page.expand('a/b.md');

    // Guard against passing vacuously: each kind of query ran and selects what the page reads.
    const selected = (k) => page.queriesOf(k).flatMap(selectColumns);
    expect(selected('events')).toEqual(expect.arrayContaining(['id', 'kind', 'occurred_on', 'title', 'vendor', 'asset', 'amount', 'paid_on']));
    expect(selected('list')).toEqual(expect.arrayContaining(['id', 'path', 'topic', 'summary', 'updated_at']));
    expect(selected('detail')).toEqual(expect.arrayContaining(['id', 'content']));
    expect(selected('attachments')).toEqual(expect.arrayContaining(['filename', 'storage_path']));
    expect(page.queriesOf('refs').map((q) => q.table).sort())
      .toEqual(['brainy_archive_entries', 'brainy_knowledge', 'brainy_todos']);

    const bad = page.fake.queries.flatMap((q) =>
      selectColumns(q).filter((c) => !schemaColumns(q.table).includes(c)).map((c) => q.table + '.' + c));
    expect(bad).toEqual([]);
  });

  test('the list query orders by path, capped at KNOWLEDGE_LIMIT', async () => {
    const page = await loadPage({ rows: [] });
    const list = page.queriesOf('list');
    expect(list).toHaveLength(1);
    expect(list[0].order).toEqual([['path']]);
    expect(list[0].limit).toEqual([[5000]]);
  });

  test('a failed list query shows the error instead of cards', async () => {
    const page = await loadPage({ rows: [entry('1', 'a/b.md')], errors: { list: { message: 'boom' } } });
    expect(page.cards()).toHaveLength(0);
    const status = page.doc.getElementById('status-msg');
    expect(status.textContent).toBe('Failed to load: boom');
    expect(status.className).toBe('status-error');
  });

  test('a failed detail query shows "No content." rather than any returned rows', async () => {
    const page = await loadPage({ rows: [entry('1', 'a/b.md')], content: { 1: 'SHOULD NOT SHOW' }, errors: { detail: { message: 'x' } } });
    const detail = await page.expand('a/b.md');
    expect(detail.textContent).not.toContain('SHOULD NOT SHOW');
    expect(detail.querySelector('.detail-empty').textContent).toBe('No content.');
  });

  test('a failed attachments query renders no attachments rather than any returned rows', async () => {
    const page = await loadPage({
      rows: [entry('1', 'a/b.md')],
      content: { 1: 'x' },
      attachments: { 1: [{ id: 'a1', filename: 'leak.pdf', storage_path: 'files/leak.pdf' }] },
      errors: { attachments: { message: 'x' } },
    });
    const detail = await page.expand('a/b.md');
    expect(detail.querySelector('.card-content').textContent).toBe('x');
    expect(detail.querySelector('.card-attachments')).toBeNull();
    expect(page.fake.signedUrlRequests).toEqual([]);
  });
});

describe('browse knowledge - page behaviour (real DOM)', () => {
  test('re-expanding a card after a search re-render uses the cached detail and attachments', async () => {
    const page = await loadPage({
      rows: [entry('1', 'a/b.md'), entry('2', 'c/d.md')],
      content: { 1: 'B CONTENT' },
      attachments: { 1: [{ id: 'a1', filename: 'f.pdf', storage_path: 'files/f.pdf' }] },
    });
    await page.expand('a/b.md');
    page.search('b.md'); // re-renders the cards, dropping the expanded detail
    expect(page.cardFor('a/b.md').querySelector('.card-detail')).toBeNull();

    const detail = await page.expand('a/b.md');
    expect(detail.querySelector('.card-content').textContent).toBe('B CONTENT');
    expect(detail.querySelector('[data-storage-path]').textContent).toBe('f.pdf');
    expect(page.queriesOf('detail')).toHaveLength(1);
    expect(page.queriesOf('attachments')).toHaveLength(1);
  });

  test('references to known entries in the detail are turned into links', async () => {
    const page = await loadPage({
      rows: [entry('1', 'a/b.md')],
      content: { 1: 'See tools/git/rebase.md for details.' },
      refs: { knowledge: ['tools/git/rebase.md'] },
    });
    const detail = await page.expand('a/b.md');
    const link = detail.querySelector('.card-content a.ref-link');
    expect(link).not.toBeNull();
    expect(link.textContent).toBe('tools/git/rebase.md');
    expect(link.getAttribute('href')).toBe('../knowledge/#knowledge=tools/git/rebase.md');
  });

  test('a hash change clears the search, re-renders every card and opens the linked one', async () => {
    const page = await loadPage({ rows: [entry('1', 'tools/a.md'), entry('2', 'home/b.md')], content: { 2: 'B' } });
    page.search('tools');
    expect(page.cards()).toHaveLength(1);

    // The app's own hashchange listener was registered first, so it runs before this one resolves.
    const changed = new Promise((r) => page.win.addEventListener('hashchange', r, { once: true }));
    page.win.location.hash = '#knowledge=home/b.md';
    await changed;
    await settle();

    expect(page.doc.getElementById('text-search').value).toBe('');
    expect(page.cards()).toHaveLength(2);
    const card = page.cardFor('home/b.md');
    expect(card.classList.contains('card-expanded')).toBe(true);
    expect(card.querySelector('.card-content').textContent).toBe('B');
  });

  test('loading knowledge (a new sign-in) clears the search box', async () => {
    const page = await loadPage({ rows: [entry('1', 'tools/a.md')] });
    page.search('tools');
    await page.auth(null);
    await page.auth({ user: { id: 'someone-else' } });
    expect(page.queriesOf('list')).toHaveLength(2);
    expect(page.doc.getElementById('text-search').value).toBe('');
  });

  test('a different user signing in does not see the previous user\'s cached details', async () => {
    const fixture = { rows: [entry('1', 'tools/a.md')], content: { 1: 'first user' } };
    const page = await loadPage(fixture);
    expect((await page.expand('tools/a.md')).querySelector('.card-content').textContent).toBe('first user');

    fixture.content = { 1: 'second user' };
    await page.auth(null);
    await page.auth({ user: { id: 'someone-else' } });
    expect((await page.expand('tools/a.md')).querySelector('.card-content').textContent).toBe('second user');
  });

  test('the same user signing out and back in reloads the list', async () => {
    const page = await loadPage({ rows: [entry('1', 'tools/a.md')] });
    await page.auth(null);
    await page.auth({ user: { id: 'u' } });
    expect(page.queriesOf('list')).toHaveLength(2);
  });

  test('signing in shows the content section and hides sign-in; signing out reverses it', async () => {
    const page = await loadPage({ rows: [] }, { signedOut: true });
    const auth = page.doc.getElementById('auth-section');
    const content = page.doc.getElementById('content-section');
    expect(content.style.display).toBe('none');

    await page.auth({ user: { id: 'u' } });
    expect(content.style.display).toBe('block');
    expect(auth.style.display).toBe('none');

    await page.auth(null);
    expect(content.style.display).toBe('none');
    expect(auth.style.display).toBe('block');
  });
});

describe('browse knowledge - History section (real DOM)', () => {
  // Invented names. The entry's H1 is decorated; events name it more briefly.
  const PLUMBER = 'contractors/demo-plumbing.md';
  const plumber = (extra) => Object.assign({
    rows: [entry('k1', PLUMBER), entry('k2', 'home/other.md')],
    content: { k1: '# The Demo Plumbing Co LLC\n\nPhone: 555-0100', k2: '# Something else' },
    events: [
      ev('e1', { occurred_on: '2030-01-05', title: 'Fixed the demo faucet', vendor: 'Demo Plumbing', amount: 120 }),
      ev('e2', { occurred_on: '2030-03-01', title: 'Replaced the example water heater', vendor: 'The Demo Plumbing Co LLC',
        asset: 'Example water heater', amount: 1500, paid_on: '2030-03-05' }),
      ev('e3', { occurred_on: '2030-02-01', title: 'Unrelated electrical work', vendor: 'Sample Electric' }),
    ],
  }, extra);
  function ev(id, extra) {
    return Object.assign({ id, kind: 'job', occurred_on: '2030-01-01', title: 'Demo ' + id, vendor: null, asset: null,
      amount: null, paid_on: null, created_at: '2030-01-01T00:00:00Z' }, extra);
  }
  const lines = (detail) => [...detail.querySelectorAll('.card-history li')];

  test('lists the events naming the entry, newest first, each linking to the History page', async () => {
    const page = await loadPage(plumber());
    const detail = await page.expand(PLUMBER);
    const section = detail.querySelector('section.card-history');
    expect(section.querySelector('h3').textContent).toBe('History');
    expect(lines(detail).map((li) => li.querySelector('a').getAttribute('href')))
      .toEqual(['../history/#event=e2', '../history/#event=e1']);
    const [newest, older] = lines(detail).map((li) => li.textContent);
    expect(newest).toContain('2030-03-01');
    expect(newest).toContain('job');
    expect(newest).toContain('Replaced the example water heater');
    expect(newest).toContain('Example water heater');
    expect(newest).toContain('$1,500.00');
    expect(newest).toContain('Paid 2030-03-05');
    expect(older).toContain('$120.00');
    expect(older).toContain('Unpaid');
    // Right after the content.
    expect(detail.querySelector('.card-content').nextElementSibling.contains(section)).toBe(true);
  });

  test('an entry no event names has no History section', async () => {
    const page = await loadPage(plumber());
    const detail = await page.expand('home/other.md');
    expect(detail.querySelector('.card-content').textContent).toContain('Something else');
    expect(detail.querySelector('.card-history')).toBeNull();
  });

  test('events are loaded once per page load, however many cards are expanded', async () => {
    const page = await loadPage(plumber());
    await page.expand(PLUMBER);
    await page.expand('home/other.md');
    expect(page.queriesOf('events')).toHaveLength(1);
    const q = page.queriesOf('events')[0];
    expect(q.order).toEqual([['occurred_on', { ascending: false }]]);
    expect(q.limit).toEqual([[5000]]);
  });

  test('a failed events query (e.g. setup.sql not run yet) shows no section and no error', async () => {
    const page = await loadPage(plumber({ errors: { events: { message: 'relation "brainy_events" does not exist' } } }));
    const detail = await page.expand(PLUMBER);
    expect(detail.querySelector('.card-content').textContent).toContain('The Demo Plumbing Co LLC');
    expect(detail.querySelector('.card-history')).toBeNull();
    expect(page.doc.getElementById('status-msg').textContent).toBe('');
  });

  test('a failed events query is retried on the next expand, and a success is then cached', async () => {
    const fixture = plumber({ errors: { events: { message: 'network blip' } } });
    const page = await loadPage(fixture);
    expect((await page.expand('home/other.md')).querySelector('.card-history')).toBeNull();
    delete fixture.errors.events;
    const detail = await page.expand(PLUMBER);
    expect(lines(detail)).toHaveLength(2);
    expect(page.queriesOf('events')).toHaveLength(2);
    page.search('plumbing');
    await page.expand(PLUMBER);
    expect(page.queriesOf('events')).toHaveLength(2);
  });

  test('the section survives attachments rendering first (regression: innerHTML += re-created the detail)', async () => {
    const page = await loadPage(plumber({
      attachments: { k1: [{ id: 'a1', filename: 'w9.pdf', storage_path: 'files/w9.pdf' }] },
      late: { events: true },
    }));
    const detail = await page.expand(PLUMBER);
    await settle();
    expect(detail.querySelector('.card-attachments [data-storage-path]').textContent).toBe('w9.pdf');
    expect(lines(detail)).toHaveLength(2);
  });

  test('re-expanding a card after a search re-renders the section from the cache', async () => {
    const page = await loadPage(plumber());
    await page.expand(PLUMBER);
    page.search('plumbing');
    expect(page.cardFor(PLUMBER).querySelector('.card-detail')).toBeNull();
    const detail = await page.expand(PLUMBER);
    expect(lines(detail)).toHaveLength(2);
    expect(page.queriesOf('events')).toHaveLength(1);
    expect(page.queriesOf('detail')).toHaveLength(1);
  });

  test('a different user signing in reloads the events', async () => {
    const fixture = plumber();
    const page = await loadPage(fixture);
    await page.expand(PLUMBER);
    fixture.events = [];
    await page.auth(null);
    await page.auth({ user: { id: 'someone-else' } });
    const detail = await page.expand(PLUMBER);
    expect(page.queriesOf('events')).toHaveLength(2);
    expect(detail.querySelector('.card-history')).toBeNull();
  });

  test('event titles and names are escaped, not parsed as HTML', async () => {
    const hostile = '<img src=x onerror=alert(1)>"\'';
    const page = await loadPage(plumber({
      events: [ev('e"1', { title: hostile, vendor: 'Demo Plumbing', asset: hostile })],
    }));
    const detail = await page.expand(PLUMBER);
    expect(detail.querySelector('.card-history img')).toBeNull();
    expect(lines(detail)[0].textContent).toContain(hostile);
    expect(lines(detail)[0].querySelector('a').getAttribute('href')).toBe('../history/#event=e%221');
  });
});
