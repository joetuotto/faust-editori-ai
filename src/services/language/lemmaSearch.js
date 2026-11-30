/**
 * Etsi ▸ Kaikki taivutusmuodot: search by base form (long-manuscript stage P7)
 *
 * "Missä sanoin, että…" over a whole manuscript: the search word is found in every inflected form (talo also
 * as talossa and taloon, Pekka also as Pekan) in every chapter, the chapters under a chapter too. The words are
 * compared by Voikko's base forms through the lemma tables of stage P6 (lemmas.js, lemmaCache.js): nothing is
 * indexed on disk, and no model is asked, so a chapter marked "Ei tekoälylle" is searched like any other.
 *
 * The matching is the matcher of mentions (src/editor/termMatch.js) with a lemma table: a word the two share a
 * base form with is a hit; a word that only begins like the search word is not one when Voikko knows it as
 * another word (talous for talo); a word or a search word Voikko does not know is matched by its beginning. The
 * search knows no case. Several words are matched word by word on one line.
 *
 * Replacing is not offered in this mode: the forms found differ from each other, and one replacement text
 * cannot be right for all of them.
 *
 * A capital is read where it tells something: in the middle of a sentence a word with a capital is a name, so a
 * search for antaa does not list every Anna of the book, and a word in lower case is no name (lemmas.js
 * wordBases). A word that opens a sentence can be either, and is listed for both.
 *
 * Several words near each other (searchNear; Liminal Engine's search tool, the P10 follow-up): Etsi reads several
 * words as one phrase, word by word on one line, which is right for a name and wrong for a model that searches
 * "keittiön pöydällä" for a sentence that says "Keittiössä … ja pöydällä oli". There each word of the search is
 * matched on its own, in every form as above, and a passage is a hit when all of them stand in it, in any order,
 * within NEAR_WORDS words from the first of them to the last. The closest passages come first.
 *
 * Pure functions, one run that takes its cache as an argument, and the controller the Etsi popover drives the
 * run with (createFormSearch): which search is the current one, when the progress line shows, what a search
 * that was given up leaves behind (test/services/lemmaSearch.test.js).
 */

const { compileTerms, findTermMatches } = require('../../editor/termMatch.js');
const { tokensOf } = require('./lemmas.js');

const LEMMA_SEARCH = Object.freeze({
  // The words shown around a hit in the list
  SNIPPET_RADIUS: 50,
  // The rows the list draws; Edellinen and Seuraava step through every hit
  MAX_LISTED: 300,
  // A progress line is shown only when the analysis takes longer than this
  PROGRESS_AFTER_MS: 200,
  // searchNear: the words of a search stand within this many words, the first and the last of them counted (about two
  // sentences of prose: "Keittiössä tuoksui … ja pöydällä" is 18)
  NEAR_WORDS: 20
});

const TEXT = Object.freeze({
  option: 'Kaikki taivutusmuodot',
  // The second sentence is the limit that is left (review of the stage, A-07): in the middle of a sentence a
  // capital tells a name from another word, at its start nothing does
  optionTip: 'Etsi sanan kaikki taivutusmuodot kaikista luvuista: talo löytää myös muodot talossa ja taloon. Virkkeen alussa nimi ja samoin kirjoitettu sana eivät erotu toisistaan: Anna voi olla nimi tai sanan antaa muoto.',
  needsVoikko: 'Vaatii Voikon.',
  // Before Voikko's first answer the option waits, and says why (review C-08 a of stages P6–P7, menu spec B.8)
  checking: 'Tarkistetaan, onko Voikko asennettu…',
  noReplace: 'Korvaus ei ole käytössä, kun haetaan kaikkia taivutusmuotoja.',
  otherOption: 'Ei käytössä, kun haetaan kaikkia taivutusmuotoja.',
  // Luku 3/12: the chapters that have been read into words so far
  progress: (done, total) => `Tunnistetaan taivutusmuotoja… Luku ${done}/${total}`,
  failed: 'Taivutusmuotojen haku epäonnistui: Voikko ei vastannut. Osumat on haettu sanan alun mukaan.',
  untitled: 'Nimetön luku',
  listLabel: 'Osumat luvuittain',
  forms: 'Muodot:',
  // A chapter's name in the list is a button: it opens the chapter's first hit, also when the list has no row
  // of the chapter (review of the stage, A-06)
  openChapter: 'Näytä luvun ensimmäinen osuma',
  capped: (shown) => `Luettelossa on ${shown} ensimmäistä osumaa. Luvun nimi avaa luvun ensimmäisen osuman, ja Seuraava ja Edellinen käyvät läpi kaikki.`
});

