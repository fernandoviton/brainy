var db = supabase.createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_PUBLISHABLE_KEY);

var authSection = document.getElementById('auth-section');
var contentSection = document.getElementById('content-section');
var loginBtn = document.getElementById('login-btn');
var logoutBtn = document.getElementById('logout-btn');
var cardsEl = document.getElementById('cards');
var statusMsg = document.getElementById('status-msg');
var searchEl = document.getElementById('text-search');

// Knowledge only ever grows — `knowledge upsert` is the only write and there
// is no delete command — so it takes the unbounded-store cap.
var KNOWLEDGE_LIMIT = 5000;
var _deepLinkPath = getDeepLink('knowledge');
var _items = [];
var _atLimit = 0; // rows returned by the last load IF it came back full, else 0
var _itemsByPath = {};
var _detailCache = {};
var _attachmentCache = {};

// Events, for the History section on entries they name (HistoryCore in
// ../history/core.js matches them). Loaded once per sign-in; capped like the
// History page.
var EVENT_LIMIT = 5000;
var EVENT_INDEX_COLUMNS = 'id, kind, occurred_on, title, vendor, asset, amount, paid_on, created_at';
var _eventIndexPromise = null;

function showStatus(message, className) {
  statusMsg.textContent = message;
  statusMsg.className = className;
}

function renderMarkdown(text) {
  if (typeof marked !== 'undefined' && typeof DOMPurify !== 'undefined') {
    return DOMPurify.sanitize(marked.parse(text));
  }
  return escapeHtml(text);
}

var _loadedUserId = null;
db.auth.onAuthStateChange(function (event, session) {
  if (session) {
    authSection.style.display = 'none';
    contentSection.style.display = 'block';
    if (session.user && session.user.id !== _loadedUserId) {
      _loadedUserId = session.user.id;
      loadKnowledge();
    }
  } else {
    _loadedUserId = null;
    authSection.style.display = 'block';
    contentSection.style.display = 'none';
  }
});

loginBtn.addEventListener('click', function () {
  db.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: window.location.origin + window.location.pathname },
  });
});

logoutBtn.addEventListener('click', function () {
  // 'local' ends only this browser's session. The default, 'global', revokes
  // every refresh token for the user — including the CLI's in .env.
  db.auth.signOut({ scope: 'local' });
});

if (searchEl) {
  setupLiveSearch(searchEl, function () { return _items; }, ['path', 'topic', 'summary'], renderKnowledge);
}

function loadKnowledge() {
  if (searchEl) searchEl.value = '';
  var query = db.from('brainy_knowledge')
    .select('id, path, topic, summary, updated_at')
    .order('path')
    .limit(KNOWLEDGE_LIMIT);

  query.then(function (result) {
    if (result.error) {
      showStatus('Failed to load: ' + result.error.message, 'status-error');
      return;
    }
    _items = result.data || [];
    _atLimit = _items.length >= KNOWLEDGE_LIMIT ? KNOWLEDGE_LIMIT : 0;
    _itemsByPath = {};
    for (var i = 0; i < _items.length; i++) _itemsByPath[_items[i].path] = _items[i];
    _detailCache = {};
    _attachmentCache = {};
    _eventIndexPromise = null;
    renderKnowledge(_items);
    handleDeepLink();
  });
}

// Expand and scroll to the entry named in the URL hash (#knowledge=<path>), on
// first load and when a cross-reference link changes the hash. All entries are
// loaded up front, so no fallback fetch is needed.
function handleDeepLink() {
  if (!_deepLinkPath) return;
  var item = _itemsByPath[_deepLinkPath];
  _deepLinkPath = null;
  if (!item) return;

  var card = findCard(item.path);
  if (!card) return;
  card.classList.add('card-expanded');
  ensureDetail(card, item);
  if (card.scrollIntoView) card.scrollIntoView();
}

// Compare attributes rather than build a [data-knowledge-path="..."] selector:
// a path containing " or \ would make that selector throw or miss.
function findCard(path) {
  var cards = cardsEl.querySelectorAll('[data-knowledge-path]');
  for (var i = 0; i < cards.length; i++) {
    if (cards[i].getAttribute('data-knowledge-path') === path) return cards[i];
  }
  return null;
}

// Cross-reference links to another entry only change the hash on this page.
if (window.addEventListener) {
  window.addEventListener('hashchange', function () {
    var path = getDeepLink('knowledge');
    if (!path) return;
    if (searchEl && searchEl.value) {
      searchEl.value = '';
      renderKnowledge(_items);
    }
    _deepLinkPath = path;
    handleDeepLink();
  });
}

