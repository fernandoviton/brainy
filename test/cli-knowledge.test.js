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
  upsertKnowledge: jest.fn(),
  checkIntegrity: jest.fn(),
  promoteScheduled: jest.fn(),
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
