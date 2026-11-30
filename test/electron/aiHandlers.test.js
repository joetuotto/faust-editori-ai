/** @jest-environment node */
// Stage I-02 in the main process: electron.js loaded with a fake Electron, a fake SDK client and
// a temporary userData folder. dotenv is replaced, so no .env file is read. Checked here: keys come
// back only as booleans (A-L11), "Tekoäly pois" and "Pysäytä tekoäly" in the menu (R-6) and on
// the request layer, the "Ei tekoälylle" wire guard (E-7), the Claude direct wrapper (no temperature,
// the model field decides) and the removal of the thinking handler and, in the long-manuscript stage
// P11, of the old handlers claude-api and claude-api-stream and the old chat memory's two channels.

const fs = require('fs');
const os = require('os');
const path = require('path');

const mockState = {
  handlers: {},
  listeners: {},
  menus: [],
  clients: [],
  calls: [],
  userData: null,
  cherryLocal: null, // what utils/cherryStudio.js readLocalGateway finds: null is no Cherry Studio
  cherryReads: 0,
  respond: null      // (params, options) => Promise, set by each case
};

jest.mock('dotenv', () => ({ config: () => ({}) }));

// The machine's own Cherry Studio is never read here: the read gives what a case puts in mockState
jest.mock('../../utils/cherryStudio', () => ({
  ...jest.requireActual('../../utils/cherryStudio'),
  readLocalGateway: async () => { mockState.cherryReads += 1; return mockState.cherryLocal; }
}));

jest.mock('electron', () => ({
  app: {
    getPath: () => mockState.userData,
    on: () => {},
    whenReady: () => new Promise(() => {}),   // the window is never created here
    quit: () => {},
    name: 'FAUST'
  },
  BrowserWindow: class { static getAllWindows() { return []; } },
  ipcMain: {
    handle: (channel, fn) => { mockState.handlers[channel] = fn; },
    on: (channel, fn) => { mockState.listeners[channel] = fn; }
  },
  dialog: { showSaveDialog: async () => ({}), showOpenDialog: async () => ({}), showMessageBoxSync: () => 2, showMessageBox: async () => ({ response: 2 }) },
  Menu: {
    buildFromTemplate: (template) => { mockState.menus.push(template); return {}; },
    setApplicationMenu: () => {}
  },
  safeStorage: { isEncryptionAvailable: () => false },
  shell: { openExternal: async () => {} },
  nativeTheme: {}
}));

// The SDK's error classes stay real (utils/aiRequest.js classifies by them); a client is a fake
// that records what it is asked and answers through mockState.respond
jest.mock('@anthropic-ai/sdk', () => {
  const actual = jest.requireActual('@anthropic-ai/sdk');
  function FakeAnthropic(options) {
    const client = {
      options,
      messages: {
        create: (params, opts) => {
          mockState.calls.push({ kind: 'create', params, options: opts });
          return mockState.respond(params, opts);
        },
        stream: (params, opts) => {
          mockState.calls.push({ kind: 'stream', params, options: opts });
          throw new Error('stream is not used in these cases');
        }
      }
    };
    mockState.clients.push(client);
    return client;
  }
  Object.assign(FakeAnthropic, actual);
  return FakeAnthropic;
});

const KEY = 'sk-test-000';
const ENV_NAMES = ['CHERRY_API_KEY', 'ANTHROPIC_API_KEY', 'FAUST_AI_PROVIDER', 'CHERRY_MODEL', 'CHERRY_GATEWAY_URL', 'FAUST_ANTHROPIC_MODEL'];
const savedEnv = {};

const invoke = (channel, ...args) => mockState.handlers[channel]({ sender: { send: (...a) => mockState.sent.push(a), isDestroyed: () => false } }, ...args);
const lastMenu = () => mockState.menus[mockState.menus.length - 1];
const submenu = (template, label) => (template.find(item => item.label === label) || {}).submenu || [];
const labels = (items) => items.filter(item => item.type !== 'separator').map(item => item.label);
const aiSubmenu = () => submenu(submenu(lastMenu(), 'Työkalut'), 'Tekoäly');

// A create call that answers with text
const answer = (text) => async () => ({ content: [{ type: 'text', text }], usage: { input_tokens: 1, output_tokens: 1 }, model: 'm' });

