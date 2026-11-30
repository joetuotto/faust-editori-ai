/**
 * Tunnista juonilangat: plot threads proposed from the book, never written by themselves
 *
 * The command of the Projekti tab moved to the one request layer in the
 * long-manuscript stage P5 (role analysis, the context builder's `threads`
 * profile). The model reads, of every chapter, its number, its title and the
 * summary in use, or the beginning of its text when it has no summary, and the
 * open promises of Jatkuvuuskirja. A chapter marked "Ei tekoälylle" gives
 * nothing: not its text, not its summary, not its entries. The answer is plain
 * labelled lines (LANKA, LAJI, LUVUT, TILA, KUVAUS, KYSYMYS), never JSON.
 *
 * What comes back is a list of proposals. Nothing is written to
 * project.plotThreads here: the author confirms a proposal, and only then does
 * it become a thread beside the ones that are there (threadFromProposal). The
 * old command replaced the whole list with the model's answer.
 *
 * A book that does not fit one request is read in parts of consecutive
 * chapters; the parts are cut once, by the characters per token measured when
 * the run starts, and every request of the run is built by that measurement.
 *
 * The context builder and the request layer arrive as arguments
 * (test/services/threadPass.test.js); runBookThreads binds the app's own.
 */

const { plainView } = require('../../editor/plainView.js');
const { formatCount } = require('../format.fi.js');
const { readSummary } = require('../project/chapterSummary.js');
const { flatChapters, isChapterNumber, compareChapterNumbers } = require('../project/chapterTimes.js');
// The ledger is read for a request only through its own selectors: they leave out the chapters marked "Ei tekoälylle"
const { numberedChapters, openPromises, formatEntryLine } = require('../story/ledger.js');

const THREADS = Object.freeze({
  // The visible answer: at most eight threads of six short lines
  ANSWER_TOKENS: 1500,
  // Sent without reasoning, as the other passes that read and list (summaryPass.js); the gateway takes that as
  // a hint only, so this much is still reserved for a model that reasons anyway
  THINKING: 'off',
  REASONING_TOKENS: 1000,
  REASONING_SHARE: 0.5,
  MAX_THREADS: 8,
  MAX_PARSED: 12,
  MAX_QUESTIONS: 3,
  // Of one chapter: its summary as it is sent elsewhere, or this much of the beginning of its text
  SUMMARY_CHARS: 600,
  TEXT_CHARS: 1200,
  OPEN_PROMISES: 10,
  // A book that goes in parts: each part takes at most this share of the room
  PART_MARGIN: 0.9,
  BATCH_MIN_CHARS: 1200,
  NAME_MAX_CHARS: 200,
  DESCRIPTION_MAX_CHARS: 400,
  ACTION: 'threads',
  ACTION_LABEL: 'Tunnista juonilangat'
});

const TEXT = Object.freeze({
  label: 'Tunnista juonilangat',
  again: 'Tunnista juonilangat uudelleen',
  busy: 'Tunnistetaan…',
  tip: 'Tekoäly lukee lukujen tiivistelmät ja ehdottaa juonilankoja. Ehdotus tulee juonilangaksi vasta, kun vahvistat sen. Nykyiset juonilangat säilyvät.',
  proposals: 'Ehdotetut juonilangat',
  hint: 'Ehdotus tulee juonilangaksi vasta, kun vahvistat sen. Vahvistamattomat ehdotukset eivät tallennu projektiin: ne poistuvat, kun avaat toisen projektin tai suljet sovelluksen.',
  confirm: 'Vahvista',
  reject: 'Hylkää',
  confirmAll: 'Vahvista kaikki',
  close: 'Sulje',
  exists: 'on jo juonilangoissa',
  existsTip: 'Samanniminen juonilanka on jo luettelossa. Hylkää ehdotus tai nimeä vanha lanka uudelleen.',
  open: 'Avoin',
  resolved: 'Ratkaistu',
  show: 'Näytä',
  untitled: 'Nimetön juonilanka',
  // The line under the proposals (proposalModels)
  modelOne: 'Malli',
  modelMany: 'Mallit',
  stopped: 'Pyyntö pysäytettiin.',
  nothingToRead: 'Kirjassa ei ole lukuja, joista juonilangat voisi tunnistaa.',
  allProtected: 'Kaikki luvut on merkitty ”Ei tekoälylle”. Mitään ei lähetetä.'
});

// Reasons, written to stand after 'Juonilankojen tunnistus epäonnistui: ' (menu spec B.12)
const REASONS = Object.freeze({
  overBudget: 'lukujen tiivistelmät eivät mahdu mallin ikkunaan. Suurenna mallin ikkunaa tietopaneelin Tekoäly-välilehdellä',
  refusal: 'malli kieltäytyi tehtävästä',
  promptTruncated: 'malli ei nähnyt koko tekstiä. Tarkista mallin ikkunan koko tietopaneelin Tekoäly-välilehdeltä',
  reasoningExhausted: 'mallin päättely käytti koko vastausrajan. Suurenna mallin päättelyvaraa tietopaneelin Tekoäly-välilehdellä',
  empty: 'malli palautti tyhjän vastauksen',
  unparsed: 'mallin vastausta ei voitu tulkita. Se ei ollut pyydetyssä muodossa',
  noAnswer: 'tekoäly ei palauttanut vastausta',
  unexpected: 'pyyntö epäonnistui odottamatta'
});

