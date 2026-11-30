/**
 * One review check from request to findings
 *
 * A model check sends the text in batches, each with one instruction, and
 * reads the answer as findings in a fixed line format (LAINAUS, HUOMIO, …).
 * A finding is placed in the text by its quote: positions reported by a model
 * are never used, the format does not even ask for them. An answer that
 * cannot be read is a failed call, never "no findings".
 *
 * The continuity check compares the text with Tarinakansio, the summaries of
 * earlier chapters and the confirmed entries of Jatkuvuuskirja (long-manuscript
 * stage P5). Every entry goes out as one line with a short id (K12). A finding
 * that names such an id under LÄHDE rests on that entry, and its reference is
 * built from the entry as it is stored, never from the model's VERTAA text. The
 * check is sent without reasoning and with one rule more (model trial P0,
 * results 5.4): with reasoning on, the model did not answer at all on a chapter
 * that has no contradictions. A second rule was added after the stage's app
 * review (SAME_RULE: compare a thing only with the same thing). The slower run
 * with reasoning (check.thorough) is offered apart, for one chapter, without
 * the two rules and as one request. A row in which the model says itself that
 * nothing is wrong is not a finding (deniesItself); the rows left out are
 * counted and kept for the run's line. What is left of a quick run's answer is
 * asked of the model once more, row by row, before it becomes a card
 * (confirmTask, fix round 2 of the stage): without reasoning the model writes
 * its doubts and its mistakes into the rows, and says EI of most of them when
 * it is asked about each one alone.
 *
 * Functions of the text modules and of the request layer arrive as arguments,
 * so this file needs nothing but plainView (test/services/reviewPass.test.js).
 * "Raw" is the chapter text as stored, "plain" the text of plainView.
 */

const { plainView } = require('../../editor/plainView.js');

const REVIEW = Object.freeze({
  // The visible answer: the list of findings
  ANSWER_TOKENS: 1500,
  CONTINUITY_ANSWER_TOKENS: 2000,
  FEEDBACK_ANSWER_TOKENS: 2000,
  // A reasoning model reads the whole batch before its first word. The model's
  // own Päättelyvara (2 000 by default) is sized for short tasks: on a full
  // batch of 8 927 characters the default model used 8 978 tokens in all
  // (25 Nov 2026), and with 1 500 + 2 000 the answer was cut. A check reserves
  // this much more, but never more than this share of what the model's window
  // leaves for the prompt, so that a small window still has room for text.
  REASONING_TOKENS: 10000,
  REASONING_SHARE: 0.5,
  // A check that is sent without reasoning (check.thinking 'off': Pika-arvio). The gateway takes that as
  // a hint only, so this much is still reserved for a model that reasons anyway (as summaryPass.js does)
  QUIET_REASONING_TOKENS: 1000,
  BATCH_MAX_CHARS: 9000,
  BATCH_MIN_CHARS: 1200,
  CONTINUITY_BATCH_MAX_CHARS: 6000,
  // The reading feedback wants the whole chapter in one request
  FEEDBACK_BATCH_MAX_CHARS: 60000,
  BATCH_MAX_LINES: 80,
  MAX_PER_BATCH: 12, // asked of the model
  FEEDBACK_MAX_FINDINGS: 10,
  MAX_PARSED: 40, // accepted from one answer
  NOTE_MAX_CHARS: 1000, // "Tahallista / huomioi"
  CONTINUITY_SUMMARY_CHARS: 6000,
  // The lines of Jatkuvuuskirja a continuity check is given (the newest first within this, contextBuilder.js).
  // The model trial sent 54 entries, about 10 000 characters, and found twice what the summaries gave; the
  // ledger's own default of 6 000 cut the whole first chapter from a three-chapter test book (45 entries),
  // and with it the facts a novel sets up first. The builder still cuts the oldest lines when the model's
  // window has no room for them.
  CONTINUITY_LEDGER_CHARS: 16000,
  FEEDBACK_SUMMARY_CHARS: 3000,
  CONTEXT_CHARS: 32,
  // Rows a continuity run left out as denials, kept for the run's line
  DENIED_SHOWN: 20,
  // The second look of the quick continuity run answers one short line for each row
  CONFIRM_ANSWER_TOKENS: 600,
  MIN_QUOTE_CHARS: 2,
  GAP_MAX_CHARS: 600,
  TAIL_MAX_DROP: 3,
  TAIL_MIN_WORDS: 4,
  STOP_AFTER_FAILURES: 2,
  ANSWER_SAMPLE_CHARS: 300,
  FATAL_CODES: Object.freeze(['ai_off', 'no_bridge', 'no_model'])
});

// The field names a model may use. The first of each row is the one asked for.
const LABELS = Object.freeze({
  quote: Object.freeze(['LAINAUS', 'SITAATTI', 'KOHTA', 'QUOTE']),
  note: Object.freeze(['HUOMIO', 'HUOMAUTUS', 'HAVAINTO', 'ONGELMA', 'NOTE', 'COMMENT', 'ISSUE']),
  suggestion: Object.freeze(['EHDOTUS', 'KORJAUSEHDOTUS', 'KORJAUS', 'SUGGESTION', 'FIX']),
  compare: Object.freeze(['VERTAA', 'VERTAILU', 'TOINEN LAINAUS', 'COMPARE']),
  source: Object.freeze(['LÄHDE', 'LAHDE', 'SOURCE']),
  severity: Object.freeze(['VAKAVUUS', 'VAKAVUUSASTE', 'SEVERITY'])
});

const NONE_MARKERS = Object.freeze(['EI HAVAINTOJA', 'EI HUOMAUTETTAVAA', 'EI LÖYDÖKSIÄ', 'EI RISTIRIITOJA', 'NO FINDINGS']);

// The words of VAKAVUUS. 'works' is praise; the other three are concerns.
const SEVERITY_WORDS = Object.freeze({
  works: Object.freeze(['toimii', 'toimiva', 'works']),
  low: Object.freeze(['pieni', 'vähäinen', 'low', 'minor']),
  medium: Object.freeze(['keskisuuri', 'kohtalainen', 'medium']),
  high: Object.freeze(['suuri', 'vakava', 'high', 'major'])
});

// The one wording for a protected chapter (contextBuilder MESSAGES.noAI). The
// caller passes the builder's own string; this copy is for a run without one.
const NO_AI_MESSAGE = 'Tämä luku on merkitty ”Ei tekoälylle”. Mitään ei lähetetä.';

const NO_CHAPTER_MESSAGE = 'Lukua ei löytynyt.';

const LANGUAGE_RULES = { fi: 'Kirjoita ja vastaa suomeksi.', en: 'Write and answer in English.' };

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

const MODEL_ROLE = 'Olet kustannustoimittaja. Luet käsikirjoituksen kohdan ja raportoit havaintosi yhdestä asiasta.';
const CONTINUITY_ROLE = 'Olet kustannustoimittaja. Vertaat käsikirjoituksen kohtaa kirjan taustatietoihin ja raportoit ristiriidat.';
const FEEDBACK_ROLE = 'Olet kustannustoimittaja. Luet käsikirjoituksen luvun kokonaan ja annat lukupalautteen.';

// Each item is one line of the system text. The lines of the format belong
// to the rule above them.
function modelRules(suggest, max = REVIEW.MAX_PER_BATCH) {
  return [
    '- Tarkista vain se asia, joka on annettu kohdassa <ohje>. Älä kommentoi mitään muuta.',
    suggest
      ? '- Jokainen havainto on kolme riviä täsmälleen tässä muodossa:'
      : '- Jokainen havainto on kaksi riviä täsmälleen tässä muodossa:',
    'LAINAUS: kohta tekstistä sanasta sanaan, enintään 25 sanaa',
    'HUOMIO: mikä kohdassa on vialla, yksi tai kaksi virkettä',
    ...(suggest ? ['EHDOTUS: lainattu kohta korjattuna, tai viiva (-), jos et ehdota uutta sanamuotoa'] : []),
    '- Lainaa vain <teksti>-osasta ja täsmälleen niin kuin se on kirjoitettu: samat sanat, sama järjestys, samat välimerkit. Älä lyhennä kolmella pisteellä äläkä yhdistä kahta kohtaa.',
    '- Jätä tyhjä rivi havaintojen väliin. Älä numeroi, älä käytä lihavointia, älä kirjoita johdantoa tai yhteenvetoa.',
    '- Älä anna arvosanaa tai pistemäärää äläkä kehu.',
    '- Jos huomautettavaa ei ole, vastaa vain: EI HAVAINTOJA',
    `- Enintään ${max} havaintoa. Valitse tärkeimmät.`,
    '- Jos ohjeessa on rivi Tahallista, kirjoittaja kertoo siinä, mikä on tarkoituksellista. Älä huomauta niistä asioista.'
  ];
}

// The rule the model trial added (P0, results 5.4), word for word: without it the check listed a dozen rows of
// "no contradiction" on a clean chapter; with it, it answered EI HAVAINTOJA
const ONCE_RULE = '- Useimmissa kohdissa ristiriitoja ei ole. Käy taustatiedot läpi kerran. Jos ristiriitaa ei löydy, vastaa EI HAVAINTOJA äläkä etsi uudelleen. Älä kirjoita havaintoa kohdasta, joka on taustatietojen kanssa yhtäpitävä.';

// One rule more for the quick run (fix round 1 of stage P5, A-02). On a chapter without contradictions the check
// against the extracted ledger of the test book gave 3, 4 and 0 false alarms in three runs, and every one of the
// seven held two different things against each other: Thursday evening's arrival against Tuesday morning's
// visit, a wall clock against the church clock of another day, a distance against the time a trip took. The
// rule says what is compared with what; see the stage's fix report for what it changed in the runs after it.
const SAME_RULE = '- Vertaa vain samaa asiaa samaan. Taustatiedot kertovat aiemmista hetkistä: myöhempi päivä, toinen kellonaika tai uusi tapahtuma ei ole ristiriita. Ristiriita on, kun <teksti> kertoo samasta tapahtumasta, henkilöstä tai esineestä toisin kuin taustatieto.';

/**
 * The rules of the continuity check, as the model trial ended with them (P0, results section 8), and one rule
 * added after the stage's app review (SAME_RULE).
 * @param {{ledger?: boolean, once?: boolean}} [options] ledger false: the book has no confirmed entry before
 *   the chapter, and the check is the one against Tarinakansio and summaries; once false: without the two added
 *   rules (the slower run with reasoning, which was measured without them)
 */
function continuityRules(options) {
  const { ledger = true, once = true } = options || {};
  const background = ledger
    ? '<tarinakansio>, <tarinakansio_mainitut>, <tarinakansio_lisatyt>, <aiemmat_luvut> ja <jatkuvuuskirja>'
    : '<tarinakansio>, <tarinakansio_mainitut>, <tarinakansio_lisatyt> ja <aiemmat_luvut>';
  return [
    `- Etsi vain ristiriitoja: kohdat, joissa <teksti> sanoo jotakin, mikä ei voi olla totta yhtä aikaa taustatietojen kanssa. Taustatietoja ovat ${background}. Älä kommentoi tyyliä, kieltä tai juonta.`,
    ...(ledger ? ['- <jatkuvuuskirja> on kirjailijan vahvistamia kirjauksia aiemmista luvuista, yksi rivillään: tunnus | luku | laji | kuka tai mikä | kirjaus | lainaus aiemmasta luvusta.'] : []),
    '- Tieto, jota taustatiedoissa ei mainita, ei ole ristiriita. Älä arvaile.',
    // SAME_RULE first: the rule of the trial stays the last thing said before the format, as it was measured
    ...(once ? [SAME_RULE, ONCE_RULE] : []),
    '- Jokainen havainto on neljä riviä täsmälleen tässä muodossa:',
    'LAINAUS: kohta <teksti>-osasta sanasta sanaan, enintään 25 sanaa',
    ledger
      ? 'VERTAA: kohta taustatiedoista sanasta sanaan, enintään 25 sanaa; kirjauksesta sen lainaus'
      : 'VERTAA: kohta taustatiedoista sanasta sanaan, enintään 25 sanaa',
    ledger
      ? 'LÄHDE: mistä taustatiedosta kohta on: kirjauksen tunnus (esimerkiksi K12), merkinnän nimi tai Luku ja sen numero'
      : 'LÄHDE: mistä taustatiedosta kohta on: merkinnän nimi tai Luku ja sen numero',
    'HUOMIO: mikä on ristiriidassa, yksi tai kaksi virkettä',
    '- Lainaa molemmat kohdat täsmälleen niin kuin ne on kirjoitettu: samat sanat, sama järjestys, samat välimerkit. Älä lyhennä kolmella pisteellä.',
    '- Jätä tyhjä rivi havaintojen väliin. Älä numeroi, älä käytä lihavointia, älä kirjoita johdantoa tai yhteenvetoa.',
    '- Jos ristiriitoja ei ole, vastaa vain: EI HAVAINTOJA',
    `- Enintään ${REVIEW.MAX_PER_BATCH} havaintoa. Valitse selvimmät.`,
    '- Jos ohjeessa on rivi Tahallista, kirjoittaja kertoo siinä, mikä on tarkoituksellista. Älä huomauta niistä asioista.'
  ];
}

