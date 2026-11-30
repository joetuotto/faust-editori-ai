/**
 * AI request client (renderer)
 *
 * The one door through which every new AI feature sends a request: it picks
 * the model of the task, adds the model's reasoning headroom, streams the
 * answer, says how the answer ended, decides whether an edit answer may
 * become a suggestion, keeps the token arithmetic and writes one usage row
 * per request.
 *
 * Nothing here touches the DOM when the module is loaded: `window` is read
 * only inside getAIClient(). Everything else is injected, so the client is
 * unit-tested with a fake bridge (test/services/aiClient.test.js).
 */

const tokenStats = require('./tokenStats.js');
const usageLog = require('./usageLog.js');
const { AI_OFF_SENTENCE } = require('../format.fi.js');
const { getSettingsStore } = require('../settingsStore.js');

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

// Which role a task uses: edit for quick edit, Kielenhuolto and "Miksi?";
// prose for write-at-cursor; analysis for review checks and summaries
const ROLES = ['prose', 'edit', 'analysis'];
const ROLE_LABELS = { prose: 'Proosa', edit: 'Muokkaus', analysis: 'Analyysi' };

const CLIENT_CONSTANTS = {
  EDIT_TAG: 'teksti',
  ACCEPT_STOP_REASONS: ['end_turn', 'stop_sequence'],
  ACCEPT_UNKNOWN_STOP_REASON_WITH_TAG: false,
  POST_CANCEL_COOLDOWN_MS: 0,
  SAFETY_TOKENS: 200,                    // covers the fixed overhead of a request (32–70 tokens)
  LOG_INSTRUCTION_MAX: 500,
  RETRY_ON_REASONING_EXHAUSTED: true,    // one resend with a doubled limit when reasoning used all of it
  // The stop reason of an answer the caller stopped reading because it had what it asked for (opts.enough)
  ENOUGH_STOP_REASON: 'enough'
};

// A model counts as calibrated from this many usable requests on
const CALIBRATED_SAMPLES = 3;

// The last prompts per model that looksTruncated compares with
const HISTORY_LENGTH = 2;

// Used only until the settings of the main process have arrived (they come
// with PublicConfig.defaults); the same numbers as AI_CONSTANTS in utils/aiRequest.js
const FALLBACK_DEFAULTS = {
  window: { cherry: 32000, anthropic: 200000 },
  headroom: { cherry: 2000, anthropic: 16000 },
  maxOutput: { cherry: 32000, anthropic: 64000 }
};

const NO_BRIDGE_MESSAGE = 'Tekoälypyynnöt toimivat vain FAUST-sovelluksessa.';
const FAILED_PREFIX = 'Tekoälypyyntö epäonnistui: ';

// The codes of a request that never left the machine: main refused it before sending (utils/aiRequest.js prepare: the
// check of the request, Tekoäly pois, the wire guard, the table) or found no key or model, or there was no bridge. Such
// a result says `sent: false`, and its row carries no reads of Liminal Engine (stage P10 fix round 1, A-02)
const UNSENT_CODES = Object.freeze(['invalid_request', 'ai_off', 'protected', 'duplicate_id', 'busy', 'no_key', 'no_model', 'no_bridge']);
const leftMachine = (main) => !(isPlainObject(main) && main.ok !== true && isPlainObject(main.error) && UNSENT_CODES.includes(main.error.code));
// The code of a request that left but never arrived: the gateway was not reached (no connection). Such a result says
// `delivered: false`, and what it carried of Liminal Engine's reads does not count as read (the P10 follow-up; verify
// round 1, new problem 4). Every other failure arrived, and its reads are logged: a timeout came after the request
// was sent (the SDK's waits for the headers, which the gateway sends with the first token, and for the first event,
// and the silence in the middle of a stream whose text is kept: review C-02 of the follow-up), and a request the
// gateway or the provider refused (bad_request, rate_limit, auth …) was in its hands. The log says what of the
// manuscript went out, so a request that may have been read is logged as read
const LOST_CODES = Object.freeze(['unreachable']);
const reachedModel = (main) => leftMachine(main) && !(isPlainObject(main) && main.ok !== true && isPlainObject(main.error) && LOST_CODES.includes(main.error.code));

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const textOf = (value) => (typeof value === 'string' ? value : '');
const isPositive = (value) => typeof value === 'number' && Number.isFinite(value) && value > 0;
const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const addNullable = (a, b) => (isFiniteNumber(a) || isFiniteNumber(b) ? (isFiniteNumber(a) ? a : 0) + (isFiniteNumber(b) ? b : 0) : null);
const noop = () => {};

// The characters a message's content sends: a string, or blocks (stage P10: a tool call's input, a tool's result)
function contentChars(content) {
  if (typeof content === 'string') return content.length;
  if (!Array.isArray(content)) return 0;
  return content.reduce((sum, block) => {
    if (!isPlainObject(block)) return sum;
    if (block.type === 'text') return sum + textOf(block.text).length;
    if (block.type === 'tool_result') return sum + textOf(block.content).length;
    if (block.type === 'tool_use') return sum + textOf(block.name).length + (isPlainObject(block.input) ? JSON.stringify(block.input).length : 0);
    return sum;
  }, 0);
}

// ---------------------------------------------------------------------------
// How an answer ended
// ---------------------------------------------------------------------------

/**
 * The one table of reasons a request gave no suggestion. The tag reason names no tag and no edited text: it is shown for
 * a step draft of Kirjoita rungosta too, whose answer is new text, and a stored code is never shown (menu spec B.14;
 * the lead's nit round, N-1, the twin of usageLog's label `vastaus ei ollut pyydetyssä muodossa`, S1-F07).
 */
