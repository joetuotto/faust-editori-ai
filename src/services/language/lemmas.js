/**
 * Voikko's base forms as a lookup table (long-manuscript stage P6)
 *
 * Finnish inflects the stem of a word: Pekka → Pekan, Pekalle; talo → talossa, taloon; katu → kadulla. The
 * matcher of mentions (src/editor/termMatch.js) allows any ending after the typed part of a word, so it finds
 * Pekkaa and misses Pekan. When Voikko is installed, its analysis says which base forms a word form can have,
 * and a term then matches a word when the two share a base form.
 *
 * A lemma table is a Map from a word form, in lower case, to the base forms Voikko gives it, written as Voikko
 * writes them: a name has its capital (Onni), a common word has none (onni). That is what tells the name Onni
 * from the luck of "Onnen hetki", and the name Anna from the verb of "annoin" (fix round 1 of the stage, A-03
 * and A-07). A word Voikko was asked about and does not know has an empty list; a word it was never asked about
 * is not in the table. For both the caller falls back to the prefix rule (matchLemma answers null).
 *
 * The tables are memory only: nothing of them is written to a project file. Voikko runs on this machine and
 * is no model, so the text of a chapter marked "Ei tekoälylle" is analysed like any other.
 *
 * Pure functions, no DOM and no Voikko here: the analysis arrives as data (test/services/lemmas.test.js). The
 * renderer service that asks for it is lemmaCache.js.
 */

// The combining marks a decomposed letter carries (termMatch.js has the same ranges)
const MARK = '\\u0300-\\u036F\\u1AB0-\\u1AFF\\u1DC0-\\u1DFF\\u20D0-\\u20FF\\uFE20-\\uFE2F';

// A word as the matcher of mentions reads one: letters, digits and apostrophes, and a colon ending (EU:n). It
// begins and ends with a letter or a digit, so a quotation mark around a name is not part of it. A hyphen
// parts two words (Marja-Liisa is Marja and Liisa), as it does for the matcher.
const WORD_SOURCE = `[\\p{L}\\p{N}](?:[\\p{L}\\p{N}${MARK}'’]*[\\p{L}\\p{N}${MARK}])?(?::[\\p{L}${MARK}]+)?`;
const WORD = new RegExp(WORD_SOURCE, 'gu');
const HAS_LETTER = /\p{L}/u;
const EDGE_APOSTROPHES = /^['’]+|['’]+$/g;

// Voikko reads one word per line and cuts a line at 200 characters (utils/voikko.js); nothing that long is a word
const MAX_WORD_CHARS = 100;

const asText = (value) => (typeof value === 'string' ? value : '');
const fold = (text) => text.toLocaleLowerCase('fi');
// Written with a capital: a name as Voikko gives it, a word that opens a sentence, a name in the text
const isCapital = (word) => {
  const first = word.charAt(0);
  return first !== '' && first !== fold(first);
};

