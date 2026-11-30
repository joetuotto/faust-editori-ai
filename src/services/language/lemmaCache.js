/**
 * Lemma cache: Voikko's base forms of the manuscript's words, kept in memory (long-manuscript stage P6)
 *
 * The matcher of mentions and the search by base form need to know which base forms a word of the text can
 * have (lemmas.js). Voikko runs in the main process and starts a program for every call, so it is asked once
 * for a chapter, never for a key press:
 *
 *   - one batch for a chapter: the words of its text that have not been asked before, in one voikko:analyze
 *     call. A word is the same word in every chapter, so the answers are kept in one store that the tables of
 *     all chapters share; after the first analysis of a chapter an edit sends only the words that are new.
 *   - keyed by a hash of the text: a chapter's record holds the key of the text it was last analysed for
 *     (lemmaKey). The same text again asks nothing.
 *   - warmed when a chapter is opened (warm) and after edits (warmLater, which waits for a pause in typing);
 *     the other chapters follow in the background (createSweep), a failed batch is asked again.
 *   - awaited before an AI request builds its context (ready, with a timeout). When the time runs out the
 *     request is built with what there is: a word without an answer is matched by the prefix rule.
 *
 * Nothing is written to disk: the tables live as long as the window. Voikko is no model, so a chapter marked
 * "Ei tekoälylle" is analysed like any other.
 *
 * `table()` is what mention matching reads: null when Voikko is not installed or the author has switched the
 * setting off (then the prefix rule alone decides, as before stage P6). The store is replaced, not changed, when
 * new answers arrive, so a table handed out earlier never changes under its reader and "the table changed" is
 * an identity check.
 *
 * No DOM; the bridge to the main process is injected (test/services/lemmaCache.test.js). getLemmaCache() is
 * the app's one cache over window.electronAPI and the settings store.
 */

const { buildLemmaTable, lemmaKey, wordsOf, termWords } = require('./lemmas.js');
const { flatChapters } = require('../project/chapterTimes.js');

const LEMMA_CACHE = Object.freeze({
  // How long after the last change of a chapter's text its new words are asked
  WARM_DELAY_MS: 800,
  // How long a request waits for the base forms before it is built without them
  READY_TIMEOUT_MS: 1500,
  // utils/voikko.js reads at most 50 000 distinct words in one call
  BATCH_MAX_WORDS: 40000,
  // How many failed batches of one text the background analysis asks for before it leaves the chapter alone
  SWEEP_MAX_TRIES: 3,
  // How long the changes of the table are gathered before a follower is told (followTable)
  FOLLOW_DELAY_MS: 120,
  // ui-prefs.json: Tunnista taivutusmuodot Voikolla (the Tarinakansio section). On unless the author switched it off
  SETTING_KEY: 'codex.voikkoForms'
});

const UNAVAILABLE = 'Voikko ei ole käytettävissä';

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const strings = (value) => (Array.isArray(value) ? value.filter(item => typeof item === 'string' && item.trim() !== '') : []);

/**
 * The terms of a project whose own words the table must hold: the names and aliases of Tarinakansio, the names
 * of the character list, and who or what the entries of Jatkuvuuskirja are about. The matcher asks the table
 * about a term's word before it reads a text's word through it (lemmas.js termBases).
 * @param {object} project
 * @returns {string[]} each term once
 */
function projectTerms(project) {
  const terms = new Set();
  const add = (value) => {
    if (typeof value === 'string' && value.trim() !== '') terms.add(value.trim());
  };
  if (!isRecord(project)) return [];
  for (const entry of Array.isArray(project.codex) ? project.codex : []) {
    if (!isRecord(entry)) continue;
    add(entry.name);
    strings(entry.aliases).forEach(add);
  }
  for (const person of Array.isArray(project.characters) ? project.characters : []) {
    if (!isRecord(person)) continue;
    add(person.name);
    if (isRecord(person.basicInfo)) add(person.basicInfo.name);
  }
  for (const chapter of flatChapters(project.structure)) {
    for (const entry of Array.isArray(chapter && chapter.ledger) ? chapter.ledger : []) {
      if (isRecord(entry)) add(entry.subject);
    }
  }
  return Array.from(terms);
}

