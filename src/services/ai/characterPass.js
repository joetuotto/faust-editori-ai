/**
 * Suunnittele hahmot and Uusi hahmo on the request layer (long-manuscript stage P11)
 *
 * The three requests of the character tools: the cast plan's suggestions (Suunnittele hahmot), the builder's
 * clarifying questions and the builder's profile (Uusi hahmo). Until P11 the first two went through the AI writing
 * modes and the profile through window.CharacterGenerator and the provider router, all three to the old handler of
 * main. Now each is one request of aiClient with the role `analysis`, its own usage row (the action
 * in the menu's words), `thinking: 'off'`, and main's Ei tekoälylle wire guard like every request of the layer. None
 * of them sends a chapter: what goes is what the author typed in the dialog.
 *
 * The prompts are the old ones, word for word (English, with the answer-language sentence of menu spec D.7 after
 * the format), and the answers are still JSON: the stage moves the features, it does not rebuild them (the lead's
 * notes of P11; see the stage report). The profile's shape is CharacterGenerator's, so the Hahmot window and the
 * split view read a new profile as they read an old one.
 *
 * Two departures from the contract's rules, open for the lead (P11 conformance review C-01): the answers are JSON,
 * not labelled lines (rule 8), and the prompt is not built by contextBuilder (rule 7): it is the one user message of
 * this module with an empty system text, so Mitä malli näkee does not list these requests. No chapter, summary,
 * Tarinakansio entry or ledger entry goes in them, only what the author typed in the two dialogs, the accepted
 * suggestion of the cast plan for the type, and the project's genre, title and language; the usage log has the
 * request's row, and main's wire guard reads it like every request.
 *
 * Peruuta of either dialog stops the request it started (P11 app review A-01): runCharacterRequest keeps the running
 * request's handle in the caller's holder, and stopCharacterRequest cancels it, as Pysäytä tekoäly would.
 *
 * Pure functions; the client arrives as an argument (test/services/characterPass.test.js).
 */

const { reasonText } = require('./aiClient.js');
const { failureReason, asIsNotice, withoutLeadIns } = require('./failureNotice.js');

const CHARACTER = Object.freeze({
  ROLE: 'analysis',
  // The suggestions are ideas: the warmth the old path had (the writing mode Kirjoitus, the router's default)
  TEMPERATURE: 0.7,
  // The visible answer of each request (the client adds the model's reasoning headroom). A JSON object in the
  // project's language: the old paths' 8 000, measured for the cast plan and the profile (T-062, E-19)
  ANSWER_TOKENS: 8000,
  KINDS: Object.freeze({
    cast: Object.freeze({ action: 'cast-plan', actionLabel: 'Suunnittele hahmot', failed: 'Hahmotyyppien analyysi' }),
    questions: Object.freeze({ action: 'character-questions', actionLabel: 'Uusi hahmo: kysymykset', failed: 'Kysymysten laatiminen' }),
    profile: Object.freeze({ action: 'character-profile', actionLabel: 'Uusi hahmo: profiili', failed: 'Hahmon profiilin luonti' })
  }),
  // The categories the questions prompt lists; the builder shows them through its Finnish labels
  QUESTION_CATEGORIES: Object.freeze(['motivation', 'shadow', 'relationships', 'voice', 'arc']),
  // The name of the placeholder the old generator made of an answer it could not read
  UNNAMED: 'Unnamed Character'
});

const CHARACTER_TEXT = Object.freeze({
  unreadable: 'tekoälyn vastausta ei voitu lukea',
  cut: 'vastaus katkesi kesken, koska vastausraja täyttyi',
  refused: 'malli kieltäytyi tehtävästä',
  retry: 'Yritä uudelleen.'
});

// The fields of the profile whose values are fixed choices: the app shows them through its Finnish labels (or as
// codes), so the model keeps them in English while it writes the free text in the project's language (menu spec D.7)
const FIXED_VALUES = Object.freeze([
  'dsmCategory', 'copingMechanism', 'type', 'worldview', 'dominantState', 'game', 'communicationStyle',
  'attachmentStyle', 'primaryArchetype', 'secondaryArchetypes', 'stage', 'transformationType', 'mbti', 'enneagram'
]);

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const textOf = (value) => (typeof value === 'string' ? value : '');
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const kindOf = (kind) => (own(CHARACTER.KINDS, kind) ? CHARACTER.KINDS[kind] : null);

