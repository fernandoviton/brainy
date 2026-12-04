const mockStorage = {
  listCaptures: jest.fn(),
  resolveCaptureId: jest.fn(),
  getCapture: jest.fn(),
  processCapture: jest.fn(),
  downloadMedia: jest.fn(),
  uploadCaptureMedia: jest.fn(),
  listTodos: jest.fn(),
  getTodo: jest.fn(),
  createTodo: jest.fn(),
  updateTodo: jest.fn(),
  deleteTodo: jest.fn(),
  archiveTodo: jest.fn(),
  listKnowledge: jest.fn(),
  getKnowledge: jest.fn(),
  searchKnowledge: jest.fn(),
  upsertKnowledge: jest.fn(),
  checkIntegrity: jest.fn(),
  promoteScheduled: jest.fn(),
  recordEvent: jest.fn(),
  listEvents: jest.fn(),
  resolveEventId: jest.fn(),
  getEvent: jest.fn(),
  payEvent: jest.fn(),
  deleteEvent: jest.fn(),
  listEventKinds: jest.fn(),
  listCollateral: jest.fn(),
  addCollateral: jest.fn(),
  removeCollateral: jest.fn(),
  getCollateral: jest.fn(),
  listKnowledgeAttachments: jest.fn(),
  addKnowledgeAttachment: jest.fn(),
  removeKnowledgeAttachment: jest.fn(),
  getKnowledgeAttachment: jest.fn(),
};

jest.mock('../backend/storage', () => ({
  getStorage: () => mockStorage,
}));

jest.mock('../backend/capture-service', () => ({
  listCapturesWithMedia: jest.fn(),
  getCapture: jest.fn(),
  processCapture: jest.fn(),
  getCaptureMediaUrls: jest.fn(),
}));

const { main } = require('../backend/cli.js');
const { runCLI: run } = require('./helpers/run-cli');

// stdinText: piped input; without it stdin is an interactive terminal.
function runCLI(args, stdinText) {
  return run(main, args, stdinText === undefined ? { tty: true } : { stdin: stdinText });
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('knowledge upsert --summary', () => {
  test('passes --summary value to upsertKnowledge', async () => {
    mockStorage.upsertKnowledge.mockResolvedValue({ path: 'a.md', upserted: true });

    await runCLI(
      ['knowledge', 'upsert', 'a.md', '--topic', 'X', '--summary', 'Y', '--stdin'],
      'hello content',
    );

    expect(mockStorage.upsertKnowledge).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'a.md', topic: 'X', summary: 'Y', content: 'hello content' }),
    );
  });

  test('summary is undefined when --summary not given', async () => {
    mockStorage.upsertKnowledge.mockResolvedValue({ path: 'a.md', upserted: true });

    await runCLI(['knowledge', 'upsert', 'a.md', '--stdin'], 'body');

    const call = mockStorage.upsertKnowledge.mock.calls[0][0];
    expect(call.summary).toBeUndefined();
  });
});

describe('knowledge list text format', () => {
  // Rows used to print as "  a.md (yaml)" until the format column was dropped
  // (58c62da). Exact lines catch any suffix, "(undefined)" included; the format
  // keys catch a suffix printed only when a row has one.
  test('prints just the path per row, with no (yaml) / (markdown) suffix', async () => {
    mockStorage.listKnowledge.mockResolvedValue([
      { path: 'a.md', topic: 'A', summary: 's', format: 'yaml' },
      { path: 'b.md', topic: 'B', summary: '', format: 'markdown' },
      { path: 'c.md', topic: 'C', summary: '' },
    ]);

    const { output, exitCode } = await runCLI(['knowledge', 'list']);
    expect(exitCode).toBe(0);
    expect(output).toEqual(['  a.md', '  b.md', '  c.md']);
  });
});

