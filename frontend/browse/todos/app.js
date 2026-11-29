/* global BoardCore, TodoDetail, MockClient, BoardFixture, CONFIG, supabase, marked, DOMPurify,
   escapeHtml, loadReferenceIndex, linkifyReferences, resolveAttachmentLinks */
// TODOs page: live TODOs on a board in columns by status, with a per-card
// status control (no drag and drop, so card text can be selected and copied),
// quick priority/due edits, filters kept in the URL hash, and a due strip. A card's name opens a details drawer
// (notes, attachments) at #todo=<name>, the deep link other pages use, falling
// back to the archive for completed TODOs. #archived=1 lists the archive. Reads and writes brainy_todos directly with the
// signed-in Supabase client (RLS: own rows only). The rules the CLI's storage
// layer normally enforces live in core.js. On localhost with no Supabase
// config it runs in mock mode against the fake fixture.
(function () {
  var C = BoardCore;
  var D = TodoDetail;
  var COLUMNS = 'id, name, status, priority, summary, category, due, scheduled_date, created_at, recurrence_id';
  var RULE_COLUMNS = 'id, name, every_n, unit, anchor';
  var TODO_LIMIT = 500; // live TODOs drain into the archive, so this stays small
  var ARCHIVE_LIMIT = 5000; // the archive grows without bound
  var STASH_KEY = 'board.hash'; // survives the OAuth round trip, which drops the hash
  var STATUS_LABEL = { inbox: 'Inbox', active: 'Active', later: 'Later', scheduled: 'Scheduled' };

  var db = null;
  var todos = [];
  var rules = {}; // brainy_recurrences by id, for the "repeats" labels
  var filters = C.parseHash(location.hash);
  var archiveRows = null; // loaded on first visit to the Archived view
  var shownTodo = null; // name in the details drawer
  var detailToken = 0; // drops stale detail loads

  // Test hook: the rows the board currently shows.
  window.__board = { todos: function () { return todos; } };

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

  function options(values, labels, selected) {
    return values.map(function (v) {
      var o = h('option', { value: v }, labels ? labels[v] || v : v);
      if (v === selected) o.selected = true;
      return o;
    });
  }

  function toast(msg, isError) {
    var t = $('toast');
    t.textContent = msg;
    t.className = isError ? 'error' : '';
    t.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { t.hidden = true; }, isError ? 6000 : 2200);
  }

  // ── Data ───────────────────────────────────────────────────────────────
  // The recurrence rules, for labels only: if they can't be read, the board
  // still works and recurring cards say just "repeats".
  function loadRules() {
    return Promise.resolve()
      .then(function () { return db.from('brainy_recurrences').select(RULE_COLUMNS).limit(TODO_LIMIT); })
      .then(function (res) {
        if (res.error) throw new Error(res.error.message);
        rules = {};
        (res.data || []).forEach(function (r) { rules[r.id] = r; });
      })
      .catch(function () { rules = {}; });
  }

  function load() {
    $('message').textContent = todos.length ? '' : 'Loading TODOs from Brainy…';
    var todosQuery = db.from('brainy_todos').select(COLUMNS).order('created_at', { ascending: false }).limit(TODO_LIMIT);
    return Promise.all([todosQuery, loadRules()])
      .then(function (results) {
        var res = results[0];
        if (res.error) throw new Error(res.error.message);
        todos = res.data || [];
        var warn = $('limit-warning');
        warn.hidden = todos.length < TODO_LIMIT;
        warn.textContent = 'Only the first ' + TODO_LIMIT + ' TODOs loaded; some are missing from the board.';
        $('message').textContent = '';
        sync();
      })
      .catch(function (e) {
        $('message').textContent = 'Could not load TODOs: ' + e.message;
      });
  }

  // Save one TODO's changes. On failure, re-fetch so the board shows what the
  // database really holds.
  function save(todo, updates, label) {
    if (!updates) { render(); return Promise.resolve(); }
    return db.from('brainy_todos').update(updates).eq('id', todo.id).select(COLUMNS)
      .then(function (res) {
        if (res.error) throw res.error;
        if (!res.data || !res.data.length) throw new Error('it is no longer on the board (archived or deleted?)');
        todos = todos.map(function (t) { return t.id === todo.id ? res.data[0] : t; });
        render();
        toast(todo.name + ': ' + label);
      })
      .catch(function (e) {
        toast('Not saved: ' + C.errorText(e), true);
        return load();
      });
  }

  function find(name) {
    return todos.filter(function (t) { return t.name === name; })[0];
  }

  // Apply a core.js change function, turning its validation errors into toasts.
  function attempt(fn) {
    try { return { updates: fn() }; } catch (e) { toast(e.message, true); render(); return null; }
  }

  function moveTo(name, status) {
    var todo = find(name);
    if (!todo) return Promise.resolve();
    if (status !== 'scheduled') {
      var r = attempt(function () { return C.statusChange(todo, status); });
      return r ? save(todo, r.updates, 'moved to ' + STATUS_LABEL[status]) : Promise.resolve();
    }
    var initial = todo.scheduled_date || C.addDays(C.localToday(), 1);
    return askDate(todo.name, initial).then(function (date) {
      if (!date) { render(); return; }
      var s = attempt(function () { return C.statusChange(todo, 'scheduled', date); });
      if (s) return save(todo, s.updates, 'scheduled for ' + date);
    });
  }

  // ── Date dialog (moving to Scheduled) ─────────────────────────────────
  var pendingDate = null;

  function askDate(name, initial) {
    $('date-title').textContent = 'Schedule "' + name + '" for';
    $('date-input').value = initial || '';
    $('date-error').hidden = true;
    $('date-dialog').hidden = false;
    if ($('date-input').focus) $('date-input').focus();
    return new Promise(function (resolve) { pendingDate = resolve; });
  }

  function closeDate(value) {
    $('date-dialog').hidden = true;
    var resolve = pendingDate;
    pendingDate = null;
    if (resolve) resolve(value);
  }

  function confirmDate(e) {
    if (e) e.preventDefault();
    var v = $('date-input').value;
    if (!C.isValidDate(v)) { $('date-error').hidden = false; return; }
    closeDate(v);
  }

  $('date-ok').addEventListener('click', confirmDate);
  $('date-form').addEventListener('submit', confirmDate);
  $('date-cancel').addEventListener('click', function () { closeDate(null); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !$('date-dialog').hidden) closeDate(null);
  });

  // ── Rendering ─────────────────────────────────────────────────────────
  function repeatsBadge(t) {
    if (!t.recurrence_id) return null;
    var rule = rules[t.recurrence_id] || null;
    return h('span', { class: 'badge repeats', title: C.repeatsTitle(rule) }, '↻ ' + C.repeatsLabel(rule));
  }

  function renderCard(t, today) {
    var overdue = C.isOverdue(t, today);
    return h('article', {
      class: 'todo-card' + (overdue ? ' overdue' : ''), 'data-name': t.name,
    },
      h('div', { class: 'card-head' },
        h('span', { class: 'badge prio prio-' + (t.priority || 'none') }, t.priority || '–'),
        // Plain text so the name can be selected and copied (browsers won't
        // drag-select link text); a plain click or Enter opens the details.
        h('span', {
          class: 'card-name', role: 'link', tabindex: '0', title: 'Open details',
          onclick: function () {
            var sel = window.getSelection && window.getSelection();
            if (sel && !sel.isCollapsed && sel.toString()) return; // the click that ends a selection
            navigate({ todo: t.name }, true);
          },
          onkeydown: function (e) { if (e.key === 'Enter') { e.preventDefault(); navigate({ todo: t.name }, true); } },
        }, t.name)),
      t.summary ? h('div', { class: 'summary' }, t.summary) : null,
      h('div', { class: 'meta' },
        repeatsBadge(t),
        t.category ? h('span', { class: 'category' }, t.category) : null,
        t.due ? h('span', { class: 'due' + (overdue ? ' overdue' : '') }, (overdue ? 'Overdue ' : 'Due ') + t.due) : null,
        t.scheduled_date ? h('span', { class: 'scheduled' }, 'Scheduled ' + t.scheduled_date) : null),
      h('div', { class: 'controls' },
        h('select', {
          class: 'status-select', 'aria-label': 'Status of ' + t.name,
          onchange: function (e) { moveTo(t.name, e.target.value); },
        }, options(C.STATUSES, STATUS_LABEL, t.status)),
        h('select', {
          class: 'prio-select', 'aria-label': 'Priority of ' + t.name,
          onchange: function (e) {
            var r = attempt(function () { return C.priorityChange(t, e.target.value); });
            if (r) save(t, r.updates, 'priority ' + e.target.value);
          },
        }, t.priority ? null : h('option', { value: '' }, '–'), options(C.PRIORITIES, null, t.priority)),
        h('input', {
          type: 'date', class: 'due-input', value: t.due || '', 'aria-label': 'Due date of ' + t.name, title: 'Due date',
          onchange: function (e) {
            var r = attempt(function () { return C.dueChange(t, e.target.value); });
            if (r) save(t, r.updates, e.target.value ? 'due ' + e.target.value : 'due date cleared');
          },
        })));
  }

  function renderDueStrip(rows, today) {
    var strip = $('due-strip');
    strip.innerHTML = '';
    var b = C.dueBuckets(rows, today);
    var groups = [['overdue', 'Overdue'], ['today', 'Today'], ['soon', 'Next 7 days']];
    if (!b.overdue.length && !b.today.length && !b.soon.length) {
      strip.appendChild(h('span', { class: 'muted' }, 'Nothing due in the next 7 days.'));
      return;
    }
    groups.forEach(function (g) {
      var list = b[g[0]];
      if (!list.length) return;
      strip.appendChild(h('div', { class: 'due-group', 'data-bucket': g[0] },
        h('span', { class: 'due-label' }, g[1] + ' (' + list.length + ')'),
        list.map(function (t) {
          return h('a', {
            class: 'due-chip', href: '#', 'data-name': t.name, title: t.summary || t.name,
            onclick: function (e) { e.preventDefault(); focusCard(t.name); },
          }, t.name, g[0] === 'today' ? null : h('span', { class: 'chip-date' }, t.due.substring(5)));
        })));
    });
  }

  function focusCard(name) {
    var el = document.querySelector('.todo-card[data-name="' + (window.CSS && CSS.escape ? CSS.escape(name) : name) + '"]');
    if (!el) return;
    if (el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.add('flash');
    setTimeout(function () { el.classList.remove('flash'); }, 1600);
  }

  function renderFilters() {
    $('f-priority').value = filters.priority;
    if ($('f-q').value !== filters.q) $('f-q').value = filters.q;
    var cats = C.categories(todos);
    if (filters.category && cats.indexOf(filters.category) === -1) cats.push(filters.category);
    var sel = $('f-category');
    sel.innerHTML = '';
    sel.appendChild(h('option', { value: '' }, 'All categories'));
    options(cats, null, filters.category).forEach(function (o) { sel.appendChild(o); });
    sel.value = filters.category;
  }

  function render() {
    $('board').hidden = false;
    $('due-strip').hidden = false;
    $('archive').hidden = true;
    var today = C.localToday();
    var rows = C.filterTodos(todos, filters);
    var groups = C.groupByStatus(rows);
    renderFilters();
    renderDueStrip(rows, today);
    C.STATUSES.forEach(function (s) {
      var col = document.querySelector('.column[data-status="' + s + '"]');
      col.querySelector('.count').textContent = String(groups[s].length);
      var cards = col.querySelector('.cards');
      cards.innerHTML = '';
      groups[s].forEach(function (t) { cards.appendChild(renderCard(t, today)); });
      if (!groups[s].length) cards.appendChild(h('div', { class: 'empty muted' }, 'Nothing here'));
    });
  }

  // ── Filters and the hash ──────────────────────────────────────────────
  // Merge `changes` into the hash state and redraw. Opening a TODO pushes a
  // history entry, so Back closes the drawer; everything else replaces.
  function navigate(changes, push) {
    filters = Object.assign({}, filters, changes);
    var url = location.pathname + location.search + C.hashFor(filters);
    if (push) history.pushState(null, '', url);
    else history.replaceState(null, '', url);
    sync();
  }

  function sync() {
    if (!db) return;
    var toggle = $('archived-toggle');
    toggle.setAttribute('href', C.hashFor(Object.assign({}, filters, { archived: filters.archived ? '' : '1', todo: '' })) || '#');
    toggle.textContent = filters.archived ? 'Back to board' : 'Archived';
    if (filters.archived) showArchive();
    else render();
    syncDetail();
  }

  $('f-priority').addEventListener('change', function (e) { navigate({ priority: e.target.value }); });
  $('f-category').addEventListener('change', function (e) { navigate({ category: e.target.value }); });
  $('f-q').addEventListener('input', function (e) { navigate({ q: e.target.value }); });
  $('archived-toggle').addEventListener('click', function (e) {
    e.preventDefault();
    navigate({ archived: filters.archived ? '' : '1', todo: '' });
  });
  window.addEventListener('hashchange', function () { filters = C.parseHash(location.hash); sync(); });
  window.addEventListener('popstate', function () { filters = C.parseHash(location.hash); sync(); });

  // ── Archived view ─────────────────────────────────────────────────────
  function showArchive() {
    $('board').hidden = true;
    $('due-strip').hidden = true;
    $('archive').hidden = false;
    renderFilters();
    if (!archiveRows) {
      $('message').textContent = 'Loading archived TODOs…';
      db.from('brainy_archive_entries').select(D.ARCHIVE_COLUMNS)
        .order('completion_date', { ascending: false }).limit(ARCHIVE_LIMIT)
        .then(function (res) {
          if (res.error) throw new Error(res.error.message);
          archiveRows = (res.data || []).map(D.archiveRowToTodo);
          $('message').textContent = archiveRows.length >= ARCHIVE_LIMIT
            ? 'Only the first ' + ARCHIVE_LIMIT + ' archived TODOs loaded.' : '';
          if (filters.archived) showArchive();
        })
        .catch(function (e) { $('message').textContent = 'Could not load the archive: ' + e.message; });
      return;
    }
    var rows = C.filterTodos(archiveRows, { priority: filters.priority, category: filters.category, q: filters.q });
    $('archive').querySelector('.count').textContent = String(rows.length);
    var list = $('archive').querySelector('.archive-list');
    list.innerHTML = '';
    rows.forEach(function (t) {
      list.appendChild(h('li', { class: 'archive-item', 'data-name': t.name },
        h('a', {
          href: C.hashFor(Object.assign({}, filters, { todo: t.name })),
          onclick: function (e) {
            e.preventDefault();
            // Selecting the name to copy it ends in a click; don't open the drawer then.
            var sel = window.getSelection && window.getSelection();
            if (sel && !sel.isCollapsed && sel.toString()) return;
            navigate({ todo: t.name }, true);
          },
        }, t.name),
        t.completion_date ? h('span', { class: 'muted small' }, ' · done ' + t.completion_date) : null,
        t.summary ? h('div', { class: 'summary' }, t.summary) : null));
    });
    if (!rows.length) list.appendChild(h('li', { class: 'empty muted' }, 'No archived TODOs match.'));
  }

  // ── Details drawer (#todo=<name>) ─────────────────────────────────────
  function renderMarkdown(text) {
    if (typeof marked !== 'undefined' && typeof DOMPurify !== 'undefined') return DOMPurify.sanitize(marked.parse(text));
    return '<pre class="plain-notes">' + escapeHtml(text) + '</pre>';
  }

  function rows(query) {
    return Promise.resolve(query).then(function (res) {
      if (res.error) throw new Error(res.error.message);
      return res.data || [];
    });
  }

  // A live recurring TODO's rule, read fresh (the drawer edits it): { rule }
  // or { error }, so a rule that can't be read doesn't hide the TODO. Null
  // for one-offs.
  function loadRule(t) {
    if (!t.recurrence_id) return Promise.resolve(null);
    return Promise.resolve()
      .then(function () { return rows(db.from('brainy_recurrences').select(D.RULE_DETAIL_COLUMNS).eq('id', t.recurrence_id)); })
      .then(function (r) { return r[0] ? { rule: r[0] } : { error: 'it was not found' }; },
        function (e) { return { error: e.message }; });
  }

  // Resolves to { todo, notes, collateral, rule } or null: the loaded board
  // row, a live TODO outside it, or the newest archive entry with that name.
  function findTodo(name) {
    var live = todos.filter(function (t) { return t.name === name; })[0];
    var found = live ? Promise.resolve(live)
      : rows(db.from('brainy_todos').select(COLUMNS).eq('name', name)).then(function (r) { return r[0] || null; });
    return found.then(function (t) {
      if (t) {
        return Promise.all([
          rows(db.from('brainy_todos').select('id, notes').eq('id', t.id)),
          rows(db.from('brainy_todo_collateral').select('id, filename, content_type, text_content, storage_path').eq('todo_id', t.id)),
          loadRule(t),
        ]).then(function (res) { return { todo: t, notes: (res[0][0] || {}).notes, collateral: res[1], rule: res[2] }; });
      }
      return rows(db.from('brainy_archive_entries').select(D.ARCHIVE_COLUMNS).eq('todo_name', name)
        .order('completion_date', { ascending: false }).limit(1)).then(function (r) {
        if (!r.length) return null;
        var a = D.archiveRowToTodo(r[0]);
        return { todo: a, notes: a.notes, collateral: D.normalizeArchivedCollateral(a.collateralSnapshot) };
      });
    });
  }

  function syncDetail() {
    var name = filters.todo;
    if (!name) { closeDetailQuiet(); return; }
    if (name === shownTodo) return;
    shownTodo = name;
    var token = ++detailToken;
    $('detail').hidden = false;
    $('detail-backdrop').hidden = false;
    $('detail-title').textContent = name;
    var body = $('detail-body');
    body.innerHTML = '';
    body.appendChild(h('p', { class: 'muted' }, 'Loading…'));
    findTodo(name).then(function (found) {
      if (token !== detailToken) return;
      if (!found) {
        body.innerHTML = '';
        body.appendChild(h('p', null, 'TODO "' + name + '" not found (not live, not archived).'));
        return;
      }
      renderDetail(found);
    }).catch(function (e) {
      if (token !== detailToken) return;
      body.innerHTML = '';
      body.appendChild(h('p', { class: 'error' }, 'Could not load this TODO: ' + e.message));
    });
  }

  function renderDetail(found) {
    var t = found.todo;
    var body = $('detail-body');
    body.innerHTML = '';
    body.appendChild(h('div', { class: 'meta detail-meta' },
      h('span', { class: 'badge status' }, t.archived ? 'Archived' + (t.completion_date ? ' ' + t.completion_date : '') : STATUS_LABEL[t.status] || t.status),
      t.priority ? h('span', { class: 'badge prio prio-' + t.priority }, t.priority) : null,
      repeatsBadge(t),
      t.category ? h('span', { class: 'category' }, t.category) : null,
      t.due ? h('span', { class: 'due' }, 'Due ' + t.due) : null,
      t.scheduled_date ? h('span', { class: 'scheduled' }, 'Scheduled ' + t.scheduled_date) : null));
    if (t.summary) body.appendChild(h('p', { class: 'summary' }, t.summary));
    if (found.rule) body.appendChild(renderRule(t, found.rule));
    var extra = h('div');
    extra.innerHTML = (found.notes ? '<div class="card-notes">' + renderMarkdown(found.notes) + '</div>' : '') +
      D.collateralHtml(found.collateral, renderMarkdown, escapeHtml);
    body.appendChild(extra);
    if (!found.notes && !(found.collateral && found.collateral.length)) body.appendChild(h('p', { class: 'muted' }, 'No notes.'));
    loadReferenceIndex(db).then(function (index) { linkifyReferences(body, index); });
    if (db.storage) resolveAttachmentLinks(body, db.storage.from('brainy_files'));
  }

  // ── Repeats section (a live recurring TODO's rule) ───────────────────
  // Shows the rule, edits it through brainy_update_recurrence (the database
  // checks everything and copies template fields onto this TODO), and stops
  // it. After either, the board and the drawer are re-fetched.
  var UNIT_LABEL = { day: 'day(s)', week: 'week(s)', month: 'month(s)', year: 'year(s)' };
  var ANCHOR_LABEL = { completion: 'from completion', fixed: 'fixed schedule' };

  function fact(label, value) {
    return [h('dt', null, label), h('dd', null, value)];
  }

  function renderRule(t, loaded) {
    var rule = loaded.rule;
    var section = h('section', { class: 'rule', 'aria-label': 'Repeats' },
      h('div', { class: 'rule-head' },
        h('h3', null, 'Repeats'),
        rule ? h('span', { class: 'badge rule-status' + (rule.status === 'active' ? '' : ' stopped') },
          rule.status === 'active' ? 'Active' : 'Stopped' + (rule.stopped_at ? ' ' + rule.stopped_at.substring(0, 10) : '')) : null));
    if (!rule) {
      section.appendChild(h('p', { class: 'error' }, 'Could not load its rule: ' + loaded.error));
      return section;
    }
    var none = function () { return h('span', { class: 'muted' }, 'none'); };
    section.appendChild(h('dl', { class: 'rule-facts' },
      fact('Schedule', D.describeSchedule(rule)),
      fact('Shows up', D.describeLead(rule)),
      fact('Until', rule.until || 'No end date'),
      fact('Each new one', [rule.priority, rule.category, rule.summary].filter(Boolean).join(' · ')),
      fact('Area', rule.area || none()),
      fact('Knowledge', rule.knowledge_path
        ? h('a', { class: 'rule-knowledge', href: '../knowledge/#knowledge=' + encodeURIComponent(rule.knowledge_path) }, rule.knowledge_path)
        : none()),
      fact('Notes template', rule.notes_template ? h('pre', { class: 'rule-template' }, rule.notes_template) : none())));
    if (rule.status !== 'active') return section;

    var form = ruleForm(t, rule);
    var confirmBox = stopConfirm(t, rule);
    section.appendChild(h('div', { class: 'rule-actions' },
      h('button', { type: 'button', class: 'rule-edit', 'aria-expanded': 'false', onclick: function (e) {
        form.hidden = !form.hidden;
        e.target.setAttribute('aria-expanded', String(!form.hidden));
        confirmBox.hidden = true;
      } }, 'Edit rule'),
      h('button', { type: 'button', class: 'rule-stop', onclick: function () {
        confirmBox.hidden = false;
        form.hidden = true;
      } }, 'Stop repeating')));
    section.appendChild(confirmBox);
    section.appendChild(form);
    return section;
  }

  // Inline confirmation: stopping can't be undone.
  function stopConfirm(t, rule) {
    var box = h('div', { class: 'rule-confirm', hidden: true, role: 'alertdialog', 'aria-label': 'Stop repeating' },
      h('p', null, 'Stop repeating "' + rule.name + '"? The rule stops for good: a stopped rule can\'t be restarted or deleted. ' +
        'This TODO stays, as a one-off, and finishing it won\'t create another.'));
    var yes = h('button', { type: 'button', class: 'rule-stop-confirm danger', onclick: function () {
      yes.disabled = true;
      stopRule(t, rule).then(function () { yes.disabled = false; });
    } }, 'Stop for good');
    box.appendChild(h('div', { class: 'dialog-buttons' },
      h('button', { type: 'button', class: 'rule-stop-cancel', onclick: function () { box.hidden = true; } }, 'Keep repeating'),
      yes));
    return box;
  }

  function labelled(label, input, help) {
    return h('label', { class: 'rule-field' },
      h('span', { class: 'rule-label' }, label), input,
      help ? h('span', { class: 'rule-help muted' }, help) : null);
  }

  function ruleForm(t, rule) {
    var v = D.ruleFormValues(rule);
    var text = function (name) { return h('input', { type: 'text', name: name, value: v[name], autocomplete: 'off' }); };
    var number = function (name, min) { return h('input', { type: 'number', name: name, min: min, step: '1', inputmode: 'numeric', value: v[name] }); };
    var date = function (name) { return h('input', { type: 'date', name: name, value: v[name] }); };
    var errorEl = h('p', { class: 'rule-error error', hidden: true, role: 'alert' });
    var saveBtn = h('button', { type: 'submit', class: 'rule-save primary' }, 'Save rule');
    var form = h('form', { class: 'rule-form', hidden: true, novalidate: true },
      h('fieldset', null, h('legend', null, 'Schedule'),
        h('div', { class: 'rule-row' },
          labelled('Every', number('every_n', '1')),
          labelled('Unit', h('select', { name: 'unit' }, options(D.UNITS, UNIT_LABEL, v.unit))),
          labelled('Counted', h('select', { name: 'anchor' }, options(D.ANCHORS, ANCHOR_LABEL, v.anchor)))),
        h('p', { class: 'rule-help muted' },
          h('strong', null, 'From completion: '), 'the next one is due that long after you finish this one. ',
          h('strong', null, 'Fixed schedule: '), 'due on a calendar series counted from the first due date, however early or late you finish.'),
        h('div', { class: 'rule-row' },
          labelled('First due', date('first_due'), 'Where a fixed schedule is counted from.'),
          labelled('Shows up (days before due)', number('lead_days', '0'), 'Until then it waits in Scheduled.'),
          labelled('Until', date('until'), 'Empty: no end date.')),
        h('label', { class: 'rule-check' },
          h('input', { type: 'checkbox', name: 'recompute' }),
          h('span', null, 'Recompute this TODO\'s due date now'),
          h('span', { class: 'rule-help muted' },
            'Otherwise schedule changes apply from the next completion. Recomputing re-derives this TODO\'s due date ' +
            '(and whether it waits in Scheduled) from its last completion, or the first due date if it was never done.'))),
      h('fieldset', null, h('legend', null, 'Each new one'),
        labelled('Summary', text('summary')),
        h('div', { class: 'rule-row' },
          labelled('Priority', h('select', { name: 'priority' }, options(C.PRIORITIES, null, v.priority))),
          labelled('Category', text('category'))),
        h('div', { class: 'rule-row' },
          labelled('Area', text('area'), 'Room or zone. Empty clears it.'),
          labelled('Knowledge path', text('knowledge_path'), 'Empty clears it.')),
        labelled('Notes template', h('textarea', { name: 'notes_template', rows: '4', value: v.notes_template }),
          'The notes each new one starts with (this TODO keeps its own).'),
        h('p', { class: 'rule-help muted' }, 'Summary, priority, category, area and knowledge path are copied onto this TODO when you save.')),
      errorEl,
      h('div', { class: 'dialog-buttons' },
        h('button', { type: 'button', class: 'rule-cancel', onclick: function () {
          // Not form.reset(): h() sets values as properties, so reset would blank them.
          D.RULE_FIELDS.forEach(function (f) { form.elements.namedItem(f).value = v[f]; });
          form.elements.namedItem('recompute').checked = false;
          errorEl.hidden = true;
          form.hidden = true;
        } }, 'Cancel'),
        saveBtn));
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var values = {};
      D.RULE_FIELDS.forEach(function (f) { values[f] = form.elements.namedItem(f).value; });
      var recompute = form.elements.namedItem('recompute').checked;
      var diff;
      try { diff = D.ruleChanges(rule, values); } catch (err) {
        errorEl.textContent = err.message;
        errorEl.hidden = false;
        return;
      }
      errorEl.hidden = true;
      if (!Object.keys(diff.changes).length && !recompute) {
        toast('Nothing changed.');
        form.hidden = true;
        return;
      }
      saveBtn.disabled = true;
      saveRule(t, rule, diff.changes, recompute).then(function (err) {
        saveBtn.disabled = false;
        if (err) { errorEl.textContent = err; errorEl.hidden = false; }
      });
    });
    return form;
  }

  // After a rule change the open TODO may differ (summary, due, no rule any
  // more), so re-fetch the board and redraw the drawer.
  function refreshAfterRule() {
    shownTodo = null;
    return load().then(function () { syncDetail(); });
  }

  // Resolves to null once saved, else the error text (the form stays open
  // with the user's edits).
  function saveRule(t, rule, changes, recompute) {
    return Promise.resolve()
      .then(function () {
        return db.rpc('brainy_update_recurrence', { p_name: rule.name, p_changes: changes, p_recompute_open: recompute });
      })
      .then(function (res) {
        if (res.error) throw res.error;
        toast(t.name + ': ' + D.ruleSavedText(changes, recompute));
        return true;
      })
      .catch(function (e) {
        var text = C.errorText(e);
        toast('Rule not saved: ' + text, true);
        return text;
      })
      .then(function (result) { return result === true ? refreshAfterRule().then(function () { return null; }) : result; });
  }

  // The database detaches the open TODO, which becomes a one-off.
  function stopRule(t, rule) {
    return Promise.resolve()
      .then(function () { return db.from('brainy_recurrences').update({ status: 'stopped' }).eq('id', rule.id).select('id, status'); })
      .then(function (res) {
        if (res.error) throw res.error;
        if (!res.data || !res.data.length) throw new Error('the rule was not found');
        toast(t.name + ': stopped repeating; it is a one-off now.');
        return true;
      })
      .catch(function (e) { toast('Not stopped: ' + C.errorText(e), true); return false; })
      .then(function (ok) { if (ok) return refreshAfterRule(); });
  }

  function closeDetailQuiet() {
    shownTodo = null;
    detailToken++;
    $('detail').hidden = true;
    $('detail-backdrop').hidden = true;
  }

  function closeDetail() { if (filters.todo) navigate({ todo: '' }); }

  $('detail-close').addEventListener('click', closeDetail);
  $('detail-backdrop').addEventListener('click', closeDetail);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && filters.todo && $('date-dialog').hidden) closeDetail(); });
  $('detail-body').addEventListener('click', function (e) {
    var header = e.target.closest && e.target.closest('.collateral-toggle');
    if (header) header.parentNode.classList.toggle('collateral-open');
  });
  $('reload-btn').addEventListener('click', function () {
    archiveRows = null;
    shownTodo = null;
    load().then(function () { toast('Reloaded from Brainy'); });
  });

  // ── Boot: mock mode, or Supabase sign-in ──────────────────────────────
  function start(client) {
    db = client;
    $('auth-section').hidden = true;
    $('app').hidden = false;
    // Replace whatever is in the hash (e.g. an OAuth token hash) with our filters.
    history.replaceState(null, '', location.pathname + location.search + C.hashFor(filters));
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
      start(MockClient.createMockClient(BoardFixture.rows(), BoardFixture.mockOptions()));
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
