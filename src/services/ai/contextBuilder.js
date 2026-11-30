/**
 * Context builder: the one place that assembles a request for a model
 *
 * Every new AI feature passes a task (role, rules, working text, the author's
 * instruction) and gets back the system text, the user message and a list of
 * parts with their sizes. The builder adds the language rule, the book's own
 * fields, the Tarinakansio entries, the summaries of earlier chapters, the
 * confirmed entries of Jatkuvuuskirja (long-manuscript stage P5) and the
 * text around the working text. It spends the prompt budget of the model in a
 * fixed, visible drop order, strips [TODO: …] notes from everything the model
 * only reads, and refuses a chapter marked "Ei tekoälylle".
 *
 * What stays the same from one request to the next is in the system text;
 * what changes with the place and the request comes last.
 *
 * Pure functions, no DOM (test/services/contextBuilder.test.js).
 */

const { folderName, selectForContext, formatEntry, normalizeCodex } = require('../story/codex.js');
const { parseTerm, parseTermList, todoRanges } = require('../../editor/termMatch.js');
const { formatCount } = require('../format.fi.js');
// Which summary field is read is decided in one place, chapterSummary.js; readSummary is still exported here
const { readSummary } = require('../project/chapterSummary.js');
const { summaryState, flatChapters, chapterNumbers } = require('../project/chapterTimes.js');
// The ledger is read for a request only through its own selectors: they leave out the chapters marked "Ei tekoälylle"
const { LEDGER, stateBefore, openPromises, selectForReview, formatEntryLine, entryName } = require('../story/ledger.js');

// While a model's characters per token are not measured from its own usage,
// only this share of the budget is spent (2.7 × 0.9 is under the lowest
// rate the gateway reported for Finnish)
const UNCALIBRATED_MARGIN = 0.9;

// false ships Tarinakansio without mention detection: "Kun mainitaan" then
// behaves like "Vain käsin"
const MENTION_DETECTION = true;

const FALLBACK_CHARS_PER_TOKEN = 2.7;
const FALLBACK_BUDGET_TOKENS = 5000;
const SUMMARY_MAX_CHARS = 600;
const CHAPTER_SUMMARY_MAX_CHARS = 1200;

// What is nearest to the cursor and what the author wrote as a rule survive
// longest; what was retrieved from elsewhere goes first. The entries of
// Jatkuvuuskirja are more exact than a summary, so the summaries go before
// them; the entries a continuity check is compared with (ledger) stay longer
// than the Tarinakansio entries the text only mentions.
const DROP_ORDER = [
  'summaries', 'chapterSummary', 'ledgerState', 'ledgerOpen', 'after', 'codexMentioned', 'ledger', 'before',
  'codexAlways', 'codexManual', 'names', 'avoid', 'brief', 'style'
];

const LANGUAGE_RULES = {
  fi: 'Kirjoita ja vastaa suomeksi.',
  en: 'Write and answer in English.'
};

// After the label of a summary whose chapter text has changed since (Mitä malli näkee)
const STALE_WORD = 'vanhentunut';

// The one wording for a blocked chapter, what the word after a summary's label means, and what the row says
// under the entries of Jatkuvuuskirja when not all of them fitted (ruling K-1 of stage P5)
const MESSAGES = {
  noAI: 'Tämä luku on merkitty ”Ei tekoälylle”. Mitään ei lähetetä.',
  staleSummary: 'Vanhentunut: luvun teksti on muuttunut tiivistelmän tekemisen jälkeen.',
  ledgerLeftOut: (n) => `Kaikki aiempien lukujen vahvistetut kirjaukset eivät mahtuneet: ${n === 1 ? '1 kirjaus' : `${formatCount(n)} kirjausta`} jäi pois. Mukana ovat tekstissä mainittujen kirjaukset ja aikakirjaukset, uusimmat ensin.`
};

const STANDARD_PARTS = ['style', 'brief', 'avoid', 'codexAlways', 'codexMentioned', 'summaries', 'before', 'after'];
// The three ledger limits are characters of the entry lines: ledger for the entries a continuity check is
// compared with, ledgerState for the latest Tila and Fakta entries of the mentioned subjects (at most three
// per subject), ledgerOpen for the open promises (at most ten)
const STANDARD_LIMITS = {
  before: 6000, after: 1500, summaries: 3000, ledger: LEDGER.REVIEW_CHARS, ledgerState: 3000, ledgerOpen: 2500
};