const asText = (value) => (typeof value === 'string' ? value : '');
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * The search word as the matcher takes it: one line, single spaces, lower case (a small letter matches both
 * cases, so the search finds Talossa for talo and Pekan for pekka).
 * @param {string} term
 * @returns {string} '' when there is nothing to search for
 */
function searchWord(term) {
  return asText(term).normalize('NFC').replace(/\s+/g, ' ').trim().toLocaleLowerCase('fi');
}

// The words around a hit: cut at word boundaries, on one line. The app hands in its own (the same excerpt as
// the plain search shows); this one is for a caller without it.
function plainSnippet(text, start, end, radius) {
  const from = Math.max(0, start - radius);
  const to = Math.min(text.length, end + radius);
  let before = text.slice(from, start);
  let after = text.slice(end, to);
  if (from > 0 && /\s/.test(before)) before = before.replace(/^\S*\s+/, '');
  if (to < text.length && /\s/.test(after)) after = after.replace(/\s+\S*$/, '');
  const oneLine = (value) => value.replace(/\s+/g, ' ');
  return { before: oneLine(before).replace(/^\s+/, ''), hit: oneLine(text.slice(start, end)), after: oneLine(after).replace(/\s+$/, '') };
}

/**
 * Every form of a word in the chapters given, in reading order.
 * @param {Array<{id: *, title?: string, content: string}>} chapters every chapter of the book, nested ones too
 * @param {string} term the search word (or words)
 * @param {Map<string, string[]>|null} table the lemma table; without one the prefix rule alone decides
 * @param {{snippet?: (text: string, start: number, end: number, radius: number) => {before, hit, after}}} [options]
 * @returns {Array<{start: number, end: number, text: string, context: {before: string, hit: string, after: string},
 *   chapterId: *, chapterTitle: string}>} the shape of the plain search's hits, so stepping, the marks in the text
 *   and opening a hit work the same
 */
function searchAllForms(chapters, term, table, options) {
  const word = searchWord(term);
  if (!word) return [];
  const compiled = compileTerms([word]);
  if (!compiled.pattern) return [];
  const snippet = options && typeof options.snippet === 'function' ? options.snippet : plainSnippet;
  const lemmas = table instanceof Map ? table : null;

  const results = [];
  for (const chapter of Array.isArray(chapters) ? chapters : []) {
    if (!isRecord(chapter)) continue;
    const content = asText(chapter.content);
    if (!content) continue;
    const matches = lemmas ? findTermMatches(content, compiled, { lemmas }) : findTermMatches(content, compiled);
    for (const match of matches) {
      results.push({
        start: match.start,
        end: match.end,
        text: match.text,
        context: snippet(content, match.start, match.end, LEMMA_SEARCH.SNIPPET_RADIUS),
        chapterId: chapter.id,
        chapterTitle: asText(chapter.title).trim() || TEXT.untitled
      });
    }
  }
  return results;
}

// A search wrapped whole in quotation marks is the exact phrase (termMatch.js parseTerm), never split
const QUOTED_WHOLE = /^["”“»«].+["”“»«]$/u;
// The marks a word of a search may carry at its ends (a comma after it, quotation marks around it)
const PART_EDGES = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;
const HAS_WORD = /[\p{L}\p{N}]/u;

/**
 * The words of a search as searchNear matches them, each on its own: what stands between spaces, without the marks
 * at its ends, each once (a hyphened word, Torstai-iltana, is one part, matched as Etsi matches it). A search wrapped
 * whole in quotation marks is one part: the exact phrase.
 * @param {string} term
 * @returns {string[]} in the search's order; one part (or none) means a plain search
 */
function searchParts(term) {
  const word = searchWord(term);
  if (!word) return [];
  if (QUOTED_WHOLE.test(word)) return [word];
  const parts = word.split(' ').map(part => part.replace(PART_EDGES, '')).filter(part => HAS_WORD.test(part));
  return Array.from(new Set(parts));
}

// The index of the word an offset stands in (the last word that begins at or before it)
function tokenAt(tokens, offset) {
  let low = 0;
  let high = tokens.length - 1;
  let found = 0;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (tokens[mid].start <= offset) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found;
}