// Stored thread types (src/utils/constants.js) by the words a model may write, Finnish first
const TYPE_WORDS = Object.freeze({
  main_plot: ['pääjuoni', 'pääjuonen', 'main plot', 'main_plot'],
  subplot: ['sivujuoni', 'subplot'],
  mystery: ['arvoitus', 'mysteeri', 'mystery'],
  character_arc: ['hahmon kehityskaari', 'kehityskaari', 'hahmonkehitys', 'character arc', 'character_arc'],
  relationship: ['ihmissuhde', 'suhde', 'relationship'],
  theme: ['teema', 'theme'],
  romance: ['rakkausjuoni', 'romanssi', 'romance']
});
const TYPE_LABELS = Object.freeze({
  main_plot: 'Pääjuoni', subplot: 'Sivujuoni', mystery: 'Arvoitus', character_arc: 'Hahmon kehityskaari',
  relationship: 'Ihmissuhde', theme: 'Teema', romance: 'Rakkausjuoni'
});

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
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
const oneLine = (value, max) => asText(value).replace(/\s+/g, ' ').trim().slice(0, max);
const fold = (value) => asText(value).replace(/\s+/g, ' ').trim().toLocaleLowerCase('fi');

/** '1 juonilanka', '4 juonilankaa'; '1 ehdotus', '4 ehdotusta'. */
const threadCount = (n) => (n === 1 ? '1 juonilanka' : `${formatCount(n)} juonilankaa`);
const proposalCount = (n) => (n === 1 ? '1 ehdotus' : `${formatCount(n)} ehdotusta`);

// ---------------------------------------------------------------------------
// What is sent
// ---------------------------------------------------------------------------

// The beginning of a text in at most `max` characters, cut at a line or at a word, without the author's notes
function head(text, max) {
  const plain = plainView(asText(text)).text.split(/\r\n|\r|\n/).map(line => line.trim()).filter(Boolean).join('\n');
  if (plain.length <= max) return plain;
  const cut = Math.max(plain.lastIndexOf('\n', max), plain.lastIndexOf(' ', max));
  return `${plain.slice(0, cut > 0 ? cut : max).trimEnd()} …`;
}

/**
 * What the book gives the request: of every chapter that may be sent, its number, title and summary or the
 * beginning of its text, and the open promises of Jatkuvuuskirja.
 * @param {object} project
 * @returns {{chapters: Array<{id: string, number: number, title: string, from: 'summary'|'text', text: string}>,
 *   leftOut: number, promises: string[], anchorId: string|null}} leftOut: the chapters marked "Ei tekoälylle";
 *   anchorId: a chapter the request can be built on (the first that may be sent)
 */
function threadMaterial(project) {
  const chapters = [];
  let leftOut = 0;
  for (const row of numberedChapters(project)) {
    if (row.chapter.noAI === true) {
      leftOut += 1;
      continue;
    }
    // The summary in use: a proposal that waits for the author's decision is never read as one (chapterSummary.js)
    const summary = head(readSummary(row.chapter), THREADS.SUMMARY_CHARS).replace(/\s*\n\s*/g, ' ');
    const text = summary || head(row.chapter.content, THREADS.TEXT_CHARS);
    if (!text) continue;
    chapters.push({ id: row.id, number: row.number, title: row.title, from: summary ? 'summary' : 'text', text });
  }
  const promises = openPromises(project, { forModel: true, newestFirst: true, limit: THREADS.OPEN_PROMISES })
    .map(row => formatEntryLine(row));
  return { chapters, leftOut, promises, anchorId: chapters.length > 0 ? chapters[0].id : null };
}

/** One chapter as the request shows it. */
function chapterBlock(chapter) {
  const name = chapter.title ? `Luku ${chapter.number}: ${chapter.title}` : `Luku ${chapter.number}`;
  return `${name}${chapter.from === 'text' ? ' (luvun alku, ei tiivistelmää)' : ''}\n${chapter.text}`;
}

/** The payload of one request: the chapters, then the open promises. */
function threadPayload(chapters, promises) {
  const blocks = chapters.map(chapterBlock);
  if (Array.isArray(promises) && promises.length > 0) blocks.push(`Avoimet lupaukset:\n${promises.join('\n')}`);
  return blocks.join('\n\n');
}

function threadRules(max = THREADS.MAX_THREADS) {
  return [
    '- Tunnista kirjan juonilangat: tarinalinjat ja avoimet kysymykset, jotka jatkuvat luvusta toiseen. Nojaa vain siihen, mitä <luvut> sanoo. Älä keksi lankoja äläkä arvaile, mitä myöhemmin tapahtuu.',
    '- <luvut> sisältää jokaisesta luvusta numeron, nimen ja tiivistelmän tai, jos tiivistelmää ei ole, luvun alun. Avoimet lupaukset ovat kirjailijan vahvistamia kirjauksia: lupaus, jota ei ole lunastettu, on avoin lanka.',
    '- Jokainen juonilanka on täsmälleen tässä muodossa:',
    'LANKA: lyhyt nimi',
    'LAJI: pääjuoni, sivujuoni, arvoitus, hahmon kehityskaari, ihmissuhde tai teema',
    'LUVUT: niiden lukujen numerot, joissa lanka on mukana, pilkuilla erotettuina',
    'TILA: avoin, tai ratkaistu ja sen luvun numero, jossa lanka ratkeaa',
    'KUVAUS: mistä langassa on kyse, yksi virke',
    `KYSYMYS: avoin kysymys, johon tarina ei ole vielä vastannut; rivin voi jättää pois tai toistaa enintään ${THREADS.MAX_QUESTIONS} kertaa`,
    '- Jätä tyhjä rivi lankojen väliin. Älä numeroi, älä käytä lihavointia, älä kirjoita johdantoa tai yhteenvetoa.',
    '- Jos juonilankoja ei voi tunnistaa, vastaa vain: EI JUONILANKOJA',
    `- Enintään ${max} juonilankaa. Valitse tärkeimmät.`
  ];
}

/**
 * The task object of the context builder: the rules, the chapters in <luvut> and what is asked. `part` of
 * `parts` (counted from 1) when the book goes in several requests.
 */
