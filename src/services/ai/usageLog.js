/**
 * AI usage log of a project (project.aiLog)
 *
 * What the author can show to a publisher: which requests went to a model,
 * with which instruction, and which suggestions were accepted, rejected or
 * undone. A request row is written by the request client, a decision row by
 * the suggestion layer. The log never holds the prompt or the manuscript,
 * only the author's own instruction and, for a single decision, the changed
 * words (at most 500 characters each).
 *
 * Pure functions: a log goes in and a new log comes out. Unit-tested in
 * test/services/usageLog.test.js.
 */

const { fiDate, fiDateTime, modelLabel } = require('../format.fi.js');

const MAX_ROWS = 2000;
const MAX_TEXT = 500;
const SOURCES = ['faust', 'editor', 'external-ai'];
const SOURCE_LABELS = { faust: 'FAUSTin pyyntö', editor: 'kustannustoimittaja', 'external-ai': 'tekoäly muualla' };

// When the log is full, this many of the oldest rows become totals
const FOLD_ROWS = 500;

const OUTCOMES = ['ok', 'no_suggestion', 'cancelled', 'error'];

// What Liminal Engine read with its tools (long-manuscript stage P10): each read is a line of the request row,
// `Liminal Engine luki: luku 7` (contract section 3), and what it could not read (`tried`, the P10 follow-up)
// `Liminal Engine yritti lukea: luku 3 (Ei tekoälylle)`. A row keeps at most this many of each, each this long at most
const MAX_READS = 60;
const MAX_READ_TEXT = 200;
const READ_LEAD = 'luki: ';
const TRIED_LEAD = 'yritti lukea: ';
const readsOf = (value) => (Array.isArray(value)
  ? value.filter(item => typeof item === 'string' && item.trim() !== '').map(item => (item.length > MAX_READ_TEXT ? item.slice(0, MAX_READ_TEXT) + '…' : item))
  : []);
/**
 * The reason of a request row as the author reads it (the P10 follow-up; rule B.14 of the menu spec: a stored value
 * is never shown as it is): the request layer's error codes (utils/aiRequest.js classifyAIError, the main process's
 * coded errors, aiClient.js), the reasons an edit gave no suggestion (aiClient.js judgeEdit) and the end of a question
 * of Liminal Engine with its tools (assistantTools.js loopOutcome). Short words, lower case: they stand in brackets
 * after `virhe` or `ei ehdotusta`. An unknown code is shown without its underscores.
 */
const REASON_LABELS = Object.freeze({
  // A request that failed
  no_key: 'API-avain puuttuu',
  auth: 'API-avain hylättiin',
  no_model: 'mallia ei ole valittu',
  model_not_found: 'mallia ei löytynyt',
  ai_off: 'Tekoäly pois -asetus päällä',
  protected: 'Ei tekoälylle -tekstiä, ei lähetetty',
  busy: 'liian monta pyyntöä yhtä aikaa',
  invalid_request: 'virheellinen pyyntö',
  duplicate_id: 'virheellinen pyyntö',
  no_bridge: 'ei FAUST-sovelluksessa',
  unreachable: 'ei yhteyttä',
  timeout: 'malli ei vastannut ajoissa',
  stream_error: 'yhteys katkesi kesken vastauksen',
  too_long: 'pyyntö liian pitkä',
  system_rejected: 'malli hylkäsi järjestelmäviestin',
  bad_request: 'palvelin hylkäsi pyynnön',
  rate_limit: 'pyyntöjä rajoitettu',
  overloaded: 'palvelin ei vastannut',
  unknown: 'tuntematon syy',
  // A question of Liminal Engine with its tools that used all its rounds
  round_cap: 'kierrosraja täyttyi',
  // An edit that gave no suggestion
  error: 'pyyntö epäonnistui',
  cancelled: 'pysäytetty',
  refusal: 'malli kieltäytyi',
  reasoning_exhausted: 'päättely käytti vastausrajan',
  max_tokens: 'vastausraja täyttyi',
  stop_reason: 'vastaus päättyi odottamatta',
  empty: 'tyhjä vastaus',
  // Every task that reads a tagged answer: an edit, and a step draft of Kirjoita rungosta, which is new text (the final
  // review, S1-F07: `vastaus ei ollut muokattu teksti` was untrue for the write tasks)
  missing_tag: 'vastaus ei ollut pyydetyssä muodossa',
  prompt_truncated: 'malli ei nähnyt koko kehotetta',
  // Why a feature could not use an answer that arrived (answerIssueRow, the P11 follow-up)
  unreadable: 'vastauksen muotoa ei tunnistettu',
  marked_protected: 'luku merkittiin Ei tekoälylle',
  // Uusi hahmo's profile came without its name or a whole layer (the P11 follow-up 3: nothing half filled is saved)
  incomplete: 'vastauksesta puuttui osia'
});