function feedbackRules() {
  return [
    '- Anna palaute vain tästä tekstistä. Älä kirjoita tekstiä uudelleen äläkä ehdota uusia sanamuotoja.',
    '- Jokainen havainto on kolme riviä täsmälleen tässä muodossa:',
    'LAINAUS: kohta tekstistä sanasta sanaan, enintään 25 sanaa',
    'HUOMIO: mitä lukija tässä kokee ja miksi, yksi tai kaksi virkettä',
    'VAKAVUUS: toimii, pieni, keskisuuri tai suuri',
    '- Kirjoita VAKAVUUS: toimii, kun kohta on onnistunut. Muut arvot ovat huolia sen mukaan, kuinka paljon kohta haittaa lukijaa.',
    '- Lainaa vain <teksti>-osasta ja täsmälleen niin kuin se on kirjoitettu: samat sanat, sama järjestys, samat välimerkit. Älä lyhennä kolmella pisteellä äläkä yhdistä kahta kohtaa.',
    '- Jätä tyhjä rivi havaintojen väliin. Älä numeroi, älä käytä lihavointia, älä kirjoita johdantoa tai yhteenvetoa.',
    '- Älä anna arvosanaa tai pistemäärää.',
    '- Jos sanottavaa ei ole, vastaa vain: EI HAVAINTOJA',
    `- Enintään ${REVIEW.FEEDBACK_MAX_FINDINGS} havaintoa: ensin kaksi tai kolme, jotka toimivat, sitten huolet tärkeimmästä alkaen.`,
    '- Jos ohjeessa on rivi Tahallista, kirjoittaja kertoo siinä, mikä on tarkoituksellista. Älä pidä niitä huolina.'
  ];
}

// The author's "Tahallista / huomioi" text as one line of the instruction
function cleanNote(note) {
  return asText(note).trim().replace(/\s*[\r\n]+\s*/g, ' ').slice(0, REVIEW.NOTE_MAX_CHARS);
}

const isContinuity = (check) => !!check && check.kind === 'continuity';
const isFeedback = (check) => !!check && check.feedback === true;
// The reading feedback and Pika-arvio are always about the whole chapter
const isWholeChapter = (check) => isFeedback(check) || (!!check && check.wholeChapter === true);
// A check may ask that the model does not reason (Pika-arvio, Jatkuvuus)
const isQuiet = (check) => !!check && check.thinking === 'off';
// The slower run of the continuity check, with reasoning (Tarkista perusteellisesti)
const isThorough = (check) => !!check && check.thorough === true;
const positiveInt = (value) => (Number.isInteger(value) && value > 0 ? value : null);
// How many findings one answer may hold: the check's own limit, never over the general one
const perBatchOf = (check) => {
  const own = positiveInt(check && check.maxPerBatch);
  return own === null ? REVIEW.MAX_PER_BATCH : Math.min(own, REVIEW.MAX_PER_BATCH);
};
// How many findings the prompt of one answer asks for at most: the reading feedback's own number, else the batch's
const askedOf = (check) => (isFeedback(check) ? REVIEW.FEEDBACK_MAX_FINDINGS : perBatchOf(check));

/**
 * The task object of the context builder for one check: role and rules go to
 * the system text, the batch into <teksti>, the instruction into <ohje>.
 * The prompt is Finnish for every project language; the builder's language
 * rule decides the language of the answer.
 * @param {{check: object, note?: string, ledger?: boolean}} input ledger: for the continuity check, whether the
 *   chapters before this one hold confirmed entries of Jatkuvuuskirja (true when left out)
 * @returns {{id: 'review', role: string, rules: string[], instruction: string, payloadTag: 'teksti',
 *   payloadLabel: string, parts: string[], limits?: {summaries: number, ledger?: number}, answerTokens: number}}
 */
function buildReviewTask({ check, note, ledger } = {}) {
  const given = check || {};
  const kept = cleanNote(note);
  let instruction = `Tarkistus: ${asText(given.label)}\n${asText(given.instruction)}`;
  if (kept) instruction += `\n\nTahallista: ${kept}`;

  const task = { id: 'review', payloadTag: 'teksti', payloadLabel: 'tarkistettava teksti', instruction };

  if (isContinuity(given)) {
    // Entries added by hand in the "Mitä malli näkee" row arrive through the builder's include. The three ledger
    // parts are one block of lines in the request, each line with a short id (contextBuilder.js)
    return {
      ...task,
      role: CONTINUITY_ROLE,
      rules: continuityRules({ ledger: ledger !== false, once: !isThorough(given) }),
      parts: ['codexAlways', 'codexMentioned', 'summaries', 'ledger', 'ledgerState', 'ledgerOpen'],
      limits: { summaries: REVIEW.CONTINUITY_SUMMARY_CHARS, ledger: REVIEW.CONTINUITY_LEDGER_CHARS },
      answerTokens: REVIEW.CONTINUITY_ANSWER_TOKENS
    };
  }
  if (isFeedback(given)) {
    return {
      ...task,
      role: FEEDBACK_ROLE,
      rules: feedbackRules(),
      parts: ['style', 'brief', 'summaries'],
      limits: { summaries: REVIEW.FEEDBACK_SUMMARY_CHARS },
      answerTokens: REVIEW.FEEDBACK_ANSWER_TOKENS
    };
  }
  // A style check needs the author's rules, not the plot: summaries and
  // entries would be sent again with every batch for nothing
  return {
    ...task,
    role: MODEL_ROLE,
    rules: modelRules(given.suggest === true, perBatchOf(given)),
    parts: ['style', 'brief'],
    answerTokens: REVIEW.ANSWER_TOKENS
  };
}

/**
 * The same layout without a context builder: for tests and for running before
 * the builder is wired.
 * @returns {{system: string, messages: Array<{role: 'user', content: string}>}}
 */
function renderReviewRequest(task, payload, language = 'fi') {
  const rule = LANGUAGE_RULES[language] || LANGUAGE_RULES.fi;
  return {
    system: [task.role, rule, ...(task.rules || [])].join('\n'),
    messages: [{
      role: 'user',
      content: `<teksti>\n${asText(payload)}\n</teksti>\n\n<ohje>\n${task.instruction}\n</ohje>`
    }]
  };
}

// ---------------------------------------------------------------------------
// What is sent
// ---------------------------------------------------------------------------

/**
 * The lines of the plain text that go to the model: paragraphs and list
 * bodies. Headings, scene breaks, blank lines and > quote lines stay; a
 * selection is widened to whole lines.
 * @param {string} plainText
 * @param {{from: number, to: number}|null} range plain offsets
 * @param {object} deps needs splitBlocks and proseLines
 * @returns {Array<{n: number, from: number, to: number, text: string, kind: string}>}
 */
function selectReviewLines(plainText, range, deps) {
  return deps.proseLines(deps.splitBlocks(plainText), {
    quotes: false,
    from: range ? range.from : 0,
    to: range ? range.to : Infinity
  });
}

/**
 * Lines packed into batches. A line is never split; a line that is over the
 * limit by itself is sent alone.
 * @param {Array} lines the result of selectReviewLines
 * @param {number} maxChars
 * @param {object} deps needs batchParagraphs
 * @param {{maxLines?: number}} [options]
 * @returns {Array<{index: number, from: number, to: number, text: string, oversize: boolean}>}
 */
function planBatches(lines, maxChars, deps, options) {
  const maxLines = options && options.maxLines > 0 ? options.maxLines : REVIEW.BATCH_MAX_LINES;
  // lineOverhead 2: the blank line that joins two lines in the request
  return deps.batchParagraphs(lines, { max: maxChars, maxLines, lineOverhead: 2 }).map((batch, index) => ({
    index,
    from: batch.lines[0].from,
    to: batch.lines[batch.lines.length - 1].to,
    text: batch.lines.map(line => line.text).join('\n\n'),
    oversize: !!batch.oversize
  }));
}

/**
 * The tokens a check adds to its answer for the model's reasoning: REASONING_TOKENS,
 * or REASONING_SHARE of the prompt room the probe reports when that is less.
 * Without a reported room (a builder without a budget) the whole reserve.
 * @param {{budgetTokens?: number}} probe the request built without text, with the visible answer only
 * @returns {number}
 */
function reasoningReserve(probe, check) {
  const tokens = isQuiet(check) ? REVIEW.QUIET_REASONING_TOKENS : REVIEW.REASONING_TOKENS;
  if (!probe || !Number.isFinite(probe.budgetTokens)) return tokens;
  return Math.min(tokens, Math.floor(Math.max(0, probe.budgetTokens) * REVIEW.REASONING_SHARE));
}

// The measurement of characters per token a built request was counted with, as the context session
// reports it (Built.budget); null when the builder reports none
function measureOf(built) {
  const budget = built && built.budget;
  if (!budget || !Number.isFinite(budget.charsPerToken) || !(budget.charsPerToken > 0)) return null;
  return { charsPerToken: budget.charsPerToken, calibrated: budget.calibrated === true };
}

/**
 * Everything that is decided before the first request. The run and the
 * panel's preview both use it, so they agree.
 * @param {object} input
 * @param {object} input.check
 * @param {string} input.text raw chapter text
 * @param {{from: number, to: number}|null} input.range raw offsets; null = the whole chapter
 * @param {string} [input.note]
 * @param {(task: object, measure?: object) => object} input.build the context builder bound to project and chapter
 * @param {object} input.deps needs splitBlocks, proseLines and batchParagraphs
 * @param {string} [input.noAIMessage] the builder's sentence for a protected chapter
 * @param {boolean} [input.ledger] buildReviewTask's: the chapters before hold confirmed entries
 * @param {{charsPerToken: number, calibrated: boolean}} [input.measure] a measurement held from an earlier plan
 *   (Tarkista koko kirja: every chapter of the run is counted by the first chapter's)
 * @returns {{task: object, view: object, batches: Array, maxChars: number, measure: null|object,
 *   blocked: null|{reason: string, message: string}, message: string|null}}
 *   task.answerTokens includes the reasoning reserve (reasoningReserve): every batch is built and sent with it.
 *   measure is the characters per token the room was counted with ({ charsPerToken, calibrated }, null when
 *   the builder reports no budget): the run hands it back to the builder with every batch, so a batch that
 *   was cut to fit still fits at its turn (the client's own measurement moves with every answer).
 */
// The answer tokens a request of Tarkista perusteellisesti is first built with to read the window's whole room (a
// builder takes 0 as "not given"); see planReview
const OPEN_ANSWER_TOKENS = 1;

/**
 * The visible answer and the reasoning a batch's request may use: the plan's (answer and reasoning reserve), or for
 * Tarkista perusteellisesti all the room the model's window leaves beside the batch's prompt, never less than the
 * plan's (the request layer adds the model's Päättelyvara, and main keeps every answer within the gateway's maximum).
 * @param {{task: {answerTokens: number}, openRoom?: number}} plan @param {{totalTokens?: number}} built
 * @returns {number}
 */
function answerRoom(plan, built) {
  const planned = plan && plan.task ? plan.task.answerTokens : 0;
  if (!plan || !Number.isFinite(plan.openRoom)) return planned;
  const prompt = built && Number.isFinite(built.totalTokens) ? built.totalTokens : 0;
  return Math.max(planned, Math.floor(plan.openRoom - prompt));
}