/**
 * Passages where every word of a search stands near the others (Liminal Engine's hae_kasikirjoituksesta with several
 * words). Each word is matched on its own as searchAllForms matches one: by its base forms with a table, else by its
 * beginning. A passage runs from the first of the words to the last; it holds each word once at least, in any order,
 * and is NEAR_WORDS words long at most (the words of the passage counted, its first and last included). Of passages
 * that overlap only the shortest is kept. The order: the shortest passage first (words side by side before words a
 * sentence apart), then the book's reading order.
 *
 * @param {Array<{id: *, title?: string, content: string}>} chapters in reading order
 * @param {string} term the search (searchParts)
 * @param {Map<string, string[]>|null} table the lemma table
 * @param {{near?: number, keep?: (chapterId: *, start: number, end: number) => boolean}} [options] keep: false leaves a
 *   word's hit out (a hit inside the author's own note)
 * @returns {{ parts: string[], passages: Array<{chapterId: *, chapterTitle: string, start: number, end: number,
 *   words: number}>, counts: Array<{part: string, total: number, chapterIds: Array<*>}> }} counts: each word's own hits
 *   in the book, near the others or not
 */
function searchNear(chapters, term, table, options) {
  const parts = searchParts(term);
  const given = isRecord(options) ? options : {};
  const near = Number.isInteger(given.near) && given.near > 0 ? given.near : LEMMA_SEARCH.NEAR_WORDS;
  const keep = typeof given.keep === 'function' ? given.keep : null;
  const lemmas = table instanceof Map ? table : null;
  const compiled = parts.map(part => compileTerms([part]));
  const counts = parts.map(part => ({ part, total: 0, chapterIds: [] }));
  const found = [];
  if (parts.length === 0) return { parts, passages: [], counts };

  (Array.isArray(chapters) ? chapters : []).forEach((chapter, order) => {
    if (!isRecord(chapter)) return;
    const content = asText(chapter.content);
    if (!content) return;
    const tokens = tokensOf(content);
    if (tokens.length === 0) return;
    const hits = [];
    compiled.forEach((one, part) => {
      if (!one.pattern) return;
      const matches = (lemmas ? findTermMatches(content, one, { lemmas }) : findTermMatches(content, one))
        .filter(match => !keep || keep(chapter.id, match.start, match.end));
      if (matches.length === 0) return;
      counts[part].total += matches.length;
      counts[part].chapterIds.push(chapter.id);
      for (const match of matches) {
        hits.push({ part, start: match.start, end: match.end, first: tokenAt(tokens, match.start), last: tokenAt(tokens, Math.max(match.start, match.end - 1)) });
      }
    });
    hits.sort((a, b) => a.first - b.first || a.start - b.start);

    // The shortest window that holds every word, for each hit that may end one (the classic sliding window)
    const inWindow = new Map();
    let left = 0;
    for (let right = 0; right < hits.length; right++) {
      inWindow.set(hits[right].part, (inWindow.get(hits[right].part) || 0) + 1);
      while (left < right && inWindow.get(hits[left].part) > 1) {
        inWindow.set(hits[left].part, inWindow.get(hits[left].part) - 1);
        left += 1;
      }
      // Too long already by where its words begin: no need to look inside
      if (inWindow.size < parts.length || hits[right].first - hits[left].first + 1 > near) continue;
      let last = hits[right].last;
      let end = hits[right].end;
      for (let i = left; i < right; i++) {
        if (hits[i].last > last) last = hits[i].last;
        if (hits[i].end > end) end = hits[i].end;
      }
      const words = last - hits[left].first + 1;
      if (words <= near) found.push({ chapterId: chapter.id, chapterTitle: asText(chapter.title).trim() || TEXT.untitled, order, start: hits[left].start, end, words });
    }
  });

  found.sort((a, b) => a.words - b.words || a.order - b.order || a.start - b.start);
  const kept = [];
  for (const passage of found) {
    if (kept.some(other => other.chapterId === passage.chapterId && other.start < passage.end && passage.start < other.end)) continue;
    kept.push(passage);
  }
  return { parts, passages: kept.map(({ order, ...passage }) => passage), counts };
}

/**
 * The hits as the list shows them: one group per chapter in the order of the hits, each hit with its place in
 * the whole list (the index Edellinen and Seuraava step by).
 * @param {Array<object>} results the hits of a search; a hit outside the chapters (no chapterId) is left out
 * @param {{max?: number}} [options] max: how many hits are listed in all
 * @returns {{groups: Array<{chapterId: *, chapterTitle: string, count: number, first: number, hits: Array<{index: number, result: object}>}>,
 *   listed: number, total: number}} count: the chapter's hits, also those the list leaves out; first: the place
 *   of the chapter's first hit in `results`, listed or not
 */
