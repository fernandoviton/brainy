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

// stdinBytes: piped input; without it stdin is an interactive terminal.
function runCLI(args, stdinBytes) {
  return run(main, args, stdinBytes === undefined ? { tty: true } : { stdin: stdinBytes });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockStorage.upsertKnowledge.mockResolvedValue({ path: 'x.md', upserted: true });
});

function lastContent() {
  return mockStorage.upsertKnowledge.mock.calls[0][0].content;
}

describe('readStdin encoding handling', () => {
  test('UTF-8 happy path preserves em-dash and arrow', async () => {
    const bytes = Buffer.from('hello — world →\n', 'utf8');
    const { errors } = await runCLI(['knowledge', 'upsert', 'x.md', '--stdin'], bytes);
    expect(lastContent()).toBe('hello — world →\n');
    expect(errors.join('\n')).not.toMatch(/cp1252/);
  });

  test('UTF-8 BOM is stripped', async () => {
    const bom = Buffer.from([0xEF, 0xBB, 0xBF]);
    const body = Buffer.from('hello — world', 'utf8');
    const bytes = Buffer.concat([bom, body]);
    const { errors } = await runCLI(['knowledge', 'upsert', 'x.md', '--stdin'], bytes);
    expect(lastContent()).toBe('hello — world');
    expect(errors.join('\n')).not.toMatch(/cp1252/);
  });

  test('cp1252 fallback decodes em-dash byte 0x97 to —', async () => {
    // "hello " + 0x97 (cp1252 em-dash) + " world"
    const bytes = Buffer.concat([
      Buffer.from('hello ', 'ascii'),
      Buffer.from([0x97]),
      Buffer.from(' world', 'ascii'),
    ]);
    const { errors } = await runCLI(['knowledge', 'upsert', 'x.md', '--stdin'], bytes);
    expect(lastContent()).toBe('hello — world');
    expect(errors.join('\n')).toMatch(/cp1252/);
  });

  test('ASCII-only content emits no fallback notice', async () => {
    const bytes = Buffer.from('plain ascii\n', 'ascii');
    const { errors } = await runCLI(['knowledge', 'upsert', 'x.md', '--stdin'], bytes);
    expect(lastContent()).toBe('plain ascii\n');
    expect(errors.join('\n')).not.toMatch(/cp1252/);
  });

  test('bare 0xFF byte falls back to cp1252', async () => {
    const bytes = Buffer.concat([
      Buffer.from('a', 'ascii'),
      Buffer.from([0xFF]),
      Buffer.from('b', 'ascii'),
    ]);
    const { errors } = await runCLI(['knowledge', 'upsert', 'x.md', '--stdin'], bytes);
    // 0xFF in cp1252 is U+00FF (ÿ)
    expect(lastContent()).toBe('aÿb');
    expect(errors.join('\n')).toMatch(/cp1252/);
  });

  test('ambiguous bytes 0xC3 0xA9 decode as UTF-8 é (not cp1252 Ã©)', async () => {
    const bytes = Buffer.from([0xC3, 0xA9]);
    const { errors } = await runCLI(['knowledge', 'upsert', 'x.md', '--stdin'], bytes);
    expect(lastContent()).toBe('é');
    expect(errors.join('\n')).not.toMatch(/cp1252/);
  });
});
