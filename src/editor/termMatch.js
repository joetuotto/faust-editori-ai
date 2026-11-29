/**
 * Term matching for word lists
 *
 * One matcher for the avoid-word list, the names and aliases of Tarinakansio
 * entries and the local "vältettävät sanat" check. One rule for every list:
 * an item matches from the start of a word and any ending is allowed, so
 * "Mari" also finds "Marian". An item written inside quotation marks matches
 * that exact word only.
 *
 * With a lemma table (Voikko's base forms, long-manuscript stage P6:
 * src/services/language/lemmas.js) a term matches a word when the two share
 * a base form, so "Pekka" finds "Pekan" and "Pekalle" although the stem
 * changes, and no longer finds "Pekkasen". A word or a term Voikko does not
 * know (an invented name, a stem given as an alias) is still matched by the
 * prefix rule above. A name of several words matches word by word ("Anna
 * Virta" finds "Anna Virran"), each word by its base forms where Voikko
 * knows it and by its beginning where not ("Dmitri Korhonen" finds "Dmitri
 * Korhosen"). A name Voikko knows as a name is that name: "Onni" is not the
 * "Onnen" of luck. Where a hit of the prefix rule is taken away, the shorter
 * terms of the list are tried at its place, as the expression would have
 * tried them. A quoted item and the `exclude` list mean what they meant:
 * they are never read through the table. Without a table nothing here
 * differs from before.
 *
 * Pure functions, no DOM (test/editor/termMatch.test.js). Offsets are UTF-16
 * offsets in the text that was searched.
 */

const { buildSearchPattern } = require('./textTools.js');
const { matchLemma, termBases, lemmaIndex } = require('../services/language/lemmas.js');

// Text pasted from a PDF can spell "ä" as "a" followed by U+0308. Such a
// mark belongs to the letter before it. The five blocks of combining
// diacritical marks are listed as ranges, because \p{M} in every term's
// expression made compiling a folder of entries more than twice as slow.
const MARK = '\\u0300-\\u036F\\u1AB0-\\u1AFF\\u1DC0-\\u1DFF\\u20D0-\\u20FF\\uFE20-\\uFE2F';

// Where a match may start and end: not next to a letter or a digit, and not
// in front of a mark. The whole-word option of textTools is not used, because
// it also counts "_" as part of a word, and "_" is the app's italic marker:
// "_Mari_" must match.
const WORD_START = `(?<![\\p{L}\\p{N}][${MARK}]*)`;
const WORD_END = `(?![\\p{L}\\p{N}${MARK}])`;

// What may follow the typed part of a word: more letters, and a colon ending
// such as "EU:n" or "EU:ssa". The typed part itself ends at a whole letter:
// "Peka" does not match the start of a decomposed "Pekän".
const WORD_ENDING = `(?![${MARK}])[\\p{L}\\p{N}${MARK}'’]*(?::[\\p{L}${MARK}]+)?`;

// Words of one term are separated by spaces on one line. A match never
// crosses a line break, because a line is a paragraph.
const WORD_GAP = '[ \\t\\u00A0]+';

