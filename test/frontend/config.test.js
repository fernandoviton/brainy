// frontend/config.js is a checked-in template: every page loads
// config.local.js (gitignored, local credentials) and then config.js. The
// deploy workflow bakes the real values into config.js with
// scripts/inject-config.js and checks them with scripts/validate-config.js.
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const FRONTEND = path.join(__dirname, '../../frontend');
const CONFIG_JS = path.join(FRONTEND, 'config.js');
const SCRIPTS = path.join(__dirname, '../../scripts');

function loadConfig(file, preset) {
  const ctx = preset ? { CONFIG: { ...preset } } : {};
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(file, 'utf8'), ctx);
  return ctx.CONFIG;
}

// The checked-in scripts that read CONFIG. config.local.js is gitignored: a
// developer's own copy must not change what this test sees.
const NOT_SCANNED = [CONFIG_JS, path.join(FRONTEND, 'config.local.js')];
function frontendScripts(dir = FRONTEND) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return frontendScripts(p);
    return e.name.endsWith('.js') && !NOT_SCANNED.includes(p) ? [p] : [];
  });
}

describe('frontend config template', () => {
  test('defines every CONFIG key the pages read', () => {
    // Pages read CONFIG.X directly, or through `var config = CONFIG`.
    const used = new Set();
    for (const file of frontendScripts()) {
      const code = fs.readFileSync(file, 'utf8');
      for (const m of code.matchAll(/\b(?:CONFIG|config)\.([A-Z][A-Z0-9_]*)\b/g)) used.add(m[1]);
    }
    expect([...used]).toEqual(expect.arrayContaining(['SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY']));
    const config = loadConfig(CONFIG_JS);
    for (const key of used) expect(config).toHaveProperty(key);
  });

  test('keeps the values config.local.js set before it', () => {
    const local = { SUPABASE_URL: 'https://local.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'local-key' };
    expect(loadConfig(CONFIG_JS, local)).toEqual(local);
  });

  test('on its own leaves every value empty, so pages treat the site as not configured', () => {
    // The board and trip planner go to mock mode (or "Not configured") on an
    // empty SUPABASE_URL, and validate-config fails an un-injected deploy.
    const config = loadConfig(CONFIG_JS);
    expect(Object.values(config).length).toBeGreaterThan(0);
    for (const value of Object.values(config)) expect(value).toBe('');
  });

  test('the deploy steps (inject-config, then validate-config) bake the values into it', () => {
    // inject-config replaces exact lines of this file; if they change, the
    // deploy would ship an empty config ("supabaseUrl is required" in prod).
    const tmp = path.join(os.tmpdir(), `config-template-${process.pid}-${Date.now()}.js`);
    fs.copyFileSync(CONFIG_JS, tmp);
    try {
      const env = { ...process.env, SUPABASE_URL: 'https://prod.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'prod-key' };
      execFileSync('node', [path.join(SCRIPTS, 'inject-config.js'), tmp], { env, encoding: 'utf8' });
      const out = execFileSync('node', [path.join(SCRIPTS, 'validate-config.js'), tmp], { encoding: 'utf8' });
      expect(out).toContain('Config validation passed');
      expect(loadConfig(tmp)).toEqual({ SUPABASE_URL: 'https://prod.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'prod-key' });
      // config.local.js still wins on a deployed site.
      expect(loadConfig(tmp, { SUPABASE_URL: 'https://local.supabase.co' }).SUPABASE_URL).toBe('https://local.supabase.co');
    } finally {
      fs.unlinkSync(tmp);
    }
  });
});
