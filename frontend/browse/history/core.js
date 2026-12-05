// Pure logic for the History page (browse/history/) and the knowledge page's
// History section: the filter hash, filtering and sorting events, money and
// payment labels, and matching events to a knowledge entry by name. No DOM, no
// Supabase.
(function (root) {
  var DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
  var HASH_KEYS = ['kind', 'vendor', 'asset', 'q', 'since', 'event'];
  // Explicit, so a renamed column fails loudly instead of silently vanishing.
  var EVENT_COLUMNS = 'id, kind, occurred_on, title, notes, vendor, asset, knowledge_path, recurrence_id, ' +
    'amount, reference, paid_on, paid_amount, payment_ref, details, source, source_ref, storage_path, created_at';
  // Names shorter than this never match an entry ("Co", "AC").
  var MIN_NAME = 3;

  function isValidDate(s) {
    var m = DATE_RE.exec(s || '');
    if (!m) return false;
    var d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
  }

  function cmp(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

  function parseHash(hash) {
    var out = { kind: '', vendor: '', asset: '', q: '', since: '', event: '' };
    (hash || '').replace(/^#/, '').split('&').forEach(function (part) {
      if (!part) return;
      var i = part.indexOf('=');
      if (i === -1) return;
      var key = part.substring(0, i);
      if (HASH_KEYS.indexOf(key) === -1) return;
      var value;
      try { value = decodeURIComponent(part.substring(i + 1).replace(/\+/g, ' ')); } catch (e) { return; }
      out[key] = value;
    });
    if (out.since && !isValidDate(out.since)) out.since = '';
    return out;
  }

  function hashFor(f) {
    f = f || {};
    var parts = [];
    HASH_KEYS.forEach(function (k) {
      var v = (f[k] || '').trim();
      if (v) parts.push(k + '=' + encodeURIComponent(v));
    });
    return parts.length ? '#' + parts.join('&') : '';
  }

  function contains(value, needle) {
    return String(value || '').toLowerCase().indexOf(needle) !== -1;
  }

  // Same rules as `event list`: kind exact, vendor/asset part of the name
  // (case-insensitive), since inclusive. q also looks in title, notes and
  // reference.
  function filterEvents(events, f) {
    f = f || {};
    var vendor = (f.vendor || '').trim().toLowerCase();
    var asset = (f.asset || '').trim().toLowerCase();
    var q = (f.q || '').trim().toLowerCase();
    return (events || []).filter(function (e) {
      if (f.kind && e.kind !== f.kind) return false;
      if (vendor && !contains(e.vendor, vendor)) return false;
      if (asset && !contains(e.asset, asset)) return false;
      if (f.since && !(e.occurred_on >= f.since)) return false;
      if (q && !contains([e.title, e.notes, e.vendor, e.asset, e.reference].join('\n'), q)) return false;
      return true;
    });
  }

  function sortEvents(events) {
    return (events || []).slice().sort(function (a, b) {
      return cmp(b.occurred_on || '', a.occurred_on || '') || cmp(b.created_at || '', a.created_at || '');
    });
  }

  // 1232.16 -> "$1,232.16", -12.5 -> "−$12.50", null -> "". Number(), not
  // escapeHtml(): escapeHtml(0) is "".
  function formatAmount(n) {
    if (n === null || n === undefined || n === '') return '';
    var x = Number(n);
    if (!isFinite(x)) return '';
    var fixed = Math.abs(x).toFixed(2);
    var whole = fixed.slice(0, -3).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (x < 0 ? '−' : '') + '$' + whole + fixed.slice(-3);
  }

  // Paid once paid_on is set. Only a job with a charge (amount > 0) shows as
  // unpaid: that's an invoice to chase. Purchases are usually paid on the
  // spot, so a missing paid_on there means "not recorded", not "owed".
  function paymentState(e) {
    if (e.paid_on) {
      var parts = ['Paid ' + e.paid_on];
      if (e.paid_amount !== null && e.paid_amount !== undefined) parts.push(formatAmount(e.paid_amount));
      if (e.payment_ref) parts.push('ref ' + e.payment_ref);
      return { state: 'paid', text: parts.join(' · ') };
    }
    if (e.kind === 'job' && Number(e.amount) > 0) return { state: 'unpaid', text: 'Unpaid' };
    return null;
  }

  // A date column as written: new Date('2030-11-20') is UTC midnight, which
  // shows the previous day west of UTC.
  function formatDay(iso) {
    var s = String(iso || '').substring(0, 10);
    return isValidDate(s) ? s : '';
  }

  function norm(s) {
    return String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  }

  // The first "# " heading outside fenced code blocks (``` or ~~~).
  function firstH1(content) {
    var fence = null;
    var lines = String(content || '').split('\n');
    for (var i = 0; i < lines.length; i++) {
      var f = /^ {0,3}(`{3,}|~{3,})/.exec(lines[i]);
      if (f) {
        if (!fence) fence = f[1];
        else if (f[1].charAt(0) === fence.charAt(0) && f[1].length >= fence.length) fence = null;
        continue;
      }
      if (fence) continue;
      var m = /^#[ \t]+(.+)$/.exec(lines[i]);
      if (m) return m[1];
    }
    return null;
  }

  // The names a knowledge entry goes by: its first H1 and its file name.
  function entryNames(path, content) {
    var names = [];
    var h1 = firstH1(content);
    if (h1) names.push(norm(h1));
    var slug = String(path || '').split('/').pop().replace(/\.md$/i, '');
    names.push(norm(slug));
    return names.filter(function (n, i) { return n && names.indexOf(n) === i; });
  }

  // True when the event's vendor or asset is the entry's name or a run of
  // whole words inside it (ignoring plural s) ("Demo Plumbing" in "The Demo Plumbing Co LLC").
  // Plain string search: never a regex built from the data.
  // Plurals match singulars: a trailing "s" is dropped from words over 3
  // letters, except "ss" ("glass", "business"). Applied to both sides.
  function singular(name) {
    return name.split(' ').map(function (w) {
      return w.length > 3 && /[^s]s$/.test(w) ? w.slice(0, -1) : w;
    }).join(' ');
  }

  function eventMatchesEntry(e, names) {
    var keys = (names || []).map(singular);
    return [e.vendor, e.asset].some(function (value) {
      var v = norm(value);
      if (v.length < MIN_NAME) return false;
      v = singular(v);
      return keys.some(function (n) { return (' ' + n + ' ').indexOf(' ' + v + ' ') !== -1; });
    });
  }

  var api = {
    HASH_KEYS: HASH_KEYS,
    EVENT_COLUMNS: EVENT_COLUMNS,
    isValidDate: isValidDate,
    parseHash: parseHash,
    hashFor: hashFor,
    filterEvents: filterEvents,
    sortEvents: sortEvents,
    formatAmount: formatAmount,
    paymentState: paymentState,
    formatDay: formatDay,
    entryNames: entryNames,
    eventMatchesEntry: eventMatchesEntry,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HistoryCore = api;
})(this);
