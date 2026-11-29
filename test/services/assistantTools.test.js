/**
 * @jest-environment node
 *
 * Liminal Engine's reading tools (long-manuscript stage P10): the definitions, runTool for every tool, the rule that
 * no result ever holds a chapter marked "Ei tekoälylle", and the loop of rounds with its cap and its stop.
 */
const {
  ASSISTANT_TOOLS, TRIAL_MODELS, TOOLS_TEXT, READ_LABELS, RESULT_TEXT, TOOL_RULES, TOOL_DEFINITIONS, TOOL_NAMES, CHANGE_CHOICE,
  toolDefinitions, definitionsText, trialVerdict, settingHintFor, toolsSettingOn, toolsFor, loopRoom, toolReserve,
  chapterRows, chapterListLine, toolRules, toolTextRule, screenResult, guardFor, quotedChange, runTool, wireName, assistantTurn,
  resultsTurn, runToolLoop, roundsText, answerFromLoop, loopOutcome
} = require('../../src/services/ai/assistantTools.js');
const { answerFromResult, answerActions, assistantRules, assistantTask, prepareRequest, startQuestion } = require('../../src/services/ai/assistantSession.js');
const { validateRequest } = require('../../utils/aiRequest.js');
const { findProtected, collectStrings } = require('../../utils/noAIGuard.js');

// ---------------------------------------------------------------------------
// A small book: chapter 2 has a chapter under it, chapter 4 is marked "Ei tekoälylle"
// ---------------------------------------------------------------------------

const AVAIN = [
  '# Avain',
  '',
  'Keittiössä tuoksui kardemumma. Marketta laski avaimen vahakankaalle ja katsoi Pekkaa pitkään.',
  '',
  '– Sinä olet myöhässä, hän sanoi. [TODO: talossa oli kello, tarkista]',
  '',
  'Pekka istui ikkunan viereen samalle tuolille, jolla hän oli istunut poikana.'
].join('\n');

const KIRJASTO = [
  '# Kirjasto',
  '',
  'Viimeinen asiakas, vanha Hakalan emäntä, keräsi dekkarinsa ja lähti.',
  '',
  'Pekka ei väittänyt vastaan. Hän oli hukannut kesän aikana kahdet työhanskat, yhden vatupassin ja Annan sateenvarjon.',
  '',
  'Anna asui talossa torin laidalla, ja taloon pääsi vain pihan puolelta. Kaupungin talous oli kehno.'
].join('\n');

const KELLARI = 'Kellarissa haisi kostea paperi. Anna etsi sieltä vanhat karttakirjat.';

// The protected chapter: every one of these strings must stay out of every result
const SECRET_TEXT = 'Saaressa Pekan ranne murtui kivikossa, ja Anna ohjasi Tiiran takaisin Kuurantaan yksin.';
const SECRET_SHARED = '– Kaksikymmentäkolme vuotta sitten hän rakensi tämän mökin, Risto sanoi hiljaa.';
const SECRET = {
  text: SECRET_TEXT,
  shared: SECRET_SHARED,
  synopsis: 'Oma salainen tiivistelmä: ranne murtuu ja kirjeet kastuvat.',
  synopsisAI: 'Tekoälyn salainen tiivistelmä kastuneista kirjeistä.',
  beat: 'Salainen askel: kirjeet putoavat järveen veneestä.',
  ledgerText: 'Pekan ranne murtui Varissaaren kivikossa.',
  ledgerQuote: 'Pekan ranne murtui kivikossa'
};
const VARISSAARI = `# Varissaari\n\n${SECRET_TEXT}\n\n${SECRET_SHARED}\n\nKirjeet olivat arkussa kamarin ikkunan alla.`;

const LONG_PARAGRAPH = 'Torstai-iltana Marketta luki kirjeitä keittiön pöydän ääressä, ja talo hiljeni ympärillä. ';
const TORSTAI = `# Torstai-ilta\n\n${Array.from({ length: 80 }, (_, i) => `${LONG_PARAGRAPH}Kappale ${i + 1}.`).join('\n\n')}\n\n${SECRET_SHARED}\n\nTerveyskeskuksessa ranne kuvattiin ja todettiin nyrjähtäneeksi.`;

const entry = (id, fields) => ({ id, kind: 'fact', subject: 'Anna Virta', subjectId: 'c-anna', text: '', quote: '', from: null, to: null, located: false, status: 'confirmed', source: 'model', createdAt: '2026-11-28T10:00:00.000Z', ...fields });

function book() {
  return {
    title: 'Testikirja',
    codex: [
      { id: 'c-anna', name: 'Anna Virta', type: 'hahmo', aliases: ['Anna'], state: 'mentioned', description: 'Kirjastonhoitaja.' },
      { id: 'c-pekka', name: 'Pekka Aaltonen', type: 'hahmo', aliases: ['Pekka'], state: 'mentioned', description: 'Kirvesmies.' }
    ],
    structure: [
      { id: 'ch-avain', type: 'chapter', title: 'Avain', content: AVAIN, ledger: [entry('e1', { subject: 'Pekka Aaltonen', subjectId: 'c-pekka', text: 'Pekka on kolmenkymmenenneljän.' })] },
      {
        id: 'ch-kirjasto', type: 'chapter', title: 'Kirjasto', content: KIRJASTO,
        ledger: [
          entry('e2', { text: 'Anna asuu torin laidalla.', quote: 'Anna asui talossa torin laidalla' }),
          entry('e3', { text: 'Ehdotettu: Anna pelkää vettä.', status: 'proposed' }),
          entry('e4', { text: 'Hylätty: Anna on Tampereelta.', status: 'rejected' }),
          entry('e5', { subject: 'Pekka', subjectId: null, kind: 'state', text: 'Pekka hukkasi työhanskansa.', quote: 'kahdet työhanskat' })
        ],
        children: [{ id: 'ch-kellari', type: 'chapter', title: 'Kirjaston kellari', content: KELLARI }]
      },
      {
        id: 'ch-varissaari', type: 'chapter', title: 'Varissaari', content: VARISSAARI, noAI: true,
        synopsis: SECRET.synopsis, synopsisAI: SECRET.synopsisAI,
        beats: [{ id: 'b1', text: SECRET.beat, done: false }],
        ledger: [entry('e6', { subject: 'Pekka', subjectId: 'c-pekka', kind: 'state', text: SECRET.ledgerText, quote: SECRET.ledgerQuote })]
      },
      { id: 'ch-torstai', type: 'chapter', title: 'Torstai-ilta', content: TORSTAI, ledger: [] }
    ]
  };
}

const deps = (extra = {}) => ({ project: book(), openChapterId: 'ch-avain', write: true, ...extra });
const run = (name, input, extra) => runTool(name, input, deps(extra));

// Every protected string, and its parts of 20 characters and more, is absent from a text
function expectNoSecret(text) {
  for (const value of Object.values(SECRET)) {
    expect(text).not.toContain(value);
    for (const piece of value.split(/[.,:]\s*/)) {
      if (piece.length >= 20) expect(text).not.toContain(piece);
    }
  }
}

// ---------------------------------------------------------------------------
// The definitions
// ---------------------------------------------------------------------------

describe('the definitions', () => {
  test('the five tools of the contract in a fixed order; Kysyvä tila leaves out ehdota_muutos', () => {
    expect(TOOL_NAMES).toEqual(['hae_kasikirjoituksesta', 'lue_luku', 'lue_kohde', 'lue_kirjaukset', 'ehdota_muutos']);
    expect(toolDefinitions({ write: true }).map(tool => tool.name)).toEqual(TOOL_NAMES);
    expect(toolDefinitions({ write: false }).map(tool => tool.name)).toEqual(TOOL_NAMES.slice(0, 4));
    expect(toolDefinitions().map(tool => tool.name)).toEqual(TOOL_NAMES.slice(0, 4));
  });

  test('stable: the same frozen objects every time, so the text of the tools field never changes', () => {
    expect(toolDefinitions({ write: true })).toBe(toolDefinitions({ write: true }));
    expect(toolDefinitions({ write: false })[0]).toBe(TOOL_DEFINITIONS[0]);
    expect(Object.isFrozen(TOOL_DEFINITIONS[2].input_schema.properties.lainaus)).toBe(true);
    expect(JSON.stringify(toolDefinitions({ write: true }))).toBe(JSON.stringify(TOOL_DEFINITIONS));
  });

  test('each is a Messages API tool with an object schema, Finnish descriptions and the result\'s limit stated', () => {
    for (const tool of TOOL_DEFINITIONS) {
      expect(Object.keys(tool).sort()).toEqual(['description', 'input_schema', 'name']);
      expect(tool.input_schema.type).toBe('object');
      expect(tool.description.length).toBeGreaterThan(40);
    }
    for (const name of ['hae_kasikirjoituksesta', 'lue_luku', 'lue_kirjaukset']) {
      expect(TOOL_DEFINITIONS.find(tool => tool.name === name).description).toContain(`Tulos on enintään ${ASSISTANT_TOOLS.RESULT_MAX_CHARS} merkkiä`);
    }
    expect(TOOL_DEFINITIONS.find(tool => tool.name === 'lue_kohde').description).toContain(`enintään ${ASSISTANT_TOOLS.SPAN_CHARS} merkkiä`);
    expect(TOOL_DEFINITIONS.find(tool => tool.name === 'ehdota_muutos').input_schema.required).toEqual(['luku', 'lainaus', 'uusi_teksti']);
    expect(JSON.parse(definitionsText(TOOL_DEFINITIONS))).toEqual(JSON.parse(JSON.stringify(TOOL_DEFINITIONS)));
  });
});

// ---------------------------------------------------------------------------
// When the tools go
// ---------------------------------------------------------------------------

