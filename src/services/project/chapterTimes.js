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
  findChapter,
  updateChapter,
  stampEdits,
  stampImported
};