function threadTask({ part = 1, parts = 1 } = {}) {
  const whole = !(parts > 1);
  return {
    id: 'threads',
    rules: threadRules(),
    payloadTag: 'luvut',
    payloadLabel: 'lukujen tiivistelmät',
    instruction: whole
      ? 'Tunnista näistä luvuista kirjan juonilangat.'
      : `Luvut ovat kirjan osa ${part}/${parts}. Tunnista näistä luvuista juonilangat.`,
    instructionLabel: 'tehtävä',
    answerTokens: THREADS.ANSWER_TOKENS
  };
}

// The tokens added to the answer for a model that reasons although it was asked not to
function reasoningReserve(probe) {
  if (!probe || !Number.isFinite(probe.budgetTokens)) return THREADS.REASONING_TOKENS;
  return Math.min(THREADS.REASONING_TOKENS, Math.floor(Math.max(0, probe.budgetTokens) * THREADS.REASONING_SHARE));
}

// The measurement a built request was counted with, as the context session reports it (Built.budget)
function measureOf(built) {
  const budget = built && built.budget;
  if (!budget || !Number.isFinite(budget.charsPerToken) || !(budget.charsPerToken > 0)) return null;
  return { charsPerToken: budget.charsPerToken, calibrated: budget.calibrated === true };
}

/**
 * Everything that is decided before the first request: the room the model has and the parts the chapters go
 * in. A book that fits goes whole; one that does not is cut into runs of consecutive chapters of at most
 * PART_MARGIN of the room. The open promises go with the last part: they are the newest of the book.
 * @param {{material: object, build: (task: object, measure?: object) => object}} input
 * @returns {{batches: Array<{index: number, chapters: Array, promises: string[]}>, reserve: number, maxChars: number,
 *   measure: null|object, blocked: null|{reason: string, message: string}}}
 */
function planThreads({ material, build } = {}) {
  const plan = { batches: [], reserve: 0, maxChars: 0, measure: null, blocked: null };
  const chapters = material && Array.isArray(material.chapters) ? material.chapters : [];
  const promises = material && Array.isArray(material.promises) ? material.promises : [];
  if (chapters.length === 0) {
    plan.blocked = material && material.leftOut > 0
      ? { reason: 'noAI', message: TEXT.allProtected }
      : { reason: 'empty', message: TEXT.nothingToRead };
    return plan;
  }

  // Built once without the chapters: what is left of the window is the room for them
  const probe = build({ ...threadTask(), payload: '' }) || {};
  if (probe.blocked && probe.blocked !== 'empty') {
    plan.blocked = { reason: String(probe.blocked), message: probe.blocked === 'noAI' ? TEXT.allProtected : TEXT.nothingToRead };
    return plan;
  }
  plan.reserve = reasoningReserve(probe);
  plan.measure = measureOf(probe);
  const hasBudget = Number.isFinite(probe.budgetTokens) && probe.budgetTokens > 0
    && Number.isFinite(probe.charsPerToken) && probe.charsPerToken > 0;
  const used = Number.isFinite(probe.totalChars) ? probe.totalChars : 0;
  const available = hasBudget ? Math.floor((probe.budgetTokens - plan.reserve) * probe.charsPerToken) - used - 40 : Infinity;

  const whole = threadPayload(chapters, promises);
  plan.maxChars = Number.isFinite(available) ? Math.max(THREADS.BATCH_MIN_CHARS, available) : Infinity;
  if (whole.length <= plan.maxChars) {
    plan.batches = [{ index: 0, chapters, promises }];
    return plan;
  }

  // Parts of consecutive chapters; a chapter is never split, and one that is over the limit alone goes alone
  const max = clamp(Math.floor(available * THREADS.PART_MARGIN), THREADS.BATCH_MIN_CHARS, Infinity);
  plan.maxChars = max;
  let current = [];
  let size = 0;
  const groups = [];
  for (const chapter of chapters) {
    const cost = chapterBlock(chapter).length + 2;
    if (current.length > 0 && size + cost > max) {
      groups.push(current);
      current = [];
      size = 0;
    }
    current.push(chapter);
    size += cost;
  }
  if (current.length > 0) groups.push(current);
  plan.batches = groups.map((group, index) => ({ index, chapters: group, promises: index === groups.length - 1 ? promises : [] }));
  return plan;
}

// ---------------------------------------------------------------------------
// The answer
// ---------------------------------------------------------------------------

const LABELS = Object.freeze({
  name: ['LANKA', 'JUONILANKA', 'NIMI', 'THREAD', 'NAME'],
  type: ['LAJI', 'TYYPPI', 'TYPE'],
  chapters: ['LUVUT', 'LUKU', 'CHAPTERS'],
  state: ['TILA', 'STATUS', 'STATE'],
  description: ['KUVAUS', 'DESCRIPTION'],
  question: ['KYSYMYS', 'KYSYMYKSET', 'AVOIN KYSYMYS', 'QUESTION']
});
const NONE_MARKERS = ['EI JUONILANKOJA', 'EI LANKOJA', 'NO THREADS', 'NO PLOT THREADS'];

