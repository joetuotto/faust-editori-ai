/**
 * Suunnittele hahmot and Uusi hahmo on the request layer (long-manuscript stage P11, rebuilt in the P11 follow-up 3)
 *
 * The three requests of the character tools: the cast plan's suggestions (Suunnittele hahmot), the builder's
 * clarifying questions and the builder's profile (Uusi hahmo). Each is one request of aiClient with the role
 * `analysis`, its own usage row (the action in the menu's words), `thinking: 'off'`, and main's Ei tekoälylle wire
 * guard like every request of the layer.
 *
 * Since the P11 follow-up 3 (contract amendment A12, ruling C-01) the prompts are built by the context builder (rule
 * 7: the task profile `character`) and the answers are plain labelled lines (rule 8), read by characterAnswer.js into
 * the objects the JSON path gave, so the Hahmot window, the character cards and the split view read a new character
 * as they read an old one. The request carries the language rule of the project (the same rule every feature
 * sends; in a project that is not Finnish also the payload's words and the instruction in English and one rule more:
 * the values follow the book's language, app review A-01 of the follow-up), the book's core (`kirjan_ydin`) when the
 * author has written one, Tarinakansio (the entries always sent, and
 * those the author's typed text names), the names as they are spelled, and what the author typed in the dialog. No
 * chapter is read: not its text, not its summary, not its ledger entries; the project's title is not sent as the
 * story's theme (P11 app review A-06: the model made the title a place). The prompt names no example the model
 * could copy as its answer: each line says what its value is, not what it might be.
 *
 * Mitä malli näkee and Näytä kehote show the request in the dialog before it is sent (CharacterContextRow.js); what
 * the author switches off there is what is left out of the request.
 *
 * Peruuta of either dialog stops the request it started (P11 app review A-01): runCharacterRequest keeps the running
 * request's handle in the caller's holder, and stopCharacterRequest cancels it, as Pysäytä tekoäly would.
 *
 * Pure functions; the client and the context builder arrive as arguments (test/services/characterPass.test.js).
 */

const { reasonText } = require('./aiClient.js');
const { failureReason, asIsNotice, withoutLeadIns } = require('./failureNotice.js');
const { formatCount } = require('../format.fi.js');
const {
  CAST_FIELDS, CAST_WHOLE_FIELDS, QUESTION_FIELDS, QUESTION_TOPICS, PROFILE_FIELDS, MAX_QUESTIONS,
  parseCastAnswer, parseQuestionsAnswer, parseProfileAnswer, formatLine
} = require('./characterAnswer.js');

const CHARACTER = Object.freeze({
  ROLE: 'analysis',
  // The context builder's task profile of the three requests (contextBuilder.js TASK_PROFILES.character); the parts
  // the author switches off in Mitä malli näkee are remembered under it, for all three alike
  TASK: 'character',
  // The suggestions are ideas: the warmth the old path had (the writing mode Kirjoitus, the router's default)
  TEMPERATURE: 0.7,
  // The visible answer of each request (the client adds the model's reasoning headroom): the old paths' 8 000,
  // measured for the cast plan and the profile (T-062, E-19)
  ANSWER_TOKENS: 8000,
  KINDS: Object.freeze({
    // failed: the command's own name as the subject of B.12's `<Toiminto> epäonnistui` (the final review, S3-F14: it was
    // `Hahmotyyppien analyysi`, a name the dialog does not use)
    cast: Object.freeze({ action: 'cast-plan', actionLabel: 'Suunnittele hahmot', failed: 'Hahmojen suunnittelu' }),
    questions: Object.freeze({ action: 'character-questions', actionLabel: 'Uusi hahmo: kysymykset', failed: 'Kysymysten laatiminen' }),
    profile: Object.freeze({ action: 'character-profile', actionLabel: 'Uusi hahmo: profiili', failed: 'Hahmon profiilin luonti' })
  }),
  // The categories the questions ask about; the builder shows them through its Finnish labels (app.js questionCategory)
  QUESTION_CATEGORIES: Object.freeze(QUESTION_TOPICS.map(topic => topic.code)),
  MAX_QUESTIONS,
  // The name of the placeholder the old generator made of an answer it could not read
  UNNAMED: 'Unnamed Character'
});