beforeAll(() => {
  for (const name of ENV_NAMES) { savedEnv[name] = process.env[name]; delete process.env[name]; }
  mockState.userData = fs.mkdtempSync(path.join(os.tmpdir(), 'faust-i02-'));
  mockState.sent = [];
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  require('../../electron.js');
});

// The menu is built when the switch changes (the window, which builds it at start, is never made here)
beforeAll(async () => {
  await invoke('prefs:set', { aiOff: true });
  await invoke('prefs:set', { aiOff: false });
});

afterAll(() => {
  for (const name of ENV_NAMES) { if (savedEnv[name] === undefined) delete process.env[name]; else process.env[name] = savedEnv[name]; }
  fs.rmSync(mockState.userData, { recursive: true, force: true });
  jest.restoreAllMocks();
});

beforeEach(() => {
  mockState.calls = [];
  mockState.sent = [];
  mockState.respond = answer('toimii');
  mockState.listeners['ai:set-protected'](null, []);
});

describe('keys and settings (A-L11, A-L12)', () => {
  test('a saved key comes back only as a boolean, and Poista avain removes it', async () => {
    const saved = await invoke('keys:set', { name: 'CHERRY_API_KEY', value: KEY });
    expect(saved).toMatchObject({ success: true, keys: { CHERRY_API_KEY: true, ANTHROPIC_API_KEY: false } });
    const loaded = await invoke('load-api-keys');
    expect(loaded).toEqual({ success: true, keys: { CHERRY_API_KEY: true, ANTHROPIC_API_KEY: false } });
    const provider = await invoke('ai:get-provider');
    expect(JSON.stringify([saved, loaded, provider])).not.toContain(KEY);
    expect(provider).toMatchObject({ hasCherryKey: true, keyFromEnv: { cherry: false, anthropic: false }, defaults: { window: { cherry: 32000 } } });

    const removed = await invoke('keys:set', { name: 'CHERRY_API_KEY', value: '' });
    expect(removed.keys.CHERRY_API_KEY).toBe(false);
  });

  test('an unknown key name is refused and nothing is written', async () => {
    const result = await invoke('keys:set', { name: 'OTHER_KEY', value: KEY });
    expect(result).toEqual({ success: false, error: 'Tuntematon avaimen nimi.' });
  });

  test('the old key handlers and the thinking handler are gone', () => {
    expect(mockState.handlers['save-api-keys']).toBeUndefined();
    expect(mockState.handlers['claude-api-thinking']).toBeUndefined();
    const preload = fs.readFileSync(path.join(__dirname, '..', '..', 'preload.js'), 'utf8');
    expect(preload).not.toMatch(/claudeAPIThinking|saveApiKeys/);
  });

  // Long-manuscript stage P11: every caller is on the request layer, so the old handlers and the old chat memory go
  test('the old handlers claude-api and claude-api-stream and the chat memory channels are gone; ai:request stays', () => {
    for (const channel of ['claude-api', 'claude-api-stream', 'chat:load-memory', 'chat:save-memory']) {
      expect([channel, mockState.handlers[channel]]).toEqual([channel, undefined]);
    }
    expect(typeof mockState.handlers['ai:request']).toBe('function');
    expect(typeof mockState.handlers['ai:cancel']).toBe('function');
    // Testaa yhteys sends through ai:request since the final review (K-03): its own handler went with the two wrappers
    expect(mockState.handlers['ai:test-provider']).toBeUndefined();
    const preload = fs.readFileSync(path.join(__dirname, '..', '..', 'preload.js'), 'utf8');
    expect(preload).not.toMatch(/claudeAPI|claudeAPIStream|claude-api|claude-stream-chunk|loadChatMemory|saveChatMemory|chat:load-memory|chat:save-memory|aiTestProvider|ai:test-provider/);
    expect(preload).toContain("return ipcRenderer.invoke('ai:request', request).finally(() => aiChunkHandlers.delete(id));");
  });
});

