/**
 * @jest-environment node
 */
const contextBuilder = require('../../src/services/ai/contextBuilder');
const { createContextSession, getContextSession } = require('../../src/services/ai/contextSession');

// Small fakes of the two things the session leans on (the real ones belong to the request layer)
function fakeClient(overrides = {}) {
  return {
    modelFor: jest.fn((role) => `malli-${role}`),
    budgetFor: jest.fn((model, answerTokens) => ({
      model,
      window: 32000,
      headroom: 2000,
      maxTokensSent: answerTokens + 2000,
      promptBudgetTokens: 1000,
      charsPerToken: 2.5,
      promptBudgetChars: 2500,
      calibrated: true
    })),
    ...overrides
  };
}

function fakeSettings(initial = {}) {
  const values = { ...initial };
  return {
    values,
    get: jest.fn((key, fallback) => (key in values ? values[key] : fallback)),
    set: jest.fn((key, value) => { values[key] = value; })
  };
}

const project = {
  language: 'fi',
  style: 'Lyhyet päälauseet.',
  brief: 'Romaani saaresta.',
  structure: [
    { id: 'c1', title: 'Saapuminen', content: 'x', synopsis: 'Sisarukset saapuvat saarelle.' },
    { id: 'c2', title: 'Myrsky', content: 'Ensimmäinen kappale.\nValittu kappale tässä.\nKolmas kappale.' }
  ]
};
const selection = { start: 21, end: 43 };
const call = (extra = {}) => ({ task: { id: 'edit', instruction: 'Tiivistä.' }, project, chapterId: 'c2', selection, role: 'edit', ...extra });
const partIds = (built) => built.parts.filter(part => part.state === 'sent').map(part => part.id);

afterEach(() => {
  jest.restoreAllMocks();
});

test('build asks the client for the model of the role and for that model\'s budget with the given answer size', () => {
  const aiClient = fakeClient();
  const session = createContextSession({ aiClient, settings: fakeSettings() });

  session.build(call({ role: 'edit', answerTokens: 700 }));
  expect(aiClient.modelFor).toHaveBeenCalledTimes(1);
  expect(aiClient.modelFor).toHaveBeenCalledWith('edit');
  expect(aiClient.budgetFor).toHaveBeenCalledTimes(1);
  expect(aiClient.budgetFor).toHaveBeenCalledWith('malli-edit', 700);

  session.build(call({ role: 'prose', answerTokens: 1300 }));
  expect(aiClient.modelFor).toHaveBeenLastCalledWith('prose');
  expect(aiClient.budgetFor).toHaveBeenLastCalledWith('malli-prose', 1300);

  // Without an answer size: the task's own, and 1024 tokens when it has none
  session.build(call({ task: { id: 'write', instruction: 'Jatka.', answerTokens: 500 }, role: 'prose' }));
  expect(aiClient.budgetFor).toHaveBeenLastCalledWith('malli-prose', 500);
  session.build(call({ role: 'analysis' }));
  expect(aiClient.budgetFor).toHaveBeenLastCalledWith('malli-analysis', 1024);
  session.build(call({ task: 'edit', role: 'edit', answerTokens: 0 }));
  expect(aiClient.budgetFor).toHaveBeenLastCalledWith('malli-edit', 1024);
});

test('an explicit model wins over the role\'s model and its budget is asked for', () => {
  const aiClient = fakeClient();
  const session = createContextSession({ aiClient, settings: fakeSettings() });

  const built = session.build(call({ role: 'edit', model: 'toinen-malli', answerTokens: 800 }));
  expect(aiClient.modelFor).not.toHaveBeenCalled();
  expect(aiClient.budgetFor).toHaveBeenCalledWith('toinen-malli', 800);
  expect(built.model).toBe('toinen-malli');
  expect(built.role).toBe('edit');
  expect(built.budget.model).toBe('toinen-malli');

  // An empty model is no model: the role decides
  const byRole = session.build(call({ role: 'edit', model: '' }));
  expect(aiClient.modelFor).toHaveBeenCalledWith('edit');
  expect(byRole.model).toBe('malli-edit');
});