const CHARACTER_TEXT = Object.freeze({
  unreadable: 'tekoälyn vastausta ei voitu lukea',
  cut: 'vastaus katkesi kesken, koska vastausraja täyttyi',
  refused: 'malli kieltäytyi tehtävästä',
  empty: 'tekoäly ei antanut vastausta',
  // The profile came without a line a whole profile has (its name too): nothing half filled is shown or saved.
  // The reason names the lines (incompleteReason)
  incomplete: 'vastauksesta puuttui osa profiilista',
  overBudget: 'pyyntö on liian pitkä valitulle mallille',
  nothing: 'pyynnössä ei ole mitään lähetettävää',
  retry: 'Yritä uudelleen.',
  // Over the model's room: what the author can shorten in each dialog, which has no selection (the final review,
  // S3-F14: Mitä malli näkee said `Lyhennä valintaa`); characterOverBudget
  tooLong: 'Teksti on liian pitkä tälle mallille.',
  shorten: Object.freeze({
    cast: 'Lyhennä hahmotyyppien luetteloa tai vaihda mallia.',
    questions: 'Lyhennä esikuvien luetteloa tai vaihda mallia.',
    profile: 'Lyhennä vastauksiasi tai vaihda mallia.'
  })
});

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const textOf = (value) => (typeof value === 'string' ? value : '');
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const kindOf = (kind) => (own(CHARACTER.KINDS, kind) ? CHARACTER.KINDS[kind] : null);
const listOf = (value) => (Array.isArray(value) ? value.map(item => textOf(item).trim()).filter(Boolean) : []);

// ---------------------------------------------------------------------------
// What the author typed, as the request's payload
// ---------------------------------------------------------------------------

// The project's language as the other features read it: none, '' and 'fi' are Finnish
const isFinnish = (language) => language == null || String(language).trim() === '' || String(language).trim() === 'fi';

// The genre of Projektin asetukset in the words of the payload; an unknown value as it is
const GENRE_WORDS = Object.freeze({
  fiction: 'kaunokirjallisuus', fantasy: 'fantasia', scifi: 'scifi', mystery: 'dekkari', thriller: 'trilleri',
  romance: 'romantiikka', horror: 'kauhu', literary: 'taideproosa', nonfiction: 'tietokirja'
});

/**
 * The payload's own words in the project's language. In a project of another language than Finnish the payload is
 * in English (the author writes the types, the models and the answers in the book's language): a request whose every
 * line but the language rule was Finnish was answered in Finnish (the P11 follow-up 3, app review A-01). The plan's
 * lines use words that are no label of an answer.
 */
const PAYLOAD_WORDS = Object.freeze({
  fi: Object.freeze({
    genre: 'Kirjan laji', genres: GENRE_WORDS, type: 'Hahmotyyppi', plan: 'Hahmosuunnitelman ehdotus tälle hahmotyypille:',
    archetype: 'arkkityyppi', examples: 'esikuvia', function: 'tehtävä tarinassa', balances: 'vastapaino', flaws: 'heikkoudet',
    people: 'Kirjailijan valitsemat esikuvat', answers: 'Kirjailijan vastaukset tarkentaviin kysymyksiin:', question: 'Kysymys', answer: 'Vastaus',
    topic: (topic) => topic.word
  }),
  en: Object.freeze({
    genre: 'Genre',
    genres: Object.freeze({
      fiction: 'fiction', fantasy: 'fantasy', scifi: 'science fiction', mystery: 'mystery', thriller: 'thriller',
      romance: 'romance', horror: 'horror', literary: 'literary fiction', nonfiction: 'nonfiction'
    }),
    type: 'Character type', plan: 'What the cast plan suggested for this character type:',
    archetype: 'suggested archetype', examples: 'models', function: 'role in the story', balances: 'counterweight', flaws: 'weaknesses',
    people: 'Models the author chose', answers: "The author's answers to the clarifying questions:", question: 'Question', answer: 'Answer',
    topic: (topic) => topic.code
  })
});
const wordsFor = (language) => (isFinnish(language) ? PAYLOAD_WORDS.fi : PAYLOAD_WORDS.en);

const genreLine = (genre, words) => {
  const code = textOf(genre).trim();
  if (!code) return '';
  return `${words.genre}: ${own(words.genres, code) ? words.genres[code] : code}`;
};

// The typed types, numbered as the TYYPPI line names them
function castPayload({ types, genre } = {}, words = PAYLOAD_WORDS.fi) {
  const list = listOf(types);
  return [genreLine(genre, words), list.map((type, index) => `${index + 1}. ${type}`).join('\n')].filter(Boolean).join('\n\n');
}

