/**
 * Review controller: the one object app.js and the Tarkistus panel talk to
 *
 * It owns everything that must survive the tab being closed or the Inspector
 * being hidden: the running check, the selected check and filter, failure
 * details, and the link between a finding and the suggestion opened for it.
 * Nothing in it is written to disk except through env.updateChapter and
 * env.updateProject, and nothing reaches the manuscript: "Näytä ehdotus"
 * only proposes pending suggestions.
 *
 * Since the long-manuscript stage P3 the two analyses of the toolbar run here
 * too: Pika-arvio is one check started from outside the panel (runCheck), and
 * Analysoi luku a set of checks run one after another (runSet). Both answer
 * with a promise of what the run came to, so the caller can show its result.
 * Since stage P5 the Jatkuvuus check can also be run over the whole book, one
 * chapter after another (runBook), and for one chapter with reasoning
 * (runCheck with `thorough`).
 *
 * No DOM and no React. The text modules, the request layer, the context
 * builder and the typography checker are injected; the defaults of
 * createDefaultReviewController are required inside that function, so this
 * file's tests do not need them (test/services/reviewController.test.js).
 */

const { BUILTIN_CHECKS, QUICK_CHECK_ID, thoroughCheck } = require('./reviewChecks.js');
const { runLocalCheck, clampLimit } = require('./localChecks.js');
const {
  STATUSES, createFinding, normalizeFindings, statusesFor, reanchorOne, reanchorAll, mergeRun, shiftRanges,
  applyStatus, removeByCheck, storable, capStored, filterForList, countByStatus, highlightItems, runRecord,
  normalizeRuns, markRead, describeRun, textFingerprint, modelStats, feedbackGroups, deniedRowsOf
} = require('./findings.js');
const {
  REVIEW, planReview, runReview, renderReviewRequest, buildReviewTask, fixChanges, hasBackground, nothingToCompare
} = require('../ai/reviewPass.js');

const NOTICES = Object.freeze({
  running: 'Edellinen tarkistus on vielä käynnissä.',
  noSelection: 'Valitse ensin tekstiä tai vaihda laajuudeksi Luku.',
  empty: 'Luvussa ei ole tekstiä.',
  // Tarkista koko kirja with nothing it could read
  bookEmpty: 'Kirjassa ei ole tarkistettavaa tekstiä.',
  bookProtected: 'Kaikki luvut on merkitty ”Ei tekoälylle”. Mitään ei lähetetä.',
  chapterGone: 'Lukua ei löytynyt.',
  'not-located': 'Ehdotusta ei voi näyttää, koska kohtaa ei löytynyt tekstistä.',
  approximate: 'Sijainti on likimääräinen, joten ehdotusta ei voi näyttää muutoksena. Tee muutos käsin.',
  'text-changed': 'Teksti on muuttunut tarkistuksen jälkeen. Aja tarkistus uudelleen.',
  protected: 'Ehdotusta ei voi näyttää muutoksena, koska se osuisi muistutukseen tai alleviivaukseen. Tee muutos käsin.',
  same: 'Ehdotus ei muuta tekstiä.',
  proposeFailed: 'Ehdotusta ei voitu avata. Kohdassa on jo käsittelemätön ehdotus tai teksti on muuttunut.',
  // The chapter was marked Ei tekoälylle while its check ran (the check of the lead's fixes, RC-3)
  markedDuringRun: 'Luku merkittiin ”Ei tekoälylle”, joten vastausta ei käytetty.'
});

const CLEAR_TEXT = Object.freeze({
  title: 'Tyhjennetäänkö havainnot?',
  message: (label) => `Tarkistuksen ”${label}” kaikki havainnot tästä luvusta poistetaan, myös käsitellyt. Poistoa ei voi kumota.`,
  confirm: 'Tyhjennä havainnot',
  cancel: 'Peruuta'
});

// The one wording of each state (format.fi.js AI_OFF_SENTENCE, contextBuilder
// MESSAGES.noAI). The injected modules give their own strings; these copies
// are for a controller that was built without them.
const AI_OFF_SENTENCE = 'Tekoäly pois -asetus on päällä.';
const NO_AI_MESSAGE = 'Tämä luku on merkitty ”Ei tekoälylle”. Mitään ei lähetetä.';

// The line a typography question turns into a dialogue line
const DASH_LINE = /^[ \t]*(-[ \t]+)/;

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const asText = (value) => (typeof value === 'string' ? value : '');
const overlaps = (a, b) => a.from < b.to && a.to > b.from;
const builtinCheck = (id) => BUILTIN_CHECKS.find(check => check.id === id);

// The chapter with an id, children included
function findChapter(project, chapterId) {
  if (!project || chapterId == null) return null;
  const walk = (list) => {
    for (const item of Array.isArray(list) ? list : []) {
      if (!isRecord(item)) continue;
      if (item.id === chapterId) return item;
      const inside = walk(item.children);
      if (inside) return inside;
    }
    return null;
  };
  return walk(project.structure);
}

// A selection as a range inside the text; null when nothing is selected
function toRange(start, end, length) {
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  const from = Math.max(0, Math.min(Math.min(start, end), length));
  const to = Math.max(0, Math.min(Math.max(start, end), length));
  return to > from ? { from, to } : null;
}

const freshState = () => ({
  check: null,
  scope: 'chapter',
  filter: { status: 'open', onlyCheck: true },
  selectedId: null,
  selectedBy: null,
  // The selected hit of a local check as it was last listed: { id, from, to, text } (see followSelectedHit)
  selectedHit: null,
  notice: null,
  run: null,
  // The last finished set of checks (Analysoi luku), until the next run starts or the author closes it
  setResult: null,
  // The last finished run over the whole book (Tarkista koko kirja), until the next run starts or the author closes it
  bookResult: null,
  // Näytä kohta aiemmassa luvussa opened another chapter: the card it was pressed on, so that the tab can lead back
  // to it ({ chapterId, findingId, chapterTitle }; review A-14 of stage P5), and the card to select when its chapter
  // is open again
  origin: null,
  pendingSelect: null
});

// The request layer's codes (utils/aiRequest.js classifyAIError) for a gateway that cannot be reached, a key
// it rejects and a model it does not have: the next request would meet the same
const NO_SERVICE_CODES = Object.freeze(['unreachable', 'auth', 'model_not_found']);

// A failure after which the other checks of a set would only fail the same way: no model, no bridge, the
// Tekoäly pois switch (the request layer's codes), no service to ask, a chapter that was removed or marked
// Ei tekoälylle
const SET_ENDING_REASONS = Object.freeze([...REVIEW.FATAL_CODES, ...NO_SERVICE_CODES, 'noAI', 'no-chapter']);
// The same for a run over the whole book: what one chapter met (it was removed, or marked Ei tekoälylle,
// while the run was going on) the next chapter does not meet
const BOOK_ENDING_REASONS = Object.freeze([...REVIEW.FATAL_CODES, ...NO_SERVICE_CODES]);

// The part of a text that one edit changed: the common start and end are left out
function changedSpan(before, after) {
  const shorter = Math.min(before.length, after.length);
  let start = 0;
  while (start < shorter && before.charCodeAt(start) === after.charCodeAt(start)) start += 1;
  let end = 0;
  while (end < shorter - start && before.charCodeAt(before.length - 1 - end) === after.charCodeAt(after.length - 1 - end)) end += 1;
  return { from: start, to: before.length - end, delta: after.length - before.length };
}

/**
 * @param {object} deps
 * @param {object} deps.text locateQuote, splitBlocks, proseLines, splitSentences, wordDiff, batchParagraphs
 * @param {(text: string, words: string[]) => Array<{start, end, text, term}>} deps.matchTerms
 * @param {Function} [deps.checkTypography] (text, { language, lineStartDash }) → typography findings
 * @param {Function} [deps.normaliseModelText] (modelText, originalText) → string
 * @param {Function} [deps.effectiveLineStartDash] (project) → 'list' | 'dialogue'
 * @param {Function} [deps.nameVariations] (project, text, chapterId) → the places of the check Nimen kirjoitusasu
 * @param {{table: () => (Map|null), ready: (what: {project: object, chapterId: *, text: string}) => (Promise<*>|null)}} [deps.lemmas]
 *   Voikko's base forms (src/services/language/lemmaCache.js): table() is read for the check Nimen kirjoitusasu and
 *   tells the view when it changed; ready() is awaited, a moment at most, before a model check plans its requests
 * @param {{numberedChapters: Function, confirmedBeforeCount: Function}} [deps.ledger] Jatkuvuuskirja's own readers
 *   (src/services/story/ledger.js): the chapters as the book numbers them, and how many confirmed entries the
 *   chapters before one hold for a request (a chapter marked "Ei tekoälylle" counts none)
 * @param {{request: Function, modelFor: Function, modelLabel: Function}} deps.ai
 * @param {{build: Function, isBlocked: Function, noAIMessage: string, describeParts?: Function}|null} deps.context
 * @param {(project: object) => 'fiction'|'nonfiction'} deps.projectType
 * @param {(project: object) => string} [deps.folderName]
 * @param {(iso: string) => string} deps.formatTime
 * @param {() => Date} [deps.now]
 * @param {(prefix: string) => string} [deps.makeId]
 */
