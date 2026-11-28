/**
 * What a chapter shows of its checks outside the Tarkistus tab
 *
 * Analysoi luku and Pika-arvio are checks of Tarkistus since the long-manuscript
 * stage P3: they write findings, never a score. This file holds the rules of
 * what replaced the score on a chapter's card and under its title, and what
 * the two commands tell the author when their run ends.
 *
 * - An old file may hold a score, a tempo and advice of the old analyses
 *   (chapter.aiQuality, chapter.pacing). They are read, never written. They
 *   are shown as old (Vanha arvio 7,5/10) until the chapter gets its first
 *   run of the new Pika-arvio; after that they are not shown again, whatever
 *   the later runs come to (chapter.reviewRead, findings.js markRead).
 * - The chapter shows the number of its open findings as a link to Tarkistus
 *   (3 havaintoa, Ei havaintoja), or nothing when it was never checked. While
 *   an old score is still shown, the link stands beside it.
 *
 * Pure functions, no DOM (test/services/chapterReview.test.js). The badge is
 * drawn by src/components/ChapterReviewBadge.js and the result of Pika-arvio
 * by src/components/QuickCheckResult.js.
 */

const { formatCount } = require('../format.fi.js');
const { normalizeRuns, normalizeRead, READ_OUTCOMES } = require('./findings.js');
const { QUICK_CHECK_ID } = require('./reviewChecks.js');
// The reason of '<Toiminto> epäonnistui: <syy>.' and the sentences shown as they are (a stop, the
// Tekoäly pois switch, the Ei tekoälylle wire guard): one rule with the other commands of the sigil bar
const { failureReason, asIsNotice } = require('../ai/oldPaths.js');

const TEXT = Object.freeze({
  oldLabel: 'Vanha arvio',
  oldTip: 'Arvio on tehty vanhalla tavalla. Uusi Pika-arvio näyttää havainnot tekstissä.',
  oldAdviceTitle: 'Vanhat parannusehdotukset',
  oldAdviceHint: 'Ehdotukset on tehty vanhalla tavalla. Uusi Pika-arvio näyttää havainnot tekstissä.',
  noFindings: 'Ei havaintoja',
  openTip: 'Avaa luvun havainnot tietopaneelin Tarkistus-välilehdellä',
  // The result of Pika-arvio
  quickTitle: 'Pika-arvio',
  quickBusy: 'Pika-arvio: tekoäly lukee lukua…',
  quickNone: 'Ei havaintoja.',
  quickNoneHint: 'Pika-arvio ei löytänyt luvusta kohtia, jotka selvästi kaipaavat korjaamista.',
  quickPartial: 'Osa luvusta jäi tarkistamatta. Havaintoja voi puuttua.',
  quickPlace: 'Havainnot ovat myös tietopaneelin Tarkistus-välilehdellä.',
  showInText: 'Näytä tekstissä',
  openReview: 'Avaa Tarkistus',
  unlocated: 'sijaintia ei löytynyt',
  unlocatedTip: 'Lainausta ei löytynyt tekstistä. Malli on voinut mukailla sitä, tai kohta on muuttunut.',
  approx: 'likimääräinen sijainti',
  approxTip: 'Lainaus löytyi vain osittain. Tarkista kohta itse.',
  noQuote: '(ei lainausta)',
  place: 'Havainnot ovat tietopaneelin Tarkistus-välilehdellä.',
  show: 'Näytä',
  stopped: 'Pyyntö pysäytettiin.',
  running: 'edellinen tarkistus on vielä käynnissä.',
  tooShort: 'kirjoita ensin vähintään 50 merkkiä tekstiä.',
  analysisLabel: 'Analysoi luku'
});

// The four commands of the sigil bar by the names their tiles and menu items carry
const SIGIL_NAMES = Object.freeze({ analyze: 'Analysoi luku', quick: 'Pika-arvio', summary: 'Tee tiivistelmä', write: 'Magnum Opus' });
// Every command that holds the others while it runs, and waits for them: the four, and Poimi kirjaukset of
// Jatkuvuuskirja (long-manuscript stage P4), which has no tile but follows the same rule
const RUN_NAMES = Object.freeze({ ...SIGIL_NAMES, ledger: 'Poimi kirjaukset' });