// What the cast plan suggested for the type (the stored suggestion), in lines whose words are no label of an answer
function planLines(archetype, words) {
  const info = isRecord(archetype) ? archetype : {};
  const examples = listOf(info.examples);
  const lines = [
    textOf(info.archetypeFamily).trim() ? `- ${words.archetype}: ${textOf(info.archetypeFamily).trim()}` : '',
    examples.length > 0 ? `- ${words.examples}: ${examples.join(', ')}` : '',
    textOf(info.functionInStory).trim() ? `- ${words.function}: ${textOf(info.functionInStory).trim()}` : '',
    textOf(info.balances).trim() ? `- ${words.balances}: ${textOf(info.balances).trim()}` : '',
    textOf(info.flaws).trim() ? `- ${words.flaws}: ${textOf(info.flaws).trim()}` : ''
  ].filter(Boolean);
  return lines.length > 0 ? [words.plan, ...lines] : [];
}

// The author's answers, each with its question; a question left unanswered is not sent
function answerLines(questions, answers, words) {
  const asked = Array.isArray(questions) ? questions.filter(isRecord) : [];
  const given = isRecord(answers) ? answers : {};
  const topicWord = new Map(QUESTION_TOPICS.map(topic => [topic.code, words.topic(topic)]));
  const pairs = [];
  for (const question of asked) {
    const answer = textOf(given[question.id] == null ? '' : String(given[question.id])).trim();
    const text = textOf(question.question).trim();
    if (!answer || !text) continue;
    const topic = topicWord.get(textOf(question.category).trim().toLowerCase()) || textOf(question.category).trim();
    pairs.push(`${words.question}${topic ? ` (${topic})` : ''}: ${text}\n${words.answer}: ${answer}`);
  }
  return pairs.length > 0 ? [words.answers, '', pairs.join('\n\n')] : [];
}

// One character: its type, what the plan said of it, the author's models; for the profile also the answers
function characterPayload({ characterType, realPeople, archetype, genre, questions, answers } = {}, withAnswers = false, words = PAYLOAD_WORDS.fi) {
  const head = [
    genreLine(genre, words),
    `${words.type}: ${textOf(characterType).trim()}`,
    ...planLines(archetype, words),
    textOf(realPeople).trim() ? `${words.people}: ${textOf(realPeople).trim()}` : ''
  ].filter(Boolean).join('\n');
  const tail = withAnswers ? answerLines(questions, answers, words) : [];
  return tail.length > 0 ? `${head}\n\n${tail.join('\n')}` : head;
}

// ---------------------------------------------------------------------------
// The rules of the three tasks (the system text after the role and the language rule)
// ---------------------------------------------------------------------------

const COMMON_RULES = Object.freeze([
  '- Jos mukana on <kirjan_ydin>, sovita hahmot kirjaan, josta se kertoo. Jos mukana on <tarinakansio>, <tarinakansio_mainitut> tai <tarinakansio_lisatyt>, ne kertovat kirjan henkilöistä, paikoista ja asioista: älä kirjoita mitään, mikä on ristiriidassa niiden kanssa.',
  '- Kirjoita jokainen arvo itse tätä kirjaa ja tätä hahmoa varten. Muodon rivien kuvaukset kertovat vain, millainen arvon pitää olla: älä toista kuvauksen sanoja vastauksessa.',
  '- Kirjoita rivien nimet isoin kirjaimin juuri niin kuin ne ovat muodossa, myös kun vastaat muulla kielellä kuin suomeksi. Älä käytä lihavointia, otsikoita tai numerointia, äläkä kirjoita johdantoa tai yhteenvetoa.'
]);

function castRules() {
  return [
    '- <hahmotyypit> kertoo kirjan lajin ja kirjailijan luettelon hahmoista, joita tarinaan tulee, kukin omalla rivillään numeron kanssa.',
    '- Kirjoita jokaisesta hahmotyypistä yksi ehdotus täsmälleen tässä muodossa:',
    ...CAST_FIELDS.map(formatLine),
    '- Jätä tyhjä rivi ehdotusten väliin. Valitse jokaiselle hahmotyypille oma arkkityyppi ja omat esikuvat.',
    '- Kirjoita ehdotusten jälkeen, mitä huomaat koko henkilögalleriasta. Kutakin näistä riveistä voi toistaa niin monta kertaa kuin on aihetta, ja rivin voi jättää pois:',
    ...CAST_WHOLE_FIELDS.map(formatLine),
    ...COMMON_RULES
  ];
}

