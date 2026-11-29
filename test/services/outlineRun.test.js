/**
 * @jest-environment node
 */
// The run of Kirjoita rungosta (long-manuscript stage P8): the bar of the open chapter, a step written as one pending
// draft, Hyväksy marking the step written, Hylkää leaving it, Yritä uudelleen writing the same step, Kumoa taking the
// mark back. Nothing here writes a chapter's text: only the outline changes.
const { createOutlineRun, outlineCommandState, startAction, OUTLINE_RUN_TEXT, PLACES } = require('../../src/services/story/outlineRun');
const { findChapter, updateChapter } = require('../../src/services/project/chapterTimes');
const { addBeat, removeBeat } = require('../../src/services/story/beats');

const T1 = '2026-11-29T10:00:00.000Z';
const T2 = '2026-11-29T10:05:00.000Z';
const steps = () => [
  { id: 'b1', text: 'Åke saapuu mökille yöjunalla.', done: false, draftedAt: null },
  { id: 'b2', text: 'Hän löytää äidin kirjeen keittiön pöydältä.', done: false, draftedAt: null },
  { id: 'b3', text: 'Pekka soittaa ja kertoo jäästä.', done: false, draftedAt: null }
];
const TEXT = 'Juna pysähtyi Kemijärven asemalle.';

function harness(overrides = {}) {
  let project = {
    structure: [
      { id: 'c1', title: 'Paluu', content: TEXT, beats: steps() },
      { id: 'c2', title: 'Talvi', content: 'Toinen.', beats: [], children: [{ id: 'c3', title: 'Alaluku', content: 'Sisällä.', beats: steps() }] },
      { id: 'c4', title: 'Suojattu', content: 'Oma.', noAI: true, beats: steps() },
      { id: 'c5', title: 'Valmis', content: 'Kaikki.', beats: [{ id: 'b1', text: 'Tehty.', done: true, draftedAt: null }] }
    ],
    ...overrides.project
  };
  const clock = [T1, T2, '2026-11-29T10:10:00.000Z'];
  let blocks = 0;
  const writeStep = jest.fn(async (options) => (overrides.writeStep ? overrides.writeStep(options) : { ok: true, blockId: `b-${++blocks}` }));
  const changes = jest.fn();
  const run = createOutlineRun({
    findChapter: (id) => findChapter(project.structure, id),
    setChapter: (id, fn) => { project = { ...project, structure: updateChapter(project.structure, id, fn) }; },
    writeStep,
    now: () => clock.shift(),
    onChange: changes
  });
  return {
    run,
    writeStep,
    changes,
    chapter: (id) => findChapter(project.structure, id),
    project: () => project,
    // The suggestion bar's info of the open chapter, as the controller publishes it
    info: (chapterId, blockId, blockStatus) => ({ chapterId, blockId: blockId || null, blockStatus: blockStatus || null })
  };
}

describe('opening the run', () => {
  test('a chapter with steps opens the bar; the first place is the chapter\'s end', () => {
    const h = harness();
    expect(h.run.open('c1')).toEqual({ ok: true });
    expect(h.run.current()).toEqual({ chapterId: 'c1', place: 'end', status: 'idle' });
    const view = h.run.view({ chapterId: 'c1', info: h.info('c1') });
    expect(view).toMatchObject({
      phase: 'idle', place: 'end', showPlace: true, title: 'Magnum Opus · askel 1/3', note: null,
      step: { number: 1, total: 3, text: 'Åke saapuu mökille yöjunalla.' },
      primary: { label: 'Kirjoita seuraava askel', disabled: false }
    });
    expect(h.changes).toHaveBeenCalled();
    // Another chapter shows no bar
    expect(h.run.view({ chapterId: 'c2', info: h.info('c2') })).toBeNull();
  });

  test('no chapter, a protected chapter, no outline and an outline written whole are refused with their codes', () => {
    const h = harness();
    expect(h.run.open('ei-ole')).toEqual({ ok: false, code: 'no-chapter' });
    expect(h.run.open(null)).toEqual({ ok: false, code: 'no-chapter' });
    expect(h.run.open('c4')).toEqual({ ok: false, code: 'noAI' });
    expect(h.run.open('c2')).toEqual({ ok: false, code: 'no-beats' });
    expect(h.run.open('c5')).toEqual({ ok: false, code: 'all-done' });
    expect(h.run.current()).toBeNull();
    // A chapter under another chapter is found
    expect(h.run.open('c3')).toEqual({ ok: true });
  });

  test('the place is chosen in the bar and kept for the next run of the session', () => {
    const h = harness();
    h.run.open('c1');
    h.run.setPlace('cursor');
    h.run.setPlace('jonnekin');
    expect(h.run.view({ chapterId: 'c1' }).place).toBe('cursor');
    h.run.close();
    expect(h.run.current()).toBeNull();
    h.run.open('c3');
    expect(h.run.current().place).toBe('cursor');
    expect(PLACES).toEqual(['end', 'cursor']);
  });
});