/**
 * What became of an answer that arrived (outcome 'ok'): one rule for every feature (the long-manuscript stage P11
 * follow-up 1; before it an empty answer, an answer cut at its limit and an answer the feature could not read all
 * read `valmis`, also after the author had been told that the run failed). The request layer marks a cut answer
 * (`cut`: the answer ended at its limit, `max_tokens`; what came may still be used in part) and an empty one
 * (`empty`) from the answer itself; a feature marks an answer it could not use (`unusable`, answerIssueRow) with its
 * reason. A row keeps the issue in `issue` and its reason code in `issueReason`; rows written before the rule have
 * neither and read as they did.
 */
const ISSUES = Object.freeze(['cut', 'empty', 'unusable']);
const ISSUE_LABELS = Object.freeze({
  cut: 'vastaus katkesi',
  empty: 'tyhjä vastaus',
  unusable: 'vastausta ei voitu käyttää'
});
const issueOf = (row) => (isPlainObject(row) && row.outcome === 'ok' && ISSUES.includes(row.issue) ? row.issue : null);

/** A row's reason in words (REASON_LABELS); null for no reason. */
function reasonLabel(code) {
  if (typeof code !== 'string' || code.trim() === '') return null;
  return own(REASON_LABELS, code) ? REASON_LABELS[code] : code.replace(/_/g, ' ').trim();
}

// The stop reasons of an answer that ended as asked: the model's own end, a stop sequence, and `enough` (the caller
// stopped reading a streamed answer that had what it asked for; its row reads `valmis`, the P11 follow-up 2)
const WHOLE_STOPS = Object.freeze(['end_turn', 'stop_sequence', 'enough']);

/**
 * How an answer that arrived ended, in the words of REASON_LABELS (the final review, K-07; rule B.14: Koepyyntö showed
 * the stop code as it is, `Valmis: end_turn`): null for an answer that ended as asked, `vastausraja täyttyi` for one cut
 * at its limit, `malli kieltäytyi` for a refusal, and `vastaus päättyi odottamatta` (stop_reason) for any other code,
 * an unknown or missing one too.
 */
function stopReasonLabel(code) {
  const stop = typeof code === 'string' ? code.trim() : '';
  if (WHOLE_STOPS.includes(stop)) return null;
  if (stop === 'max_tokens' || stop === 'refusal' || stop === 'cancelled') return REASON_LABELS[stop];
  return REASON_LABELS.stop_reason;
}

const DECISIONS = ['accepted', 'rejected', 'accept_undone'];
const DECISION_LABELS = { accepted: 'Hyväksytty', rejected: 'Hylätty', accept_undone: 'Hyväksyntä kumottu' };
const REDO_LABEL = 'Hyväksytty (tehty uudelleen)';
const MINUS = '\u2212';

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const textOf = (value) => (typeof value === 'string' ? value : '');
const textOrNull = (value) => (typeof value === 'string' && value !== '' ? value : null);
const numberOrNull = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const amount = (value) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0);
const isIso = (value) => typeof value === 'string' && !Number.isNaN(Date.parse(value));
const isoOrNow = (value) => (isIso(value) ? value : new Date().toISOString());

// Cut to MAX_TEXT characters plus an ellipsis, never between the two halves
// of a surrogate pair (an emoji would otherwise turn into a broken character)
function cutText(value) {
  const text = textOf(value);
  if (text.length <= MAX_TEXT) return { text, cut: false };
  let end = MAX_TEXT;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return { text: text.slice(0, end) + '…', cut: true };
}

let rowCounter = 0;

function nextRowId(nowIso) {
  rowCounter += 1;
  return `log-${Date.parse(nowIso).toString(36)}-${rowCounter}`;
}

// ---------------------------------------------------------------------------
// The log
// ---------------------------------------------------------------------------

/** An empty log that starts now. */
function createLog(nowIso) {
  return { version: 1, startedAt: isoOrNow(nowIso), rows: [], archived: null };
}

const emptySources = () => ({ faust: 0, editor: 0, 'external-ai': 0 });