function planReview({ check, text, range = null, note = '', build, deps, noAIMessage, ledger, measure } = {}) {
  const view = plainView(text);
  const base = buildReviewTask({ check, note, ledger });
  const plan = { task: base, view, batches: [], maxChars: 0, measure: null, blocked: null, message: null };

  // The reading feedback and Pika-arvio are always about the whole chapter
  const plainRange = range && !isWholeChapter(check)
    ? { from: view.toPlain(range.from), to: view.toPlain(range.to) }
    : null;
  const lines = selectReviewLines(view.text, plainRange, deps);
  if (lines.length === 0) {
    plan.blocked = { reason: 'empty', message: 'Tarkistettavaa tekstiä ei ole.' };
    return plan;
  }

  // Built once without the text: what is left of the window is the room for it
  const probe = (measure ? build({ ...base, payload: '' }, measure) : build({ ...base, payload: '' })) || {};
  if (probe.blocked === 'noAI') {
    plan.blocked = { reason: 'noAI', message: noAIMessage || NO_AI_MESSAGE };
    return plan;
  }
  if (probe.blocked === 'no-chapter') {
    plan.blocked = { reason: 'no-chapter', message: NO_CHAPTER_MESSAGE };
    return plan;
  }

  // The reasoning reserve comes out of the same room. Every batch is built and
  // sent with it; the room is counted without the builder's uncalibrated
  // margin on the reserve, so the plan errs on the small side.
  const reserve = reasoningReserve(probe, check);
  plan.task = { ...base, answerTokens: base.answerTokens + reserve };
  plan.measure = measureOf(probe) || measure || null;

  // Tarkista perusteellisesti has no answer limit of its own (the owner, 30 Nov 2026: the limit of about 14 000 tokens
  // removed): its answer may use all of the model's window that its prompt leaves. The room a prompt has when the answer
  // reserves nothing is read here; each batch's request takes that room less the batch's own prompt (answerRoom). The
  // batches are planned as before, so that a batch still fits beside a long reasoning
  if (isThorough(check)) {
    const openTask = { ...base, payload: '', answerTokens: OPEN_ANSWER_TOKENS };
    const open = (plan.measure ? build(openTask, plan.measure) : build(openTask)) || {};
    if (Number.isFinite(open.budgetTokens) && open.budgetTokens > 0) plan.openRoom = open.budgetTokens;
  }

  const hasBudget = Number.isFinite(probe.budgetTokens) && probe.budgetTokens > 0
    && Number.isFinite(probe.charsPerToken) && probe.charsPerToken > 0;
  const used = Number.isFinite(probe.totalChars) ? probe.totalChars : 0;
  const available = hasBudget ? Math.floor((probe.budgetTokens - reserve) * probe.charsPerToken) - used - 40 : Infinity;

  if (isFeedback(check)) {
    plan.maxChars = clamp(available, REVIEW.BATCH_MIN_CHARS, REVIEW.FEEDBACK_BATCH_MAX_CHARS);
    // No line limit either: a chapter that fits goes out in one request
    plan.batches = planBatches(lines, plan.maxChars, deps, { maxLines: lines.length });
    if (plan.batches.length > 1) {
      plan.message = `Luku ei mahtunut yhteen pyyntöön. Palaute on annettu ${plan.batches.length} osassa, eikä malli nähnyt lukua kokonaisena.`;
    }
    return plan;
  }
  if (isContinuity(check)) {
    // The other half of the room is for the entries the batch mentions
    plan.maxChars = clamp(hasBudget ? Math.floor(available / 2) : Infinity, REVIEW.BATCH_MIN_CHARS, REVIEW.CONTINUITY_BATCH_MAX_CHARS);
  } else {
    plan.maxChars = clamp(available, REVIEW.BATCH_MIN_CHARS, REVIEW.BATCH_MAX_CHARS);
  }
  plan.batches = planBatches(lines, plan.maxChars, deps);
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
// Longest first, so that KORJAUSEHDOTUS is not read as KORJAUS
const LABEL_NAMES = alternation(Array.from(FIELD_OF.keys()).sort((a, b) => b.length - a.length));

// Groups: 1 decoration in front of the label, 2 the label, 3 decoration
// before the colon, 4 decoration after it, 5 the value
const LABEL_LINE = new RegExp(
  '^\\s*(?:(?:[-*•+]|\\d{1,3}[.)])\\s+)?(?:#{1,6}\\s+)?([*_`]{0,3})\\s*(' + LABEL_NAMES
    + ')\\s*([*_`]{0,3})\\s*[:：]\\s*([*_`]{0,3})\\s*(.*)$',
  'iu'
);
const NONE_LINE = new RegExp(`^[\\s\\p{P}\\p{S}]*(?:${alternation(NONE_MARKERS)})[\\s\\p{P}\\p{S}]*$`, 'iu');
const NO_SUGGESTION = /^(?:[-–—‐]+|ei ehdotusta|ei muutosta|ei korjausta|n\/a|none|no suggestion)\.?$/iu;
const FENCE_LINE = /^\s*(?:```|~~~)[\w-]*\s*$/;
const THINK_BLOCK = /^\s*<(think|thinking|reasoning)>[\s\S]*?<\/\1>\s*/i;
const THINK_OPEN = /^\s*<(?:think|thinking|reasoning)>/i;

// The request layer removes reasoning in the main process; this is the second line
function stripReasoning(text) {
  let rest = text;
  while (THINK_BLOCK.test(rest)) rest = rest.replace(THINK_BLOCK, '');
  // A block that never closes: the answer was cut inside the reasoning
  return THINK_OPEN.test(rest) ? '' : rest;
}

// The first word of a VAKAVUUS value, as one of the four levels
function readSeverity(value) {
  const first = asText(value).trim().split(/\s+/)[0] || '';
  const word = first.toLowerCase().replace(/^[^\p{L}\p{N}]+/u, '').replace(/[^\p{L}\p{N}]+$/u, '');
  if (!word) return null;
  for (const [level, words] of Object.entries(SEVERITY_WORDS)) {
    if (words.includes(word)) return level;
  }
  return null;
}

const oneLine = (value) => value.replace(/\s*\n\s*/g, ' ').trim();

/**
 * Read a model's answer as findings. The fields may come in any order and any
 * of them may be missing; a value may start with a dialogue dash and may
 * contain colons. Wrapping quotation marks are kept: they may be the text itself.
 * @param {string} responseText
 * @param {{max?: number}} [options]
 * @returns {{
 *   findings: Array<{quote: string, note: string, suggestion: string|null, compare: string|null,
 *     source: string|null, severity: 'works'|'low'|'medium'|'high'|null, complete: boolean}>,
 *   none: boolean, stray: number, extra: number, format: 'ok'|'empty'|'unparsed'
 * }}
 */
function parseFindings(responseText, options) {
  const max = options && options.max > 0 ? options.max : REVIEW.MAX_PARSED;
  const out = { findings: [], none: false, stray: 0, extra: 0, format: 'ok' };

  const text = stripReasoning(asText(responseText).replace(/\r\n?/g, '\n'));
  if (!text.trim()) {
    out.format = 'empty';
    return out;
  }

  const all = [];
  let current = null;
  let field = null;
  const start = () => {
    current = { values: {} };
    all.push(current);
  };

  for (const line of text.split('\n')) {
    if (FENCE_LINE.test(line)) {
      field = null;
      continue;
    }

    const match = LABEL_LINE.exec(line);
    if (match) {
      const name = FIELD_OF.get(match[2].toUpperCase().replace(/\s+/g, ' '));
      let value = match[5].trim();
      // **LAINAUS: x**: the decoration opened in front of the label closes at
      // the end of the line. Left in, it would be proposed as new text.
      if (match[1] && !match[3] && !match[4] && value.endsWith(match[1])) {
        value = value.slice(0, -match[1].length).trim();
      }

      // A second quote or note starts the next finding; any other repeated field is noise
      if (!current) start();
      else if ((name === 'quote' || name === 'note') && name in current.values) start();
      if (name in current.values) {
        out.stray += 1;
        field = null;
        continue;
      }
      current.values[name] = value;
      field = name;
      continue;
    }

    if (!line.trim()) {
      // A blank line ends the field, not the finding
      field = null;
      continue;
    }
    if (NONE_LINE.test(line)) {
      out.none = true;
      field = null;
      continue;
    }
    if (current && field) {
      current.values[field] += (current.values[field] ? '\n' : '') + line.trim();
      continue;
    }
    // Preamble, summary
    out.stray += 1;
  }

  for (const { values } of all) {
    const quote = asText(values.quote).trim();
    const note = oneLine(asText(values.note));
    let suggestion = asText(values.suggestion).trim();
    if (!suggestion || suggestion === quote || NO_SUGGESTION.test(suggestion)) suggestion = null;
    const compare = asText(values.compare).trim() || null;
    const source = oneLine(asText(values.source)) || null;
    const severity = 'severity' in values ? readSeverity(values.severity) : null;

    if (!quote && !note) {
      out.stray += 1;
      continue;
    }
    if (out.findings.length >= max) {
      out.extra += 1;
      continue;
    }
    out.findings.push({ quote, note, suggestion, compare, source, severity, complete: quote !== '' && note !== '' });
  }

  // Text came back and nothing in it could be read: that is a failed call
  if (out.findings.length === 0 && !out.none) out.format = 'unparsed';
  return out;
}

// ---------------------------------------------------------------------------
// Judging one answer
// ---------------------------------------------------------------------------

/**
 * Where the row after the `max`th begins in a streamed answer, or -1 while the answer has no more than `max` rows (ruling
 * 4.4 of amendment A13: the quick Jatkuvuus run stops reading after the twelfth complete row, since no more cards are
 * shown of one answer; a clean chapter's first answer once ran to 25 rows and its limit). A row begins as parseFindings
 * begins one: at a quote or note label when the row before already has that field. The offset is that line's start, so
 * the text before it holds `max` whole rows. An answer that opens with reasoning is never cut here.
 * With `counts`, only the whole rows it accepts count toward `max` (fix round 1 of the P11 follow-up 2, review C-08: a row
 * the pass drops by its own words, one that denies itself or says it repeats another, would otherwise take the place of
 * a row past the twelfth that fills a card).
 * @param {string} responseText the answer so far
 * @param {number} max rows to keep
 * @param {(finding: object) => boolean} [counts] a whole row as parseFindings reads it: does it count
 * @returns {number}
 */
function answerRowsEnd(responseText, max, counts) {
  const text = asText(responseText);
  const limit = positiveInt(max);
  if (limit === null || THINK_OPEN.test(text)) return -1;
  const counted = typeof counts === 'function' ? counts : null;
  // Does the whole row text.slice(from, to) count
  const countsRow = (from, to) => {
    if (!counted) return true;
    const row = parseFindings(text.slice(from, to), { max: 1 }).findings[0];
    return !!row && counted(row) === true;
  };
  let rows = 0;
  let fields = null;
  let rowStart = -1;
  let at = 0;
  for (const line of text.split('\n')) {
    const start = at;
    at += line.length + 1;
    const match = FENCE_LINE.test(line) ? null : LABEL_LINE.exec(line.replace(/\r$/, ''));
    if (!match) continue;
    const name = FIELD_OF.get(match[2].toUpperCase().replace(/\s+/g, ' '));
    if (fields === null || ((name === 'quote' || name === 'note') && fields.has(name))) {
      // The row before is whole now that the next one begins
      if (rowStart >= 0 && countsRow(rowStart, start)) rows += 1;
      if (rows >= limit) return start;
      rowStart = start;
      fields = new Set();
    }
    fields.add(name);
  }
  return -1;
}

const verdict = (status, reason, message, fatal = false) => ({ status, reason, message, fatal });

/**
 * What one answer is worth. The first matching row wins.
 * @param {object} result the request layer's result
 * @param {object} parsed the result of parseFindings for its text
 * @returns {{status: 'ok'|'truncated'|'failed'|'stopped', reason: string|null, message: string|null, fatal: boolean}}
 */
function judgeBatch(result, parsed) {
  const given = result || {};
  const format = parsed ? parsed.format : 'empty';

  if (given.cancelled) return verdict('stopped', 'cancelled', null);
  if (given.ok === false) {
    const code = given.error && given.error.code ? String(given.error.code) : 'error';
    const message = given.error && given.error.message ? String(given.error.message) : 'Pyyntö epäonnistui.';
    return verdict('failed', code, message, REVIEW.FATAL_CODES.includes(code));
  }
  if (given.refused) return verdict('failed', 'refusal', 'Malli kieltäytyi tehtävästä.');
  if (given.promptTruncated) {
    return verdict('failed', 'prompt-truncated', 'Malli ei nähnyt koko tekstiä. Pienennä kontekstia tai tarkista mallin ikkunan koko tietopaneelin Tekoäly-välilehdeltä.');
  }
  if (format === 'empty' && given.truncated && given.sawThinking) {
    return verdict('failed', 'reasoning-exhausted', 'Mallin päättely käytti koko vastausrajan. Suurenna mallin päättelyvaraa tietopaneelin Tekoäly-välilehdellä.');
  }
  if (format === 'empty') return verdict('failed', 'empty', 'Malli palautti tyhjän vastauksen.');
  if (format === 'unparsed') {
    return verdict('failed', 'unparsed', 'Mallin vastausta ei voitu tulkita. Se ei ollut pyydetyssä muodossa.');
  }
  // A cut list of findings cannot damage the text; the caller drops a last
  // finding that was cut mid-way. What follows for the run (Havaintoja voi
  // puuttua.) is said once, by the run's own line (findings.js describeRun).
  if (given.truncated) return verdict('truncated', 'max-tokens', 'Vastaus katkesi kesken.');
  return verdict('ok', null, null);
}

// ---------------------------------------------------------------------------
// Anchoring
// ---------------------------------------------------------------------------

const GAP = /\s*(?:\[\s*(?:\.{3}|…)\s*\]|\(\s*(?:\.{3}|…)\s*\)|\.{3,}|…)\s*/u;
const LEADING_ELLIPSIS = /^(?:\.{3,}|…)\s*/u;
const TRAILING_ELLIPSIS = /\s*(?:\.{3,}|…)$/u;

const isFirm = (hit) => !!hit && (hit.method === 'exact' || hit.method === 'normalized');
const wordsOf = (text) => text.trim().split(/\s+/).filter(Boolean);

/**
 * Find a model's quote in a text. A hit that is not word for word is marked
 * approximate: a shortened middle (gap), a changed beginning (tail) or only
 * the beginning (prefix).
 * @param {string} text
 * @param {string} quote
 * @param {{from?: number, to?: number, near?: number}} options limit and steer the search as in locateQuote
 * @param {object} deps needs locateQuote
 * @returns {{from: number, to: number, approx: boolean, method: string}|null}
 */
function anchorQuote(text, quote, options, deps) {
  const scope = options || {};
  const wanted = asText(quote).trim();
  if (wanted.length < REVIEW.MIN_QUOTE_CHARS) return null;

  const hit = deps.locateQuote(text, wanted, scope);
  if (isFirm(hit)) return { from: hit.from, to: hit.to, approx: false, method: hit.method };

  // "alku … loppu": the model shortened the middle
  const inner = wanted.replace(LEADING_ELLIPSIS, '').replace(TRAILING_ELLIPSIS, '');
  const parts = inner.split(GAP).map(part => part.trim()).filter(part => part.length >= REVIEW.MIN_QUOTE_CHARS);
  if (parts.length >= 2) {
    const head = deps.locateQuote(text, parts[0], scope);
    if (isFirm(head)) {
      const limit = Number.isFinite(scope.to) ? scope.to : asText(text).length;
      const tail = deps.locateQuote(text, parts[parts.length - 1], {
        from: head.to,
        to: Math.min(limit, head.to + REVIEW.GAP_MAX_CHARS)
      });
      if (isFirm(tail)) return { from: head.from, to: tail.to, approx: true, method: 'gap' };
      return { from: head.from, to: head.to, approx: true, method: 'gap' };
    }
  }

  // A changed beginning: seen with a character's name where the text has "Hän"
  const words = wordsOf(wanted);
  for (let drop = 1; drop <= REVIEW.TAIL_MAX_DROP && words.length - drop >= REVIEW.TAIL_MIN_WORDS; drop++) {
    const tail = deps.locateQuote(text, words.slice(drop).join(' '), scope);
    if (isFirm(tail)) return { from: tail.from, to: tail.to, approx: true, method: 'tail' };
  }

  if (hit) return { from: hit.from, to: hit.to, approx: true, method: 'prefix' };
  return null;
}

const refKey = (ref) => (ref ? `${ref.kind}:${ref.id}` : '');

// The quote and note of a finding as one comparable key
const sameSaying = (quote, note) => [quote, note].map(part => asText(part).replace(/\s+/g, ' ').trim().toLowerCase()).join('\n');

// The first exact or normalized occurrence of the quote in the batch whose
// range is still free: first after the hit, then from the batch start up to it.
function freeOccurrence(view, quote, hit, batch, taken, deps) {
  for (const [low, high] of [[hit.to, batch.to], [batch.from, hit.from]]) {
    let cursor = low;
    while (cursor < high) {
      const next = anchorQuote(view.text, quote, { from: cursor, to: high, near: cursor }, deps);
      if (!next || next.approx || next.from < cursor || next.to <= cursor) break;
      const range = view.rawRange(next.from, next.to);
      if (!taken(range)) return { hit: next, range };
      cursor = next.to;
    }
  }
  return null;
}

/**
 * Place the findings of one answer in the chapter. The search never leaves
 * the batch: the model read nothing else. A finding without a place is kept.
 * @param {object} parsed the result of parseFindings
 * @param {{raw: string, view: object, batch: object, sources?: Array, ledger?: Array}} ctx sources (contextSources)
 *   and ledger (ledgerSources) only for the continuity check
 * @param {object} deps needs locateQuote, and splitSentences for the continuity check
 * @returns {{drafts: Array<object>, unlocated: number, duplicates: number}}
 */
function anchorFindings(parsed, ctx, deps) {
  const { raw, view, batch } = ctx;
  const continuity = Array.isArray(ctx.sources);
  const entries = Array.isArray(ctx.ledger) ? ctx.ledger : [];
  const drafts = [];
  const taken = [];
  let unlocated = 0;
  let duplicates = 0;
  let near = batch.from;

  const isTaken = (range, key) => taken.some(used => used.from === range.from && used.to === range.to && used.key === key);

  for (const finding of parsed && Array.isArray(parsed.findings) ? parsed.findings : []) {
    let quote = finding.quote;
    let compare = finding.compare;
    const scope = () => ({ from: batch.from, to: batch.to, near });
    let hit = anchorQuote(view.text, quote, scope(), deps);

    // Seen: a model wrote the passage of the text under VERTAA and the background under LAINAUS
    if (!hit && continuity && compare) {
      const other = anchorQuote(view.text, compare, scope(), deps);
      if (other && !other.approx && [...ctx.sources, ...entries].some(source => anchorQuote(source.text, quote, {}, deps))) {
        [quote, compare] = [compare, quote];
        hit = other;
      }
    }

    // An entry of Jatkuvuuskirja named by its id is the source, as it is stored; only otherwise is the second
    // passage looked for in what was sent
    const ref = continuity
      ? ledgerReference(finding, entries, view.text) || anchorReference({ ...finding, quote, compare }, ctx.sources, deps)
      : null;
    const draft = {
      quote,
      modelQuote: null,
      from: null,
      to: null,
      located: false,
      approx: false,
      before: '',
      after: '',
      // The short ids of the request mean nothing outside it: the note names the entries instead
      note: continuity ? nameEntries(finding.note, entries, view.text) : finding.note,
      suggestion: finding.suggestion,
      ref,
      severity: finding.severity == null ? null : finding.severity
    };

    if (!hit) {
      unlocated += 1;
      drafts.push(draft);
      continue;
    }

    let range = view.rawRange(hit.from, hit.to);
    const key = refKey(ref);
    const said = sameSaying(quote, finding.note);
    // A model that repeats a finding word for word means the same place:
    // moving the copy onto another passage would mark text it never read.
    const repeated = isTaken(range, key) && taken.some(used => used.key === key && used.said === said);
    // Words that repeat in the batch: locateQuote prefers the place nearest
    // to the last finding, which is that finding's own place. A different
    // finding with the same words belongs to a free place, which can lie
    // after it or, when the model did not quote in reading order, before it.
    if (!repeated && !hit.approx && isTaken(range, key)) {
      const free = freeOccurrence(view, quote, hit, batch, (other) => isTaken(other, key), deps);
      if (free) ({ hit, range } = free);
    }
    // The same passage against the same source twice is one finding. In a continuity check so is a passage
    // inside another one against the same known source (seen 29 Nov 2026: four words of a sentence, then the
    // whole sentence, both against one entry): the first stands
    const within = (a, b) => a.from <= b.from && b.to <= a.to;
    const sameAgain = continuity && !!ref && !!ref.id
      && taken.some(used => used.key === key && (within(used, range) || within(range, used)));
    if (isTaken(range, key) || sameAgain) {
      duplicates += 1;
      continue;
    }
    taken.push({ from: range.from, to: range.to, key, said });
    near = hit.from;

    draft.from = range.from;
    draft.to = range.to;
    draft.located = true;
    draft.approx = hit.approx;
    draft.quote = raw.slice(range.from, range.to);
    draft.modelQuote = hit.approx ? quote : null;
    draft.before = raw.slice(Math.max(0, range.from - REVIEW.CONTEXT_CHARS), range.from);
    draft.after = raw.slice(range.to, range.to + REVIEW.CONTEXT_CHARS);
    drafts.push(draft);
  }

  return { drafts, unlocated, duplicates };
}

// ---------------------------------------------------------------------------
// Continuity sources
// ---------------------------------------------------------------------------

const SOURCE_PARTS = ['codexAlways', 'codexMentioned', 'codexManual', 'summaries'];
const SUMMARY_SEPARATOR = ' – ';

// The texts of a part's items. The builder gives them; an older shape gives
// only lengths, and then the part's text is cut by them. Lengths that do not
// add up give nothing: no guessing.
function itemTexts(part, items) {
  if (items.every(item => item && typeof item.text === 'string')) return items.map(item => item.text);

  const whole = asText(part.text);
  const texts = [];
  let pos = 0;
  for (let i = 0; i < items.length; i++) {
    const chars = items[i] ? items[i].chars : NaN;
    if (!Number.isInteger(chars) || chars < 0 || pos + chars > whole.length) return null;
    texts.push(whole.slice(pos, pos + chars));
    pos += chars;
    if (i < items.length - 1) {
      if (whole[pos] !== '\n') return null;
      pos += 1;
    }
  }
  return pos === whole.length ? texts : null;
}

/**
 * The entries and summaries a built request carries, each as the model saw it.
 * @param {object} built the context builder's result
 * @returns {Array<{key: string, kind: 'codex'|'summary', id: string, label: string, text: string}>}
 */
function contextSources(built) {
  const parts = built && Array.isArray(built.parts) ? built.parts : [];
  const sources = [];
  const seen = new Set();

  for (const id of SOURCE_PARTS) {
    const part = parts.find(candidate => candidate && candidate.id === id);
    if (!part || (part.state !== 'sent' && part.state !== 'cut')) continue;
    const items = Array.isArray(part.items) ? part.items : [];
    const texts = itemTexts(part, items);
    if (!texts) continue;

    items.forEach((item, index) => {
      const key = asText(item.key);
      const kind = key.startsWith('codex:') ? 'codex' : key.startsWith('summary:') ? 'summary' : null;
      const text = texts[index];
      if (!kind || !text || seen.has(key)) return;
      seen.add(key);

      let label = asText(item.label).trim();
      if (kind === 'summary') {
        // "Luku 2: Matka – …": the part before the dash names the chapter
        const cut = text.indexOf(SUMMARY_SEPARATOR);
        if (cut > 0) label = text.slice(0, cut);
        else if (!label) label = text;
      }
      sources.push({ key, kind, id: key.slice(key.indexOf(':') + 1), label, text });
    });
  }
  return sources;
}

const LEDGER_SOURCE_PARTS = ['ledger', 'ledgerState', 'ledgerOpen'];
// A chapter number as chapterTimes.chapterNumbers gives it: a whole number, or text such as '2.1' for a chapter under
// another (the rule of chapterTimes.isChapterNumber; this file loads nothing but plainView)
const isChapterNumber = (value) => (Number.isInteger(value) && value > 0)
  || (typeof value === 'string' && /^[1-9]\d{0,3}(?:\.\d{1,4})*$/.test(value));

/**
 * The entries of Jatkuvuuskirja a built request carries, each with its short id as the model saw it.
 * @param {object} built the context builder's result
 * @returns {Array<{key: string, id: string, chapterId: string, number: number, title: string, label: string,
 *   name: string, quote: string, located: boolean, text: string}>} key: K12; id and chapterId: the stored entry's;
 *   label: its chapter as the card names it; name: the entry in a few words (Luku 2 · Tila · Anna Virta);
 *   quote and located: the entry's own quote and whether it stands in its chapter; text: the line that was sent
 */
function ledgerSources(built) {
  const parts = built && Array.isArray(built.parts) ? built.parts : [];
  const sources = [];
  const seen = new Set();
  for (const id of LEDGER_SOURCE_PARTS) {
    const part = parts.find(candidate => candidate && candidate.id === id);
    if (!part || (part.state !== 'sent' && part.state !== 'cut')) continue;
    for (const item of Array.isArray(part.items) ? part.items : []) {
      const entry = item && item.ledger;
      if (!entry || typeof entry.key !== 'string' || !entry.key || typeof entry.id !== 'string' || seen.has(entry.key)) continue;
      seen.add(entry.key);
      const title = asText(entry.title).trim();
      // A whole number, or a nested chapter's text number (2.1: chapterTimes.chapterNumbers)
      const number = isChapterNumber(entry.number) ? entry.number : null;
      sources.push({
        key: entry.key.toUpperCase(),
        id: entry.id,
        chapterId: entry.chapterId,
        number,
        title,
        label: number === null ? title : (title ? `Luku ${number}: ${title}` : `Luku ${number}`),
        // What a note calls the entry in place of its short id: its chapter, kind and subject
        name: asText(entry.name).trim(),
        quote: asText(entry.quote),
        located: entry.located === true,
        text: asText(item.text)
      });
    }
  }
  return sources;
}

// A short id of an entry in a model's LÄHDE line: K12, k12, K 12; several may stand there
const LEDGER_ID = /(?<![\p{L}\p{N}])K\s?(\d{1,4})(?![\p{L}\p{N}])/giu;

/**
 * The reference of a continuity finding whose LÄHDE names entries of Jatkuvuuskirja by their short ids. It is
 * built from the entries as they were sent (the stored quote and chapter), never from the model's VERTAA text:
 * a model often writes the entry's sentence and its quote together there. The first id is the reference;
 * further ids, and ids the note names, are listed in `also`. An id that was not sent is not a source.
 * @param {{source: string|null, note?: string}} finding
 * @param {Array} entries the result of ledgerSources
 * @returns {{kind: 'ledger', id: string, chapterId: string, label: string, quote: string, located: boolean,
 *   also?: Array<{id: string, chapterId: string, label: string, quote: string, located: boolean}>}|null}
 */
function ledgerReference(finding, entries, manuscript) {
  const list = Array.isArray(entries) ? entries : [];
  if (list.length === 0) return null;
  const found = [];
  const add = (entry) => {
    if (entry && !found.includes(entry)) found.push(entry);
  };
  // LÄHDE first: a field of ids, in any of the model's spellings
  const named = asText(finding && finding.source);
  LEDGER_ID.lastIndex = 0;
  let match;
  while ((match = LEDGER_ID.exec(named)) !== null) add(list.find(candidate => candidate.key === `K${Number(match[1])}`));
  // Then the ids the note itself names (seen: LÄHDE named one entry and HUOMIO held the finding against two others,
  // "K15/K16 mukaan …"): they are entries the finding rests on too, and the card shows them. Only a token the note
  // rule reads as an id: one it leaves as words (Huone K1, k12) is no source either (fix round 1 of the P11
  // follow-up 1, review A-01)
  const note = asText(finding && finding.note);
  for (const hit of note.matchAll(NOTE_ID)) add(noteEntry(note, list, hit[0], hit[1], hit[2], hit.index, manuscript, hit[4]));
  if (found.length === 0) return null;
  const shaped = (entry) => ({ id: entry.id, chapterId: entry.chapterId, label: entry.label, quote: entry.quote, located: entry.located });
  const ref = { kind: 'ledger', ...shaped(found[0]) };
  if (found.length > 1) ref.also = found.slice(1).map(shaped);
  return ref;
}

// The word kirjaus in the case a model's id carries (K23:n → kirjauksen); an id without an ending before one of
// these words is read in the genitive (K15 mukaan → kirjauksen … mukaan)
const ENTRY_WORD = Object.freeze({
  '': 'kirjaus', n: 'kirjauksen', a: 'kirjausta', ta: 'kirjausta', ssa: 'kirjauksessa', sta: 'kirjauksesta',
  een: 'kirjaukseen', lla: 'kirjauksella', lta: 'kirjaukselta', lle: 'kirjaukselle'
});
const NOTE_ID = /(\p{L}+\s+)?(?<![\p{L}\p{N}])K\s?(\d{1,4})(?::(\p{L}{1,3}))?(?![\p{L}\p{N}])(?=((?:\s*(?:[/,]|ja|tai|sekä)\s*K\s?\d{1,4}(?::\p{L}{1,3})?)*\s+(?:mukaan|kanssa|perusteella|mukaisesti|vastaisesti|vastainen|nojalla)(?![\p{L}]))?)/giu;

// Abbreviations whose full stop ends no sentence (Ks. K5:n kanssa → Ks. kirjauksen (…) kanssa; the lead's close of
// the P11 follow-up 1)
const ABBREVIATION_STOP = /(?<![\p{L}\p{N}])(?:ks|vrt|esim|mm|ns|nk|ts|n|klo)\.\s*$/iu;
// The text before `offset` ends where a note or a sentence begins; a closing quote or bracket may follow the stop
// (Anna lähti.” Vertaa K5)
const opensSentence = (text, offset) => {
  const head = asText(text).slice(0, offset);
  return /(?:^|[.!?][”"’»)\]]*\s*)$/u.test(head) && !ABBREVIATION_STOP.test(head);
};
// A clause begins there too: after a colon, a semicolon, a dash or an opening bracket or quote. A word with a capital
// there is the clause's own, as at a sentence's start (Ristiriita: Vertaa K5; (Vertaa K3.): the lead's close of the
// P11 follow-up 1, verifier's N-1). Only the name test reads this; a word that replaces an id is capitalised only
// where a sentence begins (opensSentence)
const opensClause = (text, offset) => opensSentence(text, offset)
  || /(?:[:;(\[«”"]|\s[-–—])\s*$/u.test(asText(text).slice(0, offset));
const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// An id that stands alone between brackets: (K3), [K3] (the final review, S3-F13). A token after a word in the same
// brackets, "(Talo K12)", is not alone: A13's accepted limit reads it as before
const BRACKET_PAIRS = Object.freeze({ '(': ')', '[': ']' });
const aloneInBrackets = (text, offset, length) => {
  const open = offset > 0 ? text[offset - 1] : '';
  return Object.prototype.hasOwnProperty.call(BRACKET_PAIRS, open) && text[offset + length] === BRACKET_PAIRS[open];
};
// A form of the word kirjaus right before the id, across a colon or an opening quotation mark (kirjaus: K3, kirjauksen
// ”K3”): the replacement does not write the word again (the final review, S3-F13). An id alone in brackets is
// aloneInBrackets' case
const ENTRY_WORD_BEFORE = /(?<![\p{L}\p{N}])kirjau\p{L}*[ \t]*[:«”"'’]?[ \t]*$/iu;

/**
 * The sent entry a token NOTE_ID matched in a note stands for, or null when the token is not an id of the request.
 * Only what is written as the request wrote it is an id: a sent id with a capital K (k12 is a word of the text), and
 * not a token that is part of a name of the manuscript (Huone K1, Talo K2: the verifier of stage P5, note 6). A
 * token after a word with a capital that is not kirjaus is such a name when the manuscript or a sent entry holds the
 * two together, or when that word stands inside a sentence; a word that opens the note or a sentence is the
 * sentence's own (Ristiriidassa K2:n kanssa, Vertaa K5, Kuten K5 kertoo: fix round 1 of the P11 follow-up 1, C-02).
 * nameEntries and ledgerReference read a note through this, so a token left as words is no source either (A-01).
 * A word that opens a clause (after a colon, a semicolon, a bracket) is the clause's own as well, and a token that a
 * postposition of NOTE_ID follows is an id (Pekan K3 mukaan: the entry on Pekka; the lead's close, verifier's N-1).
 * @param {string} [postposition] NOTE_ID's fourth group: defined when mukaan, kanssa … follows the token
 * @returns {object|null}
 */
function noteEntry(text, list, whole, before, digits, offset, manuscript, postposition) {
  const entry = list.find(candidate => candidate.key === `K${Number(digits)}`);
  if (!entry) return null;
  const token = before ? whole.slice(before.length) : whole;
  if (!token.startsWith('K')) return null;
  if (!before || !/^\p{Lu}/u.test(before) || /^kirjau/iu.test(before)) return entry;
  const pair = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(before.trim())}\\s+K\\s?${Number(digits)}(?![\\p{N}])`, 'u');
  const written = [asText(manuscript), ...list.map(candidate => `${asText(candidate.quote)}\n${asText(candidate.text)}`)];
  if (written.some(place => pair.test(place))) return null;
  if (postposition !== undefined) return entry;
  return opensClause(text, offset) ? entry : null;
}