describe('writing a step', () => {
  test('Kirjoita seuraava askel sends the first step not written, with the place and the step\'s words', async () => {
    const h = harness();
    h.run.open('c1');
    h.run.setPlace('cursor');
    const pending = h.run.writeNext();
    // While the draft is being started the bar says so and the other commands wait
    expect(h.run.view({ chapterId: 'c1' }).phase).toBe('starting');
    expect(h.run.isWriting(null)).toBe(true);
    await expect(pending).resolves.toEqual({ ok: true, blockId: 'b-1' });
    expect(h.writeStep).toHaveBeenCalledWith({ chapterId: 'c1', place: 'cursor', beatId: 'b1', direction: 'Åke saapuu mökille yöjunalla.' });
    expect(h.run.stepOfBlock('b-1')).toEqual({ chapterId: 'c1', beatId: 'b1' });
    // The text of the chapter is not touched; the step is not written before Hyväksy
    expect(h.chapter('c1').content).toBe(TEXT);
    expect(h.chapter('c1').beats[0].done).toBe(false);
  });

  test('the bar follows its draft: writing while it streams, pending when it waits for the author', async () => {
    const h = harness();
    h.run.open('c1');
    await h.run.writeNext();
    const streaming = h.info('c1', 'b-1', 'streaming');
    expect(h.run.isWriting(streaming)).toBe(true);
    expect(h.run.view({ chapterId: 'c1', info: streaming })).toMatchObject({ phase: 'writing', note: OUTLINE_RUN_TEXT.writing, primary: null, showPlace: false, step: { number: 1 } });
    const done = h.info('c1', 'b-1', 'done');
    expect(h.run.isWriting(done)).toBe(false);
    expect(h.run.view({ chapterId: 'c1', info: done })).toMatchObject({ phase: 'pending', note: OUTLINE_RUN_TEXT.pending, primary: null });
    // Another chapter's info or a draft that is not the step's says nothing of the run's writing
    expect(h.run.isWriting(h.info('c2', 'b-1', 'streaming'))).toBe(false);
    expect(h.run.isWriting(h.info('c1', 'muu', 'streaming'))).toBe(false);
  });

  test('a refused step leaves the step not written and the bar waiting; the reason comes back to the caller', async () => {
    const h = harness({ writeStep: () => ({ ok: false, code: 'conflict', message: 'Kohdassa on jo käsittelemätön ehdotus. Käsittele se ensin.' }) });
    h.run.open('c1');
    await expect(h.run.writeNext()).resolves.toMatchObject({ ok: false, code: 'conflict' });
    expect(h.run.view({ chapterId: 'c1' })).toMatchObject({ phase: 'idle', step: { number: 1 } });
    expect(h.chapter('c1').beats[0].done).toBe(false);
    // A writer that throws is a failure too
    const broken = harness({ writeStep: () => { throw new Error('rikki'); } });
    broken.run.open('c1');
    await expect(broken.run.writeNext()).resolves.toMatchObject({ ok: false, code: 'error', message: 'rikki' });
  });

  test('a second press while a step starts sends nothing; no run, a step marked meanwhile or a chapter protected meanwhile neither', async () => {
    const h = harness();
    expect(await h.run.writeNext()).toEqual({ ok: false, code: 'no-run' });
    h.run.open('c1');
    const first = h.run.writeNext();
    expect(await h.run.writeNext()).toEqual({ ok: false, code: 'busy' });
    await first;
    expect(h.writeStep).toHaveBeenCalledTimes(1);

    const late = harness();
    late.run.open('c1');
    late.project().structure[0].noAI = true;
    expect(await late.run.writeNext()).toEqual({ ok: false, code: 'noAI' });
    expect(late.writeStep).not.toHaveBeenCalled();
  });

  test('a draft another tool left in the chapter holds the next step, and the bar says why', () => {
    const h = harness();
    h.run.open('c1');
    const view = h.run.view({ chapterId: 'c1', info: h.info('c1', 'pikamuokkaus-1', 'done') });
    expect(view).toMatchObject({ phase: 'other-draft', note: OUTLINE_RUN_TEXT.otherDraft, primary: { disabled: true, title: OUTLINE_RUN_TEXT.otherDraft } });
  });

  test('the bar\'s command says why it waits: Tekoäly pois, a protected chapter, another AI command running', () => {
    const h = harness();
    h.run.open('c1');
    expect(h.run.view({ chapterId: 'c1', aiOff: true, aiOffMessage: 'Tekoäly pois -asetus on päällä.' }).primary)
      .toEqual({ label: 'Kirjoita seuraava askel', disabled: true, title: 'Tekoäly pois -asetus on päällä.' });
    expect(h.run.view({ chapterId: 'c1', held: 'Pika-arvio on vielä käynnissä.' }).primary)
      .toMatchObject({ disabled: true, title: 'Pika-arvio on vielä käynnissä.' });
    h.project().structure[0].noAI = true;
    expect(h.run.view({ chapterId: 'c1', noAIMessage: 'Tämä luku on merkitty ”Ei tekoälylle”. Mitään ei lähetetä.' }).primary.title)
      .toBe('Tämä luku on merkitty ”Ei tekoälylle”. Mitään ei lähetetä.');
  });
});

