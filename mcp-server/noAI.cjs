/**
 * mcp-server/noAI.cjs - "Ei tekoälylle" in the MCP server (the final review, K-01; the lead's ruling)
 *
 * The MCP server hands a FAUST project to the model of Claude Desktop. CLAUDE.md is binding: a chapter marked
 * "Ei tekoälylle" never goes to a model in any form. Every read of the server goes through this file:
 *   - a protected chapter is listed, where the server lists chapters, by its title and the note
 *     `merkitty ”Ei tekoälylle”`, never with its text, its summaries, its word count, its versions, its entries or
 *     anything else the chapter holds (chapterRows, resourceDescription, projectForModel);
 *   - a read of the chapter itself and a write into it are refused with a sentence that says why (chapterRefusal);
 *   - copies made from it elsewhere in the project file are left out: the chapter in a Tilannekuva, a bookmark's
 *     excerpt, a usage row of the chapter (projectForModel), and any other text of the project that holds a passage
 *     of it, as the app's wire guard (utils/noAIGuard.js) reads one, is replaced by a note (withoutProtectedText). The
 *     server runs this over every answer it builds of project data (get_chapters' summaries, get_characters,
 *     get_locations, get_project_info, faust://project/current) before it writes the answer as JSON, so the strings
 *     themselves are read, not their JSON form (the lead's nit round, NR1-02);
 *   - every answer is checked last by the app's own wire guard (utils/noAIGuard.js): an answer that still carries a
 *     protected chapter's text is not given (guardText), as the app refuses such a request. A JSON answer is read both
 *     as it is and by the strings in it, joined with line breaks, as the wire guard reads a tool call's input: JSON
 *     writes a line break as \n and a straight quote as \", and the guard's windows and lines do not match across
 *     those (NR1-02). The check is never weaker than the app's: a protected title is passed over only where the server
 *     itself writes it (a title alone, a JSON value, NOAI_TEXT's frames) and only when it is long enough to match on its
 *     own (titleWhere; the lead's nit round, NR2-01 and LC-01);
 *   - numbers taken from a protected chapter are not given either (NR1-10): the project's word total leaves its words
 *     out (wordTotal), and a character's or a place's stored appearances leave out the indices of protected chapters
 *     (withoutProtectedAppearances). The app itself sends neither to a model.
 *
 * A protected chapter is the app's: an item of `structure` at any depth whose `noAI` is true (contextBuilder.js
 * isChapterBlocked, noAIGuard.js protectedChapters); a child is protected by its own mark. The marks are read from
 * every project given to protectionOf: the server passes its loaded copy and the file as it is on disk now, so a
 * chapter the author marked after the project was loaded is protected too. Such a mark is also set on the loaded copy
 * (adoptMarks), so the server's own save never writes the file with fewer marks than it read (NR1-01).
 *
 * Pure CommonJS (the server is an ES module package and imports this file; Jest tests it:
 * test/services/mcpNoAI.test.js). Nothing else of the server changes here.
 */

const { protectedChapters, findProtected, buildGuardIndex, MIN_SEGMENT } = require('../utils/noAIGuard.js');

const NOAI_TEXT = Object.freeze({
  // What stands in place of a protected chapter's text where the server lists chapters
  note: 'merkitty ”Ei tekoälylle”',
  untitled: 'Nimetön luku',
  read: (title) => `Luku ”${title}” on merkitty ”Ei tekoälylle”: sen tekstiä, tiivistelmää tai muuta siitä otettua ei anneta mallille.`,
  write: (title) => `Luku ”${title}” on merkitty ”Ei tekoälylle”: tekoäly ei kirjoita siihen.`,
  answer: (title) => `Vastausta ei annettu: siinä oli tekstiä luvusta ”${title}”, joka on merkitty ”Ei tekoälylle”.`,
  // In place of a text of the project that holds a passage of a protected chapter (another chapter's copy of it)
  leftOut: (title) => `(jätetty pois: tekstiä luvusta ”${title}”, joka on merkitty ”Ei tekoälylle”)`
});

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const titleOf = (item) => (isRecord(item) && typeof item.title === 'string' && item.title.trim() ? item.title.trim() : NOAI_TEXT.untitled);
const hasId = (item) => isRecord(item) && (typeof item.id === 'string' || typeof item.id === 'number');