describe('knowledge attachment', () => {
  test('add passes the entry path, file path and replace flag', async () => {
    mockStorage.addKnowledgeAttachment.mockResolvedValue({ filename: 'a.pdf', content_type: 'application/pdf', replaced: false });

    const { output, exitCode } = await runCLI(['knowledge', 'attachment', 'add', 'home/hvac/leak.md', '/tmp/a.pdf']);

    expect(exitCode).toBe(0);
    expect(mockStorage.addKnowledgeAttachment).toHaveBeenCalledWith('home/hvac/leak.md', '/tmp/a.pdf', { replace: false });
    expect(output.join('\n')).toBe('Added: a.pdf (application/pdf)');
  });

  test('add --replace reports a replacement', async () => {
    mockStorage.addKnowledgeAttachment.mockResolvedValue({ filename: 'a.pdf', content_type: 'application/pdf', replaced: true });

    const { output } = await runCLI(['knowledge', 'attachment', 'add', 'k.md', '/tmp/a.pdf', '--replace']);

    expect(mockStorage.addKnowledgeAttachment).toHaveBeenCalledWith('k.md', '/tmp/a.pdf', { replace: true });
    expect(output.join('\n')).toBe('Replaced: a.pdf (application/pdf)');
  });

  test('list prints one line per file', async () => {
    mockStorage.listKnowledgeAttachments.mockResolvedValue([
      { filename: 'a.pdf', content_type: 'application/pdf' },
      { filename: 'b.jpg', content_type: 'image/jpeg' },
    ]);

    const { output } = await runCLI(['knowledge', 'attachment', 'list', 'k.md']);

    expect(output).toEqual(['- a.pdf (application/pdf)', '- b.jpg (image/jpeg)']);
  });

  test('get prints a signed URL', async () => {
    mockStorage.getKnowledgeAttachment.mockResolvedValue({ filename: 'a.pdf', content_type: 'application/pdf', url: 'https://signed/x' });

    const { output } = await runCLI(['knowledge', 'attachment', 'get', 'k.md', 'a.pdf']);

    expect(mockStorage.getKnowledgeAttachment).toHaveBeenCalledWith('k.md', 'a.pdf');
    expect(output.join('\n')).toBe('a.pdf (application/pdf): https://signed/x');
  });

  test('remove deletes by filename', async () => {
    mockStorage.removeKnowledgeAttachment.mockResolvedValue({ filename: 'a.pdf', removed: true });

    const { output } = await runCLI(['knowledge', 'attachment', 'remove', 'k.md', 'a.pdf']);

    expect(mockStorage.removeKnowledgeAttachment).toHaveBeenCalledWith('k.md', 'a.pdf');
    expect(output.join('\n')).toBe('Removed: a.pdf');
  });

  test('unknown sub-action exits 1', async () => {
    const { exitCode, errors } = await runCLI(['knowledge', 'attachment', 'frob', 'k.md']);

    expect(exitCode).toBe(1);
    expect(errors).toEqual(['Unknown attachment action: frob']);
  });
});

describe('knowledge get shows attachments', () => {
  beforeEach(() => {
    mockStorage.getKnowledge.mockResolvedValue({ path: 'k.md', topic: 'K', summary: 's', content: '# body' });
  });

  test('text output lists attachment filenames after the content', async () => {
    mockStorage.listKnowledgeAttachments.mockResolvedValue([
      { filename: 'a.pdf', content_type: 'application/pdf' },
      { filename: 'b.jpg', content_type: 'image/jpeg' },
    ]);

    const { output } = await runCLI(['knowledge', 'get', 'k.md']);

    expect(output.join('\n')).toBe('# body\n\nAttachments: a.pdf, b.jpg');
  });

  test('json output carries an attachments array', async () => {
    mockStorage.listKnowledgeAttachments.mockResolvedValue([{ filename: 'a.pdf', content_type: 'application/pdf' }]);

    const { output } = await runCLI(['knowledge', 'get', 'k.md', '--format', 'json']);

    expect(JSON.parse(output.join('\n')).attachments).toEqual(['a.pdf']);
  });

  test('no attachments → content only', async () => {
    mockStorage.listKnowledgeAttachments.mockResolvedValue([]);

    const { output } = await runCLI(['knowledge', 'get', 'k.md']);

    expect(output.join('\n')).toBe('# body');
  });
});

// Error paths: exit 1, exactly the one message, and nothing beyond the read.
describe('knowledge error paths', () => {
  const storageCalls = () => Object.keys(mockStorage).filter((k) => mockStorage[k].mock.calls.length);

  test('knowledge get of an unknown path is reported after the one read', async () => {
    mockStorage.getKnowledge.mockResolvedValue(null);
    const { exitCode, errors, output } = await runCLI(['knowledge', 'get', 'no/such.md']);
    expect(exitCode).toBe(1);
    expect(errors).toEqual(["Knowledge 'no/such.md' not found"]);
    expect(output).toEqual([]);
    expect(storageCalls()).toEqual(['getKnowledge']);
  });

  test('an unknown knowledge action is reported, with the knowledge help on stdout', async () => {
    const { exitCode, errors, output } = await runCLI(['knowledge', 'explode']);
    expect(exitCode).toBe(1);
    expect(errors).toEqual(['Unknown knowledge action: explode\n']);
    expect(output.join('\n')).toMatch(/^Usage: node backend\/cli\.js knowledge /);
    expect(storageCalls()).toEqual([]);
  });
});

