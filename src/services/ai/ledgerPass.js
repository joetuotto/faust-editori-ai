/**
 * Poimi kirjaukset: a chapter's ledger entries from request to proposals
 *
 * The chapter's text goes out in batches through the one request layer with
 * the role analysis. Each answer is read as entries in a fixed line format
 * (LAJI, KUKA, LAINAUS, KIRJAUS; never JSON) and every entry is placed in the
 * chapter by its quote, with the functions the review pass places a finding
 * with. Positions reported by a model are never used.
 *
 * The request is the one the model trial measured (long-manuscript stage P0,
 * 28 Nov 2026, "version 2"): the rules and the text, without style, book
 * fields or Tarinakansio; no reasoning, temperature 0, an answer of 1 300
 * tokens, batches of at most 3 000 characters and at most 8 entries of one
 * answer. With these the trial model quoted 97 of 97 passages exactly and
 * proposed no wrong entry, and found about half to two thirds of what an
 * editor would record: the pass proposes, the author confirms and adds the
 * rest by hand.
 *
 * The result is drafts and nothing else: the caller puts them into the
 * chapter's list as proposals (addProposals of ledger.js), which is where the
 * name of KUKA is matched against Tarinakansio. An answer that cannot be read
 * is a failed batch, never "no entries".
 *
 * The text functions and the request layer arrive as arguments
 * (test/services/ledgerPass.test.js); runChapterLedger binds the app's own.
 * "Raw" is the chapter text as stored, "plain" the text of plainView.
 */

const { plainView } = require('../../editor/plainView.js');
const { anchorQuote, judgeBatch } = require('./reviewPass.js');
const { KINDS } = require('../story/ledger.js');
// The reason of '<Toiminto> epäonnistui: <syy>.' and the sentences shown as they are (a stop, the
// Tekoäly pois switch, the Ei tekoälylle wire guard): one rule with the other AI commands
const { failureReason, asIsNotice } = require('./failureNotice.js');
const { formatCount, AI_OFF_SENTENCE } = require('../format.fi.js');

const LEDGER_PASS = Object.freeze({
  // The visible answer: the trial's largest was 657 tokens for 9 entries
  ANSWER_TOKENS: 1300,
  // Reasoning made the trial model five times slower and gave the trial's only wrong speaker
  THINKING: 'off',
  TEMPERATURE: 0,
  // The gateway takes the flag as a hint only, so this much is still reserved for a model that reasons
  // anyway, never more than this share of the prompt's room (as summaryPass.js and a quiet check do)
  REASONING_TOKENS: 1000,
  REASONING_SHARE: 0.5,
  // Smaller than a review batch: the limit of entries is per answer, so a short batch records more of a chapter
  BATCH_MAX_CHARS: 3000,
  BATCH_MIN_CHARS: 1200,
  BATCH_MAX_LINES: 80,
  MAX_PER_BATCH: 8,
  STOP_AFTER_FAILURES: 2,
  ANSWER_SAMPLE_CHARS: 300,
  ACTION: 'ledger',
  ACTION_LABEL: 'Poimi kirjaukset'
});

// The field names a model may use. The first of each row is the one asked for.
const LABELS = Object.freeze({
  kind: Object.freeze(['LAJI', 'TYYPPI', 'LUOKKA', 'KIND', 'TYPE']),
  subject: Object.freeze(['KUKA', 'KUKA TAI MIKÄ', 'KETÄ', 'KENESTÄ', 'KOHDE', 'WHO', 'SUBJECT']),
  quote: Object.freeze(['LAINAUS', 'SITAATTI', 'KOHTA', 'QUOTE']),
  text: Object.freeze(['KIRJAUS', 'MERKINTÄ', 'ENTRY', 'NOTE'])
});

const NONE_MARKERS = Object.freeze(['EI KIRJAUKSIA', 'EI KIRJATTAVAA', 'EI HAVAINTOJA', 'NO ENTRIES']);

// The five words of LAJI and the stored kind of each
const KIND_WORDS = Object.freeze({
  tapahtuma: 'event', tila: 'state', fakta: 'fact', aika: 'time', lupaus: 'promise',
  event: 'event', state: 'state', fact: 'fact', time: 'time', promise: 'promise'
});

// The one wording for a protected chapter (contextBuilder MESSAGES.noAI); the caller passes the builder's own
const NO_AI_MESSAGE = 'Tämä luku on merkitty ”Ei tekoälylle”. Mitään ei lähetetä.';
const NO_CHAPTER_MESSAGE = 'Lukua ei löytynyt.';
const NO_TEXT_MESSAGE = 'Luvussa ei ole tekstiä, josta kirjauksia voisi poimia.';
const OVER_BUDGET_MESSAGE = 'Teksti ei mahdu mallin ikkunaan. Suurenna mallin ikkunaa tietopaneelin Tekoäly-välilehdellä.';
const UNEXPECTED_MESSAGE = 'Kirjausten poiminta epäonnistui odottamatta.';

