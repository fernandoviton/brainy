// Fake events for the History page's mock mode (localhost, no Supabase config)
// and its tests. Everything here is invented: this repo is public, so never
// paste a real event, vendor or TODO into it. Dates are relative to `today`.
(function (root) {
  function pad(n) { return (n < 10 ? '0' : '') + n; }

  function localToday() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function addDays(iso, n) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
    var d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + n));
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
  }

  function event(id, kind, date, title, extra) {
    return Object.assign({
      id: id, kind: kind, occurred_on: date, title: title, notes: null, vendor: null, asset: null,
      knowledge_path: null, recurrence_id: null, amount: null, reference: null, paid_on: null,
      paid_amount: null, payment_ref: null, details: null, source: 'manual', source_ref: null,
      storage_path: null, created_at: date + 'T18:00:00.000Z',
    }, extra);
  }

  function rows(today) {
    today = today || localToday();
    var d = function (n) { return addDays(today, n); };
    return [
      event('demo-ev-1', 'job', d(-3), 'Replaced the demo sump pump float switch', {
        vendor: 'Demo Plumbing Co', asset: 'Example sump pump', amount: 412, reference: 'INV-1001',
        knowledge_path: 'home/example-sump-pump.md', source: 'todo', source_ref: 'demo-arch-2',
        notes: 'Old float was stuck.\nTech says check it again in a year.',
        details: { parts: ['float switch'], labor_hours: 1.5 },
      }),
      event('demo-ev-2', 'job', d(-40), 'Annual demo backflow test', {
        vendor: 'Demo Plumbing Co', asset: 'Example backflow device', amount: 95, reference: 'INV-0977',
        paid_on: d(-35), paid_amount: 95, payment_ref: 'CHK-204', recurrence_id: 'demo-rule-9',
        source: 'todo', source_ref: 'demo-arch-1',
      }),
      event('demo-ev-3', 'purchase', d(-10), 'Bought two spare example furnace filters', {
        vendor: 'Sample Hardware', asset: 'Example furnace filter', amount: 38.5, reference: 'ORD-5521',
        paid_on: d(-10), paid_amount: 38.5, source: 'email', source_ref: 'demo-message-1',
        storage_path: 'events/demo-ev-3/receipt.pdf',
      }),
      event('demo-ev-4', 'purchase', d(-8), 'Refund for a returned demo lamp', {
        vendor: 'Sample Hardware', amount: -24.99, reference: 'RMA-17',
      }),
      event('demo-ev-5', 'maintenance', d(-20), 'Cleaned the example gutters', {
        asset: 'Example gutters', notes: 'Both sides done.\nDownspouts clear.',
      }),
      event('demo-ev-6', 'account_change', d(-60), 'Switched the demo internet plan', {
        vendor: 'Example Internet', notes: 'Same price, faster plan, 12-month term.',
      }),
      event('demo-ev-7', 'appointment', d(-1), 'Demo dental cleaning', { vendor: 'Example Dental' }),
      // Quotes and angle brackets, so mock mode shows escaping working.
      event('demo-ev-8', 'job', d(-90), 'Fixed the example garage door spring', {
        vendor: 'Example "Quotes" & <Brackets> Repair', asset: 'Example garage door', amount: 150,
        paid_on: d(-88), paid_amount: 150,
      }),
    ];
  }

  // The kinds as sql/setup.sql seeds them, and the TODOs linked to events.
  function tables(today) {
    today = today || localToday();
    var d = function (n) { return addDays(today, n); };
    return {
      brainy_event_kinds: [
        { kind: 'job', description: 'A vendor or contractor did work' },
        { kind: 'purchase', description: 'Bought something notable' },
        { kind: 'maintenance', description: 'Upkeep done yourself' },
        { kind: 'appointment', description: 'Attended something scheduled' },
        { kind: 'account_change', description: 'Changed a service, account or plan' },
        { kind: 'booking', description: 'Reserved travel or lodging' },
        { kind: 'research', description: 'Figured something out (findings live in knowledge)' },
        { kind: 'communication', description: 'A contact worth remembering' },
      ],
      brainy_archive_entries: [
        { id: 'demo-arch-1', todo_name: 'demo-backflow-test', completion_date: d(-40), event_id: 'demo-ev-2' },
        { id: 'demo-arch-2', todo_name: 'demo-fix-sump-pump', completion_date: d(-3), event_id: 'demo-ev-1' },
        // A follow-up of demo-ev-1, since completed: the link survives in its snapshot.
        { id: 'demo-arch-3', todo_name: 'demo-mail-receipt', completion_date: d(-2), event_id: null,
          todo_snapshot: { status: 'active', priority: 'P3', event_id: 'demo-ev-1' } },
      ],
      brainy_todos: [
        { id: 'demo-todo-1', name: 'demo-pay-plumber', status: 'active', due: d(7), event_id: 'demo-ev-1' },
      ],
    };
  }

  function mockOptions(today) {
    return { table: 'brainy_events', tables: tables(today) };
  }

  var api = { rows: rows, tables: tables, mockOptions: mockOptions };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HistoryFixture = api;
})(this);
