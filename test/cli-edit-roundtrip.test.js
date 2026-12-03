// The file round-trip edit workflow: `knowledge get --out` / `todo get --out`
// dump exact content to a file, `knowledge upsert --if-version` refuses a stale
// write, and --file decodes UTF-16 / rejects non-UTF-8 (Windows PowerShell 5's
// default encodings) instead of storing mojibake.
const fs = require('fs');
const os = require('os');
const path = require('path');

const mockStorage = {
  listCaptures: jest.fn(), resolveCaptureId: jest.fn(), getCapture: jest.fn(), processCapture: jest.fn(),
  downloadMedia: jest.fn(), uploadCaptureMedia: jest.fn(), listTodos: jest.fn(), getTodo: jest.fn(),
  createTodo: jest.fn(), updateTodo: jest.fn(), deleteTodo: jest.fn(), archiveTodo: jest.fn(),
  listKnowledge: jest.fn(), getKnowledge: jest.fn(), upsertKnowledge: jest.fn(), checkIntegrity: jest.fn(),
  promoteScheduled: jest.fn(), listCollateral: jest.fn(), addCollateral: jest.fn(), removeCollateral: jest.fn(),
  getCollateral: jest.fn(), listKnowledgeAttachments: jest.fn(), addKnowledgeAttachment: jest.fn(),
  removeKnowledgeAttachment: jest.fn(), getKnowledgeAttachment: jest.fn(), recordRunEvent: jest.fn(),
};
jest.mock('../backend/storage', () => ({ getStorage: () => mockStorage }));
jest.mock('../backend/capture-service', () => ({
  listCapturesWithMedia: jest.fn(), getCapture: jest.fn(), processCapture: jest.fn(), getCaptureMediaUrls: jest.fn(),
}));

const { main } = require('../backend/cli.js');

function runCLI(args) {
  const saved = { argv: process.argv, exit: process.exit, log: console.log, error: console.error, tty: process.stdin.isTTY };
  const output = []; const errors = []; let exitCode = 0; let exited = false;
  process.argv = ['node', 'backend/cli.js', ...args];
  console.log = (...a) => output.push(a.join(' '));
  console.error = (...a) => errors.push(a.join(' '));
  // A real process.exit stops at the first call; this fake throws, so main's
  // outer catch would call exit(1) again. Keep the first code.
  process.exit = (code) => { if (!exited) { exited = true; exitCode = code; } throw new Error(`EXIT_${code}`); };
  process.stdin.isTTY = true;
  return main().catch(() => {}).then(() => {
    process.argv = saved.argv; process.exit = saved.exit; console.log = saved.log;
    console.error = saved.error; process.stdin.isTTY = saved.tty;
    return { output, errors, exitCode };
  });
}