/**
 * @param {object} deps
 * @param {(payload: {words: string[], baseForms: true}) => Promise<{success: boolean, results?: Array, error?: string}>} deps.analyze
 *   voikko:analyze of the preload bridge
 * @param {(options?: {recheck?: boolean}) => Promise<{available: boolean, reason?: string|null}>} deps.status voikko:status
 * @param {boolean} [deps.enabled] the setting at the start (true when left out)
 * @param {(fn: Function, ms: number) => *} [deps.setTimer] @param {(id: *) => void} [deps.clearTimer]
 * @param {() => number} [deps.now] milliseconds, for the batch times of stats()
 */
function createLemmaCache(deps) {
  const given = deps || {};
  const analyze = typeof given.analyze === 'function' ? given.analyze : null;
  const askStatus = typeof given.status === 'function' ? given.status : null;
  const setTimer = typeof given.setTimer === 'function' ? given.setTimer : (fn, ms) => setTimeout(fn, ms);
  const clearTimer = typeof given.clearTimer === 'function' ? given.clearTimer : (id) => clearTimeout(id);
  const now = typeof given.now === 'function' ? given.now : () => Date.now();

  // null: not asked yet
  let available = analyze && askStatus ? null : false;
  let reason = available === false ? 'not-found' : null;
  let enabled = given.enabled !== false;
  let detecting = null;

  // The answers so far: one store for every chapter and term (replaced when it grows, never changed)
  let store = new Map();
  // The word forms that were sent, or are on their way
  const asked = new Set();
  // The word forms that have their answer in the store
  const inStore = new Set();
  // chapter id → { key, done, promise }
  const chapters = new Map();
  // chapter id → the timer of warmLater
  const timers = new Map();
  // Raised when new answers about terms arrive (stamp)
  let termsVersion = 0;
  // The batches run one after another: one voikkospell at a time
  let queue = Promise.resolve();
  let inFlight = 0;
  // The batches that wait their turn in the queue, not sent yet: another project cancels them (reset)
  const waiting = new Set();
  let version = 0;
  const listeners = new Set();
  const counters = { batches: 0, words: 0, lastBatchMs: 0, lastBatchWords: 0, lastMergeMs: 0, failures: 0 };

  function emit() {
    version += 1;
    for (const listener of Array.from(listeners)) {
      try {
        listener();
      } catch (error) {
        // A broken listener must not stop the others
      }
    }
  }

  const isActive = () => available === true && enabled;

  /**
   * Ask the main process whether Voikko is there. The answer is kept; `recheck` looks again (an installation
   * made while FAUST runs).
   * @returns {Promise<{available: boolean, enabled: boolean, active: boolean, reason: string|null}>}
   */
  function detect(options) {
    const recheck = !!(options && options.recheck);
    if (!analyze || !askStatus) return Promise.resolve(snapshot());
    if (available !== null && !recheck) return Promise.resolve(snapshot());
    if (detecting && !recheck) return detecting;
    const asking = Promise.resolve()
      .then(() => askStatus(recheck ? { recheck: true } : undefined))
      .then(
        (status) => ({ found: !!(status && status.available === true), why: status && typeof status.reason === 'string' ? status.reason : null }),
        () => ({ found: false, why: 'not-found' })
      )
      .then(({ found, why }) => {
        if (detecting === asking) detecting = null;
        const changed = available !== found;
        available = found;
        reason = found ? null : why || 'not-found';
        if (changed) emit();
        return snapshot();
      });
    detecting = asking;
    return asking;
  }

  /**
   * A status of Voikko that someone else just asked for (Kielen työkalut's Tarkista uudelleen): the cache takes
   * it as its own, so an installation made while FAUST runs turns the base forms on without a restart, and
   * nobody asks the main process twice.
   * @param {{available?: boolean, reason?: string|null}|null} status the answer of voikko:status
   */
  function noteStatus(status) {
    if (!analyze || !askStatus) return;
    const found = !!(status && status.available === true);
    const why = found ? null : (status && typeof status.reason === 'string' ? status.reason : 'not-found');
    if (available === found && reason === why) return;
    available = found;
    reason = why;
    emit();
  }

  // One batch: the forms that have not been asked, in one call. Resolves true when every form given has its
  // answer now, false when a call failed: this one, or the earlier batch a form of these was on its way in
  // (review of the stage, C-04: a chapter that shared a word with a failed batch was marked analysed). The
  // forms of a failed call can be asked again.
  function analyzeForms(forms) {
    const fresh = [];
    const wanted = [];
    for (const form of forms) {
      if (fresh.length >= LEMMA_CACHE.BATCH_MAX_WORDS) break;
      if (typeof form !== 'string' || form === '') continue;
      wanted.push(form);
      if (asked.has(form)) continue;
      asked.add(form);
      fresh.push(form);
    }
    const allAnswered = () => wanted.every(form => inStore.has(form));
    // Nothing new to ask: the answers are there when the batches before this one have ended, if they ended well
    if (fresh.length === 0) return queue.then(allAnswered);

    inFlight += 1;
    const batch = { forms: fresh, cancelled: false };
    waiting.add(batch);
    const run = queue.then(async () => {
      waiting.delete(batch);
      // Another project was opened while the batch waited its turn: it is not sent, and its forms were given back to
      // whoever asks for them next (reset; the final review, S2-10)
      if (batch.cancelled) {
        inFlight -= 1;
        return false;
      }
      const started = now();
      let response = null;
      try {
        response = await analyze({ words: fresh, baseForms: true });
      } catch (error) {
        response = null;
      }
      const answered = now();
      inFlight -= 1;
      if (!response || response.success !== true || !Array.isArray(response.results)) {
        for (const form of fresh) asked.delete(form);
        counters.failures += 1;
        // The tools went away while the app runs: the prefix rule from here on, until a recheck finds them
        if (response && response.error === UNAVAILABLE && available !== false) {
          available = false;
          reason = 'not-found';
          emit();
        }
        return false;
      }
      store = buildLemmaTable(response.results, store);
      // A form the tool did not answer about (it reads at most 200 characters of a line) is an unknown word
      const answeredForms = new Set(response.results.map(result => (result ? result.word : null)));
      const missing = fresh.filter(form => !answeredForms.has(form));
      if (missing.length > 0) store = buildLemmaTable(missing.map(word => ({ word, known: false, baseForms: [] })), store);
      for (const form of fresh) inStore.add(form);
      counters.batches += 1;
      counters.words += fresh.length;
      counters.lastBatchWords = fresh.length;
      counters.lastBatchMs = answered - started;
      counters.lastMergeMs = now() - answered;
      // The listeners are told once, by whoever asked for the batch (warm, warmTerms), when its own record is set
      return allAnswered();
    });
    // The queue never rejects
    queue = run.then(() => undefined, () => undefined);
    return run;
  }

  /**
   * Analyse a chapter's text now: one batch of the words that are new. Asks nothing when the text is the one
   * the chapter was last analysed for.
   * @param {*} chapterId
   * @param {string} text
   * @returns {Promise<boolean>} true when the base forms of this text are in the table
   */
  function warm(chapterId, text) {
    const value = typeof text === 'string' ? text : '';
    if (available === null) return detect().then(() => (available ? warm(chapterId, value) : false));
    if (available !== true) return Promise.resolve(false);

    cancelLater(chapterId);
    const key = lemmaKey(value);
    const existing = chapters.get(chapterId);
    if (existing && existing.key === key) return existing.promise;

    const record = { key, done: false, promise: null };
    record.promise = analyzeForms(wordsOf(value)).then((ok) => {
      if (chapters.get(chapterId) === record) {
        if (ok) record.done = true;
        else chapters.delete(chapterId);
      }
      // The table grew, or the chapter's stamp changed: whoever reads either is told, once for the batch
      if (ok) emit();
      return ok;
    });
    chapters.set(chapterId, record);
    return record.promise;
  }

  function cancelLater(chapterId) {
    if (!timers.has(chapterId)) return;
    clearTimer(timers.get(chapterId));
    timers.delete(chapterId);
  }

  /**
   * Analyse a chapter's text after a pause: every call starts the wait again, so typing asks nothing until it
   * stops. Costs one timer; the text is not read here.
   * @param {*} chapterId
   * @param {string} text
   * @param {number} [delayMs]
   */
  function warmLater(chapterId, text, delayMs) {
    cancelLater(chapterId);
    if (available === false) return;
    const delay = Number.isFinite(delayMs) && delayMs >= 0 ? delayMs : LEMMA_CACHE.WARM_DELAY_MS;
    timers.set(chapterId, setTimer(() => {
      timers.delete(chapterId);
      warm(chapterId, text);
    }, delay));
  }

  /**
   * Analyse the words of the terms themselves: the names and aliases of Tarinakansio, the subjects of
   * Jatkuvuuskirja, a search word. A term must be in the table for the matcher to know whether Voikko knows it.
   * @param {Array<string>} terms
   * @returns {Promise<boolean>}
   */
  function warmTerms(terms) {
    if (available === null) return detect().then(() => (available ? warmTerms(terms) : false));
    if (available !== true) return Promise.resolve(false);
    const forms = termWords(terms);
    if (forms.every(form => asked.has(form))) return queue.then(() => forms.every(form => inStore.has(form)));
    return analyzeForms(forms).then((ok) => {
      if (ok) {
        termsVersion += 1;
        emit();
      }
      return ok;
    });
  }

  /** True when the table holds the base forms of this text of this chapter. */
  function isCurrent(chapterId, text) {
    const record = chapters.get(chapterId);
    return !!record && record.done && record.key === lemmaKey(typeof text === 'string' ? text : '');
  }

  /**
   * Wait until the base forms a request needs are there: the chapter's text as it is now, the terms, and the
   * words of any other text mentions are looked for in (the instruction of the request). For the moment before
   * an AI request builds its context.
   * @param {{chapterId?: *, text?: string, terms?: Array<string>, words?: Array<string>}} what words: texts
   *   whose words are asked as they are written (an instruction, a direction); they are no terms, so the
   *   counts of the chapters are not redone for them
   * @param {number} [timeoutMs]
   * @returns {Promise<boolean>|null} null when there is nothing to wait for (no Voikko, the setting is off, or
   *   everything is there): the caller goes on at once. Otherwise true when everything arrived, false when the
   *   time ran out or Voikko failed: the request is then built with what there is, and a word without an
   *   answer falls back to the prefix rule.
   */
  function ready(what, timeoutMs) {
    const { chapterId, text, terms, words } = what || {};
    if (available === false || !enabled) return null;
    const limit = Number.isFinite(timeoutMs) && timeoutMs >= 0 ? timeoutMs : LEMMA_CACHE.READY_TIMEOUT_MS;

    const waits = [];
    if (available === null) {
      // Not asked yet whether Voikko is there: that is the first thing to wait for
      waits.push(detect().then(() => {
        const inner = isActive() ? ready(what, limit) : null;
        return inner === null ? true : inner;
      }));
    } else {
      if (typeof text === 'string' && chapterId !== undefined && !isCurrent(chapterId, text)) waits.push(warm(chapterId, text));
      if (Array.isArray(terms) && termWords(terms).some(form => !asked.has(form))) waits.push(warmTerms(terms));
      const extra = wordsOf(strings(words).join('\n'));
      if (extra.some(form => !asked.has(form))) {
        waits.push(analyzeForms(extra).then((ok) => {
          if (ok) emit();
          return ok;
        }));
      }
      // Answers already on their way (a term batch, another chapter) land before the request is built
      if (waits.length === 0 && inFlight > 0) waits.push(queue.then(() => true));
    }
    if (waits.length === 0) return null;

    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        clearTimer(timer);
        resolve(value);
      };
      const timer = setTimer(() => finish(false), limit);
      Promise.all(waits).then(results => finish(results.every(Boolean)), () => finish(false));
    });
  }

  /**
   * Analyse several chapters one after another: for the search by base form, and for the counts of the whole
   * manuscript. A chapter whose text is already analysed costs nothing.
   * @param {Array<{id: *, content: string}>} list
   * @param {{onProgress?: (state: {done: number, total: number}) => void, shouldStop?: () => boolean}} [options]
   * @returns {Promise<{ok: boolean, done: number, total: number, stopped: boolean}>} ok: every chapter is analysed
   */
  async function ensureChapters(list, options) {
    const items = (Array.isArray(list) ? list : []).filter(item => item && item.id !== undefined);
    const { onProgress, shouldStop } = options || {};
    const total = items.length;
    const tell = (done) => {
      if (typeof onProgress !== 'function') return;
      try {
        onProgress({ done, total });
      } catch (error) {
        // A broken listener must not stop the analysis
      }
    };
    if (available === null) await detect();
    if (available !== true) return { ok: false, done: 0, total, stopped: false };

    let done = 0;
    let ok = true;
    for (const item of items) {
      if (typeof shouldStop === 'function' && shouldStop()) return { ok: false, done, total, stopped: true };
      const text = typeof item.content === 'string' ? item.content : '';
      if (!isCurrent(item.id, text)) ok = (await warm(item.id, text)) && ok;
      done += 1;
      tell(done);
    }
    return { ok, done, total, stopped: false };
  }

  /**
   * The table mention matching reads, or null: no Voikko, or the setting is off.
   * @param {{any?: boolean}} [options] any: whatever the setting says (the search by base form has its own switch)
   * @returns {Map<string, string[]>|null}
   */
  function table(options) {
    if (available !== true) return null;
    return enabled || (options && options.any === true) ? store : null;
  }

  /**
   * What a chapter's cached counts depend on: the text the chapter was analysed for, whether that is done, the
   * terms, and whether the table is in use at all. A count is redone when its chapter's stamp differs.
   */
  function stamp(chapterId) {
    const record = chapters.get(chapterId);
    return `${record ? record.key : ''}:${record && record.done ? 1 : 0}:${termsVersion}:${isActive() ? 1 : 0}`;
  }

  /** Tunnista taivutusmuodot Voikolla: on or off. Off, the table is not handed out and nothing new is warmed. */
  function setEnabled(value) {
    const next = value !== false;
    if (next === enabled) return;
    enabled = next;
    emit();
  }

  function snapshot() {
    return { available: available === true, known: available !== null, enabled, active: isActive(), reason, version };
  }

  /**
   * Another project: the records of its chapters go. The answers stay: a word is a word in every book. The batches
   * that wait their turn are the previous project's and are not sent: with a slow Voikko the new project's first
   * batch (a search by base form) waited behind them (the final review, S2-10). Their forms are no longer `asked`,
   * so the new project's batches ask them again. A batch already sent finishes and its answers enter the store, but
   * the chapter record it was for is gone: warm marks only its own record, never one the new project made.
   */
  function reset() {
    for (const id of Array.from(timers.keys())) cancelLater(id);
    for (const batch of waiting) {
      batch.cancelled = true;
      for (const form of batch.forms) asked.delete(form);
    }
    waiting.clear();
    chapters.clear();
    emit();
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  return {
    detect,
    noteStatus,
    warm,
    warmLater,
    warmTerms,
    ready,
    ensureChapters,
    isCurrent,
    table,
    stamp,
    setEnabled,
    snapshot,
    reset,
    subscribe,
    /** Numbers for measuring: batches and words sent, the time and size of the last batch, the words in the table. */
    stats: () => ({ ...counters, tableWords: store.size, chapters: chapters.size, pending: inFlight })
  };
}