describe('Tekoäly pois and Pysäytä tekoäly in the menu (R-6, A-L18)', () => {
  test('with the switch on, every AI door leaves the menu and the way back stays', async () => {
    await invoke('prefs:set', { aiOff: true });
    const tools = submenu(lastMenu(), 'Työkalut');
    expect(labels(aiSubmenu())).toEqual(['Tekoälyasetukset…', 'Tekoäly pois']);
    expect(aiSubmenu().find(item => item.label === 'Tekoäly pois').checked).toBe(true);
    expect(labels(tools)).not.toContain('Suunnittele hahmot…');
    expect(labels(tools)).not.toContain('Uusi hahmo…');
    expect(labels(submenu(lastMenu(), 'Näytä'))).not.toEqual(expect.arrayContaining(['Liminal Engine (tekoälyavustaja)']));
    expect(labels(submenu(lastMenu(), 'Näytä'))).not.toContain('Keskustelu');

    await invoke('prefs:set', { aiOff: false });
    const ai = aiSubmenu();
    expect(labels(ai).slice(-3)).toEqual(['Pysäytä tekoäly', 'Tekoälyasetukset…', 'Tekoäly pois']);
    expect(ai.find(item => item.label === 'Pysäytä tekoäly').accelerator).toBe('CmdOrCtrl+.');
    // The second chat went in the long-manuscript stage P9: Liminal Engine is the one assistant
    expect(labels(submenu(lastMenu(), 'Näytä'))).toContain('Liminal Engine (tekoälyavustaja)');
    expect(labels(submenu(lastMenu(), 'Näytä'))).not.toContain('Keskustelu');
  });

  test('the request layer refuses while the switch is on, and no client is made', async () => {
    await invoke('keys:set', { name: 'CHERRY_API_KEY', value: KEY });
    await invoke('ai:set-provider', { provider: 'cherry', model: 'p:model-a' });
    await invoke('prefs:set', { aiOff: true });
    const made = mockState.clients.length;
    const request = await invoke('ai:request', { id: 'r1', messages: [{ role: 'user', content: 'Hei' }], maxTokens: 10 });
    expect(request.error).toMatchObject({ code: 'ai_off', message: 'Tekoäly pois -asetus on päällä.' });
    expect(mockState.clients.length).toBe(made);
    await invoke('prefs:set', { aiOff: false });
  });
});

describe('the "Ei tekoälylle" wire guard (E-7)', () => {
  const paragraph = 'Ensimmäinen lause on lyhyt. Toinen lause kertoo, että Aino käveli pitkin hiljaista rantaa ja ajatteli isäänsä, joka ei koskaan palannut merelle. Kolmas lause päättää kappaleen.';

  beforeEach(async () => {
    await invoke('keys:set', { name: 'CHERRY_API_KEY', value: KEY });
    await invoke('ai:set-provider', { provider: 'cherry', model: 'p:model-a' });
    mockState.listeners['ai:set-protected'](null, [{ title: 'Salainen luku', text: paragraph }]);
  });

  test('a sentence from inside a protected paragraph is refused with the chapter and the snippet', async () => {
    const sentence = 'Toinen lause kertoo, että Aino käveli pitkin hiljaista rantaa';
    const result = await invoke('ai:request', { id: 'r2a', messages: [{ role: 'user', content: `Käyttäjä kysyy: ${sentence}. Mitä tästä ajattelet?` }], maxTokens: 10 });
    expect(result.ok).toBe(false);
    expect(result.error.code).toBe('protected');
    expect(result.error.message).toMatch(/^Kehotteessa on tekstiä luvusta ”Salainen luku”, joka on merkitty Ei tekoälylle \(”Toinen lause kertoo, .{0,40}…”\)\. Mitään ei lähetetty\.$/);
    expect(mockState.calls).toEqual([]);
  });

  test('the protected text is refused in the system text and in a later message too', async () => {
    const text = 'ajatteli isäänsä, joka ei koskaan palannut merelle';
    const inSystem = await invoke('ai:request', { id: 'r2b', system: `Ohje: ${text}`, messages: [{ role: 'user', content: 'Hei' }], maxTokens: 10 });
    expect(inSystem.error.code).toBe('protected');
    const later = await invoke('ai:request', { id: 'r2c', system: 'Ohje', messages: [{ role: 'user', content: 'Hei' }, { role: 'assistant', content: 'Niin?' }, { role: 'user', content: text }], maxTokens: 10 });
    expect(later.error.code).toBe('protected');
    expect(mockState.calls).toEqual([]);
  });

  test('a request without protected text goes through the guard to the client', async () => {
    const result = await invoke('ai:request', { id: 'r2d', messages: [{ role: 'user', content: 'Mikä on hyvä luvun nimi?' }], maxTokens: 10 });
    // The fake client has no stream: the request reached it, past the guard
    expect(result.error && result.error.code).not.toBe('protected');
    expect(mockState.calls.map(call => call.kind)).toEqual(['stream']);
  });
});