function questionRules() {
  const topics = QUESTION_TOPICS;
  return [
    '- <hahmo> kertoo, millaista hahmoa kirjailija on luomassa: hahmotyypin, hahmosuunnitelman ehdotuksen ja kirjailijan valitsemat esikuvat.',
    `- Kirjoita 5–${MAX_QUESTIONS} tarkentavaa kysymystä kirjailijalle. Vastaukset auttavat määrittelemään juuri tämän hahmon omat piirteet. Kysy jokaisesta viidestä aiheesta vähintään kerran: ${topics[0].word} (mikä hahmoa ajaa), ${topics[1].word} (mitä hahmo salaa itseltään ja muilta), ${topics[2].word} (miten hahmo suhtautuu muihin), ${topics[3].word} (miten hahmo puhuu ja käyttäytyy) ja ${topics[4].word} (miten hahmo voi muuttua).`,
    '- Jokainen kysymys on täsmälleen tässä muodossa:',
    ...QUESTION_FIELDS.map(formatLine),
    '- Jätä tyhjä rivi kysymysten väliin. Älä vastaa kysymyksiin itse.',
    ...COMMON_RULES
  ];
}

function profileRules() {
  return [
    '- <hahmo> kertoo, millaista hahmoa kirjailija on luomassa: hahmotyypin, hahmosuunnitelman ehdotuksen, kirjailijan valitsemat esikuvat ja kirjailijan vastaukset kysymyksiin. Kirjailijan vastaukset ovat tärkein lähde: rakenna hahmo niiden varaan.',
    '- Kirjoita hahmon profiili täsmälleen tässä muodossa, kukin rivi kerran, ellei rivin kuvaus toisin sano:',
    ...PROFILE_FIELDS.map(formatLine),
    '- Kun rivin kuvaus luettelee vaihtoehdot, arvo on yksi niistä juuri niin kirjoitettuna: ne ovat sovelluksen koodeja, eivät käännettäviä sanoja. Kun kuvaus on luku 0–1, arvo on luku nollan ja yhden väliltä.',
    '- Jos hahmolla ei ole traumaa, kirjoita TRAUMA: none ja jätä trauman kolme seuraavaa riviä pois.',
    ...COMMON_RULES
  ];
}

const INSTRUCTIONS = Object.freeze({
  cast: 'Ehdota jokaiselle hahmotyypille arkkityyppi, esikuvat, tehtävä tarinassa, vastapaino ja heikkoudet, ja kerro, mitä huomaat koko henkilögalleriasta.',
  questions: 'Kirjoita tarkentavat kysymykset tästä hahmosta.',
  profile: 'Luo tämän hahmon profiili.'
});
// The same in an English project: the last words of the request name the language of the answer. They name no line
// by an English word of its own: a real answer took the words of an instruction that did (`MODELS:`, `COUNTERWEIGHT:`)
// for its labels (the P11 follow-up 3, fix round 1)
const INSTRUCTIONS_EN = Object.freeze({
  cast: 'Write one suggestion for each character type and then your remarks on the cast as a whole, in the format of the rules: every value in English, every line label in Finnish exactly as in the format.',
  questions: 'Write the clarifying questions about this character in the format of the rules: the questions in English, every line label in Finnish exactly as in the format.',
  profile: "Create this character's profile in the format of the rules: every free-text value in English, every line label in Finnish exactly as in the format."
});

/**
 * The rule after the others in a project whose language is not Finnish. The rules and the format lines are Finnish
 * for every project language (as in every feature; the builder's language rule decides the answer's language), but a
 * request of these three holds no manuscript text in the book's language, and the real model answered an English
 * project in Finnish (the P11 follow-up 3, app review A-01): the rule says the values follow the book, not the rules.
 */
function valueLanguageRule(kind, language) {
  if (isFinnish(language)) return '';
  const code = String(language).trim();
  const codes = kind === 'profile';
  const first = (kind === 'cast' ? CAST_FIELDS : kind === 'questions' ? QUESTION_FIELDS : PROFILE_FIELDS).slice(0, 2).map(field => field.label).join(', ');
  if (code === 'en') {
    const what = kind === 'questions' ? 'question' : kind === 'profile' ? 'free-text value' : 'value';
    return `- Write every ${what} in English, the language of this book, even where these rules, the descriptions of the format or the material are in Finnish. Do not translate the line labels (${first} and the others): write them in Finnish exactly as in the format${codes ? ', and the codes of the lists exactly as listed' : ''}.`;
  }
  return `- Kirjoita jokainen arvo kirjan kielellä (${code}), myös kun nämä säännöt, muodon kuvaukset tai aineisto ovat suomeksi. Älä käännä rivien nimiä (${first} ja muut): kirjoita ne juuri niin kuin ne ovat muodossa${codes ? ', ja luetteloiden koodit juuri niin kuin ne on lueteltu' : ''}.`;
}

function instructionFor(kind, language) {
  if (isFinnish(language)) return INSTRUCTIONS[kind];
  const code = String(language).trim();
  return code === 'en' ? INSTRUCTIONS_EN[kind] : `${INSTRUCTIONS[kind]} Kirjoita arvot kirjan kielellä (${code}).`;
}

