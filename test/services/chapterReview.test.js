/**
 * @jest-environment node
 */
// Long-manuscript stage P3: what a chapter shows of its checks outside the Tarkistus tab. The score of the
// old analyses is read, shown as old (Vanha arvio 7,5/10) until the first new Pika-arvio, and never written;
// otherwise the chapter shows the number of its open findings; and what Pika-arvio and Analysoi luku tell
// when their run ends.
const {
  REVIEW_TEXT, TEMPO_LABELS, formatScore, findingCount, hasQuickRun, oldReview, openFindingCount, wasChecked,
  chapterBadge, preferredCheckId, SIGIL_NAMES, RUN_NAMES, waitReason, waitNotice, sigilTip, analysisTip, quickTip, quickReport,
  quickDoneNotice, describeSet, analysisReport, thoroughReport, elapsedWords, leftOutSentence, describeBook, bookReport
} = require('../../src/services/review/chapterReview');
const { createFinding, runRecord, normalizeFindings, markRead } = require('../../src/services/review/findings');
const { analysisChecks } = require('../../src/services/review/reviewChecks');

const NBSP = ' ';
const OLD_TIP = 'Arvio on tehty vanhalla tavalla. Uusi Pika-arvio näyttää havainnot tekstissä.';

// A chapter as the old analyses left it (harness/out/P1-P2-ver1-a.faust has three of these)
const analysed = (extra = {}) => ({
  id: 'c1',
  title: 'Saapuminen',
  content: 'Äiti käveli hiljaa keittiöön. Pöydällä oli yhä eilinen sanomalehti.',
  aiQuality: {
    score: 7.5,
    lastAnalyzed: '2026-11-28T16:08:18.915Z',
    issues: [{ type: 'pacing', severity: 'medium', msg: 'Keskikohta laahaa' }],
    strengths: ['Tunnelma on vahva'],
    suggestions: ['Tiivistä keskikohtaa.', '  Anna Äidille oma repliikki.  '],
    readiness: 'draft'
  },
  pacing: { speed: 'medium', tension: 5, wordDensity: 15.5, dialogueRatio: 0.35 },
  ...extra
});

// A chapter as the app made it before stage P3: the empty analysis fields of the template
const untouched = (extra = {}) => ({
  id: 'c2',
  title: 'Luku 2',
  content: 'Teksti.',
  aiQuality: { score: 0, lastAnalyzed: null, issues: [], strengths: [], suggestions: [], readiness: 'draft' },
  pacing: { speed: 'medium', tension: 0, wordDensity: 0, dialogueRatio: 0 },
  ...extra
});

const run = (outcome, extra = {}) => runRecord({ outcome, batches: 1, failed: [], drafts: [] }, {
  at: '2026-11-28T18:00:00.000Z', scope: 'chapter', fingerprint: 'x', found: 0, unlocated: 0, ...extra
});
const finding = (id, checkId, status = 'open', extra = {}) => createFinding(
  { quote: 'Pöydällä oli yhä eilinen sanomalehti.', from: 30, to: 67, located: true, note: 'Toistoa.', ...extra },
  { id, checkId, checkLabel: checkId, kind: extra.kind || 'model', status, now: '2026-11-28T18:00:00.000Z' }
);

describe('formatScore and findingCount', () => {
  test('a score is written with a decimal comma and one decimal at most', () => {
    expect(formatScore(7.5)).toBe('7,5');
    expect(formatScore(7)).toBe('7');
    expect(formatScore(10)).toBe('10');
    expect(formatScore(7.46)).toBe('7,5');
    expect(formatScore(7.04)).toBe('7');
    expect(formatScore('8.2')).toBe('8,2');
  });

  test('what is not a number gives nothing', () => {
    for (const odd of [null, undefined, '', '  ', 'kahdeksan', NaN, Infinity, {}, [], true]) expect(formatScore(odd)).toBe('');
  });

  test('findings are counted in Finnish: 1 havainto, 3 havaintoa, thousands grouped', () => {
    expect(findingCount(1)).toBe('1 havainto');
    expect(findingCount(2)).toBe('2 havaintoa');
    expect(findingCount(3)).toBe('3 havaintoa');
    expect(findingCount(0)).toBe('0 havaintoa');
    expect(findingCount(1200)).toBe(`1${NBSP}200 havaintoa`);
    expect(findingCount(-4)).toBe('0 havaintoa');
    expect(findingCount(undefined)).toBe('0 havaintoa');
  });
});

describe('the old score, tempo and advice', () => {
  test('an old file\'s analysis is read: the score with a comma, the tempo word, the advice trimmed', () => {
    expect(oldReview(analysed())).toEqual({
      score: '7,5',
      tempo: 'keskinopea',
      suggestions: ['Tiivistä keskikohtaa.', 'Anna Äidille oma repliikki.']
    });
    expect(TEMPO_LABELS).toEqual({ slow: 'hidas', medium: 'keskinopea', fast: 'nopea' });
    expect(oldReview(analysed({ pacing: { speed: 'slow', tension: 3 } })).tempo).toBe('hidas');
    expect(oldReview(analysed({ pacing: { speed: 'fast', tension: 8 } })).tempo).toBe('nopea');
  });

  test('a chapter the old analyses never read shows nothing: the template\'s zero score and its speed are not values', () => {
    expect(oldReview(untouched())).toBeNull();
    expect(oldReview({ id: 'c3', title: 'Uusi', content: '' })).toBeNull();
    for (const odd of [null, undefined, 'luku', 5, []]) expect(oldReview(odd)).toBeNull();
    // Fields of the wrong shape, as in a hand-edited file
    expect(oldReview({ id: 'c4', aiQuality: 'hyvä', pacing: 3 })).toBeNull();
    expect(oldReview({ id: 'c5', aiQuality: { score: 'ei', suggestions: 'ei lista' }, pacing: null })).toBeNull();
    expect(oldReview({ id: 'c6', aiQuality: { score: -2, suggestions: ['', '   ', null] } })).toBeNull();
  });

  test('the tempo counts only after a full old analysis: the old quick check wrote a time but no strengths or tension', () => {
    const quickOnly = analysed({
      aiQuality: { score: 8, lastAnalyzed: '2026-11-20T10:00:00.000Z', suggestions: ['Lyhennä alkua.'] },
      pacing: { speed: 'medium', tension: 0 }
    });
    expect(oldReview(quickOnly)).toEqual({ score: '8', tempo: null, suggestions: ['Lyhennä alkua.'] });
    // A tension alone is enough, strengths alone are enough, and an unknown speed is no tempo
    expect(oldReview(analysed({ aiQuality: { score: 6, lastAnalyzed: 'x', strengths: [] }, pacing: { speed: 'fast', tension: 7 } })).tempo).toBe('nopea');
    expect(oldReview(analysed({ aiQuality: { score: 6, lastAnalyzed: 'x', strengths: ['Hyvä alku'] }, pacing: { speed: 'slow' } })).tempo).toBe('hidas');
    expect(oldReview(analysed({ pacing: { speed: 'allegro', tension: 5 } })).tempo).toBeNull();
    expect(oldReview(analysed({ aiQuality: { score: 6, lastAnalyzed: null, strengths: ['Hyvä'] } })).tempo).toBeNull();
  });

  test('advice that is not text is read as text, and a score stored as text is read as a number', () => {
    const odd = analysed({ aiQuality: { score: '6.5', suggestions: [12, 'Öinen kohtaus on liian pitkä.', false] } });
    expect(oldReview(odd)).toEqual({ score: '6,5', tempo: null, suggestions: ['12', 'Öinen kohtaus on liian pitkä.', 'false'] });
  });

  test('after the first run of the new Pika-arvio nothing old is shown, whatever the file still holds', () => {
    for (const outcome of ['ok', 'partial']) {
      const checked = analysed({ reviewRuns: { quick: run(outcome) } });
      expect(hasQuickRun(checked)).toBe(true);
      expect(oldReview(checked)).toBeNull();
      // The stored values are still there for another program to read
      expect(checked.aiQuality.score).toBe(7.5);
    }
  });

  test('the first run counts for good: a later Pika-arvio that fails, is stopped or is refused does not bring the old values back', () => {
    // The run record is the last run's only (reviewController finishRun); that the check once read the chapter
    // is kept in chapter.reviewRead (findings.js markRead)
    const read = markRead(undefined, 'quick', 'ok', '2026-11-28T18:00:00.000Z');
    expect(read).toEqual({ quick: '2026-11-28T18:00:00.000Z' });
    for (const outcome of ['failed', 'stopped', 'blocked']) {
      const again = analysed({ reviewRead: read, reviewRuns: { quick: run(outcome) }, findings: [finding('f1', 'quick')] });
      expect(hasQuickRun(again)).toBe(true);
      expect(oldReview(again)).toBeNull();
      expect(chapterBadge(again)).toMatchObject({ kind: 'findings', count: 1, text: '1 havainto' });
      // A first run that found nothing, then a run that came to nothing
      const none = analysed({ reviewRead: read, reviewRuns: { quick: run(outcome) } });
      expect(chapterBadge(none)).toMatchObject({ kind: 'findings', count: 0, text: 'Ei havaintoja' });
      expect(chapterBadge(none, { tempo: false })).toMatchObject({ kind: 'findings', text: 'Ei havaintoja' });
    }
    // Tyhjennä tämän tarkistuksen havainnot removes the record and the findings: nothing old comes back either
    const cleared = analysed({ reviewRead: read, reviewRuns: {}, findings: [] });
    expect(hasQuickRun(cleared)).toBe(true);
    expect(oldReview(cleared)).toBeNull();
    expect(chapterBadge(cleared)).toMatchObject({ kind: 'findings', text: 'Ei havaintoja' });
    // The stored values are still there for another program to read
    expect(cleared.aiQuality.score).toBe(7.5);
  });

  test('the mark of a first reading is written once, only by a run that read the text, and a broken one is no mark', () => {
    const first = markRead(null, 'quick', 'partial', '2026-11-28T18:00:00.000Z');
    expect(first).toEqual({ quick: '2026-11-28T18:00:00.000Z' });
    // The first time stays, whatever comes later
    expect(markRead(first, 'quick', 'ok', '2026-11-29T09:00:00.000Z')).toEqual(first);
    expect(markRead(first, 'quick', 'failed', '2026-11-29T09:00:00.000Z')).toEqual(first);
    expect(markRead(first, 'filler', 'ok', '2026-11-29T09:00:00.000Z')).toEqual({ ...first, filler: '2026-11-29T09:00:00.000Z' });
    for (const outcome of ['failed', 'stopped', 'blocked', 'dropped', undefined]) expect(markRead(undefined, 'quick', outcome, 'x')).toBeNull();
    expect(markRead({ quick: 7, filler: '' }, 'cliche', 'failed', 'x')).toBeNull();
    for (const odd of ['ok', 5, ['quick'], { quick: true }, { quick: '' }, null]) {
      expect(hasQuickRun(analysed({ reviewRead: odd }))).toBe(false);
      expect(oldReview(analysed({ reviewRead: odd })).score).toBe('7,5');
    }
    // The mark of another check is not a run of Pika-arvio
    expect(hasQuickRun(analysed({ reviewRead: { filler: '2026-11-28T18:00:00.000Z' } }))).toBe(false);
  });

  test('a first Pika-arvio that failed, was refused or was stopped has not read the chapter: the old values stay', () => {
    for (const outcome of ['failed', 'blocked', 'stopped']) {
      const tried = analysed({ reviewRuns: { quick: run(outcome) } });
      expect(hasQuickRun(tried)).toBe(false);
      expect(oldReview(tried).score).toBe('7,5');
    }
    // A run of another check is not a run of Pika-arvio
    const other = analysed({ reviewRuns: { filler: run('ok', { found: 2 }) } });
    expect(hasQuickRun(other)).toBe(false);
    expect(oldReview(other).score).toBe('7,5');
    // A broken record is no run
    expect(hasQuickRun(analysed({ reviewRuns: { quick: { outcome: 'ok' } } }))).toBe(false);
    expect(hasQuickRun(analysed({ reviewRuns: 'ok' }))).toBe(false);
    expect(hasQuickRun(null)).toBe(false);
  });
});