function reasonText(code, detail) {
  switch (code) {
    case 'max_tokens':
      return 'Ei ehdotusta: vastaus katkesi kesken, koska vastausraja täyttyi.';
    case 'reasoning_exhausted':
      return 'Ei ehdotusta: mallin päättely käytti koko vastausrajan. Suurenna mallin päättelyvaraa tietopaneelin Tekoäly-välilehdellä.';
    case 'refusal':
      return 'Ei ehdotusta: malli kieltäytyi tehtävästä.' + (detail ? ` ${detail}` : '');
    case 'missing_tag':
      return 'Ei ehdotusta: vastaus katkesi tai ei ollut pyydetyssä muodossa.';
    case 'empty':
      return 'Ei ehdotusta: malli palautti tyhjän tekstin.';
    case 'cancelled':
      return 'Pyyntö pysäytettiin.';
    case 'prompt_truncated':
      return 'Ei ehdotusta: malli ei nähnyt koko kehotetta. Pienennä kontekstia tai tarkista mallin ikkunan koko tietopaneelin Tekoäly-välilehdeltä.';
    case 'stop_reason':
      return `Ei ehdotusta: vastaus päättyi odottamatta (syy: ${detail || 'tuntematon'}).`;
    case 'error':
      return `Ei ehdotusta: ${detail || 'tuntematon virhe.'}`;
    default:
      return 'Ei ehdotusta.';
  }
}

// Reasoning ate the whole limit before the first visible character
const reasoningExhausted = (result) => result.stopReason === 'max_tokens'
  && textOf(result.text).trim() === ''
  && result.sawThinking === true;

/**
 * May this answer of an edit task become a suggestion?
 *
 * Only when the request succeeded, the model stopped by itself, the cleaned
 * text is complete (the closing tag is there and something is inside) and
 * the model saw the whole prompt. Everything else is "no suggestion" with a
 * reason. The tag rule itself lives in cleanModelOutput; nobody else parses
 * <teksti> tags.
 */
function judgeEdit(result, options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const constants = opts.constants || CLIENT_CONSTANTS;
  const tag = textOf(opts.tag) || constants.EDIT_TAG;
  const res = isPlainObject(result) ? result : { ok: false };
  const text = textOf(res.text);

  const reject = (reason, detail, cleaned = null) => ({
    accepted: false,
    reason,
    reasonText: reasonText(reason, detail),
    inner: null,
    cleaned
  });

  if (res.ok === false) return reject('error', res.error && res.error.message);
  if (res.cancelled) return reject('cancelled');
  if (res.stopReason === 'refusal') return reject('refusal', res.refusal && res.refusal.explanation);
  if (reasoningExhausted(res)) return reject('reasoning_exhausted');
  if (res.stopReason === 'max_tokens') return reject('max_tokens');

  const unknownAllowed = res.stopReason === 'unknown' && constants.ACCEPT_UNKNOWN_STOP_REASON_WITH_TAG === true;
  if (!constants.ACCEPT_STOP_REASONS.includes(res.stopReason) && !unknownAllowed) {
    // 'unknown' is this app's own word for "the server gave no reason"
    return reject('stop_reason', res.stopReason === 'unknown' || !res.stopReason ? 'tuntematon' : res.stopReason);
  }

  if (text.trim() === '') return reject('empty');

  // The default is required here, not at load: the module belongs to another package of the same build
  const clean = typeof opts.clean === 'function' ? opts.clean : require('./cleanModelOutput.js').cleanModelOutput;
  const cleaned = clean(text, { tag, original: opts.original });

  if (!cleaned || !cleaned.hadCloseTag) return reject('missing_tag', undefined, cleaned || null);
  if (textOf(cleaned.text).trim() === '') return reject('empty', undefined, cleaned);
  // A closing tag alone is not enough: a stray tag or an answer that never closed leaves complete false
  if (cleaned.complete !== true) return reject('missing_tag', undefined, cleaned);
  if (res.promptTruncated) return reject('prompt_truncated', undefined, cleaned);

  return { accepted: true, reason: null, reasonText: null, inner: cleaned.text, cleaned };
}

/**
 * What the usage row says of an answer that arrived (usageLog ISSUES, the P11 follow-up): an answer that ended at its
 * limit is `cut` (what came may still be used in part), one with no text and no tool call is `empty` (cut before its
 * first word too: the reason says whether reasoning used the limit). Null for an answer without an issue, and for a
 * request that failed, was stopped or gave no suggestion: their outcome says it.
 * @returns {{issue: 'cut'|'empty', reason: string|null}|null}
 */
function answerIssue(result) {
  const res = isPlainObject(result) ? result : {};
  if (res.ok !== true || res.cancelled || res.stopReason === 'cancelled') return null;
  const blank = textOf(res.text).trim() === '' && !(Array.isArray(res.toolUses) && res.toolUses.length > 0);
  if (res.stopReason === 'max_tokens') {
    return blank ? { issue: 'empty', reason: res.sawThinking === true ? 'reasoning_exhausted' : 'max_tokens' } : { issue: 'cut', reason: 'max_tokens' };
  }
  return blank ? { issue: 'empty', reason: null } : null;
}

// Testaa yhteys of the AI settings (AIProviderSettings.js): one short request on the request layer, so that it has its
// usage row and follows Tekoäly pois like every AI feature (A13; the final review, K-03: it went through two old SDK
// wrappers of main). The text is fixed, so it can carry nothing of the manuscript
const CONNECTION_TEST = Object.freeze({
  action: 'connection-test',
  label: 'Testaa yhteys',
  question: 'Vastaa yhdellä sanalla: toimii',
  answerTokens: 64,
  stopped: 'Pyyntö pysäytettiin.'
});

/**
 * What Testaa yhteys says of its request's result: the time the model took when it answered (whatever it said), a stop
 * as it is, and a failure in the request layer's own sentence.
 * @param {object} result the result of request()
 * @param {(ms: number) => string} seconds the seconds as the panel writes them ('10,5')
 * @returns {{kind: 'ok'|'info'|'error', text: string}}
 */
