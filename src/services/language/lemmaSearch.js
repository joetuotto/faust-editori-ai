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
 * Pure functions, one run that takes its cache as an argument, and the controller the Etsi popover drives the
 * run with (createFormSearch): which search is the current one, when the progress line shows, what a search
 * that was given up leaves behind (test/services/lemmaSearch.test.js).
 */

const { compileTerms, findTermMatches } = require('../../editor/termMatch.js');

const LEMMA_SEARCH = Object.freeze({
  // The words shown around a hit in the list
  SNIPPET_RADIUS: 50,
  // The rows the list draws; Edellinen and Seuraava step through every hit
  MAX_LISTED: 300,
  // A progress line is shown only when the analysis takes longer than this
  PROGRESS_AFTER_MS: 200
});

const TEXT = Object.freeze({
  option: 'Kaikki taivutusmuodot',
  // The second sentence is the limit that is left (review of the stage, A-07): in the middle of a sentence a
  // capital tells a name from another word, at its start nothing does
  optionTip: 'Etsi sanan kaikki taivutusmuodot kaikista luvuista: talo löytää myös muodot talossa ja taloon. Virkkeen alussa nimi ja samoin kirjoitettu sana eivät erotu toisistaan: Anna voi olla nimi tai sanan antaa muoto.',
  needsVoikko: 'Vaatii Voikon.',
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
 * @returns {Array<{form: string, count: number}>} in lower case, so Talossa and talossa are one form
 */
function formsFound(results) {
  const counts = new Map();
  for (const result of Array.isArray(results) ? results : []) {
    const form = asText(result && result.text).normalize('NFC').replace(/\s+/g, ' ').toLocaleLowerCase('fi');
    if (form) counts.set(form, (counts.get(form) || 0) + 1);
  }
  return Array.from(counts, ([form, count]) => ({ form, count }))
    .sort((a, b) => b.count - a.count || a.form.localeCompare(b.form, 'fi'));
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
  groupByChapter,
  formsFound,
  runFormSearch,
  createFormSearch
};