/**
 * The protected chapters of one or more projects (the loaded copy and the file on disk).
 * @param {...object} projects
 * @returns {{ids: Set<string>, titles: string[], index: Array}} ids: the protected items' ids, as strings; titles: their
 *   titles; index: the wire guard's index of their text and summaries
 */
function protectionOf(...projects) {
  const ids = new Set();
  const titles = new Set();
  const chapters = [];
  for (const project of projects) {
    if (!isRecord(project)) continue;
    const walk = (items) => {
      for (const item of Array.isArray(items) ? items : []) {
        if (!isRecord(item)) continue;
        if (item.noAI === true) {
          if (hasId(item)) ids.add(String(item.id));
          titles.add(titleOf(item));
        }
        walk(item.children);
      }
    };
    walk(project.structure);
    chapters.push(...protectedChapters(project));
  }
  return { ids, titles: Array.from(titles), index: buildGuardIndex(chapters) };
}

/**
 * Set `noAI: true` on every item of the project, at any depth, whose id another project protectionOf read marks (the
 * file on disk, marked in FAUST after load_project). The server saves its loaded copy over the file (write_chapter,
 * create_chapter), and without this the save took the mark away: the chapter then went to the model, and FAUST read it
 * as unprotected the next time it opened the file (the lead's nit round, NR1-01). Nothing else of the copy changes; a
 * mark is never taken away here.
 * @param {object} project the loaded copy (changed in place) @param {object} marks protectionOf(...)
 * @returns {number} how many items were marked now
 */
function adoptMarks(project, marks) {
  if (!isRecord(project) || !marks || !(marks.ids instanceof Set) || marks.ids.size === 0) return 0;
  let marked = 0;
  const walk = (items, depth) => {
    if (depth > 40) return;
    for (const item of Array.isArray(items) ? items : []) {
      if (!isRecord(item)) continue;
      if (item.noAI !== true && hasId(item) && marks.ids.has(String(item.id))) {
        item.noAI = true;
        marked += 1;
      }
      walk(item.children, depth + 1);
    }
  };
  walk(project.structure, 0);
  return marked;
}

/** True for an item marked Ei tekoälylle, here or (by its id) in any project protectionOf read. */
function isProtected(item, marks) {
  if (!isRecord(item)) return false;
  if (item.noAI === true) return true;
  return !!(marks && marks.ids instanceof Set && hasId(item) && marks.ids.has(String(item.id)));
}

// A protected item as the server may show it: what it is and where, never what it holds. Its children are chapters of
// their own, each shown by its own mark
function stub(item, marks) {
  const shown = { id: item.id, title: titleOf(item), noAI: true, note: NOAI_TEXT.note };
  if (item.type !== undefined) shown.type = item.type;
  if (item.order !== undefined) shown.order = item.order;
  if (Array.isArray(item.children)) shown.children = filterItems(item.children, marks);
  return shown;
}

/** The items of a structure with every protected item, at any depth, replaced by its title and the note. */
function filterItems(items, marks) {
  if (!Array.isArray(items)) return items;
  return items.map((item) => {
    if (!isRecord(item)) return item;
    if (isProtected(item, marks)) return stub(item, marks);
    return Array.isArray(item.children) ? { ...item, children: filterItems(item.children, marks) } : item;
  });
}

/**
 * The rows of get_chapters (the top-level items, as the server has always listed them): a protected one by its title
 * and the note, without its summary and its word count.
 */
function chapterRows(project, marks) {
  const structure = isRecord(project) && Array.isArray(project.structure) ? project.structure : [];
  return structure.map((ch, i) => (isProtected(ch, marks)
    ? { index: i, id: ch && ch.id, title: titleOf(ch), noAI: true, note: NOAI_TEXT.note }
    : {
      index: i,
      id: ch.id,
      title: ch.title,
      synopsis: withoutProtectedText(ch.synopsis, marks),
      // Counted as wordTotal counts (an empty chapter has 0 words; the check of the lead's fixes, RN-2)
      wordCount: typeof ch.content === 'string' ? ch.content.split(/\s+/).filter(Boolean).length : 0
    }));
}

