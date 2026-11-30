/**
 * @jest-environment node
 */
// When a chapter's text and its summary last changed, and the chapter tree (long-manuscript stage P1).
// The rule: every write of a chapter's text gets textModified, every change of the summary in use gets
// synopsisAt, and a missing time means "not known": an older file claims nothing about its summaries.
const {
  touchText, touchSynopsis, touchSynopsisAI, summaryState,
  flatChapters, findChapter, updateChapter, stampEdits, stampImported
} = require('../../src/services/project/chapterTimes');
const { withOwnSummary, withProposal, acceptProposal, rejectProposal } = require('../../src/services/project/chapterSummary');

const T1 = '2026-11-28T10:00:00.000Z';
const T2 = '2026-11-28T11:30:00.000Z';
const T3 = '2026-11-28T12:45:00.000Z';

const chapter = (id, fields = {}) => ({ id, type: 'chapter', title: `Luku ${id}`, content: 'Aino käveli järven jäälle.', children: [], ...fields });
const project = (...structure) => ({ title: 'Lumen alla', structure, bookmarks: [] });
const write = (prev, id, fn) => ({ ...prev, structure: updateChapter(prev.structure, id, fn) });

describe('the touch helpers', () => {
  test('each writes its own time on a copy and leaves the chapter as it was', () => {
    const before = chapter('a');
    expect(touchText(before, T1)).toEqual({ ...before, textModified: T1 });
    expect(touchSynopsis(before, T1)).toEqual({ ...before, synopsisAt: T1 });
    expect(touchSynopsisAI(before, T1)).toEqual({ ...before, synopsisAIAt: T1 });
    expect(before.textModified).toBeUndefined();
  });

  test('the time may be a Date, milliseconds or an ISO string; without one it is now', () => {
    expect(touchText(chapter('a'), new Date(T1)).textModified).toBe(T1);
    expect(touchText(chapter('a'), Date.parse(T1)).textModified).toBe(T1);
    const now = touchText(chapter('a')).textModified;
    expect(Math.abs(Date.parse(now) - Date.now())).toBeLessThan(5000);
    expect(touchText(chapter('a'), new Date('ei päivä')).textModified).toMatch(/^\d{4}-\d\d-\d\dT/);
  });

  test('what is not a chapter comes back as it is', () => {
    expect(touchText(null, T1)).toBeNull();
    expect(touchSynopsis(undefined, T1)).toBeUndefined();
    expect(touchSynopsisAI('luku', T1)).toBe('luku');
  });
});

describe('summaryState', () => {
  const summary = { synopsis: 'Aino käy jäällä.' };

  test('none without a summary, whatever the times', () => {
    expect(summaryState(chapter('a'))).toBe('none');
    expect(summaryState({ ...chapter('a'), textModified: T2, synopsisAt: T1 })).toBe('none');
    // A proposal that waits is not the chapter's summary
    expect(summaryState({ ...chapter('a'), synopsisAI: 'Ehdotus.', synopsisAIPending: true, textModified: T2, synopsisAt: T1 })).toBe('none');
    expect(summaryState(null)).toBe('none');
  });

  test('unknown when either time is missing or unreadable: an older file claims nothing', () => {
    expect(summaryState({ ...summary })).toBe('unknown');
    expect(summaryState({ ...summary, textModified: T2 })).toBe('unknown');
    expect(summaryState({ ...summary, synopsisAt: T1 })).toBe('unknown');
    expect(summaryState({ ...summary, textModified: 'eilen', synopsisAt: T1 })).toBe('unknown');
    expect(summaryState({ ...summary, textModified: 1795823442800, synopsisAt: T1 })).toBe('unknown');
  });

  test('stale when the text changed after the summary, fresh otherwise', () => {
    expect(summaryState({ ...summary, textModified: T2, synopsisAt: T1 })).toBe('stale');
    expect(summaryState({ ...summary, textModified: T1, synopsisAt: T2 })).toBe('fresh');
    expect(summaryState({ ...summary, textModified: T1, synopsisAt: T1 })).toBe('fresh');
  });

  test('an older file\'s summary in synopsisAI alone is read like any other', () => {
    expect(summaryState({ synopsis: '', synopsisAI: 'Koneen tiivistelmä.', textModified: T2, synopsisAt: T1 })).toBe('stale');
  });
});

