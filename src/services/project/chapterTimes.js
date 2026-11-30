/**
 * When a chapter's text and its summary last changed, and the chapter tree
 *
 * Three optional times on a chapter, ISO strings:
 *   textModified   set by every path that changes the chapter's text (content)
 *   synopsisAt     set when the summary in use (readSummary) changes
 *   synopsisAIAt   set when the AI summary (synopsisAI) is written
 * A file from before these has none of them. A missing time means "not known", never "old":
 * summaryState answers 'unknown' and nothing is claimed about the summary's age.
 *
 * stampEdits is where the times are set: the app's project setter passes every update of the
 * project through it (app.js), after followEdits, so no path that writes a chapter's text or its
 * summary can leave the time behind. A writer that knows better sets the time itself in the same
 * update (a restored tilannekuva brings its own, an accepted AI summary is as old as the text it
 * was made from), and an update that set a time is left as it is.
 *
 * The tree helpers walk children, so a chapter under another chapter is found by its id.
 *
 * Pure functions, no DOM (test/services/chapterTimes.test.js).
 */

const { readSummary } = require('./chapterSummary.js');

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const textOf = (value) => (typeof value === 'string' ? value : '');
const trimmed = (value) => textOf(value).trim();

// A time as it is stored: a Date, a number of milliseconds or an ISO string; nothing given is now
function iso(now) {
  if (typeof now === 'string' && now) return now;
  const date = now instanceof Date ? now : new Date(typeof now === 'number' ? now : Date.now());
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

// A stored time in milliseconds; null when it is missing or cannot be read
function timeOf(value) {
  if (typeof value !== 'string' || !value) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

/** The chapter with its text marked as changed now. */
function touchText(chapter, now) {
  return isRecord(chapter) ? { ...chapter, textModified: iso(now) } : chapter;
}

/** The chapter with its summary in use marked as changed now. */
function touchSynopsis(chapter, now) {
  return isRecord(chapter) ? { ...chapter, synopsisAt: iso(now) } : chapter;
}

/** The chapter with its AI summary marked as written now. */
function touchSynopsisAI(chapter, now) {
  return isRecord(chapter) ? { ...chapter, synopsisAIAt: iso(now) } : chapter;
}

/**
 * How the summary in use stands against the chapter's text.
 * @returns {'none'|'fresh'|'stale'|'unknown'} none: the chapter has no summary; stale: the text has
 *   changed after the summary; unknown: either time is missing (an older file)
 */
function summaryState(chapter) {
  if (!readSummary(chapter)) return 'none';
  const text = timeOf(chapter.textModified);
  const summary = timeOf(chapter.synopsisAt);
  if (text === null || summary === null) return 'unknown';
  return text > summary ? 'stale' : 'fresh';
}

// ---------------------------------------------------------------------------
// The chapter tree
// ---------------------------------------------------------------------------

/** Every item of a structure in reading order, children after their parent. */
function flatChapters(structure) {
  const items = [];
  const walk = (list) => {
    for (const item of Array.isArray(list) ? list : []) {
      if (!isRecord(item)) continue;
      items.push(item);
      walk(item.children);
    }
  };
  walk(structure);
  return items;
}

/**
 * Every item of a structure in reading order with the number the chapter list shows: a top-level item is numbered by
 * its place ('2'), an item under another by its parent's number and its own place ('2.1'). The sidebar and the card
 * view number the top level only, so a chapter under another one is told apart this way where all chapters are
 * listed (the split view's chapter list; review C-08 of stages P1–P2).
 * @returns {Array<{chapter: object, number: string, depth: number}>}
 */
function outlineNumbers(structure) {
  const rows = [];
  const walk = (list, prefix, depth) => {
    let place = 0;
    for (const item of Array.isArray(list) ? list : []) {
      if (!isRecord(item)) continue;
      place += 1;
      const number = prefix ? `${prefix}.${place}` : String(place);
      rows.push({ chapter: item, number, depth });
      walk(item.children, number, depth + 1);
    }
  };
  walk(structure, '', 0);
  return rows;
}

// A folder without text of its own is a heading, not a chapter (the rule of contextBuilder.js and ledger.js)
const isChapterItem = (item) => isRecord(item) && (item.type !== 'folder' || textOf(item.content).trim() !== '');
// A heading folder takes a place in the numbering only when there is a chapter under it
const holdsChapter = (item) => Array.isArray(item.children) && item.children.some(child => isChapterItem(child) || (isRecord(child) && holdsChapter(child)));

/**
 * The chapters of a structure in reading order, each with the one number the author and the model read (ruling 4.1 of
 * amendment A13 of the long-manuscript program): a top-level chapter by its place, as a number (2); a chapter under
 * another by its parent's number and its own place, as text ('2.1'), as outlineNumbers numbers them. A folder without
 * text of its own is a heading, not a chapter: it takes a place when it holds chapters (its children are then 1.1, 1.2)
 * and none when it holds none. So a book without nested chapters is numbered 1, 2, 3 … exactly as the flat count of
 * its chapters numbered it before, and every prompt of such a book stays as it was.
 * @returns {Array<{chapter: object, id: string, number: number|string, depth: number}>}
 */
function chapterNumbers(structure) {
  return numberedItems(structure).filter(row => !row.heading).map(({ heading, ...row }) => row);
}

// The walk of chapterNumbers: every chapter, and every heading folder that holds chapters (heading: true), with its place
function numberedItems(structure) {
  const rows = [];
  const walk = (list, prefix, depth) => {
    let place = 0;
    for (const item of Array.isArray(list) ? list : []) {
      if (!isRecord(item)) continue;
      const chapter = isChapterItem(item);
      if (!chapter && !holdsChapter(item)) continue;
      place += 1;
      const number = prefix ? `${prefix}.${place}` : place;
      rows.push({ chapter: item, id: item.id, number, depth, heading: !chapter });
      walk(item.children, String(number), depth + 1);
    }
  };
  walk(structure, '', 0);
  return rows;
}

/**
 * Every item of a structure in reading order, folders too, as a list that shows them all reads them (the split view):
 * a chapter with its number of chapterNumbers, a heading folder that holds chapters with the place its chapters' numbers
 * begin with (`1. Osa` over `1.1`, the lead's close of the P11 follow-up 2: the verifier's N-2), an empty folder with
 * none (fix round 1, review C-07: the split view's list numbered an empty folder, so `3. Kirjasto` stood beside
 * `Luku 2: Kirjasto`).
 * @returns {Array<{chapter: object, number: number|string|null, depth: number}>}
 */
function itemNumbers(structure) {
  const numbers = new Map(numberedItems(structure).map(row => [row.chapter, row.number]));
  return outlineNumbers(structure).map(row => ({ ...row, number: numbers.has(row.chapter) ? numbers.get(row.chapter) : null }));
}

/**
 * Chapter numbers that the removed StoryContinuityTracker stored as indices of project.structure (Tarinan tiedot and
 * Paikat: a place's `firstMentioned`, the `appearances` of a character or a place), as the author reads chapter numbers
 * now: the number chapterNumbers gives the top-level item at that index (the final review, K-13; A13's ruling 4.1, one
 * numbering wherever the author reads a chapter number: `index + 1` differed after a heading folder, a nested chapter or
 * a move). An index that is not a whole number, has no item or names a folder without its own number (a heading) has
 * none: storedChapterNumber gives null, storedChapterNumbers leaves it out and keeps the order of the rest.
 */
function storedChapterNumbers(structure, indices) {
  if (!Array.isArray(structure) || !Array.isArray(indices)) return [];
  const numbers = new Map(chapterNumbers(structure).map(row => [row.chapter, row.number]));
  const numberAt = (index) => (Number.isInteger(index) && index >= 0 && index < structure.length && numbers.has(structure[index])
    ? numbers.get(structure[index])
    : null);
  return indices.map(numberAt).filter(number => number !== null);
}

function storedChapterNumber(structure, index) {
  const [number] = storedChapterNumbers(structure, [index]);
  return number === undefined ? null : number;
}

/**
 * The line `Esiintyy N luvussa: a, b, c…` of such stored indices, counted and listed from one list: the numbers
 * storedChapterNumbers gives (the lead's nit round, NR1-03: the count was of every stored index and the list of the
 * numbered ones among the first five, so `Esiintyy 3 luvussa: 4` read for stored 0, 3, 4). An index without a number
 * is neither counted nor listed.
 * @returns {{count: number, shown: Array, more: boolean}} count: the numbered indices; shown: the first `limit` of
 *   them, in the stored order; more: whether there are more than shown
 */
function storedChapterList(structure, indices, limit = 5) {
  const all = storedChapterNumbers(structure, indices);
  const max = Number.isInteger(limit) && limit >= 0 ? limit : 5;
  return { count: all.length, shown: all.slice(0, max), more: all.length > max };
}

/** An item's line in such a list: `2. Kirjasto`, `2.1 Kellari`, `3. Osa`, an empty folder by its title only. */
function itemLabel(row, title) {
  const name = textOf(title).trim() || 'Nimetön luku';
  if (!row || row.number === null || row.number === undefined) return name;
  return row.depth === 0 ? `${row.number}. ${name}` : `${row.number} ${name}`;
}

// A chapter number as the model writes it: 2, 2.1, 2.1.3 (a full stop that ends a sentence is not part of it)
const NUMBER_TEXT = /^\d{1,4}(?:\.\d{1,4})*$/;

/** True for a number chapterNumbers gives: a whole number from 1, or text such as '2.1'. */
function isChapterNumber(value) {
  if (Number.isInteger(value)) return value > 0;
  return typeof value === 'string' && NUMBER_TEXT.test(value) && !/^0+(?:\.|$)/.test(value);
}

/**
 * The chapter number a text names: 'Luku 2.1', 'luku 2', '2.1', '2.' (the sentence's stop is not part of it). A whole
 * number is a number (2), a nested one text ('2.1'), as chapterNumbers gives them; null when the text names none.
 * 'Luku 2' never reads as 2.1, nor 'Luku 2.1' as 2.
 * @param {string|number} value
 * @returns {number|string|null}
 */
function readChapterNumber(value) {
  if (Number.isInteger(value)) return value > 0 ? value : null;
  const text = typeof value === 'number' ? String(value) : textOf(value);
  const match = /(?:^|[^\p{L}\p{N}.])(\d{1,4}(?:\.\d{1,4})*)(?![\p{N}]|\.\d)/u.exec(` ${text}`);
  if (!match) return null;
  const digits = match[1];
  if (/^\d+$/.test(digits)) return Number(digits) > 0 ? Number(digits) : null;
  return isChapterNumber(digits) ? digits : null;
}

/** The same chapter number, whether it is given as 2 or '2'. */
const sameChapterNumber = (a, b) => isChapterNumber(a) && isChapterNumber(b) && String(a) === String(b);

/** Reading order of two chapter numbers: 2 before 2.1 before 2.2 before 3, 2.9 before 2.10. */
function compareChapterNumbers(a, b) {
  const parts = (value) => String(value).split('.').map(Number);
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] === undefined) return -1;
    if (y[i] === undefined) return 1;
    if (x[i] !== y[i]) return x[i] - y[i];
  }
  return 0;
}

