const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');

const flushPromises = () => new Promise(process.nextTick);

const utilsCode = fs.readFileSync(
  path.join(__dirname, '../../../frontend/utils.js'),
  'utf8'
);
const appCode = fs.readFileSync(
  path.join(__dirname, '../../../frontend/browse/captures/app.js'),
  'utf8'
);

function buildMockQuery() {
  const mock = {
    _filters: {},
    select: jest.fn().mockReturnThis(),
    order: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    eq: jest.fn().mockImplementation(function (col, val) {
      mock._filters[col] = val;
      return mock;
    }),
    is: jest.fn().mockImplementation(function (col, val) {
      mock._filters[col] = val;
      return mock;
    }),
    not: jest.fn().mockReturnThis(),
    then: jest.fn().mockImplementation(function (cb) {
      cb({ data: [], error: null });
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
  makeEl('processed-filter');
  makeEl('text-search');

  return {
    elements,
    listeners,
    getElementById: jest.fn((id) => elements[id]),
    createElement: jest.fn(() => {
      let _text = '';
      const el = { innerHTML: '', appendChild: jest.fn((child) => { el.innerHTML = child._text || ''; }) };
      return el;
    }),
    createTextNode: jest.fn((text) => ({ _text: String(text) })),
  };
}

function loadApp(queryOverrides, opts) {
  const mockQuery = buildMockQuery();
  Object.assign(mockQuery, queryOverrides);

  const mockFrom = jest.fn().mockReturnValue(mockQuery);
  const mockSignIn = jest.fn();
  const mockSignOut = jest.fn().mockResolvedValue({});
  let authCallback;
  const mockAuth = {
    onAuthStateChange: jest.fn((cb) => { authCallback = cb; }),
    signInWithOAuth: mockSignIn,
    signOut: mockSignOut,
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
      location: { origin: 'https://example.com', pathname: '/browse/captures/', hash: (opts && opts.hash) || '' },
      history: { replaceState: jest.fn() },
    },
    console: { error: jest.fn() },
  };
  vm.createContext(ctx);
  vm.runInContext(utilsCode, ctx);
  vm.runInContext(appCode, ctx);

  return { ctx, dom, mockAuth, mockFrom, mockQuery, authCallback };
}

describe('browse captures - auth-event dedupe', () => {
  test('repeated auth events for same user do not re-fetch captures', async () => {
    const { authCallback, mockFrom } = loadApp();
    const session = { user: { id: 'user-1' } };

    authCallback('INITIAL_SESSION', session);
    await flushPromises();
    authCallback('SIGNED_IN', session);
    await flushPromises();
    authCallback('TOKEN_REFRESHED', session);
    await flushPromises();

    const captureCalls = mockFrom.mock.calls.filter((c) => c[0] === 'brainy_captures');
    expect(captureCalls).toHaveLength(1);
  });

  test('signing in as a different user does re-fetch', async () => {
    const { authCallback, mockFrom } = loadApp();

    authCallback('SIGNED_IN', { user: { id: 'user-1' } });
    await flushPromises();
    authCallback('SIGNED_OUT', null);
    await flushPromises();
    authCallback('SIGNED_IN', { user: { id: 'user-2' } });
    await flushPromises();

    const captureCalls = mockFrom.mock.calls.filter((c) => c[0] === 'brainy_captures');
    expect(captureCalls).toHaveLength(2);
  });
});

describe('browse captures - badge rendering', () => {
  test('processed capture shows badge-processed/Processed, unprocessed shows badge-unprocessed/Unprocessed', async () => {
    const fixtures = [
      { id: '1', text: 'done', processed_at: '2026-04-01T00:00:00Z', brainy_capture_media: [], created_at: '2026-04-01T00:00:00Z' },
      { id: '2', text: 'pending', processed_at: null, brainy_capture_media: [], created_at: '2026-04-02T00:00:00Z' },
    ];
    const { authCallback, dom } = loadApp({
      then: jest.fn().mockImplementation(function (cb) {
        cb({ data: fixtures, error: null });
        return Promise.resolve();
      }),
    });
    authCallback('SIGNED_IN', { user: { id: '123' } });
    await flushPromises();

    const html = dom.elements['cards'].innerHTML;
    expect(html).toContain('badge-processed');
    expect(html).toContain('Processed');
    expect(html).toContain('badge-unprocessed');
    expect(html).toContain('Unprocessed');
  });
});

describe('browse captures - expand long text', () => {
  const longText = 'x'.repeat(500);
  const shortText = 'short note';

  test('long capture renders full (untruncated) text plus an expand toggle', async () => {
    const fixtures = [
      { id: '1', text: longText, processed_at: null, brainy_capture_media: [], created_at: '2026-04-01T00:00:00Z' },
    ];
    const { authCallback, dom } = loadApp({
      then: jest.fn().mockImplementation(function (cb) {
        cb({ data: fixtures, error: null });
        return Promise.resolve();
      }),
    });
    authCallback('SIGNED_IN', { user: { id: '123' } });
    await flushPromises();

    const html = dom.elements['cards'].innerHTML;
    // Full text is present (not cut to 300 chars + ellipsis)
    expect(html).toContain(longText);
    expect(html).not.toContain('…');
    // Collapsible affordance present
    expect(html).toContain('expand-toggle');
    expect(html).toContain('card-text collapsed');
  });

  test('short capture has no expand toggle and is not collapsed', async () => {
    const fixtures = [
      { id: '1', text: shortText, processed_at: null, brainy_capture_media: [], created_at: '2026-04-01T00:00:00Z' },
    ];
    const { authCallback, dom } = loadApp({
      then: jest.fn().mockImplementation(function (cb) {
        cb({ data: fixtures, error: null });
        return Promise.resolve();
      }),
    });
    authCallback('SIGNED_IN', { user: { id: '123' } });
    await flushPromises();

    const html = dom.elements['cards'].innerHTML;
    expect(html).toContain(shortText);
    expect(html).not.toContain('expand-toggle');
    expect(html).not.toContain('collapsed');
  });
});

describe('browse captures - live search', () => {
  test('typing in #text-search filters cards client-side without re-querying', async () => {
    const fixtures = [
      { id: '1', text: 'buy milk', processed_at: null, brainy_capture_media: [], created_at: '2026-04-01T00:00:00Z' },
      { id: '2', text: 'call dentist', processed_at: null, brainy_capture_media: [], created_at: '2026-04-02T00:00:00Z' },
    ];
    const { authCallback, dom, mockFrom } = loadApp({
      then: jest.fn().mockImplementation(function (cb) {
        cb({ data: fixtures, error: null });
        return Promise.resolve();
      }),
    });
    authCallback('SIGNED_IN', { user: { id: '123' } });
    await flushPromises();

    const beforeCount = mockFrom.mock.calls.filter((c) => c[0] === 'brainy_captures').length;

    const searchEl = dom.elements['text-search'];
    searchEl.value = 'dentist';
    const handler = dom.listeners['text-search:input'];
    handler();

    const afterCount = mockFrom.mock.calls.filter((c) => c[0] === 'brainy_captures').length;
    expect(afterCount).toBe(beforeCount);

    const cardCount = (s) => (s.match(/class="card"/g) || []).length;
    expect(cardCount(dom.elements['cards'].innerHTML)).toBe(1);
  });
});

describe('browse captures - deep linking', () => {
  const longText = 'y'.repeat(500);

  test('cards render with data-capture-id attributes', async () => {
    const fixtures = [
      { id: 'cap-1', text: 'note', processed_at: null, brainy_capture_media: [], created_at: '2026-04-01T00:00:00Z' },
    ];
    const { authCallback, dom } = loadApp({
      then: jest.fn().mockImplementation(function (cb) {
        cb({ data: fixtures, error: null });
        return Promise.resolve();
      }),
    });
    authCallback('SIGNED_IN', { user: { id: '123' } });
    await flushPromises();

    expect(dom.elements['cards'].innerHTML).toContain('data-capture-id="cap-1"');
  });

  test('cards render with an anchor id matching the deep link hash', async () => {
    const fixtures = [
      { id: 'cap-1', text: 'note', processed_at: null, brainy_capture_media: [], created_at: '2026-04-01T00:00:00Z' },
    ];
    const { authCallback, dom } = loadApp({
      then: jest.fn().mockImplementation(function (cb) {
        cb({ data: fixtures, error: null });
        return Promise.resolve();
      }),
    });
    authCallback('SIGNED_IN', { user: { id: '123' } });
    await flushPromises();

    expect(dom.elements['cards'].innerHTML).toContain('id="capture=cap-1"');
  });

  test('deep-linked capture renders highlighted with long text expanded, and scrolls to it', async () => {
    const fixtures = [
      { id: 'cap-2', text: longText, processed_at: null, brainy_capture_media: [], created_at: '2026-04-01T00:00:00Z' },
    ];
    const { authCallback, dom } = loadApp({
      then: jest.fn().mockImplementation(function (cb) {
        cb({ data: fixtures, error: null });
        return Promise.resolve();
      }),
    }, { hash: '#capture=cap-2' });

    const other = { getAttribute: () => 'cap-1', scrollIntoView: jest.fn() };
    const card = { getAttribute: (name) => (name === 'data-capture-id' ? 'cap-2' : null), scrollIntoView: jest.fn() };
    dom.elements['cards'].querySelectorAll = jest.fn((sel) => (sel === '[data-capture-id]' ? [other, card] : []));

    authCallback('SIGNED_IN', { user: { id: '123' } });
    await flushPromises();

    const html = dom.elements['cards'].innerHTML;
    expect(html).toContain('card-highlight');
    expect(html).not.toContain('card-text collapsed');
    expect(html).toContain('Show less');
    expect(card.scrollIntoView).toHaveBeenCalled();
    expect(other.scrollIntoView).not.toHaveBeenCalled();
  });

  test('non-target long captures still render collapsed when a deep link is present', async () => {
    const fixtures = [
      { id: 'cap-2', text: 'target', processed_at: null, brainy_capture_media: [], created_at: '2026-04-01T00:00:00Z' },
      { id: 'cap-3', text: longText, processed_at: null, brainy_capture_media: [], created_at: '2026-04-02T00:00:00Z' },
    ];
    const { authCallback, dom } = loadApp({
      then: jest.fn().mockImplementation(function (cb) {
        cb({ data: fixtures, error: null });
        return Promise.resolve();
      }),
    }, { hash: '#capture=cap-2' });

    authCallback('SIGNED_IN', { user: { id: '123' } });
    await flushPromises();

    expect(dom.elements['cards'].innerHTML).toContain('card-text collapsed');
  });

  test('deep-linked capture missing from the filtered list is fetched by id and rendered', async () => {
    const listed = { id: 'cap-1', text: 'unprocessed note', processed_at: null, brainy_capture_media: [], created_at: '2026-04-01T00:00:00Z' };
    const target = { id: 'cap-9', text: 'already processed', processed_at: '2026-04-02T00:00:00Z', brainy_capture_media: [], created_at: '2026-04-02T00:00:00Z' };
    let call = 0;
    const { authCallback, dom, mockQuery } = loadApp({
      then: jest.fn().mockImplementation(function (cb) {
        cb({ data: call++ === 0 ? [listed] : [target], error: null });
        return Promise.resolve();
      }),
    }, { hash: '#capture=cap-9' });

    authCallback('SIGNED_IN', { user: { id: '123' } });
    await flushPromises();

    expect(mockQuery.eq).toHaveBeenCalledWith('id', 'cap-9');
    const html = dom.elements['cards'].innerHTML;
    expect(html).toContain('already processed');
    expect(html).toContain('card-highlight');
  });
});

describe('browse captures - filter queries', () => {
  test('default load filters by unprocessed', async () => {
    const { authCallback, mockQuery } = loadApp();
    authCallback('SIGNED_IN', { user: { id: '123' } });
    await flushPromises();

    expect(mockQuery.is).toHaveBeenCalledWith('processed_at', null);
  });

  test('all filter: does not add processed filter', async () => {
    const { authCallback, mockQuery, dom } = loadApp();
    authCallback('SIGNED_IN', { user: { id: '123' } });
    await flushPromises();

    // Reset and click "all" pill
    mockQuery._filters = {};
    mockQuery.is.mockClear();
    mockQuery.not.mockClear();

    const pill = {
      classList: { contains: jest.fn(() => true), remove: jest.fn(), add: jest.fn() },
      getAttribute: jest.fn(() => ''),
    };
    const processedGroup = dom.elements['processed-filter'];
    processedGroup.querySelectorAll.mockReturnValue([pill]);

    const clickHandler = dom.listeners['processed-filter:click'];
    clickHandler({ target: pill });
    await flushPromises();

    expect(mockQuery._filters).not.toHaveProperty('processed_at');
    expect(mockQuery.is).not.toHaveBeenCalled();
    expect(mockQuery.not).not.toHaveBeenCalled();
  });

  test('processed filter: filters by processed_at not null (is.not.null)', async () => {
    const { authCallback, mockQuery, dom } = loadApp();
    authCallback('SIGNED_IN', { user: { id: '123' } });
    await flushPromises();

    // Reset filters to simulate pill click
    mockQuery._filters = {};

    // Simulate clicking the "processed" pill
    const pill = {
      classList: { contains: jest.fn(() => true), remove: jest.fn(), add: jest.fn() },
      getAttribute: jest.fn(() => 'processed'),
    };
    const processedGroup = dom.elements['processed-filter'];
    processedGroup.querySelectorAll.mockReturnValue([pill]);

    const clickHandler = dom.listeners['processed-filter:click'];
    clickHandler({ target: pill });
    await flushPromises();

    // Should use not('processed_at', 'is', null) not eq('processed', true)
    expect(mockQuery.not).toHaveBeenCalledWith('processed_at', 'is', null);
    expect(mockQuery.eq).not.toHaveBeenCalledWith('processed', expect.anything());
  });

  test('unprocessed filter: filters by processed_at is null', async () => {
    const { authCallback, mockQuery, dom } = loadApp();
    authCallback('SIGNED_IN', { user: { id: '123' } });
    await flushPromises();

    mockQuery._filters = {};
    mockQuery.is.mockClear();
    mockQuery.eq.mockClear();

    const pill = {
      classList: { contains: jest.fn(() => true), remove: jest.fn(), add: jest.fn() },
      getAttribute: jest.fn(() => 'unprocessed'),
    };
    const processedGroup = dom.elements['processed-filter'];
    processedGroup.querySelectorAll.mockReturnValue([pill]);

    const clickHandler = dom.listeners['processed-filter:click'];
    clickHandler({ target: pill });
    await flushPromises();

    expect(mockQuery.is).toHaveBeenCalledWith('processed_at', null);
    expect(mockQuery.eq).not.toHaveBeenCalledWith('processed', expect.anything());
  });

  test('never calls eq with column "processed" (non-existent column)', async () => {
    const { authCallback, mockQuery, dom } = loadApp();
    authCallback('SIGNED_IN', { user: { id: '123' } });
    await flushPromises();

    // Test all filter states
    const processedGroup = dom.elements['processed-filter'];

    for (const filterValue of ['processed', 'unprocessed', '']) {
      mockQuery.eq.mockClear();
      const pill = {
        classList: { contains: jest.fn(() => true), remove: jest.fn(), add: jest.fn() },
        getAttribute: jest.fn(() => filterValue),
      };
      processedGroup.querySelectorAll.mockReturnValue([pill]);

      const clickHandler = dom.listeners['processed-filter:click'];
      clickHandler({ target: pill });
      await flushPromises();

      expect(mockQuery.eq).not.toHaveBeenCalledWith('processed', expect.anything());
    }
  });
});

describe('logout', () => {
  test('signs out with local scope so the CLI session survives', () => {
    // Default scope is 'global', which revokes every refresh token for the
    // user — including the one the CLI stores in .env.
    const { dom, mockAuth } = loadApp();

    dom.listeners['logout-btn:click']();

    expect(mockAuth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });
});

// ── Search covers the whole result set, and survives a filter switch ────

/**
 * A query mock that behaves like the server: it applies the processed filter
 * the app asked for, then truncates to the requested row cap. loadApp's shared
 * mock lets each test hand-write `then`, which hides both behaviours.
 */
function buildLimitedQuery(allRows) {
  const q = {
    _limit: null,
    _mode: 'all',
    select: jest.fn().mockReturnThis(),
    order: jest.fn().mockReturnThis(),
    limit: jest.fn(function (n) { q._limit = n; return q; }),
    eq: jest.fn().mockReturnThis(),
    is: jest.fn(function () { q._mode = 'unprocessed'; return q; }),
    not: jest.fn(function () { q._mode = 'processed'; return q; }),
    then: jest.fn(function (cb) {
      let rows = (allRows || []).filter(function (c) {
        if (q._mode === 'unprocessed') return !c.processed_at;
        if (q._mode === 'processed') return !!c.processed_at;
        return true;
      });
      if (q._limit !== null) rows = rows.slice(0, q._limit);
      cb({ data: rows, error: null });
      return Promise.resolve();
    }),
  };
  return q;
}

function loadAppForFilters(allRows) {
  const queries = [];
  const deleted = [];
  const mockFrom = jest.fn(function () {
    const q = buildLimitedQuery(allRows);
    q.delete = jest.fn(function () {
      return {
        eq: jest.fn(function (col, val) {
          deleted.push(val);
          return Promise.resolve({ error: null });
        }),
      };
    });
    queries.push(q);
    return q;
  });
  let authCallback;
  const mockAuth = {
    onAuthStateChange: jest.fn((cb) => { authCallback = cb; }),
    signInWithOAuth: jest.fn(),
    signOut: jest.fn().mockResolvedValue({}),
  };
  const mockCreateClient = jest.fn().mockReturnValue({
    auth: mockAuth,
    from: mockFrom,
    storage: {
      from: jest.fn().mockReturnValue({
        createSignedUrl: jest.fn().mockResolvedValue({ data: null }),
        remove: jest.fn().mockResolvedValue({ error: null }),
      }),
    },
  });
  const dom = buildMockDOM();
  const ctx = {
    CONFIG: { SUPABASE_URL: 'https://test.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'test-key' },
    supabase: { createClient: mockCreateClient },
    document: dom,
    window: {
      location: { origin: 'https://example.com', pathname: '/browse/captures/', hash: '' },
      history: { replaceState: jest.fn() },
      confirm: jest.fn(() => true),
      open: jest.fn(),
    },
    console: { error: jest.fn() },
    Promise: Promise,
  };
  vm.createContext(ctx);
  vm.runInContext(utilsCode, ctx);
  vm.runInContext(appCode, ctx);

  return {
    ctx, dom, mockFrom, queries, deleted, authCallback,
    lastQuery: () => queries[queries.length - 1],
    signIn: async () => { authCallback('SIGNED_IN', { user: { id: '123' } }); await flushPromises(); },
    clickFilter: async (value) => {
      const pill = {
        classList: { contains: jest.fn((c) => c === 'pill'), remove: jest.fn(), add: jest.fn() },
        getAttribute: jest.fn(() => value),
      };
      dom.elements['processed-filter'].querySelectorAll.mockReturnValue([pill]);
      dom.listeners['processed-filter:click']({ target: pill });
      await flushPromises();
    },
    type: async (text) => {
      dom.elements['text-search'].value = text;
      dom.listeners['text-search:input']();
      await flushPromises();
    },
    cardsHtml: () => dom.elements['cards'].innerHTML,
  };
}

/**
 * `count` captures, half processed, with the search target LAST and
 * unprocessed — so a row cap on the unfiltered "All" load drops it while the
 * narrower Unprocessed filter stays under the cap and still shows it.
 */
function makeOversizedCaptures(count, targetText) {
  const rows = [];
  for (let i = 0; i < count - 1; i++) {
    rows.push({
      id: i + 1,
      text: 'Filler capture ' + i,
      processed_at: i % 2 === 0 ? '2026-05-01T10:00:00Z' : null,
      created_at: '2026-0' + (1 + (i % 8)) + '-01T10:00:00Z',
      brainy_capture_media: [],
    });
  }
  rows.push({
    id: 9999,
    text: targetText,
    processed_at: null,
    created_at: '2026-01-01T00:00:00Z',
    brainy_capture_media: [],
  });
  return rows;
}

describe('browse captures - search reaches past the first page of rows', () => {
  const store = makeOversizedCaptures(58, 'margin-account paperwork for the Bellevue branch');

  test('REPRO: under All, a capture past row 50 is still findable by search', async () => {
    const env = loadAppForFilters(store);
    await env.signIn();
    await env.clickFilter(''); // "All"

    await env.type('margin-account');

    expect(env.cardsHtml()).toContain('margin-account paperwork');
  });

  test('the same search under Unprocessed finds it (why the bug looked filter-specific)', async () => {
    const env = loadAppForFilters(store);
    await env.signIn(); // default filter is already unprocessed

    await env.type('margin-account');

    expect(env.cardsHtml()).toContain('margin-account paperwork');
  });

  test('captures get the large cap: processing never deletes them, so they only accumulate', async () => {
    // `capture process` just stamps processed_at — nothing ever removes a
    // capture, so the All and Processed views grow without bound.
    const env = loadAppForFilters(store);
    await env.signIn();

    expect(env.lastQuery()._limit).toBeGreaterThanOrEqual(5000);
  });

  test('a truncated result set says so instead of silently hiding rows', async () => {
    const env = loadAppForFilters(makeOversizedCaptures(10000, 'margin-account paperwork'));
    await env.signIn();

    expect(env.cardsHtml()).toContain('limit-warning');
  });

  test('an untruncated result set shows no limit note', async () => {
    const env = loadAppForFilters(store);
    await env.signIn();

    expect(env.cardsHtml()).not.toContain('limit-warning');
  });

  test('the truncation notice leads with a warning emoji and says the list is incomplete', async () => {
    const env = loadAppForFilters(makeOversizedCaptures(10000, 'margin-account paperwork'));
    await env.signIn();

    expect(env.cardsHtml()).toContain('⚠');
    expect(env.cardsHtml().toLowerCase()).toContain('incomplete');
  });
});

describe('browse captures - switching filters keeps the search text', () => {
  const store = makeOversizedCaptures(58, 'margin-account paperwork for the Bellevue branch');

  test('switching the processed filter does not clear the search box', async () => {
    const env = loadAppForFilters(store);
    await env.signIn();
    await env.type('margin-account');

    await env.clickFilter('');

    expect(env.dom.elements['text-search'].value).toBe('margin-account');
  });

  test('the reloaded rows are re-filtered by the surviving search text', async () => {
    const env = loadAppForFilters(store);
    await env.signIn();
    await env.type('margin-account');

    await env.clickFilter('');

    expect(env.cardsHtml()).toContain('margin-account paperwork');
    expect(env.cardsHtml()).not.toContain('Filler capture 0');
  });

  test('clearing the search box after a filter switch restores the full list', async () => {
    const env = loadAppForFilters(store);
    await env.signIn();
    await env.type('margin-account');
    await env.clickFilter('');

    await env.type('');

    expect(env.cardsHtml()).toContain('Filler capture 0');
  });

  test('deleting a capture leaves the active search filter applied', async () => {
    const env = loadAppForFilters(store);
    await env.signIn();
    await env.type('margin-account');

    const btn = {
      disabled: false,
      classList: { contains: jest.fn((c) => c === 'delete-btn') },
      getAttribute: jest.fn(() => '1'),
    };
    env.dom.listeners['cards:click']({ target: btn });
    await flushPromises();

    expect(env.deleted).toContain('1');
    expect(env.cardsHtml()).not.toContain('Filler capture 2');
  });
});

describe('browse captures - values with quotes stay inside their attributes', () => {
  test('media storage paths and capture ids round-trip and inject no attribute', async () => {
    const INJECT = 'x" onmouseover="alert(1)';
    const fixtures = [{
      id: 'cap"1', text: 'note', processed_at: null, created_at: '2026-04-01T00:00:00Z',
      brainy_capture_media: [
        { filename: 'a.png', content_type: 'image/png', storage_path: 'u/' + INJECT + '.png' },
        { filename: 'b.pdf', content_type: 'application/pdf', storage_path: 'u/' + INJECT + '.pdf' },
      ],
    }];
    const { authCallback, dom } = loadApp({
      then: jest.fn().mockImplementation(function (cb) {
        cb({ data: fixtures, error: null });
        return Promise.resolve();
      }),
    });
    dom.querySelector = () => null; // media links resolve later; only the markup matters here
    authCallback('SIGNED_IN', { user: { id: '123' } });
    await flushPromises();

    const cards = JSDOM.fragment('<div>' + dom.elements['cards'].innerHTML + '</div>').firstChild;
    expect(cards.querySelectorAll('[onmouseover]')).toHaveLength(0);
    expect([...cards.querySelectorAll('.media-file')].map((m) => m.getAttribute('data-path')))
      .toEqual(['u/' + INJECT + '.png', 'u/' + INJECT + '.pdf']);
    const card = cards.querySelector('.card');
    expect(card.id).toBe('capture=cap"1');
    expect(card.getAttribute('data-capture-id')).toBe('cap"1');
    expect(cards.querySelector('.delete-btn').getAttribute('data-capture-id')).toBe('cap"1');
  });
});

describe('browse captures - media links', () => {
  function mediaContainer() {
    const child = { parentNode: null };
    const container = { children: [child], replaceChild: jest.fn() };
    child.parentNode = container;
    return container;
  }

  test('an HTML attachment links to the sandboxed viewer, not its signed URL', async () => {
    const { ctx } = loadApp();
    const container = mediaContainer();
    ctx.document.querySelector = jest.fn(() => container);
    const bucket = ctx.db.storage.from('brainy_files');
    bucket.createSignedUrl.mockClear();

    ctx.loadMediaUrls(0, [{ filename: 'deck.html', content_type: 'text/plain', storage_path: 'u1/c/deck.html' }]);
    await flushPromises();

    expect(bucket.createSignedUrl).not.toHaveBeenCalled();
    const a = container.replaceChild.mock.calls[0][0];
    expect(a.href).toBe('../viewer/#path=u1%2Fc%2Fdeck.html&name=deck.html');
    expect(a.target).toBe('_blank');
  });

  test('other files still link to their signed URL', async () => {
    const { ctx } = loadApp();
    const container = mediaContainer();
    ctx.document.querySelector = jest.fn(() => container);
    ctx.db.storage.from('brainy_files').createSignedUrl.mockResolvedValue({ data: { signedUrl: 'https://signed/r.pdf' } });

    ctx.loadMediaUrls(0, [{ filename: 'r.pdf', content_type: 'application/pdf', storage_path: 'u1/c/r.pdf' }]);
    await flushPromises();

    expect(container.replaceChild.mock.calls[0][0].href).toBe('https://signed/r.pdf');
  });
});
