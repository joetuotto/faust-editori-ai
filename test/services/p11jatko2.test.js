/**
 * @jest-environment node
 *
 * The P11 follow-up 2 (Tarinakansio, Jatkuvuus, Etsi and Runko): the backlog items of amendments A6 and A7 whose rules
 * are pure. The ledger's own items are in ledgerForm.test.js, the nested numbering in nestedNumbers.test.js, the
 * stream's stop in streamEnough.test.js.
 */
const { replaceUndoOwner, replaceMark } = require('../../src/editor/fieldHistory');
const { formsFound, hitMoved, LEMMA_SEARCH_TEXT } = require('../../src/services/language/lemmaSearch');
const { FORMS_SWITCH_TEXT, formsSwitchHint } = require('../../src/services/story/codex');
const { BEATS, BEATS_TEXT, restoreBeat, removeBeat, rememberRemoval, removalLine } = require('../../src/services/story/beats');
const { createOutlineRun, startAction, OUTLINE_RUN_TEXT } = require('../../src/services/story/outlineRun');
const { findChapter, updateChapter } = require('../../src/services/project/chapterTimes');
const { describeCheck, BUILTIN_CHECKS, CONFIRM_TEXT } = require('../../src/services/review/reviewChecks');

describe('Etsi ja korvaa: Kumoa in its fields after a replace (older than the program, A4)', () => {
  const fields = { 'search-term': 'talo', 'replace-term': 'mökki' };

  // The project's history as CommandManager keeps it: the steps are command objects
  const { CommandManager } = require('../../src/utils/CommandManager');
  const step = (name) => ({ name, execute: () => {}, undo: () => {} });
  const topsOf = (manager) => ({ undo: manager.undoStack[manager.undoStack.length - 1], redo: manager.redoStack[manager.redoStack.length - 1] });
  // Kumoa or Tee uudelleen pressed in a find field, as app.js runHistory routes it
  const press = (manager, state, direction, fieldId = 'search-term', value = 'talo') => {
    const routed = replaceUndoOwner(state.mark, direction, fieldId, value, topsOf(manager));
    state.mark = routed.mark;
    if (routed.owner === 'project') {
      if (direction === 'undo') manager.undo(); else manager.redo();
    }
    return routed.owner;
  };
  const replaced = (count) => {
    const manager = new CommandManager();
    manager.execute(step('typing before'));
    const made = Array.from({ length: count }, (_, i) => step(`replace ${i + 1}`));
    made.forEach(command => manager.execute(command));
    return { manager, made, state: { mark: replaceMark(fields, made) } };
  };

  test('the replace just made is undone first, as many steps as it made; then the field\'s own history', () => {
    const { manager, state } = replaced(2);
    expect(press(manager, state, 'undo')).toBe('project');
    expect(press(manager, state, 'undo', 'replace-term', 'mökki')).toBe('project');
    // Both chapters of Korvaa kaikki are back: the next Kumoa is the field's, and the typing before the replace stays
    expect(press(manager, state, 'undo')).toBe('field');
    expect(manager.undoStack.map(item => item.name)).toEqual(['typing before']);
    // Tee uudelleen redoes the replace while the field reads as it did
    expect(press(manager, state, 'redo')).toBe('project');
    expect(state.mark).toMatchObject({ done: 1 });
    expect(press(manager, state, 'undo')).toBe('project');
  });

  test('fix round 1 (C-02): a step made, undone or redone in the manuscript since the replace ends the mark', () => {
    // Typing in the manuscript after Korvaa: Kumoa in the field is the field's, the typing is not undone
    const typed = replaced(1);
    typed.manager.execute(step('typing after'));
    expect(press(typed.manager, typed.state, 'undo')).toBe('field');
    expect(typed.state.mark).toBeNull();
    expect(typed.manager.undoStack.map(item => item.name)).toEqual(['typing before', 'replace 1', 'typing after']);
    // ⌘Z in the manuscript undid the replace: Kumoa in the field does not undo the step before it
    const undone = replaced(1);
    undone.manager.undo();
    expect(press(undone.manager, undone.state, 'undo')).toBe('field');
    expect(undone.manager.undoStack.map(item => item.name)).toEqual(['typing before']);
    // Undone in the field, then a new step in the manuscript: Tee uudelleen in the field is the field's
    const redo = replaced(1);
    expect(press(redo.manager, redo.state, 'undo')).toBe('project');
    redo.manager.execute(step('typing after'));
    expect(press(redo.manager, redo.state, 'redo')).toBe('field');
    expect(redo.manager.undoStack.map(item => item.name)).toEqual(['typing before', 'typing after']);
    // A replace that made no step (the words were the same) gives Kumoa nothing to claim
    const none = replaced(0);
    expect(press(none.manager, none.state, 'undo')).toBe('field');
    expect(none.manager.undoStack.map(item => item.name)).toEqual(['typing before']);
  });

  test('typing in the field after the replace ends the mark: Kumoa is the field\'s again', () => {
    const { manager, made } = replaced(1);
    const routed = replaceUndoOwner(replaceMark(fields, made), 'undo', 'search-term', 'talot', topsOf(manager));
    expect(routed).toEqual({ owner: 'field', mark: null });
    expect(replaceUndoOwner(null, 'undo', 'search-term', 'talo')).toEqual({ owner: 'field', mark: null });
    // Another field than the two of the mark
    expect(replaceUndoOwner(replaceMark(fields, made), 'undo', 'chapter-title', 'talo', topsOf(manager)).owner).toBe('field');
    // Without the history's tops nothing is claimed
    expect(replaceUndoOwner(replaceMark(fields, made), 'undo', 'search-term', 'talo').owner).toBe('field');
    expect(replaceMark(fields, null)).toEqual({ fields, steps: [], done: 0 });
  });
});

