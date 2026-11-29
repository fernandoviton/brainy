// Pure helpers for the TODO detail drawer: archive rows, archived collateral
// snapshots, the markup for a TODO's attachments, and a recurring TODO's rule
// (describing it, and turning the Edit rule form into the changes for
// brainy_update_recurrence). Rendering functions are passed in (markdown,
// escaping) so this stays testable without a DOM.
(function (root) {
  var C = root.BoardCore || (typeof require !== 'undefined' ? require('./core') : null);
  // `todo archive` copies the row into brainy_archive_entries (with snapshots
  // of the TODO and its collateral) and deletes the live row.
  var ARCHIVE_COLUMNS = 'id, todo_name, completion_date, year_month, summary_text, todo_snapshot, collateral_snapshot';

  function archiveRowToTodo(r) {
    var snap = r.todo_snapshot || {};
    var summary = r.summary_text || '';
    return {
      id: r.id,
      name: r.todo_name,
      status: 'archived',
      priority: snap.priority || null,
      category: snap.category || null,
      summary: summary.split(/\n\n/)[0],
      notes: summary,
      completion_date: r.completion_date || null,
      archived: true,
      collateralSnapshot: r.collateral_snapshot || null,
    };
  }

  // Old archive entries stored collateral as bare filenames (content lost).
  function normalizeArchivedCollateral(snap) {
    if (!snap || !snap.length) return [];
    return snap.map(function (entry) {
      if (typeof entry === 'string') {
        return { filename: entry, content_type: null, storage_path: null, text_content: null, legacy: true };
      }
      return entry;
    });
  }

  // Text attachments render inline in a collapsible box (markdown for .md or a
  // markdown content type); files become [data-storage-path] placeholders that
  // utils.js resolveAttachmentLinks() turns into links.
  function collateralHtml(items, renderMarkdown, escapeHtml) {
    if (!items || !items.length) return '';
    var html = '<div class="card-collateral">';
    items.forEach(function (item) {
      if (item.text_content) {
        var isMd = (item.content_type && /markdown/.test(item.content_type)) || (item.filename && /\.md$/i.test(item.filename));
        var content = isMd ? renderMarkdown(item.text_content) : '<pre>' + escapeHtml(item.text_content) + '</pre>';
        html += '<div class="collateral-box">' +
          '<div class="collateral-box-header collateral-toggle">' +
            '<span class="collateral-chevron">&#x25B6;</span>' +
            '<span class="collateral-box-filename">' + escapeHtml(item.filename) + '</span>' +
          '</div>' +
          '<div class="collateral-box-body">' + content + '</div>' +
        '</div>';
      } else if (item.storage_path) {
        html += '<div class="collateral-box collateral-box-link">' +
          '<span class="collateral-file-link" data-storage-path="' + escapeHtml(item.storage_path) + '"' +
            (item.content_type ? ' data-content-type="' + escapeHtml(item.content_type) + '"' : '') + '>' +
            escapeHtml(item.filename) +
          '</span>' +
        '</div>';
      } else if (item.legacy) {
        html += '<div class="collateral-box collateral-box-link">' +
          '<span class="collateral-file-link">' + escapeHtml(item.filename) + '</span>' +
          '<span class="archived-empty-note"> (content not preserved)</span>' +
        '</div>';
      }
    });
    return html + '</div>';
  }

  // ── Recurring TODOs: the rule behind the drawer's "Repeats" section ─────
  // Every field the Edit rule form can change, as allowed by
  // brainy_update_recurrence (name and status can't be changed there).
  var RULE_FIELDS = ['summary', 'priority', 'category', 'area', 'knowledge_path', 'notes_template',
    'every_n', 'unit', 'anchor', 'lead_days', 'first_due', 'until'];
  var RULE_DETAIL_COLUMNS = 'id, name, ' + RULE_FIELDS.join(', ') + ', status, stopped_at';
  // Schedule edits apply from the next completion unless recomputed now.
  var SCHEDULE_FIELDS = ['every_n', 'unit', 'anchor', 'lead_days', 'first_due', 'until'];
  // Template edits the database copies onto the open TODO at once.
  var COPIED_FIELDS = ['summary', 'priority', 'category', 'area', 'knowledge_path'];
  var CLEARABLE = ['summary', 'area', 'knowledge_path', 'notes_template', 'until'];
  var UNITS = ['day', 'week', 'month', 'year'];
  var ANCHORS = ['completion', 'fixed'];
  var FIELD_LABEL = {
    every_n: 'every', lead_days: 'shows up', first_due: 'first due',
    knowledge_path: 'knowledge path', notes_template: 'notes template',
  };

  function describeSchedule(rule) {
    var every = C.repeatsLabel(rule);
    every = every.charAt(0).toUpperCase() + every.substring(1);
    return every + (rule.anchor === 'completion' ? ', from completion' : ', fixed schedule from ' + rule.first_due);
  }

  function describeLead(rule) {
    var n = Number(rule.lead_days);
    if (!n) return 'on the day it is due';
    return n + (n === 1 ? ' day' : ' days') + ' before it is due';
  }

  function ruleFormValues(rule) {
    var out = {};
    RULE_FIELDS.forEach(function (f) {
      var v = rule[f];
      out[f] = v === null || v === undefined ? '' : String(v);
    });
    return out;
  }

  function wholeNumber(value, min, message) {
    var s = String(value === undefined || value === null ? '' : value).trim();
    if (!/^\d+$/.test(s) || Number(s) < min) throw new Error(message);
    return Number(s);
  }

  // One form value, checked and typed as the database stores it.
  function parseField(f, raw) {
    var s = String(raw === undefined || raw === null ? '' : raw);
    switch (f) {
      case 'every_n': return wholeNumber(s, 1, 'Every must be a whole number, 1 or more.');
      case 'lead_days': return wholeNumber(s, 0, 'Shows up must be a whole number of days, 0 or more.');
      case 'unit':
        if (UNITS.indexOf(s) === -1) throw new Error('Unknown unit: ' + s);
        return s;
      case 'anchor':
        if (ANCHORS.indexOf(s) === -1) throw new Error('Unknown anchor: ' + s);
        return s;
      case 'priority':
        if (C.PRIORITIES.indexOf(s) === -1) throw new Error('Unknown priority: ' + s);
        return s;
      case 'category':
        if (!s.trim()) throw new Error('Category can\'t be empty (use "uncategorized").');
        return s.trim();
      case 'first_due':
        if (!C.isValidDate(s.trim())) throw new Error('First due must be a date (YYYY-MM-DD).');
        return s.trim();
      case 'until':
        if (!s.trim()) return null;
        if (!C.isValidDate(s.trim())) throw new Error('Until must be a date (YYYY-MM-DD), or empty for no end.');
        return s.trim();
      case 'notes_template': return s.trim() ? s : null; // keep the template's own whitespace
      default: return s.trim() || null; // summary, area, knowledge_path
    }
  }

  // The Edit rule form as brainy_update_recurrence's p_changes: only the
  // fields that differ from `rule` (empty clears the clearable ones). Fields
  // missing from `values` are left alone. Throws on an invalid value; this is
  // only UX, the database checks again.
  function ruleChanges(rule, values) {
    var changes = {};
    var next = {};
    RULE_FIELDS.forEach(function (f) {
      if (!Object.prototype.hasOwnProperty.call(values, f)) return;
      var v = parseField(f, values[f]);
      next[f] = v;
      var old = rule[f] === undefined ? null : rule[f];
      if (typeof v === 'number') old = old === null ? null : Number(old);
      if (v !== old) changes[f] = v;
    });
    var firstDue = 'first_due' in next ? next.first_due : rule.first_due;
    var until = 'until' in next ? next.until : rule.until;
    if (('until' in changes || 'first_due' in changes) && until && firstDue && until < firstDue) {
      throw new Error('Until must be on or after the first due date (' + firstDue + ').');
    }
    var schedule = Object.keys(changes).some(function (f) { return SCHEDULE_FIELDS.indexOf(f) !== -1; });
    return { changes: changes, schedule: schedule };
  }

  // The toast after a successful save.
  function ruleSavedText(changes, recomputed) {
    var fields = Object.keys(changes);
    if (!fields.length) return recomputed ? 'This TODO\'s due date was recomputed from the rule.' : 'Nothing changed.';
    var notes = [];
    if (fields.some(function (f) { return COPIED_FIELDS.indexOf(f) !== -1; })) notes.push('copied onto this TODO');
    if (recomputed) notes.push('this TODO\'s due date was recomputed');
    else if (fields.some(function (f) { return SCHEDULE_FIELDS.indexOf(f) !== -1; })) notes.push('the new schedule applies from the next completion');
    return 'Rule saved (' + fields.map(function (f) { return FIELD_LABEL[f] || f; }).join(', ') + ')' +
      (notes.length ? '; ' + notes.join('; ') : '') + '.';
  }

  var api = {
    ARCHIVE_COLUMNS: ARCHIVE_COLUMNS,
    archiveRowToTodo: archiveRowToTodo,
    normalizeArchivedCollateral: normalizeArchivedCollateral,
    collateralHtml: collateralHtml,
    RULE_FIELDS: RULE_FIELDS,
    RULE_DETAIL_COLUMNS: RULE_DETAIL_COLUMNS,
    SCHEDULE_FIELDS: SCHEDULE_FIELDS,
    CLEARABLE: CLEARABLE,
    UNITS: UNITS,
    ANCHORS: ANCHORS,
    describeSchedule: describeSchedule,
    describeLead: describeLead,
    ruleFormValues: ruleFormValues,
    ruleChanges: ruleChanges,
    ruleSavedText: ruleSavedText,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TodoDetail = api;
})(this);