const asText = (value) => (value == null ? '' : String(value));
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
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

const LEDGER_ROLE = 'Olet kustannustoimittaja. Luet käsikirjoituksen kohdan ja poimit siitä kirjaukset kirjan jatkuvuuskirjaan.';
const LEDGER_INSTRUCTION = 'Poimi tästä kohdasta kirjaukset jatkuvuuskirjaan.';

/**
 * The rules of the request, each item one line of the system text: "version 2" of the model trial,
 * as it was measured (.claude-tyotila/pitkat/p0/results.md, section 8). The lines of the format belong
 * to the rule above them.
 */
function ledgerRules(max = LEDGER_PASS.MAX_PER_BATCH) {
  return [
    '- Poimi vain asiat, jotka voivat myöhemmin joutua ristiriitaan: kuka on missä, kuka tietää mitä, kenellä jokin esine on, iät, värit, etäisyydet, lukumäärät, viikonpäivät, päivämäärät, kellonajat, kestot ja annetut lupaukset. Älä kirjaa tunnelmaa, tyyliä, vertauksia äläkä omia tulkintojasi.',
    '- Kirjaa vain se, minkä <teksti> sanoo suoraan. Älä päättele äläkä lisää mitään, mille et voi antaa lainausta.',
    '- Jokainen kirjaus on neljä riviä täsmälleen tässä muodossa:',
    'LAJI: Tapahtuma, Tila, Fakta, Aika tai Lupaus',
    'KUKA: henkilö, paikka tai esine, jota asia koskee, nimi perusmuodossa',
    'LAINAUS: kohta tekstistä sanasta sanaan, enintään 25 sanaa',
    'KIRJAUS: asia yhtenä virkkeenä',
    '- Lajit: Tapahtuma on se, mitä joku teki. Tila on se, missä joku tai jokin on, mitä hän tietää tai mitä hänellä on kohdan lopussa. Fakta on pysyvä yksityiskohta, kuten ikä, väri tai etäisyys. Aika on päivä, kellonaika tai kesto. Lupaus on annettu lupaus tai avoin asia, joka pitää myöhemmin lunastaa.',
    '- Yksi asia kirjausta kohti. Lainauksen pitää yksin riittää todisteeksi kirjauksesta: älä lisää kirjaukseen mitään, mitä lainaus ei sano.',
    '- Kun lainaat vuorosanaa, tarkista, kuka sen sanoo ja kenelle. Lupauksesta kirjoita, kuka lupaa kenelle ja mitä; kielteinen lupaus kirjoitetaan muotoon ”lupaa, ettei”.',
    '- Lainaa vain <teksti>-osasta ja täsmälleen niin kuin se on kirjoitettu: samat sanat, sama järjestys, samat välimerkit. Lainaus on yhdestä kappaleesta. Älä lyhennä kolmella pisteellä, älä yhdistä kahta kohtaa äläkä pane lainausta lainausmerkkeihin.',
    '- Jätä tyhjä rivi kirjausten väliin. Älä numeroi, älä käytä lihavointia, älä kirjoita johdantoa tai yhteenvetoa.',
    '- Jos kirjattavaa ei ole, vastaa vain: EI KIRJAUKSIA',
    `- Enintään ${max} kirjausta. Valitse ne, joiden muuttuminen myöhemmin olisi selvin virhe.`
  ];
}

/**
 * The task object of the context builder: role and rules go to the system text, the batch into
 * <teksti>, the instruction into <ohje>. `parts` is empty: nothing else is sent (the builder's own
 * language rule is the second line of the system text, as in the trial).
 */
function ledgerTask() {
  return {
    id: 'ledger',
    role: LEDGER_ROLE,
    rules: ledgerRules(),
    instruction: LEDGER_INSTRUCTION,
    instructionLabel: 'ohje',
    payloadTag: 'teksti',
    payloadLabel: 'luvun teksti',
    parts: [],
    answerTokens: LEDGER_PASS.ANSWER_TOKENS
  };
}

/** The same layout without a context builder: for tests and for comparing with the trial's request. */
function renderLedgerRequest(payload, languageRule = 'Kirjoita ja vastaa suomeksi.') {
  const task = ledgerTask();
  return {
    system: [task.role, languageRule, ...task.rules].join('\n'),
    messages: [{ role: 'user', content: `<teksti>\n${asText(payload)}\n</teksti>\n\n<ohje>\n${task.instruction}\n</ohje>` }]
  };
}

// ---------------------------------------------------------------------------
// What is sent
// ---------------------------------------------------------------------------