describe('Etsi ▸ Kaikki taivutusmuodot (A6)', () => {
  const hit = (text, chapterId = 'c1', start = 0) => ({ text, chapterId, start, end: start + text.length });

  test('A-13: the Muodot line writes a form as the text has it most often, not in lower case', () => {
    const results = [hit('Pekka'), hit('Pekka'), hit('pekka'), hit('Pekan'), hit('Pekan'), hit('Pekalle'), hit('talossa'), hit('Talossa')];
    expect(formsFound(results)).toEqual([
      { form: 'Pekka', count: 3 }, { form: 'Pekan', count: 2 }, { form: 'talossa', count: 2 }, { form: 'Pekalle', count: 1 }
    ]);
    expect(formsFound([])).toEqual([]);
  });

  test('C-08 c: the list keeps the current hit in view only when the current hit moves', () => {
    expect(hitMoved(hit('talo', 'c1', 10), { ...hit('talo', 'c1', 10) })).toBe(false);
    expect(hitMoved(hit('talo', 'c1', 10), hit('talo', 'c1', 40))).toBe(true);
    expect(hitMoved(hit('talo', 'c1', 10), hit('talo', 'c2', 10))).toBe(true);
    expect(hitMoved(null, hit('talo'))).toBe(true);
    expect(hitMoved(null, null)).toBe(false);
  });

  test('C-08 a: before Voikko\'s first answer the option says why it waits', () => {
    expect(LEMMA_SEARCH_TEXT.checking).toBe('Tarkistetaan, onko Voikko asennettu…');
  });
});