// Totals of rows that were folded away. The numbers are plain sums (accepted
// minus undone where both exist) and may be negative here: they are clamped
// only when they are read, together with the rows that are still in the log.
function normalizeArchive(value) {
  if (!isPlainObject(value)) return null;
  const sources = isPlainObject(value.acceptedBySource) ? value.acceptedBySource : {};
  const chapters = isPlainObject(value.charsByChapter) ? value.charsByChapter : {};

  const charsByChapter = {};
  for (const [chapterId, entry] of Object.entries(chapters)) {
    if (!isPlainObject(entry)) continue;
    charsByChapter[chapterId] = {
      title: textOf(entry.title),
      faust: numberOrNull(entry.faust) || 0,
      editor: numberOrNull(entry.editor) || 0,
      'external-ai': numberOrNull(entry['external-ai']) || 0,
      count: numberOrNull(entry.count) || 0
    };
  }

  return {
    until: isIso(value.until) ? value.until : null,
    rows: amount(value.rows),
    requests: amount(value.requests),
    accepted: amount(value.accepted),
    rejected: amount(value.rejected),
    undone: amount(value.undone),
    undoneChars: amount(value.undoneChars),
    acceptedBySource: {
      faust: numberOrNull(sources.faust) || 0,
      editor: numberOrNull(sources.editor) || 0,
      'external-ai': numberOrNull(sources['external-ai']) || 0
    },
    charsByChapter
  };
}

// A deterministic tool's change is never logged (contract 1.1): such a row
// would otherwise be shown and counted as a FAUST model request
const isLocalDecision = (row) => isPlainObject(row) && row.kind === 'decision' && row.source === 'local';