function connectionTestStatus(result, seconds) {
  const res = isPlainObject(result) ? result : {};
  if (res.cancelled) return { kind: 'info', text: CONNECTION_TEST.stopped };
  if (res.ok === true) {
    const took = typeof seconds === 'function' ? seconds(isFiniteNumber(res.ms) ? res.ms : 0) : String(res.ms);
    return { kind: 'ok', text: `Yhteys toimii: malli vastasi ${took} sekunnissa.` };
  }
  const message = res.error && textOf(res.error.message) ? textOf(res.error.message) : `${FAILED_PREFIX}sovellus ei palauttanut vastausta.`;
  return { kind: 'error', text: message };
}

/** A short note for chat-like displays; the text that arrived is always kept. */
function stopNote(result) {
  if (!result) return '';
  if (result.ok === false) return 'virhe';
  if (result.cancelled || result.stopReason === 'cancelled') return 'pysäytetty';
  if (result.stopReason === 'max_tokens') return 'vastaus katkesi';
  if (result.stopReason === 'refusal') return 'malli kieltäytyi vastaamasta';
  return '';
}

// ---------------------------------------------------------------------------
// Settings as the renderer gets them
// ---------------------------------------------------------------------------

// A gateway id looks like "providerId:modelId"; anything else is a Claude name
const providerOf = (config, model) => {
  if (config && (config.provider === 'cherry' || config.provider === 'anthropic')) return config.provider;
  return textOf(model) === '' || textOf(model).includes(':') ? 'cherry' : 'anthropic';
};

function normalizeConfig(answer) {
  const { success: _success, ...rest } = answer;
  const defaults = isPlainObject(rest.defaults) ? rest.defaults : {};
  const table = (name) => ({ ...FALLBACK_DEFAULTS[name], ...(isPlainObject(defaults[name]) ? defaults[name] : {}) });

  return {
    ...rest,
    provider: rest.provider === 'cherry' ? 'cherry' : 'anthropic',
    model: textOf(rest.model),
    anthropicModel: textOf(rest.anthropicModel),
    roles: { prose: '', edit: '', analysis: '', ...(isPlainObject(rest.roles) ? rest.roles : {}) },
    modelSettings: isPlainObject(rest.modelSettings) ? rest.modelSettings : {},
    defaults: { window: table('window'), headroom: table('headroom'), maxOutput: table('maxOutput') }
  };
}

// Cut like a usage row cuts: never between the halves of a surrogate pair
function cutInstruction(value, max) {
  const text = textOf(value);
  if (text.length <= max) return text;
  let end = max;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return text.slice(0, end) + '…';
}

// ---------------------------------------------------------------------------
// The client
// ---------------------------------------------------------------------------

/**
 * deps = {
 *   bridge,             // { aiRequest(request, onChunk), aiCancel(id), aiGetProvider(), aiListCherryModels(), aiListAnthropicModels() }
 *   settings,           // settings store or null
 *   now, makeId, constants, stats, log,
 *   cleanModelOutput,   // passed to judgeEdit; default: the real module, required when first needed
 *   getScope            // () => any; a usage row is delivered only when the value is the same at start and at end
 * }
 */
