// CLI for events: the event resource (record, list, get, pay, delete, kinds),
// todo complete's event flags, and todo create/update --event-id.
// Harness follows test/cli-captures.test.js (DEVELOPMENT.md).
const fs = require('fs');
const os = require('os');
const path = require('path');

const mockStorage = {
  listTodos: jest.fn(),
  getTodo: jest.fn(),
  createTodo: jest.fn(),
  updateTodo: jest.fn(),
  deleteTodo: jest.fn(),
  completeTodo: jest.fn(),
  listKnowledge: jest.fn(),
  getKnowledge: jest.fn(),
  searchKnowledge: jest.fn(),
  upsertKnowledge: jest.fn(),
  exportAll: jest.fn(),
  checkIntegrity: jest.fn(),
  promoteScheduled: jest.fn(),
  createRecurrence: jest.fn(),
  updateRecurrence: jest.fn(),
  stopRecurrence: jest.fn(),
  listRecurrences: jest.fn(),
  getRecurrence: jest.fn(),
  recurrenceHistory: jest.fn(),
  upcoming: jest.fn(),
  recordEvent: jest.fn(),
  listEvents: jest.fn(),
  resolveEventId: jest.fn(),
  getEvent: jest.fn(),
  payEvent: jest.fn(),
  deleteEvent: jest.fn(),
  listEventKinds: jest.fn(),
  listCaptures: jest.fn(),
  listCaptureMedia: jest.fn(),
  createSignedMediaUrls: jest.fn(),
  resolveCaptureId: jest.fn(),
  getCapture: jest.fn(),
  processCapture: jest.fn(),
  deleteCapture: jest.fn(),
  downloadMedia: jest.fn(),
  uploadCaptureMedia: jest.fn(),
  listCollateral: jest.fn(),
  addCollateral: jest.fn(),
  removeCollateral: jest.fn(),
  getCollateral: jest.fn(),
  listKnowledgeAttachments: jest.fn(),
  addKnowledgeAttachment: jest.fn(),
  removeKnowledgeAttachment: jest.fn(),
  getKnowledgeAttachment: jest.fn(),
  listJobs: jest.fn(),
  getJob: jest.fn(),
  createJob: jest.fn(),
  updateJob: jest.fn(),
  deleteJob: jest.fn(),
  requestJobRuns: jest.fn(),
  updateJobNextRun: jest.fn(),
  listJobRuns: jest.fn(),
  listRunningJobRuns: jest.fn(),
  startJobRun: jest.fn(),
  finishJobRun: jest.fn(),
  abandonJobRun: jest.fn(),
  markJobSkipped: jest.fn(),
  uploadRunTranscript: jest.fn(),
  recordRunEvent: jest.fn(),
  recordRunEvents: jest.fn(),
  listReports: jest.fn(),
  countCycleRuns: jest.fn(),
  getSchedulerState: jest.fn(),
  saveSchedulerState: jest.fn(),
};

jest.mock('../backend/storage', () => ({
  getStorage: () => mockStorage,
}));

const { main } = require('../backend/cli.js');
const { runCLI: run } = require('./helpers/run-cli');

function runCLI(args) {
  return run(main, args, { join: true, tty: true });
}