// Testaa yhteys sends through ai:request since the final review (K-03); the two SDK-shaped wrappers of main it alone used
// are gone. What they did for it, the request layer does for every request: these cases hold it there
describe('the request layer chooses the model the wrappers of Testaa yhteys chose (A-L13, A-L16)', () => {
  test('in Cherry Studio mode the selected gateway model answers a request without a model', async () => {
    await invoke('keys:set', { name: 'CHERRY_API_KEY', value: KEY });
    await invoke('ai:set-provider', { provider: 'cherry', model: 'p:model-a' });
    await invoke('ai:request', { id: 'test-1', messages: [{ role: 'user', content: 'Vastaa yhdellä sanalla: toimii' }], maxTokens: 64 });
    expect(mockState.calls[0].params.model).toBe('p:model-a');
  });

  test('Claude directly: the model field decides and temperature is never sent', async () => {
    await invoke('keys:set', { name: 'ANTHROPIC_API_KEY', value: KEY });
    await invoke('ai:set-provider', { provider: 'anthropic', anthropicModel: 'claude-model-x' });
    await invoke('ai:request', { id: 'test-2', messages: [{ role: 'user', content: 'Vastaa yhdellä sanalla: toimii' }], maxTokens: 16064, temperature: 0 });
    const { params } = mockState.calls[0];
    expect(params.model).toBe('claude-model-x');
    expect(params).not.toHaveProperty('temperature');
    expect(params.max_tokens).toBe(16064);
  });

  test('Claude directly without a model field gives its reason and sends nothing', async () => {
    await invoke('keys:set', { name: 'ANTHROPIC_API_KEY', value: KEY });
    await invoke('ai:set-provider', { provider: 'anthropic', anthropicModel: '' });
    const result = await invoke('ai:request', { id: 'test-3', messages: [{ role: 'user', content: 'Vastaa yhdellä sanalla: toimii' }], maxTokens: 64 });
    expect(result.ok).toBe(false);
    expect(result.error).toMatchObject({ code: 'no_model', message: 'Claude-mallia ei ole valittu. Valitse malli tietopaneelin Tekoäly-välilehdellä.' });
    expect(mockState.calls).toEqual([]);
  });

  test('no retired model id literal is left where requests are routed', () => {
    const root = path.join(__dirname, '..', '..');
    // HybridWritingFlow.js, the fourth file here, went with the Hybrid dialog in long-manuscript stage P8
    const files = ['electron.js', 'preload.js', 'app.js'];
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => (
      entry.isDirectory() ? walk(path.join(dir, entry.name)) : entry.name.endsWith('.js') ? [path.join(dir, entry.name)] : []));
    const all = [...files.map(file => path.join(root, file)), ...walk(path.join(root, 'src', 'components'))];
    const hits = all.filter(file => /claude-(3|sonnet|opus|haiku)[a-z0-9.-]*/.test(fs.readFileSync(file, 'utf8')));
    expect(hits.map(file => path.relative(root, file))).toEqual([]);
  });
});

