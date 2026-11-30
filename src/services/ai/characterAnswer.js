/**
 * The answers of Suunnittele hahmot and Uusi hahmo as plain labelled lines (the long-manuscript P11 follow-up 3)
 *
 * Until the follow-up the three character requests asked for JSON (P11 kept the old prompts, contract amendment A12,
 * ruling C-01). Contract rule 8: model output is plain labelled lines, never JSON. This file holds the lines each
 * answer is written in (the prompts of characterPass.js print their forms from the tables below, so a line the
 * prompt asks for is a line the reader knows) and reads an answer back into the object the JSON path gave:
 *
 *   parseCastAnswer(text, types)  → { suggestions: [{ type, archetypeFamily, examples, functionInStory, balances,
 *                                     flaws }], dynamics: { conflicts, triangles }, warnings, format }
 *   parseQuestionsAnswer(text)    → { questions: [{ id, category, question }], format }
 *   parseProfileAnswer(text)      → { data, missing, format }: data in the shape of CharacterGenerator's JSON (the
 *                                     four layers and the legacy fields), which profileFromAnswer turns into the
 *                                     stored character; the Hahmot window and the split view read it as an old one
 *
 * `format` is 'ok', 'empty' (no text), 'unparsed' (text, and nothing in it could be read) or, for the profile,
 * 'incomplete' (a line of a whole profile missing, its name too: `missing` names them; an answer cut short or a line
 * left out is not half saved).
 * A label is read in any case, with a bullet, a number, bold or a heading mark before it, and in English as well
 * (a model asked to answer in English may translate the labels); a label in capitals one or two letters off a known
 * one is read as that one (`PROJEKTIOIT:`). Text before the first label and after a blank line is not part of any
 * value; a value that runs over a line break goes on until a blank line or a line that begins with a label.
 *
 * The fixed values of the profile (archetype, ego state, worldview …) are the app's codes, which the Hahmot window
 * shows through PROFILE_LABELS (menu spec A.4); a model that writes the Finnish word of a code is read as the code,
 * and a word that is no code is kept as written (as the JSON path kept it).
 *
 * Pure functions, no DOM (test/services/characterAnswer.test.js).
 */

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const asText = (value) => (typeof value === 'string' ? value : '');
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const fold = (value) => asText(value).trim().toLocaleLowerCase('fi');
const oneLine = (value) => asText(value).replace(/\s+/g, ' ').trim();

// ---------------------------------------------------------------------------
// The profile's values as the author reads them (menu spec A.4; app.js shows them through label())
// ---------------------------------------------------------------------------

// The values of a character profile (Uusi hahmo, Hahmot, the split view), menu spec A.4
const PROFILE_LABELS = Object.freeze({
  // Rooli tarinassa, rooli ryhmässä
  protagonist: 'päähenkilö', antagonist: 'vastustaja', supporting: 'sivuhenkilö',
  leader: 'johtaja', mediator: 'sovittelija', rebel: 'kapinallinen', outsider: 'ulkopuolinen', follower: 'seuraaja',
  // Minätilat, draamakolmio, viestintätyyli
  parent: 'vanhempi', adult: 'aikuinen', child: 'lapsi',
  victim: 'uhri', rescuer: 'pelastaja', persecutor: 'vainoaja',
  assertive: 'jämäkkä', passive: 'passiivinen', aggressive: 'hyökkäävä', passive_aggressive: 'passiivis-aggressiivinen',
  // Psyykkinen oireilu, selviytymiskeino, trauma, maailmankuva
  anxiety: 'ahdistuneisuus', mood: 'mielialahäiriö', personality: 'persoonallisuushäiriö', trauma_related: 'traumaperäinen',
  heroism: 'sankaruus', religiosity: 'uskonnollisuus', creativity: 'luovuus', relationships: 'ihmissuhteet', denial: 'kieltäminen',
  childhood: 'lapsuus', loss: 'menetys', violence: 'väkivalta', betrayal: 'petos', other: 'muu',
  optimistic: 'optimistinen', pessimistic: 'pessimistinen', realistic: 'realistinen', cynical: 'kyyninen',
  // Arkkityyppi
  hero: 'sankari', mentor: 'mentori', threshold_guardian: 'kynnyksen vartija', herald: 'sanansaattaja',
  shapeshifter: 'muodonmuuttaja', shadow: 'varjo', ally: 'liittolainen', trickster: 'veijari', innocent: 'viaton',
  sage: 'viisas', explorer: 'tutkimusmatkailija', outlaw: 'lainsuojaton', magician: 'maagi', lover: 'rakastaja',
  jester: 'narri', caregiver: 'hoivaaja', creator: 'luoja', ruler: 'hallitsija',
  // Sankarin matka
  ordinary_world: 'tavallinen maailma', call_to_adventure: 'kutsu seikkailuun', refusal: 'kutsusta kieltäytyminen',
  meeting_mentor: 'mentorin kohtaaminen', crossing_threshold: 'kynnyksen ylitys', tests: 'koetukset',
  approach: 'lähestyminen', ordeal: 'koettelemus', reward: 'palkinto', road_back: 'paluumatka',
  resurrection: 'ylösnousemus', return_with_elixir: 'paluu eliksiirin kanssa'
});

// The closed lists of the profile: the codes the prompt offers and the stored values
const CODES = Object.freeze({
  dsm: Object.freeze(['anxiety', 'mood', 'personality', 'trauma_related', 'none']),
  coping: Object.freeze(['heroism', 'religiosity', 'creativity', 'relationships', 'denial']),
  trauma: Object.freeze(['childhood', 'loss', 'violence', 'betrayal', 'other', 'none']),
  worldview: Object.freeze(['optimistic', 'pessimistic', 'realistic', 'cynical']),
  egoState: Object.freeze(['parent', 'adult', 'child']),
  game: Object.freeze(['victim', 'rescuer', 'persecutor', 'none']),
  communication: Object.freeze(['assertive', 'passive', 'aggressive', 'passive_aggressive']),
  attachment: Object.freeze(['secure', 'anxious', 'avoidant', 'disorganized']),
  archetype: Object.freeze(['hero', 'mentor', 'threshold_guardian', 'herald', 'shapeshifter', 'shadow', 'ally', 'trickster',
    'innocent', 'sage', 'explorer', 'outlaw', 'magician', 'lover', 'jester', 'caregiver', 'creator', 'ruler']),
  journey: Object.freeze(['ordinary_world', 'call_to_adventure', 'refusal', 'meeting_mentor', 'crossing_threshold', 'tests',
    'approach', 'ordeal', 'reward', 'road_back', 'resurrection', 'return_with_elixir']),
  transformation: Object.freeze(['positive', 'negative', 'tragic', 'flat'])
});

