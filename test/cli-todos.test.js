const mockStorage = {
  listCaptures: jest.fn(),
  getCapture: jest.fn(),
  processCapture: jest.fn(),
  downloadMedia: jest.fn(),
  uploadCaptureMedia: jest.fn(),
  listTodos: jest.fn(),
  getTodo: jest.fn(),
  createTodo: jest.fn(),
  updateTodo: jest.fn(),
  deleteTodo: jest.fn(),
  completeTodo: jest.fn(),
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

function runCLI(args) {
  return run(main, args);
}

beforeEach(() => {
  jest.clearAllMocks();
});

// ---------------------------------------------------------------------------
// Chunk 1: has_folder removed
// ---------------------------------------------------------------------------
describe('todo list — no has_folder', () => {
  test('plain text output does not contain has_folder', async () => {
    mockStorage.listTodos.mockResolvedValue([
      { name: 'fix-bug', summary: 'Fix the bug', status: 'active', priority: 'P1', category: 'dev', created_date: '2026-01-01', due: null, scheduled_date: null, blocked_by: [] },
    ]);

    const { output } = await runCLI(['todo', 'list']);
    const full = output.join('\n');
    expect(full).not.toContain('has_folder');
    expect(full).toContain('fix-bug');
  });

  test('json output does not include has_folder key', async () => {
    mockStorage.listTodos.mockResolvedValue([
      { name: 'fix-bug', summary: 'Fix the bug', status: 'active', priority: 'P1', category: 'dev', created_date: '2026-01-01', due: null, scheduled_date: null, blocked_by: [] },
    ]);

    const { output } = await runCLI(['todo', 'list', '--format', 'json']);
    const parsed = JSON.parse(output.join('\n'));
    expect(parsed[0]).not.toHaveProperty('has_folder');
  });
});

describe('todo get — no has_folder', () => {
  test('plain text output does not contain has_folder', async () => {
    mockStorage.getTodo.mockResolvedValue({
      name: 'fix-bug', summary: 'Fix the bug', status: 'active', priority: 'P1',
      category: 'dev', created_date: '2026-01-01', due: null, scheduled_date: null,
      blocked_by: [], notes: 'some notes', collateral: [],
    });

    const { output } = await runCLI(['todo', 'get', 'fix-bug']);
    const full = output.join('\n');
    expect(full).not.toContain('has_folder');
  });

  test('json output does not include has_folder key', async () => {
    mockStorage.getTodo.mockResolvedValue({
      name: 'fix-bug', summary: 'Fix the bug', status: 'active', priority: 'P1',
      category: 'dev', created_date: '2026-01-01', due: null, scheduled_date: null,
      blocked_by: [], notes: null, collateral: [],
    });

    const { output } = await runCLI(['todo', 'get', 'fix-bug', '--format', 'json']);
    const parsed = JSON.parse(output.join('\n'));
    expect(parsed).not.toHaveProperty('has_folder');
  });
});

// ---------------------------------------------------------------------------
// todo list — default to active, --all returns all
// ---------------------------------------------------------------------------
describe('todo list — default status filter', () => {
  test('with no flags, defaults to status=active', async () => {
    mockStorage.listTodos.mockResolvedValue([]);
    await runCLI(['todo', 'list']);
    expect(mockStorage.listTodos).toHaveBeenCalledWith('active');
  });

  test('--all returns all statuses (no status filter)', async () => {
    mockStorage.listTodos.mockResolvedValue([]);
    await runCLI(['todo', 'list', '--all']);
    expect(mockStorage.listTodos).toHaveBeenCalledWith(undefined);
  });

  test('--status <s> overrides default', async () => {
    mockStorage.listTodos.mockResolvedValue([]);
    await runCLI(['todo', 'list', '--status', 'inbox']);
    expect(mockStorage.listTodos).toHaveBeenCalledWith('inbox');
  });

  test('--status with --all uses explicit status', async () => {
    mockStorage.listTodos.mockResolvedValue([]);
    await runCLI(['todo', 'list', '--all', '--status', 'later']);
    expect(mockStorage.listTodos).toHaveBeenCalledWith('later');
  });
});

// ---------------------------------------------------------------------------
// Chunk 2: notes_snapshot removed from archive
// ---------------------------------------------------------------------------
describe('todo archive — no notes_snapshot', () => {
  test('completeTodo is called without notes_snapshot expectation', async () => {
    mockStorage.completeTodo.mockResolvedValue({ name: 'old-task', archived: true, year_month: '2026_04' });

    const { output } = await runCLI(['todo', 'archive', 'old-task', '--summary-text', 'Done.', '--completion-date', '2026-04-11']);
    expect(mockStorage.completeTodo).toHaveBeenCalledWith('old-task', {
      summaryText: 'Done.',
      completionDate: '2026-04-11',
      outcome: 'done',
    });
    expect(output[0]).toContain('Archived');
  });
});

// ---------------------------------------------------------------------------
// Chunk 3: todo collateral list
// ---------------------------------------------------------------------------
describe('todo collateral list', () => {
  test('outputs collateral items with content_type and text/binary indicator', async () => {
    mockStorage.listCollateral.mockResolvedValue([
      { filename: 'notes.md', content_type: 'text/markdown', is_text: true },
      { filename: 'diagram.png', content_type: 'image/png', is_text: false },
    ]);

    const { output } = await runCLI(['todo', 'collateral', 'list', 'fix-bug']);
    expect(mockStorage.listCollateral).toHaveBeenCalledWith('fix-bug');
    expect(output[0]).toContain('notes.md');
    expect(output[0]).toContain('text/markdown');
    expect(output[0]).toContain('text');
    expect(output[1]).toContain('diagram.png');
    expect(output[1]).toContain('image/png');
    expect(output[1]).toContain('binary');
  });

  test('json output returns array with is_text', async () => {
    mockStorage.listCollateral.mockResolvedValue([
      { filename: 'notes.md', content_type: 'text/markdown', is_text: true },
    ]);

    const { output } = await runCLI(['todo', 'collateral', 'list', 'fix-bug', '--format', 'json']);
    const parsed = JSON.parse(output.join('\n'));
    expect(parsed[0].is_text).toBe(true);
    expect(parsed[0].filename).toBe('notes.md');
  });

  test('missing name exits with error', async () => {
    const { errors, exitCode } = await runCLI(['todo', 'collateral', 'list']);
    expect(exitCode).toBe(1);
    expect(errors[0]).toContain('Usage');
  });
});

// ---------------------------------------------------------------------------
// Chunk 4: todo collateral add
// ---------------------------------------------------------------------------
describe('todo collateral add', () => {
  test('calls addCollateral with replace=false and prints Added', async () => {
    mockStorage.addCollateral.mockResolvedValue({ filename: 'notes.md', content_type: 'text/markdown', is_text: true, replaced: false });

    const { output } = await runCLI(['todo', 'collateral', 'add', 'fix-bug', '/tmp/notes.md']);
    expect(mockStorage.addCollateral).toHaveBeenCalledWith('fix-bug', '/tmp/notes.md', { replace: false });
    expect(output[0]).toMatch(/^Added:/);
    expect(output[0]).toContain('notes.md');
  });

  test('--replace passes replace=true and prints Replaced', async () => {
    mockStorage.addCollateral.mockResolvedValue({ filename: 'notes.md', content_type: 'text/markdown', is_text: true, replaced: true });

    const { output } = await runCLI(['todo', 'collateral', 'add', 'fix-bug', '/tmp/notes.md', '--replace']);
    expect(mockStorage.addCollateral).toHaveBeenCalledWith('fix-bug', '/tmp/notes.md', { replace: true });
    expect(output[0]).toMatch(/^Replaced:/);
    expect(output[0]).toContain('notes.md');
  });

  test('duplicate without --replace exits with error mentioning --replace', async () => {
    mockStorage.addCollateral.mockRejectedValue(new Error("Collateral 'notes.md' already exists for todo 'fix-bug'. Use --replace to overwrite."));

    const { errors, exitCode } = await runCLI(['todo', 'collateral', 'add', 'fix-bug', '/tmp/notes.md']);
    expect(exitCode).toBe(1);
    expect(errors.join('\n')).toContain('--replace');
  });

  test('missing args exits with error', async () => {
    const { errors, exitCode } = await runCLI(['todo', 'collateral', 'add', 'fix-bug']);
    expect(exitCode).toBe(1);
    expect(errors[0]).toContain('Usage');
  });
});

// ---------------------------------------------------------------------------
// Chunk 5: todo collateral remove
// ---------------------------------------------------------------------------
describe('todo collateral remove', () => {
  test('calls removeCollateral and prints confirmation', async () => {
    mockStorage.removeCollateral.mockResolvedValue({ filename: 'notes.md', removed: true });

    const { output } = await runCLI(['todo', 'collateral', 'remove', 'fix-bug', 'notes.md']);
    expect(mockStorage.removeCollateral).toHaveBeenCalledWith('fix-bug', 'notes.md');
    expect(output[0]).toContain('Removed');
    expect(output[0]).toContain('notes.md');
  });

  test('missing args exits with error', async () => {
    const { errors, exitCode } = await runCLI(['todo', 'collateral', 'remove', 'fix-bug']);
    expect(exitCode).toBe(1);
    expect(errors[0]).toContain('Usage');
  });
});

// ---------------------------------------------------------------------------
// Chunk 6: todo collateral get
// ---------------------------------------------------------------------------
describe('todo collateral get', () => {
  test('prints text content for text collateral', async () => {
    mockStorage.getCollateral.mockResolvedValue({
      filename: 'notes.md', content_type: 'text/markdown', text_content: '# My Notes\nHello',
    });

    const { output } = await runCLI(['todo', 'collateral', 'get', 'fix-bug', 'notes.md']);
    expect(mockStorage.getCollateral).toHaveBeenCalledWith('fix-bug', 'notes.md');
    expect(output.join('\n')).toContain('# My Notes');
  });

  test('prints signed URL for binary collateral', async () => {
    mockStorage.getCollateral.mockResolvedValue({
      filename: 'diagram.png', content_type: 'image/png', url: 'https://example.com/signed/diagram.png',
    });

    const { output } = await runCLI(['todo', 'collateral', 'get', 'fix-bug', 'diagram.png']);
    expect(output[0]).toContain('diagram.png');
    expect(output[0]).toContain('https://example.com/signed/diagram.png');
  });

  test('json output returns full object', async () => {
    mockStorage.getCollateral.mockResolvedValue({
      filename: 'notes.md', content_type: 'text/markdown', text_content: '# Notes',
    });

    const { output } = await runCLI(['todo', 'collateral', 'get', 'fix-bug', 'notes.md', '--format', 'json']);
    const parsed = JSON.parse(output.join('\n'));
    expect(parsed.text_content).toBe('# Notes');
  });

  test('missing args exits with error', async () => {
    const { errors, exitCode } = await runCLI(['todo', 'collateral', 'get', 'fix-bug']);
    expect(exitCode).toBe(1);
    expect(errors[0]).toContain('Usage');
  });
});

// ---------------------------------------------------------------------------
// --help / -h short-circuits to resource help WITHOUT touching storage
// ---------------------------------------------------------------------------
describe('--help on a subaction shows help and does not touch storage', () => {
  test('todo create --help prints todo help and never calls createTodo', async () => {
    const { output, exitCode } = await runCLI(['todo', 'create', '--help']);
    expect(exitCode).toBe(0);
    expect(mockStorage.createTodo).not.toHaveBeenCalled();
    expect(output.join('\n')).toContain('node backend/cli.js todo <action>');
  });

  test('todo create -h prints todo help and never calls createTodo', async () => {
    const { output, exitCode } = await runCLI(['todo', 'create', '-h']);
    expect(exitCode).toBe(0);
    expect(mockStorage.createTodo).not.toHaveBeenCalled();
    expect(output.join('\n')).toContain('node backend/cli.js todo <action>');
  });

  test('knowledge upsert --help prints knowledge help and never calls upsertKnowledge', async () => {
    const { output, exitCode } = await runCLI(['knowledge', 'upsert', 'foo/bar.md', '--help']);
    expect(exitCode).toBe(0);
    expect(mockStorage.upsertKnowledge).not.toHaveBeenCalled();
    expect(output.join('\n')).toContain('node backend/cli.js knowledge <action>');
  });
});

describe('todo update --field notes --append', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  let dir;
  let file;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brainy-append-'));
    file = path.join(dir, 'add.md');
    fs.writeFileSync(file, '## Research (agent, 2026-10-17)\n- finding');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  test('appends to the existing notes without the caller re-sending them', async () => {
    mockStorage.getTodo.mockResolvedValue({ name: 'trip', notes: 'Original notes — long.\n\n' });
    mockStorage.updateTodo.mockResolvedValue({ name: 'trip', status: 'active' });
    const { exitCode } = await runCLI(['todo', 'update', 'trip', '--field', 'notes', '--append', '--file', file]);
    expect(exitCode).toBe(0);
    expect(mockStorage.updateTodo).toHaveBeenCalledWith('trip', {
      notes: 'Original notes — long.\n\n## Research (agent, 2026-10-17)\n- finding',
    });
  });

  test('appending to empty notes just sets them', async () => {
    mockStorage.getTodo.mockResolvedValue({ name: 'trip', notes: null });
    mockStorage.updateTodo.mockResolvedValue({ name: 'trip', status: 'active' });
    await runCLI(['todo', 'update', 'trip', '--field', 'notes', '--append', '--file', file]);
    expect(mockStorage.updateTodo).toHaveBeenCalledWith('trip', { notes: '## Research (agent, 2026-10-17)\n- finding' });
  });

  test('unknown TODO -> error, no write', async () => {
    mockStorage.getTodo.mockResolvedValue(null);
    const { exitCode, errors } = await runCLI(['todo', 'update', 'nope', '--field', 'notes', '--append', '--file', file]);
    expect(exitCode).toBe(1);
    expect(errors).toEqual(["TODO 'nope' not found"]);
    expect(mockStorage.updateTodo).not.toHaveBeenCalled();
  });

  test('--append without a content source is rejected', async () => {
    const { exitCode, errors } = await runCLI(['todo', 'update', 'trip', '--append']);
    expect(exitCode).toBe(1);
    // --append alone is not a field flag, so this is the no-op-update guard.
    expect(errors).toEqual([expect.stringMatching(/^Usage: todo update .*\nNothing to update: no field flag was given/)]);
    expect(mockStorage.updateTodo).not.toHaveBeenCalled();
  });

  test('--append with --clear is contradictory', async () => {
    const { exitCode, errors } = await runCLI(['todo', 'update', 'trip', '--field', 'notes', '--append', '--clear']);
    expect(exitCode).toBe(1);
    expect(errors).toEqual([expect.stringMatching(/^todo update: --append adds to the notes and needs content: .*\n\(--append with --clear is contradictory\.\)$/)]);
    expect(mockStorage.updateTodo).not.toHaveBeenCalled();
  });
});

// Error paths: exit 1, exactly the one message, and nothing beyond the read.
describe('todo error paths', () => {
  const storageCalls = () => Object.keys(mockStorage).filter((k) => mockStorage[k].mock.calls.length);

  test('todo get of an unknown TODO is reported after the one read', async () => {
    mockStorage.getTodo.mockResolvedValue(null);
    const { exitCode, errors, output } = await runCLI(['todo', 'get', 'nope']);
    expect(exitCode).toBe(1);
    expect(errors).toEqual(["TODO 'nope' not found"]);
    expect(output).toEqual([]);
    expect(storageCalls()).toEqual(['getTodo']);
  });

  test('an unknown collateral action is reported and touches nothing', async () => {
    const { exitCode, errors } = await runCLI(['todo', 'collateral', 'frob', 'trip']);
    expect(exitCode).toBe(1);
    expect(errors).toEqual(['Unknown collateral action: frob']);
    expect(storageCalls()).toEqual([]);
  });
});
