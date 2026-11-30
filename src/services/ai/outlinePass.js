/**
 * Runko and Magnum Opus on the request layer (long-manuscript stage P8)
 *
 * Two requests live here, both built by the context builder:
 *
 * - Ehdota runko (role analysis, the builder's `outline` profile, sent without reasoning): from the
 *   chapter's summary in use and the book's core, the model proposes at most eight steps, one plain
 *   labelled line each (ASKEL: …), never JSON. When the chapter has steps already, they go along and the
 *   model proposes what comes after them. What comes back is a list of proposals: nothing is in the
 *   outline before the author accepts it (beats.js withProposals, acceptProposals).
 *
 * - Kirjoita rungosta / Kirjoita seuraava askel (role prose, the builder's `write` profile): the task of
 *   one step. The step's text is the instruction; the whole outline goes with it, the step being written
 *   marked, so that the model writes this step and stops where the next one begins (the prose role's
 *   model has been seen to run past the text it was asked for: owner's open decision 1 of LOPPURAPORTTI).
 *   The answer is one Tekoälyn luonnos block, written through the write flow of Pikamuokkaus
 *   (quickEdit.js writeStep): it is not in the chapter until the author accepts it.
 *
 * A chapter marked "Ei tekoälylle" sends nothing: the builder refuses it, and its outline is never part
 * of another chapter's request (the outline goes out only as the instruction of its own chapter's step).
 *
 * Pure functions; the context builder and the request layer arrive as arguments
 * (test/services/outlinePass.test.js). runChapterOutline binds the app's own.
 */

const { normalizeBeats, BEATS } = require('../story/beats.js');
const { failureReason, asIsNotice, withoutLeadIns } = require('./failureNotice.js');

const OUTLINE = Object.freeze({
  MAX_STEPS: BEATS.MAX_PROPOSALS,
  // Eight sentences of Finnish are well under 600 tokens; the rest is for a model that runs over
  ANSWER_TOKENS: 900,
  THINKING: 'off',
  // A model that reasons although it was asked not to gets this much more room, never more than this share of the prompt's
  REASONING_TOKENS: 1000,
  REASONING_SHARE: 0.5,
  // One step of the outline: about a scene part
  STEP_WORDS: 250,
  // 250 words of Finnish are about 2 300 characters, under 1 000 tokens; the tags and a longer step fit in the rest
  STEP_ANSWER_TOKENS: 1600,
  ACTION: 'outline',
  ACTION_LABEL: 'Ehdota runko',
  STEP_ACTION: 'outline-step',
  STEP_ACTION_LABEL: 'Kirjoita rungosta'
});

const OUTLINE_TEXT = Object.freeze({
  propose: 'Ehdota runko',
  busy: 'Ehdotetaan runkoa…',
  write: 'Kirjoita rungosta',
  next: 'Kirjoita seuraava askel',
  retry: 'Yritä uudelleen',
  // The one description of Magnum Opus (menu spec B.15): under its name on the Tekoäly tab and as the menu's toolTip
  description: 'Tekoäly kirjoittaa luvun rungosta askel kerrallaan. Jokainen askel tulee luonnokseksi, jonka hyväksyt tai hylkäät.',
  proposeTip: 'Ehdota runko: tekoäly lukee luvun tiivistelmän ja ehdottaa luvulle enintään kahdeksan askelta. Ehdotus tulee runkoon vasta, kun hyväksyt sen.',
  // What the press does: it opens the bar; only the bar's Kirjoita seuraava askel sends a step (review of P8, A-05)
  writeTip: 'Magnum Opus – kirjoita rungosta: avaa palkin, josta tekoäly kirjoittaa rungon askeleet yksi kerrallaan luonnoksiksi, jotka hyväksyt tai hylkäät. Mitään ei lisätä lukuun ilman hyväksyntääsi, eikä mitään korvata.',
  noSummary: 'Kirjoita ensin luvun tiivistelmä: runko ehdotetaan siitä.',
  waiting: 'Hyväksy tai hylkää ensin ehdotetut askeleet.',
  noBeats: 'Lisää ensin runkoon askel.',
  allDone: 'Rungon kaikki askeleet on kirjoitettu.',
  full: 'Rungossa on jo enimmäismäärä askelia.',
  done: (n, title) => `Ehdotettu runko on valmis: ${n === 1 ? '1 askel' : `${n} askelta`}${title ? ` luvulle ”${title}”` : ''}. Hyväksy tai hylkää askeleet tietopaneelin Luku-välilehdellä.`,
  none: (title) => `Malli ei ehdottanut uusia askelia${title ? ` luvulle ”${title}”` : ''}.`,
  show: 'Näytä',
  stopped: 'Pyyntö pysäytettiin.',
  // The subjects of '<Toiminto> epäonnistui: <syy>.' (menu spec B.12), after the chapter's name and alone
  proposeFailed: (title) => (title ? `Luvun ”${title}” rungon ehdotus` : 'Rungon ehdotus'),
  stepFailed: (title) => (title ? `Luvun ”${title}” askeleen kirjoittaminen` : 'Askeleen kirjoittaminen')
});

