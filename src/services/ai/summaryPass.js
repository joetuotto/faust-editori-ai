/**
 * Tee tiivistelmä: a chapter's summary from request to proposal
 *
 * The chapter's text goes out through the one request layer with the role
 * analysis and the context builder's `summary` profile (the language rule, the
 * book's core, the names, the text). The answer is plain prose of at most 500
 * characters: what happens, to whom, where, and what changes; no judgement.
 * A chapter that does not fit the model's window is summarised in parts, and
 * one more request merges the part summaries. The parts are cut once, by the
 * characters per token measured when the run starts, and every request of the
 * run is built by that same measurement: a part that was planned is sent.
 *
 * The result is a text and nothing else: the caller stores it as a proposal
 * (withProposal in chapterSummary.js), and it becomes the chapter's summary
 * only when the author takes it into use. An answer that cannot be used is a
 * failed run with its reason, never an empty or half summary.
 *
 * The context builder and the request layer arrive as arguments
 * (test/services/summaryPass.test.js); runChapterSummary binds the app's own.
 */

const { plainView } = require('../../editor/plainView.js');
const { batchParagraphs } = require('./batchParagraphs.js');

const SUMMARY = Object.freeze({
  MAX_CHARS: 500,
  // A part of a long chapter gets a shorter summary: the merge reads them all
  PART_MAX_CHARS: 400,
  // The visible answer. 500 characters of Finnish are under 200 tokens; the rest is for a model that runs over
  ANSWER_TOKENS: 500,
  // The request asks the model not to reason (THINKING): a text of at most 500 characters needs none,
  // and with reasoning on one summary cost thousands of answer tokens and a minute and a half (review
  // A-03). The gateway takes that as a hint only, so this much is still reserved for a model that
  // reasons anyway, never more than this share of the prompt's room. The request layer adds the
  // model's own Päättelyvara on top, and asks once more with a doubled limit when reasoning used it all.
  THINKING: 'off',
  REASONING_TOKENS: 1000,
  REASONING_SHARE: 0.5,
  // A chapter that goes in parts: each part takes at most this share of the room, so that the parts
  // still fit when the text takes more tokens than the measurement so far says (review A-01)
  PART_MARGIN: 0.9,
  BATCH_MIN_CHARS: 1200,
  // A chapter that fits goes out whole
  BATCH_MAX_CHARS: 60000,
  MIN_TEXT_CHARS: 50,
  ACTION: 'summary',
  ACTION_LABEL: 'Tee tiivistelmä'
});

// The one wording for a protected chapter (contextBuilder MESSAGES.noAI); the caller passes the builder's own
const NO_AI_MESSAGE = 'Tämä luku on merkitty ”Ei tekoälylle”. Mitään ei lähetetä.';

// Reasons, written to stand after 'Tiivistelmän tekeminen epäonnistui: ' (menu spec B.12)
const REASONS = Object.freeze({
  tooShort: 'luvussa on liian vähän tekstiä',
  noChapter: 'lukua ei löytynyt',
  overBudget: 'teksti ei mahdu mallin ikkunaan. Suurenna mallin ikkunaa tietopaneelin Tekoäly-välilehdellä',
  refusal: 'malli kieltäytyi tehtävästä',
  promptTruncated: 'malli ei nähnyt koko tekstiä. Tarkista mallin ikkunan koko tietopaneelin Tekoäly-välilehdeltä',
  reasoningExhausted: 'mallin päättely käytti koko vastausrajan. Suurenna mallin päättelyvaraa tietopaneelin Tekoäly-välilehdellä',
  empty: 'malli palautti tyhjän vastauksen',
  cut: 'vastaus katkesi kesken',
  unreadable: 'tekoälyn vastausta ei voitu lukea tiivistelmäksi',
  noAnswer: 'tekoäly ei palauttanut vastausta',
  unexpected: 'tiivistelmäpyyntö epäonnistui odottamatta'
});