describe('Tarinakansio: the switch Tunnista taivutusmuodot Voikolla (A6: C-09, A-14 and its length)', () => {
  test('the hint says what the switch does on and off, and why it cannot be switched on', () => {
    expect(formsSwitchHint({ available: true, on: true })).toBe(FORMS_SWITCH_TEXT.on);
    expect(formsSwitchHint({ available: true, on: false })).toBe(FORMS_SWITCH_TEXT.off);
    expect(formsSwitchHint({ available: false, on: true })).toBe('Vaatii Voikon.');
    expect(formsSwitchHint(null)).toBe('Vaatii Voikon.');
    expect(FORMS_SWITCH_TEXT.on).not.toBe(FORMS_SWITCH_TEXT.off);
    // Two short sentences at most under the switch: the limits are a disclosure of their own
    // One short sentence under the switch (the name and hint took seven lines in a narrow sidebar)
    for (const hint of [FORMS_SWITCH_TEXT.on, FORMS_SWITCH_TEXT.off]) expect(hint.length).toBeLessThanOrEqual(50);
  });

  test('the limits of base forms are said: a sentence\'s first word, a name that is an inflected form, Maria and Mari, the quoted term', () => {
    const limits = FORMS_SWITCH_TEXT.limits.join(' ');
    expect(limits).toContain('Sana, jota Voikko ei tunne, lasketaan sanan alusta');
    expect(FORMS_SWITCH_TEXT.limitsTitle).toBe('Mitä Voikko ei erota');
    expect(limits).toContain('Virkkeen alussa');
    expect(limits).toContain('Talon löytää myös Talossa');
    expect(limits).toContain('Maria ja Marianne nimen Mari');
    expect(limits).toContain('Lainausmerkeissä');
  });
});

describe('Jatkuvuus: the description (A6 C-07, its length in a narrow tab)', () => {
  test('it names no command list, is true of Analysoi luku and beside Tarkista perusteellisesti, and is shorter', () => {
    const continuity = BUILTIN_CHECKS.find(check => check.id === 'continuity');
    const text = describeCheck(continuity);
    expect(text).toContain('Malli arvioi listaamansa kohdat toisen kerran, ennen kuin ne näytetään; Tarkista perusteellisesti kysyy kerran.');
    expect(text).not.toMatch(/Tarkista ja Tarkista koko kirja/);
    // Was 311 characters (nine lines in a narrow tab)
    expect(text.length).toBeLessThan(260);
    expect(CONFIRM_TEXT.lead).toMatch(/toisen pyynnön/);
  });
});

