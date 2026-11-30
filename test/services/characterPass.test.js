/**
 * @jest-environment node
 */
// Suunnittele hahmot and Uusi hahmo on the request layer (src/services/ai/characterPass.js, long-manuscript stage P11).
// The prompts are the old paths' (final pass E: T-062 the answer room, T-096 the answer language of menu spec D.7);
// the request is one of aiClient with role analysis, its own usage row and thinking off; the answer is judged here.
const fs = require('fs');
const path = require('path');
const {
  CHARACTER, CHARACTER_TEXT, FIXED_VALUES,
  answerLanguageRule, castPlanPrompt, questionsPrompt, profilePrompt,
  characterRequest, readJsonAnswer, judgeCharacterAnswer, runCharacterRequest, stopCharacterRequest, characterNotice,
  builderResult, profileFromAnswer
} = require('../../src/services/ai/characterPass');
const { createAIClient } = require('../../src/services/ai/aiClient');

const APP = fs.readFileSync(path.join(__dirname, '..', '..', 'app.js'), 'utf8');
const appBody = (name) => {
  const from = APP.indexOf(`const ${name} = `);
  expect(from).toBeGreaterThan(-1);
  const next = APP.indexOf('\n  const ', from + 10);
  return APP.slice(from, next === -1 ? undefined : next);
};

const WIRE = 'Kehotteessa on tekstiä luvusta ”Varissaari”, joka on merkitty Ei tekoälylle (”– Kaksikymmentäkolme, hän sanoi.…”). Mitään ei lähetetty.';

const PROFILE = {
  name: 'Tove Lind',
  description: 'Kuvittaja, joka on palannut saarelle.',
  age: 43,
  occupation: 'kuvittaja',
  background: 'Kasvoi saaristossa.',
  appearance: 'Pitkä ja hoikka.',
  psychological: { bigFive: { openness: 0.8, agreeableness: 0.9 }, dsmCategory: 'none', beliefSystem: { core_beliefs: ['Työ pelastaa'], values: ['vapaus'], worldview: 'realistic' } },
  transactional: { egoStates: { parent: 0.2, adult: 0.5, child: 0.3 }, dominantState: 'adult', communicationStyle: 'assertive', attachmentStyle: 'avoidant' },
  archetypal: { primaryArchetype: 'creator', secondaryArchetypes: ['explorer'], mythicJourney: { stage: 'return_with_elixir', completion: 0.8 }, symbols: ['meri'] },
  psychology: { mbti: 'INFP', enneagram: '4w5', traits: ['itsepäinen'] },
  shadow: { hidden: 'Yksinäisyys', fear: 'Unohdetuksi tuleminen', desire: 'Hyväksyntä' },
  voice: { style: 'Lyhyitä lauseita.', examples: ['No niin.', 'Katsotaan.', 'Meri ei odota.'] },
  characterArc: { beginning: 'Eristäytynyt', catalyst: 'Veljen kirje', end: 'Avautuu', transformationType: 'positive' }
};

// ---------------------------------------------------------------------------
// The answer language (T-096, menu spec D.7)
// ---------------------------------------------------------------------------

describe('answerLanguageRule: free text in the project language (T-096, menu spec D.7)', () => {
  test('a JSON answer: free text in the language, the keys and the named fixed values as the format gives them', () => {
    expect(answerLanguageRule('fi', ['type', 'severity', 'readiness', 'speed'])).toBe(
      'Write every free-text value in Finnish, names as they are. Keep the JSON keys and the values of "type", "severity", "readiness" and "speed" exactly as given above, in English.'
    );
    expect(answerLanguageRule('fi', ['category'])).toBe(
      'Write every free-text value in Finnish, names as they are. Keep the JSON keys and the values of "category" exactly as given above, in English.'
    );
    expect(answerLanguageRule('fi', [])).toBe(
      'Write every free-text value in Finnish, names as they are. Keep the JSON keys exactly as given above, in English.'
    );
    expect(answerLanguageRule('fi', ['', null, 'stage'])).toMatch(/Keep the JSON keys and the values of "stage" exactly/);
  });

  test('a plain answer names only the language', () => {
    expect(answerLanguageRule('fi')).toBe('Write the answer in Finnish.');
    expect(answerLanguageRule('en')).toBe('Write the answer in English.');
  });

  test('the project language decides; an unset language is Finnish, an unknown code is named by its code', () => {
    expect(answerLanguageRule('en', [])).toMatch(/^Write every free-text value in English, /);
    [undefined, null, '', '  '].forEach(language => {
      expect(answerLanguageRule(language)).toBe('Write the answer in Finnish.');
    });
    expect(answerLanguageRule(' sv ')).toBe('Write the answer in the language whose code is "sv".');
  });
});