describe('the open findings of a chapter', () => {
  test('open findings of model and continuity checks are counted; decided ones are not', () => {
    const chapter = untouched({
      findings: [
        finding('f1', 'quick'),
        finding('f2', 'quick', 'done'),
        finding('f3', 'filler', 'disagree'),
        finding('f4', 'cliche', 'invalid'),
        finding('f5', 'continuity', 'open', { kind: 'continuity' }),
        finding('f6', 'custom:pov')
      ]
    });
    expect(openFindingCount(chapter)).toBe(3);
  });

  test('the hits of the checks that work without a model are never counted', () => {
    const chapter = untouched({
      findings: [
        finding('l1', 'avoid-words', 'done', { kind: 'local' }),
        finding('l2', 'long-sentences', 'disagree', { kind: 'local' }),
        // An open local finding left in an older file
        finding('l3', 'long-sentences', 'open', { kind: 'local' })
      ]
    });
    expect(openFindingCount(chapter)).toBe(0);
    expect(wasChecked(chapter)).toBe(false);
    expect(chapterBadge(chapter)).toBeNull();
  });

  test('the count agrees with what the Tarkistus tab reads from the same file', () => {
    const stored = [
      finding('f1', 'quick'),
      { ...finding('f2', 'quick'), status: 'kesken' },       // an unknown status is read as open
      { ...finding('f1', 'quick'), note: 'Sama tunniste toisen kerran.' },
      { id: '', checkId: 'quick' },
      { id: 'f9' },
      null,
      'havainto',
      finding('f3', 'filler', 'done')
    ];
    const tab = normalizeFindings(stored).filter(entry => entry.status === 'open' && entry.kind !== 'local');
    expect(tab).toHaveLength(2);
    expect(openFindingCount(untouched({ findings: stored }))).toBe(2);
    expect(openFindingCount(untouched({ findings: 'ei lista' }))).toBe(0);
    expect(openFindingCount(null)).toBe(0);
  });

  test('a chapter was checked when a model check read it or left a finding in it', () => {
    expect(wasChecked(untouched())).toBe(false);
    expect(wasChecked(untouched({ reviewRuns: { filler: run('ok') } }))).toBe(true);
    expect(wasChecked(untouched({ reviewRuns: { quick: run('partial') } }))).toBe(true);
    for (const outcome of ['failed', 'blocked', 'stopped']) expect(wasChecked(untouched({ reviewRuns: { filler: run(outcome) } }))).toBe(false);
    // A stopped run that kept the findings of its finished parts
    expect(wasChecked(untouched({ reviewRuns: { filler: run('stopped') }, findings: [finding('f1', 'filler')] }))).toBe(true);
    expect(wasChecked(null)).toBe(false);
  });

  test('a chapter that was read once stays checked when a later run fails or the check is cleared', () => {
    const read = { filler: '2026-11-28T18:00:00.000Z' };
    for (const outcome of ['failed', 'blocked', 'stopped']) {
      const again = untouched({ reviewRead: read, reviewRuns: { filler: run(outcome) } });
      expect(wasChecked(again)).toBe(true);
      expect(chapterBadge(again)).toMatchObject({ kind: 'findings', count: 0, text: 'Ei havaintoja' });
    }
    expect(wasChecked(untouched({ reviewRead: read }))).toBe(true);
    for (const odd of ['filler', {}, { filler: '' }, { filler: null }, []]) expect(wasChecked(untouched({ reviewRead: odd }))).toBe(false);
  });
});

describe('chapterBadge: what stands where the score used to', () => {
  test('an old score is shown as Vanha arvio with its tooltip, the old tempo after it', () => {
    expect(chapterBadge(analysed())).toEqual({ kind: 'old', text: 'Vanha arvio 7,5/10 · tempo keskinopea', title: OLD_TIP });
    expect(REVIEW_TEXT.oldTip).toBe(OLD_TIP);
    // The card never showed the tempo
    expect(chapterBadge(analysed(), { tempo: false })).toEqual({ kind: 'old', text: 'Vanha arvio 7,5/10', title: OLD_TIP });
    expect(chapterBadge(analysed({ aiQuality: { score: 9 } }))).toEqual({ kind: 'old', text: 'Vanha arvio 9/10', title: OLD_TIP });
    // A tempo without a score is still shown as old where the tempo is shown
    const tempoOnly = analysed({ aiQuality: { score: 0, lastAnalyzed: 'x', strengths: ['Hyvä'] }, pacing: { speed: 'fast' } });
    expect(chapterBadge(tempoOnly)).toEqual({ kind: 'old', text: 'Vanha arvio: tempo nopea', title: OLD_TIP });
    expect(chapterBadge(tempoOnly, { tempo: false })).toBeNull();
  });

  test('the old score stays while Pika-arvio has not run, also when another check has findings', () => {
    const chapter = analysed({ reviewRuns: { filler: run('ok', { found: 2 }) }, findings: [finding('f1', 'filler'), finding('f2', 'filler')] });
    expect(chapterBadge(chapter).text).toBe('Vanha arvio 7,5/10 · tempo keskinopea');
  });

  test('beside an old score stands the link to the findings of the checks that have read the chapter since (Analysoi luku)', () => {
    const link = { kind: 'findings', count: 2, text: '2 havaintoa', title: 'Avaa luvun havainnot tietopaneelin Tarkistus-välilehdellä' };
    const chapter = analysed({ reviewRuns: { filler: run('ok', { found: 2 }) }, findings: [finding('f1', 'filler'), finding('f2', 'filler'), finding('f3', 'cliche', 'done')] });
    expect(chapterBadge(chapter)).toEqual({ kind: 'old', text: 'Vanha arvio 7,5/10 · tempo keskinopea', title: OLD_TIP, findings: link });
    // On the card too, where the tempo is left out
    expect(chapterBadge(chapter, { tempo: false })).toEqual({ kind: 'old', text: 'Vanha arvio 7,5/10', title: OLD_TIP, findings: link });
    // A set that found nothing says so beside the old score
    expect(chapterBadge(analysed({ reviewRuns: { filler: run('ok') } })).findings).toMatchObject({ count: 0, text: 'Ei havaintoja' });
    // Never checked, or only tried: the old score alone
    expect(chapterBadge(analysed())).not.toHaveProperty('findings');
    expect(chapterBadge(analysed({ reviewRuns: { filler: run('failed') } }))).not.toHaveProperty('findings');
    // Where no old text is shown (a tempo alone, on the card), the link stands alone
    const tempoOnly = analysed({ aiQuality: { score: 0, lastAnalyzed: 'x', strengths: ['Hyvä'] }, pacing: { speed: 'fast' }, reviewRuns: { filler: run('ok') } });
    expect(chapterBadge(tempoOnly, { tempo: false })).toMatchObject({ kind: 'findings', text: 'Ei havaintoja' });
  });

  test('after Pika-arvio the chapter shows its open findings as a link to Tarkistus', () => {
    const three = analysed({
      reviewRuns: { quick: run('ok', { found: 3 }) },
      findings: [finding('f1', 'quick'), finding('f2', 'quick'), finding('f3', 'quick'), finding('f4', 'quick', 'done')]
    });
    expect(chapterBadge(three)).toEqual({
      kind: 'findings', count: 3, text: '3 havaintoa', title: 'Avaa luvun havainnot tietopaneelin Tarkistus-välilehdellä'
    });
    expect(chapterBadge(three, { tempo: false })).toEqual(chapterBadge(three));
    const one = untouched({ reviewRuns: { quick: run('ok', { found: 1 }) }, findings: [finding('f1', 'quick')] });
    expect(chapterBadge(one)).toMatchObject({ kind: 'findings', count: 1, text: '1 havainto' });
  });

  test('a checked chapter without open findings says Ei havaintoja; a chapter that was never checked says nothing', () => {
    expect(chapterBadge(untouched({ reviewRuns: { quick: run('ok') } }))).toMatchObject({ kind: 'findings', count: 0, text: 'Ei havaintoja' });
    // Every finding decided
    expect(chapterBadge(untouched({ reviewRuns: { quick: run('ok', { found: 1 }) }, findings: [finding('f1', 'quick', 'done')] })))
      .toMatchObject({ kind: 'findings', count: 0, text: 'Ei havaintoja' });
    expect(chapterBadge(untouched())).toBeNull();
    expect(chapterBadge(untouched({ reviewRuns: { quick: run('failed') } }))).toBeNull();
    expect(chapterBadge({ id: 'c7' })).toBeNull();
    expect(chapterBadge(null)).toBeNull();
  });

  test('the findings of the other checks count too once nothing old is shown', () => {
    const chapter = untouched({
      reviewRuns: { filler: run('ok', { found: 2 }), 'reading-feedback': run('ok', { found: 1 }) },
      findings: [finding('f1', 'filler'), finding('f2', 'filler'), finding('f3', 'reading-feedback')]
    });
    expect(chapterBadge(chapter)).toMatchObject({ kind: 'findings', count: 3, text: '3 havaintoa' });
  });

  test('no badge ever shows a score for a new run: the only number out of ten is the old one', () => {
    const texts = [
      chapterBadge(untouched({ reviewRuns: { quick: run('ok') } })),
      chapterBadge(analysed({ reviewRuns: { quick: run('ok', { found: 2 }) }, findings: [finding('f1', 'quick'), finding('f2', 'quick')] }))
    ].map(badge => badge.text);
    for (const text of texts) expect(text).not.toMatch(/\/10|arvio/i);
  });
});

describe('preferredCheckId: the check Tarkistus shows when the count link opens it', () => {
  test('Pika-arvio when it has run or has findings here', () => {
    expect(preferredCheckId(untouched({ reviewRuns: { quick: run('ok') }, findings: [finding('f1', 'filler')] }))).toBe('quick');
    expect(preferredCheckId(untouched({ findings: [finding('f1', 'filler'), finding('f2', 'quick', 'done')] }))).toBe('quick');
  });

  test('else the check of the first open finding, else Pika-arvio', () => {
    expect(preferredCheckId(untouched({ findings: [finding('f1', 'filler', 'done'), finding('f2', 'cliche'), finding('f3', 'dialogue')] }))).toBe('cliche');
    expect(preferredCheckId(untouched({ findings: [finding('l1', 'long-sentences', 'done', { kind: 'local' })] }))).toBe('quick');
    expect(preferredCheckId(untouched())).toBe('quick');
    expect(preferredCheckId(null)).toBe('quick');
  });
});