describe('Runko: removing a step (A7 A-09), the reasons of disabled controls (C-08)', () => {
  const list = () => [
    { id: 'b1', text: 'Åke saapuu.', done: true, draftedAt: '2026-11-29T10:00:00.000Z' },
    { id: 'b2', text: 'Hän löytää kirjeen.', done: false, draftedAt: null },
    { id: 'b3', text: 'Pekka soittaa.', done: false, draftedAt: null }
  ];

  test('Kumoa puts a removed step back where it stood, with its mark and draftedAt', () => {
    const removed = list()[0];
    const after = removeBeat(list(), 'b1');
    expect(restoreBeat(after, removed, 0)).toEqual(list());
    const middle = removeBeat(list(), 'b2');
    expect(restoreBeat(middle, list()[1], 1).map(beat => beat.id)).toEqual(['b1', 'b2', 'b3']);
    // A place past the end goes last; the same id twice is not made
    expect(restoreBeat(middle, list()[1], 99).map(beat => beat.id)).toEqual(['b1', 'b3', 'b2']);
    expect(restoreBeat(list(), list()[1], 1)).toEqual(list());
    expect(restoreBeat(list(), null, 0)).toEqual(list());
  });

  test('fix round 1 (A-01): every removal can be taken back, the last first, each to where it stood', () => {
    // × on step 1 three times, as the app reviewer did
    let beats = list();
    let removals = [];
    for (let i = 0; i < 3; i += 1) {
      const gone = beats[0];
      beats = removeBeat(beats, gone.id);
      removals = rememberRemoval(removals, gone, 0);
    }
    expect(beats).toEqual([]);
    expect(removalLine(removals)).toBe('3 askelta poistettiin. Kumoa palauttaa ne yksi kerrallaan.');
    // Kumoa, as OutlineEditor does it: the last removal back, the line follows
    while (removals.length > 0) {
      const back = removals[removals.length - 1];
      removals = removals.slice(0, -1);
      beats = restoreBeat(beats, back.beat, back.index);
    }
    expect(beats).toEqual(list());
    // Removed from the middle and the end: back in place, with marks and draftedAt
    let mixed = list();
    let taken = [];
    for (const [id, index] of [['b2', 1], ['b3', 1], ['b1', 0]]) {
      taken = rememberRemoval(taken, mixed.find(beat => beat.id === id), index);
      mixed = removeBeat(mixed, id);
    }
    for (let i = taken.length - 1; i >= 0; i -= 1) mixed = restoreBeat(mixed, taken[i].beat, taken[i].index);
    expect(mixed).toEqual(list());
    // One removal reads as before; none reads nothing
    expect(removalLine(rememberRemoval([], list()[1], 1))).toBe('Askel 2 poistettiin.');
    expect(removalLine([])).toBe('');
    expect(rememberRemoval([], null, 0)).toEqual([]);
    // No more are kept than an outline can hold
    let many = [];
    for (let i = 0; i < BEATS.MAX_BEATS + 5; i += 1) many = rememberRemoval(many, { id: `s${i}`, text: 'Askel.' }, 0);
    expect(many).toHaveLength(BEATS.MAX_BEATS);
    expect(many[0].beat.id).toBe('s5');
  });

  test('a full outline takes no step back', () => {
    const full = Array.from({ length: BEATS.MAX_BEATS }, (_, i) => ({ id: `s${i}`, text: `Askel ${i}.`, done: false, draftedAt: null }));
    expect(restoreBeat(full, { id: 'x', text: 'Uusi.' }, 0)).toHaveLength(BEATS.MAX_BEATS);
  });

  test('the words: the reason of Lisää askel and the line of a removed step', () => {
    expect(BEATS_TEXT.addFirst).toBe('Kirjoita ensin askel.');
    expect(BEATS_TEXT.removed('3')).toBe('Askel 3 poistettiin.');
    expect(BEATS_TEXT.undoRemove).toBe('Kumoa');
  });
});

describe('Runko: an outline emptied while its bar is open (A7 C-14, first bullet)', () => {
  const harness = () => {
    let project = { structure: [{ id: 'c1', title: 'Paluu', content: 'Juna saapui.', beats: [{ id: 'b1', text: 'Åke saapuu.', done: false, draftedAt: null }] }] };
    const writeStep = jest.fn(async () => ({ ok: true, blockId: 'blk' }));
    const run = createOutlineRun({
      findChapter: (id) => findChapter(project.structure, id),
      setChapter: (id, fn) => { project = { ...project, structure: updateChapter(project.structure, id, fn) }; },
      writeStep
    });
    const empty = () => { project = { ...project, structure: updateChapter(project.structure, 'c1', ch => ({ ...ch, beats: [] })) }; };
    return { run, writeStep, empty };
  };

  test('the bar says the chapter has no outline, not that it is written; the next step opens the editor\'s hint', async () => {
    const h = harness();
    expect(h.run.open('c1')).toEqual({ ok: true });
    h.empty();
    expect(h.run.view({ chapterId: 'c1' })).toMatchObject({ phase: 'empty', note: OUTLINE_RUN_TEXT.noBeats, step: null, primary: null });
    expect(await h.run.writeNext()).toEqual({ ok: false, code: 'no-beats' });
    expect(h.writeStep).not.toHaveBeenCalled();
    // Kirjoita rungosta: the bar goes, and the Runko editor opens with its hint
    const opened = h.run.open('c1');
    expect(opened).toEqual({ ok: false, code: 'no-beats' });
    expect(startAction(opened)).toBe('editor-hint');
    expect(h.run.current()).toBeNull();
  });
});
