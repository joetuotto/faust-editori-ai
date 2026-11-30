/**
 * @jest-environment node
 *
 * The lead's own fixes after the final review's nit round (30 Nov 2026): what the round's verifiers and reviewers left
 * for the lead to rule on. The MCP server's items (NR2-01, NR1-10) are in mcpNoAI.test.js and Pikamuokkaus's mark made
 * during a request in quickEdit.test.js; this file holds the rest.
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

const {
  runSummary, batchFailureLines, runErrorLine, changeRows, PROOFREAD_PROTECTED_TEXT, SET_ASIDE_REASONS, setAsideReason, runTotals, emptyTotals
} = require('../../src/services/language/languageTools.js');
const { summaryLine } = require('../../src/services/ai/proofreadPass.js');
const { cardQuote } = require('../../src/services/review/findings.js');

describe('NP-2: Kielenhuolto\'s result after answers it could not use', () => {
  test('a batch line says the reason once, without the request layer\'s lead-in', () => {
    const tagless = 'Ei ehdotusta: vastaus katkesi tai ei ollut pyydetyssä muodossa.';
    expect(batchFailureLines([
      { index: 0, reason: 'missing_tag', message: tagless },
      { index: 0, reason: 'missing_tag', message: tagless },
      { index: 1, reason: 'network', message: 'Ei ehdotusta: Yhteyttä tekoälypalveluun ei saatu.' },
      { index: 1, reason: 'missing_tag', message: tagless },
      { index: 1234, reason: 'x', message: '' }
    ], (n) => `#${n}`)).toEqual([
      'Erä #1 epäonnistui: vastaus katkesi tai ei ollut pyydetyssä muodossa.',
      'Erä #2 epäonnistui: Yhteyttä tekoälypalveluun ei saatu.',
      'Erä #2 epäonnistui: vastaus katkesi tai ei ollut pyydetyssä muodossa.',
      'Erä #1235 epäonnistui: tuntematon virhe.'
    ]);
    expect(batchFailureLines(undefined)).toEqual([]);
    // The panel uses it, with the app's number format
    const panel = read('src/components/LanguagePanel.js');
    expect(panel).toContain('const failures = batchFailureLines(result.failedBatches, formatCount);');
    expect(panel).not.toContain('epäonnistui: ${reasonOf(failure.message)}');
  });

  test('every answered line set aside: the heading does not say "Ei korjattavaa"', () => {
    const aside = (n) => Array.from({ length: n }, () => ({ reason: 'truncated' }));
    expect(runSummary({ status: 'done', corrections: 0, linesUnchanged: 0, linesChanged: 0, setAside: aside(3) })).toBe('3 riviä ohitettu');
    expect(runSummary({ status: 'done', corrections: 0, linesUnchanged: 0, linesChanged: 0, setAside: aside(1) })).toBe('1 rivi ohitettu');
    expect(runSummary({ status: 'stopped', corrections: 0, linesUnchanged: 0, linesChanged: 0, setAside: aside(2) })).toBe('Pysäytetty: 2 riviä ohitettu');
    expect(runSummary({ status: 'failed', corrections: 0, linesUnchanged: 0, linesChanged: 0, setAside: aside(2) })).toBe('Keskeytyi virheeseen: 2 riviä ohitettu');
    // A line that was checked keeps the old heading
    expect(runSummary({ status: 'done', corrections: 0, linesUnchanged: 2, linesChanged: 0, setAside: aside(1) })).toBe('Ei korjattavaa, 1 rivi ohitettu');
    expect(runSummary({ status: 'done', corrections: 0, linesUnchanged: 3, linesChanged: 0, setAside: [] })).toBe('Ei korjattavaa');
    // Nothing answered at all reads as before
    expect(runSummary({ status: 'failed', corrections: 0, linesUnchanged: 0, linesChanged: 0, setAside: [] })).toBe('Keskeytyi virheeseen ennen ensimmäistä vastausta.');
  });

  test('a line set aside for want of a usable answer does not claim the answer was cut', () => {
    expect(SET_ASIDE_REASONS.truncated).toBe('Tälle riville ei saatu käyttökelpoista vastausta');
    expect(setAsideReason({ reason: 'truncated' })).not.toMatch(/katkesi/);
  });
});

describe('the check of the lead\'s fixes: Kielenhuolto\'s other twins', () => {
  test('LC-05: the chip\'s note (summaryLine with the run\'s counts) says no "Ei korjattavaa" when nothing was checked', () => {
    expect(summaryLine({ corrections: 0, linesUnchanged: 0, linesChanged: 0, setAside: [{}] })).toBe('1 rivi ohitettu');
    expect(summaryLine({ corrections: 0, linesUnchanged: 0, linesChanged: 0, setAside: [{}, {}], status: 'stopped' })).toBe('Pysäytetty: 2 riviä ohitettu');
    expect(summaryLine({ corrections: 0, linesUnchanged: 1, linesChanged: 0, setAside: [{}] })).toBe('Ei korjattavaa, 1 rivi ohitettu');
    // A result without the counts reads as before
    expect(summaryLine({ corrections: 0, setAside: [{}] })).toBe('Ei korjattavaa, 1 rivi ohitettu');
    expect(summaryLine({ corrections: 2, linesUnchanged: 0, linesChanged: 1, setAside: [] })).toBe('2 korjausta');
  });

  test('LC-06 / P-3: a failed run\'s own reason once, without the lead-in, and not when a batch line says it', () => {
    const network = 'Ei ehdotusta: Yhteyttä tekoälypalveluun ei saatu.';
    const lines = batchFailureLines([{ index: 0, message: network }]);
    expect(runErrorLine({ status: 'failed', error: network }, lines)).toBeNull();
    expect(runErrorLine({ status: 'failed', error: network }, [])).toBe('Yhteyttä tekoälypalveluun ei saatu.');
    expect(runErrorLine({ status: 'failed', error: 'Ei ehdotusta: vastaus katkesi tai ei ollut pyydetyssä muodossa.' }, [])).toBe('Vastaus katkesi tai ei ollut pyydetyssä muodossa.');
    expect(runErrorLine({ status: 'done', error: network }, [])).toBeNull();
    const panel = read('src/components/LanguagePanel.js');
    expect(panel).toContain('const runError = runErrorLine(result, failures);');
    expect(panel).toContain("runError && e(Callout, { role: 'error' }, runError),");
    expect(panel).not.toContain("result.status === 'failed' && result.error && e(Callout, { role: 'error' }, result.error)");
  });

  test('P-2 / LC-02: the panel drops a batch answer that came after the mark, marks its rows and stops the run', () => {
    expect(changeRows([
      { meta: { requestLogId: 'a', runId: 'r' } }, { meta: { requestLogId: 'a', runId: 'r' } }, { meta: { requestLogId: 'b' } }, { meta: {} }, null
    ])).toEqual([{ requestLogId: 'a', runId: 'r' }, { requestLogId: 'b', runId: null }]);
    expect(PROOFREAD_PROTECTED_TEXT).toBe('Luku merkittiin ”Ei tekoälylle”, joten Kielenhuolto pysäytettiin. Sen jälkeen tullutta vastausta ei käytetty.');
    const panel = read('src/components/LanguagePanel.js');
    // RC-1 / RC-2: the whole answer is dropped (runProofread then stops before the batch; proofreadPass.test.js runs it)
    expect(panel).toMatch(/if \(isChapterBlocked\(projectRef\.current, startedFor\)\) \{\s*for \(const row of changeRows\(changes\)\) aiClient\.markUnusable\(row, 'marked_protected'\);\s*protectedStop = 'dropped';\s*return \{ dropped: true, skipped: \[\] \};/);
    // The check comes before the empty answer's return and before the proposal (R-2, RC-1)
    const onBatch = panel.slice(panel.indexOf('onBatch: ({ changes }) => {'));
    expect(onBatch.indexOf('isChapterBlocked(projectRef.current, startedFor)')).toBeLessThan(onBatch.indexOf('if (!changes || changes.length === 0) return { skipped: [] };'));
    expect(onBatch.indexOf('isChapterBlocked(projectRef.current, startedFor)')).toBeLessThan(onBatch.indexOf('controller.propose('));
    // Ehdota silti is disabled in a marked chapter, with the reason (RC-1)
    expect(panel).toContain("const anywayButton = (entry) => (blockedNoAI");
    expect(panel.match(/anywayButton\(entry\)\)/g)).toHaveLength(2);
    expect(panel).not.toContain("e(React.Fragment, { key: 'fix' }, smallButton('Ehdota silti'");
    // The heading of a run stopped so: an answer came
    expect(runSummary({ status: 'stopped', corrections: 0, linesUnchanged: 0, linesChanged: 0, setAside: [], protectedStop: 'dropped' })).toBe('Pysäytetty.');
    expect(panel).toContain('const summary = runSummary({ ...totals, status: result.status, protectedStop: run.protectedStop || false });');
    // FN-1 / FN1-1: a later request refused for the mark shows a warning that claims no answer came after the mark
    expect(panel).toMatch(/if \(!protectedStop && isChapterBlocked\(projectRef\.current, startedFor\)\s*&& \(result\.failedBatches \|\| \[\]\)\.some\(failure => failure && failure\.message === MESSAGES\.noAI\)\) protectedStop = 'refused';/);
    const { PROOFREAD_REFUSED_TEXT } = require('../../src/services/language/languageTools.js');
    expect(PROOFREAD_REFUSED_TEXT).toBe('Luku merkittiin ”Ei tekoälylle”, joten Kielenhuolto pysäytettiin.');
    // Its heading is the run's own (a refused run failed or ended): not "Pysäytetty."
    expect(runSummary({ status: 'failed', corrections: 0, linesUnchanged: 0, linesChanged: 0, setAside: [], protectedStop: 'refused' })).toBe('Keskeytyi virheeseen ennen ensimmäistä vastausta.');
    expect(panel).toContain("run.protectedStop && e(Callout, { role: 'warning' }, run.protectedStop === 'dropped' ? PROOFREAD_PROTECTED_TEXT : PROOFREAD_REFUSED_TEXT),");
    expect(panel).toContain("blockButton('Jatka', () => startRun(true), blockedNoAI ? { disabled: true, title: MESSAGES.noAI } : {})");
  });
});

describe('NP-3: a place\'s line in Tarinan tiedot says no "esiintyy 0 luvussa"', () => {
  test('the first mention and the count are parts, each shown only when it has a number', () => {
    const app = read('app.js');
    expect(app).toContain('first !== null && `Ensimmäinen maininta: luku ${first}`,');
    expect(app).toContain("parts.length > 0 && e('div', { className: 'faust-meta' }, parts.join(' · '))");
    expect(app).not.toContain('`Ensimmäinen maininta: luku ${first} · esiintyy ${formatCount(seen.count)} luvussa`');
  });
});

describe('S3-F12\'s twin: Jatkuvuuskirja keeps a dialogue quote\'s own marks', () => {
  test('an entry\'s quote and the picked selection go through cardQuote', () => {
    const panel = read('src/components/LedgerPanel.js');
    expect(panel).toContain("import { cardQuote } from '../services/review/findings.js';");
    expect(panel).toContain("e('div', { className: 'faust-quote faust-ledger__picked' }, cardQuote(shownQuote(form.quote)))");
    expect(panel.match(/cardQuote\(quote\)/g)).toHaveLength(2);
    expect(panel).not.toMatch(/`”\$\{(quote|shownQuote\(form\.quote\))\}”`/);
    expect(cardQuote('– Tule sisään, hän sanoi.')).toBe('”– Tule sisään, hän sanoi.”');
    expect(cardQuote('”Tule sisään”, hän sanoi. ”Kahvi jäähtyy.”')).toBe('”Tule sisään”, hän sanoi. ”Kahvi jäähtyy.”');
    // P-4: a dialogue line with its speech tag keeps one opening mark
    expect(cardQuote('”Tule sisään”, hän sanoi.')).toBe('”Tule sisään”, hän sanoi.');
  });
});

describe('FEATURE_STATUS wording (NR2-02, N-5)', () => {
  test('the status note allows a section with no replacement, and Miksi? sends the line as it was and as corrected', () => {
    const status = read('FEATURE_STATUS.md');
    expect(status).toContain('names what took its place, if anything did.');
    expect(status).toContain('It sends only the line as it was, the line as corrected and the change');
    expect(status).not.toContain('the line before and after the correction');
    expect(status).toContain('went and nothing took its place.');
  });
});

describe('the second check of the lead\'s fixes: the last nits', () => {
  test('RN-3: a single quotation mark counts only at both ends (it is also an apostrophe)', () => {
    expect(cardQuote('’90-luvulla kaikki oli toisin.')).toBe('”’90-luvulla kaikki oli toisin.”');
    expect(cardQuote('Kyll’ mää sen tiedän, sanoi hän ett’')).toBe('”Kyll’ mää sen tiedän, sanoi hän ett’”');
    expect(cardQuote('’Tule sisään.’')).toBe('’Tule sisään.’');
    expect(cardQuote('”Tule sisään”, hän sanoi.')).toBe('”Tule sisään”, hän sanoi.');
    expect(cardQuote('Hän sanoi: «Tule.»')).toBe('Hän sanoi: «Tule.»');
  });

  test('R-5, LF-2 / FN-3: the Kielenhuolto chip\'s note is a sentence and true of what happened', () => {
    const source = read('src/services/ai/quickEdit.js');
    expect(source).toContain("if (attempt.runNote) notes.push(/[.!?…]$/.test(attempt.runNote) ? attempt.runNote : `${attempt.runNote}.`);");
    expect(source).toContain("const UNPLACED_TEXT = 'Ehdotuksia ei voitu sijoittaa tekstiin.';");
    expect(source).toMatch(/if \(attempt\.proofread\.changes\.length > 0\) \{[^}]*if \(moved < attempt\.proofread\.changes\.length\) notes\.push\(UNPLACED_TEXT\);\s*\} else if \(!attempt\.runNote\) notes\.push\(promptMessage\('no-changes'\)\);/);
    // O-3: one moved correction in the singular
    expect(source).toContain("if (moved === 1) notes.push('1 korjaus jäi pois, koska teksti sen kohdalla muuttui.');");
  });

  test('FN-2: a dropped answer is carried across Jatka, and the heading says no "ennen ensimmäistä vastausta"', () => {
    const first = runTotals(emptyTotals(), { status: 'stopped', droppedAnswer: true, linesSent: 3, linesToResend: 3 }, []);
    expect(first.droppedAnswer).toBe(true);
    const second = runTotals(first, { status: 'stopped', linesSent: 0, linesToResend: 3 }, []);
    expect(second.droppedAnswer).toBe(true);
    expect(runSummary({ ...second, status: 'stopped' })).toBe('Pysäytetty.');
    expect(runSummary({ ...runTotals(emptyTotals(), { status: 'stopped', linesSent: 0 }, []), status: 'stopped' })).toBe('Pysäytetty ennen ensimmäistä vastausta.');
    // FN2-1: a Jatka that failed after a drop reads as failed, not as stopped
    const failedAgain = runTotals(first, { status: 'failed', linesSent: 3, linesToResend: 3 }, []);
    expect(runSummary({ ...failedAgain, status: 'failed' })).toBe('Keskeytyi virheeseen ennen ensimmäistä vastausta.');
  });

  test('RC-3: Tarkistus drops an answer that came after the mark; Näytä ehdotus refuses a model\'s suggestion in a marked chapter', () => {
    const controller = read('src/services/review/reviewController.js');
    expect(controller).toContain("markedDuringRun: 'Luku merkittiin ”Ei tekoälylle”, joten vastausta ei käytetty.'");
    expect(controller).toContain("if (finding.kind !== 'local' && isBlocked(latestProject(), chapter.id, chapter)) return refuse(noAIMessage());");
    // reviewController.test.js runs both
  });
});