// The input tag of an edit is "valinta", not "teksti": the answer of an edit
// comes back inside <teksti> tags and the two must not be confused
const TASK_PROFILES = {
  edit: {
    role: 'Olet kirjailijan toimittaja. Muokkaat vain annettua tekstiä kirjailijan ohjeen mukaan.',
    parts: STANDARD_PARTS,
    limits: STANDARD_LIMITS,
    payloadTag: 'valinta',
    payloadLabel: 'valinta'
  },
  write: {
    role: 'Olet kirjailijan kirjoitusapuri. Jatkat tekstiä kirjailijan omalla äänellä.',
    // What Jatkuvuuskirja knows of the people, places and things the text names, and what is still promised
    // (stage P5), goes with the summaries: writing at the cursor must not contradict a confirmed entry
    parts: ['style', 'brief', 'avoid', 'codexAlways', 'codexMentioned', 'summaries', 'chapterSummary', 'ledgerState', 'ledgerOpen', 'before', 'after'],
    limits: { before: 12000, after: 1500, summaries: 6000 },
    // The text after the cursor ends with its scene: what lies past a scene break or a heading is not
    // what the new text must fit in front of, and a model given it writes that scene instead (I-09 review)
    afterEndsAtScene: true,
    payloadTag: null,
    payloadLabel: null
  },
  proofread: {
    role: 'Olet suomen kielen kielenhuoltaja. Korjaat vain virheet etkä muuta tyyliä.',
    parts: ['style', 'names', 'before'],
    limits: { before: 600 },
    payloadTag: 'kappaleet',
    payloadLabel: 'kappaleet'
  },
  review: {
    role: 'Olet kustannustoimittaja. Luet tekstin ja raportoit havaintosi.',
    parts: ['style', 'brief', 'avoid', 'codexAlways', 'codexMentioned', 'summaries'],
    limits: { summaries: 6000 },
    payloadTag: 'luku',
    payloadLabel: 'luku'
  },
  // Tee tiivistelmä (summaryPass.js): the language rule, the book's core, the names as they are spelled
  // and the chapter's text. A summary is not written in the book's style, so the style guide stays out.
  summary: {
    role: 'Olet kustannustoimittaja. Tiivistät käsikirjoituksen luvun lyhyesti ja tarkasti.',
    parts: ['brief', 'names'],
    limits: {},
    namesLead: 'Erisnimet ja termit kirjoitetaan näin',
    payloadTag: 'luku',
    payloadLabel: 'luku'
  },
  // Poimi kirjaukset (ledgerPass.js, long-manuscript stage P4): the rules and the chapter's text, nothing else.
  // The model trial read the text without style, book fields or Tarinakansio, and the pass sends what was measured.
  ledger: {
    role: 'Olet kustannustoimittaja. Luet käsikirjoituksen kohdan ja poimit siitä kirjaukset kirjan jatkuvuuskirjaan.',
    parts: [],
    limits: {},
    payloadTag: 'teksti',
    payloadLabel: 'luvun teksti'
  },
  // Ehdota runko (outlinePass.js, long-manuscript stage P8): the rules, the book's core, the names as they are
  // spelled, the chapter's summary in use and the steps the outline has already. Never the chapter's text, never
  // another chapter's outline: an outline goes out only as the instruction of its own chapter's step.
  outline: {
    role: 'Olet kustannustoimittaja. Suunnittelet käsikirjoituksen luvulle kohtausrungon.',
    parts: ['brief', 'names', 'chapterSummary'],
    limits: {},
    namesLead: 'Erisnimet ja termit kirjoitetaan näin',
    // The summary is the request's main text: the names it mentions are the ones the steps are written with
    mentionsInSummary: true,
    payloadTag: 'runko',
    payloadLabel: 'nykyinen runko'
  },
  // Tunnista juonilangat (threadPass.js, long-manuscript stage P5): the rules, the book's core and the list of
  // chapters the pass builds itself (their summaries, never the text of the chapter the request is built on)
  threads: {
    role: 'Olet kustannustoimittaja. Luet kirjan lukujen tiivistelmät ja tunnistat kirjan juonilangat.',
    parts: ['brief'],
    limits: {},
    payloadTag: 'luvut',
    payloadLabel: 'lukujen tiivistelmät'
  },
  // Liminal Engine (assistantSession.js, long-manuscript stage P9): a question about the book, or a request for text.
  // The book's fields, the names as they are spelled (the contract's names part: P9 review C-09), Tarinakansio (always,
  // and what the question or anywhere in the open chapter names), the
  // summaries of every other chapter (a question about the book is not only about what comes before the cursor), the
  // open chapter's own summary, its text around the cursor, the selection (the task's payload when there is one) and
  // what Jatkuvuuskirja has confirmed before this chapter. The question goes in <kysymys>. A chapter marked
  // "Ei tekoälylle" does not stop the request: nothing of it is sent, and the rest of the book is (bookWhenBlocked).
  // The names go in the user message (namesWhere): they follow the open chapter, the caret and the question, and in the
  // system text they changed it between two questions of one chapter, so the earlier turns, which come after the
  // system text, lost their cached prefix (P9 follow-up, review C-01)
  assistant: {
    role: 'Olet kirjailijan avustaja. Vastaat kirjailijan kysymyksiin hänen käsikirjoituksestaan ja autat häntä kirjoittamaan sitä.',
    parts: ['style', 'brief', 'avoid', 'codexAlways', 'names', 'codexMentioned', 'summaries', 'chapterSummary', 'ledgerState', 'ledgerOpen', 'before', 'after'],
    limits: { before: 6000, after: 2000, summaries: 6000 },
    namesLead: 'Erisnimet ja termit kirjoitetaan näin',
    namesWhere: 'user',
    summariesAll: true,
    summariesTag: 'kirjan_luvut',
    mentionsInChapter: true,
    bookWhenBlocked: true,
    instructionTag: 'kysymys',
    payloadTag: null,
    payloadLabel: 'valinta'
  },
  // Suunnittele hahmot and Uusi hahmo (characterPass.js, the P11 follow-up 3): the rules, the book's core, Tarinakansio
  // (always, and what the author's typed text names), the names as they are spelled, and what the author typed in the
  // dialog as the payload. A task of the whole book (bookLevel): it reads no chapter, so it is built without one, a
  // chapter marked "Ei tekoälylle" does not refuse it, and the parts that belong to a chapter (its text, its summary,
  // the summaries and the ledger before it) are never in it. The project's title is not sent (P11 app review A-06)
  character: {
    role: 'Olet hahmopsykologi. Autat kirjailijaa suunnittelemaan käsikirjoituksen henkilöitä.',
    parts: ['brief', 'codexAlways', 'codexMentioned', 'names'],
    limits: {},
    namesLead: 'Erisnimet ja termit kirjoitetaan näin',
    bookLevel: true,
    payloadTag: 'hahmo',
    payloadLabel: 'hahmon tiedot'
  },
  custom: {
    role: 'Olet kirjailijan avustaja.',
    parts: STANDARD_PARTS,
    limits: STANDARD_LIMITS,
    payloadTag: 'aineisto',
    payloadLabel: 'teksti'
  }
};

// Where each optional part goes, and in which order
const SYSTEM_PARTS = ['style', 'brief', 'avoid', 'codexAlways', 'names'];
const USER_PARTS_BEFORE_PAYLOAD = [
  'summaries', 'chapterSummary', 'codexMentioned', 'codexManual', 'ledger', 'ledgerState', 'ledgerOpen', 'before'
];
// The parts that hold entries of Jatkuvuuskirja. In a task that has the part `ledger` (the continuity check)
// the three are one block of lines, each with its short id; elsewhere each is a block of its own.
const LEDGER_PARTS = ['ledger', 'ledgerState', 'ledgerOpen'];
// The parts that belong to one chapter: a task of the whole book (bookLevel) never has them
const CHAPTER_PARTS = ['before', 'after', 'chapterSummary', 'summaries', ...LEDGER_PARTS];
// A profile whose names go in the user message (namesWhere 'user': the assistant) has them after the Tarinakansio
// entries there, as they stand after the entries always sent in the system text of the others
const NAMES_IN_USER = {
  system: SYSTEM_PARTS.filter(id => id !== 'names'),
  user: USER_PARTS_BEFORE_PAYLOAD.flatMap(id => (id === 'codexManual' ? [id, 'names'] : [id]))
};

