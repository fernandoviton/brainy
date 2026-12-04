const fs = require('fs');
const path = require('path');

const FRONTEND = path.join(__dirname, '../../frontend');

describe('manifest.json', () => {
  let manifest;

  beforeAll(() => {
    manifest = JSON.parse(fs.readFileSync(path.join(FRONTEND, 'manifest.json'), 'utf8'));
  });

  test('has required fields', () => {
    expect(manifest.name).toBeTruthy();
    expect(manifest.short_name).toBeTruthy();
    expect(manifest.start_url).toBeTruthy();
    expect(manifest.display).toBeTruthy();
    expect(manifest.icons).toBeDefined();
  });

  test('icons array has valid entries', () => {
    expect(manifest.icons.length).toBeGreaterThanOrEqual(2);
    for (const icon of manifest.icons) {
      expect(icon.src).toBeTruthy();
      expect(icon.sizes).toMatch(/^\d+x\d+$/);
      expect(icon.type).toBe('image/png');
    }
  });

  test('includes 192x192 and 512x512 icons', () => {
    const sizes = manifest.icons.map((i) => i.sizes);
    expect(sizes).toContain('192x192');
    expect(sizes).toContain('512x512');
  });
});

// The installable capture page: what capture/index.html and the manifest
// point at must be real files, or install / offline use breaks without an
// error anyone sees.
describe('capture page PWA wiring', () => {
  const { JSDOM } = require('jsdom');
  const vm = require('vm');
  const SITE = 'https://example.com/brainy/';
  const PAGE = new URL('capture/index.html', SITE);

  // The repo file a site URL serves ('capture/' is capture/index.html).
  function fileFor(url) {
    expect(url.href.startsWith(SITE)).toBe(true);
    let rel = decodeURIComponent(url.pathname.slice(new URL(SITE).pathname.length));
    if (rel === '' || rel.endsWith('/')) rel += 'index.html';
    return path.join(FRONTEND, rel);
  }

  const html = fs.readFileSync(fileFor(PAGE), 'utf8');
  const doc = new JSDOM(html).window.document;
  const swMatch = html.match(/navigator\.serviceWorker\.register\(\s*['"]([^'"]+)['"]/);
  const manifestUrl = new URL(doc.querySelector('link[rel="manifest"]').getAttribute('href'), PAGE);

  test('the manifest, icons and service worker the page links exist', () => {
    expect(swMatch).not.toBeNull();
    const links = [...doc.querySelectorAll('link[rel="manifest"], link[rel="icon"], link[rel="apple-touch-icon"]')]
      .map((l) => new URL(l.getAttribute('href'), PAGE));
    expect(links.length).toBe(3);
    for (const url of [...links, new URL(swMatch[1], PAGE)]) {
      expect({ url: url.href, exists: fs.existsSync(fileFor(url)) }).toEqual({ url: url.href, exists: true });
    }
  });

  test("the manifest's start_url and icons exist, and the service worker's scope covers start_url", () => {
    const manifest = JSON.parse(fs.readFileSync(fileFor(manifestUrl), 'utf8'));
    const startUrl = new URL(manifest.start_url, manifestUrl);
    expect(fileFor(startUrl)).toBe(fileFor(PAGE));
    for (const icon of manifest.icons) {
      const url = new URL(icon.src, manifestUrl);
      expect({ url: url.href, exists: fs.existsSync(fileFor(url)) }).toEqual({ url: url.href, exists: true });
    }
    // A service worker controls only pages under its own directory.
    const swScope = new URL('./', new URL(swMatch[1], PAGE));
    expect(startUrl.href.startsWith(swScope.href)).toBe(true);
  });

  test('every file the service worker precaches exists', () => {
    // cache.addAll() fails the whole install if one file is missing.
    const swUrl = new URL(swMatch[1], PAGE);
    const ctx = { self: { addEventListener() {} } };
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(fileFor(swUrl), 'utf8'), ctx);
    expect(ctx.SHELL_FILES).toEqual(expect.arrayContaining(['capture/index.html', 'capture/app.js']));
    for (const f of ctx.SHELL_FILES) {
      const url = new URL(f, swUrl);
      expect({ url: url.href, exists: fs.existsSync(fileFor(url)) }).toEqual({ url: url.href, exists: true });
    }
  });
});