function createReviewController(deps) {
  const given = deps || {};
  const textDeps = given.text || {};
  const localDeps = {
    matchTerms: given.matchTerms,
    splitBlocks: textDeps.splitBlocks,
    splitSentences: textDeps.splitSentences,
    checkTypography: given.checkTypography,
    nameVariations: given.nameVariations
  };

  let env = null;
  let state = freshState();
  // Failed batches of the last run, by chapter and check: kept in memory only
  const details = new Map();
  // The rows the last continuity run left out because the model said in them itself that nothing is wrong are
  // kept with the run's record (chapter.reviewRuns, findings.js runRecord): they are there after the project
  // is opened again (ruling K-3 of stage P5; until then they were session memory)
  // Finding id → the suggestion group "Näytä ehdotus" opened for it
  const fixes = new Map();
  // In-memory local hit id → the id it was stored under. A second decision
  // can come before the next bind, while the view still shows the hit as new.
  const storedAs = new Map();

  // version: what the editor's highlights follow. rev: every change of the
  // session, the key of the memoised view. epoch: raised by reset(), so that
  // nothing of the previous project is written into the next one.
  let version = 0;
  let rev = 0;
  let epoch = 0;
  let viewMemo = null;
  let previewMemo = null;
  let highlightKey = '';
  let reconcilePending = false;
  let boundChapterId;
  let idCounter = 0;

  const nowIso = () => (typeof given.now === 'function' ? given.now() : new Date()).toISOString();
  const memoryStamp = nowIso();
  // Is Tekoäly pois on now? The env says so after the app's next render; the settings store, which main tells before
  // it stops the requests, can say it sooner (given.aiOffNow)
  const aiOffNow = () => (env && env.aiOff === true) || (typeof given.aiOffNow === 'function' && given.aiOffNow() === true);
  const makeId = (prefix) => {
    if (typeof given.makeId === 'function') return given.makeId(prefix);
    idCounter += 1;
    return `${prefix}-${Date.now().toString(36)}-${idCounter}`;
  };
  const detailKey = (chapterId, checkId) => `${chapterId}\n${checkId}`;
  const notify = () => {
    if (env && typeof env.notify === 'function') env.notify();
  };
  // A change of the session; with highlights when the editor must redraw them
  const touch = (highlights = false) => {
    rev += 1;
    if (highlights) version += 1;
  };

  const latestProject = () => (env && typeof env.getProject === 'function' ? env.getProject() : null) || (env ? env.project : null);
  // Voikko's base forms as they are now, or null (none given, no Voikko, the setting off)
  const lemmaTable = () => (given.lemmas && typeof given.lemmas.table === 'function' ? given.lemmas.table() || null : null);
  const editorOf = () => (env && typeof env.getEditor === 'function' ? env.getEditor() : null);
  const languageOf = (project) => (project && typeof project.language === 'string' && project.language ? project.language : 'fi');
  const folderOf = (project) => {
    if (typeof given.folderName === 'function') return given.folderName(project);
    return typeof given.projectType === 'function' && given.projectType(project) === 'nonfiction' ? 'Käsikirjoituksen kansio' : 'Tarinakansio';
  };
  const noAIMessage = () => (given.context && given.context.noAIMessage) || NO_AI_MESSAGE;
  const isBlocked = (project, chapterId, chapter) => !!(chapter && chapter.noAI === true)
    || !!(given.context && typeof given.context.isBlocked === 'function' && given.context.isBlocked(project, chapterId));
  const liveTextOf = (chapter) => {
    if (env && typeof env.liveText === 'string') return env.liveText;
    return chapter ? asText(chapter.content) : '';
  };
  const modelLabelOf = (id) => {
    if (!id) return '';
    return given.ai && typeof given.ai.modelLabel === 'function' ? given.ai.modelLabel(id) || '' : String(id);
  };

  function ensureCheck() {
    if (!state.check) {
      // The first check shown is one that works at once, without a model
      const project = env ? env.project : null;
      const hasAvoidWords = !!project && Array.isArray(project.avoidWords) && project.avoidWords.some(word => asText(word).trim() !== '');
      state.check = builtinCheck(hasAvoidWords ? 'avoid-words' : 'long-sentences');
    }
    return state.check;
  }

  // The reading feedback and Pika-arvio always read the whole chapter
  const wholeOnly = (check) => !!(check && (check.feedback || check.wholeChapter));
  const scopeOf = (check) => (wholeOnly(check) ? 'chapter' : state.scope);

  // -------------------------------------------------------------------------
  // The view
  // -------------------------------------------------------------------------

  // Everything the list can show for the open chapter: stored findings where
  // their passages are now, and the fresh hits of a local check
  function compute() {
    const project = env ? env.project : null;
    const chapterId = env ? env.activeChapterId : null;
    const chapter = findChapter(project, chapterId);
    const liveText = liveTextOf(chapter);
    const check = ensureCheck();
    const scope = scopeOf(check);
    const selection = env && env.selection ? toRange(env.selection.from, env.selection.to, liveText.length) : null;

    // Open local findings are never stored; one left in an old file is recomputed like the others
    const stored = chapter
      ? reanchorAll(liveText, normalizeFindings(chapter.findings), textDeps).findings
        .filter(finding => !(finding.kind === 'local' && finding.status === 'open'))
      : [];

    let fresh = [];
    let localMessage = null;
    if (chapter && check.kind === 'local') {
      const result = runLocalCheck(check.id, {
        text: liveText,
        range: scope === 'selection' ? selection : null,
        project,
        chapterId,
        projectType: typeof given.projectType === 'function' ? given.projectType(project) : 'fiction',
        language: languageOf(project),
        lineStartDash: typeof given.effectiveLineStartDash === 'function' ? given.effectiveLineStartDash(project) : 'dialogue'
      }, localDeps);
      localMessage = result.message;
      // A hit the author has decided on is not listed as open again
      const decided = stored.filter(finding => finding.checkId === check.id && finding.status !== 'open' && finding.located);
      fresh = result.findings
        .filter(hit => !decided.some(old => overlaps(hit, old)))
        .map(hit => createFinding(hit, { checkId: check.id, checkLabel: check.label, kind: 'local', id: hit.id, now: memoryStamp }));
    }

    const all = stored.concat(fresh);
    followSelectedHit(all, liveText);
    const checkId = state.filter.onlyCheck ? check.id : null;
    const findings = filterForList(all, { status: state.filter.status, checkId });
    const counts = countByStatus(filterForList(all, { status: 'all', checkId }));

    let lastRun = null;
    if (check.kind !== 'local') {
      const record = chapter ? normalizeRuns(chapter.reviewRuns)[check.id] || null : null;
      const stale = !!record && !!record.fingerprint && record.fingerprint !== textFingerprint(liveText);
      const failed = (details.get(detailKey(chapterId, check.id)) || []).map((entry) => {
        const row = { index: entry.index, message: entry.message };
        if (entry.answer) row.answer = entry.answer;
        return row;
      });
      // outcome: a refusal ('blocked') is not shown as a failure that could be tried again. denied: the rows
      // the run listed and did not show as findings, as its record keeps them ({ quote, note, second? })
      const denied = record ? deniedRowsOf(record.deniedRows) : [];
      lastRun = {
        ...describeRun(record, { stale, formatTime: given.formatTime, folderName: folderOf(project) }),
        outcome: record ? record.outcome : null, failed, denied,
        // The last run was Tarkista perusteellisesti: Yritä uudelleen starts that again, not the quick run
        ...(record && record.thorough === true ? { thorough: true } : null)
      };
    }

    const run = state.run;
    const index = state.selectedId === null ? -1 : findings.findIndex(finding => finding.id === state.selectedId);
    const analysisModel = given.ai && typeof given.ai.modelFor === 'function' ? given.ai.modelFor('analysis') : '';

    const view = {
      chapterId: chapter ? chapterId : null,
      chapterTitle: chapter ? asText(chapter.title) : '',
      hasText: liveText.trim() !== '',
      blocked: isBlocked(project, chapterId, chapter),
      check,
      scope,
      // The reading feedback and Pika-arvio are always about the whole chapter
      scopeLocked: wholeOnly(check),
      hasSelection: selection !== null,
      running: run ? {
        here: run.chapterId === chapterId,
        chapterId: run.chapterId,
        chapterTitle: run.chapterTitle,
        checkLabel: run.check.label,
        // The part being worked on
        batch: run.batches > 0 ? Math.min(run.completed + 1, run.batches) : 0,
        batches: run.batches,
        found: run.found,
        // The slower run with reasoning (Tarkista perusteellisesti), and when it began: its line counts the minutes
        thorough: run.check.thorough === true ? true : undefined,
        startedAt: run.startedAt,
        // A set of checks (Analysoi luku): which of them this is
        set: run.set ? { label: run.set.label, index: run.set.index + 1, total: run.set.checks.length } : undefined,
        // A run over the whole book (Tarkista koko kirja): which chapter of those it reads this is
        book: run.book ? { label: run.book.label, index: run.book.index + 1, total: run.book.queue.length } : undefined
      } : null,
      // The last finished set, on the chapter it was run in
      set: state.setResult && state.setResult.chapterId === chapterId ? state.setResult : null,
      // The last finished run over the whole book: it speaks of every chapter, so it shows in each
      book: state.bookResult,
      lastRun,
      // The card Näytä kohta aiemmassa luvussa was pressed on, while the chapter it opened is open (review A-14 of
      // P5); only there is its passage selected (fix round 1 of the P11 follow-up 1, C-04)
      origin: state.origin && chapter && state.origin.chapterId !== chapterId && (!state.origin.target || state.origin.target === chapterId)
        ? { chapterId: state.origin.chapterId, chapterTitle: state.origin.chapterTitle }
        : null,
      localMessage,
      findings,
      counts,
      filter: { ...state.filter },
      selectedId: state.selectedId,
      selectedBy: state.selectedBy,
      position: index === -1 ? null : { index: index + 1, total: findings.length },
      notice: state.notice,
      note: project ? asText(project.keepNote) : '',
      longSentenceWords: clampLimit(project && project.review ? project.review.longSentenceWords : undefined),
      modelName: modelLabelOf(analysisModel),
      modelStats: modelStats(project ? project.structure : []),
      feedback: check.feedback ? feedbackList(findings, check.id) : null
    };
    return { view, all, liveText, chapter };
  }

  // A hit of a local check has its place in its id (checkId@from), so an edit above it gives it a new
  // id. The selected one keeps its selection: its place is carried over the edit, and the hit found
  // there now is the selected one. A model finding keeps its id; nothing is done for it.
  function followSelectedHit(all, liveText) {
    if (state.selectedId === null) {
      state.selectedHit = null;
      return;
    }
    const listed = all.find(finding => finding.id === state.selectedId);
    if (listed) {
      state.selectedHit = listed.kind === 'local' && listed.located
        ? { id: listed.id, checkId: listed.checkId, from: listed.from, to: listed.to, text: liveText }
        : null;
      return;
    }
    const hit = state.selectedHit;
    if (!hit || hit.id !== state.selectedId || hit.text === liveText) return;
    const span = changedSpan(hit.text, liveText);
    // An edit inside the hit: it is another passage now, and nothing is selected
    if (span.from < hit.to && span.to > hit.from) return;
    const from = span.from <= hit.from && span.to <= hit.from ? hit.from + span.delta : hit.from;
    const moved = all.find(finding => finding.kind === 'local' && finding.status === 'open'
      && finding.checkId === hit.checkId && finding.from === from);
    if (!moved) return;
    state.selectedId = moved.id;
    state.selectedHit = { id: moved.id, checkId: moved.checkId, from: moved.from, to: moved.to, text: liveText };
  }

  // The reading feedback's two groups hold the findings of the selected feedback check only; with
  // "Vain valittu tarkistus" off the other checks' findings follow them as an ordinary list
  function feedbackList(findings, checkId) {
    const own = findings.filter(finding => finding.checkId === checkId);
    const groups = feedbackGroups(own);
    return { works: groups.works, concerns: groups.concerns, others: findings.filter(finding => finding.checkId !== checkId) };
  }

  function current() {
    const key = [
      env ? env.project : null,
      env ? env.activeChapterId : null,
      env ? env.liveText : null,
      env && env.selection ? env.selection.from : null,
      env && env.selection ? env.selection.to : null,
      rev,
      // The hits of Nimen kirjoitusasu follow the base forms: a table that grew is a new table
      lemmaTable()
    ];
    if (!viewMemo || viewMemo.key.some((value, index) => value !== key[index])) {
      viewMemo = { key, ...compute() };
    }
    return viewMemo;
  }

  /** What the panel shows. A pure read: two calls without a change in between return the same object. */
  function view() {
    return current().view;
  }

  // -------------------------------------------------------------------------
  // Binding
  // -------------------------------------------------------------------------

  function scheduleReconcile() {
    if (reconcilePending || fixes.size === 0) return;
    reconcilePending = true;
    const at = epoch;
    // In a microtask: a status change never happens during a render
    Promise.resolve().then(() => {
      reconcilePending = false;
      if (at === epoch) reconcileFixes();
    });
  }

  /** Called on every render of the app. Writes no React state. */
  function bind(nextEnv) {
    env = nextEnv || null;
    if (!env) return;

    if (env.activeChapterId !== boundChapterId) {
      boundChapterId = env.activeChapterId;
      // A finding belongs to its chapter, and so does the selection
      if (state.selectedId !== null) {
        state.selectedId = null;
        state.selectedBy = null;
        touch(true);
      }
      // Back from the earlier chapter (backToOrigin): the card is selected again and its passage shown, once the
      // chapter is bound. Back by any other way, the lead back is no longer needed, and on to a third chapter it
      // would speak of a selection that is not there (fix round 1 of the P11 follow-up 1, C-04)
      const pending = state.pendingSelect;
      state.pendingSelect = null;
      const origin = state.origin;
      if (origin && (origin.chapterId === env.activeChapterId || (origin.target && origin.target !== env.activeChapterId))) {
        state.origin = null;
        touch(true);
      }
      if (pending && pending.chapterId === env.activeChapterId) {
        const at = epoch;
        Promise.resolve().then(() => {
          if (at === epoch && env && env.activeChapterId === pending.chapterId) select(pending.findingId);
        });
      }
    }
    // The chapter of the running check was deleted: the request would be for nothing
    const active = state.run;
    if (active && !active.orphaned && active.handle && env.project && !findChapter(env.project, active.chapterId)) {
      active.orphaned = true;
      active.handle.cancel();
    }
    if (env.aiOff && state.check && state.check.kind !== 'local') {
      // Controller state only: the view() of the same render already shows it
      state.check = builtinCheck('avoid-words');
      state.selectedId = null;
      state.selectedBy = null;
      touch(true);
    }
    scheduleReconcile();
  }

  // -------------------------------------------------------------------------
  // Session commands
  // -------------------------------------------------------------------------

  function selectCheck(check) {
    if (!isRecord(check) || typeof check.id !== 'string') return;
    state.check = check;
    state.selectedId = null;
    state.selectedBy = null;
    state.notice = null;
    touch(true);
    notify();
  }

  function setScope(scope) {
    if (scope !== 'chapter' && scope !== 'selection') return;
    state.scope = scope;
    touch(true);
    notify();
  }

  function setFilter(patch) {
    const next = { ...state.filter };
    if (patch && (patch.status === 'all' || STATUSES.includes(patch.status))) next.status = patch.status;
    if (patch && typeof patch.onlyCheck === 'boolean') next.onlyCheck = patch.onlyCheck;
    state.filter = next;
    touch(true);
    notify();
  }

  /** The "Tahallista / huomioi" text: one field of the project, shared with Kielenhuolto. */
  function setNote(text) {
    if (!env || typeof env.updateProject !== 'function') return;
    const note = String(text == null ? '' : text).slice(0, REVIEW.NOTE_MAX_CHARS);
    env.updateProject(project => ({ ...project, keepNote: note }));
  }

  function setLongSentenceWords(n) {
    if (!env || typeof env.updateProject !== 'function') return;
    const limit = clampLimit(n);
    // The same limit again (the field left without a change) does not make the project changed
    const project = latestProject();
    if (limit === clampLimit(project && project.review ? project.review.longSentenceWords : undefined)) return;
    env.updateProject(project => ({ ...project, review: { ...(project ? project.review : null), longSentenceWords: limit } }));
  }

  function dismissNotice() {
    if (state.notice === null) return;
    state.notice = null;
    touch();
    notify();
  }

  // -------------------------------------------------------------------------
  // Model checks: preview, run, stop
  // -------------------------------------------------------------------------

  // For the continuity check: do the chapters before this one hold confirmed entries of Jatkuvuuskirja? With
  // none the check is the one against Tarinakansio and summaries, and its rules do not speak of entries.
  // Not known without the ledger's reader: the rules then speak of entries, as they do when there are some.
  const hasLedger = (check, project, chapterId) => (check && check.kind === 'continuity'
    && given.ledger && typeof given.ledger.confirmedBeforeCount === 'function'
    ? given.ledger.confirmedBeforeCount(project, chapterId) > 0
    : undefined);

  // The chapters of the book in reading order, numbered as the summaries and Jatkuvuuskirja number them. A
  // folder without text of its own is a heading, not a chapter.
  const chaptersOf = (project) => {
    if (given.ledger && typeof given.ledger.numberedChapters === 'function') return given.ledger.numberedChapters(project);
    const rows = [];
    const walk = (list) => {
      for (const item of Array.isArray(list) ? list : []) {
        if (!isRecord(item)) continue;
        if (item.type !== 'folder' || asText(item.content).trim() !== '') {
          rows.push({ chapter: item, id: item.id, number: rows.length + 1, title: asText(item.title).trim() });
        }
        walk(item.children);
      }
    };
    walk(project && project.structure);
    return rows;
  };

  // The context builder bound to one chapter and one text. Without a builder
  // the plain layout is used; a protected chapter is refused either way.
  function builderFor(chapterId, text, options) {
    const { exclude, include } = options || {};
    // measure: the run's own measurement of characters per token (reviewPass planReview), so that every
    // part of a run is counted by the one its plan was made with
    return (task, measure) => {
      const project = latestProject();
      if (given.context && typeof given.context.build === 'function') {
        const args = { task, project, chapterId, text, role: 'analysis', answerTokens: task.answerTokens, exclude, include };
        return given.context.build(measure ? { ...args, measure } : args);
      }
      const chapter = findChapter(project, chapterId);
      if (!chapter) return { blocked: 'no-chapter' };
      if (chapter.noAI === true) return { blocked: 'noAI' };
      return { ...renderReviewRequest(task, task.payload, languageOf(project)), parts: [], blocked: null, overBudget: false };
    };
  }

  /**
   * What a run would send, for the "Mitä malli näkee" row. Sends nothing.
   * @param {{exclude?: string[], include?: string[]}} [options] the row's choices
   * @returns {{task: object, payload: string, batches: number, blocked: string|null, ledger?: boolean}|null} null
   *   for a local check; ledger (the continuity check only): do the chapters before hold confirmed entries
   */
  function preview(options) {
    if (!env) return null;
    const check = ensureCheck();
    if (check.kind === 'local') return null;
    const project = env.project;
    const chapterId = env.activeChapterId;
    const chapter = findChapter(project, chapterId);
    if (!chapter) return null;

    const text = liveTextOf(chapter);
    const scope = scopeOf(check);
    const note = asText(project.keepNote);
    const selection = env.selection ? toRange(env.selection.from, env.selection.to, text.length) : null;
    const key = [
      // The project too: whether Jatkuvuus has anything to compare with follows its entries and summaries
      check, scope, note, text, chapterId, latestProject(),
      selection ? selection.from : null,
      selection ? selection.to : null,
      JSON.stringify([options && options.exclude ? options.exclude : null, options && options.include ? options.include : null])
    ];
    if (previewMemo && previewMemo.key.every((value, index) => value === key[index])) return previewMemo.value;

    let value;
    const ledger = hasLedger(check, project, chapterId);
    if (scope === 'selection' && !selection) {
      value = { task: buildReviewTask({ check, note, ledger }), payload: '', batches: 0, blocked: NOTICES.noSelection };
    } else {
      const build = builderFor(chapterId, text, options);
      const plan = planReview({
        check,
        text,
        range: scope === 'selection' ? selection : null,
        note,
        build,
        deps: textDeps,
        noAIMessage: noAIMessage(),
        ledger
      });
      let blocked = plan.blocked ? plan.blocked.message : null;
      // Jatkuvuus skips a part that has nothing to be compared with (runReview); when every part
      // would be skipped, the run would send nothing and end in Ei vertailtavaa. Said here first,
      // so that the panel does not offer a run that cannot happen.
      if (!blocked && check.kind === 'continuity' && plan.batches.length > 0) {
        const skipped = (batch) => {
          const built = build({ ...plan.task, payload: batch.text }) || {};
          return !built.blocked && !built.overBudget && !hasBackground(built);
        };
        if (plan.batches.every(skipped)) blocked = nothingToCompare(folderOf(project));
      }
      value = {
        task: plan.task,
        payload: plan.batches.length > 0 ? plan.batches[0].text : '',
        batches: plan.batches.length,
        blocked
      };
    }
    // Jatkuvuus: false when the chapters before this one hold no confirmed entry of Jatkuvuuskirja, so the check
    // would be the one against the folder and summaries alone (the panel says so before the run)
    if (ledger !== undefined) value.ledger = ledger;
    previewMemo = { key, value };
    return value;
  }

  // What a run came to, for whoever started it from outside the panel (runCheck, runSet). `dropped`: another
  // project opened meanwhile and nothing was written.
  const summaryOf = (run, result, counts) => {
    const failed = result && Array.isArray(result.failed) ? result.failed : [];
    return {
      checkId: run.check.id,
      checkLabel: run.check.label,
      chapterId: run.chapterId,
      chapterTitle: run.chapterTitle,
      runId: result ? result.runId : null,
      outcome: counts.outcome || (result ? result.outcome : 'failed'),
      found: counts.found || 0,
      unlocated: counts.unlocated || 0,
      suppressed: counts.suppressed || 0,
      message: result && result.message ? result.message : null,
      reasons: failed.map(entry => entry.reason),
      // The slower run with reasoning says so (Tarkista perusteellisesti)
      ...(run.check.thorough === true ? { thorough: true } : null),
      // A continuity run that was compared with no entry of Jatkuvuuskirja ('no-entries' | 'no-lines')
      ...(result && result.basis ? { basis: result.basis } : null),
      // Rows of the run that could not be asked of the model again (ruling K-2): the run over the book says in
      // which chapters (review of stage P6–P7, A-08)
      ...(result && Number.isFinite(result.unasked) && result.unasked > 0 ? { unasked: result.unasked } : null),
      // The run was cut by Tekoäly pois (finishRun): the set's line says so, not `pysäytettiin` (review A-06 of P3)
      ...(result && result.cutByAiOff ? { cutBy: 'ai_off' } : null),
      // The chapter was marked Ei tekoälylle during the run and its answer was not used (finishRun; FR-3)
      ...(result && result.markedDuringRun === true ? { reason: 'marked_protected' } : null)
    };
  };

  // The run has ended: one write to the chapter it was started in, as that chapter is then
  function finishRun(run, result) {
    // Another project was opened meanwhile: its chapters are not this run's
    if (run.epoch !== epoch) {
      const dropped = summaryOf(run, result, { outcome: 'dropped' });
      if (run.set) run.set.resolve({ label: run.set.label, chapterId: run.chapterId, outcome: 'dropped', found: 0, rows: [] });
      if (run.book) run.book.resolve({ label: run.book.label, outcome: 'dropped', found: 0, rows: [], total: run.book.queue.length, leftOut: run.book.leftOut });
      run.resolve(dropped);
      return;
    }
    if (state.run === run) state.run = null;

    // Tekoäly pois came on while the check ran (main stops every request then): the run was cut, whatever its
    // answer said, and the set's line says why (review A-06 of stage P3: the cut check read `ei havaintoja`). The
    // findings of the parts read before the switch are kept, as after Pysäytä
    if (aiOffNow() && result.outcome !== 'failed' && result.outcome !== 'blocked') {
      result = { ...result, outcome: 'stopped', message: AI_OFF_SENTENCE, cutByAiOff: true };
    }

    // The chapter was marked "Ei tekoälylle" while the check ran (the check of the lead's fixes, RC-3): its answers are
    // not used, as an edit's or a draft's are not. Nothing of them is stored or shown: no finding (a finding may carry
    // the model's text as a suggestion), no row the model took back, no answer sample (FR-2); the run's usage row is
    // marked. A run that read an answer ends 'blocked' with the reason `marked_protected`, which a set and a book read
    // as cut short (FR-3); a stop (Pysäytä, Tekoäly pois) stays a stop, so a set or a book run ends as asked (FR-1)
    const markedNow = result.outcome !== 'blocked' && isBlocked(latestProject(), run.chapterId, null);
    if (markedNow && result.outcome !== 'failed') {
      const answered = result.outcome === 'ok' || result.outcome === 'partial' || (Array.isArray(result.drafts) && result.drafts.length > 0);
      if (answered && result.logId && given.ai && typeof given.ai.markUnusable === 'function') given.ai.markUnusable({ logId: result.logId }, 'marked_protected');
      const cleared = { drafts: [], failed: [], denied: 0, deniedRows: [], withdrawn: [], unasked: 0, basis: null, keepsNothing: true };
      // The reason `marked_protected` only for a run whose answer was dropped: a stop before any answer reads as a stop,
      // or as cut by Tekoäly pois (the check of the FR fix, FRn-1)
      result = result.outcome === 'stopped'
        ? { ...result, ...cleared }
        : { ...result, ...cleared, outcome: 'blocked', message: NOTICES.markedDuringRun, markedDuringRun: true };
    } else if (markedNow && Array.isArray(result.failed)) {
      // A failed run stays failed, but no sample of an answer that came is kept or shown (the check of the FR fix, FR2-1)
      result = { ...result, failed: result.failed.map(({ answer, ...rest }) => rest) };
    }

    const { chapterId, check, text: runText } = run;
    const failed = Array.isArray(result.failed) ? result.failed.slice() : [];
    if (failed.length > 0) details.set(detailKey(chapterId, check.id), failed);
    else details.delete(detailKey(chapterId, check.id));

    const at = nowIso();
    const model = modelLabelOf(result.model) || null;
    // A failed or blocked run changes no findings: only its record is written. Nor does a run whose chapter was marked
    // during it (a stop with nothing of it kept would otherwise clear the parts it read)
    const writesFindings = result.outcome !== 'failed' && result.outcome !== 'blocked' && result.keepsNothing !== true;
    // Made here, not in the update function: that one may be called more than once
    const base = writesFindings
      ? (result.drafts || []).map(draft => createFinding(draft, {
        checkId: check.id,
        checkLabel: check.label,
        kind: check.kind === 'continuity' ? 'continuity' : 'model',
        runId: result.runId,
        model,
        logId: result.logId,
        now: at,
        id: makeId('f'),
        feedback: !!check.feedback
      }))
      : [];
    const ids = new Set(base.map(finding => finding.id));
    const wholeChapter = run.scope === 'chapter';
    // That a run had no entry of Jatkuvuuskirja to compare with (result.basis) is said of a chapter that has
    // chapters before it: the first chapter of a book has none, and nothing is missing there
    const firstChapter = chaptersOf(latestProject())[0];
    const recorded = result.basis && firstChapter && firstChapter.id === chapterId ? { ...result, basis: null } : result;

    // The chapter with the run in it, and what of the run reached its list
    const apply = (chapter) => {
      const content = asText(chapter.content);
      const next = { ...chapter };
      let suppressed = 0;
      let found = 0;
      let unlocated = 0;

      if (writesFindings) {
        const existing = reanchorAll(content, normalizeFindings(chapter.findings), textDeps).findings;
        // Onto the text the chapter has now: the author may have typed during the run
        const incoming = base.map(finding => reanchorOne(content, finding, textDeps));
        // A whole chapter that was read completely replaces every open finding of the check;
        // otherwise only those in the parts that were read
        const ranges = wholeChapter && result.outcome === 'ok' ? null : shiftRanges(result.covered || [], runText, content);
        const merged = mergeRun(existing, incoming, { checkId: check.id, ranges });
        next.findings = storable(merged.findings);
        suppressed = merged.suppressed;
        const kept = merged.findings.filter(finding => ids.has(finding.id));
        found = kept.length;
        unlocated = kept.filter(finding => !finding.located).length;
      }

      next.reviewRuns = {
        ...normalizeRuns(chapter.reviewRuns),
        [check.id]: runRecord(recorded, {
          at,
          // Tarkista perusteellisesti says so in its record: Yritä uudelleen repeats the slow run (review C-09 of P5)
          thorough: check.thorough === true,
          scope: wholeChapter ? 'chapter' : 'selection',
          suppressed,
          found,
          unlocated,
          model,
          fingerprint: textFingerprint(runText)
        })
      };
      // The record above is the last run's. That the check has read the chapter is kept for good: a later
      // run that fails, or Tyhjennä, does not undo it (findings.js markRead). Only a run on the whole chapter has
      // read it: a run on a selection read a part (verify report of stage P3, note 2)
      const read = wholeChapter ? markRead(chapter.reviewRead, check.id, result.outcome, at) : null;
      if (read) next.reviewRead = read;
      return { next, found, unlocated, suppressed };
    };

    // The counts for the run's summary are taken from the chapter as it is now; the update function counts
    // them again on the chapter it is given (the app may hand it a newer one)
    const now = findChapter(latestProject(), chapterId);
    const counts = isRecord(now) ? apply(now) : { found: 0, unlocated: 0, suppressed: 0 };
    if (env && typeof env.updateChapter === 'function') {
      env.updateChapter(chapterId, chapter => (isRecord(chapter) ? apply(chapter).next : chapter));
    }
    touch(true);

    const summary = summaryOf(run, recorded, counts);
    if (run.set) advanceSet(run, summary);
    if (run.book) {
      // Every chapter of the run is counted by the measurement the first one was planned with
      if (!run.book.measure && result.measure) run.book.measure = result.measure;
      advanceBook(run, summary);
    }
    run.resolve(summary);
    notify();
  }

  // Start one check on a chapter: the same refusals for the panel's Tarkista, Pika-arvio and a set
  function start(check, how) {
    const { scope = 'chapter', exclude, include, onProgress, set = null, book = null, measure } = how || {};
    const refuse = (notice) => ({ ok: false, notice, active: null, done: null });
    if (!env || !isRecord(check) || typeof check.id !== 'string' || check.id === '' || check.kind === 'local') return refuse(null);
    if (state.run) return refuse(NOTICES.running);
    if (env.aiOff) return refuse(AI_OFF_SENTENCE);

    const project = latestProject();
    const chapterId = how && how.chapterId !== undefined ? how.chapterId : env.activeChapterId;
    const chapter = findChapter(project, chapterId);
    if (!chapter) return refuse(null);
    if (isBlocked(project, chapterId, chapter)) return refuse(noAIMessage());

    // A set goes on in its own chapter also after the author has opened another one
    const text = chapterId === env.activeChapterId ? liveTextOf(chapter) : asText(chapter.content);
    if (text.trim() === '') return refuse(NOTICES.empty);

    let range = null;
    if (scope === 'selection') {
      // Read now, not from an earlier render: the selection may have moved since
      const editor = editorOf();
      range = editor ? toRange(editor.selectionStart, editor.selectionEnd, text.length) : null;
      if (!range) return refuse(NOTICES.noSelection);
    }

    const active = {
      epoch,
      chapterId,
      chapterTitle: asText(chapter.title),
      check,
      scope,
      startedAt: nowIso(),
      text,
      completed: 0,
      batches: 0,
      found: 0,
      handle: null,
      set,
      book,
      resolve: null
    };
    const done = new Promise((resolve) => {
      active.resolve = resolve;
    });
    state.run = active;
    state.notice = null;
    // The lines of an earlier set would speak of runs that this one replaces
    state.setResult = null;
    if (!book) state.bookResult = null;
    touch();

    active.handle = runReview({
      check,
      text,
      range,
      note: asText(project.keepNote),
      folderName: folderOf(project),
      build: builderFor(chapterId, text, { exclude, include }),
      // retryOnEmpty: when a reasoning model used the whole limit before its first word, the request
      // layer sends once more with a doubled limit (CLIENT_CONSTANTS.RETRY_ON_REASONING_EXHAUSTED). Not the
      // slower run of Jatkuvuus (check.thorough): on a chapter without contradictions it is known to end at
      // its limit without an answer (model trial P0, 5.3), and a second request with twice the limit made
      // that a wait of a quarter of an hour (review of stage P5: 14 min 41 s, 40 371 output tokens)
      request: (request) => given.ai.request({ role: 'analysis', ...request, retryOnEmpty: check.thorough !== true }),
      // An answer the pass could not read says so on its usage row (the P11 follow-up 1)
      markUnusable: given.ai && typeof given.ai.markUnusable === 'function' ? (answer, reason) => given.ai.markUnusable(answer, reason) : undefined,
      meta: { chapterId },
      deps: textDeps,
      makeId: () => makeId('r'),
      describeParts: given.context && typeof given.context.describeParts === 'function' ? given.context.describeParts : undefined,
      noAIMessage: noAIMessage(),
      ledger: hasLedger(check, project, chapterId),
      measure,
      // A moment's wait for Voikko's base forms of this text (stage P6): the Tarinakansio entries and the
      // ledger's subjects the text mentions are then found in their inflected forms. The words of the check's
      // instruction are asked too: mentions are looked for in it as well, and an own check may name someone
      // in an inflected form (review of the stage, C-05)
      prepare: given.lemmas && typeof given.lemmas.ready === 'function'
        ? () => given.lemmas.ready({ project: latestProject(), chapterId, text, words: [asText(check.instruction)] })
        : undefined,
      onProgress: (progress) => {
        if (state.run !== active) return;
        active.completed = progress.batch;
        active.batches = progress.batches;
        active.found = progress.found;
        touch();
        notify();
        if (typeof onProgress === 'function') {
          try {
            onProgress({ batch: Math.min(progress.batch + 1, progress.batches), batches: progress.batches, found: progress.found });
          } catch (error) {
            // A broken listener must not end the run
          }
        }
      }
    });
    active.handle.done.then(result => finishRun(active, result));
    notify();
    return { ok: true, notice: null, active, done };
  }

  /**
   * Start the selected model or continuity check on the open chapter.
   * @param {{exclude?: string[], include?: string[]}} [options] from the "Mitä malli näkee" row
   * @returns {boolean} true when a run was started
   */
  function run(options) {
    if (!env) return false;
    const check = ensureCheck();
    if (check.kind === 'local') return false;
    const { exclude, include } = options || {};
    const started = start(check, { scope: scopeOf(check), exclude, include });
    if (!started.ok && started.notice) {
      state.notice = started.notice;
      touch();
      notify();
    }
    return started.ok;
  }

  // The picker shows this check: where the run's progress and its findings are
  function showCheck(check) {
    if (state.check === check) return;
    state.check = check;
    state.selectedId = null;
    state.selectedBy = null;
  }

  /**
   * Run one model check on the whole open chapter, whatever the panel has selected: Pika-arvio of the
   * toolbar and the menu. The check becomes the panel's selected one, so its progress and its findings
   * are there too. A refusal is not written to the panel: the caller tells it where the command was given.
   * @param {object} check
   * @param {{exclude?: string[], include?: string[], onProgress?: Function, thorough?: boolean, scope?: string}} [options]
   *   onProgress gets { batch, batches, found } when the plan is ready and after every part; batch is the part
   *   being read. thorough: the continuity check with reasoning (Tarkista perusteellisesti), on the panel's
   *   scope (scope 'selection' reads the selection); the picker keeps the check itself.
   * @returns {{ok: boolean, notice: string|null, done: Promise<object>|null}} done resolves, never rejects, with
   *   { checkId, checkLabel, chapterId, chapterTitle, runId, outcome, found, unlocated, suppressed, message, reasons }
   *   (and `basis` when a continuity run was compared with no entry of Jatkuvuuskirja).
   *   outcome is the run's ('ok' | 'partial' | 'failed' | 'stopped' | 'blocked') or 'dropped' when another project
   *   opened meanwhile; found counts what reached the chapter's list.
   */
  function runCheck(check, options) {
    const { exclude, include, onProgress, thorough = false, scope = 'chapter' } = options || {};
    const sent = thorough ? thoroughCheck(check) : check;
    if (!sent) return { ok: false, notice: null, done: null };
    const started = start(sent, { scope: scope === 'selection' && !wholeOnly(check) ? 'selection' : 'chapter', exclude, include, onProgress });
    if (!started.ok) return { ok: false, notice: started.notice, done: null };
    showCheck(check);
    touch(true);
    notify();
    return { ok: true, notice: null, done: started.done };
  }

  // The set has ended: its summary for the panel and for whoever started it
  function endSet(set) {
    const rows = set.rows.slice();
    for (const check of set.checks.slice(rows.length)) {
      rows.push({ checkId: check.id, label: check.label, outcome: 'skipped', found: 0, message: null });
    }
    const ran = rows.filter(row => row.outcome !== 'skipped');
    const sent = ran.filter(row => row.outcome !== 'blocked');
    // A check whose answer was not used because the chapter was marked during it was run: the set was cut short (FR-3)
    const marked = rows.some(row => row.reason === 'marked_protected');
    let outcome = 'ok';
    if (rows.some(row => row.outcome === 'stopped')) outcome = 'stopped';
    else if (marked) outcome = 'partial';
    else if (sent.length === 0) outcome = 'blocked';
    else if (sent.every(row => row.outcome === 'failed')) outcome = 'failed';
    else if (rows.some(row => row.outcome === 'failed' || row.outcome === 'partial' || row.outcome === 'skipped')) outcome = 'partial';

    const summary = {
      label: set.label,
      chapterId: set.chapterId,
      at: nowIso(),
      outcome,
      found: rows.reduce((sum, row) => sum + row.found, 0),
      rows
    };
    state.setResult = summary;
    touch();
    set.resolve(summary);
  }

  // One check of a set has ended: the next one starts in the same chapter, or the set ends
  function advanceSet(run, summary) {
    const set = run.set;
    set.rows.push({
      checkId: summary.checkId, label: summary.checkLabel, outcome: summary.outcome, found: summary.found, message: summary.message,
      ...(summary.cutBy ? { cutBy: summary.cutBy } : null),
      ...(summary.reason ? { reason: summary.reason } : null)
    });

    const ends = summary.outcome === 'stopped' || summary.reasons.some(reason => SET_ENDING_REASONS.includes(reason));
    const next = ends ? null : set.checks[set.index + 1];
    if (!next) {
      endSet(set);
      return;
    }
    set.index += 1;
    const started = start(next, { scope: 'chapter', set, chapterId: set.chapterId, exclude: set.exclude, include: set.include });
    if (!started.ok) {
      // The chapter was emptied, removed or marked Ei tekoälylle, or the switch was turned: the rest would be refused too
      set.rows.push({ checkId: next.id, label: next.label, outcome: 'blocked', found: 0, message: started.notice });
      endSet(set);
      return;
    }
    // The panel follows the set, unless the author has picked another check meanwhile
    if (state.check === run.check) showCheck(next);
  }

  /**
   * Run several model checks on the whole open chapter, one after another: Analysoi luku. The panel
   * lists the open findings of every check while the set runs and shows the check being run. Pysäytä
   * ends the whole set, and so does a failure the other checks would meet too (SET_ENDING_REASONS).
   * @param {Array<object>} checks in the order they run
   * @param {{label?: string, exclude?: string[], include?: string[]}} [options] label: the command's name
   * @returns {{ok: boolean, notice: string|null, done: Promise<object>|null}} done resolves, never rejects, with
   *   { label, chapterId, at, outcome, found, rows: [{ checkId, label, outcome, found, message }] }. A row's
   *   outcome is its run's, or 'skipped' for a check the set never came to; the set's is 'ok', 'partial' (a
   *   check failed, was cut short or was not run), 'failed' (none gave an answer), 'stopped', 'blocked'
   *   (nothing could be sent) or 'dropped' (another project opened meanwhile).
   */
  function runSet(checks, options) {
    const list = (Array.isArray(checks) ? checks : []).filter(check => isRecord(check) && typeof check.id === 'string' && check.kind !== 'local');
    if (list.length === 0) return { ok: false, notice: null, done: null };
    const { label, exclude, include } = options || {};
    const set = { label: asText(label), checks: list, index: 0, rows: [], chapterId: null, exclude, include, resolve: null };
    const done = new Promise((resolve) => {
      set.resolve = resolve;
    });
    const started = start(list[0], { scope: 'chapter', set, exclude, include });
    if (!started.ok) return { ok: false, notice: started.notice, done: null };
    set.chapterId = started.active.chapterId;
    showCheck(list[0]);
    // Everything the set finds is listed, not only the findings of the check the picker shows
    state.filter = { status: 'open', onlyCheck: false };
    touch(true);
    notify();
    return { ok: true, notice: null, done };
  }

  // The chapters a run over the whole book reads, in reading order, and how many it leaves out
  function bookPlan(project) {
    const rows = chaptersOf(project);
    const leftOut = rows.filter(row => row.chapter.noAI === true).length;
    const queue = rows
      .filter(row => row.chapter.noAI !== true && asText(row.chapter.content).trim() !== '')
      .map(row => ({ chapterId: row.id, number: row.number, title: row.title }));
    return { queue, leftOut };
  }

  // The run over the book has ended: its summary for the panel and for whoever started it
  function endBook(book) {
    const rows = book.rows.slice();
    const read = rows.filter(row => row.outcome === 'ok' || row.outcome === 'partial');
    // A chapter whose answer was not used because it was marked while it was read was read: the run was cut short there
    // (FR-3; it said `vertailtavaa ei ollut yhdessäkään luvussa`)
    const marked = rows.some(row => row.reason === 'marked_protected');
    let outcome = 'ok';
    if (rows.some(row => row.outcome === 'stopped')) outcome = 'stopped';
    else if (marked) outcome = 'partial';
    else if (rows.length > 0 && rows.every(row => row.outcome === 'blocked')) outcome = 'blocked';
    else if (read.length === 0) outcome = 'failed';
    else if (rows.length < book.queue.length || rows.some(row => row.outcome === 'failed' || row.outcome === 'partial')) outcome = 'partial';

    const summary = {
      label: book.label,
      checkId: book.check.id,
      at: nowIso(),
      outcome,
      found: rows.reduce((sum, row) => sum + row.found, 0),
      // The chapters the run was to read, and the chapters marked Ei tekoälylle it left out
      total: book.queue.length,
      leftOut: book.leftOut,
      rows
    };
    state.bookResult = summary;
    touch();
    book.resolve(summary);
  }

  // One chapter of a run over the book has ended: the next one starts, or the run ends
  function advanceBook(run, summary) {
    const book = run.book;
    const at = book.queue[book.index];
    // A chapter that was removed while it was read is that chapter's matter, not a stop of the run
    const gone = run.orphaned === true;
    book.rows.push({
      chapterId: at.chapterId, number: at.number, title: at.title,
      outcome: gone ? 'blocked' : summary.outcome, found: summary.found,
      message: gone ? NOTICES.chapterGone : summary.message,
      // The chapter was read without any entry of Jatkuvuuskirja to compare it with: the book's result counts these
      ...(!gone && summary.basis ? { basis: summary.basis } : null),
      // Its listed rows could not be asked again and are shown as first listed: the book's result names the chapter
      ...(!gone && summary.unasked > 0 ? { unasked: summary.unasked } : null),
      // Cut by Tekoäly pois, not stopped by the author: the book's result says so (the final review, S3-F04; A3's A-06)
      ...(!gone && summary.cutBy === 'ai_off' ? { cutBy: 'ai_off' } : null),
      // Marked Ei tekoälylle while it was read: its answer was not used (FR-3)
      ...(!gone && summary.reason ? { reason: summary.reason } : null)
    });

    const ends = (!gone && summary.outcome === 'stopped') || summary.reasons.some(reason => BOOK_ENDING_REASONS.includes(reason));
    while (!ends && book.index + 1 < book.queue.length) {
      book.index += 1;
      const next = book.queue[book.index];
      const started = start(book.check, { scope: 'chapter', book, chapterId: next.chapterId, measure: book.measure || undefined });
      if (started.ok) return;
      // The chapter was emptied, removed or marked Ei tekoälylle since the run began: the next one is tried.
      // The switch was turned: nothing more can be sent
      book.rows.push({ chapterId: next.chapterId, number: next.number, title: next.title, outcome: 'blocked', found: 0, message: started.notice || NOTICES.chapterGone });
      if (env && env.aiOff) break;
    }
    endBook(book);
  }

  /**
   * Tarkista koko kirja: run one model check (Jatkuvuus) on every chapter of the book, one after another, each
   * on its whole text. A chapter marked "Ei tekoälylle" is left out and counted; a chapter without text is
   * passed. Pysäytä ends the whole run, and so does a failure every chapter would meet too. The findings of a
   * chapter are written to it when its turn ends, so what was read before a stop is kept.
   * @param {object} check
   * @param {{label?: string}} [options] label: the command's name
   * @returns {{ok: boolean, notice: string|null, done: Promise<object>|null, total?: number, leftOut?: number}} done
   *   resolves, never rejects, with { label, checkId, at, outcome, found, total, leftOut, rows: [{ chapterId, number,
   *   title, outcome, found, message }] }: a row's outcome is its chapter's run's ('blocked' also for a chapter that
   *   had nothing to be compared with, or could not be started); the whole is 'ok', 'partial' (a chapter failed,
   *   was read in part, or was not reached), 'failed' (none was read), 'blocked' (no chapter had anything to be
   *   compared with), 'stopped' or 'dropped' (another project opened meanwhile).
   */
  function runBook(check, options) {
    const refuse = (notice) => ({ ok: false, notice, done: null });
    if (!env || !isRecord(check) || typeof check.id !== 'string' || check.kind === 'local') return refuse(null);
    if (state.run) return refuse(NOTICES.running);
    if (env.aiOff) return refuse(AI_OFF_SENTENCE);

    const plan = bookPlan(latestProject());
    if (plan.queue.length === 0) return refuse(plan.leftOut > 0 ? NOTICES.bookProtected : NOTICES.bookEmpty);

    const book = {
      label: asText(options && options.label), check, queue: plan.queue, leftOut: plan.leftOut, index: -1, rows: [],
      measure: null, resolve: null
    };
    const done = new Promise((resolve) => {
      book.resolve = resolve;
    });
    // The first chapter that can be started begins the run
    let started = null;
    while (!started && book.index + 1 < book.queue.length) {
      book.index += 1;
      const next = book.queue[book.index];
      const attempt = start(check, { scope: 'chapter', book, chapterId: next.chapterId });
      if (attempt.ok) started = attempt;
      else book.rows.push({ chapterId: next.chapterId, number: next.number, title: next.title, outcome: 'blocked', found: 0, message: attempt.notice || NOTICES.chapterGone });
    }
    if (!started) return refuse(book.rows.length > 0 ? book.rows[0].message : NOTICES.bookEmpty);

    showCheck(check);
    state.filter = { status: 'open', onlyCheck: true };
    touch(true);
    notify();
    return { ok: true, notice: null, done, total: plan.queue.length, leftOut: plan.leftOut };
  }

  /** Close the lines of the last finished run over the whole book. */
  function dismissBook() {
    if (state.bookResult === null) return;
    state.bookResult = null;
    touch();
    notify();
  }

  /** Cancel the running check. Findings of finished batches are kept. A set, and a run over the book, ends with it. */
  function stop() {
    if (state.run && state.run.handle) state.run.handle.cancel();
  }

  /** True while a check runs, in any chapter. Cheap: nothing of the view is computed. */
  function isRunning() {
    return state.run !== null;
  }

  /** Close the lines of the last finished set. */
  function dismissSet() {
    if (state.setResult === null) return;
    state.setResult = null;
    touch();
    notify();
  }

  // -------------------------------------------------------------------------
  // Findings: status, selection, fix
  // -------------------------------------------------------------------------

  const findById = (id) => current().all.find(finding => finding.id === id) || null;

  /**
   * Give a finding another status. A local hit that exists only in memory is
   * stored when the author decides on it, and removed again when a stored one
   * is set back to Avoin.
   * @returns {boolean} true when something was written
   */
  function setStatus(id, status) {
    if (!env || typeof env.updateChapter !== 'function') return false;
    const { chapter } = current();
    const finding = findById(id);
    if (!chapter || !finding || !statusesFor(finding).includes(status) || finding.status === status) return false;

    const chapterId = chapter.id;
    const at = nowIso();
    const isStored = normalizeFindings(chapter.findings).some(entry => entry.id === id);

    if (isStored) {
      env.updateChapter(chapterId, (ch) => {
        if (!isRecord(ch)) return ch;
        const list = reanchorAll(asText(ch.content), normalizeFindings(ch.findings), textDeps).findings;
        return { ...ch, findings: storable(applyStatus(list, id, status, at)) };
      });
    } else {
      // The id of a fresh hit is its position; a stored finding needs one that stays
      const storedId = storedAs.get(id) || makeId('f');
      storedAs.set(id, storedId);
      const decided = { ...finding, id: storedId, status, statusAt: at, createdAt: at };
      env.updateChapter(chapterId, (ch) => {
        if (!isRecord(ch)) return ch;
        const list = reanchorAll(asText(ch.content), normalizeFindings(ch.findings), textDeps).findings;
        // Already stored by an earlier click: one finding, the last status
        if (list.some(entry => entry.id === storedId)) return { ...ch, findings: storable(applyStatus(list, storedId, status, at)) };
        return { ...ch, findings: storable(capStored(list.concat([decided]))) };
      });
      if (state.selectedId === id) state.selectedId = storedId;
      if (fixes.has(id)) {
        fixes.set(storedId, fixes.get(id));
        fixes.delete(id);
      }
    }
    touch(true);
    notify();
    return true;
  }

  /** From the list: select the finding and show its passage in the editor. */
  function select(id) {
    state.selectedId = id;
    state.selectedBy = 'list';
    touch(true);

    const finding = findById(id);
    const editor = editorOf();
    if (finding && finding.located && editor) {
      // The caret is placed and nothing is selected, so a key press cannot replace the passage
      if (typeof editor.setSelectionRange === 'function') editor.setSelectionRange(finding.from, finding.from);
      if (typeof editor.scrollToPos === 'function') editor.scrollToPos(finding.from);
      if (typeof editor.focus === 'function') editor.focus();
    }
    notify();
  }

  /**
   * List the open findings of the open chapter, of every check: the count link of a chapter (3 havaintoa)
   * and Näytä tekstissä of Pika-arvio's result. A check that works without a model would add its own fresh
   * hits to that list, so when one is selected the built-in check `checkId` (Pika-arvio without one) takes
   * its place; with `findingId` that finding is selected and shown in the text, and its check is the one
   * the picker shows.
   * @param {{checkId?: string, findingId?: string}} [options]
   */
  function showFindings(options) {
    const { checkId, findingId } = options || {};
    state.filter = { status: 'open', onlyCheck: false };
    state.notice = null;
    const finding = findingId ? normalizeFindings((current().chapter || {}).findings).find(entry => entry.id === findingId) : null;
    const wanted = builtinCheck(finding ? finding.checkId : checkId);
    const model = wanted && wanted.kind !== 'local' ? wanted : builtinCheck(QUICK_CHECK_ID);
    // With "Tekoäly pois" the picker holds only the checks that work without a model (bind)
    if (!(env && env.aiOff) && (finding ? !!wanted : ensureCheck().kind === 'local')) showCheck(model);
    touch(true);
    if (finding) select(findingId);
    else notify();
  }

  /**
   * The findings of one check in the open chapter as they are now (their places follow the text), in the
   * order of the text. For a view outside the panel: the result of Pika-arvio.
   * @param {string} checkId
   * @param {string} [status] one of the four statuses or 'all'; 'open' when left out
   */
  function listFor(checkId, status = 'open') {
    if (!env) return [];
    return filterForList(current().all, { status, checkId });
  }

  /** From the editor: the author clicked a highlighted passage. The text is not scrolled. */
  function onFindingClick(id) {
    state.selectedId = id;
    state.selectedBy = 'editor';
    touch(true);
    notify();
  }

  /** The next (1, 'next') or previous (-1, 'previous') finding of the list that has a place, wrapping. */
  function step(direction) {
    const back = direction === 'previous' || direction === 'prev' || (typeof direction === 'number' && direction < 0);
    const located = view().findings.filter(finding => finding.located);
    if (located.length === 0) return;
    const at = located.findIndex(finding => finding.id === state.selectedId);
    let next;
    if (at === -1) next = back ? located.length - 1 : 0;
    else next = (at + (back ? -1 : 1) + located.length) % located.length;
    select(located[next].id);
  }

  // The change of a typography question, taken from the line as it is now:
  // the stored one was computed when the hit was found
  function dashChange(finding, text) {
    const convert = finding.data && finding.data.convert;
    if (!isRecord(convert) || typeof convert.insert !== 'string') return null;
    const match = DASH_LINE.exec(text.slice(finding.from, finding.to));
    if (!match) return null;
    const to = finding.from + match[0].length;
    const from = to - match[1].length;
    return { from, to, insert: convert.insert, original: text.slice(from, to) };
  }

  /**
   * "Näytä ehdotus". Nothing is written to the text here: the change becomes
   * pending suggestions that the author accepts or rejects.
   * @returns {boolean} true when suggestions were opened
   */
  function showFix(id) {
    if (!env || typeof env.propose !== 'function') return false;
    const { chapter, liveText } = current();
    const finding = findById(id);
    if (!chapter || !finding) return false;

    const refuse = (notice) => {
      if (notice) {
        state.notice = notice;
        touch();
        notify();
      }
      return false;
    };
    // A model's suggestion is never proposed into a chapter marked "Ei tekoälylle", whenever it was made (the check of
    // the lead's fixes, RC-3). A local conversion (typography) needs no model and stays
    if (finding.kind !== 'local' && isBlocked(latestProject(), chapter.id, chapter)) return refuse(noAIMessage());

    let changes;
    let meta;
    if (finding.kind === 'local') {
      if (!(finding.data && finding.data.convert)) return false;
      if (!finding.located) return refuse(NOTICES['not-located']);
      const change = dashChange(finding, liveText);
      if (!change) return refuse(NOTICES['text-changed']);
      changes = [change];
      meta = { source: 'local', action: 'typography', actionLabel: '', instruction: '', provider: null, model: null, requestLogId: null };
    } else {
      const fix = fixChanges(liveText, finding, { wordDiff: textDeps.wordDiff, normaliseModelText: given.normaliseModelText });
      if (!fix.ok) return refuse(NOTICES[fix.reason] || null);
      changes = fix.changes;
      meta = {
        source: 'faust',
        action: 'review-fix',
        actionLabel: `Tarkistus: ${finding.checkLabel}`,
        instruction: '',
        provider: null,
        model: finding.model,
        requestLogId: finding.logId
      };
    }

    // The changes are offsets of liveText, and that is said in the same call
    const result = env.propose(chapter.id, changes, { baseText: liveText, meta });
    if (!result || !result.ok || !Array.isArray(result.ids) || result.ids.length === 0) return refuse(NOTICES.proposeFailed);

    fixes.set(id, { chapterId: chapter.id, groupId: result.groupId, count: result.ids.length, auto: false });
    select(id);
    return true;
  }

  /**
   * Keep a finding's status in step with what happened to its suggestion:
   * accepted → Tehty, the acceptance undone → Avoin again. Reads the
   * suggestion snapshot of the open chapter's editor; no hook is needed.
   */
  function reconcileFixes() {
    if (!env || fixes.size === 0) return;
    const editor = editorOf();
    if (!editor || typeof editor.getSuggestions !== 'function') return;
    const snapshot = editor.getSuggestions() || {};
    const inGroup = (list, groupId) => (Array.isArray(list) ? list : []).filter(item => item && item.groupId === groupId).length;

    for (const [id, entry] of Array.from(fixes.entries())) {
      if (entry.chapterId !== env.activeChapterId) continue;
      const pending = inGroup(snapshot.pending, entry.groupId);
      const rejected = inGroup(snapshot.rejected, entry.groupId);
      const accepted = entry.count - pending - rejected;
      const finding = findById(id);

      if (pending === 0 && accepted <= 0) {
        // Rejected: the finding stays open
        fixes.delete(id);
      } else if (!finding) {
        // The passage is no longer a finding (a typography question that was fixed)
        if (pending === 0) fixes.delete(id);
      } else if (pending === 0 && !entry.auto && finding.status === 'open') {
        entry.auto = true;
        setStatus(id, 'done');
      } else if (pending > 0 && entry.auto && finding.status === 'done') {
        // The acceptance was undone and the suggestion came back
        entry.auto = false;
        setStatus(id, 'open');
      }
    }
  }

  /** Remove every finding of the selected check from the open chapter, after asking. */
  function clearCheck() {
    if (!env || typeof env.updateChapter !== 'function' || typeof env.askConfirm !== 'function') return Promise.resolve(false);
    const check = ensureCheck();
    const chapterId = env.activeChapterId;
    if (!findChapter(env.project, chapterId)) return Promise.resolve(false);

    const at = epoch;
    return Promise.resolve(env.askConfirm(CLEAR_TEXT.title, CLEAR_TEXT.message(check.label), CLEAR_TEXT.confirm, CLEAR_TEXT.cancel))
      .then((answer) => {
        if (!answer || at !== epoch || !env) return false;
        env.updateChapter(chapterId, (chapter) => {
          if (!isRecord(chapter)) return chapter;
          const runs = { ...normalizeRuns(chapter.reviewRuns) };
          delete runs[check.id];
          return { ...chapter, findings: storable(removeByCheck(normalizeFindings(chapter.findings), check.id)), reviewRuns: runs };
        });
        details.delete(detailKey(chapterId, check.id));
        state.selectedId = null;
        state.selectedBy = null;
        touch(true);
        notify();
        return true;
      });
  }

  /**
   * The editor's highlight prop: open findings of the list that have a
   * place. null while the tab is not on screen, so the text is clean when
   * the author goes back to writing.
   * @returns {{version: number, items: Array<{id, from, to}>, activeId: string|null}|null}
   */
  function highlightProps() {
    if (!env || !env.visible) return null;
    const { view: shown, liveText } = current();
    const items = highlightItems(shown.findings, liveText.length);
    // Typing moves the marks inside the editor. A new set is needed only when
    // the findings themselves change: one lost its place, or a new hit appeared.
    const key = items.map(item => item.id).join('\n');
    if (key !== highlightKey) {
      highlightKey = key;
      version += 1;
    }
    return { version, items, activeId: state.selectedId };
  }

  /**
   * Näytä kohta aiemmassa luvussa is about to open another chapter: the card it was pressed on is remembered, so
   * that the tab of the earlier chapter can lead back to it (review A-14 of stage P5: the author had to find the
   * chapter and the card again). Called before the app switches the chapter. The way back shows only in the chapter
   * that opens (`targetId`), and goes when another chapter is opened.
   * @param {string} findingId
   * @param {string} [targetId] the chapter of the earlier passage
   */
  function showEarlier(findingId, targetId) {
    if (!env || typeof findingId !== 'string' || !findingId) return;
    const chapter = findChapter(env.project, env.activeChapterId);
    state.origin = {
      chapterId: env.activeChapterId,
      findingId,
      chapterTitle: chapter ? asText(chapter.title) : '',
      target: typeof targetId === 'string' && targetId ? targetId : null
    };
    touch(true);
    notify();
  }

  /**
   * Näytä havainto: the way back to the card Näytä kohta aiemmassa luvussa was pressed on. The caller opens the
   * chapter this returns; the card is selected when that chapter is bound. Null when there is nowhere to go back to.
   * @returns {string|null} the chapter id
   */
  function backToOrigin() {
    const origin = state.origin;
    if (!origin) return null;
    state.origin = null;
    state.pendingSelect = { chapterId: origin.chapterId, findingId: origin.findingId };
    touch(true);
    notify();
    return origin.chapterId;
  }

  /** Another project opens: cancel the run and forget the session. */
  function reset() {
    if (state.run && state.run.handle) state.run.handle.cancel();
    epoch += 1;
    state = freshState();
    details.clear();
    fixes.clear();
    storedAs.clear();
    viewMemo = null;
    previewMemo = null;
    highlightKey = '';
    boundChapterId = undefined;
    touch(true);
    notify();
  }

  return {
    bind,
    view,
    selectCheck,
    setScope,
    setFilter,
    setNote,
    setLongSentenceWords,
    run,
    runCheck,
    runSet,
    runBook,
    isRunning,
    dismissSet,
    dismissBook,
    showFindings,
    listFor,
    preview,
    stop,
    setStatus,
    select,
    showEarlier,
    backToOrigin,
    onFindingClick,
    step,
    showFix,
    reconcileFixes,
    clearCheck,
    dismissNotice,
    highlightProps,
    reset
  };
}

