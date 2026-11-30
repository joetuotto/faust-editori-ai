/**
 * @jest-environment node
 */
// Margin marks follow the text (F1).
//
// A mark stores `position` and `length`, offsets into its chapter's text, and until this fix nothing moved them
// when the text changed: typing above a mark left its marker on the wrong line until the next check. The rule and
// the two ways a change is known (a precise change list, or the text before and after) are in
// src/editor/annotationMapping.js; followEdits is what the app's project setter runs on every update.
const M = require('../../src/editor/annotationMapping');

const TEXT = 'Aino astui laiturille. Asemalla ei ollut ketään. Hän nosti laukkunsa ja lähti kävelemään kohti kylää.';

const mark = (text, words, extra = {}) => {
  const position = text.indexOf(words);
  if (position === -1) throw new Error('not in the text: ' + words);
  return {
    id: extra.id || 'ann_' + words.replace(/\s+/g, '_'), type: 'user_note', position, length: words.length,
    content: 'Huomautus', priority: 'info', source: 'user', resolved: false, ...extra
  };
};
const point = (position, extra = {}) => ({ id: 'ann_point', type: 'user_note', position, length: 0, content: 'Kohta', ...extra });

// The text a list of changes gives
function apply(text, changes) {
  let out = '';
  let pos = 0;
  for (const change of changes) {
    out += text.slice(pos, change.from) + change.insert;
    pos = change.to;
  }
  return out + text.slice(pos);
}
const typed = (text, at, insert) => [{ from: typeof at === 'string' ? text.indexOf(at) : at, to: typeof at === 'string' ? text.indexOf(at) : at, insert }];
const deleted = (text, words) => [{ from: text.indexOf(words), to: text.indexOf(words) + words.length, insert: '' }];
const replaced = (text, words, insert) => [{ from: text.indexOf(words), to: text.indexOf(words) + words.length, insert }];
// What the mark covers in a text
const under = (text, m) => text.slice(m.position, m.position + m.length);

describe('a precise change list (CodeMirror\'s ChangeSet)', () => {
  test('text put in before a mark shifts it, and the mark stays on its words', () => {
    const marks = [mark(TEXT, 'laukkunsa')];
    const changes = typed(TEXT, 'Asemalla', 'Oli jo ilta. ');
    const [moved] = M.mapAnnotations(marks, changes);
    expect(moved.position).toBe(marks[0].position + 'Oli jo ilta. '.length);
    expect(moved.length).toBe('laukkunsa'.length);
    expect(under(apply(TEXT, changes), moved)).toBe('laukkunsa');
  });

  test('text typed exactly at the start of a mark goes before it', () => {
    const marks = [mark(TEXT, 'laukkunsa')];
    const changes = typed(TEXT, marks[0].position, 'raskaan ');
    const [moved] = M.mapAnnotations(marks, changes);
    expect(under(apply(TEXT, changes), moved)).toBe('laukkunsa');
    expect(moved.position).toBe(marks[0].position + 8);
  });

  test('text typed exactly at the end of a mark is not part of it', () => {
    const marks = [mark(TEXT, 'laukkunsa')];
    const changes = typed(TEXT, marks[0].position + marks[0].length, ' maasta');
    const moved = M.mapAnnotations(marks, changes);
    expect(moved).toBe(marks);                       // nothing moved: the same array
    expect(under(apply(TEXT, changes), moved[0])).toBe('laukkunsa');
  });

  test('text typed inside a mark is part of it', () => {
    const marks = [mark(TEXT, 'nosti laukkunsa')];
    const changes = typed(TEXT, 'laukkunsa', 'vanhan ');
    const [moved] = M.mapAnnotations(marks, changes);
    expect(moved.position).toBe(marks[0].position);
    expect(under(apply(TEXT, changes), moved)).toBe('nosti vanhan laukkunsa');
  });

  test('a point mark moves with the text that follows it', () => {
    const at = TEXT.indexOf('Hän');
    const marks = [point(at)];
    expect(M.mapAnnotations(marks, typed(TEXT, at, 'Sitten '))[0]).toMatchObject({ position: at + 7, length: 0 });
    expect(M.mapAnnotations(marks, typed(TEXT, 'Asemalla', 'Hiljaista. '))[0]).toMatchObject({ position: at + 11, length: 0 });
    expect(M.mapAnnotations(marks, typed(TEXT, 'nosti', 'hitaasti '))).toBe(marks);
  });

  test('a deletion before a mark shifts it back; inside it shortens it; over an end cuts that end', () => {
    const marks = [mark(TEXT, 'nosti laukkunsa')];
    const before = deleted(TEXT, 'Asemalla ei ollut ketään. ');
    expect(M.mapAnnotations(marks, before)[0]).toMatchObject({ position: marks[0].position - 26, length: 15 });

    const inside = deleted(TEXT, 'nosti ');           // the head of the mark
    expect(under(apply(TEXT, inside), M.mapAnnotations(marks, inside)[0])).toBe('laukkunsa');

    const overStart = deleted(TEXT, 'Hän nosti ');
    const a = M.mapAnnotations(marks, overStart)[0];
    expect(under(apply(TEXT, overStart), a)).toBe('laukkunsa');
    expect(a.position).toBe(TEXT.indexOf('Hän'));

    const overEnd = deleted(TEXT, 'laukkunsa ja ');
    const b = M.mapAnnotations(marks, overEnd)[0];
    expect(under(apply(TEXT, overEnd), b)).toBe('nosti ');
    expect(b.position).toBe(marks[0].position);
  });

  test('a mark whose text is deleted stays as a point at the place of the deletion', () => {
    const marks = [mark(TEXT, 'laukkunsa')];
    const exact = M.mapAnnotations(marks, deleted(TEXT, 'laukkunsa'));
    expect(exact).toHaveLength(1);
    expect(exact[0]).toMatchObject({ id: marks[0].id, position: marks[0].position, length: 0, content: 'Huomautus' });

    // A larger deletion: the point stands where the deleted passage began
    const sentence = M.mapAnnotations(marks, deleted(TEXT, 'Hän nosti laukkunsa ja lähti kävelemään kohti kylää.'));
    expect(sentence[0]).toMatchObject({ position: TEXT.indexOf('Hän'), length: 0 });

    // The passage around the mark replaced by one change: a point after the new text, with the text that follows it
    const rewrite = replaced(TEXT, 'Hän nosti laukkunsa ja lähti', 'Hän lähti');
    const moved = M.mapAnnotations(marks, rewrite)[0];
    expect(moved).toMatchObject({ position: TEXT.indexOf('Hän') + 'Hän lähti'.length, length: 0 });
    expect(apply(TEXT, rewrite).slice(moved.position)).toBe(' kävelemään kohti kylää.');
  });

  test('text that replaces the exact range of a mark takes its place under the mark', () => {
    const marks = [mark(TEXT, 'laukkunsa')];
    const changes = replaced(TEXT, 'laukkunsa', 'reppunsa');
    const [moved] = M.mapAnnotations(marks, changes);
    expect(moved.position).toBe(marks[0].position);
    expect(under(apply(TEXT, changes), moved)).toBe('reppunsa');
  });

  test('several changes at once (Hyväksy kaikki): every mark stays on its own words', () => {
    const marks = [mark(TEXT, 'laiturille'), mark(TEXT, 'ketään'), mark(TEXT, 'kylää')];
    const changes = [
      ...replaced(TEXT, 'Aino', 'Aino Lehto'),
      ...replaced(TEXT, 'Asemalla', 'Pienellä asemalla'),
      ...deleted(TEXT, 'ja lähti '),
      ...typed(TEXT, TEXT.length, ' Ilta pimeni.')
    ];
    const after = apply(TEXT, changes);
    const moved = M.mapAnnotations(marks, changes);
    expect(moved.map(m => under(after, m))).toEqual(['laiturille', 'ketään', 'kylää']);
    expect(moved.map(m => m.id)).toEqual(marks.map(m => m.id));
  });

  test('marks that do not move are the same objects, and nothing given is changed', () => {
    const marks = [mark(TEXT, 'Aino'), mark(TEXT, 'laukkunsa')];
    const frozen = JSON.stringify(marks);
    const moved = M.mapAnnotations(marks, typed(TEXT, 'Asemalla', 'Hiljaista. '));
    expect(moved).not.toBe(marks);
    expect(moved[0]).toBe(marks[0]);                 // stands before the change
    expect(moved[1]).not.toBe(marks[1]);
    expect(moved[1]).toMatchObject({ content: 'Huomautus', priority: 'info', resolved: false, type: 'user_note' });
    expect(JSON.stringify(marks)).toBe(frozen);
  });

  test('a mark without a usable place is left as it is; no list or no change gives the list back', () => {
    const odd = [{ id: 'a', content: 'ei paikkaa' }, { id: 'b', position: 'x', length: 2 }, null];
    expect(M.mapAnnotations(odd, typed(TEXT, 0, 'Luku. '))).toBe(odd);
    expect(M.mapAnnotations(undefined, typed(TEXT, 0, 'x'))).toBeUndefined();
    const marks = [mark(TEXT, 'Aino')];
    expect(M.mapAnnotations(marks, [])).toBe(marks);
    expect(M.mapAnnotations(marks, null)).toBe(marks);
    // A stored length that is no number counts as a point
    expect(M.mapAnnotations([{ id: 'c', position: 5 }], typed(TEXT, 0, 'abc'))[0]).toEqual({ id: 'c', position: 8, length: 0 });
  });
});