test('build passes the budget object to buildContext unchanged and returns model, role and budget', () => {
  const budget = Object.freeze({ model: 'malli-edit', promptBudgetChars: 1800, charsPerToken: 3, calibrated: true });
  const aiClient = fakeClient({ budgetFor: jest.fn(() => budget) });
  const session = createContextSession({ aiClient, settings: fakeSettings() });
  const spy = jest.spyOn(contextBuilder, 'buildContext');

  const args = call({ text: 'Elävä teksti. Valittu kohta. Loppu.', cursor: 5, selection: { from: 14, to: 28 }, include: ['codex:d'], answerTokens: 600 });
  const built = session.build(args);

  expect(spy).toHaveBeenCalledTimes(1);
  const passed = spy.mock.calls[0][0];
  expect(passed.budget).toBe(budget);
  expect(passed).toEqual({
    task: args.task,
    project,
    chapterId: 'c2',
    text: 'Elävä teksti. Valittu kohta. Loppu.',
    cursor: 5,
    selection: { from: 14, to: 28 },
    budget,
    exclude: [],
    include: ['codex:d'],
    // No source of Voikko's base forms was given: mentions are found by the prefix rule (stage P6)
    lemmas: null
  });
  expect(passed.task).toBe(args.task);
  expect(passed.project).toBe(project);

  // The result is what buildContext returned, plus the three fields
  const plain = spy.mock.results[0].value;
  expect(built).toEqual({ ...plain, model: 'malli-edit', role: 'edit', budget });
  expect(built.budget).toBe(budget);
  expect(built.budgetTokens).toBe(600);
  expect(built.charsPerToken).toBe(3);
  expect(built.messages[0].content).toContain('<valinta>\nValittu kohta.\n</valinta>');
  expect(built.blocked).toBeNull();

  // A blocked chapter comes back blocked, still with the model it was built for
  const blockedProject = { ...project, structure: [{ ...project.structure[1], noAI: true }] };
  const blocked = session.build(call({ project: blockedProject }));
  expect(blocked).toMatchObject({ blocked: 'noAI', system: '', messages: [], model: 'malli-edit', role: 'edit' });
});

// Review A-01 of long-manuscript stage P1-P2: a run that cut a long text into parts by one measurement
test('build counts the room by a measurement the caller holds, when one is passed', () => {
  // The client's measurement has moved to 2.5 since the run began at 3
  const aiClient = fakeClient();
  const session = createContextSession({ aiClient, settings: fakeSettings() });
  const spy = jest.spyOn(contextBuilder, 'buildContext');

  const now = session.build(call());
  expect(now.budget).toMatchObject({ charsPerToken: 2.5, promptBudgetChars: 2500, calibrated: true });
  expect(now.charsPerToken).toBe(2.5);

  const held = session.build(call({ measure: { charsPerToken: 3, calibrated: true } }));
  // The model's tokens are the client's; only the characters they stand for are the run's own
  expect(held.budget).toEqual({ ...now.budget, charsPerToken: 3, promptBudgetChars: 3000, calibrated: true });
  expect(spy.mock.calls[1][0].budget).toEqual(held.budget);
  expect(held.charsPerToken).toBe(3);
  expect(held.budgetTokens).toBe(1000);

  // A measurement that was not yet calibrated keeps its margin (nine tenths of the room)
  const early = session.build(call({ measure: { charsPerToken: 2.7 } }));
  expect(early.budget).toMatchObject({ charsPerToken: 2.7, promptBudgetChars: 2700, calibrated: false });
  expect(early.budgetTokens).toBe(Math.round(Math.floor(2700 * contextBuilder.UNCALIBRATED_MARGIN) / 2.7));

  // Nothing usable passed: the client's budget object, untouched
  [undefined, null, {}, { charsPerToken: 0 }, { charsPerToken: 'x' }, 'x'].forEach(measure => {
    expect(session.build(call({ measure })).budget).toEqual(now.budget);
  });

  // A client that reports characters only (no token count) lets the builder count them
  const bare = createContextSession({ aiClient: fakeClient({ budgetFor: () => ({ promptBudgetChars: 1800, charsPerToken: 3, calibrated: true }) }), settings: fakeSettings() });
  expect(bare.build(call({ measure: { charsPerToken: 2, calibrated: true } })).budget).toEqual({ charsPerToken: 2, calibrated: true });
});

