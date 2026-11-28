/** @jest-environment node */
// Long-manuscript stage P4 in the main process: Työkalut ▸ Jatkuvuuskirja and the command Kirjaa valinta… of
// the manuscript's context menu. Both are local: they stay with "Tekoäly pois", and Kirjaa valinta… is offered
// for a right click that the renderer reported without AI actions (a chapter marked "Ei tekoälylle").
// electron.js is loaded with a fake Electron whose app becomes ready; utils/voikko.js is replaced by a fake
// that finds nothing, so no program is run; dotenv is replaced: no .env file is read.

const fs = require('fs');
const os = require('os');
const path = require('path');

const mockState = {
  listeners: {},
  handlers: {},
  menus: [],
  popups: [],
  windows: [],
  userData: null
};

jest.mock('dotenv', () => ({ config: () => ({}) }));

jest.mock('../../utils/voikko', () => ({
  createVoikko: () => {
    const none = { available: false, reason: 'not-found', binDir: null, version: null, hasMorphology: false, hasGrammar: false, gcArgs: null, checkedAt: 0 };
    return {
      detect: () => Promise.resolve(none),
      status: () => none,
      analyze: () => Promise.resolve([]),
      grammar: () => Promise.resolve([])
    };
  }
}));

jest.mock('electron', () => {
  class FakeWindow {
    constructor(options) {
      this.options = options;
      this.events = {};
      this.contentEvents = {};
      this.sent = [];
      this.webContents = {
        on: (event, fn) => { (this.contentEvents[event] = this.contentEvents[event] || []).push(fn); },
        send: (...args) => this.sent.push(args),
        setWindowOpenHandler: () => {},
        replaceMisspelling: () => {},
        session: { setSpellCheckerEnabled: () => {}, addWordToSpellCheckerDictionary: () => {} }
      };
      mockState.windows.push(this);
    }
    static getAllWindows() { return mockState.windows; }
    on(event, fn) { (this.events[event] = this.events[event] || []).push(fn); }
    loadFile() { return Promise.resolve(); }
    isDestroyed() { return false; }
    close() {}
    setBackgroundColor() {}
    isFullScreen() { return false; }
  }
  return {
    app: { getPath: () => mockState.userData, on: () => {}, whenReady: () => Promise.resolve(), quit: () => {}, name: 'FAUST' },
    BrowserWindow: FakeWindow,
    ipcMain: { handle: (channel, fn) => { mockState.handlers[channel] = fn; }, on: (channel, fn) => { mockState.listeners[channel] = fn; } },
    clipboard: { readText: () => '' },
    dialog: {
      showSaveDialog: async () => ({}),
      showOpenDialog: async () => ({}),
      showMessageBoxSync: (_win, options) => options.cancelId,
      showMessageBox: async () => ({ response: 2 })
    },
    Menu: {
      buildFromTemplate: (template) => {
        mockState.menus.push(template);
        return { popup: () => { mockState.popups.push(template); } };
      },
      setApplicationMenu: () => {}
    },
    safeStorage: { isEncryptionAvailable: () => false },
    shell: { openExternal: async () => {} },
    nativeTheme: {}
  };
});

const ENV_NAMES = ['CHERRY_API_KEY', 'ANTHROPIC_API_KEY', 'FAUST_AI_PROVIDER', 'CHERRY_MODEL', 'CHERRY_GATEWAY_URL', 'FAUST_ANTHROPIC_MODEL'];
const savedEnv = {};

const win = () => mockState.windows[0];
const appMenu = () => {
  for (let i = mockState.menus.length - 1; i >= 0; i--) {
    if (mockState.menus[i].some(item => item && item.label === 'Työkalut')) return mockState.menus[i];
  }
  return null;
};
const tools = () => appMenu().find(item => item.label === 'Työkalut').submenu;
const labelsOf = (items) => items.map(item => (item.type === 'separator' ? '—' : item.label));
const setAiOff = (on) => mockState.handlers['prefs:set'](null, { aiOff: on });

const ACTIONS = [{ id: 'tighten', label: 'Tiivistä' }];
// The renderer's report of a right click in the manuscript, and Electron's own event for a click at (x, y)
const report = (info) => mockState.listeners['context:manuscript'](null, info);
function rightClick(params) {
  mockState.popups = [];
  const full = {
    x: 100, y: 200, isEditable: true, selectionText: 'harmaat silmät',
    misspelledWord: '', dictionarySuggestions: [],
    editFlags: { canCut: true, canCopy: true, canPaste: true },
    ...params
  };
  for (const fn of win().contentEvents['context-menu']) fn({}, full);
  return mockState.popups[0] || null;
}
const entryItem = (template) => (template || []).find(item => item && item.label === 'Kirjaa valinta…') || null;