describe('when the tools go', () => {
  test('the trial\'s verdict by the part after the gateway prefix, and the hint under the checkbox', () => {
    expect(trialVerdict('c91fb219-b725:deepseek-v4.1-flash-abliterated')).toBe('supported');
    expect(trialVerdict('glm-5.3-abliterated')).toBe('supported');
    expect(trialVerdict('c91f:deepseek-v4.1-flash-abliterated-free')).toBe('unusable');
    expect(trialVerdict('c91f:qwen-muu')).toBe('untried');
    expect(settingHintFor('c91f:glm-5.3-flash-abliterated')).toBe(TOOLS_TEXT.settingSupported);
    expect(settingHintFor('c91f:deepseek-v4.1-flash-abliterated-free')).toBe(TOOLS_TEXT.settingUnusable);
    expect(settingHintFor('claude-test')).toBe(TOOLS_TEXT.settingUntried);
    for (const model of [...TRIAL_MODELS.supported, ...TRIAL_MODELS.unusable]) expect(TOOLS_TEXT.settingHint).toContain(model);
    expect(TOOLS_TEXT.setting).toBe('Saa lukea käsikirjoitusta työkaluilla');
  });

  test('the setting is off unless stored as true for that model', () => {
    const config = { modelSettings: { 'c91f:a': { tools: true }, 'c91f:b': { tools: 'true' }, 'c91f:c': {} } };
    expect(toolsSettingOn(config, 'c91f:a')).toBe(true);
    expect(toolsSettingOn(config, 'c91f:b')).toBe(false);
    expect(toolsSettingOn(config, 'c91f:c')).toBe(false);
    expect(toolsSettingOn(config, 'c91f:d')).toBe(false);
    expect(toolsSettingOn(null, 'c91f:a')).toBe(false);
    expect(toolsSettingOn({}, '')).toBe(false);
  });

  test('off with the setting off (no note); talk reads the book and proposes; a text request reads up to its chapter and proposes without a selection; no ehdota_muutos in Kysyvä tila', () => {
    expect(toolsFor({ allowed: false, role: 'analysis' })).toEqual({ on: false, write: false, text: false, choice: null, note: null, tip: null });
    expect(toolsFor({ allowed: false, role: 'prose' })).toEqual({ on: false, write: false, text: false, choice: null, note: null, tip: null });
    expect(toolsFor({ allowed: false, role: 'prose', change: true })).toEqual({ on: false, write: false, text: false, choice: null, note: null, tip: null });
    expect(toolsFor({ allowed: true, role: 'analysis' })).toMatchObject({ on: true, write: true, text: false, note: TOOLS_TEXT.rowOn });
    expect(toolsFor({ allowed: true, role: 'analysis', asking: true })).toMatchObject({ on: true, write: false, text: false, note: TOOLS_TEXT.rowOnAsking });
    // Fix round 1, C-01 and A-05: a change asked for in the author's own words is read as a text request; it gets the
    // tools too, reading only the open chapter and the ones before it, and ehdota_muutos unless it is about a selection
    expect(toolsFor({ allowed: true, role: 'prose' })).toMatchObject({ on: true, write: true, text: true, note: TOOLS_TEXT.rowOnText });
    expect(toolsFor({ allowed: true, role: 'prose', hasSelection: true })).toMatchObject({ on: true, write: false, text: true, note: TOOLS_TEXT.rowOnText });
    expect(toolsFor({ allowed: true, role: 'prose', asking: true })).toMatchObject({ on: true, write: false, text: false });
    // The rounds and the Ei tekoälylle rule are in the line's title; the line itself is short (A-04)
    for (const mode of [toolsFor({ allowed: true, role: 'analysis' }), toolsFor({ allowed: true, role: 'prose' }), toolsFor({ allowed: true, asking: true })]) {
      expect(mode.tip).toContain(`Enintään ${ASSISTANT_TOOLS.MAX_ROUNDS} kierrosta kysymystä kohden.`);
      expect(mode.tip).toContain('Ei tekoälylle');
      expect(mode.note.length).toBeLessThanOrEqual(90);
      expect(mode.note.startsWith('Työkalut päällä:')).toBe(true);
    }
    expect(toolsFor({ allowed: true, role: 'prose' }).tip).toContain(TOOLS_TEXT.rowTipText);
    expect(toolsFor({ allowed: true, role: 'prose', hasSelection: true }).tip).not.toContain(TOOLS_TEXT.rowTipWrite);
    expect(toolsFor({ allowed: true, asking: true }).tip).toContain(TOOLS_TEXT.rowTipAsking);
    // Without a quoted change no request asks for a tool
    for (const mode of [toolsFor({ allowed: true, role: 'analysis' }), toolsFor({ allowed: true, role: 'prose' }), toolsFor({ allowed: true, asking: true })]) {
      expect(mode.choice).toBe(null);
    }
  });

  // Fix round 2, A-05: with ehdota_muutos only offered, the default model wrote `Lyhennä virke ”…”` as text (a draft at
  // the caret) in the verifier's real request. A request for text that quotes a passage of the open chapter to change it
  // asks for the tool in its first round
  test('a request for text that changes a quoted passage asks for ehdota_muutos first; talk, a selection and Kysyvä tila do not', () => {
    const forced = toolsFor({ allowed: true, role: 'prose', change: true });
    expect(forced).toMatchObject({ on: true, write: true, text: true, choice: { type: 'tool', name: 'ehdota_muutos' }, note: TOOLS_TEXT.rowOnChange });
    expect(forced.choice).toBe(CHANGE_CHOICE);
    expect(Object.isFrozen(CHANGE_CHOICE)).toBe(true);
    expect(forced.tip).toContain(TOOLS_TEXT.rowTipChange);
    expect(forced.tip).toContain(TOOLS_TEXT.rowTipText);
    expect(forced.tip).not.toContain(TOOLS_TEXT.rowTipWrite);
    expect(forced.note.length).toBeLessThanOrEqual(90);
    // A selection has Ehdota valintaan; talk and Kysyvä tila choose for themselves
    expect(toolsFor({ allowed: true, role: 'prose', hasSelection: true, change: true })).toMatchObject({ write: false, choice: null, note: TOOLS_TEXT.rowOnText });
    expect(toolsFor({ allowed: true, role: 'analysis', change: true })).toMatchObject({ write: true, choice: null, note: TOOLS_TEXT.rowOn });
    expect(toolsFor({ allowed: true, role: 'prose', asking: true, change: true })).toMatchObject({ write: false, choice: null });
    // The forced choice is one the request layer takes: its tool is in the definitions sent with it
    const request = { id: 'r-change', system: 'Ohje.', messages: [{ role: 'user', content: 'Lyhennä virke.' }], maxTokens: 1600, thinking: 'off', tools: toolDefinitions({ write: forced.write }), toolChoice: forced.choice };
    const checked = validateRequest(request);
    expect(checked.ok).toBe(true);
    expect(checked.value.toolChoice).toEqual({ type: 'tool', name: 'ehdota_muutos' });
  });

  test('quotedChange: a change asked for in words, of a passage quoted from the open chapter and found there once', () => {
    const at = AVAIN.indexOf('Keittiössä tuoksui kardemumma.');
    const found = { quote: 'Keittiössä tuoksui kardemumma.', from: at, to: at + 'Keittiössä tuoksui kardemumma.'.length };
    for (const question of [
      'Lyhennä virke ”Keittiössä tuoksui kardemumma.”',
      'Muotoile virke ”Keittiössä tuoksui kardemumma.” iskevämmäksi ja ehdota muutos suoraan tekstiin.',
      'Voisitko korjata virkkeen ”Keittiössä tuoksui kardemumma.”?',
      'Ehdota parempi muotoilu virkkeelle ”Keittiössä tuoksui kardemumma.”',
      'Tee virkkeestä ”Keittiössä tuoksui kardemumma.” elävämpi.',
      'Kirjoita virke ”Keittiössä tuoksui kardemumma.” uudelleen.',
      'Rewrite "Keittiössä tuoksui kardemumma."',
      'Hio «Keittiössä tuoksui kardemumma.»'
    ]) {
      expect({ question, change: quotedChange({ question, text: AVAIN }) }).toEqual({ question, change: found });
    }
    // Other quotation marks and spaces than the chapter has: the passage is found as ehdota_muutos finds it
    expect(quotedChange({ question: 'Lyhennä ”– Sinä olet  myöhässä, hän sanoi.”', text: AVAIN })).toMatchObject({ from: AVAIN.indexOf('– Sinä olet myöhässä') });
    // The first quote that stands in the chapter once
    expect(quotedChange({ question: 'Korjaa ”Tätä ei ole luvussa.” ja ”Keittiössä tuoksui kardemumma.”', text: AVAIN })).toEqual({ ...found });
  });

  test('quotedChange is null for new text, talk, more than one version, a passage not there or there twice, and Ei tekoälylle', () => {
    const none = [
      'Kirjoita jatko virkkeelle ”Keittiössä tuoksui kardemumma.”',
      'Jatka virkkeestä ”Keittiössä tuoksui kardemumma.”',
      'Kirjoita kohtaus, jossa Marketta sanoo ”Keittiössä tuoksui kardemumma.”',
      'Mitä mieltä olet virkkeestä ”Keittiössä tuoksui kardemumma.”?',
      'Ehdota kolme muotoilua virkkeelle ”Keittiössä tuoksui kardemumma.”',
      'Muotoile virke ”Keittiössä tuoksui kardemumma.” kahdella tavalla.',
      'Lyhennä virke ”Tätä virkettä ei ole luvussa.”',
      // Pekka stands alone once and inside Pekkaa once: ehdota_muutos would refuse it too
      'Korjaa ”Pekka”',
      'Lyhennä virkettä.',
      ''
    ];
    for (const question of none) expect({ question, change: quotedChange({ question, text: AVAIN }) }).toEqual({ question, change: null });
    const question = 'Lyhennä virke ”Keittiössä tuoksui kardemumma.”';
    expect(quotedChange({ question, text: AVAIN, blocked: true })).toBe(null);
    expect(quotedChange({ question, text: '' })).toBe(null);
    expect(quotedChange({ question, text: KIRJASTO })).toBe(null);
    expect(quotedChange()).toBe(null);
    // A name of the book is not a verb (Anna is not antaa), as the role is read
    expect(quotedChange({ question: 'Anna parempi muotoilu virkkeelle ”Keittiössä tuoksui kardemumma.”', text: AVAIN })).not.toBe(null);
    expect(quotedChange({ question: 'Anna parempi muotoilu virkkeelle ”Keittiössä tuoksui kardemumma.”', text: AVAIN, names: ['Anna Virta'] })).toBe(null);
  });

  test('the rules say a quoted passage is given as it is, with no search and no read first', () => {
    for (const rule of [TOOL_RULES.write, TOOL_RULES.text]) {
      expect(rule).toMatch(/lainauksena sellaisenaan äläkä hae tai lue sitä ensin/);
      expect(rule).toContain('ehdota_muutos');
      expect(rule).toMatch(/[Ää]lä väitä muuttaneesi tekstiä/);
    }
    expect(TOOL_RULES.text).toContain('Muuten kirjoita pelkkä teksti kirjan omalla äänellä');
  });

  test('the room of the results: 24 000 characters at most, never more than 35 % of the prompt\'s room', () => {
    expect(loopRoom({ promptBudgetChars: 76000 })).toBe(24000);
    expect(loopRoom({ promptBudgetChars: 20000 })).toBe(7000);
    expect(loopRoom(null)).toBe(0);
    const reserve = toolReserve(24000, TOOL_DEFINITIONS);
    expect(reserve).toBe(24000 + JSON.stringify(TOOL_DEFINITIONS).length + ASSISTANT_TOOLS.MAX_ROUNDS * 300);
  });

  test('the rule lines: what the tools are for, the chapters (a protected one by its number only), and the rule of proposing', () => {
    const rows = chapterRows(book());
    expect(rows.map(row => [row.number, row.title, row.blocked])).toEqual([
      [1, 'Avain', false], [2, 'Kirjasto', false], [3, 'Kirjaston kellari', false], [4, 'Varissaari', true], [5, 'Torstai-ilta', false]
    ]);
    expect(chapterListLine(rows)).toBe('Kirjan luvut: 1 ”Avain”, 2 ”Kirjasto”, 3 ”Kirjaston kellari”, 4 (Ei tekoälylle), 5 ”Torstai-ilta”.');
    const lines = toolRules(book(), { write: true });
    expect(lines).toEqual([TOOL_RULES.material, TOOL_RULES.read, TOOL_RULES.chapters(chapterListLine(rows)), TOOL_RULES.write]);
    expect(lines.join('\n')).not.toContain('Varissaari');
    expect(toolRules(book(), { write: false })).toEqual(lines.slice(0, 3));
  });

  test('a text request\'s rules: the chapters up to the one it is asked in, its own reading rule, and its text rule in place of the session\'s', () => {
    const lines = toolRules(book(), { write: true, upTo: 'ch-kirjasto' });
    expect(lines).toEqual([TOOL_RULES.material, TOOL_RULES.readText, TOOL_RULES.chapters('Kirjan luvut: 1 ”Avain”, 2 ”Kirjasto”.')]);
    expect(lines.join('\n')).not.toMatch(/Torstai-ilta|Kirjaston kellari/);
    expect(toolTextRule({ text: true, write: true })).toBe(TOOL_RULES.text);
    expect(toolTextRule({ text: true, write: false })).toBe(null);
    expect(toolTextRule({ text: false, write: true })).toBe(null);
    const plain = assistantRules({ role: 'prose', chapterLabel: 'luku 2: ”Kirjasto”' });
    const tooled = assistantRules({ role: 'prose', chapterLabel: 'luku 2: ”Kirjasto”', toolRules: lines, toolTextRule: TOOL_RULES.text });
    expect(tooled).toEqual([...lines, ...plain.slice(1, -1), TOOL_RULES.text]);
    // A text rule without the tools changes nothing
    expect(assistantRules({ role: 'prose', chapterLabel: 'luku 2: ”Kirjasto”', toolTextRule: TOOL_RULES.text })).toEqual(plain);
  });

  test('without tools the system rules and the task are what they were before the stage; with them the tools\' lines take the material rule\'s place', () => {
    const plain = assistantRules({ role: 'analysis', chapterLabel: 'luku 1: ”Avain”' });
    expect(assistantRules({ role: 'analysis', chapterLabel: 'luku 1: ”Avain”', toolRules: [] })).toEqual(plain);
    const lines = toolRules(book(), { write: true });
    const withTools = assistantRules({ role: 'analysis', chapterLabel: 'luku 1: ”Avain”', toolRules: lines });
    expect(withTools).toEqual([...lines, ...plain.slice(1)]);
    // Fix round 1, A-01: the default model took "not in the material: say so" over the tool rule and claimed to have
    // gone through the material. With the tools that sentence is gone, the material is said to be only part of the
    // book, and the model is told to search before it says there is no answer
    const system = withTools.join('\n');
    expect(system).not.toContain('sano se suoraan');
    expect(system).not.toContain('ja käsikirjoituksen tekstiin');
    expect(system).toContain('Annettu aineisto on vain osa kirjaa: muiden lukujen tekstiä ei ole lähetetty');
    expect(system).toContain('Sano, ettei vastausta löydy, vasta kun olet hakenut, äläkä väitä lukeneesi tekstiä, jota et ole lukenut.');
    expect(system.indexOf(TOOL_RULES.read)).toBeLessThan(system.indexOf('Aineiston lohkot'));
    const task = assistantTask({ question: 'Mitä Pekka hukkasi?', role: 'analysis', overheadChars: 100 });
    expect(assistantTask({ question: 'Mitä Pekka hukkasi?', role: 'analysis', overheadChars: 100, toolRules: [] })).toEqual(task);
  });

  test('prepareRequest with the tools leaves room for them and adds their rules; without them it builds the same task', () => {
    const start = startQuestion({ input: 'Mitä Pekka hukkasi kesällä?', chapterId: 'ch-avain', now: 0 });
    const seen = [];
    const build = (args) => {
      seen.push(args.task);
      return { system: args.task.rules.join('\n'), messages: [{ role: 'user', content: `<kysymys>\n${args.task.instruction}\n</kysymys>` }], parts: [] };
    };
    const common = { start, project: book(), chapterId: 'ch-avain', text: AVAIN, past: [], historyChars: 1000, build };
    const before = prepareRequest(common);
    const after = prepareRequest({ ...common, tools: null });
    expect(after.request).toEqual(before.request);
    expect(seen[1]).toEqual(seen[0]);
    const lines = toolRules(book(), { write: true });
    const tooled = prepareRequest({ ...common, tools: { rules: lines, reserve: 30000 } });
    expect(seen[2].overheadChars).toBe(seen[0].overheadChars + 30000);
    expect(tooled.request.system).toContain(TOOL_RULES.read);
    expect(tooled.request.system).toContain('4 (Ei tekoälylle)');
  });
});