describe('the tooltips of the sigil bar', () => {
  // Menu spec B.8: one or two plain sentences
  const sentences = (text) => text.split(/(?<=[.!?…])\s+/).filter(Boolean);

  test('Analysoi luku names the checks it runs, where the findings are shown, that it takes time and that the text does not change', () => {
    const fiction = analysisTip(analysisChecks('fiction').map(check => check.label));
    // Jatkuvuus is one of them since stage P5 sends it without reasoning
    expect(fiction).toBe('Analysoi luku: tekoäly ajaa luvulle tarkistukset (Täytesanat, Kliseet, Dialogi, Jatkuvuus ja Lukupalaute) '
      + 'ja näyttää havainnot tietopaneelin Tarkistus-välilehdellä. Tämä voi kestää minuutteja, eikä luvun teksti muutu.');
    expect(analysisTip(analysisChecks('nonfiction').map(check => check.label)))
      .toContain('(Väite ilman lähdettä, Termin vaihtelu, Kappaleen pääasia, Jatkuvuus ja Lukupalaute)');
    expect(analysisTip(['Kliseet'])).toContain('tarkistukset (Kliseet) ja näyttää');
    expect(analysisTip([])).toContain('ajaa luvulle tarkistukset ja näyttää');
    expect(analysisTip(undefined)).toContain('ajaa luvulle tarkistukset ja näyttää');
  });

  test('Pika-arvio says that it reads the whole chapter and shows at most five passages', () => {
    expect(quickTip()).toBe('Pika-arvio: tekoäly lukee koko luvun ja näyttää enintään viisi kohtaa, jotka eniten kaipaavat korjaamista. '
      + 'Luvun teksti ei muutu.');
  });

  test('both are in the form of menu spec B.8: two sentences at most, tekoäly as the subject, no bare third person', () => {
    for (const tip of [analysisTip(analysisChecks('fiction').map(check => check.label)), analysisTip(analysisChecks('nonfiction').map(check => check.label)), quickTip()]) {
      expect(sentences(tip).length).toBeLessThanOrEqual(2);
      expect(tip).toMatch(/^(Analysoi luku|Pika-arvio): tekoäly /);
      expect(tip).not.toMatch(/: (avaa|ajaa|näyttää|lukee|tekee) /);
    }
  });

  test('neither claims that every finding is shown in the text: one without a place is not', () => {
    for (const tip of [analysisTip(['Kliseet']), quickTip()]) expect(tip).not.toMatch(/näkyy tekstissä|lainauksensa kohdalla/);
  });

  test('neither promises a score or a summary any more', () => {
    for (const tip of [analysisTip(['Kliseet']), quickTip()]) {
      expect(tip).not.toMatch(/arvio[ni]|1–10|pistemäär|arvosana|tiivistelmä|2 000/i);
    }
  });

  test('a disabled tile carries its reason (menu spec B.8)', () => {
    expect(analysisTip(['Kliseet'], { tooShort: true })).toBe('Analysoi luku: kirjoita ensin vähintään 50 merkkiä tekstiä.');
    expect(quickTip({ tooShort: true })).toBe('Pika-arvio: kirjoita ensin vähintään 50 merkkiä tekstiä.');
    expect(analysisTip(['Kliseet'], { checkRunning: true })).toBe('Analysoi luku: edellinen tarkistus on vielä käynnissä.');
    expect(quickTip({ checkRunning: true })).toBe('Pika-arvio: edellinen tarkistus on vielä käynnissä.');
    // Too little text is said first: it is what the author can do something about
    expect(quickTip({ tooShort: true, checkRunning: true })).toBe('Pika-arvio: kirjoita ensin vähintään 50 merkkiä tekstiä.');
    expect(quickTip({ tooShort: true, busy: 'analyze' })).toBe('Pika-arvio: kirjoita ensin vähintään 50 merkkiä tekstiä.');
  });

  test('while one command of the bar runs, every other tile says which one holds it', () => {
    expect(SIGIL_NAMES).toEqual({ analyze: 'Analysoi luku', quick: 'Pika-arvio', summary: 'Tee tiivistelmä', write: 'Magnum Opus' });
    // Analysoi luku runs for minutes (its checks reason): the three other tiles wait and say so
    const analysing = { busy: 'analyze', checkRunning: true };
    expect(quickTip(analysing)).toBe('Pika-arvio: Analysoi luku on vielä käynnissä.');
    expect(sigilTip('summary', 'Tee tiivistelmä: kuvaus.', analysing)).toBe('Tee tiivistelmä: Analysoi luku on vielä käynnissä.');
    expect(sigilTip('write', 'Magnum Opus: kuvaus.', analysing)).toBe('Magnum Opus: Analysoi luku on vielä käynnissä.');
    // Pika-arvio and Tee tiivistelmä hold the others the same way
    expect(analysisTip(['Kliseet'], { busy: 'quick', checkRunning: true })).toBe('Analysoi luku: Pika-arvio on vielä käynnissä.');
    expect(sigilTip('write', 'kuvaus', { busy: 'quick' })).toBe('Magnum Opus: Pika-arvio on vielä käynnissä.');
    expect(quickTip({ busy: 'summary' })).toBe('Pika-arvio: Tee tiivistelmä on vielä käynnissä.');
    expect(analysisTip([], { busy: 'summary' })).toBe('Analysoi luku: Tee tiivistelmä on vielä käynnissä.');
    // Magnum Opus writing holds the three
    for (const [tile, name] of [['analyze', 'Analysoi luku'], ['quick', 'Pika-arvio'], ['summary', 'Tee tiivistelmä']]) {
      expect(sigilTip(tile, 'kuvaus', { generating: true })).toBe(`${name}: Magnum Opus on vielä käynnissä.`);
    }
  });

  test('the tile whose own command runs says that it is running', () => {
    expect(analysisTip(['Kliseet'], { busy: 'analyze', checkRunning: true })).toBe('Analysoi luku on käynnissä: tekoäly lukee lukua…');
    expect(quickTip({ busy: 'quick', checkRunning: true })).toBe('Pika-arvio on käynnissä: tekoäly lukee lukua…');
    expect(sigilTip('summary', 'kuvaus', { busy: 'summary' })).toBe('Tee tiivistelmä on käynnissä: tekoäly lukee lukua…');
    // Also in a chapter that is too short itself: the run goes on in the chapter it was started in
    expect(quickTip({ busy: 'quick', tooShort: true })).toBe('Pika-arvio on käynnissä: tekoäly lukee lukua…');
  });

  test('a tile that nothing holds shows its description', () => {
    expect(sigilTip('summary', 'Tee tiivistelmä: kuvaus.', {})).toBe('Tee tiivistelmä: kuvaus.');
    expect(sigilTip('summary', 'Tee tiivistelmä: kuvaus.')).toBe('Tee tiivistelmä: kuvaus.');
    // A check of Tarkistus holds only the two commands that are checks themselves
    expect(sigilTip('summary', 'kuvaus', { checkRunning: true })).toBe('kuvaus');
    expect(sigilTip('write', 'kuvaus', { checkRunning: true })).toBe('kuvaus');
    // Magnum Opus is not asked for 50 characters, and its own run is told by its own tile
    expect(sigilTip('write', 'kuvaus', { tooShort: true })).toBe('kuvaus');
    expect(sigilTip('write', 'kuvaus', { generating: true })).toBe('kuvaus');
    expect(sigilTip('write', undefined, {})).toBe('');
  });

  test('waitReason and waitNotice: the same reason for the tooltip and, as a sentence, for a command given from the menu', () => {
    expect(waitReason('quick', {})).toBeNull();
    expect(waitReason('quick')).toBeNull();
    expect(waitNotice('quick', {})).toBeNull();
    expect(waitReason('quick', { checkRunning: true })).toBe('edellinen tarkistus on vielä käynnissä.');
    expect(waitNotice('quick', { checkRunning: true })).toBe('Edellinen tarkistus on vielä käynnissä.');
    expect(waitNotice('quick', { busy: 'analyze', checkRunning: true })).toBe('Analysoi luku on vielä käynnissä.');
    // The command's own run, asked for again from the menu
    expect(waitNotice('analyze', { busy: 'analyze' })).toBe('Analysoi luku on vielä käynnissä.');
    expect(waitNotice('summary', { busy: 'summary' })).toBe('Tee tiivistelmä on vielä käynnissä.');
    expect(waitNotice('summary', { generating: true })).toBe('Magnum Opus on vielä käynnissä.');
    // An unknown busy word names nothing
    expect(waitReason('quick', { busy: 'toString' })).toBeNull();
    expect(waitReason('quick', { busy: 'jokin' })).toBeNull();
  });

  test('Poimi kirjaukset of Jatkuvuuskirja joins the rule (stage P4): it holds the tiles and waits for them', () => {
    // The four tiles keep their names; the extraction has no tile, only a name to wait for
    expect(Object.keys(SIGIL_NAMES)).toEqual(['analyze', 'quick', 'summary', 'write']);
    // (and the three commands of stage P5 and Ehdota runko of stage P8, which follow the same rule: see below)
    expect(RUN_NAMES).toEqual({
      ...SIGIL_NAMES, ledger: 'Poimi kirjaukset', book: 'Tarkista koko kirja', thorough: 'Tarkista perusteellisesti', threads: 'Tunnista juonilangat',
      outline: 'Ehdota runko', assistant: 'Liminal Engine'
    });
    // While it runs, every tile and every menu command says so
    for (const tile of ['analyze', 'quick', 'summary', 'write']) {
      expect(waitReason(tile, { busy: 'ledger' })).toBe('Poimi kirjaukset on vielä käynnissä.');
      expect(sigilTip(tile, 'kuvaus', { busy: 'ledger' })).toBe(`${SIGIL_NAMES[tile]}: Poimi kirjaukset on vielä käynnissä.`);
    }
    expect(waitNotice('quick', { busy: 'ledger' })).toBe('Poimi kirjaukset on vielä käynnissä.');
    // And it waits for whatever else runs, with the same sentences
    expect(waitReason('ledger', { busy: 'quick' })).toBe('Pika-arvio on vielä käynnissä.');
    expect(waitReason('ledger', { busy: 'summary' })).toBe('Tee tiivistelmä on vielä käynnissä.');
    expect(waitReason('ledger', { generating: true })).toBe('Magnum Opus on vielä käynnissä.');
    expect(sigilTip('ledger', 'kuvaus', { busy: 'analyze' })).toBe('Poimi kirjaukset: Analysoi luku on vielä käynnissä.');
    // A check started in Tarkistus holds only the two commands that are checks themselves
    expect(waitReason('ledger', { checkRunning: true })).toBeNull();
    expect(waitReason('ledger', {})).toBeNull();
    // It reads any chapter that has text: the fifty-character rule of the three tiles is not asked of it by the app
    expect(sigilTip('ledger', 'kuvaus', {})).toBe('kuvaus');
  });
});