describe('the author decides the draft', () => {
  test('Hyväksy marks the step written with the time; the bar offers the next step', async () => {
    const h = harness();
    h.run.open('c1');
    await h.run.writeNext();
    expect(h.run.onBlockDecision({ decision: 'accepted', blockId: 'b-1', chapterId: 'c1' })).toBe(true);
    expect(h.chapter('c1').beats[0]).toEqual({ id: 'b1', text: 'Åke saapuu mökille yöjunalla.', done: true, draftedAt: T1 });
    expect(h.chapter('c1').beats.slice(1).every(beat => !beat.done)).toBe(true);
    expect(h.run.view({ chapterId: 'c1', info: h.info('c1') })).toMatchObject({
      phase: 'idle', note: 'Askel 1 on nyt luvussa.', step: { number: 2 }, title: 'Magnum Opus · askel 2/3',
      primary: { label: 'Kirjoita seuraava askel', disabled: false }
    });
    // The text of the chapter is not this module's to write: the accept itself put the draft in
    expect(h.chapter('c1').content).toBe(TEXT);
    await h.run.writeNext();
    expect(h.writeStep).toHaveBeenLastCalledWith(expect.objectContaining({ beatId: 'b2', direction: 'Hän löytää äidin kirjeen keittiön pöydältä.' }));
  });

  test('Hylkää leaves the step not written; the bar offers Yritä uudelleen, which writes the same step', async () => {
    const h = harness();
    h.run.open('c1');
    await h.run.writeNext();
    h.run.onBlockDecision({ decision: 'rejected', blockId: 'b-1', chapterId: 'c1' });
    expect(h.chapter('c1').beats[0].done).toBe(false);
    expect(h.run.view({ chapterId: 'c1', info: h.info('c1') })).toMatchObject({
      phase: 'idle', note: OUTLINE_RUN_TEXT.rejected, step: { number: 1 }, primary: { label: 'Yritä uudelleen' }
    });
    await h.run.writeNext();
    expect(h.writeStep).toHaveBeenLastCalledWith(expect.objectContaining({ beatId: 'b1' }));
    // The new draft is the step's too, and the note of the rejection is no longer the news
    expect(h.run.stepOfBlock('b-2')).toEqual({ chapterId: 'c1', beatId: 'b1' });
    expect(h.run.view({ chapterId: 'c1', info: h.info('c1') }).primary.label).toBe('Kirjoita seuraava askel');
  });

  test('Kumoa of the accept takes the mark back; Tee uudelleen marks it again; a mark made by hand since stays', async () => {
    const h = harness();
    h.run.open('c1');
    await h.run.writeNext();
    h.run.onBlockDecision({ decision: 'accepted', blockId: 'b-1', chapterId: 'c1' });
    h.run.onBlockDecision({ decision: 'accept_undone', blockId: 'b-1', chapterId: 'c1' });
    expect(h.chapter('c1').beats[0]).toMatchObject({ done: false, draftedAt: null });
    h.run.onBlockDecision({ decision: 'accepted', blockId: 'b-1', chapterId: 'c1', redo: true });
    expect(h.chapter('c1').beats[0]).toMatchObject({ done: true, draftedAt: T2 });

    // The author marks the step by hand after the accept: the undo leaves the author's mark
    const own = harness();
    own.run.open('c1');
    await own.run.writeNext();
    own.run.onBlockDecision({ decision: 'accepted', blockId: 'b-1', chapterId: 'c1' });
    own.project().structure[0].beats[0].draftedAt = null;
    own.run.onBlockDecision({ decision: 'accept_undone', blockId: 'b-1', chapterId: 'c1' });
    expect(own.chapter('c1').beats[0]).toMatchObject({ done: true, draftedAt: null });
  });

  test('a draft that is not a step\'s is not this run\'s; a step\'s draft accepted after the bar closed still marks the step', async () => {
    const h = harness();
    expect(h.run.onBlockDecision({ decision: 'accepted', blockId: 'pikamuokkaus', chapterId: 'c1' })).toBe(false);
    expect(h.run.onBlockDecision(null)).toBe(false);
    h.run.open('c1');
    await h.run.writeNext();
    h.run.close();
    expect(h.run.onBlockDecision({ decision: 'accepted', blockId: 'b-1', chapterId: 'c1' })).toBe(true);
    expect(h.chapter('c1').beats[0].done).toBe(true);
    expect(h.run.onBlockDecision({ decision: 'muu', blockId: 'b-1' })).toBe(false);
  });

  test('the last step accepted: the bar says the outline is written and offers no command', async () => {
    const h = harness();
    h.run.open('c3');
    for (let n = 1; n <= 3; n += 1) {
      await h.run.writeNext();
      h.run.onBlockDecision({ decision: 'accepted', blockId: `b-${n}`, chapterId: 'c3' });
    }
    expect(h.chapter('c3').beats.every(beat => beat.done)).toBe(true);
    expect(h.run.view({ chapterId: 'c3' })).toMatchObject({ phase: 'done', note: OUTLINE_RUN_TEXT.allDone, primary: null, step: null, title: 'Magnum Opus · runko kirjoitettu' });
    expect(await h.run.writeNext()).toEqual({ ok: false, code: 'all-done' });
  });

  test('another project: the run and the drafts it knew are forgotten, and a step started before is dropped', async () => {
    let release;
    const h = harness({ writeStep: () => new Promise((resolve) => { release = resolve; }) });
    h.run.open('c1');
    const started = h.run.writeNext();
    h.run.reset();
    release({ ok: true, blockId: 'b-9' });
    expect(await started).toEqual({ ok: false, code: 'reset' });
    expect(h.run.current()).toBeNull();
    expect(h.run.stepOfBlock('b-9')).toBeNull();
    expect(h.run.onBlockDecision({ decision: 'accepted', blockId: 'b-9', chapterId: 'c1' })).toBe(false);
  });
});