const QUOTED_ITEM = /^["”“»](.+)["”“»]$/u;
const HAS_LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
// A word of a term that the lemma table can be asked about: letters, digits and apostrophes only. A term with
// anything else in it (C++, Marja-Liisa, EU:n) is matched by the prefix rule alone.
const PLAIN_WORD = /^[\p{L}\p{N}](?:[\p{L}\p{N}'’]*[\p{L}\p{N}])?$/u;
const GAP_ONLY = /^[ \t\u00A0]+$/;
const GAP_SPLIT = /[ \t\u00A0]+/;

// Own literal copy of the note pattern (the editor's is in FaustEditor.js)
const TODO_PATTERN = /\[TODO:[^\]\n]*\]/g;

// "-" is not in this set on purpose: an escaped hyphen outside a class is a
// syntax error with the u flag, and the whole pattern would then match nothing
const REGEX_SPECIAL = /[.*+?^${}()|[\]\\/]/;

// ---------------------------------------------------------------------------
// Parsing a list
// ---------------------------------------------------------------------------

/**
 * One list item as { text, exact }. An item wrapped in quotation marks is
 * exact. Returns null for an item without a letter or a digit.
 */
function parseTerm(raw) {
  let text = String(raw == null ? '' : raw).normalize('NFC').trim().replace(/\s+/g, ' ');
  let exact = false;

  const quoted = QUOTED_ITEM.exec(text);
  if (quoted && quoted[1].trim()) {
    exact = true;
    text = quoted[1].trim();
  }

  if (!text || !HAS_LETTER_OR_DIGIT.test(text)) return null;
  return { text, exact };
}

// Two items are the same term when they agree in this key
const termKey = (term) => (term.exact ? '=' : '~') + term.text;

/**
 * Split typed text into list items: one per line, comma or semicolon.
 * Items come back as typed (quotation marks kept), without later duplicates.
 */
function parseTermList(text) {
  const seen = new Set();
  const items = [];

  for (const piece of String(text == null ? '' : text).split(/[\r\n,;]+/)) {
    const item = piece.trim();
    const term = parseTerm(item);
    if (!term) continue;

    // Case does not make a new item: "Hehku" after "hehku" is a repeat
    const key = (term.exact ? '=' : '~') + term.text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(item);
  }
  return items;
}

/** The list as text again, one item per separator. */
function formatTermList(list, separator = '\n') {
  return (list || []).join(separator);
}

// ---------------------------------------------------------------------------
// Compiling
// ---------------------------------------------------------------------------

// A lowercase letter matches both cases, an uppercase letter only itself:
// "Mari" finds "MARI" but not "marina", "hehku" finds "Hehkuva"
function caseSource(char) {
  const lower = char.toLowerCase();
  const upper = char.toUpperCase();
  if (char === lower && upper !== lower && upper.length === 1) return `[${lower}${upper}]`;

  return REGEX_SPECIAL.test(char) ? `\\${char}` : char;
}

function charSource(char) {
  if (char === "'" || char === '’') return "['’]";
  if (char === '-' || char === '\u2011') return '[-\u2011]';

  // Terms are NFC, the text may not be: "ä" also matches "a" and U+0308.
  // The text itself is never normalised, so offsets stay offsets in it.
  const pieces = Array.from(char.normalize('NFD'));
  if (pieces.length < 2) return caseSource(char);
  return `(?:${caseSource(char)}|${pieces.map(caseSource).join('')})`;
}

function termSource(term) {
  return term.text
    .split(' ')
    .map(word => Array.from(word).map(charSource).join('') + (term.exact ? '' : WORD_ENDING))
    .join(WORD_GAP);
}

/**
 * Compile a list of raw items into one expression.
 * @returns {{ terms: Array<{text: string, exact: boolean}>, pattern: RegExp|null, sticky: RegExp|null,
 *   parts: Array<{words: string[], plain: boolean}>, rank: number[] }} parts: for each term its words, and
 *   whether every one of them can be asked of a lemma table; rank: for each term its place in the order the
 *   expression tries the terms in (the longest first)
 */
function compileTerms(rawTerms) {
  const seen = new Set();
  const terms = [];

  for (const raw of rawTerms || []) {
    const term = parseTerm(raw);
    if (!term || seen.has(termKey(term))) continue;
    seen.add(termKey(term));
    terms.push(term);
  }
  const parts = terms.map((term) => {
    const words = term.text.split(' ');
    return { words, plain: !term.exact && words.every(word => PLAIN_WORD.test(word)) };
  });

  if (terms.length === 0) return { terms, pattern: null, sticky: null, parts, rank: [] };

  // Longest first, so that "Mari Virtase" wins over "Mari" at the same place.
  // The group name carries the term's index in the list.
  const order = terms
    .map((term, index) => ({ term, index }))
    .sort((a, b) => b.term.text.length - a.term.text.length || a.index - b.index);
  const source = order.map(({ term, index }) => `(?<t${index}>${termSource(term)})`).join('|');
  const rank = new Array(terms.length);
  order.forEach(({ index }, place) => { rank[index] = place; });

  const pattern = buildSearchPattern(`${WORD_START}(?:${source})${WORD_END}`, { regex: true, caseSensitive: true });
  const sticky = pattern ? new RegExp(pattern.source, 'uy') : null;
  return { terms, pattern, sticky, parts, rank };
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

function overlapsAny(start, end, ranges) {
  for (const range of ranges) {
    if (start < range.end && range.start < end) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Base forms (stage P6)
// ---------------------------------------------------------------------------

const sameApostrophe = (char) => (char === '’' ? "'" : char);

// The case rule of the expression, for a word found through its base form: a capital that opens a term's word
// must open the word of the text too ("Virta" is not the "virran" of a river). The letters after it are not
// compared: they are the ones that change when the word is inflected.
function caseAllows(word, termWord) {
  const first = termWord.charAt(0);
  if (first === first.toLowerCase()) return true;
  return word.normalize('NFC').charAt(0) === first;
}

// The prefix rule for one word, as the expression reads it: the term's letters open the word, a small letter
// of the term in either case
function opensWith(word, termWord) {
  const value = word.normalize('NFC');
  if (value.length < termWord.length) return false;
  for (let i = 0; i < termWord.length; i++) {
    const wanted = sameApostrophe(termWord[i]);
    const found = sameApostrophe(value[i]);
    if (found === wanted) continue;
    if (wanted === wanted.toLowerCase() && found === wanted.toUpperCase()) continue;
    return false;
  }
  return true;
}

// Does the term stand at the token `at`, word by word? Each word of the text is a form of the term's word by
// its base forms, or, where Voikko knows one of the two not, opens with it. Words follow each other on one
// line with only spaces between. Returns the end of the last word, or null.
function termEndsAt(text, tokens, at, words, table) {
  let end = null;
  for (let k = 0; k < words.length; k++) {
    const token = tokens[at + k];
    if (!token) return null;
    if (k > 0 && !GAP_ONLY.test(text.slice(tokens[at + k - 1].end, token.start))) return null;
    const word = text.slice(token.start, token.end);
    if (!caseAllows(word, words[k])) return null;
    const shared = matchLemma(table, word, words[k], { text, start: token.start });
    if (shared === false || (shared === null && !opensWith(word, words[k]))) return null;
    end = token.end;
  }
  return end;
}

// A hit of the expression whose word is, by Voikko, a form of another word than the term: "Pekkasen" for
// Pekka, "talouden" for talo, the "Onnen" of luck for the name Onni. Only a term of plain words is asked about.
function isAnotherWord(text, hit, part, table) {
  if (!part || !part.plain) return false;
  let from = hit.start;
  let k = 0;
  for (const word of hit.text.split(GAP_SPLIT)) {
    const start = text.indexOf(word, from);
    if (k >= part.words.length) return false;
    if (matchLemma(table, word, part.words[k], { text, start }) === false) return true;
    from = start + word.length;
    k += 1;
  }
  return false;
}

// One expression for each term, anchored at a place, and the order the list's expression tries the terms in.
// Made when a hit is first taken away, kept with the compiled list.
const singles = new WeakMap();
function singlesOf(compiled) {
  let known = singles.get(compiled);
  if (!known) {
    const rank = Array.isArray(compiled.rank) ? compiled.rank : [];
    known = { order: compiled.terms.map((_term, index) => index).sort((a, b) => rank[a] - rank[b]), sticky: [] };
    singles.set(compiled, known);
  }
  return known;
}

// The place of a hit that was taken away, read again as the expression would have gone on reading it: the
// terms it tries after the one that matched, each by its own rule. Without this a shorter term Voikko does
// not know lost a mention the prefix rule alone finds ("Zorblax" under "Zorblax Virta" at "Zorblax Virtanen").
function nextTermAt(text, compiled, hit, table) {
  const known = singlesOf(compiled);
  const parts = Array.isArray(compiled.parts) ? compiled.parts : [];
  for (let place = known.order.indexOf(hit.term) + 1; place < known.order.length; place++) {
    const term = known.order[place];
    if (!known.sticky[term]) known.sticky[term] = new RegExp(`${WORD_START}(?:${termSource(compiled.terms[term])})${WORD_END}`, 'uy');
    const sticky = known.sticky[term];
    sticky.lastIndex = hit.start;
    const match = sticky.exec(text);
    if (!match || match[0].length === 0) continue;
    const found = { start: hit.start, end: hit.start + match[0].length, text: match[0], term };
    if (!isAnotherWord(text, found, parts[term], table)) return found;
  }
  return null;
}

/**
 * The hits of the expression (those Voikko reads as another word already taken out) with the words added
 * that share a base form with a term without beginning like it. The result is in order of position and never
 * overlaps; where two terms claim the same place, the one the expression would try first stands.
 */
function withBaseForms(text, compiled, kept, index) {
  const table = index.table;
  const parts = Array.isArray(compiled.parts) ? compiled.parts : [];

  const taken = new Set(kept.map(hit => `${hit.start}:${hit.term}`));
  const added = [];
  let tokens = null;
  parts.forEach((part, termIndex) => {
    if (!part.plain) return;
    const starts = new Set();
    const bases = termBases(table, part.words[0]);
    if (bases) for (const base of bases) for (const at of index.withBase(base)) starts.add(at);
    // A name of several words is read word by word, so its first word may also be one Voikko does not know,
    // found by its beginning ("Dmitri Korhosen" for Dmitri Korhonen). The expression finds such a place only
    // when every later word begins like the term's too. A term of one word that Voikko does not know needs
    // nothing here: the expression is the prefix rule.
    if (part.words.length > 1) for (const at of index.opening(part.words[0])) starts.add(at);
    if (starts.size === 0) return;
    if (tokens === null) tokens = index.tokens();
    for (const at of starts) {
      const start = tokens[at].start;
      if (taken.has(`${start}:${termIndex}`)) continue;
      const end = termEndsAt(text, tokens, at, part.words, table);
      if (end !== null) added.push({ start, end, text: text.slice(start, end), term: termIndex });
    }
  });
  if (added.length === 0) return kept;

  const rank = compiled.rank || [];
  const all = kept.concat(added).sort((a, b) => a.start - b.start || rank[a.term] - rank[b.term] || b.end - a.end);
  const merged = [];
  let lastEnd = 0;
  for (const hit of all) {
    if (hit.start < lastEnd) continue;
    lastEnd = hit.end;
    merged.push(hit);
  }
  return merged;
}

/**
 * All matches of a compiled list, in order of position and never overlapping.
 *
 * options.exclude: a compiled list; a hit is dropped when one of its terms
 *   matches at the hit's start ("Marianne" removes "Mariannen" from "Mari").
 * options.skip: ranges { start, end }; a hit that overlaps one is dropped.
 * options.lemmas: a lemma table (Map) or an index of this text made by
 *   lemmaIndex (src/services/language/lemmas.js); with it a term matches the
 *   words that share a base form with it, see the head of this file.
 * options.lemmaVeto: false keeps every hit of the prefix rule and only adds
 *   the base-form hits (Nimen kirjoitusasu: a form the rule knows today stays
 *   known). True when left out.
 *
 * @returns {Array<{ start: number, end: number, text: string, term: number }>}
 *   term is the index into compiled.terms
 */
function findTermMatches(text, compiled, options = {}) {
  if (!text || !compiled || !compiled.pattern) return [];

  const exclude = options && options.exclude && options.exclude.sticky ? options.exclude.sticky : null;
  const skip = options && Array.isArray(options.skip) && options.skip.length > 0 ? options.skip : null;
  const index = options && options.lemmas ? lemmaIndex(text, options.lemmas) : null;
  // With a table a hit whose word Voikko reads as another word is taken out as it is found (unless lemmaVeto
  // is false), and the place is read again for the terms the expression had not tried yet
  const veto = !!index && !(options && options.lemmaVeto === false);
  const parts = Array.isArray(compiled.parts) ? compiled.parts : [];
  const groupNames = compiled.terms.map((_term, index) => `t${index}`);

  const pattern = compiled.pattern;
  pattern.lastIndex = 0;

  let hits = [];
  let match;
  while ((match = pattern.exec(text)) !== null) {
    if (match[0].length === 0) {
      // An expression that matches nothing would loop forever
      pattern.lastIndex += 1;
      continue;
    }

    let term = -1;
    for (let index = 0; index < groupNames.length; index++) {
      if (match.groups[groupNames[index]] !== undefined) {
        term = index;
        break;
      }
    }
    let hit = { start: match.index, end: match.index + match[0].length, text: match[0], term };
    if (veto && isAnotherWord(text, hit, parts[term], index.table)) {
      hit = nextTermAt(text, compiled, hit, index.table);
      // Nothing stands here: the search goes on from the next letter (a term can begin only at the start of
      // a word, so the next place is a later word, one inside the hit that went too)
      pattern.lastIndex = hit ? hit.end : match.index + (text.codePointAt(match.index) > 0xFFFF ? 2 : 1);
      if (!hit) continue;
    }
    hits.push(hit);
  }
  if (index) hits = withBaseForms(text, compiled, hits, index);
  if (!exclude && !skip) return hits;

  return hits.filter((hit) => {
    if (exclude) {
      exclude.lastIndex = hit.start;
      if (exclude.test(text)) return false;
    }
    return !(skip && overlapsAny(hit.start, hit.end, skip));
  });
}

/** The [TODO: …] notes of a text as ranges. An unclosed note is not one. */
function todoRanges(text) {
  const ranges = [];
  if (!text) return ranges;

  TODO_PATTERN.lastIndex = 0;
  let match;
  while ((match = TODO_PATTERN.exec(text)) !== null) {
    ranges.push({ start: match.index, end: match.index + match[0].length });
  }
  return ranges;
}

/**
 * How often each item of a list occurs in a text, notes not counted.
 * One row per item in list order, zero included.
 * @returns {Array<{ term: string, count: number }>}
 */
function countTerms(text, rawTerms) {
  const compiled = compileTerms(rawTerms);
  const rows = compiled.terms.map(term => ({ term: term.text, count: 0 }));

  for (const match of findTermMatches(text || '', compiled, { skip: todoRanges(text || '') })) {
    if (rows[match.term]) rows[match.term].count += 1;
  }
  return rows;
}

module.exports = {
  parseTerm,
  parseTermList,
  formatTermList,
  compileTerms,
  findTermMatches,
  todoRanges,
  countTerms
};