// ---------------------------------------------------------------------------
// The three prompts
// ---------------------------------------------------------------------------

describe('the prompts are the old paths\', ending with the answer language after the format', () => {
  test('Suunnittele hahmot: the typed types numbered, the format, then the sentence for JSON without fixed values', () => {
    const prompt = castPlanPrompt(['Päähenkilö, nuori äiti', 'Hänen isänsä, entinen merimies'], 'fi');
    expect(prompt).toMatch(/^You are a character psychologist analyzing a book's cast\.\n/);
    expect(prompt).toContain('The author wants these character types:\n1. Päähenkilö, nuori äiti\n2. Hänen isänsä, entinen merimies\n');
    expect(prompt).toContain('"type": "the character type exactly as written above"');
    expect(prompt.endsWith('  "warnings": ["warning messages"]\n}\n\n' + answerLanguageRule('fi', []))).toBe(true);
    expect(castPlanPrompt(['A'], 'en').endsWith(answerLanguageRule('en', []))).toBe(true);
    // Nothing breaks without types
    expect(castPlanPrompt(null, 'fi')).toContain('The author wants these character types:\n\n');
  });

  test('Uusi hahmo, questions: the type, the archetype of the plan, the models; the categories are fixed values', () => {
    const prompt = questionsPrompt({
      characterType: 'Päähenkilö',
      realPeople: 'Tove Jansson + Märta Tikkanen',
      archetype: { archetypeFamily: 'Luoja', functionInStory: 'Palaa saarelle', examples: ['Tove Jansson', 'Selma Lagerlöf'], flaws: 'Itsepäisyys' },
      language: 'fi'
    });
    expect(prompt).toContain('CHARACTER TYPE: Päähenkilö\nARCHETYPE: Luoja\nREAL PEOPLE INSPIRATION: Tove Jansson + Märta Tikkanen\n');
    expect(prompt).toContain('- Examples: Tove Jansson, Selma Lagerlöf\n');
    expect(prompt).toContain('"category": "motivation|shadow|relationships|voice|arc",');
    expect(prompt.endsWith('}\n\n' + answerLanguageRule('fi', ['category']))).toBe(true);
  });

  test('a type the cast analysis gave no suggestion for has an empty archetype, also examples that are not a list', () => {
    const prompt = questionsPrompt({ characterType: 'Sivuhenkilö', realPeople: 'Väinö Linna', archetype: { examples: 'Linna' }, language: 'fi' });
    expect(prompt).toContain('ARCHETYPE: \n');
    expect(prompt).toContain('- Examples: \n');
    expect(questionsPrompt({ characterType: 'Sivuhenkilö', realPeople: 'Väinö Linna' })).toContain('- Function: \n');
  });

  test('Uusi hahmo, profile: CharacterGenerator\'s prompt, the answers as notes, the sentence naming every fixed value', () => {
    const prompt = profilePrompt({
      genre: 'fiction', theme: 'Saari', characterType: 'Päähenkilö', realPeople: 'Tove Jansson',
      answers: { 1: 'Hän etsii veljeään.', 2: 'Hän pelkää unohdetuksi tulemista.' },
      archetype: { archetypeFamily: 'Luoja' }, language: 'fi'
    });
    expect(prompt).toMatch(/^Generate a supporting character for a fiction story with theme: "Saari"\.\n/);
    expect(prompt).toContain('ARCHETYPE: Luoja\nREAL PEOPLE INSPIRATION: Tove Jansson\n');
    expect(prompt).toContain("AUTHOR'S NOTES:\nQ: Hän etsii veljeään.\nQ: Hän pelkää unohdetuksi tulemista.");
    expect(prompt.endsWith('"transformationType": "positive"\n  }\n}\n\n' + answerLanguageRule('fi', FIXED_VALUES))).toBe(true);
    expect(prompt.split(answerLanguageRule('fi', FIXED_VALUES)).length).toBe(2);
  });

  test('every fixed value the sentence names is a field of the profile\'s format; no free-text field is one', () => {
    const prompt = profilePrompt({ characterType: 'Päähenkilö' });
    expect(FIXED_VALUES.length).toBeGreaterThan(0);
    // The format shows trauma as null; its fields are named in the layer list (type, severity …)
    FIXED_VALUES.filter(field => field !== 'type').forEach(field => expect(prompt).toContain(`"${field}":`));
    expect(prompt).toMatch(/Trauma \(if any\): type \(childhood\/loss\/violence\/betrayal\/other\)/);
    ['name', 'description', 'occupation', 'background', 'appearance', 'core_beliefs', 'values', 'symbols',
      'suppressedTraits', 'traits', 'hidden', 'fear', 'desire', 'style', 'examples', 'beginning', 'catalyst', 'end']
      .forEach(field => expect(FIXED_VALUES).not.toContain(field));
  });

  test('the question categories the prompt lists are the ones the builder shows in Finnish (app.js questionCategory)', () => {
    const map = APP.match(/const questionCategory = \{([^}]*)\}/);
    expect(map).not.toBeNull();
    const mapped = Array.from(map[1].matchAll(/(\w+):/g), m => m[1]);
    expect(Array.from(CHARACTER.QUESTION_CATEGORIES)).toEqual(mapped);
  });
});