// The tempo words of the old analysis (menu spec A)
const TEMPO_LABELS = Object.freeze({ slow: 'hidas', medium: 'keskinopea', fast: 'nopea' });

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const asText = (value) => (typeof value === 'string' ? value : '');

/** '7,5' from 7.5: one decimal at most, a decimal comma. '' for anything that is not a number. */
function formatScore(score) {
  const value = typeof score === 'string' && score.trim() !== '' ? Number(score) : score;
  if (typeof value !== 'number' || !Number.isFinite(value)) return '';
  return String(Math.round(value * 10) / 10).replace('.', ',');
}

/** '1 havainto', '3 havaintoa', '1 200 havaintoa'. */
function findingCount(n) {
  const value = Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
  return value === 1 ? '1 havainto' : `${formatCount(value)} havaintoa`;
}

/**
 * True when the new Pika-arvio has read the chapter at least once. The run record is the last run's
 * only, so a later run that failed or was stopped, or Tyhjennä, would hide the first one: the lasting
 * mark is chapter.reviewRead. A file saved before that field existed has the record alone.
 */
function hasQuickRun(chapter) {
  if (!isRecord(chapter)) return false;
  if (normalizeRead(chapter.reviewRead)[QUICK_CHECK_ID]) return true;
  const run = normalizeRuns(chapter.reviewRuns)[QUICK_CHECK_ID];
  return !!run && READ_OUTCOMES.includes(run.outcome);
}

/**
 * What the old analyses left in the chapter, as long as it is shown: the score ('7,5'), the tempo
 * word and the advice. Null when there is nothing old, or when the new Pika-arvio has run.
 * The tempo counts only after a full old analysis: the old quick check wrote a time stamp but
 * neither strengths nor a tension, and every chapter was created with the speed 'medium'.
 * @returns {{score: string|null, tempo: string|null, suggestions: string[]}|null}
 */
function oldReview(chapter) {
  if (!isRecord(chapter) || hasQuickRun(chapter)) return null;
  const quality = isRecord(chapter.aiQuality) ? chapter.aiQuality : null;
  const pacing = isRecord(chapter.pacing) ? chapter.pacing : null;

  const number = quality ? Number(quality.score) : NaN;
  const score = Number.isFinite(number) && number > 0 ? formatScore(number) : null;

  const analysed = !!quality && !!quality.lastAnalyzed
    && ((Array.isArray(quality.strengths) && quality.strengths.length > 0) || Number(pacing && pacing.tension) > 0);
  const speed = pacing ? pacing.speed : null;
  const tempo = analysed && typeof speed === 'string' && Object.prototype.hasOwnProperty.call(TEMPO_LABELS, speed)
    ? TEMPO_LABELS[speed]
    : null;

  const suggestions = quality && Array.isArray(quality.suggestions)
    ? quality.suggestions.map(item => (item == null ? '' : String(item).trim())).filter(Boolean)
    : [];

  if (!score && !tempo && suggestions.length === 0) return null;
  return { score, tempo, suggestions };
}

// Is this entry of chapter.findings a finding of a model or continuity check (findings.js normalizeFindings)?
const isStoredFinding = (entry) => isRecord(entry) && typeof entry.id === 'string' && entry.id !== ''
  && typeof entry.checkId === 'string' && entry.checkId !== '' && entry.kind !== 'local';
const isDecided = (entry) => entry.status === 'done' || entry.status === 'disagree' || entry.status === 'invalid';

/**
 * The open findings a chapter holds. The hits of the checks that work without a model are not
 * counted: they are recomputed from the text and never stored while open.
 */
function openFindingCount(chapter) {
  if (!isRecord(chapter) || !Array.isArray(chapter.findings)) return 0;
  const seen = new Set();
  let open = 0;
  for (const entry of chapter.findings) {
    if (!isStoredFinding(entry) || seen.has(entry.id)) continue;
    seen.add(entry.id);
    if (!isDecided(entry)) open += 1;
  }
  return open;
}

