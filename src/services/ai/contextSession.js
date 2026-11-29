/**
 * Context session: the glue every caller of the context builder would repeat
 *
 * It asks the AI client which model a role uses and how much room that model
 * has for the prompt, and it remembers which parts the author switched off
 * for each kind of task. No DOM; the client and the settings store are
 * injected (test/services/contextSession.test.js).
 *
 * A built context belongs to one model: for another model, build again.
 */

const contextBuilder = require('./contextBuilder.js');

const EXCLUDE_KEY = 'context.exclude';
const DEFAULT_ANSWER_TOKENS = 1024;

// Only whole parts are remembered. Item keys ('codex:…', 'summary:…') belong
// to one request.
const isPartId = (id) => typeof id === 'string' && contextBuilder.DROP_ORDER.includes(id);

const taskIdOf = (task) => (typeof task === 'string' ? task : task && typeof task.id === 'string' ? task.id : '');

// The model's budget counted by a measurement of characters per token that the caller holds, instead of
// the one the client has now. The client's measurement moves with every answer; a run that cut a long
// text into parts by one measurement builds each part by it, so a part cut to fit still fits at its turn.
function withMeasure(budget, measure) {
  const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  if (!isRecord(budget) || !isRecord(measure)) return budget;
  if (typeof measure.charsPerToken !== 'number' || !(measure.charsPerToken > 0)) return budget;
  const held = { ...budget, charsPerToken: measure.charsPerToken, calibrated: measure.calibrated === true };
  if (typeof budget.promptBudgetTokens === 'number' && Number.isFinite(budget.promptBudgetTokens)) {
    held.promptBudgetChars = Math.floor(budget.promptBudgetTokens * measure.charsPerToken);
  } else {
    delete held.promptBudgetChars;
  }
  return held;
}

/**
 * @param {object} deps
 * @param {object} deps.aiClient needs modelFor(role) and budgetFor(model, answerTokens)
 * @param {object} deps.settings needs get(key, fallback) and set(key, value)
 * @param {{table: () => (Map|null)}} [deps.lemmas] where Voikko's base forms are read from at each build (the
 *   app's lemma cache, src/services/language/lemmaCache.js): every request then finds the mentions of
 *   Tarinakansio entries and of Jatkuvuuskirja's subjects in their inflected forms. Without it, or while it
 *   has no table (no Voikko, the setting off), the prefix rule alone decides
 */
function createContextSession({ aiClient, settings, lemmas: lemmaSource }) {
  function stored() {
    const value = settings.get(EXCLUDE_KEY, {});
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
  }

  /** The part ids the author switched off for this kind of task. */
  function getExclude(taskId) {
    const list = stored()[taskId];
    return Array.isArray(list) ? list.filter(isPartId) : [];
  }

  /** Remember the switched-off parts of one kind of task; other tasks keep theirs. */
  function setExclude(taskId, ids) {
    const partIds = Array.from(new Set((Array.isArray(ids) ? ids : []).filter(isPartId)));
    settings.set(EXCLUDE_KEY, { ...stored(), [taskId]: partIds });
  }

  /**
   * buildContext with the model's budget and the remembered exclusions.
   * An explicit model wins over the role's model. The answer size comes from
   * the call, else from the task, else it is 1024 tokens. `measure`
   * ({ charsPerToken, calibrated }, from the `budget` of an earlier build of
   * the same run) counts the room by that measurement instead of the client's
   * present one (withMeasure). `lemmas` (a lemma table, or null for none)
   * takes the place of the session's own source for this build.
   * @returns Built plus { model, role, budget }
   */
  function build(args = {}) {
    const { task, project, chapterId, text, cursor, selection, exclude, include, role, answerTokens, measure } = args;
    const model = args.model || aiClient.modelFor(role);
    const answer = answerTokens || (task && task.answerTokens) || DEFAULT_ANSWER_TOKENS;
    const budget = withMeasure(aiClient.budgetFor(model, answer), measure);
    let lemmas = null;
    if (args.lemmas !== undefined) lemmas = args.lemmas;
    else if (lemmaSource && typeof lemmaSource.table === 'function') lemmas = lemmaSource.table();

    const built = contextBuilder.buildContext({
      task,
      project,
      chapterId,
      text,
      cursor,
      selection,
      budget,
      exclude: exclude === undefined ? getExclude(taskIdOf(task)) : exclude,
      include,
      lemmas
    });
    return { ...built, model, role, budget };
  }

  return { build, getExclude, setExclude };
}

let sharedSession = null;

/**
 * The app's one session over the real AI client and settings store. They are
 * required here, not at module load, so that this file's tests do not need them.
 */
function getContextSession() {
  if (!sharedSession) {
    const { getAIClient } = require('./aiClient.js');
    const { getSettingsStore } = require('../settingsStore.js');
    const { getLemmaCache } = require('../language/lemmaCache.js');
    sharedSession = createContextSession({ aiClient: getAIClient(), settings: getSettingsStore(), lemmas: getLemmaCache() });
  }
  return sharedSession;
}

module.exports = { createContextSession, getContextSession };