describe('the chapter tree', () => {
  const scene = chapter('scene-1', { type: 'scene', title: 'Kohtaus rannalla', content: 'Lippaassa oli isän kirje.' });
  const deep = chapter('scene-2', { type: 'scene', children: [chapter('scene-3')] });
  const structure = [chapter('a'), chapter('b', { children: [scene, deep] }), chapter('c')];

  test('flatChapters: reading order, children after their parent', () => {
    expect(flatChapters(structure).map(item => item.id)).toEqual(['a', 'b', 'scene-1', 'scene-2', 'scene-3', 'c']);
    expect(flatChapters([null, 'x', chapter('a', { children: 'ei lista' })]).map(item => item.id)).toEqual(['a']);
    expect(flatChapters(undefined)).toEqual([]);
    expect(flatChapters({ structure })).toEqual([]);
  });

  test('findChapter: by id at any depth; null when it is not there', () => {
    expect(findChapter(structure, 'a')).toBe(structure[0]);
    expect(findChapter(structure, 'scene-1')).toBe(scene);
    expect(findChapter(structure, 'scene-3')).toBe(deep.children[0]);
    expect(findChapter(structure, 'x')).toBeNull();
    expect(findChapter(structure, undefined)).toBeNull();
    expect(findChapter(structure, null)).toBeNull();
    expect(findChapter(null, 'a')).toBeNull();
  });

  test('updateChapter: a nested chapter is replaced, its parents are new objects, the rest is the same', () => {
    const next = updateChapter(structure, 'scene-3', ch => ({ ...ch, content: 'Uusi teksti.' }));
    expect(next).not.toBe(structure);
    expect(findChapter(next, 'scene-3').content).toBe('Uusi teksti.');
    expect(next[0]).toBe(structure[0]);
    expect(next[2]).toBe(structure[2]);
    expect(next[1]).not.toBe(structure[1]);
    expect(next[1].children[0]).toBe(scene);
    expect(next[1].children[1]).not.toBe(deep);
    // Nothing was changed in place
    expect(findChapter(structure, 'scene-3').content).toBe('Aino käveli järven jäälle.');
    expect(structure[1].children[1]).toBe(deep);
  });

  test('updateChapter: the same array when the chapter is missing or comes back as it was', () => {
    expect(updateChapter(structure, 'x', ch => ({ ...ch, title: 'Muu' }))).toBe(structure);
    expect(updateChapter(structure, 'scene-1', ch => ch)).toBe(structure);
    expect(updateChapter(structure, 'a')).toBe(structure);
    expect(updateChapter(null, 'a', ch => ch)).toBeNull();
    expect(updateChapter(structure, null, ch => ({ ...ch }))).toBe(structure);
  });

  test('updateChapter calls fn once, for the first chapter with the id', () => {
    const fn = jest.fn(ch => ({ ...ch, title: 'Nimetty' }));
    const twins = [chapter('a'), chapter('a')];
    const next = updateChapter(twins, 'a', fn);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(next[0].title).toBe('Nimetty');
    expect(next[1]).toBe(twins[1]);
  });
});

