var db = supabase.createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_PUBLISHABLE_KEY);

var authSection = document.getElementById('auth-section');
var contentSection = document.getElementById('content-section');
var loginBtn = document.getElementById('login-btn');
var logoutBtn = document.getElementById('logout-btn');
var cardsEl = document.getElementById('cards');
var statusMsg = document.getElementById('status-msg');
var searchEl = document.getElementById('text-search');

// Row cap for a single load. Search is client-side over the loaded rows, so a
// cap smaller than the store hides real matches — at 50 rows an unfiltered
// "All" load silently dropped everything older, and no amount of typing could
// surface it. If a load ever does hit this cap, say so rather than truncating
// in silence.
//
// Captures never drain: `capture process` only stamps processed_at, and
// nothing but an explicit delete removes a row — so All and Processed grow
// without bound and take the large cap.
var CAPTURE_LIMIT = 5000;
var SEARCH_FIELDS = ['text'];

var _processedFilter = 'unprocessed';
var _atLimit = 0; // rows returned by the last load IF it came back full, else 0
var _captures = [];
var _deepLinkCaptureId = getDeepLink('capture');

// Captures longer than this (chars) render collapsed with a Show more toggle.
var COLLAPSE_THRESHOLD = 300;

// Render the loaded rows through the search box, so a reload triggered by a
// filter switch (or a delete) keeps honouring whatever the user has typed.
function renderFiltered() {
  renderCaptures(filterItems(_captures, SEARCH_FIELDS, searchEl ? searchEl.value : ''));
}

function showStatus(message, className) {
  statusMsg.textContent = message;
  statusMsg.className = className;
}