/** True when a model check has read the chapter, now or ever: a run that read it, or a finding of one. */
function wasChecked(chapter) {
  if (!isRecord(chapter)) return false;
  if (Object.keys(normalizeRead(chapter.reviewRead)).length > 0) return true;
  if (Object.values(normalizeRuns(chapter.reviewRuns)).some(run => READ_OUTCOMES.includes(run.outcome))) return true;
  return Array.isArray(chapter.findings) && chapter.findings.some(isStoredFinding);
}

/**
 * What stands on a chapter's card and under its title in place of the old score.
 * @param {object} chapter
 * @param {{tempo?: boolean}} [options] tempo false leaves the tempo word out (the card never showed it)
 * @returns {null
 *   | {kind: 'old', text: string, title: string, findings?: {kind: 'findings', count: number, text: string, title: string}}
 *   | {kind: 'findings', count: number, text: string, title: string}}
 *   'old' is plain muted text; 'findings' is a link that opens Tarkistus. Null: nothing is shown.
 *   An old score stays until the chapter's first Pika-arvio. When another check (Analysoi luku, a check
 *   of Tarkistus) has read the chapter meanwhile, the old badge carries the link too (`findings`), so
 *   the newest result can be reached from the title and the card.
 */
function chapterBadge(chapter, options) {
  const withTempo = !(options && options.tempo === false);
  let findings = null;
  if (wasChecked(chapter)) {
    const count = openFindingCount(chapter);
    findings = { kind: 'findings', count, text: count === 0 ? TEXT.noFindings : findingCount(count), title: TEXT.openTip };
  }
  const old = oldReview(chapter);
  if (old) {
    const parts = [];
    if (old.score) parts.push(`${TEXT.oldLabel} ${old.score}/10`);
    if (withTempo && old.tempo) parts.push(old.score ? `tempo ${old.tempo}` : `${TEXT.oldLabel}: tempo ${old.tempo}`);
    if (parts.length > 0) {
      const badge = { kind: 'old', text: parts.join(' · '), title: TEXT.oldTip };
      return findings ? { ...badge, findings } : badge;
    }
  }
  return findings;
}

/**
 * The check whose findings Tarkistus shows when the count link opens it: Pika-arvio when it has run or
 * has findings here, else the check of the chapter's first open finding, else Pika-arvio.
 * @returns {string} a check id
 */
function preferredCheckId(chapter) {
  if (!isRecord(chapter)) return QUICK_CHECK_ID;
  const stored = Array.isArray(chapter.findings) ? chapter.findings.filter(isStoredFinding) : [];
  if (hasQuickRun(chapter) || stored.some(entry => entry.checkId === QUICK_CHECK_ID)) return QUICK_CHECK_ID;
  const open = stored.find(entry => !isDecided(entry));
  return open ? open.checkId : QUICK_CHECK_ID;
}

// ---------------------------------------------------------------------------
// The tooltips of the sigil bar, and why a command of it waits
// ---------------------------------------------------------------------------