test('build uses the stored exclude list for the task when none is passed, and the given one when it is', () => {
  const settings = fakeSettings({ 'context.exclude': { edit: ['style', 'summaries'], write: ['brief'] } });
  const session = createContextSession({ aiClient: fakeClient(), settings });
  const spy = jest.spyOn(contextBuilder, 'buildContext');

  const stored = session.build(call());
  expect(spy.mock.calls[0][0].exclude).toEqual(['style', 'summaries']);
  expect(partIds(stored)).toEqual(['task', 'brief', 'before', 'payload', 'after', 'instruction']);
  expect(stored.parts.find(part => part.id === 'style').state).toBe('excluded');

  // Another kind of task has its own list; a task given as a bare id works too
  session.build(call({ task: 'write' }));
  expect(spy.mock.calls[1][0].exclude).toEqual(['brief']);
  session.build(call({ task: { id: 'review', payload: 'Teksti.' } }));
  expect(spy.mock.calls[2][0].exclude).toEqual([]);

  // A list from the caller replaces the stored one, item keys and all; an empty list means "nothing off"
  const given = session.build(call({ exclude: ['brief', 'summary:c1'] }));
  expect(spy.mock.calls[3][0].exclude).toEqual(['brief', 'summary:c1']);
  expect(partIds(given)).toEqual(['task', 'style', 'before', 'payload', 'after', 'instruction']);
  const none = session.build(call({ exclude: [] }));
  expect(spy.mock.calls[4][0].exclude).toEqual([]);
  expect(partIds(none)).toEqual(['task', 'style', 'brief', 'summaries', 'before', 'payload', 'after', 'instruction']);

  // Building never writes the settings
  expect(settings.set).not.toHaveBeenCalled();
});

test('setExclude stores part ids only and keeps other tasks\' lists', () => {
  const settings = fakeSettings({ 'context.exclude': { write: ['brief'], review: ['summaries'] } });
  const session = createContextSession({ aiClient: fakeClient(), settings });

  session.setExclude('edit', ['style', 'codex:a', 'summary:c1', 'before', 'style', 'task', 'payload', 'instruction', 'keksitty', 7, null]);
  expect(settings.set).toHaveBeenCalledTimes(1);
  expect(settings.set).toHaveBeenCalledWith('context.exclude', { write: ['brief'], review: ['summaries'], edit: ['style', 'before'] });
  expect(session.getExclude('edit')).toEqual(['style', 'before']);
  expect(session.getExclude('write')).toEqual(['brief']);

  // Every optional part can be stored, the chapter's own summary and the hand-added entries included
  const all = ['summaries', 'chapterSummary', 'after', 'codexMentioned', 'before', 'codexAlways', 'codexManual', 'names', 'avoid', 'brief', 'style'];
  session.setExclude('write', all);
  expect(session.getExclude('write')).toEqual(all);
  expect(session.getExclude('review')).toEqual(['summaries']);

  // Emptying one task's list leaves the others
  session.setExclude('edit', []);
  expect(settings.values['context.exclude']).toEqual({ write: all, review: ['summaries'], edit: [] });
  session.setExclude('edit', undefined);
  expect(session.getExclude('edit')).toEqual([]);
});

test('getExclude returns [] when nothing is stored', () => {
  const settings = fakeSettings();
  const session = createContextSession({ aiClient: fakeClient(), settings });
  expect(session.getExclude('edit')).toEqual([]);
  expect(settings.get).toHaveBeenCalledWith('context.exclude', {});
  expect(session.getExclude(undefined)).toEqual([]);

  // A stored value of the wrong shape is treated as nothing
  for (const broken of [null, 'style', ['style'], 5, { edit: 'style' }, { edit: null }]) {
    const other = createContextSession({ aiClient: fakeClient(), settings: fakeSettings({ 'context.exclude': broken }) });
    expect(other.getExclude('edit')).toEqual([]);
  }
  // Item keys that were stored by mistake are not handed out
  const mixed = createContextSession({ aiClient: fakeClient(), settings: fakeSettings({ 'context.exclude': { edit: ['codex:a', 'style', 3] } }) });
  expect(mixed.getExclude('edit')).toEqual(['style']);
  // The list handed out is a copy
  const store = fakeSettings({ 'context.exclude': { edit: ['style'] } });
  const copy = createContextSession({ aiClient: fakeClient(), settings: store });
  copy.getExclude('edit').push('brief');
  expect(store.values['context.exclude'].edit).toEqual(['style']);
});

