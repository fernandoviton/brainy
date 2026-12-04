const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const script = path.join(__dirname, '../../scripts/validate-config.js');

// Name must not collide with other suites running in parallel jest workers
// (inject-config.test.js also writes temp configs to os.tmpdir()).
let seq = 0;
function writeTempConfig(content) {
  const tmp = path.join(os.tmpdir(), `validate-config-${process.pid}-${Date.now()}-${seq++}.js`);
  fs.writeFileSync(tmp, content);
  return tmp;
}

// Exit code and stderr of a run that must fail.
function runFailing(tmp) {
  const r = spawnSync('node', [script, tmp], { encoding: 'utf8' });
  fs.unlinkSync(tmp);
  return { status: r.status, stdout: r.stdout, errors: r.stderr.split('\n').filter((l) => l.startsWith('ERROR: ')) };
}

const URL_ERROR = 'ERROR: SUPABASE_URL is empty after config injection.';
const KEY_ERROR = 'ERROR: SUPABASE_PUBLISHABLE_KEY is empty after config injection.';

describe('validate-config script', () => {
  test('passes when both values are set', () => {
    const tmp = writeTempConfig(`
      var CONFIG = {
        SUPABASE_URL: 'https://example.supabase.co',
        SUPABASE_PUBLISHABLE_KEY: 'test-key',
      };
    `);
    const out = execFileSync('node', [script, tmp], { encoding: 'utf8' });
    expect(out).toContain('Config validation passed');
    fs.unlinkSync(tmp);
  });

  test('fails when SUPABASE_URL is empty', () => {
    const tmp = writeTempConfig(`
      var CONFIG = {
        SUPABASE_URL: '',
        SUPABASE_PUBLISHABLE_KEY: 'test-key',
      };
    `);
    const { status, stdout, errors } = runFailing(tmp);
    expect(status).toBe(1);
    expect(errors).toEqual([URL_ERROR]);
    expect(stdout).not.toContain('Config validation passed');
  });

  test('fails when SUPABASE_PUBLISHABLE_KEY is empty', () => {
    const tmp = writeTempConfig(`
      var CONFIG = {
        SUPABASE_URL: 'https://example.supabase.co',
        SUPABASE_PUBLISHABLE_KEY: '',
      };
    `);
    const { status, stdout, errors } = runFailing(tmp);
    expect(status).toBe(1);
    expect(errors).toEqual([KEY_ERROR]);
    expect(stdout).not.toContain('Config validation passed');
  });

  test('fails when both values are empty', () => {
    const tmp = writeTempConfig(`
      var CONFIG = {
        SUPABASE_URL: '',
        SUPABASE_PUBLISHABLE_KEY: '',
      };
    `);
    const { status, stdout, errors } = runFailing(tmp);
    expect(status).toBe(1);
    expect(errors).toEqual([URL_ERROR, KEY_ERROR]);
    expect(stdout).not.toContain('Config validation passed');
  });
});