describe('knowledge search', () => {
  const ROWS = [
    { path: 'contractors/bright-plumbing.md', topic: 'bright-plumbing', summary: 'Plumber we use', updated_at: '2026-11-01T00:00:00Z' },
    { path: 'home/hvac/condensate-pumps.md', topic: 'condensate-pumps', summary: '', updated_at: '2026-10-01T00:00:00Z' },
  ];

  test('passes the quoted query to storage and prints path — summary per match', async () => {
    mockStorage.searchKnowledge.mockResolvedValue(ROWS);

    const { output, exitCode } = await runCLI(['knowledge', 'search', 'Bright Plumbing']);

    expect(exitCode).toBe(0);
    expect(mockStorage.searchKnowledge).toHaveBeenCalledWith('Bright Plumbing', { prefix: undefined, limit: undefined });
    expect(output).toEqual([
      '  contractors/bright-plumbing.md — Plumber we use',
      '  home/hvac/condensate-pumps.md',
    ]);
  });

  test('several unquoted words are the same query as one quoted string', async () => {
    mockStorage.searchKnowledge.mockResolvedValue([]);

    const { exitCode } = await runCLI(['knowledge', 'search', 'Bright', 'Plumbing', 'pump']);

    expect(exitCode).toBe(0);
    expect(mockStorage.searchKnowledge).toHaveBeenCalledWith('Bright Plumbing pump', { prefix: undefined, limit: undefined });
  });

  test('--prefix and --limit are passed through', async () => {
    mockStorage.searchKnowledge.mockResolvedValue([]);

    const { exitCode } = await runCLI(['knowledge', 'search', 'pump', '--prefix', 'home/', '--limit=5']);

    expect(exitCode).toBe(0);
    expect(mockStorage.searchKnowledge).toHaveBeenCalledWith('pump', { prefix: 'home/', limit: 5 });
  });

  test('no match prints a line saying so and exits 0', async () => {
    mockStorage.searchKnowledge.mockResolvedValue([]);

    const { output, exitCode } = await runCLI(['knowledge', 'search', 'zebra', '--prefix', 'home/']);

    expect(exitCode).toBe(0);
    expect(output).toEqual(['No knowledge entries match "zebra" under home/']);
  });

  test('--format json prints the rows (an empty array when nothing matches)', async () => {
    mockStorage.searchKnowledge.mockResolvedValue(ROWS);
    const found = await runCLI(['knowledge', 'search', 'pump', '--format', 'json']);
    expect(found.exitCode).toBe(0);
    expect(JSON.parse(found.output.join('\n'))).toEqual(ROWS);

    mockStorage.searchKnowledge.mockResolvedValue([]);
    const none = await runCLI(['knowledge', 'search', 'zebra', '--format', 'json']);
    expect(none.exitCode).toBe(0);
    expect(JSON.parse(none.output.join('\n'))).toEqual([]);
  });

  test.each([
    ['no query', ['knowledge', 'search']],
    ['an empty query', ['knowledge', 'search', '']],
    ['a whitespace-only query', ['knowledge', 'search', '  ', '\t']],
  ])('%s exits 1 with a usage message and no storage call', async (_what, argv) => {
    const { errors, exitCode } = await runCLI(argv);

    expect(exitCode).toBe(1);
    expect(errors.join('\n')).toMatch(/^knowledge search: give the text to search for\nUsage: knowledge search <text>/);
    expect(mockStorage.searchKnowledge).not.toHaveBeenCalled();
  });

  test('more than 20 words exits 1 before any storage call', async () => {
    const words = Array.from({ length: 21 }, (_, i) => `w${i}`);
    const { errors, exitCode } = await runCLI(['knowledge', 'search', ...words]);

    expect(exitCode).toBe(1);
    expect(errors.join('\n')).toMatch(/^knowledge search: too many words \(21; at most 20\)/);
    expect(mockStorage.searchKnowledge).not.toHaveBeenCalled();
  });

  test('a query over 500 characters exits 1 before any storage call', async () => {
    const { errors, exitCode } = await runCLI(['knowledge', 'search', 'x'.repeat(501)]);

    expect(exitCode).toBe(1);
    expect(errors.join('\n')).toMatch(/^knowledge search: query too long \(501 characters; at most 500\)/);
    expect(mockStorage.searchKnowledge).not.toHaveBeenCalled();
  });

  test('20 words and 500 characters are accepted', async () => {
    mockStorage.searchKnowledge.mockResolvedValue([]);
    const twenty = await runCLI(['knowledge', 'search', ...Array.from({ length: 20 }, (_, i) => `w${i}`)]);
    expect(twenty.exitCode).toBe(0);
    const long = await runCLI(['knowledge', 'search', 'x'.repeat(500)]);
    expect(long.exitCode).toBe(0);
    expect(mockStorage.searchKnowledge).toHaveBeenCalledTimes(2);
  });

  test.each(['0', '-1', '2.5', 'ten', '99999999999999999999'])('--limit %s exits 1 without a storage call', async (limit) => {
    const { errors, exitCode } = await runCLI(['knowledge', 'search', 'pump', `--limit=${limit}`]);

    expect(exitCode).toBe(1);
    expect(errors.join('\n')).toMatch(new RegExp(`knowledge search: --limit must be a positive whole number \\(got "${limit.replace('.', '\\.')}"\\)`));
    expect(mockStorage.searchKnowledge).not.toHaveBeenCalled();
  });

  test('knowledge help lists the search action', async () => {
    const { output, exitCode } = await runCLI(['knowledge', '--help']);

    expect(exitCode).toBe(0);
    const help = output.join('\n');
    expect(help).toMatch(/search <text> \[--prefix <path>\] \[--limit <n>\]/);
    expect(help).toMatch(/--prefix is a case-sensitive path prefix/);
    expect(help).toMatch(/A word starting with - is read as a flag/);
  });
});