// Reasons, written to stand after '<Toiminto> epäonnistui: ' (menu spec B.12)
const REASONS = Object.freeze({
  noChapter: 'lukua ei löytynyt',
  noSummary: 'luvulla ei ole tiivistelmää',
  overBudget: 'pyyntö ei mahdu mallin ikkunaan. Suurenna mallin ikkunaa tietopaneelin Tekoäly-välilehdellä',
  refusal: 'malli kieltäytyi tehtävästä',
  promptTruncated: 'malli ei nähnyt koko kehotetta. Tarkista mallin ikkunan koko tietopaneelin Tekoäly-välilehdeltä',
  reasoningExhausted: 'mallin päättely käytti koko vastausrajan. Suurenna mallin päättelyvaraa tietopaneelin Tekoäly-välilehdellä',
  empty: 'malli palautti tyhjän vastauksen',
  unparsed: 'mallin vastauksesta ei löytynyt askelia',
  noAnswer: 'tekoäly ei palauttanut vastausta',
  unexpected: 'rungon ehdotus epäonnistui odottamatta'
});

const asText = (value) => (value == null ? '' : String(value));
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
const isFinnish = (language) => language == null || language === '' || language === 'fi';

// ---------------------------------------------------------------------------
// The outline as lines of a request
// ---------------------------------------------------------------------------

/**
 * The outline as numbered lines. The step being written starts with → ; a step written already says so.
 * `current` is the id of the step being written (or null: no mark).
 */
function outlineLines(beats, current) {
  return normalizeBeats(beats).map((beat, index) => {
    const mark = beat.id === current ? '→ ' : '';
    const done = beat.done && beat.id !== current ? ' (kirjoitettu)' : '';
    return `${mark}${index + 1}. ${beat.text}${done}`;
  });
}

// ---------------------------------------------------------------------------
// Ehdota runko
// ---------------------------------------------------------------------------

// A nonfiction book's chapter has no scenes: its outline is what the chapter treats, in order (the final review,
// S3-F06: the request spoke of scenes, of who acts where and of dialogue in a nonfiction project too)
const PROPOSE_ROLE_NONFICTION = 'Olet kustannustoimittaja. Suunnittelet tietokirjan käsikirjoituksen luvulle rungon.';

function proposeRules(max = OUTLINE.MAX_STEPS, { nonfiction = false } = {}) {
  if (nonfiction) {
    return [
      `- Ehdota luvulle runko <luvun_tiivistelma>-osan perusteella: enintään ${max} askelta siinä järjestyksessä kuin luku käsittelee asiansa.`,
      '- Jokainen askel on yksi virke: mitä luvussa käsitellään tai esitetään. Ei arvioita, ei perusteluja eikä sitaatteja.',
      '- Pysy tiivistelmässä: jaa sen sisältö askeliksi, mutta älä keksi asioita, väitteitä tai lähteitä, joita siinä ei ole.',
      '- Jos <runko> on annettu, luvulla on jo nämä askeleet. Ehdota vain se, mitä niiden jälkeen käsitellään, äläkä toista niitä.',
      '- Vastaa vain näin, yksi askel riviään: ASKEL: virke. Ei otsikoita, ei numerointia eikä muuta tekstiä.'
    ];
  }
  return [
    `- Ehdota luvulle runko <luvun_tiivistelma>-osan perusteella: enintään ${max} askelta siinä järjestyksessä kuin ne tapahtuvat.`,
    '- Jokainen askel on yksi virke: mitä tapahtuu, kuka toimii ja missä. Ei arvioita, ei perusteluja eikä vuorosanoja.',
    '- Pysy tiivistelmässä: jaa sen tapahtumat askeliksi, mutta älä keksi tapahtumia, joita siinä ei ole.',
    '- Jos <runko> on annettu, luvulla on jo nämä askeleet. Ehdota vain se, mitä niiden jälkeen tapahtuu, äläkä toista niitä.',
    '- Vastaa vain näin, yksi askel riviään: ASKEL: virke. Ei otsikoita, ei numerointia eikä muuta tekstiä.'
  ];
}