// ---------------------------------------------------------------------------
// The answer language (menu spec D.7)
// ---------------------------------------------------------------------------

// The names of the project languages in the prompts, which are written in English
const LANGUAGE_NAMES = { fi: 'Finnish', en: 'English' };

const quotedList = (names) => {
  const quoted = names.map(name => `"${name}"`);
  return quoted.length > 1 ? `${quoted.slice(0, -1).join(', ')} and ${quoted[quoted.length - 1]}` : quoted[0];
};

/**
 * The one sentence that tells the model its answer language (menu spec D.7): free text in the project's language
 * (Projektin asetukset ▸ Käsikirjoituksen kieli, `fi` when unset), while the JSON keys and the fixed values the app
 * maps to Finnish labels (`slow`, `adult`, `motivation` …) stay as the prompt gives them. Without `fixed` the answer
 * is plain text; with an array (empty too) it is JSON, and `fixed` names the fields whose values are fixed. The
 * sentence refers to the format "above": it goes after the format.
 */
function answerLanguageRule(language, fixed) {
  const code = String(language == null ? '' : language).trim() || 'fi';
  const name = own(LANGUAGE_NAMES, code) ? LANGUAGE_NAMES[code] : `the language whose code is "${code}"`;
  if (!Array.isArray(fixed)) return `Write the answer in ${name}.`;
  const names = fixed.filter(field => typeof field === 'string' && field !== '');
  const values = names.length > 0 ? ` and the values of ${quotedList(names)}` : '';
  return `Write every free-text value in ${name}, names as they are. Keep the JSON keys${values} exactly as given above, in English.`;
}

// ---------------------------------------------------------------------------
// The three prompts (as the old paths had them)
// ---------------------------------------------------------------------------

/** Suunnittele hahmot: an archetype, examples, a function, a balance and flaws for each typed character type. */
function castPlanPrompt(characterTypes, language) {
  const types = Array.isArray(characterTypes) ? characterTypes : [];
  return `You are a character psychologist analyzing a book's cast.

The author wants these character types:
${types.map((type, idx) => `${idx + 1}. ${type}`).join('\n')}

For each character type, suggest:
1. Archetypal family (e.g., "The Sage/Hermit", "The Innocent/Crusader")
2. 3-4 real-world examples (historical figures, authors, etc.)
3. Function in story
4. What they balance against (other characters)
5. Potential flaws

Also analyze:
- Cast dynamics (conflicts, triangles)
- Warnings (e.g., "too dark", "missing gender balance")

Return ONLY valid JSON (no markdown, no extra text):
{
  "suggestions": [
    {
      "type": "the character type exactly as written above",
      "archetypeFamily": "The Sage/Hermit",
      "examples": ["Marcus Aurelius", "Epictetus", "Miyamoto Musashi"],
      "functionInStory": "Mentor who teaches through detachment",
      "balances": "Young idealist (emotion vs reason)",
      "flaws": "Emotional unavailability, rigidity"
    }
  ],
  "dynamics": {
    "conflicts": ["description of key conflicts"],
    "triangles": [
      {"name": "triangle name", "members": ["char1", "char2", "char3"], "dynamic": "description"}
    ]
  },
  "warnings": ["warning messages"]
}

${answerLanguageRule(language, [])}`;
}

/** Uusi hahmo, step 3: five to seven questions about one planned type. A type with no suggestion has an empty archetype. */
function questionsPrompt({ characterType = '', realPeople = '', archetype = null, language } = {}) {
  const info = isRecord(archetype) ? archetype : {};
  return `You are a character psychologist helping an author create a detailed fictional character.

CHARACTER TYPE: ${characterType}
ARCHETYPE: ${info.archetypeFamily || ''}
REAL PEOPLE INSPIRATION: ${realPeople}

Based on the cast analysis, this character:
- Function: ${info.functionInStory || ''}
- Examples: ${(Array.isArray(info.examples) ? info.examples : []).join(', ')}
- Potential flaws: ${info.flaws || ''}

Generate 5-7 clarifying questions to help define this character's unique traits.
Questions should explore:
1. Core motivation (what drives them?)
2. Shadow aspects (hidden darkness, Jung's shadow)
3. Relationships (how do they relate to others?)
4. Voice & mannerisms (how do they speak/act?)
5. Transformation arc (how might they change?)

Return ONLY valid JSON:
{
  "questions": [
    {
      "id": 1,
      "category": "${CHARACTER.QUESTION_CATEGORIES.join('|')}",
      "question": "What is this character's deepest fear?"
    },
    ...
  ]
}

${answerLanguageRule(language, ['category'])}`;
}