/** True when some chapter of the structure stands under another item: its numbers are then like 2.1. */
function hasNestedChapters(structure) {
  return chapterNumbers(structure).some(row => row.depth > 0);
}

/** The chapter with an id, children included; null when there is none. */
function findChapter(structure, id) {
  if (id === undefined || id === null) return null;
  const walk = (list) => {
    for (const item of Array.isArray(list) ? list : []) {
      if (!isRecord(item)) continue;
      if (item.id === id) return item;
      const inside = walk(item.children);
      if (inside) return inside;
    }
    return null;
  };
  return walk(structure);
}

/**
 * The structure with fn(chapter) in place of the chapter with an id. Nothing is changed in place:
 * the chapter's parents are new objects too. The same array when the chapter is not there or fn
 * gives the chapter back as it was.
 */
function updateChapter(structure, id, fn) {
  if (!Array.isArray(structure) || id === undefined || id === null || typeof fn !== 'function') return structure;
  let done = false;
  const walk = (list) => {
    let out = null;
    for (let index = 0; index < list.length && !done; index++) {
      const item = list[index];
      if (!isRecord(item)) continue;
      let next = item;
      if (item.id === id) {
        done = true;
        next = fn(item);
      } else if (Array.isArray(item.children) && item.children.length > 0) {
        const children = walk(item.children);
        if (children !== item.children) next = { ...item, children };
      }
      if (next !== item) {
        out = list.slice();
        out[index] = next;
        break;
      }
    }
    return out || list;
  };
  return walk(structure);
}