describe('quickReport: what Pika-arvio shows when its run ends', () => {
  test('a finished run opens its result, with findings or without: Ei havaintoja is not an error', () => {
    expect(quickReport({ outcome: 'ok', found: 3 })).toEqual({ show: 'result', warning: null });
    expect(quickReport({ outcome: 'ok', found: 0 })).toEqual({ show: 'result', warning: null });
    expect(REVIEW_TEXT.quickNone).toBe('Ei havaintoja.');
    expect(REVIEW_TEXT.quickNoneHint).toBe('Pika-arvio ei löytänyt luvusta kohtia, jotka selvästi kaipaavat korjaamista.');
  });

  test('a run that read only a part of the chapter opens its result with a warning', () => {
    expect(quickReport({ outcome: 'partial', found: 2, message: 'Vastaus katkesi kesken.' }))
      .toEqual({ show: 'result', warning: 'Osa luvusta jäi tarkistamatta. Havaintoja voi puuttua.' });
  });

  test('a stop is said as it is, and so are the switch and the Ei tekoälylle guard', () => {
    expect(quickReport({ outcome: 'stopped', found: 0 })).toEqual({ show: 'notice', kind: 'info', text: 'Pyyntö pysäytettiin.', keep: false });
    expect(quickReport({ outcome: 'failed', message: 'Tekoäly pois -asetus on päällä.' }))
      .toEqual({ show: 'notice', kind: 'warning', text: 'Tekoäly pois -asetus on päällä.', keep: false });
    const wire = 'Kehotteessa on tekstiä luvusta ”Saapuminen”, joka on merkitty Ei tekoälylle (”Laiturilla ei ollut ketään…”). Mitään ei lähetetty.';
    expect(quickReport({ outcome: 'failed', message: wire })).toEqual({ show: 'notice', kind: 'error', text: wire, keep: true });
    expect(quickReport({ outcome: 'blocked', message: 'Tämä luku on merkitty ”Ei tekoälylle”. Mitään ei lähetetä.' }))
      .toEqual({ show: 'notice', kind: 'warning', text: 'Tämä luku on merkitty ”Ei tekoälylle”. Mitään ei lähetetä.', keep: false });
    expect(quickReport({ outcome: 'blocked', message: null }).text).toBe('Tarkistettavaa tekstiä ei ole.');
  });

  test('a failure names the chapter it happened in: the notice stays until closed and may be read in another chapter', () => {
    expect(quickReport({ outcome: 'failed', message: 'Cherry Studioon ei saada yhteyttä.' }, 'Öinen juna'))
      .toEqual({ show: 'notice', kind: 'error', text: 'Luvun ”Öinen juna” Pika-arvio epäonnistui: Cherry Studioon ei saada yhteyttä.', keep: true });
    expect(quickReport({ outcome: 'failed', message: null }, '  Äiti ').text).toBe('Luvun ”Äiti” Pika-arvio epäonnistui: tuntematon virhe.');
    // A chapter without a title is not named
    for (const none of ['', '   ', undefined, null, 7]) {
      expect(quickReport({ outcome: 'failed', message: 'Syy.' }, none).text).toBe('Pika-arvio epäonnistui: Syy.');
    }
    // What is shown as it is stays as it is
    expect(quickReport({ outcome: 'stopped' }, 'Öinen juna').text).toBe('Pyyntö pysäytettiin.');
    expect(quickReport({ outcome: 'failed', message: 'Tekoäly pois -asetus on päällä.' }, 'Öinen juna').text).toBe('Tekoäly pois -asetus on päällä.');
    expect(quickReport({ outcome: 'ok', found: 1 }, 'Öinen juna')).toEqual({ show: 'result', warning: null });
  });

  test('any other failure reads Pika-arvio epäonnistui: <syy>. with one full stop and stays until closed', () => {
    expect(quickReport({ outcome: 'failed', message: 'Cherry Studioon ei saada yhteyttä.' }))
      .toEqual({ show: 'notice', kind: 'error', text: 'Pika-arvio epäonnistui: Cherry Studioon ei saada yhteyttä.', keep: true });
    expect(quickReport({ outcome: 'failed', message: 'Mallin vastausta ei voitu tulkita. Se ei ollut pyydetyssä muodossa.' }).text)
      .toBe('Pika-arvio epäonnistui: Mallin vastausta ei voitu tulkita. Se ei ollut pyydetyssä muodossa.');
    expect(quickReport({ outcome: 'failed', message: null }).text).toBe('Pika-arvio epäonnistui: tuntematon virhe.');
    expect(quickReport(null).text).toBe('Pika-arvio epäonnistui: tuntematon virhe.');
    expect(quickReport({ outcome: 'jotain muuta' }).kind).toBe('error');
  });

  test('a run whose project was closed meanwhile shows nothing', () => {
    expect(quickReport({ outcome: 'dropped' })).toEqual({ show: 'none' });
  });

  test('the notice of a result that cannot open under its sigil names the chapter and the count', () => {
    expect(quickDoneNotice({ found: 3 }, 'Öinen juna')).toEqual({
      kind: 'success', text: 'Pika-arvio valmis: 3 havaintoa luvussa ”Öinen juna”.', detail: 'Havainnot ovat tietopaneelin Tarkistus-välilehdellä.'
    });
    expect(quickDoneNotice({ found: 1 }, 'Äiti').text).toBe('Pika-arvio valmis: 1 havainto luvussa ”Äiti”.');
    expect(quickDoneNotice({ found: 0 }, 'Öinen juna')).toEqual({ kind: 'success', text: 'Pika-arvio valmis luvussa ”Öinen juna”. Ei havaintoja.', detail: undefined });
    expect(quickDoneNotice({ found: 2 }, '').text).toBe('Pika-arvio valmis: 2 havaintoa.');
    expect(quickDoneNotice(null, undefined).text).toBe('Pika-arvio valmis. Ei havaintoja.');
  });

  test('a run that read only a part of the chapter is not told as a plain success in the notice either', () => {
    const partial = quickReport({ outcome: 'partial', found: 2, message: 'Vastaus katkesi kesken.' });
    expect(quickDoneNotice({ found: 2, warning: partial.warning }, 'Öinen juna')).toEqual({
      kind: 'warning', text: 'Pika-arvio jäi kesken: 2 havaintoa luvussa ”Öinen juna”.', detail: 'Osa luvusta jäi tarkistamatta. Havaintoja voi puuttua.'
    });
    // Nothing found in the parts that were read is no claim about the whole chapter
    expect(quickDoneNotice({ found: 0, warning: partial.warning }, 'Öinen juna')).toEqual({
      kind: 'warning', text: 'Pika-arvio jäi kesken luvussa ”Öinen juna”. Ei havaintoja.', detail: 'Osa luvusta jäi tarkistamatta. Havaintoja voi puuttua.'
    });
    expect(quickDoneNotice({ found: 1, warning: partial.warning }, '').text).toBe('Pika-arvio jäi kesken: 1 havainto.');
    // A whole run stays a success, whatever stands in the warning's place
    for (const none of [null, undefined, '', 0]) expect(quickDoneNotice({ found: 2, warning: none }, 'A').kind).toBe('success');
  });
});