const FIELD_OF = new Map();
for (const [field, names] of Object.entries(LABELS)) for (const name of names) FIELD_OF.set(name, field);
const alternation = (names) => names.map(name => name.replace(/ /g, '\\s+')).join('|');
const LABEL_NAMES = alternation(Array.from(FIELD_OF.keys()).sort((a, b) => b.length - a.length));
const LABEL_LINE = new RegExp(`^\\s*(?:(?:[-*•+]|\\d{1,3}[.)])\\s+)?(?:#{1,6}\\s+)?[*_\`]{0,3}\\s*(${LABEL_NAMES})\\s*[*_\`]{0,3}\\s*[:：]\\s*[*_\`]{0,3}\\s*(.*)$`, 'iu');
const NONE_LINE = new RegExp(`^[\\s\\p{P}\\p{S}]*(?:${alternation(NONE_MARKERS)})[\\s\\p{P}\\p{S}]*$`, 'iu');
const FENCE_LINE = /^\s*(?:```|~~~)[\w-]*\s*$/;
const THINK_BLOCK = /^\s*<(think|thinking|reasoning)>[\s\S]*?<\/\1>\s*/i;
const THINK_OPEN = /^\s*<(?:think|thinking|reasoning)>/i;
const NO_VALUE = /^(?:[-–—‐]+|ei ole|ei|none|n\/a)\.?$/iu;

// The request layer removes reasoning in the main process; this is the second line
function stripReasoning(text) {
  let rest = text;
  while (THINK_BLOCK.test(rest)) rest = rest.replace(THINK_BLOCK, '');
  return THINK_OPEN.test(rest) ? '' : rest;
}

// A stored thread type from the word a model wrote; a word that is none of them is a subplot
function readType(value) {
  const word = fold(value).replace(/[.!]+$/, '');
  for (const [type, words] of Object.entries(TYPE_WORDS)) {
    if (words.some(candidate => word === candidate || word.startsWith(`${candidate} `) || word.startsWith(`${candidate},`))) return type;
  }
  return 'subplot';
}

// A chapter number of a model's line: a whole number (4), or a chapter under another as the request numbered it
// ('2.1', chapterTimes.chapterNumbers). A full stop that ends the line is no part of it
const NUMBER_TOKEN = /(?<![\d.])\d{1,4}(?:\.\d{1,4})*(?![\d]|\.\d)/g;
const numberOf = (token) => (/^\d+$/.test(token) ? Number(token) : token);

// Chapter numbers of a LUVUT line: '1, 3, 4', '1–3', 'luvut 2 ja 4', '2.1, 3'; a run is read between whole numbers
function readChapters(value) {
  const numbers = new Set();
  const text = asText(value);
  const RANGE = /(?<![\d.])(\d{1,4})\s*[-–—]\s*(\d{1,4})(?![\d]|\.\d)/g;
  let match;
  while ((match = RANGE.exec(text)) !== null) {
    const low = Number(match[1]);
    const high = Number(match[2]);
    if (high >= low && high - low <= 500) for (let n = low; n <= high; n++) numbers.add(n);
  }
  for (const single of text.replace(RANGE, ' ').match(NUMBER_TOKEN) || []) numbers.add(numberOf(single));
  return Array.from(numbers).filter(isChapterNumber).sort(compareChapterNumbers);
}

// 'avoin' | 'ratkaistu luvussa 4' | 'ratkaistu (4)' | 'ratkaistu luvussa 2.1'
function readState(value) {
  const text = fold(value);
  const resolved = /^(?:ratkais|ratken|resolved|solved|closed)/.test(text);
  NUMBER_TOKEN.lastIndex = 0;
  const number = resolved ? NUMBER_TOKEN.exec(text) : null;
  NUMBER_TOKEN.lastIndex = 0;
  return { resolved, resolvedIn: number && isChapterNumber(numberOf(number[0])) ? numberOf(number[0]) : null };
}

/**
 * Read a model's answer as proposals. The fields may come in any order; a second LANKA starts the next
 * thread; a thread without a name is no thread.
 * @param {string} answerText
 * @param {{max?: number}} [options]
 * @returns {{threads: Array<{name: string, type: string, chapters: number[], resolved: boolean, resolvedIn: number|null,
 *   description: string, questions: string[]}>, none: boolean, extra: number, format: 'ok'|'empty'|'unparsed'}}
 */
function parseThreads(answerText, options) {
  const max = options && options.max > 0 ? options.max : THREADS.MAX_PARSED;
  const out = { threads: [], none: false, extra: 0, format: 'ok' };
  const text = stripReasoning(asText(answerText).replace(/\r\n?/g, '\n'));
  if (!text.trim()) {
    out.format = 'empty';
    return out;
  }

  const all = [];
  let current = null;
  let field = null;
  for (const line of text.split('\n')) {
    if (FENCE_LINE.test(line)) {
      field = null;
      continue;
    }
    const match = LABEL_LINE.exec(line);
    if (match) {
      const name = FIELD_OF.get(match[1].toUpperCase().replace(/\s+/g, ' '));
      const value = match[2].replace(/[*_`]+$/, '').trim();
      if (!current || (name === 'name' && 'name' in current)) {
        current = { questions: [] };
        all.push(current);
      }
      if (name === 'question') {
        if (value && !NO_VALUE.test(value)) current.questions.push(value);
        field = null;
      } else if (!(name in current)) {
        current[name] = value;
        field = name;
      } else {
        field = null;
      }
      continue;
    }
    if (!line.trim()) {
      field = null;
      continue;
    }
    if (NONE_LINE.test(line)) {
      out.none = true;
      field = null;
      continue;
    }
    // A value that runs over a line break
    if (current && field && (field === 'description' || field === 'name')) current[field] += ` ${line.trim()}`;
  }

  const seen = new Set();
  for (const raw of all) {
    const name = oneLine(raw.name, THREADS.NAME_MAX_CHARS).replace(/^["”“«»]+|["”“«»]+$/g, '');
    if (!name || seen.has(fold(name))) continue;
    if (out.threads.length >= max) {
      out.extra += 1;
      continue;
    }
    seen.add(fold(name));
    const state = readState(raw.state);
    out.threads.push({
      name,
      type: readType(raw.type),
      chapters: readChapters(raw.chapters),
      resolved: state.resolved,
      resolvedIn: state.resolvedIn,
      description: oneLine(raw.description, THREADS.DESCRIPTION_MAX_CHARS),
      questions: raw.questions.map(question => oneLine(question, THREADS.DESCRIPTION_MAX_CHARS)).filter(Boolean).slice(0, THREADS.MAX_QUESTIONS)
    });
  }
  // Text came back and nothing in it could be read: that is a failed call
  if (out.threads.length === 0 && !out.none) out.format = 'unparsed';
  return out;
}