/**
 * Why the server may not read (get_chapter_content, faust://chapter/…) or write (write_chapter) a chapter, or null.
 * @param {object} chapter @param {object} marks protectionOf(...) @param {'read'|'write'} use
 * @returns {string|null}
 */
function chapterRefusal(chapter, marks, use) {
  if (!isProtected(chapter, marks)) return null;
  return use === 'write' ? NOAI_TEXT.write(titleOf(chapter)) : NOAI_TEXT.read(titleOf(chapter));
}

/** The description of a chapter's resource: its summary, or the note for a protected chapter. */
function resourceDescription(chapter, marks) {
  if (isProtected(chapter, marks)) return NOAI_TEXT.note;
  return withoutProtectedText((isRecord(chapter) && chapter.synopsis) || '', marks);
}

/**
 * The project as faust://project/current gives it: every protected chapter, at any depth, by its title and the note;
 * a Tilannekuva's copy of such a chapter likewise; the bookmarks in it and the usage rows of it left out (a
 * bookmark keeps an excerpt of the text, a row may keep the text before and after a change). The project itself is
 * not changed.
 */
function projectForModel(project, marks) {
  if (!isRecord(project)) return project;
  const shown = { ...project };
  if (Array.isArray(project.structure)) shown.structure = filterItems(project.structure, marks);
  if (Array.isArray(project.snapshots)) {
    shown.snapshots = project.snapshots.map(snapshot => (isRecord(snapshot) && Array.isArray(snapshot.structure)
      ? { ...snapshot, structure: filterItems(snapshot.structure, marks) }
      : snapshot));
  }
  const ofProtected = (value) => isRecord(value) && value.chapterId != null && marks && marks.ids instanceof Set
    && marks.ids.has(String(value.chapterId));
  if (Array.isArray(project.bookmarks)) shown.bookmarks = project.bookmarks.filter(mark => !ofProtected(mark));
  if (isRecord(project.aiLog) && Array.isArray(project.aiLog.rows)) {
    shown.aiLog = { ...project.aiLog, rows: project.aiLog.rows.filter(row => !ofProtected(row)) };
  }
  // Numbers taken from a protected chapter (NR1-10)
  if (Array.isArray(project.characters)) shown.characters = withoutProtectedAppearances(project.characters, project, marks);
  if (Array.isArray(project.locations)) shown.locations = withoutProtectedAppearances(project.locations, project, marks);
  const total = wordTotal(project, marks);
  if (total !== null && isRecord(project.targets)) shown.targets = { ...project.targets, currentTotal: total };
  // What is left may still hold a passage of a protected chapter (another chapter that quotes it, a finding's quote)
  return withoutProtectedText(shown, marks);
}

// The top-level indices of the protected items: a character's or a place's stored appearances and first mention point
// at the top-level items of structure (chapterTimes.storedChapterNumber)
function protectedIndices(project, marks) {
  const indices = new Set();
  const structure = isRecord(project) && Array.isArray(project.structure) ? project.structure : [];
  structure.forEach((item, i) => {
    if (isProtected(item, marks)) indices.add(i);
  });
  return indices;
}

/**
 * Characters or places with the stored appearances and the first mention that point at a protected chapter left out:
 * they were taken from its text and say who and what occurs in it (the lead's nit round, NR1-10). The list is not
 * changed; an entry with nothing to leave out is the same object, and so is the list when nothing is left out.
 * @param {Array} entries project.characters or project.locations @param {object} project @param {object} marks
 * @returns {Array}
 */