// ---------------------------------------------------------------------------
// The request
// ---------------------------------------------------------------------------

describe('characterRequest: one request of the request layer', () => {
  test('role analysis, thinking off, the old answer room of 8 000, the usage row in the menu\'s words', () => {
    const cast = characterRequest('cast', 'PROMPT', 'Päähenkilö, Äiti');
    expect(cast).toEqual({
      role: 'analysis',
      system: '',
      messages: [{ role: 'user', content: 'PROMPT' }],
      maxTokens: 8000,
      temperature: 0.7,
      thinking: 'off',
      meta: { action: 'cast-plan', actionLabel: 'Suunnittele hahmot', instruction: 'Päähenkilö, Äiti' }
    });
    expect(characterRequest('questions', 'P').meta).toEqual({ action: 'character-questions', actionLabel: 'Uusi hahmo: kysymykset', instruction: '' });
    expect(characterRequest('profile', 'P', 'Päähenkilö: Tove Jansson').meta).toEqual({ action: 'character-profile', actionLabel: 'Uusi hahmo: profiili', instruction: 'Päähenkilö: Tove Jansson' });
    expect(CHARACTER.ANSWER_TOKENS).toBe(8000);
    expect(() => characterRequest('voice', 'P')).toThrow();
  });

  test('through the real client: the role\'s model, the answer room plus the headroom, thinking off, one usage row', async () => {
    const requests = [];
    const rows = [];
    const bridge = {
      aiGetProvider: async () => ({ success: true, provider: 'cherry', model: 'c91f:oletus', roles: { analysis: 'c91f:analyysi' }, defaults: { headroom: { cherry: 2000 } } }),
      aiRequest: async (request) => {
        requests.push(request);
        return { ok: true, text: JSON.stringify({ suggestions: [], warnings: ['Liian synkkä'] }), stopReason: 'end_turn', usage: { inputTokens: 600, outputTokens: 80 }, model: 'c91f:analyysi', provider: 'cherry' };
      }
    };
    const client = createAIClient({ bridge, settings: null });
    client.setUsageSink((row) => rows.push(row));
    const outcome = await runCharacterRequest(client, 'cast', castPlanPrompt(['Päähenkilö'], 'fi'), 'Päähenkilö');
    expect(outcome).toMatchObject({ ok: true, data: { warnings: ['Liian synkkä'] } });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ model: 'c91f:analyysi', maxTokens: 10000, thinking: 'off', temperature: 0.7, system: '' });
    expect(requests[0].messages[0].content).toContain('1. Päähenkilö');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: 'cast-plan', actionLabel: 'Suunnittele hahmot', instruction: 'Päähenkilö', role: 'analysis', outcome: 'ok', model: 'c91f:analyysi' });
  });

  test('a client that throws when asked still gives an outcome, never a rejection', async () => {
    const broken = { request: () => { throw new Error('rikki'); } };
    await expect(runCharacterRequest(broken, 'questions', 'P', '')).resolves.toEqual({ ok: false, reason: 'rikki' });
    const rejecting = { request: () => ({ result: Promise.reject(new Error('yhteys katkesi.')) }) };
    await expect(runCharacterRequest(rejecting, 'questions', 'P', '')).resolves.toEqual({ ok: false, reason: 'yhteys katkesi' });
  });
});

