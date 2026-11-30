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

const { formatCount, AI_OFF_SENTENCE } = require('../format.fi.js');
const { normalizeRuns, normalizeRead, READ_OUTCOMES } = require('./findings.js');
const { QUICK_CHECK_ID } = require('./reviewChecks.js');
// The reason of '<Toiminto> epäonnistui: <syy>.' and the sentences shown as they are (a stop, the
// Tekoäly pois switch, the Ei tekoälylle wire guard): one rule with the other commands of the sigil bar
const { failureReason, asIsNotice } = require('../ai/failureNotice.js');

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
// Every command that holds the others while it runs, and waits for them: the four, Poimi kirjaukset of
// Jatkuvuuskirja (long-manuscript stage P4), the three of stage P5: the Jatkuvuus check over the whole book
// and with reasoning (Tarkistus), and Tunnista juonilangat (the Projekti tab), and Ehdota runko of the Runko
// section (stage P8), and a question to Liminal Engine while its answer comes (stage P9). They have no tile but
// follow the same rule. Kirjoita rungosta and Kirjoita seuraava askel are Magnum Opus (`write`): while a step is
// written, the others say Magnum Opus is running.
const RUN_NAMES = Object.freeze({
  ...SIGIL_NAMES,
  ledger: 'Poimi kirjaukset',
  book: 'Tarkista koko kirja',
  thorough: 'Tarkista perusteellisesti',
  threads: 'Tunnista juonilangat',
  outline: 'Ehdota runko',
  assistant: 'Liminal Engine'
});
// The commands that are checks of Tarkistus themselves: a check started on that tab holds them
const CHECK_COMMANDS = Object.freeze(['analyze', 'quick', 'book', 'thorough']);
// What a running command is doing, after '<Name> on käynnissä: '
const BUSY_WORDS = Object.freeze({
  book: 'tekoäly lukee kirjaa luku kerrallaan…',
  threads: 'tekoäly lukee lukujen tiivistelmiä…',
  outline: 'tekoäly lukee luvun tiivistelmää…',
  write: 'tekoäly kirjoittaa rungon askelta…',
  assistant: 'tekoäly vastaa kysymykseen…'
});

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

// A remark of Lukupalaute on what works (VAKAVUUS: toimii) asks for no change
const praises = (entry) => isRecord(entry.data) && entry.data.severity === 'works';

/**
 * The open findings a chapter holds that ask for a change. The hits of the checks that work without a model are
 * not counted: they are recomputed from the text and never stored while open. Nor are Lukupalaute's remarks on
 * what works (the lead's ruling on review A-08 of stage P3: the author who followed `9 havaintoa` found six things
 * to fix).
 */