let dir;
beforeEach(() => {
  jest.clearAllMocks();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brainy-edit-'));
  mockStorage.listKnowledgeAttachments.mockResolvedValue([]);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const BODY = "# Fernando's notes\n\nDon't add a trailing newline — keep it exact.";

describe('knowledge get --out', () => {
  test('writes the exact content (no added newline) and prints the version and the upsert command', async () => {
    mockStorage.getKnowledge.mockResolvedValue({ path: 'a/b.md', topic: 't', summary: 's', content: BODY, version: 'v1' });
    const out = path.join(dir, 'sub', 'b.md');
    const { output, exitCode } = await runCLI(['knowledge', 'get', 'a/b.md', '--out', out]);
    expect(exitCode).toBe(0);
    expect(fs.readFileSync(out, 'utf8')).toBe(BODY);
    const text = output.join('\n');
    expect(text).toContain('v1');
    expect(text).toContain(`knowledge upsert a/b.md --file ${out} --if-version v1`);
    expect(text).not.toContain("Fernando's notes"); // content goes to the file, not stdout
  });

  test('json format reports path, file and version', async () => {
    mockStorage.getKnowledge.mockResolvedValue({ path: 'a.md', content: 'x', version: 'v1' });
    const out = path.join(dir, 'a.md');
    const { output } = await runCLI(['knowledge', 'get', 'a.md', '--out', out, '--format', 'json']);
    expect(JSON.parse(output.join('\n'))).toMatchObject({ path: 'a.md', file: out, version: 'v1' });
  });

  test('--out without a value is rejected', async () => {
    const { exitCode } = await runCLI(['knowledge', 'get', 'a.md', '--out']);
    expect(exitCode).toBe(1);
    expect(mockStorage.getKnowledge).not.toHaveBeenCalled();
  });
});

describe('todo get --out', () => {
  test('writes the notes to the file', async () => {
    mockStorage.getTodo.mockResolvedValue({ name: 't1', notes: BODY });
    const out = path.join(dir, 't1.md');
    const { exitCode, output } = await runCLI(['todo', 'get', 't1', '--out', out]);
    expect(exitCode).toBe(0);
    expect(fs.readFileSync(out, 'utf8')).toBe(BODY);
    expect(output.join('\n')).toContain('todo update t1 --field notes --file');
  });

  test('a TODO with no notes writes an empty file', async () => {
    mockStorage.getTodo.mockResolvedValue({ name: 't1', notes: null });
    const out = path.join(dir, 't1.md');
    await runCLI(['todo', 'get', 't1', '--out', out]);
    expect(fs.readFileSync(out, 'utf8')).toBe('');
  });
});

describe('knowledge upsert --if-version', () => {
  test('passes ifVersion through', async () => {
    const f = path.join(dir, 'b.md'); fs.writeFileSync(f, BODY);
    mockStorage.upsertKnowledge.mockResolvedValue({ path: 'a.md', created: false, version: 'v2' });
    const { exitCode } = await runCLI(['knowledge', 'upsert', 'a.md', '--file', f, '--if-version', 'v1']);
    expect(exitCode).toBe(0);
    expect(mockStorage.upsertKnowledge).toHaveBeenCalledWith(expect.objectContaining({ content: BODY, ifVersion: 'v1' }));
  });

  test('a version conflict exits 3 with a re-read hint and audits nothing', async () => {
    const f = path.join(dir, 'b.md'); fs.writeFileSync(f, BODY);
    const err = Object.assign(new Error("Knowledge 'a.md' changed since version v1 (now v9)"), { code: 'VERSION_CONFLICT', currentVersion: 'v9' });
    mockStorage.upsertKnowledge.mockRejectedValue(err);
    const { exitCode, errors } = await runCLI(['knowledge', 'upsert', 'a.md', '--file', f, '--if-version', 'v1']);
    expect(exitCode).toBe(3);
    expect(errors.join('\n')).toMatch(/changed since/i);
    expect(errors.join('\n')).toContain('knowledge get a.md --out');
    expect(mockStorage.recordRunEvent).not.toHaveBeenCalled();
  });
});

describe('--file encoding', () => {
  test('UTF-16LE with BOM (PowerShell 5 Out-File default) is decoded', async () => {
    const f = path.join(dir, 'u16.md');
    fs.writeFileSync(f, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Café — ok', 'utf16le')]));
    mockStorage.upsertKnowledge.mockResolvedValue({ path: 'a.md', version: 'v2' });
    await runCLI(['knowledge', 'upsert', 'a.md', '--file', f]);
    expect(mockStorage.upsertKnowledge.mock.calls[0][0].content).toBe('Café — ok');
  });

  test('UTF-16BE with BOM is decoded', async () => {
    const f = path.join(dir, 'u16be.md');
    const le = Buffer.from('Hi —', 'utf16le');
    const be = Buffer.alloc(le.length);
    for (let i = 0; i < le.length; i += 2) { be[i] = le[i + 1]; be[i + 1] = le[i]; }
    fs.writeFileSync(f, Buffer.concat([Buffer.from([0xfe, 0xff]), be]));
    mockStorage.upsertKnowledge.mockResolvedValue({ path: 'a.md', version: 'v2' });
    await runCLI(['knowledge', 'upsert', 'a.md', '--file', f]);
    expect(mockStorage.upsertKnowledge.mock.calls[0][0].content).toBe('Hi —');
  });

  test('UTF-8 with BOM has the BOM stripped', async () => {
    const f = path.join(dir, 'bom.md');
    fs.writeFileSync(f, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('body —', 'utf8')]));
    mockStorage.upsertKnowledge.mockResolvedValue({ path: 'a.md', version: 'v2' });
    await runCLI(['knowledge', 'upsert', 'a.md', '--file', f]);
    expect(mockStorage.upsertKnowledge.mock.calls[0][0].content).toBe('body —');
  });

  test('non-UTF-8 bytes (Windows-1252 "ANSI") are rejected, nothing written', async () => {
    const f = path.join(dir, 'ansi.md');
    fs.writeFileSync(f, Buffer.from([0x43, 0x61, 0x66, 0xe9, 0x20, 0x96, 0x20, 0x6f, 0x6b])); // "Café – ok" in cp1252
    const { exitCode, errors } = await runCLI(['knowledge', 'upsert', 'a.md', '--file', f]);
    expect(exitCode).toBe(1);
    expect(errors.join('\n')).toMatch(/UTF-8/);
    expect(mockStorage.upsertKnowledge).not.toHaveBeenCalled();
  });
});
