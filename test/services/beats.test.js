/**
 * @jest-environment node
 */
// Runko, the outline of a chapter (long-manuscript stage P8): chapter.beats is [{ id, text, done, draftedAt }]
// and the proposals of Ehdota runko wait in chapter.beatProposals until the author accepts or rejects them.
const {
  BEATS, BEATS_TEXT, normalizeBeats, makeBeatId, newBeatId, addBeat, editBeat, moveBeat, removeBeat, markDone, nextBeat,
  beatPosition, beatCount, outlineLabel, outlineSummary, normalizeProposals, proposalsOf, withProposals,
  acceptProposals, rejectProposals
} = require('../../src/services/story/beats');

const T = '2026-11-29T10:00:00.000Z';
const outline = () => [
  { id: 'b1', text: 'Åke saapuu mökille yöjunalla.', done: true, draftedAt: T },
  { id: 'b2', text: 'Hän löytää äidin kirjeen keittiön pöydältä.', done: false, draftedAt: null },
  { id: 'b3', text: 'Ystävä Pekka soittaa ja kertoo, että järven jää on pettänyt.', done: false, draftedAt: null }
];

describe('normalizeBeats', () => {
  test('an old file without an outline has none; anything that is not a list is no outline', () => {
    expect(normalizeBeats(undefined)).toEqual([]);
    expect(normalizeBeats(null)).toEqual([]);
    expect(normalizeBeats('Åke saapuu')).toEqual([]);
    expect(normalizeBeats({ b1: 'x' })).toEqual([]);
  });

  test('a step keeps its words with ä and ö; spaces fold, an empty or broken entry goes, done is a boolean', () => {
    const list = normalizeBeats([
      { id: 'b1', text: '  Åke   saapuu\n mökille.  ', done: 'yes', draftedAt: 'eilen' },
      { id: 'b2', text: '   ' },
      null,
      'pelkkä teksti',
      { id: 'b3', text: 'Pekka soittaa.', done: true, draftedAt: T }
    ]);
    expect(list).toEqual([
      { id: 'b1', text: 'Åke saapuu mökille.', done: false, draftedAt: null },
      { id: 'b3', text: 'Pekka soittaa.', done: true, draftedAt: T }
    ]);
  });

  test('a missing or repeated id gets a new one; the text is cut at the limit; the list at its cap', () => {
    const list = normalizeBeats([{ text: 'Yksi.' }, { id: 'b1', text: 'Kaksi.' }, { id: 'b1', text: 'Kolme.' }]);
    expect(list.map(beat => [beat.id, beat.text])).toEqual([['b1', 'Yksi.'], ['b2', 'Kaksi.'], ['b3', 'Kolme.']]);
    const long = 'ä'.repeat(BEATS.MAX_TEXT + 50);
    expect(normalizeBeats([{ id: 'x', text: long }])[0].text).toHaveLength(BEATS.MAX_TEXT);
    const many = Array.from({ length: BEATS.MAX_BEATS + 5 }, (_, i) => ({ id: `b${i + 1}`, text: `Askel ${i + 1}.` }));
    expect(normalizeBeats(many)).toHaveLength(BEATS.MAX_BEATS);
  });
});