// ---------------------------------------------------------------------------
// The times follow the writes
// ---------------------------------------------------------------------------

const SUMMARY_FIELDS = ['synopsis', 'synopsisManual', 'synopsisAI', 'synopsisAIPending'];

// One chapter after an update: `old` is the same chapter before it
function stampChapter(old, chapter, time) {
  let out = chapter;
  if (chapter.textModified === old.textModified && textOf(old.content) !== textOf(chapter.content)) {
    out = touchText(out, time());
  }
  if (SUMMARY_FIELDS.some(field => old[field] !== chapter[field])) {
    if (chapter.synopsisAt === old.synopsisAt && readSummary(old) !== readSummary(chapter)) {
      out = touchSynopsis(out, time());
    }
    const ai = trimmed(chapter.synopsisAI);
    if (ai && chapter.synopsisAIAt === old.synopsisAIAt && ai !== trimmed(old.synopsisAI)) {
      out = touchSynopsisAI(out, time());
    }
  }
  return out;
}

function stamped(prev, next, edit, now) {
  if (!isRecord(prev) || !isRecord(next) || prev === next) return next;
  // Another project took this one's place: its times are its own, also where a chapter id repeats
  if (isRecord(edit) && edit.opened === true) return next;
  const before = prev.structure;
  const after = next.structure;
  if (before === after || !Array.isArray(before) || !Array.isArray(after)) return next;

  // Read once, and only when something changed
  let at = null;
  const time = () => at || (at = iso(now));

  let byId = null;
  const oldOf = (item, siblings, index) => {
    const beside = Array.isArray(siblings) ? siblings[index] : null;
    if (isRecord(beside) && beside.id === item.id) return beside;
    // Reordered, added or removed: by its id, wherever it stood
    if (!byId) byId = new Map(flatChapters(before).map(chapter => [chapter.id, chapter]));
    return byId.get(item.id) || null;
  };

  const walk = (list, oldList) => {
    let out = null;
    list.forEach((item, index) => {
      if (!isRecord(item)) return;
      const old = oldOf(item, oldList, index);
      // A chapter that is new in the project (an import) comes with its own times
      if (!old || old === item) return;
      let chapter = stampChapter(old, item, time);
      if (Array.isArray(item.children) && item.children.length > 0 && item.children !== old.children) {
        const children = walk(item.children, old.children);
        if (children !== item.children) chapter = { ...chapter, children };
      }
      if (chapter === item) return;
      if (!out) out = list.slice();
      out[index] = chapter;
    });
    return out || list;
  };

  const structure = walk(after, before);
  return structure === after ? next : { ...next, structure };
}