/**
 * The context builder's task of one of the three ('cast', 'questions', 'profile'). The input is what the dialog
 * holds: cast `{ types, genre }`; questions `{ characterType, realPeople, archetype, genre }`; profile the same with
 * `questions` (the builder's questions) and `answers` ({ [question id]: text }). `language` is the project's
 * (project.language): outside Finnish the payload's words and the instruction are English and one rule more says the
 * values are written in the book's language (valueLanguageRule).
 */
function characterTask(kind, input = {}, language = 'fi') {
  if (!kindOf(kind)) throw new Error(`Tuntematon hahmopyyntö: ${kind}`);
  const given = isRecord(input) ? input : {};
  const words = wordsFor(language);
  const valueRule = valueLanguageRule(kind, language);
  const withRule = (rules) => (valueRule ? [...rules, valueRule] : rules);
  const base = { id: CHARACTER.TASK, instruction: instructionFor(kind, language), instructionLabel: 'tehtävä', answerTokens: CHARACTER.ANSWER_TOKENS };
  if (kind === 'cast') {
    return { ...base, rules: withRule(castRules()), payloadTag: 'hahmotyypit', payloadLabel: 'hahmotyypit', payload: castPayload(given, words) };
  }
  if (kind === 'questions') {
    return { ...base, rules: withRule(questionRules()), payloadTag: 'hahmo', payloadLabel: 'hahmon tiedot', payload: characterPayload(given, false, words) };
  }
  return { ...base, rules: withRule(profileRules()), payloadTag: 'hahmo', payloadLabel: 'hahmon tiedot ja vastaukset', payload: characterPayload(given, true, words) };
}

/** The usage row's instruction: what the author typed (the types; the type and its models). */
function usageInstruction(kind, input = {}) {
  const given = isRecord(input) ? input : {};
  if (kind === 'cast') return listOf(given.types).join(' · ');
  return `${textOf(given.characterType)}: ${textOf(given.realPeople)}`;
}

// ---------------------------------------------------------------------------
// The request and its answer
// ---------------------------------------------------------------------------

/**
 * The options of aiClient.request for one of the three, from a request the context builder built.
 * @param {string} kind 'cast' | 'questions' | 'profile'
 * @param {{system: string, messages: Array}} built
 * @param {string} [instruction] the usage row's instruction
 */
function characterRequest(kind, built, instruction = '') {
  const meta = kindOf(kind);
  if (!meta) throw new Error(`Tuntematon hahmopyyntö: ${kind}`);
  const given = isRecord(built) ? built : {};
  return {
    role: CHARACTER.ROLE,
    system: textOf(given.system),
    messages: Array.isArray(given.messages) ? given.messages : [],
    maxTokens: CHARACTER.ANSWER_TOKENS,
    temperature: CHARACTER.TEMPERATURE,
    thinking: 'off',
    meta: { action: meta.action, actionLabel: meta.actionLabel, instruction: textOf(instruction) }
  };
}

/**
 * Build one of the three through the context builder, with what the author switched off and added in Mitä malli
 * näkee (`choices`: { exclude, include } of the dialog's row; without them the remembered parts of the task).
 * @param {(args: object) => object} build the context session's build (contextSession.build)
 * @returns {{ok: true, built: object, options: object} | {ok: false, reason: string}}
 */
function prepareCharacterRequest(kind, input, { project, build, choices } = {}) {
  const task = characterTask(kind, input, isRecord(project) ? project.language : undefined);
  const picked = isRecord(choices) ? choices : {};
  let built;
  try {
    built = build({
      task, project, chapterId: null, text: '', role: CHARACTER.ROLE, answerTokens: task.answerTokens,
      exclude: Array.isArray(picked.exclude) ? picked.exclude : undefined,
      include: Array.isArray(picked.include) ? picked.include : []
    }) || {};
  } catch (error) {
    return { ok: false, reason: failureReason(error) };
  }
  if (built.overBudget) return { ok: false, reason: CHARACTER_TEXT.overBudget };
  if (built.blocked || !Array.isArray(built.messages) || built.messages.length === 0) return { ok: false, reason: CHARACTER_TEXT.nothing };
  return { ok: true, built, options: characterRequest(kind, built, usageInstruction(kind, input)) };
}

/** The labelled lines of an answer as the object of its kind (characterAnswer.js). */
function readCharacterAnswer(kind, text, context = {}) {
  if (kind === 'cast') {
    const cast = parseCastAnswer(text, isRecord(context) ? context.types : []);
    return { format: cast.format, data: { suggestions: cast.suggestions, dynamics: cast.dynamics, warnings: cast.warnings } };
  }
  if (kind === 'questions') {
    const asked = parseQuestionsAnswer(text);
    return { format: asked.format, data: { questions: asked.questions } };
  }
  const profile = parseProfileAnswer(text);
  return { format: profile.format, data: profile.data, missing: profile.missing };
}