function withoutProtectedAppearances(entries, project, marks) {
  if (!Array.isArray(entries)) return entries;
  const blocked = protectedIndices(project, marks);
  if (blocked.size === 0) return entries;
  const isBlocked = (index) => blocked.has(Number(index));
  const shownList = entries.map((entry) => {
    if (!isRecord(entry)) return entry;
    let shown = entry;
    if (Array.isArray(entry.appearances) && entry.appearances.some(isBlocked)) {
      shown = { ...shown, appearances: entry.appearances.filter(index => !isBlocked(index)) };
    }
    if (entry.firstMentioned != null && isBlocked(entry.firstMentioned)) {
      shown = { ...shown };
      delete shown.firstMentioned;
    }
    return shown;
  });
  return shownList.some((entry, i) => entry !== entries[i]) ? shownList : entries;
}

/**
 * The project's word total without the protected chapters' words, counted from the text as it is (the app never
 * writes `targets.currentTotal`, so the stored number was 0 or stale; the check of the lead's fixes, LC-07). Every item
 * at any depth that is not protected counts its own text; a protected item's children are chapters of their own and
 * count by their own mark (the lead's nit round, NR1-10). null only for a project without a structure.
 * @param {object} project @param {object} marks protectionOf(...)
 * @returns {number|null}
 */
function wordTotal(project, marks) {
  if (!isRecord(project) || !Array.isArray(project.structure)) return null;
  let total = 0;
  const walk = (items, depth) => {
    if (depth > 40) return;
    for (const item of Array.isArray(items) ? items : []) {
      if (!isRecord(item)) continue;
      if (!isProtected(item, marks) && typeof item.content === 'string') total += item.content.split(/\s+/).filter(Boolean).length;
      walk(item.children, depth + 1);
    }
  };
  walk(project.structure, 0);
  return total;
}

/**
 * A value with every text in it that holds a passage of a protected chapter, as the app's wire guard reads one,
 * replaced by a note naming the chapter; everything else as it was (the same objects where nothing changed).
 * @param {*} value @param {object} marks protectionOf(...)
 * @returns {*}
 */
function withoutProtectedText(value, marks, depth = 0) {
  if (!marks || !Array.isArray(marks.index) || marks.index.length === 0) return value;
  if (typeof value === 'string') {
    // The guard's shortest piece is 20 characters
    if (value.length < 20) return value;
    const hit = guardHit(value, marks);
    return hit ? NOAI_TEXT.leftOut(hit) : value;
  }
  if (depth > 40 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    const mapped = value.map(item => withoutProtectedText(item, marks, depth + 1));
    return mapped.some((item, i) => item !== value[i]) ? mapped : value;
  }
  let changed = false;
  const mapped = {};
  for (const [key, item] of Object.entries(value)) {
    mapped[key] = withoutProtectedText(item, marks, depth + 1);
    if (mapped[key] !== item) changed = true;
  }
  return changed ? mapped : value;
}

/**
 * The last check of an answer: null when it carries no protected text, else the sentence given in its place. A
 * protected chapter's title where the server writes it is not text (the server lists them, titleWhere); everything
 * else is read as the app's wire guard reads a request, and a JSON answer also by the strings in it (NR1-02).
 * @param {string} text the answer's text
 * @param {object} marks protectionOf(...)
 * @returns {string|null}
 */
function guardText(text, marks) {
  const hit = guardHit(text, marks);
  return hit ? NOAI_TEXT.answer(hit) : null;
}

// Every string inside a JSON value, in order (noAIGuard.js valueStrings: how the wire guard reads a tool call's input).
// A string that is a protected chapter's title and nothing else is left out: the server writes it (a stub's or a row's
// title) and lists the protected chapters by it (titleWhere)
function stringsOf(value, out, skip, depth = 0) {
  if (depth > 40) return out;
  if (typeof value === 'string') {
    if (value && !skip.has(nfc(value))) out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) stringsOf(item, out, skip, depth + 1);
  } else if (isRecord(value)) {
    for (const item of Object.values(value)) stringsOf(item, out, skip, depth + 1);
  }
  return out;
}

// The strings of a text that is a JSON object or array, joined with line breaks; null for any other text. JSON writes
// a line break as \n and a straight quote as \", so the guard reads the strings themselves (the lead's nit round, NR1-02)
function jsonStrings(text, skip) {
  const start = text.trimStart()[0];
  if (start !== '{' && start !== '[') return null;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  return parsed !== null && typeof parsed === 'object' ? stringsOf(parsed, [], skip).join('\n') : null;
}