function createAIClient(deps = {}) {
  const bridge = deps.bridge || null;
  const settings = deps.settings || null;
  const now = typeof deps.now === 'function' ? deps.now : Date.now;
  const constants = deps.constants || CLIENT_CONSTANTS;
  const stats = deps.stats || tokenStats;
  const log = deps.log || usageLog;
  const setTimer = typeof deps.setTimer === 'function' ? deps.setTimer : setTimeout;

  let idCounter = 0;
  const makeId = typeof deps.makeId === 'function'
    ? deps.makeId
    : () => {
      idCounter += 1;
      return `ai-${now().toString(36)}-${idCounter}`;
    };

  let config = null;            // the last settings that arrived (also while a refresh runs)
  let configFresh = false;
  let configPromise = null;
  let configEpoch = 0;
  let modelList = null;

  let usageSink = null;
  let scopeSource = typeof deps.getScope === 'function' ? deps.getScope : null;

  const running = new Map();    // handle id → cancel()
  // handle id → () => boolean: writes the usage row of a request that was stopped but did not end in time (stopAndSettle)
  const stopRows = new Map();
  const activityListeners = new Set();
  const cancelListeners = new Set();
  const promptHistory = new Map();   // model → last { promptChars, inputTokens }
  let memoryCalibration = {};   // used when there is no settings store
  let lastCancelAt = null;
  // Usage rows handed to the sink so far (stopAndSettle counts those of the stopped requests), and the scope each
  // newest row was written in (markUnusable writes into that project only)
  let rowsDelivered = 0;
  const rowScopes = new Map();
  const ROW_SCOPES_KEPT = 200;
  function rememberScope(rowId, scope) {
    rowScopes.set(rowId, scope);
    if (rowScopes.size > ROW_SCOPES_KEPT) rowScopes.delete(rowScopes.keys().next().value);
  }

  // --- settings ------------------------------------------------------------

  function loadConfig() {
    if (!bridge || typeof bridge.aiGetProvider !== 'function') return Promise.resolve(config);
    const epoch = configEpoch;
    const pending = Promise.resolve()
      .then(() => bridge.aiGetProvider())
      .then((answer) => {
        if (epoch === configEpoch && isPlainObject(answer) && answer.success !== false) {
          config = normalizeConfig(answer);
          configFresh = true;
        }
      }, noop)
      .then(() => {
        if (configPromise === pending) configPromise = null;
        return config;
      });
    configPromise = pending;
    return pending;
  }

  /** The settings of the main process; fetched once, then cached. */
  function getConfig() {
    if (config && configFresh) return Promise.resolve(config);
    return configPromise || loadConfig();
  }

  /** Fetch the settings again and forget the model list. Called after every save. */
  function refreshConfig() {
    configEpoch += 1;
    configFresh = false;
    configPromise = null;
    modelList = null;
    return loadConfig();
  }

  const configSnapshot = () => config;

  /** The model id of a role: '' means "main's default". */
  function modelFor(role, cfg = config) {
    if (!cfg) return '';
    if (cfg.provider !== 'cherry') return textOf(cfg.anthropicModel);
    const roles = isPlainObject(cfg.roles) ? cfg.roles : {};
    const ownModel = own(roles, role) ? textOf(roles[role]) : '';
    return ownModel || textOf(cfg.model);
  }

  /** Window, reasoning headroom and system handling of one model, defaults filled in. */
  function modelSettings(model, cfg = config) {
    const provider = providerOf(cfg, model);
    const defaults = cfg && isPlainObject(cfg.defaults) ? cfg.defaults : FALLBACK_DEFAULTS;
    const all = cfg && isPlainObject(cfg.modelSettings) ? cfg.modelSettings : {};
    const stored = own(all, model) && isPlainObject(all[model]) ? all[model] : {};
    const fromDefaults = (name) => {
      const table = isPlainObject(defaults[name]) ? defaults[name] : {};
      return isFiniteNumber(table[provider]) ? table[provider] : FALLBACK_DEFAULTS[name][provider];
    };

    return {
      window: isFiniteNumber(stored.window) ? stored.window : fromDefaults('window'),
      headroom: isFiniteNumber(stored.headroom) ? stored.headroom : fromDefaults('headroom'),
      systemAsUser: typeof stored.systemAsUser === 'boolean' ? stored.systemAsUser : false
    };
  }

  function storedCalibration(model) {
    const all = settings ? settings.get('aiCalibration', {}) : memoryCalibration;
    const entry = isPlainObject(all) && own(all, model) ? all[model] : null;
    return isPlainObject(entry) && isPositive(entry.charsPerToken) && isPositive(entry.samples) ? entry : null;
  }

  // The measured ratio counts only after a few requests; before that the starting value is used
  function calibrationOf(model, cfg = config) {
    const stored = storedCalibration(model);
    if (stored && stored.samples >= CALIBRATED_SAMPLES) return { charsPerToken: stored.charsPerToken, calibrated: true };
    const fallback = stats.DEFAULT_CHARS_PER_TOKEN[providerOf(cfg, model)];
    return { charsPerToken: isPositive(fallback) ? fallback : 3, calibrated: false };
  }

  /** Characters per token of a model: measured, else the provider's starting value. */
  const charsPerToken = (model) => calibrationOf(model).charsPerToken;

  /** What a prompt may hold when `answerTokens` are reserved for the visible answer. */
  function budgetFor(model, answerTokens, cfg = config) {
    const { window: windowTokens, headroom } = modelSettings(model, cfg);
    const answer = isPositive(answerTokens) ? Math.ceil(answerTokens) : 0;
    const maxTokensSent = answer + headroom;
    const promptBudgetTokens = Math.max(0, windowTokens - maxTokensSent - constants.SAFETY_TOKENS);
    const calibration = calibrationOf(model, cfg);

    return {
      model,
      window: windowTokens,
      headroom,
      maxTokensSent,
      promptBudgetTokens,
      charsPerToken: calibration.charsPerToken,
      promptBudgetChars: Math.floor(promptBudgetTokens * calibration.charsPerToken),
      calibrated: calibration.calibrated
    };
  }

  /** The models the selected provider offers, as [{ id, name }]; [] on failure. */
  async function listModels() {
    if (modelList) return modelList.map(model => ({ ...model }));
    const epoch = configEpoch;
    const cfg = await getConfig();
    if (!cfg || !bridge) return [];

    const method = cfg.provider === 'cherry' ? 'aiListCherryModels' : 'aiListAnthropicModels';
    if (typeof bridge[method] !== 'function') return [];

    let answer = null;
    try {
      answer = await bridge[method]();
    } catch {
      return [];
    }
    if (!isPlainObject(answer) || answer.success === false || !Array.isArray(answer.models)) return [];

    const models = answer.models
      .filter(model => isPlainObject(model) && typeof model.id === 'string' && model.id !== '')
      .map(model => ({ id: model.id, name: textOf(model.name) || model.id }));
    // A list that was asked for before a settings change is not kept
    if (epoch === configEpoch) modelList = models;
    return models.map(model => ({ ...model }));
  }

  // --- running requests ------------------------------------------------------

  function announceActivity() {
    for (const listener of Array.from(activityListeners)) {
      try {
        listener(running.size);
      } catch {
        // A broken indicator must not disturb a request
      }
    }
  }

  const activeCount = () => running.size;

  function onActivity(listener) {
    if (typeof listener !== 'function') return noop;
    activityListeners.add(listener);
    return () => {
      activityListeners.delete(listener);
    };
  }

  /**
   * Stop every running request of this client. Returns how many there were. The listeners of onCancelAll hear it too:
   * a caller that has not sent yet (Liminal Engine waiting for Voikko's base forms) stops before it sends.
   */
  function cancelAll() {
    const cancels = Array.from(running.values());
    for (const cancel of cancels) cancel();
    for (const listener of Array.from(cancelListeners)) {
      try {
        listener();
      } catch {
        // A broken listener must not keep the others from stopping
      }
    }
    return cancels.length;
  }

  /** listener() is called on every cancelAll (Pysäytä tekoäly, another project). Returns the unsubscribe. */
  function onCancelAll(listener) {
    if (typeof listener !== 'function') return noop;
    cancelListeners.add(listener);
    return () => {
      cancelListeners.delete(listener);
    };
  }

  function setUsageSink(fn) {
    usageSink = typeof fn === 'function' ? fn : null;
  }

  /**
   * How a run of requests ended, when that is not how its last request ended (stage P10 fix round 1, A-03: a question of
   * Liminal Engine with its tools stopped between rounds, cut by Tekoäly pois before its next request, or out of
   * rounds). usageLog.appendRow writes it into the run's row; nothing is written when no request of the run was logged.
   * @param {{ runId: string, outcome: 'ok'|'cancelled'|'error', reason?: string|null }} fields
   * @returns {boolean} whether it was handed to the log
   */
  function endRun(fields) {
    const given = isPlainObject(fields) ? fields : {};
    if (!usageSink || typeof given.runId !== 'string' || given.runId === '') return false;
    try {
      usageSink(log.runEndRow({ runId: given.runId, outcome: given.outcome, reason: given.reason }, new Date(now()).toISOString()));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * A feature could not use an answer that arrived (the P11 follow-up): its usage row says so in words
   * (`vastausta ei voitu käyttää (vastauksen muotoa ei tunnistettu)`) instead of `valmis`. Written only into the
   * project the request was logged in, and only into a row whose outcome is ok (usageLog answerIssueRow).
   * @param {object} result the result of request() or requestEdit(), or its logMeta
   * @param {string} reason a code of usageLog.REASON_LABELS: 'unreadable', 'marked_protected', 'max_tokens' …
   * @returns {boolean} whether the mark was handed to the log
   */
  function markUnusable(result, reason) {
    if (!usageSink || !isPlainObject(result)) return false;
    const meta = isPlainObject(result.logMeta) ? result.logMeta : result;
    const logId = textOf(result.logId) || textOf(meta.requestLogId);
    const runId = textOf(meta.runId);
    if (!logId || !rowScopes.has(logId)) return false;
    // Another project was opened since the row was written: the row is not in this one
    if (readScope() !== rowScopes.get(logId)) return false;
    try {
      usageSink(log.answerIssueRow({ logId, runId: runId || null, issue: 'unusable', reason }, new Date(now()).toISOString()));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Stop every running request and wait, at most `waitMs`, until each has ended and handed its usage row to the
   * sink. The app calls this once replacing the open project is certain, just before it opens the other one (review
   * A-06 of stages P1–P2: a request cut off by opening another project was in neither project's log, because its row
   * came after the switch; leaveProject.js says when the row is written into the file). A request that has not ended
   * when the wait runs out (main did not answer the stop in time) gets its row now, as stopped, from what is known of
   * it (its sends, model and action; no token counts), and its own end writes no second one: its late answer would
   * belong to no project (the final review, S2-03). Never rejects.
   * @param {number} [waitMs]
   * @returns {Promise<{stopped: number, rows: number}>} rows: the usage rows written meanwhile
   */
  function stopAndSettle(waitMs = 3000) {
    const stopped = running.size;
    if (stopped === 0) return Promise.resolve({ stopped: 0, rows: 0 });
    const before = rowsDelivered;
    return new Promise((resolve) => {
      let done = false;
      let off = noop;
      const finish = () => {
        if (done) return;
        done = true;
        off();
        resolve({ stopped, rows: rowsDelivered - before });
      };
      off = onActivity((size) => {
        if (size === 0) finish();
      });
      cancelAll();
      if (running.size === 0) finish();
      else {
        setTimer(() => {
          if (done) return;
          for (const writeStopRow of Array.from(stopRows.values())) writeStopRow();
          finish();
        }, Math.max(0, Number(waitMs) || 0));
      }
    });
  }

  function setScopeSource(fn) {
    scopeSource = typeof fn === 'function' ? fn : null;
  }

  function readScope() {
    if (!scopeSource) return undefined;
    try {
      return scopeSource();
    } catch {
      return undefined;
    }
  }

  function cooldown() {
    const wait = constants.POST_CANCEL_COOLDOWN_MS;
    if (!(wait > 0) || lastCancelAt === null) return Promise.resolve();
    const left = lastCancelAt + wait - now();
    return left > 0 ? new Promise((resolve) => setTimer(resolve, left)) : Promise.resolve();
  }

  // --- token bookkeeping -------------------------------------------------------

  function storeCalibration(model, sample) {
    const prev = storedCalibration(model);
    const next = stats.updateCalibration(prev || undefined, sample);
    if (!next || next === prev) return;
    if (prev && next.charsPerToken === prev.charsPerToken && next.samples === prev.samples) return;

    if (!settings) {
      memoryCalibration = { ...memoryCalibration, [model]: next };
      return;
    }
    try {
      const write = settings.update('aiCalibration', (all) => ({ ...(isPlainObject(all) ? all : {}), [model]: next }), {});
      if (write && typeof write.catch === 'function') write.catch(noop);
    } catch {
      // The ratio is a convenience; a failed write must not fail the request
    }
  }

  // Did the model see the whole prompt? Also teaches the ratio when it did.
  function checkPrompt(model, promptChars, usage) {
    const inputTokens = usage ? usage.inputTokens : null;
    if (!isPositive(inputTokens) || !isPositive(promptChars)) return false;

    const history = promptHistory.get(model) || [];
    const truncated = stats.looksTruncated({ promptChars, inputTokens, history }) === true;
    promptHistory.set(model, [...history, { promptChars, inputTokens }].slice(-HISTORY_LENGTH));
    if (!truncated) storeCalibration(model, { promptChars, inputTokens });
    return truncated;
  }

  // --- one request ---------------------------------------------------------------

  function launch(options, edit) {
    const opts = isPlainObject(options) ? options : {};
    const meta = isPlainObject(opts.meta) ? opts.meta : {};
    const id = makeId();
    const scopeAtStart = readScope();
    const startedAt = now();

    const system = textOf(opts.system);
    const messages = Array.isArray(opts.messages)
      ? opts.messages.map(message => (isPlainObject(message) ? { role: message.role, content: message.content } : message))
      : opts.messages;
    // Liminal Engine's tools (long-manuscript stage P10): sent only when the caller gives them
    const tools = Array.isArray(opts.tools) && opts.tools.length > 0 ? opts.tools : null;
    const promptChars = system.length + (Array.isArray(messages)
      ? messages.reduce((sum, message) => sum + (isPlainObject(message) ? contentChars(message.content) : 0), 0)
      : 0) + (tools ? JSON.stringify(tools).length : 0);
    const instruction = cutInstruction(meta.instruction, constants.LOG_INSTRUCTION_MAX);

    // enough: { at } once the caller has read what it needs of a streamed answer (opts.enough); see send()
    // known: the model and budget once they are read (perform); rowId: the row stopAndSettle wrote for it (writeStopRow)
    const state = { cancelled: false, finished: false, sendId: null, cancelSent: false, sends: 0, enough: null, known: null, rowId: null };

    // A callback of the caller must not be able to fail the request
    const tell = (name, ...args) => {
      if (typeof opts[name] !== 'function') return;
      try {
        opts[name](...args);
      } catch {
        // The display is the caller's business
      }
    };

    // Main stops the send that streams now: on the author's stop, or when the caller has read enough of the answer
    function stopSend() {
      if (state.sendId === null || state.cancelSent) return;
      state.cancelSent = true;
      if (!bridge || typeof bridge.aiCancel !== 'function') return;
      try {
        const sent = bridge.aiCancel(state.sendId);
        if (sent && typeof sent.catch === 'function') sent.catch(noop);
      } catch {
        // Main answers the request itself when it ends
      }
    }

    function cancel() {
      if (state.finished) return;
      if (!state.cancelled) {
        state.cancelled = true;
        lastCancelAt = now();
      }
      stopSend();
    }

    const judge = (result) => judgeEdit(result, {
      tag: textOf(opts.tag) || constants.EDIT_TAG,
      original: opts.original,
      clean: deps.cleanModelOutput,
      constants
    });

    // The result shape, from whatever main answered
    function shape(main, extra) {
      const answer = isPlainObject(main) ? main : {};
      const ok = answer.ok === true;
      const stopReason = ok ? (textOf(answer.stopReason) || 'unknown') : 'error';
      const usage = isPlainObject(answer.usage)
        ? {
          inputTokens: isFiniteNumber(answer.usage.inputTokens) ? answer.usage.inputTokens : null,
          outputTokens: isFiniteNumber(answer.usage.outputTokens) ? answer.usage.outputTokens : null
        }
        : null;
      const error = ok ? null : {
        code: textOf(answer.error && answer.error.code) || 'unknown',
        message: textOf(answer.error && answer.error.message) || `${FAILED_PREFIX}sovellus ei palauttanut vastausta.`,
        status: answer.error && isFiniteNumber(answer.error.status) ? answer.error.status : null
      };
      // The tool calls of the answer (stage P10); a result without any has no such field
      const toolUses = ok && Array.isArray(answer.toolUses)
        ? answer.toolUses.filter(isPlainObject).map(use => ({
          id: textOf(use.id),
          name: textOf(use.name),
          input: isPlainObject(use.input) ? use.input : null,
          ...(use.invalid === true || !isPlainObject(use.input) ? { invalid: true } : {})
        }))
        : [];

      return {
        ...(toolUses.length > 0 ? { toolUses } : {}),
        ok,
        id,
        text: typeof answer.text === 'string' ? answer.text : textOf(extra.streamed),
        stopReason,
        stopSequence: typeof answer.stopSequence === 'string' ? answer.stopSequence : null,
        usage,
        model: textOf(answer.model) || textOf(answer.requestedModel) || extra.model,
        requestedModel: textOf(answer.requestedModel) || extra.model,
        provider: answer.provider === 'cherry' || answer.provider === 'anthropic' ? answer.provider : extra.provider,
        maxTokensSent: isFiniteNumber(answer.maxTokens) ? answer.maxTokens : (isFiniteNumber(extra.maxTokens) ? extra.maxTokens : 0),
        systemAsUser: answer.systemAsUser === true,
        sawThinking: answer.sawThinking === true,
        refusal: isPlainObject(answer.refusal)
          ? { category: answer.refusal.category ?? null, explanation: answer.refusal.explanation ?? null }
          : null,
        ms: isFiniteNumber(answer.ms) ? answer.ms : Math.max(0, now() - startedAt),
        cancelled: stopReason === 'cancelled',
        truncated: stopReason === 'max_tokens',
        refused: stopReason === 'refusal',
        promptChars,
        promptTruncated: false,
        retried: false,
        error,
        logId: null,
        logMeta: null
      };
    }

    const failed = (code, message, extra) => shape({ ok: false, text: '', error: { code, message, status: null } }, extra);

    // Callers treat a stop in one place: whatever main answered, a request
    // that was cancelled resolves as cancelled
    function asCancelled(result) {
      return { ...result, ok: true, stopReason: 'cancelled', cancelled: true, truncated: false, refused: false, error: null };
    }

    // The caller had read enough of the stream (opts.enough): the answer is what it asked for, up to that point, and not
    // a stop of the author's. Its stop reason says so ('enough'), and its usage row reads as a whole answer
    function asEnough(result, text) {
      return { ...result, ok: true, text, stopReason: CLIENT_CONSTANTS.ENOUGH_STOP_REASON, enough: true, cancelled: false, truncated: false, refused: false, error: null };
    }

    // One send through the bridge
    async function send(model, provider, maxTokens) {
      const sendId = state.sends === 0 ? id : makeId();
      state.sends += 1;
      state.sendId = sendId;
      state.cancelSent = false;

      const request = { id: sendId, system, messages, model, maxTokens };
      if (typeof opts.temperature === 'number') request.temperature = opts.temperature;
      if (Array.isArray(opts.stopSequences) && opts.stopSequences.length > 0) request.stopSequences = opts.stopSequences.slice();
      if (opts.thinking === 'off') request.thinking = 'off';
      if (tools) {
        request.tools = tools;
        if (isPlainObject(opts.toolChoice)) request.toolChoice = opts.toolChoice;
      }

      let streamed = '';
      let open = true;
      const onChunk = (chunk) => {
        if (!open || state.cancelled || state.enough || !isPlainObject(chunk)) return;
        if (chunk.type === 'text' && typeof chunk.text === 'string') {
          streamed += chunk.text;
          tell('onText', chunk.text, streamed);
          // opts.enough(streamed): null while the caller wants more; else the length of the text it keeps (true: all of
          // it). The rest of the answer is not waited for: main stops the stream (ruling 4.4 of amendment A13)
          if (typeof opts.enough === 'function') {
            let at = null;
            try {
              at = opts.enough(streamed);
            } catch {
              at = null;
            }
            if (at === true || (Number.isInteger(at) && at >= 0)) {
              state.enough = { at: at === true ? streamed.length : Math.min(at, streamed.length) };
              stopSend();
            }
          }
        } else if (chunk.type === 'phase' && typeof chunk.phase === 'string') {
          tell('onPhase', chunk.phase);
        }
      };

      let result;
      try {
        const main = await bridge.aiRequest(request, onChunk);
        result = isPlainObject(main)
          ? shape(main, { streamed, model, provider, maxTokens })
          : failed('unknown', `${FAILED_PREFIX}sovellus ei palauttanut vastausta.`, { streamed, model, provider, maxTokens });
        // Did it leave the machine, and did it reach the model? Read from main's own answer, before a stop turns it
        // into a cancelled one
        result.sent = leftMachine(main);
        result.delivered = reachedModel(main);
      } catch (error) {
        const detail = textOf(error && error.message) || 'tuntematon virhe';
        result = { ...failed('unknown', FAILED_PREFIX + detail, { model, provider, maxTokens }), text: streamed, sent: true, delivered: true };
      }
      open = false;
      state.sendId = null;

      if (state.cancelled) result = asCancelled(result);
      else if (state.enough) result = asEnough(result, streamed.slice(0, state.enough.at));
      result.promptTruncated = checkPrompt(result.requestedModel || model, promptChars, result.usage);
      return result;
    }

    function logMetaFor(result, logId) {
      const logMeta = {
        source: 'faust',
        action: textOf(meta.action),
        actionLabel: textOf(meta.actionLabel),
        instruction,
        provider: result.provider || null,
        model: result.model || null,
        requestLogId: logId
      };
      if (typeof meta.runId === 'string' && meta.runId !== '') logMeta.runId = meta.runId;
      return logMeta;
    }

    // Did any send of this request leave the machine (a stop before the first one: none did), and reach the model?
    const anySent = (sendResults) => sendResults.some(sent => sent.sent !== false);
    const anyDelivered = (sendResults) => sendResults.some(sent => sent.sent !== false && sent.delivered !== false);

    // The usage row of this request: one row, also when it was sent twice
    function deliverRow(result, verdict, sendResults, windowTokens) {
      // stopAndSettle wrote it already, as stopped (writeStopRow)
      if (state.rowId) return readScope() === scopeAtStart ? state.rowId : null;
      if (opts.log === false || !usageSink || sendResults.length === 0) return null;
      // A request that began under another project must not write into this one
      if (readScope() !== scopeAtStart) return null;

      let outcome = 'ok';
      let reason = null;
      if (result.cancelled) {
        outcome = 'cancelled';
      } else if (!result.ok) {
        outcome = 'error';
        reason = result.error ? result.error.code : null;
      } else if (verdict && !verdict.accepted) {
        outcome = 'no_suggestion';
        reason = verdict.reason;
      }

      const tokens = (name) => sendResults.reduce((sum, sent) => addNullable(sum, sent.usage ? sent.usage[name] : null), null);
      const lastIn = result.usage ? result.usage.inputTokens : null;
      // An answer that arrived cut at its limit or empty says so on its row (the P11 follow-up), whatever the feature
      // then makes of it; a feature that cannot use an answer marks it itself (markUnusable)
      const flaw = outcome === 'ok' ? answerIssue(result) : null;

      const row = log.requestRow({
        action: textOf(meta.action),
        actionLabel: textOf(meta.actionLabel),
        instruction,
        provider: result.provider || '',
        model: result.model,
        // The role the caller asked with: the log shows which of the author's model choices served the request
        role: ROLES.includes(opts.role) ? opts.role : null,
        outcome,
        reason,
        issue: flaw ? flaw.issue : null,
        issueReason: flaw ? flaw.reason : null,
        stopReason: result.stopReason,
        requests: sendResults.length,
        runId: meta.runId,
        // A request its run does not depend on: its failure is not the run's outcome in the log (usageLog.js)
        aside: meta.aside === true,
        chapterId: meta.chapterId,
        tokensIn: tokens('inputTokens'),
        tokensOut: tokens('outputTokens'),
        contextUsed: isPositive(lastIn) && isPositive(windowTokens) ? lastIn / windowTokens : null,
        promptChars: promptChars * sendResults.length,
        sawThinking: sendResults.some(sent => sent.sawThinking),
        // What Liminal Engine read for this request with its tools (stage P10): `Liminal Engine luki: luku 7`, and what
        // it could not read (`Liminal Engine yritti lukea: luku 3 (Ei tekoälylle)`); only when the request arrived, so
        // that what never did is not logged (fix round 1, A-02; the P10 follow-up: not after unreachable either, but
        // after a timeout or a refusal of the gateway, which had the request: review C-02 of the follow-up)
        reads: Array.isArray(meta.reads) && anyDelivered(sendResults) ? meta.reads : undefined,
        tried: Array.isArray(meta.tried) && anyDelivered(sendResults) ? meta.tried : undefined
      }, new Date(now()).toISOString());

      try {
        usageSink(row);
      } catch {
        return null;
      }
      rowsDelivered += 1;
      rememberScope(row.id, scopeAtStart);
      return row.id;
    }

    // The row of a request that was stopped and has not ended when stopAndSettle's wait runs out: written now, as stopped,
    // from what is known (the sends made, the model, the action; no token counts), so that it is in its own project's
    // log before the other project opens (the final review, S2-03). Its own end then writes no second row
    function writeStopRow() {
      if (state.finished || state.rowId || state.sends === 0 || !state.known) return false;
      const stopped = asCancelled(shape({ ok: true, text: '' }, state.known));
      const sends = Array.from({ length: state.sends }, () => ({ usage: null, sawThinking: false, sent: true, delivered: true }));
      const rowId = deliverRow(stopped, null, sends, state.known.windowTokens);
      if (rowId) state.rowId = rowId;
      return !!rowId;
    }

    function finish(result, sendResults, windowTokens) {
      const verdict = edit ? judge(result) : null;
      const logId = deliverRow(result, verdict, sendResults, windowTokens);
      // sent: whether the request left the machine; delivered: whether it arrived, at the gateway and on to the model
      // (stage P10: Liminal Engine's reads count only when it did; LOST_CODES)
      const complete = { ...result, sent: anySent(sendResults), delivered: anyDelivered(sendResults), logId, logMeta: logMetaFor(result, logId) };
      return verdict ? { ...complete, ...verdict } : complete;
    }

    // A request that ends before it was sent still resolves as cancelled after cancel()
    const unsentFailure = (code, message, extra) => {
      const result = failed(code, message, extra);
      return state.cancelled ? asCancelled(result) : result;
    };

    async function perform() {
      const unsent = { model: textOf(opts.model), provider: null, maxTokens: 0 };

      if (settings) {
        try {
          await settings.load();
        } catch {
          // An unreadable settings file is handled by the store itself
        }
        if (settings.get('aiOff', false) === true) return finish(unsentFailure('ai_off', AI_OFF_SENTENCE, unsent), [], 0);
      }

      if (!bridge || typeof bridge.aiRequest !== 'function') return finish(unsentFailure('no_bridge', NO_BRIDGE_MESSAGE, unsent), [], 0);

      const cfg = await getConfig();
      const model = textOf(opts.model) || modelFor(opts.role, cfg);
      const provider = cfg ? cfg.provider : null;
      const { window: windowTokens, headroom } = modelSettings(model, cfg);
      // The answer budget plus the model's reasoning headroom; a missing budget
      // is left missing, so that main refuses the request with its own text
      const maxTokens = typeof opts.maxTokens === 'number' ? opts.maxTokens + headroom : undefined;
      const known = { model, provider, maxTokens: 0 };
      // What a stop row needs, should stopAndSettle's wait run out (writeStopRow)
      state.known = { model, provider, maxTokens: typeof maxTokens === 'number' ? maxTokens : 0, windowTokens };

      if (!state.cancelled) await cooldown();
      if (state.cancelled) return finish(asCancelled(shape({ ok: true, text: '' }, known)), [], windowTokens);

      tell('onPhase', 'connecting');
      // The callback may itself have pressed stop: then nothing leaves the machine
      if (state.cancelled) return finish(asCancelled(shape({ ok: true, text: '' }, known)), [], windowTokens);
      const first = await send(model, provider, maxTokens);
      const sendResults = [first];
      let result = first;

      // Reasoning used the whole limit: once more with room for the answer
      const mayRetry = constants.RETRY_ON_REASONING_EXHAUSTED === true && (edit || opts.retryOnEmpty === true);
      if (mayRetry && first.ok && !first.cancelled && reasoningExhausted(first) && !state.cancelled) {
        const cap = cfg && isPlainObject(cfg.defaults) && isPlainObject(cfg.defaults.maxOutput) ? cfg.defaults.maxOutput[first.provider] : undefined;
        const doubled = 2 * first.maxTokensSent;
        const bigger = isPositive(cap) ? Math.min(cap, doubled) : doubled;
        // At the provider's cap already: the same request again would end the same way
        if (bigger > first.maxTokensSent) {
          tell('onPhase', 'retrying');
          if (state.cancelled) {
            result = asCancelled(first);
          } else {
            const second = await send(model, provider, bigger);
            sendResults.push(second);
            result = { ...second, retried: true, ms: first.ms + second.ms };
          }
        }
      }

      return finish(result, sendResults, windowTokens);
    }

    running.set(id, cancel);
    stopRows.set(id, writeStopRow);
    announceActivity();

    const result = perform()
      .catch((error) => {
        // Nothing may reject: a bug here becomes an error result like any other
        const detail = textOf(error && error.message) || 'tuntematon virhe';
        const base = unsentFailure('unknown', FAILED_PREFIX + detail, { model: textOf(opts.model), provider: null, maxTokens: 0 });
        const complete = { ...base, logMeta: logMetaFor(base, null) };
        return edit ? { ...complete, ...judgeEdit(complete, { tag: textOf(opts.tag) || constants.EDIT_TAG, constants }) } : complete;
      })
      .then((value) => {
        state.finished = true;
        running.delete(id);
        stopRows.delete(id);
        announceActivity();
        return value;
      });

    return { id, result, cancel };
  }

  /** Send a request. The id is there at once; `result` never rejects. */
  const request = (opts) => launch(opts, false);

  /** The same, for an edit task: the result also says whether it may become a suggestion. */
  const requestEdit = (opts) => launch(opts, true);

  return {
    request,
    requestEdit,
    getConfig,
    refreshConfig,
    configSnapshot,
    modelFor,
    modelSettings,
    charsPerToken,
    budgetFor,
    listModels,
    cancelAll,
    onCancelAll,
    activeCount,
    onActivity,
    setUsageSink,
    endRun,
    markUnusable,
    stopAndSettle,
    setScopeSource
  };
}

let singleton = null;

/** The one client of the app, over window.electronAPI and the settings store. */
function getAIClient() {
  if (!singleton) {
    const bridge = typeof window !== 'undefined' && window.electronAPI ? window.electronAPI : null;
    singleton = createAIClient({ bridge, settings: getSettingsStore() });
  }
  return singleton;
}

module.exports = {
  CLIENT_CONSTANTS, ROLES, ROLE_LABELS, CONNECTION_TEST,
  judgeEdit, reasonText, stopNote, answerIssue, connectionTestStatus,
  createAIClient, getAIClient
};