/**
 * The task object of the context builder for Ehdota runko. The role and what else goes along come from
 * the builder's `outline` profile (the book's core, the names, the chapter's summary in use); a nonfiction project gets
 * its own role and rules (no scenes, no dialogue). A fiction project's request is as it was.
 * @param {{beats?: Array, projectKind?: string}} [input] the steps the chapter has now; codex.projectKind of the project
 */
function proposeTask({ beats, projectKind } = {}) {
  const lines = outlineLines(beats, null);
  const nonfiction = projectKind === 'nonfiction';
  return {
    id: 'outline',
    ...(nonfiction ? { role: PROPOSE_ROLE_NONFICTION } : {}),
    rules: proposeRules(OUTLINE.MAX_STEPS, { nonfiction }),
    // Always a string: without one the builder would take the chapter's text as the payload
    payload: lines.join('\n'),
    instruction: lines.length > 0
      ? (nonfiction
        ? 'Ehdota luvun rungolle jatkoa: mitä luvussa käsitellään nykyisten askelten jälkeen.'
        : 'Ehdota luvun rungolle jatkoa: mitä luvussa tapahtuu nykyisten askelten jälkeen.')
      : 'Ehdota tälle luvulle runko.',
    instructionLabel: 'tehtävä',
    answerTokens: OUTLINE.ANSWER_TOKENS
  };
}

const THINK_BLOCK = /^\s*<(think|thinking|reasoning)>[\s\S]*?<\/\1>\s*/i;
const THINK_OPEN = /^\s*<(?:think|thinking|reasoning)>/i;
// The request layer removes reasoning in the main process; this is the second line
function stripReasoning(text) {
  let rest = asText(text);
  while (THINK_BLOCK.test(rest)) rest = rest.replace(THINK_BLOCK, '');
  return THINK_OPEN.test(rest) ? '' : rest;
}