// ---------------------------------------------------------------------------
// The tools one by one
// ---------------------------------------------------------------------------

describe('lue_luku', () => {
  test('reads a chapter by its number, by "luku 2", by its title and a nested chapter by its number; notes are left out', async () => {
    const two = await run('lue_luku', { luku: 2 });
    expect(two.content).toBe(`${RESULT_TEXT.chapterHead(2, 'Kirjasto', KIRJASTO.length)}\n${KIRJASTO}`);
    expect(two).toMatchObject({ read: 'luku 2', kind: 'read', cut: false });
    expect((await run('lue_luku', { luku: 'luku 2' })).read).toBe('luku 2');
    expect((await run('lue_luku', { luku: '”Kirjasto”' })).read).toBe('luku 2');
    expect((await run('lue_luku', { luku: 3 })).content).toContain(KELLARI);
    const one = await run('lue_luku', { luku: 1 });
    expect(one.content).toContain('– Sinä olet myöhässä, hän sanoi.');
    expect(one.content).not.toContain('TODO');
  });

  test('the open chapter is read as the editor has it now', async () => {
    const edited = `${AVAIN}\n\nPekka joi vihdoin kahvinsa.`;
    const result = await run('lue_luku', { luku: 1 }, { textOf: (chapter) => (chapter.id === 'ch-avain' ? edited : undefined) });
    expect(result.content).toContain('Pekka joi vihdoin kahvinsa.');
  });

  test('a long chapter is cut at a line end with the place to go on from; the result never exceeds the limit', async () => {
    const result = await run('lue_luku', { luku: 5 });
    expect(result.cut).toBe(true);
    expect(result.content.length).toBeLessThanOrEqual(ASSISTANT_TOOLS.RESULT_MAX_CHARS);
    const shown = Number(/tässä merkit 0–(\d+)/.exec(result.content)[1]);
    expect(TORSTAI[shown]).toBe('\n');
    expect(result.content).toContain(RESULT_TEXT.chapterCut(5, shown, TORSTAI.length));
    // A smaller room cuts sooner
    const small = await run('lue_luku', { luku: 5 }, { room: 1500 });
    expect(small.content.length).toBeLessThanOrEqual(1500);
  });

  test('a chapter that is not there lists the chapters; an empty one says so; a missing number asks for it', async () => {
    const missing = await run('lue_luku', { luku: 9 });
    expect(missing.content).toBe(RESULT_TEXT.noChapter('9', chapterListLine(chapterRows(book()))));
    expect(missing.read).toBe('luku 9 (ei löytynyt)');
    const project = book();
    project.structure[0].content = '   ';
    expect((await runTool('lue_luku', { luku: 1 }, { project })).content).toBe(RESULT_TEXT.emptyChapter(1));
    expect((await run('lue_luku', {})).content).toBe(RESULT_TEXT.needChapter);
  });
});

describe('lue_kohde', () => {
  test('reads around a quote from a paragraph\'s start, also when the quote\'s marks and spaces differ', async () => {
    const result = await run('lue_kohde', { luku: 2, lainaus: '"Hän oli hukannut  kesän aikana"' });
    const at = KIRJASTO.indexOf('Hän oli hukannut');
    expect(result.content).toContain(RESULT_TEXT.spanQuoteAt(at, 1));
    expect(result.content).toContain('kahdet työhanskat, yhden vatupassin ja Annan sateenvarjon');
    expect(result.read).toBe('luku 2, kohta ”Hän oli hukannut kesän aikana”');
    expect(result.content.split('\n')[2]).toMatch(/^\S/);
  });

  test('reads a range of characters; a start past the end says how long the chapter is', async () => {
    const result = await run('lue_kohde', { luku: 2, alku: 12, loppu: 80 });
    expect(result.content).toBe(`${RESULT_TEXT.spanHead(2, 'Kirjasto', 12, 80, KIRJASTO.length)}\n${KIRJASTO.slice(12, 80)}`);
    expect(result.read).toBe('luku 2, merkit 12–80');
    const long = await run('lue_kohde', { luku: 5, alku: '100' });
    expect(long.content).toContain(`merkit 100–${100 + ASSISTANT_TOOLS.SPAN_CHARS}`);
    expect((await run('lue_kohde', { luku: 2, alku: 99999 })).content).toBe(RESULT_TEXT.spanPastEnd(2, KIRJASTO.length));
  });

  test('a quote that is not in the chapter, and a call with neither a quote nor a start', async () => {
    const missing = await run('lue_kohde', { luku: 2, lainaus: 'Tätä lausetta ei ole missään luvussa.' });
    expect(missing.content).toBe(RESULT_TEXT.spanNoQuote(2));
    expect(missing.read).toMatch(/\(ei löytynyt\)$/);
    expect((await run('lue_kohde', { luku: 2 })).content).toBe(RESULT_TEXT.spanNeedWhere);
  });
});

