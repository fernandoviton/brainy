// Pure logic behind the History page and the knowledge page's History section
// (frontend/browse/history/core.js). All names here are invented.
const H = require('../../../frontend/browse/history/core');

const ev = (id, extra) => Object.assign({
  id, kind: 'job', occurred_on: '2030-01-01', title: 'Demo ' + id, notes: null, vendor: null, asset: null,
  reference: null, amount: null, paid_on: null, paid_amount: null, payment_ref: null, created_at: '2030-01-01T10:00:00Z',
}, extra);

describe('hash', () => {
  test('parseHash reads the known keys and hashFor writes them back in a fixed order', () => {
    const f = H.parseHash('#since=2030-01-01&kind=job&vendor=demo%20plumbing&event=abc');
    expect(f).toEqual({ kind: 'job', vendor: 'demo plumbing', asset: '', q: '', since: '2030-01-01', event: 'abc' });
    expect(H.hashFor(f)).toBe('#kind=job&vendor=demo%20plumbing&since=2030-01-01&event=abc');
  });

  test('values with &, =, " and # round-trip', () => {
    const f = { kind: '', vendor: 'A&B = "C" #1', asset: 'x+y', q: '50% off', since: '', event: '' };
    expect(H.parseHash(H.hashFor(f))).toEqual(f);
  });

  test('unknown keys, keys without a value and bad escapes are dropped; an invalid since becomes empty', () => {
    expect(H.parseHash('#nope=1&kind&q=%E0%A4%A&since=2030-02-30')).toEqual({ kind: '', vendor: '', asset: '', q: '', since: '', event: '' });
    expect(H.parseHash('#since=yesterday').since).toBe('');
    expect(H.parseHash('')).toEqual({ kind: '', vendor: '', asset: '', q: '', since: '', event: '' });
  });

  test('hashFor of no filters is empty', () => {
    expect(H.hashFor({})).toBe('');
    expect(H.hashFor({ q: '   ' })).toBe('');
  });
});

describe('filterEvents', () => {
  const rows = [
    ev('1', { kind: 'job', vendor: 'Demo Plumbing Co', asset: 'Example sump pump', occurred_on: '2030-03-01', reference: 'INV-77' }),
    ev('2', { kind: 'purchase', vendor: 'Sample Hardware', asset: 'Example sump pump', occurred_on: '2030-02-01', notes: 'Spare float switch' }),
    ev('3', { kind: 'maintenance', asset: 'Demo gutters', occurred_on: '2030-01-15', title: 'Cleared the demo gutters' }),
  ];
  const ids = (f) => H.filterEvents(rows, f).map((e) => e.id);

  test('no filters keeps everything', () => {
    expect(ids({})).toEqual(['1', '2', '3']);
    expect(ids()).toEqual(['1', '2', '3']);
  });
  test('kind is an exact match', () => {
    expect(ids({ kind: 'job' })).toEqual(['1']);
    expect(ids({ kind: 'jo' })).toEqual([]);
  });
  test('vendor and asset are case-insensitive substring matches (like event list --vendor)', () => {
    expect(ids({ vendor: 'demo plumb' })).toEqual(['1']);
    expect(ids({ asset: 'SUMP' })).toEqual(['1', '2']);
    expect(ids({ vendor: 'nobody' })).toEqual([]);
  });
  test('q searches title, notes, vendor, asset and reference', () => {
    expect(ids({ q: 'float' })).toEqual(['2']);
    expect(ids({ q: 'inv-77' })).toEqual(['1']);
    expect(ids({ q: 'gutters' })).toEqual(['3']);
    expect(ids({ q: 'hardware' })).toEqual(['2']);
  });
  test('since keeps events on or after the date', () => {
    expect(ids({ since: '2030-02-01' })).toEqual(['1', '2']);
  });
  test('filters combine', () => {
    expect(ids({ asset: 'sump', kind: 'purchase', since: '2030-01-01' })).toEqual(['2']);
    expect(ids({ asset: 'sump', since: '2030-02-02' })).toEqual(['1']);
  });
});