// A write that fails: the settings file or the key file is a folder for one case (I-02 review)
describe('a failed write leaves main on what the file holds', () => {
  const blockWith = (file) => {
    const target = path.join(mockState.userData, file);
    const saved = fs.existsSync(target) ? fs.readFileSync(target) : null;
    fs.rmSync(target, { recursive: true, force: true });
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, 'pysayttaja'), '');   // a folder that is not empty
    return () => {
      fs.rmSync(target, { recursive: true, force: true });
      if (saved) fs.writeFileSync(target, saved);
    };
  };

  test('a failed key save gives the reason only, so the block reads Avaimen tallennus epäonnistui: <syy>. once', async () => {
    const restore = blockWith('config.json');
    try {
      const result = await invoke('keys:set', { name: 'ANTHROPIC_API_KEY', value: KEY });
      expect(result).toEqual({ success: false, error: 'asetustiedostoa ei voitu kirjoittaa' });
      expect(JSON.stringify(result)).not.toContain(KEY);
    } finally {
      restore();
    }
  });

  // A request of the request layer is refused as Tekoäly pois, or it reaches the client (whose fake has no stream)
  const notRefusedAsOff = async (id) => {
    const result = await invoke('ai:request', { id, messages: [{ role: 'user', content: 'Hei' }], maxTokens: 10 });
    return !(result.error && result.error.code === 'ai_off');
  };

  test('Tekoäly pois that cannot be written changes neither the refusals nor the menu', async () => {
    await invoke('keys:set', { name: 'CHERRY_API_KEY', value: KEY });
    await invoke('ai:set-provider', { provider: 'cherry', model: 'p:model-a' });
    const restore = blockWith('ui-prefs.json');
    try {
      expect(await invoke('prefs:set', { aiOff: true })).toEqual({ success: false, error: 'Asetusten tallennus epäonnistui.' });
      expect((await invoke('prefs:get')).prefs.aiOff).toBe(false);
      expect(await notRefusedAsOff('w1')).toBe(true);

      // The menu's checkbox: the click finds the switch as main holds it after the failed write
      const toggle = aiSubmenu().find(item => item.label === 'Tekoäly pois');
      await toggle.click({ checked: true });
      expect(aiSubmenu().find(item => item.label === 'Tekoäly pois').checked).toBe(false);
      expect(labels(aiSubmenu())).toContain('Pysäytä tekoäly');
      expect((await invoke('prefs:get')).prefs.aiOff).toBe(false);
      expect(await notRefusedAsOff('w2')).toBe(true);
    } finally {
      restore();
    }

    // Once the file can be written, the next change goes through whole
    expect(await invoke('prefs:set', { aiOff: true })).toMatchObject({ success: true, prefs: { aiOff: true } });
    expect(await notRefusedAsOff('w3')).toBe(false);
    await invoke('prefs:set', { aiOff: false });
  });

  test('a change made while an earlier write fails is kept, and only the failed change is taken back', async () => {
    const restore = blockWith('ui-prefs.json');
    let first;
    try {
      first = invoke('prefs:set', { aiOff: true });
      // The second change is merged at once; its write comes after the first one's
      const second = invoke('prefs:set', { 'typo.smartTyping': false });
      expect(await first).toMatchObject({ success: false });
      restore();
      expect(await second).toMatchObject({ success: true });
      const prefs = (await invoke('prefs:get')).prefs;
      expect(prefs.aiOff).toBe(false);
      expect(prefs['typo.smartTyping']).toBe(false);
      expect(JSON.parse(fs.readFileSync(path.join(mockState.userData, 'ui-prefs.json'), 'utf8'))).toMatchObject({ aiOff: false, 'typo.smartTyping': false });
    } finally {
      if (fs.existsSync(path.join(mockState.userData, 'ui-prefs.json')) && fs.statSync(path.join(mockState.userData, 'ui-prefs.json')).isDirectory()) restore();
      await invoke('prefs:set', { 'typo.smartTyping': null });
    }
  });
});

