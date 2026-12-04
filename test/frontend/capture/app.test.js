const fs = require('fs');
const path = require('path');
const vm = require('vm');

const flushPromises = () => new Promise(process.nextTick);

const { JSDOM } = require('jsdom');

// capture/index.html loads utils.js (escapeHtml) before app.js.
const utilsCode = fs.readFileSync(path.join(__dirname, '../../../frontend/utils.js'), 'utf8');
const appCode = fs.readFileSync(path.join(__dirname, '../../../frontend/capture/app.js'), 'utf8');

function buildMockDOM() {
  const elements = {};
  const listeners = {};

  function makeEl(id) {
    const el = {
      style: {},
      value: '',
      textContent: '',
      disabled: false,
      className: '',
      addEventListener: jest.fn((event, handler) => {
        listeners[`${id}:${event}`] = handler;
      }),
    };
    elements[id] = el;
    return el;
  }

  makeEl('logout-btn');

  makeEl('capture-form');
  makeEl('login-btn');
  makeEl('auth-section');
  makeEl('capture-section');
  makeEl('capture-text');
  makeEl('capture-btn');
  makeEl('status-msg');

  // File attachment elements
  const fileInput = makeEl('file-input');
  fileInput.click = jest.fn();
  fileInput.files = [];
  // A real element inside a form, as on the page: a click on a rendered
  // remove button bubbles to the listener app.js puts on #file-preview, and
  // would submit the form if the button weren't type="button".
  elements['file-preview'] = new JSDOM('<form><div id="file-preview"></div></form>').window.document.getElementById('file-preview');
  makeEl('attach-btn');
  makeEl('resize-status');

  return {
    elements,
    listeners,
    getElementById: jest.fn((id) => elements[id]),
  };
}

// setTimeout/clearTimeout that only run when the test says so.
function fakeTimers() {
  const pending = new Map();
  let nextId = 1;
  return {
    setTimeout: jest.fn((fn) => { const id = nextId++; pending.set(id, fn); return id; }),
    clearTimeout: jest.fn((id) => { pending.delete(id); }),
    runAll() {
      for (const [id, fn] of [...pending]) { pending.delete(id); fn(); }
    },
  };
}