const asText = (value) => (value == null ? '' : String(value));
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
// A feature that could not use an answer tells the request layer, so that its usage row says so (the P11 follow-up 1:
// aiClient.markUnusable). The log is a record: a mark that fails must not end the run
const tellUnusable = (mark, answer, reason) => {
  if (typeof mark !== 'function' || !answer) return;
  try {
    mark(answer, reason);
  } catch (error) {
    // The run goes on without the mark
  }
};

// ---------------------------------------------------------------------------
// The request
// ---------------------------------------------------------------------------

// Each item is one line of the system text
const formatRules = (maxChars) => [
  `- Kirjoita yksi kappale tavallista proosaa, enintään ${maxChars} merkkiä.`,
  '- Älä arvioi tekstiä, älä kehu, älä anna neuvoja äläkä puhuttele kirjoittajaa.',
  '- Vastaa pelkällä tiivistelmällä: ei otsikkoa, ei luetteloa, ei johdantoa, ei lainausmerkkejä tiivistelmän ympärille.'
];

function summaryRules(maxChars) {
  return [
    '- Tiivistä vain <luku>-osan teksti. Älä lisää mitään, mitä tekstissä ei sanota.',
    '- Kerro, mitä tapahtuu, keille ja missä, ja mikä tekstin aikana muuttuu.',
    ...formatRules(maxChars)
  ];
}

function mergeRules(maxChars) {
  return [
    '- <osat> sisältää saman luvun peräkkäisten osien tiivistelmät järjestyksessä. Yhdistä ne yhdeksi luvun tiivistelmäksi.',
    '- Säilytä tapahtumien järjestys. Älä lisää mitään, mitä osien tiivistelmissä ei sanota.',
    '- Kerro, mitä tapahtuu, keille ja missä, ja mikä luvun aikana muuttuu.',
    ...formatRules(maxChars)
  ];
}

/**
 * The task object of the context builder for the chapter's text, or for one
 * part of it (`part` of `parts`, counted from 1). The role and what else goes
 * along come from the builder's `summary` profile.
 */
function summaryTask({ part = 1, parts = 1 } = {}) {
  const whole = !(parts > 1);
  return {
    id: 'summary',
    rules: summaryRules(whole ? SUMMARY.MAX_CHARS : SUMMARY.PART_MAX_CHARS),
    payloadTag: 'luku',
    payloadLabel: whole ? 'luku' : 'luvun osa',
    instruction: whole
      ? 'Kirjoita tämän luvun tiivistelmä.'
      : `Teksti on luvun osa ${part}/${parts}. Kirjoita tämän osan tiivistelmä.`,
    instructionLabel: 'tehtävä',
    answerTokens: SUMMARY.ANSWER_TOKENS
  };
}

/** The task that merges the part summaries of a long chapter into one. */
function mergeTask() {
  return {
    id: 'summary',
    rules: mergeRules(SUMMARY.MAX_CHARS),
    payloadTag: 'osat',
    payloadLabel: 'osien tiivistelmät',
    instruction: 'Yhdistä osien tiivistelmät yhdeksi luvun tiivistelmäksi.',
    instructionLabel: 'tehtävä',
    answerTokens: SUMMARY.ANSWER_TOKENS
  };
}

/** The part summaries as the merge request reads them. */
function mergePayload(parts) {
  return parts.map((text, index) => `Osa ${index + 1}: ${text}`).join('\n\n');
}

// ---------------------------------------------------------------------------
// What is sent
// ---------------------------------------------------------------------------

// The tokens added to the answer for a model that reasons although it was asked not to
function reasoningReserve(probe) {
  if (!probe || !Number.isFinite(probe.budgetTokens)) return SUMMARY.REASONING_TOKENS;
  return Math.min(SUMMARY.REASONING_TOKENS, Math.floor(Math.max(0, probe.budgetTokens) * SUMMARY.REASONING_SHARE));
}