function groupByChapter(results, options) {
  const max = options && options.max > 0 ? options.max : LEMMA_SEARCH.MAX_LISTED;
  const groups = [];
  const byId = new Map();
  let listed = 0;
  let total = 0;
  (Array.isArray(results) ? results : []).forEach((result, index) => {
    if (!isRecord(result) || result.chapterId == null) return;
    total += 1;
    let group = byId.get(result.chapterId);
    if (!group) {
      group = { chapterId: result.chapterId, chapterTitle: asText(result.chapterTitle) || TEXT.untitled, count: 0, first: index, hits: [] };
      byId.set(result.chapterId, group);
      groups.push(group);
    }
    group.count += 1;
    if (listed < max) {
      group.hits.push({ index, result });
      listed += 1;
    }
  });
  // A chapter whose every hit fell past the limit is still named, with its count
  return { groups, listed, total };
}

/**
 * The forms a search found, the most frequent first: what "Kaikki taivutusmuodot" means for this word.
 * @param {Array<{text: string}>} results
 * @returns {Array<{form: string, count: number}>} one form whatever its case (Talossa and talossa are one), written as
 *   the text has it most often
 */
function formsFound(results) {
  // One form whatever its case; it is written as the text has it most often (review A-13 of stages P6–P7: the line read
  // `pekka 37 · pekan 7`), and of two spellings as often the first in the text
  const counts = new Map();
  for (const result of Array.isArray(results) ? results : []) {
    const written = asText(result && result.text).normalize('NFC').replace(/\s+/g, ' ');
    const form = written.toLocaleLowerCase('fi');
    if (!form) continue;
    const had = counts.get(form) || { count: 0, spellings: new Map() };
    had.count += 1;
    had.spellings.set(written, (had.spellings.get(written) || 0) + 1);
    counts.set(form, had);
  }
  const shownAs = (spellings) => Array.from(spellings).reduce((best, item) => (item[1] > best[1] ? item : best))[0];
  return Array.from(counts, ([form, item]) => ({ form: shownAs(item.spellings), key: form, count: item.count }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key, 'fi'))
    .map(({ form, count }) => ({ form, count }));
}

/**
 * Has the current hit moved to another place? The hit list keeps the current hit in view only when it does: a search
 * repeated while the author types gives a new list each time, and a list the author scrolled must stay where it is
 * (review C-08 c of stages P6–P7).
 * @param {object|null} before the current hit of the earlier list
 * @param {object|null} after the current hit now
 */
function hitMoved(before, after) {
  const key = (hit) => (hit && typeof hit === 'object' ? `${String(hit.chapterId)}:${hit.start}:${hit.end}` : '');
  return key(before) !== key(after);
}

/**
 * One search by base form, from the analysis to the hits. The chapters that have not been analysed yet are
 * analysed first, one after another (the cache asks Voikko once for a chapter); the app stays usable meanwhile,
 * and the hits are searched in the text as it is when the analysis ends.
 *
 * @param {object} params
 * @param {{warmTerms: Function, ensureChapters: Function, table: Function}} params.cache the lemma cache
 * @param {string} params.term
 * @param {() => Array<{id: *, title?: string, content: string}>} params.getChapters read before the analysis and
 *   again after it: the author may have typed meanwhile
 * @param {(state: {done: number, total: number}|null) => void} [params.onProgress] the chapters analysed so far;
 *   null when the analysis has ended
 * @param {() => boolean} [params.isCurrent] false when a newer search has started: this one then ends with null
 * @param {Function} [params.snippet] searchAllForms' own
 * @returns {Promise<{results: Array<object>, analysed: boolean}|null>} analysed false: Voikko did not answer for
 *   every chapter, and the words without an answer were matched by their beginning
 */
async function runFormSearch({ cache, term, getChapters, onProgress, isCurrent, snippet } = {}) {
  const current = () => (typeof isCurrent === 'function' ? isCurrent() !== false : true);
  const tell = (state) => {
    if (typeof onProgress !== 'function') return;
    try {
      onProgress(state);
    } catch (error) {
      // A broken listener must not stop the search
    }
  };
  const read = () => (typeof getChapters === 'function' ? getChapters() : []) || [];
  const word = searchWord(term);
  // Nothing to search for (an empty field, spaces only): Voikko is not asked, and nothing failed
  if (!word) return { results: [], analysed: true };
  if (!cache) return { results: [], analysed: false };

  let analysed = true;
  try {
    // The search word itself first: the matcher asks the table about it before it reads a word of the text
    analysed = (await cache.warmTerms([word])) !== false;
    if (!current()) return null;
    const ensured = await cache.ensureChapters(read(), { onProgress: (state) => { if (current()) tell(state); }, shouldStop: () => !current() });
    if (!current() || (ensured && ensured.stopped)) return null;
    analysed = analysed && !!(ensured && ensured.ok);
  } catch (error) {
    analysed = false;
  }
  tell(null);
  if (!current()) return null;
  return { results: searchAllForms(read(), word, cache.table({ any: true }), { snippet }), analysed };
}