// Review of the stage, C-02: closing the bar while a step was written let the other AI commands start
describe('the waiting rule follows the step\'s draft, not the bar', () => {
  test('Sulje while the draft streams: the run still says a step is being written, until the draft stops streaming', async () => {
    const h = harness();
    h.run.open('c1');
    await h.run.writeNext();
    const streaming = h.info('c1', 'b-1', 'streaming');
    expect(h.run.isWriting(streaming)).toBe(true);
    h.run.close();
    expect(h.run.current()).toBeNull();
    expect(h.run.isWriting(streaming)).toBe(true);
    expect(h.run.writingIn('c1', streaming)).toBe(true);
    expect(h.run.writingIn('c2', streaming)).toBe(false);
    expect(h.run.isWriting(h.info('c1', 'b-1', 'done'))).toBe(false);
    // A draft that is not a step's says nothing of the run
    expect(h.run.isWriting(h.info('c1', 'pikamuokkaus', 'streaming'))).toBe(false);
  });

  test('Sulje while the step is being started: the other commands wait, and a second step is not started meanwhile', async () => {
    let release;
    const h = harness({ writeStep: () => new Promise((resolve) => { release = resolve; }) });
    h.run.open('c1');
    const first = h.run.writeNext();
    h.run.close();
    expect(h.run.isWriting(null)).toBe(true);
    expect(h.run.writingIn('c1', null)).toBe(true);
    // The bar opened again during the start shows it, and its command sends nothing
    h.run.open('c1');
    expect(h.run.view({ chapterId: 'c1' }).phase).toBe('starting');
    expect(await h.run.writeNext()).toEqual({ ok: false, code: 'busy' });
    release({ ok: true, blockId: 'b-1' });
    await first;
    expect(h.writeStep).toHaveBeenCalledTimes(1);
    expect(h.run.isWriting(null)).toBe(false);
    expect(h.run.isWriting(h.info('c1', 'b-1', 'streaming'))).toBe(true);
  });
});