describe('Analysoi luku: the set in words', () => {
  const row = (label, outcome, found = 0, message = null) => ({ checkId: label, label, outcome, found, message });
  const set = (outcome, rows, extra = {}) => ({
    label: 'Analysoi luku', chapterId: 'c1', at: '2026-11-28T18:00:00.000Z', outcome, found: rows.reduce((sum, entry) => sum + entry.found, 0), rows, ...extra
  });

  test('a finished set: the total in the title, one line for every check', () => {
    const done = set('ok', [row('Täytesanat', 'ok', 3), row('Kliseet', 'ok', 0), row('Dialogi', 'ok', 1), row('Lukupalaute', 'ok', 4)]);
    expect(describeSet(done)).toEqual({
      kind: 'ok',
      title: 'Analysoi luku: 8 havaintoa.',
      lines: ['Täytesanat: 3 havaintoa', 'Kliseet: ei havaintoja', 'Dialogi: 1 havainto', 'Lukupalaute: 4 havaintoa']
    });
    expect(describeSet(set('ok', [row('Kliseet', 'ok', 0)])).title).toBe('Analysoi luku: ei havaintoja.');
    expect(describeSet(set('ok', [row('Kliseet', 'ok', 1)])).title).toBe('Analysoi luku: 1 havainto.');
  });

  test('a check that failed, was cut short or was not run says so on its own line, with the reason', () => {
    const mixed = set('partial', [
      row('Täytesanat', 'ok', 2),
      row('Kliseet', 'failed', 0, 'Yhdyskäytävä ei vastannut (502).'),
      row('Dialogi', 'partial', 1, 'Vastaus katkesi kesken.'),
      row('Jatkuvuus', 'blocked', 0, 'Ei vertailtavaa: Tarinakansiossa ei ole tähän tekstiin liittyviä kohteita eikä aiemmilla luvuilla ole tiivistelmiä.'),
      row('Lukupalaute', 'skipped')
    ]);
    expect(describeSet(mixed)).toEqual({
      kind: 'warn',
      title: 'Analysoi luku jäi kesken: 3 havaintoa. Havaintoja voi puuttua.',
      lines: [
        'Täytesanat: 2 havaintoa',
        'Kliseet: epäonnistui. Yhdyskäytävä ei vastannut (502).',
        'Dialogi: 1 havainto, osa luvusta jäi tarkistamatta',
        'Jatkuvuus: ei ajettu. Ei vertailtavaa: Tarinakansiossa ei ole tähän tekstiin liittyviä kohteita eikä aiemmilla luvuilla ole tiivistelmiä.',
        'Lukupalaute: ei ajettu'
      ]
    });
  });

  test('a stopped set and a set that got no answer at all', () => {
    const stopped = set('stopped', [row('Täytesanat', 'ok', 2), row('Kliseet', 'stopped'), row('Dialogi', 'skipped'), row('Lukupalaute', 'skipped')]);
    expect(describeSet(stopped)).toEqual({
      kind: 'warn',
      title: 'Analysoi luku pysäytettiin. Havaintoja voi puuttua.',
      lines: ['Täytesanat: 2 havaintoa', 'Kliseet: pysäytettiin', 'Dialogi: ei ajettu', 'Lukupalaute: ei ajettu']
    });
    const failed = set('failed', [row('Täytesanat', 'failed', 0, 'Mallia ei ole valittu.'), row('Kliseet', 'skipped')]);
    expect(describeSet(failed)).toMatchObject({ kind: 'error', title: 'Analysoi luku epäonnistui.' });
    expect(describeSet(failed).lines[0]).toBe('Täytesanat: epäonnistui. Mallia ei ole valittu.');
    // Malformed input never throws
    expect(describeSet(null)).toEqual({ kind: 'ok', title: 'Analysoi luku: ei havaintoja.', lines: [] });
    expect(describeSet({ label: '', outcome: 'ok', found: 'x', rows: [null, 'rivi'] }).lines).toEqual([]);
  });

  test('the notice of a finished set is one line and never a score; with findings it offers the way to them', () => {
    expect(analysisReport(set('ok', [row('Täytesanat', 'ok', 3), row('Lukupalaute', 'ok', 4)]))).toEqual({
      show: 'notice', kind: 'success', text: 'Analyysi valmis: 7 havaintoa.', detail: 'Havainnot ovat tietopaneelin Tarkistus-välilehdellä.', keep: false, open: true
    });
    expect(analysisReport(set('ok', [row('Täytesanat', 'ok', 0)]))).toEqual({
      show: 'notice', kind: 'success', text: 'Analyysi valmis. Ei havaintoja.', detail: undefined, keep: false, open: false
    });
  });

  test('the notice names the chapter the set was run in: it may be read after another chapter was opened', () => {
    expect(analysisReport(set('ok', [row('Täytesanat', 'ok', 1)]), 'Kirjasto').text).toBe('Analyysi valmis: 1 havainto luvussa ”Kirjasto”.');
    expect(analysisReport(set('ok', [row('Täytesanat', 'ok', 0)]), 'Kirjasto').text).toBe('Analyysi valmis luvussa ”Kirjasto”. Ei havaintoja.');
    expect(analysisReport(set('partial', [row('Täytesanat', 'ok', 2), row('Kliseet', 'failed', 0, 'x'), row('Dialogi', 'ok'), row('Lukupalaute', 'ok')]), 'Öinen juna').text)
      .toBe('Analyysi jäi kesken luvussa ”Öinen juna”: 1 tarkistus 4:stä epäonnistui.');
    expect(analysisReport(set('failed', [row('Täytesanat', 'failed', 0, 'Cherry Studioon ei saada yhteyttä.'), row('Kliseet', 'skipped')]), 'Kirjasto'))
      .toEqual({ show: 'notice', kind: 'error', text: 'Luvun ”Kirjasto” analyysi epäonnistui: Cherry Studioon ei saada yhteyttä.', keep: true, open: false });
    // A chapter without a title is not named
    expect(analysisReport(set('ok', [row('Täytesanat', 'ok', 1)]), '  ').text).toBe('Analyysi valmis: 1 havainto.');
    expect(analysisReport(set('failed', [row('Täytesanat', 'failed', 0, 'Syy.')]), undefined).text).toBe('Analyysi epäonnistui: Syy.');
  });

  test('a set cut short says how many checks failed and stays until closed', () => {
    const rows = [row('Täytesanat', 'ok', 2), row('Kliseet', 'failed', 0, 'Yhdyskäytävä ei vastannut (502).'), row('Dialogi', 'ok', 0), row('Lukupalaute', 'failed', 0, 'x')];
    expect(analysisReport(set('partial', rows))).toEqual({
      show: 'notice', kind: 'warning', text: 'Analyysi jäi kesken: 2 tarkistusta 4:stä epäonnistui.', detail: 'Havainnot ovat tietopaneelin Tarkistus-välilehdellä.', keep: true, open: true
    });
    expect(analysisReport(set('partial', rows.slice(0, 3))).text).toBe('Analyysi jäi kesken: 1 tarkistus 3:stä epäonnistui.');
    expect(analysisReport(set('partial', [row('Täytesanat', 'partial', 2, 'Vastaus katkesi kesken.')])).text)
      .toBe('Analyysi jäi kesken: osa luvusta jäi tarkistamatta.');
  });

  test('a set cut short counts the checks that were not run, and speaks of a part of the chapter only when a check read a part', () => {
    // Tekoäly pois was turned on between two checks: the whole chapter was read once, three checks were not run
    const switched = set('partial', [row('Täytesanat', 'ok'), row('Kliseet', 'blocked', 0, 'Tekoäly pois -asetus on päällä.'), row('Dialogi', 'skipped'), row('Lukupalaute', 'skipped')]);
    expect(analysisReport(switched)).toEqual({
      show: 'notice', kind: 'warning', text: 'Analyysi jäi kesken: 3 tarkistusta 4:stä jäi ajamatta.', detail: undefined, keep: true, open: false
    });
    // A failure the other checks would meet too ended the set: one failed, two were never run
    const ended = set('partial', [row('Täytesanat', 'ok', 1), row('Kliseet', 'failed', 0, 'Mallia ei ole valittu.'), row('Dialogi', 'skipped'), row('Lukupalaute', 'skipped')]);
    expect(analysisReport(ended)).toEqual({
      show: 'notice', kind: 'warning', text: 'Analyysi jäi kesken: 1 tarkistus 4:stä epäonnistui ja 2 jäi ajamatta.',
      detail: 'Havainnot ovat tietopaneelin Tarkistus-välilehdellä.', keep: true, open: true
    });
    expect(analysisReport(set('partial', [row('Täytesanat', 'ok'), row('Kliseet', 'ok'), row('Dialogi', 'ok'), row('Lukupalaute', 'blocked', 0, 'x')])).text)
      .toBe('Analyysi jäi kesken: 1 tarkistus 4:stä jäi ajamatta.');
    // Nothing found: the notice does not point to findings that are not there
    for (const cut of [switched, set('partial', [row('Täytesanat', 'partial', 0, 'Vastaus katkesi kesken.')])]) {
      expect(analysisReport(cut).detail).toBeUndefined();
      expect(analysisReport(cut).open).toBe(false);
    }
    // A part of the chapter is spoken of only when no check failed or was left out
    expect(analysisReport(set('partial', [row('Täytesanat', 'partial', 1, 'Vastaus katkesi kesken.'), row('Kliseet', 'failed', 0, 'x'), row('Dialogi', 'ok'), row('Lukupalaute', 'ok')])).text)
      .toBe('Analyysi jäi kesken: 1 tarkistus 4:stä epäonnistui.');
    expect(analysisReport(switched).text).not.toMatch(/osa luvusta/);
  });

  test('a stop, a refusal and a failure of the whole set', () => {
    expect(analysisReport(set('stopped', [row('Täytesanat', 'stopped')]))).toEqual({ show: 'notice', kind: 'info', text: 'Pyyntö pysäytettiin.', keep: false, open: false });
    expect(analysisReport(set('blocked', [row('Täytesanat', 'blocked', 0, 'Tämä luku on merkitty ”Ei tekoälylle”. Mitään ei lähetetä.')])))
      .toEqual({ show: 'notice', kind: 'warning', text: 'Tämä luku on merkitty ”Ei tekoälylle”. Mitään ei lähetetä.', keep: false, open: false });
    expect(analysisReport(set('failed', [row('Täytesanat', 'failed', 0, 'Cherry Studioon ei saada yhteyttä.'), row('Kliseet', 'skipped')])))
      .toEqual({ show: 'notice', kind: 'error', text: 'Analyysi epäonnistui: Cherry Studioon ei saada yhteyttä.', keep: true, open: false });
    // The switch turned during the set is said as it is
    expect(analysisReport(set('failed', [row('Täytesanat', 'failed', 0, 'Tekoäly pois -asetus on päällä.')])))
      .toEqual({ show: 'notice', kind: 'warning', text: 'Tekoäly pois -asetus on päällä.', keep: false, open: false });
    expect(analysisReport({ outcome: 'dropped' })).toEqual({ show: 'none' });
    // Nothing is claimed of a set whose outcome is not known
    expect(analysisReport(null)).toEqual({ show: 'none' });
    expect(analysisReport({ outcome: 'jotain muuta', rows: [] })).toEqual({ show: 'none' });
  });
});

// ---------------------------------------------------------------------------
// The wiring: Jest loads no ES module, so the three components and app.js are read as text
// ---------------------------------------------------------------------------