// 'A, B ja C'
const listed = (names) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} ja ${names[names.length - 1]}` : names[0] || '');

/**
 * Why a command of the sigil bar cannot start now: what runs, in the words that follow the command's
 * name in its tooltip ('Pika-arvio: Analysoi luku on vielä käynnissä.'). Null when nothing holds it.
 * @param {'analyze'|'quick'|'summary'|'write'|'ledger'} tile the command asked about ('ledger': Poimi kirjaukset)
 * @param {{busy?: string|null, generating?: boolean, checkRunning?: boolean}} [state]
 *   busy: which of Analysoi luku, Pika-arvio, Tee tiivistelmä and Poimi kirjaukset runs ('analyze' | 'quick' |
 *   'summary' | 'ledger'); generating: Magnum Opus is writing; checkRunning: a check started in Tarkistus runs
 *   (it holds the two commands that are checks themselves)
 * @returns {string|null}
 */
function waitReason(tile, state) {
  const { busy = null, generating = false, checkRunning = false } = state || {};
  if (generating && tile !== 'write') return `${SIGIL_NAMES.write} on vielä käynnissä.`;
  if (busy && Object.prototype.hasOwnProperty.call(RUN_NAMES, busy)) return `${RUN_NAMES[busy]} on vielä käynnissä.`;
  if (checkRunning && (tile === 'analyze' || tile === 'quick')) return TEXT.running;
  return null;
}

/** The same as a sentence of its own, for a command given from the menu while something runs. */
function waitNotice(tile, state) {
  const reason = waitReason(tile, state);
  return reason ? reason.charAt(0).toUpperCase() + reason.slice(1) : null;
}

/**
 * The tooltip of a tile of the sigil bar. A tile that cannot be pressed says why (menu spec B.8): its
 * own run, too little text, or what else is running. Otherwise the tile's description.
 * @param {'analyze'|'quick'|'summary'|'write'|'ledger'} tile 'ledger' is Poimi kirjaukset, the button of
 *   Jatkuvuuskirja that waits and is waited for like the tiles
 * @param {string} description what the command does, when it can be pressed
 * @param {{tooShort?: boolean, busy?: string|null, generating?: boolean, checkRunning?: boolean}} [state]
 *   tooShort: the chapter has under 50 characters (not asked of Magnum Opus); the rest as in waitReason
 */
function sigilTip(tile, description, state) {
  const given = state || {};
  const name = RUN_NAMES[tile] || '';
  if (given.busy && given.busy === tile) return `${name} on käynnissä: tekoäly lukee lukua…`;
  // Too little text is said first: it is what the author can do something about
  if (given.tooShort && tile !== 'write') return `${name}: ${TEXT.tooShort}`;
  const reason = waitReason(tile, given);
  return reason ? `${name}: ${reason}` : asText(description);
}

/**
 * The tooltip of Analysoi luku.
 * @param {string[]} labels the names of the checks it runs (reviewChecks.analysisChecks)
 * @param {object} [state] why the tile is disabled, when it is (sigilTip)
 */
function analysisTip(labels, state) {
  const names = listed((Array.isArray(labels) ? labels : []).map(asText).filter(Boolean));
  return sigilTip('analyze', `${TEXT.analysisLabel}: tekoäly ajaa luvulle tarkistukset${names ? ` (${names})` : ''} `
    + 'ja näyttää havainnot tietopaneelin Tarkistus-välilehdellä. Tämä voi kestää minuutteja, eikä luvun teksti muutu.', state);
}

/** The tooltip of Pika-arvio. */
function quickTip(state) {
  return sigilTip('quick', `${TEXT.quickTitle}: tekoäly lukee koko luvun ja näyttää enintään viisi kohtaa, jotka eniten kaipaavat korjaamista. `
    + 'Luvun teksti ei muutu.', state);
}

// ---------------------------------------------------------------------------
// What the two commands tell when their run ends
// ---------------------------------------------------------------------------

// A notice of a run can outlive a chapter switch (a failure stays until closed, a result arrives when the
// author has moved on), so it names its chapter: ' luvussa ”Kirjasto”', or nothing for a chapter without a title
const titleOf = (chapterTitle) => asText(chapterTitle).trim();
const inChapter = (chapterTitle) => (titleOf(chapterTitle) ? ` luvussa ”${titleOf(chapterTitle)}”` : '');

// The two commands as the subject of '<Toiminto> epäonnistui: <syy>.' (menu spec B.12): alone, and after
// the chapter's name ('Luvun ”Kirjasto” analyysi epäonnistui: …')
const ACTIONS = Object.freeze({
  quick: Object.freeze({ alone: 'Pika-arvio', named: 'Pika-arvio' }),
  analysis: Object.freeze({ alone: 'Analyysi', named: 'analyysi' })
});

// A failure as a notice: a stop, the switch and the wire guard as they are, anything else as
// '<Toiminto> epäonnistui: <syy>.' that stays until closed
function failureNotice(action, message, chapterTitle) {
  const asIs = asIsNotice(message);
  if (asIs) return { show: 'notice', kind: asIs.kind, text: asIs.text, keep: asIs.kind === 'error' };
  const title = titleOf(chapterTitle);
  const subject = title ? `Luvun ”${title}” ${action.named}` : action.alone;
  return { show: 'notice', kind: 'error', text: `${subject} epäonnistui: ${failureReason(message)}.`, keep: true };
}

/**
 * What Pika-arvio shows when its run ends.
 * @param {{outcome: string, found?: number, message?: string|null}} result the controller's summary of the run
 * @param {string} [chapterTitle] the chapter the run was made in: a failure names it
 * @returns {{show: 'none'}
 *   | {show: 'result', warning: string|null}
 *   | {show: 'notice', kind: 'info'|'warning'|'error', text: string, keep: boolean}}
 *   'result': the findings (or Ei havaintoja) in the result popover; a run that found nothing is a
 *   result, not a failure. keep: the notice stays until closed or until the chapter's next run.
 */
function quickReport(result, chapterTitle) {
  const given = isRecord(result) ? result : {};
  if (given.outcome === 'dropped') return { show: 'none' };
  if (given.outcome === 'ok') return { show: 'result', warning: null };
  if (given.outcome === 'partial') return { show: 'result', warning: TEXT.quickPartial };
  if (given.outcome === 'stopped') return { show: 'notice', kind: 'info', text: TEXT.stopped, keep: false };
  if (given.outcome === 'blocked') {
    return { show: 'notice', kind: 'warning', text: asText(given.message) || 'Tarkistettavaa tekstiä ei ole.', keep: false };
  }
  return failureNotice(ACTIONS.quick, given.message, chapterTitle);
}

/**
 * The notice of a Pika-arvio whose result cannot open under its tile (focus mode, the card view, another
 * chapter). A run that read only a part of the chapter (result.warning, from quickReport) is not told as
 * a plain success: the notice is a warning and carries the same sentence as the popover would.
 * @param {{found?: number, warning?: string|null}} result
 * @param {string} [chapterTitle]
 * @returns {{kind: 'success'|'warning', text: string, detail: string|undefined}}
 */
function quickDoneNotice(result, chapterTitle) {
  const given = isRecord(result) ? result : {};
  const found = Number.isFinite(given.found) ? given.found : 0;
  const warning = asText(given.warning);
  const where = inChapter(chapterTitle);
  const ended = warning ? 'jäi kesken' : 'valmis';
  return {
    kind: warning ? 'warning' : 'success',
    text: found > 0 ? `Pika-arvio ${ended}: ${findingCount(found)}${where}.` : `Pika-arvio ${ended}${where}. Ei havaintoja.`,
    detail: warning || (found > 0 ? TEXT.place : undefined)
  };
}

const ROW_FAILED = ['failed'];
const ROW_NOT_RUN = ['skipped', 'blocked'];

/**
 * A set of checks (Analysoi luku) in words, for the Tarkistus tab: one line for the whole and one for
 * every check of the set.
 * @param {{label: string, outcome: string, found: number, rows: Array<{label: string, outcome: string,
 *   found: number, message: string|null}>}} summary the controller's summary of the set
 * @returns {{kind: 'ok'|'warn'|'error', title: string, lines: string[]}}
 */
function describeSet(summary) {
  const given = isRecord(summary) ? summary : {};
  const label = asText(given.label) || TEXT.analysisLabel;
  const rows = Array.isArray(given.rows) ? given.rows.filter(isRecord) : [];
  const found = Number.isFinite(given.found) ? given.found : 0;
  const withReason = (text, message) => (asText(message) ? `${text}. ${asText(message)}` : text);

  const lines = rows.map((row) => {
    const name = asText(row.label);
    const count = Number.isFinite(row.found) ? row.found : 0;
    if (row.outcome === 'ok') return `${name}: ${count === 0 ? 'ei havaintoja' : findingCount(count)}`;
    if (row.outcome === 'partial') return `${name}: ${count === 0 ? 'ei havaintoja' : findingCount(count)}, osa luvusta jäi tarkistamatta`;
    if (row.outcome === 'stopped') return `${name}: pysäytettiin`;
    if (row.outcome === 'failed') return withReason(`${name}: epäonnistui`, row.message);
    return withReason(`${name}: ei ajettu`, row.message);
  });

  let kind = 'ok';
  let title;
  if (given.outcome === 'stopped') {
    kind = 'warn';
    title = `${label} pysäytettiin. Havaintoja voi puuttua.`;
  } else if (given.outcome === 'failed' || given.outcome === 'blocked') {
    kind = 'error';
    title = `${label} epäonnistui.`;
  } else if (given.outcome === 'partial') {
    kind = 'warn';
    title = `${label} jäi kesken: ${found === 0 ? 'ei havaintoja' : findingCount(found)}. Havaintoja voi puuttua.`;
  } else {
    title = found === 0 ? `${label}: ei havaintoja.` : `${label}: ${findingCount(found)}.`;
  }
  return { kind, title, lines };
}

// '1 tarkistus', '3 tarkistusta'
const checkCount = (n) => (n === 1 ? '1 tarkistus' : `${formatCount(n)} tarkistusta`);

/**
 * What Analysoi luku tells in a notice when its set ends (the Tarkistus tab shows the same per check).
 * @param {object} summary the controller's summary of the set
 * @param {string} [chapterTitle] the chapter the set was run in: the notice names it
 * @returns {{show: 'none'} | {show: 'notice', kind: string, text: string, detail?: string, keep: boolean, open: boolean}}
 *   keep: the notice stays until closed; open: the set left findings, so the notice offers the way to them (Näytä)
 */
function analysisReport(summary, chapterTitle) {
  const given = isRecord(summary) ? summary : {};
  const rows = Array.isArray(given.rows) ? given.rows.filter(isRecord) : [];
  const found = Number.isFinite(given.found) ? given.found : 0;
  const firstMessage = (outcomes) => {
    const row = rows.find(entry => outcomes.includes(entry.outcome) && asText(entry.message));
    return row ? asText(row.message) : '';
  };

  const where = inChapter(chapterTitle);
  if (given.outcome === 'dropped') return { show: 'none' };
  if (given.outcome === 'stopped') return { show: 'notice', kind: 'info', text: TEXT.stopped, keep: false, open: false };
  if (given.outcome === 'blocked') {
    return { show: 'notice', kind: 'warning', text: firstMessage(ROW_NOT_RUN) || 'Tarkistettavaa tekstiä ei ole.', keep: false, open: false };
  }
  if (given.outcome === 'failed') {
    return { ...failureNotice(ACTIONS.analysis, firstMessage(ROW_FAILED) || asText(given.message), chapterTitle), open: false };
  }
  if (given.outcome === 'partial') {
    // What was cut short: checks that failed, checks that were never run (the set ended before them, or
    // they were refused), and only when neither, a check that read a part of the chapter
    const failed = rows.filter(row => ROW_FAILED.includes(row.outcome)).length;
    const notRun = rows.filter(row => ROW_NOT_RUN.includes(row.outcome)).length;
    const total = formatCount(rows.length);
    let what = 'osa luvusta jäi tarkistamatta';
    if (failed > 0 && notRun > 0) what = `${checkCount(failed)} ${total}:stä epäonnistui ja ${formatCount(notRun)} jäi ajamatta`;
    else if (failed > 0) what = `${checkCount(failed)} ${total}:stä epäonnistui`;
    else if (notRun > 0) what = `${checkCount(notRun)} ${total}:stä jäi ajamatta`;
    return {
      show: 'notice',
      kind: 'warning',
      text: `Analyysi jäi kesken${where}: ${what}.`,
      detail: found > 0 ? TEXT.place : undefined,
      keep: true,
      open: found > 0
    };
  }
  // Nothing is claimed of a set whose outcome is not known
  if (given.outcome !== 'ok') return { show: 'none' };
  return {
    show: 'notice',
    kind: 'success',
    text: found > 0 ? `Analyysi valmis: ${findingCount(found)}${where}.` : `Analyysi valmis${where}. Ei havaintoja.`,
    detail: found > 0 ? TEXT.place : undefined,
    keep: false,
    open: found > 0
  };
}

module.exports = {
  REVIEW_TEXT: TEXT,
  TEMPO_LABELS,
  formatScore,
  findingCount,
  hasQuickRun,
  oldReview,
  openFindingCount,
  wasChecked,
  chapterBadge,
  preferredCheckId,
  SIGIL_NAMES,
  RUN_NAMES,
  waitReason,
  waitNotice,
  sigilTip,
  analysisTip,
  quickTip,
  quickReport,
  quickDoneNotice,
  describeSet,
  analysisReport
};
