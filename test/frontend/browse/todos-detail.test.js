// Pure helpers behind the TODO detail drawer (frontend/browse/todos/detail.js):
// archive rows, archived collateral snapshots, and collateral markup.
const D = require('../../../frontend/browse/todos/detail');

const md = (text) => '<md>' + text + '</md>';
// The real escapeHtml the page passes in, from frontend/utils.js (no DOM needed).
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');
const utilsCtx = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, '../../../frontend/utils.js'), 'utf8'), utilsCtx);
const esc = utilsCtx.escapeHtml;

describe('archiveRowToTodo', () => {
  test('maps an archive entry to a TODO-shaped row', () => {
    const t = D.archiveRowToTodo({
      id: 'a1', todo_name: 'old-task', completion_date: '2030-02-01', summary_text: 'Done it.\n\nMore detail.',
      todo_snapshot: { priority: 'P1', category: 'home' }, collateral_snapshot: [{ filename: 'x.md' }],
    });
    expect(t).toEqual({
      id: 'a1', name: 'old-task', status: 'archived', priority: 'P1', category: 'home',
      summary: 'Done it.', notes: 'Done it.\n\nMore detail.', completion_date: '2030-02-01',
      archived: true, collateralSnapshot: [{ filename: 'x.md' }],
    });
  });
  test('copes with missing snapshots', () => {
    const t = D.archiveRowToTodo({ id: 'a2', todo_name: 'bare', completion_date: '2030-01-01' });
    expect(t.priority).toBeNull();
    expect(t.summary).toBe('');
    expect(t.collateralSnapshot).toBeNull();
  });
});

describe('normalizeArchivedCollateral', () => {
  test('old filename-only entries become legacy items; objects pass through', () => {
    expect(D.normalizeArchivedCollateral(null)).toEqual([]);
    expect(D.normalizeArchivedCollateral(['a.pdf', { filename: 'b.md', text_content: 'hi' }])).toEqual([
      { filename: 'a.pdf', content_type: null, storage_path: null, text_content: null, legacy: true },
      { filename: 'b.md', text_content: 'hi' },
    ]);
  });
});

describe('collateralHtml', () => {
  const html = (items) => D.collateralHtml(items, md, esc);

  test('no items, no markup', () => {
    expect(html([])).toBe('');
    expect(html(null)).toBe('');
  });
  test('markdown text (by content type or .md name) is rendered as markdown in a collapsible box', () => {
    const out = html([
      { filename: 'notes.md', content_type: null, text_content: '# Hi' },
      { filename: 'plan.txt', content_type: 'text/markdown', text_content: 'x' },
    ]);
    expect(out).toContain('class="collateral-box"');
    expect(out).toContain('collateral-toggle');
    expect(out).toContain('<md># Hi</md>');
    expect(out).toContain('<md>x</md>');
  });
  test('other text is shown preformatted and escaped', () => {
    expect(html([{ filename: 'log.txt', content_type: 'text/plain', text_content: '<b>' }])).toContain('<pre>&lt;b&gt;</pre>');
  });
  test('binary files become a placeholder resolved to a link later', () => {
    const out = html([{ filename: 'scan.pdf', content_type: 'application/pdf', storage_path: 'todos/1/scan.pdf' }]);
    expect(out).toContain('class="collateral-file-link" data-storage-path="todos/1/scan.pdf" data-content-type="application/pdf"');
    expect(out).toContain('scan.pdf');
  });
  test('a storage path and content type with quotes round-trip through their attributes', () => {
    const INJECT = 'x" onmouseover="alert(1)';
    const item = { filename: INJECT + '.pdf', content_type: 'application/' + INJECT, storage_path: 'todos/1/' + INJECT + '.pdf' };
    const root = JSDOM.fragment('<div>' + html([item]) + '</div>').firstChild;
    expect(root.querySelectorAll('[onmouseover]')).toHaveLength(0);
    const link = root.querySelector('[data-storage-path]');
    expect(link.getAttribute('data-storage-path')).toBe(item.storage_path);
    expect(link.getAttribute('data-content-type')).toBe(item.content_type);
    expect(link.textContent).toBe(item.filename);
  });
  test('legacy archive entries say their content was not preserved', () => {
    expect(html([{ filename: 'old.pdf', legacy: true }])).toContain('(content not preserved)');
  });
});

// Recurring TODOs: the drawer's "Repeats" section and its Edit rule form.
const RULE = {
  id: 'r1', name: 'demo-rule', summary: 'Swap the demo filter', priority: 'P2', category: 'home',
  area: 'demo-closet', knowledge_path: null, notes_template: '- step one', every_n: 6, unit: 'month',
  anchor: 'fixed', lead_days: 7, first_due: '2030-05-15', until: null, status: 'active', stopped_at: null,
};
const form = (extra) => Object.assign(D.ruleFormValues(RULE), extra);