function renderPathBreadcrumb(path) {
  var parts = path.split('/');
  var html = '';
  for (var i = 0; i < parts.length; i++) {
    if (i > 0) html += '<span class="path-separator">/</span>';
    html += '<span class="path-segment">' + escapeHtml(parts[i]) + '</span>';
  }
  return html;
}

function groupByTopLevel(items) {
  if (!items || items.length === 0) return [];
  var groups = [];
  var groupMap = {};
  for (var i = 0; i < items.length; i++) {
    var parts = items[i].path.split('/');
    var key = parts.length > 1 ? parts[0] : 'Other';
    if (groupMap[key] === undefined) {
      groupMap[key] = groups.length;
      groups.push({ group: key, items: [] });
    }
    groups[groupMap[key]].items.push(items[i]);
  }
  return groups;
}

function renderKnowledge(items) {
  if (!items || items.length === 0) {
    cardsEl.innerHTML = '<div class="empty-state">No knowledge entries found.</div>';
    return;
  }

  var groups = groupByTopLevel(items);
  var html = '';
  if (_atLimit) {
    html += '<div class="limit-warning">' +
      '<span class="limit-warning-icon" aria-hidden="true">⚠️</span>' +
      '<span><strong>Incomplete list.</strong> Only the first ' + _atLimit + ' entries' +
      ' loaded — there are more, and the search box cannot see them. Narrow the filters to trust what you see.</span>' +
      '</div>';
  }
  for (var g = 0; g < groups.length; g++) {
    var group = groups[g];
    var label = group.group.charAt(0).toUpperCase() + group.group.slice(1);
    html += '<div class="section-group">';
    html += '<h2 class="section-heading">' + escapeHtml(label) + '</h2>';
    for (var i = 0; i < group.items.length; i++) {
      var k = group.items[i];
      // id matches the URL fragment (#knowledge=<path>) so cards are native anchor targets
      html += '<div class="card" id="knowledge=' + escapeHtml(k.path) + '" data-knowledge-path="' + escapeHtml(k.path) + '">' +
        '<div class="card-header">' +
          '<button class="card-toggle" aria-label="Expand">&#x25B6;</button>' +
          '<span class="card-path">' + renderPathBreadcrumb(k.path) + '</span>' +
        '</div>' +
        (k.topic ? '<div class="card-topic">' + escapeHtml(k.topic) + '</div>' : '') +
        (k.summary ? '<div class="card-summary">' + escapeHtml(truncate(k.summary, 200)) + '</div>' : '') +
        '<div class="card-meta">' +
          '<span>' + escapeHtml(formatDate(k.updated_at)) + '</span>' +
        '</div>' +
      '</div>';
    }
    html += '</div>';
  }
  cardsEl.innerHTML = html;
}

// Expand/collapse via event delegation
cardsEl.addEventListener('click', function (e) {
  var toggle = e.target;
  if (!toggle.classList.contains('card-toggle')) return;

  var card = toggle.closest('.card');
  if (!card) return;

  var path = card.getAttribute('data-knowledge-path');
  var item = _itemsByPath[path];
  if (!item) return;

  var expanded = card.classList.toggle('card-expanded');
  setDeepLink('knowledge', expanded ? item.path : null);
  if (!expanded) return;

  ensureDetail(card, item);
});

// Build the detail div (content + attachments) unless the card already has one.
function ensureDetail(card, item) {
  var detail = card.querySelector('.card-detail');
  if (detail) return;

  detail = document.createElement('div');
  detail.className = 'card-detail';
  detail.innerHTML = '<div class="detail-loading">Loading\u2026</div>';
  card.appendChild(detail);

  loadDetail(item, detail);
}

function loadDetail(item, detailEl) {
  if (_detailCache[item.path] !== undefined) {
    renderDetail(_detailCache[item.path], detailEl, item);
    loadAttachments(item.id, detailEl);
    return;
  }

  db.from('brainy_knowledge')
    .select('id, content')
    .eq('id', item.id)
    .then(function (result) {
      var row = (!result.error && result.data && result.data[0]) ? result.data[0] : {};
      _detailCache[item.path] = row;
      renderDetail(row, detailEl, item);
      loadAttachments(item.id, detailEl);
    });
}

