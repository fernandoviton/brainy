/**
 * @jest-environment jsdom
 * @jest-environment-options {"url": "http://localhost/brainy/views/trip/"}
 */
// The site nav injected by frontend/nav.js on every page.
const fs = require('fs');
const path = require('path');

function loadNav() {
  document.body.innerHTML = '<main></main>';
  Object.defineProperty(document, 'currentScript', {
    configurable: true,
    value: { src: 'http://localhost/brainy/nav.js' },
  });
  window.eval(fs.readFileSync(path.join(__dirname, '../../frontend/nav.js'), 'utf8'));
}

test('has a Trips link to the trip planner, marked active on that page', () => {
  loadNav();
  const trips = [...document.querySelectorAll('#brainy-nav a')].find((a) => a.textContent === 'Trips');
  expect(trips).toBeDefined();
  expect(trips.getAttribute('href')).toBe('http://localhost/brainy/views/trip/');
  expect(trips.className).toBe('active');
});

test('TODOs links to the board at browse/todos/, and there is no separate Board link', () => {
  loadNav();
  const labels = [...document.querySelectorAll('#brainy-nav a')].map((a) => a.textContent);
  expect(labels).not.toContain('Board');
  const todos = [...document.querySelectorAll('#brainy-nav a')].find((a) => a.textContent === 'TODOs');
  expect(todos.getAttribute('href')).toBe('http://localhost/brainy/browse/todos/');
});

test('History links to browse/history/, right after Knowledge, and is active on that page', () => {
  window.history.replaceState(null, '', '/brainy/browse/history/');
  try {
    loadNav();
    const links = [...document.querySelectorAll('#brainy-nav a')];
    const labels = links.map((a) => a.textContent);
    expect(labels.indexOf('History')).toBe(labels.indexOf('Knowledge') + 1);
    const history = links.find((a) => a.textContent === 'History');
    expect(history.getAttribute('href')).toBe('http://localhost/brainy/browse/history/');
    expect(history.className).toBe('active');
    expect(links.filter((a) => a.className === 'active')).toHaveLength(1);
  } finally {
    window.history.replaceState(null, '', '/brainy/views/trip/');
  }
});