/**
 * Uusi hahmo, step 5: the profile in four layers (CharacterGenerator's prompt until P11). `genre` and `theme` are the
 * project's genre and title; free text in the project's language, the fixed values in English (FIXED_VALUES).
 */
function profilePrompt({ role = 'supporting', genre = 'fiction', theme = '', characterType = '', realPeople = '', answers = {}, archetype = null, language } = {}) {
  const info = isRecord(archetype) ? archetype : {};
  const answersText = Object.entries(isRecord(answers) ? answers : {})
    .map(([, answer]) => `Q: ${answer}`)
    .join('\n');
  const languageRule = answerLanguageRule(language, FIXED_VALUES);

  return `Generate a ${role} character for a ${genre} story with theme: "${theme}".

CHARACTER TYPE: ${characterType}
${info.archetypeFamily ? `ARCHETYPE: ${info.archetypeFamily}` : ''}
${realPeople ? `REAL PEOPLE INSPIRATION: ${realPeople}` : ''}

${answersText ? `AUTHOR'S NOTES:\n${answersText}` : ''}

Create a comprehensive 4-LAYER character profile:

1. PSYCHOLOGICAL LAYER (Big Five + DSM + Becker + Trauma + Beliefs):
   - Big Five personality: openness, conscientiousness, extraversion, agreeableness, neuroticism (0-1 scores)
   - DSM category if applicable (anxiety/mood/personality/trauma_related/none)
   - Existential terror: death anxiety (0-1), coping mechanism (heroism/religiosity/creativity/relationships/denial)
   - Trauma (if any): type (childhood/loss/violence/betrayal/other), severity (0-1), trigger words, coping strategy
   - Belief system: core beliefs, values, worldview (optimistic/pessimistic/realistic/cynical)
   - MBTI and Enneagram for reference

2. TRANSACTIONAL LAYER (Berne's Transactional Analysis):
   - Ego states: parent (0-1), adult (0-1), child (0-1)
   - Dominant ego state (parent/adult/child)
   - Social game: victim/rescuer/persecutor/none (Karpman Drama Triangle)
   - Communication style: assertive/passive/aggressive/passive_aggressive
   - Attachment style: secure/anxious/avoidant/disorganized

3. ARCHETYPAL LAYER (Jungian + Mythic Journey):
   - Primary archetype: hero/mentor/threshold_guardian/herald/shapeshifter/shadow/ally/trickster/innocent/sage/explorer/outlaw/magician/lover/jester/caregiver/creator/ruler
   - Secondary archetypes
   - Mythic journey stage: ordinary_world/call_to_adventure/refusal/meeting_mentor/crossing_threshold/tests/approach/ordeal/reward/road_back/resurrection/return_with_elixir
   - Journey completion (0-1)
   - Associated symbols
   - Shadow work: suppressed traits, projections onto others
   - Jungian shadow: hidden aspects, deepest fear, secret desire

4. CHARACTER ARC & VOICE:
   - Arc: beginning state, middle transformation, end state
   - Transformation type: positive/negative/tragic/flat
   - Voice & speech patterns with 3 example lines in character

Return ONLY valid JSON matching this EXACT structure:
{
  "name": "Character Name",
  "description": "Brief description",
  "age": 30,
  "occupation": "occupation",
  "background": "backstory",
  "appearance": "physical description",
  "psychological": {
    "bigFive": {
      "openness": 0.7,
      "conscientiousness": 0.6,
      "extraversion": 0.5,
      "agreeableness": 0.8,
      "neuroticism": 0.4
    },
    "dsmCategory": "none",
    "existentialTerror": {
      "deathAnxiety": 0.3,
      "copingMechanism": "relationships"
    },
    "trauma": null,
    "beliefSystem": {
      "core_beliefs": ["I am capable", "People are trustworthy"],
      "values": ["honesty", "loyalty", "growth"],
      "worldview": "optimistic"
    }
  },
  "transactional": {
    "egoStates": {
      "parent": 0.3,
      "adult": 0.5,
      "child": 0.2
    },
    "dominantState": "adult",
    "socialGame": {
      "game": "none",
      "pattern": ""
    },
    "communicationStyle": "assertive",
    "attachmentStyle": "secure"
  },
  "archetypal": {
    "primaryArchetype": "hero",
    "secondaryArchetypes": ["explorer"],
    "mythicJourney": {
      "stage": "ordinary_world",
      "completion": 0.1
    },
    "symbols": ["sword", "light"],
    "shadowWork": {
      "suppressedTraits": ["anger", "selfishness"],
      "projections": []
    }
  },
  "psychology": {
    "mbti": "INTJ",
    "enneagram": "5w4",
    "traits": ["analytical", "independent", "strategic"]
  },
  "shadow": {
    "hidden": "What they hide from others",
    "fear": "Deepest fear",
    "desire": "Secret desire"
  },
  "voice": {
    "style": "Description of speech patterns",
    "examples": ["Example line 1", "Example line 2", "Example line 3"]
  },
  "characterArc": {
    "beginning": "Starting state",
    "catalyst": "What changes them",
    "end": "Final transformation",
    "transformationType": "positive"
  }
}

${languageRule}`;
}

// ---------------------------------------------------------------------------
// The request and its answer
// ---------------------------------------------------------------------------

/**
 * The options of aiClient.request for one of the three ('cast', 'questions', 'profile'). The prompt is the user
 * message; the instruction of the usage row is what the author typed (the types, the type and its models).
 */
function characterRequest(kind, prompt, instruction = '') {
  const meta = kindOf(kind);
  if (!meta) throw new Error(`Tuntematon hahmopyyntö: ${kind}`);
  return {
    role: CHARACTER.ROLE,
    system: '',
    messages: [{ role: 'user', content: textOf(prompt) }],
    maxTokens: CHARACTER.ANSWER_TOKENS,
    temperature: CHARACTER.TEMPERATURE,
    thinking: 'off',
    meta: { action: meta.action, actionLabel: meta.actionLabel, instruction: textOf(instruction) }
  };
}

/**
 * The JSON object of an answer: as it is, inside a code fence, or the first {…} in the text. Null when there is
 * none or it is not an object.
 */
function readJsonAnswer(text) {
  const raw = textOf(text);
  const attempt = (source) => {
    try {
      const value = JSON.parse(source);
      return isRecord(value) ? value : null;
    } catch {
      return null;
    }
  };
  const unfenced = raw.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();
  if (!unfenced) return null;
  const whole = attempt(unfenced);
  if (whole) return whole;
  const match = unfenced.match(/\{[\s\S]*\}/);
  return match ? attempt(match[0]) : null;
}

/**
 * What a result of the client means for the dialog: the JSON object, or why there is none. A stop, Tekoäly pois
 * and the wire guard come back as `asIs` (shown as they are, R-21); every other failure as a reason for
 * '<Toiminto> epäonnistui: <syy>.'.
 * @returns {{ok: true, data: object, logMeta: object|null} | {ok: false, asIs: {kind: string, text: string}} | {ok: false, reason: string}}
 */
function judgeCharacterAnswer(result) {
  const res = isRecord(result) ? result : { ok: false, error: null };
  if (res.cancelled) return { ok: false, asIs: { kind: 'info', text: reasonText('cancelled') } };
  if (res.ok !== true) {
    const message = res.error && res.error.message;
    const asIs = asIsNotice(withoutLeadIns(message));
    if (asIs) return { ok: false, asIs };
    return { ok: false, reason: failureReason(withoutLeadIns(message)) };
  }
  if (res.stopReason === 'refusal') return { ok: false, reason: CHARACTER_TEXT.refused };
  const data = readJsonAnswer(res.text);
  if (data) return { ok: true, data, logMeta: isRecord(res.logMeta) ? res.logMeta : null };
  // A JSON object cut at its limit cannot be read: the reason says why
  if (res.stopReason === 'max_tokens') return { ok: false, reason: CHARACTER_TEXT.cut };
  return { ok: false, reason: CHARACTER_TEXT.unreadable };
}

const isHolder = (holder) => holder !== null && typeof holder === 'object';

/**
 * Send one of the three and judge its answer. The client never rejects; neither does this.
 * @param {object|null} [holder] `{ current }` (a React ref will do): holds the running request's handle until its
 *   answer is in, so that Peruuta of the dialog can stop it (stopCharacterRequest)
 */
async function runCharacterRequest(ai, kind, prompt, instruction, holder = null) {
  let handle;
  try {
    handle = ai.request(characterRequest(kind, prompt, instruction));
  } catch (error) {
    return { ok: false, reason: failureReason(error) };
  }
  if (isHolder(holder)) holder.current = handle || null;
  const result = await Promise.resolve(handle && handle.result).catch((error) => ({ ok: false, error: { message: failureReason(error) } }));
  if (isHolder(holder) && holder.current === handle) holder.current = null;
  const judged = judgeCharacterAnswer(result);
  // An answer that came whole but could not be read as the asked JSON: its usage row says so, not `valmis` (the P11
  // follow-up 1, P11 review A-04). A cut answer is said by the request layer itself
  if (!judged.ok && judged.reason === CHARACTER_TEXT.unreadable) markUnreadable(ai, result);
  return judged;
}

/**
 * The usage row of an answer that came but could not be used says so (aiClient.markUnusable): a dialog calls this
 * also when the JSON it got holds no questions or no character (builderResult). Nothing happens without a client
 * that can mark.
 * @param {object} ai the request client
 * @param {object} resultOrMeta the request's result, or its logMeta (runCharacterRequest's outcome carries it)
 */
function markUnreadable(ai, resultOrMeta) {
  if (!ai || typeof ai.markUnusable !== 'function' || !isRecord(resultOrMeta)) return false;
  try {
    return ai.markUnusable(resultOrMeta, 'unreadable') === true;
  } catch {
    return false;
  }
}

/**
 * Peruuta of Suunnittele hahmot or Uusi hahmo while its request runs: the request is cancelled through its handle, as
 * Pysäytä tekoäly cancels it, so the gateway stops writing and the usage row says pysäytetty (P11 app review A-01).
 * The holder is emptied. Its answer, a cancelled one, is dropped by the dialog's run check.
 * @returns {boolean} whether a running request was stopped
 */
function stopCharacterRequest(holder) {
  if (!isHolder(holder)) return false;
  const handle = holder.current;
  holder.current = null;
  if (!handle || typeof handle.cancel !== 'function') return false;
  handle.cancel();
  return true;
}

/**
 * What Uusi hahmo takes from an outcome of runCharacterRequest: the questions (kind 'questions') or the character
 * (kind 'profile', profileFromAnswer with `context`), else the one notice to show. The caller asks this only after
 * it knows the run is still its own, so that a request of a closed builder or of another project says nothing
 * (P11 conformance review C-02: openProject's cancelAll made such a request say 'Pyyntö pysäytettiin.' in the new
 * project).
 * @returns {{ok: true, value: object} | {ok: false, notice: {kind: string, text: string}}}
 */
function builderResult(kind, outcome, context = {}, ai = null) {
  const given = isRecord(outcome) ? outcome : { ok: false, reason: '' };
  if (given.ok === true && isRecord(given.data)) {
    if (kind === 'questions' && Array.isArray(given.data.questions)) return { ok: true, value: given.data };
    if (kind === 'profile') {
      // An answer without a name is not a profile (menu spec C.10 row 40): it reads as one that could not be read
      const character = profileFromAnswer(given.data, context);
      if (character) return { ok: true, value: character };
    }
  }
  // JSON that holds no questions or no character could not be used: its usage row says so (the P11 follow-up 1)
  if (given.ok === true) markUnreadable(ai, given.logMeta);
  return { ok: false, notice: characterNotice(kind, given.ok === true ? { reason: '' } : given) };
}

/**
 * The one notice of a failed request (menu spec C.10 row 37): a sentence shown as it is, or
 * '<Toiminto> epäonnistui: <syy>.'. The profile's unreadable answer adds 'Yritä uudelleen.' (C.10 row 40).
 * @returns {{kind: string, text: string}}
 */
function characterNotice(kind, outcome) {
  const given = isRecord(outcome) ? outcome : {};
  if (isRecord(given.asIs)) return { kind: given.asIs.kind, text: given.asIs.text };
  const meta = kindOf(kind) || CHARACTER.KINDS.cast;
  const reason = textOf(given.reason).trim().replace(/\.+$/, '') || CHARACTER_TEXT.unreadable;
  const retry = kind === 'profile' && reason === CHARACTER_TEXT.unreadable ? ` ${CHARACTER_TEXT.retry}` : '';
  return { kind: 'error', text: `${meta.failed} epäonnistui: ${reason}.${retry}` };
}

// ---------------------------------------------------------------------------
// The profile (CharacterGenerator until P11)
// ---------------------------------------------------------------------------

const DEFAULT_PSYCHOLOGICAL = () => ({
  bigFive: { openness: 0.5, conscientiousness: 0.5, extraversion: 0.5, agreeableness: 0.5, neuroticism: 0.5 },
  dsmCategory: 'none',
  beliefSystem: { core_beliefs: [], values: [], worldview: 'realistic' }
});
const DEFAULT_TRANSACTIONAL = () => ({
  egoStates: { parent: 0.33, adult: 0.34, child: 0.33 },
  dominantState: 'adult',
  communicationStyle: 'assertive'
});
const DEFAULT_ARCHETYPAL = () => ({
  primaryArchetype: 'explorer',
  secondaryArchetypes: [],
  mythicJourney: { stage: 'ordinary_world', completion: 0 },
  symbols: []
});

function groupRole(data) {
  const psych = data.psychological;
  const trans = data.transactional;
  if (!isRecord(psych) || !isRecord(trans)) return 'follower';
  const big = isRecord(psych.bigFive) ? psych.bigFive : {};
  if (big.extraversion > 0.7 && big.conscientiousness > 0.6 && trans.dominantState === 'parent') return 'leader';
  if (big.agreeableness > 0.7 && trans.dominantState === 'adult') return 'mediator';
  if (big.agreeableness < 0.4 && trans.dominantState === 'child') return 'rebel';
  if (big.extraversion < 0.3) return 'outsider';
  return 'follower';
}

function ensembleOf(data, role) {
  const primary = isRecord(data.archetypal) ? data.archetypal.primaryArchetype : undefined;
  let narrativeRole = 'supporting';
  if (role === 'protagonist' || primary === 'hero') narrativeRole = 'protagonist';
  else if (role === 'antagonist' || primary === 'shadow') narrativeRole = 'antagonist';
  return {
    storyFit: { themeCompatibility: 0.75, genreAlignment: 0.75, narrativeRole },
    groupDynamics: { tuckmanStage: 'forming', roleInGroup: groupRole(data), conflicts: [], synergies: [] },
    relationshipMatrix: {},
    ensembleResonance: 0.7
  };
}

/**
 * The character the builder shows and Tallenna hahmo saves, from the profile's JSON. Null when the answer has no
 * name (the old generator's placeholder `Unnamed Character` counts as none): the builder then says the answer
 * could not be read. A missing layer gets its defaults, as before.
 * @param {object} data readJsonAnswer's object
 * @param {{characterType?: string, realPeople?: string, archetype?: object, role?: string, name?: string,
 *   now?: number, random?: () => number}} context
 */
function profileFromAnswer(data, context = {}) {
  if (!isRecord(data)) return null;
  const { characterType = '', realPeople = '', archetype = null, role = 'supporting', name = '' } = context;
  const now = Number.isFinite(context.now) ? context.now : Date.now();
  const random = typeof context.random === 'function' ? context.random : Math.random;
  const named = textOf(name).trim() || (typeof data.name === 'string' ? data.name.trim() : '');
  if (!named || named === CHARACTER.UNNAMED) return null;

  const profile = {
    ...data,
    psychological: isRecord(data.psychological) ? data.psychological : DEFAULT_PSYCHOLOGICAL(),
    transactional: isRecord(data.transactional) ? data.transactional : DEFAULT_TRANSACTIONAL(),
    archetypal: isRecord(data.archetypal) ? data.archetypal : DEFAULT_ARCHETYPAL()
  };
  const at = new Date(now).toISOString();
  return {
    id: `char_${now}_${random().toString(36).substr(2, 9)}`,
    name: named,
    description: profile.description,
    age: profile.age,
    occupation: profile.occupation,
    background: profile.background,
    psychological: profile.psychological,
    transactional: profile.transactional,
    archetypal: profile.archetypal,
    ensemble: ensembleOf(profile, role),
    characterArc: profile.characterArc,
    createdAt: at,
    // Legacy fields for backward compatibility
    appearance: profile.appearance,
    psychology: profile.psychology,
    shadow: profile.shadow,
    voice: profile.voice,
    // What the builder adds: the type it was built for, its models, the archetype of the plan and the time
    characterType,
    realPeopleInspiration: realPeople,
    archetype: isRecord(archetype) ? archetype : {},
    created: at
  };
}

module.exports = {
  CHARACTER, CHARACTER_TEXT, FIXED_VALUES,
  answerLanguageRule, castPlanPrompt, questionsPrompt, profilePrompt,
  characterRequest, readJsonAnswer, judgeCharacterAnswer, runCharacterRequest, stopCharacterRequest, characterNotice,
  builderResult, profileFromAnswer, markUnreadable
};