/**
 * The background analysis of a book, chapter by chapter: which text each chapter was last handed over with, so
 * that the same text costs nothing the next time, and a chapter whose batch failed is handed over again (review
 * of the stage, C-04: it used to be remembered as done until its text changed). A text Voikko keeps failing on
 * is left alone after a few tries, until it changes.
 * @param {{ensureChapters: Function, isCurrent: Function}} cache
 * @param {{maxTries?: number}} [options]
 * @returns {{run: (chapters: Array<{id: *, content: string}>) => Promise<{asked: number, failed: number}>, reset: () => void}}
 */
function createSweep(cache, options) {
  const maxTries = options && options.maxTries > 0 ? options.maxTries : LEMMA_CACHE.SWEEP_MAX_TRIES;
  // chapter id → the text it was last handed over with
  let seen = new Map();
  // chapter id → { content, count }: the failed batches of the text the chapter has now
  let tries = new Map();
  // Raised by reset: a run of the previous project hands over no more chapters and records nothing (the final
  // review, S2-10: it went on through the previous book's chapters after Avaa…)
  let epoch = 0;

  async function run(chapters) {
    const mine = epoch;
    const changed = [];
    const present = new Set();
    for (const chapter of Array.isArray(chapters) ? chapters : []) {
      if (!chapter || chapter.id == null) continue;
      present.add(chapter.id);
      const content = typeof chapter.content === 'string' ? chapter.content : '';
      if (seen.get(chapter.id) === content) continue;
      seen.set(chapter.id, content);
      changed.push({ id: chapter.id, content });
    }
    for (const id of Array.from(seen.keys())) {
      if (present.has(id)) continue;
      seen.delete(id);
      tries.delete(id);
    }
    if (changed.length === 0) return { asked: 0, failed: 0 };

    try {
      await cache.ensureChapters(changed, { shouldStop: () => epoch !== mine });
    } catch (error) {
      // Counted below: none of these chapters is analysed
    }
    // Another project was opened meanwhile: its sweep keeps its own record of what was handed over
    if (epoch !== mine) return { asked: changed.length, failed: 0 };
    let failed = 0;
    for (const item of changed) {
      // Another text was handed over meanwhile: that run answers for it
      if (seen.get(item.id) !== item.content) continue;
      if (cache.isCurrent(item.id, item.content)) {
        tries.delete(item.id);
        continue;
      }
      failed += 1;
      const before = tries.get(item.id);
      const count = before && before.content === item.content ? before.count + 1 : 1;
      tries.set(item.id, { content: item.content, count });
      // Forgotten: the next sweep hands the chapter over again
      if (count < maxTries) seen.delete(item.id);
    }
    return { asked: changed.length, failed };
  }

  function reset() {
    epoch += 1;
    seen = new Map();
    tries = new Map();
  }

  return { run, reset };
}