// P11 app review A-01: Peruuta of the dialog did not stop its request (the gateway wrote the whole answer, the usage
// row said valmis). The holder keeps the running request's handle, and stopCharacterRequest cancels it.
describe('Peruuta stops the request: the holder and stopCharacterRequest', () => {
  test('the holder has the handle while the request runs and is emptied when its answer is in', async () => {
    let answer;
    const handle = { id: 'r1', cancel: jest.fn(), result: new Promise((resolve) => { answer = resolve; }) };
    const holder = { current: null };
    const pending = runCharacterRequest({ request: () => handle }, 'questions', 'P', '', holder);
    expect(holder.current).toBe(handle);
    answer({ ok: true, text: '{"questions": []}', stopReason: 'end_turn' });
    await expect(pending).resolves.toMatchObject({ ok: true });
    expect(holder.current).toBeNull();
    // Nothing left to stop
    expect(stopCharacterRequest(holder)).toBe(false);
    expect(handle.cancel).not.toHaveBeenCalled();
  });

  test('a stop cancels the running request through its handle; its answer comes back as stopped', async () => {
    let answer;
    const handle = { id: 'r2', result: new Promise((resolve) => { answer = resolve; }) };
    handle.cancel = jest.fn(() => answer({ ok: true, cancelled: true, stopReason: 'cancelled', text: '' }));
    const holder = { current: null };
    const pending = runCharacterRequest({ request: () => handle }, 'cast', 'P', '', holder);
    expect(stopCharacterRequest(holder)).toBe(true);
    expect(handle.cancel).toHaveBeenCalledTimes(1);
    expect(holder.current).toBeNull();
    await expect(pending).resolves.toEqual({ ok: false, asIs: { kind: 'info', text: 'Pyyntö pysäytettiin.' } });
  });

  test('a holder of a later request is not emptied by an earlier answer; no holder, or a bad one, is no matter', async () => {
    let first;
    const one = { cancel: jest.fn(), result: new Promise((resolve) => { first = resolve; }) };
    const two = { cancel: jest.fn(), result: new Promise(() => {}) };
    const handles = [one, two];
    const ai = { request: () => handles.shift() };
    const holder = { current: null };
    const earlier = runCharacterRequest(ai, 'questions', 'P', '', holder);
    runCharacterRequest(ai, 'profile', 'P', '', holder);
    expect(holder.current).toBe(two);
    first({ ok: true, text: '{"questions": []}' });
    await earlier;
    expect(holder.current).toBe(two);
    await expect(runCharacterRequest({ request: () => ({ result: Promise.resolve({ ok: true, text: '{}' }) }) }, 'cast', 'P', '')).resolves.toMatchObject({ ok: true });
    expect(stopCharacterRequest(null)).toBe(false);
    expect(stopCharacterRequest({ current: { id: 'x' } })).toBe(false);
  });

  test('through the real client: the stop reaches main as ai:cancel and the usage row says pysäytetty', async () => {
    const cancels = [];
    const rows = [];
    let reply;
    const bridge = {
      aiGetProvider: async () => ({ success: true, provider: 'cherry', model: 'c91f:oletus', roles: {}, defaults: { headroom: { cherry: 2000 } } }),
      aiRequest: (request) => new Promise((resolve) => { reply = () => resolve({ ok: true, text: '', stopReason: 'cancelled', usage: null, model: request.model, provider: 'cherry' }); }),
      aiCancel: async (id) => { cancels.push(id); if (reply) reply(); return { ok: true, found: true }; }
    };
    const client = createAIClient({ bridge, settings: null });
    client.setUsageSink((row) => rows.push(row));
    const holder = { current: null };
    const pending = runCharacterRequest(client, 'cast', castPlanPrompt(['Päähenkilö'], 'fi'), 'Päähenkilö', holder);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(stopCharacterRequest(holder)).toBe(true);
    await expect(pending).resolves.toEqual({ ok: false, asIs: { kind: 'info', text: 'Pyyntö pysäytettiin.' } });
    expect(cancels).toHaveLength(1);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: 'cast-plan', outcome: 'cancelled' });
  });
});

// ---------------------------------------------------------------------------
// The answer
// ---------------------------------------------------------------------------