describe('changesFit: a change list is used only for the text it was made for', () => {
  test('the list of this text fits', () => {
    const changes = [...replaced(TEXT, 'Aino', 'Aino Lehto'), ...deleted(TEXT, 'ja lähti ')];
    expect(M.changesFit(changes, TEXT.length, apply(TEXT, changes).length)).toBe(true);
  });

  test('another length, a range outside the text, an unsorted list, a broken entry or no list do not', () => {
    const changes = typed(TEXT, 5, 'abc');
    expect(M.changesFit(changes, TEXT.length, TEXT.length + 2)).toBe(false);
    expect(M.changesFit([{ from: 0, to: TEXT.length + 1, insert: '' }], TEXT.length, 0)).toBe(false);
    expect(M.changesFit([{ from: 10, to: 12, insert: '' }, { from: 3, to: 4, insert: '' }], TEXT.length, TEXT.length - 3)).toBe(false);
    expect(M.changesFit([{ from: 3, to: 4 }], TEXT.length, TEXT.length - 1)).toBe(false);
    expect(M.changesFit([], TEXT.length, TEXT.length)).toBe(false);
    expect(M.changesFit(null, TEXT.length, TEXT.length)).toBe(false);
  });
});

describe('the text before and after (the fallback)', () => {
  test('one change above a mark moves it as the precise list does', () => {
    const marks = [mark(TEXT, 'laukkunsa')];
    const changes = typed(TEXT, 'Asemalla', 'Oli jo ilta. ');
    const after = apply(TEXT, changes);
    expect(M.mapAnnotationsBetween(marks, TEXT, after)).toEqual(M.mapAnnotations(marks, changes));
  });

  test('a deleted mark stays as a point; equal texts give the same list', () => {
    const marks = [mark(TEXT, 'laukkunsa')];
    const after = apply(TEXT, deleted(TEXT, 'Hän nosti laukkunsa ja lähti kävelemään kohti kylää.'));
    expect(M.mapAnnotationsBetween(marks, TEXT, after)[0]).toMatchObject({ position: TEXT.indexOf('Hän'), length: 0 });
    expect(M.mapAnnotationsBetween(marks, TEXT, TEXT)).toBe(marks);
    expect(M.mapAnnotationsBetween(marks, TEXT, TEXT.slice())).toBe(marks);
  });

  test('a mark inside a passage that got markers at both ends stays on its words (Lihavoi)', () => {
    const marks = [mark(TEXT, 'ketään')];
    const after = TEXT.replace('Asemalla ei ollut ketään.', '**Asemalla ei ollut ketään.**');
    const [moved] = M.mapAnnotationsBetween(marks, TEXT, after);
    expect(under(after, moved)).toBe('ketään');
  });

  test('a mark between two replaced words stays on its words (a replace without its list)', () => {
    const text = 'Liisa katsoi merta. Majakka vilkkui. Liisa sulki oven.';
    const marks = [mark(text, 'Majakka vilkkui'), mark(text, 'oven')];
    const after = text.replace(/Liisa/g, 'Annaliisa');
    const moved = M.mapAnnotationsBetween(marks, text, after);
    expect(moved.map(m => under(after, m))).toEqual(['Majakka vilkkui', 'oven']);
  });

  test('line starts changed on several lines (Otsikko, Luettelo): the marks stay on their lines', () => {
    const text = 'Ensimmäinen kohta\nToinen kohta\nKolmas kohta';
    const marks = [mark(text, 'Toinen'), mark(text, 'Kolmas kohta')];
    const after = text.split('\n').map(line => '- ' + line).join('\n');
    const moved = M.mapAnnotationsBetween(marks, text, after);
    expect(moved.map(m => under(after, m))).toEqual(['Toinen', 'Kolmas kohta']);
  });

  test('a text written anew keeps every mark, inside the new text', () => {
    const marks = [mark(TEXT, 'Aino'), mark(TEXT, 'ketään'), mark(TEXT, 'kylää')];
    const after = 'Juna pysähtyi. Kukaan ei ollut vastassa, ja ilta oli jo pimeä.';
    const moved = M.mapAnnotationsBetween(marks, TEXT, after);
    expect(moved).toHaveLength(3);
    for (const m of moved) {
      expect(m.position).toBeGreaterThanOrEqual(0);
      expect(m.position + m.length).toBeLessThanOrEqual(after.length);
    }
    expect(moved.map(m => m.id)).toEqual(marks.map(m => m.id));
  });
});