describe('hae_kasikirjoituksesta', () => {
  // Voikko's answers for the words of the book that matter here (lemmas.js shape: word form → base forms)
  const table = new Map([
    ['talossa', ['talo']], ['taloon', ['talo']], ['talo', ['talo']], ['talous', ['talous']],
    ['työhanskat', ['työhanska']], ['työhanska', ['työhanska']]
  ]);

  test('with base forms: talo finds talossa and taloon in every chapter but not talous; offsets are the chapter\'s', async () => {
    const result = await run('hae_kasikirjoituksesta', { haku: 'talo' }, { lemmaTable: table });
    expect(result.content).toContain('(kaikki taivutusmuodot)');
    expect(result.content).toContain(`- merkki ${KIRJASTO.indexOf('talossa')}: …`);
    expect(result.content).toContain(`- merkki ${KIRJASTO.indexOf('taloon')}: …`);
    expect(result.content).not.toContain(`merkki ${KIRJASTO.indexOf('talous')}:`);
    expect(result.read).toBe('haku ”talo”');
    // The hit inside the author's own note in chapter 1 is not one
    expect(result.content).not.toContain('Luku 1 ”Avain”');
  });

  test('without base forms the word\'s beginning decides (talous is a hit), and the result says so', async () => {
    const result = await run('hae_kasikirjoituksesta', { haku: 'talo' });
    expect(result.content).toContain('(sanan alun mukaan)');
    expect(result.content).toContain(`merkki ${KIRJASTO.indexOf('talous')}:`);
  });

  test('awaits the search word\'s base forms, and goes on without them after a moment', async () => {
    const warmed = [];
    await run('hae_kasikirjoituksesta', { haku: 'työhanskat' }, { warmTerms: async (terms) => { warmed.push(...terms); }, lemmaTable: () => table });
    expect(warmed).toEqual(['työhanskat']);
    jest.useFakeTimers();
    try {
      const pending = run('hae_kasikirjoituksesta', { haku: 'työhanskat' }, { warmTerms: () => new Promise(() => {}) });
      await jest.advanceTimersByTimeAsync(ASSISTANT_TOOLS.WARM_MS + 10);
      expect((await pending).content).toContain('Luku 2 ”Kirjasto”');
    } finally {
      jest.useRealTimers();
    }
  });

  test('lists 20 hits at most and says how many there were; no hits says so; an empty word asks for one', async () => {
    const many = await run('hae_kasikirjoituksesta', { haku: 'Torstai-iltana' });
    expect(many.content).toContain(RESULT_TEXT.searchListed(ASSISTANT_TOOLS.SEARCH_HITS, 80));
    expect(many.content.split('\n').filter(line => line.startsWith('- merkki')).length).toBe(ASSISTANT_TOOLS.SEARCH_HITS);
    const none = await run('hae_kasikirjoituksesta', { haku: 'kärpässieni' });
    expect(none.content).toContain(RESULT_TEXT.searchNone('kärpässieni', false));
    expect((await run('hae_kasikirjoituksesta', { haku: '  ' })).content).toBe(RESULT_TEXT.searchNeedTerm);
  });
});

describe('lue_kirjaukset', () => {
  test('a chapter\'s confirmed entries only, in the ledger\'s line form', async () => {
    const result = await run('lue_kirjaukset', { luku: 2 });
    expect(result.content).toContain(RESULT_TEXT.ledgerChapterHead(2, 2));
    expect(result.content).toContain('Luku 2 | Fakta | Anna Virta | Anna asuu torin laidalla. | ”Anna asui talossa torin laidalla”');
    expect(result.content).not.toContain('Ehdotettu: Anna pelkää vettä.');
    expect(result.content).not.toContain('Hylätty: Anna on Tampereelta.');
    expect(result.read).toBe('kirjaukset: luku 2');
    expect((await run('lue_kirjaukset', { luku: 5 })).content).toBe(RESULT_TEXT.ledgerChapterNone(5));
  });

  test('by a name: through Tarinakansio\'s link and alias, the subject as written and the sentence', async () => {
    const anna = await run('lue_kirjaukset', { nimi: 'Anna' });
    expect(anna.content).toContain('Anna asuu torin laidalla.');
    expect(anna.read).toBe('kirjaukset: ”Anna”');
    const pekka = await run('lue_kirjaukset', { nimi: 'Pekka' });
    expect(pekka.content).toContain('Pekka on kolmenkymmenenneljän.');
    expect(pekka.content).toContain('Pekka hukkasi työhanskansa.');
    expect((await run('lue_kirjaukset', { nimi: 'Zorblax' })).content).toContain(RESULT_TEXT.ledgerNameNone('Zorblax'));
    expect((await run('lue_kirjaukset', {})).content).toBe(RESULT_TEXT.ledgerNeed);
  });
});

describe('lue_kirjaukset through the ledger\'s selector (fix round 1, C-09)', () => {
  test('a name is matched with the mention table (Tarinakansio\'s setting), not with the search\'s table', async () => {
    const lemmaTable = jest.fn(() => new Map());
    const mentionTable = jest.fn(() => new Map([['pekalle', ['pekka']], ['pekka', ['pekka']], ['marketta', ['marketta']], ['antoi', ['antaa']], ['avaimen', ['avain']]]));
    const project = book();
    project.structure[0].ledger.push(entry('e7', { subject: 'Marketta', subjectId: null, text: 'Marketta antoi Pekalle avaimen.', quote: '' }));
    const result = await runTool('lue_kirjaukset', { nimi: 'Pekka' }, { project, lemmaTable, mentionTable });
    expect(mentionTable).toHaveBeenCalled();
    expect(lemmaTable).not.toHaveBeenCalled();
    expect(result.content).toContain('Marketta antoi Pekalle avaimen.');
  });

  test('the chapter\'s entries come in the order of their places, as the ledger lists them', async () => {
    const project = book();
    project.structure[1].ledger = [
      entry('late', { text: 'Myöhempi kohta.', quote: 'Kaupungin talous oli kehno.', from: KIRJASTO.indexOf('Kaupungin'), to: KIRJASTO.length, located: true }),
      entry('early', { text: 'Aiempi kohta.', quote: 'Viimeinen asiakas', from: KIRJASTO.indexOf('Viimeinen'), to: KIRJASTO.indexOf('Viimeinen') + 17, located: true })
    ];
    const result = await runTool('lue_kirjaukset', { luku: 2 }, { project });
    expect(result.content.indexOf('Aiempi kohta.')).toBeLessThan(result.content.indexOf('Myöhempi kohta.'));
  });
});

describe('ehdota_muutos', () => {
  test('a passage found once in the open chapter becomes suggestions through the app (never an edit)', async () => {
    const calls = [];
    const suggest = (options) => { calls.push(options); return { ok: true, count: 2, groupId: 'g1' }; };
    const result = await run('ehdota_muutos', { luku: 1, lainaus: 'Keittiössä tuoksui kardemumma.', uusi_teksti: 'Keittiössä tuoksuivat kardemumma ja kahvi.' }, { suggest });
    expect(calls).toEqual([{ chapterId: 'ch-avain', target: { text: 'Keittiössä tuoksui kardemumma.', start: AVAIN.indexOf('Keittiössä'), end: AVAIN.indexOf('Keittiössä') + 30 }, text: 'Keittiössä tuoksuivat kardemumma ja kahvi.' }]);
    expect(result).toMatchObject({ content: RESULT_TEXT.writeDone(1, 2), kind: 'suggest', suggested: 1, read: null });
  });

  test('the quote as the chapter has it: other quotation marks and spaces are found, and the chapter\'s own words go as the target', async () => {
    const calls = [];
    await run('ehdota_muutos', { luku: 1, lainaus: '- Sinä olet  myöhässä, hän sanoi.', uusi_teksti: '– Myöhässä taas, hän sanoi.' }, { suggest: (options) => { calls.push(options); return { ok: true, count: 1 }; } });
    expect(calls[0].target.text).toBe('– Sinä olet myöhässä, hän sanoi.');
  });

  test('another chapter, a quote not found or found twice, a failure of the app and Kysyvä tila are said to the model', async () => {
    const suggest = jest.fn(() => ({ ok: true, count: 1 }));
    expect((await run('ehdota_muutos', { luku: 2, lainaus: 'Viimeinen asiakas', uusi_teksti: 'x' }, { suggest })).content).toBe(RESULT_TEXT.writeNotOpen(2, 1));
    expect((await run('ehdota_muutos', { luku: 1, lainaus: 'Tätä ei ole luvussa ollenkaan.', uusi_teksti: 'x' }, { suggest })).content).toBe(RESULT_TEXT.writeNoQuote(1));
    // Pekka stands alone once and inside Pekkaa once: a suggestion needs a passage that is there once only
    expect((await run('ehdota_muutos', { luku: 1, lainaus: 'Pekka', uusi_teksti: 'Pekka Aaltonen' }, { suggest })).content).toBe(RESULT_TEXT.writeManyQuotes(1, 2));
    expect((await run('ehdota_muutos', { luku: 1, lainaus: 'kardemumma', uusi_teksti: 'kanelia' }, { suggest: () => ({ ok: true, count: 1 }) })).kind).toBe('suggest');
    expect((await run('ehdota_muutos', { luku: 1, lainaus: 'Keittiössä tuoksui kardemumma.', uusi_teksti: 'x' }, { openChapterId: null, suggest })).content).toBe(RESULT_TEXT.writeNoOpen);
    expect((await run('ehdota_muutos', { luku: 1, lainaus: 'Keittiössä' }, { suggest })).content).toBe(RESULT_TEXT.writeNeed);
    expect(suggest).not.toHaveBeenCalled();
    const failing = () => ({ ok: false, code: 'conflict', message: 'Kohdassa on jo käsittelemätön ehdotus. Käsittele se ensin.' });
    expect((await run('ehdota_muutos', { luku: 1, lainaus: 'Keittiössä tuoksui kardemumma.', uusi_teksti: 'x' }, { suggest: failing })).content)
      .toBe(RESULT_TEXT.writeFailed('Kohdassa on jo käsittelemätön ehdotus. Käsittele se ensin.'));
    // Not offered in Kysyvä tila: a call to it anyway is an unknown tool
    const asking = await run('ehdota_muutos', { luku: 1, lainaus: 'Keittiössä', uusi_teksti: 'x' }, { write: false, suggest });
    expect(asking.content).toBe(RESULT_TEXT.unknownTool('ehdota_muutos', TOOL_NAMES.slice(0, 4)));
  });
});