beforeAll(async () => {
  for (const name of ENV_NAMES) { savedEnv[name] = process.env[name]; delete process.env[name]; }
  mockState.userData = fs.mkdtempSync(path.join(os.tmpdir(), 'faust-p4-'));
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  require('../../electron.js');
  for (let i = 0; i < 100 && !win(); i++) await new Promise(resolve => setTimeout(resolve, 10));
  await new Promise(resolve => setTimeout(resolve, 0));
});

afterAll(() => {
  for (const name of ENV_NAMES) { if (savedEnv[name] === undefined) delete process.env[name]; else process.env[name] = savedEnv[name]; }
  fs.rmSync(mockState.userData, { recursive: true, force: true });
  jest.restoreAllMocks();
});

beforeEach(() => {
  win().sent = [];
});

describe('Työkalut ▸ Jatkuvuuskirja', () => {
  test('stands directly after Tarinakansio, has no shortcut and sends show-ledger', () => {
    const labels = labelsOf(tools());
    const at = labels.indexOf('Jatkuvuuskirja');
    expect(labels.slice(at - 1, at + 2)).toEqual(['Tarinakansio', 'Jatkuvuuskirja', '—']);
    const item = tools().find(entry => entry.label === 'Jatkuvuuskirja');
    expect(item.accelerator).toBeUndefined();
    item.click();
    expect(win().sent).toEqual([['menu-action', 'show-ledger', undefined]]);
  });

  test('stays with Tekoäly pois: the panel and its hand-made entries need no model', async () => {
    expect(await setAiOff(true)).toMatchObject({ success: true });
    try {
      expect(labelsOf(tools())).toContain('Jatkuvuuskirja');
    } finally {
      await setAiOff(false);
    }
  });

  test('extraction has no menu item of its own: it is the panel\'s button', () => {
    const all = [];
    const walk = (items) => { for (const item of items || []) { if (item && item.label) all.push(item.label); if (item) walk(item.submenu); } };
    walk(appMenu());
    expect(all).not.toContain('Poimi kirjaukset');
  });
});

describe('Kirjaa valinta… in the context menu of the manuscript', () => {
  test('a reported right click with a selection gets the command, in a group of its own before Tekoäly', () => {
    report({ x: 100, y: 200, hasSelection: true, actions: ACTIONS });
    const template = rightClick({ x: 100, y: 200 });
    expect(labelsOf(template)).toEqual(['Leikkaa', 'Kopioi', 'Liitä', '—', 'Valitse kaikki', '—', 'Kirjaa valinta…', '—', 'Tekoäly']);
    entryItem(template).click();
    expect(win().sent).toEqual([['menu-action', 'ledger-add-selection', undefined]]);
  });

  test('a report without AI actions (a chapter marked Ei tekoälylle) gets the command and no Tekoäly submenu', () => {
    report({ x: 10, y: 20, hasSelection: true, actions: [] });
    const template = rightClick({ x: 10, y: 20 });
    expect(labelsOf(template)).toEqual(['Leikkaa', 'Kopioi', 'Liitä', '—', 'Valitse kaikki', '—', 'Kirjaa valinta…']);
  });

  test('with Tekoäly pois the command stays and the Tekoäly submenu goes', async () => {
    await setAiOff(true);
    try {
      report({ x: 7, y: 8, hasSelection: true, actions: ACTIONS });
      const template = rightClick({ x: 7, y: 8 });
      expect(entryItem(template)).not.toBeNull();
      expect(labelsOf(template)).not.toContain('Tekoäly');
    } finally {
      await setAiOff(false);
    }
  });

  test('not without a report (another field), not without a selection, and a report is used once', () => {
    expect(entryItem(rightClick({ x: 300, y: 400 }))).toBeNull();
    report({ x: 1, y: 1, hasSelection: false, actions: [] });
    expect(entryItem(rightClick({ x: 1, y: 1, selectionText: '' }))).toBeNull();
    report({ x: 1, y: 1, hasSelection: true, actions: [] });
    expect(entryItem(rightClick({ x: 1, y: 1 }))).not.toBeNull();
    expect(entryItem(rightClick({ x: 1, y: 1 }))).toBeNull();
  });

  test('a right click on a word that was not selected gets the command for that word', () => {
    // The renderer reported before macOS selected the word under the pointer
    report({ x: 30, y: 40, hasSelection: false, actions: [] });
    expect(entryItem(rightClick({ x: 30, y: 40, selectionText: 'keväällä' }))).not.toBeNull();
  });
});