// Review of the stage, C-03
describe('a draft marks only the step it was written for', () => {
  test('the step removed and a new one added while its draft waits: the accept marks nothing', async () => {
    const h = harness({ project: { structure: [{ id: 'c1', title: 'Paluu', content: TEXT, beats: [
      { id: 'b1', text: 'Åke saapuu mökille yöjunalla.', done: true, draftedAt: T1 },
      { id: 'b2', text: 'Hän löytää äidin kirjeen keittiön pöydältä.', done: false, draftedAt: null }
    ] }] } });
    h.run.open('c1');
    await h.run.writeNext();
    expect(h.run.stepOfBlock('b-1')).toEqual({ chapterId: 'c1', beatId: 'b2' });
    // The author removes the step and writes a new one by hand while the draft waits
    const project = h.project();
    project.structure[0].beats = addBeat(removeBeat(project.structure[0].beats, 'b2'), 'Uusi: Pekka soittaa.');
    const added = project.structure[0].beats[1];
    expect(added.id).not.toBe('b2');
    h.run.onBlockDecision({ decision: 'accepted', blockId: 'b-1', chapterId: 'c1' });
    expect(h.chapter('c1').beats[1]).toEqual({ id: added.id, text: 'Uusi: Pekka soittaa.', done: false, draftedAt: null });
    // The bar offers the new step, which was never written
    expect(h.run.view({ chapterId: 'c1', info: h.info('c1') })).toMatchObject({ phase: 'idle', step: { number: 2, text: 'Uusi: Pekka soittaa.' } });
  });
});

