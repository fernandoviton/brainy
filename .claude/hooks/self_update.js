/**
 * SessionStart hook: fast-forward this checkout to origin/main (see
 * backend/self-update.js), so the session doesn't run an older CLI than
 * what's been pushed. Registered first, so the other session-start hooks run
 * the updated code. Never blocks session start: any failure is silent.
 */
const path = require('path');
const { selfUpdate } = require('../../backend/self-update');

try {
  const res = selfUpdate({ repoRoot: path.join(__dirname, '..', '..') });
  if (res) {
    const out = { systemMessage: res.message };
    if (res.context) out.hookSpecificOutput = { hookEventName: 'SessionStart', additionalContext: res.context };
    process.stdout.write(JSON.stringify(out));
  }
} catch (_) { /* silent: see header */ }
process.exit(0);