/**
 * Everything that is decided before the first request: the lines of the text
 * (without the author's [TODO: …] notes), the room the model has for them and
 * the batches. A text that fits goes whole; one that does not is cut into
 * parts of at most PART_MARGIN of the room. `measure` is the characters per
 * token the room was counted with ({ charsPerToken, calibrated }, null when
 * the builder reports no budget): the run hands it back to the builder with
 * every request, so the room is the same for the last part as for the first.
 * @param {{ text: string, build: (task: object, measure?: object) => object, noAIMessage?: string }} input
 * @returns {{ batches: Array<{index: number, text: string}>, reserve: number, maxChars: number,
 *   measure: null|{ charsPerToken: number, calibrated: boolean }, blocked: null|{ reason: string, message: string } }}
 */
function planSummary({ text, build, noAIMessage } = {}) {
  const plan = { batches: [], reserve: 0, maxChars: 0, measure: null, blocked: null };
  const lines = plainView(asText(text)).text.split(/\r\n|\r|\n/).map(line => line.trim()).filter(Boolean);
  if (lines.join(' ').length < SUMMARY.MIN_TEXT_CHARS) {
    plan.blocked = { reason: 'empty', message: REASONS.tooShort };
    return plan;
  }

  // Built once without the text: what is left of the window is the room for it
  const probe = build({ ...summaryTask(), payload: '' }) || {};
  if (probe.blocked === 'noAI') {
    plan.blocked = { reason: 'noAI', message: noAIMessage || NO_AI_MESSAGE };
    return plan;
  }
  if (probe.blocked === 'no-chapter') {
    plan.blocked = { reason: 'no-chapter', message: REASONS.noChapter };
    return plan;
  }

  plan.reserve = reasoningReserve(probe);
  plan.measure = measureOf(probe);
  const hasBudget = Number.isFinite(probe.budgetTokens) && probe.budgetTokens > 0
    && Number.isFinite(probe.charsPerToken) && probe.charsPerToken > 0;
  const used = Number.isFinite(probe.totalChars) ? probe.totalChars : 0;
  const available = hasBudget ? Math.floor((probe.budgetTokens - plan.reserve) * probe.charsPerToken) - used - 40 : Infinity;
  const limit = (chars) => clamp(chars, SUMMARY.BATCH_MIN_CHARS, SUMMARY.BATCH_MAX_CHARS);
  // lineOverhead 2: the blank line that joins two lines in the request
  const cut = (max) => batchParagraphs(lines, { max, maxLines: lines.length, lineOverhead: 2 })
    .map((batch, index) => ({ index, text: batch.lines.map(line => line.text).join('\n\n') }));

  plan.maxChars = limit(available);
  plan.batches = cut(plan.maxChars);
  if (plan.batches.length > 1 && Number.isFinite(available)) {
    // Parts: cut again with the margin (the whole text did not fit, so nothing is lost by it)
    plan.maxChars = limit(Math.floor(available * SUMMARY.PART_MARGIN));
    plan.batches = cut(plan.maxChars);
  }
  return plan;
}

// The measurement a built request was counted with, as the context session reports it (Built.budget)
function measureOf(built) {
  const budget = built && built.budget;
  if (!budget || !Number.isFinite(budget.charsPerToken) || !(budget.charsPerToken > 0)) return null;
  return { charsPerToken: budget.charsPerToken, calibrated: budget.calibrated === true };
}

// ---------------------------------------------------------------------------
// The answer
// ---------------------------------------------------------------------------