// The parts a profile lacked, as the author reads them: a line of the card by its own name (`ulkonäkö`), any other line
// by the part of the profile view it belongs to (`PROJEKTIOT` and `SALAA` are `arkkityyppi` and `varjo`, words the
// author sees, not labels of the format; the P11 follow-up 3, verify N-1). Each part once, at most three named and the
// rest counted
const CARD_PARTS = Object.freeze({
  name: 'nimi', age: 'ikä', occupation: 'ammatti', description: 'kuvaus', background: 'tausta', appearance: 'ulkonäkö',
  'psychology.mbti': 'MBTI', 'psychology.enneagram': 'enneagrammi', 'psychology.traits': 'luonteenpiirteet'
});
const LAYER_PARTS = Object.freeze({
  psychological: 'persoonallisuus', transactional: 'vuorovaikutus', archetypal: 'arkkityyppi',
  shadow: 'varjo', voice: 'puhetyyli', characterArc: 'kehityskaari'
});
const PART_OF_LABEL = new Map(PROFILE_FIELDS.map(field => [field.label,
  CARD_PARTS[field.path] || LAYER_PARTS[field.path.split('.')[0]] || field.label.toLocaleLowerCase('fi')]));
const partName = (label) => PART_OF_LABEL.get(label) || textOf(label).toLocaleLowerCase('fi');
/**
 * Why an incomplete profile is not used, naming the parts it lacked: `vastauksesta puuttui osa profiilista (ulkonäkö
 * ja arkkityyppi)`, `(kehityskaari, varjo, puhetyyli ja 2 muuta)` (the P11 follow-up 3, conformance review C-01,
 * verify N-1).
 * @param {string[]} missing parseProfileAnswer's labels
 */
function incompleteReason(missing) {
  const names = Array.isArray(missing)
    ? Array.from(new Set(missing.filter(item => typeof item === 'string' && item.trim()).map(partName))) : [];
  if (names.length === 0) return CHARACTER_TEXT.incomplete;
  const shown = names.length <= 4 ? names : names.slice(0, 3);
  const rest = names.length - shown.length;
  const list = rest > 0
    ? `${shown.join(', ')} ja ${formatCount(rest)} muuta`
    : shown.length === 1 ? shown[0] : `${shown.slice(0, -1).join(', ')} ja ${shown[shown.length - 1]}`;
  return `${CHARACTER_TEXT.incomplete} (${list})`;
}

/**
 * What a result of the client means for the dialog: the answer's object, or why there is none. A stop, Tekoäly pois
 * and the wire guard come back as `asIs` (shown as they are, R-21); every other failure as a reason for
 * '<Toiminto> epäonnistui: <syy>.'. An answer that came and cannot be used names its usage row's mark (`unusable`):
 * an answer cut at its limit is never used in part (nothing half filled is shown or saved).
 * @param {string} kind 'cast' | 'questions' | 'profile'
 * @param {object} result the client's result
 * @param {{types?: string[]}} [context] the cast plan's typed types (its TYYPPI lines name them by number)
 * @returns {{ok: true, data: object, logMeta: object|null} | {ok: false, asIs: {kind: string, text: string}} |
 *   {ok: false, reason: string, unusable?: string}}
 */
function judgeCharacterAnswer(kind, result, context = {}) {
  const res = isRecord(result) ? result : { ok: false, error: null };
  if (res.cancelled) return { ok: false, asIs: { kind: 'info', text: reasonText('cancelled') } };
  if (res.ok !== true) {
    const message = res.error && res.error.message;
    const asIs = asIsNotice(withoutLeadIns(message));
    if (asIs) return { ok: false, asIs };
    return { ok: false, reason: failureReason(withoutLeadIns(message)) };
  }
  if (res.stopReason === 'refusal') return { ok: false, reason: CHARACTER_TEXT.refused };
  // The request layer marks an empty answer itself
  if (textOf(res.text).trim() === '') return { ok: false, reason: CHARACTER_TEXT.empty };
  if (res.stopReason === 'max_tokens') return { ok: false, reason: CHARACTER_TEXT.cut, unusable: 'max_tokens' };
  const read = readCharacterAnswer(kind, res.text, context);
  if (read.format === 'incomplete') return { ok: false, reason: incompleteReason(read.missing), unusable: 'incomplete' };
  if (read.format !== 'ok' || !read.data) return { ok: false, reason: CHARACTER_TEXT.unreadable, unusable: 'unreadable' };
  return { ok: true, data: read.data, logMeta: isRecord(res.logMeta) ? res.logMeta : null };
}