describe('followEdits: the project after an update', () => {
  const chapter = (id, content, annotations) => ({ id, title: id, content, wordCount: 1, annotations });
  const projectOf = (...structure) => ({ title: 'Talo mäellä', structure, bookmarks: [] });
  const write = (project, id, content) => ({
    ...project,
    structure: project.structure.map(ch => (ch.id === id ? { ...ch, content } : ch))
  });

  test('an update that changed a chapter\'s text and left its marks moves them; the rest is untouched', () => {
    const marks = [mark(TEXT, 'laukkunsa')];
    const prev = projectOf(chapter('a', TEXT, marks), chapter('b', 'Toinen luku.', [point(3)]));
    const next = write(prev, 'a', 'Oli jo ilta. ' + TEXT);
    const frozen = JSON.stringify(next);

    const out = M.followEdits(prev, next);
    expect(out).not.toBe(next);
    expect(JSON.stringify(next)).toBe(frozen);                    // the update's own object is not changed
    expect(out.structure[0].content).toBe('Oli jo ilta. ' + TEXT);
    expect(under(out.structure[0].content, out.structure[0].annotations[0])).toBe('laukkunsa');
    expect(out.structure[1]).toBe(prev.structure[1]);
    expect(out.title).toBe('Talo mäellä');
    expect(marks[0].position).toBe(TEXT.indexOf('laukkunsa'));    // the state before is not changed either
  });

  test('the writer\'s precise change list is used when it fits the two texts', () => {
    // "ei " typed in front of the first of three: the text alone cannot tell which "ei" is new
    const text = 'Voi ei ei ei, Aino sanoi.';
    const marks = [{ id: 'm', position: 7, length: 2, content: 'toinen ei' }];
    const prev = projectOf(chapter('a', text, marks));
    const changes = [{ from: 4, to: 4, insert: 'ei ' }];
    const next = write(prev, 'a', apply(text, changes));

    expect(M.followEdits(prev, next, { chapterId: 'a', changes }).structure[0].annotations[0].position).toBe(10);
    // Without the list the common start reaches past the mark: the mark keeps its offset
    expect(M.followEdits(prev, next).structure[0].annotations).toBe(marks);
    // The list of another chapter is not this chapter's
    expect(M.followEdits(prev, next, { chapterId: 'b', changes }).structure[0].annotations).toBe(marks);
  });

  test('a change list that was made for another text is not used: the two texts decide', () => {
    const marks = [mark(TEXT, 'laukkunsa')];
    const prev = projectOf(chapter('a', TEXT, marks));
    const next = write(prev, 'a', 'Oli jo ilta. ' + TEXT);
    const stale = [{ from: 0, to: 0, insert: 'x' }];              // one character, not thirteen
    const out = M.followEdits(prev, next, { chapterId: 'a', changes: stale });
    expect(under(out.structure[0].content, out.structure[0].annotations[0])).toBe('laukkunsa');
  });

  test('marks the update set itself are kept as they are (a tilannekuva, a new or removed mark)', () => {
    const marks = [mark(TEXT, 'laukkunsa')];
    const prev = projectOf(chapter('a', TEXT, marks));
    const own = [{ ...marks[0], position: 2 }];
    const snapshot = { ...prev, structure: [{ ...prev.structure[0], content: 'Vanha teksti. ' + TEXT, annotations: own }] };
    expect(M.followEdits(prev, snapshot)).toBe(snapshot);

    const none = { ...prev, structure: [{ ...prev.structure[0], content: 'Aivan muuta.', annotations: [] }] };
    expect(M.followEdits(prev, none)).toBe(none);
  });

  test('a chapter that is new, and a project without a changed text, come back as they are', () => {
    const marks = [mark(TEXT, 'laukkunsa')];
    const prev = projectOf(chapter('a', TEXT, marks));
    const imported = { ...prev, structure: [chapter('tuotu', 'Tuotu luku.', [])] };
    expect(M.followEdits(prev, imported)).toBe(imported);

    const renamed = { ...prev, structure: prev.structure.map(ch => ({ ...ch, title: 'Saapuminen' })) };
    expect(M.followEdits(prev, renamed)).toBe(renamed);
    const other = { ...prev, title: 'Uusi nimi' };
    expect(M.followEdits(prev, other)).toBe(other);
    expect(M.followEdits(prev, prev)).toBe(prev);
    expect(M.followEdits(null, prev)).toBe(prev);
  });

  test('a chapter without marks costs nothing: the update comes back as it is', () => {
    const prev = projectOf(chapter('a', TEXT, []), chapter('b', TEXT, undefined));
    const next = write(write(prev, 'a', TEXT + ' Lisää.'), 'b', TEXT + ' Lisää.');
    expect(M.followEdits(prev, next)).toBe(next);
  });

  test('a mark that cannot be read never stops the write of the text', () => {
    const broken = { id: 'x', get position() { throw new Error('rikki'); }, length: 2 };
    const prev = projectOf(chapter('a', TEXT, [broken]));
    const next = write(prev, 'a', 'Yö. ' + TEXT);
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    expect(M.followEdits(prev, next)).toBe(next);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  // Long-manuscript stage P1: a file made elsewhere may hold chapters under a chapter (children)
  test('the marks and bookmarks of a chapter under another chapter follow its text', () => {
    const marks = [mark(TEXT, 'laukkunsa')];
    const scene = chapter('scene-1', TEXT, marks);
    const parentMarks = [point(3)];
    const prev = { ...projectOf(chapter('a', 'Eka luku.', []), { ...chapter('b', 'Toinen luku.', parentMarks), children: [scene] }),
      bookmarks: [{ id: 'k1', chapterId: 'scene-1', position: TEXT.indexOf('laukkunsa') }, { id: 'k2', chapterId: 'b', position: 3 }] };
    const changes = [{ from: 0, to: 0, insert: 'Oli jo ilta. ' }];
    const next = {
      ...prev,
      structure: [prev.structure[0], { ...prev.structure[1], children: [{ ...scene, content: 'Oli jo ilta. ' + TEXT }] }]
    };

    const out = M.followEdits(prev, next, { chapterId: 'scene-1', changes });
    const moved = out.structure[1].children[0];
    expect(under(moved.content, moved.annotations[0])).toBe('laukkunsa');
    expect(moved.content.slice(out.bookmarks[0].position).startsWith('laukkunsa')).toBe(true);
    // The parent's own marks and bookmark, and the other chapter, are the same objects
    expect(out.structure[1].annotations).toBe(parentMarks);
    expect(out.bookmarks[1]).toBe(prev.bookmarks[1]);
    expect(out.structure[0]).toBe(prev.structure[0]);
    expect(marks[0].position).toBe(TEXT.indexOf('laukkunsa'));     // the state before is not changed

    // Without the change list the two texts decide, as for a top-level chapter
    const plain = M.followEdits(prev, next);
    expect(under(plain.structure[1].children[0].content, plain.structure[1].children[0].annotations[0])).toBe('laukkunsa');
    // A nested chapter whose text did not change costs nothing
    const renamed = { ...prev, structure: [prev.structure[0], { ...prev.structure[1], children: [{ ...scene, title: 'Ranta' }] }] };
    expect(M.followEdits(prev, renamed)).toBe(renamed);
  });

  test('chapters that changed places are found by their id', () => {
    const marks = [mark(TEXT, 'laukkunsa')];
    const prev = projectOf(chapter('a', 'Eka luku.', [point(2)]), chapter('b', TEXT, marks));
    const next = { ...prev, structure: [{ ...prev.structure[1], content: 'Yö. ' + TEXT }, prev.structure[0]] };
    const out = M.followEdits(prev, next);
    expect(under(out.structure[0].content, out.structure[0].annotations[0])).toBe('laukkunsa');
    expect(out.structure[1]).toBe(prev.structure[0]);
  });

  test('an undo puts the marks that were there back where they stood; a mark made since is mapped', () => {
    const before = [mark(TEXT, 'laukkunsa', { id: 'old' })];
    // After the step (the sentence with the mark was deleted) the old mark is a point, and a note was added
    const cut = apply(TEXT, deleted(TEXT, 'Hän nosti laukkunsa ja lähti kävelemään kohti kylää.'));
    const now = [
      { ...before[0], position: TEXT.indexOf('Hän'), length: 0, resolved: true },
      mark(cut, 'ketään', { id: 'new' })
    ];
    const prev = projectOf(chapter('a', cut, now));
    const next = write(prev, 'a', TEXT);                          // the undo writes the old text

    const out = M.followEdits(prev, next, { chapterId: 'a', restore: () => before });
    const [old, added] = out.structure[0].annotations;
    expect(under(TEXT, old)).toBe('laukkunsa');                   // back on its words, with its length
    expect(old.resolved).toBe(true);                              // what else changed on the mark stays
    expect(under(TEXT, added)).toBe('ketään');
    expect(out.structure[0].annotations).toHaveLength(2);         // a mark removed since would not come back

    // Without the stored places the point can only follow the text
    const mapped = M.followEdits(prev, next).structure[0].annotations[0];
    expect(mapped.length).toBe(0);
  });
});

// Bookmarks follow the text too. A bookmark is { id, chapterId, position } in the project's one list
// (project.bookmarks): a place in a chapter's text, with no length. Before this, nothing moved it when the text
// changed: a paragraph typed above a bookmark left it pointing at other words.
describe('followEdits: bookmarks follow the text of their chapter', () => {
  const chapter = (id, content, annotations) => ({ id, title: id, content, wordCount: 1, annotations });
  const bookmark = (id, chapterId, text, words, extra = {}) => {
    const position = typeof words === 'number' ? words : text.indexOf(words);
    if (position === -1) throw new Error('not in the text: ' + words);
    return { id, chapterId, chapterTitle: chapterId, position, name: 'Kirjanmerkki ' + id, context: '', color: '#d4af37', created: '2026-11-27T08:00:00.000Z', ...extra };
  };
  const projectOf = (bookmarks, ...structure) => ({ title: 'Talo mäellä', structure, bookmarks });
  const write = (project, id, content) => ({
    ...project,
    structure: project.structure.map(ch => (ch.id === id ? { ...ch, content } : ch))
  });
  // The text that follows a bookmark
  const after = (text, b, length = 9) => text.slice(b.position, b.position + length);

  test('text put in above a bookmark shifts it; a bookmark above the change and one of another chapter stay', () => {
    const bookmarks = [
      bookmark('late', 'a', TEXT, 'laukkunsa'),
      bookmark('early', 'a', TEXT, 'astui'),
      bookmark('other', 'b', 'Toinen luku alkaa tästä.', 'alkaa')
    ];
    const prev = projectOf(bookmarks, chapter('a', TEXT), chapter('b', 'Toinen luku alkaa tästä.'));
    const at = TEXT.indexOf('Asemalla');
    const changes = [{ from: at, to: at, insert: 'Oli jo ilta.\n\n' }];
    const next = write(prev, 'a', apply(TEXT, changes));
    const frozen = JSON.stringify(next);

    const out = M.followEdits(prev, next, { chapterId: 'a', changes });
    expect(JSON.stringify(next)).toBe(frozen);                    // the update's own object is not changed
    expect(after(out.structure[0].content, out.bookmarks[0])).toBe('laukkunsa');
    expect(out.bookmarks[0].position).toBe(bookmarks[0].position + 14);
    expect(out.bookmarks[1]).toBe(bookmarks[1]);                  // not moved: the same object
    expect(out.bookmarks[2]).toBe(bookmarks[2]);
    expect(out.structure).toBe(next.structure);                   // no margin marks here: the chapters are as written
    expect(bookmarks[0].position).toBe(TEXT.indexOf('laukkunsa')); // the state before is not changed
    // A bookmark stays what it was: a place, with no length of a margin mark put on it
    expect(Object.keys(out.bookmarks[0]).sort()).toEqual(Object.keys(bookmarks[0]).sort());
  });

  test('without a change list the two texts decide, and the bookmark stays on its words', () => {
    const bookmarks = [bookmark('one', 'a', TEXT, 'laukkunsa')];
    const prev = projectOf(bookmarks, chapter('a', TEXT));
    const next = write(prev, 'a', TEXT.replace('Asemalla ei ollut ketään.', '**Asemalla ei ollut ketään.**').replace('Aino', 'Aino Lehto'));
    const out = M.followEdits(prev, next);
    expect(after(out.structure[0].content, out.bookmarks[0])).toBe('laukkunsa');
  });

  test('a bookmark stands in front of the text that follows it: text typed at its place goes before it', () => {
    const bookmarks = [bookmark('one', 'a', TEXT, 'Hän nosti')];
    const prev = projectOf(bookmarks, chapter('a', TEXT));
    const changes = typed(TEXT, 'Hän nosti', 'Kello löi. ');
    const out = M.followEdits(prev, write(prev, 'a', apply(TEXT, changes)), { chapterId: 'a', changes });
    expect(after(out.structure[0].content, out.bookmarks[0])).toBe('Hän nosti');
  });

  test('a bookmark whose surroundings are deleted stays at the place of the deletion, and is never dropped', () => {
    const bookmarks = [bookmark('one', 'a', TEXT, 'laukkunsa'), bookmark('end', 'a', TEXT, TEXT.length)];
    const prev = projectOf(bookmarks, chapter('a', TEXT));
    const changes = deleted(TEXT, ' Hän nosti laukkunsa ja lähti kävelemään kohti kylää.');
    const cut = apply(TEXT, changes);
    const out = M.followEdits(prev, write(prev, 'a', cut), { chapterId: 'a', changes });
    expect(out.bookmarks).toHaveLength(2);
    expect(out.bookmarks[0].position).toBe(cut.length);
    expect(out.bookmarks[1].position).toBe(cut.length);           // the end of the text is still the end

    // The whole text deleted: every bookmark is at the start
    const empty = M.followEdits(prev, write(prev, 'a', ''));
    expect(empty.bookmarks.map(b => b.position)).toEqual([0, 0]);
  });

  test('a list the update set itself is kept as it is (a new or removed bookmark, another project)', () => {
    const bookmarks = [bookmark('one', 'a', TEXT, 'laukkunsa')];
    const prev = projectOf(bookmarks, chapter('a', TEXT));
    const own = [{ ...bookmarks[0] }, bookmark('two', 'a', TEXT, 'ketään')];
    const next = { ...write(prev, 'a', 'Yö. ' + TEXT), bookmarks: own };
    expect(M.followEdits(prev, next)).toBe(next);
  });

  test('margin marks and bookmarks of the same chapter move in the same pass', () => {
    const marks = [mark(TEXT, 'ketään')];
    const bookmarks = [bookmark('one', 'a', TEXT, 'laukkunsa')];
    const prev = projectOf(bookmarks, chapter('a', TEXT, marks));
    const out = M.followEdits(prev, write(prev, 'a', 'Oli jo ilta. ' + TEXT));
    expect(under(out.structure[0].content, out.structure[0].annotations[0])).toBe('ketään');
    expect(after(out.structure[0].content, out.bookmarks[0])).toBe('laukkunsa');
  });

  test('a restored tilannekuva (every chapter written anew, by id) keeps the bookmarks on their words', () => {
    const second = 'Toinen luku alkaa tästä. Sade oli lakannut.';
    const bookmarks = [bookmark('one', 'a', TEXT, 'laukkunsa'), bookmark('two', 'b', second, 'Sade')];
    const prev = projectOf(bookmarks, chapter('a', TEXT, [mark(TEXT, 'ketään')]), chapter('b', second));
    // The older state: the first chapter lacked its first sentence, the second had one more in front
    const older = [
      chapter('a', TEXT.replace('Aino astui laiturille. ', ''), []),
      chapter('b', 'Aamu valkeni. ' + second)
    ];
    const out = M.followEdits(prev, { ...prev, structure: JSON.parse(JSON.stringify(older)) });
    expect(after(out.structure[0].content, out.bookmarks[0])).toBe('laukkunsa');
    expect(after(out.structure[1].content, out.bookmarks[1], 4)).toBe('Sade');
    expect(out.structure[0].annotations).toEqual([]);             // the tilannekuva's own marks are kept
  });

  test('a deleted chapter, a moved chapter and an update that wrote no text leave the bookmarks as they are', () => {
    const bookmarks = [bookmark('one', 'a', TEXT, 'laukkunsa'), bookmark('two', 'b', 'Toinen luku.', 'luku')];
    const prev = projectOf(bookmarks, chapter('a', TEXT), chapter('b', 'Toinen luku.'));
    const removed = { ...prev, structure: [prev.structure[1]] };
    expect(M.followEdits(prev, removed)).toBe(removed);
    const swapped = { ...prev, structure: [prev.structure[1], prev.structure[0]] };
    expect(M.followEdits(prev, swapped)).toBe(swapped);
    const renamed = { ...prev, structure: [{ ...prev.structure[0], title: 'Asema' }, prev.structure[1]] };
    expect(M.followEdits(prev, renamed)).toBe(renamed);
    // Moved and written in the same update: found by its id
    const both = { ...prev, structure: [prev.structure[1], { ...prev.structure[0], content: 'Yö. ' + TEXT }] };
    expect(after(both.structure[1].content, M.followEdits(prev, both).bookmarks[0])).toBe('laukkunsa');
  });

  test('an undo puts the bookmarks that were there back where they stood; one made since is mapped', () => {
    const before = [bookmark('old', 'a', TEXT, 'laukkunsa'), bookmark('other', 'b', 'Toinen luku.', 'luku')];
    const sentence = 'Hän nosti laukkunsa ja lähti kävelemään kohti kylää.';
    const cut = apply(TEXT, deleted(TEXT, sentence));
    // After the step the old bookmark is at the place of the deletion, and one was added
    const now = [{ ...before[0], position: TEXT.indexOf('Hän') }, before[1], bookmark('new', 'a', cut, 'ketään')];
    const prev = projectOf(now, chapter('a', cut), chapter('b', 'Toinen luku.'));
    const next = write(prev, 'a', TEXT);                          // the undo writes the old text

    const out = M.followEdits(prev, next, { chapterId: 'a', restoreBookmarks: () => before });
    expect(after(TEXT, out.bookmarks[0])).toBe('laukkunsa');      // back in front of its word
    expect(out.bookmarks[1]).toBe(before[1]);                     // another chapter's bookmark is not touched
    expect(after(TEXT, out.bookmarks[2], 6)).toBe('ketään');
    expect(out.bookmarks).toHaveLength(3);

    // Without the noted places it can only follow the text: the sentence comes back in front of it
    const mapped = M.followEdits(prev, next).bookmarks[0];
    expect(mapped.position).toBe(TEXT.length);
  });

  test('a bookmark that cannot be read never stops the write, and one without a place is left alone', () => {
    const odd = [null, { id: 'x', chapterId: 'a' }, bookmark('one', 'a', TEXT, 'laukkunsa')];
    const prev = projectOf(odd, chapter('a', TEXT));
    const out = M.followEdits(prev, write(prev, 'a', 'Yö. ' + TEXT));
    expect(out.structure[0].content).toBe('Yö. ' + TEXT);
    expect(out.bookmarks[0]).toBeNull();
    expect(out.bookmarks[1]).toBe(odd[1]);
    expect(after(out.structure[0].content, out.bookmarks[2])).toBe('laukkunsa');
  });

  test('a project without bookmarks costs nothing', () => {
    const prev = projectOf([], chapter('a', TEXT));
    const next = write(prev, 'a', 'Yö. ' + TEXT);
    expect(M.followEdits(prev, next)).toBe(next);
    const none = { title: 'x', structure: [chapter('a', TEXT)] };
    const wrote = write(none, 'a', 'Yö. ' + TEXT);
    expect(M.followEdits(none, wrote)).toBe(wrote);
  });
});

// The entries of Jatkuvuuskirja follow the text in the same pass (long-manuscript stage P4). An entry is
// { id, quote, from, to, located, status, … } in chapter.ledger: the mapper says where its passage went, and the
// passage must still read the entry's quote. An entry whose quote was changed or deleted loses its place
// (Lähde muuttunut) and keeps its status; when the words come back, so does the place.
describe('followEdits: the entries of Jatkuvuuskirja follow the text of their chapter', () => {
  const LUKU = 'Marketta Lind odotti kuistilla. Hän oli täyttänyt keväällä seitsemänkymmentäyksi, mutta harmaat silmät olivat yhtä terävät kuin ennen. Varissaareen on satamasta neljä kilometriä.';
  const AGE = 'Hän oli täyttänyt keväällä seitsemänkymmentäyksi';
  const EYES = 'harmaat silmät olivat yhtä terävät kuin ennen';
  const DISTANCE = 'Varissaareen on satamasta neljä kilometriä';
  const entry = (id, text, quote, extra = {}) => ({
    id, kind: 'fact', subject: 'Marketta Lind', subjectId: null, text: 'Kirjaus ' + id, quote,
    from: text.indexOf(quote), to: text.indexOf(quote) + quote.length, located: true, status: 'confirmed',
    resolved: false, resolvedIn: null, note: '', createdAt: '2026-11-28T10:00:00.000Z', statusAt: '2026-11-28T10:00:00.000Z',
    source: 'model', model: 'malli', logId: null, ...extra
  });
  const three = () => [entry('age', LUKU, AGE), entry('eyes', LUKU, EYES, { status: 'proposed', statusAt: null }), entry('km', LUKU, DISTANCE)];
  const chapter = (id, content, ledger, extra = {}) => ({ id, title: id, content, wordCount: 1, ledger, ...extra });
  const projectOf = (...structure) => ({ title: 'Testikirja', structure });
  const write = (project, id, content) => ({
    ...project,
    structure: project.structure.map(ch => (ch.id === id ? { ...ch, content } : ch))
  });
  const reads = (text, item) => text.slice(item.from, item.to);

  test('text typed above the entries shifts them all, by the editor\'s own change list', () => {
    const ledger = three();
    const prev = projectOf(chapter('a', LUKU, ledger));
    const changes = typed(LUKU, 0, 'Oli syyskuu. ');
    const text = apply(LUKU, changes);
    const next = write(prev, 'a', text);
    const out = M.followEdits(prev, next, { chapterId: 'a', changes });
    expect(out.structure[0].content).toBe(text);
    for (const item of out.structure[0].ledger) {
      expect(item.located).toBe(true);
      expect(reads(text, item)).toBe(item.quote);
    }
    expect(ledger[0].from).toBe(LUKU.indexOf(AGE));               // the state before is not changed
    expect(next.structure[0].ledger).toBe(ledger);                // nor the update's own object
  });

  test('an edit inside one quote flags exactly that entry; the entries above and below keep their places and are told apart', () => {
    const ledger = three();
    const prev = projectOf(chapter('a', LUKU, ledger));
    const changes = replaced(LUKU, 'harmaat', 'siniset');
    const text = apply(LUKU, changes);
    const out = M.followEdits(prev, write(prev, 'a', text), { chapterId: 'a', changes });
    const [age, eyes, km] = out.structure[0].ledger;
    expect(age).toBe(ledger[0]);                                  // above the edit: the very same object
    expect(eyes).toMatchObject({ id: 'eyes', located: false, from: null, to: null, quote: EYES, status: 'proposed' });
    expect(km.located).toBe(true);
    expect(reads(text, km)).toBe(DISTANCE);
  });

  test('a word typed inside a quote, and a word deleted from it, flag the entry; typing at its edges does not', () => {
    const prev = projectOf(chapter('a', LUKU, three()));
    const inside = typed(LUKU, 'keväällä', 'jo ');
    const cut = deleted(LUKU, 'keväällä ');
    for (const changes of [inside, cut]) {
      const out = M.followEdits(prev, write(prev, 'a', apply(LUKU, changes)), { chapterId: 'a', changes });
      expect(out.structure[0].ledger.map(item => item.located)).toEqual([false, true, true]);
    }
    const start = typed(LUKU, AGE, 'Niin: ');
    const end = typed(LUKU, LUKU.indexOf(AGE) + AGE.length, ' vuotta');
    for (const changes of [start, end]) {
      const text = apply(LUKU, changes);
      const out = M.followEdits(prev, write(prev, 'a', text), { chapterId: 'a', changes });
      expect(out.structure[0].ledger.map(item => item.located)).toEqual([true, true, true]);
      expect(reads(text, out.structure[0].ledger[0])).toBe(AGE);
    }
  });

  test('an undo brings the words back, and the entry has its place and its status again', () => {
    const prev = projectOf(chapter('a', LUKU, three()));
    const changes = replaced(LUKU, 'seitsemänkymmentäyksi', 'kahdeksankymmentä');
    const edited = M.followEdits(prev, write(prev, 'a', apply(LUKU, changes)), { chapterId: 'a', changes });
    expect(edited.structure[0].ledger[0]).toMatchObject({ located: false, status: 'confirmed' });

    const back = [{ from: changes[0].from, to: changes[0].from + 'kahdeksankymmentä'.length, insert: 'seitsemänkymmentäyksi' }];
    const undone = M.followEdits(edited, write(edited, 'a', LUKU), { chapterId: 'a', changes: back });
    expect(undone.structure[0].ledger.map(item => [item.id, item.located, item.status])).toEqual([
      ['age', true, 'confirmed'], ['eyes', true, 'proposed'], ['km', true, 'confirmed']
    ]);
    for (const item of undone.structure[0].ledger) expect(reads(LUKU, item)).toBe(item.quote);
  });

  test('without a change list the two texts decide (Korvaa kaikki, an accepted suggestion): the same entries are flagged', () => {
    const prev = projectOf(chapter('a', LUKU, three()));
    const text = 'Oli syyskuu. ' + LUKU.replace('neljä kilometriä', 'viisi kilometriä');
    const out = M.followEdits(prev, write(prev, 'a', text));
    const [age, eyes, km] = out.structure[0].ledger;
    expect(reads(text, age)).toBe(AGE);
    expect(reads(text, eyes)).toBe(EYES);
    expect(km).toMatchObject({ located: false, from: null, to: null, status: 'confirmed' });
  });

  test('a passage cut from its place and put back elsewhere is found again by its words', () => {
    const prev = projectOf(chapter('a', LUKU, three()));
    const sentence = ' Varissaareen on satamasta neljä kilometriä.';
    const cut = deleted(LUKU, sentence);
    const without = apply(LUKU, cut);
    const gone = M.followEdits(prev, write(prev, 'a', without), { chapterId: 'a', changes: cut });
    expect(gone.structure[0].ledger[2]).toMatchObject({ located: false });

    const paste = typed(without, without.indexOf(' Hän oli'), sentence);
    const moved = apply(without, paste);
    const out = M.followEdits(gone, write(gone, 'a', moved), { chapterId: 'a', changes: paste });
    expect(out.structure[0].ledger[2].located).toBe(true);
    expect(reads(moved, out.structure[0].ledger[2])).toBe(DISTANCE);
    for (const item of out.structure[0].ledger) expect(reads(moved, item)).toBe(item.quote);
  });

  test('a dash changed inside a quote (Tarkista typografia) keeps the entry on its passage, in the new words', () => {
    const text = 'Aamu. - En kerro kenellekään, Pekka sanoi. Ilta.';
    const quote = '- En kerro kenellekään, Pekka sanoi.';
    const prev = projectOf(chapter('a', text, [entry('lupaus', text, quote, { kind: 'promise' })]));
    const changes = replaced(text, '- En', '– En');
    const fixed = apply(text, changes);
    const out = M.followEdits(prev, write(prev, 'a', fixed), { chapterId: 'a', changes });
    expect(out.structure[0].ledger[0]).toMatchObject({ located: true, quote: '– En kerro kenellekään, Pekka sanoi.' });
    expect(reads(fixed, out.structure[0].ledger[0])).toBe('– En kerro kenellekään, Pekka sanoi.');
  });

  // Review of stage P4, C-01: the entry's own passage is edited while the same words stand elsewhere in the chapter
  describe('a quote whose words stand in the chapter twice', () => {
    const TWICE = 'Bussi lähti puoli kymmenen. Pekka tuli vasta puoli kymmenen jälkeen, ja Marketta odotti kuistilla.';
    const Q = 'puoli kymmenen';
    const first = TWICE.indexOf(Q);
    const second = TWICE.indexOf(Q, first + 1);
    const onSecond = () => [entry('aika', TWICE, Q, { kind: 'time', from: second, to: second + Q.length, source: 'author' })];
    const step = (state, content, edit) => M.followEdits(state, write(state, 'a', content), { chapterId: 'a', ...edit });

    test('editing the entry\'s own passage flags it and does not move it to the other one; an undo brings it back to its own', () => {
      const prev = projectOf(chapter('a', TWICE, onSecond()));
      const changes = [{ from: second, to: second + Q.length, insert: 'puoli yksitoista' }];
      const text = apply(TWICE, changes);
      const edited = step(prev, text, { changes });
      expect(edited.structure[0].ledger[0]).toMatchObject({ located: false, from: null, to: null, status: 'confirmed', quote: Q });

      // A keystroke somewhere else: the words that stand in the first sentence are still not the entry's, and the
      // place the entry remembers moves with the text
      const more = step(edited, 'A' + text, { changes: [{ from: 0, to: 0, insert: 'A' }] });
      expect(more.structure[0].ledger[0]).toMatchObject({
        located: false, from: null, to: null, quote: Q, wasFrom: second + 1, wasTo: second + 1 + 'puoli yksitoista'.length
      });

      // Kumoa: the original text in one write, without a change list
      const undone = step(edited, TWICE, { changes: null });
      expect(undone.structure[0].ledger[0]).toMatchObject({ located: true, from: second, to: second + Q.length, status: 'confirmed' });
    });

    test('letter by letter: the entry is flagged from the first letter and has its place when the last one is back', () => {
      let state = projectOf(chapter('a', TWICE, onSecond()));
      const cut = second + Q.length - 1;                        // the last n of "kymmenen"
      state = step(state, TWICE.slice(0, cut) + TWICE.slice(cut + 1), { changes: [{ from: cut, to: cut + 1, insert: '' }] });
      expect(state.structure[0].ledger[0].located).toBe(false);
      state = step(state, TWICE, { changes: [{ from: cut, to: cut, insert: 'n' }] });
      expect(state.structure[0].ledger[0]).toMatchObject({ located: true, from: second, to: second + Q.length });
    });

    test('editing the other passage leaves the entry on its own', () => {
      const prev = projectOf(chapter('a', TWICE, onSecond()));
      const changes = [{ from: first, to: first + Q.length, insert: 'kymmeneltä' }];
      const text = apply(TWICE, changes);
      const out = step(prev, text, { changes });
      expect(out.structure[0].ledger[0].located).toBe(true);
      expect(reads(text, out.structure[0].ledger[0])).toBe(Q);
      expect(out.structure[0].ledger[0].from).toBe(text.lastIndexOf(Q));
    });

    test('both passages deleted and put back in one step: the undo\'s note gives the entry its own place', () => {
      const prev = projectOf(chapter('a', TWICE, onSecond()));
      const from = TWICE.indexOf('puoli');
      const changes = [{ from, to: TWICE.length, insert: '' }];
      const gone = step(prev, apply(TWICE, changes), { changes });
      expect(gone.structure[0].ledger[0].located).toBe(false);
      // Without the note the two places cannot be told apart, and the entry stays flagged
      expect(step(gone, TWICE, { changes: null }).structure[0].ledger[0].located).toBe(false);
      const noted = prev.structure[0].ledger;
      const undone = step(gone, TWICE, { changes: null, restoreLedger: () => noted });
      expect(undone.structure[0].ledger[0]).toMatchObject({ located: true, from: second, to: second + Q.length });
      expect(noted[0].from).toBe(second);                         // the note is not changed
    });
  });

  // Carried from the review of stage P4 (N-1), as it was seen in the app: the entry on the second "puoli kymmenen"
  // flagged by changing it to "puoli yksitoista", then the same words typed at the end of the chapter
  describe('a flagged entry and the same words written later (N-1)', () => {
    const TWICE = 'Bussi lähti puoli kymmenen. Pekka tuli vasta puoli kymmenen jälkeen, ja Marketta odotti kuistilla.';
    const Q = 'puoli kymmenen';
    const second = TWICE.lastIndexOf(Q);
    const onSecond = () => [entry('aika', TWICE, Q, { kind: 'time', from: second, to: second + Q.length, source: 'author' })];
    // Every keystroke is one update with the editor's own change list
    const start = () => {
      let state = projectOf(chapter('a', TWICE, onSecond()));
      const act = (changes) => {
        const content = apply(state.structure[0].content, changes);
        state = M.followEdits(state, write(state, 'a', content), { chapterId: 'a', changes });
        return state.structure[0];
      };
      const type = (at, words) => words.split('').reduce((_last, letter, i) => act([{ from: at + i, to: at + i, insert: letter }]), null);
      return { act, type, now: () => state.structure[0] };
    };
    const flag = (book) => book.act([{ from: second + 6, to: second + Q.length, insert: 'yksitoista' }]);

    test('typed at the end of the chapter, the words do not take the entry: it stays flagged', () => {
      const book = start();
      expect(flag(book).ledger[0]).toMatchObject({ located: false, status: 'confirmed' });
      const end = book.now().content.length;
      const after = book.type(end, ' Kello oli taas puoli kymmenen');
      expect(after.content.endsWith(Q)).toBe(true);
      expect(after.ledger[0]).toMatchObject({ located: false, from: null, to: null, status: 'confirmed', quote: Q });
      expect(after.content.slice(after.ledger[0].wasFrom, after.ledger[0].wasTo)).toBe('puoli yksitoista');
    });

    test('typed above the passage, the words do not take it either, and the remembered place moves with the text', () => {
      const book = start();
      flag(book);
      const after = book.type(0, 'Kello oli puoli kymmenen. ');
      expect(after.ledger[0].located).toBe(false);
      expect(after.content.slice(after.ledger[0].wasFrom, after.ledger[0].wasTo)).toBe('puoli yksitoista');
    });

    test('a paste that holds the whole quote is one piece: the entry takes it', () => {
      const book = start();
      flag(book);
      const end = book.now().content.length;
      const after = book.act([{ from: end, to: end, insert: ' Kello oli taas puoli kymmenen.' }]);
      expect(after.ledger[0].located).toBe(true);
      expect(after.ledger[0].from).toBe(after.content.lastIndexOf(Q));
      expect(after.ledger[0]).not.toHaveProperty('wasFrom');
    });

    test('the passage corrected back by hand has the entry again, on its own passage and not on the first', () => {
      const book = start();
      flag(book);
      for (let i = 0; i < 'yksitoista'.length; i++) {
        const at = second + 'puoli yksitoista'.length - i;
        expect(book.act([{ from: at - 1, to: at, insert: '' }]).ledger[0].located).toBe(false);
      }
      const after = book.type(second + 6, 'kymmenen');
      expect(after.content).toBe(TWICE);
      expect(after.ledger[0]).toMatchObject({ located: true, from: second, to: second + Q.length, status: 'confirmed' });
    });

    test('the same without a change list (a writer that knows only the two texts)', () => {
      let state = projectOf(chapter('a', TWICE, onSecond()));
      const to = (content) => { state = M.followEdits(state, write(state, 'a', content)); return state.structure[0].ledger[0]; };
      const edited = TWICE.slice(0, second) + 'puoli yksitoista' + TWICE.slice(second + Q.length);
      expect(to(edited).located).toBe(false);
      // The words completed at the end, one letter at a time
      expect(to(edited + ' Kello oli taas puoli kymmene').located).toBe(false);
      expect(to(edited + ' Kello oli taas puoli kymmenen').located).toBe(false);
      // The passage itself put right
      expect(to(TWICE + ' Kello oli taas puoli kymmenen')).toMatchObject({ located: true, from: second, to: second + Q.length });
    });

    // Review of stage P5, C-01: the sentence of the passage deleted, and the author writes on from that spot. The
    // empty place travelled with the caret, so the last letter of the same words, typed 149 characters later in
    // a sentence about someone else, gave the entry a place
    test('the sentence deleted and other text typed at that spot: the words typed later in it are not the passage', () => {
      const text = 'Aamu oli kylmä. Bussi lähti puoli kymmenen. Pekka jäi seisomaan pysäkille ja katsoi sen perään.';
      let state = projectOf(chapter('a', text, [entry('aika', text, Q, { kind: 'time', source: 'author' })]));
      const act = (changes) => {
        const content = apply(state.structure[0].content, changes);
        state = M.followEdits(state, write(state, 'a', content), { chapterId: 'a', changes });
        return state.structure[0];
      };
      const at = text.indexOf('Bussi');
      expect(act([{ from: at, to: text.indexOf('Pekka'), insert: '' }]).ledger[0]).toMatchObject({ located: false, wasFrom: at, wasTo: at });
      const typedText = 'Anna soitti vasta illalla ja kertoi, että kirjasto oli ollut kiinni koko päivän. Hän oli odottanut ovella turhaan. Marketta heräsi päiväunilta vasta puoli kymmenen';
      typedText.split('').forEach((letter, i) => act([{ from: at + i, to: at + i, insert: letter }]));
      const after = state.structure[0];
      expect(after.content.slice(at + typedText.length - Q.length, at + typedText.length)).toBe(Q);
      expect(after.content.indexOf(Q)).toBe(at + typedText.length - Q.length);   // 149 characters after the spot
      expect(after.ledger[0]).toMatchObject({ located: false, from: null, to: null, status: 'confirmed', quote: Q, wasFrom: at, wasTo: at });
    });

    test('the same sentence deleted and its own words typed at once at that spot: the entry has its place', () => {
      const text = 'Aamu oli kylmä. Bussi lähti puoli kymmenen. Pekka jäi seisomaan pysäkille.';
      let state = projectOf(chapter('a', text, [entry('aika', text, Q, { kind: 'time', source: 'author' })]));
      const act = (changes) => {
        const content = apply(state.structure[0].content, changes);
        state = M.followEdits(state, write(state, 'a', content), { chapterId: 'a', changes });
        return state.structure[0];
      };
      const at = text.indexOf(Q);
      act([{ from: at, to: at + Q.length, insert: '' }]);
      Q.split('').forEach((letter, i) => act([{ from: at + i, to: at + i, insert: letter }]));
      expect(state.structure[0].content).toBe(text);
      expect(state.structure[0].ledger[0]).toMatchObject({ located: true, from: at, to: at + Q.length });
    });

    test('the quote typed right before and right after the edited passage, touching it: still flagged', () => {
      for (const side of ['before', 'after']) {
        const book = start();
        flag(book);
        const at = side === 'before' ? second : second + 'puoli yksitoista'.length;
        const after = book.type(at, Q);
        expect(after.content.includes(side === 'before' ? Q + 'puoli yksitoista' : 'puoli yksitoista' + Q)).toBe(true);
        expect(after.ledger[0]).toMatchObject({ located: false, from: null, to: null });
        expect(after.content.slice(after.ledger[0].wasFrom, after.ledger[0].wasTo)).toBe('puoli yksitoista');
      }
    });

    test('a file saved before the remembered place existed: typing gives no place, a whole quote in one piece does', () => {
      const old = { ...onSecond()[0], from: null, to: null, located: false };
      const edited = TWICE.slice(0, second) + 'puoli yksitoista' + TWICE.slice(second + Q.length);
      let state = projectOf(chapter('a', edited, [old]));
      const act = (changes) => {
        const content = apply(state.structure[0].content, changes);
        state = M.followEdits(state, write(state, 'a', content), { chapterId: 'a', changes });
        return state.structure[0];
      };
      const end = edited.length;
      ' puoli kymmenen'.split('').forEach((letter, i) => act([{ from: end + i, to: end + i, insert: letter }]));
      expect(state.structure[0].ledger[0].located).toBe(false);
      const pasted = act([{ from: 0, to: 0, insert: 'Vasta puoli kymmenen jälkeen. ' }]);
      expect(pasted.ledger[0]).toMatchObject({ located: true, from: 'Vasta '.length, to: 'Vasta '.length + Q.length });
    });
  });

  // Review of stage P4, C-02: a space typed into a passage, a word after it, then the original text in one step
  test('a space, a word, then Kumoa: the entry has its place and its own words again', () => {
    let state = projectOf(chapter('a', LUKU, three()));
    const at = LUKU.indexOf(' keväällä');
    const step = (content, changes) => { state = M.followEdits(state, write(state, 'a', content), { chapterId: 'a', changes }); return state.structure[0].ledger[0]; };

    const spaced = step(LUKU.slice(0, at) + ' ' + LUKU.slice(at), [{ from: at, to: at, insert: ' ' }]);
    expect(spaced).toMatchObject({ located: true, quote: AGE.replace('täyttänyt ', 'täyttänyt  ') });
    const worded = step(LUKU.slice(0, at) + ' jo' + LUKU.slice(at), [{ from: at + 1, to: at + 1, insert: 'jo' }]);
    expect(worded).toMatchObject({ located: false, status: 'confirmed' });
    // The typing run is one undo step: the original text comes back at once, with no change list
    const undone = step(LUKU, null);
    expect(undone).toMatchObject({ located: true, quote: AGE, from: LUKU.indexOf(AGE), to: LUKU.indexOf(AGE) + AGE.length, status: 'confirmed' });
    expect(state.structure[0].ledger.every(item => item.located && reads(LUKU, item) === item.quote)).toBe(true);
  });

  test('the same, the word taken out by hand: the passage reads the entry\'s words again with the last deleted letter', () => {
    let state = projectOf(chapter('a', LUKU, three()));
    const at = LUKU.indexOf(' keväällä');
    const step = (content, changes) => { state = M.followEdits(state, write(state, 'a', content), { chapterId: 'a', changes }); return state.structure[0].ledger[0]; };
    step(LUKU.slice(0, at) + ' ' + LUKU.slice(at), [{ from: at, to: at, insert: ' ' }]);
    expect(step(LUKU.slice(0, at) + ' jo' + LUKU.slice(at), [{ from: at + 1, to: at + 1, insert: 'jo' }]).located).toBe(false);
    // Backspace over "jo": the text has the two spaces again, which is what the entry holds
    const back = step(LUKU.slice(0, at) + ' ' + LUKU.slice(at), [{ from: at + 1, to: at + 3, insert: '' }]);
    expect(back).toMatchObject({ located: true, quote: AGE.replace('täyttänyt ', 'täyttänyt  ') });
  });

  test('a list the update set itself is kept as it is (a confirmed entry, a new one, a tilannekuva)', () => {
    const ledger = three();
    const prev = projectOf(chapter('a', LUKU, ledger));
    const own = [{ ...ledger[0], status: 'rejected' }];
    const next = { ...prev, structure: [{ ...prev.structure[0], content: 'Aivan toinen teksti.', ledger: own }] };
    const out = M.followEdits(prev, next);
    expect(out).toBe(next);
    expect(out.structure[0].ledger).toBe(own);
  });

  test('an update that leaves the text alone leaves the entries alone, and a chapter without entries costs nothing', () => {
    const ledger = three();
    const prev = projectOf(chapter('a', LUKU, ledger), chapter('b', 'Toinen luku.', undefined));
    const titled = { ...prev, structure: [{ ...prev.structure[0], title: 'Uusi nimi' }, prev.structure[1]] };
    expect(M.followEdits(prev, titled)).toBe(titled);
    const wrote = write(prev, 'b', 'Toinen luku, pidempi.');
    expect(M.followEdits(prev, wrote)).toBe(wrote);
    const empty = projectOf(chapter('c', LUKU, []));
    const typedIn = write(empty, 'c', 'Yö. ' + LUKU);
    expect(M.followEdits(empty, typedIn)).toBe(typedIn);
  });

  test('the entries of a chapter under another chapter follow its text', () => {
    const inner = chapter('scene', LUKU, three());
    const prev = projectOf({ id: 'part', title: 'Osa', content: '', children: [inner] });
    const text = 'Yö. ' + LUKU;
    const next = { ...prev, structure: [{ ...prev.structure[0], children: [{ ...inner, content: text }] }] };
    const out = M.followEdits(prev, next);
    for (const item of out.structure[0].children[0].ledger) expect(reads(text, item)).toBe(item.quote);
  });

  test('margin marks, bookmarks and entries of one chapter move in the same pass, and the text is the update\'s own', () => {
    const marks = [{ id: 'm', type: 'user_note', position: LUKU.indexOf('kuistilla'), length: 'kuistilla'.length, content: 'Huomautus' }];
    const prev = { ...projectOf(chapter('a', LUKU, three(), { annotations: marks })), bookmarks: [{ id: 'b', chapterId: 'a', position: LUKU.indexOf('Varissaareen') }] };
    const text = 'Oli syyskuu. ' + LUKU;
    const out = M.followEdits(prev, write(prev, 'a', text));
    expect(out.structure[0].content).toBe(text);
    expect(text.slice(out.structure[0].annotations[0].position, out.structure[0].annotations[0].position + 9)).toBe('kuistilla');
    expect(text.slice(out.bookmarks[0].position).startsWith('Varissaareen')).toBe(true);
    for (const item of out.structure[0].ledger) expect(reads(text, item)).toBe(item.quote);
  });

  test('an entry that cannot be read never stops the write of the text', () => {
    const odd = [null, 'x', { id: 'q' }, { id: 'n', quote: 5, from: 'a', to: {} }, entry('age', LUKU, AGE)];
    const prev = projectOf(chapter('a', LUKU, odd));
    const text = 'Yö. ' + LUKU;
    const out = M.followEdits(prev, write(prev, 'a', text));
    expect(out.structure[0].content).toBe(text);
    expect(out.structure[0].ledger[0]).toBeNull();
    expect(reads(text, out.structure[0].ledger[4])).toBe(AGE);
  });

  test('typing in a chapter with three hundred entries moves them all in one pass', () => {
    const lines = Array.from({ length: 300 }, (_unused, i) => `Kappale ${i + 1}: Pekka laski ${i + 1} airoa veneen pohjalle.`);
    const text = lines.join('\n\n');
    const many = lines.map((line, i) => entry('k' + i, text, line));
    const prev = projectOf(chapter('a', text, many));
    const changes = typed(text, 0, 'A');
    const next = apply(text, changes);
    const out = M.followEdits(prev, write(prev, 'a', next), { chapterId: 'a', changes });
    expect(out.structure[0].ledger).toHaveLength(300);
    expect(out.structure[0].ledger.every(item => item.located && reads(next, item) === item.quote)).toBe(true);
  });
});

// The P11 follow-up 2 (amendment A4's backlog: "the limits of the place rule in the fix report's section 6"). Each limit
// as the rule stands now, so that a change to it is seen: the first two are rare and never silent (the entry is flagged
// or placed where its words stand), the third is the aligner's own bound
describe('followEdits: the limits of the place rule, as they stand', () => {
  const Q = 'puoli kymmenen';
  const entryOn = (text, at, extra = {}) => ({
    id: 'aika', kind: 'time', subject: 'Bussi', subjectId: null, text: 'Bussi lähtee puoli kymmenen.', quote: Q,
    from: at, to: at + Q.length, located: true, status: 'confirmed', resolved: false, resolvedIn: null, note: '',
    createdAt: '2026-11-30T10:00:00.000Z', statusAt: '2026-11-30T10:00:00.000Z', source: 'author', model: null, logId: null, ...extra
  });
  const book = (content, ledger) => ({ title: 'Kirja', structure: [{ id: 'a', title: 'a', content, wordCount: 1, ledger }] });
  const step = (state, changes) => {
    const content = apply(state.structure[0].content, changes);
    return M.followEdits(state, { ...state, structure: [{ ...state.structure[0], content }] }, { chapterId: 'a', changes });
  };

  test('limit 1: one update that writes the entry\'s words in two places (not Kumoa) leaves it flagged', () => {
    const TEXT2 = 'Bussi lähti puoli kymmenen. Marketta odotti.';
    const at = TEXT2.indexOf(Q);
    let state = book(TEXT2, [entryOn(TEXT2, at)]);
    // The passage replaced by a paste that holds the words twice
    state = step(state, [{ from: at, to: at + Q.length, insert: 'puoli kymmenen tai puoli kymmenen' }]);
    const entry = state.structure[0].ledger[0];
    expect(entry.located).toBe(false);
    expect(entry.status).toBe('confirmed');
  });

  test('limit 2: a flagged entry does not take the same words elsewhere when a letter is typed and deleted inside them', () => {
    const TWICE = 'Bussi lähti puoli kymmenen. Pekka tuli vasta puoli kymmenen jälkeen.';
    const second = TWICE.lastIndexOf(Q);
    const first = TWICE.indexOf(Q);
    let state = book(TWICE, [entryOn(TWICE, second)]);
    // The entry's own passage edited: flagged, remembers its place
    state = step(state, [{ from: second + 6, to: second + Q.length, insert: 'yksitoista' }]);
    expect(state.structure[0].ledger[0].located).toBe(false);
    // A letter typed inside the other passage, then deleted again: the deletion writes those words back
    state = step(state, [{ from: first + 3, to: first + 3, insert: 'x' }]);
    state = step(state, [{ from: first + 3, to: first + 4, insert: '' }]);
    expect(state.structure[0].ledger[0]).toMatchObject({ located: false, status: 'confirmed', quote: Q });
  });

  test('limit 2 without a remembered place (an old file): the deletion does not place the entry either', () => {
    const TWICE = 'Bussi lähti puoli kymmenen. Pekka tuli vasta puoli kymmenen jälkeen.';
    const first = TWICE.indexOf(Q);
    const edited = TWICE.replace('vasta puoli kymmenen', 'vasta puoli yksitoista');
    let state = book(edited, [entryOn(edited, 0, { located: false, from: null, to: null })]);
    state = step(state, [{ from: first + 3, to: first + 3, insert: 'x' }]);
    state = step(state, [{ from: first + 3, to: first + 4, insert: '' }]);
    expect(state.structure[0].ledger[0].located).toBe(false);
  });
});