// Pysäytä tekoäly after the old handlers (long-manuscript stage P11): it stops the request layer's requests, and with
// the old handlers went the latch that refused them for three seconds after it. A request right after a stop is sent
describe('Pysäytä tekoäly without the old handlers', () => {
  test('a request right after Pysäytä tekoäly is not refused', async () => {
    await invoke('keys:set', { name: 'CHERRY_API_KEY', value: KEY });
    await invoke('ai:set-provider', { provider: 'cherry', model: 'p:model-a' });
    aiSubmenu().find(item => item.label === 'Pysäytä tekoäly').click();
    const result = await invoke('ai:request', { id: 'stop-1', messages: [{ role: 'user', content: 'Seuraava luku' }], maxTokens: 10 });
    expect(result.error && result.error.code).not.toBe('cancelled');
    expect(mockState.calls.map(call => call.kind)).toEqual(['stream']);
    const source = fs.readFileSync(path.join(__dirname, '..', '..', 'electron.js'), 'utf8');
    expect(source).toMatch(/label: 'Pysäytä tekoäly',\s*accelerator: 'CmdOrCtrl\+\.',\s*click: \(\) => \{\s*aiRequests\.abortAll\(\);\s*menuAction\('ai-stop-all'\);/);
    expect(source).not.toMatch(/latchMs|STOP_LATCH_MS|isLatched|aiRequests\.track/);
  });
});

// After every other case: these change the saved source and key
describe('the Cherry Studio on this computer', () => {
  const LOCAL = { enabled: true, url: 'http://127.0.0.1:23333', key: 'cs-sk-local-000', defaultModel: 'abc:default-model' };
  const PASTED = 'provider-key-pasted-by-mistake';

  // ai:get-provider reads Cherry Studio again only when its last read is older than a moment (one
  // read serves a burst of panels), so each look at the settings here comes a while after the last
  const realNow = Date.now.bind(Date);
  let later = 0;
  let clock;
  const settings = async () => { later += 60000; return invoke('ai:get-provider'); };

  beforeAll(() => { clock = jest.spyOn(Date, 'now').mockImplementation(() => realNow() + later); });

  afterAll(async () => {
    mockState.cherryLocal = null;
    await invoke('prefs:set', { aiOff: false });
    await invoke('keys:set', { name: 'CHERRY_API_KEY', value: '' });
    await settings();
    clock.mockRestore();
  });

  test('a burst of panels asking for the settings is one read', async () => {
    await settings();
    const before = mockState.cherryReads;
    await Promise.all([invoke('ai:get-provider'), invoke('ai:get-provider'), invoke('ai:get-provider')]);
    expect(mockState.cherryReads).toBe(before);
    await settings();
    expect(mockState.cherryReads).toBe(before + 1);
  });

  test('its gateway key is used instead of a saved key that is not the gateway\'s, and neither reaches the renderer', async () => {
    await invoke('ai:set-provider', { provider: 'cherry', model: '' });
    await invoke('keys:set', { name: 'CHERRY_API_KEY', value: PASTED });
    mockState.cherryLocal = LOCAL;

    const provider = await settings();
    expect(provider).toMatchObject({
      success: true,
      provider: 'cherry',
      gatewayUrl: LOCAL.url,
      model: LOCAL.defaultModel,
      hasCherryKey: true,
      hasStoredCherryKey: true,
      cherryStudio: { found: true, gatewayOn: true, key: true, model: true, provider: false }
    });
    const keys = await invoke('load-api-keys');
    expect(JSON.stringify([provider, keys])).not.toContain(LOCAL.key);
    expect(JSON.stringify([provider, keys])).not.toContain(PASTED);

    // The request goes to the gateway with the gateway's own key and Cherry Studio's default model (Testaa yhteys is an
    // ai:request since the final review, K-03)
    await invoke('ai:request', { id: 'gw-1', messages: [{ role: 'user', content: 'Vastaa yhdellä sanalla: toimii' }], maxTokens: 64 });
    const client = mockState.clients[mockState.clients.length - 1];
    expect(client.options).toMatchObject({ apiKey: LOCAL.key, baseURL: LOCAL.url });
    expect(mockState.calls[mockState.calls.length - 1].params.model).toBe(LOCAL.defaultModel);
  });

  test('the saved key can be removed and the gateway\'s key stays in use', async () => {
    const removed = await invoke('keys:set', { name: 'CHERRY_API_KEY', value: '' });
    expect(removed.keys.CHERRY_API_KEY).toBe(true);
    expect(await settings()).toMatchObject({ hasCherryKey: true, hasStoredCherryKey: false, cherryStudio: { key: true } });
  });

  test('a model chosen in FAUST stays chosen', async () => {
    const saved = await invoke('ai:set-provider', { model: 'abc:chosen-model' });
    expect(saved).toMatchObject({ model: 'abc:chosen-model', cherryStudio: { key: true, model: false } });
    await invoke('ai:set-provider', { model: '' });
  });

  test('a gateway that is switched off is reported, and a Cherry Studio that is gone leaves the saved settings', async () => {
    mockState.cherryLocal = { ...LOCAL, enabled: false };
    expect((await settings()).cherryStudio).toMatchObject({ found: true, gatewayOn: false });

    mockState.cherryLocal = null;
    expect(await settings()).toMatchObject({
      provider: 'cherry', hasCherryKey: false, model: '', cherryStudio: { found: false, gatewayOn: null, key: false, model: false, provider: false }
    });
  });

  test('with Tekoäly pois on, Cherry Studio is not read', async () => {
    mockState.cherryLocal = LOCAL;
    await invoke('prefs:set', { aiOff: true });
    const before = mockState.cherryReads;
    const provider = await settings();
    expect(mockState.cherryReads).toBe(before);
    expect(provider.cherryStudio.found).toBe(false);

    await invoke('prefs:set', { aiOff: false });
    expect((await settings()).cherryStudio.found).toBe(true);
    expect(mockState.cherryReads).toBe(before + 1);
  });
});