/**
 * The proposals of several parts as one list: threads of the same name are one thread (their chapters
 * together; resolved when the later part says so), in the order they were first named, at most `max`.
 */
function mergeProposals(lists, max = THREADS.MAX_THREADS) {
  const byName = new Map();
  for (const list of Array.isArray(lists) ? lists : []) {
    for (const thread of Array.isArray(list) ? list : []) {
      const key = fold(thread.name);
      const had = byName.get(key);
      if (!had) {
        byName.set(key, { ...thread, chapters: thread.chapters.slice(), questions: thread.questions.slice() });
        continue;
      }
      had.chapters = Array.from(new Set(had.chapters.concat(thread.chapters))).sort(compareChapterNumbers);
      had.resolved = thread.resolved;
      had.resolvedIn = thread.resolved ? thread.resolvedIn : null;
      if (!had.description) had.description = thread.description;
      had.questions = Array.from(new Set(had.questions.concat(thread.questions))).slice(0, THREADS.MAX_QUESTIONS);
    }
  }
  return Array.from(byName.values()).slice(0, max);
}

/**
 * What one answer is worth. The first matching row wins.
 * @returns {{status: 'ok', threads: Array} | {status: 'stopped'} | {status: 'failed', reason: string, message: string}}
 */
function judgeAnswer(answer) {
  const failed = (reason, message) => ({ status: 'failed', reason, message });
  if (!answer || typeof answer !== 'object') return failed('no-answer', REASONS.noAnswer);
  if (answer.cancelled) return { status: 'stopped' };
  if (answer.ok === false) {
    const code = answer.error && answer.error.code ? String(answer.error.code) : 'error';
    // The request layer's own sentence, as it is: the caller shows it (a stop and the switch as they are)
    return failed(code, answer.error && answer.error.message ? String(answer.error.message) : REASONS.noAnswer);
  }
  if (answer.refused) return failed('refusal', REASONS.refusal);
  if (answer.promptTruncated) return failed('prompt-truncated', REASONS.promptTruncated);
  const parsed = parseThreads(answer.text);
  if (parsed.format === 'empty' && answer.truncated && answer.sawThinking) return failed('reasoning-exhausted', REASONS.reasoningExhausted);
  if (parsed.format === 'empty') return failed('empty', REASONS.empty);
  if (parsed.format === 'unparsed') return failed('unparsed', REASONS.unparsed);
  // A cut answer: its last thread may be half a thread
  const threads = answer.truncated && parsed.threads.length > 0 ? parsed.threads.slice(0, -1) : parsed.threads;
  return { status: 'ok', threads };
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

function defaultRunId() {
  const random = Math.floor(Math.random() * 36 ** 4).toString(36).padStart(4, '0');
  return `t-${Date.now().toString(36)}-${random}`;
}

/**
 * Propose the plot threads of a book: plan, then one request, or one per part, one after another. `done`
 * never rejects.
 * @param {object} params
 * @param {object} params.material the result of threadMaterial
 * @param {(task: object, measure?: object) => object} params.build the context builder bound to the project and role
 * @param {(request: object) => {result: Promise<object>, cancel: Function}} params.request
 * @param {(progress: {step: number, steps: number}) => void} [params.onProgress] before every request
 * @param {() => string} [params.makeId]
 * @returns {{done: Promise<object>, cancel: () => void}}
 *
 * The result: { runId, outcome: 'ok'|'partial'|'failed'|'stopped'|'blocked', proposals, requests, parts, chapters,
 * leftOut, reason, message, model, logId }. `proposals` is what was read, also of a run that failed midway
 * ('partial'); `chapters` the chapters that were sent; `leftOut` the chapters marked "Ei tekoälylle".
 */
function runThreads(params) {
  const { material, build, request, onProgress } = params || {};
  const runId = params && typeof params.makeId === 'function' ? params.makeId() : defaultRunId();
  let cancelled = false;
  let active = null;

  const result = {
    runId, outcome: 'ok', proposals: [], requests: 0, parts: 0, chapters: 0,
    leftOut: material && Number.isFinite(material.leftOut) ? material.leftOut : 0,
    reason: null, message: null, model: null, logId: null
  };
  const end = (outcome, reason, message) => {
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

  async function work() {
    const plan = planThreads({ material, build });
    if (plan.blocked) return end('blocked', plan.blocked.reason, plan.blocked.message);
    const count = plan.batches.length;
    result.parts = count;

    const lists = [];
    for (const batch of plan.batches) {
      report(batch.index + 1, count);
      if (cancelled) {
        // What the parts before gave is kept as proposals
        result.proposals = mergeProposals(lists);
        return end('stopped', 'cancelled', null);
      }

      const task = threadTask({ part: batch.index + 1, parts: count });
      const sized = { ...task, answerTokens: task.answerTokens + plan.reserve };
      // Every part by the plan's measurement of characters per token
      const built = (plan.measure
        ? build({ ...sized, payload: threadPayload(batch.chapters, batch.promises) }, plan.measure)
        : build({ ...sized, payload: threadPayload(batch.chapters, batch.promises) })) || {};
      let judged;
      if (built.blocked) judged = { status: 'failed', reason: String(built.blocked), message: built.blocked === 'noAI' ? TEXT.allProtected : TEXT.nothingToRead };
      else if (built.overBudget) judged = { status: 'failed', reason: 'over-budget', message: REASONS.overBudget };
      else {
        active = request({
          system: built.system,
          messages: built.messages,
          maxTokens: sized.answerTokens,
          thinking: THREADS.THINKING,
          temperature: 0,
          meta: { action: THREADS.ACTION, actionLabel: THREADS.ACTION_LABEL, instruction: '', runId }
        });
        result.requests += 1;
        const answer = await active.result;
        active = null;
        if (answer && !result.model && answer.model) result.model = answer.model;
        if (answer && !result.logId && answer.logId) result.logId = answer.logId;
        judged = judgeAnswer(answer);
        // An answer that came but named no thread it could read: its usage row says so (the P11 follow-up 1)
        if (judged.status === 'failed' && judged.reason === 'unparsed') tellUnusable(params && params.markUnusable, answer, 'unreadable');
      }

      if (judged.status === 'stopped') {
        result.proposals = mergeProposals(lists);
        return end('stopped', 'cancelled', null);
      }
      if (judged.status === 'failed') {
        // What the parts before gave is kept as proposals; the failure is said
        result.proposals = mergeProposals(lists);
        return end(result.proposals.length > 0 ? 'partial' : 'failed', judged.reason, judged.message);
      }
      lists.push(judged.threads);
      result.chapters += batch.chapters.length;
    }
    result.proposals = mergeProposals(lists);
    return result;
  }

  const done = work().catch((error) => {
    active = null;
    const detail = error && error.message ? ` (${error.message})` : '';
    return end('failed', 'exception', REASONS.unexpected + detail);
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
 * The run over the app's own context session and request layer: the role is analysis. The project is read
 * when the run starts; the request is built on the first chapter that may be sent, and nothing of that
 * chapter's text goes along but what the chapter list itself holds.
 * @param {{getProject: () => object, onProgress?: Function}} input
 */
function runBookThreads({ getProject, onProgress } = {}) {
  // Required here, not at load: the pure part of this file is tested without them
  const { getAIClient } = require('./aiClient.js');
  const { getContextSession } = require('./contextSession.js');
  const material = threadMaterial(getProject());
  return runThreads({
    material,
    build: (task, measure) => getContextSession().build({
      task, project: getProject(), chapterId: material.anchorId, text: '', role: 'analysis', answerTokens: task.answerTokens, measure
    }),
    request: (options) => getAIClient().request({ role: 'analysis', ...options, retryOnEmpty: true }),
    markUnusable: (answer, reason) => getAIClient().markUnusable(answer, reason),
    onProgress
  });
}

// ---------------------------------------------------------------------------
// From a proposal to a thread
// ---------------------------------------------------------------------------

/** True when the project already has a thread of the proposal's name: it is not added a second time. */
function alreadyThread(proposal, threads) {
  const name = fold(proposal && proposal.name);
  return !!name && (Array.isArray(threads) ? threads : []).some(thread => isRecord(thread) && fold(thread.name) === name);
}

// The chapters as the request numbered them, and where each stands in project.structure (the old thread
// displays count chapters by their top-level place)
function chapterPlaces(project) {
  const top = new Map();
  (project && Array.isArray(project.structure) ? project.structure : []).forEach((item, index) => {
    for (const chapter of flatChapters([item])) top.set(chapter.id, index);
  });
  const byNumber = new Map();
  numberedChapters(project).forEach((row, index) => byNumber.set(row.number, { chapterId: row.id, chapterIndex: top.has(row.id) ? top.get(row.id) : index }));
  return byNumber;
}

/**
 * The stored thread a confirmed proposal becomes: the shape the thread form and the thread displays read.
 * @param {object} proposal one of a run's proposals
 * @param {object} project
 * @param {{now?: string, makeId?: () => string, model?: string|null}} [meta]
 */
function threadFromProposal(proposal, project, meta) {
  const info = isRecord(meta) ? meta : {};
  const now = info.now || new Date().toISOString();
  const places = chapterPlaces(project);
  const mentioned = (Array.isArray(proposal.chapters) ? proposal.chapters : []).map(number => places.get(number)).filter(Boolean);
  const first = mentioned[0] || null;
  const resolvedAt = proposal.resolved ? (places.get(proposal.resolvedIn) || mentioned[mentioned.length - 1] || null) : null;
  const last = mentioned.concat(resolvedAt ? [resolvedAt] : []).reduce((max, place) => Math.max(max, place.chapterIndex), first ? first.chapterIndex : 0);
  return {
    id: typeof info.makeId === 'function' ? info.makeId() : `thread_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`,
    name: oneLine(proposal.name, THREADS.NAME_MAX_CHARS),
    description: asText(proposal.description),
    type: Object.prototype.hasOwnProperty.call(TYPE_LABELS, proposal.type) ? proposal.type : 'subplot',
    status: proposal.resolved ? 'resolved' : 'active',
    priority: 'medium',
    introduced: first ? { chapterIndex: first.chapterIndex, chapterId: first.chapterId } : null,
    developments: mentioned.slice(1).map(place => ({ chapterIndex: place.chapterIndex, chapterId: place.chapterId, timestamp: now })),
    resolved: resolvedAt ? { chapterIndex: resolvedAt.chapterIndex, chapterId: resolvedAt.chapterId } : null,
    openQuestions: Array.isArray(proposal.questions) ? proposal.questions.slice() : [],
    lastMentioned: last,
    relatedCharacters: [],
    relatedLocations: [],
    keyEvents: [],
    resolution: '',
    notes: '',
    source: 'ai',
    model: info.model || null,
    created: now,
    modified: now
  };
}

/**
 * Chapter numbers in words, runs of consecutive numbers joined: 'luku 2', 'luvut 1, 3–4'; a chapter under another
 * by itself: 'luvut 1–2, 2.1, 3'. '' for none.
 * @param {Array<number|string>} numbers in reading order
 */
function chapterWords(numbers) {
  const list = (Array.isArray(numbers) ? numbers : []).filter(isChapterNumber);
  if (list.length === 0) return '';
  const ranges = [];
  let first = list[0];
  let previous = list[0];
  for (const number of list.slice(1).concat([null])) {
    if (number !== null && Number.isInteger(number) && Number.isInteger(previous) && number === previous + 1) {
      previous = number;
      continue;
    }
    ranges.push(first === previous ? String(first) : `${first}–${previous}`);
    first = number;
    previous = number;
  }
  return `${list.length === 1 ? 'luku' : 'luvut'} ${ranges.join(', ')}`;
}

/**
 * The chapters a stored thread names, as the book numbers them now, in reading order and each once: where the
 * thread is introduced, where it develops and where it is resolved. A place stored with its chapter's id (a
 * confirmed proposal) is that chapter's number; a bare place (the thread form, an old file) is the place
 * counted from one. The thread's card lists these (review of stage P5, A-07: a proposal of chapters 1, 3–4
 * read "Luvut 1–4" once confirmed).
 * @param {object} thread a thread of project.plotThreads
 * @param {object} project
 * @returns {number[]}
 */
function threadChapters(thread, project) {
  if (!isRecord(thread)) return [];
  const byId = new Map(numberedChapters(project).map(row => [row.id, row.number]));
  const numbers = new Set();
  const take = (place) => {
    if (isRecord(place)) {
      if (byId.has(place.chapterId)) numbers.add(byId.get(place.chapterId));
      else if (Number.isInteger(place.chapterIndex) && place.chapterIndex >= 0) numbers.add(place.chapterIndex + 1);
    } else if (Number.isInteger(place) && place >= 0) {
      numbers.add(place + 1);
    }
  };
  take(thread.introduced);
  for (const development of Array.isArray(thread.developments) ? thread.developments : []) take(development);
  take(thread.resolved);
  // In reading order: 2 before 2.1 before 3 (a chapter under another is numbered 2.1)
  return Array.from(numbers).sort(compareChapterNumbers);
}

/**
 * A run's proposals without those whose name the author has rejected earlier in this session: a rejected
 * proposal is not offered again by the next run (review of stage P5, A-08).
 * @param {Array<object>} proposals
 * @param {Iterable<string>} rejected the names of the rejected proposals, as they were written
 * @returns {{proposals: Array<object>, rejected: number}} rejected: how many were left out
 */
function withoutRejected(proposals, rejected) {
  const list = Array.isArray(proposals) ? proposals : [];
  const names = new Set(Array.from(rejected || []).map(fold).filter(Boolean));
  if (names.size === 0) return { proposals: list, rejected: 0 };
  const kept = list.filter(item => !names.has(fold(item && item.name)));
  return { proposals: kept, rejected: list.length - kept.length };
}

/**
 * Vahvista and Vahvista kaikki of the proposed plot threads (review C-07 of stage P5: the split was app.js's and
 * tested by reading its source). Vahvista (`index`): that proposal becomes a thread unless a thread of its name is
 * there already, and it leaves the list either way. Vahvista kaikki (no index): every proposal whose name is not a
 * thread yet, nor one confirmed before it in the same press, becomes a thread; the rest stay as proposals, for the
 * author to decide by hand. Pure: the caller appends `add` to project.plotThreads and keeps `proposals`.
 * @param {{items: Array<object>, model?: string|null}|null} waiting the proposals that wait
 * @param {Array<object>} plotThreads the project's threads now
 * @param {{index?: number, project?: object, now?: string, makeId?: () => string}} [options]
 * @returns {{add: Array<object>, proposals: object|null}} proposals: what waits after the press (null when none);
 *   unchanged (the same object) when nothing could be confirmed
 */
function confirmProposals(waiting, plotThreads, options) {
  const opts = isRecord(options) ? options : {};
  const items = isRecord(waiting) && Array.isArray(waiting.items) ? waiting.items : [];
  const threads = Array.isArray(plotThreads) ? plotThreads : [];
  const meta = { model: isRecord(waiting) ? waiting.model || null : null, now: opts.now, makeId: opts.makeId };
  const left = (list) => (list.length > 0 ? { ...waiting, items: list } : null);
  if (Number.isInteger(opts.index)) {
    const item = items[opts.index];
    if (!item) return { add: [], proposals: waiting || null };
    const add = alreadyThread(item, threads) ? [] : [threadFromProposal(item, opts.project, { ...meta, model: item.model || meta.model })];
    return { add, proposals: left(items.filter((_item, at) => at !== opts.index)) };
  }
  const now = opts.now || new Date().toISOString();
  const add = [];
  const kept = [];
  for (const item of items) {
    if (alreadyThread(item, threads.concat(add))) kept.push(item);
    else add.push(threadFromProposal(item, opts.project, { ...meta, model: item.model || meta.model, now }));
  }
  if (add.length === 0) return { add: [], proposals: waiting || null };
  return { add, proposals: left(kept) };
}

/**
 * A second run of Tunnista juonilangat while the first run's proposals still wait: they are kept (the verifier of
 * stage P5: the second run replaced them without a word). The new run's proposal of a name takes the place of the
 * earlier one of that name; the earlier proposals of other names stay first, the new ones follow.
 * @param {Array<object>} earlier the proposals that waited
 * @param {Array<object>} fresh the new run's proposals
 * @returns {{items: Array<object>, kept: number}} kept: how many of the earlier ones still wait
 */
function keepWaiting(earlier, fresh) {
  const before = Array.isArray(earlier) ? earlier.filter(isRecord) : [];
  const after = Array.isArray(fresh) ? fresh.filter(isRecord) : [];
  const freshByName = new Map(after.map(item => [fold(item.name), item]));
  const used = new Set();
  let kept = 0;
  const items = before.map((item) => {
    const key = fold(item.name);
    if (freshByName.has(key)) {
      used.add(key);
      return freshByName.get(key);
    }
    kept += 1;
    return item;
  });
  for (const item of after) if (!used.has(fold(item.name))) items.push(item);
  return { items, kept };
}

/** How many earlier proposals still wait after a new run, as a sentence; '' for none. */
function waitingSentence(n) {
  const count = Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
  if (count === 0) return '';
  return count === 1
    ? '1 aiempi ehdotus odottaa yhä vahvistusta.'
    : `${formatCount(count)} aiempaa ehdotusta odottaa yhä vahvistusta.`;
}

/**
 * The line under the proposals that names the models they came from, each once, in the list's order: a proposal
 * kept from an earlier run carries the model of its own run (keepWaiting; fix round 1 of the P11 follow-up 1,
 * review C-03: the list named only the newest run's model). '' when none is known.
 * @param {{items?: Array<object>, model?: string|null}|null} proposals
 * @returns {string}
 */
function proposalModels(proposals) {
  const given = isRecord(proposals) ? proposals : {};
  const items = Array.isArray(given.items) ? given.items.filter(isRecord) : [];
  const models = [];
  for (const item of items) {
    const model = asText(item.model || given.model).trim();
    if (model && !models.includes(model)) models.push(model);
  }
  if (models.length === 0) return '';
  return `${models.length === 1 ? TEXT.modelOne : TEXT.modelMany}: ${models.join(', ')}`;
}

/** How many proposals a run left out because the author rejected them earlier, as a sentence; '' for none. */
function rejectedSentence(n) {
  const count = Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
  if (count === 0) return '';
  return count === 1
    ? '1 aiemmin hylkäämäsi ehdotus jätettiin pois.'
    : `${formatCount(count)} aiemmin hylkäämääsi ehdotusta jätettiin pois.`;
}

// ---------------------------------------------------------------------------
// What the command tells when its run ends
// ---------------------------------------------------------------------------

/** How many chapters the run left out because they are marked Ei tekoälylle, as a sentence; '' for none. */
function leftOutSentence(n) {
  const count = Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
  if (count === 0) return '';
  return count === 1
    ? '1 luku on merkitty ”Ei tekoälylle”, joten sitä ei luettu.'
    : `${formatCount(count)} lukua on merkitty ”Ei tekoälylle”, joten niitä ei luettu.`;
}

/**
 * The notice of a finished run. The proposals themselves are listed on the Projekti tab.
 * @param {object} result the run's result; `rejected`: how many of its proposals were left out because the
 *   author rejected them earlier in this session
 * @param {{failureReason: (message: string) => string, asIsNotice: (message: string) => object|null}} words the
 *   app's rule for a failure's reason and for the sentences shown as they are (failureNotice.js)
 * @returns {{show: 'none'} | {show: 'notice', kind: string, text: string, detail?: string, keep: boolean, open: boolean}}
 *   open: the run left proposals, so the notice offers the way to them (Näytä)
 */
function threadsReport(result, words) {
  const given = isRecord(result) ? result : {};
  const found = Array.isArray(given.proposals) ? given.proposals.length : 0;
  const leftOut = leftOutSentence(given.leftOut);
  // Proposals the author rejected earlier in this session are not offered again (withoutRejected)
  const rejected = rejectedSentence(given.rejected);
  // Proposals of an earlier run that still wait beside the new ones, also when the run proposed nothing new
  // (keepWaiting; fix round 1 of the P11 follow-up 1, review C-03)
  const waiting = waitingSentence(given.waiting);
  const failure = (message) => {
    const asIs = words && typeof words.asIsNotice === 'function' ? words.asIsNotice(message) : null;
    if (asIs) return asIs.text;
    const reason = words && typeof words.failureReason === 'function' ? words.failureReason(message) : asText(message).replace(/\.\s*$/, '');
    return `Juonilankojen tunnistus epäonnistui: ${reason}.`;
  };
  if (given.outcome === 'dropped') return { show: 'none' };
  if (given.outcome === 'stopped') return { show: 'notice', kind: 'info', text: TEXT.stopped, keep: false, open: found > 0 };
  if (given.outcome === 'blocked') return { show: 'notice', kind: 'warning', text: asText(given.message) || TEXT.nothingToRead, keep: false, open: false };
  if (given.outcome === 'failed') return { show: 'notice', kind: 'error', text: failure(given.message), keep: true, open: false };
  if (given.outcome === 'partial') {
    return {
      show: 'notice', kind: 'warning',
      text: `Juonilankojen tunnistus jäi kesken: ${proposalCount(found)}.`,
      detail: [failure(given.message), rejected, waiting, leftOut].filter(Boolean).join(' '),
      keep: true, open: found > 0
    };
  }
  return {
    show: 'notice',
    kind: 'success',
    text: found > 0
      ? `Juonilankojen tunnistus valmis: ${proposalCount(found)}.`
      : rejected || waiting ? 'Juonilankojen tunnistus valmis. Uusia ehdotuksia ei tullut.' : 'Juonilankojen tunnistus valmis. Juonilankoja ei tunnistettu.',
    detail: [
      found > 0 ? 'Ehdotukset ovat tietopaneelin Projekti-välilehdellä. Ne tulevat juonilangoiksi vasta, kun vahvistat ne, eivätkä vahvistamattomat tallennu projektiin.' : '',
      rejected, waiting, leftOut
    ].filter(Boolean).join(' ') || undefined,
    keep: false,
    // Näytä leads to the proposals: the new ones, or the earlier ones that still wait
    open: found > 0 || waiting !== ''
  };
}

module.exports = {
  THREADS,
  THREAD_TEXT: TEXT,
  THREAD_TYPE_LABELS: TYPE_LABELS,
  REASONS,
  threadCount,
  proposalCount,
  threadMaterial,
  chapterBlock,
  threadPayload,
  threadRules,
  threadTask,
  planThreads,
  parseThreads,
  mergeProposals,
  judgeAnswer,
  runThreads,
  runBookThreads,
  alreadyThread,
  threadFromProposal,
  chapterWords,
  threadChapters,
  withoutRejected,
  rejectedSentence,
  confirmProposals,
  keepWaiting,
  proposalModels,
  waitingSentence,
  leftOutSentence,
  threadsReport
};