function renderDetail(row, detailEl, item) {
  var html = '';
  if (row.content) {
    html += '<div class="card-content">' + renderMarkdown(row.content) + '</div>';
  } else {
    html += '<div class="detail-empty">No content.</div>';
  }
  detailEl.innerHTML = html;
  // Filled by renderHistory when events name this entry, so the section sits
  // right after the content whichever query answers first.
  var historySlot = document.createElement('div');
  historySlot.className = 'card-history-slot';
  detailEl.appendChild(historySlot);
  loadReferenceIndex(db).then(function (index) { linkifyReferences(detailEl, index); });
  renderHistory(item, row, historySlot);
}

// Resolves to every event (newest first), or [] if they can't be read (e.g.
// before setup.sql has created brainy_events): the section just doesn't show.
// Only a success is cached, so a transient error is retried on the next expand.
function loadEventIndex() {
  if (_eventIndexPromise) return _eventIndexPromise;
  var resolve;
  var promise = new Promise(function (r) { resolve = r; });
  _eventIndexPromise = promise;
  function failed() {
    if (_eventIndexPromise === promise) _eventIndexPromise = null;
    resolve([]);
  }
  try {
    db.from('brainy_events')
      .select(EVENT_INDEX_COLUMNS)
      .order('occurred_on', { ascending: false })
      .limit(EVENT_LIMIT)
      .then(function (result) {
        if (!result || result.error) failed();
        else resolve(result.data || []);
      }, failed);
  } catch (e) {
    failed();
  }
  return promise;
}

// The events whose vendor or asset is this entry's name (its H1 or file
// name, or a run of whole words in them), one line each, linking to the
// History page.
function renderHistory(item, row, slotEl) {
  if (!item || !slotEl || typeof HistoryCore === 'undefined') return;
  var names = HistoryCore.entryNames(item.path, row.content);
  loadEventIndex().then(function (events) {
    var matches = HistoryCore.sortEvents(events.filter(function (e) {
      return HistoryCore.eventMatchesEntry(e, names);
    }));
    if (!matches.length) return;
    var html = '<section class="card-history"><h3>History</h3><ul>';
    for (var i = 0; i < matches.length; i++) {
      var e = matches[i];
      var pay = HistoryCore.paymentState(e);
      var amount = HistoryCore.formatAmount(e.amount);
      var who = [e.vendor, e.asset].filter(Boolean).join(' \u00b7 ');
      html += '<li><a class="history-link" href="../history/#event=' + escapeHtml(encodeURIComponent(e.id)) + '">' +
        '<span class="history-date">' + escapeHtml(HistoryCore.formatDay(e.occurred_on)) + '</span> ' +
        '<span class="history-kind">' + escapeHtml(e.kind) + '</span> ' +
        '<span class="history-title">' + escapeHtml(e.title) + '</span>' +
        (who ? ' <span class="history-who">' + escapeHtml(who) + '</span>' : '') +
        (amount ? ' <span class="history-amount">' + escapeHtml(amount) + '</span>' : '') +
        (pay ? ' <span class="history-pay history-' + pay.state + '">' + escapeHtml(pay.text) + '</span>' : '') +
        '</a></li>';
    }
    html += '</ul></section>';
    slotEl.innerHTML = html;
  });
}

function loadAttachments(knowledgeId, detailEl) {
  if (_attachmentCache[knowledgeId] !== undefined) {
    renderAttachments(_attachmentCache[knowledgeId], detailEl);
    return;
  }

  db.from('brainy_knowledge_attachments')
    .select('id, filename, storage_path')
    .eq('knowledge_id', knowledgeId)
    .then(function (result) {
      var items = (result.error ? [] : result.data) || [];
      _attachmentCache[knowledgeId] = items;
      renderAttachments(items, detailEl);
    });
}

function renderAttachments(items, detailEl) {
  if (!items || items.length === 0) return;

  var html = '';
  for (var i = 0; i < items.length; i++) {
    var item = items[i];
    if (item.storage_path) {
      html += '<div class="collateral-box collateral-box-link">' +
        '<span class="collateral-file-link" data-storage-path="' + escapeHtml(item.storage_path) + '">' +
          escapeHtml(item.filename) +
        '</span>' +
      '</div>';
    }
  }
  // Append, don't `detailEl.innerHTML +=`: that re-creates the whole detail
  // and orphans anything still being filled in (the History section).
  var block = document.createElement('div');
  block.className = 'card-attachments';
  block.innerHTML = html;
  detailEl.appendChild(block);

  resolveAttachmentLinks(block, db.storage.from('brainy_files'));
}