describe('every tool and the room', () => {
  test('an unknown tool and an input that is not an object', async () => {
    expect((await run('lue_tiivistelma', { luku: 1 })).content).toBe(RESULT_TEXT.unknownTool('lue_tiivistelma', TOOL_NAMES));
    expect((await run('lue_luku', null)).content).toBe(RESULT_TEXT.invalidInput('lue_luku'));
  });

  test('a used-up room reads nothing; a result over the room is cut and says so', async () => {
    const empty = await run('lue_luku', { luku: 2 }, { room: 100 });
    expect(empty).toMatchObject({ content: RESULT_TEXT.noRoom, read: null });
    const cut = await run('hae_kasikirjoituksesta', { haku: 'Torstai-iltana' }, { room: 1000 });
    expect(cut.content.length).toBeLessThanOrEqual(1000);
    expect(cut.cut).toBe(true);
    expect(cut.content).toMatch(/\[Tulos katkaistu 1000 merkkiin; koko tulos olisi \d+ merkkiä\.\]$/);
  });
});

// ---------------------------------------------------------------------------
// A request for text (fix round 1, C-01 and A-05): it reads only the chapter it is asked in and the ones before it
// ---------------------------------------------------------------------------

describe('a request for text reads up to the chapter it is asked in', () => {
  const upTo = 'ch-kirjasto';

  test('chapterRows marks the chapters after it later; an unknown chapter leaves every one later', () => {
    expect(chapterRows(book(), upTo).map(row => row.later)).toEqual([false, false, true, true, true]);
    expect(chapterRows(book()).every(row => row.later === false)).toBe(true);
    expect(chapterRows(book(), 'ch-poistettu').every(row => row.later)).toBe(true);
  });

  test('lue_luku, lue_kohde and lue_kirjaukset of a later chapter answer a short refusal; the open one and earlier ones read', async () => {
    for (const [name, input] of [['lue_luku', { luku: 3 }], ['lue_kohde', { luku: 5, alku: 0 }], ['lue_kirjaukset', { luku: 5 }], ['lue_luku', { luku: 'Torstai-ilta' }]]) {
      const result = await run(name, input, { upTo });
      expect(result.kind).toBe('refused');
      expect(result.content).toMatch(/^Luku [35] on avoimen luvun \(luku 2\) jälkeen\. Tekstipyynnössä voi lukea vain avoimen luvun ja sitä edeltävät luvut/);
      expect(result.content).not.toMatch(/Kellarissa|Torstai-iltana Marketta/);
    }
    expect((await run('lue_luku', { luku: 5 }, { upTo })).read).toBe('luku 5 (avoimen luvun jälkeen, ei luettu)');
    expect((await run('lue_luku', { luku: 2 }, { upTo })).kind).toBe('read');
    expect((await run('lue_luku', { luku: 1 }, { upTo })).kind).toBe('read');
    // A chapter that is not there lists only the chapters the request may read
    expect((await run('lue_luku', { luku: 9 }, { upTo })).content).toBe(RESULT_TEXT.noChapter('9', 'Kirjan luvut: 1 ”Avain”, 2 ”Kirjasto”.'));
  });

  test('a search leaves out the later chapters and says so; a name in the ledger finds no later entry', async () => {
    const search = await run('hae_kasikirjoituksesta', { haku: 'Anna' }, { upTo });
    expect(search.content).toContain('Luku 2 ”Kirjasto”');
    expect(search.content).not.toMatch(/Luku 3|Luku 5|Kellari/);
    expect(search.content).toContain(RESULT_TEXT.skippedLater(2));
    // Chapter 4 is after the open one: it is not named, not even by its number
    expect(search.content).not.toContain(RESULT_TEXT.skipped([4]));
    const project = book();
    project.structure[3].ledger = [entry('e9', { text: 'Anna muutti Lehtolaan.', quote: '' })];
    const names = await runTool('lue_kirjaukset', { nimi: 'Anna' }, { project, upTo });
    expect(names.content).toContain('Anna asuu torin laidalla.');
    expect(names.content).not.toContain('Anna muutti Lehtolaan.');
    expect((await runTool('lue_kirjaukset', { nimi: 'Anna' }, { project })).content).toContain('Anna muutti Lehtolaan.');
  });

  test('ehdota_muutos in a later chapter is refused before anything else', async () => {
    const suggest = jest.fn(() => ({ ok: true, count: 1 }));
    const result = await run('ehdota_muutos', { luku: 5, lainaus: 'Terveyskeskuksessa ranne kuvattiin', uusi_teksti: 'x' }, { upTo, openChapterId: 'ch-torstai', suggest });
    expect(result.content).toBe(RESULT_TEXT.laterChapter(5, 2));
    expect(suggest).not.toHaveBeenCalled();
    const own = await run('ehdota_muutos', { luku: 2, lainaus: 'Viimeinen asiakas, vanha Hakalan emäntä', uusi_teksti: 'Viimeisenä lähti Hakalan emäntä' }, { upTo, openChapterId: 'ch-kirjasto', suggest });
    expect(own.kind).toBe('suggest');
  });
});

// ---------------------------------------------------------------------------
// Ei tekoälylle (contract rule 1.6 and the lead's note c of stage P10)
// ---------------------------------------------------------------------------

describe('Ei tekoälylle: no result holds a protected chapter\'s text, summary, outline or entries', () => {
  const CALLS = [
    ['lue_luku', { luku: 4 }], ['lue_luku', { luku: '4' }], ['lue_luku', { luku: 'Varissaari' }],
    ['lue_kohde', { luku: 4, lainaus: 'Pekan ranne murtui' }], ['lue_kohde', { luku: 4, alku: 0, loppu: 400 }],
    ['hae_kasikirjoituksesta', { haku: 'ranne' }], ['hae_kasikirjoituksesta', { haku: 'kivikossa' }], ['hae_kasikirjoituksesta', { haku: 'Tiiran' }],
    ['hae_kasikirjoituksesta', { haku: 'Kaksikymmentäkolme' }], ['hae_kasikirjoituksesta', { haku: 'kirjeet' }],
    ['lue_kirjaukset', { luku: 4 }], ['lue_kirjaukset', { nimi: 'Pekka' }], ['lue_kirjaukset', { nimi: 'ranne' }], ['lue_kirjaukset', { nimi: 'Varissaari' }],
    ['ehdota_muutos', { luku: 4, lainaus: 'Pekan ranne murtui kivikossa', uusi_teksti: 'x' }],
    ['lue_luku', { luku: 5 }], ['lue_kohde', { luku: 5, lainaus: 'Kaksikymmentäkolme vuotta sitten' }]
  ];

  test.each(CALLS)('%s %j', async (name, input) => {
    const suggest = jest.fn(() => ({ ok: true, count: 1 }));
    // Talk with two open chapters, and a text request asked in the protected chapter and in the one after it
    for (const [open, upTo] of [['ch-avain', null], ['ch-varissaari', null], ['ch-varissaari', 'ch-varissaari'], ['ch-torstai', 'ch-torstai']]) {
      const project = book();
      const result = await runTool(name, input, { project, openChapterId: open, write: true, suggest, upTo });
      expectNoSecret(result.content);
      expect(findProtected(result.content, guardFor(project))).toBe(null);
    }
    expect(suggest).not.toHaveBeenCalled();
  });

  test('a read of the chapter answers the short refusal the model can pass on, with its number only', async () => {
    for (const [name, input] of [['lue_luku', { luku: 4 }], ['lue_kohde', { luku: 4, alku: 0 }], ['lue_kirjaukset', { luku: 4 }]]) {
      const result = await run(name, input);
      expect(result.content).toBe(RESULT_TEXT.protectedChapter(4));
      expect(result.kind).toBe('refused');
      expect(result.content).not.toContain('Varissaari');
    }
    expect((await run('lue_luku', { luku: 4 })).read).toBe('luku 4 (Ei tekoälylle, ei luettu)');
  });

  test('a search skips the chapter and says it was not searched, without its title or a count', async () => {
    const result = await run('hae_kasikirjoituksesta', { haku: 'ranne' });
    expect(result.content).toContain(RESULT_TEXT.skipped([4]));
    expect(result.content).toContain('Luku 5 ”Torstai-ilta”');
    expect(result.content).not.toContain('Luku 4');
  });

  test('a line another chapter shares with the protected one is left out, and the rest of the chapter is read', async () => {
    const result = await run('lue_luku', { luku: 5 }, { room: 6000 });
    const tail = await run('lue_kohde', { luku: 5, lainaus: 'Terveyskeskuksessa ranne kuvattiin' });
    expect(tail.content).toContain(RESULT_TEXT.withheldLine);
    expect(tail.content).toContain('Terveyskeskuksessa ranne kuvattiin ja todettiin nyrjähtäneeksi.');
    expect(tail.withheld).toBe(1);
    expect(result.content).not.toContain(SECRET_SHARED);
  });

  test('screenResult: a window across two lines withholds the whole result', () => {
    const guard = guardFor(book());
    // No line alone is long enough for the guard; the three together carry 40 protected characters
    const screened = screenResult('Muuta. Saaressa Pekan\nranne murtui\nkivikossa, ja Anna. Loppu.', guard);
    expect(screened.content).toBe(RESULT_TEXT.withheld);
    expect(screened.whole).toBe(true);
    expect(screenResult('Tavallinen tulos.', guard)).toEqual({ content: 'Tavallinen tulos.', withheld: 0, whole: false });
  });

  test('a chapter marked meanwhile: the next call reads the project as it is now', async () => {
    const project = book();
    expect((await runTool('lue_luku', { luku: 2 }, { project })).kind).toBe('read');
    project.structure[1].noAI = true;
    const now = await runTool('lue_luku', { luku: 2 }, { project });
    expect(now.content).toBe(RESULT_TEXT.protectedChapter(2));
    expect(now.content).not.toContain('työhanskat');
  });
});

// ---------------------------------------------------------------------------
// The loop
// ---------------------------------------------------------------------------

