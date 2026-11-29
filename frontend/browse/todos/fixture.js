// Fake TODOs for the board's mock mode (localhost, no Supabase config) and its
// tests. Everything here is invented: this repo is public, so never paste a
// real TODO into it. Due dates are relative to `today` so the due strip always
// has something in each bucket.
(function (root) {
  function rows(today) {
    var core = root.BoardCore || (typeof require !== 'undefined' ? require('./core') : null);
    today = today || core.localToday();
    var d = function (n) { return core.addDays(today, n); };
    var list = [
      ['demo-water-plants', 'inbox', 'P2', 'home', 'Water the demo plants', null],
      ['demo-sort-mail', 'inbox', 'P3', 'errands', 'Sort the example mail pile', d(4)],
      ['demo-new-idea', 'inbox', null, null, 'An idea with no priority or category', null],
      ['demo-fix-faucet', 'active', 'P1', 'home', 'Fix the pretend dripping faucet', d(-3)],
      ['demo-renew-library-card', 'active', 'P0', 'errands', 'Renew the sample library card', d(0)],
      ['demo-paint-fence', 'active', 'P1', 'home', 'Buy paint for the imaginary fence', d(2)],
      ['demo-plan-picnic', 'active', 'P2', 'fun', 'Plan a made-up picnic', d(7)],
      ['demo-clean-garage', 'active', 'P2', 'home', 'Clear one shelf in the demo garage', null],
      ['demo-learn-juggling', 'later', 'P3', 'fun', 'Learn to juggle three example balls', null],
      ['demo-backup-photos', 'later', 'P2', 'tech', 'Back up the pretend photo library', d(-10)],
      ['demo-reorder-filters', 'scheduled', 'P2', 'home', 'Order replacement demo filters', d(21), d(14)],
      ['demo-check-tires', 'scheduled', 'P1', 'errands', 'Check the sample car tires', d(1), d(5)],
    ];
    return list.map(function (r, i) {
      return {
        id: 'demo-' + (i + 1),
        name: r[0], status: r[1], priority: r[2], category: r[3], summary: r[4],
        due: r[5], scheduled_date: r[6] || null, notes: NOTES[r[0]] || null,
        recurrence_id: RECURRING[r[0]] || null,
        created_at: '2030-01-01T10:00:' + (i < 10 ? '0' : '') + i + '.000Z',
      };
    });
  }

  // TODOs that repeat, by name -> their rule's id (see tables()).
  var RECURRING = { 'demo-reorder-filters': 'demo-rule-1' };

  var NOTES = {
    'demo-fix-faucet': '## Plan\n\n- Buy a demo washer\n- See also `demo-paint-fence`',
  };

  // Extra tables for the detail drawer: attachments, the archive, and the
  // rule behind demo-reorder-filters (due on its first_due, shown 7 days early).
  function tables(today) {
    var core = root.BoardCore || (typeof require !== 'undefined' ? require('./core') : null);
    today = today || core.localToday();
    return {
      brainy_todo_collateral: [
        { id: 'c1', todo_id: 'demo-4', filename: 'parts.md', content_type: 'text/markdown', text_content: '# Parts list\n\n- one demo washer', storage_path: null },
        { id: 'c2', todo_id: 'demo-4', filename: 'photo.jpg', content_type: 'image/jpeg', text_content: null, storage_path: 'todos/demo-4/photo.jpg' },
      ],
      brainy_archive_entries: [
        { id: 'a1', todo_name: 'demo-old-move', completion_date: '2030-02-01', year_month: '2030-02',
          summary_text: 'Moved the sample boxes.', todo_snapshot: { priority: 'P2', category: 'home' }, collateral_snapshot: null },
        { id: 'a2', todo_name: 'demo-old-taxes', completion_date: '2030-03-01', year_month: '2030-03',
          summary_text: 'Filed the pretend return.\n\nKept the example receipts.', todo_snapshot: { priority: 'P1', category: 'finance' },
          collateral_snapshot: ['receipt.pdf'] },
      ],
      brainy_knowledge: [],
      brainy_recurrences: [
        { id: 'demo-rule-1', name: 'demo-reorder-filters', summary: 'Order replacement demo filters', priority: 'P2',
          category: 'home', area: 'demo utility closet', knowledge_path: 'home/demo-filters.md',
          notes_template: '- Check the demo filter size\n- Order two', every_n: 6, unit: 'month', anchor: 'fixed',
          lead_days: 7, first_due: core.addDays(today, 21), until: null, status: 'active', stopped_at: null },
      ],
    };
  }

  // Mock mode's stand-ins for what the database does with rules (see
  // sql/SCHEMA.md, "Recurring TODOs"), roughly: enough for the drawer's
  // Repeats section to visibly work. The real rules live in sql/setup.sql.
  var RULE_FIELDS = ['summary', 'priority', 'category', 'area', 'knowledge_path', 'notes_template',
    'every_n', 'unit', 'anchor', 'lead_days', 'first_due', 'until'];
  var COPIED = ['summary', 'priority', 'category', 'area', 'knowledge_path'];

  function mockOptions(today) {
    var core = root.BoardCore || (typeof require !== 'undefined' ? require('./core') : null);
    var t = tables(today);
    var rules = t.brainy_recurrences;
    var fail = function (message, hint) { return { data: null, error: { message: message, hint: hint || null } }; };

    function updateRecurrence(args, client) {
      var c = args.p_changes || {};
      var bad = Object.keys(c).filter(function (k) { return RULE_FIELDS.indexOf(k) === -1; })[0];
      if (bad) return fail('Cannot change "' + bad + '" on a rule (allowed: ' + RULE_FIELDS.join(', ') + ')', 'Check the field name.');
      var rule = rules.filter(function (r) { return r.name === args.p_name; })[0];
      if (!rule) return fail('Recurrence rule "' + args.p_name + '" not found');
      var next = Object.assign({}, rule, c);
      if (!(next.every_n > 0)) return fail('new row for relation "brainy_recurrences" violates check constraint "brainy_recurrences_every_n_check"');
      if (!(next.lead_days >= 0)) return fail('new row for relation "brainy_recurrences" violates check constraint "brainy_recurrences_lead_days_check"');
      if (next.until && next.until < next.first_due) return fail('new row for relation "brainy_recurrences" violates check constraint "brainy_recurrence_until_after_first_due"');
      Object.assign(rule, next);
      var open = client.rows.filter(function (r) { return r.recurrence_id === rule.id; })[0];
      if (open) {
        COPIED.forEach(function (k) { if (k in c) open[k] = c[k]; });
        // Never completed in mock mode, so recomputing puts it back on first_due.
        if (args.p_recompute_open && rule.status === 'active') {
          var showsOn = core.addDays(rule.first_due, -rule.lead_days);
          var later = showsOn > core.localToday();
          open.due = rule.first_due;
          open.status = later ? 'scheduled' : 'active';
          open.scheduled_date = later ? showsOn : null;
        }
      }
      return { data: Object.assign({}, rule), error: null };
    }

    return {
      table: 'brainy_todos',
      tables: t,
      rpc: { brainy_update_recurrence: updateRecurrence },
      triggers: {
        // Stopping detaches the open TODO, which becomes a one-off.
        brainy_recurrences: function (rule, client) {
          if (rule.status !== 'stopped') return;
          if (!rule.stopped_at) rule.stopped_at = new Date().toISOString();
          client.rows.forEach(function (r) { if (r.recurrence_id === rule.id) r.recurrence_id = null; });
        },
      },
    };
  }

  var api = { rows: rows, tables: tables, mockOptions: mockOptions };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BoardFixture = api;
})(this);