/**
 * The project after an update, with the times of what the update changed. Where the update
 * changed a chapter's `content` and left its `textModified` as it was, the text is marked as
 * changed now; the same for the summary in use (`synopsisAt`) and the AI summary (`synopsisAIAt`).
 * A chapter whose update set the time itself, a chapter that is new in the project and a chapter
 * that did not change are returned as they are. Chapters are compared by id, children walked.
 *
 * @param {object} prev the project before the update
 * @param {object} next the project the update made (not changed; returned as it is when no time moved)
 * @param {{ opened?: boolean }} [edit] the setter's second argument; `opened: true` says that `next`
 *   is another project (Avaa, Uusi projekti, a recovery copy), so nothing in it is compared with `prev`
 * @param {Date|number|string} [now] the time to write; the clock when left out
 * @returns {object}
 */
function stampEdits(prev, next, edit, now) {
  // This runs inside the state update that writes the text: the write itself must go through
  try {
    return stamped(prev, next, edit, now);
  } catch (error) {
    console.error('[Chapters] The times of a change could not be written:', error);
    return next;
  }
}

/**
 * A chapter that comes into the project from outside (an import): the text and the summary it
 * brings are of the same moment.
 */
function stampImported(chapter, now) {
  if (!isRecord(chapter)) return chapter;
  const at = iso(now);
  let out = chapter;
  if (textOf(chapter.content).trim()) out = touchText(out, at);
  if (readSummary(chapter)) out = touchSynopsis(out, at);
  return out;
}

module.exports = {
  touchText,
  touchSynopsis,
  touchSynopsisAI,
  summaryState,
  flatChapters,
  outlineNumbers,
  isChapterItem,
  chapterNumbers,
  itemNumbers,
  itemLabel,
  storedChapterNumber,
  storedChapterNumbers,
  storedChapterList,
  isChapterNumber,
  readChapterNumber,
  sameChapterNumber,
  compareChapterNumbers,
  hasNestedChapters,
  findChapter,
  updateChapter,
  stampEdits,
  stampImported
};