// The tokens added to the answer for a model that reasons although it was asked not to
function reasoningReserve(probe) {
  if (!probe || !Number.isFinite(probe.budgetTokens)) return LEDGER_PASS.REASONING_TOKENS;
  return Math.min(LEDGER_PASS.REASONING_TOKENS, Math.floor(Math.max(0, probe.budgetTokens) * LEDGER_PASS.REASONING_SHARE));
}

// The measurement a built request was counted with, as the context session reports it (Built.budget)
function measureOf(built) {
  const budget = built && built.budget;
  if (!budget || !Number.isFinite(budget.charsPerToken) || !(budget.charsPerToken > 0)) return null;
  return { charsPerToken: budget.charsPerToken, calibrated: budget.calibrated === true };
}

/**
 * Everything that is decided before the first request: the lines that go out (paragraphs, list
 * bodies and > quote lines, without headings, scene breaks and the author's [TODO: …] notes) and
 * the batches. `measure` is the characters per token the room was counted with: the run hands it
 * back to the builder with every batch, so a batch that was cut to fit still fits at its turn.
 * @param {{text: string, build: (task: object, measure?: object) => object, deps: object, noAIMessage?: string}} input
 *   deps needs splitBlocks, proseLines and batchParagraphs
 * @returns {{task: object, view: object, batches: Array<{index: number, from: number, to: number, text: string,
 *   oversize: boolean}>, maxChars: number, measure: null|object, blocked: null|{reason: string, message: string}}}
 *   task.answerTokens includes the reasoning reserve; a batch's from and to are plain offsets
 */
function planLedger({ text, build, deps, noAIMessage } = {}) {
  const view = plainView(asText(text));
  const base = ledgerTask();
  const plan = { task: base, view, batches: [], maxChars: 0, measure: null, blocked: null };

  // A letter or a note quoted on > lines states facts like any other line
  const lines = deps.proseLines(deps.splitBlocks(view.text), { quotes: true });
  if (lines.length === 0) {
    plan.blocked = { reason: 'empty', message: NO_TEXT_MESSAGE };
    return plan;
  }

  // Built once without the text: what is left of the window is the room for it
  const probe = build({ ...base, payload: '' }) || {};
  if (probe.blocked === 'noAI') {
    plan.blocked = { reason: 'noAI', message: noAIMessage || NO_AI_MESSAGE };
    return plan;
  }
  if (probe.blocked === 'no-chapter') {
    plan.blocked = { reason: 'no-chapter', message: NO_CHAPTER_MESSAGE };
    return plan;
  }

  const reserve = reasoningReserve(probe);
  plan.task = { ...base, answerTokens: base.answerTokens + reserve };
  plan.measure = measureOf(probe);

  const hasBudget = Number.isFinite(probe.budgetTokens) && probe.budgetTokens > 0
    && Number.isFinite(probe.charsPerToken) && probe.charsPerToken > 0;
  const used = Number.isFinite(probe.totalChars) ? probe.totalChars : 0;
  const available = hasBudget ? Math.floor((probe.budgetTokens - reserve) * probe.charsPerToken) - used - 40 : Infinity;
  plan.maxChars = clamp(available, LEDGER_PASS.BATCH_MIN_CHARS, LEDGER_PASS.BATCH_MAX_CHARS);

  // lineOverhead 2: the blank line that joins two lines in the request
  plan.batches = deps.batchParagraphs(lines, { max: plan.maxChars, maxLines: LEDGER_PASS.BATCH_MAX_LINES, lineOverhead: 2 })
    .map((batch, index) => ({
      index,
      from: batch.lines[0].from,
      to: batch.lines[batch.lines.length - 1].to,
      text: batch.lines.map(line => line.text).join('\n\n'),
      oversize: !!batch.oversize
    }));
  return plan;
}

// ---------------------------------------------------------------------------
// The parser
// ---------------------------------------------------------------------------

const FIELD_OF = new Map();
for (const [field, names] of Object.entries(LABELS)) {
  for (const name of names) FIELD_OF.set(name, field);
}
const alternation = (names) => names.map(name => name.replace(/ /g, '\\s+')).join('|');
// Longest first, so that KUKA TAI MIKÄ is not read as KUKA
const LABEL_NAMES = alternation(Array.from(FIELD_OF.keys()).sort((a, b) => b.length - a.length));