const LABELLED = /^\s*(?:[-*•]\s*)?(?:\*\*)?\s*askel(?:\s*\d{1,2})?\s*(?:\*\*)?\s*[:.)–-]\s*(.+)$/iu;
const NUMBERED = /^\s*(?:\d{1,2}[.)]|[-*•])\s+(.+)$/u;
const FENCE = /^\s*(?:```|~~~)[\w-]*\s*$/;

// One step's words as they stand on a line: quotation marks, bold and a trailing label taken off
function stepWords(value) {
  return asText(value)
    .replace(/\*\*/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["”“'»«]+\s*|\s*["”“'»«]+$/gu, '')
    .trim();
}

/**
 * Read a model's answer as steps. A line `ASKEL: …` is a step; when the answer has none, numbered or
 * bulleted lines are read instead. At most `max` steps, none twice.
 * @returns {{steps: string[], format: 'ok'|'empty'|'unparsed'}}
 */
function parseOutline(answerText, options) {
  const max = options && options.max > 0 ? options.max : OUTLINE.MAX_STEPS;
  const text = stripReasoning(answerText);
  if (!text.trim()) return { steps: [], format: 'empty' };
  const lines = text.split(/\r?\n/).filter(line => !FENCE.test(line));
  const read = (pattern) => {
    const out = [];
    const seen = new Set();
    for (const line of lines) {
      const match = pattern.exec(line);
      if (!match) continue;
      const words = stepWords(match[1]);
      const key = words.toLowerCase();
      if (!words || seen.has(key)) continue;
      seen.add(key);
      out.push(words);
      if (out.length >= max) break;
    }
    return out;
  };
  let steps = read(LABELLED);
  if (steps.length === 0) steps = read(NUMBERED);
  return { steps, format: steps.length > 0 ? 'ok' : 'unparsed' };
}

/**
 * What one answer is worth.
 * @returns {{status: 'ok', steps: string[]} | {status: 'stopped'} | {status: 'failed', reason: string, message: string}}
 */
function judgeOutline(answer) {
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
  const parsed = parseOutline(answer.text);
  if (parsed.format === 'empty' && answer.truncated && answer.sawThinking) return failed('reasoning-exhausted', REASONS.reasoningExhausted);
  if (parsed.format === 'empty') return failed('empty', REASONS.empty);
  if (parsed.format === 'unparsed') return failed('unparsed', REASONS.unparsed);
  // A cut answer: its last step may be half a sentence
  const steps = answer.truncated && parsed.steps.length > 1 ? parsed.steps.slice(0, -1) : parsed.steps;
  return { status: 'ok', steps };
}

// The tokens added to the answer for a model that reasons although it was asked not to
function reasoningReserve(probe) {
  if (!probe || !Number.isFinite(probe.budgetTokens)) return OUTLINE.REASONING_TOKENS;
  return Math.min(OUTLINE.REASONING_TOKENS, Math.floor(Math.max(0, probe.budgetTokens) * OUTLINE.REASONING_SHARE));
}

/**
 * Ehdota runko for one chapter: one request. `done` never rejects.
 * @param {object} params
 * @param {(task: object) => object} params.build the context builder bound to the project, chapter and role
 * @param {(request: object) => {result: Promise<object>, cancel: Function}} params.request
 * @param {Array} [params.beats] the chapter's steps now
 * @param {string} [params.chapterId] for the usage log
 * @param {boolean} [params.hasSummary] false: the chapter has no summary in use, and nothing is sent
 * @param {string|null} [params.projectKind] 'nonfiction' gives the request the nonfiction role and rules
 * @param {string} [params.noAIMessage] the sentence of a chapter marked "Ei tekoälylle"
 * @returns {{done: Promise<{outcome: 'ok'|'failed'|'stopped'|'blocked', steps: string[], reason: string|null,
 *   message: string|null, model: string|null, logId: string|null}>, cancel: () => void}}
 */
function runOutline(params) {
  const { build, request, beats, chapterId, hasSummary = true, projectKind = null } = params || {};
  let cancelled = false;
  let active = null;
  const result = { outcome: 'ok', steps: [], reason: null, message: null, model: null, logId: null };
  const end = (outcome, reason, message) => Object.assign(result, { outcome, reason, message });

  async function work() {
    // The steps are proposed from the summary in use: without one there is nothing to propose from
    if (!hasSummary) return end('blocked', 'no-summary', OUTLINE_TEXT.noSummary);
    const task = proposeTask({ beats, projectKind });
    const probe = build(task) || {};
    if (probe.blocked === 'noAI') return end('blocked', 'noAI', params.noAIMessage || null);
    if (probe.blocked) return end('blocked', String(probe.blocked), REASONS.noChapter);
    const sized = { ...task, answerTokens: task.answerTokens + reasoningReserve(probe) };
    const built = build(sized) || {};
    if (built.blocked === 'noAI') return end('blocked', 'noAI', params.noAIMessage || null);
    if (built.blocked) return end('blocked', String(built.blocked), REASONS.noChapter);
    if (built.overBudget) return end('failed', 'over-budget', REASONS.overBudget);
    if (cancelled) return end('stopped', 'cancelled', null);
    active = request({
      system: built.system,
      messages: built.messages,
      maxTokens: sized.answerTokens,
      thinking: OUTLINE.THINKING,
      meta: { action: OUTLINE.ACTION, actionLabel: OUTLINE.ACTION_LABEL, instruction: '', chapterId: chapterId || null }
    });
    const answer = await active.result;
    active = null;
    if (answer && answer.model) result.model = answer.model;
    if (answer && answer.logId) result.logId = answer.logId;
    const judged = judgeOutline(answer);
    if (judged.status === 'stopped') return end('stopped', 'cancelled', null);
    // An answer that came but held no steps it could read: its usage row says so (the P11 follow-up 1)
    if (judged.status === 'failed' && judged.reason === 'unparsed') tellUnusable(params && params.markUnusable, answer, 'unreadable');
    if (judged.status === 'failed') return end('failed', judged.reason, judged.message);
    result.steps = judged.steps;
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
          // The flag alone ends the run
        }
      }
    }
  };
}

/**
 * Ehdota runko over the app's own context session and request layer: the role is analysis. The project
 * is read when the request is built.
 * @param {{getProject: () => object, chapterId: string}} input
 */
function runChapterOutline({ getProject, chapterId } = {}) {
  // Required here, not at load: the pure part of this file is tested without them
  const { getAIClient } = require('./aiClient.js');
  const { getContextSession } = require('./contextSession.js');
  const { MESSAGES } = require('./contextBuilder.js');
  const { findChapter } = require('../project/chapterTimes.js');
  const { readSummary } = require('../project/chapterSummary.js');
  const { projectKind } = require('../story/codex.js');
  const project = getProject();
  const chapter = findChapter(project && project.structure, chapterId);
  return runOutline({
    beats: chapter ? chapter.beats : [],
    chapterId,
    projectKind: projectKind(project),
    hasSummary: !!chapter && readSummary(chapter).trim() !== '',
    noAIMessage: MESSAGES.noAI,
    build: (task) => getContextSession().build({
      task, project: getProject(), chapterId, text: '', role: 'analysis', answerTokens: task.answerTokens
    }),
    request: (options) => getAIClient().request({ role: 'analysis', ...options, retryOnEmpty: true }),
    markUnusable: (answer, reason) => getAIClient().markUnusable(answer, reason)
  });
}

// ---------------------------------------------------------------------------
// What the two requests tell when they end (the notices app.js shows)
// ---------------------------------------------------------------------------

/**
 * What Ehdota runko tells when its request ends, and whether its steps go to the chapter as proposals.
 * @param {{result: object, fresh?: number, title?: string, shown?: boolean, noAIMessage?: string}} input
 *   result: runOutline's; fresh: how many of its steps are new to the outline (beats.withProposals); title: the
 *   chapter's; shown: the chapter's Runko is on screen (then a finished run needs no notice)
 * @returns {{write: boolean, notice: null | {kind: string, text: string, keep: boolean, show: boolean}}}
 *   keep: the notice stays until closed; show: it offers Näytä (the chapter's Runko)
 */
function proposeNotice({ result, fresh = 0, title = '', shown = false, noAIMessage = '' } = {}) {
  const outcome = result && result.outcome;
  const say = (kind, text, keep = false, show = false) => ({ kind, text, keep, show });
  if (outcome === 'ok') {
    if (!(fresh > 0)) return { write: false, notice: say('info', OUTLINE_TEXT.none(title)) };
    // The proposals stand under the outline; when it is not on screen, the notice says where and opens it
    return { write: true, notice: shown ? null : say('success', OUTLINE_TEXT.done(fresh, title), true, true) };
  }
  if (outcome === 'stopped') return { write: false, notice: say('info', OUTLINE_TEXT.stopped) };
  if (outcome === 'blocked') return { write: false, notice: say('warning', asText(result && result.message) || noAIMessage) };
  // A stop, the switch and the wire guard as they are (R-21); anything else names the chapter and stays
  const message = result && result.message;
  const asIs = asIsNotice(message);
  if (asIs) return { write: false, notice: say(asIs.kind, asIs.text) };
  return { write: false, notice: say('error', `${OUTLINE_TEXT.proposeFailed(title)} epäonnistui: ${failureReason(message)}.`, true) };
}

// The lead-ins of the write flow's reasons ('Ei ehdotusta:', 'Tekoälypyyntö epäonnistui:') are stripped by
// withoutLeadIns (failureNotice.js): the step's notice says the failure itself (review, C-04 / A-03)

/** The reason a step ended without a draft, as it stands after '… epäonnistui: ' (no full stop of its own). */
function stepReason(text) {
  return failureReason(withoutLeadIns(text));
}

/**
 * The notice of a step that ended with nothing to show (quickEdit.js writeStep, onGone(kind, text)). A stop, the
 * switch and the wire guard as they are (R-21); a stop before the first whole sentence (kind info) and a refusal
 * (kind warning) as they are; a failure as '<Luvun ”X” askeleen kirjoittaminen> epäonnistui: <syy>.', kept
 * until closed.
 * @returns {{kind: string, text: string, keep: boolean}}
 */
function stepNotice(kind, text, title) {
  // The lead-ins go first: the write flow can wrap a stop or the wire guard's refusal in 'Ei ehdotusta:', and
  // such a sentence is still shown as it is (verify, P8)
  const asIs = asIsNotice(withoutLeadIns(text));
  if (asIs) return { kind: asIs.kind, text: asIs.text, keep: false };
  if (kind !== 'error') return { kind: kind === 'warning' ? 'warning' : 'info', text: asText(text), keep: false };
  return { kind: 'error', text: `${OUTLINE_TEXT.stepFailed(title)} epäonnistui: ${stepReason(text)}.`, keep: true };
}

// ---------------------------------------------------------------------------
// One step of Magnum Opus
// ---------------------------------------------------------------------------

const STEP_ROLE = 'Kirjoitat käsikirjoituksen lukua sen rungon mukaan kirjoittajan omalla äänellä.';
const STEP_ROLE_NONFICTION = 'Kirjoitat tietokirjan käsikirjoituksen lukua sen rungon mukaan kirjoittajan omalla äänellä.';

function stepRules({ nonfiction, language, words = OUTLINE.STEP_WORDS }) {
  const rules = [
    '- <ohje> antaa luvun rungon. Kirjoita vain se askel, joka on merkitty merkillä →. Aiemmat askeleet on jo kirjoitettu tekstiin.',
    '- Jatka täsmälleen siitä, mihin <edeltava_teksti> päättyy. Älä toista aiempaa tekstiä äläkä tiivistä sitä.',
    `- Kirjoita noin ${words} sanaa: yksi kohtauksen osa, yhdestä kolmeen kappaletta.`,
    '- Lopeta, kun tämä askel on kirjoitettu. Älä kirjoita seuraavien askelten tapahtumia äläkä kerro niitä etukäteen: ne kirjoitetaan myöhemmin.',
    '- Säilytä aikamuoto, näkökulma, henkilöiden nimet ja tyyli.',
    '- Jos <seuraava_teksti> on annettu, se jatkuu heti uuden tekstin jälkeen. Kirjoita vain se, mikä mahtuu edeltävän ja seuraavan tekstin väliin. Älä toista seuraavaa tekstiä.',
    '- Jos <jatkuvuuskirja_tila> tai <avoimet_lupaukset> on annettu, ne ovat kirjailijan vahvistamia tietoja aiemmista luvuista, yksi rivillään: luku | laji | kuka tai mikä | kirjaus | lainaus. Älä kirjoita mitään, mikä on niiden kanssa ristiriidassa. Älä toista niitä tekstissä äläkä lunasta avointa lupausta, ellei askel pyydä sitä.'
  ];
  if (isFinnish(language)) {
    rules.push('- Käytä suomalaisia lainausmerkkejä ” ja ajatusviivaa –. Merkitse vuorosanat samalla tavalla kuin edeltävässä tekstissä.');
  }
  if (nonfiction) {
    rules.push('- Älä keksi lähteitä, lukuja tai sitaatteja. Jos väite tarvitsee lähteen, merkitse kohta näin: [TODO: lähde].');
  }
  rules.push('- Vastaa vain näin: <teksti>uusi teksti</teksti>. Ei selityksiä, ei otsikoita eikä muuta tekstiä tagien ulkopuolella.');
  return rules;
}

/**
 * The task of writing one step of a chapter's outline, for the context builder's `write` profile (the
 * text before the place, the summaries, Tarinakansio, the ledger's state and open promises). The step's
 * text is the instruction; the outline follows it with the step marked. Null when the outline has no
 * such step.
 * @param {{beats: Array, beatId: string, projectKind?: string, language?: string}} input
 */
function stepTask({ beats, beatId, projectKind, language } = {}) {
  const list = normalizeBeats(beats);
  const index = list.findIndex(beat => beat.id === beatId);
  if (index === -1) return null;
  const beat = list[index];
  const nonfiction = projectKind === 'nonfiction';
  return {
    id: 'write',
    role: nonfiction ? STEP_ROLE_NONFICTION : STEP_ROLE,
    rules: stepRules({ nonfiction, language }),
    instruction: `Kirjoita rungon askel ${index + 1}/${list.length}: ${beat.text}\n\nLuvun runko:\n${outlineLines(list, beat.id).join('\n')}`,
    instructionLabel: 'rungon askel',
    answerTokens: OUTLINE.STEP_ANSWER_TOKENS
  };
}

module.exports = {
  OUTLINE,
  OUTLINE_TEXT,
  REASONS,
  outlineLines,
  proposeRules,
  proposeTask,
  parseOutline,
  judgeOutline,
  runOutline,
  runChapterOutline,
  proposeNotice,
  stepReason,
  stepNotice,
  stepRules,
  stepTask
};