describe('stampEdits: the times follow the writes', () => {
  test('a changed text gets textModified; the other chapters are the same objects', () => {
    const prev = project(chapter('a'), chapter('b'));
    const next = write(prev, 'a', ch => ({ ...ch, content: ch.content + ' Jää narisi.' }));
    const frozen = JSON.stringify(next);
    const out = stampEdits(prev, next, null, T2);
    expect(out.structure[0].textModified).toBe(T2);
    expect(out.structure[0].content).toBe('Aino käveli järven jäälle. Jää narisi.');
    expect(out.structure[1]).toBe(prev.structure[1]);
    expect(out.title).toBe('Lumen alla');
    expect(JSON.stringify(next)).toBe(frozen);                     // the update's own object is not changed
    expect(prev.structure[0].textModified).toBeUndefined();
  });

  test('every further write moves the time on', () => {
    const first = stampEdits(project(chapter('a')), write(project(chapter('a')), 'a', ch => ({ ...ch, content: 'Ä' })), null, T1);
    const second = stampEdits(first, write(first, 'a', ch => ({ ...ch, content: 'Äi' })), null, T2);
    expect(second.structure[0].textModified).toBe(T2);
  });

  test('an update that does not touch the text or the summary writes no time', () => {
    const prev = project(chapter('a', { textModified: T1 }));
    const renamed = write(prev, 'a', ch => ({ ...ch, title: 'Jäällä', notes: 'Muista avain.', status: 'final' }));
    expect(stampEdits(prev, renamed, null, T2)).toBe(renamed);
    const other = { ...prev, title: 'Toinen nimi' };
    expect(stampEdits(prev, other, null, T2)).toBe(other);
    expect(stampEdits(prev, prev, null, T2)).toBe(prev);
  });

  test('the text of a chapter under another chapter is stamped too', () => {
    const prev = project(chapter('a'), chapter('b', { children: [chapter('scene-1', { type: 'scene' })] }));
    const next = write(prev, 'scene-1', ch => ({ ...ch, content: 'Lippaassa oli isän kirje.' }));
    const out = stampEdits(prev, next, null, T2);
    expect(findChapter(out.structure, 'scene-1').textModified).toBe(T2);
    expect(out.structure[1].textModified).toBeUndefined();          // the parent's own text did not change
    expect(out.structure[0]).toBe(prev.structure[0]);
  });

  test('a summary the author writes gets synopsisAt; white space alone does not', () => {
    const prev = project(chapter('a', { textModified: T1 }));
    const next = write(prev, 'a', ch => withOwnSummary(ch, 'Aino käy jäällä.'));
    const out = stampEdits(prev, next, null, T2);
    expect(out.structure[0]).toMatchObject({ synopsis: 'Aino käy jäällä.', synopsisAt: T2, textModified: T1 });
    expect(summaryState(out.structure[0])).toBe('fresh');

    const spaced = write(out, 'a', ch => withOwnSummary(ch, 'Aino käy jäällä. '));
    expect(stampEdits(out, spaced, null, T3).structure[0].synopsisAt).toBe(T2);
  });

  test('the Done-when of P1: a text edited after its summary was saved is stale', () => {
    let state = project(chapter('a'));
    const apply = (update, at) => { state = stampEdits(state, update(state), null, at); };
    apply(prev => write(prev, 'a', ch => ({ ...ch, content: 'Aino käveli jäälle.' })), T1);
    apply(prev => write(prev, 'a', ch => withOwnSummary(ch, 'Aino käy jäällä.')), T2);
    expect(summaryState(state.structure[0])).toBe('fresh');
    apply(prev => write(prev, 'a', ch => ({ ...ch, content: 'Aino käveli jäälle. Se petti.' })), T3);
    expect(summaryState(state.structure[0])).toBe('stale');
    // A new summary is fresh again
    apply(prev => write(prev, 'a', ch => withOwnSummary(ch, 'Aino putoaa jäihin.')), '2026-11-28T13:00:00.000Z');
    expect(summaryState(state.structure[0])).toBe('fresh');
  });

  test('a proposal gets the time it was given, and taking it into use keeps that time for the summary', () => {
    let state = project(chapter('a', { synopsis: 'Oma.', synopsisManual: 'Oma.', synopsisAt: T1, textModified: T1 }));
    const apply = (update, at) => { state = stampEdits(state, update(state), null, at); };

    // The request started at T2, the answer arrived at T3
    apply(prev => write(prev, 'a', ch => withProposal(ch, 'Koneen ehdotus.', T2)), T3);
    expect(state.structure[0]).toMatchObject({ synopsis: 'Oma.', synopsisAt: T1, synopsisAI: 'Koneen ehdotus.', synopsisAIAt: T2 });

    // The author edits the text, then takes the proposal into use: it is older than the text
    apply(prev => write(prev, 'a', ch => ({ ...ch, content: ch.content + ' Uusi kappale.' })), '2026-11-28T13:00:00.000Z');
    apply(prev => write(prev, 'a', acceptProposal), '2026-11-28T13:05:00.000Z');
    expect(state.structure[0]).toMatchObject({ synopsis: 'Koneen ehdotus.', synopsisAt: T2 });
    expect(summaryState(state.structure[0])).toBe('stale');
  });

  test('an AI summary written without a time of its own gets synopsisAIAt (Analysoi luku\'s writer)', () => {
    const prev = project(chapter('a', { synopsis: 'Oma.', synopsisManual: 'Oma.', synopsisAt: T1 }));
    const next = write(prev, 'a', ch => ({ ...ch, synopsisAI: 'Koneen tiivistelmä.', synopsis: 'Oma.' }));
    const out = stampEdits(prev, next, null, T2);
    expect(out.structure[0].synopsisAIAt).toBe(T2);
    expect(out.structure[0].synopsisAt).toBe(T1);                   // the summary in use did not change

    const none = project(chapter('b'));
    const silent = write(none, 'b', ch => ({ ...ch, synopsisAI: 'Koneen tiivistelmä.', synopsis: 'Koneen tiivistelmä.' }));
    expect(stampEdits(none, silent, null, T2).structure[0]).toMatchObject({ synopsisAt: T2, synopsisAIAt: T2 });
  });

  test('a dropped proposal leaves no time behind, and the summary in use keeps its own', () => {
    const prev = project(withProposal(chapter('a', { synopsis: 'Oma.', synopsisManual: 'Oma.', synopsisAt: T1 }), 'Ehdotus.', T2));
    const next = write(prev, 'a', rejectProposal);
    const out = stampEdits(prev, next, null, T3);
    expect(out.structure[0].synopsisAIAt).toBeUndefined();
    expect(out.structure[0].synopsisAt).toBe(T1);
  });

  test('an update that sets a time itself is left as it is: a restored tilannekuva brings its own', () => {
    const now = project(chapter('a', { content: 'Uusi teksti.', textModified: T3, synopsis: 'Oma.', synopsisAt: T2 }));
    // The tilannekuva was taken when the summary was fresh
    const kept = chapter('a', { content: 'Vanha teksti.', textModified: T1, synopsis: 'Oma.', synopsisAt: T2 });
    const restored = { ...now, structure: JSON.parse(JSON.stringify([kept])) };
    const out = stampEdits(now, restored, null, '2026-11-29T08:00:00.000Z');
    expect(out).toBe(restored);
    expect(summaryState(out.structure[0])).toBe('fresh');
  });

  test('a tilannekuva from before the times, over a chapter that has them, stays without: not known', () => {
    const now = project(chapter('a', { content: 'Uusi teksti.', textModified: T3, synopsis: 'Oma.', synopsisAt: T2 }));
    const restored = { ...now, structure: [chapter('a', { content: 'Vanha teksti.', synopsis: 'Vanha tiivistelmä.' })] };
    const out = stampEdits(now, restored, null, '2026-11-29T08:00:00.000Z');
    expect(out).toBe(restored);
    expect(summaryState(out.structure[0])).toBe('unknown');
  });

  test('another project is not compared with this one, also where a chapter id repeats', () => {
    const open = project(chapter('chapter-1', { content: '' }));
    const file = project(chapter('chapter-1', { content: 'Vanhan tiedoston teksti.', synopsis: 'Vanha tiivistelmä.' }));
    expect(stampEdits(open, file, { opened: true }, T2)).toBe(file);
    expect(summaryState(file.structure[0])).toBe('unknown');
    // Without the word the same update would look like a write of this project's chapter
    expect(stampEdits(open, file, null, T2).structure[0].textModified).toBe(T2);
  });

  test('a chapter that is new in the project, a moved one and a removed one get no time', () => {
    const prev = project(chapter('a'), chapter('b'));
    const added = { ...prev, structure: [...prev.structure, chapter('c', { content: 'Tuotu teksti.' })] };
    expect(stampEdits(prev, added, null, T2)).toBe(added);
    const moved = { ...prev, structure: [prev.structure[1], prev.structure[0]] };
    expect(stampEdits(prev, moved, null, T2)).toBe(moved);
    const removed = { ...prev, structure: [prev.structure[1]] };
    expect(stampEdits(prev, removed, null, T2)).toBe(removed);
  });

  test('a chapter found by its id after a reorder is still compared with itself', () => {
    const prev = project(chapter('a'), chapter('b'));
    const next = { ...prev, structure: [{ ...prev.structure[1], content: 'Toinen, muokattu.' }, prev.structure[0]] };
    const out = stampEdits(prev, next, null, T2);
    expect(out.structure[0]).toMatchObject({ id: 'b', textModified: T2 });
    expect(out.structure[1]).toBe(prev.structure[0]);
  });

  test('the editor\'s own second argument (a change list) is no reason to skip', () => {
    const prev = project(chapter('a'));
    const next = write(prev, 'a', ch => ({ ...ch, content: 'x' }));
    expect(stampEdits(prev, next, { chapterId: 'a', changes: [] }, T2).structure[0].textModified).toBe(T2);
  });

  test('a project without a chapter list, and a broken chapter, never stop the write', () => {
    expect(stampEdits(null, { structure: [] }, null, T1)).toEqual({ structure: [] });
    expect(stampEdits({ structure: [] }, null, null, T1)).toBeNull();
    const odd = { structure: 'ei lista' };
    expect(stampEdits(project(chapter('a')), odd, null, T1)).toBe(odd);
    const holes = { ...project(), structure: [null, 'x', chapter('a', { content: 'Muutettu.' })] };
    expect(stampEdits(project(chapter('a')), holes, null, T1).structure[2].textModified).toBe(T1);

    // A getter that throws: the update comes back as it is, with a line in the console
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const trap = { id: 'a', get content() { throw new Error('rikki'); } };
    const next = { structure: [trap] };
    expect(stampEdits(project(chapter('a')), next, null, T1)).toBe(next);
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });
});