/** A valid log from whatever the project file holds. */
function normalizeLog(value, nowIso) {
  if (!isPlainObject(value)) return createLog(nowIso);
  return {
    version: 1,
    startedAt: isIso(value.startedAt) ? value.startedAt : isoOrNow(nowIso),
    rows: Array.isArray(value.rows) ? value.rows.filter(row => isPlainObject(row) && !isLocalDecision(row)) : [],
    archived: normalizeArchive(value.archived)
  };
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

/**
 * One finished request. `fields` may leave anything out: missing strings
 * become '', missing numbers null. `contextUsed` is the share of the model's
 * window the prompt took; it is computed from `tokensIn` and `window` when
 * it is not given. `role` is the role the request was sent with (`prose`,
 * `edit` or `analysis`: which of the author's model choices served it); null
 * when the caller named none, and missing in rows written before the field.
 * `aside` marks a request its run does not depend on (the second question of
 * the Jatkuvuus check): the field is there only when true, and its failure is
 * not the run's outcome (mergeRequestRows).
 */
function requestRow(fields, nowIso, id) {
  const f = isPlainObject(fields) ? fields : {};
  const at = isoOrNow(nowIso);
  const tokensIn = numberOrNull(f.tokensIn);

  let contextUsed = numberOrNull(f.contextUsed);
  if (contextUsed === null && tokensIn !== null && numberOrNull(f.window) > 0) contextUsed = tokensIn / f.window;
  if (contextUsed !== null) contextUsed = Math.round(Math.min(1, Math.max(0, contextUsed)) * 100) / 100;
  // Only a request that carried what Liminal Engine read (or could not read) has the field (stage P10)
  const reads = readsOf(f.reads).slice(0, MAX_READS);
  const tried = readsOf(f.tried).slice(0, MAX_READS);
  // Only an answer that arrived has an issue (ISSUES); a row without one has no such field
  const outcome = OUTCOMES.includes(f.outcome) ? f.outcome : 'ok';
  const issue = outcome === 'ok' && ISSUES.includes(f.issue) ? f.issue : null;

  return {
    ...(f.aside === true ? { aside: true } : null),
    ...(issue ? { issue, issueReason: textOrNull(f.issueReason) } : null),
    ...(reads.length > 0 ? { reads } : null),
    ...(tried.length > 0 ? { tried } : null),
    id: textOrNull(id) || nextRowId(at),
    at,
    kind: 'request',
    action: textOf(f.action),
    actionLabel: textOf(f.actionLabel),
    instruction: cutText(f.instruction).text,
    source: 'faust',
    provider: textOf(f.provider),
    model: textOf(f.model),
    role: textOrNull(f.role),
    outcome,
    reason: textOrNull(f.reason),
    stopReason: textOf(f.stopReason),
    requests: Math.max(1, amount(f.requests)),
    runId: textOrNull(f.runId),
    chapterId: textOrNull(f.chapterId),
    tokensIn,
    tokensOut: numberOrNull(f.tokensOut),
    contextUsed,
    promptChars: numberOrNull(f.promptChars),
    sawThinking: f.sawThinking === true
  };
}

/**
 * One decision about suggestions: a single one (with the changed words) or a
 * group (counts only). A redo of an accept is `decision: 'accepted', redo: true`.
 */
function decisionRow(fields, nowIso, id) {
  const f = isPlainObject(fields) ? fields : {};
  const at = isoOrNow(nowIso);
  const scope = f.scope === 'group' ? 'group' : 'single';

  let before = null;
  let after = null;
  let truncated = false;
  if (scope === 'single') {
    if (typeof f.before === 'string') {
      const cut = cutText(f.before);
      before = cut.text;
      truncated = truncated || cut.cut;
    }
    if (typeof f.after === 'string') {
      const cut = cutText(f.after);
      after = cut.text;
      truncated = truncated || cut.cut;
    }
  }

  return {
    id: textOrNull(id) || nextRowId(at),
    at,
    kind: 'decision',
    decision: DECISIONS.includes(f.decision) ? f.decision : 'accepted',
    redo: f.redo === true,
    scope,
    source: SOURCES.includes(f.source) || f.source === 'local' ? f.source : 'faust',
    action: textOf(f.action),
    actionLabel: textOf(f.actionLabel),
    instruction: cutText(f.instruction).text,
    provider: textOrNull(f.provider),
    model: textOrNull(f.model),
    chapterId: textOrNull(f.chapterId),
    chapterTitle: textOf(f.chapterTitle),
    count: typeof f.count === 'number' && Number.isFinite(f.count) && f.count >= 0 ? Math.round(f.count) : 1,
    charsAdded: amount(f.charsAdded),
    charsRemoved: amount(f.charsRemoved),
    before,
    after,
    truncated,
    snapshotId: textOrNull(f.snapshotId),
    requestLogId: textOrNull(f.requestLogId)
  };
}

// ---------------------------------------------------------------------------
// Totals
// ---------------------------------------------------------------------------

// Every number here is a plain sum, so rows can be added in any grouping:
// folding old rows into the archive leaves the totals as they were
function emptyTally() {
  return {
    until: null,
    rows: 0,
    requests: 0,
    accepted: 0,
    rejected: 0,
    undone: 0,
    undoneChars: 0,
    acceptedBySource: emptySources(),
    chapters: new Map()   // chapter id ('' when unknown) → { title, faust, editor, 'external-ai', count }, by first appearance
  };
}

function chapterTally(tally, chapterId, title) {
  const key = textOf(chapterId);
  let entry = tally.chapters.get(key);
  if (!entry) {
    entry = { title: '', ...emptySources(), count: 0 };
    tally.chapters.set(key, entry);
  }
  if (title) entry.title = title;
  return entry;
}

function addArchive(tally, archived) {
  if (!archived) return;
  if (archived.until && (tally.until === null || archived.until > tally.until)) tally.until = archived.until;
  tally.rows += archived.rows;
  tally.requests += archived.requests;
  tally.accepted += archived.accepted;
  tally.rejected += archived.rejected;
  tally.undone += archived.undone;
  tally.undoneChars += archived.undoneChars;
  for (const source of SOURCES) tally.acceptedBySource[source] += archived.acceptedBySource[source];
  for (const [chapterId, stored] of Object.entries(archived.charsByChapter)) {
    const entry = chapterTally(tally, chapterId, stored.title);
    for (const source of SOURCES) entry[source] += stored[source];
    entry.count += stored.count;
  }
}

function addRow(tally, row) {
  tally.rows += 1;
  if (isIso(row.at) && (tally.until === null || row.at > tally.until)) tally.until = row.at;

  if (row.kind === 'request') {
    tally.requests += Math.max(1, amount(row.requests));
    return;
  }
  if (row.kind !== 'decision') return;

  const count = amount(row.count);
  const chars = amount(row.charsAdded);
  const source = SOURCES.includes(row.source) ? row.source : 'faust';

  if (row.decision === 'rejected') {
    tally.rejected += count;
  } else if (row.decision === 'accepted' || row.decision === 'accept_undone') {
    // An undone acceptance takes back what the acceptance added
    const sign = row.decision === 'accepted' ? 1 : -1;
    if (sign === 1) {
      tally.accepted += count;
    } else {
      tally.undone += count;
      tally.undoneChars += chars;
    }
    tally.acceptedBySource[source] += sign * count;
    const entry = chapterTally(tally, row.chapterId, textOf(row.chapterTitle));
    entry[source] += sign * chars;
    entry.count += sign * count;
  }
}

function tallyOf(log) {
  const tally = emptyTally();
  addArchive(tally, log.archived);
  for (const row of log.rows) addRow(tally, row);
  return tally;
}

function foldRows(archived, rows) {
  const tally = emptyTally();
  addArchive(tally, archived);
  for (const row of rows) addRow(tally, row);

  const charsByChapter = {};
  for (const [chapterId, entry] of tally.chapters) charsByChapter[chapterId] = { ...entry };

  return {
    until: tally.until,
    rows: tally.rows,
    requests: tally.requests,
    accepted: tally.accepted,
    rejected: tally.rejected,
    undone: tally.undone,
    undoneChars: tally.undoneChars,
    acceptedBySource: { ...tally.acceptedBySource },
    charsByChapter
  };
}

const addNullable = (a, b) => (numberOrNull(a) === null && numberOrNull(b) === null ? null : (numberOrNull(a) || 0) + (numberOrNull(b) || 0));

// Requests of one run are one row. The worse outcome stays: a run with one
// failed batch is not "valmis" because its last batch went through. A request
// the run does not depend on (aside: the second question of the Jatkuvuus
// check) that failed is counted with the run's requests and tokens, and the
// row keeps the outcome the run had: the run is what its own requests made it
// (ruling K-2 of long-manuscript stage P5: such a run read "virhe" in the log
// while the tab said "Tarkistettu"). The merged row is the run's, not an aside.
// An answer that arrived with an issue (cut, empty, unusable) is worse than one without: of two such requests the run's
// row keeps the one with the issue, as it keeps a failure (the P11 follow-up). An aside's issue is not the run's either.
function mergeRequestRows(older, newer) {
  const failedAside = newer.aside === true && (newer.outcome === 'error' || issueOf(newer) !== null);
  const keepOlder = failedAside
    || (newer.outcome === 'ok' && older.outcome !== 'ok')
    || (newer.outcome === 'ok' && older.outcome === 'ok' && issueOf(older) !== null && issueOf(newer) === null);
  const from = keepOlder ? older : newer;
  const issue = issueOf(from);
  const usedOlder = numberOrNull(older.contextUsed);
  const usedNewer = numberOrNull(newer.contextUsed);
  // The reads of a question's rounds stay together, in the order they were sent (stage P10)
  const reads = [...readsOf(older.reads), ...readsOf(newer.reads)].slice(0, MAX_READS);
  const tried = [...readsOf(older.tried), ...readsOf(newer.tried)].slice(0, MAX_READS);
  const { issue: _issue, issueReason: _issueReason, ...base } = older;

  return {
    ...base,
    ...(reads.length > 0 ? { reads } : null),
    ...(tried.length > 0 ? { tried } : null),
    ...(issue ? { issue, issueReason: textOrNull(from.issueReason) } : null),
    at: from.at,
    outcome: from.outcome,
    reason: from.reason,
    stopReason: from.stopReason,
    provider: newer.provider || older.provider,
    model: newer.model || older.model,
    role: textOrNull(older.role) || textOrNull(newer.role),
    requests: Math.max(1, amount(older.requests)) + Math.max(1, amount(newer.requests)),
    tokensIn: addNullable(older.tokensIn, newer.tokensIn),
    tokensOut: addNullable(older.tokensOut, newer.tokensOut),
    promptChars: addNullable(older.promptChars, newer.promptChars),
    contextUsed: usedOlder === null || usedNewer === null ? (usedOlder === null ? usedNewer : usedOlder) : Math.max(usedOlder, usedNewer),
    sawThinking: older.sawThinking === true || newer.sawThinking === true
  };
}

/**
 * How a run ended, when its last request does not tell it (stage P10 fix round 1, A-03: a question of Liminal Engine
 * with its tools stopped between its rounds, cut by Tekoäly pois before its next request, or out of rounds). Never a
 * row of its own: appendRow writes its outcome into the run's row, and drops it when the run has no row.
 */
function runEndRow(fields, nowIso) {
  const f = isPlainObject(fields) ? fields : {};
  return {
    kind: 'run_end',
    at: isoOrNow(nowIso),
    runId: textOrNull(f.runId),
    outcome: OUTCOMES.includes(f.outcome) ? f.outcome : 'ok',
    reason: textOrNull(f.reason)
  };
}

/**
 * A feature could not use an answer that arrived (the P11 follow-up): Uusi hahmo could not read the profile, a check
 * got an answer that was not in the asked format, a voice edit's answer came after its chapter was marked Ei
 * tekoälylle. Never a row of its own: appendRow writes it into the request's row (by `logId`, or the newest row of
 * `runId` when the request was merged into its run's row), and only into a row whose outcome is ok. `reason` is a
 * code of REASON_LABELS ('unreadable', 'marked_protected', 'max_tokens' …).
 */
function answerIssueRow(fields, nowIso) {
  const f = isPlainObject(fields) ? fields : {};
  return {
    kind: 'answer_issue',
    at: isoOrNow(nowIso),
    logId: textOrNull(f.logId),
    runId: textOrNull(f.runId),
    issue: ISSUES.includes(f.issue) ? f.issue : 'unusable',
    reason: textOrNull(f.reason)
  };
}

function markAnswer(base, row) {
  let index = -1;
  if (row.logId) index = base.rows.findIndex(item => isPlainObject(item) && item.kind === 'request' && item.id === row.logId);
  if (index === -1 && row.runId) {
    for (let i = base.rows.length - 1; i >= 0; i--) {
      const item = base.rows[i];
      if (isPlainObject(item) && item.kind === 'request' && item.runId === row.runId) {
        index = i;
        break;
      }
    }
  }
  if (index === -1 || base.rows[index].outcome !== 'ok') return base;
  // The request layer's word on the answer is the cause, the feature's the consequence (P11 follow-up 1, review
  // C-09): an empty answer stays `tyhjä vastaus`, and a cut one the feature could not use keeps the cut's reason
  // (`vastausta ei voitu käyttää (vastausraja täyttyi)`)
  const current = base.rows[index];
  if (current.issue === 'empty') return base;
  const reason = current.issue === 'cut' ? (textOrNull(current.issueReason) || 'max_tokens') : row.reason;
  const rows = base.rows.slice();
  rows[index] = { ...current, issue: row.issue, issueReason: reason };
  return { ...base, rows };
}

// The run's row takes the outcome its end tells (the newest row of the run: a decision may stand after it)
function endRun(base, row) {
  if (!row.runId) return base;
  for (let i = base.rows.length - 1; i >= 0; i--) {
    const item = base.rows[i];
    if (!isPlainObject(item) || item.kind !== 'request' || item.runId !== row.runId) continue;
    const rows = base.rows.slice();
    rows[i] = { ...item, outcome: row.outcome, reason: row.reason };
    return { ...base, rows };
  }
  return base;
}

/**
 * The log with one more row. Returns a new log; the input is not changed.
 * A request row that continues the run of the last row is merged into it; a run's end (runEndRow) is written into the
 * run's row.
 */
function appendRow(log, row, nowIso) {
  const base = normalizeLog(log, nowIso);
  if (!isPlainObject(row) || isLocalDecision(row)) return base;
  if (row.kind === 'run_end') return endRun(base, row);
  if (row.kind === 'answer_issue') return markAnswer(base, row);

  const rows = base.rows.slice();
  const last = rows[rows.length - 1];
  const sameRun = row.kind === 'request'
    && typeof row.runId === 'string' && row.runId !== ''
    && last && last.kind === 'request' && last.runId === row.runId;

  if (sameRun) rows[rows.length - 1] = mergeRequestRows(last, row);
  else rows.push(row);

  if (rows.length <= MAX_ROWS) return { ...base, rows };

  return {
    ...base,
    rows: rows.slice(FOLD_ROWS),
    archived: foldRows(base.archived, rows.slice(0, FOLD_ROWS))
  };
}

/**
 * Totals of the whole log, the archive included. Accepted counts and
 * characters are what is left after undone acceptances, never below zero.
 */
function summarize(log) {
  const data = normalizeLog(log);
  const tally = tallyOf(data);
  const left = (value) => Math.max(0, value);

  const byChapter = [];
  let chars = 0;
  for (const [key, entry] of tally.chapters) {
    const perSource = { faust: left(entry.faust), editor: left(entry.editor), 'external-ai': left(entry['external-ai']) };
    const total = perSource.faust + perSource.editor + perSource['external-ai'];
    // A chapter whose every acceptance was undone has nothing to show
    if (total === 0 && entry.count <= 0) continue;
    chars += total;
    byChapter.push({ chapterId: key === '' ? null : key, chapterTitle: entry.title, chars: total, ...perSource });
  }

  const bySource = {
    faust: left(tally.acceptedBySource.faust),
    editor: left(tally.acceptedBySource.editor),
    'external-ai': left(tally.acceptedBySource['external-ai'])
  };

  return {
    startedAt: data.startedAt,
    requests: tally.requests,
    // The sum of the clamped sources, so that count, bySource and chars describe the same acceptances
    accepted: { count: bySource.faust + bySource.editor + bySource['external-ai'], chars },
    rejected: { count: tally.rejected },
    undone: { count: tally.undone, chars: tally.undoneChars },
    bySource,
    byChapter
  };
}

// ---------------------------------------------------------------------------
// The text the author saves
// ---------------------------------------------------------------------------

// The outcome in words, the reason in brackets in words too (the P10 follow-up: `virhe (round_cap)` showed the code).
// An answer that arrived with an issue says what became of it in place of `valmis` (the P11 follow-up):
// `vastaus katkesi (vastausraja täyttyi)`, `tyhjä vastaus`, `vastausta ei voitu käyttää (vastauksen muotoa ei tunnistettu)`
function outcomeText(row) {
  const issue = issueOf(row);
  if (issue) {
    const reason = reasonLabel(row.issueReason);
    return reason ? `${ISSUE_LABELS[issue]} (${reason})` : ISSUE_LABELS[issue];
  }
  if (row.outcome === 'ok') return 'valmis';
  if (row.outcome === 'cancelled') return 'pysäytetty';
  const word = row.outcome === 'no_suggestion' ? 'ei ehdotusta' : 'virhe';
  const reason = reasonLabel(row.reason);
  return reason ? `${word} (${reason})` : word;
}

// Who read: the row's action label (Liminal Engine)
const readerOf = (row) => row.actionLabel || 'Liminal Engine';

// The author's instruction in quotation marks in the app's list; marks inside it become the inner ones of Finnish (’…’),
// so that an instruction that quotes a sentence does not end in two marks (the lead's close of the P10 follow-up,
// review A-03). The export prints the instruction unchanged, as it always has
const quotedInstruction = (text) => `”${String(text).replace(/[”“"]/g, '’')}”`;

function requestLines(row) {
  const parts = [fiDateTime(row.at), 'Pyyntö', row.actionLabel || row.action || 'tekoälypyyntö'];
  if (row.model) parts.push(`malli ${modelLabel(row.model)}`);
  parts.push(outcomeText(row));

  const tokensIn = numberOrNull(row.tokensIn);
  const tokensOut = numberOrNull(row.tokensOut);
  if (tokensIn !== null && tokensOut !== null) parts.push(`${tokensIn} → ${tokensOut} tokenia`);

  const used = numberOrNull(row.contextUsed);
  if (used !== null) parts.push(`konteksti ${Math.round(used * 100)} %`);

  const requests = amount(row.requests);
  if (requests > 1) parts.push(`${requests} pyyntöä`);

  const lines = [parts.join(' · ')];
  if (row.instruction) lines.push(`    ohje: ”${row.instruction}”`);
  // Liminal Engine luki: luku 7 (stage P10), one line for each read; then what it could not read
  for (const read of readsOf(row.reads)) lines.push(`    ${readerOf(row)} ${READ_LEAD}${read}`);
  for (const read of readsOf(row.tried)) lines.push(`    ${readerOf(row)} ${TRIED_LEAD}${read}`);
  return lines;
}

/**
 * The newest request rows as Projektin asetukset ▸ Tekoälyn käyttö lists them (the P10 follow-up, P-4: what Liminal
 * Engine read is shown in the app, not only in the export), newest first: a head line in the words of the export
 * (time, what, model, outcome, the number of requests), the author's instruction, and what the request read
 * and could not read, each as one line (`Liminal Engine luki: haku ”x” · luku 2`).
 * @param {object} log
 * @param {{limit?: number}} [options] limit: how many rows at most (10)
 * @returns {{ total: number, rows: Array<{ id: string, head: string, parts: string[], instruction: string,
 *   quoted: string, read: string|null, tried: string|null }> }} total: the request rows the log holds (the archive not
 *   counted); parts: the head's parts (the list keeps each whole on a line: a model's name broke at its hyphen, review
 *   A-05); quoted: the instruction in quotation marks (quotedInstruction), empty without one
 */
function recentRequests(log, options) {
  const limit = isPlainObject(options) && Number.isInteger(options.limit) && options.limit > 0 ? options.limit : 10;
  const requests = normalizeLog(log).rows.filter(row => row.kind === 'request');
  const rows = requests.slice(-limit).reverse().map((row) => {
    // The export's head without the word Pyyntö (the list holds requests only), the tokens and the context's share:
    // the line stays short in the dialog
    const parts = [fiDateTime(row.at), row.actionLabel || row.action || 'tekoälypyyntö'];
    if (row.model) parts.push(`malli ${modelLabel(row.model)}`);
    parts.push(outcomeText(row));
    if (amount(row.requests) > 1) parts.push(`${amount(row.requests)} pyyntöä`);
    const read = readsOf(row.reads);
    const tried = readsOf(row.tried);
    return {
      id: textOf(row.id),
      head: parts.join(' · '),
      parts,
      instruction: textOf(row.instruction),
      quoted: row.instruction ? quotedInstruction(row.instruction) : '',
      read: read.length > 0 ? `${readerOf(row)} ${READ_LEAD}${read.join(' · ')}` : null,
      tried: tried.length > 0 ? `${readerOf(row)} ${TRIED_LEAD}${tried.join(' · ')}` : null
    };
  });
  return { total: requests.length, rows };
}

function decisionLines(row, titleOf) {
  const label = row.decision === 'accepted' && row.redo === true ? REDO_LABEL : (DECISION_LABELS[row.decision] || DECISION_LABELS.accepted);
  const count = amount(row.count);

  const parts = [
    fiDateTime(row.at),
    label,
    titleOf(row.chapterId, row.chapterTitle),
    SOURCE_LABELS[row.source] || SOURCE_LABELS.faust
  ];
  const action = row.actionLabel || row.action;
  if (action) parts.push(action);
  if (row.model) parts.push(`malli ${modelLabel(row.model)}`);
  parts.push(`${count} ${count === 1 ? 'ehdotus' : 'ehdotusta'}`);
  parts.push(`+${amount(row.charsAdded)} / ${MINUS}${amount(row.charsRemoved)} merkkiä`);
  if (row.snapshotId) parts.push(`tilannekuva ${row.snapshotId}`);

  const lines = [parts.join(' · ')];
  if (typeof row.before === 'string' && typeof row.after === 'string') {
    lines.push(`    ennen: ”${row.before}”`);
    lines.push(`    jälkeen: ”${row.after}”`);
  }
  return lines;
}

/**
 * The log as plain text. `chapterTitles` maps chapter ids to their current
 * titles; a row's stored title is the fallback. Numbers are plain digits.
 */
function exportText(log, options) {
  const { projectTitle = '', now = new Date(), chapterTitles = {} } = isPlainObject(options) ? options : {};
  const data = normalizeLog(log);
  const summary = summarize(data);
  const titles = isPlainObject(chapterTitles) ? chapterTitles : {};
  const titleOf = (chapterId, stored) => {
    if (typeof chapterId === 'string' && own(titles, chapterId) && titles[chapterId]) return titles[chapterId];
    return stored || '(poistettu luku)';
  };

  const lines = [
    'Tekoälyn käyttöloki',
    `Projekti: ${textOf(projectTitle)}`,
    `Viety: ${fiDateTime(now)}`,
    `Loki on ollut käytössä ${fiDate(data.startedAt)} alkaen. Sitä aiempi tekoälyn käyttö ei näy tässä lokissa.`,
    '',
    'Yhteenveto',
    `Pyyntöjä tekoälylle: ${summary.requests}`,
    `Hyväksyttyjä ehdotuksia: ${summary.accepted.count} (${summary.accepted.chars} merkkiä)`,
    `Hylättyjä ehdotuksia: ${summary.rejected.count}`,
    `Kumottuja hyväksyntöjä: ${summary.undone.count}`,
    '',
    'Hyväksytyt merkit luvuittain'
  ];

  if (summary.byChapter.length === 0) {
    lines.push('Ei hyväksyttyjä ehdotuksia.');
  } else {
    for (const chapter of summary.byChapter) {
      lines.push(
        `${titleOf(chapter.chapterId, chapter.chapterTitle)}: ${chapter.chars} merkkiä `
        + `(${SOURCE_LABELS.faust} ${chapter.faust}, ${SOURCE_LABELS.editor} ${chapter.editor}, ${SOURCE_LABELS['external-ai']} ${chapter['external-ai']})`
      );
    }
  }

  lines.push('', 'Tapahtumat');
  if (data.archived) {
    lines.push(`Vanhemmat tapahtumat (${data.archived.rows} kpl, ${fiDate(data.archived.until)} asti) on tiivistetty yhteenvetoon.`);
  }
  const events = data.rows.filter(row => row.kind === 'request' || row.kind === 'decision');
  if (events.length === 0 && !data.archived) lines.push('Lokissa ei ole vielä tapahtumia.');
  for (const row of events) {
    lines.push(...(row.kind === 'request' ? requestLines(row) : decisionLines(row, titleOf)));
  }

  return lines.join('\n') + '\n';
}

module.exports = {
  MAX_ROWS, MAX_TEXT, MAX_READS, SOURCES, SOURCE_LABELS, REASON_LABELS, ISSUES, ISSUE_LABELS,
  createLog, normalizeLog, appendRow, requestRow, decisionRow, runEndRow, answerIssueRow,
  summarize, exportText, reasonLabel, recentRequests, outcomeText, stopReasonLabel
};
