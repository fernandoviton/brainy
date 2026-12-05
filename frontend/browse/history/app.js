/* global HistoryCore, MockClient, HistoryFixture, CONFIG, supabase, todoHref, knowledgeHref, resolveAttachmentLinks */
// History page: events (brainy_events: jobs, purchases, upkeep, ...) newest
// first, read-only. Filters (kind, vendor, asset, search, since) live in the
// URL hash and run client-side over one capped load. Clicking a row expands it
// in place (#event=<id>, the deep link the knowledge page's History section
// uses) and lazily loads the TODO it completed and its follow-up TODOs. All
// data goes into the DOM as text or attributes, never as HTML. On localhost
// with no Supabase config it runs in mock mode against the fake fixture.
(function () {
  var C = HistoryCore;
  var KIND_COLUMNS = 'kind, description';
  var EVENT_LIMIT = 5000; // events grow without bound
  var STASH_KEY = 'history.hash'; // survives the OAuth round trip, which drops the hash
  var TEXT_FILTERS = { vendor: 'f-vendor', asset: 'f-asset', q: 'f-q', since: 'f-since' };

  var db = null;
  var events = [];
  var kindInfo = {}; // kind -> description
  var filters = C.parseHash(location.hash);
  var linkCache = {}; // event id -> promise of [archive rows, open follow-ups, completed follow-ups]
  var loadToken = 0;
  var loaded = false; // the first load has finished (kinds known)

  // Test hooks: the loaded rows and the client.
  window.__history = { events: function () { return events; }, client: function () { return db; } };

  // ── DOM helpers ────────────────────────────────────────────────────────
  function $(id) { return document.getElementById(id); }

  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v === null || v === undefined || v === false) return;
        if (k === 'class') el.className = v;
        else if (k === 'value') el.value = v;
        else if (k.substring(0, 2) === 'on') el.addEventListener(k.substring(2), v);
        else el.setAttribute(k, v === true ? '' : v);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c === null || c === undefined || c === false) continue;
      [].concat(c).forEach(function (x) { el.appendChild(x.nodeType ? x : document.createTextNode(String(x))); });
    }
    return el;
  }

  function query(fn) {
    return Promise.resolve().then(fn).then(function (res) {
      if (res.error) throw res.error;
      return res.data || [];
    });
  }

  function byId(id) {
    for (var i = 0; i < events.length; i++) if (events[i].id === id) return events[i];
    return null;
  }

  // Compare attributes rather than build a [data-id="..."] selector from the
  // hash: an id containing " or ] would make that selector throw or miss.
  function findRow(container, id) {
    var rows = container.querySelectorAll('.event-row');
    for (var i = 0; i < rows.length; i++) if (rows[i].getAttribute('data-id') === id) return rows[i];
    return null;
  }

  // ── Filters and the hash ──────────────────────────────────────────────
  function writeHash() {
    history.replaceState(null, '', location.pathname + location.search + C.hashFor(filters));
  }

  // Only against a known list: before the kinds load, every kind is "unknown".
  function dropUnknownKind() {
    if (!Object.keys(kindInfo).length) return;
    if (filters.kind && !Object.prototype.hasOwnProperty.call(kindInfo, filters.kind)) filters.kind = '';
  }

  // Make the URL say exactly what's applied (invalid dates and unknown
  // kinds dropped, keys in order).
  function syncHash() {
    if (C.hashFor(filters) !== location.hash) writeHash();
  }

  function syncInputs() {
    $('f-kind').value = filters.kind;
    Object.keys(TEXT_FILTERS).forEach(function (k) { $(TEXT_FILTERS[k]).value = filters[k]; });
  }

  function onFilter(key, el) {
    filters[key] = el.value;
    // An open event the new filters hide closes rather than jumping to the pin.
    var open = filters.event && byId(filters.event);
    if (open && !C.filterEvents([open], filters).length) filters.event = '';
    writeHash();
    render(false);
  }

  $('f-kind').addEventListener('change', function () { onFilter('kind', this); });
  Object.keys(TEXT_FILTERS).forEach(function (k) {
    var el = $(TEXT_FILTERS[k]);
    // A date input fires both input and change for one pick: listen to one.
    el.addEventListener(k === 'since' ? 'change' : 'input', function () { onFilter(k, el); });
  });

  window.addEventListener('hashchange', function () {
    filters = C.parseHash(location.hash);
    // Before the first load there's nothing to show: the load applies these.
    if (!loaded) return;
    dropUnknownKind();
    syncHash();
    syncInputs();
    render(true);
  });

  // ── Data ───────────────────────────────────────────────────────────────
  // Kinds label the filter and badges; if they can't be read, the kinds in
  // the loaded events stand in (without descriptions).
  function setKinds(rows) {
    kindInfo = {};
    if (rows) rows.forEach(function (k) { kindInfo[k.kind] = k.description || ''; });
    else events.forEach(function (e) { kindInfo[e.kind] = kindInfo[e.kind] || ''; });
    var select = $('f-kind');
    while (select.options.length > 1) select.remove(1);
    Object.keys(kindInfo).sort().forEach(function (k) {
      select.appendChild(h('option', { value: k, title: kindInfo[k] || null }, k));
    });
  }

  function load() {
    var token = ++loadToken;
    linkCache = {};
    $('message').textContent = 'Loading…';
    var kinds = query(function () { return db.from('brainy_event_kinds').select(KIND_COLUMNS).order('kind'); })
      .catch(function () { return null; });
    var rows = query(function () {
      return db.from('brainy_events').select(C.EVENT_COLUMNS).order('occurred_on', { ascending: false }).limit(EVENT_LIMIT);
    });
    return Promise.all([kinds, rows])
      .then(function (r) {
        if (token !== loadToken) return;
        events = r[1];
        setKinds(r[0]);
        loaded = true;
        dropUnknownKind();
        syncHash();
        syncInputs();
        render(true);
      })
      .catch(function (e) {
        if (token !== loadToken) return;
        loaded = true;
        events = [];
        render(false);
        $('message').textContent = 'Could not load events: ' + ((e && e.message) || e);
      });
  }

  function loadLinks(id) {
    if (!linkCache[id]) {
      linkCache[id] = Promise.all([
        query(function () { return db.from('brainy_archive_entries').select('id, todo_name, completion_date').eq('event_id', id); }),
        query(function () { return db.from('brainy_todos').select('name, status, due').eq('event_id', id); }),
        // Follow-ups completed since: archived TODOs whose snapshot kept the
        // link (getEvent's completed_follow_ups).
        query(function () {
          return db.from('brainy_archive_entries').select('todo_name, completion_date').eq('todo_snapshot->>event_id', id);
        }),
      ]);
      linkCache[id].catch(function () { delete linkCache[id]; });
    }
    return linkCache[id];
  }

  // ── Rendering ─────────────────────────────────────────────────────────
  function render(scroll) {
    var list = $('events');
    list.textContent = '';
    var visible = C.sortEvents(C.filterEvents(events, filters));
    visible.forEach(function (e) { list.appendChild(rowEl(e)); });

    var warn = $('limit-warning');
    warn.hidden = events.length < EVENT_LIMIT;
    warn.textContent = 'Incomplete list. Only the newest ' + EVENT_LIMIT + ' events loaded; older ones are missing and the filters cannot see them.';

    $('message').textContent = !events.length
      ? 'No events recorded yet. Record one with node backend/cli.js event record.'
      : !visible.length ? 'No events match these filters.' : '';

    var pinned = $('pinned');
    pinned.textContent = '';
    pinned.hidden = true;
    if (!filters.event || !events.length) return;
    var ev = byId(filters.event);
    if (!ev) {
      pinned.hidden = false;
      pinned.appendChild(h('p', { class: 'muted' }, 'Event not found.'));
      return;
    }
    var row = findRow(list, ev.id);
    if (!row) {
      row = rowEl(ev);
      pinned.hidden = false;
      pinned.appendChild(h('p', { class: 'pinned-note muted' }, 'Shown from link; filters hide it.'));
      pinned.appendChild(h('ul', { class: 'event-list' }, row));
    }
    expand(row, ev);
    if (scroll && row.scrollIntoView) row.scrollIntoView({ block: 'center' });
  }

  function rowEl(e) {
    var pay = C.paymentState(e);
    var amount = C.formatAmount(e.amount);
    var summary = h('div', { class: 'event-summary', role: 'button', tabindex: '0', 'aria-expanded': 'false' },
      h('span', { class: 'event-date' }, C.formatDay(e.occurred_on)),
      h('span', { class: 'badge kind kind-' + e.kind, title: kindInfo[e.kind] || null }, e.kind),
      h('span', { class: 'event-title' }, e.title),
      h('span', { class: 'event-names' },
        e.vendor ? h('a', { class: 'vendor-link', href: C.hashFor({ vendor: e.vendor }), title: 'All events with this vendor' }, e.vendor) : null,
        e.asset ? h('a', { class: 'asset-link', href: C.hashFor({ asset: e.asset }), title: 'All events with this asset' }, e.asset) : null),
      amount ? h('span', { class: 'amount' + (Number(e.amount) < 0 ? ' credit' : '') }, amount) : null,
      pay ? h('span', { class: 'badge pay ' + pay.state }, pay.text) : null);
    var row = h('li', { class: 'event-row', 'data-id': e.id }, summary);
    function toggle(ev) {
      if (ev.target.closest && ev.target.closest('a')) return;
      if (row.classList.contains('expanded')) {
        row.classList.remove('expanded');
        summary.setAttribute('aria-expanded', 'false');
        if (filters.event === e.id) { filters.event = ''; writeHash(); }
        return;
      }
      expand(row, e);
      filters.event = e.id;
      writeHash();
    }
    summary.addEventListener('click', toggle);
    summary.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); toggle(ev); }
    });
    return row;
  }

  function expand(row, e) {
    row.classList.add('expanded');
    row.querySelector('.event-summary').setAttribute('aria-expanded', 'true');
    if (!row.querySelector('.event-detail')) row.appendChild(detailEl(e));
  }

  function field(label, value) {
    if (value === null || value === undefined || value === '') return null;
    return [h('dt', null, label), h('dd', null, value)];
  }

  function detailEl(e) {
    var pay = C.paymentState(e);
    var fileName = e.storage_path ? e.storage_path.split('/').pop() : null;
    var dl = h('dl', { class: 'event-fields' },
      field('Date', C.formatDay(e.occurred_on)),
      field('Kind', e.kind + (kindInfo[e.kind] ? ' — ' + kindInfo[e.kind] : '')),
      field('Vendor', e.vendor),
      field('Asset', e.asset),
      field('Amount', C.formatAmount(e.amount)),
      field('Reference', e.reference),
      field('Payment', pay ? pay.text : null),
      // A todo source's ref is the archive row's id, which means nothing to
      // a reader; the completed TODO is listed under the links instead.
      field('Source', e.source ? e.source + (e.source_ref && e.source !== 'todo' ? ' · ' + e.source_ref : '') : null),
      e.knowledge_path ? field('Knowledge', h('a', { class: 'knowledge-link', href: knowledgeHref(e.knowledge_path) }, e.knowledge_path)) : null,
      fileName ? field('File', h('span', { class: 'collateral-file-link', 'data-storage-path': e.storage_path }, fileName)) : null);
    var links = h('div', { class: 'event-links muted' }, 'Loading links…');
    var detail = h('div', { class: 'event-detail' },
      dl,
      e.notes ? h('div', { class: 'notes' }, e.notes) : null,
      e.details ? h('pre', { class: 'details' }, JSON.stringify(e.details, null, 2)) : null,
      e.recurrence_id ? h('p', { class: 'recurring muted' }, 'From a recurring TODO') : null,
      links);

    if (fileName && db.storage) resolveAttachmentLinks(detail, db.storage.from('brainy_files'));

    loadLinks(e.id).then(function (r) {
      links.textContent = '';
      links.className = 'event-links';
      r[0].forEach(function (a) {
        links.appendChild(h('p', { class: 'completed-todo' },
          'Completed TODO ', h('a', { href: todoHref(a.todo_name) }, a.todo_name), ' on ' + a.completion_date));
      });
      var followUps = r[1].map(function (t) {
        return { name: t.name, label: t.status + (t.due ? ', due ' + t.due : '') };
      }).concat(r[2].map(function (a) {
        return { name: a.todo_name, label: 'done ' + a.completion_date };
      }));
      if (followUps.length) {
        var items = [];
        followUps.forEach(function (t, i) {
          if (i) items.push(', ');
          items.push(h('a', { href: todoHref(t.name) }, t.name));
          items.push(' (' + t.label + ')');
        });
        links.appendChild(h('p', { class: 'follow-ups' }, 'Follow-ups: ', items));
      }
    }, function () {
      links.textContent = 'Links could not be loaded.';
    });
    return detail;
  }

  $('reload-btn').addEventListener('click', function () { load(); });

  // ── Boot: mock mode, or Supabase sign-in ──────────────────────────────
  function start(client) {
    db = client;
    $('auth-section').hidden = true;
    $('app').hidden = false;
    // Replace whatever is in the hash (e.g. an OAuth token hash) with our filters.
    writeHash();
    return load();
  }

  function boot() {
    var config = typeof CONFIG !== 'undefined' ? CONFIG : {};
    if (!config.SUPABASE_URL) {
      if (!/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) {
        $('app').hidden = false;
        $('message').textContent = 'Not configured: this site has no Supabase config.';
        return;
      }
      // Mock mode: fake data in memory, reset on reload. Never real data.
      $('mock-banner').hidden = false;
      $('logout-btn').hidden = true;
      start(MockClient.createMockClient(HistoryFixture.rows(), HistoryFixture.mockOptions()));
      return;
    }

    var client = supabase.createClient(config.SUPABASE_URL, config.SUPABASE_PUBLISHABLE_KEY);
    $('login-btn').addEventListener('click', function () {
      var hash = C.hashFor(filters);
      if (hash) sessionStorage.setItem(STASH_KEY, hash);
      client.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: window.location.origin + window.location.pathname },
      });
    });
    $('logout-btn').addEventListener('click', function () {
      // 'local' ends only this browser's session; the default ('global')
      // would also revoke the CLI's refresh token in .env.
      client.auth.signOut({ scope: 'local' });
    });

    var started = false;
    client.auth.onAuthStateChange(function (event, session) {
      if (!session) {
        $('app').hidden = true;
        $('auth-section').hidden = false;
        return;
      }
      if (started) return;
      started = true;
      // Leave the auth callback before querying (supabase-js can deadlock on
      // calls made inside it).
      setTimeout(function () {
        var stashed = sessionStorage.getItem(STASH_KEY);
        sessionStorage.removeItem(STASH_KEY);
        if (stashed && !C.hashFor(filters)) filters = C.parseHash(stashed);
        start(client);
      }, 0);
    });
  }

  boot();
})();