function loadApp(overrides) {
  const mockInsert = jest.fn().mockReturnValue(Promise.resolve({ error: null }));
  const mockFrom = jest.fn().mockReturnValue({ insert: mockInsert });
  const mockSignIn = jest.fn();
  const mockSignOut = jest.fn().mockResolvedValue({});
  const mockGetUser = jest.fn().mockResolvedValue({
    data: { user: { id: 'test-user-id' } },
  });
  let authCallback;
  const mockAuth = {
    onAuthStateChange: jest.fn((cb) => { authCallback = cb; }),
    signInWithOAuth: mockSignIn,
    signOut: mockSignOut,
    getUser: mockGetUser,
  };
  // Uploads and inserts happen inside uploadCapture, which is mocked, so
  // mockFrom/mockStorageFrom are only reached if app.js calls db directly.
  const mockStorageFrom = jest.fn();
  const mockCreateClient = jest.fn().mockReturnValue({
    auth: mockAuth,
    from: mockFrom,
    storage: { from: mockStorageFrom },
  });
  const mockUploadCapture = jest.fn().mockResolvedValue({ captureId: 'cap-123', resizedFiles: [] });

  const dom = buildMockDOM();
  const timers = fakeTimers();
  const ctx = {
    CONFIG: { SUPABASE_URL: 'https://test.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'test-key' },
    supabase: { createClient: mockCreateClient },
    uploadCapture: mockUploadCapture,
    document: dom,
    window: { location: { origin: 'https://example.com', pathname: '/brainy/capture/' } },
    navigator: { onLine: true },
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    console: { error: jest.fn() },
    ...overrides,
  };
  vm.createContext(ctx);
  vm.runInContext(utilsCode, ctx);
  vm.runInContext(appCode, ctx);

  return { ctx, dom, timers, mockCreateClient, mockAuth, mockFrom, mockInsert, mockStorageFrom, mockUploadCapture, mockSignIn, mockSignOut, authCallback };
}

describe('app initialization', () => {
  test('calls createClient with CONFIG values', () => {
    const { mockCreateClient } = loadApp();
    expect(mockCreateClient).toHaveBeenCalledWith('https://test.supabase.co', 'test-key');
  });

  test('registers auth state change listener', () => {
    const { mockAuth } = loadApp();
    expect(mockAuth.onAuthStateChange).toHaveBeenCalled();
  });

  test('shows capture section when authenticated', () => {
    const { authCallback, dom } = loadApp();
    authCallback('SIGNED_IN', { user: { id: '123' } });
    expect(dom.elements['auth-section'].style.display).toBe('none');
    expect(dom.elements['capture-section'].style.display).toBe('block');
  });

  test('shows auth section when signed out', () => {
    const { authCallback, dom } = loadApp();
    authCallback('SIGNED_OUT', null);
    expect(dom.elements['auth-section'].style.display).toBe('block');
    expect(dom.elements['capture-section'].style.display).toBe('none');
  });
});

describe('form submission', () => {
  test('calls uploadCapture with db, userId, text, and pendingFiles', async () => {
    const { dom, ctx, mockAuth, mockCreateClient, mockUploadCapture } = loadApp();
    mockAuth.getUser.mockResolvedValue({ data: { user: { id: 'user-42' } } });
    dom.elements['capture-text'].value = '  test thought  ';
    const photo = { name: 'photo.jpg', type: 'image/jpeg', size: 5000 };
    ctx._pendingFiles = [photo];
    // Copy the array as passed: success clears the pending list afterwards.
    let filesPassed;
    mockUploadCapture.mockImplementation((db, userId, text, files) => {
      filesPassed = files.slice();
      return Promise.resolve({ captureId: 'cap-123', resizedFiles: [] });
    });

    const submitHandler = dom.listeners['capture-form:submit'];
    const mockEvent = { preventDefault: jest.fn() };
    submitHandler(mockEvent);

    await flushPromises();
    await flushPromises();

    expect(mockEvent.preventDefault).toHaveBeenCalled();
    expect(mockUploadCapture).toHaveBeenCalledTimes(1);
    const [client, userId, text] = mockUploadCapture.mock.calls[0];
    expect(client).toBe(mockCreateClient.mock.results[0].value);
    expect(userId).toBe('user-42');
    expect(text).toBe('test thought');
    expect(filesPassed).toEqual([photo]);
  });

  test('clears textarea on successful submit', async () => {
    const { dom } = loadApp();
    dom.elements['capture-text'].value = 'test thought';

    const submitHandler = dom.listeners['capture-form:submit'];
    submitHandler({ preventDefault: jest.fn() });

    await flushPromises();
    await flushPromises();
    expect(dom.elements['capture-text'].value).toBe('');
  });

  test('does not submit when user is not authenticated', async () => {
    // Without the guard, user.id on null throws, which also uploads nothing:
    // check the guard's own message and that the form is kept for a retry.
    const { dom, ctx, mockUploadCapture, mockAuth, mockFrom, mockStorageFrom } = loadApp();
    mockAuth.getUser.mockResolvedValue({ data: { user: null } });
    dom.elements['capture-text'].value = 'test thought';
    const photo = { name: 'photo.jpg', type: 'image/jpeg', size: 5000 };
    dom.elements['file-input'].files = [photo];
    dom.listeners['file-input:change']();
    const previewBefore = dom.elements['file-preview'].innerHTML;
    expect(previewBefore).toContain('photo.jpg');

    const submitHandler = dom.listeners['capture-form:submit'];
    submitHandler({ preventDefault: jest.fn() });
    expect(dom.elements['capture-btn'].disabled).toBe(true);

    await flushPromises();
    expect(dom.elements['status-msg'].textContent).toBe('Capture failed: not signed in');
    expect(dom.elements['status-msg'].className).toBe('status-error');
    expect(dom.elements['capture-btn'].disabled).toBe(false);
    expect(dom.elements['capture-btn'].textContent).toBe('Capture');
    expect(dom.elements['capture-text'].value).toBe('test thought');
    expect(ctx._pendingFiles).toEqual([photo]);
    expect(dom.elements['file-preview'].innerHTML).toBe(previewBefore);
    expect(mockUploadCapture).not.toHaveBeenCalled();
    expect(mockStorageFrom).not.toHaveBeenCalled();
    expect(mockFrom).not.toHaveBeenCalled();
  });

  test('does not submit empty text with no files', async () => {
    const { dom, mockUploadCapture } = loadApp();
    dom.elements['capture-text'].value = '   ';

    const submitHandler = dom.listeners['capture-form:submit'];
    submitHandler({ preventDefault: jest.fn() });

    await flushPromises();
    expect(mockUploadCapture).not.toHaveBeenCalled();
  });

  test('shows error status when uploadCapture fails', async () => {
    const { dom, mockUploadCapture } = loadApp();
    mockUploadCapture.mockRejectedValue(new Error('Upload failed: quota exceeded'));
    dom.elements['capture-text'].value = 'test thought';

    const submitHandler = dom.listeners['capture-form:submit'];
    submitHandler({ preventDefault: jest.fn() });

    await flushPromises();
    await flushPromises();
    expect(dom.elements['status-msg'].textContent).toBe('Capture failed: Upload failed: quota exceeded');
    expect(dom.elements['capture-text'].value).toBe('test thought');
  });

  test('shows error status when getUser rejects', async () => {
    const { dom, mockAuth, mockUploadCapture } = loadApp();
    mockAuth.getUser.mockRejectedValue(new Error('network'));
    dom.elements['capture-text'].value = 'test thought';

    const submitHandler = dom.listeners['capture-form:submit'];
    submitHandler({ preventDefault: jest.fn() });

    await flushPromises();
    expect(dom.elements['status-msg'].textContent).toBe('Capture failed: check your internet connection');
    expect(mockUploadCapture).not.toHaveBeenCalled();
  });

  test.each([
    [true, 'Failed to fetch', "can't find the file, please try again"],
    // Firefox: mentions both, and it's a network error.
    [true, 'NetworkError when attempting to fetch resource.', 'check your internet connection'],
    [true, 'Network request failed', 'check your internet connection'],
    // Safari
    [true, 'Load failed', 'check your internet connection'],
    // How Safari's error really arrives, wrapped by upload.js / supabase-js.
    [true, 'Upload failed: Load failed', 'check your internet connection'],
    [true, 'Capture failed: TypeError: Load failed', 'check your internet connection'],
    [true, 'Media record failed: TypeError: Load failed', 'check your internet connection'],
    [true, 'Upload failed: quota exceeded', 'Upload failed: quota exceeded'],
    // Offline wins over the error text, with the not-signed-in guard's wording.
    [false, 'Failed to fetch', 'no internet connection'],
    [false, 'Upload failed: quota exceeded', 'no internet connection'],
  ])('online=%s: error %j is shown as %j', async (online, message, shown) => {
    const { dom, ctx, mockUploadCapture } = loadApp();
    ctx.navigator.onLine = online;
    mockUploadCapture.mockRejectedValue(new TypeError(message));
    dom.elements['capture-text'].value = 'test thought';

    dom.listeners['capture-form:submit']({ preventDefault: jest.fn() });

    await flushPromises();
    expect(dom.elements['status-msg'].textContent).toBe('Capture failed: ' + shown);
    expect(dom.elements['status-msg'].className).toBe('status-error');
    expect(dom.elements['capture-btn'].disabled).toBe(false);
  });

  test('a new submit clears the previous error and resize messages', () => {
    const { dom } = loadApp();
    dom.elements['status-msg'].textContent = 'Capture failed: not signed in';
    dom.elements['status-msg'].className = 'status-error';
    dom.elements['resize-status'].textContent = 'Resized: old.jpg';
    dom.elements['capture-text'].value = 'test thought';

    dom.listeners['capture-form:submit']({ preventDefault: jest.fn() });

    expect(dom.elements['status-msg'].textContent).toBe('');
    expect(dom.elements['status-msg'].className).toBe('');
    expect(dom.elements['resize-status'].textContent).toBe('');
  });
});

describe('login', () => {
  test('calls signInWithOAuth on login click', () => {
    const { dom, mockSignIn } = loadApp();

    const clickHandler = dom.listeners['login-btn:click'];
    clickHandler();

    expect(mockSignIn).toHaveBeenCalledWith({
      provider: 'google',
      options: { redirectTo: 'https://example.com/brainy/capture/' },
    });
  });
});

describe('capture feedback', () => {
  test('button disables during submission', () => {
    const { dom } = loadApp();
    dom.elements['capture-text'].value = 'test thought';

    const submitHandler = dom.listeners['capture-form:submit'];
    submitHandler({ preventDefault: jest.fn() });

    expect(dom.elements['capture-btn'].disabled).toBe(true);
    expect(dom.elements['capture-btn'].textContent).toBe('Capturing...');
  });

  test('button shows Uploading when files are pending', () => {
    const { dom, ctx } = loadApp();
    dom.elements['capture-text'].value = 'test thought';
    ctx._pendingFiles = [{ name: 'photo.jpg', type: 'image/jpeg', size: 5000 }];

    const submitHandler = dom.listeners['capture-form:submit'];
    submitHandler({ preventDefault: jest.fn() });

    expect(dom.elements['capture-btn'].textContent).toBe('Uploading...');
  });

  test('button shows success state after capture', async () => {
    const { dom } = loadApp();
    dom.elements['capture-text'].value = 'test thought';

    const submitHandler = dom.listeners['capture-form:submit'];
    submitHandler({ preventDefault: jest.fn() });

    await flushPromises();
    await flushPromises();
    expect(dom.elements['capture-btn'].disabled).toBe(false);
    expect(dom.elements['capture-btn'].textContent).toBe('\u2713 Done!');
    expect(dom.elements['capture-btn'].className).toBe('btn-success');
  });

  test('button resets after timeout', async () => {
    const { dom, ctx } = loadApp();
    dom.elements['capture-text'].value = 'test thought';

    const submitHandler = dom.listeners['capture-form:submit'];
    submitHandler({ preventDefault: jest.fn() });

    await flushPromises();
    await flushPromises();
    expect(ctx.setTimeout).toHaveBeenCalled();
    expect(ctx.setTimeout.mock.calls[0][1]).toBe(1500);

    ctx.setTimeout.mock.calls[0][0]();
    expect(dom.elements['capture-btn'].textContent).toBe('Capture');
    expect(dom.elements['capture-btn'].className).toBe('');
  });

  test('a submit within 1.5s of a success is not relabelled by the old timer', async () => {
    const { dom, timers, mockUploadCapture } = loadApp();
    const btn = dom.elements['capture-btn'];
    const submit = () => dom.listeners['capture-form:submit']({ preventDefault: jest.fn() });
    dom.elements['capture-text'].value = 'first';
    submit();
    await flushPromises();
    expect(btn.className).toBe('btn-success');

    let failSecond;
    mockUploadCapture.mockReturnValue(new Promise((resolve, reject) => { failSecond = reject; }));
    dom.elements['capture-text'].value = 'second';
    submit();
    expect(btn.textContent).toBe('Capturing...');
    expect(btn.className).toBe('');

    await flushPromises();
    timers.runAll(); // the first capture's 1500 ms reset
    expect(btn.disabled).toBe(true);
    expect(btn.textContent).toBe('Capturing...');

    failSecond(new Error('fail'));
    await flushPromises();
    expect(btn.disabled).toBe(false);
    expect(btn.textContent).toBe('Capture');
    expect(btn.className).toBe('');
  });

  test('an empty submit (double tap) after a success still lets the 1.5s reset run', async () => {
    const { dom, timers, mockAuth } = loadApp();
    const btn = dom.elements['capture-btn'];
    const submit = () => dom.listeners['capture-form:submit']({ preventDefault: jest.fn() });
    dom.elements['capture-text'].value = 'first';
    submit();
    await flushPromises();
    expect(btn.textContent).toBe('\u2713 Done!');

    submit(); // text was cleared and no files are pending
    expect(mockAuth.getUser).toHaveBeenCalledTimes(1);

    timers.runAll();
    expect(btn.textContent).toBe('Capture');
    expect(btn.className).toBe('');
  });

  test('shows error message on upload failure', async () => {
    const { dom, mockUploadCapture } = loadApp();
    mockUploadCapture.mockRejectedValue(new Error('Upload failed: quota exceeded'));
    dom.elements['capture-text'].value = 'test thought';

    const submitHandler = dom.listeners['capture-form:submit'];
    submitHandler({ preventDefault: jest.fn() });

    await flushPromises();
    await flushPromises();
    expect(dom.elements['status-msg'].textContent).toBe('Capture failed: Upload failed: quota exceeded');
    expect(dom.elements['status-msg'].className).toBe('status-error');
  });

  test('button re-enables on upload failure', async () => {
    const { dom, mockUploadCapture } = loadApp();
    mockUploadCapture.mockRejectedValue(new Error('fail'));
    dom.elements['capture-text'].value = 'test thought';

    const submitHandler = dom.listeners['capture-form:submit'];
    submitHandler({ preventDefault: jest.fn() });

    await flushPromises();
    await flushPromises();
    expect(dom.elements['capture-btn'].disabled).toBe(false);
    expect(dom.elements['capture-btn'].textContent).toBe('Capture');
  });

  test('shows offline message when not signed in and offline', async () => {
    const { dom, mockAuth, ctx } = loadApp();
    mockAuth.getUser.mockResolvedValue({ data: { user: null } });
    ctx.navigator.onLine = false;
    dom.elements['capture-text'].value = 'test thought';

    const submitHandler = dom.listeners['capture-form:submit'];
    submitHandler({ preventDefault: jest.fn() });

    await flushPromises();
    expect(dom.elements['status-msg'].textContent).toBe('Capture failed: no internet connection');
  });

  test('button not disabled for empty text with no files', () => {
    const { dom } = loadApp();
    dom.elements['capture-text'].value = '   ';

    const submitHandler = dom.listeners['capture-form:submit'];
    submitHandler({ preventDefault: jest.fn() });

    expect(dom.elements['capture-btn'].disabled).toBe(false);
  });

  test('button re-enables on getUser rejection', async () => {
    const { dom, mockAuth } = loadApp();
    mockAuth.getUser.mockRejectedValue(new Error('auth down'));
    dom.elements['capture-text'].value = 'test thought';

    const submitHandler = dom.listeners['capture-form:submit'];
    submitHandler({ preventDefault: jest.fn() });

    await flushPromises();
    expect(dom.elements['capture-btn'].disabled).toBe(false);
    expect(dom.elements['capture-btn'].textContent).toBe('Capture');
  });

  test('clears pendingFiles and preview on success', async () => {
    const { dom, ctx } = loadApp();
    dom.elements['capture-text'].value = 'test thought';
    ctx._pendingFiles = [{ name: 'photo.jpg', type: 'image/jpeg', size: 5000 }];
    dom.elements['file-preview'].innerHTML = '<div>photo.jpg</div>';

    const submitHandler = dom.listeners['capture-form:submit'];
    submitHandler({ preventDefault: jest.fn() });

    await flushPromises();
    await flushPromises();
    expect(ctx._pendingFiles.length).toBe(0);
    expect(dom.elements['file-preview'].innerHTML).toBe('');
  });

  test('preserves pendingFiles on failure', async () => {
    const { dom, ctx, mockUploadCapture } = loadApp();
    mockUploadCapture.mockRejectedValue(new Error('fail'));
    dom.elements['capture-text'].value = 'test thought';
    ctx._pendingFiles = [{ name: 'photo.jpg', type: 'image/jpeg', size: 5000 }];

    const submitHandler = dom.listeners['capture-form:submit'];
    submitHandler({ preventDefault: jest.fn() });

    await flushPromises();
    await flushPromises();
    expect(ctx._pendingFiles.length).toBe(1);
  });

  test('shows resize notification when files were resized', async () => {
    const { dom, ctx, mockUploadCapture } = loadApp();
    mockUploadCapture.mockResolvedValue({
      captureId: 'cap-123',
      resizedFiles: [
        { name: 'big.jpg', wasResized: true },
        { name: 'small.jpg', wasResized: false },
      ],
    });
    dom.elements['capture-text'].value = 'test';
    ctx._pendingFiles = [
      { name: 'big.jpg', type: 'image/jpeg', size: 8000000 },
      { name: 'small.jpg', type: 'image/jpeg', size: 1000 },
    ];

    const submitHandler = dom.listeners['capture-form:submit'];
    submitHandler({ preventDefault: jest.fn() });

    await flushPromises();
    await flushPromises();
    expect(dom.elements['resize-status'].textContent).toBe('Resized: big.jpg');
  });

  test('lists every resized file in the resize notification', async () => {
    const { dom, ctx, mockUploadCapture } = loadApp();
    mockUploadCapture.mockResolvedValue({
      captureId: 'cap-123',
      resizedFiles: [
        { name: 'a.jpg', wasResized: true },
        { name: 'b.jpg', wasResized: true },
      ],
    });
    dom.elements['capture-text'].value = 'test';
    ctx._pendingFiles = [
      { name: 'a.jpg', type: 'image/jpeg', size: 8000000 },
      { name: 'b.jpg', type: 'image/jpeg', size: 8000000 },
    ];

    dom.listeners['capture-form:submit']({ preventDefault: jest.fn() });

    await flushPromises();
    expect(dom.elements['resize-status'].textContent).toBe('Resized: a.jpg, b.jpg');
  });

  test('shows no resize notification when no file was resized', async () => {
    const { dom, ctx, mockUploadCapture } = loadApp();
    mockUploadCapture.mockResolvedValue({
      captureId: 'cap-123',
      resizedFiles: [{ name: 'small.jpg', wasResized: false }],
    });
    dom.elements['capture-text'].value = 'test';
    ctx._pendingFiles = [{ name: 'small.jpg', type: 'image/jpeg', size: 1000 }];

    dom.listeners['capture-form:submit']({ preventDefault: jest.fn() });

    await flushPromises();
    await flushPromises();
    expect(dom.elements['capture-btn'].textContent).toBe('\u2713 Done!');
    expect(dom.elements['resize-status'].textContent).toBe('');
  });
});

describe('logout', () => {
  test('calls signOut on logout click', () => {
    const { dom, mockSignOut } = loadApp();

    const clickHandler = dom.listeners['logout-btn:click'];
    clickHandler();

    expect(mockSignOut).toHaveBeenCalled();
  });

  test('signs out with local scope so the CLI session survives', () => {
    // Default scope is 'global', which revokes every refresh token for the
    // user — including the one the CLI stores in .env.
    const { dom, mockSignOut } = loadApp();

    dom.listeners['logout-btn:click']();

    expect(mockSignOut).toHaveBeenCalledWith({ scope: 'local' });
  });

  test('logout button is inside capture section', () => {
    // Verified by HTML structure — logout only visible when authenticated
    const { dom } = loadApp();
    expect(dom.listeners['logout-btn:click']).toBeDefined();
  });
});

describe('file attachment UI', () => {
  test('attach button triggers file input click', () => {
    const { dom } = loadApp();

    const clickHandler = dom.listeners['attach-btn:click'];
    clickHandler();

    expect(dom.elements['file-input'].click).toHaveBeenCalled();
  });

  test('file preview shows filename after file selection', () => {
    const { dom } = loadApp();
    dom.elements['file-input'].files = [
      { name: 'photo.jpg', type: 'image/jpeg', size: 5000 },
    ];

    const changeHandler = dom.listeners['file-input:change'];
    changeHandler();

    expect(dom.elements['file-preview'].innerHTML).toContain('photo.jpg');
  });

  test('a file name with markup is shown as text, not parsed as HTML', () => {
    const { dom } = loadApp();
    const name = '<img src=x onerror=alert(1)> "q".jpg';
    dom.elements['file-input'].files = [{ name, type: 'image/jpeg', size: 5000 }];

    dom.listeners['file-input:change']();

    const preview = JSDOM.fragment('<div>' + dom.elements['file-preview'].innerHTML + '</div>').firstChild;
    expect(preview.querySelector('img')).toBeNull();
    expect(preview.querySelector('.file-preview-item span').textContent).toBe(name);
  });

  function selectFiles(dom, names) {
    dom.elements['file-input'].files = names.map((name) => ({ name, type: 'image/jpeg', size: 1000 }));
    dom.listeners['file-input:change']();
  }
  const previewNames = (dom) => [...dom.elements['file-preview'].querySelectorAll('.file-preview-item span')]
    .map((span) => span.textContent);
  const removeButtons = (dom) => [...dom.elements['file-preview'].querySelectorAll('button.remove-file')];

  test('remove buttons are type="button", so clicking one does not submit the form', () => {
    const { dom } = loadApp();
    selectFiles(dom, ['a.jpg', 'b.jpg']);
    const submitted = jest.fn((e) => e.preventDefault());
    dom.elements['file-preview'].closest('form').addEventListener('submit', submitted);

    expect(removeButtons(dom).map((b) => b.type)).toEqual(['button', 'button']);
    removeButtons(dom)[0].click();

    expect(submitted).not.toHaveBeenCalled();
  });

  test('while uploading, the file list cannot be changed', async () => {
    // Otherwise a file removed mid-upload is uploaded anyway, and one added
    // mid-upload is dropped without being sent when the upload succeeds.
    const { dom, ctx, mockUploadCapture } = loadApp();
    let finish;
    mockUploadCapture.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const submitted = jest.fn((e) => e.preventDefault());
    dom.elements['file-preview'].closest('form').addEventListener('submit', submitted);
    selectFiles(dom, ['a.jpg', 'b.jpg']);
    dom.elements['capture-text'].value = 'test';

    dom.listeners['capture-form:submit']({ preventDefault: jest.fn() });
    expect(dom.elements['attach-btn'].disabled).toBe(true);
    await flushPromises();

    removeButtons(dom)[0].click();
    selectFiles(dom, ['c.jpg']);
    expect(ctx._pendingFiles.map((f) => f.name)).toEqual(['a.jpg', 'b.jpg']);
    expect(previewNames(dom)).toEqual(['a.jpg', 'b.jpg']);
    expect(submitted).not.toHaveBeenCalled();

    finish({ captureId: 'cap-123', resizedFiles: [] });
    await flushPromises();
    expect(dom.elements['attach-btn'].disabled).toBe(false);
    selectFiles(dom, ['d.jpg']);
    expect(ctx._pendingFiles.map((f) => f.name)).toEqual(['d.jpg']);
  });

  test('after a failed upload, the file list can be changed again', async () => {
    const { dom, ctx, mockUploadCapture } = loadApp();
    mockUploadCapture.mockRejectedValue(new Error('fail'));
    selectFiles(dom, ['a.jpg', 'b.jpg']);
    dom.elements['capture-text'].value = 'test';

    dom.listeners['capture-form:submit']({ preventDefault: jest.fn() });
    await flushPromises();

    expect(dom.elements['attach-btn'].disabled).toBe(false);
    removeButtons(dom)[0].click();
    selectFiles(dom, ['c.jpg']);
    expect(ctx._pendingFiles.map((f) => f.name)).toEqual(['b.jpg', 'c.jpg']);
  });

  test('clicking a rendered remove button removes that file and re-renders', () => {
    const { dom, ctx } = loadApp();
    selectFiles(dom, ['a.jpg', 'b.jpg', 'c.jpg']);
    expect(removeButtons(dom).map((b) => b.dataset.index)).toEqual(['0', '1', '2']);

    removeButtons(dom)[1].click();

    expect(ctx._pendingFiles.map((f) => f.name)).toEqual(['a.jpg', 'c.jpg']);
    expect(previewNames(dom)).toEqual(['a.jpg', 'c.jpg']);
    expect(removeButtons(dom).map((b) => b.dataset.index)).toEqual(['0', '1']);

    removeButtons(dom)[1].click();

    expect(ctx._pendingFiles.map((f) => f.name)).toEqual(['a.jpg']);
    expect(previewNames(dom)).toEqual(['a.jpg']);
  });

  test('removing the last file empties the preview', () => {
    const { dom, ctx } = loadApp();
    selectFiles(dom, ['a.jpg']);

    removeButtons(dom)[0].click();

    expect(ctx._pendingFiles).toEqual([]);
    expect(dom.elements['file-preview'].innerHTML).toBe('');
  });

  test('a click in the preview outside a remove button removes nothing', () => {
    const { dom, ctx } = loadApp();
    selectFiles(dom, ['a.jpg', 'b.jpg']);

    dom.elements['file-preview'].querySelector('.file-preview-item span').click();

    expect(ctx._pendingFiles.map((f) => f.name)).toEqual(['a.jpg', 'b.jpg']);
    expect(previewNames(dom)).toEqual(['a.jpg', 'b.jpg']);
  });

  test('choosing more files adds them to the ones already pending', () => {
    const { dom, ctx } = loadApp();
    selectFiles(dom, ['a.jpg']);
    selectFiles(dom, ['b.jpg', 'c.jpg']);

    expect(ctx._pendingFiles.map((f) => f.name)).toEqual(['a.jpg', 'b.jpg', 'c.jpg']);
    expect(previewNames(dom)).toEqual(['a.jpg', 'b.jpg', 'c.jpg']);
  });

  test('empty text and no files is rejected', async () => {
    const { dom, mockUploadCapture } = loadApp();
    dom.elements['capture-text'].value = '   ';
    // No files attached (pendingFiles is empty by default)

    const submitHandler = dom.listeners['capture-form:submit'];
    submitHandler({ preventDefault: jest.fn() });

    await flushPromises();
    expect(mockUploadCapture).not.toHaveBeenCalled();
  });

  test('file-only capture is allowed when text is empty', async () => {
    const { dom, ctx, mockAuth } = loadApp();
    dom.elements['capture-text'].value = '';
    ctx._pendingFiles = [{ name: 'photo.jpg', type: 'image/jpeg', size: 5000 }];

    const submitHandler = dom.listeners['capture-form:submit'];
    submitHandler({ preventDefault: jest.fn() });

    await flushPromises();
    // Should have proceeded past the guard (getUser was called)
    expect(mockAuth.getUser).toHaveBeenCalled();
  });
});