// Groups: 1 decoration in front of the label, 2 the label, 3 decoration before the colon, 4 decoration
// after it, 5 the value
const LABEL_LINE = new RegExp(
  '^\\s*(?:(?:[-*•+]|\\d{1,3}[.)])\\s+)?(?:#{1,6}\\s+)?([*_`]{0,3})\\s*(' + LABEL_NAMES
    + ')\\s*([*_`]{0,3})\\s*[:：]\\s*([*_`]{0,3})\\s*(.*)$',
  'iu'
);
// A kind word alone on its line, with whatever decoration: seen in one answer of nine in the trial
const BARE_KIND_LINE = new RegExp(
  `^\\s*(?:(?:[-*•+]|\\d{1,3}[.)])\\s+)?(?:#{1,6}\\s+)?[*_\`]{0,3}\\s*(${Object.keys(KIND_WORDS).join('|')})\\s*[*_\`]{0,3}\\s*[:：.]?\\s*$`,
  'iu'
);
const NONE_LINE = new RegExp(`^[\\s\\p{P}\\p{S}]*(?:${alternation(NONE_MARKERS)})[\\s\\p{P}\\p{S}]*$`, 'iu');
const FENCE_LINE = /^\s*(?:```|~~~)[\w-]*\s*$/;
const THINK_BLOCK = /^\s*<(think|thinking|reasoning)>[\s\S]*?<\/\1>\s*/i;
const THINK_OPEN = /^\s*<(?:think|thinking|reasoning)>/i;
const ENDS_WHOLE = /[.!?…]["”»)]?$/u;

// The request layer removes reasoning in the main process; this is the second line
function stripReasoning(text) {
  let rest = text;
  while (THINK_BLOCK.test(rest)) rest = rest.replace(THINK_BLOCK, '');
  // A block that never closes: the answer was cut inside the reasoning
  return THINK_OPEN.test(rest) ? '' : rest;
}

/** The stored kind of a LAJI value ('Tila', '**Fakta**', 'Aika.'): its first word; null for any other word. */
function readKind(value) {
  const first = asText(value).trim().split(/\s+/)[0] || '';
  const word = first.toLowerCase().replace(/^[^\p{L}]+/u, '').replace(/[^\p{L}]+$/u, '');
  return Object.prototype.hasOwnProperty.call(KIND_WORDS, word) ? KIND_WORDS[word] : null;
}

const oneLine = (value) => asText(value).replace(/\s*\n\s*/g, ' ').trim();

// The labels as they are asked for (LAJI, KUKA, LAINAUS, KIRJAUS): in any case they open a field. Another of the names a
// model may use opens one only when it is written in capitals, as the asked ones are; inside an open field such a word
// (Kohta, Note) is the value's own
const ASKED_LABELS = new Set(Object.values(LABELS).map(names => names[0]));
const continuesAsLabel = (label) => {
  const written = asText(label).trim();
  const upper = written.toUpperCase().replace(/\s+/g, ' ');
  return !ASKED_LABELS.has(upper) && written !== written.toUpperCase();
};
// A kind word alone on a line goes on with the open field only when it is written in lower case and the field's value
// has not ended its sentence (`Juna tulee, kun on` / `aika.`). A capitalised kind word opens the next entry, also when
// the model left out the blank line and the value before it has no stop (a quote, a sentence without its full stop:
// fix round 1 of the P11 follow-up 2, review C-01)
const continuesAsWord = (word, value) => /^\p{Ll}/u.test(asText(word)) && !/[.!?:;”"»)\]]\s*$/u.test(asText(value).trim());

/**
 * Read a model's answer as entries. A field that repeats starts the next entry, and so does a LAJI
 * line after a quote or a sentence; a kind word alone on a line is the LAJI field. An entry is taken only when it is
 * whole: one of the five kinds, a quote and a sentence. Wrapping quotation marks of a quote are
 * kept (they may be the text itself; locateQuote finds the passage either way).
 * @param {string} responseText
 * @param {{max?: number}} [options] how many entries one answer may give (8)
 * @returns {{entries: Array<{kind: string, subject: string, quote: string, text: string}>, none: boolean,
 *   stray: number, extra: number, dropped: number, format: 'ok'|'empty'|'unparsed'}}
 *   dropped: entries with another kind or none, without a quote or without a sentence; extra: whole
 *   entries over the limit
 */
function parseEntries(responseText, options) {
  const max = options && options.max > 0 ? options.max : LEDGER_PASS.MAX_PER_BATCH;
  const out = { entries: [], none: false, stray: 0, extra: 0, dropped: 0, format: 'ok' };

  const text = stripReasoning(asText(responseText).replace(/\r\n?/g, '\n'));
  if (!text.trim()) {
    out.format = 'empty';
    return out;
  }

  const all = [];
  let current = null;
  let field = null;
  // A field that repeats starts the next entry. So does LAJI, the first line of an entry as it is asked for,
  // once the entry before it has its quote or its sentence: an entry the model wrote without a kind must not
  // take the kind of the next one
  const put = (name, value) => {
    const closed = name === 'kind' && current && ('quote' in current || 'text' in current);
    if (!current || name in current || closed) {
      current = {};
      all.push(current);
    }
    current[name] = value;
    field = name;
  };

  for (const line of text.split('\n')) {
    if (FENCE_LINE.test(line)) {
      field = null;
      continue;
    }

    const match = LABEL_LINE.exec(line);
    // A value that runs over a line break may go on with words that look like a field (review C-08 of stage P4):
    // an alias label not written in capitals (Kohta: …, Note: …) goes on with the open field
    if (match && !(current && field && continuesAsLabel(match[2]))) {
      let value = match[5].trim();
      // **LAINAUS: x**: the decoration opened in front of the label closes at the end of the line
      if (match[1] && !match[3] && !match[4] && value.endsWith(match[1])) value = value.slice(0, -match[1].length).trim();
      put(FIELD_OF.get(match[2].toUpperCase().replace(/\s+/g, ' ')), value);
      continue;
    }

    if (!line.trim()) {
      // A blank line ends the field, not the entry
      field = null;
      continue;
    }
    if (NONE_LINE.test(line)) {
      out.none = true;
      field = null;
      continue;
    }
    const bare = BARE_KIND_LINE.exec(line);
    // A kind word alone is the LAJI of the next entry, unless it goes on with the open field: a word in lower case
    // after a value that has not ended its sentence (KIRJAUS: Juna tulee, kun on / aika.: review C-08 of stage P4)
    if (bare && !(current && field && continuesAsWord(bare[1], current[field]))) {
      put('kind', bare[1]);
      // What follows is the next labelled field, never more of the kind
      field = null;
      continue;
    }
    if (current && field) {
      current[field] += (current[field] ? '\n' : '') + line.trim();
      continue;
    }
    // Preamble, summary
    out.stray += 1;
  }

  for (const values of all) {
    const kind = readKind(values.kind);
    const quote = asText(values.quote).trim();
    const sentence = oneLine(values.text);
    if (!kind || !quote || !sentence) {
      out.dropped += 1;
      continue;
    }
    if (out.entries.length >= max) {
      out.extra += 1;
      continue;
    }
    out.entries.push({ kind, subject: oneLine(values.subject), quote, text: sentence });
  }

  // Text came back and nothing in it could be taken: that is a failed call
  if (out.entries.length === 0 && !out.none) out.format = 'unparsed';
  return out;
}

// ---------------------------------------------------------------------------
// Anchoring
// ---------------------------------------------------------------------------

/**
 * Place the entries of one answer in the chapter. The search never leaves the batch: the model
 * read nothing else. A quote that is found word for word, also in quotation marks, with another
 * dash or over a paragraph break (locateQuote's exact and normalized hits), has its place and the
 * text's own words; one that is found only in part, or not at all, has none and keeps the model's.
 * @param {object} parsed the result of parseEntries
 * @param {{raw: string, view: object, batch: {from: number, to: number}}} ctx
 * @param {object} deps needs locateQuote
 * @returns {{drafts: Array<{kind: string, subject: string, text: string, quote: string, from: number|null,
 *   to: number|null, located: boolean}>, unlocated: number, duplicates: number}} offsets are raw offsets
 */
function anchorEntries(parsed, ctx, deps) {
  const { raw, view, batch } = ctx;
  const drafts = [];
  const taken = new Set();
  let unlocated = 0;
  let duplicates = 0;
  let near = batch.from;

  for (const entry of parsed && Array.isArray(parsed.entries) ? parsed.entries : []) {
    const hit = anchorQuote(view.text, entry.quote, { from: batch.from, to: batch.to, near }, deps);
    const draft = { kind: entry.kind, subject: entry.subject, text: entry.text, quote: entry.quote, from: null, to: null, located: false };
    const said = entry.text.replace(/\s+/g, ' ').trim().toLowerCase();

    if (hit && !hit.approx) {
      const range = view.rawRange(hit.from, hit.to);
      if (range.to > range.from) {
        draft.from = range.from;
        draft.to = range.to;
        draft.located = true;
        draft.quote = raw.slice(range.from, range.to);
        near = hit.from;
      }
    }

    // The same thing said twice of the same passage is one entry
    const key = `${draft.kind}\n${draft.located ? `${draft.from}-${draft.to}` : draft.quote}\n${said}`;
    if (taken.has(key)) {
      duplicates += 1;
      continue;
    }
    taken.add(key);
    if (!draft.located) unlocated += 1;
    drafts.push(draft);
  }
  return { drafts, unlocated, duplicates };
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

function defaultRunId() {
  const random = Math.floor(Math.random() * 36 ** 4).toString(36).padStart(4, '0');
  return `l-${Date.now().toString(36)}-${random}`;
}

const unexpected = (error) => (error && error.message ? `${UNEXPECTED_MESSAGE} (${error.message})` : UNEXPECTED_MESSAGE);

/**
 * Extract the entries of one chapter: plan, then one request per batch, one after another. `done`
 * never rejects.
 *
 * @param {object} params
 * @param {string} params.text raw chapter text when the run starts
 * @param {(task: object, measure?: object) => object} params.build the context builder bound to project, chapter
 *   and role. `measure` is the plan's: a builder whose measurement moves during the run counts every batch by it
 * @param {(request: {system, messages, maxTokens, thinking, temperature, meta}) => {result: Promise<object>, cancel: Function}} params.request
 * @param {{chapterId?: string}} [params.meta]
 * @param {object} params.deps the text functions: locateQuote, splitBlocks, proseLines, batchParagraphs
 * @param {(progress: {batch: number, batches: number, found: number}) => void} [params.onProgress]
 *   called once when the plan is ready (batch 0) and after every batch
 * @param {() => string} [params.makeId]
 * @param {string} [params.noAIMessage] the builder's sentence for a protected chapter
 * @returns {{done: Promise<object>, cancel: () => void}}
 *
 * The result: { runId, outcome: 'ok'|'partial'|'failed'|'stopped'|'blocked', reason, batches, done, failed,
 * drafts, unlocated, duplicates, extra, model, logId, message }. `drafts` have raw offsets valid for
 * params.text, also those of a run that was stopped or failed midway; `reason` is the code of what blocked
 * the run ('noAI', 'empty', 'no-chapter') or of its first failure; `model` is the id as the request layer
 * reports it.
 */
function runLedger(params) {
  const { text, build, request, deps, onProgress, noAIMessage } = params || {};
  const chapterId = params && params.meta && params.meta.chapterId !== undefined ? params.meta.chapterId : undefined;
  const runId = params && typeof params.makeId === 'function' ? params.makeId() : defaultRunId();

  let cancelled = false;
  let active = null;

  const result = {
    runId,
    outcome: 'ok',
    reason: null,
    batches: 0,
    done: 0,
    failed: [],
    drafts: [],
    unlocated: 0,
    duplicates: 0,
    extra: 0,
    model: null,
    logId: null,
    message: null
  };

  const report = (batch) => {
    if (typeof onProgress !== 'function') return;
    try {
      onProgress({ batch, batches: result.batches, found: result.drafts.length });
    } catch (error) {
      // A broken listener must not end the run
    }
  };

  // One batch: 'ok' | 'failed' | 'stopped' | 'fatal'
  async function runBatch(plan, batch) {
    const fail = (reason, message, extra) => {
      result.failed.push({ index: batch.index, reason, message, ...extra });
    };

    const task = { ...plan.task, payload: batch.text };
    // By the plan's measurement of characters per token, when the builder gave one
    const built = (plan.measure ? build(task, plan.measure) : build(task)) || {};
    if (built.blocked) {
      // The chapter was marked "Ei tekoälylle", or removed, while the run was going on
      fail(String(built.blocked), built.blocked === 'noAI' ? noAIMessage || NO_AI_MESSAGE : NO_CHAPTER_MESSAGE);
      return 'fatal';
    }
    if (built.overBudget) {
      fail('over-budget', OVER_BUDGET_MESSAGE);
      return 'failed';
    }

    active = request({
      system: built.system,
      messages: built.messages,
      maxTokens: plan.task.answerTokens,
      thinking: LEDGER_PASS.THINKING,
      temperature: LEDGER_PASS.TEMPERATURE,
      meta: { action: LEDGER_PASS.ACTION, actionLabel: LEDGER_PASS.ACTION_LABEL, instruction: '', chapterId, runId }
    });
    const answer = (await active.result) || {};
    active = null;
    // Also of a failed call: the result names the model that was asked
    if (!result.model && answer.model) result.model = answer.model;
    if (!result.logId && answer.logId) result.logId = answer.logId;

    const parsed = parseEntries(answer.text, { max: LEDGER_PASS.MAX_PER_BATCH });
    const judged = judgeBatch(answer, parsed);
    if (judged.status === 'stopped') return 'stopped';
    if (judged.status === 'failed') {
      // An answer that came but was not in the asked format: its usage row says so (the P11 follow-up 1)
      if (judged.reason === 'unparsed') tellUnusable(params && params.markUnusable, answer, 'unreadable');
      const extra = judged.reason === 'unparsed' ? { answer: asText(answer.text).slice(0, LEDGER_PASS.ANSWER_SAMPLE_CHARS) } : {};
      fail(judged.reason, judged.message, extra);
      return judged.fatal ? 'fatal' : 'failed';
    }

    let entries = parsed.entries;
    if (judged.status === 'truncated') {
      // The last entry of a cut answer was cut mid-way, unless its sentence came to its end
      if (entries.length > 0 && !ENDS_WHOLE.test(entries[entries.length - 1].text)) entries = entries.slice(0, -1);
      fail(judged.reason, judged.message);
    }

    const anchored = anchorEntries({ ...parsed, entries }, { raw: text, view: plan.view, batch }, deps);
    result.drafts.push(...anchored.drafts);
    result.unlocated += anchored.unlocated;
    result.duplicates += anchored.duplicates;
    result.extra += parsed.extra;
    return 'ok';
  }

  async function work() {
    const plan = planLedger({ text, build, deps, noAIMessage });
    if (plan.blocked) {
      result.outcome = 'blocked';
      result.reason = plan.blocked.reason;
      result.message = plan.blocked.message;
      return result;
    }
    result.batches = plan.batches.length;
    report(0);

    let succeeded = 0;
    let failedBatches = 0;
    let failuresInRow = 0;
    let stopped = false;

    for (const batch of plan.batches) {
      if (cancelled) {
        stopped = true;
        break;
      }

      let outcome;
      try {
        outcome = await runBatch(plan, batch);
      } catch (error) {
        active = null;
        result.failed.push({ index: batch.index, reason: 'exception', message: unexpected(error) });
        outcome = 'failed';
      }

      if (outcome === 'stopped') {
        stopped = true;
        break;
      }
      result.done += 1;
      if (outcome === 'ok') {
        succeeded += 1;
        failuresInRow = 0;
      } else {
        failedBatches += 1;
        failuresInRow += 1;
      }
      report(result.done);

      if (outcome === 'fatal' || failuresInRow >= LEDGER_PASS.STOP_AFTER_FAILURES) break;
    }

    const first = result.failed.length > 0 ? result.failed[0] : null;
    result.reason = first ? first.reason : null;
    result.message = first ? first.message : null;
    if (stopped || cancelled) {
      result.outcome = 'stopped';
      result.reason = 'cancelled';
    } else if (succeeded === 0 && failedBatches > 0) {
      result.outcome = 'failed';
    } else if (result.failed.length > 0 || result.done < result.batches) {
      result.outcome = 'partial';
    } else {
      result.outcome = 'ok';
    }
    return result;
  }

  const done = work().catch((error) => {
    active = null;
    result.outcome = 'failed';
    result.failed.push({ index: result.done, reason: 'exception', message: unexpected(error) });
    result.reason = result.failed[0].reason;
    result.message = result.failed[0].message;
    return result;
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
          // The flag alone ends the run after this batch
        }
      }
    }
  };
}

/**
 * The run over the app's own context session and request layer: the role is analysis, and an
 * answer whose reasoning used the whole limit is asked once more with a larger one. `getProject` is
 * read for every batch, so a chapter marked "Ei tekoälylle" during the run is refused. The session
 * counts the room of every batch by the measurement the plan was made with (`measure`).
 * @param {{ getProject: () => object, chapterId: string, text: string, onProgress?: Function }} input
 */
function runChapterLedger({ getProject, chapterId, text, onProgress } = {}) {
  // Required here, not at load: the pure part of this file is tested without them
  const { getAIClient } = require('./aiClient.js');
  const { getContextSession } = require('./contextSession.js');
  const { MESSAGES } = require('./contextBuilder.js');
  const { locateQuote } = require('../../editor/locateQuote.js');
  const { splitBlocks, proseLines } = require('../../editor/blocks.js');
  const { batchParagraphs } = require('./batchParagraphs.js');
  return runLedger({
    text,
    build: (task, measure) => getContextSession().build({
      task, project: getProject(), chapterId, text, role: 'analysis', answerTokens: task.answerTokens, measure
    }),
    request: (options) => getAIClient().request({ role: 'analysis', ...options, retryOnEmpty: true }),
    markUnusable: (answer, reason) => getAIClient().markUnusable(answer, reason),
    meta: { chapterId },
    deps: { locateQuote, splitBlocks, proseLines, batchParagraphs },
    noAIMessage: MESSAGES.noAI,
    onProgress
  });
}

// ---------------------------------------------------------------------------
// What the command tells when its run ends
// ---------------------------------------------------------------------------

const TEXT = Object.freeze({
  place: 'Kirjaus on voimassa vasta, kun vahvistat sen Jatkuvuuskirjassa.',
  stopped: 'Pyyntö pysäytettiin.',
  show: 'Näytä'
});

// '1 uusi kirjaus', '6 uutta kirjausta'
const newCount = (n) => (n === 1 ? '1 uusi kirjaus' : `${formatCount(n)} uutta kirjausta`);
// How many of the model's drafts the chapter's list already had (addProposals `skipped`): the notice says it, so that a
// run that adds little is not read as a run that found little (P4's backlog in amendment A4)
const alreadyLine = (n) => (n > 0 ? `Mallin ehdotuksista ${formatCount(n)} oli jo kirjattu.` : '');
const joinDetail = (...parts) => parts.filter(Boolean).join(' ') || undefined;
const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);
// A notice can outlive a chapter switch, so it names its chapter: ' luvussa ”Kirjasto”', or nothing
// for a chapter without a title
const titleOf = (chapterTitle) => (typeof chapterTitle === 'string' ? chapterTitle.trim() : '');
const inChapter = (chapterTitle) => (titleOf(chapterTitle) ? ` luvussa ”${titleOf(chapterTitle)}”` : '');

/**
 * What Poimi kirjaukset tells in a notice when its run ends.
 * @param {{outcome: string, message?: string|null, cutBy?: string}} result the run's result; cutBy 'ai_off': a stop that
 *   Tekoäly pois made (main stops every request when it is turned on)
 * @param {{added?: number, skipped?: number}} [merged] what reached the chapter's list (addProposals of ledger.js); skipped:
 *   the model's drafts the list already had (the notice says how many, P11 follow-up 2)
 * @param {string} [chapterTitle] the chapter the run was made in: the notice names it
 * @returns {{show: 'none'} | {show: 'notice', kind: 'success'|'info'|'warning'|'error', text: string,
 *   detail?: string, keep: boolean, open: boolean}}
 *   keep: the notice stays until closed or until the chapter's next run; open: the run left new entries,
 *   so the notice offers the way to them (Näytä)
 */
function extractionReport(result, merged, chapterTitle) {
  const given = isRecord(result) ? result : {};
  const added = isRecord(merged) && Number.isFinite(merged.added) && merged.added > 0 ? merged.added : 0;
  const had = isRecord(merged) && Number.isFinite(merged.skipped) && merged.skipped > 0 ? merged.skipped : 0;
  const where = inChapter(chapterTitle);
  const place = added > 0 ? TEXT.place : undefined;
  const already = alreadyLine(had);
  const notice = (kind, text, detail, keep) => ({ show: 'notice', kind, text, detail, keep, open: added > 0 });

  if (given.outcome === 'dropped') return { show: 'none' };
  if (given.outcome === 'ok') {
    return notice('success', added > 0 ? `Poiminta valmis: ${newCount(added)}${where}.` : `Poiminta valmis${where}. Ei uusia kirjauksia.`, joinDetail(already, place), false);
  }
  if (given.outcome === 'partial') {
    const got = added > 0 ? ` ${capital(newCount(added))} ehti valmistua.` : '';
    // Why a part was not read (the first failure's own sentence: an answer that could not be read, the
    // Ei tekoälylle wire guard), then where the new entries are decided
    const why = joinDetail(asText(given.message).trim(), already, place);
    return notice('warning', `Poiminta jäi kesken${where}: osa luvusta jäi lukematta.${got}`, why, true);
  }
  // Cut by Tekoäly pois while it ran (the caller marks it: cutBy 'ai_off'): said as cut, with the reason, as Analysoi luku
  // says it, not as the author's stop (the final review, S3-F04)
  if (given.outcome === 'stopped' && given.cutBy === 'ai_off') {
    const got = added > 0 ? ` ${capital(newCount(added))} ehti valmistua.` : '';
    return notice('info', `Poiminta keskeytyi${where}. ${AI_OFF_SENTENCE}${got}`, joinDetail(already, place), false);
  }
  if (given.outcome === 'stopped') {
    if (added === 0) return notice('info', TEXT.stopped, already || undefined, false);
    return notice('info', `Poiminta pysäytettiin${where}. ${capital(newCount(added))} ehti valmistua.`, joinDetail(already, place), false);
  }
  if (given.outcome === 'blocked') return notice('warning', asText(given.message) || NO_TEXT_MESSAGE, undefined, false);

  // A stop, the switch and the wire guard as they are; anything else as '<Toiminto> epäonnistui: <syy>.'
  const asIs = asIsNotice(given.message);
  if (asIs) return { show: 'notice', kind: asIs.kind, text: asIs.text, detail: undefined, keep: asIs.kind === 'error', open: false };
  const title = titleOf(chapterTitle);
  const subject = title ? `Luvun ”${title}” kirjausten poiminta` : 'Kirjausten poiminta';
  return { show: 'notice', kind: 'error', text: `${subject} epäonnistui: ${failureReason(given.message)}.`, detail: undefined, keep: true, open: false };
}

module.exports = {
  LEDGER_PASS,
  LABELS,
  NONE_MARKERS,
  KIND_WORDS,
  KINDS,
  LEDGER_ROLE,
  LEDGER_INSTRUCTION,
  LEDGER_PASS_TEXT: TEXT,
  ledgerRules,
  ledgerTask,
  renderLedgerRequest,
  planLedger,
  readKind,
  parseEntries,
  anchorEntries,
  runLedger,
  runChapterLedger,
  extractionReport
};