// What may stand between the end of a sentence and its first word: spaces, quotation marks, an opening bracket,
// the dash of a line of dialogue, the markers of emphasis and of a heading
const BEFORE_A_WORD = /[\s"”“»«'’‘(\[{_*~#>–—-]/u;
// A word after one of these goes on with its sentence
const INSIDE_A_SENTENCE = /[\p{L}\p{N}\p{M},;]/u;

/**
 * Does the word at `start` open a sentence? A capital there says nothing: "Anna" may be the name or the verb.
 * True whenever the text does not plainly go on (after a letter, a digit, a comma or a semicolon), so that a
 * word is taken for a name by its capital only where nothing else explains the capital.
 * @param {string} text
 * @param {number} start the offset of the word's first letter
 * @returns {boolean}
 */
function opensSentence(text, start) {
  const value = asText(text);
  for (let i = Math.min(start, value.length) - 1; i >= 0; i--) {
    const char = value[i];
    if (char === '\n' || char === '\r') return true;
    if (BEFORE_A_WORD.test(char)) continue;
    return !INSIDE_A_SENTENCE.test(char);
  }
  return true;
}

/**
 * A word form as the table knows it: composed letters, no apostrophe at either end, lower case.
 * @param {string} word
 * @returns {string}
 */
function wordKey(word) {
  return fold(asText(word).normalize('NFC').replace(EDGE_APOSTROPHES, ''));
}

/**
 * The key a text's table is kept under: its length and an unsigned 32-bit djb2 hash over its UTF-16 units.
 * Two texts with one key are the same text for every practical purpose; a changed text has another key.
 * @param {string} text
 * @returns {string}
 */
function lemmaKey(text) {
  const value = asText(text);
  let hash = 5381;
  for (let i = 0; i < value.length; i++) hash = ((hash * 33) ^ value.charCodeAt(i)) >>> 0;
  return `${value.length.toString(36)}-${hash.toString(36)}`;
}

/**
 * The words of a text with their places. A token without a letter (a plain number) is not a word.
 * @param {string} text
 * @returns {Array<{start: number, end: number, key: string}>} offsets in `text`; key: wordKey of the word
 */
function tokensOf(text) {
  const value = asText(text);
  const tokens = [];
  WORD.lastIndex = 0;
  let match;
  while ((match = WORD.exec(value)) !== null) {
    if (!HAS_LETTER.test(match[0])) continue;
    tokens.push({ start: match.index, end: match.index + match[0].length, key: wordKey(match[0]) });
  }
  return tokens;
}

/**
 * The distinct word forms of a text, as they are written (Voikko reads Annan and annan differently), for one
 * analysis. Composed letters; a word longer than Voikko reads is left out.
 * @param {string} text
 * @returns {string[]}
 */
function wordsOf(text) {
  const value = asText(text);
  const seen = new Set();
  WORD.lastIndex = 0;
  let match;
  while ((match = WORD.exec(value)) !== null) {
    if (match[0].length > MAX_WORD_CHARS || !HAS_LETTER.test(match[0])) continue;
    seen.add(match[0].normalize('NFC'));
  }
  return Array.from(seen);
}

/**
 * The word forms to analyse for the terms themselves: the names and aliases of Tarinakansio, the subjects of
 * Jatkuvuuskirja, a search word. Each word is asked as written, in lower case and with a capital: Voikko knows
 * a name only with its capital (pekka is no word, Pekka is), and the table joins what the three give.
 * @param {Array<string>} terms
 * @returns {string[]}
 */
function termWords(terms) {
  const seen = new Set();
  for (const term of Array.isArray(terms) ? terms : []) {
    for (const word of wordsOf(asText(term))) {
      const lower = fold(word);
      seen.add(word);
      seen.add(lower);
      seen.add(lower.charAt(0).toLocaleUpperCase('fi') + lower.slice(1));
    }
  }
  return Array.from(seen);
}

// The base forms one result of an analysis gives: the BASEFORM of each of its readings (utils/voikko.js
// analyze), or the list the main process has already picked out of them (baseForms)
function baseFormsOf(result) {
  if (!result || typeof result !== 'object') return [];
  if (Array.isArray(result.baseForms)) return result.baseForms.filter(form => typeof form === 'string' && form !== '');
  const forms = [];
  for (const analysis of Array.isArray(result.analyses) ? result.analyses : []) {
    if (analysis && typeof analysis.BASEFORM === 'string' && analysis.BASEFORM !== '') forms.push(analysis.BASEFORM);
  }
  return forms;
}

/**
 * A lemma table from an analysis of Voikko.
 * @param {Array<{word: string, known?: boolean, analyses?: Array<{BASEFORM?: string}>, baseForms?: string[]}>} analysis
 *   the results of voikko:analyze, one per word form
 * @param {Map<string, string[]>} [base] a table to add to; it is not changed
 * @returns {Map<string, string[]>} lower-cased word form → its base forms as Voikko writes them (Anna, antaa),
 *   each once. Two forms that differ only by case (Annan, annan) share one row with the base forms of both. A
 *   word Voikko does not know has an empty list.
 */
function buildLemmaTable(analysis, base) {
  const table = base instanceof Map ? new Map(base) : new Map();
  for (const result of Array.isArray(analysis) ? analysis : []) {
    if (!result || typeof result.word !== 'string') continue;
    const key = wordKey(result.word);
    if (!key) continue;
    const before = table.get(key);
    const forms = new Set(Array.isArray(before) ? before : []);
    for (const form of baseFormsOf(result)) forms.add(form.normalize('NFC'));
    // A new list every time: a list handed out earlier is never changed under its reader
    table.set(key, Array.from(forms));
  }
  return table;
}

// The base forms the table has for a word, or null when Voikko does not know the word or was not asked
function basesOf(table, key) {
  const forms = table.get(key);
  return Array.isArray(forms) && forms.length > 0 ? forms : null;
}

/**
 * The base forms a term stands for.
 *
 *   - A term written in its base form means that word alone: Anna is the name Anna, not the verb antaa whose
 *     imperative is written the same way.
 *   - A term written with a capital that Voikko knows as a name means the name: Onni is Onni, not onni (luck),
 *     and an alias Annan is Anna, not antaa. The answer then keeps the capital, and only a word Voikko reads
 *     as that name shares it.
 *   - Any other term (an alias in another form, a search for talossa, a name Voikko knows only as a common
 *     word) means every base form Voikko reads it as, in lower case: such a form is compared without case.
 *
 * @param {Map<string, string[]>} table
 * @param {string} term one word
 * @returns {string[]|null} null when Voikko does not know the term (a stem given as an alias, an invented name)
 */
function termBases(table, term) {
  if (!(table instanceof Map)) return null;
  const key = wordKey(term);
  const forms = basesOf(table, key);
  if (!forms) return null;
  const own = forms.filter(form => fold(form) === key);
  if (isCapital(asText(term).normalize('NFC').replace(EDGE_APOSTROPHES, ''))) {
    const names = (own.length > 0 ? own : forms).filter(isCapital);
    if (names.length > 0) return names;
  }
  if (own.length > 0) return [key];
  return Array.from(new Set(forms.map(fold)));
}

/**
 * The base forms a word of a text can have where it stands. Voikko gives the readings of the letters alone
 * (Anna: Anna and antaa; annoin: antaa, anto and Anna), so where it gives both a name and a common word, the
 * way the word is written decides: a word in lower case is no name, and a word with a capital in the middle
 * of a sentence is a name. A capital that opens a sentence decides nothing, and both readings stand.
 * @param {Map<string, string[]>} table
 * @param {string} word the word as written
 * @param {{text?: string, start?: number}} [place] where the word stands; without it a capital decides nothing
 * @returns {string[]|null} null when Voikko does not know the word or was not asked
 */
function wordBases(table, word, place) {
  if (!(table instanceof Map)) return null;
  const forms = basesOf(table, wordKey(word));
  if (!forms) return null;
  const names = forms.filter(isCapital);
  if (names.length === 0 || names.length === forms.length) return forms;
  const written = asText(word).normalize('NFC').replace(EDGE_APOSTROPHES, '');
  if (!isCapital(written)) return forms.filter(form => !isCapital(form));
  if (place && typeof place.text === 'string' && Number.isFinite(place.start) && !opensSentence(place.text, place.start)) return names;
  return forms;
}

// A base form of a term with a capital is a name and must be the word's base form as it is; one in lower case
// is compared without case (a term in lower case finds the word in both cases, as the prefix rule does)
function sharesBase(wanted, forms) {
  for (const base of wanted) {
    if (isCapital(base) ? forms.includes(base) : forms.some(form => fold(form) === base)) return true;
  }
  return false;
}

/**
 * Do a word of a text and a term share a base form?
 * @param {Map<string, string[]>} table
 * @param {string} word a word form of the text
 * @param {string} term one word of a name, an alias or a search
 * @param {{text?: string, start?: number}} [place] where the word stands in its text (wordBases)
 * @returns {boolean|null} null when Voikko does not know one of the two, or the table has not been given it:
 *   the caller then decides by the prefix rule
 */
function matchLemma(table, word, term, place) {
  const wanted = termBases(table, term);
  if (!wanted) return null;
  const forms = wordBases(table, word, place);
  if (!forms) return null;
  // The term's own word is the term, whatever else its letters could be read as (a search for anna finds anna)
  if (wordKey(word) === wordKey(term)) return true;
  return sharesBase(wanted, forms);
}

/**
 * A text read into words once, for looking several terms up in it: the matcher asks for the tokens that have
 * a given base form instead of walking the text for every term.
 * @param {string} text
 * @param {Map<string, string[]>|object|null} lemmas a table, or an index made here (it is returned as it is
 *   when it was made for this text)
 * @returns {{table: Map, text: string, tokens: () => Array, withBase: (base: string) => number[],
 *   opening: (word: string) => number[]}|null} null without a table. withBase gives the indexes of the tokens
 *   Voikko reads as a form of `base`, whatever the case of either (the matcher then asks matchLemma about each);
 *   opening gives the indexes of the tokens that begin with `word`, without case: the prefix rule's candidates.
 */
function lemmaIndex(text, lemmas) {
  if (!lemmas) return null;
  const value = asText(text);
  let table = lemmas;
  if (!(lemmas instanceof Map)) {
    if (!(lemmas.table instanceof Map)) return null;
    if (lemmas.text === value) return lemmas;
    table = lemmas.table;
  }

  let tokens = null;
  let byBase = null;
  let byFirst = null;
  const readTokens = () => {
    if (tokens === null) tokens = tokensOf(value);
    return tokens;
  };
  const withBase = (base) => {
    if (byBase === null) {
      byBase = new Map();
      readTokens().forEach((token, index) => {
        const forms = table.get(token.key);
        if (!Array.isArray(forms)) return;
        const seen = new Set();
        for (const form of forms) {
          const folded = fold(form);
          if (seen.has(folded)) continue;
          seen.add(folded);
          const list = byBase.get(folded);
          if (list) list.push(index);
          else byBase.set(folded, [index]);
        }
      });
    }
    return byBase.get(fold(asText(base))) || [];
  };
  const opening = (word) => {
    const key = wordKey(word);
    if (!key) return [];
    if (byFirst === null) {
      byFirst = new Map();
      readTokens().forEach((token, index) => {
        const first = token.key.charAt(0);
        const list = byFirst.get(first);
        if (list) list.push(index);
        else byFirst.set(first, [index]);
      });
    }
    const all = readTokens();
    return (byFirst.get(key.charAt(0)) || []).filter(index => all[index].key.startsWith(key));
  };
  return { table, text: value, tokens: readTokens, withBase, opening };
}

/** The table of a table or of an index of one; null for anything else. */
function tableOf(lemmas) {
  if (lemmas instanceof Map) return lemmas;
  return lemmas && lemmas.table instanceof Map ? lemmas.table : null;
}

module.exports = {
  buildLemmaTable,
  lemmaKey,
  matchLemma,
  wordKey,
  wordsOf,
  tokensOf,
  termWords,
  termBases,
  wordBases,
  opensSentence,
  lemmaIndex,
  tableOf,
  LEMMA_WORD_SOURCE: WORD_SOURCE
};