describe('describing a rule', () => {
  test('the schedule in words, by anchor', () => {
    expect(D.describeSchedule(RULE)).toBe('Every 6 months, fixed schedule from 2030-05-15');
    expect(D.describeSchedule(Object.assign({}, RULE, { anchor: 'completion', every_n: 1, unit: 'week' })))
      .toBe('Every week, from completion');
  });
  test('when it shows up', () => {
    expect(D.describeLead(RULE)).toBe('7 days before it is due');
    expect(D.describeLead(Object.assign({}, RULE, { lead_days: 1 }))).toBe('1 day before it is due');
    expect(D.describeLead(Object.assign({}, RULE, { lead_days: 0 }))).toBe('on the day it is due');
  });
  test('the detail columns include everything the form edits', () => {
    D.RULE_FIELDS.forEach((f) => expect(D.RULE_DETAIL_COLUMNS).toContain(f));
    expect(D.RULE_DETAIL_COLUMNS).toMatch(/\bstatus\b/);
  });
});

describe('ruleFormValues', () => {
  test('turns the rule into form strings, nulls as empty', () => {
    expect(D.ruleFormValues(RULE)).toEqual({
      summary: 'Swap the demo filter', priority: 'P2', category: 'home', area: 'demo-closet', knowledge_path: '',
      notes_template: '- step one', every_n: '6', unit: 'month', anchor: 'fixed', lead_days: '7',
      first_due: '2030-05-15', until: '',
    });
  });
});

describe('ruleChanges', () => {
  test('unchanged form: no changes', () => {
    expect(D.ruleChanges(RULE, form())).toEqual({ changes: {}, schedule: false });
  });
  test('only changed fields, typed; template-only edits are not schedule changes', () => {
    expect(D.ruleChanges(RULE, form({ summary: ' New summary ', priority: 'P1' })))
      .toEqual({ changes: { summary: 'New summary', priority: 'P1' }, schedule: false });
  });
  test('schedule edits are flagged and numbers are numbers', () => {
    expect(D.ruleChanges(RULE, form({ every_n: '3', unit: 'week', lead_days: '0', until: '2031-01-01' })))
      .toEqual({ changes: { every_n: 3, unit: 'week', lead_days: 0, until: '2031-01-01' }, schedule: true });
  });
  test('empty clears the clearable fields', () => {
    const r = Object.assign({}, RULE, { knowledge_path: 'home/demo.md', until: '2031-01-01' });
    expect(D.ruleChanges(r, Object.assign(D.ruleFormValues(r), { summary: '', area: '  ', knowledge_path: '', notes_template: '\n ', until: '' })))
      .toEqual({ changes: { summary: null, area: null, knowledge_path: null, notes_template: null, until: null }, schedule: true });
  });
  test('the notes template keeps its whitespace when it has content', () => {
    expect(D.ruleChanges(RULE, form({ notes_template: '- a\n- b\n' })).changes).toEqual({ notes_template: '- a\n- b\n' });
  });
  test('fields missing from the form are left alone', () => {
    expect(D.ruleChanges(RULE, { every_n: '2' })).toEqual({ changes: { every_n: 2 }, schedule: true });
  });
  test.each([
    [{ every_n: '0' }, /every.*whole number, 1 or more/i],
    [{ every_n: '1.5' }, /every.*whole number/i],
    [{ every_n: '' }, /every.*whole number/i],
    [{ lead_days: '-1' }, /shows up.*whole number of days, 0 or more/i],
    [{ lead_days: 'x' }, /shows up/i],
    [{ unit: 'fortnight' }, /unit/i],
    [{ anchor: 'whenever' }, /anchor/i],
    [{ priority: 'P9' }, /priority/i],
    [{ category: ' ' }, /category/i],
    [{ first_due: '' }, /first due.*date/i],
    [{ first_due: '2030-02-30' }, /first due.*date/i],
    [{ until: '2030-13-01' }, /until.*date/i],
    [{ until: '2030-05-14' }, /until.*on or after the first due/i],
    [{ first_due: '2031-06-01', until: '2031-05-01' }, /until.*on or after the first due/i],
  ])('rejects %j', (bad, message) => {
    expect(() => D.ruleChanges(RULE, form(bad))).toThrow(message);
  });
  test('until is checked against the rule\'s first due when that is not being edited', () => {
    expect(() => D.ruleChanges(RULE, { until: '2030-01-01' })).toThrow(/on or after the first due/);
  });
});

describe('ruleSavedText', () => {
  test('names the fields and says when schedule changes apply', () => {
    expect(D.ruleSavedText({ summary: 'x', priority: 'P1' }, false))
      .toBe('Rule saved (summary, priority); copied onto this TODO.');
    expect(D.ruleSavedText({ every_n: 2 }, false))
      .toBe('Rule saved (every); the new schedule applies from the next completion.');
    expect(D.ruleSavedText({ every_n: 2, area: null }, true))
      .toBe('Rule saved (every, area); copied onto this TODO; this TODO\'s due date was recomputed.');
    expect(D.ruleSavedText({ notes_template: 'x', lead_days: 3 }, false))
      .toBe('Rule saved (notes template, shows up); the new schedule applies from the next completion.');
    expect(D.ruleSavedText({}, true)).toBe('This TODO\'s due date was recomputed from the rule.');
  });
});