test('sortEvents: newest occurred_on first, then newest created_at, without mutating', () => {
  const rows = [
    ev('a', { occurred_on: '2030-01-01', created_at: '2030-01-05T00:00:00Z' }),
    ev('b', { occurred_on: '2030-02-01', created_at: '2030-02-01T00:00:00Z' }),
    ev('c', { occurred_on: '2030-01-01', created_at: '2030-01-09T00:00:00Z' }),
  ];
  expect(H.sortEvents(rows).map((e) => e.id)).toEqual(['b', 'c', 'a']);
  expect(rows.map((e) => e.id)).toEqual(['a', 'b', 'c']);
});

describe('formatting', () => {
  test('formatAmount: dollars with thousands separators; zero is $0.00; negative gets a minus; null is empty', () => {
    expect(H.formatAmount(1232.16)).toBe('$1,232.16');
    expect(H.formatAmount('412')).toBe('$412.00');
    expect(H.formatAmount(0)).toBe('$0.00');
    expect(H.formatAmount(-12.5)).toBe('−$12.50');
    expect(H.formatAmount(null)).toBe('');
    expect(H.formatAmount(undefined)).toBe('');
    expect(H.formatAmount('')).toBe('');
    expect(H.formatAmount('abc')).toBe('');
  });

  test('paymentState: paid, unpaid (jobs only), credit and no amount', () => {
    expect(H.paymentState(ev('1', { amount: 412, paid_on: '2030-12-01', paid_amount: 412, payment_ref: 'X' })))
      .toEqual({ state: 'paid', text: 'Paid 2030-12-01 · $412.00 · ref X' });
    expect(H.paymentState(ev('1', { amount: 412, paid_on: '2030-12-01' })))
      .toEqual({ state: 'paid', text: 'Paid 2030-12-01' });
    expect(H.paymentState(ev('1', { amount: 412 }))).toEqual({ state: 'unpaid', text: 'Unpaid' });
    // Only a job is chased as unpaid: a purchase is usually paid at the till.
    expect(H.paymentState(ev('1', { kind: 'purchase', amount: 38.5 }))).toBeNull();
    expect(H.paymentState(ev('1', { kind: 'maintenance', amount: 20 }))).toBeNull();
    expect(H.paymentState(ev('1', { kind: 'purchase', amount: 38.5, paid_on: '2030-12-01' })))
      .toEqual({ state: 'paid', text: 'Paid 2030-12-01' });
    expect(H.paymentState(ev('1', { amount: -20 }))).toBeNull();
    expect(H.paymentState(ev('1', { amount: 0 }))).toBeNull();
    expect(H.paymentState(ev('1'))).toBeNull();
  });

  test('formatDay shows the stored date as written, whatever the timezone', () => {
    expect(H.formatDay('2030-11-20')).toBe('2030-11-20');
    expect(H.formatDay(null)).toBe('');
    expect(H.formatDay('nonsense')).toBe('');
  });

  test('EVENT_COLUMNS is an explicit column list', () => {
    expect(H.EVENT_COLUMNS).not.toMatch(/\*/);
    expect(H.EVENT_COLUMNS.split(',').map((s) => s.trim())).toEqual(expect.arrayContaining(['id', 'kind', 'occurred_on', 'title', 'vendor', 'asset', 'created_at']));
  });
});