/**
 * A note without the short ids of the request. The ids (K12) exist only inside one request and mean nothing to
 * the author, and a model writes them into HUOMIO all the same ("… ristiriidassa K23:n kanssa"). An id that
 * was sent is replaced by the word kirjaus and the entry's name ("… ristiriidassa kirjauksen (Luku 2 · Tila ·
 * Anna) kanssa"); an id alone in brackets by the name inside them ("(K3)" → "(Luku 1 · Fakta · Marketta Lind)"),
 * and an id after a form of kirjaus by the bracketed name alone (the final review, S3-F13); an id that was not sent,
 * and a token that is part of a name (noteEntry), are left as written.
 * @param {string} note
 * @param {Array} entries the result of ledgerSources
 * @param {string} [manuscript] the text the request was about: a name written there (Huone K1) is not an id
 * @returns {string}
 */
function nameEntries(note, entries, manuscript) {
  const list = Array.isArray(entries) ? entries : [];
  const text = asText(note);
  if (list.length === 0 || !text) return text;
  return text.replace(NOTE_ID, (whole, before, digits, ending, genitive, offset) => {
    const entry = noteEntry(text, list, whole, before, digits, offset, manuscript, genitive);
    if (!entry) return whole;
    const label = entry.name || entry.label;
    const name = `(${label})`;
    // An id alone in its brackets: the label takes its place inside them, without the word kirjaus (the final review,
    // S3-F13: "Ks. kirjauksen (K3) mukaan" read "Ks. kirjauksen (kirjaus (Luku 1 · …)) mukaan")
    if (!before && aloneInBrackets(text, offset, whole.length)) return label;
    // "Kirjauksen K12 mukaan": the word is there already
    if (before && /^kirjau/iu.test(before)) return `${before}${name}`;
    // "kirjaus: K12", "kirjauksen ”K12”": the word stands before the id across a colon or an opening mark (S3-F13)
    if (!before && ENTRY_WORD_BEFORE.test(text.slice(0, offset))) return name;
    // K1:ssä and K10:ssa are the same case: the vowel follows the number as it is read aloud
    const known = ending ? ENTRY_WORD[ending.toLowerCase().replace(/ä/g, 'a')] : null;
    const form = known || (genitive !== undefined ? ENTRY_WORD.n : ENTRY_WORD['']);
    // The id opened the note or a sentence: so does the word
    const opens = !before && opensSentence(text, offset);
    return `${before || ''}${opens ? form.charAt(0).toUpperCase() + form.slice(1) : form} ${name}`;
  });
}