const THINK_BLOCK = /^\s*<(think|thinking|reasoning)>[\s\S]*?<\/\1>\s*/i;
const THINK_OPEN = /^\s*<(?:think|thinking|reasoning)>/i;
const FENCE_LINE = /^\s*(?:```|~~~)[\w-]*\s*$/;
const LINE_MARK = /^\s*(?:#{1,6}\s+|[-*•+]\s+)/;
// A number and a full stop open a list item only in a list (numberedList); alone they are a date or
// an ordinal of the text: '12. joulukuuta Aino löytää kirjeen.' A number whose full stop is followed by a word in
// lower case is a date or an ordinal also in a list of them: '1. joulukuuta Aino saapuu.' and '2. joulukuuta hän
// lähtee.' are two paragraphs, not a list (verify report of stages P1–P2, 4.1). A list item opens with a capital
// or with ')'.
const NUMBER_MARK = /^\s*(\d{1,2})(?:\.(?!\s+\p{Ll})|\))\s+/u;
const LABEL_WORDS = '(?:luvun\\s+osan\\s+tiivistelmä|luvun\\s+tiivistelmä|tiivistelmä|yhteenveto|summary)';
const LABEL_LINE = new RegExp(`^[*_]{0,2}\\s*${LABEL_WORDS}\\s*[*_]{0,2}\\s*[:：]?\\s*[*_]{0,2}$`, 'iu');
const LABEL_LEAD = new RegExp(`^[*_]{0,2}\\s*${LABEL_WORDS}\\s*[*_]{0,2}\\s*[:：]\\s*[*_]{0,2}\\s*`, 'iu');
const QUOTE_MARKS = '"”“«»';
const WRAPPED = new RegExp(`^[${QUOTE_MARKS}]([^${QUOTE_MARKS}]*)[${QUOTE_MARKS}]$`, 'u');
// A sentence ends where the next word, if there is one, does not begin with a small letter: the full
// stop of '12. joulukuuta', of 'mm. leipää' or of a line of speech ('”Minne?” hän kysyi') is not an end.
// Nor is the full stop of a date of day and month ('12.5. Helsingissä', the fixer's note of stages P1–P2): it is
// far more often inside a sentence than at its end, and a summary cut at an earlier end loses less than one cut
// inside a sentence (dateStop)
const SENTENCE_END = /[.!?…]["”»)]?(?=\s|$)(?!\s+\p{Ll})/gu;
// Two numbers before a full stop ('12.5.', '18.45.'), and the word that says the numbers are a time of day
const NUMBERS_BEFORE = /(?:^|[^\d.])(\d{1,2})\.(\d{1,2})$/u;
const CLOCK_WORD = /(?:^|[^\p{L}])(?:klo|kello)\s*$/iu;

// True when the full stop at `index` closes a date of day and month: the second number is a month (1–12) and the
// numbers are not a time of day after klo or kello. 'Juna lähti klo 18.45.' and 'Kokous alkoi kello 9.30.' end their
// sentence (review C-06 of the P11 follow-up 1: every stop after two numbers was read as a date's)
function dateStop(text, index) {
  if (text[index] !== '.') return false;
  const head = text.slice(Math.max(0, index - 40), index);
  const numbers = NUMBERS_BEFORE.exec(head);
  if (!numbers) return false;
  const month = Number(numbers[2]);
  if (month < 1 || month > 12) return false;
  const before = head.slice(0, numbers.index + numbers[0].length - (numbers[1].length + 1 + numbers[2].length));
  return !CLOCK_WORD.test(before);
}
const ENDS_WHOLE = /[.!?…]["”»)]?$/u;

// The request layer removes reasoning in the main process; this is the second line
function stripReasoning(text) {
  let rest = text;
  while (THINK_BLOCK.test(rest)) rest = rest.replace(THINK_BLOCK, '');
  // A block that never closes: the answer was cut inside the reasoning
  return THINK_OPEN.test(rest) ? '' : rest;
}

// True when the lines that begin with a number and a full stop are a list: at least two, counted from one
function numberedList(lines) {
  const numbers = lines.map(line => NUMBER_MARK.exec(line)).filter(Boolean).map(match => Number(match[1]));
  return numbers.length > 1 && numbers.every((number, index) => number === index + 1);
}

// The text up to its last sentence end at or before `max`; null when no sentence ends there
function lastSentenceEnd(text, max) {
  SENTENCE_END.lastIndex = 0;
  let found = null;
  let match;
  while ((match = SENTENCE_END.exec(text)) !== null) {
    const end = match.index + match[0].length;
    if (end > max) break;
    if (!dateStop(text, match.index)) found = end;
  }
  return found;
}

// The keys under which a model puts the summary in a JSON answer; any other text is taken in its order
const JSON_KEYS = /^(?:tiivistelm[aä]|yhteenveto|summary|teksti|text)$/iu;

/**
 * The text of an answer that is JSON (an object or a list): the string under a summary key, else the strings that are
 * sentences, in their order. Null when the answer does not look like JSON; '' when it does and holds no such text. A
 * JSON answer cut at its limit is read too: its last string may be unfinished (cleanSummary drops a cut sentence).
 * @param {string} text the answer without reasoning and code fences
 * @returns {string|null}
 */
function jsonSummary(text) {
  const body = asText(text).trim();
  if (!/^(?:\{\s*"|\[\s*[{"])/.test(body)) return null;
  const pairs = [];
  let value;
  let parsed = false;
  try {
    value = JSON.parse(body);
    parsed = value !== null && typeof value === 'object';
  } catch (error) {
    parsed = false;
  }
  if (parsed) {
    const walk = (item, key) => {
      if (typeof item === 'string') pairs.push([key, item]);
      else if (Array.isArray(item)) item.forEach(entry => walk(entry, key));
      else if (item && typeof item === 'object') for (const [name, entry] of Object.entries(item)) walk(entry, name);
    };
    walk(value, null);
  } else {
    // Cut or otherwise broken: the "key": "value" pairs as far as they go
    const PAIR = /"((?:[^"\\]|\\.)*)"\s*:\s*"((?:[^"\\]|\\.)*)"?/g;
    let match;
    while ((match = PAIR.exec(body)) !== null) {
      let item = match[2];
      try {
        item = JSON.parse(`"${item}"`);
      } catch (error) {
        // An escape cut in half: the text as it is
      }
      pairs.push([match[1], item]);
    }
  }
  const keyed = pairs.find(([key, item]) => key && JSON_KEYS.test(key) && item.trim() !== '');
  if (keyed) return keyed[1].trim();
  // Without a summary key only sentences: '{"henkilöt": ["Aino", "Pekka"]}' is no summary
  return pairs.map(([, item]) => item.trim()).filter(item => /\s/.test(item) && /[.!?…]["”»)]?$/u.test(item)).join(' ');
}

/** True when the answer is JSON that holds no text a summary could be made of (judgeAnswer: 'unreadable'). */
function unreadableJson(answerText) {
  const raw = stripReasoning(asText(answerText).replace(/\r\n?/g, '\n'));
  return jsonSummary(raw.split('\n').filter(line => !FENCE_LINE.test(line)).join('\n')) === '';
}

/**
 * A model's answer as the summary: one paragraph of plain text within the
 * limit. A heading or a label in front of it, list marks, bold marks, code
 * fences and quotation marks around the whole go; a number with a full stop
 * goes only as the mark of a numbered list, never as a date or an ordinal. A
 * text over the limit ends with its last whole sentence that fits; when not
 * even one fits, at a word, with an ellipsis. `cut` says that the answer ended at the model's answer
 * limit: its unfinished last sentence is then dropped.
 * @returns {string} '' when nothing usable is left
 */
function cleanSummary(answerText, maxChars = SUMMARY.MAX_CHARS, { cut = false } = {}) {
  const raw = stripReasoning(asText(answerText).replace(/\r\n?/g, '\n'));
  let kept = raw.split('\n').filter(line => !FENCE_LINE.test(line));
  // An answer in JSON (review A-05 of stages P1–P2: '{"tiivistelma": "Aino saapuu taloon."}' was shown as it came):
  // its text is taken; JSON that holds no text is no summary
  const json = jsonSummary(kept.join('\n'));
  if (json !== null) {
    if (!json) return '';
    kept = [json];
  }
  const listed = numberedList(kept);
  const lines = kept
    .map(line => (listed ? line.replace(NUMBER_MARK, '') : line).replace(LINE_MARK, '').trim())
    .filter(Boolean);
  if (lines.length > 1 && LABEL_LINE.test(lines[0])) lines.shift();

  let text = lines.join(' ')
    .replace(LABEL_LEAD, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    // Italics and the marks a pair left alone (review A-05 of stages P1–P2: 'Markdown-tiedostossa** on …' and
    // '*heti*' were shown as they came): a summary is plain text, so no star is kept; an underscore only around a
    // word or a phrase, where it is a mark
    .replace(/\*([^*\s](?:[^*]*[^*\s])?)\*/g, '$1')
    .replace(/\*+/g, '')
    .replace(/(^|[\s(”"«»])_([^_\s](?:[^_]*[^_\s])?)_(?=$|[\s.,;:!?)”"»])/gu, '$1$2')
    .replace(/__+/g, '')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  const wrapped = WRAPPED.exec(text);
  if (wrapped) text = wrapped[1].trim();
  if (!text) return '';

  if (cut && !ENDS_WHOLE.test(text)) {
    const end = lastSentenceEnd(text, text.length);
    if (end === null) return '';
    text = text.slice(0, end);
  }

  const max = Math.max(1, Math.floor(Number(maxChars) || SUMMARY.MAX_CHARS));
  if (text.length <= max) return text;
  const end = lastSentenceEnd(text, max);
  if (end !== null) return text.slice(0, end);
  const space = text.lastIndexOf(' ', max - 1);
  const head = space > 0 ? text.slice(0, space) : text.slice(0, max - 1);
  return head.replace(/[\s,;:–—-]+$/u, '') + '…';
}

/**
 * What one answer is worth. The first matching row wins.
 * @param {object} answer the request layer's result
 * @param {number} maxChars
 * @returns {{ status: 'ok', text: string } | { status: 'stopped' } |
 *   { status: 'failed', reason: string, message: string, fatal: boolean }}
 */
function judgeAnswer(answer, maxChars) {
  const failed = (reason, message, fatal = false) => ({ status: 'failed', reason, message, fatal });
  if (!answer || typeof answer !== 'object') return failed('no-answer', REASONS.noAnswer);
  if (answer.cancelled) return { status: 'stopped' };
  if (answer.ok === false) {
    const code = answer.error && answer.error.code ? String(answer.error.code) : 'error';
    const message = answer.error && answer.error.message ? String(answer.error.message) : REASONS.noAnswer;
    // The request layer's own sentence, as it is: the caller shows it (a stop and the switch as they are)
    return failed(code, message, true);
  }
  if (answer.refused) return failed('refusal', REASONS.refusal);
  if (answer.promptTruncated) return failed('prompt-truncated', REASONS.promptTruncated);

  const text = cleanSummary(answer.text, maxChars, { cut: answer.truncated === true });
  if (!text && unreadableJson(answer.text)) return failed('unreadable', REASONS.unreadable);
  if (!text && answer.truncated && answer.sawThinking) return failed('reasoning-exhausted', REASONS.reasoningExhausted);
  if (!text && answer.truncated) return failed('max-tokens', REASONS.cut);
  if (!text) return failed('empty', REASONS.empty);
  return { status: 'ok', text };
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

function defaultRunId() {
  const random = Math.floor(Math.random() * 36 ** 4).toString(36).padStart(4, '0');
  return `s-${Date.now().toString(36)}-${random}`;
}

/**
 * Summarise one chapter: plan, then one request, or one per part and one that
 * merges them, one after another. `done` never rejects.
 *
 * @param {object} params
 * @param {string} params.text the chapter's text when the run starts
 * @param {(task: object, measure?: object) => object} params.build the context builder bound to project, chapter
 *   and role. `measure` is the plan's ({ charsPerToken, calibrated }): a builder that counts the room by a
 *   measurement that moves during the run counts every request of the run by this one
 * @param {(request: {system, messages, maxTokens, thinking, meta}) => {result: Promise<object>, cancel: Function}} params.request
 * @param {{chapterId?: string}} [params.meta]
 * @param {(progress: {step: number, steps: number}) => void} [params.onProgress] before every request;
 *   steps is the number of requests the run makes
 * @param {() => string} [params.makeId]
 * @param {string} [params.noAIMessage] the builder's sentence for a protected chapter
 * @param {() => (Promise<*>|*)} [params.prepare] awaited before the plan is made (the app's wait for Voikko's
 *   base forms); what it resolves to is not read, and a rejection is not the run's failure
 * @returns {{done: Promise<object>, cancel: () => void}}
 *
 * The result: { runId, outcome: 'ok'|'failed'|'stopped'|'blocked', summary, requests, parts, reason,
 * message, model, logId }. `summary` is set only with outcome 'ok'; `message` is the reason of a failed or
 * blocked run, written to stand after '… epäonnistui: ' unless it is the request layer's own sentence.
 */
function runSummary(params) {
  const { text, build, request, onProgress, noAIMessage } = params || {};
  const chapterId = params && params.meta && params.meta.chapterId !== undefined ? params.meta.chapterId : undefined;
  const runId = params && typeof params.makeId === 'function' ? params.makeId() : defaultRunId();

  let cancelled = false;
  let active = null;
  // The plan's measurement of characters per token: every request of the run is built by it
  let measure = null;

  const result = {
    runId, outcome: 'ok', summary: '', requests: 0, parts: 0, reason: null, message: null, model: null, logId: null
  };

  const fail = (outcome, reason, message) => {
    result.outcome = outcome;
    result.reason = reason;
    result.message = message;
    return result;
  };

  const report = (step, steps) => {
    if (typeof onProgress !== 'function') return;
    try {
      onProgress({ step, steps });
    } catch (error) {
      // A broken listener must not end the run
    }
  };

  // One request: the judged answer, or what stopped it before it was sent
  async function ask(task, payload, maxChars, reserve) {
    const sized = { ...task, answerTokens: task.answerTokens + reserve };
    const built = build({ ...sized, payload }, measure) || {};
    if (built.blocked === 'noAI') return { status: 'blocked', reason: 'noAI', message: noAIMessage || NO_AI_MESSAGE };
    if (built.blocked) return { status: 'blocked', reason: String(built.blocked), message: REASONS.noChapter };
    if (built.overBudget) return { status: 'failed', reason: 'over-budget', message: REASONS.overBudget };

    active = request({
      system: built.system,
      messages: built.messages,
      maxTokens: sized.answerTokens,
      thinking: SUMMARY.THINKING,
      meta: { action: SUMMARY.ACTION, actionLabel: SUMMARY.ACTION_LABEL, instruction: '', chapterId, runId }
    });
    result.requests += 1;
    const answer = await active.result;
    active = null;
    if (answer && !result.model && answer.model) result.model = answer.model;
    if (answer && !result.logId && answer.logId) result.logId = answer.logId;
    const judged = judgeAnswer(answer, maxChars);
    // An answer that came but held no summary it could read: its usage row says so (the P11 follow-up 1). An empty
    // or a cut answer is said by the request layer itself
    if (judged.status === 'failed' && judged.reason === 'unreadable') tellUnusable(params && params.markUnusable, answer, 'unreadable');
    return judged;
  }

  const ended = (judged) => {
    if (judged.status === 'stopped') return fail('stopped', 'cancelled', null);
    if (judged.status === 'blocked') return fail('blocked', judged.reason, judged.message);
    return fail('failed', judged.reason, judged.message);
  };

  async function work() {
    // The app waits here, a moment at most, for Voikko's base forms of the chapter (lemmaCache.js): the names
    // the request spells out are the entries its text mentions, in any inflected form
    if (params && typeof params.prepare === 'function') {
      try {
        await params.prepare();
      } catch (error) {
        // Without the base forms the request is built by the prefix rule
      }
    }
    const plan = planSummary({ text, build, noAIMessage });
    if (plan.blocked) return fail('blocked', plan.blocked.reason, plan.blocked.message);
    measure = plan.measure;

    const count = plan.batches.length;
    result.parts = count;
    const steps = count > 1 ? count + 1 : 1;

    if (count === 1) {
      report(1, steps);
      if (cancelled) return fail('stopped', 'cancelled', null);
      const judged = await ask(summaryTask(), plan.batches[0].text, SUMMARY.MAX_CHARS, plan.reserve);
      if (judged.status !== 'ok') return ended(judged);
      result.summary = judged.text;
      return result;
    }

    // A long chapter: every part must be read, or the summary would leave a part of the chapter out
    const parts = [];
    for (const batch of plan.batches) {
      report(batch.index + 1, steps);
      if (cancelled) return fail('stopped', 'cancelled', null);
      const judged = await ask(summaryTask({ part: batch.index + 1, parts: count }), batch.text, SUMMARY.PART_MAX_CHARS, plan.reserve);
      if (judged.status !== 'ok') return ended(judged);
      parts.push(judged.text);
    }

    report(steps, steps);
    if (cancelled) return fail('stopped', 'cancelled', null);
    const merged = await ask(mergeTask(), mergePayload(parts), SUMMARY.MAX_CHARS, plan.reserve);
    if (merged.status !== 'ok') return ended(merged);
    result.summary = merged.text;
    return result;
  }

  const done = work().catch((error) => {
    active = null;
    const detail = error && error.message ? ` (${error.message})` : '';
    return fail('failed', 'exception', REASONS.unexpected + detail);
  });

  return {
    done,
    cancel() {
      cancelled = true;
      const handle = active;
      if (handle && typeof handle.cancel === 'function') {
        try {
          handle.cancel();
        } catch (error) {
          // The flag alone ends the run before its next request
        }
      }
    }
  };
}

/**
 * The run over the app's own context session and request layer: the role is
 * analysis, and an answer whose reasoning used the whole limit is asked once
 * more with a larger one. `getProject` is read for every request, so a chapter
 * marked "Ei tekoälylle" during the run is refused. The session counts the
 * room of every request by the measurement the plan was made with (`measure`).
 * @param {{ getProject: () => object, chapterId: string, text: string, onProgress?: Function }} input
 */
function runChapterSummary({ getProject, chapterId, text, onProgress } = {}) {
  // Required here, not at load: the pure part of this file is tested without them
  const { getAIClient } = require('./aiClient.js');
  const { getContextSession } = require('./contextSession.js');
  const { MESSAGES } = require('./contextBuilder.js');
  const { lemmasReady } = require('../language/lemmaCache.js');
  return runSummary({
    text,
    prepare: () => lemmasReady({ project: getProject(), chapterId, text }),
    build: (task, measure) => getContextSession().build({
      task, project: getProject(), chapterId, text, role: 'analysis', answerTokens: task.answerTokens, measure
    }),
    request: (options) => getAIClient().request({ role: 'analysis', ...options, retryOnEmpty: true }),
    markUnusable: (answer, reason) => getAIClient().markUnusable(answer, reason),
    meta: { chapterId },
    noAIMessage: MESSAGES.noAI,
    onProgress
  });
}

module.exports = {
  SUMMARY,
  REASONS,
  summaryRules,
  mergeRules,
  summaryTask,
  mergeTask,
  mergePayload,
  planSummary,
  cleanSummary,
  jsonSummary,
  judgeAnswer,
  runSummary,
  runChapterSummary
};