const PART_TAGS = {
  style: 'tyyliohje',
  brief: 'kirjan_ydin',
  avoid: 'valtettavat_sanat',
  codexAlways: 'tarinakansio',
  names: 'erisnimet',
  summaries: 'aiemmat_luvut',
  chapterSummary: 'luvun_tiivistelma',
  codexMentioned: 'tarinakansio_mainitut',
  codexManual: 'tarinakansio_lisatyt',
  ledger: 'jatkuvuuskirja',
  ledgerState: 'jatkuvuuskirja_tila',
  ledgerOpen: 'avoimet_lupaukset',
  before: 'edeltava_teksti',
  after: 'seuraava_teksti'
};

const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const asText = (value) => (typeof value === 'string' ? value : '');


// ---------------------------------------------------------------------------
// Chapters and summaries
// ---------------------------------------------------------------------------

// Every item of the structure in document order, children after their parent
const allItems = (project) => flatChapters(project && project.structure);

// A folder without text of its own is a heading, not a chapter
const isChapter = (item) => item.type !== 'folder' || asText(item.content).trim() !== '';

/** The chapters in reading order: children walked, a folder without text skipped. */
function chaptersInOrder(project) {
  return allItems(project).filter(isChapter);
}

/** True only when that chapter is marked "Ei tekoälylle". */
function isChapterBlocked(project, chapterId) {
  const chapter = allItems(project).find(item => item.id === chapterId);
  return Boolean(chapter && chapter.noAI === true);
}

/** Repair the context fields of a loaded project file. */
function normalizeContextFields(data) {
  const source = isRecord(data) ? data : {};
  const strings = (value) => (Array.isArray(value) ? value.filter(item => typeof item === 'string') : []);
  return {
    brief: asText(source.brief),
    style: asText(source.style),
    avoidWords: typeof source.avoidWords === 'string' ? parseTermList(source.avoidWords) : strings(source.avoidWords),
    codex: normalizeCodex(source.codex),
    codexLegacyHandled: strings(source.codexLegacyHandled)
  };
}

// ---------------------------------------------------------------------------
// Read-only text: notes out, cuts at line boundaries
// ---------------------------------------------------------------------------

const TODO_PATTERN = /\[TODO:[^\]\n]*\]/g;

// Join the text on both sides of a removed note without leaving a gap:
// "Hän tuli. | Ovi kävi." keeps one space, "– Niin |, hän sanoi." loses the
// space before the comma, and a note at the line start takes its space with it
function joinAcrossNote(left, right) {
  if (right.startsWith(' ') && (left === '' || left.endsWith(' '))) return left + right.slice(1);
  if (left.endsWith(' ') && /^[.,;:!?…]/.test(right)) return left.slice(0, -1) + right;
  return left + right;
}

/**
 * Remove [TODO: …] notes from text a model only reads. A line that held only
 * notes goes away; a blank line stays; an unclosed note is not a note.
 */
function stripTodos(text) {
  if (!text) return '';

  const lines = [];
  for (const line of String(text).split('\n')) {
    TODO_PATTERN.lastIndex = 0;
    let cleaned = '';
    let last = 0;
    let found = false;
    let match;
    while ((match = TODO_PATTERN.exec(line)) !== null) {
      const piece = line.slice(last, match.index);
      cleaned = found ? joinAcrossNote(cleaned, piece) : piece;
      found = true;
      last = match.index + match[0].length;
    }

    if (!found) {
      lines.push(line);
      continue;
    }
    cleaned = joinAcrossNote(cleaned, line.slice(last)).trimEnd();
    if (cleaned.trim()) lines.push(cleaned);
  }
  return lines.join('\n');
}

const trimBlankLines = (text) => text.replace(/^(?:[ \t]*\n)+/, '').replace(/(?:\n[ \t]*)+$/, '');