/**
 * The source a model named under LÄHDE: "Luku 2", "luku 2: Matka", "Luku 2.1" (a chapter under another, ruling 4.1
 * of amendment A13), "Liisa Koskela", "tarinakansio: Mökki (paikka)". "Luku 2" is never the summary of chapter 2.1,
 * nor "Luku 2.1" that of chapter 2.
 * @returns {object|null}
 */
function resolveSource(label, sources) {
  const named = asText(label).trim();
  const list = Array.isArray(sources) ? sources : [];
  if (!named) return null;

  const chapter = /Luku\s+(\d{1,4}(?:\.\d{1,4})*)(?!\d|\.\d)/i.exec(named);
  if (chapter) {
    const start = new RegExp(`^Luku\\s+${chapter[1].replace(/\./g, '\\.')}(?!\\d|\\.\\d)`, 'i');
    const summary = list.find(source => source.kind === 'summary' && start.test(source.text));
    if (summary) return summary;
  }

  // The longest name first: "Liisa Koskela" before "Liisa"
  const folded = named.toLowerCase();
  return list
    .filter(source => source.kind === 'codex' && source.label)
    .sort((a, b) => b.label.length - a.label.length)
    .find(source => folded.includes(source.label.toLowerCase())) || null;
}

/**
 * Find the second passage of a continuity finding in what was sent. Both
 * passages are always shown; `located` says whether this one was found.
 * @param {{compare: string|null, source: string|null}} finding
 * @param {Array} sources the result of contextSources
 * @param {object} deps needs locateQuote and splitSentences
 * @returns {{kind: 'codex'|'summary'|null, id: string|null, label: string, quote: string, located: boolean}}
 */
function anchorReference(finding, sources, deps) {
  const list = Array.isArray(sources) ? sources : [];
  const compare = asText(finding && finding.compare).trim();
  const named = resolveSource(finding && finding.source, list);
  // The named source first, then all the others in order
  const order = named ? [named, ...list.filter(source => source !== named)] : list;
  const found = (source, hit) => ({
    kind: source.kind,
    id: source.id,
    label: source.label,
    quote: source.text.slice(hit.from, hit.to),
    located: true
  });

  if (compare) {
    let loose = null;
    for (const source of order) {
      const hit = anchorQuote(source.text, compare, {}, deps);
      if (hit && !hit.approx) return found(source, hit);
      if (hit && !loose) loose = { source, hit };
    }

    // Seen: "Liisa Koskela (hahmo): Siniset silmät.", the entry's name
    // stitched to the sentence that matters. The last sentence that is found
    // word for word is the one. The sentence splitter does not cut at a
    // colon, so the part after an entry's "Nimi (tyyppi): " is tried as well.
    const sentences = typeof deps.splitSentences === 'function' ? deps.splitSentences(compare) : [];
    for (let i = sentences.length - 1; i >= 0; i--) {
      const sentence = compare.slice(sentences[i].from, sentences[i].to).trim();
      const colon = sentence.indexOf(': ');
      const pieces = colon === -1 ? [sentence] : [sentence, sentence.slice(colon + 2).trim()];
      for (const piece of pieces) {
        if (wordsOf(piece).length < 2) continue;
        for (const source of order) {
          const hit = anchorQuote(source.text, piece, {}, deps);
          if (hit && !hit.approx) return found(source, hit);
        }
      }
    }

    if (loose) return found(loose.source, loose.hit);
  }

  return {
    kind: named ? named.kind : null,
    id: named ? named.id : null,
    label: named ? named.label : asText(finding && finding.source).trim(),
    quote: compare,
    located: false
  };
}

// ---------------------------------------------------------------------------
// The fix
// ---------------------------------------------------------------------------

/**
 * The suggestion of a finding as word-level changes of the chapter. Half a
 * fix would mislead, and a note or tag must never appear as a deletion, so a
 * change that would touch one refuses the whole fix.
 * @param {string} raw the chapter text now
 * @param {object} finding
 * @param {{wordDiff: Function, normaliseModelText?: Function}} deps
 * @returns {{ok: true, changes: Array<{from: number, to: number, insert: string, original: string}>}
 *   | {ok: false, reason: 'no-suggestion'|'not-located'|'approximate'|'text-changed'|'same'|'protected'}}
 */