function openFindingCount(chapter) {
  if (!isRecord(chapter) || !Array.isArray(chapter.findings)) return 0;
  const seen = new Set();
  let open = 0;
  for (const entry of chapter.findings) {
    if (!isStoredFinding(entry) || seen.has(entry.id)) continue;
    seen.add(entry.id);
    if (!isDecided(entry) && !praises(entry)) open += 1;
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
 * @param {'analyze'|'quick'|'summary'|'write'|'ledger'|'book'|'thorough'|'threads'|'outline'|'assistant'} tile the command
 *   asked about ('ledger': Poimi kirjaukset; 'book': Tarkista koko kirja; 'thorough': Tarkista perusteellisesti; 'threads':
 *   Tunnista juonilangat; 'outline': Ehdota runko; 'assistant': a question to Liminal Engine; 'write': Magnum Opus, also
 *   Kirjoita rungosta and Kirjoita seuraava askel)
 * @param {{busy?: string|null, generating?: boolean, checkRunning?: boolean}} [state]
 *   busy: which of the commands of RUN_NAMES runs, Magnum Opus apart; generating: Magnum Opus is writing (a step of
 *   the outline is being written);
 *   checkRunning: a check started in Tarkistus runs (it holds the commands that are checks themselves)
 * @returns {string|null}
 */
function waitReason(tile, state) {
  const { busy = null, generating = false, checkRunning = false } = state || {};
  if (generating && tile !== 'write') return `${SIGIL_NAMES.write} on vielä käynnissä.`;
  if (busy && Object.prototype.hasOwnProperty.call(RUN_NAMES, busy)) return `${RUN_NAMES[busy]} on vielä käynnissä.`;
  if (checkRunning && CHECK_COMMANDS.includes(tile)) return TEXT.running;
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
  if (given.busy && given.busy === tile) return `${name} on käynnissä: ${BUSY_WORDS[tile] || 'tekoäly lukee lukua…'}`;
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

/**
 * The tooltip of Tee tiivistelmä, in two sentences like the other tiles' (menu spec B.8; the verify report of stage
 * P3, note 3: it had three).
 */
function summaryTip(state) {
  return sigilTip('summary', 'Tee tiivistelmä: tekoäly lukee koko luvun ja ehdottaa sille tiivistelmää. '
    + 'Ehdotus tulee luvun tiivistelmäksi vasta, kun otat sen käyttöön, eikä luvun teksti muutu.', state);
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
  analysis: Object.freeze({ alone: 'Analyysi', named: 'analyysi' }),
  thorough: Object.freeze({ alone: 'Perusteellinen tarkistus', named: 'perusteellinen tarkistus' }),
  book: Object.freeze({ alone: 'Koko kirjan tarkistus', named: 'tarkistus' })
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

// A check run, but its answer not used: the chapter was marked Ei tekoälylle during it (reviewController
// NOTICES.markedDuringRun, as a part of a line; the check of the lead's fixes, FR-3)
const MARKED_DURING_RUN = 'luku merkittiin ”Ei tekoälylle”, joten vastausta ei käytetty';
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
    // Run, but its answer not used: the chapter was marked Ei tekoälylle during it (the check of the lead's fixes, FR-3)
    if (row.reason === 'marked_protected') return `${name}: ${MARKED_DURING_RUN}`;
    if (row.outcome === 'ok') return `${name}: ${count === 0 ? 'ei havaintoja' : findingCount(count)}`;
    if (row.outcome === 'partial') return `${name}: ${count === 0 ? 'ei havaintoja' : findingCount(count)}, osa luvusta jäi tarkistamatta`;
    // Cut by Tekoäly pois while it ran: said as cut, with the reason (review A-06 of stage P3)
    if (row.outcome === 'stopped' && row.cutBy === 'ai_off') return `${name}: keskeytyi. ${AI_OFF_SENTENCE}`;
    if (row.outcome === 'stopped') return `${name}: pysäytettiin`;
    if (row.outcome === 'failed') return withReason(`${name}: epäonnistui`, row.message);
    return withReason(`${name}: ei ajettu`, row.message);
  });
  const cut = rows.some(row => row.outcome === 'stopped' && row.cutBy === 'ai_off');

  let kind = 'ok';
  let title;
  if (given.outcome === 'stopped') {
    kind = 'warn';
    title = cut ? `${label} keskeytyi. Havaintoja voi puuttua.` : `${label} pysäytettiin. Havaintoja voi puuttua.`;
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
  if (given.outcome === 'stopped' && rows.some(row => row.cutBy === 'ai_off')) {
    return { show: 'notice', kind: 'info', text: `Analyysi keskeytyi${where}. ${AI_OFF_SENTENCE}`, keep: false, open: false };
  }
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
    if (rows.some(row => row.reason === 'marked_protected')) what = MARKED_DURING_RUN;
    else if (failed > 0 && notRun > 0) what = `${checkCount(failed)} ${total}:stä epäonnistui ja ${formatCount(notRun)} jäi ajamatta`;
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

// ---------------------------------------------------------------------------
// Jatkuvuus with reasoning (Tarkista perusteellisesti) and over the whole book (Tarkista koko kirja)
// ---------------------------------------------------------------------------

/**
 * What Tarkista perusteellisesti tells in a notice when its run ends: the run takes minutes, so the author
 * has often moved on. The findings themselves are in Tarkistus.
 * @param {{outcome: string, found?: number, message?: string|null}} result the controller's summary of the run
 * @param {string} [chapterTitle] the chapter the run was made in: the notice names it
 * @returns {{show: 'none'} | {show: 'notice', kind: string, text: string, detail?: string, keep: boolean, open: boolean}}
 */
function thoroughReport(result, chapterTitle) {
  const given = isRecord(result) ? result : {};
  const found = Number.isFinite(given.found) ? given.found : 0;
  const where = inChapter(chapterTitle);
  if (given.outcome === 'dropped') return { show: 'none' };
  if (given.outcome === 'stopped') return { show: 'notice', kind: 'info', text: TEXT.stopped, keep: false, open: false };
  if (given.outcome === 'blocked') {
    return { show: 'notice', kind: 'warning', text: asText(given.message) || 'Tarkistettavaa tekstiä ei ole.', keep: false, open: false };
  }
  if (given.outcome === 'partial') {
    return {
      show: 'notice',
      kind: 'warning',
      text: `Perusteellinen tarkistus jäi kesken${where}: osa luvusta jäi tarkistamatta.`,
      detail: found > 0 ? TEXT.place : undefined,
      keep: true,
      open: found > 0
    };
  }
  if (given.outcome !== 'ok') return { ...failureNotice(ACTIONS.thorough, given.message, chapterTitle), open: false };
  // The run took minutes and the author has gone on with something else: its end stays on screen until closed,
  // also when it found nothing (review of stage P5, A-06: a notice of a few seconds was gone before it was read)
  return {
    show: 'notice',
    kind: 'success',
    text: found > 0 ? `Perusteellinen tarkistus valmis: ${findingCount(found)}${where}.` : `Perusteellinen tarkistus valmis${where}. Ei havaintoja.`,
    detail: found > 0 ? TEXT.place : undefined,
    keep: true,
    open: found > 0
  };
}

/**
 * How long a run has been going on, for its progress line: '45 s', '2 min 5 s', '14 min'. Seconds are left out
 * from ten minutes on. '' when the start is not known.
 * @param {string|number|Date} startedAt when the run began
 * @param {number} [now] milliseconds
 */
function elapsedWords(startedAt, now = Date.now()) {
  const began = startedAt instanceof Date ? startedAt.getTime() : typeof startedAt === 'number' ? startedAt : Date.parse(asText(startedAt));
  if (!Number.isFinite(began) || !Number.isFinite(now)) return '';
  const seconds = Math.max(0, Math.floor((now - began) / 1000));
  const minutes = Math.floor(seconds / 60);
  if (minutes === 0) return `${seconds} s`;
  return minutes >= 10 ? `${formatCount(minutes)} min` : `${minutes} min ${seconds % 60} s`;
}

// '1 luku', '5 lukua'; and the same as the object of a count ('12 luvusta' is written 12:sta)
const chapterCount = (n) => (n === 1 ? '1 luku' : `${formatCount(n)} lukua`);
const BOOK_ROW_READ = ['ok', 'partial'];
const rowName = (row) => (asText(row.title).trim() ? `Luku ${row.number}: ${asText(row.title).trim()}` : `Luku ${row.number}`);

/** How many chapters a run over the book left out because they are marked Ei tekoälylle, as a sentence; '' for none. */
function leftOutSentence(n) {
  const count = Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
  if (count === 0) return '';
  return count === 1
    ? '1 luku on merkitty ”Ei tekoälylle”, joten sitä ei tarkistettu.'
    : `${formatCount(count)} lukua on merkitty ”Ei tekoälylle”, joten niitä ei tarkistettu.`;
}

/**
 * How many chapters a run over the book read without any entry of Jatkuvuuskirja to compare them with, as a
 * sentence; '' for none. "Ei havaintoja" of such a chapter rests on the folder and a few summaries (review of
 * stage P5, A-04), and a book whose ledger is empty would otherwise read as a clean book.
 */
function withoutEntriesSentence(n) {
  const count = Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
  if (count === 0) return '';
  return count === 1
    ? '1 lukua verrattiin vain kansioon ja tiivistelmiin, koska sille ei ollut Jatkuvuuskirjan kirjauksia.'
    : `${formatCount(count)} lukua verrattiin vain kansioon ja tiivistelmiin, koska niille ei ollut Jatkuvuuskirjan kirjauksia.`;
}
const readWithoutEntries = (rows) => rows.filter(row => BOOK_ROW_READ.includes(row.outcome) && (row.basis === 'no-entries' || row.basis === 'no-lines')).length;

// The chapters of a run over the book whose listed rows could not be asked of the model again (ruling K-2 of
// stage P5): their findings are shown as the model first listed them, and the chapter's own tab says so. The
// book's result must say it too, or the author of a long book does not learn which chapters to look at (review
// of stage P6–P7, A-08).
const NOT_ASKED_AGAIN = 'listattuja kohtia ei voitu kysyä mallilta uudelleen';
const notAskedAgain = (row) => BOOK_ROW_READ.includes(row.outcome) && Number.isFinite(row.unasked) && row.unasked > 0;
/** The chapters whose rows were not asked again, as one sentence for the notice; '' for none. */
function unaskedSentence(rows) {
  const chapters = (Array.isArray(rows) ? rows : []).filter(row => isRecord(row) && notAskedAgain(row));
  if (chapters.length === 0) return '';
  const named = chapters.slice(0, 5).map(rowName);
  if (chapters.length > 5) named.push(`ja ${chapterCount(chapters.length - 5)} lisää`);
  return `Listattuja kohtia ei voitu kysyä mallilta uudelleen: ${named.join(', ')}.`;
}

/**
 * A run over the whole book in words, for the Tarkistus tab: one line for the whole, one for every chapter
 * that was reached (with a word when its listed rows could not be asked of the model again), how many chapters
 * were compared with no entry of Jatkuvuuskirja, and how many were left out.
 * @param {{label?: string, outcome: string, found: number, total: number, leftOut: number,
 *   rows: Array<{number: number, title: string, outcome: string, found: number, message: string|null, unasked?: number}>}} summary
 * @returns {{kind: 'ok'|'warn'|'error', title: string, lines: string[]}}
 */
function describeBook(summary) {
  const given = isRecord(summary) ? summary : {};
  const rows = Array.isArray(given.rows) ? given.rows.filter(isRecord) : [];
  const found = Number.isFinite(given.found) ? given.found : 0;
  const total = Number.isFinite(given.total) ? given.total : rows.length;
  const read = rows.filter(row => BOOK_ROW_READ.includes(row.outcome)).length;
  const counted = found === 0 ? 'ei havaintoja' : findingCount(found);
  const withReason = (text, message) => (asText(message) ? `${text}. ${asText(message)}` : text);

  // The chapter's name has a colon of its own (Luku 4: Paluu), so a dash stands between it and what the run came to
  const lines = rows.map((row) => {
    const name = rowName(row);
    const count = Number.isFinite(row.found) ? row.found : 0;
    const again = notAskedAgain(row) ? `, ${NOT_ASKED_AGAIN}` : '';
    // Read, but its answer not used: the chapter was marked Ei tekoälylle while it was read (FR-3)
    if (row.reason === 'marked_protected') return `${name} – ${MARKED_DURING_RUN}`;
    if (row.outcome === 'ok') return `${name} – ${count === 0 ? 'ei havaintoja' : findingCount(count)}${again}`;
    if (row.outcome === 'partial') return `${name} – ${count === 0 ? 'ei havaintoja' : findingCount(count)}, osa luvusta jäi tarkistamatta${again}`;
    // Cut by Tekoäly pois while it ran: said as cut, with the reason, as Analysoi luku says it (the final review, S3-F04)
    if (row.outcome === 'stopped' && row.cutBy === 'ai_off') return `${name} – keskeytyi. ${AI_OFF_SENTENCE}`;
    if (row.outcome === 'stopped') return `${name} – pysäytettiin`;
    // A chapter with nothing to be compared with (the first chapter of a book, as a rule) says so in two words
    if (row.outcome === 'blocked' && /^Ei vertailtavaa/.test(asText(row.message))) return `${name} – ei vertailtavaa`;
    if (row.outcome === 'blocked') return withReason(`${name} – ei tarkistettu`, row.message);
    return withReason(`${name} – epäonnistui`, row.message);
  });
  const bare = withoutEntriesSentence(readWithoutEntries(rows));
  if (bare) lines.push(bare);
  const leftOut = leftOutSentence(given.leftOut);
  if (leftOut) lines.push(leftOut);

  const progress = `tarkistettu ${chapterCount(read)} ${formatCount(total)}:sta`;
  let kind = 'ok';
  let title;
  if (given.outcome === 'stopped' && rows.some(row => row.outcome === 'stopped' && row.cutBy === 'ai_off')) {
    kind = 'warn';
    title = `Koko kirjan tarkistus keskeytyi: ${progress}, ${counted}. ${AI_OFF_SENTENCE}`;
  } else if (given.outcome === 'stopped') {
    kind = 'warn';
    title = `Koko kirjan tarkistus pysäytettiin: ${progress}, ${counted}.`;
  } else if (given.outcome === 'failed') {
    kind = 'error';
    title = 'Koko kirjan tarkistus epäonnistui.';
  } else if (given.outcome === 'blocked') {
    kind = 'warn';
    title = 'Koko kirjan tarkistus: vertailtavaa ei ollut yhdessäkään luvussa.';
  } else if (given.outcome === 'partial') {
    kind = 'warn';
    title = `Koko kirjan tarkistus jäi kesken: ${progress}, ${counted}.`;
  } else {
    title = `Koko kirjan tarkistus valmis: ${chapterCount(read)}, ${counted}.`;
  }
  return { kind, title, lines };
}

/**
 * What Tarkista koko kirja tells in a notice when its run ends (the Tarkistus tab shows the same per chapter).
 * The notice names the chapters that got findings and the chapters whose listed rows could not be asked of the
 * model again, and says how many chapters were left out as Ei tekoälylle.
 * @param {object} summary the controller's summary of the run
 * @returns {{show: 'none'} | {show: 'notice', kind: string, text: string, detail?: string, keep: boolean, open: boolean,
 *   chapterId: string|null}} open: Näytä leads to the findings of `chapterId`, the first chapter that got some
 */
function bookReport(summary) {
  const given = isRecord(summary) ? summary : {};
  if (given.outcome === 'dropped') return { show: 'none' };
  const rows = Array.isArray(given.rows) ? given.rows.filter(isRecord) : [];
  const found = Number.isFinite(given.found) ? given.found : 0;
  const withFindings = rows.filter(row => Number.isFinite(row.found) && row.found > 0);
  const first = withFindings.length > 0 ? withFindings[0].chapterId : null;
  const described = describeBook(given);
  // Where the findings are: at most five chapters by name, then how many more
  const named = withFindings.slice(0, 5).map(row => `${rowName(row)} (${formatCount(row.found)})`);
  if (withFindings.length > 5) named.push(`ja ${chapterCount(withFindings.length - 5)} lisää`);
  const detail = [
    named.length > 0 ? `Havaintoja: ${named.join(', ')}.` : '', unaskedSentence(rows), withoutEntriesSentence(readWithoutEntries(rows)), leftOutSentence(given.leftOut)
  ].filter(Boolean).join(' ') || undefined;
  const base = { show: 'notice', detail, open: found > 0, chapterId: first };

  if (given.outcome === 'failed') {
    const row = rows.find(entry => entry.outcome === 'failed' && asText(entry.message));
    return { ...failureNotice(ACTIONS.book, row ? row.message : asText(given.message), ''), text: failureText(row ? row.message : given.message), detail, open: false, chapterId: null };
  }
  if (given.outcome === 'blocked') {
    const row = rows.find(entry => asText(entry.message));
    return { ...base, kind: 'warning', text: (row && asText(row.message)) || described.title, keep: false, open: false };
  }
  if (given.outcome === 'stopped') return { ...base, kind: 'info', text: described.title, keep: found > 0 };
  if (given.outcome === 'partial') return { ...base, kind: 'warning', text: described.title, keep: true };
  if (given.outcome !== 'ok') return { show: 'none' };
  return { ...base, kind: 'success', text: described.title, keep: false };
}

// The failure of a run over the book as one sentence: a stop, the switch and the wire guard as they are
function failureText(message) {
  const asIs = asIsNotice(message);
  return asIs ? asIs.text : `${ACTIONS.book.alone} epäonnistui: ${failureReason(message)}.`;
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
  summaryTip,
  quickReport,
  quickDoneNotice,
  describeSet,
  analysisReport,
  thoroughReport,
  elapsedWords,
  leftOutSentence,
  describeBook,
  bookReport
};