const IDLE = Object.freeze({ busy: false, progress: null, note: null });
const sameState = (a, b) => a.busy === b.busy && a.progress === b.progress && a.note === b.note;

/**
 * The search by base form as the Etsi popover drives it. One search is the current one: a newer search, and
 * cancel() (another word in the field, another option, Etsi closed), give a waiting search up, and what it
 * finds later is dropped. While the chapters that were not analysed are read into words the state is busy; the
 * line that says how far the reading is shows only when it has taken PROGRESS_AFTER_MS.
 *
 * Everything the search reads or tells is asked of `deps` at the moment it is needed, never kept from the
 * call that started it: the search waits for Voikko, and the author may open another chapter or type meanwhile
 * (review of the stage, C-03: the hits were shown through the render that pressed Etsi).
 *
 * @param {object} deps
 * @param {object} deps.cache the lemma cache
 * @param {() => Array<{id: *, title?: string, content: string}>} deps.getChapters every chapter as it is now
 * @param {(term: string, results: Array<object>) => void} deps.onResults the hits of the current search
 * @param {(state: {busy: boolean, progress: {done: number, total: number}|null, note: string|null}) => void} [deps.onState]
 *   note: what a search says when Voikko did not answer for every chapter
 * @param {Function} [deps.snippet] searchAllForms' own
 * @param {(fn: Function, ms: number) => *} [deps.setTimer] @param {(id: *) => void} [deps.clearTimer]
 * @returns {{start: (term: string) => boolean, cancel: () => void, state: () => object}} start answers false,
 *   and starts nothing, when there is nothing to search for
 */
function createFormSearch(deps) {
  const given = deps || {};
  const setTimer = typeof given.setTimer === 'function' ? given.setTimer : (fn, ms) => setTimeout(fn, ms);
  const clearTimer = typeof given.clearTimer === 'function' ? given.clearTimer : (id) => clearTimeout(id);
  let run = 0;
  let timer = null;
  let state = IDLE;

  const tell = (next) => {
    if (sameState(state, next)) return;
    state = next;
    if (typeof given.onState !== 'function') return;
    try {
      given.onState(state);
    } catch (error) {
      // A broken listener must not stop the search
    }
  };
  const stopTimer = () => {
    if (timer === null) return;
    clearTimer(timer);
    timer = null;
  };

  function cancel() {
    run += 1;
    stopTimer();
    tell(IDLE);
  }

  function start(term) {
    // A newer search ends the one that waits, whatever comes of this one
    cancel();
    if (!searchWord(term)) return false;
    const mine = run;
    const isCurrent = () => run === mine;
    tell({ busy: true, progress: null, note: null });

    let latest = null;
    let shown = false;
    timer = setTimer(() => {
      timer = null;
      shown = true;
      if (isCurrent() && latest) tell({ busy: true, progress: latest, note: null });
    }, LEMMA_SEARCH.PROGRESS_AFTER_MS);

    const finish = (outcome) => {
      if (!isCurrent()) return;
      stopTimer();
      // null: the run found out itself that it is no longer wanted
      if (!outcome) return;
      tell({ busy: false, progress: null, note: outcome.analysed ? null : TEXT.failed });
      if (typeof given.onResults === 'function') given.onResults(term, outcome.results);
    };
    runFormSearch({
      cache: given.cache,
      term,
      getChapters: () => (typeof given.getChapters === 'function' ? given.getChapters() : []),
      snippet: typeof given.snippet === 'function' ? (...args) => given.snippet(...args) : undefined,
      isCurrent,
      onProgress: (progress) => {
        latest = progress;
        if (shown && progress && isCurrent()) tell({ busy: true, progress, note: null });
      }
    }).then(finish, () => finish({ results: [], analysed: false }));
    return true;
  }

  return { start, cancel, state: () => state };
}

module.exports = {
  LEMMA_SEARCH,
  LEMMA_SEARCH_TEXT: TEXT,
  searchWord,
  searchAllForms,
  searchParts,
  searchNear,
  groupByChapter,
  formsFound,
  hitMoved,
  runFormSearch,
  createFormSearch
};