/**
 * Tell a listener when the table mention matching reads is another one: new answers arrived, Voikko came or
 * went, the setting was switched. For a view that shows what a request would carry and is not a React
 * component (the Mitä malli näkee row of an open Pikamuokkaus prompt; review of the stage, A-01). The changes
 * of a burst of batches are one call.
 * @param {{subscribe: Function, table: Function}} cache
 * @param {(table: Map|null) => void} listener
 * @param {{delayMs?: number, setTimer?: Function, clearTimer?: Function}} [options]
 * @returns {() => void} stops following
 */
function followTable(cache, listener, options) {
  const given = options || {};
  const setTimer = typeof given.setTimer === 'function' ? given.setTimer : (fn, ms) => setTimeout(fn, ms);
  const clearTimer = typeof given.clearTimer === 'function' ? given.clearTimer : (id) => clearTimeout(id);
  const delay = Number.isFinite(given.delayMs) && given.delayMs >= 0 ? given.delayMs : LEMMA_CACHE.FOLLOW_DELAY_MS;
  let last = cache.table();
  let timer = null;
  const stop = cache.subscribe(() => {
    if (timer !== null || cache.table() === last) return;
    timer = setTimer(() => {
      timer = null;
      const now = cache.table();
      if (now === last) return;
      last = now;
      try {
        listener(now);
      } catch (error) {
        // A broken listener must not break the cache's other listeners
      }
    }, delay);
  });
  return () => {
    stop();
    if (timer !== null) clearTimer(timer);
    timer = null;
  };
}