function fixChanges(raw, finding, deps) {
  const text = asText(raw);
  const given = finding || {};
  if (!given.suggestion) return { ok: false, reason: 'no-suggestion' };
  if (!given.located) return { ok: false, reason: 'not-located' };
  if (given.approx) return { ok: false, reason: 'approximate' };

  const original = text.slice(given.from, given.to);
  if (original !== given.quote) return { ok: false, reason: 'text-changed' };

  const view = plainView(original);
  // In case the model added tags or notes of its own
  let revised = plainView(given.suggestion).text;
  // Keeps ” and – where the model wrote " and -
  if (deps && typeof deps.normaliseModelText === 'function') revised = deps.normaliseModelText(revised, view.text);
  // The passage keeps its own outer whitespace
  const lead = /^\s*/.exec(view.text)[0];
  const trail = view.text.length > lead.length ? /\s*$/.exec(view.text)[0] : '';
  revised = lead + asText(revised).trim() + trail;
  if (revised === view.text) return { ok: false, reason: 'same' };

  const changes = [];
  for (const change of deps.wordDiff(view.text, revised)) {
    const range = view.rawRange(change.from, change.to);
    if (view.protectedIn(range.from, range.to).length > 0) return { ok: false, reason: 'protected' };
    changes.push({
      from: given.from + range.from,
      to: given.from + range.to,
      insert: change.insert,
      original: original.slice(range.from, range.to)
    });
  }
  if (changes.length === 0) return { ok: false, reason: 'same' };
  return { ok: true, changes };
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

// Tarkista perusteellisesti ended at its limit without a word
// It has no answer limit of its own (the owner, 30 Nov 2026): what ran out is the room the model's window left
const THOROUGH_NO_ANSWER = 'Mallin päättely täytti koko mallin ikkunan, eikä vastausta tullut. Näin käy usein luvussa, jossa ristiriitoja ei ole: tavallinen Tarkista vastaa silloin nopeasti.';
const OVER_BUDGET_MESSAGE = 'Teksti ei mahdu mallin ikkunaan. Pienennä kontekstia tai suurenna mallin ikkunaa tietopaneelin Tekoäly-välilehdellä.';
const UNEXPECTED_MESSAGE = 'Tarkistuspyyntö epäonnistui odottamatta.';

// A continuity check with nothing to compare: the run's message, and the panel's before a run
const nothingToCompare = (folderName) => `Ei vertailtavaa: ${folderName === 'Käsikirjoituksen kansio' ? 'Käsikirjoituksen kansiossa' : 'Tarinakansiossa'} ei ole tähän tekstiin liittyviä kohteita, eikä aiemmilla luvuilla ole tiivistelmiä tai vahvistettuja kirjauksia.`;

/** True when a built continuity request has something to compare the text with: an entry, a summary or a ledger line. */
function hasBackground(built) {
  return contextSources(built).length > 0 || ledgerSources(built).length > 0;
}

// A finding that denies itself: the model listed a passage and said in its note that nothing is wrong with it
// (model trial P0: a dozen such rows on a clean chapter). It never becomes a card. Two shapes:
//  - the note begins with the denial: the three openings of the contract's amendment A1, and their plurals;
//  - the note ends with it: the model's own conclusion is that there is nothing. Seen in the app with the added
//    rule (28 and 29 Nov 2026): "… joten maanantai ei ole ristiriidassa.", "Tämä ei ole ristiriita, vaan
//    tarkennus.", "… Tämä ei kuitenkaan ole suora ristiriita, koska …", "Eri kellot ja eri päivät, ei
//    ristiriitaa.", "… ei välttämättä ristiriita, joten ei havaintoa.", "… mutta ei suora ristiriita.", "… tämä
//    on tahallinen juonikäänne, ei ristiriita taustatietojen kanssa.", "Tulkinnanvarainen, ei selvää ristiriitaa."
// The end rule reads closed forms only (review of stage P5, C-02 and A-01):
//  - the denial is the last thing the note says. A reason may follow it (koska, sillä, vaan); a condition (jos)
//    or a "mutta" may not: then the model goes on to say what is wrong after all, or leaves it open;
//  - between "ei", "ole" and "ristiriita" stand only the hedges and connectives of HEDGE. An adjective of the
//    model's own ("ei ole pieni ristiriita", "ei ole tulkinnanvarainen ristiriita") makes it an assertion;
//  - a note that has already said that something is a contradiction (… on ristiriidassa K9:n kanssa. Se ei ole
//    ristiriidassa K4:n kanssa.) is a finding, whatever it ends with.
// What is left out is counted and kept for the run's line (result.denied, result.deniedRows): three of the six
// hedged rows of one run stood on passages that did hold a contradiction, so the author can read them.
// Fix round 2 of stage P5 (A-01) added the shapes its verifier and its own first run still saw as cards, each as
// a closed form: the verdict with a clause that says why and no conjunction ("…; ei ristiriitaa, tila on
// edennyt."), a sentence the model itself calls a Tarkennus after the denial, "ei ole suoraan ristiriidassa sen
// kanssa, ettei …", "… eikä ristiriitaista", and a note that ends by saying that the two agree ("Ikä täsmää.").
// The filter is the first line only: what a note says in words of its own is asked of the model once more
// (confirmTask below), and there the answer is one of two words.
// The same three openings in English: the language rule asks the model for English notes in an English project, and
// `No contradiction: …` stayed a card there (the final review, S3-F07)
const DENIAL = /^[\s\p{P}\p{S}]*(?:ei\s+ristiriit(?:aa|oja)|yhtäpitäv|ei\s+havainto(?:a|ja)|no\s+contradictions?(?![\p{L}])|consistent(?![\p{L}])|no\s+findings?(?![\p{L}]))/iu;
const HEDGE = '(?:suoraan|suoraa?|suoranaisesti|suoranai(?:nen|sta)|varsinaisesti|varsinai(?:nen|sta)|selvää?|selkeää?|ilmei(?:nen|stä)|todelli(?:nen|sta)|välttämättä|kuitenkaan|siis|siten|silti|sinänsä)';
const NOT = '(?<![\\p{L}\\p{N}])(?:ei|eivät|eikä|eivätkä)';
// "… taustatietojen kanssa", "… kirjauksen K3 kanssa": with what; "… sen kanssa, ettei hän ole kävellyt
// satamaan huhtikuun jälkeen": and the clause that says what that is
const WITH = '(?:\\s+(?:[^\\s.!?;,]+\\s+){1,3}kanssa(?:,\\s+ett(?:ä|ei|eivät)\\s+[^.!?;]*)?)?';
const THAT_CLAUSE = /kanssa,\s+ett(?:ä|ei|eivät)\s+([^.!?;]*)$/iu;
const DENIAL_END = new RegExp(`(?:${NOT}\\s+(?:`
  + 'havainto(?:a|ja)'
  + `|(?:${HEDGE}\\s+){0,2}ristiriit(?:aa|oja|a|aista|ainen|aisia)${WITH}`
  + `|(?:${HEDGE}\\s+){0,2}ole\\s+(?:${HEDGE}\\s+){0,2}ristiriit(?:aa|a|aista|ainen)${WITH}`
  + `|(?:${HEDGE}\\s+){0,2}ole\\s+(?:${HEDGE}\\s+)?ristiriidassa${WITH}`
  // "… ristiriitaa ei ole, koska kirjaus kertoo tiistaista ja teksti torstaista."
  + `)|(?<![\\p{L}\\p{N}])ristiriitaa\\s+ei\\s+(?:${HEDGE}\\s+){0,2}ole)$`, 'iu');
// A reason after the denial: "…, koska automatka voi tapahtua veneilyn jälkeen", "…, vaan tarkennus"
const REASON_AFTER = /[,;:]?\s+(?:koska|sillä|vaan)\s+[^.!?]*$/iu;
const BUT = /(?<![\p{L}])mutta(?![\p{L}])/iu;
// The note has said that something is a contradiction
const ASSERTS = /(?<![\p{L}])(?:on|ovat|oli|olivat)\s+(?:\p{L}+\s+){0,2}(?:ristiriidassa|ristiriita)(?![\p{L}])/iu;
// The bare verdict and after it a clause that says why, without a conjunction: "…; ei ristiriitaa, tila on
// edennyt." The clause may not turn the verdict (mutta, jos, kuitenkin …) or say that something is a contradiction
const VERDICT_THEN_WHY = new RegExp(`${NOT}\\s+(?:ristiriit(?:aa|oja)|havainto(?:a|ja))\\s*[,:]\\s+([^.!?;]*)$`, 'iu');
const TURNS = /(?<![\p{L}])(?:mutta|jos|ellei|elleivät|paitsi|kuitenkin|silti|vaikka)(?![\p{L}])/iu;
// A sentence the model adds to its verdict under its own word for it: "… ei kuitenkaan ole ristiriita K11:n
// kanssa. Tarkennus: K11 koskee aiempaa hetkeä, ei tätä kohtausta."
const ELABORATION = /[.!?;]\s+Tarkennus\s*:\s*/iu;
// Ruling K-5 at the close of stage P5: two forms the filter dropped although the note says what is wrong.
//  - The Tarkennus goes on to another entry than the denial was about, or holds an entry against the text:
//    "… ei ole ristiriita K3:n kanssa. Tarkennus: K5:n mukaan ranne oli vasen, tekstissä oikea." That is the
//    finding itself, against K5.
//  - "vaan" after the denial names what the passage is in contradiction with instead: "… ei ole ristiriidassa
//    sen kanssa, että Pekka kertoi asiasta, vaan sen kanssa, milloin." (A plain "…, vaan tarkennus" is still a
//    reason: it names nothing the passage contradicts.)
const ENTRY_IDS = /(?<![\p{L}\p{N}])K\s?(\d{1,4})(?![\p{L}\p{N}])/giu;
const HOLDS_AGAINST_TEXT = /(?<![\p{L}])mukaan(?![\p{L}])[^.!?;]*,\s*(?:mutta\s+|kun\s+taas\s+)?tekstissä(?![\p{L}])/iu;
const TURNS_TO_ANOTHER = /^[,;:]?\s+vaan\s+[^.!?]*(?<![\p{L}])(?:kanssa|ristiriidassa|ristiriita)(?![\p{L}])/iu;
const idsIn = (text) => new Set(Array.from(text.matchAll(ENTRY_IDS), match => Number(match[1])));
// The note ends by saying that the two agree: "Kirjeiden määrä täsmää.", "Tiedot ovat yhtäpitävät."
const AGREES_END = /(?<![\p{L}])(?:täsmää|täsmäävät|yhtäpitäv(?:ä|ät|iä))$/iu;
const NEGATION = /(?<![\p{L}])(?:ei|eivät|eikä|eivätkä|en|et|emme|ette)(?![\p{L}])/iu;
const SENTENCE_BREAK = /[.!?;]\s/u;
const ONLY = /(?<![\p{L}])(?:vain|ainoastaan|pelkästään)(?![\p{L}])/iu;
const withoutEndMarks = (text) => text.replace(/[\s\p{P}\p{S}]+$/u, '');

// The note's last word is the model's verdict that nothing is wrong
function endsInDenial(note) {
  // The note's end, without the marks that close it
  let end = withoutEndMarks(note);
  // "… täsmää.": only when that is all the note says, in one sentence that denies, turns and limits nothing
  // ("Ikä on eri kuin luvussa 1. Silmien väri täsmää." and "…; vain kuukausi täsmää" are findings)
  if (AGREES_END.test(end)) return !SENTENCE_BREAK.test(end) && !NEGATION.test(end) && !TURNS.test(end) && !ONLY.test(end) && !ASSERTS.test(end);
  const why = VERDICT_THEN_WHY.exec(end);
  if (why && !TURNS.test(why[1]) && !ASSERTS.test(why[1])) return !ASSERTS.test(end.slice(0, why.index));
  const reason = REASON_AFTER.exec(end);
  if (reason) {
    // "…, vaan sen kanssa, milloin": the contradiction is with something else, and the note says with what (K-5)
    if (BUT.test(reason[0]) || TURNS_TO_ANOTHER.test(reason[0])) return false;
    end = withoutEndMarks(end.slice(0, reason.index));
  }
  const match = DENIAL_END.exec(end);
  if (!match) return false;
  // "… ei ole ristiriidassa sen kanssa, että Anna tiesi, mutta päivä on väärä": the clause went on to a finding
  const clause = THAT_CLAUSE.exec(match[0]);
  if (clause && TURNS.test(clause[1])) return false;
  // Only the last sentence concludes: a denial that a later sentence follows is not the conclusion (the end
  // anchor), and one after an assertion is a finding about something else
  return !ASSERTS.test(end.slice(0, match.index));
}

function deniesItself(finding) {
  const note = asText(finding && finding.note).trim();
  if (!note) return false;
  if (DENIAL.test(note)) return true;
  // What the model adds as a Tarkennus explains the verdict before it, unless it says that something is wrong:
  // in so many words, by going on to an entry the verdict did not name, or by holding an entry against the text
  const more = ELABORATION.exec(note);
  if (more) {
    const head = note.slice(0, more.index + 1);
    const tail = note.slice(more.index + more[0].length);
    if (!ASSERTS.test(tail) && !BUT.test(tail) && endsInDenial(head)) {
      // A Tarkennus that is itself the verdict again ("Tarkennus: ristiriitaa ei ole, koska kirjaus K1 kertoo
      // tiistaista ja teksti torstaista.") names its entry only to say why
      if (DENIAL.test(tail) || endsInDenial(tail)) return true;
      const named = idsIn(head);
      const another = Array.from(idsIn(tail)).some(id => !named.has(id));
      return !(another || HOLDS_AGAINST_TEXT.test(tail));
    }
  }
  return endsInDenial(note);
}

// A row that says of itself that it repeats another one (seen 29 Nov 2026: "Toistettu havainto ranteesta.",
// "… ristiriidassa K23:n kanssa (toistettu havainto).")
const REPEATS_ITSELF = /(?<![\p{L}])toistettu\s+havainto/iu;
const repeatsItself = (finding) => REPEATS_ITSELF.test(asText(finding && finding.note));
// A whole row of the quick Jatkuvuus run's first answer that can become a card: it has its quote and its note, and the
// pass does not drop it by its own words (deniesItself, repeatsItself). Rows the second look takes back, or a `Sama …`
// row beside the one it repeats, are known only later: the stop of ruling 4.4 counts them (fix round 1, review C-08)
function countsAsCard(finding) {
  return !!finding && finding.complete === true && !deniesItself(finding) && !repeatsItself(finding);
}
// A row that opens by calling itself the same as one before it (the verifier of stage P5, note 7: the next line of a
// dialogue was a second card `Sama ristiriita: …` against the same entry). Read only when a row before it names the
// same source
const SAME_AS_BEFORE = /^\s*sama\s+(?:ristiriita|havainto|asia)(?![\p{L}])|^\s*sama\s+kuin\s+(?:edellä|yllä|edellinen|edellisessä)(?![\p{L}])/iu;
const sameAsBefore = (finding) => SAME_AS_BEFORE.test(asText(finding && finding.note));
// Two rows that name the same source under LÄHDE (K3 and K3): a row that calls itself the same as an earlier one
// against another source says something new and stays
const sourceKey = (finding) => asText(finding && finding.source).replace(/\s+/g, ' ').trim().toLowerCase();
const sameSource = (a, b) => sourceKey(a) !== '' && sourceKey(a) === sourceKey(b);
// The paragraph a position of a text is in: a run of line breaks ends one (a blank line between them or not)
const paragraphAt = (text, position) => (asText(text).slice(0, Math.max(0, position)).match(/\n\s*/g) || []).length;

// ---------------------------------------------------------------------------
// The second look of the quick continuity run (fix round 2 of stage P5, A-01 and A-02)
// ---------------------------------------------------------------------------

// Without reasoning the model thinks aloud in the rows of its answer: it lists a passage, holds it against an
// entry and writes what it came to under HUOMIO, in words of its own. On a chapter without contradictions the
// test book gave rows like "Ikä täsmää.", "… mikä on odotettua eikä ristiriitaista" and, wrongly but firmly,
// "Tämä on ristiriita" of a secret the chapter itself tells (29 Nov 2026: 4, 3, 0, 4 false alarms in the review
// and the verification, twelve rows listed in most runs). A filter of sentence forms cannot keep up with that,
// and a prompt rule changed how often it happens, not whether. So what the filter leaves is asked of the model
// once more, in one short request without reasoning: each row with its passage, the earlier entry and the
// claim, and for an answer a few words of reason and one of two verdicts. Only a plain EI RISTIRIITAA takes a
// row away; a row without a readable answer stays. A row taken away is counted with the rows that deny
// themselves and is listed with them (second: true), so the author can still read it. The first request is not
// changed by this.
//
// The wording was tried on recorded rows of the test book and in whole runs (the stage's fix report, round 2,
// has the rows and the answers). With a long list of what is no contradiction and the bare verdicts RISTIRIITA
// and EI the model took back five of nine true rows. With the rules below, a reason before the verdict and the
// same two verdicts it took back fifteen of sixteen false rows and kept eleven of thirteen true ones; one of
// the two it lost was the book's clearest contradiction, with the answer "Ranne vaihtuu oikeaksi, vaikka
// aiemmin vasen EI": the bare EI read as "no, these cannot both be true". Hence the verdict is the whole phrase
// EI RISTIRIITAA and a bare EI decides nothing (parseVerdicts). A rewording of the two middle rules that was
// tried together with the phrase kept three of eight false rows, so the rules are the ones measured before it.
const CONFIRM_ROLE = 'Olet kustannustoimittaja. Toinen lukija on merkinnyt käsikirjoituksen kohtaan epäilyjä ristiriidoista, ja sinä ratkaiset, mitkä niistä pitävät.';
const CONFIRM_RULES = Object.freeze([
  '- <teksti> on käsikirjoituksen kohta, jota tarkistetaan. <ohje> luettelee epäilyt numeroituina. Jokaisessa on rivit Teksti (lainaus <teksti>-osasta), Aiemmin (mitä kirjan taustatiedoissa tai aiemmassa luvussa sanotaan) ja Väite (miksi ne olisivat ristiriidassa).',
  '- RISTIRIITA: Teksti ja Aiemmin puhuvat samasta asiasta eivätkä voi molemmat olla totta. Saman ihmisen ikä tai ulkonäkö, saman esineen määrä tai saman tapahtuman päivä on toinen; ihminen on paikassa, jossa hän ei aiemman tiedon mukaan voi sillä hetkellä olla; tai joku puhuu menneestä toisin kuin se on aiemmin kerrottu (sanoo tienneensä, kuulleensa, tehneensä tai sanoneensa jotakin, mikä ei aiemman tiedon mukaan pidä paikkaansa).',
  '- EI RISTIRIITAA: Teksti ja Aiemmin puhuvat eri asioista (eri tapahtuma, eri päivä, eri kello, toinen matkasta ja toinen ajasta), joten molemmat voivat olla totta; tai <teksti> itse näyttää, että tilanne muuttuu vasta tässä kohtauksessa (asia kerrotaan nyt, esine annetaan nyt, lupaus täytetään nyt); tai Väite itse toteaa, että tiedot täsmäävät tai ettei ristiriitaa ole.',
  '- Jos et ole varma, vastaa RISTIRIITA: kirjailija ratkaisee itse.',
  '- Vastaa yksi rivi jokaisesta epäilystä: epäilyn numero, kaksoispiste, perustelu enintään kymmenellä sanalla ja rivin lopuksi joko RISTIRIITA tai EI RISTIRIITAA. Älä kirjoita muuta.'
]);
const CONFIRM_FIELD_CHARS = 600;
const onOneLine = (value) => asText(value).replace(/\s+/g, ' ').trim().slice(0, CONFIRM_FIELD_CHARS);

// What a draft is held against, as lines for the second look: an entry of Jatkuvuuskirja as it was sent, without
// the short id of the first request; anything else by its name and the passage
function earlierLines(draft, ledger) {
  const ref = draft && draft.ref;
  if (!ref) return [];
  const entries = Array.isArray(ledger) ? ledger : [];
  const lines = [];
  for (const one of [ref, ...(Array.isArray(ref.also) ? ref.also : [])]) {
    const entry = ref.kind === 'ledger' ? entries.find(candidate => candidate.id === one.id) : null;
    const text = entry
      ? asText(entry.text).replace(/^\s*K\s?\d{1,4}\s*\|\s*/iu, '')
      : [asText(one.label).trim(), asText(one.quote).trim()].filter(Boolean).join(': ');
    if (onOneLine(text)) lines.push(onOneLine(text));
  }
  return lines;
}

/**
 * The task of the second look: the rows a quick continuity run would show, for the model to decide one by one.
 * The batch itself goes along as the payload (the caller adds it), so every passage is read where it stands.
 * @param {Array<object>} drafts the result of anchorFindings
 * @param {Array} [ledger] the result of ledgerSources for the request the drafts came from
 * @returns {{id: 'review', role: string, rules: string[], instruction: string, payloadTag: 'teksti',
 *   payloadLabel: string, parts: string[], answerTokens: number}}
 */
function confirmTask(drafts, ledger) {
  const list = Array.isArray(drafts) ? drafts : [];
  const blocks = list.map((draft, index) => {
    const earlier = earlierLines(draft, ledger);
    return [
      String(index + 1),
      // The passage without the tags and notes of the stored text: they never leave the app
      `Teksti: ${onOneLine(plainView(asText(draft.quote)).text) || '–'}`,
      ...(earlier.length > 0 ? earlier.map(line => `Aiemmin: ${line}`) : ['Aiemmin: –']),
      `Väite: ${onOneLine(draft.note) || '–'}`
    ].join('\n');
  });
  return {
    id: 'review',
    role: CONFIRM_ROLE,
    rules: CONFIRM_RULES.slice(),
    instruction: ['Ratkaise nämä epäilyt.', ...blocks].join('\n\n'),
    payloadTag: 'teksti',
    payloadLabel: 'tarkistettava teksti',
    parts: [],
    // A line of a few tokens for each row, and room for a model that reasons although asked not to
    answerTokens: REVIEW.CONFIRM_ANSWER_TOKENS + REVIEW.QUIET_REASONING_TOKENS
  };
}

/**
 * The rules of the second request, for Näytä kehote (ruling K-4 of stage P5): the author can read what the
 * model is told when it is asked about its rows again. The request itself is built when a first answer has
 * rows in it; it carries the part's text again, the rows and the earlier entries they rest on.
 * @param {string} [language] the project's language code
 * @returns {{role: string, rules: string[], system: string}} system: the system text as it is sent
 */
function confirmRules(language = 'fi') {
  const rule = LANGUAGE_RULES[language] || LANGUAGE_RULES.fi;
  return { role: CONFIRM_ROLE, rules: CONFIRM_RULES.slice(), system: [CONFIRM_ROLE, rule, ...CONFIRM_RULES].join('\n') };
}

// A row's number at the start of a line of the answer, and the words a row's answer ends with. Only the whole
// "EI RISTIRIITAA" takes a row away: a bare "EI" after a reason was seen to mean "no, these cannot both be
// true" (29 Nov 2026: "Ranne vaihtuu oikeaksi, vaikka aiemmin vasen EI"), so it decides nothing
const VERDICT_ROW = /^[ \t]*[*_#>-]{0,3}[ \t]*(\d{1,2})[*_]{0,2}[ \t]*[:.)][ \t]*/gmu;
const VERDICT_WORDS = '(EI\\s+RISTIRIITAA|NO\\s+CONTRADICTION|RISTIRIITA|CONTRADICTION)';
const VERDICT_LAST = new RegExp(`(?<![\\p{L}])${VERDICT_WORDS}[\\s\\p{P}\\p{S}]*$`, 'iu');
const VERDICT_CAPITALS = new RegExp(`(?<![\\p{L}])${VERDICT_WORDS}(?![\\p{L}])`, 'gu');
// The verdict a row's line opens with, in capitals as it was asked for
const VERDICT_FIRST = new RegExp(`^[\\s\\p{P}\\p{S}]*${VERDICT_WORDS}(?![\\p{L}])`, 'u');
const isDenial = (words) => /^(?:EI|NO)\s/iu.test(words);

/**
 * The answer of the second look: for each row 'no' (the model says there is no contradiction), 'yes', or null
 * when the answer says nothing readable of it. A row's answer runs from its number to the next row's number;
 * the words it ends with decide, or failing that the last verdict written in capitals. A line that opens with
 * one verdict and ends with the other ("1: RISTIRIITA, vaikka väite sanoo EI RISTIRIITAA") is read by the one
 * it opens with: what it ends with is then a quotation (ruling K-5 of stage P5). A number answered twice keeps
 * its first answer.
 * @param {string} answerText
 * @param {number} count how many rows were asked
 * @returns {Array<'yes'|'no'|null>}
 */
function parseVerdicts(answerText, count) {
  const verdicts = Array.from({ length: Math.max(0, count | 0) }, () => null);
  const text = stripReasoning(asText(answerText).replace(/\r\n?/g, '\n'));
  const marks = [];
  VERDICT_ROW.lastIndex = 0;
  let match;
  while ((match = VERDICT_ROW.exec(text)) !== null) marks.push({ index: Number(match[1]) - 1, from: match.index, body: match.index + match[0].length });
  marks.forEach((mark, at) => {
    if (mark.index < 0 || mark.index >= verdicts.length || verdicts[mark.index] !== null) return;
    const body = text.slice(mark.body, at + 1 < marks.length ? marks[at + 1].from : text.length);
    // The row's own line first: what a model adds under its last row (a summary) is not that row's answer
    const line = body.split('\n')[0];
    const first = VERDICT_FIRST.exec(line);
    const last = VERDICT_LAST.exec(line) || VERDICT_LAST.exec(body);
    const capitals = last ? null : body.match(VERDICT_CAPITALS);
    let words = last ? last[1] : capitals ? capitals[capitals.length - 1] : null;
    // The line opens with the other verdict: that one is the answer
    if (first && words && isDenial(first[1]) !== isDenial(words)) words = first[1];
    if (words) verdicts[mark.index] = isDenial(words) ? 'no' : 'yes';
  });
  return verdicts;
}

// Does this check ask for the second look: the quick continuity run only (never the slower run with reasoning)
const confirms = (check) => isContinuity(check) && isQuiet(check) && !isThorough(check) && check.confirm === true;

function defaultRunId() {
  const random = Math.floor(Math.random() * 36 ** 4).toString(36).padStart(4, '0');
  return `r-${Date.now().toString(36)}-${random}`;
}

const unexpected = (error) => (error && error.message ? `${UNEXPECTED_MESSAGE} (${error.message})` : UNEXPECTED_MESSAGE);

/**
 * The findings a run keeps when its check has a limit for the whole run (Pika-arvio: five). A long
 * chapter is read in parts and each part names its own most important passages first, so the choice
 * goes across the parts: every part's first finding, then every part's second, and so on, until the
 * limit. A finding with a place in the text goes before one without. The kept ones come back in the
 * order of the text (part, then the model's own order).
 * @param {Array<{draft: object, batch: number, rank: number}>} entries
 * @param {number} max
 * @returns {Array<object>} drafts
 */
function pickAcrossBatches(entries, max) {
  const list = Array.isArray(entries) ? entries.slice() : [];
  const limit = positiveInt(max);
  const inOrder = (a, b) => a.batch - b.batch || a.rank - b.rank;
  if (limit === null || list.length <= limit) return list.sort(inOrder).map(entry => entry.draft);
  const placed = (entry) => (entry.draft && entry.draft.located ? 0 : 1);
  return list
    .sort((a, b) => placed(a) - placed(b) || a.rank - b.rank || a.batch - b.batch)
    .slice(0, limit)
    .sort(inOrder)
    .map(entry => entry.draft);
}

/**
 * Run one check over a chapter or a selection: plan, then one request per
 * batch, one after another. `done` never rejects.
 *
 * @param {object} params
 * @param {object} params.check
 * @param {string} params.text raw chapter text when the run starts
 * @param {{from: number, to: number}|null} params.range raw offsets; null = the whole chapter
 * @param {string} [params.note] the "Tahallista / huomioi" text
 * @param {string} [params.folderName] 'Tarinakansio' or 'Käsikirjoituksen kansio'
 * @param {(task: object, measure?: object) => object} params.build the context builder bound to project, chapter
 *   and role. `measure` is the plan's ({ charsPerToken, calibrated }), given when the builder reported one: a
 *   builder whose measurement moves during the run counts every batch of the run by this one
 * @param {(request: {system, messages, maxTokens, meta, thinking?, temperature?}) => {result: Promise<object>, cancel: Function}} params.request
 *   thinking 'off' and temperature 0 go with a check that asks for no reasoning (check.thinking 'off')
 * @param {{chapterId?: string}} [params.meta]
 * @param {object} params.deps the text functions
 * @param {(progress: {batch: number, batches: number, found: number}) => void} [params.onProgress]
 *   called once when the plan is ready (batch 0) and after every batch
 * @param {() => string} [params.makeId]
 * @param {(built: object, folderName?: string) => {dropped: string}} [params.describeParts] the context builder's
 * @param {string} [params.noAIMessage]
 * @param {boolean} [params.ledger] for the continuity check: the chapters before hold confirmed entries
 * @param {{charsPerToken: number, calibrated: boolean}} [params.measure] a measurement held from an earlier run
 *   of the same command (Tarkista koko kirja); the result hands the run's own back as `measure`
 * @param {() => (Promise<*>|*)} [params.prepare] awaited before the plan is made and anything is built: the app
 *   waits here, for a moment at most, until Voikko's base forms of the chapter are there (lemmaCache.js ready).
 *   What it resolves to is not read, and a rejection is not the run's failure
 * @returns {{done: Promise<object>, cancel: () => void}}
 *
 * The result: { runId, checkId, outcome: 'ok'|'partial'|'failed'|'stopped'|'blocked', batches, done, failed,
 * drafts, covered, unlocated, duplicates, denied, deniedRows, withdrawn, unasked, basis, model, logId, dropped,
 * message, measure }. `denied` counts the findings of a continuity check that said of themselves that nothing is wrong and
 * were left out, and `deniedRows` holds them ({ quote, note }, at most REVIEW.DENIED_SHOWN). The rows the model
 * took back when it was asked about each one again (check.confirm, confirmTask) are counted in `denied` too, and
 * by themselves in `withdrawn`; their row has `second: true`. `unasked` counts the rows that were to be asked
 * again and could not be (the second request failed or its answer could not be read): they are in `drafts` as the
 * first answer gave them. `basis` is null, or for a
 * continuity run that carried no line of Jatkuvuuskirja 'no-entries' (the chapters before hold no confirmed
 * entry) or 'no-lines' (they do, and none was sent). `duplicates` counts the rows that repeated another row:
 * the same passage against the same source, or a row that said so itself. `done` counts the batches that were
 * worked through (answered, failed or skipped); `drafts` have raw offsets valid for params.text; `covered` are
 * the raw ranges of the batches that gave a readable answer; `model` is the id as the request layer reports it.
 * A check with maxPerBatch takes at most that many findings of one answer, and one with maxFindings keeps at
 * most that many of the whole run (pickAcrossBatches).
 */
function runReview(params) {
  const { check, text, range = null, note = '', folderName, build, request, deps, onProgress, describeParts, noAIMessage } = params;
  const chapterId = params.meta && params.meta.chapterId !== undefined ? params.meta.chapterId : undefined;
  const runId = typeof params.makeId === 'function' ? params.makeId() : defaultRunId();
  const continuity = isContinuity(check);
  const quiet = isQuiet(check);
  const perBatch = positiveInt(check.maxPerBatch) === null ? null : perBatchOf(check);
  const maxFindings = positiveInt(check.maxFindings);
  // Every draft with the part it came from and its place in that part's answer (pickAcrossBatches)
  const ranked = [];

  let cancelled = false;
  let active = null;

  const result = {
    runId,
    checkId: check.id,
    outcome: 'ok',
    batches: 0,
    done: 0,
    failed: [],
    drafts: [],
    covered: [],
    unlocated: 0,
    duplicates: 0,
    denied: 0,
    deniedRows: [],
    withdrawn: 0,
    unasked: 0,
    basis: null,
    model: null,
    logId: null,
    dropped: null,
    message: null,
    measure: null
  };
  // The lines of Jatkuvuuskirja the requests of a continuity run carried
  let ledgerLines = 0;

  const report = (batch) => {
    if (typeof onProgress !== 'function') return;
    try {
      const found = maxFindings === null ? result.drafts.length : Math.min(result.drafts.length, maxFindings);
      onProgress({ batch, batches: result.batches, found });
    } catch (error) {
      // A broken listener must not end the run
    }
  };

  // The second look at the rows of one answer (confirmTask): the drafts the model stands behind, or null when
  // the run was stopped meanwhile. A request that cannot be built or sent, or an answer that cannot be read,
  // takes nothing away: the rows stay as the first answer gave them, and the run says that they were not asked
  // again (result.unasked, ruling K-2 of stage P5: a second question that failed was silent).
  async function secondLook(plan, batch, drafts, ledger) {
    const unasked = () => {
      result.unasked += drafts.length;
      return drafts;
    };
    const task = { ...confirmTask(drafts, ledger), payload: batch.text };
    const built = (plan.measure ? build(task, plan.measure) : build(task)) || {};
    if (built.blocked || built.overBudget) return unasked();

    active = request({
      system: built.system,
      messages: built.messages,
      maxTokens: task.answerTokens,
      thinking: 'off',
      temperature: 0,
      // aside: the run does not depend on this request. When it fails the run is still what its first answer
      // made it, and the run's usage row keeps that outcome (usageLog.js mergeRequestRows)
      meta: { action: 'review', actionLabel: `Tarkistus: ${check.label} (varmistus)`, instruction: '', chapterId, runId, aside: true }
    });
    const answer = (await active.result) || {};
    active = null;
    if (answer.cancelled || cancelled) return null;
    if (answer.ok === false || answer.refused) return unasked();

    const verdicts = parseVerdicts(answer.text, drafts.length);
    // An answer that says nothing readable of any row is no answer to the second question
    if (verdicts.every(verdict => verdict === null)) return unasked();
    // A row the answer says nothing readable of, beside rows it does answer, stays as the first answer gave it and is
    // counted with the rows that got no second answer, so the tab says so (review C-08 d of stages P6–P7)
    result.unasked += verdicts.filter(verdict => verdict === null).length;
    return drafts.filter((draft, index) => {
      if (verdicts[index] !== 'no') return true;
      result.denied += 1;
      result.withdrawn += 1;
      if (result.deniedRows.length < REVIEW.DENIED_SHOWN) result.deniedRows.push({ quote: draft.quote, note: draft.note, second: true });
      return false;
    });
  }

  // One batch: 'ok' | 'failed' | 'skipped' | 'stopped' | 'fatal'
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
    if (result.dropped === null && typeof describeParts === 'function') {
      const described = describeParts(built, folderName);
      if (described && described.dropped) result.dropped = described.dropped;
    }

    const sources = continuity ? contextSources(built) : undefined;
    const ledger = continuity ? ledgerSources(built) : undefined;
    // Nothing to compare this batch with: no request
    if (continuity && sources.length === 0 && ledger.length === 0) return 'skipped';
    if (continuity) ledgerLines += ledger.length;

    active = request({
      system: built.system,
      messages: built.messages,
      maxTokens: answerRoom(plan, built),
      // Without reasoning, as the model trial ran it (P0: thinking disabled, temperature 0)
      ...(quiet ? { thinking: 'off', temperature: 0 } : {}),
      // The quick Jatkuvuus run reads no more than the rows its cards can show: the answer stops after the twelfth whole
      // row (ruling 4.4 of amendment A13). The request layer ends the stream there, and the answer is whole as asked
      // Rows the pass drops by their own words do not count (fix round 1, review C-08)
      ...(confirms(check) ? { enough: (streamed) => { const end = answerRowsEnd(streamed, askedOf(check), countsAsCard); return end >= 0 ? end : null; } } : {}),
      meta: {
        action: 'review',
        actionLabel: isThorough(check) ? `Tarkistus: ${check.label} (perusteellinen)` : `Tarkistus: ${check.label}`,
        // An own check's instruction is the author's text; a built-in one is ours
        instruction: check.builtin ? '' : asText(check.instruction),
        chapterId,
        runId
      }
    });
    const answer = (await active.result) || {};
    active = null;
    // Also of a failed call: the run record names the model that was asked
    if (!result.model && answer.model) result.model = answer.model;
    if (!result.logId && answer.logId) result.logId = answer.logId;

    const parsed = parseFindings(answer.text, perBatch === null ? undefined : { max: perBatch });
    const judged = judgeBatch(answer, parsed);
    if (judged.status === 'stopped') return 'stopped';
    if (judged.status === 'failed') {
      // An answer that came but was not in the asked format: its usage row says so (the P11 follow-up)
      if (judged.reason === 'unparsed') tellUnusable(params.markUnusable, answer, 'unreadable');
      const extra = judged.reason === 'unparsed' ? { answer: asText(answer.text).slice(0, REVIEW.ANSWER_SAMPLE_CHARS) } : {};
      // The slower run is known to end this way on a chapter without contradictions (model trial P0, 5.3): it
      // says so, and does not send the author to raise a limit
      fail(judged.reason, judged.reason === 'reasoning-exhausted' && isThorough(check) ? THOROUGH_NO_ANSWER : judged.message, extra);
      return judged.fatal ? 'fatal' : 'failed';
    }

    // What the run had counted before this part (a stop during the second look takes the part's share back)
    const counted = { denied: result.denied, rows: result.deniedRows.length, failed: result.failed.length, unasked: result.unasked };
    let findings = parsed.findings;
    if (judged.status === 'truncated') {
      // The last finding of a cut answer was cut mid-way
      if (findings.length > 0 && !findings[findings.length - 1].complete) findings = findings.slice(0, -1);
      // An answer that was cut only after it had listed as many rows as the prompt asks for gave what was asked: the
      // part was read, and the rows past that number are not shown anyway (the verifier of stage P5: a clean
      // chapter's quick run listed at least 25 rows of the twelve asked, ran to its limit and read as cut). The usage
      // row still says that the answer was cut (aiClient answerIssue)
      if (findings.length < askedOf(check)) fail(judged.reason, judged.message);
    }

    let repeats = 0;
    if (continuity) {
      // A row that says of itself that nothing is wrong is not a finding. It is counted, and kept for the run's
      // line: the author can read what the model listed and talked itself out of
      const kept = [];
      // The paragraph of the working text a row's passage is in, or null when it is not found in this part
      const placeOf = (finding) => {
        const hit = anchorQuote(plan.view.text, finding.quote, { from: batch.from, to: batch.to }, deps);
        return hit ? paragraphAt(plan.view.text, hit.from) : null;
      };
      // `Sama ristiriita: …` repeats a row before it against the same source only next to that row's passage (the
      // next line of a dialogue, the verifier of stage P5, note 7). The same contradiction in a distant place of the
      // chapter is a card of its own (fix round 1 of the P11 follow-up 1, review C-05). A passage that is nowhere
      // in the text has no place of its own: as a card it would only say that it is the same as another
      const repeatsBefore = (finding) => {
        if (!sameAsBefore(finding)) return false;
        const earlier = kept.filter(other => sameSource(other, finding));
        if (earlier.length === 0) return false;
        const here = placeOf(finding);
        if (here === null) return true;
        return earlier.some((other) => {
          const there = placeOf(other);
          return there !== null && Math.abs(there - here) <= 1;
        });
      };
      for (const finding of findings) {
        if (deniesItself(finding)) {
          result.denied += 1;
          if (result.deniedRows.length < REVIEW.DENIED_SHOWN) {
            result.deniedRows.push({ quote: finding.quote, note: nameEntries(finding.note, ledger, plan.view.text) });
          }
        } else if (repeatsItself(finding) || repeatsBefore(finding)) {
          // Nor is a row that says it only repeats another one
          repeats += 1;
        } else {
          kept.push(finding);
        }
      }
      findings = kept;
    }

    const anchored = anchorFindings({ ...parsed, findings }, { raw: text, view: plan.view, batch, sources, ledger }, deps);
    if (confirms(check) && anchored.drafts.length > 0) {
      // The rows that are left are asked of the model once more, each by itself
      const kept = await secondLook(plan, batch, anchored.drafts, ledger);
      if (kept === null) {
        // Stopped during the second look: the part was not read to its end, and nothing of it is counted
        result.denied = counted.denied;
        result.deniedRows.length = counted.rows;
        result.failed.length = counted.failed;
        result.unasked = counted.unasked;
        return 'stopped';
      }
      anchored.unlocated = kept.filter(draft => !draft.located).length;
      anchored.drafts = kept;
    }
    // No more cards from one answer than its prompt asks for (review A-13 of stage P5: fourteen cards from a prompt
    // that says twelve): the first ones, in the answer's order, after the filters and the second look
    if (anchored.drafts.length > askedOf(check)) {
      anchored.drafts = anchored.drafts.slice(0, askedOf(check));
      anchored.unlocated = anchored.drafts.filter(draft => !draft.located).length;
    }
    anchored.drafts.forEach((draft, rank) => {
      // A suggestion nobody asked for is not shown as one
      if (check.suggest !== true) draft.suggestion = null;
      result.drafts.push(draft);
      ranked.push({ draft, batch: batch.index, rank });
    });
    result.unlocated += anchored.unlocated;
    result.duplicates += anchored.duplicates + repeats;
    result.covered.push(plan.view.rawRange(batch.from, batch.to));
    return 'ok';
  }

  async function work() {
    if (typeof params.prepare === 'function') {
      try {
        await params.prepare();
      } catch (error) {
        // Without the base forms the request is built by the prefix rule
      }
    }
    const plan = planReview({ check, text, range, note, build, deps, noAIMessage, ledger: params.ledger, measure: params.measure });
    result.measure = plan.measure;
    if (plan.blocked) {
      result.outcome = 'blocked';
      result.message = plan.blocked.message;
      return result;
    }
    result.batches = plan.batches.length;
    report(0);

    let succeeded = 0;
    let skipped = 0;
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
      } else if (outcome === 'skipped') {
        skipped += 1;
      } else {
        failedBatches += 1;
        failuresInRow += 1;
      }
      report(result.done);

      if (outcome === 'fatal' || failuresInRow >= REVIEW.STOP_AFTER_FAILURES) break;
    }

    // A check with a limit for the whole run keeps the most important findings of every part
    if (maxFindings !== null && result.drafts.length > maxFindings) {
      result.drafts = pickAcrossBatches(ranked, maxFindings);
      result.unlocated = result.drafts.filter(draft => !draft.located).length;
    }

    // A continuity run that was compared with no entry of Jatkuvuuskirja says so in its record: "Ei havaintoja"
    // from three short summaries is not what it is from the book's confirmed entries (review of stage P5, A-04).
    // 'no-entries': the chapters before hold none; 'no-lines': they do, and none went out (none of them is about
    // anything the text names, or the author left the part out)
    if (continuity && succeeded > 0 && ledgerLines === 0) result.basis = params.ledger === false ? 'no-entries' : 'no-lines';

    // A feedback run in parts says so whatever the outcome: the writer must
    // know that the model did not see the chapter whole.
    const failed = result.failed.length > 0 ? result.failed[0].message : null;
    const firstFailure = [failed, plan.message].filter(Boolean).join(' ') || null;
    if (stopped || cancelled) {
      result.outcome = 'stopped';
      result.message = firstFailure;
    } else if (continuity && skipped === plan.batches.length) {
      result.outcome = 'blocked';
      result.message = nothingToCompare(folderName);
    } else if (succeeded === 0 && failedBatches > 0) {
      result.outcome = 'failed';
      result.message = firstFailure;
    } else if (result.failed.length > 0 || result.done < result.batches) {
      result.outcome = 'partial';
      result.message = firstFailure;
    } else {
      result.outcome = 'ok';
      result.message = plan.message;
    }
    return result;
  }

  const done = work().catch((error) => {
    result.outcome = 'failed';
    result.failed.push({ index: result.done, reason: 'exception', message: unexpected(error) });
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

module.exports = {
  REVIEW,
  LABELS,
  NONE_MARKERS,
  SEVERITY_WORDS,
  buildReviewTask,
  renderReviewRequest,
  selectReviewLines,
  planBatches,
  planReview,
  answerRoom,
  parseFindings,
  answerRowsEnd,
  countsAsCard,
  judgeBatch,
  anchorQuote,
  anchorFindings,
  contextSources,
  ledgerSources,
  ledgerReference,
  hasBackground,
  deniesItself,
  confirmTask,
  confirmRules,
  confirms,
  parseVerdicts,
  nameEntries,
  resolveSource,
  anchorReference,
  fixChanges,
  pickAcrossBatches,
  runReview,
  nothingToCompare
};