// Words a model may write for a code besides the code itself and its label of PROFILE_LABELS
const CODE_WORDS = Object.freeze({
  none: ['ei', 'ei ole', 'ei mitään', 'ei oireilua', 'ei traumaa', 'ei peliä', 'ei roolia', 'ei mikään', 'none', 'no', 'n/a'],
  secure: ['turvallinen'], anxious: ['ahdistunut', 'ahdistunut-takertuva', 'takertuva'], avoidant: ['välttelevä'],
  disorganized: ['jäsentymätön', 'disorganisoitunut', 'organisoitumaton', 'disorganised'],
  positive: ['myönteinen', 'positiivinen'], negative: ['kielteinen', 'negatiivinen'], tragic: ['traaginen'], flat: ['tasainen', 'muuttumaton', 'staattinen'],
  passive_aggressive: ['passive-aggressive', 'passiivis aggressiivinen'],
  trauma_related: ['trauma-related', 'trauma related', 'traumaan liittyvä'],
  explorer: ['etsijä'], magician: ['taikuri', 'velho'], caregiver: ['huolehtija'], trickster: ['huijari'],
  return_with_elixir: ['return with the elixir', 'paluu eliksiirin kera'],
  ordinary_world: ['arkimaailma']
});

// One reverse table for every list: a folded word → its code
const WORD_TO_CODE = (() => {
  const map = new Map();
  const add = (word, code) => {
    const key = fold(word).replace(/[\s-]+/g, ' ');
    if (key && !map.has(key)) map.set(key, code);
  };
  for (const list of Object.values(CODES)) {
    for (const code of list) {
      add(code, code);
      add(code.replace(/_/g, ' '), code);
      if (own(PROFILE_LABELS, code)) add(PROFILE_LABELS[code], code);
      if (own(CODE_WORDS, code)) CODE_WORDS[code].forEach(word => add(word, code));
    }
  }
  return map;
})();

// ---------------------------------------------------------------------------
// Reading labelled lines
// ---------------------------------------------------------------------------

const THINK_BLOCK = /^\s*<(think|thinking|reasoning)>[\s\S]*?<\/\1>\s*/i;
const THINK_OPEN = /^\s*<(?:think|thinking|reasoning)>/i;
const FENCE_LINE = /^\s*(?:```|~~~)[\w-]*\s*$/;
// A line of dashes, stars or underlines, or a heading: it ends a value that runs over lines
const BREAK_LINE = /^\s*(?:(?:[-*_=]\s*){3,}|#{1,6}\s.*)$/;
const NO_VALUE = /^(?:[-–—‐]+|ei ole|ei|none|n\/a|ei mitään)\.?$/iu;
const QUOTES = /^[\s"”“„«»'’‘]+|[\s"”“„«»'’‘]+$/g;
// A field whose form asks for one sentence or one question, and the end of a sentence
const ONE_SENTENCE = /\byksi (?:virke|kysymys)\b/u;
const SENTENCE_END = /[.?!…]["”»’)]?$/u;

// The request layer removes reasoning in the main process; this is the second line
function stripReasoning(text) {
  let rest = text;
  while (THINK_BLOCK.test(rest)) rest = rest.replace(THINK_BLOCK, '');
  return THINK_OPEN.test(rest) ? '' : rest;
}

const labelKey = (label) => asText(label).toLocaleUpperCase('fi').replace(/[\s_]+/g, ' ').replace(/[‐–—]/g, '-').trim();
// The key a label is looked up by: its letters without spaces, underlines and dashes (`Tunne elämän epävakaus`,
// `TUNNE-ELÄMÄN EPÄVAKAUS` and `tunne-elämän_epävakaus` are one label)
const lookupKey = (label) => labelKey(label).replace(/[\s_-]+/g, '');
const labelPattern = (label) => labelKey(label)
  .split(' ')
  .map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/-/g, '[-‐–—\\s]?'))
  .join('[\\s_-]+');

// A line in the shape of a label the format does not know: a word or a few in capitals before a colon. Seen with the
// real model: `PROJEKTIOIT:` for `PROJEKTIOT:`, `ULKONÄKYMÄ:` for `ULKONÄKÖ:` (the P11 follow-up 3, app review A-03)
const LOOSE_LINE = /^\s*(?:(?:[-*•+]|\d{1,3}[.)])\s+)?(?:#{1,6}\s+)?[*_`]{0,3}\s*([A-ZÅÄÖÜ][A-ZÅÄÖÜ\s_-]{1,40}?)\s*[*_`]{0,3}\s*[:：]\s*[*_`]{0,3}\s*(.*)$/u;

// The edit distance of two keys (insertions, deletions, substitutions and the swap of two neighbours), or `limit + 1`
// as soon as it is surely over the limit
function editDistance(a, b, limit) {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let before = null;
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    let least = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + cost);
      if (before && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) value = Math.min(value, before[j - 2] + 1);
      row.push(value);
      least = Math.min(least, value);
    }
    if (least > limit) return limit + 1;
    before = previous;
    previous = row;
  }
  return previous[b.length];
}

// How far a label written in capitals may be from a known one and still be read as it: a long label two letters, a
// shorter one a letter, a label of four letters or fewer not at all
const nearLimit = (length) => (length >= 8 ? 2 : length >= 5 ? 1 : 0);

/**
 * A reader of one answer's lines. `fields`: [{ key, label, also?: string[], multiline?: boolean }].
 * A known label is read in any case. A label in capitals that the fields do not know is read as the one known label
 * it is nearest to, within nearLimit, when exactly one field's label is that near; else its line is nobody's (`unknown`)
 * and it ends a value that runs over lines, so a bent label never becomes words of the value before it.
 * @returns {(text: string) => {lines: Array<{key: string, value: string, block: number}>, unknown: string[], empty: boolean}}
 */