var _loadedUserId = null;
db.auth.onAuthStateChange(function (event, session) {
  if (session) {
    authSection.style.display = 'none';
    contentSection.style.display = 'block';
    if (session.user && session.user.id !== _loadedUserId) {
      _loadedUserId = session.user.id;
      loadCaptures();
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

// Filter pill handler
var processedGroup = document.getElementById('processed-filter');
processedGroup.addEventListener('click', function (e) {
  if (!e.target.classList.contains('pill')) return;
  var pills = processedGroup.querySelectorAll('.pill');
  for (var i = 0; i < pills.length; i++) pills[i].classList.remove('active');
  e.target.classList.add('active');
  _processedFilter = e.target.getAttribute('data-value');
  loadCaptures();
});

// Expand/collapse long capture text, and delete (event delegation on the cards container).
cardsEl.addEventListener('click', function (e) {
  var btn = e.target;
  if (!btn.classList) return;

  if (btn.classList.contains('expand-toggle')) {
    var textEl = btn.previousElementSibling;
    if (!textEl) return;
    var expanded = btn.getAttribute('data-expanded') === 'true';
    if (expanded) {
      textEl.classList.add('collapsed');
      btn.setAttribute('data-expanded', 'false');
      btn.textContent = 'Show more';
    } else {
      textEl.classList.remove('collapsed');
      btn.setAttribute('data-expanded', 'true');
      btn.textContent = 'Show less';
    }
    return;
  }

  if (btn.classList.contains('delete-btn')) {
    var id = btn.getAttribute('data-capture-id');
    if (!id) return;
    if (!window.confirm('Delete this capture? This cannot be undone.')) return;
    handleDeleteCapture(id, btn);
  }
});

function handleDeleteCapture(id, btn) {
  btn.disabled = true;
  deleteCapture(id).then(function () {
    _captures = _captures.filter(function (c) { return String(c.id) !== id; });
    renderFiltered();
    showStatus('Capture deleted.', 'status-success');
  }).catch(function (err) {
    btn.disabled = false;
    showStatus('Failed to delete: ' + (err && err.message ? err.message : err), 'status-error');
  });
}

function deleteCapture(id) {
  var capture = null;
  for (var i = 0; i < _captures.length; i++) {
    if (String(_captures[i].id) === id) { capture = _captures[i]; break; }
  }
  var media = (capture && capture.brainy_capture_media) || [];
  var paths = [];
  for (var i = 0; i < media.length; i++) {
    if (media[i].storage_path) paths.push(media[i].storage_path);
  }

  var removeStep = paths.length
    ? db.storage.from('brainy_files').remove(paths)
    : Promise.resolve({ error: null });

  return removeStep.then(function (removeResult) {
    if (removeResult.error) throw removeResult.error;
    return db.from('brainy_captures').delete().eq('id', id);
  }).then(function (deleteResult) {
    if (deleteResult.error) throw deleteResult.error;
  });
}

function loadCaptures() {
  var query = db.from('brainy_captures')
    .select('*, brainy_capture_media(filename, content_type, storage_path)')
    .order('created_at', { ascending: false })
    .limit(CAPTURE_LIMIT);

  if (_processedFilter === 'processed') query = query.not('processed_at', 'is', null);
  if (_processedFilter === 'unprocessed') query = query.is('processed_at', null);

  query.then(function (result) {
    if (result.error) {
      showStatus('Failed to load: ' + result.error.message, 'status-error');
      return;
    }
    _captures = result.data || [];
    _atLimit = _captures.length >= CAPTURE_LIMIT ? CAPTURE_LIMIT : 0;
    renderFiltered();
    handleDeepLink();
  });
}

// On first load, highlight and scroll to the capture named in the URL hash
// (#capture=<id>). If it isn't in the current filter's results (e.g. a
// processed capture while the default filter is "unprocessed"), fetch it by
// id and show it on top.
function handleDeepLink() {
  if (!_deepLinkCaptureId) return;
  var id = _deepLinkCaptureId;

  for (var i = 0; i < _captures.length; i++) {
    if (String(_captures[i].id) === id) {
      _deepLinkCaptureId = null;
      scrollToCapture(id);
      return;
    }
  }

  db.from('brainy_captures')
    .select('*, brainy_capture_media(filename, content_type, storage_path)')
    .eq('id', id)
    .then(function (result) {
      var rows = (!result.error && result.data) || [];
      if (rows.length) {
        _captures = [rows[0]].concat(_captures);
        // Deep links resolve on first load, while the search box is empty.
        renderFiltered();
        scrollToCapture(id);
      }
      _deepLinkCaptureId = null;
    });
}

function scrollToCapture(id) {
  // Compare attributes rather than build a selector from the hash value.
  var cards = cardsEl.querySelectorAll('[data-capture-id]');
  for (var i = 0; i < cards.length; i++) {
    if (cards[i].getAttribute('data-capture-id') === String(id)) {
      if (cards[i].scrollIntoView) cards[i].scrollIntoView();
      return;
    }
  }
}

if (searchEl) {
  setupLiveSearch(searchEl, function () { return _captures; }, SEARCH_FIELDS, renderCaptures);
}

function getSignedUrl(storagePath) {
  return db.storage.from('brainy_files').createSignedUrl(storagePath, 3600)
    .then(function (result) {
      return result.data ? result.data.signedUrl : null;
    });
}

function renderCaptures(captures) {
  var limitNote = _atLimit
    ? '<div class="limit-warning">' +
        '<span class="limit-warning-icon" aria-hidden="true">⚠️</span>' +
      '<span><strong>Incomplete list.</strong> Only the first ' + _atLimit + ' captures' +
      ' loaded — there are more, and the search box cannot see them. Narrow the filters to trust what you see.</span>' +
      '</div>'
    : '';

  if (!captures || captures.length === 0) {
    cardsEl.innerHTML = limitNote + '<div class="empty-state">No captures found.</div>';
    return;
  }

  var html = limitNote;
  for (var i = 0; i < captures.length; i++) {
    var c = captures[i];
    var media = c.brainy_capture_media || [];
    var processedClass = c.processed_at ? 'badge-processed' : 'badge-unprocessed';
    var processedLabel = c.processed_at ? 'Processed' : 'Unprocessed';
    var isTarget = _deepLinkCaptureId !== null && String(c.id) === _deepLinkCaptureId;

    var textHtml = '';
    if (c.text) {
      var isLong = c.text.length > COLLAPSE_THRESHOLD;
      // The deep-linked capture renders with its full text visible.
      var collapsed = isLong && !isTarget;
      var textClass = collapsed ? 'card-text collapsed' : 'card-text';
      textHtml = '<div class="' + textClass + '">' + escapeHtml(c.text) + '</div>' +
        (isLong
          ? '<button type="button" class="expand-toggle" data-expanded="' + (collapsed ? 'false' : 'true') + '">' +
            (collapsed ? 'Show more' : 'Show less') + '</button>'
          : '');
    }

    // id matches the URL fragment (#capture=<id>) so cards are native anchor targets
    html += '<div class="card' + (isTarget ? ' card-highlight' : '') + '" id="capture=' + escapeHtml(String(c.id)) + '" data-capture-id="' + escapeHtml(String(c.id)) + '">' +
      textHtml +
      (media.length > 0 ? '<div class="card-media" data-capture="' + i + '">' + renderMediaPlaceholders(media) + '</div>' : '') +
      '<div class="card-meta">' +
        '<span class="' + processedClass + '">' + processedLabel + '</span>' +
        (media.length > 0 ? '<span>' + media.length + ' file' + (media.length > 1 ? 's' : '') + '</span>' : '') +
        '<span>' + escapeHtml(formatDate(c.created_at)) + '</span>' +
        '<button type="button" class="delete-btn" data-capture-id="' + escapeHtml(String(c.id)) + '">Delete</button>' +
      '</div>' +
    '</div>';
  }
  cardsEl.innerHTML = html;

  // Load signed URLs for media
  for (var j = 0; j < captures.length; j++) {
    var mediaItems = captures[j].brainy_capture_media || [];
    if (mediaItems.length > 0) {
      loadMediaUrls(j, mediaItems);
    }
  }
}

function renderMediaPlaceholders(media) {
  var html = '';
  for (var i = 0; i < media.length; i++) {
    var m = media[i];
    if (m.content_type && m.content_type.match(/^image\//)) {
      html += '<span class="media-file" data-path="' + escapeHtml(m.storage_path) + '" data-type="image">' + escapeHtml(m.filename) + '</span>';
    } else {
      html += '<span class="media-file" data-path="' + escapeHtml(m.storage_path) + '">' + escapeHtml(m.filename) + '</span>';
    }
  }
  return html;
}

function loadMediaUrls(captureIndex, mediaItems) {
  var container = document.querySelector('[data-capture="' + captureIndex + '"]');
  if (!container) return;

  for (var i = 0; i < mediaItems.length; i++) {
    (function (idx, item) {
      if (isHtmlAttachment(item.filename, item.content_type)) {
        var el = container.children[idx];
        if (!el) return;
        var a = document.createElement('a');
        a.className = 'media-file';
        a.href = attachmentViewerHref(item.storage_path, item.filename);
        a.target = '_blank';
        a.textContent = item.filename;
        el.parentNode.replaceChild(a, el);
        return;
      }
      getSignedUrl(item.storage_path).then(function (url) {
        if (!url) return;
        var el = container.children[idx];
        if (!el) return;

        if (item.content_type && item.content_type.match(/^image\//)) {
          var img = document.createElement('img');
          img.className = 'media-thumb';
          img.src = url;
          img.alt = item.filename;
          img.addEventListener('click', function () { window.open(url, '_blank'); });
          el.parentNode.replaceChild(img, el);
        } else {
          var a = document.createElement('a');
          a.className = 'media-file';
          a.href = url;
          a.target = '_blank';
          a.textContent = item.filename;
          el.parentNode.replaceChild(a, el);
        }
      });
    })(i, mediaItems[i]);
  }
}
