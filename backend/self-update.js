/**
 * Session-start self-update: keep a checkout of main current with
 * origin/main, so a session never runs an older CLI than what was pushed
 * from another machine, a worktree or an agent.
 *
 * Only ever fast-forwards. A checkout with local changes to tracked files, or
 * one that has diverged, is left alone and reported. Not on main (a feature
 * worktree), inside a scheduled job run, offline or not a git checkout: does
 * nothing.
 *
 * Returns null (nothing to say) or { updated, message, context }: message is
 * for the owner, context for the assistant.
 */
const { execFileSync } = require('child_process');

const FETCH_TIMEOUT_MS = 20000;

function selfUpdate({ repoRoot, env = process.env } = {}) {
  if (env.BRAINY_RUN_ID) return null;
  const git = (...args) => execFileSync('git', args, {
    cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: FETCH_TIMEOUT_MS,
  }).trim();

  try {
    if (git('rev-parse', '--abbrev-ref', 'HEAD') !== 'main') return null;
    git('fetch', '--quiet', 'origin', 'main');
  } catch (_) {
    return null; // not a checkout, or offline
  }

  const [ahead, behind] = git('rev-list', '--left-right', '--count', 'HEAD...origin/main').split(/\s+/).map(Number);
  if (!behind) return null;
  const commits = behind === 1 ? '1 commit' : `${behind} commits`;
  const fix = 'Pull it yourself (`git pull --ff-only`) once that\'s sorted.';

  if (ahead) {
    return {
      updated: false,
      message: `Brainy has diverged from origin/main (${ahead} local, ${behind} new upstream), so it wasn't updated and this session runs older code. ${fix}`,
      context: null,
    };
  }
  if (git('status', '--porcelain', '--untracked-files=no')) {
    return {
      updated: false,
      message: `Brainy is ${commits} behind origin/main but has local changes, so it wasn't updated and this session runs older code. ${fix}`,
      context: null,
    };
  }

  const changed = git('diff', '--name-only', 'HEAD', 'origin/main').split('\n');
  const subjects = git('log', '--format=%s', '--reverse', 'HEAD..origin/main').split('\n');
  git('merge', '--quiet', '--ff-only', 'origin/main');
  const sha = git('rev-parse', '--short=7', 'HEAD');

  const lines = [`Brainy updated to ${sha} (${behind === 1 ? '1 new commit' : `${behind} new commits`}):`]
    .concat(subjects.map((s) => `- ${s}`));
  if (changed.some((f) => f === 'package.json' || f === 'package-lock.json')) {
    lines.push('Dependencies changed: run `npm install`.');
  }
  const context = [lines.join('\n')];
  if (changed.includes('CLAUDE.md')) {
    context.push('CLAUDE.md changed in this update, after this session loaded it: read CLAUDE.md again before acting on Brainy data.');
  }
  return { updated: true, message: lines.join('\n'), context: context.join('\n\n') };
}

module.exports = { selfUpdate };