const nfc = (text) => String(text).normalize('NFC').trim();
const escapeForPattern = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The protected titles the check passes over where the server writes them: those of MIN_SEGMENT characters or more.
// A shorter title cannot match a piece of its chapter on its own, so it is never passed over
function longTitles(marks) {
  const titles = Array.isArray(marks.titles) ? marks.titles : [];
  return Array.from(new Set(titles.filter(title => typeof title === 'string').map(nfc))).filter(title => title.length >= MIN_SEGMENT);
}

/**
 * Where the server itself writes a protected title, and nowhere else (the lead's nit round, NR2-01, and the check of the
 * lead's fixes, LC-01 / P-1 / LC-03):
 *   - a JSON string that is the title and nothing else (a stub's or a row's title): left out of the strings (stringsOf),
 *     and in the JSON text itself the value `"T"` after a colon, a bracket or a comma (json; for a JSON answer only);
 *   - NOAI_TEXT's two frames, `Luku ”T” on merkitty ”Ei tekoälylle”` and `luvusta ”T”, joka on merkitty ”Ei
 *     tekoälylle”` (the refusals, the answer refusal and the left-out note).
 * A title anywhere else, in running text or in quotation marks the author wrote, is read as the app's wire guard reads
 * it: a protected line that quotes its chapter's long title is refused as the app refuses it. (Before: every protected
 * title, then every long one in any quotation marks or on any line, was taken out of the text, so such a line passed.)
 * @returns {{json: RegExp, frames: RegExp[]}}
 */
function titleWhere(title) {
  // In a JSON text the frames hold the title as JSON writes it (a straight quote as \", a backslash as \\, a tab as
  // \t): both spellings are passed over, or the server's own left-out note in a JSON answer was refused (RC-4)
  const spellings = Array.from(new Set([title, JSON.stringify(title).slice(1, -1)])).map(escapeForPattern);
  return {
    json: new RegExp(`(?<=[:\\[,]\\s*)${escapeForPattern(JSON.stringify(title))}(?=\\s*[,}\\]]|\\s*$)`, 'gu'),
    frames: spellings.flatMap(plain => [
      new RegExp(`(?<=Luku ”)${plain}(?=” on merkitty ”Ei tekoälylle”)`, 'gu'),
      new RegExp(`(?<=luvusta ”)${plain}(?=”, joka on merkitty ”Ei tekoälylle”)`, 'gu')
    ])
  };
}

// The title of the protected chapter a text holds a passage of, or null. A JSON text is read as it is and by its strings
function guardHit(text, marks) {
  if (!marks || !Array.isArray(marks.index) || marks.index.length === 0) return null;
  const raw = (typeof text === 'string' ? text : String(text == null ? '' : text)).normalize('NFC');
  const titles = longTitles(marks);
  // A text that is a protected title and nothing else: the server lists the chapter by it (a stub's title, read alone)
  if (titles.includes(nfc(raw))) return null;
  const skip = new Set(titles);
  const strings = jsonStrings(raw, skip);
  const forms = strings === null ? [{ text: raw, json: false }] : [{ text: raw, json: true }, { text: strings, json: false }];
  for (const form of forms) {
    let checked = form.text;
    for (const title of titles) {
      const where = titleWhere(title);
      if (form.json) checked = checked.replace(where.json, '" "');
      for (const frame of where.frames) checked = checked.replace(frame, ' ');
    }
    const hit = findProtected(checked, marks.index);
    if (hit) return hit.title || NOAI_TEXT.untitled;
  }
  return null;
}

module.exports = {
  NOAI_TEXT,
  protectionOf,
  adoptMarks,
  isProtected,
  filterItems,
  chapterRows,
  chapterRefusal,
  resourceDescription,
  projectForModel,
  withoutProtectedText,
  withoutProtectedAppearances,
  wordTotal,
  guardText
};