const SENTENCE_START = /[.!?…]["”»)]?\s+(?=\S)/gu;
const WORD_START = /\s+(?=\S)/g;
const SENTENCE_END = /[.!?…]["”»)]?(?=\s)/gu;
const WORD_END = /\S(?=\s)/g;

// First place at or after `from` where the pattern ends (a sentence or word starts there)
function firstStartFrom(line, from, pattern) {
  pattern.lastIndex = 0;
  let match;
  while ((match = pattern.exec(line)) !== null) {
    const start = match.index + match[0].length;
    if (start >= from) return start;
  }
  return null;
}

// Last place at or before `until` where the pattern ends (a sentence or word ends there)
function lastEndUntil(line, until, pattern) {
  pattern.lastIndex = 0;
  let found = null;
  let match;
  while ((match = pattern.exec(line)) !== null) {
    const end = match.index + match[0].length;
    if (end > until) break;
    found = end;
  }
  return found;
}

/**
 * The end of a text in at most maxChars characters, as whole lines. A line is
 * never split while a whole line fits, so a dialogue line keeps its dash.
 * When not even the last line fits, it starts at a sentence or else at a word
 * and gets "… " in front.
 */
function tailLines(text, maxChars) {
  const value = trimBlankLines(String(text || ''));
  const max = Math.floor(Number(maxChars) || 0);
  if (max <= 0 || !value.trim()) return '';
  if (value.length <= max) return value;

  const lineBreak = value.indexOf('\n', value.length - max - 1);
  if (lineBreak !== -1) {
    const rest = trimBlankLines(value.slice(lineBreak + 1));
    if (rest.trim()) return rest;
  }

  if (max < 3) return '';
  const lastLine = value.slice(value.lastIndexOf('\n') + 1);
  const from = lastLine.length - (max - 2);
  let start = firstStartFrom(lastLine, from, SENTENCE_START);
  if (start === null) start = firstStartFrom(lastLine, from, WORD_START);
  return start === null ? '' : `… ${lastLine.slice(start)}`;
}

/**
 * The start of a text in at most maxChars characters, as whole lines. An
 * over-long first line is cut after its last sentence that fits, or else
 * after a word, and gets " …" at the end.
 */
function headLines(text, maxChars) {
  const value = trimBlankLines(String(text || ''));
  const max = Math.floor(Number(maxChars) || 0);
  if (max <= 0 || !value.trim()) return '';
  if (value.length <= max) return value;

  const lineBreak = value.lastIndexOf('\n', max);
  if (lineBreak > 0) {
    const rest = trimBlankLines(value.slice(0, lineBreak));
    if (rest.trim()) return rest;
  }

  if (max < 3) return '';
  const firstBreak = value.indexOf('\n');
  const firstLine = firstBreak === -1 ? value : value.slice(0, firstBreak);
  let end = lastEndUntil(firstLine, max - 2, SENTENCE_END);
  if (end === null) end = lastEndUntil(firstLine, max - 2, WORD_END);
  return end === null ? '' : `${firstLine.slice(0, end)} …`;
}

// A summary as one line without notes
const summaryLine = (chapter) => stripTodos(readSummary(chapter)).replace(/\s*\n\s*/g, ' ').trim();

// Chapter numbers as ranges: 1–3, 5–7; a nested chapter by itself: 1–2, 2.1, 3
function numberRanges(numbers) {
  const ranges = [];
  let first = null;
  let previous = null;
  const close = () => {
    if (first !== null) ranges.push(first === previous ? String(first) : `${first}–${previous}`);
  };
  for (const number of numbers) {
    // A chapter under another (2.1) stands alone: only whole numbers make a run
    if (first !== null && Number.isInteger(number) && Number.isInteger(previous) && number === previous + 1) {
      previous = number;
      continue;
    }
    close();
    first = number;
    previous = number;
  }
  close();
  return ranges.join(', ');
}

// ---------------------------------------------------------------------------
// Building
// ---------------------------------------------------------------------------

const block = (tag, text) => `<${tag}>\n${text}\n</${tag}>`;
const itemsText = (items) => items.map(item => item.text).join('\n');

function languageRule(code) {
  return has(LANGUAGE_RULES, code) ? LANGUAGE_RULES[code] : `Kirjoita ja vastaa tällä kielellä: ${code}.`;
}

// What the caller's budget object means in characters
function readBudget(budget, overheadChars) {
  const given = isRecord(budget) ? budget : {};
  // Anything that is not a number counts as not given
  const number = (value) => (typeof value === 'number' && !Number.isNaN(value) ? value : undefined);
  const charsPerToken = number(given.charsPerToken) > 0 ? given.charsPerToken : FALLBACK_CHARS_PER_TOKEN;
  const promptBudgetChars = number(given.promptBudgetChars)
    ?? Math.round((number(given.promptBudgetTokens) ?? FALLBACK_BUDGET_TOKENS) * charsPerToken);
  const margin = given.calibrated === true ? 1 : UNCALIBRATED_MARGIN;
  const budgetChars = Math.max(0, Math.floor(promptBudgetChars * margin) - (Number(overheadChars) || 0));
  return { charsPerToken, budgetChars, budgetTokens: Math.round(budgetChars / charsPerToken) };
}

// The profile's limits with the task's own on top; a value that is not a size is ignored
function readLimits(profile, given) {
  const limits = { ...STANDARD_LIMITS, ...profile.limits };
  if (isRecord(given)) {
    for (const key of Object.keys(limits)) {
      if (typeof given[key] === 'number' && given[key] >= 0) limits[key] = given[key];
    }
  }
  return limits;
}

// Selection as { start, end }, or the cursor as an empty range; clamped to the text
function readRange(selection, cursor, length) {
  const clamp = (value) => Math.max(0, Math.min(length, Math.round(value)));
  if (isRecord(selection)) {
    const a = selection.start ?? selection.from;
    const b = selection.end ?? selection.to ?? a;
    if (Number.isFinite(a) && Number.isFinite(b)) {
      return { start: clamp(Math.min(a, b)), end: clamp(Math.max(a, b)) };
    }
  }
  const at = Number.isFinite(cursor) ? clamp(cursor) : length;
  return { start: at, end: at };
}

// The text before and after the range. A note that the range cuts in two is
// left out whole, so that half a note is never sent.
function surroundingText(content, range) {
  let beforeEnd = range.start;
  let afterStart = range.end;
  for (const note of todoRanges(content)) {
    if (note.start < beforeEnd && beforeEnd < note.end) beforeEnd = note.start;
    if (note.start < afterStart && afterStart < note.end) afterStart = note.end;
  }
  return {
    before: trimBlankLines(stripTodos(content.slice(0, beforeEnd))),
    after: trimBlankLines(stripTodos(content.slice(afterStart)))
  };
}

// A scene break (a line of three or more *, - or _, as blocks.js and the export read it) or a heading
const SCENE_END = /^\s*(?:([-*_])(?:\s*\1){2,}\s*|#{1,6}\s.*)$/;

// The text after the cursor up to the end of its scene
function sceneHead(text) {
  const lines = String(text || '').split('\n');
  const end = lines.findIndex(line => SCENE_END.test(line));
  return end === -1 ? String(text || '') : trimBlankLines(lines.slice(0, end).join('\n'));
}

// The avoid list as the model reads it: quotation marks of exact items removed
function avoidItems(value) {
  const raw = typeof value === 'string' ? parseTermList(value) : Array.isArray(value) ? value : [];
  const seen = new Set();
  const items = [];
  for (const item of raw) {
    const term = parseTerm(item);
    if (!term || seen.has(term.text)) continue;
    seen.add(term.text);
    items.push(term.text);
  }
  return items;
}

/**
 * Assemble one request.
 *
 * task: an id ('edit', 'write', 'proofread', 'review', 'summary', 'ledger', 'outline', 'threads', 'assistant',
 *   'character', 'custom')
 *   or an object { id, role?, rules?, instruction?, instructionTag?, payload?, payloadTag?, payloadLabel?,
 *     parts?, limits?, overheadChars?, summariesAll? }. The payload is never changed here: a
 *   caller that edits text passes it already masked. overheadChars: room the caller needs besides this build (the
 *   assistant's earlier turns), taken off the budget.
 * text: the chapter's live text (defaults to the stored content).
 * selection: { start, end } or { from, to }; cursor: used without a selection.
 *   Offsets are offsets in the text with \n line breaks.
 * budget: what aiClient.budgetFor returns.
 * exclude: part ids and item keys ('codex:<id>', 'summary:<chapterId>'). The three ledger parts
 *   ('ledger', 'ledgerState', 'ledgerOpen') are switched off as wholes.
 * include: 'codex:<id>' keys the author added by hand.
 * lemmas: Voikko's base forms (src/services/language/lemmas.js), when the app has them: mentions of
 *   Tarinakansio entries and of the subjects of Jatkuvuuskirja are then found in every inflected form.
 *   Without them the prefix rule alone decides, as before.
 *
 * @returns Built: { system, messages, parts, totalChars, totalTokens,
 *   budgetTokens, charsPerToken, overBudget, blocked, dropped, language, bookOnly? }
 */
function buildContext({
  task, project, chapterId, text, cursor = null, selection = null, budget = {}, exclude = [], include = [], lemmas = null
} = {}) {
  const spec = typeof task === 'string' ? { id: task } : (isRecord(task) ? task : {});
  const profile = has(TASK_PROFILES, spec.id) ? TASK_PROFILES[spec.id] : TASK_PROFILES.custom;
  const limits = readLimits(profile, spec.limits);
  const wanted = new Set(Array.isArray(spec.parts) ? spec.parts : profile.parts);
  // The assistant's talk reads the summaries of every other chapter, its text request only those before (the task
  // says which: assistantSession.js assistantTask; stage P9 fix round 1, C-04)
  const summariesAll = typeof spec.summariesAll === 'boolean' ? spec.summariesAll : profile.summariesAll === true;
  const excluded = new Set(Array.isArray(exclude) ? exclude : []);
  const language = asText(project && project.language).trim() || 'fi';
  const folder = folderName(project);
  // The order of the optional parts in the system text and in the user message
  const namesInUser = profile.namesWhere === 'user';
  const systemParts = namesInUser ? NAMES_IN_USER.system : SYSTEM_PARTS;
  const userParts = namesInUser ? NAMES_IN_USER.user : USER_PARTS_BEFORE_PAYLOAD;

  const { charsPerToken, budgetChars, budgetTokens } = readBudget(budget, spec.overheadChars);
  const tokens = (chars) => Math.ceil(chars / charsPerToken);
  const empty = {
    system: '',
    messages: [],
    parts: [],
    totalChars: 0,
    totalTokens: 0,
    budgetTokens,
    charsPerToken,
    overBudget: false,
    blocked: null,
    dropped: [],
    language
  };

  const items = allItems(project);
  // A task of the whole book (the character tools, bookLevel) reads no chapter: it is built without one, whatever
  // chapter is open, and the parts that belong to a chapter are not in it (P11 follow-up 3)
  const bookLevel = profile.bookLevel === true;
  if (bookLevel && !isRecord(project)) return { ...empty, blocked: 'no-project' };
  if (bookLevel) for (const id of CHAPTER_PARTS) wanted.delete(id);
  const chapter = bookLevel ? null : items.find(item => item.id === chapterId);
  if (!chapter && !bookLevel) return { ...empty, blocked: 'no-chapter' };
  // A protected chapter refuses every task but the assistant's, which talks about the rest of the book: then nothing
  // of the chapter is read (its text, selection, summary and mentions), and the result says so (bookOnly)
  const bookOnly = !bookLevel && chapter.noAI === true;
  if (bookOnly && profile.bookWhenBlocked !== true) return { ...empty, blocked: 'noAI' };

  // --- The fixed parts: rules, working text, the author's instruction ---

  const content = bookOnly || bookLevel ? '' : (typeof text === 'string' ? text : asText(chapter.content)).replace(/\r\n?/g, '\n');
  const range = bookOnly || bookLevel ? { start: 0, end: 0 } : readRange(selection, cursor, content.length);

  // A payload without a tag to put it in (a write task that was given one) uses the neutral tag
  let payloadTag = spec.payloadTag !== undefined ? spec.payloadTag : profile.payloadTag;
  let payloadLabel = spec.payloadLabel || profile.payloadLabel;
  if (spec.payloadTag === undefined && !payloadTag && asText(spec.payload)) {
    payloadTag = TASK_PROFILES.custom.payloadTag;
  }
  if (bookOnly) payloadTag = null;
  if (payloadTag && !payloadLabel) payloadLabel = TASK_PROFILES.custom.payloadLabel;
  const payload = payloadTag
    ? (typeof spec.payload === 'string' ? spec.payload : content.slice(range.start, range.end))
    : '';

  const instruction = asText(spec.instruction).trim();
  const rules = Array.isArray(spec.rules) ? spec.rules.filter(rule => typeof rule === 'string' && rule !== '') : [];
  const head = [asText(spec.role).trim() || profile.role, languageRule(language), ...rules].join('\n');

  // --- The optional parts ---
  // items: what is included now; full: the size before the limit and budget
  // cuts; shrink: how the part gives way when the budget runs out

  const parts = {};
  const addPart = (id, where, label, included, full, shrink, extra = {}) => {
    const off = excluded.has(id);
    parts[id] = { id, where, label, items: off ? [] : included, full, shrink, state: off ? 'excluded' : 'sent', ...extra };
  };
  const whole = (id, where, label, value) => {
    addPart(id, where, label, [{ key: id, label, text: value }], value.length, 'whole');
  };

  const style = asText(project.style).trim();
  if (wanted.has('style') && style) whole('style', 'system', 'tyyliohje', style);

  const brief = asText(project.brief).trim();
  if (wanted.has('brief') && brief) whole('brief', 'system', 'käsikirjoituksen ydin', brief);

  const avoid = avoidItems(project.avoidWords);
  if (wanted.has('avoid') && avoid.length > 0) {
    whole('avoid', 'system', 'vältettävät sanat', `Älä käytä näitä sanoja tai ilmauksia: ${avoid.join(', ')}`);
  }

  const around = wanted.has('before') || wanted.has('after') ? surroundingText(content, range) : { before: '', after: '' };
  const before = wanted.has('before') ? tailLines(around.before, limits.before) : '';
  const afterText = profile.afterEndsAtScene ? sceneHead(around.after) : around.after;
  const after = wanted.has('after') ? headLines(afterText, limits.after) : '';
  if (before) {
    addPart('before', 'user', 'teksti ennen', [{ key: 'before', label: 'teksti ennen', text: before }], around.before.length, 'tail');
  }
  if (after) {
    addPart('after', 'user', 'teksti jälkeen', [{ key: 'after', label: 'teksti jälkeen', text: after }], afterText.length, 'head');
  }

  // Mentions are looked for in what is being sent, as capped by the limits
  // and before any budget cut; an excluded part is not searched. A task whose main text is the chapter's own
  // summary (Ehdota runko) looks there too (review of stage P8, A-07: the names part held none of its names).
  const ownSummary = !bookOnly && profile.mentionsInSummary === true && wanted.has('chapterSummary') && !excluded.has('chapterSummary')
    ? headLines(summaryLine(chapter), CHAPTER_SUMMARY_MAX_CHARS)
    : '';
  // The assistant's question can be about anyone the open chapter names, also far from the cursor (stage P9)
  const wholeChapter = profile.mentionsInChapter === true ? stripTodos(content) : '';
  const searched = [payload, excluded.has('before') ? '' : before, excluded.has('after') ? '' : after, instruction, ownSummary, wholeChapter].join('\n');
  const chosen = selectForContext({
    entries: Array.isArray(project.codex) ? project.codex : [],
    text: searched,
    include: Array.isArray(include) ? include : [],
    exclude: Array.from(excluded),
    detectMentions: MENTION_DETECTION,
    lemmas
  });
  const entryItems = (entries) => entries.map(entry => ({
    key: `codex:${entry.id}`,
    label: entry.name.trim(),
    text: formatEntry(entry)
  }));
  const addEntries = (id, where, label, entries) => {
    const included = entryItems(entries);
    addPart(id, where, label, included, itemsText(included).length, 'last');
  };
  if (wanted.has('codexAlways') && chosen.always.length > 0) {
    addEntries('codexAlways', 'system', `${folder}: aina mukana`, chosen.always);
  }
  if (wanted.has('codexMentioned') && chosen.mentioned.length > 0) {
    addEntries('codexMentioned', 'user', `${folder}: mainitut`, chosen.mentioned);
  }
  // Entries the author added by hand for this request go out with any task
  if (chosen.manual.length > 0) {
    addEntries('codexManual', 'user', `${folder}: käsin lisätyt`, chosen.manual);
  }

  if (wanted.has('names')) {
    const names = [...chosen.always, ...chosen.mentioned, ...chosen.manual].map(entry => entry.name.trim());
    // The proofreader is told to leave them alone; another task (a summary) how they are spelled
    const lead = profile.namesLead || 'Erisnimet ja termit, joita ei korjata';
    if (names.length > 0) whole('names', namesInUser ? 'user' : 'system', 'erisnimet', `${lead}: ${names.join(', ')}`);
  }

  if (wanted.has('summaries') && limits.summaries > 0) {
    // The chapters before this one; for the assistant (summariesAll) every other chapter. Numbered in reading order,
    // a chapter under another as 2.1 (chapterNumbers; a book without nested chapters 1, 2, 3 as before)
    const numbers = new Map(chapterNumbers(project.structure).map(row => [row.chapter, row.number]));
    const earlier = [];
    for (const item of items) {
      if (item === chapter) {
        if (summariesAll) continue;
        break;
      }
      if (isChapter(item)) earlier.push(item);
    }

    const lines = [];
    const skippedNoAI = [];
    earlier.forEach((item) => {
      const number = numbers.get(item);
      // A protected chapter contributes neither its text nor its summary
      if (item.noAI === true) {
        skippedNoAI.push(number);
        return;
      }
      const summary = headLines(summaryLine(item), SUMMARY_MAX_CHARS);
      if (!summary || excluded.has(`summary:${item.id}`)) return;
      const title = asText(item.title).trim();
      const label = title ? `Luku ${number}: ${title}` : `Luku ${number}`;
      // The chapter's text has changed after its summary: the row says so (the model reads the summary as it is)
      const stale = summaryState(item) === 'stale';
      lines.push({ key: `summary:${item.id}`, label, number, stale, text: `${label} – ${summary}` });
    });

    if (lines.length > 0) {
      // Over the limit the oldest chapters are left out first
      const kept = lines.slice();
      while (kept.length > 0 && itemsText(kept).length > limits.summaries) kept.shift();
      // offered: the chapters whose summaries would go if they all fitted, so that the row can name those left out
      addPart('summaries', 'user', 'tiivistelmät', kept, itemsText(lines).length, 'first', { skippedNoAI, offered: lines.map(line => line.number) });
      if (parts.summaries.state === 'sent' && kept.length < lines.length) {
        parts.summaries.state = kept.length > 0 ? 'cut' : 'dropped';
      }
    }
  }

  if (wanted.has('chapterSummary') && !bookOnly) {
    const own = headLines(summaryLine(chapter), CHAPTER_SUMMARY_MAX_CHARS);
    if (own) {
      whole('chapterSummary', 'user', 'luvun tiivistelmä', own);
      parts.chapterSummary.stale = summaryState(chapter) === 'stale';
    }
  }

  // --- Jatkuvuuskirja: the confirmed entries of the chapters before this one ---
  // Read only through the ledger's selectors, which leave out every chapter marked "Ei tekoälylle". An entry
  // counts whatever its place: one whose quote no longer stands in its chapter, and one without a quote, go
  // out like any other confirmed entry. An entry is sent once: what `ledger` carries is not repeated in
  // `ledgerState`, nor what those two carry in `ledgerOpen`.
  const keyed = wanted.has('ledger');
  if (LEDGER_PARTS.some(id => wanted.has(id))) {
    // Every Tarinakansio entry the working text names, whatever its sending state: matching is local
    const mentionedIds = Object.keys(chosen.mentionCounts).filter(id => chosen.mentionCounts[id] > 0);
    const taken = new Set();
    let nextKey = 1;
    // One entry as a line. With `ledger` in the task every line has a short id (K1, K2 …) a model can name
    const lineItem = (row, key) => ({
      key: `ledger:${row.entry.id}`,
      label: key || `Luku ${row.number}`,
      text: formatEntryLine(key ? { ...row, key } : row),
      ledger: {
        key: key || null, id: row.entry.id, chapterId: row.chapterId, number: row.number, title: asText(row.title),
        // The entry in a few words: what a finding's note calls it in place of the short id
        name: entryName(row),
        quote: asText(row.entry.quote), located: row.entry.located === true
      }
    });
    // The rows as items within a character limit; `fromEnd` keeps the last rows when the limit is met.
    // missing: rows that were left out before this (the confirmed entries that did not fit the part's budget)
    const addLedgerPart = (id, label, rows, limit, { shrink, fromEnd, missing = 0 }) => {
      const fresh = rows.filter(row => !taken.has(row.entry.id));
      if (fresh.length === 0) {
        // Nothing was chosen although there are entries (they did not fit, and the text names none of their
        // subjects): the part is listed as one that did not fit, so that the row can say how many were left out
        if (missing > 0 && !excluded.has(id)) {
          addPart(id, 'user', label, [], 0, shrink, { leftOut: missing });
          parts[id].state = 'dropped';
        }
        return;
      }
      if (excluded.has(id)) {
        const all = fresh.map(row => lineItem(row, null));
        addPart(id, 'user', label, all, itemsText(all).length, shrink);
        return;
      }
      const kept = fresh.slice();
      const size = (list) => list.reduce((sum, row) => sum + formatEntryLine({ ...row, key: keyed ? 'K0000' : undefined }).length + 1, 0);
      while (kept.length > 0 && size(kept) > limit) {
        if (fromEnd) kept.shift(); else kept.pop();
      }
      const items = kept.map(row => lineItem(row, keyed ? `K${nextKey++}` : null));
      kept.forEach(row => taken.add(row.entry.id));
      addPart(id, 'user', label, items, size(fresh), shrink, missing > 0 ? { leftOut: missing } : {});
      if (kept.length < fresh.length || missing > 0) parts[id].state = kept.length > 0 ? 'cut' : 'dropped';
    };

    if (wanted.has('ledger') && limits.ledger > 0) {
      // Every confirmed entry of the chapters before when they fit the limit (ruling K-1 of stage P5). When they
      // do not: the entries of the subjects the text names and every Aika entry, the newest within the limit.
      // In reading order either way; what was left out is counted, and the part then reads as cut
      const picked = selectForReview(project, chapterId, mentionedIds, { chars: excluded.has('ledger') ? Infinity : limits.ledger, text: searched, lemmas });
      addLedgerPart('ledger', 'Jatkuvuuskirja: aiemmat kirjaukset', picked.items, Infinity, { shrink: 'first', fromEnd: true, missing: picked.leftOut });
    }
    if (wanted.has('ledgerState') && limits.ledgerState > 0) {
      // The latest Tila and Fakta entries of the named subjects, at most three each; in reading order, so the
      // oldest give way first. A subject without a Tarinakansio link is named by its name in the working text
      const rows = stateBefore(project, chapterId, mentionedIds, { text: searched, lemmas }).slice().reverse();
      addLedgerPart('ledgerState', 'Jatkuvuuskirja: mainittujen tila', rows, limits.ledgerState, { shrink: 'first', fromEnd: true });
    }
    if (wanted.has('ledgerOpen') && limits.ledgerOpen > 0) {
      // What is promised and not yet resolved before this chapter, the newest first
      const rows = openPromises(project, { forModel: true, newestFirst: true, limit: LEDGER.OPEN_PROMISES, before: chapterId });
      addLedgerPart('ledgerOpen', 'Jatkuvuuskirja: avoimet lupaukset', rows, limits.ledgerOpen, { shrink: 'last', fromEnd: false });
    }
  }

  // --- Layout ---

  const partBlock = (id) => {
    // The continuity check reads every entry it is given in one block, a line and an id each
    if (keyed && LEDGER_PARTS.includes(id)) {
      if (id !== 'ledger') return [];
      const lines = LEDGER_PARTS.flatMap(part => (parts[part] ? parts[part].items : []));
      return lines.length > 0 ? [block(PART_TAGS.ledger, itemsText(lines))] : [];
    }
    // The assistant's summaries are of the whole book, not only of the chapters before (its own tag says so)
    const tag = id === 'summaries' && summariesAll && profile.summariesTag ? profile.summariesTag : PART_TAGS[id];
    return parts[id] && parts[id].items.length > 0 ? [block(tag, itemsText(parts[id].items))] : [];
  };
  const instructionTag = asText(spec.instructionTag).trim() || profile.instructionTag || 'ohje';
  const render = () => {
    const system = [head, ...systemParts.flatMap(partBlock)];
    const user = userParts.flatMap(partBlock);
    if (payloadTag && payload) user.push(block(payloadTag, payload));
    user.push(...partBlock('after'));
    if (instruction) user.push(block(instructionTag, instruction));
    return { system: system.join('\n\n'), user: user.join('\n\n') };
  };

  // --- Budget ---

  let out = render();
  const size = () => out.system.length + out.user.length;
  const dropped = [];

  // Rules, working text and instruction are never dropped. When they alone do
  // not fit, nothing else is sent either and the caller must not send.
  const saved = {};
  for (const id of Object.keys(parts)) {
    saved[id] = parts[id].items;
    parts[id].items = [];
  }
  const fixed = render();
  for (const id of Object.keys(parts)) parts[id].items = saved[id];
  const overBudget = fixed.system.length + fixed.user.length > budgetChars;

  if (overBudget) {
    for (const id of DROP_ORDER) {
      const part = parts[id];
      if (!part || part.items.length === 0) continue;
      part.items = [];
      part.state = 'dropped';
      dropped.push(id);
    }
    out = render();
  } else {
    for (const id of DROP_ORDER) {
      if (size() <= budgetChars) break;
      const part = parts[id];
      if (!part || part.items.length === 0) continue;

      while (size() > budgetChars && part.items.length > 0) {
        if (part.shrink === 'head' || part.shrink === 'tail') {
          // The lines farthest from the working text go first
          const current = part.items[0].text;
          const room = current.length - (size() - budgetChars);
          const shorter = part.shrink === 'tail' ? tailLines(current, room) : headLines(current, room);
          part.items = shorter && shorter.length < current.length ? [{ ...part.items[0], text: shorter }] : [];
        } else if (part.shrink === 'first') {
          part.items = part.items.slice(1);
        } else if (part.shrink === 'last') {
          part.items = part.items.slice(0, -1);
        } else {
          // Half a style guide is worse than a visible "ei mahtunut"
          part.items = [];
        }
        part.state = part.items.length > 0 ? 'cut' : 'dropped';
        out = render();
      }
      dropped.push(id);
    }
  }

  // --- Result ---

  const list = [];
  const push = (id, label, where, value, fullChars, state, locked, extra = {}) => {
    list.push({ id, label, where, text: value, chars: value.length, tokens: tokens(value.length), fullChars, state, locked, ...extra });
  };
  const pushPart = (id) => {
    const part = parts[id];
    if (!part) return;

    let label = part.label;
    const extra = {};
    if (part.shrink === 'first' || part.shrink === 'last') {
      extra.items = part.items.map(item => ({
        key: item.key, label: item.label, chars: item.text.length, text: item.text,
        // An entry of Jatkuvuuskirja: its short id in this request, its own id and chapter, and its quote
        ...(item.ledger ? { ledger: item.ledger } : null)
      }));
    }
    if (id === 'summaries') {
      // The chapters in brackets, so that their numbers do not run into the size after the label on the row
      // ('tiivistelmät (luvut 1–2, 4) 438', not 'tiivistelmät 1–2, 4 438': stage P9 fix round 1, C-05)
      const numbers = part.items.map(item => item.number);
      const chapters = (list) => `${list.length === 1 ? 'luku' : 'luvut'} ${numberRanges(list)}`;
      // The summaries that are older than their chapter's text, named after the chapters
      const stale = part.items.filter(item => item.stale).map(item => item.number);
      extra.skippedNoAI = part.skippedNoAI;
      extra.staleChapters = stale;
      const inside = [numbers.length > 0 ? chapters(numbers) : '', stale.length > 0 ? `${STALE_WORD}: ${chapters(stale)}` : ''].filter(Boolean);
      if (inside.length > 0) label = `${label} (${inside.join('; ')})`;
      // What did not fit is named by the chapters left out, not by those sent: 'Ei mahtunut: tiivistelmät (luku 1)'
      // when only chapter 4's went (P9 follow-up, review A-01). The label on the line stays the chapters sent.
      const left = (Array.isArray(part.offered) ? part.offered : []).filter(number => !numbers.includes(number));
      if ((part.state === 'cut' || part.state === 'dropped') && left.length > 0) {
        extra.leftOutChapters = left;
        extra.missingLabel = `${part.label} (${chapters(left)})`;
      }
    }
    if (id === 'chapterSummary' && part.stale && part.items.length > 0) {
      extra.stale = true;
      label = `${label} (${STALE_WORD})`;
    }
    // The confirmed entries of the earlier chapters that did not fit the part's own budget (selectForReview)
    if (id === 'ledger' && part.leftOut > 0) extra.leftOut = part.leftOut;
    push(id, label, part.where, itemsText(part.items), part.full, part.state, false, extra);
  };

  push('task', 'tehtävän säännöt', 'system', head, head.length, 'sent', true);
  // In the order they are sent
  [...systemParts, ...userParts].forEach(pushPart);
  if (payloadTag) push('payload', payloadLabel, 'user', payload, payload.length, payload ? 'sent' : 'empty', true);
  pushPart('after');
  // "oma ohje" is what the author wrote; a task sending a rule text of its own names it (editTask's instructionLabel)
  const instructionLabel = asText(spec.instructionLabel).trim() || 'oma ohje';
  if (instruction) push('instruction', instructionLabel, 'user', instruction, instruction.length, 'sent', true);

  const totalChars = size();
  return {
    ...empty,
    system: out.system,
    messages: out.user ? [{ role: 'user', content: out.user }] : [],
    parts: list,
    totalChars,
    totalTokens: tokens(totalChars),
    overBudget,
    blocked: out.user ? null : 'empty',
    dropped,
    // The open chapter is marked "Ei tekoälylle" and the task talks about the rest of the book (the assistant)
    ...(bookOnly ? { bookOnly: true } : {}),
    // A task of the whole book (the character tools): no chapter was read, and the row's note says what can give way
    ...(bookLevel ? { bookLevel: true } : {}),
    // The summaries are of every other chapter, not only of those before (the assistant's talk): the row says so
    ...(summariesAll && wanted.has('summaries') ? { summariesAll: true } : {})
  };
}

/**
 * The "Mitä malli näkee" row as text. The numbers of the line are
 * characters; the total is an estimate in tokens.
 * @returns {{ line: string, total: string, dropped: string }}
 */
function describeParts(built, folder = 'Tarinakansio') {
  const list = built && Array.isArray(built.parts) ? built.parts : [];
  const byId = {};
  for (const part of list) byId[part.id] = part;

  const sentChars = (id) => {
    const part = byId[id];
    return part && (part.state === 'sent' || part.state === 'cut') ? part.chars : 0;
  };
  const sum = (ids) => ids.reduce((total, id) => total + sentChars(id), 0);

  const segments = [];
  const segment = (label, chars) => {
    if (chars > 0) segments.push(`${label} ${formatCount(chars)}`);
  };
  const own = (id) => segment(byId[id] ? byId[id].label : '', sentChars(id));

  own('payload');
  segment('ympäröivä teksti', sum(['before', 'after']));
  own('style');
  own('brief');
  own('avoid');
  segment(folder, sum(['codexAlways', 'codexMentioned', 'codexManual']));
  own('names');
  own('summaries');
  own('chapterSummary');
  segment('Jatkuvuuskirja', sum(LEDGER_PARTS));
  own('instruction');

  // A part sent in part says so in its own brackets when its label has them ('x (y; osa)', never 'x (y) (osa)': P9
  // verify round 1). The summaries name the chapters that were left out instead (missingLabel: P9 follow-up, A-01)
  const cutLabel = (label) => (/\)$/.test(label) ? `${label.slice(0, -1)}; osa)` : `${label} (osa)`);
  const missing = list
    .filter(part => part.state === 'dropped' || part.state === 'cut')
    .map(part => part.missingLabel || (part.state === 'cut' ? cutLabel(part.label) : part.label));

  return {
    line: `Lähetetään: ${segments.join(' · ')}`.trimEnd(),
    total: `noin ${formatCount(built ? built.totalTokens : 0)} / ${formatCount(built ? built.budgetTokens : 0)} tokenia`,
    dropped: missing.length > 0 ? `Ei mahtunut: ${missing.join(', ')}` : ''
  };
}

/**
 * What a build always sends, in the words of its own parts, for the note under the row's list: the payload and the
 * instruction by their labels, as one Finnish list (`hahmotyypit ja tehtävä`; `hahmon tiedot, vastaukset ja tehtävä`).
 * A task of the whole book has its own payload (Suunnittele hahmot, Uusi hahmo), so the note names that, not another
 * dialog's (the P11 follow-up 3, conformance review C-03). '' when the build has neither.
 */
function alwaysSentWords(built) {
  const list = built && Array.isArray(built.parts) ? built.parts : [];
  const words = [];
  for (const id of ['payload', 'instruction']) {
    const part = list.find(item => isRecord(item) && item.id === id);
    const label = part ? asText(part.label).trim() : '';
    if (label) words.push(...label.split(/\s+ja\s+/).map(word => word.trim()).filter(Boolean));
  }
  if (words.length <= 1) return words.join('');
  return `${words.slice(0, -1).join(', ')} ja ${words[words.length - 1]}`;
}

module.exports = {
  buildContext,
  describeParts,
  alwaysSentWords,
  isChapterBlocked,
  chaptersInOrder,
  readSummary,
  normalizeContextFields,
  stripTodos,
  tailLines,
  headLines,
  DROP_ORDER,
  LEDGER_PARTS,
  TASK_PROFILES,
  LANGUAGE_RULES,
  UNCALIBRATED_MARGIN,
  MENTION_DETECTION,
  MESSAGES
};