function lineReader(fields) {
  const keyOf = new Map();
  const multiline = new Set();
  const oneSentence = new Set();
  const labels = [];
  for (const field of fields) {
    for (const name of [field.label, ...(field.also || [])]) {
      keyOf.set(lookupKey(name), field.key);
      labels.push(labelKey(name));
    }
    if (field.multiline) multiline.add(field.key);
    if (field.multiline && ONE_SENTENCE.test(field.form || '')) oneSentence.add(field.key);
  }
  const names = Array.from(new Set(labels)).sort((a, b) => b.length - a.length).map(labelPattern).join('|');
  const LINE = new RegExp(`^\\s*(?:(?:[-*•+]|\\d{1,3}[.)])\\s+)?(?:#{1,6}\\s+)?[*_\`]{0,3}\\s*(${names})\\s*[*_\`]{0,3}\\s*[:：]\\s*[*_\`]{0,3}\\s*(.*)$`, 'iu');
  const known = Array.from(keyOf.entries());

  // The field of a label in capitals that is no known label: the one field whose label is nearest, within the limit
  const nearField = (label) => {
    const wanted = lookupKey(label);
    let best = Infinity;
    let found = new Set();
    for (const [name, key] of known) {
      const limit = nearLimit(Math.min(wanted.length, name.length));
      if (limit === 0) continue;
      const distance = editDistance(wanted, name, limit);
      if (distance > limit) continue;
      if (distance < best) {
        best = distance;
        found = new Set([key]);
      } else if (distance === best) {
        found.add(key);
      }
    }
    return found.size === 1 ? Array.from(found)[0] : null;
  };

  return (answerText) => {
    const text = stripReasoning(asText(answerText).replace(/\r\n?/g, '\n'));
    const lines = [];
    const unknown = [];
    if (!text.trim()) return { lines, unknown, empty: true };
    let open = null;
    let block = 0;
    for (const line of text.split('\n')) {
      let match = LINE.exec(line);
      let key = match ? keyOf.get(lookupKey(match[1])) : undefined;
      if (!match && (FENCE_LINE.test(line) || BREAK_LINE.test(line))) {
        open = null;
        continue;
      }
      if (!match) {
        const loose = LOOSE_LINE.exec(line);
        if (loose) {
          key = nearField(loose[1]);
          if (key === null) {
            unknown.push(labelKey(loose[1]));
            open = null;
            continue;
          }
          match = loose;
        }
      }
      if (match) {
        const value = match[2].replace(/[*_`]+\s*$/, '').trim();
        const row = { key, value, block };
        lines.push(row);
        open = multiline.has(key) ? row : null;
        continue;
      }
      if (!line.trim()) {
        if (open !== null || lines.length > 0) block += 1;
        open = null;
        continue;
      }
      // A value that runs over a line break. A value of one sentence that has ended takes no more: a line after it is
      // the model's own words (`Toivottavasti tästä on apua!`; the P11 follow-up 3, conformance review C-05)
      if (open && oneSentence.has(open.key) && SENTENCE_END.test(open.value)) open = null;
      if (open) open.value = `${open.value} ${line.trim()}`.trim();
    }
    return { lines, unknown, empty: false };
  };
}

// A list of one line: semicolons when there are any, else commas (a value of one sentence may hold a comma). In a list
// by commas the last two may be joined by a word, as a list is written: `a, b ja c` is three (conformance review C-07);
// `a ja b` alone stays one, as it may be one thing
function listOf(value, { semicolons = false } = {}) {
  const text = oneLine(value);
  if (!text || NO_VALUE.test(text)) return [];
  const bySemicolons = text.includes(';') || semicolons;
  const parts = bySemicolons ? text.split(/\s*;\s*/) : text.split(/\s*,\s*/);
  if (!bySemicolons && parts.length > 1) {
    const last = parts.pop();
    const joined = /^(.+?)\s+(?:ja|sekä|and|&)\s+(.+)$/iu.exec(last);
    if (joined) parts.push(joined[1], joined[2]);
    else parts.push(last);
  }
  return parts.map(part => part.replace(QUOTES, '').replace(/[.;]+$/, '').trim()).filter(part => part && !NO_VALUE.test(part));
}

// A free-text value: one line, without the quotation marks a model put around the whole
const textOf = (value) => {
  const text = oneLine(value);
  const quoted = /^["”“„«»](.*)["”“„«»]$/.exec(text);
  return (quoted ? quoted[1] : text).trim();
};

// ---------------------------------------------------------------------------
// Suunnittele hahmot
// ---------------------------------------------------------------------------

// The English words of a label are those a model asked to answer in English has written for it (the P11 follow-up 3,
// fix round 1: `MODELS`, `TASK`, `COUNTERWEIGHT`, `WEAKNESSES`, `RIVALRY`, `NOTICE` in a real answer)
const CAST_FIELDS = Object.freeze([
  { key: 'type', label: 'TYYPPI', also: ['HAHMOTYYPPI', 'TYPE', 'CHARACTER TYPE'],
    form: 'hahmotyypin numero <hahmotyypit>-luettelosta' },
  { key: 'archetypeFamily', label: 'ARKKITYYPPI', also: ['ARKKITYYPPIPERHE', 'ARCHETYPE', 'ARCHETYPAL FAMILY', 'ARCHETYPE FAMILY'],
    form: 'arkkityyppien perhe, johon hahmo kuuluu, yhdellä tai kahdella sanalla' },
  { key: 'examples', label: 'ESIKUVAT', also: ['ESIMERKIT', 'ESIMERKKEJÄ', 'EXAMPLES', 'REAL-WORLD EXAMPLES', 'MODELS', 'ROLE MODELS', 'REAL PEOPLE', 'INSPIRATIONS'],
    form: 'kolmesta neljään todellista ihmistä (historian henkilöitä, kirjailijoita tai muita), joissa on jotain tästä hahmosta, pilkuilla erotettuina' },
  { key: 'functionInStory', label: 'TEHTÄVÄ', also: ['TEHTÄVÄ TARINASSA', 'ROOLI TARINASSA', 'FUNCTION', 'FUNCTION IN STORY', 'TASK', 'ROLE', 'ROLE IN THE STORY', 'ROLE IN STORY', 'PURPOSE'], multiline: true,
    form: 'mikä hahmon tehtävä tarinassa on, yksi virke' },
  { key: 'balances', label: 'VASTAPAINO', also: ['VASTAPARI', 'TASAPAINOTTAA', 'BALANCES', 'BALANCE', 'COUNTERWEIGHT', 'COUNTERBALANCE', 'COUNTERPART', 'FOIL'], multiline: true,
    form: 'kuka tai mikä tasapainottaa hahmoa ja millä tavalla, yksi virke' },
  { key: 'flaws', label: 'HEIKKOUDET', also: ['HEIKKOUS', 'FLAWS', 'POTENTIAL FLAWS', 'FLAW', 'WEAKNESSES', 'WEAKNESS'], multiline: true,
    form: 'hahmon mahdolliset heikkoudet, yksi virke' }
]);

// The lines about the cast as a whole after the suggestions; each may come many times, or not at all
const CAST_WHOLE_FIELDS = Object.freeze([
  { key: 'conflict', label: 'RISTIRIITA', also: ['RISTIRIIDAT', 'CONFLICT', 'CONFLICTS', 'TENSION', 'TENSIONS', 'RIVALRY'], multiline: true,
    form: 'keskeinen jännite tai ristiriita hahmojen välillä, yksi virke' },
  { key: 'triangle', label: 'KOLMIO', also: ['KOLMIODRAAMA', 'TRIANGLE'], multiline: true,
    form: 'kolmen hahmon asetelma muodossa nimi; hahmotyyppien numerot pilkuilla erotettuina; mitä asetelmassa tapahtuu' },
  { key: 'warning', label: 'HUOMIO', also: ['HUOMIOT', 'VAROITUS', 'WARNING', 'WARNINGS', 'NOTICE', 'NOTE', 'NOTES', 'REMARK', 'REMARKS', 'OBSERVATION', 'GAP', 'RISK'], multiline: true,
    form: 'puute tai riski, jonka huomaat henkilögalleriassa kokonaisuutena, yksi virke' }
]);

const readCastLines = lineReader([...CAST_FIELDS, ...CAST_WHOLE_FIELDS]);

// The typed type a TYYPPI line names: its number in the list (`2`, `2.`, `2. Nuori idealisti`), the type's own words,
// or the words it begins with. Unknown: the line's words as they are (app.js then takes the suggestion by its place)
function typeOf(value, types) {
  const list = Array.isArray(types) ? types.map(asText) : [];
  const text = oneLine(value).replace(QUOTES, '');
  const number = /^(?:(?:hahmotyyppi|tyyppi|type)\s*)?(\d{1,2})(?![\d])/iu.exec(text);
  if (number) {
    const index = Number(number[1]) - 1;
    if (index >= 0 && index < list.length) return list[index];
  }
  const words = fold(text.replace(/^\d{1,2}[.)]?\s*/, ''));
  if (!words) return text;
  const same = list.find(type => fold(type) === words);
  if (same !== undefined) return same;
  const begun = list.filter(type => fold(type).startsWith(words) || words.startsWith(fold(type)));
  return begun.length === 1 ? begun[0] : text.replace(/^\d{1,2}[.)]?\s*/, '');
}

// `nimi; 1, 2, 3; mitä tapahtuu` → { name, members, dynamic }; numbers become the types they stand for
function triangleOf(value, types) {
  const parts = oneLine(value).split(/\s*;\s*/);
  const name = (parts[0] || '').replace(QUOTES, '');
  const members = parts.length > 1 ? listOf(parts[1]).map(member => (/^\d{1,2}$/.test(member) ? typeOf(member, types) : member)) : [];
  const dynamic = parts.slice(2).join('; ').trim();
  return { name, members, dynamic };
}

/**
 * Suunnittele hahmot's answer as the object the JSON path gave. A TYYPPI line opens a suggestion, and so does a
 * field that the open suggestion has already; a suggestion with nothing but its type is no suggestion.
 * @param {string} text the model's answer
 * @param {string[]} types the typed types, in the order the request numbered them
 */
function parseCastAnswer(text, types) {
  const read = readCastLines(text);
  const out = { suggestions: [], dynamics: { conflicts: [], triangles: [] }, warnings: [], format: 'ok' };
  if (read.empty) return { ...out, format: 'empty' };
  let current = null;
  const all = [];
  for (const { key, value } of read.lines) {
    if (key === 'conflict') {
      const line = textOf(value);
      if (line && !NO_VALUE.test(line)) out.dynamics.conflicts.push(line);
      continue;
    }
    if (key === 'warning') {
      const line = textOf(value);
      if (line && !NO_VALUE.test(line)) out.warnings.push(line);
      continue;
    }
    if (key === 'triangle') {
      const triangle = triangleOf(value, types);
      if (triangle.name) out.dynamics.triangles.push(triangle);
      continue;
    }
    if (!current || own(current, key)) {
      current = {};
      all.push(current);
    }
    current[key] = value;
  }
  for (const raw of all) {
    const suggestion = {
      type: own(raw, 'type') ? typeOf(raw.type, types) : '',
      archetypeFamily: textOf(raw.archetypeFamily).replace(/\.$/, ''),
      examples: listOf(raw.examples),
      functionInStory: textOf(raw.functionInStory),
      balances: textOf(raw.balances),
      flaws: textOf(raw.flaws)
    };
    const filled = suggestion.archetypeFamily || suggestion.examples.length > 0 || suggestion.functionInStory || suggestion.flaws || suggestion.balances;
    if (filled) out.suggestions.push(suggestion);
  }
  if (out.suggestions.length === 0) out.format = 'unparsed';
  return out;
}

// ---------------------------------------------------------------------------
// Uusi hahmo: the questions
// ---------------------------------------------------------------------------

const MAX_QUESTIONS = 7;

// The categories as the app stores them (app.js questionCategory shows them in Finnish), and the words read as each
const QUESTION_TOPICS = Object.freeze([
  { code: 'motivation', word: 'motivaatio', also: ['motivation', 'motiivi', 'motiivit', 'ydinmotivaatio', 'core motivation'] },
  { code: 'shadow', word: 'varjo', also: ['shadow', 'varjopuoli', 'varjopuolet', 'shadow aspects', 'varjominä'] },
  { code: 'relationships', word: 'ihmissuhteet', also: ['relationships', 'ihmissuhde', 'suhteet', 'relationship'] },
  { code: 'voice', word: 'ääni', also: ['voice', 'puhetapa', 'puhe', 'ääni ja eleet', 'voice & mannerisms', 'voice and mannerisms', 'maneerit'] },
  { code: 'arc', word: 'kehityskaari', also: ['arc', 'kaari', 'transformation arc', 'transformation', 'character arc', 'muutos', 'kehitys'] }
]);
const TOPIC_OF = new Map();
for (const topic of QUESTION_TOPICS) for (const word of [topic.code, topic.word, ...topic.also]) TOPIC_OF.set(fold(word), topic.code);

const QUESTION_FIELDS = Object.freeze([
  { key: 'category', label: 'AIHE', also: ['KATEGORIA', 'LUOKKA', 'TOPIC', 'CATEGORY', 'THEME'],
    form: `yksi sanoista ${QUESTION_TOPICS.slice(0, -1).map(topic => topic.word).join(', ')} tai ${QUESTION_TOPICS[QUESTION_TOPICS.length - 1].word}` },
  { key: 'question', label: 'KYSYMYS', also: ['QUESTION'], multiline: true,
    form: 'yksi kysymys, joka koskee tätä hahmoa ja päättyy kysymysmerkkiin' }
]);
const readQuestionLines = lineReader(QUESTION_FIELDS);

function topicOf(value) {
  const word = fold(value).replace(/^[\s"”“'(]+|[\s"”“').!:]+$/g, '');
  if (!word) return '';
  if (TOPIC_OF.has(word)) return TOPIC_OF.get(word);
  const first = word.split(/[\s,/(]+/)[0];
  return TOPIC_OF.has(first) ? TOPIC_OF.get(first) : oneLine(value);
}

/**
 * Uusi hahmo's questions: each AIHE with its KYSYMYS (in either order), at most seven, numbered from 1.
 * A question without its topic has an empty category; a topic without a question is nothing.
 */
// A topic written as its own line (`MOTIVAATIO`, `**Varjo**`) or as the label of its question (`VARJO: Mitä hän salaa?`):
// seen with the real model, which wrote the topic in place of the line `AIHE: …`. Read as AIHE (and KYSYMYS)
const TOPIC_LINE = /^\s*(?:(?:[-*•+]|\d{1,2}[.)])\s+)?(?:#{1,6}\s+)?[*_]{0,3}\s*([^:：*_\n]{2,40}?)\s*[*_]{0,3}\s*(?:[:：.]\s*[*_]{0,3}\s*(.*))?$/u;
function topicLines(text) {
  return asText(text).replace(/\r\n?/g, '\n').split('\n').map((line) => {
    const match = TOPIC_LINE.exec(line);
    if (!match) return line;
    const code = TOPIC_OF.get(fold(match[1]));
    if (!code) return line;
    const rest = asText(match[2]).replace(/[*_]+$/, '').trim();
    return rest ? `AIHE: ${match[1].trim()}\nKYSYMYS: ${rest}` : `AIHE: ${match[1].trim()}`;
  }).join('\n');
}

// At most MAX_QUESTIONS, in the answer's order. When there are more, the first question of each topic is kept before
// a second one of another: the rules ask for every topic, and a cut at seven dropped the only kehityskaari question
// of a real answer of eight (the P11 follow-up 3, verify N-3)
const TOPIC_CODES = new Set(QUESTION_TOPICS.map(topic => topic.code));
function keepQuestions(asked) {
  if (asked.length <= MAX_QUESTIONS) return asked;
  const keep = new Set();
  const topics = new Set();
  asked.forEach((record, index) => {
    if (TOPIC_CODES.has(record.category) && !topics.has(record.category)) {
      topics.add(record.category);
      keep.add(index);
    }
  });
  for (let index = 0; index < asked.length && keep.size < MAX_QUESTIONS; index += 1) keep.add(index);
  return asked.filter((_, index) => keep.has(index)).slice(0, MAX_QUESTIONS);
}

function parseQuestionsAnswer(text) {
  const read = readQuestionLines(topicLines(text));
  if (read.empty) return { questions: [], format: 'empty' };
  const records = [];
  let current = null;
  let block = -1;
  for (const { key, value, block: at } of read.lines) {
    // A field the open question has already, or a blank line after its question, opens the next one
    if (!current || own(current, key) || (at !== block && own(current, 'question'))) {
      current = {};
      records.push(current);
    }
    block = at;
    current[key] = value;
  }
  let asked = records
    .map(record => ({ category: topicOf(record.category), question: textOf(record.question).replace(/^\d{1,2}[.)]\s*/, '') }))
    .filter(record => record.question !== '' && !NO_VALUE.test(record.question));
  // No KYSYMYS line at all: a numbered or bulleted list of questions is read as the questions, without topics
  if (!read.lines.some(line => line.key === 'question')) {
    asked = stripReasoning(asText(text).replace(/\r\n?/g, '\n')).split('\n')
      .map(line => line.trim().replace(/[*_]+$/, ''))
      .filter(line => /^(?:[-*•+]|\d{1,2}[.)])\s+\S/.test(line) && /\?["”»)]?$/.test(line))
      .map(line => ({ category: '', question: textOf(line.replace(/^(?:[-*•+]|\d{1,2}[.)])\s+/, '').replace(/^[*_]+|[*_]+$/g, '')) }));
  }
  const questions = keepQuestions(asked)
    .map((record, index) => ({ id: index + 1, category: record.category, question: record.question }));
  return { questions, format: questions.length > 0 ? 'ok' : 'unparsed' };
}

// ---------------------------------------------------------------------------
// Uusi hahmo: the profile
// ---------------------------------------------------------------------------

const SHARE_FORM = 'luku 0–1';
const SINGLE_LINE = Object.freeze(['name', 'occupation', 'psychology.mbti', 'psychology.enneagram']);
const codeForm = (list) => `${list.slice(0, -1).join(', ')} tai ${list[list.length - 1]}`;

/**
 * The profile's lines in the order the prompt asks for them. `path` is where the value goes in the JSON path's
 * object; `kind`: text, age, share (0–1), code (one of `codes`), codes (several), list, beliefs (a list by
 * semicolons), lines (the line may come several times). An answer is whole when every line has its value: the lines of
 * a trauma only beside a trauma, the game's pattern only beside a game (profileNeeds); else it is incomplete and is
 * neither shown nor saved (the P11 follow-up 3, conformance review C-01).
 */
const PROFILE_FIELDS = Object.freeze([
  { label: 'NIMI', also: ['NAME', 'HAHMON NIMI'], path: 'name', kind: 'text', form: 'hahmon etu- ja sukunimi' },
  { label: 'IKÄ', also: ['AGE'], path: 'age', kind: 'age', form: 'ikä vuosina, pelkkä luku' },
  { label: 'AMMATTI', also: ['OCCUPATION', 'PROFESSION'], path: 'occupation', kind: 'text', form: 'ammatti tai asema' },
  { label: 'KUVAUS', also: ['DESCRIPTION'], path: 'description', kind: 'text', form: 'kuka hahmo on, yksi tai kaksi virkettä' },
  { label: 'TAUSTA', also: ['BACKGROUND', 'TAUSTATARINA', 'BACKSTORY'], path: 'background', kind: 'text', form: 'hahmon tausta, kaksi tai kolme virkettä' },
  // ULKONÄKYMÄ: seen with the real model in an English project (the P11 follow-up 3)
  { label: 'ULKONÄKÖ', also: ['APPEARANCE', 'ULKONÄKYMÄ', 'ULKOASU', 'ULKOMUOTO'], path: 'appearance', kind: 'text', form: 'miltä hahmo näyttää, yksi tai kaksi virkettä' },
  { label: 'AVOIMUUS', also: ['OPENNESS'], path: 'psychological.bigFive.openness', kind: 'share', form: SHARE_FORM },
  { label: 'TUNNOLLISUUS', also: ['CONSCIENTIOUSNESS'], path: 'psychological.bigFive.conscientiousness', kind: 'share', form: SHARE_FORM },
  { label: 'ULOSPÄINSUUNTAUTUNEISUUS', also: ['EXTRAVERSION', 'EXTROVERSION', 'ULOSPÄINSUUNTAUTUMINEN'], path: 'psychological.bigFive.extraversion', kind: 'share', form: SHARE_FORM },
  { label: 'SOVINNOLLISUUS', also: ['AGREEABLENESS'], path: 'psychological.bigFive.agreeableness', kind: 'share', form: SHARE_FORM },
  { label: 'TUNNE-ELÄMÄN EPÄVAKAUS', also: ['NEUROOTTISUUS', 'NEUROTICISM', 'EPÄVAKAUS', 'EMOTIONAL INSTABILITY'], path: 'psychological.bigFive.neuroticism', kind: 'share', form: SHARE_FORM },
  { label: 'OIREILU', also: ['PSYYKKINEN OIREILU', 'DSM', 'DSM CATEGORY', 'DSM-LUOKKA', 'SYMPTOMS', 'DISORDER'], path: 'psychological.dsmCategory', kind: 'code', codes: CODES.dsm },
  { label: 'KUOLEMANPELKO', also: ['DEATH ANXIETY', 'KUOLEMANAHDISTUS', 'FEAR OF DEATH'], path: 'psychological.existentialTerror.deathAnxiety', kind: 'share', form: SHARE_FORM },
  { label: 'SELVIYTYMISKEINO', also: ['COPING MECHANISM', 'COPING'], path: 'psychological.existentialTerror.copingMechanism', kind: 'code', codes: CODES.coping },
  { label: 'TRAUMA', also: ['TRAUMAN LAJI', 'TRAUMA TYPE'], path: 'psychological.trauma.type', kind: 'code', codes: CODES.trauma },
  { label: 'TRAUMAN VAKAVUUS', also: ['TRAUMA SEVERITY', 'SEVERITY'], path: 'psychological.trauma.severity', kind: 'share',
    form: `${SHARE_FORM}; jätä rivi pois, jos traumaa ei ole` },
  { label: 'LAUKAISIJAT', also: ['TRIGGER WORDS', 'TRIGGERS', 'TRAUMAN LAUKAISIJAT', 'TRAUMA TRIGGERS'], path: 'psychological.trauma.triggerWords', kind: 'list',
    form: 'sanat tai asiat, jotka herättävät trauman, pilkuilla erotettuina; jätä rivi pois, jos traumaa ei ole' },
  { label: 'TRAUMAN KÄSITTELY', also: ['COPING STRATEGY', 'SELVIYTYMISSTRATEGIA', 'TRAUMA COPING', 'TRAUMA HANDLING'], path: 'psychological.trauma.copingStrategy', kind: 'text',
    form: 'miten hahmo selviää traumastaan, yksi virke; jätä rivi pois, jos traumaa ei ole' },
  { label: 'YDINUSKOMUKSET', also: ['CORE BELIEFS', 'USKOMUKSET'], path: 'psychological.beliefSystem.core_beliefs', kind: 'beliefs',
    form: 'kaksi tai kolme hahmon perususkomusta hahmon omin sanoin, puolipisteillä erotettuina' },
  { label: 'ARVOT', also: ['VALUES'], path: 'psychological.beliefSystem.values', kind: 'list', form: 'kolme hahmolle tärkeää arvoa, pilkuilla erotettuina' },
  { label: 'MAAILMANKUVA', also: ['WORLDVIEW'], path: 'psychological.beliefSystem.worldview', kind: 'code', codes: CODES.worldview },
  { label: 'MINÄTILA VANHEMPI', also: ['VANHEMPI', 'PARENT', 'EGO STATE PARENT', 'PARENT EGO STATE'], path: 'transactional.egoStates.parent', kind: 'share', form: SHARE_FORM },
  { label: 'MINÄTILA AIKUINEN', also: ['AIKUINEN', 'ADULT', 'EGO STATE ADULT', 'ADULT EGO STATE'], path: 'transactional.egoStates.adult', kind: 'share', form: SHARE_FORM },
  { label: 'MINÄTILA LAPSI', also: ['LAPSI', 'CHILD', 'EGO STATE CHILD', 'CHILD EGO STATE'], path: 'transactional.egoStates.child', kind: 'share',
    form: `${SHARE_FORM}; kolmen minätilan summa on 1` },
  { label: 'HALLITSEVA MINÄTILA', also: ['DOMINANT EGO STATE', 'DOMINANT STATE'], path: 'transactional.dominantState', kind: 'code', codes: CODES.egoState },
  { label: 'DRAAMAKOLMIO', also: ['SOCIAL GAME', 'GAME', 'DRAMA TRIANGLE', 'ROOLI DRAAMAKOLMIOSSA'], path: 'transactional.socialGame.game', kind: 'code', codes: CODES.game },
  { label: 'PELIN KUVIO', also: ['PATTERN', 'GAME PATTERN', 'KUVIO'], path: 'transactional.socialGame.pattern', kind: 'text',
    form: 'miten rooli näkyy hahmon toiminnassa, yksi virke; jätä rivi pois, jos rooli on none' },
  { label: 'VIESTINTÄTYYLI', also: ['COMMUNICATION STYLE', 'COMMUNICATION'], path: 'transactional.communicationStyle', kind: 'code', codes: CODES.communication },
  { label: 'KIINTYMYSSUHDE', also: ['KIINTYMYSTYYLI', 'ATTACHMENT STYLE', 'ATTACHMENT'], path: 'transactional.attachmentStyle', kind: 'code', codes: CODES.attachment },
  { label: 'ARKKITYYPPI', also: ['PÄÄARKKITYYPPI', 'PRIMARY ARCHETYPE', 'ARCHETYPE'], path: 'archetypal.primaryArchetype', kind: 'code', codes: CODES.archetype },
  { label: 'TOISSIJAISET ARKKITYYPIT', also: ['TOISSIJAISET', 'SECONDARY ARCHETYPES'], path: 'archetypal.secondaryArchetypes', kind: 'codes', codes: CODES.archetype,
    form: 'yksi tai kaksi ARKKITYYPPI-rivin vaihtoehdoista, pilkuilla erotettuina' },
  { label: 'SANKARIN MATKA', also: ['MYTHIC JOURNEY', 'JOURNEY STAGE', 'MATKAN VAIHE', 'HERO JOURNEY', "HERO'S JOURNEY"], path: 'archetypal.mythicJourney.stage', kind: 'code', codes: CODES.journey },
  { label: 'MATKAN EDISTYMINEN', also: ['JOURNEY COMPLETION', 'COMPLETION', 'JOURNEY PROGRESS'], path: 'archetypal.mythicJourney.completion', kind: 'share', form: SHARE_FORM },
  { label: 'SYMBOLIT', also: ['SYMBOLS'], path: 'archetypal.symbols', kind: 'list', form: 'hahmoon liittyvät symbolit, pilkuilla erotettuina' },
  { label: 'TUKAHDUTETUT PIIRTEET', also: ['SUPPRESSED TRAITS'], path: 'archetypal.shadowWork.suppressedTraits', kind: 'list',
    form: 'piirteet, joita hahmo tukahduttaa itsessään, pilkuilla erotettuina' },
  { label: 'PROJEKTIOT', also: ['PROJECTIONS'], path: 'archetypal.shadowWork.projections', kind: 'list',
    form: 'mitä hahmo näkee muissa omien tukahdutettujen piirteidensä sijaan, pilkuilla erotettuina' },
  { label: 'MBTI', also: ['MBTI-TYYPPI', 'MYERS-BRIGGS'], path: 'psychology.mbti', kind: 'text', form: 'hahmon MBTI-tyyppi neljällä kirjaimella' },
  { label: 'ENNEAGRAMMI', also: ['ENNEAGRAM'], path: 'psychology.enneagram', kind: 'text', form: 'hahmon enneagrammityyppi ja sen siipi' },
  { label: 'PIIRTEET', also: ['TRAITS', 'LUONTEENPIIRTEET', 'PERSONALITY TRAITS'], path: 'psychology.traits', kind: 'list', form: 'kolme luonteenpiirrettä, pilkuilla erotettuina' },
  { label: 'SALAA', also: ['HIDDEN', 'KÄTKEE', 'HIDES', 'SECRET'], path: 'shadow.hidden', kind: 'text', form: 'mitä hahmo kätkee muilta, yksi virke' },
  { label: 'PELKO', also: ['FEAR', 'SYVIN PELKO', 'DEEPEST FEAR'], path: 'shadow.fear', kind: 'text', form: 'hahmon syvin pelko, yksi virke' },
  { label: 'SALAINEN TOIVE', also: ['DESIRE', 'SECRET DESIRE', 'TOIVE', 'SECRET WISH'], path: 'shadow.desire', kind: 'text', form: 'mitä hahmo salaa toivoo, yksi virke' },
  { label: 'PUHETYYLI', also: ['VOICE', 'SPEECH', 'SPEECH PATTERNS', 'PUHETAPA', 'SPEECH STYLE', 'SPEAKING STYLE'], path: 'voice.style', kind: 'text', form: 'miten hahmo puhuu, yksi tai kaksi virkettä' },
  { label: 'REPLIIKKI', also: ['REPLIIKIT', 'EXAMPLE LINE', 'LINE', 'ESIMERKKIREPLIIKKI', 'QUOTE', 'DIALOGUE LINE', 'SAMPLE LINE'], path: 'voice.examples', kind: 'lines',
    form: 'hahmon oma repliikki; kirjoita tämä rivi kolme kertaa, joka kerta eri repliikki' },
  { label: 'ALKUTILA', also: ['BEGINNING', 'ALKU', 'START', 'STARTING POINT', 'STARTING STATE'], path: 'characterArc.beginning', kind: 'text', form: 'millainen hahmo on tarinan alussa, yksi virke' },
  { label: 'KÄÄNNE', also: ['CATALYST', 'KATALYYTTI', 'TURNING POINT'], path: 'characterArc.catalyst', kind: 'text', form: 'mikä muuttaa hahmoa, yksi virke' },
  { label: 'LOPPUTILA', also: ['END', 'END STATE', 'LOPPU', 'ENDING'], path: 'characterArc.end', kind: 'text', form: 'millainen hahmo on lopussa, yksi virke' },
  { label: 'MUUTOS', also: ['TRANSFORMATION TYPE', 'MUUTOKSEN SUUNTA', 'TRANSFORMATION', 'CHANGE'], path: 'characterArc.transformationType', kind: 'code', codes: CODES.transformation }
].map(field => Object.freeze({
  ...field,
  key: field.path,
  form: field.form || codeForm(field.codes),
  // A value of sentences may run over a line break; a name, a title or a type stands on its line
  multiline: (field.kind === 'text' && !SINGLE_LINE.includes(field.path)) || field.kind === 'beliefs'
})));

const readProfileLines = lineReader(PROFILE_FIELDS);
const FIELD_BY_KEY = new Map(PROFILE_FIELDS.map(field => [field.key, field]));
const TRAUMA_DETAILS = Object.freeze(['psychological.trauma.severity', 'psychological.trauma.triggerWords', 'psychological.trauma.copingStrategy']);

/**
 * Whether a whole profile has this line: every line does, except the three lines of a trauma when there is none (or
 * its line is missing) and the game's pattern when the role in the drama triangle is none (or missing). `data` is the
 * object read so far.
 */
function profileNeeds(field, data) {
  const psychological = isRecord(data) && isRecord(data.psychological) ? data.psychological : {};
  const transactional = isRecord(data) && isRecord(data.transactional) ? data.transactional : {};
  if (TRAUMA_DETAILS.includes(field.path)) return isRecord(psychological.trauma) && psychological.trauma.type !== 'none';
  if (field.path === 'transactional.socialGame.pattern') {
    const game = isRecord(transactional.socialGame) ? transactional.socialGame.game : undefined;
    return typeof game === 'string' && game !== '' && game !== 'none';
  }
  return true;
}
// The lines of a profile with no trauma and no game: what an answer without a single line lacks
const ALWAYS_NEEDED = Object.freeze(PROFILE_FIELDS.filter(field => profileNeeds(field, {})).map(field => field.label));

// A share 0–1 from `0.7`, `0,7`, `70 %`, `70`, `7/10`, `1/3`, `7` (a whole number from 2 to 9 is on a scale of ten:
// nobody writes 7 for 7 %; conformance review C-07); null when there is no number
function shareOf(value) {
  const text = oneLine(value);
  const fraction = /(\d+(?:[.,]\d+)?)\s*\/\s*(\d+(?:[.,]\d+)?)/.exec(text);
  if (fraction) {
    const over = Number(fraction[2].replace(',', '.'));
    const share = Number(fraction[1].replace(',', '.')) / over;
    return over > 0 && Number.isFinite(share) && share >= 0 && share <= 1 ? Math.round(share * 100) / 100 : null;
  }
  const match = /(-?\d+(?:[.,]\d+)?)\s*(%)?/.exec(text);
  if (!match) return null;
  let number = Number(match[1].replace(',', '.'));
  if (!Number.isFinite(number)) return null;
  if (match[2]) number /= 100;
  else if (Number.isInteger(number) && number >= 2 && number <= 9) number /= 10;
  else if (number > 1 && number <= 100) number /= 100;
  if (number < 0 || number > 1) return null;
  return Math.round(number * 100) / 100;
}

// `45`, `noin 45`, `45 vuotta`, `45-vuotias`, `45 years old` → 45; other words as written
function ageOf(value) {
  const text = oneLine(value).replace(/\.$/, '');
  const match = /^(?:noin|n\.|about|around|approximately|ca\.?)?\s*(\d{1,3})\s*(?:v\.?|vuotta|vuotias|-vuotias|vuoden|years?(?:\s+old)?|yrs?|y\.?o\.?)?$/iu.exec(text);
  return match ? Number(match[1]) : (text || null);
}

// One code of a closed list from what the model wrote: the code, its words (PROFILE_LABELS, CODE_WORDS), or the code
// the value begins with (`sage – viisas`). A word that is none of these is kept as written
function codeOf(value, codes) {
  const raw = oneLine(value).replace(QUOTES, '').replace(/[.!]+$/, '');
  if (!raw) return null;
  const key = fold(raw).replace(/[\s-]+/g, ' ');
  const known = (word) => {
    const code = WORD_TO_CODE.get(word);
    return code && codes.includes(code) ? code : null;
  };
  if (known(key)) return known(key);
  const underscored = key.replace(/ /g, '_');
  if (codes.includes(underscored)) return underscored;
  // The first words before a dash, a bracket, a slash or a comma: `sage (viisas)`, `adult – aikuinen`
  const head = key.split(/\s*[–—(/,:;]\s*|\s+-\s+/)[0].trim();
  if (head && known(head)) return known(head);
  if (head && codes.includes(head.replace(/ /g, '_'))) return head.replace(/ /g, '_');
  return raw;
}

function setPath(target, path, value) {
  const keys = path.split('.');
  let node = target;
  for (const key of keys.slice(0, -1)) {
    if (!isRecord(node[key])) node[key] = {};
    node = node[key];
  }
  node[keys[keys.length - 1]] = value;
}

/**
 * Uusi hahmo's profile as the object the JSON path gave (CharacterGenerator's format): the four layers, the
 * legacy fields. Trauma `none` is `trauma: null`, as the old format had it; the lines of the trauma's severity,
 * triggers and coping are kept only beside a trauma. `missing` names, by their labels in the format, the lines a whole
 * profile has (profileNeeds) and this answer lacks or gave no usable value for (`NIMI: -`, `AVOIMUUS: korkea`): one is
 * enough to make the answer `incomplete`, so a new character is stored in the shape of an old one or not at all.
 * @returns {{data: object|null, missing: string[], format: 'ok'|'empty'|'unparsed'|'incomplete'}}
 */
function parseProfileAnswer(text) {
  const read = readProfileLines(text);
  if (read.empty) return { data: null, missing: ALWAYS_NEEDED.slice(), format: 'empty' };
  const values = new Map();
  for (const { key, value } of read.lines) {
    const field = FIELD_BY_KEY.get(key);
    if (field.kind === 'lines') {
      const line = textOf(value).replace(/^[-–—]\s*/, '').replace(QUOTES, '');
      if (line && !NO_VALUE.test(line)) values.set(key, [...(values.get(key) || []), line]);
      continue;
    }
    // The first line of each field counts; a second one is a repeat
    if (!values.has(key)) values.set(key, value);
  }

  const data = {};
  // The lines whose value was read into the object
  const filled = new Set();
  for (const field of PROFILE_FIELDS) {
    if (!values.has(field.key)) continue;
    const raw = values.get(field.key);
    let value;
    if (field.kind === 'text') value = textOf(raw) || null;
    else if (field.kind === 'age') value = ageOf(raw);
    else if (field.kind === 'share') value = shareOf(raw);
    else if (field.kind === 'code') value = codeOf(raw, field.codes);
    else if (field.kind === 'codes') value = listOf(oneLine(raw).replace(/\s+(?:ja|and|tai|or)\s+/giu, ', ')).map(item => codeOf(item, field.codes)).filter(Boolean);
    else if (field.kind === 'list') value = listOf(raw);
    else if (field.kind === 'beliefs') value = listOf(raw, { semicolons: true });
    else if (field.kind === 'lines') value = raw.slice(0, 5);
    if (value === null || value === undefined || value === '') continue;
    // `NIMI: -` is no name, as `KUVAUS: ei ole` is no description (conformance review C-06)
    if (field.kind === 'text' && NO_VALUE.test(value)) continue;
    if (TRAUMA_DETAILS.includes(field.path)) continue;
    if (field.path === 'name') value = String(value).replace(QUOTES, '').replace(/\.$/, '');
    if (value === '') continue;
    setPath(data, field.path, value);
    filled.add(field.key);
  }

  // The trauma: none is null; a trauma takes its severity, triggers and coping
  if (isRecord(data.psychological) && isRecord(data.psychological.trauma)) {
    if (data.psychological.trauma.type === 'none') {
      data.psychological.trauma = null;
    } else {
      for (const [label, name] of [['psychological.trauma.severity', 'severity'], ['psychological.trauma.triggerWords', 'triggerWords'], ['psychological.trauma.copingStrategy', 'copingStrategy']]) {
        if (!values.has(label)) continue;
        const field = FIELD_BY_KEY.get(label);
        const raw = values.get(label);
        const value = field.kind === 'share' ? shareOf(raw) : field.kind === 'list' ? listOf(raw) : textOf(raw);
        if (value === null || value === '' || (Array.isArray(value) && value.length === 0)) continue;
        if (field.kind === 'text' && NO_VALUE.test(value)) continue;
        data.psychological.trauma[name] = value;
        filled.add(label);
      }
    }
  }

  if (Object.keys(data).length === 0) return { data: null, missing: ALWAYS_NEEDED.slice(), format: 'unparsed' };
  const missing = PROFILE_FIELDS.filter(field => profileNeeds(field, data) && !filled.has(field.key)).map(field => field.label);
  return { data, missing, format: missing.length === 0 ? 'ok' : 'incomplete' };
}

/** One format line of a field: `LABEL: what the value is`. */
const formatLine = (field) => `${field.label}: ${field.form}`;

module.exports = {
  PROFILE_LABELS, CODES, CAST_FIELDS, CAST_WHOLE_FIELDS, QUESTION_FIELDS, QUESTION_TOPICS, PROFILE_FIELDS,
  MAX_QUESTIONS, profileNeeds,
  parseCastAnswer, parseQuestionsAnswer, parseProfileAnswer, formatLine
};