describe('readJsonAnswer and judgeCharacterAnswer', () => {
  test('the JSON object as it is, in a code fence, or the first {…} in the text', () => {
    expect(readJsonAnswer('{"questions": [{"id": 1, "question": "Mitä hän pelkää?"}]}')).toEqual({ questions: [{ id: 1, question: 'Mitä hän pelkää?' }] });
    expect(readJsonAnswer('```json\n' + JSON.stringify(PROFILE) + '\n```')).toEqual(PROFILE);
    expect(readJsonAnswer('Tässä ehdotukset:\n{"warnings": ["Ääni puuttuu"]}\nToivottavasti nämä auttavat.')).toEqual({ warnings: ['Ääni puuttuu'] });
  });

  test('no object is null: empty, prose, a list, a number, broken JSON', () => {
    ['', '   ', 'Hahmot ovat hyviä.', '[1, 2]', '42', '{"name": "Tove", ', null, undefined].forEach(text => {
      expect([text, readJsonAnswer(text)]).toEqual([text, null]);
    });
  });

  test('an answer that can be read is its data; refusals, cuts and unreadable answers give their reasons', () => {
    expect(judgeCharacterAnswer({ ok: true, text: '{"questions": []}', stopReason: 'end_turn', logMeta: { requestLogId: 'r1' } }))
      .toEqual({ ok: true, data: { questions: [] }, logMeta: { requestLogId: 'r1' } });
    expect(judgeCharacterAnswer({ ok: true, text: '', stopReason: 'refusal' })).toEqual({ ok: false, reason: CHARACTER_TEXT.refused });
    expect(judgeCharacterAnswer({ ok: true, text: '{"suggestions": [{"type": "Pää', stopReason: 'max_tokens' })).toEqual({ ok: false, reason: CHARACTER_TEXT.cut });
    expect(judgeCharacterAnswer({ ok: true, text: 'Valitettavasti en osaa.', stopReason: 'end_turn' })).toEqual({ ok: false, reason: CHARACTER_TEXT.unreadable });
    // A whole object that ended at its limit is still read
    expect(judgeCharacterAnswer({ ok: true, text: '{"warnings": []}', stopReason: 'max_tokens' })).toMatchObject({ ok: true });
  });

  test('a stop, Tekoäly pois and the wire guard are shown as they are; any other failure is a reason', () => {
    expect(judgeCharacterAnswer({ ok: true, cancelled: true, stopReason: 'cancelled', text: '' })).toEqual({ ok: false, asIs: { kind: 'info', text: 'Pyyntö pysäytettiin.' } });
    expect(judgeCharacterAnswer({ ok: false, error: { code: 'ai_off', message: 'Tekoäly pois -asetus on päällä.' } })).toEqual({ ok: false, asIs: { kind: 'warning', text: 'Tekoäly pois -asetus on päällä.' } });
    expect(judgeCharacterAnswer({ ok: false, error: { code: 'protected', message: WIRE } })).toEqual({ ok: false, asIs: { kind: 'error', text: WIRE } });
    expect(judgeCharacterAnswer({ ok: false, error: { code: 'unreachable', message: 'Tekoälypyyntö epäonnistui: Cherry Studioon ei saada yhteyttä.' } }))
      .toEqual({ ok: false, reason: 'Cherry Studioon ei saada yhteyttä' });
    expect(judgeCharacterAnswer(null)).toEqual({ ok: false, reason: 'tuntematon virhe' });
  });

  test('characterNotice: one notice in the dialog\'s words (menu spec C.10 rows 37 and 40)', () => {
    expect(characterNotice('cast', { ok: false, reason: 'Cherry Studioon ei saada yhteyttä' }))
      .toEqual({ kind: 'error', text: 'Hahmotyyppien analyysi epäonnistui: Cherry Studioon ei saada yhteyttä.' });
    expect(characterNotice('questions', { ok: false, reason: CHARACTER_TEXT.unreadable }))
      .toEqual({ kind: 'error', text: 'Kysymysten laatiminen epäonnistui: tekoälyn vastausta ei voitu lukea.' });
    expect(characterNotice('profile', { ok: false, reason: CHARACTER_TEXT.unreadable }))
      .toEqual({ kind: 'error', text: 'Hahmon profiilin luonti epäonnistui: tekoälyn vastausta ei voitu lukea. Yritä uudelleen.' });
    expect(characterNotice('profile', { ok: false, reason: CHARACTER_TEXT.cut }))
      .toEqual({ kind: 'error', text: 'Hahmon profiilin luonti epäonnistui: vastaus katkesi kesken, koska vastausraja täyttyi.' });
    // An empty reason reads as unreadable; a sentence shown as it is stays as it is
    expect(characterNotice('cast', { reason: '' }).text).toBe('Hahmotyyppien analyysi epäonnistui: tekoälyn vastausta ei voitu lukea.');
    expect(characterNotice('questions', { ok: false, asIs: { kind: 'error', text: WIRE } })).toEqual({ kind: 'error', text: WIRE });
  });
});