/**
 * The app's controller over the real modules. They are required here, not at
 * module load, so that this file's tests run without the other features' code.
 */
/**
 * The controller over the app's own modules.
 * @param {{aiOffNow?: () => boolean}} [options] aiOffNow: whether Tekoäly pois is on now (the app reads its settings
 *   store, which main tells before it stops the requests: a check cut by the switch reads cut, review A-06 of P3)
 */
function createDefaultReviewController(options) {
  const given = options && typeof options === 'object' ? options : {};
  const { locateQuote } = require('../../editor/locateQuote.js');
  const { splitBlocks, proseLines } = require('../../editor/blocks.js');
  const { splitSentences } = require('../../editor/sentences.js');
  const { wordDiff } = require('../../editor/wordDiff.js');
  const { batchParagraphs } = require('../ai/batchParagraphs.js');
  const { compileTerms, findTermMatches, todoRanges } = require('../../editor/termMatch.js');
  const { checkTypography, normaliseModelText, effectiveLineStartDash } = require('../../editor/typography.fi.js');
  const { getAIClient } = require('../ai/aiClient.js');
  const { fiDateTime, modelLabel } = require('../format.fi.js');
  const { getContextSession } = require('../ai/contextSession.js');
  const { isChapterBlocked, describeParts, MESSAGES } = require('../ai/contextBuilder.js');
  const { projectKind, folderName } = require('../story/codex.js');
  const { nameVariationHits } = require('../validation/consistencyRules.js');
  const { numberedChapters, confirmedBeforeCount } = require('../story/ledger.js');
  const { getLemmaCache, lemmasReady } = require('../language/lemmaCache.js');

  // The avoid list is compiled once per list, not once per key press. The
  // caller hands over a new array each time, so the key is the words.
  let compiledFor = null;
  let compiled = null;
  const matchTerms = (text, words) => {
    const key = (Array.isArray(words) ? words : []).map(String).join('\n');
    if (compiled === null || key !== compiledFor) {
      compiledFor = key;
      compiled = compileTerms(words);
    }
    // The same call as the editor's highlight: notes are skipped
    return findTermMatches(text, compiled, { skip: todoRanges(text) }).map(match => ({
      start: match.start,
      end: match.end,
      text: match.text,
      term: compiled.terms[match.term] ? compiled.terms[match.term].text : match.text
    }));
  };

  return createReviewController({
    text: { locateQuote, splitBlocks, proseLines, splitSentences, wordDiff, batchParagraphs },
    matchTerms,
    checkTypography,
    normaliseModelText,
    effectiveLineStartDash,
    // With Voikko's base forms a correct inflected name is a form of its name without a stem given as an alias
    nameVariations: (project, text, chapterId) => nameVariationHits(project, text, chapterId, { lemmas: getLemmaCache().table() }),
    lemmas: { table: () => getLemmaCache().table(), ready: lemmasReady },
    ledger: { numberedChapters, confirmedBeforeCount },
    // The client is asked for at each use: it is created on its first call
    ai: {
      request: (request) => getAIClient().request(request),
      modelFor: (role) => getAIClient().modelFor(role),
      // An answer a check could not read says so on its usage row (the P11 follow-up 1)
      markUnusable: (answer, reason) => getAIClient().markUnusable(answer, reason),
      modelLabel
    },
    aiOffNow: typeof given.aiOffNow === 'function' ? given.aiOffNow : undefined,
    context: {
      build: (args) => getContextSession().build(args),
      isBlocked: isChapterBlocked,
      noAIMessage: MESSAGES.noAI,
      describeParts
    },
    projectType: projectKind,
    folderName,
    formatTime: fiDateTime
  });
}

module.exports = { createReviewController, createDefaultReviewController };