describe('stampImported: a chapter that comes from outside', () => {
  test('its text and its summary are of the same moment, so the summary is fresh', () => {
    const doc = stampImported(chapter('tuotu', { synopsis: 'Åke löytää öljylampun.', synopsisManual: 'Åke löytää öljylampun.' }), new Date(T2));
    expect(doc).toMatchObject({ textModified: T2, synopsisAt: T2 });
    expect(summaryState(doc)).toBe('fresh');
  });

  test('no text, no time; no summary, no time', () => {
    const empty = chapter('tyhjä', { content: '  ' });
    expect(stampImported(empty, T2)).toBe(empty);
    const text = stampImported(chapter('teksti'), T2);
    expect(text.textModified).toBe(T2);
    expect(text.synopsisAt).toBeUndefined();
    expect(stampImported(null, T2)).toBeNull();
  });
});

// The P11 follow-up 1 (review C-08 of stages P1–P2: the split view's chapter list missed a chapter under another one)
describe('outlineNumbers', () => {
  const { outlineNumbers } = require('../../src/services/project/chapterTimes');
  test('top-level items by their place, children by their parent\'s number and their own place, in reading order', () => {
    const structure = [
      { id: 'a', title: 'Saapuminen' },
      { id: 'b', title: 'Talo', children: [{ id: 'b1', title: 'Kohtaus rannalla' }, { id: 'b2', title: 'Yö', children: [{ id: 'b21' }] }] },
      null,
      { id: 'c', title: 'Lähtö' }
    ];
    expect(outlineNumbers(structure).map(row => [row.chapter.id, row.number, row.depth])).toEqual([
      ['a', '1', 0], ['b', '2', 0], ['b1', '2.1', 1], ['b2', '2.2', 1], ['b21', '2.2.1', 2], ['c', '3', 0]
    ]);
    expect(outlineNumbers(undefined)).toEqual([]);
  });
});