const tmpFiles = [];
function tmpFile(content) {
  const p = path.join(os.tmpdir(), `brainy-event-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  fs.writeFileSync(p, typeof content === 'string' ? content : JSON.stringify(content));
  tmpFiles.push(p);
  return p;
}
afterAll(() => tmpFiles.forEach((p) => { try { fs.unlinkSync(p); } catch (_) { /* ignore */ } }));

function pad(n) { return String(n).padStart(2, '0'); }
function localDate(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const ID = '0f8e2c1a-1111-2222-3333-444455556666';
const JOB = {
  id: ID, kind: 'job', title: 'Replaced condensate pump', occurred_on: '2026-11-20', vendor: 'Bright Plumbing',
  asset: 'Liberty LCU-20S', amount: 412, reference: '308', paid_on: null, paid_amount: null, payment_ref: null,
  notes: null, knowledge_path: null, details: null, source: 'manual', source_ref: null, storage_path: null, recurrence_id: null,
};

beforeEach(() => {
  jest.clearAllMocks();
  delete process.env.BRAINY_RUN_ID;
  mockStorage.resolveEventId.mockImplementation(async (id) => (ID.startsWith(id) ? ID : null));
});

describe('event record', () => {
  test('records from flags, dated today by default', async () => {
    mockStorage.recordEvent.mockResolvedValue({ ...JOB, occurred_on: localDate() });
    const { output, exitCode } = await runCLI([
      'event', 'record', '--kind', 'job', '--title', 'Replaced condensate pump', '--vendor', 'Bright Plumbing',
      '--asset', 'Liberty LCU-20S', '--amount', '412.00', '--reference', '308', '--knowledge-path', 'home/hvac/pumps.md',
    ]);
    expect(exitCode).toBe(0);
    expect(mockStorage.recordEvent).toHaveBeenCalledWith({
      kind: 'job', title: 'Replaced condensate pump', occurred_on: localDate(), vendor: 'Bright Plumbing',
      asset: 'Liberty LCU-20S', amount: 412, reference: '308', knowledge_path: 'home/hvac/pumps.md',
    });
    expect(output).toBe(`Recorded: job ${localDate()} Replaced condensate pump [0f8e2c1a]`);
  });

  test('takes every column from --file, including details', async () => {
    mockStorage.recordEvent.mockResolvedValue(JOB);
    const file = tmpFile({
      kind: 'purchase', title: 'Bought a pump', occurred_on: '2026-11-19', vendor: 'Ballard', amount: '-12.50',
      details: { model: 'LCU-20S' }, source: 'email', source_ref: 'msg-1', paid_on: '2026-11-19', paid_amount: 12.5, payment_ref: 'visa',
    });
    const { exitCode } = await runCLI(['event', 'record', '--file', file, '--format', 'json']);
    expect(exitCode).toBe(0);
    expect(mockStorage.recordEvent).toHaveBeenCalledWith({
      kind: 'purchase', title: 'Bought a pump', occurred_on: '2026-11-19', vendor: 'Ballard', amount: -12.5,
      details: { model: 'LCU-20S' }, source: 'email', source_ref: 'msg-1', paid_on: '2026-11-19', paid_amount: 12.5, payment_ref: 'visa',
    });
  });

  test('trims the title; a negative --amount flag is a credit; null file fields count as not given', async () => {
    mockStorage.recordEvent.mockResolvedValue(JOB);
    await runCLI(['event', 'record', '--kind', 'purchase', '--title', '  Refund ', '--vendor', 'Ballard', '--amount', '-12.50']);
    expect(mockStorage.recordEvent).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Refund', amount: -12.5 }));
    const file = tmpFile({ kind: 'job', title: 't', vendor: 'v', source: null, notes: null });
    const { exitCode } = await runCLI(['event', 'record', '--file', file]);
    expect(exitCode).toBe(0);
    expect(mockStorage.recordEvent.mock.calls[1][0]).toEqual({ kind: 'job', title: 't', vendor: 'v', occurred_on: localDate() });
  });

  test("'capture' is a source (the capture id is the ref)", async () => {
    mockStorage.recordEvent.mockResolvedValue(JOB);
    const { exitCode } = await runCLI(['event', 'record', '--kind', 'job', '--title', 't', '--vendor', 'v', '--source', 'capture', '--source-ref', 'cap-1']);
    expect(exitCode).toBe(0);
    expect(mockStorage.recordEvent).toHaveBeenCalledWith(expect.objectContaining({ source: 'capture', source_ref: 'cap-1' }));
  });

  test('json output is the stored row', async () => {
    mockStorage.recordEvent.mockResolvedValue(JOB);
    const { output } = await runCLI(['event', 'record', '--kind', 'job', '--title', 't', '--vendor', 'v', '--format', 'json']);
    expect(JSON.parse(output)).toEqual(JOB);
  });

  test.each([
    [['--title', 't'], /--kind/],
    [['--kind', 'job'], /--title/],
    [['--kind', 'job', '--title', 't', '--amount', '12.345'], /--amount must be a number.*12\.345/],
    [['--kind', 'job', '--title', 't', '--amount', 'twelve'], /--amount/],
    [['--kind', 'job', '--title', 't', '--date', '2026-13-01'], /--date must be a date/],
    [['--kind', 'job', '--title', 't', '--date', '2999-01-01'], /in the future.*TODO/s],
    [['--kind', 'job', '--title', 't', '--source', 'fax'], /--source must be one of email, capture, manual, import/],
    [['--kind', 'job', '--title', 't', '--paid-amount', '5'], /--paid-on/],
    [['--kind', 'job', '--title', 't', '--paid-on', '2999-01-01'], /in the future/],
    [['--kind', 'job', '--title', '   '], /--title is blank/],
    [['--kind', 'job', '--title', 't', '--amount', '99999999999999'], /--amount must be under 10 billion/],
    [['--kind', 'job', '--title', 't', '--source', 'todo'], /--source todo is only for todo complete/],
    [['--kind', 'job', '--title', 't', '--payment-ref', 'chk'], /--payment-ref needs --paid-on/],
    [['--kind', 'job', '--title', 't', '--storage-path', 'u/x.pdf'], /Unknown or unsupported flag.*--storage-path/],
  ])('refuses %j before any network call', async (flags, message) => {
    const { exitCode, errors } = await runCLI(['event', 'record', ...flags]);
    expect(exitCode).toBe(1);
    expect(errors).toMatch(message);
    expect(mockStorage.recordEvent).not.toHaveBeenCalled();
  });

  test('--file and the field flags are mutually exclusive', async () => {
    const file = tmpFile({ kind: 'job', title: 't' });
    const { exitCode, errors } = await runCLI(['event', 'record', '--file', file, '--vendor', 'v']);
    expect(exitCode).toBe(1);
    expect(errors).toMatch(/--file.*--vendor/);
    expect(mockStorage.recordEvent).not.toHaveBeenCalled();
  });

  test.each([
    ['[1, 2]', /JSON object/],
    ['{not json', /not valid JSON/],
    [JSON.stringify({ kind: 'job', title: 't', colour: 'red' }), /Unknown event field "colour"/],
    [JSON.stringify({ kind: 'job', title: 't', details: [1] }), /details must be a JSON object/],
    [JSON.stringify({ kind: 'job', title: 't', id: 'x' }), /Unknown event field "id"/],
    [JSON.stringify({ kind: 'job', title: 't', storage_path: 'tmp/invoice.pdf' }), /Unknown event field "storage_path"/],
    [JSON.stringify({ kind: 'job', title: ' ' }), /title is blank/],
    [JSON.stringify({ kind: 'job', title: 't', source: 'todo' }), /source todo is only for todo complete/],
  ])('a bad --file is refused: %s', async (content, message) => {
    const { exitCode, errors } = await runCLI(['event', 'record', '--file', tmpFile(content)]);
    expect(exitCode).toBe(1);
    expect(errors).toMatch(message);
    expect(mockStorage.recordEvent).not.toHaveBeenCalled();
  });

  test('surfaces a database rule with its hint', async () => {
    mockStorage.recordEvent.mockRejectedValue(Object.assign(new Error('A job event needs a vendor'), {
      code: 'BRE02', hint: 'Use the vendor\'s name as its knowledge entry spells it.',
    }));
    const { exitCode, errors } = await runCLI(['event', 'record', '--kind', 'job', '--title', 't']);
    expect(exitCode).toBe(1);
    expect(errors).toBe("Error: A job event needs a vendor\nHint: Use the vendor's name as its knowledge entry spells it.");
  });

  test('is audited inside a job run', async () => {
    process.env.BRAINY_RUN_ID = 'run-1';
    mockStorage.recordEvent.mockResolvedValue(JOB);
    await runCLI(['event', 'record', '--kind', 'job', '--title', 'Replaced condensate pump', '--vendor', 'v']);
    expect(mockStorage.recordRunEvent).toHaveBeenCalledWith(expect.objectContaining({
      action: 'record', targetType: 'event', target: ID, detail: 'job: Replaced condensate pump',
    }));
  });
});

describe('event list', () => {
  test('passes the filters and prints one line per event', async () => {
    mockStorage.listEvents.mockResolvedValue([
      { ...JOB, paid_on: '2026-12-01' },
      { ...JOB, id: 'abcdef12-0000', kind: 'maintenance', title: 'Oiled the boards', vendor: null, asset: null, amount: null, occurred_on: '2026-10-01' },
      { ...JOB, id: 'fedcba98-0000', kind: 'purchase', title: 'Refund', amount: -5.25, asset: null, occurred_on: '2026-09-01' },
    ]);
    const { output, exitCode } = await runCLI([
      'event', 'list', '--kind', 'job', '--since', '2026-01-01', '--until', '2026-12-31', '--vendor', 'Bright', '--asset', 'pump', '--limit', '5',
    ]);
    expect(exitCode).toBe(0);
    expect(mockStorage.listEvents).toHaveBeenCalledWith({
      kind: 'job', since: '2026-01-01', until: '2026-12-31', vendor: 'Bright', asset: 'pump', limit: 5,
    });
    expect(output).toBe([
      '- 2026-11-20 job  Replaced condensate pump · Bright Plumbing · Liberty LCU-20S · $412.00 (paid 2026-12-01) [0f8e2c1a]',
      '- 2026-10-01 maintenance  Oiled the boards [abcdef12]',
      '- 2026-09-01 purchase  Refund · Bright Plumbing · -$5.25 [fedcba98]',
    ].join('\n'));
  });

  test('says when the limit cut the list short', async () => {
    mockStorage.listEvents.mockResolvedValue([JOB, JOB]);
    let res = await runCLI(['event', 'list', '--limit', '2']);
    expect(res.output).toMatch(/Showing the newest 2 events: use --limit or --since/);
    mockStorage.listEvents.mockResolvedValue([JOB]);
    res = await runCLI(['event', 'list', '--limit', '2']);
    expect(res.output).not.toMatch(/Showing/);
    mockStorage.listEvents.mockResolvedValue(Array(50).fill(JOB));
    res = await runCLI(['event', 'list']);
    expect(res.output).toMatch(/Showing the newest 50 events/);
  });

  test('no filters: storage defaults; empty says so', async () => {
    mockStorage.listEvents.mockResolvedValue([]);
    const { output } = await runCLI(['event', 'list']);
    expect(mockStorage.listEvents).toHaveBeenCalledWith({});
    expect(output).toBe('No events.');
  });

  test('json output', async () => {
    mockStorage.listEvents.mockResolvedValue([JOB]);
    const { output } = await runCLI(['event', 'list', '--format', 'json']);
    expect(JSON.parse(output)).toEqual([JOB]);
  });

  test.each([
    [['--until', ''], /--until requires a non-empty value/],
    [['--since', 'yesterday'], /--since must be a date/],
    [['--limit', '0'], /--limit must be a whole number/],
    [['--since', '2026-12-01', '--until', '2026-11-01'], /--since 2026-12-01 is after --until 2026-11-01/],
  ])('refuses %j', async (flags, message) => {
    const { exitCode, errors } = await runCLI(['event', 'list', ...flags]);
    expect(exitCode).toBe(1);
    expect(errors).toMatch(message);
    expect(mockStorage.listEvents).not.toHaveBeenCalled();
  });
});

describe('event get', () => {
  test('resolves a short id and prints the event with its links', async () => {
    mockStorage.getEvent.mockResolvedValue({
      ...JOB, paid_on: '2026-12-01', paid_amount: 412, payment_ref: 'chk 1001', notes: 'Old CP-22 retired',
      source: 'todo', source_ref: 'arch-1', knowledge_path: 'home/hvac/pumps.md', details: { warranty_years: 3 },
      archive: [{ todo_name: 'fix-pump', completion_date: '2026-11-20' }],
      follow_ups: [{ name: 'pay-invoice-308', status: 'active', due: '2026-12-10' }],
      completed_follow_ups: [{ todo_name: 'pay-invoice-307', completion_date: '2026-12-02' }],
    });
    const { output, exitCode } = await runCLI(['event', 'get', '0f8e2c1a']);
    expect(exitCode).toBe(0);
    expect(mockStorage.getEvent).toHaveBeenCalledWith(ID);
    expect(output).toBe([
      '# Replaced condensate pump',
      `Kind: job | Date: 2026-11-20 | ID: ${ID}`,
      'Vendor: Bright Plumbing',
      'Asset: Liberty LCU-20S',
      'Amount: $412.00 | Reference: 308',
      'Paid: 2026-12-01, $412.00 (chk 1001)',
      'Knowledge: home/hvac/pumps.md',
      'Source: todo arch-1',
      'Details: {"warranty_years":3}',
      'Completed TODO: fix-pump (2026-11-20)',
      'Follow-up TODO: pay-invoice-308 [active] due 2026-12-10',
      'Follow-up TODO: pay-invoice-307 [done 2026-12-02]',
      '',
      'Old CP-22 retired',
    ].join('\n'));
  });

  test('an unpaid amount says so', async () => {
    mockStorage.getEvent.mockResolvedValue({ ...JOB, archive: [], follow_ups: [] });
    const { output } = await runCLI(['event', 'get', ID]);
    expect(output).toContain('Not paid');
  });

  test('not found', async () => {
    const { exitCode, errors } = await runCLI(['event', 'get', 'ffff']);
    expect(exitCode).toBe(1);
    expect(errors).toBe("Event 'ffff' not found");
    expect(mockStorage.getEvent).not.toHaveBeenCalled();
  });

  test('needs an id', async () => {
    const { exitCode, errors } = await runCLI(['event', 'get']);
    expect(exitCode).toBe(1);
    expect(errors).toBe('Usage: event get <id>');
  });
});

describe('event pay', () => {
  test('an unpaid event: paid today for its amount by default', async () => {
    mockStorage.getEvent.mockResolvedValue({ ...JOB, archive: [], follow_ups: [] });
    mockStorage.payEvent.mockResolvedValue({ ...JOB, paid_on: localDate(), paid_amount: 412 });
    const { output, exitCode } = await runCLI(['event', 'pay', '0f8e']);
    expect(exitCode).toBe(0);
    expect(mockStorage.payEvent).toHaveBeenCalledWith(ID, { paid_on: localDate(), paid_amount: 412 });
    expect(output).toBe(`Paid: Replaced condensate pump on ${localDate()}, $412.00 [0f8e2c1a]`);
  });

  test('takes the payment fields', async () => {
    mockStorage.getEvent.mockResolvedValue({ ...JOB, archive: [], follow_ups: [] });
    mockStorage.payEvent.mockResolvedValue({ ...JOB, paid_on: '2026-12-01', paid_amount: 400, payment_ref: 'chk 1001' });
    await runCLI(['event', 'pay', ID, '--paid-on', '2026-12-01', '--paid-amount', '400', '--payment-ref', 'chk 1001']);
    expect(mockStorage.payEvent).toHaveBeenCalledWith(ID, { paid_on: '2026-12-01', paid_amount: 400, payment_ref: 'chk 1001' });
  });

  test('no amount on the event and none given: leaves paid_amount out', async () => {
    mockStorage.getEvent.mockResolvedValue({ ...JOB, amount: null, archive: [], follow_ups: [] });
    mockStorage.payEvent.mockResolvedValue({ ...JOB, amount: null, paid_on: localDate() });
    await runCLI(['event', 'pay', ID]);
    expect(mockStorage.payEvent).toHaveBeenCalledWith(ID, { paid_on: localDate() });
  });

  test('an already paid event is corrected only with explicit fields', async () => {
    mockStorage.getEvent.mockResolvedValue({ ...JOB, paid_on: '2026-12-01', paid_amount: 412, archive: [], follow_ups: [] });
    let res = await runCLI(['event', 'pay', ID]);
    expect(res.exitCode).toBe(1);
    expect(res.errors).toMatch(/already paid on 2026-12-01.*--clear/s);
    expect(mockStorage.payEvent).not.toHaveBeenCalled();

    mockStorage.payEvent.mockResolvedValue({ ...JOB, paid_on: '2026-12-01', paid_amount: 412, payment_ref: 'chk 9' });
    res = await runCLI(['event', 'pay', ID, '--payment-ref', 'chk 9']);
    expect(res.exitCode).toBe(0);
    expect(mockStorage.payEvent).toHaveBeenCalledWith(ID, { payment_ref: 'chk 9' });
  });

  test('--clear blanks all three, and combines with nothing', async () => {
    mockStorage.getEvent.mockResolvedValue({ ...JOB, paid_on: '2026-12-01', archive: [], follow_ups: [] });
    mockStorage.payEvent.mockResolvedValue({ ...JOB });
    const { output } = await runCLI(['event', 'pay', ID, '--clear']);
    expect(mockStorage.payEvent).toHaveBeenCalledWith(ID, { paid_on: null, paid_amount: null, payment_ref: null });
    expect(output).toBe('Cleared the payment of: Replaced condensate pump [0f8e2c1a]');

    mockStorage.payEvent.mockClear();
    const res = await runCLI(['event', 'pay', ID, '--clear', '--paid-on', '2026-12-01']);
    expect(res.exitCode).toBe(1);
    expect(res.errors).toMatch(/--clear/);
    expect(mockStorage.payEvent).not.toHaveBeenCalled();
  });

  test('--clear on an unpaid event is an error, with no write and no audit', async () => {
    process.env.BRAINY_RUN_ID = 'run-1';
    mockStorage.getEvent.mockResolvedValue({ ...JOB, archive: [], follow_ups: [] });
    const { exitCode, errors } = await runCLI(['event', 'pay', ID, '--clear']);
    expect(exitCode).toBe(1);
    expect(errors).toMatch(/isn't paid: nothing to clear/);
    expect(mockStorage.payEvent).not.toHaveBeenCalled();
    expect(mockStorage.recordRunEvent).not.toHaveBeenCalled();
  });

  test('validates dates and amounts', async () => {
    mockStorage.getEvent.mockResolvedValue({ ...JOB, archive: [], follow_ups: [] });
    for (const flags of [['--paid-on', '2999-01-01'], ['--paid-on', 'today'], ['--paid-amount', '1.234']]) {
      const { exitCode } = await runCLI(['event', 'pay', ID, ...flags]);
      expect(exitCode).toBe(1);
    }
    expect(mockStorage.payEvent).not.toHaveBeenCalled();
  });

  test('is audited inside a job run', async () => {
    process.env.BRAINY_RUN_ID = 'run-1';
    mockStorage.getEvent.mockResolvedValue({ ...JOB, archive: [], follow_ups: [] });
    mockStorage.payEvent.mockResolvedValue({ ...JOB, paid_on: '2026-12-01', paid_amount: 412 });
    await runCLI(['event', 'pay', ID, '--paid-on', '2026-12-01']);
    expect(mockStorage.recordRunEvent).toHaveBeenCalledWith(expect.objectContaining({
      action: 'pay', targetType: 'event', target: ID, detail: 'paid_on, paid_amount',
    }));
  });
});

describe('event delete', () => {
  test('deletes by short id and names what it deleted', async () => {
    mockStorage.deleteEvent.mockResolvedValue({ id: ID, title: 'Replaced condensate pump', deleted: true });
    const { output, exitCode } = await runCLI(['event', 'delete', '0f8e2c1a']);
    expect(exitCode).toBe(0);
    expect(mockStorage.deleteEvent).toHaveBeenCalledWith(ID);
    expect(output).toBe('Deleted event: Replaced condensate pump [0f8e2c1a]');
  });

  test('is audited inside a job run', async () => {
    process.env.BRAINY_RUN_ID = 'run-1';
    mockStorage.deleteEvent.mockResolvedValue({ id: ID, title: 'Replaced condensate pump', deleted: true });
    await runCLI(['event', 'delete', ID]);
    expect(mockStorage.recordRunEvent).toHaveBeenCalledWith(expect.objectContaining({
      action: 'delete', targetType: 'event', target: ID, detail: 'Replaced condensate pump',
    }));
  });

  test('not found', async () => {
    const { exitCode, errors } = await runCLI(['event', 'delete', 'ffff']);
    expect(exitCode).toBe(1);
    expect(errors).toBe("Event 'ffff' not found");
    expect(mockStorage.deleteEvent).not.toHaveBeenCalled();
  });
});

describe('event kinds', () => {
  test('lists the vocabulary', async () => {
    mockStorage.listEventKinds.mockResolvedValue([
      { kind: 'job', description: 'A vendor or contractor did work' },
      { kind: 'maintenance', description: 'Upkeep done yourself' },
    ]);
    const { output } = await runCLI(['event', 'kinds']);
    expect(output).toBe('- job — A vendor or contractor did work\n- maintenance — Upkeep done yourself');
  });
});

describe('event help and unknown actions', () => {
  test('help lists every action', async () => {
    const { output } = await runCLI(['event', 'help']);
    for (const a of ['record', 'list', 'get', 'pay', 'delete', 'kinds']) expect(output).toContain(`  ${a}`);
  });

  test('an unknown action exits 1', async () => {
    const { exitCode, errors } = await runCLI(['event', 'edit', ID]);
    expect(exitCode).toBe(1);
    expect(errors).toMatch(/Unknown event action: edit/);
  });
});

describe('todo complete with an event', () => {
  const RESULT = { name: 'fix-pump', year_month: '2026_11', outcome: 'done', next: null, rule_stopped: false, event_id: ID };

  test('records the event in the same call and reports it', async () => {
    mockStorage.completeTodo.mockResolvedValue(RESULT);
    const { output, exitCode } = await runCLI([
      'todo', 'complete', 'fix-pump', '--date', '2026-11-20', '--event-kind', 'job', '--event-title', 'Replaced condensate pump',
      '--vendor', 'Bright Plumbing', '--asset', 'Liberty LCU-20S', '--amount', '412', '--reference', '308',
      '--event-notes', 'Old CP-22 retired', '--event-date', '2026-11-19',
    ]);
    expect(exitCode).toBe(0);
    expect(mockStorage.completeTodo).toHaveBeenCalledWith('fix-pump', {
      completionDate: '2026-11-20', summaryText: undefined, outcome: 'done',
      event: {
        kind: 'job', title: 'Replaced condensate pump', occurred_on: '2026-11-19', vendor: 'Bright Plumbing',
        asset: 'Liberty LCU-20S', amount: 412, reference: '308', notes: 'Old CP-22 retired',
      },
    });
    expect(output).toBe('Completed: fix-pump -> 2026_11\nEvent: job "Replaced condensate pump" [0f8e2c1a]');
  });

  test('takes the event from --event-file', async () => {
    mockStorage.completeTodo.mockResolvedValue(RESULT);
    const file = tmpFile({ kind: 'maintenance', title: 'Oiled the boards', details: { oil: 'mineral' } });
    await runCLI(['todo', 'complete', 'oil-boards', '--event-file', file]);
    expect(mockStorage.completeTodo).toHaveBeenCalledWith('oil-boards', {
      completionDate: localDate(), summaryText: undefined, outcome: 'done',
      event: { kind: 'maintenance', title: 'Oiled the boards', details: { oil: 'mineral' } },
    });
  });

  test('--event-file refuses source fields (they come from the TODO)', async () => {
    const file = tmpFile({ kind: 'maintenance', title: 't', source: 'email' });
    const { exitCode, errors } = await runCLI(['todo', 'complete', 'x', '--event-file', file]);
    expect(exitCode).toBe(1);
    expect(errors).toMatch(/Unknown event field "source"/);
  });

  test.each([
    [['--vendor', 'v'], /--vendor describes an event and needs --event-kind and --event-title\./],
    [['--vendor', 'v', '--asset', 'a'], /--vendor, --asset describe an event and need --event-kind and --event-title\./],
    [['--event-title', 't'], /--event-title describes an event and needs --event-kind\./],
    [['--event-kind', 'job', '--event-title', ' '], /--event-title is blank/],
    [['--event-kind', 'job'], /--event-kind needs --event-title/],
    [['--event-kind', 'job', '--event-title', 't', '--amount', 'x'], /--amount/],
    [['--event-kind', 'job', '--event-title', 't', '--event-date', '2999-01-01'], /in the future/],
    [['--event-kind', 'job', '--event-title', 't', '--date', '2999-01-01'], /in the future/],
    [['--event-file', 'x.json', '--event-kind', 'job'], /--event-file.*--event-kind/],
  ])('refuses %j before any network call', async (flags, message) => {
    const { exitCode, errors } = await runCLI(['todo', 'complete', 'x', ...flags]);
    expect(exitCode).toBe(1);
    expect(errors).toMatch(message);
    expect(mockStorage.completeTodo).not.toHaveBeenCalled();
  });

  test('skip and archive take no event flags', async () => {
    for (const args of [['todo', 'skip', 'x', '--vendor', 'v'], ['todo', 'skip', 'x', '--event-kind', 'job'],
      ['todo', 'archive', 'x', '--summary-text', 's', '--event-kind', 'job']]) {
      const { exitCode, errors } = await runCLI(args);
      expect(exitCode).toBe(1);
      expect(errors).toMatch(/Unknown or unsupported flag/);
    }
    expect(mockStorage.completeTodo).not.toHaveBeenCalled();
  });

  test('audits the completion and the event inside a job run', async () => {
    process.env.BRAINY_RUN_ID = 'run-1';
    mockStorage.completeTodo.mockResolvedValue(RESULT);
    await runCLI(['todo', 'complete', 'fix-pump', '--event-kind', 'job', '--event-title', 'Replaced pump', '--vendor', 'v']);
    expect(mockStorage.recordRunEvent).toHaveBeenCalledWith(expect.objectContaining({ action: 'complete', targetType: 'todo', target: 'fix-pump' }));
    expect(mockStorage.recordRunEvent).toHaveBeenCalledWith(expect.objectContaining({
      action: 'record', targetType: 'event', target: ID, detail: 'job: Replaced pump',
    }));
  });
});

describe('completion dates default to the local date, not UTC', () => {
  // 17:30 on Dec 4 in Seattle is already Dec 5 in UTC (the database's current_date).
  const savedTz = process.env.TZ;
  beforeEach(() => {
    process.env.TZ = 'America/Los_Angeles';
    jest.useFakeTimers({ now: new Date('2026-12-05T01:30:00Z'), doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask', 'setTimeout', 'clearTimeout'] });
  });
  afterEach(() => {
    jest.useRealTimers();
    if (savedTz === undefined) delete process.env.TZ; else process.env.TZ = savedTz;
  });

  test.each([
    [['todo', 'complete', 'x'], { completionDate: '2026-12-04', summaryText: undefined, outcome: 'done' }],
    [['todo', 'skip', 'x'], { completionDate: '2026-12-04', summaryText: undefined, outcome: 'skipped' }],
    [['todo', 'archive', 'x', '--summary-text', 's'], { completionDate: '2026-12-04', summaryText: 's', outcome: 'done' }],
  ])('%j', async (args, options) => {
    mockStorage.completeTodo.mockResolvedValue({ name: 'x', year_month: '2026_12', next: null });
    await runCLI(args);
    expect(mockStorage.completeTodo).toHaveBeenCalledWith('x', options);
  });

  test('event record is dated the local today, and the local tomorrow is the future', async () => {
    mockStorage.recordEvent.mockResolvedValue(JOB);
    await runCLI(['event', 'record', '--kind', 'maintenance', '--title', 't']);
    expect(mockStorage.recordEvent.mock.calls[0][0].occurred_on).toBe('2026-12-04');
    const { exitCode, errors } = await runCLI(['event', 'record', '--kind', 'maintenance', '--title', 't', '--date', '2026-12-05']);
    expect(exitCode).toBe(1);
    expect(errors).toMatch(/2026-12-05 is in the future/);
  });
});

describe('todo create / update --event-id', () => {
  test('create links a follow-up TODO to an event by short id', async () => {
    mockStorage.createTodo.mockResolvedValue({ name: 'pay-invoice-308', status: 'inbox' });
    const { exitCode } = await runCLI(['todo', 'create', '--name', 'pay-invoice-308', '--summary', 'Pay it', '--event-id', '0f8e2c1a']);
    expect(exitCode).toBe(0);
    expect(mockStorage.createTodo).toHaveBeenCalledWith(expect.objectContaining({ name: 'pay-invoice-308', event_id: ID }));
  });

  test('update sets and clears the link', async () => {
    mockStorage.updateTodo.mockResolvedValue({ name: 'x', status: 'active' });
    await runCLI(['todo', 'update', 'x', '--event-id', '0f8e']);
    expect(mockStorage.updateTodo).toHaveBeenLastCalledWith('x', { event_id: ID });
    await runCLI(['todo', 'update', 'x', '--event-id', '']);
    expect(mockStorage.updateTodo).toHaveBeenLastCalledWith('x', { event_id: null });
  });

  test('create refuses an empty --event-id (there is no link to clear)', async () => {
    const { exitCode, errors } = await runCLI(['todo', 'create', '--name', 'x', '--event-id', '']);
    expect(exitCode).toBe(1);
    expect(errors).toMatch(/--event-id requires a non-empty value/);
    expect(mockStorage.createTodo).not.toHaveBeenCalled();
  });

  test('an unknown event is refused', async () => {
    const { exitCode, errors } = await runCLI(['todo', 'update', 'x', '--event-id', 'ffff']);
    expect(exitCode).toBe(1);
    expect(errors).toBe("Event 'ffff' not found");
    expect(mockStorage.updateTodo).not.toHaveBeenCalled();
  });

  test('todo get shows the link', async () => {
    mockStorage.getTodo.mockResolvedValue({
      name: 'pay-invoice-308', summary: 's', status: 'active', priority: 'P2', category: 'home', notes: null,
      blocked_by: [], collateral: [], event_id: ID,
    });
    const { output } = await runCLI(['todo', 'get', 'pay-invoice-308']);
    expect(output).toContain(`Follows up on event: 0f8e2c1a (event get 0f8e2c1a)`);
  });
});

describe('a database older than this code', () => {
  test.each([
    ['PGRST202', 'Could not find the function public.brainy_complete_todo(p_completed_on, p_event, p_name, p_outcome) in the schema cache'],
    ['PGRST205', "Could not find the table 'public.brainy_events' in the schema cache"],
    ['PGRST204', "Could not find the 'event_id' column of 'brainy_todos' in the schema cache"],
  ])('%s says to run sql/setup.sql', async (code, message) => {
    mockStorage.listEvents.mockRejectedValue(Object.assign(new Error(message), { code }));
    const { exitCode, errors } = await runCLI(['event', 'list']);
    expect(exitCode).toBe(1);
    expect(errors).toMatch(/^Error: Database schema is behind: run sql\/setup\.sql in the Supabase SQL editor\./);
    expect(errors).toContain(message);
  });

  test('other schema-cache errors are reported as they are', async () => {
    mockStorage.listEvents.mockRejectedValue(Object.assign(new Error("Could not find the table 'public.other'"), { code: 'PGRST205' }));
    const { errors } = await runCLI(['event', 'list']);
    expect(errors).toBe("Error: Could not find the table 'public.other'");
  });
});