describe('Kirjoita rungosta and Ehdota runko on screen (outlineCommandState)', () => {
  const { waitReason } = require('../../src/services/review/chapterReview');
  const texts = {
    aiOff: 'Tekoäly pois -asetus on päällä.', noAI: 'Tämä luku on merkitty ”Ei tekoälylle”. Mitään ei lähetetä.',
    noBeats: 'Lisää ensin runkoon askel.', allDone: 'Rungon kaikki askeleet on kirjoitettu.',
    otherDraft: OUTLINE_RUN_TEXT.otherDraft, noSummary: 'Kirjoita ensin luvun tiivistelmä: runko ehdotetaan siitä.',
    waiting: 'Hyväksy tai hylkää ensin ehdotetut askeleet.', full: 'Rungossa on jo enimmäismäärä askelia.'
  };
  const chapter = (extra = {}) => ({ id: 'c1', title: 'Paluu', beats: steps(), ...extra });
  const state = (extra = {}) => outlineCommandState({ chapter: chapter(), hasSummary: true, texts, ...extra });

  test('nothing holds them: both can run, neither is busy', () => {
    expect(state()).toEqual({ write: { reason: null, empty: null, busy: false }, propose: { reason: null, busy: false } });
  });

  test('Tekoäly pois comes before Ei tekoälylle, and both before the chapter\'s own state and the waiting rule', () => {
    const both = state({ aiOff: true, chapter: chapter({ noAI: true, beats: [] }), hasSummary: false, held: { busy: 'quick' } });
    expect(both.write).toEqual({ reason: texts.aiOff, empty: null, busy: false });
    expect(both.propose.reason).toBe(texts.aiOff);
    const marked = state({ chapter: chapter({ noAI: true, beats: [] }), hasSummary: false, draftWaits: true });
    expect(marked.write).toMatchObject({ reason: texts.noAI, empty: null });
    expect(marked.propose.reason).toBe(texts.noAI);
  });

  test('no outline and every step written are the empty state, apart from the reasons; a waiting draft comes before the waiting rule', () => {
    expect(state({ chapter: chapter({ beats: [] }) }).write).toEqual({ reason: null, empty: texts.noBeats, busy: false });
    const written = steps().map(beat => ({ ...beat, done: true }));
    expect(state({ chapter: chapter({ beats: written }) }).write).toEqual({ reason: null, empty: texts.allDone, busy: false });
    expect(state({ draftWaits: true, held: { busy: 'quick' } }).write.reason).toBe(texts.otherDraft);
    expect(state({ held: { busy: 'quick' } }).write.reason).toBe(waitReason('write', { busy: 'quick' }));
  });

  test('while a step of this chapter is written Kirjoita rungosta is busy, not held; Ehdota runko says Magnum Opus runs', () => {
    const writing = state({ writing: true, draftWaits: true });
    expect(writing.write).toEqual({ reason: null, empty: null, busy: true });
    expect(writing.propose.reason).toBe('Magnum Opus on vielä käynnissä.');
    // A step of another chapter: this chapter's command waits for it
    expect(state({ generating: true }).write.reason).toBe('Magnum Opus on vielä käynnissä.');
  });

  test('Ehdota runko: no summary, then waiting proposals, then a full outline, then the waiting rule; its own run is busy', () => {
    expect(state({ hasSummary: false, chapter: chapter({ beatProposals: [{ id: 'p1', text: 'Ehdotus.' }] }) }).propose.reason).toBe(texts.noSummary);
    expect(state({ chapter: chapter({ beatProposals: [{ id: 'p1', text: 'Ehdotus.' }] }), held: { busy: 'quick' } }).propose.reason).toBe(texts.waiting);
    const full = Array.from({ length: 40 }, (_, i) => ({ id: `b${i + 1}`, text: `Askel ${i + 1}.` }));
    expect(state({ chapter: chapter({ beats: full }) }).propose.reason).toBe(texts.full);
    expect(state({ held: { busy: 'summary' } }).propose.reason).toBe('Tee tiivistelmä on vielä käynnissä.');
    expect(state({ proposing: true, held: { busy: 'outline' } }).propose).toEqual({ reason: null, busy: true });
    // While Ehdota runko runs, Kirjoita rungosta waits for it
    expect(state({ proposing: true, held: { busy: 'outline' } }).write.reason).toBe('Ehdota runko on vielä käynnissä.');
  });

  test('there is no model rule: a chapter is never held for a missing model (review of the stage, C-05)', () => {
    expect(state({ noModel: true })).toEqual(state());
  });

  test('startAction: the command opens the bar or the Runko editor, never a request (review of the stage, A-05)', () => {
    expect(startAction({ ok: true })).toBe('bar');
    expect(startAction({ ok: false, code: 'no-beats' })).toBe('editor-hint');
    expect(startAction({ ok: false, code: 'all-done' })).toBe('editor-done');
    expect(startAction({ ok: false, code: 'noAI' })).toBe('noAI');
    expect(startAction({ ok: false, code: 'no-chapter' })).toBe('no-chapter');
    expect(startAction(null)).toBe('no-chapter');
  });
});

describe('the bar offers a way to the step\'s draft (review of the stage, A-01)', () => {
  test('Näytä luonnos while the draft streams and while it waits; not when the bar waits for a press', async () => {
    const h = harness();
    h.run.open('c1');
    expect(h.run.view({ chapterId: 'c1', info: h.info('c1') }).show).toBe(false);
    await h.run.writeNext();
    expect(h.run.view({ chapterId: 'c1', info: h.info('c1', 'b-1', 'streaming') }).show).toBe(true);
    expect(h.run.view({ chapterId: 'c1', info: h.info('c1', 'b-1', 'done') }).show).toBe(true);
    expect(h.run.isStepDraft(h.info('c1', 'b-1', 'done'))).toBe(true);
    expect(h.run.isStepDraft(h.info('c1', 'muu', 'done'))).toBe(false);
    expect(OUTLINE_RUN_TEXT.show).toBe('Näytä luonnos');
  });
});