describe('the wiring of the two analyses (stage P3)', () => {
  const fs = require('fs');
  const path = require('path');
  const read = (file) => fs.readFileSync(path.join(__dirname, '..', '..', file), 'utf8');
  const APP = read('app.js');
  const body = (name) => {
    const from = APP.indexOf(`const ${name} = `);
    expect(from).toBeGreaterThan(-1);
    const next = APP.indexOf('\n  const ', from + 10);
    return APP.slice(from, next === -1 ? undefined : next);
  };
  // Everything that reaches the bundle or the main process
  const sources = () => {
    const files = ['app.js', 'electron.js', 'preload.js'];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(path.join(__dirname, '..', '..', dir), { withFileTypes: true })) {
        const file = `${dir}/${entry.name}`;
        if (entry.isDirectory()) walk(file);
        else if (entry.name.endsWith('.js')) files.push(file);
      }
    };
    ['src', 'utils'].forEach(walk);
    return files;
  };

  test('Pika-arvio runs the check quick on the whole chapter through the review controller', () => {
    const run = body('runQuickCheck');
    expect(run).toContain('const started = reviewRef.current.runCheck(findCheck(QUICK_CHECK_ID), {');
    // A chapter read in parts: the busy notification names the part, the first one too (the plan is ready
    // before runCheck returns, so the text is kept until the notification opens)
    expect(run).toContain('busyText = batches > 1 ? `${REVIEW_TEXT.quickBusy} Osa ${batch}/${batches}.` : REVIEW_TEXT.quickBusy;');
    expect(run).toMatch(/busyShown = true;\s*showBusy\(busyText\);/);
    // The guards a disabled button gives stand here too, for the menu: a command given while another runs says which
    expect(run).toContain("if (!activeChapter || sigilBusy('quick')) return;");
    expect(run).toContain("if (chapterNoAI) { notify('warning', MESSAGES.noAI); return; }");
    expect(run).toContain('if (!chapterHasEnoughText()) return;');
    // A refusal of the controller is told where the command was given
    expect(run).toMatch(/if \(!started\.ok\) \{\s*if \(started\.notice\) notify\('warning', started\.notice\);\s*return;\s*\}/);
    // The result opens under the sigil; anything else is a notice by the module's rule
    expect(run).toContain('const report = quickReport(result, titleOfChapter(chapterId));');
    expect(run).toContain("if (report.show === 'result') showSigilResult({ kind: 'quick', chapterId, found: result.found, warning: report.warning });");
    expect(run).toContain("else showReviewNotice('quick', chapterId, report);");
    expect(run).toContain('if (projectEpochRef.current !== epoch) return;');
    expect(run).toMatch(/finally \{\s*closeBusy\(\);\s*setAnalysisBusy\(null\);\s*\}/);
  });

  test('Analysoi luku opens Tarkistus and runs the set of the project\'s type there', () => {
    const run = body('runAnalyze');
    expect(run).toContain('const started = reviewRef.current.runSet(analysisChecks(projectKind(project)), { label: REVIEW_TEXT.analysisLabel });');
    expect(run).toContain("showInspectorTab('review');");
    // Tarkistus is a docked panel: the command leaves focus mode to show it
    expect(run).toContain('if (focusMode) toggleFocusMode();');
    expect(run).toContain("showReviewNotice('analysis', chapterId, analysisReport(result, titleOfChapter(chapterId)));");
    expect(run).toContain("if (!activeChapter || sigilBusy('analyze')) return;");
    expect(run).toMatch(/finally \{\s*setAnalysisBusy\(null\);\s*\}/);
    // The tab is opened only when the set really started
    expect(run.indexOf('if (!started.ok)')).toBeLessThan(run.indexOf("showInspectorTab('review');"));
  });

  test('neither command calls a model by itself or writes to the project: the controller writes the findings', () => {
    for (const name of ['runQuickCheck', 'runAnalyze']) {
      expect(body(name)).not.toMatch(/callAIWithMode|claudeAPI|aiRequest|getAIClient|setProject\(|setUnsavedChanges/);
    }
  });

  test('the old paths are gone: grep finds no caller, no prompt and no write of the old fields', () => {
    for (const name of ['analyzeChapterContent', 'quickQualityCheck', 'runChapterAnalysis', 'ANALYSIS_DETAIL', 'refusalRef', 'formatScore(']) {
      expect(APP).not.toContain(name);
    }
    expect(APP).not.toContain('Analyysi epäonnistui.');
    expect(APP).not.toContain('Pika-arvio epäonnistui.');
    // No file of the app assigns one of the fields the old analyses wrote; they are read in one place
    for (const file of sources()) {
      const text = read(file);
      // (as an object key: `chapter.aiQuality : null` of a conditional is a read)
      expect([file, text.match(/(?<![.\w])(aiQuality|notesAI|structureHints)\s*:/g)]).toEqual([file, null]);
      expect([file, text.match(/(?<![.\w])pacing\s*:\s*[{a-z]/g)]).toEqual([file, null]);
      if (file !== 'src/services/review/chapterReview.js') expect([file, /\.aiQuality\b|\.pacing\b/.test(text)]).toEqual([file, false]);
    }
    // A new chapter is made without them
    expect(body('createDocument')).not.toMatch(/aiQuality|notesAI|structureHints|pacing/);
  });

  test('the menu items and the sigils keep their names and their Latin lines', () => {
    const menu = read('electron.js');
    expect(menu).toContain("item('Analysoi luku', 'ai-analyze'),");
    expect(menu).toContain("item('Pika-arvio', 'ai-quick-check'),");
    expect(APP).toContain("case 'ai-analyze': runAnalyze(); break;");
    expect(APP).toContain("case 'ai-quick-check': runQuickCheck(); break;");
    expect(APP).toMatch(/sigil: 'mercury',\s*label: 'Analysoi luku',[\s\S]{0,400}latin: 'Scrutinium profundum',\s*onClick: \(\) => runAnalyze\(\)/);
    expect(APP).toMatch(/sigil: 'alembic',\s*label: 'Pika-arvio',[\s\S]{0,400}latin: 'Examen celeriter',/);
    // Their tooltips say what they do now, and a tile that waits says why
    expect(APP).toContain('tooltip: analysisTip(analysisChecks(projectKind(project)).map(check => check.label), held),');
    expect(APP).toContain('tooltip: quickTip(held),');
    expect(APP).toContain('const checkRunning = !analysisBusy && reviewRef.current.isRunning();');
    expect(APP.match(/disabled: toolsOff \|\| checkRunning,/g)).toHaveLength(2);
  });

  test('every tile of the sigil bar that waits says what is running, and so does a command given from the menu', () => {
    // What holds the bar: one of the three commands, Magnum Opus, or a check started in Tarkistus
    expect(APP).toContain('const sigilHeld = () => ({ busy: analysisBusy, generating: isGenerating, checkRunning: reviewRef.current.isRunning() });');
    expect(APP).toContain('const held = { tooShort, ...sigilHeld() };');
    // The two older tiles get their reason by the same rule
    // The P11 follow-up 1: the tooltip's words are summaryTip's (two sentences, menu spec B.8)
    expect(APP).toContain('tooltip: summaryTip(held),');
    // Magnum Opus writes a step of the outline (stage P8): its busy tile says so in the words of chapterReview.js
    expect(APP).toMatch(/tooltip: isGenerating\s*\? sigilTip\('write', MAGNUM_OPUS_TIP, \{ busy: 'write' \}\)\s*: sigilTip\('write', MAGNUM_OPUS_TIP, held\),/);
    expect(sigilTip('write', 'kuvaus', { busy: 'write' })).toBe('Magnum Opus on käynnissä: tekoäly kirjoittaa rungon askelta…');
    // A menu item cannot be disabled: the command answers with the same reason instead of doing nothing
    const busy = body('sigilBusy');
    expect(busy).toContain('if (!isGenerating && !analysisBusy) return false;');
    expect(busy).toContain('const reason = waitNotice(tile, sigilHeld());');
    expect(busy).toContain("if (reason) notify('warning', reason);");
    expect(body('runSummary')).toContain("if (!activeChapter || sigilBusy('summary')) return;");
    // Magnum Opus (stage P8): Kirjoita rungosta and Kirjoita seuraava askel wait by the same rule, and so does Ehdota runko
    expect(body('writeFromOutline')).toContain("if (sigilBusy('write')) return;");
    expect(body('writeNextStep')).toContain("if (!current || aiDisabled || sigilBusy('write')) return;");
    // (with no chapter open Ehdota runko says so first, as Kirjoita rungosta does: stage P8 review, C-14)
    expect(body('runProposeOutline')).toContain("if (sigilBusy('outline')) return;");
    // While a step is written, the other commands say Magnum Opus runs; Ehdota runko holds them and waits for them
    expect(APP).toContain('const isGenerating = outlineRunRef.current.isWriting(suggestionInfo);');
    for (const tile of ['analyze', 'quick', 'summary', 'ledger', 'outline']) {
      expect(waitReason(tile, { generating: true })).toBe('Magnum Opus on vielä käynnissä.');
    }
    for (const tile of ['analyze', 'quick', 'summary', 'write', 'ledger', 'threads']) {
      expect(waitReason(tile, { busy: 'outline' })).toBe('Ehdota runko on vielä käynnissä.');
    }
    expect(sigilTip('outline', 'kuvaus', { busy: 'outline' })).toBe('Ehdota runko on käynnissä: tekoäly lukee luvun tiivistelmää…');
    expect(waitReason('outline', { checkRunning: true })).toBeNull();
  });

  test('the three places that drew the score draw the badge, the findings and the old advice', () => {
    // The card
    expect(APP).toContain('e(ChapterReviewBadge, { chapter, onOpen: openChapterFindings, tempo: false })');
    // Under the chapter's title
    expect(APP).toContain('e(ChapterReviewBadge, { chapter: activeChapter, onOpen: openChapterFindings })');
    // The result popover of the sigil
    expect(APP).toMatch(/e\(QuickCheckResult, \{\s*findings: reviewRef\.current\.listFor\(QUICK_CHECK_ID\),\s*warning: sigilResult\.warning,/);
    expect(APP).toContain("className: sigilResult.kind === 'quick' ? 'faust-popover--result' : undefined,");
    expect(read('styles/faust-components.css')).toMatch(/\.faust-popover--result \{ max-height: min\(560px, var\(--popover-max-h,/);
    // A narrow card gives the third readout a line of its own
    expect(APP).toContain("e('div', { className: 'faust-card__foot', style: { flexWrap: 'wrap', rowGap: 'var(--sp-1)' } },");
    // Tietopaneeli ▸ Luku
    expect(APP).toContain("inspectorTab === 'chapter' && activeChapter && e(OldAdviceSection, { chapter: activeChapter }),");
  });

  test('the count link and Näytä tekstissä open Tarkistus with the chapter\'s open findings', () => {
    const open = body('openChapterFindings');
    expect(open).toContain("showInspectorTab('review');");
    expect(open).toContain('reviewRef.current.showFindings({ checkId: preferredCheckId(chapter), findingId });');
    expect(open).toContain('if (!activeChapter || activeChapter.id !== chapterId) setActiveChapterId(chapterId);');
    expect(open).toContain('if (focusMode) toggleFocusMode();');
    expect(open).toContain('setCorkboardEnabled(false);');
    expect(APP).toContain('onShow: (findingId) => { resultPop.close(); openChapterFindings(sigilResult.chapterId, findingId); },');
    expect(APP).toContain('onOpenReview: () => { resultPop.close(); openChapterFindings(sigilResult.chapterId); }');
  });

  test('a notice that stays is kept by chapter and goes with the chapter\'s next run or another project', () => {
    expect(APP).toContain('if (!reviewNoticesRef.current) reviewNoticesRef.current = createChapterNotices();');
    expect(body('runQuickCheck')).toContain("reviewNotices.close('quick', chapterId);");
    expect(body('runAnalyze')).toContain("reviewNotices.close('analysis', chapterId);");
    expect(body('openProject')).toContain('reviewNotices.closeAll();');
    // A result that cannot open under its sigil is such a notice, with Näytä when there is something to show
    expect(body('showSigilResult')).toMatch(/reviewNotices\.put\('quick', result\.chapterId, notify\(done\.kind, done\.text, \{/);
    expect(body('showSigilResult')).toContain('action: result.found > 0 ? showFindingsAction(result.chapterId) : undefined');
    // The notice of a run that read only a part carries the warning: the whole result goes to quickDoneNotice
    expect(body('showSigilResult')).toContain('const done = quickDoneNotice(result, chapter && chapter.title);');
  });

  test('Näytä of a notice opens the chapter the notice names: it acts on the newest render, not on the one that made the notice', () => {
    // The notice is pressed after the author has opened another chapter or entered focus mode. openChapterFindings
    // reads activeChapter and focusMode of its own render, so the press goes through a ref that every render sets.
    expect(APP).toContain('const openFindingsRef = useRef(null);');
    expect(APP).toContain('const showFindingsAction = (chapterId) => ({ label: REVIEW_TEXT.show, onClick: () => openFindingsRef.current(chapterId) });');
    expect(APP).toMatch(/\n  const openChapterFindings = \(chapterId, findingId\) => \{[\s\S]*?\n  \};\n  openFindingsRef\.current = openChapterFindings;\n/);
    // No notice keeps the function of the render it was made in
    expect(APP).not.toMatch(/onClick: \(\) => openChapterFindings\(/);
    for (const name of ['showSigilResult', 'showReviewNotice']) expect(body(name)).not.toContain('openChapterFindings(');
  });

  test('the notice of Analysoi luku offers Näytä when the set left findings, and stays when another chapter is open by then', () => {
    const show = body('showReviewNotice');
    expect(show).toContain('const stays = report.keep || (!!report.open && liveContentRef.current.chapterId !== chapterId);');
    expect(show).toContain('duration: stays ? 0 : undefined,');
    expect(show).toContain('action: report.open ? showFindingsAction(chapterId) : undefined');
    expect(show).toContain('if (stays) reviewNotices.put(kind, chapterId, notice);');
    // The chapter is named by the title it has when the run ends
    expect(body('titleOfChapter')).toContain('findChapter(projectRef.current.structure, chapterId)');
  });

  test('the badge: old values are plain muted text, the count is a link, and nothing writes to the chapter', () => {
    const badge = read('src/components/ChapterReviewBadge.js');
    expect(badge).toContain("import { chapterBadge, oldReview, REVIEW_TEXT } from '../services/review/chapterReview.js';");
    expect(badge).toContain("const old = e('span', { key: 'old', className: 'faust-stat', 'data-review-badge': 'old', title: badge.title }, badge.text);");
    expect(badge).toMatch(/const link = \(findings\) => e\('button', \{\s*key: 'findings',\s*type: 'button',\s*className: 'faust-link',/);
    // Beside an old score the findings of the checks that have read the chapter since (Analysoi luku)
    expect(badge).toContain('return badge.findings ? e(React.Fragment, null, old, link(badge.findings)) : old;');
    // On a card the press must not open the chapter as the card's own press does
    expect(badge).toContain('ev.stopPropagation();');
    expect(badge).toContain('REVIEW_TEXT.oldAdviceTitle');
    expect(badge).toContain('REVIEW_TEXT.oldAdviceHint');
    expect(badge).not.toMatch(/setProject|updateChapter|onChange|onSave/);
    // No strong number: the hero readout of the score is gone
    expect(badge).not.toContain("e('b'");
  });

  test('the result: a finding with a place gets Näytä tekstissä, one without says so, and none gets a score', () => {
    const result = read('src/components/QuickCheckResult.js');
    expect(result).toMatch(/finding\.located\s*\? e\('button', \{ type: 'button', className: 'faust-link', onMouseDown: keepEditor, onClick: \(\) => onShow\(finding\.id\) \}, REVIEW_TEXT\.showInText\)\s*: e\('span', \{ className: 'faust-chip faust-chip--plain', title: REVIEW_TEXT\.unlocatedTip \}, REVIEW_TEXT\.unlocated\),/);
    // The quote is drawn as a card of Tarkistus draws it: the author's notes and the emphasis markers left out
    expect(result).toContain("import { shownQuote } from './ReviewPanel.js';");
    expect(read('src/components/ReviewPanel.js')).toContain('export function shownQuote(quote, max = QUOTE_MAX) {');
    expect(result).toContain('REVIEW_TEXT.quickNone');
    expect(result).toContain('REVIEW_TEXT.quickNoneHint');
    expect(result).toContain("warning && e(Callout, { role: 'warning' }, warning),");
    expect(result).not.toMatch(/formatScore|\/10|aiQuality/);
    expect(REVIEW_TEXT.showInText).toBe('Näytä tekstissä');
    expect(REVIEW_TEXT.unlocated).toBe('sijaintia ei löytynyt');
  });

  test('the Tarkistus tab shows a set\'s progress and its outcome check by check', () => {
    const panel = read('src/components/ReviewPanel.js');
    expect(panel).toContain("import { describeSet, describeBook, elapsedWords } from '../services/review/chapterReview.js';");
    expect(panel).toContain('const set = describeSet(view.set);');
    expect(panel).toContain('onClick: () => controller.dismissSet()');
    expect(panel).toContain('`${runningSet.label} ${formatCount(runningSet.index)}/${formatCount(runningSet.total)}: ${running.checkLabel}…`');
    // A check that always reads the whole chapter says so in its own name
    expect(panel).toContain('const scopeLockedText = check.feedback ? TEXT.scopeLocked : TEXT.scopeWhole(check.label);');
  });

  test('the new files use the one request layer only: no caller of the old request functions', () => {
    for (const file of ['src/services/review/chapterReview.js', 'src/components/QuickCheckResult.js', 'src/components/ChapterReviewBadge.js',
      'src/services/review/reviewController.js', 'src/services/review/reviewChecks.js', 'src/services/ai/reviewPass.js']) {
      expect(read(file)).not.toMatch(/callAIWithMode|claudeAPI|claudeAPIStream|JSON\.parse/);
      expect(read(file)).not.toMatch(/require\(['"]@codemirror/);
    }
  });
});

// Long-manuscript stage P5: the three commands that joined the waiting rule, and what the two slower forms
// of the Jatkuvuus check tell when their runs end
describe('Tarkista koko kirja, Tarkista perusteellisesti and Tunnista juonilangat join the waiting rule (stage P5)', () => {
  test('each holds the tiles and the other commands while it runs, by its own name', () => {
    for (const [busy, name] of [['book', 'Tarkista koko kirja'], ['thorough', 'Tarkista perusteellisesti'], ['threads', 'Tunnista juonilangat']]) {
      for (const tile of ['analyze', 'quick', 'summary', 'write', 'ledger', 'book', 'thorough', 'threads'].filter(other => other !== busy)) {
        expect(waitReason(tile, { busy })).toBe(`${name} on vielä käynnissä.`);
      }
      expect(waitNotice('quick', { busy })).toBe(`${name} on vielä käynnissä.`);
      expect(sigilTip('summary', 'kuvaus', { busy })).toBe(`Tee tiivistelmä: ${name} on vielä käynnissä.`);
    }
  });

  test('each waits for whatever else runs; a check started in Tarkistus holds the two that are checks themselves', () => {
    for (const tile of ['book', 'thorough', 'threads']) {
      expect(waitReason(tile, { busy: 'ledger' })).toBe('Poimi kirjaukset on vielä käynnissä.');
      expect(waitReason(tile, { busy: 'summary' })).toBe('Tee tiivistelmä on vielä käynnissä.');
      expect(waitReason(tile, { generating: true })).toBe('Magnum Opus on vielä käynnissä.');
      expect(waitReason(tile, {})).toBeNull();
    }
    expect(waitReason('book', { checkRunning: true })).toBe('edellinen tarkistus on vielä käynnissä.');
    expect(waitReason('thorough', { checkRunning: true })).toBe('edellinen tarkistus on vielä käynnissä.');
    expect(waitNotice('book', { checkRunning: true })).toBe('Edellinen tarkistus on vielä käynnissä.');
    // Tunnista juonilangat is no check: like Tee tiivistelmä and Poimi kirjaukset it does not wait for one
    expect(waitReason('threads', { checkRunning: true })).toBeNull();
  });

  test('a running command says what it is doing in its own tooltip', () => {
    expect(sigilTip('book', 'kuvaus', { busy: 'book' })).toBe('Tarkista koko kirja on käynnissä: tekoäly lukee kirjaa luku kerrallaan…');
    expect(sigilTip('threads', 'kuvaus', { busy: 'threads' })).toBe('Tunnista juonilangat on käynnissä: tekoäly lukee lukujen tiivistelmiä…');
    expect(sigilTip('thorough', 'kuvaus', { busy: 'thorough' })).toBe('Tarkista perusteellisesti on käynnissä: tekoäly lukee lukua…');
    expect(sigilTip('threads', 'kuvaus', { busy: 'quick' })).toBe('Tunnista juonilangat: Pika-arvio on vielä käynnissä.');
    expect(sigilTip('threads', 'kuvaus', {})).toBe('kuvaus');
  });
});

describe('thoroughReport: what Tarkista perusteellisesti tells when its run ends (stage P5)', () => {
  test('a finished run names its chapter and the number of findings, and offers the way to them', () => {
    expect(thoroughReport({ outcome: 'ok', found: 3 }, 'Paluu')).toEqual({
      show: 'notice', kind: 'success', text: 'Perusteellinen tarkistus valmis: 3 havaintoa luvussa ”Paluu”.',
      detail: 'Havainnot ovat tietopaneelin Tarkistus-välilehdellä.', keep: true, open: true
    });
    expect(thoroughReport({ outcome: 'ok', found: 1 }, '')).toMatchObject({ text: 'Perusteellinen tarkistus valmis: 1 havainto.' });
    // Review of stage P5, A-06: the run takes minutes, so its end stays on screen until closed, also without findings
    expect(thoroughReport({ outcome: 'ok', found: 0 }, 'Paluu')).toEqual({
      show: 'notice', kind: 'success', text: 'Perusteellinen tarkistus valmis luvussa ”Paluu”. Ei havaintoja.', detail: undefined, keep: true, open: false
    });
  });

  // Review of stage P5, A-03: nothing on the progress line said how long the run had gone on
  test('elapsedWords: the running time of a slow run in seconds and minutes', () => {
    const start = Date.parse('2026-11-29T01:20:00.000Z');
    const at = (seconds) => elapsedWords('2026-11-29T01:20:00.000Z', start + seconds * 1000);
    expect([at(0), at(45), at(60), at(125), at(599), at(600), at(881)]).toEqual(['0 s', '45 s', '1 min 0 s', '2 min 5 s', '9 min 59 s', '10 min', '14 min']);
    // A clock that went backwards, a start as a number or a date; no start, no words
    expect(at(-5)).toBe('0 s');
    expect(elapsedWords(start, start + 3000)).toBe('3 s');
    expect(elapsedWords(new Date(start), start + 61000)).toBe('1 min 1 s');
    expect(elapsedWords(undefined, start)).toBe('');
    expect(elapsedWords('ei aika', start)).toBe('');
  });

  test('a run cut short, stopped, refused or failed says which; a failure stays until closed', () => {
    expect(thoroughReport({ outcome: 'partial', found: 2 }, 'Paluu')).toMatchObject({
      kind: 'warning', text: 'Perusteellinen tarkistus jäi kesken luvussa ”Paluu”: osa luvusta jäi tarkistamatta.', keep: true, open: true
    });
    expect(thoroughReport({ outcome: 'stopped' }, 'Paluu')).toMatchObject({ kind: 'info', text: 'Pyyntö pysäytettiin.', keep: false });
    expect(thoroughReport({ outcome: 'blocked', message: 'Ei vertailtavaa: x.' }, 'Paluu')).toMatchObject({ kind: 'warning', text: 'Ei vertailtavaa: x.' });
    // With reasoning on, a chapter without contradictions can end without an answer (model trial P0): said as it is
    expect(thoroughReport({ outcome: 'failed', message: 'Mallin päättely käytti koko vastausrajan. Suurenna mallin päättelyvaraa tietopaneelin Tekoäly-välilehdellä.' }, 'Paluu')).toEqual({
      show: 'notice', kind: 'error', keep: true, open: false,
      text: 'Luvun ”Paluu” perusteellinen tarkistus epäonnistui: Mallin päättely käytti koko vastausrajan. Suurenna mallin päättelyvaraa tietopaneelin Tekoäly-välilehdellä.'
    });
    expect(thoroughReport({ outcome: 'failed', message: 'Yhdyskäytävä ei vastannut (502).' }, '')).toMatchObject({ text: 'Perusteellinen tarkistus epäonnistui: Yhdyskäytävä ei vastannut (502).' });
    expect(thoroughReport({ outcome: 'dropped' }, 'Paluu')).toEqual({ show: 'none' });
  });
});

describe('describeBook and bookReport: a run over the whole book in words (stage P5)', () => {
  const row = (chapterId, number, title, outcome, found = 0, message = null) => ({ chapterId, number, title, outcome, found, message });
  const NOTHING = 'Ei vertailtavaa: Tarinakansiossa ei ole tähän tekstiin liittyviä kohteita, eikä aiemmilla luvuilla ole tiivistelmiä tai vahvistettuja kirjauksia.';
  const done = (extra = {}) => ({
    label: 'Tarkista koko kirja', checkId: 'continuity', outcome: 'ok', found: 8, total: 4, leftOut: 2,
    rows: [row('c1', 1, 'Avain', 'blocked', 0, NOTHING), row('c2', 2, 'Kirjasto', 'ok', 0), row('c4', 4, 'Paluu', 'ok', 7), row('c5', 5, '', 'ok', 1)],
    ...extra
  });

  test('one line for the whole, one for every chapter, and how many chapters were left out as Ei tekoälylle', () => {
    expect(describeBook(done())).toEqual({
      kind: 'ok',
      title: 'Koko kirjan tarkistus valmis: 3 lukua, 8 havaintoa.',
      lines: [
        'Luku 1: Avain – ei vertailtavaa',
        'Luku 2: Kirjasto – ei havaintoja',
        'Luku 4: Paluu – 7 havaintoa',
        'Luku 5 – 1 havainto',
        '2 lukua on merkitty ”Ei tekoälylle”, joten niitä ei tarkistettu.'
      ]
    });
    expect(describeBook(done({ leftOut: 0 })).lines).toHaveLength(4);
    expect(leftOutSentence(1)).toBe('1 luku on merkitty ”Ei tekoälylle”, joten sitä ei tarkistettu.');
    expect(leftOutSentence(0)).toBe('');
    expect(leftOutSentence(undefined)).toBe('');
  });

  // Fix round 1 of stage P5, A-04: a book whose ledger is empty read as a clean book
  test('the chapters that were read without any entry of Jatkuvuuskirja are counted, in the tab and in the notice', () => {
    const bare = done({
      found: 0, leftOut: 1,
      rows: [row('c1', 1, 'Avain', 'ok', 0), { ...row('c2', 2, 'Kirjasto', 'ok', 0), basis: 'no-entries' }, { ...row('c4', 4, 'Paluu', 'partial', 0), basis: 'no-lines' },
        { ...row('c5', 5, 'Loppu', 'failed', 0, 'Virhe.'), basis: 'no-entries' }]
    });
    expect(describeBook(bare).lines).toEqual([
      'Luku 1: Avain – ei havaintoja',
      'Luku 2: Kirjasto – ei havaintoja',
      'Luku 4: Paluu – ei havaintoja, osa luvusta jäi tarkistamatta',
      'Luku 5: Loppu – epäonnistui. Virhe.',
      // Only the chapters that were read count; the line stands after the chapters, so each chapter's line keeps its row
      '2 lukua verrattiin vain kansioon ja tiivistelmiin, koska niille ei ollut Jatkuvuuskirjan kirjauksia.',
      '1 luku on merkitty ”Ei tekoälylle”, joten sitä ei tarkistettu.'
    ]);
    expect(bookReport({ ...bare, outcome: 'ok', rows: bare.rows.slice(0, 2) }).detail)
      .toBe('1 lukua verrattiin vain kansioon ja tiivistelmiin, koska sille ei ollut Jatkuvuuskirjan kirjauksia. 1 luku on merkitty ”Ei tekoälylle”, joten sitä ei tarkistettu.');
    // A book whose chapters all had entries says nothing of it
    expect(describeBook(done()).lines.join(' ')).not.toContain('Jatkuvuuskirjan kirjauksia');
  });

  // Review of stage P6–P7, A-08: only the chapter's own tab said that its rows were not asked again
  test('a chapter whose listed rows could not be asked of the model again says so on its line, and the notice names it', () => {
    const run = done({
      found: 8, leftOut: 0,
      rows: [row('c2', 2, 'Kirjasto', 'ok', 0), { ...row('c4', 4, 'Paluu', 'ok', 7), unasked: 7 }, { ...row('c5', 5, '', 'partial', 1), unasked: 1 },
        // A chapter that was not read has no rows to speak of, whatever its record says
        { ...row('c6', 6, 'Loppu', 'failed', 0, 'Virhe.'), unasked: 2 }, { ...row('c7', 7, 'Jälki', 'ok', 0), unasked: 0 }]
    });
    expect(describeBook(run).lines).toEqual([
      'Luku 2: Kirjasto – ei havaintoja',
      'Luku 4: Paluu – 7 havaintoa, listattuja kohtia ei voitu kysyä mallilta uudelleen',
      'Luku 5 – 1 havainto, osa luvusta jäi tarkistamatta, listattuja kohtia ei voitu kysyä mallilta uudelleen',
      'Luku 6: Loppu – epäonnistui. Virhe.',
      'Luku 7: Jälki – ei havaintoja'
    ]);
    expect(bookReport({ ...run, outcome: 'ok' }).detail)
      .toBe('Havaintoja: Luku 4: Paluu (7), Luku 5 (1). Listattuja kohtia ei voitu kysyä mallilta uudelleen: Luku 4: Paluu, Luku 5.');
    // More than five such chapters: five by name and the count of the rest
    const many = done({ found: 7, leftOut: 0, rows: Array.from({ length: 7 }, (_unused, i) => ({ ...row(`c${i + 1}`, i + 1, '', 'ok', 1), unasked: 1 })) });
    expect(bookReport(many).detail).toBe('Havaintoja: Luku 1 (1), Luku 2 (1), Luku 3 (1), Luku 4 (1), Luku 5 (1), ja 2 lukua lisää. '
      + 'Listattuja kohtia ei voitu kysyä mallilta uudelleen: Luku 1, Luku 2, Luku 3, Luku 4, Luku 5, ja 2 lukua lisää.');
    // A run whose every second question was answered says nothing of it
    expect(describeBook(done()).lines.join(' ')).not.toContain('uudelleen');
    expect(bookReport(done()).detail).not.toContain('uudelleen');
  });

  test('a run that was stopped or cut short says how far it came', () => {
    const stopped = done({ outcome: 'stopped', found: 0, rows: [row('c1', 1, 'Avain', 'ok', 0), row('c2', 2, 'Kirjasto', 'stopped')] });
    expect(describeBook(stopped)).toMatchObject({ kind: 'warn', title: 'Koko kirjan tarkistus pysäytettiin: tarkistettu 1 luku 4:sta, ei havaintoja.' });
    expect(describeBook(stopped).lines.slice(0, 2)).toEqual(['Luku 1: Avain – ei havaintoja', 'Luku 2: Kirjasto – pysäytettiin']);

    const partial = done({ outcome: 'partial', found: 7, rows: [row('c1', 1, 'Avain', 'failed', 0, 'Yhdyskäytävä ei vastannut (502).'), row('c4', 4, 'Paluu', 'partial', 7), row('c5', 5, 'Loppu', 'blocked', 0, 'Tämä luku on merkitty ”Ei tekoälylle”. Mitään ei lähetetä.')] });
    expect(describeBook(partial)).toEqual({
      kind: 'warn',
      title: 'Koko kirjan tarkistus jäi kesken: tarkistettu 1 luku 4:sta, 7 havaintoa.',
      lines: [
        'Luku 1: Avain – epäonnistui. Yhdyskäytävä ei vastannut (502).',
        'Luku 4: Paluu – 7 havaintoa, osa luvusta jäi tarkistamatta',
        'Luku 5: Loppu – ei tarkistettu. Tämä luku on merkitty ”Ei tekoälylle”. Mitään ei lähetetä.',
        '2 lukua on merkitty ”Ei tekoälylle”, joten niitä ei tarkistettu.'
      ]
    });
    expect(describeBook(done({ outcome: 'failed', found: 0, rows: [row('c1', 1, 'Avain', 'failed', 0, 'x')] }))).toMatchObject({ kind: 'error', title: 'Koko kirjan tarkistus epäonnistui.' });
    expect(describeBook(done({ outcome: 'blocked', found: 0, rows: [row('c1', 1, 'Avain', 'blocked', 0, NOTHING)] })).title).toBe('Koko kirjan tarkistus: vertailtavaa ei ollut yhdessäkään luvussa.');
    expect(describeBook(null)).toMatchObject({ kind: 'ok', lines: [] });
  });

  test('the notice names the chapters that got findings, says what was left out and leads to the first of them', () => {
    expect(bookReport(done())).toEqual({
      show: 'notice', kind: 'success', text: 'Koko kirjan tarkistus valmis: 3 lukua, 8 havaintoa.',
      detail: 'Havaintoja: Luku 4: Paluu (7), Luku 5 (1). 2 lukua on merkitty ”Ei tekoälylle”, joten niitä ei tarkistettu.',
      keep: false, open: true, chapterId: 'c4'
    });
    // Nothing found: nothing to open, and the left-out chapters are still said
    expect(bookReport(done({ found: 0, rows: [row('c2', 2, 'Kirjasto', 'ok', 0)] }))).toMatchObject({
      kind: 'success', open: false, chapterId: null, detail: '2 lukua on merkitty ”Ei tekoälylle”, joten niitä ei tarkistettu.'
    });
    expect(bookReport(done({ found: 0, leftOut: 0, rows: [row('c2', 2, 'Kirjasto', 'ok', 0)] })).detail).toBeUndefined();
    // More than five chapters with findings: five by name and the count of the rest
    const many = done({ found: 7, rows: Array.from({ length: 7 }, (_unused, i) => row(`c${i + 1}`, i + 1, '', 'ok', 1)), leftOut: 0 });
    expect(bookReport(many).detail).toBe('Havaintoja: Luku 1 (1), Luku 2 (1), Luku 3 (1), Luku 4 (1), Luku 5 (1), ja 2 lukua lisää.');
  });

  test('a stop, a run cut short, nothing to compare with and a failure, each in its own words', () => {
    expect(bookReport(done({ outcome: 'stopped', found: 0, rows: [row('c1', 1, 'Avain', 'stopped')] }))).toMatchObject({ kind: 'info', keep: false, open: false });
    expect(bookReport(done({ outcome: 'stopped', found: 2, rows: [row('c1', 1, 'Avain', 'ok', 2), row('c2', 2, 'B', 'stopped')] }))).toMatchObject({ kind: 'info', keep: true, open: true, chapterId: 'c1' });
    expect(bookReport(done({ outcome: 'partial' }))).toMatchObject({ kind: 'warning', keep: true, open: true });
    expect(bookReport(done({ outcome: 'blocked', found: 0, rows: [row('c1', 1, 'Avain', 'blocked', 0, NOTHING)] }))).toMatchObject({ kind: 'warning', text: NOTHING, open: false });
    expect(bookReport(done({ outcome: 'failed', found: 0, rows: [row('c1', 1, 'Avain', 'failed', 0, 'Yhdyskäytävä ei vastannut (502).')] }))).toMatchObject({
      kind: 'error', text: 'Koko kirjan tarkistus epäonnistui: Yhdyskäytävä ei vastannut (502).', keep: true, open: false, chapterId: null
    });
    // The switch and a stop are shown as they are
    expect(bookReport(done({ outcome: 'failed', found: 0, rows: [row('c1', 1, 'Avain', 'failed', 0, 'Tekoäly pois -asetus on päällä.')] })).text).toBe('Tekoäly pois -asetus on päällä.');
    expect(bookReport({ outcome: 'dropped' })).toEqual({ show: 'none' });
    expect(bookReport(null)).toEqual({ show: 'none' });
  });
});

// The P11 follow-up 1 (backlog of A3 in the contract)
describe('the P11 follow-up 1', () => {
  const { summaryTip, openFindingCount, chapterBadge: badgeOf, describeSet: setLines } = require('../../src/services/review/chapterReview');
  test('Tee tiivistelmä\'s tooltip is two sentences, tekoäly the subject, and says why the tile waits like the others', () => {
    const tip = summaryTip({});
    expect(tip).toBe('Tee tiivistelmä: tekoäly lukee koko luvun ja ehdottaa sille tiivistelmää. Ehdotus tulee luvun tiivistelmäksi vasta, kun otat sen käyttöön, eikä luvun teksti muutu.');
    expect(tip.split(/(?<=\.)\s+/)).toHaveLength(2);
    expect(summaryTip({ busy: 'analyze' })).toBe('Tee tiivistelmä: Analysoi luku on vielä käynnissä.');
    expect(summaryTip({ tooShort: true })).toBe('Tee tiivistelmä: kirjoita ensin vähintään 50 merkkiä tekstiä.');
  });

  test('the count under the title and on the card leaves out Lukupalaute\'s Toimii (the lead\'s ruling on A-08 of P3)', () => {
    const finding = (id, extra = {}) => ({ id, checkId: 'reading-feedback', kind: 'model', status: 'open', ...extra });
    const chapter = {
      reviewRead: { 'reading-feedback': '2026-11-30T10:00:00.000Z' },
      findings: [
        finding('a', { data: { severity: 'works' } }), finding('b', { data: { severity: 'works' } }),
        finding('c', { data: { severity: 'medium' } }), finding('d', { data: { severity: 'low' } }),
        finding('e', { checkId: 'quick', data: {} }), finding('f', { data: { severity: 'high' }, status: 'done' })
      ]
    };
    expect(openFindingCount(chapter)).toBe(3);
    expect(badgeOf(chapter)).toMatchObject({ kind: 'findings', count: 3, text: '3 havaintoa' });
    // Only praise: read, nothing to change
    expect(badgeOf({ ...chapter, findings: chapter.findings.slice(0, 2) })).toMatchObject({ count: 0, text: 'Ei havaintoja' });
  });

  test('a set row cut by Tekoäly pois reads cut, a stop by the author reads pysäytettiin', () => {
    const rows = [{ label: 'Täytesanat', outcome: 'stopped', found: 0, cutBy: 'ai_off' }, { label: 'Kliseet', outcome: 'skipped', found: 0 }];
    expect(setLines({ label: 'Analysoi luku', outcome: 'stopped', found: 0, rows })).toEqual({
      kind: 'warn', title: 'Analysoi luku keskeytyi. Havaintoja voi puuttua.',
      lines: ['Täytesanat: keskeytyi. Tekoäly pois -asetus on päällä.', 'Kliseet: ei ajettu']
    });
    expect(setLines({ label: 'Analysoi luku', outcome: 'stopped', found: 0, rows: [{ label: 'Täytesanat', outcome: 'stopped', found: 0 }] }))
      .toMatchObject({ title: 'Analysoi luku pysäytettiin. Havaintoja voi puuttua.', lines: ['Täytesanat: pysäytettiin'] });
  });
});