describe('editing the outline', () => {
  test('makeBeatId (the id a step read from a file gets) takes the next number past every id in use, the proposals\' too', () => {
    expect(makeBeatId([])).toBe('b1');
    expect(makeBeatId(outline())).toBe('b4');
    expect(makeBeatId(outline(), ['b9'])).toBe('b10');
    expect(makeBeatId([{ id: 'oma' }, { id: 'b2' }])).toBe('b3');
  });

  // Review of the stage, C-03: an id freed by a removal was given to the next step, so a draft written for the
  // removed step marked the new one when it was accepted
  test('newBeatId never gives an id again in the session, also after the step that had it was removed', () => {
    const ids = new Set();
    let list = outline();
    for (let n = 0; n < 5; n += 1) {
      list = addBeat(list, `Askel ${n}.`);
      const added = list[list.length - 1].id;
      expect(ids.has(added)).toBe(false);
      ids.add(added);
      // The newest step removed: its id is free in the list, but never given again
      list = removeBeat(list, added);
    }
    expect(ids.size).toBe(5);
    for (const id of ids) expect(id).toMatch(/^b-[0-9a-z]+$/);
    // A clock that stands still or goes back gives a new id all the same, and one no step of the list or taken has
    const still = () => 1000;
    const first = newBeatId([], [], still);
    const second = newBeatId([], [], still);
    expect(second).not.toBe(first);
    const third = newBeatId([{ id: 'b-x' }], ['b-y'], () => 5);
    expect([first, second, 'b-x', 'b-y']).not.toContain(third);
    // Never of the form of the ids a file's steps get on reading
    expect(third).not.toMatch(/^b\d+$/);
  });

  test('addBeat adds at the end or at an index; an empty text or a full outline adds nothing; the input is not changed', () => {
    const before = outline();
    const added = addBeat(before, '  Åke lukee kirjeen ääneen.  ');
    expect(added.map(beat => beat.text)).toEqual([...before.map(beat => beat.text), 'Åke lukee kirjeen ääneen.']);
    expect(added[3]).toEqual({ id: expect.stringMatching(/^b-/), text: 'Åke lukee kirjeen ääneen.', done: false, draftedAt: null });
    expect(before.map(beat => beat.id)).not.toContain(added[3].id);
    expect(before).toHaveLength(3);
    expect(addBeat(before, 'Ensin.', { index: 0 })[0].text).toBe('Ensin.');
    expect(addBeat(before, '   ')).toEqual(before);
    const full = Array.from({ length: BEATS.MAX_BEATS }, (_, i) => ({ id: `b${i + 1}`, text: `Askel ${i + 1}.` }));
    expect(addBeat(full, 'Yksi liikaa.')).toHaveLength(BEATS.MAX_BEATS);
    expect(addBeat(undefined, 'Ensimmäinen askel.')).toEqual([{ id: expect.stringMatching(/^b-/), text: 'Ensimmäinen askel.', done: false, draftedAt: null }]);
    expect(addBeat(before, 'Oma tunnus.', { id: 'oma' })[3].id).toBe('oma');
  });

  test('editBeat changes one step\'s words; an empty text keeps the step', () => {
    const edited = editBeat(outline(), 'b2', 'Hän löytää isän kirjeen eteisestä.');
    expect(edited[1]).toEqual({ id: 'b2', text: 'Hän löytää isän kirjeen eteisestä.', done: false, draftedAt: null });
    expect(editBeat(outline(), 'b2', '  ')[1].text).toBe('Hän löytää äidin kirjeen keittiön pöydältä.');
    expect(editBeat(outline(), 'ei-ole', 'Uusi.')).toEqual(outline());
  });

  test('moveBeat moves one place; at either end nothing moves', () => {
    expect(moveBeat(outline(), 'b2', -1).map(beat => beat.id)).toEqual(['b2', 'b1', 'b3']);
    expect(moveBeat(outline(), 'b2', 1).map(beat => beat.id)).toEqual(['b1', 'b3', 'b2']);
    expect(moveBeat(outline(), 'b1', -1).map(beat => beat.id)).toEqual(['b1', 'b2', 'b3']);
    expect(moveBeat(outline(), 'b3', 1).map(beat => beat.id)).toEqual(['b1', 'b2', 'b3']);
    expect(moveBeat(outline(), 'b2', 0).map(beat => beat.id)).toEqual(['b1', 'b2', 'b3']);
  });

  test('removeBeat takes one step away', () => {
    expect(removeBeat(outline(), 'b1').map(beat => beat.id)).toEqual(['b2', 'b3']);
    expect(removeBeat(outline(), 'ei-ole')).toEqual(outline());
  });

  test('markDone: by hand it leaves draftedAt alone; an accepted draft sets it; an undone accept clears it', () => {
    expect(markDone(outline(), 'b2', true)[1]).toEqual({ id: 'b2', text: outline()[1].text, done: true, draftedAt: null });
    expect(markDone(outline(), 'b1', false)[0]).toEqual({ ...outline()[0], done: false, draftedAt: T });
    expect(markDone(outline(), 'b2', true, { draftedAt: '2026-11-29T11:00:00.000Z' })[1].draftedAt).toBe('2026-11-29T11:00:00.000Z');
    expect(markDone(outline(), 'b1', false, { draftedAt: null })[0]).toMatchObject({ done: false, draftedAt: null });
  });
});

describe('reading the outline', () => {
  test('nextBeat is the first step not written; none when every step is written or there is no outline', () => {
    expect(nextBeat(outline()).id).toBe('b2');
    expect(nextBeat(markDone(markDone(outline(), 'b2'), 'b3'))).toBeNull();
    expect(nextBeat([])).toBeNull();
    expect(nextBeat(undefined)).toBeNull();
    // A step written by hand after an unwritten one does not change which is next
    expect(nextBeat(markDone(outline(), 'b3')).id).toBe('b2');
  });

  test('beatPosition gives the place and the total', () => {
    expect(beatPosition(outline(), 'b3')).toEqual({ index: 2, total: 3 });
    expect(beatPosition(outline(), 'x')).toBeNull();
  });

  test('the counts are Finnish: 1 askel, 4 askelta, 1 200 askelta; the card and the section', () => {
    expect(beatCount(1)).toBe('1 askel');
    expect(beatCount(4)).toBe('4 askelta');
    expect(beatCount(0)).toBe('0 askelta');
    expect(beatCount(1200)).toBe('1 200 askelta');
    expect(outlineLabel(outline())).toBe('Runko: 3 askelta');
    expect(outlineLabel([outline()[0]])).toBe('Runko: 1 askel');
    expect(outlineLabel([])).toBeNull();
    expect(outlineSummary(outline())).toBe('3 askelta · 1 kirjoitettu');
    expect(outlineSummary(markDone(outline(), 'b1', false))).toBe('3 askelta');
    expect(outlineSummary(undefined)).toBe('');
    expect(BEATS_TEXT.title).toBe('Runko');
  });
});