const isHolder = (holder) => holder !== null && typeof holder === 'object';

/**
 * Send one of the three and judge its answer. The client never rejects; neither does this.
 * @param {object} ai the request client
 * @param {string} kind
 * @param {object} options characterRequest's options
 * @param {{holder?: object, types?: string[]}} [extra] holder `{ current }` (a React ref will do): holds the running
 *   request's handle until its answer is in, so that Peruuta of the dialog can stop it (stopCharacterRequest)
 */
async function runCharacterRequest(ai, kind, options, { holder = null, types = [] } = {}) {
  let handle;
  try {
    handle = ai.request(options);
  } catch (error) {
    return { ok: false, reason: failureReason(error) };
  }
  if (isHolder(holder)) holder.current = handle || null;
  const result = await Promise.resolve(handle && handle.result).catch((error) => ({ ok: false, error: { message: failureReason(error) } }));
  if (isHolder(holder) && holder.current === handle) holder.current = null;
  const judged = judgeCharacterAnswer(kind, result, { types });
  // An answer that came but could not be used: its usage row says so, not `valmis` (the P11 follow-up 1, rule A13)
  if (!judged.ok && judged.unusable) {
    markUnusableAnswer(ai, result, judged.unusable);
    const { unusable, ...said } = judged;
    return said;
  }
  return judged;
}

/**
 * Build and send one of the three: what the dialogs call. Never rejects.
 * @param {object} ai the request client
 * @param {string} kind 'cast' | 'questions' | 'profile'
 * @param {object} input characterTask's input
 * @param {{project: object, build: Function, choices?: object, holder?: object}} deps
 */
async function sendCharacterRequest(ai, kind, input, { project, build, choices, holder = null } = {}) {
  const prepared = prepareCharacterRequest(kind, input, { project, build, choices });
  if (!prepared.ok) return { ok: false, reason: prepared.reason };
  return runCharacterRequest(ai, kind, prepared.options, { holder, types: isRecord(input) ? listOf(input.types) : [] });
}

/**
 * The usage row of an answer that came but could not be used says so (aiClient.markUnusable): the request layer's
 * own `cut` keeps its reason (usageLog markAnswer). A dialog calls this also when the answer holds no questions or
 * no character (builderResult). Nothing happens without a client that can mark.
 * @param {object} ai the request client
 * @param {object} resultOrMeta the request's result, or its logMeta (runCharacterRequest's outcome carries it)
 * @param {string} [reason] a code of usageLog.REASON_LABELS
 */
function markUnusableAnswer(ai, resultOrMeta, reason = 'unreadable') {
  if (!ai || typeof ai.markUnusable !== 'function' || !isRecord(resultOrMeta)) return false;
  try {
    return ai.markUnusable(resultOrMeta, reason) === true;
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
    if (kind === 'questions' && Array.isArray(given.data.questions) && given.data.questions.length > 0) return { ok: true, value: given.data };
    if (kind === 'profile') {
      // An answer without a name is not a profile (menu spec C.10 row 40): it reads as one that could not be read
      const character = profileFromAnswer(given.data, context);
      if (character) return { ok: true, value: character };
    }
  }
  // An answer that holds no questions or no character could not be used: its usage row says so (the P11 follow-up 1)
  if (given.ok === true) markUnusableAnswer(ai, given.logMeta, 'unreadable');
  return { ok: false, notice: characterNotice(kind, given.ok === true ? { reason: '' } : given) };
}

/**
 * What a character dialog says while its request is over the model's room (the final review, S3-F14): `hint` ends the
 * line of Mitä malli näkee after its numbers (ContextRow's overBudgetHint, in place of the shared `Lyhennä valintaa tai
 * vaihda mallia.`, which stays for the features that have a selection), and `reason` is the title of the dialog's
 * disabled send button (menu spec B.8), so the request is not sent only to fail.
 * @param {string} kind 'cast' | 'questions' | 'profile'
 * @returns {{hint: string, reason: string}}
 */
function characterOverBudget(kind) {
  const hint = own(CHARACTER_TEXT.shorten, kind) ? CHARACTER_TEXT.shorten[kind] : CHARACTER_TEXT.shorten.cast;
  return { hint, reason: `${CHARACTER_TEXT.tooLong} ${hint}` };
}

