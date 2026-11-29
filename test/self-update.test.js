// Session-start self-update: fast-forward a clean checkout of main to
// origin/main, and warn (never touch it) when that isn't safe. Runs against
// real throwaway git repos: a bare "origin", the checkout under test, and a
// second clone standing in for pushes made from elsewhere.
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { selfUpdate } = require('../backend/self-update');

let dir;
let origin;
let repo;
let other;

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function commit(cwd, file, content, message) {
  fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
  fs.writeFileSync(path.join(cwd, file), content);
  git(cwd, 'add', file);
  git(cwd, 'commit', '-q', '-m', message);
}

function clone(name) {
  const p = path.join(dir, name);
  git(dir, 'clone', '-q', origin, p);
  git(p, 'config', 'user.email', 't@example.com');
  git(p, 'config', 'user.name', 'Test');
  return p;
}

// A push from somewhere else (another machine, a worktree, an agent).
function pushElsewhere(file, content, message) {
  git(other, 'pull', '-q', '--ff-only');
  commit(other, file, content, message);
  git(other, 'push', '-q', 'origin', 'main');
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brainy-self-update-'));
  origin = path.join(dir, 'origin.git');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  const seed = clone('seed');
  commit(seed, 'README.md', 'v1\n', 'Initial commit');
  git(seed, 'push', '-q', 'origin', 'main');
  repo = clone('repo');
  other = clone('other');
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('selfUpdate', () => {
  test('up to date: no message', () => {
    expect(selfUpdate({ repoRoot: repo, env: {} })).toBeNull();
  });

  test('clean and behind: fast-forwards and says what came in', () => {
    pushElsewhere('a.js', 'a\n', 'Add recurring TODOs');
    pushElsewhere('b.js', 'b\n', 'Edit rules from the board');
    const res = selfUpdate({ repoRoot: repo, env: {} });
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(git(other, 'rev-parse', 'HEAD'));
    expect(res.updated).toBe(true);
    expect(res.message).toMatch(/^Brainy updated to [0-9a-f]{7} \(2 new commits\)/);
    expect(res.message).toContain('Add recurring TODOs');
    expect(res.message).toContain('Edit rules from the board');
  });

  test('flags a dependency change (npm install) and a CLAUDE.md change for the assistant', () => {
    pushElsewhere('package.json', '{"name":"x"}\n', 'Bump deps');
    pushElsewhere('CLAUDE.md', 'new rules\n', 'Document recurring TODOs');
    const res = selfUpdate({ repoRoot: repo, env: {} });
    expect(res.message).toMatch(/npm install/);
    expect(res.context).toMatch(/CLAUDE\.md changed/);
  });

  test('no CLAUDE.md change: nothing extra for the assistant', () => {
    pushElsewhere('a.js', 'a\n', 'Fix');
    expect(selfUpdate({ repoRoot: repo, env: {} }).context).not.toMatch(/CLAUDE\.md/);
  });

  test('local changes to tracked files: warns and leaves the checkout alone', () => {
    pushElsewhere('a.js', 'a\n', 'Fix');
    const before = git(repo, 'rev-parse', 'HEAD');
    fs.writeFileSync(path.join(repo, 'README.md'), 'edited locally\n');
    const res = selfUpdate({ repoRoot: repo, env: {} });
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(before);
    expect(res.updated).toBe(false);
    expect(res.message).toMatch(/1 commit behind origin\/main/);
    expect(res.message).toMatch(/local changes/);
    expect(fs.readFileSync(path.join(repo, 'README.md'), 'utf8')).toBe('edited locally\n');
  });

  test('untracked files alone do not block the update', () => {
    pushElsewhere('a.js', 'a\n', 'Fix');
    fs.writeFileSync(path.join(repo, 'scratch.txt'), 'x');
    expect(selfUpdate({ repoRoot: repo, env: {} }).updated).toBe(true);
  });

  test('diverged from origin/main: warns and does not merge', () => {
    pushElsewhere('a.js', 'a\n', 'Pushed elsewhere');
    commit(repo, 'local.js', 'l\n', 'Local only');
    const before = git(repo, 'rev-parse', 'HEAD');
    const res = selfUpdate({ repoRoot: repo, env: {} });
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(before);
    expect(res.updated).toBe(false);
    expect(res.message).toMatch(/diverged/);
  });

  test('only ahead (unpushed local commits): no message', () => {
    commit(repo, 'local.js', 'l\n', 'Local only');
    expect(selfUpdate({ repoRoot: repo, env: {} })).toBeNull();
  });

  test('not on main (a feature worktree): does nothing', () => {
    pushElsewhere('a.js', 'a\n', 'Fix');
    git(repo, 'checkout', '-q', '-b', 'feature/x');
    const before = git(repo, 'rev-parse', 'HEAD');
    expect(selfUpdate({ repoRoot: repo, env: {} })).toBeNull();
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(before);
  });

  test('inside a scheduled job run: does nothing (code must not change under a running job)', () => {
    pushElsewhere('a.js', 'a\n', 'Fix');
    const before = git(repo, 'rev-parse', 'HEAD');
    expect(selfUpdate({ repoRoot: repo, env: { BRAINY_RUN_ID: 'r1' } })).toBeNull();
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(before);
  });

  test('offline (fetch fails): no message, checkout untouched', () => {
    git(repo, 'remote', 'set-url', 'origin', path.join(dir, 'missing.git'));
    expect(selfUpdate({ repoRoot: repo, env: {} })).toBeNull();
  });

  test('not a git checkout: no message', () => {
    const plain = path.join(dir, 'plain');
    fs.mkdirSync(plain);
    expect(selfUpdate({ repoRoot: plain, env: {} })).toBeNull();
  });
});