describe('the proposals of Ehdota runko', () => {
  const chapter = () => ({ id: 'c2', title: 'Jäällä', beats: outline(), synopsis: 'Åke löytää kirjeen.' });

  test('withProposals keeps the run\'s steps as proposals, not as steps; a step the outline has is not proposed again', () => {
    const next = withProposals(chapter(), ['Åke lukee kirjeen ääneen.', 'hän löytää äidin kirjeen keittiön pöydältä', '  ', 'Pekka saapuu jäälle.'], T);
    expect(next.beats).toEqual(outline());
    expect(next.beatProposals).toEqual([{ id: 'p1', text: 'Åke lukee kirjeen ääneen.' }, { id: 'p2', text: 'Pekka saapuu jäälle.' }]);
    expect(next.beatProposalsAt).toBe(T);
    expect(proposalsOf(next)).toHaveLength(2);
    // Nothing left to propose: no field at all
    const none = withProposals(chapter(), ['Åke saapuu mökille yöjunalla.'], T);
    expect(none).not.toHaveProperty('beatProposals');
    expect(proposalsOf(none)).toEqual([]);
  });

  test('a proposal list from a file is read safely: at most eight, none twice', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ id: `p${i}`, text: `Ehdotus ${i}.` }));
    expect(normalizeProposals(many)).toHaveLength(BEATS.MAX_PROPOSALS);
    expect(normalizeProposals([{ id: 'p1', text: 'Sama.' }, { id: 'p1', text: 'sama' }, null, { text: '' }])).toEqual([{ id: 'p1', text: 'Sama.' }]);
    expect(proposalsOf({ beatProposals: 'x' })).toEqual([]);
    expect(proposalsOf(null)).toEqual([]);
  });

  test('accepting one proposal appends it after the existing steps; the others keep waiting', () => {
    const proposed = withProposals(chapter(), ['Åke lukee kirjeen ääneen.', 'Pekka saapuu jäälle.'], T);
    const one = acceptProposals(proposed, ['p2']);
    expect(one.beats.map(beat => beat.text)).toEqual([...outline().map(beat => beat.text), 'Pekka saapuu jäälle.']);
    expect(one.beats[3]).toEqual({ id: expect.stringMatching(/^b-/), text: 'Pekka saapuu jäälle.', done: false, draftedAt: null });
    expect(one.beatProposals).toEqual([{ id: 'p1', text: 'Åke lukee kirjeen ääneen.' }]);
    expect(one.beatProposalsAt).toBe(T);
  });

  test('accepting all appends them in their order and the proposal field goes', () => {
    const proposed = withProposals(chapter(), ['Åke lukee kirjeen ääneen.', 'Pekka saapuu jäälle.'], T);
    const all = acceptProposals(proposed);
    expect(all.beats.map(beat => beat.id).slice(0, 3)).toEqual(['b1', 'b2', 'b3']);
    expect(new Set(all.beats.map(beat => beat.id)).size).toBe(5);
    expect(all.beats.slice(3).map(beat => beat.text)).toEqual(['Åke lukee kirjeen ääneen.', 'Pekka saapuu jäälle.']);
    expect(all).not.toHaveProperty('beatProposals');
    expect(all).not.toHaveProperty('beatProposalsAt');
    // A chapter without an outline gets one from the proposals
    const fresh = acceptProposals(withProposals({ id: 'c9' }, ['Ensimmäinen.', 'Toinen.'], T));
    expect(fresh.beats.map(beat => beat.text)).toEqual(['Ensimmäinen.', 'Toinen.']);
    expect(fresh.beats[0].id).not.toBe(fresh.beats[1].id);
  });

  test('a proposal that does not fit a full outline stays a proposal', () => {
    const full = { id: 'c1', beats: Array.from({ length: BEATS.MAX_BEATS }, (_, i) => ({ id: `b${i + 1}`, text: `Askel ${i + 1}.` })) };
    const after = acceptProposals({ ...full, beatProposals: [{ id: 'p1', text: 'Vielä yksi.' }] });
    expect(after.beats).toHaveLength(BEATS.MAX_BEATS);
    expect(after.beatProposals).toEqual([{ id: 'p1', text: 'Vielä yksi.' }]);
  });

  test('rejecting changes no step: one at a time, or all', () => {
    const proposed = withProposals(chapter(), ['Åke lukee kirjeen ääneen.', 'Pekka saapuu jäälle.'], T);
    const one = rejectProposals(proposed, ['p1']);
    expect(one.beats).toEqual(outline());
    expect(one.beatProposals).toEqual([{ id: 'p2', text: 'Pekka saapuu jäälle.' }]);
    const all = rejectProposals(proposed);
    expect(all.beats).toEqual(outline());
    expect(all).not.toHaveProperty('beatProposals');
  });
});
