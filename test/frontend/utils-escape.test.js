/**
 * @jest-environment jsdom
 */
// escapeHtml from the real frontend/utils.js. Pages put its output inside
// quoted attribute values (data-*, id, href, class) as well as text, so it must
// escape both quote characters, not just & < >.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const utilsCode = fs.readFileSync(path.join(__dirname, '../../frontend/utils.js'), 'utf8');

// utils.js is a plain browser script; evaluate it against jsdom's globals.
// eslint-disable-next-line no-new-func
const { escapeHtml } = new Function(utilsCode + '\nreturn { escapeHtml };')();

const NASTY = [
  'x" onmouseover="alert(1)',
  "x' onmouseover='alert(1)",
  'a&amp;b "c" \'d\' <e> & f',
  '"><img src=x onerror=alert(1)>',
  'back\\slash "quote"',
];

describe('escapeHtml', () => {
  test('escapes & < > " and \'', () => {
    expect(escapeHtml('& < > " \'')).toBe('&amp; &lt; &gt; &quot; &#39;');
  });

  test('replaces & first, so existing entities are escaped once, not twice', () => {
    expect(escapeHtml('&lt;')).toBe('&amp;lt;');
    expect(escapeHtml('"')).toBe('&quot;');
  });

  test('keeps the old behaviour for empty values and numbers', () => {
    expect(escapeHtml(null)).toBe('');
    expect(escapeHtml(undefined)).toBe('');
    expect(escapeHtml('')).toBe('');
    expect(escapeHtml(0)).toBe('');
    expect(escapeHtml(false)).toBe('');
    expect(escapeHtml(42)).toBe('42');
    expect(escapeHtml('plain text')).toBe('plain text');
  });

  test('needs no DOM: works in a context without document', () => {
    const ctx = {};
    vm.createContext(ctx);
    vm.runInContext(utilsCode, ctx);
    expect(ctx.escapeHtml('<a href="x">it\'s</a>')).toBe('&lt;a href=&quot;x&quot;&gt;it&#39;s&lt;/a&gt;');
  });

  test.each(NASTY)('a value round-trips through a double- and a single-quoted attribute: %s', (value) => {
    const el = document.createElement('div');
    el.innerHTML = '<span data-a="' + escapeHtml(value) + '" data-b=\'' + escapeHtml(value) + '\'>' + escapeHtml(value) + '</span>';
    const span = el.firstChild;
    expect(el.children).toHaveLength(1);
    expect(span.getAttribute('data-a')).toBe(value);
    expect(span.getAttribute('data-b')).toBe(value);
    expect(span.textContent).toBe(value);
    expect(span.getAttributeNames().sort()).toEqual(['data-a', 'data-b']);
    expect(el.querySelector('img')).toBeNull();
  });
});