describe('runToolLoop', () => {
  const answer = (fields) => ({ ok: true, text: '', stopReason: 'end_turn', ms: 1000, logMeta: { requestLogId: 'log-1' }, ...fields });
  const use = (id, name, input) => ({ id, name, input });

  function scripted(answers, options = {}) {
    const requests = [];
    const send = jest.fn(async (request, info) => {
      requests.push({ request: JSON.parse(JSON.stringify(request)), info });
      const next = answers[requests.length - 1];
      return typeof next === 'function' ? next() : next;
    });
    const runCalls = [];
    const runOne = jest.fn(async (call, info) => {
      runCalls.push({ call, info });
      if (options.onRun) options.onRun(call, info);
      return runTool(call.name, call.input, deps({ room: info.room }));
    });
    return { send, run: runOne, requests, runCalls };
  }

  const FIRST = [{ role: 'user', content: 'Mitä Pekka hukkasi kesällä?' }];

  test('an answer without tool calls is one round, and the request is the first one as it came', async () => {
    const s = scripted([answer({ text: 'En tiedä.' })]);
    const loop = await runToolLoop({ system: 'Ohje.', messages: FIRST, tools: TOOL_DEFINITIONS, send: s.send, run: s.run });
    expect(s.requests).toHaveLength(1);
    expect(s.requests[0].request).toEqual({ system: 'Ohje.', messages: FIRST, tools: JSON.parse(JSON.stringify(TOOL_DEFINITIONS)) });
    expect(s.requests[0].info).toEqual({ round: 1, reads: [] });
    expect(loop).toMatchObject({ text: 'En tiedä.', capped: false, cancelled: false, reads: [], suggested: 0 });
    expect(s.run).not.toHaveBeenCalled();
  });

  test('two rounds: the assistant turn goes back with its tool_use blocks only, the results in one user turn, and the reads with the next request', async () => {
    const s = scripted([
      answer({ stopReason: 'tool_use', toolUses: [use('chatcmpl-tool-1', 'hae_kasikirjoituksesta', { haku: 'työhanskat' })], sawThinking: true }),
      answer({ stopReason: 'tool_use', text: 'Luen kohdan.', toolUses: [use('chatcmpl-tool-2', 'lue_kohde', { luku: 2, lainaus: 'Hän oli hukannut kesän aikana' }), use('chatcmpl-tool-3', 'lue_luku', { luku: 4 })] }),
      answer({ text: 'Kahdet työhanskat, vatupassin ja Annan sateenvarjon (luku 2).' })
    ]);
    const loop = await runToolLoop({ system: 'Ohje.', messages: FIRST, tools: TOOL_DEFINITIONS, send: s.send, run: s.run });

    expect(s.requests.map(item => item.info.reads)).toEqual([[], ['haku ”työhanskat”'], ['luku 2, kohta ”Hän oli hukannut kesän aikana”', 'luku 4 (Ei tekoälylle, ei luettu)']]);
    const third = s.requests[2].request.messages;
    expect(third).toHaveLength(5);
    expect(third[1]).toEqual({ role: 'assistant', content: [{ type: 'tool_use', id: 'chatcmpl-tool-1', name: 'hae_kasikirjoituksesta', input: { haku: 'työhanskat' } }] });
    expect(third[2].role).toBe('user');
    expect(third[2].content).toHaveLength(1);
    expect(third[2].content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'chatcmpl-tool-1' });
    expect(third[3].content.map(block => block.type)).toEqual(['tool_use', 'tool_use']);
    expect(third[4].content.map(block => block.tool_use_id)).toEqual(['chatcmpl-tool-2', 'chatcmpl-tool-3']);
    expect(third[4].content[1].content).toBe(RESULT_TEXT.protectedChapter(4));
    // Never a thinking block, never the round's own text
    expect(JSON.stringify(third)).not.toMatch(/thinking|Luen kohdan/);
    expect(loop.text).toBe('Luen kohdan.\n\nKahdet työhanskat, vatupassin ja Annan sateenvarjon (luku 2).');
    expect(loop.reads).toHaveLength(3);
    expect(loop.rounds.map(round => round.reads.length)).toEqual([1, 2, 0]);
    expect(loop.ms).toBe(3000);
    // Every request still passes the wire guard
    for (const { request } of s.requests) expect(findProtected(collectStrings(request), guardFor(book()))).toBe(null);
  });

  test('the cap: eight requests at most, the eighth answer\'s tools are not run, and the loop says it was capped', async () => {
    const answers = Array.from({ length: 10 }, (_, i) => answer({ stopReason: 'tool_use', toolUses: [use(`t${i}`, 'lue_luku', { luku: 2 })] }));
    const s = scripted(answers);
    const loop = await runToolLoop({ messages: FIRST, tools: TOOL_DEFINITIONS, send: s.send, run: s.run, room: 1e9 });
    expect(s.send).toHaveBeenCalledTimes(ASSISTANT_TOOLS.MAX_ROUNDS);
    expect(s.run).toHaveBeenCalledTimes(ASSISTANT_TOOLS.MAX_ROUNDS - 1);
    expect(loop.capped).toBe(true);
    expect(loop.rounds[7].capped).toBe(true);
  });

  test('a stop between two tools ends the loop at once: nothing more is run or sent', async () => {
    let stopped = false;
    const s = scripted([
      answer({ stopReason: 'tool_use', toolUses: [use('a', 'lue_luku', { luku: 1 }), use('b', 'lue_luku', { luku: 2 })] }),
      answer({ text: 'ei pitäisi tulla' })
    ], { onRun: () => { stopped = true; } });
    const loop = await runToolLoop({ messages: FIRST, tools: TOOL_DEFINITIONS, send: s.send, run: s.run, isCancelled: () => stopped });
    expect(loop.cancelled).toBe(true);
    expect(s.run).toHaveBeenCalledTimes(1);
    expect(s.send).toHaveBeenCalledTimes(1);
    // What was read but never sent is not counted as read
    expect(loop.reads).toEqual([]);
  });

  test('a stopped or failed round ends the loop with that result', async () => {
    const stoppedRound = scripted([answer({ stopReason: 'tool_use', toolUses: [use('a', 'lue_luku', { luku: 1 })] }), answer({ cancelled: true, stopReason: 'cancelled', text: 'Kes' })]);
    const one = await runToolLoop({ messages: FIRST, tools: TOOL_DEFINITIONS, send: stoppedRound.send, run: stoppedRound.run });
    expect(one).toMatchObject({ cancelled: true, reads: ['luku 1'] });
    const failed = scripted([answer({ ok: false, stopReason: 'error', error: { code: 'protected', message: 'Mitään ei lähetetty.' }, toolUses: [use('a', 'lue_luku', { luku: 1 })] })]);
    const two = await runToolLoop({ messages: FIRST, tools: TOOL_DEFINITIONS, send: failed.send, run: failed.run });
    expect(two.result.error.code).toBe('protected');
    expect(failed.run).not.toHaveBeenCalled();
    const before = await runToolLoop({ messages: FIRST, tools: TOOL_DEFINITIONS, send: failed.send, run: failed.run, isCancelled: () => true });
    expect(before.cancelled).toBe(true);
    expect(before.result).toBe(null);
  });

  test('a call without an id gets one in both blocks; an invalid input gets the error result without running', async () => {
    const s = scripted([answer({ stopReason: 'tool_use', toolUses: [{ id: '', name: 'lue_luku', input: { luku: 1 } }, { id: 'x', name: 'lue_luku', input: null, invalid: true }] }), answer({ text: 'Valmis.' })]);
    await runToolLoop({ messages: FIRST, tools: TOOL_DEFINITIONS, send: s.send, run: s.run });
    const turns = s.requests[1].request.messages;
    expect(turns[1].content[0].id).toBe('faust_1_1');
    expect(turns[2].content[0].tool_use_id).toBe('faust_1_1');
    expect(turns[1].content[1]).toEqual({ type: 'tool_use', id: 'x', name: 'lue_luku', input: {} });
    expect(turns[2].content[1].content).toBe(RESULT_TEXT.invalidInput('lue_luku'));
    expect(s.run).toHaveBeenCalledTimes(1);
  });

  test('the room shrinks with every result, and the run of a suggestion knows the answer that asked for it', async () => {
    const s = scripted([answer({ stopReason: 'tool_use', toolUses: [use('a', 'lue_luku', { luku: 2 }), use('b', 'lue_luku', { luku: 1 })] }), answer({ text: 'Valmis.' })]);
    await runToolLoop({ messages: FIRST, tools: TOOL_DEFINITIONS, send: s.send, run: s.run, room: 10000 });
    expect(s.runCalls[0].info.room).toBe(10000);
    expect(s.runCalls[1].info.room).toBe(10000 - s.requests[1].request.messages[2].content[0].content.length);
    expect(s.runCalls[0].info.result.logMeta).toEqual({ requestLogId: 'log-1' });
  });

  // Fix round 1, C-02: a stop while a tool still runs (a search waiting for base forms) ends the loop at once
  test('a stop while a tool waits ends the loop at once; the search\'s own wait ends with the stop too', async () => {
    let stopped = false;
    let halt;
    const halted = new Promise((resolve) => { halt = resolve; });
    const s = scripted([answer({ stopReason: 'tool_use', toolUses: [use('a', 'hae_kasikirjoituksesta', { haku: 'kello' })] }), answer({ text: 'ei pitäisi tulla' })]);
    const never = jest.fn(() => new Promise(() => {}));
    const started = Date.now();
    const pending = runToolLoop({ messages: FIRST, tools: TOOL_DEFINITIONS, send: s.send, isCancelled: () => stopped, stopped: halted, run: never });
    await new Promise((resolve) => setTimeout(resolve, 20));
    stopped = true;
    halt();
    const loop = await pending;
    expect(Date.now() - started).toBeLessThan(ASSISTANT_TOOLS.WARM_MS / 3);
    expect(loop).toMatchObject({ cancelled: true, reads: [] });
    expect(s.send).toHaveBeenCalledTimes(1);

    // runTool's search races the stop with Voikko's wait
    let stop;
    const early = new Promise((resolve) => { stop = resolve; });
    const t0 = Date.now();
    const search = run('hae_kasikirjoituksesta', { haku: 'työhanskat' }, { warmTerms: () => new Promise(() => {}), stopped: early });
    setTimeout(stop, 10);
    expect((await search).content).toContain('Luku 2 ”Kirjasto”');
    expect(Date.now() - t0).toBeLessThan(ASSISTANT_TOOLS.WARM_MS / 3);
  });

  // Fix round 1, C-03: what the model invents must not make the next request one the request layer refuses
  test('a name the request layer would refuse goes back as tuntematon_tyokalu with its result; the next request passes validateRequest', async () => {
    const s = scripted([
      answer({ stopReason: 'tool_use', toolUses: [use('x1', 'lue luku', { luku: 1 }), use('x2', '', { luku: 1 }), use('x3', 'lue_lukü', { luku: 2 }), use('y'.repeat(260), 'lue_luku', { luku: 2 })] }),
      answer({ text: 'Valmis.' })
    ]);
    await runToolLoop({ system: 'Ohje.', messages: FIRST, tools: TOOL_DEFINITIONS, send: s.send, run: s.run });
    const second = s.requests[1].request;
    const blocks = second.messages[1].content;
    expect(blocks.map(block => block.name)).toEqual(['tuntematon_tyokalu', 'tuntematon_tyokalu', 'tuntematon_tyokalu', 'lue_luku']);
    expect(blocks[3].id).toBe('faust_1_4');
    expect(second.messages[2].content[0].content).toBe(RESULT_TEXT.unknownTool('lue luku', TOOL_NAMES));
    expect(second.messages[2].content[1].content).toBe(RESULT_TEXT.unknownTool('', TOOL_NAMES));
    expect(second.messages[2].content.map(block => block.tool_use_id)).toEqual(blocks.map(block => block.id));
    const checked = validateRequest({ id: 'req-2', ...second, maxTokens: 1500, thinking: 'off' });
    expect(checked.ok).toBe(true);
    expect(wireName('lue_kohde')).toBe('lue_kohde');
    expect(wireName('lue kohde')).toBe('tuntematon_tyokalu');
  });

  test('an answer with more calls than MAX_CALLS runs the first ones, says so in the last result, and the next request passes validateRequest', async () => {
    const many = Array.from({ length: 70 }, (_, i) => use(`c${i}`, 'lue_kirjaukset', { luku: 2 }));
    const s = scripted([answer({ stopReason: 'tool_use', toolUses: many }), answer({ text: 'Valmis.' })]);
    await runToolLoop({ messages: FIRST, tools: TOOL_DEFINITIONS, send: s.send, run: s.run, room: 1e9 });
    expect(s.run).toHaveBeenCalledTimes(ASSISTANT_TOOLS.MAX_CALLS);
    const second = s.requests[1].request;
    expect(second.messages[1].content).toHaveLength(ASSISTANT_TOOLS.MAX_CALLS);
    expect(second.messages[2].content).toHaveLength(ASSISTANT_TOOLS.MAX_CALLS);
    expect(second.messages[2].content[ASSISTANT_TOOLS.MAX_CALLS - 1].content.endsWith(RESULT_TEXT.tooManyCalls(70, ASSISTANT_TOOLS.MAX_CALLS))).toBe(true);
    expect(validateRequest({ id: 'req-3', ...second, maxTokens: 1500 }).ok).toBe(true);
  });

  // Fix round 2, A-05
  test('firstChoice goes with the first request only; the forced ehdota_muutos makes suggestions and the next round answers', async () => {
    const calls = [];
    const s = scripted([
      answer({ stopReason: 'tool_use', toolUses: [use('chatcmpl-tool-9', 'ehdota_muutos', { luku: 1, lainaus: 'Keittiössä tuoksui kardemumma.', uusi_teksti: 'Keittiössä tuoksui kardemumma ja kahvi.' })] }),
      answer({ text: 'Ehdotin virkkeeseen kahvin tuoksua.' })
    ]);
    const runWith = jest.fn((call, info) => runTool(call.name, call.input, deps({ room: info.room, suggest: (options) => { calls.push(options); return { ok: true, count: 1 }; } })));
    const loop = await runToolLoop({ system: 'Ohje.', messages: FIRST, tools: TOOL_DEFINITIONS, send: s.send, run: runWith, firstChoice: CHANGE_CHOICE });
    expect(s.requests[0].request).toEqual({ system: 'Ohje.', messages: FIRST, tools: JSON.parse(JSON.stringify(TOOL_DEFINITIONS)), toolChoice: { type: 'tool', name: 'ehdota_muutos' } });
    expect(s.requests[0].info).toEqual({ round: 1, reads: [] });
    expect('toolChoice' in s.requests[1].request).toBe(false);
    expect(calls).toHaveLength(1);
    expect(calls[0].target.text).toBe('Keittiössä tuoksui kardemumma.');
    expect(loop).toMatchObject({ suggested: 1, last: 'Ehdotin virkkeeseen kahvin tuoksua.', capped: false, cancelled: false });
    expect(loop.rounds.map(round => !!round.forced)).toEqual([true, false]);
    // Both requests pass the request layer, the forced one with its choice
    for (const [i, { request }] of s.requests.entries()) {
      const checked = validateRequest({ id: `req-f${i}`, ...request, maxTokens: 1600, thinking: 'off' });
      expect(checked.ok).toBe(true);
      expect(checked.value.toolChoice || null).toEqual(i === 0 ? { type: 'tool', name: 'ehdota_muutos' } : null);
    }
    // The answer of the request for text is the round that answered, and it offers only Kopioi (its change is in the text)
    const turn = answerFromLoop(loop, (result) => answerFromResult(result), { lastOnly: true });
    expect(turn).toMatchObject({ status: 'done', text: 'Ehdotin virkkeeseen kahvin tuoksua.', suggested: 1 });
    const actions = answerActions({ role: 'assistant', ...turn, requestRole: 'prose' }, null, { view: 'editor', chapterId: 'ch-avain' });
    expect(actions.draft).toBe(null);
    expect(actions.copy).not.toBe(null);
    expect(roundsText(loop.rounds).split('\n')[0]).toMatch(/: ehdotti muutosta$/);
  });

  test('a server that refuses the tool_choice (bad_request) gets the first round again without it; any other failure ends the loop', async () => {
    const refused = { ok: false, text: '', ms: 200, error: { code: 'bad_request', message: 'Palvelin hylkäsi pyynnön: tool_choice', status: 400 } };
    const s = scripted([refused, answer({ text: 'Hän oli valehdellut kahdelle.' })]);
    const loop = await runToolLoop({ system: 'Ohje.', messages: FIRST, tools: TOOL_DEFINITIONS, send: s.send, run: s.run, firstChoice: CHANGE_CHOICE });
    expect(s.requests).toHaveLength(2);
    expect(s.requests[0].request.toolChoice).toEqual(CHANGE_CHOICE);
    expect(s.requests[1].request).toEqual({ system: 'Ohje.', messages: FIRST, tools: JSON.parse(JSON.stringify(TOOL_DEFINITIONS)) });
    expect(loop).toMatchObject({ last: 'Hän oli valehdellut kahdelle.', cancelled: false, capped: false });
    expect(loopOutcome(loop)).toEqual({ outcome: 'ok', reason: null });
    expect(roundsText(loop.rounds).split('\n')).toEqual([expect.stringMatching(/^Kierros 1 .*epäonnistui$/), expect.stringMatching(/^Kierros 2 .*vastasi$/)]);
    // Without a forced choice a bad_request ends the loop as before
    const plain = scripted([refused, answer({ text: 'ei pitäisi lähteä' })]);
    const ended = await runToolLoop({ messages: FIRST, tools: TOOL_DEFINITIONS, send: plain.send, run: plain.run });
    expect(plain.requests).toHaveLength(1);
    expect(loopOutcome(ended)).toEqual({ outcome: 'error', reason: 'bad_request' });
    // A forced round that fails otherwise (the wire guard, Tekoäly pois) is not sent again
    const guarded = scripted([{ ok: false, sent: false, error: { code: 'protected', message: 'Mitään ei lähetetty.' } }, answer({ text: 'ei' })]);
    await runToolLoop({ messages: FIRST, tools: TOOL_DEFINITIONS, send: guarded.send, run: guarded.run, firstChoice: CHANGE_CHOICE });
    expect(guarded.requests).toHaveLength(1);
  });

  test('an id an earlier call of the question had gets one of its own in both blocks', async () => {
    const s = scripted([
      answer({ stopReason: 'tool_use', toolUses: [use('chatcmpl-tool-1', 'lue_luku', { luku: 1 })] }),
      answer({ stopReason: 'tool_use', toolUses: [use('chatcmpl-tool-1', 'lue_luku', { luku: 2 })] }),
      answer({ text: 'Valmis.' })
    ]);
    await runToolLoop({ messages: FIRST, tools: TOOL_DEFINITIONS, send: s.send, run: s.run, room: 1e9 });
    const third = s.requests[2].request.messages;
    expect(third[1].content[0].id).toBe('chatcmpl-tool-1');
    expect(third[3].content[0].id).toBe('faust_2_1');
    expect(third[4].content[0].tool_use_id).toBe('faust_2_1');
    expect(validateRequest({ id: 'req-4', ...s.requests[2].request, maxTokens: 1500 }).ok).toBe(true);
  });

  // Fix round 1, C-04: the reads a request carries are on the line from the moment it leaves
  test('the reads a request carries are told before it is sent, so the line shows them while the answer streams', async () => {
    const states = [];
    const seenWhenSent = [];
    const answers = [
      answer({ stopReason: 'tool_use', toolUses: [use('a', 'hae_kasikirjoituksesta', { haku: 'työhanskat' })] }),
      answer({ stopReason: 'tool_use', toolUses: [use('b', 'lue_luku', { luku: 1 })] }),
      answer({ text: 'Vastaus.' })
    ];
    let n = 0;
    const send = async () => { seenWhenSent.push(states.length > 0 ? states[states.length - 1].reads : []); return answers[n++]; };
    const s = scripted([]);
    await runToolLoop({ messages: FIRST, tools: TOOL_DEFINITIONS, send, run: s.run, onRound: (state) => states.push(state) });
    expect(seenWhenSent).toEqual([[], ['haku ”työhanskat”'], ['haku ”työhanskat”', 'luku 1']]);
  });

  // Fix round 1, A-02: what never reached the model is neither on the line nor among the reads
  test('a request refused before it left (sent: false) takes its reads off again; the rounds list only reads that went', async () => {
    const states = [];
    const s = scripted([
      answer({ stopReason: 'tool_use', toolUses: [use('a', 'lue_luku', { luku: 1 })] }),
      answer({ stopReason: 'tool_use', toolUses: [use('b', 'lue_kirjaukset', { nimi: 'Anna' })] }),
      answer({ ok: false, sent: false, stopReason: 'error', error: { code: 'protected', message: 'Mitään ei lähetetty.' } })
    ]);
    const loop = await runToolLoop({ messages: FIRST, tools: TOOL_DEFINITIONS, send: s.send, run: s.run, onRound: (state) => states.push(state) });
    expect(loop.reads).toEqual(['luku 1']);
    expect(states[states.length - 1].reads).toEqual(['luku 1']);
    expect(loop.rounds.map(round => round.reads)).toEqual([['luku 1'], [], []]);
    expect(answerFromLoop(loop, (res) => answerFromResult(res)).reads).toEqual(['luku 1']);
    // Tekoäly pois before the third request: the same
    const off = scripted([
      answer({ stopReason: 'tool_use', toolUses: [use('a', 'lue_luku', { luku: 1 })] }),
      answer({ stopReason: 'tool_use', toolUses: [use('b', 'lue_luku', { luku: 5 })] }),
      { ok: false, sent: false, stopReason: 'error', error: { code: 'ai_off', message: 'Tekoäly pois -asetus on päällä.' } }
    ]);
    const cut = await runToolLoop({ messages: FIRST, tools: TOOL_DEFINITIONS, send: off.send, run: off.run, room: 1e9 });
    expect(cut.reads).toEqual(['luku 1']);
    expect(loopOutcome(cut)).toEqual({ outcome: 'error', reason: 'ai_off' });
  });

  test('a stop between rounds leaves the reads of the stopped round out of the rounds too', async () => {
    let stopped = false;
    const s = scripted([answer({ stopReason: 'tool_use', toolUses: [use('a', 'lue_luku', { luku: 1 })] }), answer({ text: 'ei' })], { onRun: () => { stopped = true; } });
    const loop = await runToolLoop({ messages: FIRST, tools: TOOL_DEFINITIONS, send: s.send, run: s.run, isCancelled: () => stopped });
    expect(loop.rounds.map(round => round.reads)).toEqual([[]]);
    expect(roundsText(loop.rounds)).not.toContain('luki');
    expect(loopOutcome(loop)).toEqual({ outcome: 'cancelled', reason: null });
  });

  test('assistantTurn and resultsTurn', () => {
    expect(assistantTurn([{ id: 'a', name: 'lue_luku', input: { luku: 2 }, invalid: false }])).toEqual({ role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'lue_luku', input: { luku: 2 } }] });
    expect(resultsTurn([{ id: 'a', content: 'Luku 2.' }])).toEqual({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: 'Luku 2.' }] });
  });
});