// P11 conformance review C-02: the builder's notice was given before its caller knew whether the run was still its own,
// so a request stopped by another project's opening said 'Pyyntö pysäytettiin.' in the new project. builderResult is
// asked after the run check (the wiring test below).
describe('builderResult: what Uusi hahmo takes from an outcome, asked once the run is known to be its own', () => {
  const context = { characterType: 'Päähenkilö', realPeople: 'Tove Jansson', archetype: {}, now: Date.UTC(2026, 10, 29, 12), random: () => 0.5 };

  test('the questions, or the character, of an answer that can be used', () => {
    const questions = { questions: [{ id: 1, category: 'shadow', question: 'Mitä hän salaa?' }] };
    expect(builderResult('questions', { ok: true, data: questions })).toEqual({ ok: true, value: questions });
    const got = builderResult('profile', { ok: true, data: PROFILE }, context);
    expect(got.ok).toBe(true);
    expect(got.value).toMatchObject({ name: 'Tove Lind', characterType: 'Päähenkilö', realPeopleInspiration: 'Tove Jansson' });
  });

  test('else the one notice in the dialog\'s words: no questions, no name, a failure, a stop as it is', () => {
    expect(builderResult('questions', { ok: true, data: { warnings: [] } }))
      .toEqual({ ok: false, notice: { kind: 'error', text: 'Kysymysten laatiminen epäonnistui: tekoälyn vastausta ei voitu lukea.' } });
    expect(builderResult('profile', { ok: true, data: { ...PROFILE, name: 'Unnamed Character' } }, context))
      .toEqual({ ok: false, notice: { kind: 'error', text: 'Hahmon profiilin luonti epäonnistui: tekoälyn vastausta ei voitu lukea. Yritä uudelleen.' } });
    expect(builderResult('profile', { ok: false, reason: CHARACTER_TEXT.cut }, context))
      .toEqual({ ok: false, notice: { kind: 'error', text: 'Hahmon profiilin luonti epäonnistui: vastaus katkesi kesken, koska vastausraja täyttyi.' } });
    expect(builderResult('questions', judgeCharacterAnswer({ ok: true, cancelled: true, stopReason: 'cancelled', text: '' })))
      .toEqual({ ok: false, notice: { kind: 'info', text: 'Pyyntö pysäytettiin.' } });
    expect(builderResult('questions', null).ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// The profile (CharacterGenerator until P11)
// ---------------------------------------------------------------------------

describe('profileFromAnswer: the character the builder shows and saves', () => {
  const context = { characterType: 'Päähenkilö', realPeople: 'Tove Jansson', archetype: { archetypeFamily: 'Luoja' }, now: Date.UTC(2026, 10, 29, 12), random: () => 0.123456789 };

  test('the shape of the old generator, with what the builder adds', () => {
    const character = profileFromAnswer(PROFILE, context);
    expect(character).toMatchObject({
      name: 'Tove Lind',
      description: 'Kuvittaja, joka on palannut saarelle.',
      age: 43,
      occupation: 'kuvittaja',
      psychological: PROFILE.psychological,
      transactional: PROFILE.transactional,
      archetypal: PROFILE.archetypal,
      characterArc: PROFILE.characterArc,
      appearance: 'Pitkä ja hoikka.',
      psychology: PROFILE.psychology,
      shadow: PROFILE.shadow,
      voice: PROFILE.voice,
      characterType: 'Päähenkilö',
      realPeopleInspiration: 'Tove Jansson',
      archetype: { archetypeFamily: 'Luoja' },
      createdAt: '2026-11-29T12:00:00.000Z',
      created: '2026-11-29T12:00:00.000Z'
    });
    expect(character.id).toMatch(/^char_\d+_[a-z0-9]{1,9}$/);
    // The ensemble: a creator is a supporting character; agreeable and adult makes a mediator
    expect(character.ensemble).toEqual({
      storyFit: { themeCompatibility: 0.75, genreAlignment: 0.75, narrativeRole: 'supporting' },
      groupDynamics: { tuckmanStage: 'forming', roleInGroup: 'mediator', conflicts: [], synergies: [] },
      relationshipMatrix: {},
      ensembleResonance: 0.7
    });
  });

  test('the role in the story follows the archetype or the role asked for', () => {
    expect(profileFromAnswer({ ...PROFILE, archetypal: { primaryArchetype: 'hero' } }, context).ensemble.storyFit.narrativeRole).toBe('protagonist');
    expect(profileFromAnswer({ ...PROFILE, archetypal: { primaryArchetype: 'shadow' } }, context).ensemble.storyFit.narrativeRole).toBe('antagonist');
    expect(profileFromAnswer(PROFILE, { ...context, role: 'protagonist' }).ensemble.storyFit.narrativeRole).toBe('protagonist');
  });

  test('a missing layer gets its defaults; a missing archetype of the plan is an empty one', () => {
    const { psychological, transactional, archetypal, ...bare } = PROFILE;
    const character = profileFromAnswer(bare, { ...context, archetype: undefined });
    expect(character.psychological.bigFive.openness).toBe(0.5);
    expect(character.transactional.dominantState).toBe('adult');
    expect(character.archetypal.primaryArchetype).toBe('explorer');
    expect(character.archetype).toEqual({});
    expect(character.ensemble.groupDynamics.roleInGroup).toBe('follower');
  });

  test('an answer without a name is not a profile: nothing, a blank name, the old placeholder, not an object', () => {
    expect(profileFromAnswer({ ...PROFILE, name: '' }, context)).toBeNull();
    expect(profileFromAnswer({ ...PROFILE, name: '   ' }, context)).toBeNull();
    expect(profileFromAnswer({ ...PROFILE, name: 'Unnamed Character' }, context)).toBeNull();
    expect(profileFromAnswer(null, context)).toBeNull();
    expect(profileFromAnswer(['Tove'], context)).toBeNull();
    // A name the author gave wins over the model's
    expect(profileFromAnswer(PROFILE, { ...context, name: 'Åsa Öhman' }).name).toBe('Åsa Öhman');
  });
});

// ---------------------------------------------------------------------------
// The wiring in app.js (one component Jest cannot render)
// ---------------------------------------------------------------------------

describe('app.js sends the three through characterPass and the request layer (stage P11)', () => {
  test('the cast plan, the questions and the profile each make one request with their own kind', () => {
    expect(appBody('analyzeCast')).toMatch(/runCharacterRequest\(\s*getAIClient\(\),\s*'cast',\s*castPlanPrompt\(characterTypes, \(projectRef\.current \|\| project\)\.language\),\s*\/\/[^\n]*\n\s*characterTypes\.join\(' · '\),\s*\/\/[^\n]*\n\s*castRequestRef\s*\)/);
    expect(appBody('generateCharacterQuestions')).toContain("return runCharacterRequest(getAIClient(), 'questions', prompt, `${characterType}: ${realPeople}`, builderRequestRef);");
    expect(appBody('generateCharacterProfile')).toContain("return runCharacterRequest(getAIClient(), 'profile', prompt, `${characterType}: ${realPeople}`, builderRequestRef);");
    // The client goes with the outcome, so that JSON without a character is said on the usage row (the P11 follow-up 1)
    expect(appBody('handleCharacterAnswersSubmit')).toMatch(/builderResult\('profile', outcome, \{\s*characterType: selectedCharacterType\.type,\s*realPeople: characterRealPeople,\s*archetype: selectedCharacterType\.archetype \|\| \{\}\s*\}, getAIClient\(\)\)/);
    expect(APP).toContain("builderResult('questions', outcome, {}, getAIClient())");
    for (const name of ['analyzeCast', 'generateCharacterQuestions', 'generateCharacterProfile']) {
      expect(appBody(name)).not.toMatch(/electronAPI|JSON\.parse|window\.Character/);
    }
  });

  // P11 app review A-01: Peruuta (and Esc, the close button, Hylkää hahmo) stops the dialog's request
  test('the cast plan and the builder keep their running request in a holder, and closing the dialog stops it', () => {
    expect(appBody('analyzeCast')).toMatch(/characterTypes\.join\(' · '\),\s*\/\/[^\n]*\n\s*castRequestRef\s*\)/);
    expect(APP).toMatch(/const closeCastPlan = \(\) => \{\s*stopCharacterRequest\(castRequestRef\);\s*castPlanRunRef\.current \+= 1;\s*setShowCastPlanDialog\(false\);/);
    expect(appBody('resetCharacterBuilder')).toMatch(/=> \{\s*stopCharacterRequest\(builderRequestRef\);\s*builderRunRef\.current \+= 1;/);
    // Peruuta of the builder asks first, then resets (and so stops); the dialog's close button does the same
    expect(appBody('cancelCharacterBuilder')).toMatch(/if \(!discard\) return;\s*\}\s*setShowCharacterBuilder\(false\);\s*resetCharacterBuilder\(\);/);
    expect(APP).toContain("e('button', { className: 'faust-btn faust-btn--lg', onClick: closeCastPlan }, 'Peruuta'),");
    expect(APP).toContain("e('button', { className: 'faust-btn faust-btn--lg', onClick: () => cancelCharacterBuilder() }, 'Peruuta'),");
  });

  test('a failure is one notice in the dialog\'s words, and the step goes back with what was typed', () => {
    expect(APP).toMatch(/const notice = characterNotice\('cast', outcome\);\s*notify\(notice\.kind, notice\.text\);\s*setCastPlanStep\(1\);/);
    // The builder's notice comes after its run guard (P11 review C-02): a late answer, a stopped one too, says nothing
    // (M C.10 row 12a)
    for (const [name, kind, back] of [['handleCharacterPeopleSubmit', 'questions', 2], ['handleCharacterAnswersSubmit', 'profile', 4]]) {
      const body = appBody(name);
      const guard = body.indexOf('if (run !== builderRunRef.current || !builderOpenRef.current) return;');
      const judged = body.indexOf(`const got = builderResult('${kind}', outcome`);
      const told = body.indexOf('notify(got.notice.kind, got.notice.text);');
      expect([name, guard > -1, judged > guard, told > judged]).toEqual([name, true, true, true]);
      expect(body).toMatch(new RegExp(`notify\\(got\\.notice\\.kind, got\\.notice\\.text\\);\\s*setCharacterBuilderStep\\(${back}\\);`));
    }
    // The two requests say nothing themselves
    for (const name of ['generateCharacterQuestions', 'generateCharacterProfile']) {
      expect([name, /notify\(|characterNotice\(/.test(appBody(name))]).toEqual([name, false]);
    }
  });
});

// The P11 follow-up 1: an answer that came but could not be used says so on its usage row (aiClient.markUnusable)
describe('an answer the dialogs could not read is marked on its usage row', () => {
  const fakeAi = (text, extra = {}) => {
    const marks = [];
    return {
      marks,
      request: () => ({ result: Promise.resolve({ ok: true, text, stopReason: 'end_turn', logId: 'log-1', logMeta: { requestLogId: 'log-1', runId: null }, ...extra }), cancel: () => {} }),
      markUnusable: (result, reason) => { marks.push([result.logId || result.requestLogId, reason]); return true; }
    };
  };

  test('runCharacterRequest marks text that is not JSON, never a whole answer or a cut one', async () => {
    const unreadable = fakeAi('Tässä hahmot, joita ehdotan: Anna ja Pekka.');
    expect(await runCharacterRequest(unreadable, 'questions', 'kehote', 'Mentori: Väinämöinen')).toEqual({ ok: false, reason: CHARACTER_TEXT.unreadable });
    expect(unreadable.marks).toEqual([['log-1', 'unreadable']]);
    const whole = fakeAi(JSON.stringify({ questions: [{ id: 1, question: 'Mitä hän pelkää?' }] }));
    expect((await runCharacterRequest(whole, 'questions', 'kehote', '')).ok).toBe(true);
    expect(whole.marks).toEqual([]);
    // A JSON cut at its limit: the request layer says vastaus katkesi itself, the dialog adds nothing
    const cut = fakeAi('{"questions": [{"id": 1, "question": "Mi', { stopReason: 'max_tokens' });
    expect(await runCharacterRequest(cut, 'questions', 'kehote', '')).toEqual({ ok: false, reason: CHARACTER_TEXT.cut });
    expect(cut.marks).toEqual([]);
  });

  test('builderResult marks JSON without questions or without a character, with the logMeta of the outcome', () => {
    const marks = [];
    const ai = { markUnusable: (meta, reason) => { marks.push([meta.requestLogId, reason]); return true; } };
    const outcome = { ok: true, data: { kysymykset: [] }, logMeta: { requestLogId: 'log-7' } };
    expect(builderResult('questions', outcome, {}, ai).ok).toBe(false);
    expect(builderResult('profile', { ok: true, data: { age: 40 }, logMeta: { requestLogId: 'log-8' } }, {}, ai).ok).toBe(false);
    expect(marks).toEqual([['log-7', 'unreadable'], ['log-8', 'unreadable']]);
    // Usable answers and failed requests are not marked; without a client nothing happens
    expect(builderResult('questions', { ok: true, data: { questions: [] }, logMeta: { requestLogId: 'log-9' } }, {}, ai).ok).toBe(true);
    expect(builderResult('questions', { ok: false, reason: 'yhteys katkesi' }, {}, ai).ok).toBe(false);
    expect(marks).toHaveLength(2);
    expect(builderResult('questions', outcome).ok).toBe(false);
  });
});