let sharedCache = null;

/**
 * The app's one cache over the preload bridge. The setting is read from the settings store and followed. Without
 * a bridge (a test, a plain browser) the cache answers that Voikko is not there.
 */
function getLemmaCache() {
  if (!sharedCache) {
    const api = typeof window !== 'undefined' && window.electronAPI ? window.electronAPI : null;
    const hasBridge = !!(api && typeof api.voikkoAnalyze === 'function' && typeof api.voikkoStatus === 'function');
    const { getSettingsStore } = require('../settingsStore.js');
    const settings = getSettingsStore();
    const isOn = () => settings.get(LEMMA_CACHE.SETTING_KEY, true) !== false;
    sharedCache = createLemmaCache({
      analyze: hasBridge ? (payload) => api.voikkoAnalyze(payload) : null,
      status: hasBridge ? (options) => api.voikkoStatus(options) : null,
      enabled: isOn()
    });
    if (typeof settings.subscribe === 'function') {
      settings.subscribe((key) => {
        if (key === null || key === LEMMA_CACHE.SETTING_KEY) sharedCache.setEnabled(isOn());
      });
    }
  }
  return sharedCache;
}

/**
 * Wait, for a moment at most, until the app's cache holds the base forms a request about a chapter needs: the
 * chapter's text as it is now and the project's terms. For the `prepare` of a pass and the gate of Pikamuokkaus.
 * @param {{project?: object, chapterId?: *, text?: string, terms?: string[], words?: string[]}} what terms: more
 *   terms to ask (the subjects a model just named); words: other text of the request that mentions are looked
 *   for in (its instruction, review of the stage C-05)
 * @returns {Promise<boolean>|null} as the cache's ready(): null when there is nothing to wait for
 */
function lemmasReady(what) {
  const { project, chapterId, text, terms, words } = what || {};
  return getLemmaCache().ready({ chapterId, text, terms: [...projectTerms(project), ...strings(terms)], words: strings(words) });
}

module.exports = { createLemmaCache, createSweep, followTable, getLemmaCache, lemmasReady, projectTerms, LEMMA_CACHE };