/**
 * The one notice of a failed request (menu spec C.10 row 37): a sentence shown as it is, or
 * '<Toiminto> epäonnistui: <syy>.'. The profile's unreadable or incomplete answer adds 'Yritä uudelleen.' (C.10 row 40).
 * @returns {{kind: string, text: string}}
 */
function characterNotice(kind, outcome) {
  const given = isRecord(outcome) ? outcome : {};
  if (isRecord(given.asIs)) return { kind: given.asIs.kind, text: given.asIs.text };
  const meta = kindOf(kind) || CHARACTER.KINDS.cast;
  const reason = textOf(given.reason).trim().replace(/\.+$/, '') || CHARACTER_TEXT.unreadable;
  const retry = kind === 'profile' && (reason === CHARACTER_TEXT.unreadable || reason.startsWith(CHARACTER_TEXT.incomplete)) ? ` ${CHARACTER_TEXT.retry}` : '';
  return { kind: 'error', text: `${meta.failed} epäonnistui: ${reason}.${retry}` };
}

// ---------------------------------------------------------------------------
// The cast plan between Pyydä ehdotukset and Hyväksy hahmosuunnitelma
// ---------------------------------------------------------------------------

const sameCastType = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

/**
 * What Suunnittele hahmot shows on its step 3 and holds until the author accepts it: the typed types, one suggestion
 * for each (the suggestion of the same type's words, else the one in the same place, else a blank), the cast's
 * dynamics and remarks. Nothing of it is in the project before Hyväksy hahmosuunnitelma: Peruuta, a failure, a stop
 * and a refusal leave the accepted plan as it was (the P11 follow-up 3, app review A-02).
 * @param {string[]} types the typed types, in the order the request numbered them
 * @param {{suggestions?: Array, dynamics?: object, warnings?: string[]}} analysis readCharacterAnswer's cast data
 * @returns {{characterTypes: string[], suggestedArchetypes: Array, castDynamics: object|null, warnings: string[]}}
 */
function castPlanDraft(types, analysis) {
  const typed = listOf(types);
  const given = isRecord(analysis) ? analysis : {};
  const received = Array.isArray(given.suggestions) ? given.suggestions.filter(isRecord) : [];
  const suggestedArchetypes = typed.map((type, idx) => {
    const atPosition = received[idx] && !typed.some((other, j) => j !== idx && sameCastType(received[idx].type, other)) ? received[idx] : null;
    const found = received.find(item => sameCastType(item.type, type)) || atPosition;
    if (!found) return { type, archetypeFamily: '', examples: [], functionInStory: '', flaws: '' };
    return {
      ...found,
      type,
      examples: Array.isArray(found.examples) ? found.examples : (found.examples ? [String(found.examples)] : [])
    };
  });
  return {
    characterTypes: typed,
    suggestedArchetypes,
    castDynamics: isRecord(given.dynamics) ? given.dynamics : null,
    warnings: Array.isArray(given.warnings) ? given.warnings.filter(item => typeof item === 'string' && item.trim()) : []
  };
}

/**
 * The project's plan after Hyväksy hahmosuunnitelma: the draft's types, suggestions, dynamics and remarks, defined;
 * every other field of the plan as it was.
 * @param {object} plan the project's castPlan (or nothing)
 * @param {object} draft castPlanDraft's result
 */
function acceptCastPlan(plan, draft) {
  const before = isRecord(plan) ? plan : {};
  if (!isRecord(draft)) return before;
  const characterTypes = listOf(draft.characterTypes);
  return {
    ...before,
    characterTypes,
    totalCharacters: characterTypes.length,
    suggestedArchetypes: Array.isArray(draft.suggestedArchetypes) ? draft.suggestedArchetypes : [],
    castDynamics: isRecord(draft.castDynamics) ? draft.castDynamics : null,
    warnings: Array.isArray(draft.warnings) ? draft.warnings : [],
    defined: true
  };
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
 * The character the builder shows and Tallenna hahmo saves, from the profile's object (parseProfileAnswer; an old
 * file's JSON gave the same shape). Null when the answer has no name (the old generator's placeholder
 * `Unnamed Character` counts as none): the builder then says the answer could not be read. A missing layer gets its
 * defaults, as before.
 * @param {object} data the profile's object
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
  CHARACTER, CHARACTER_TEXT, GENRE_WORDS, INSTRUCTIONS, INSTRUCTIONS_EN,
  characterTask, usageInstruction, characterRequest, prepareCharacterRequest, readCharacterAnswer, incompleteReason,
  judgeCharacterAnswer, runCharacterRequest, sendCharacterRequest, stopCharacterRequest, characterNotice, characterOverBudget,
  builderResult, profileFromAnswer, markUnusableAnswer, castPlanDraft, acceptCastPlan
};