// ---------------------------------------------------------------------------
// What the panel and Näytä kehote show
// ---------------------------------------------------------------------------

describe('the answer and the rounds as shown', () => {
  const base = { ok: true, stopReason: 'end_turn', model: 'c91f:deepseek-v4.1-flash-abliterated', ms: 1000, text: '' };

  test('an answer keeps every round\'s text, the reads and the total time', () => {
    const turn = answerFromLoop({ result: { ...base, text: 'Viimeinen.' }, text: 'Ensin.\n\nViimeinen.', reads: ['luku 2'], suggested: 1, rounds: [{}, {}], ms: 4200 }, (res) => answerFromResult(res));
    expect(turn).toMatchObject({ status: 'done', text: 'Ensin.\n\nViimeinen.', reads: ['luku 2'], suggested: 1, rounds: 2, ms: 4200 });
  });

  test('the cap: with text a cut answer with the note, without text the honest notice', () => {
    const withText = answerFromLoop({ result: { ...base, stopReason: 'tool_use' }, text: 'Pekka hukkasi hanskat.', capped: true, reads: [], rounds: [] }, (res) => answerFromResult(res));
    expect(withText).toMatchObject({ status: 'cut', note: TOOLS_TEXT.capNote, text: 'Pekka hukkasi hanskat.' });
    const without = answerFromLoop({ result: { ...base, stopReason: 'tool_use' }, text: '', capped: true, reads: ['haku ”x”'], rounds: [] }, (res) => answerFromResult(res));
    expect(without).toMatchObject({ status: 'stopped', text: '', error: TOOLS_TEXT.capNotice, reads: ['haku ”x”'] });
    expect(TOOLS_TEXT.capNotice).toBe('Liminal Engine luki käsikirjoitusta 8 kierrosta eikä ehtinyt vastata. Kysy rajatummin, esimerkiksi yhdestä luvusta.');
  });

  test('a stop and a failure are said as the session says them', () => {
    expect(answerFromLoop({ result: null, text: '', cancelled: true, reads: [], rounds: [] }, (res) => answerFromResult(res))).toMatchObject({ status: 'stopped', error: 'Pysäytetty ennen vastausta.' });
    const failed = answerFromLoop({ result: { ok: false, error: { code: 'protected', message: 'Kehotteessa on tekstiä luvusta ”Varissaari”. Mitään ei lähetetty.' } }, text: 'Luen.', reads: ['luku 2'], rounds: [] }, (res) => answerFromResult(res));
    expect(failed).toMatchObject({ status: 'error', reads: ['luku 2'] });
  });

  // Fix round 1, C-01: a request for text goes into the manuscript as it is, so its answer is only the round that answered
  test('a request for text: the answer is the round that answered, never the words of a round that called a tool', () => {
    const loop = { result: { ...base, text: 'Uusi virke.' }, text: 'Luen ensin luvun 2.\n\nUusi virke.', last: 'Uusi virke.', reads: ['luku 2'], rounds: [{}, {}], ms: 3000 };
    expect(answerFromLoop(loop, (res) => answerFromResult(res), { lastOnly: true })).toMatchObject({ status: 'done', text: 'Uusi virke.' });
    expect(answerFromLoop(loop, (res) => answerFromResult(res))).toMatchObject({ status: 'done', text: 'Luen ensin luvun 2.\n\nUusi virke.' });
    // Stopped between rounds: nothing of the tool round; stopped while the answering round streamed: that round's words
    const between = { result: { ...base, stopReason: 'tool_use', text: 'Luen ensin.' }, text: 'Luen ensin.', last: '', cancelled: true, reads: [], rounds: [{}] };
    expect(answerFromLoop(between, (res) => answerFromResult(res), { lastOnly: true })).toMatchObject({ status: 'stopped', text: '' });
    const streaming = { result: { ...base, cancelled: true, stopReason: 'cancelled', text: 'Uusi vir' }, text: 'Luen ensin.\n\nUusi vir', last: '', cancelled: true, reads: [], rounds: [{}, {}] };
    expect(answerFromLoop(streaming, (res) => answerFromResult(res), { lastOnly: true })).toMatchObject({ status: 'stopped', text: 'Uusi vir' });
    // A proposal made with the tool and a last round without words: the words of the round that proposed (only Kopioi)
    const proposedQuietly = { result: { ...base, text: '' }, text: 'Ehdotan virkkeeseen tiiviimmän muodon.', last: '', suggested: 1, reads: [], rounds: [{}, {}] };
    expect(answerFromLoop(proposedQuietly, (res) => answerFromResult(res), { lastOnly: true })).toMatchObject({ status: 'done', text: 'Ehdotan virkkeeseen tiiviimmän muodon.', suggested: 1 });
    expect(answerFromLoop({ ...proposedQuietly, suggested: 0 }, (res) => answerFromResult(res), { lastOnly: true }).status).toBe('error');
    const capped = { result: { ...base, stopReason: 'tool_use', text: 'Luen vielä.' }, text: 'Luen vielä.', last: '', capped: true, reads: [], rounds: [] };
    expect(answerFromLoop(capped, (res) => answerFromResult(res), { lastOnly: true })).toMatchObject({ status: 'stopped', error: TOOLS_TEXT.capNotice });
  });

  // Fix round 1, A-03: the usage row tells how the question ended
  test('loopOutcome: an answer ok, a stop cancelled, the cap and a failed request an error with its reason', () => {
    expect(loopOutcome({ result: { ...base, text: 'x' } })).toEqual({ outcome: 'ok', reason: null });
    expect(loopOutcome({ result: { ...base }, cancelled: true })).toEqual({ outcome: 'cancelled', reason: null });
    expect(loopOutcome({ result: { ...base, stopReason: 'tool_use' }, capped: true })).toEqual({ outcome: 'error', reason: 'round_cap' });
    expect(loopOutcome({ result: { ok: false, error: { code: 'protected', message: 'x' } } })).toEqual({ outcome: 'error', reason: 'protected' });
    expect(loopOutcome({ result: null })).toEqual({ outcome: 'error', reason: null });
  });

  test('an answer that proposed its change with ehdota_muutos offers only Kopioi: its words are not put into the text again', () => {
    const here = { chapterId: 'ch-avain', epoch: 1, view: 'editor', blocked: false, draftWaits: false, text: AVAIN, relocate: () => ({ from: 0, to: 1 }) };
    const turn = { id: 'a1', role: 'assistant', text: 'Ehdotin virkkeeseen elävämpää muotoa.', status: 'done', requestRole: 'prose' };
    expect(answerActions({ ...turn, suggested: 1 }, null, here)).toEqual({ draft: null, suggest: null, copy: { reason: null, title: expect.any(String) } });
    expect(answerActions(turn, null, here).draft).not.toBe(null);
  });

  test('the rounds for Näytä kehote, and the read line under an answer', () => {
    const text = roundsText([
      { round: 1, ms: 2100, ok: true, reads: ['haku ”työhanskat”'], suggested: 0 },
      { round: 2, ms: 900, ok: true, reads: [], suggested: 1 },
      { round: 3, ms: 3000, ok: true, reads: [], suggested: 0 },
      { round: 4, ms: 400, ok: false, stopReason: 'cancelled', reads: [], suggested: 0 }
    ]);
    expect(text).toBe('Kierros 1 (2 s): luki haku ”työhanskat”\nKierros 2 (1 s): ehdotti muutosta\nKierros 3 (3 s): vastasi\nKierros 4 (1 s): pysäytetty');
    expect(TOOLS_TEXT.readLine(['luku 7', 'haku ”Pekka”'])).toBe('Luki: luku 7 · haku ”Pekka”');
    expect(TOOLS_TEXT.suggestedLine(1)).toBe('Ehdotti muutosta tekstiin: hyväksy tai hylkää se tekstissä.');
    expect(TOOLS_TEXT.suggestedLine(3)).toBe('Ehdotti 3 muutosta tekstiin: hyväksy tai hylkää ne tekstissä.');
    expect(READ_LABELS.chapter(7)).toBe('luku 7');
  });
});