describe('matching events to a knowledge entry', () => {
  test('entryNames: the first H1 and the file slug, normalised', () => {
    expect(H.entryNames('contractors/demo-plumbing.md', '# The Demo Plumbing Co LLC\n\nPhone: 555-0100\n\n# Later heading'))
      .toEqual(['the demo plumbing co llc', 'demo plumbing']);
    expect(H.entryNames('home/example-oven-xy30.md', 'no heading here')).toEqual(['example oven xy30']);
    expect(H.entryNames('home/demo.md', '# Demo')).toEqual(['demo']);
    expect(H.entryNames('home/demo.md', null)).toEqual(['demo']);
  });

  test('entryNames ignores "# " lines inside fenced code blocks', () => {
    const content = '```bash\n# install the demo tool\nnpm i demo\n```\n\n~~~\n# also code\n~~~\n# Example Sump Pump\n';
    expect(H.entryNames('home/sump.md', content)).toEqual(['example sump pump', 'sump']);
    expect(H.entryNames('home/sump.md', '```\n# only code\n```')).toEqual(['sump']);
  });

  const matches = (event, p, content) => H.eventMatchesEntry(event, H.entryNames(p, content));

  test('a vendor that is part of a decorated H1 matches', () => {
    expect(matches({ vendor: 'Demo Plumbing' }, 'contractors/demo-plumbing.md', '# The Demo Plumbing Co LLC')).toBe(true);
    expect(matches({ vendor: 'The Demo Plumbing Co LLC' }, 'contractors/demo-plumbing.md', '# The Demo Plumbing Co LLC')).toBe(true);
  });
  test('a parenthesised H1 matches its plain name', () => {
    expect(matches({ vendor: 'Sample Services' }, 'contractors/sample.md', '# Sample Services (HVAC / plumbing)')).toBe(true);
    expect(matches({ asset: 'Example sump pump' }, 'home/sump-pumps.md', '# Example sump pump (basement)')).toBe(true);
  });
  test('a model number only in the slug matches through the slug', () => {
    expect(matches({ asset: 'XY30' }, 'home/example-oven-xy30.md', '# Example double oven')).toBe(true);
  });
  test('the asset matches even when the vendor does not', () => {
    expect(matches({ vendor: 'Someone else', asset: 'example oven' }, 'home/example-oven-xy30.md', '# Example double oven')).toBe(true);
  });
  test('a different name does not match', () => {
    expect(matches({ asset: 'Brandname ZZ-20S' }, 'home/sump-pumps.md', '# Example sump pump (basement)')).toBe(false);
    expect(matches({}, 'home/sump-pumps.md', '# Example sump pump')).toBe(false);
  });
  test('names under 3 characters never match', () => {
    expect(matches({ vendor: 'Co' }, 'contractors/demo-plumbing.md', '# The Demo Plumbing Co LLC')).toBe(false);
    expect(matches({ vendor: ' - ' }, 'contractors/demo-plumbing.md', '# The Demo Plumbing Co LLC')).toBe(false);
  });
  test('only whole words match: "plumb" is not "plumbing"', () => {
    expect(matches({ vendor: 'Demo Plumb' }, 'contractors/demo-plumbing.md', '# The Demo Plumbing Co LLC')).toBe(false);
  });
  test('punctuation and case are ignored', () => {
    expect(matches({ vendor: 'demo-plumbing co.' }, 'contractors/x.md', '# The Demo Plumbing Co, LLC')).toBe(true);
  });
  test('a plural on either side still matches its singular (trailing "s" ignored)', () => {
    expect(matches({ asset: 'example sump pump' }, 'home/hvac/example-sump-pumps.md', '# Sump pumps')).toBe(true);
    expect(matches({ asset: 'Example sump pumps' }, 'home/x.md', '# Example sump pump (basement)')).toBe(true);
    expect(matches({ vendor: 'Demo Plumbing' }, 'contractors/demo-plumbings.md', '# Whatever')).toBe(true);
  });
  test('plural tolerance does not create obvious false matches', () => {
    expect(matches({ asset: 'pumps' }, 'home/pumpkin-patch.md', '# Pumpkin patch')).toBe(false);
    expect(matches({ vendor: 'Demo Plumb' }, 'contractors/demo-plumbing.md', '# Demo Plumbings')).toBe(false);
    expect(matches({ vendor: 'Bus' }, 'contractors/demo-business.md', '# Demo Business')).toBe(false);
    expect(matches({ asset: 'Glass' }, 'home/glasses.md', '# Glasses')).toBe(false);
    // Short words keep their s: "Gas" isn't "Ga".
    expect(matches({ vendor: 'Demo Gas' }, 'contractors/demo-ga.md', '# Demo Ga')).toBe(false);
  });
  test('regex metacharacters in names are harmless', () => {
    expect(() => matches({ vendor: '(.*)[' }, 'a/b.md', '# a (.*)[ b')).not.toThrow();
    expect(matches({ vendor: '.*' }, 'a/b.md', '# Anything')).toBe(false);
    expect(matches({ vendor: 'C++ Repairs' }, 'contractors/c-repairs.md', '# C++ Repairs')).toBe(true);
  });
});