// Long-manuscript stage P6: every build reads Voikko's base forms from the session's source, so every request
// finds mentions in their inflected forms without its caller knowing of the table
test('build hands the lemma table of its source to buildContext at every build; the call\'s own table wins', () => {
  const TABLE = new Map([['pekan', ['pekka']], ['pekka', ['pekka']]]);
  let current = null;
  const lemmas = { table: jest.fn(() => current) };
  const session = createContextSession({ aiClient: fakeClient(), settings: fakeSettings(), lemmas });
  const spy = jest.spyOn(contextBuilder, 'buildContext');

  // No table yet (Voikko is not installed, or the setting is off)
  session.build(call());
  expect(spy.mock.calls[0][0].lemmas).toBeNull();
  // The table as it is at the moment of the build
  current = TABLE;
  session.build(call());
  expect(spy.mock.calls[1][0].lemmas).toBe(TABLE);
  expect(lemmas.table).toHaveBeenCalledTimes(2);
  // A caller's own choice, also the choice of none
  const other = new Map();
  session.build(call({ lemmas: other }));
  expect(spy.mock.calls[2][0].lemmas).toBe(other);
  session.build(call({ lemmas: null }));
  expect(spy.mock.calls[3][0].lemmas).toBeNull();
  expect(lemmas.table).toHaveBeenCalledTimes(2);
  // A source that is not one is no source
  const plain = createContextSession({ aiClient: fakeClient(), settings: fakeSettings(), lemmas: {} });
  plain.build(call());
  expect(spy.mock.calls[4][0].lemmas).toBeNull();
});

test('getContextSession builds one session over the app\'s client, settings store and lemma cache, on first use', () => {
  const getAIClient = jest.fn(() => fakeClient());
  const getSettingsStore = jest.fn(() => fakeSettings({ 'context.exclude': { edit: ['brief'] } }));
  const TABLE = new Map([['hän', ['hän']]]);
  const getLemmaCache = jest.fn(() => ({ table: () => TABLE }));

  // The three modules belong to other layers; here they are stand-ins at the same paths
  jest.doMock('../../src/services/ai/aiClient.js', () => ({ getAIClient }), { virtual: true });
  jest.doMock('../../src/services/settingsStore.js', () => ({ getSettingsStore }), { virtual: true });
  jest.doMock('../../src/services/language/lemmaCache.js', () => ({ getLemmaCache }), { virtual: true });
  try {
    jest.isolateModules(() => {
      const isolated = require('../../src/services/ai/contextSession');
      // Nothing is asked for when the module loads
      expect(getAIClient).not.toHaveBeenCalled();
      expect(getSettingsStore).not.toHaveBeenCalled();
      expect(getLemmaCache).not.toHaveBeenCalled();

      const first = isolated.getContextSession();
      const second = isolated.getContextSession();
      expect(second).toBe(first);
      expect(getAIClient).toHaveBeenCalledTimes(1);
      expect(getSettingsStore).toHaveBeenCalledTimes(1);
      expect(getLemmaCache).toHaveBeenCalledTimes(1);
      // The app's builds read the cache's table
      const spy = jest.spyOn(require('../../src/services/ai/contextBuilder'), 'buildContext');
      first.build(call({ answerTokens: 300 }));
      expect(spy.mock.calls[0][0].lemmas).toBe(TABLE);
      spy.mockRestore();

      expect(Object.keys(first).sort()).toEqual(['build', 'getExclude', 'setExclude']);
      expect(first.getExclude('edit')).toEqual(['brief']);
      const built = first.build(call({ answerTokens: 300 }));
      expect(built).toMatchObject({ model: 'malli-edit', role: 'edit', blocked: null });
      expect(built.parts.find(part => part.id === 'brief').state).toBe('excluded');
    });
  } finally {
    jest.dontMock('../../src/services/ai/aiClient.js');
    jest.dontMock('../../src/services/settingsStore.js');
    jest.dontMock('../../src/services/language/lemmaCache.js');
  }
});
