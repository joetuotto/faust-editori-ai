/**
 * @jest-environment node
 */
// The typed batch of the Tiivistelmä field (Tietopaneeli ▸ Luku): which chapter and which project it belongs
// to, when it is written and when it is dropped (review C-06 of long-manuscript stage P1-P2). The field
// (src/components/ChapterSummaryField.js) ties this to React; the second half plays the field's own calls.
const { WRITE_DELAY, createSummaryDraft } = require('../../src/services/project/summaryDraft');

// A clock the test moves: timers fire in order when their time has come
function fakeTimers() {
  let now = 0;
  let seq = 0;
  const timers = new Map();
  return {
    setTimer: (fn, ms) => { seq += 1; timers.set(seq, { fn, at: now + ms }); return seq; },
    clearTimer: (id) => { timers.delete(id); },
    advance(ms) {
      now += ms;
      for (const [id, timer] of Array.from(timers)) {
        if (timer.at <= now && timers.has(id)) { timers.delete(id); timer.fn(); }
      }
    },
    waiting: () => timers.size
  };
}

describe('createSummaryDraft: the rule of the batch', () => {
  test('the pause is 600 ms unless another is given', () => {
    expect(WRITE_DELAY).toBe(600);
    const timers = fakeTimers();
    const delays = [];
    const draft = createSummaryDraft({ setTimer: (fn, ms) => { delays.push(ms); return timers.setTimer(fn, ms); }, clearTimer: timers.clearTimer });
    draft.type('c1', 1, 'A', () => {});
    createSummaryDraft({ delay: 50, setTimer: (fn, ms) => { delays.push(ms); return 1; }, clearTimer: () => {} }).type('c1', 1, 'A', () => {});
    expect(delays).toEqual([600, 50]);
  });

  test('nothing typed: nothing pending, nothing shown, nothing to end', () => {
    const draft = createSummaryDraft(fakeTimers());
    expect(draft.pending()).toBe(false);
    expect(draft.shown('c1', 1)).toBeNull();
    expect(draft.end(1)).toBeNull();
  });

  test('the first key of a batch is told, the later ones are not; after the batch ends the next key is a first again', () => {
    const draft = createSummaryDraft(fakeTimers());
    expect(draft.type('c1', 1, 'A', () => {})).toBe(true);
    expect(draft.type('c1', 1, 'Ai', () => {})).toBe(false);
    expect(draft.type('c1', 1, 'Ain', () => {})).toBe(false);
    expect(draft.pending()).toBe(true);
    draft.end(1);
    expect(draft.pending()).toBe(false);
    expect(draft.type('c1', 1, 'Aino', () => {})).toBe(true);
  });

  test('the field shows the typed text only in the chapter and the project it was typed in', () => {
    const draft = createSummaryDraft(fakeTimers());
    draft.type('chapter-1', 1, 'Aino saapuu.', () => {});
    expect(draft.shown('chapter-1', 1)).toBe('Aino saapuu.');
    expect(draft.shown('chapter-2', 1)).toBeNull();
    // Another project with a chapter of the same id
    expect(draft.shown('chapter-1', 2)).toBeNull();
    // An emptied field is a typed text too: it shows empty, not the stored summary
    draft.type('chapter-1', 1, '', () => {});
    expect(draft.shown('chapter-1', 1)).toBe('');
  });

  test('the pause starts over with every key and ends once, after the last one', () => {
    const timers = fakeTimers();
    const draft = createSummaryDraft(timers);
    const paused = jest.fn();
    draft.type('c1', 1, 'A', paused);
    timers.advance(500);
    draft.type('c1', 1, 'Ai', paused);
    timers.advance(500);
    expect(paused).not.toHaveBeenCalled();
    expect(timers.waiting()).toBe(1);
    timers.advance(100);
    expect(paused).toHaveBeenCalledTimes(1);
    expect(timers.waiting()).toBe(0);
  });

  test('a batch that ends is written to its own chapter, with the whole last text', () => {
    const draft = createSummaryDraft(fakeTimers());
    draft.type('chapter-1', 1, 'Aino', () => {});
    draft.type('chapter-1', 1, 'Aino saapuu.', () => {});
    expect(draft.end(1)).toEqual({ chapterId: 'chapter-1', text: 'Aino saapuu.', write: true });
    // It ends once: a blur after the pause writes nothing more
    expect(draft.end(1)).toBeNull();
    expect(draft.shown('chapter-1', 1)).toBeNull();
  });

  test('a batch that ends under another project is dropped, never written', () => {
    const draft = createSummaryDraft(fakeTimers());
    draft.type('chapter-1', 1, 'Kirjan A tiivistelmä.', () => {});
    expect(draft.end(2)).toEqual({ chapterId: 'chapter-1', text: 'Kirjan A tiivistelmä.', write: false });
    expect(draft.pending()).toBe(false);
    expect(draft.end(2)).toBeNull();
  });

  test('ending a batch stops its timer: the pause does not fire afterwards', () => {
    const timers = fakeTimers();
    const draft = createSummaryDraft(timers);
    const paused = jest.fn();
    draft.type('c1', 1, 'A', paused);
    draft.end(1);
    expect(timers.waiting()).toBe(0);
    timers.advance(5000);
    expect(paused).not.toHaveBeenCalled();
  });

  test('a text that is not a string is an empty text', () => {
    const draft = createSummaryDraft(fakeTimers());
    draft.type('c1', 1, undefined, () => {});
    expect(draft.end(1)).toEqual({ chapterId: 'c1', text: '', write: true });
  });
});

// The field's own calls, in the order React makes them: change on a key, flush on blur, on the pause, in the
// cleanup of the effect keyed on [chapter.id, scope] (which runs after the render that has the new values), and
// from the app before a save (draftsRef.flush).
describe('the batch as the field uses it', () => {
  function field({ chapterId = 'chapter-1', scope = 1 } = {}) {
    const timers = fakeTimers();
    const draft = createSummaryDraft(timers);
    const saved = [];
    const dirty = jest.fn();
    const open = { chapterId, scope };
    const flush = () => {
      const ended = draft.end(open.scope);
      if (ended && ended.write) saved.push([ended.chapterId, ended.text]);
    };
    return {
      timers, saved, dirty, flush,
      change(text) { if (draft.type(open.chapterId, open.scope, text, flush)) dirty(); },
      value: (stored) => { const typed = draft.shown(open.chapterId, open.scope); return typed === null ? stored : typed; },
      // The props change first, then the effect's cleanup flushes
      openChapter(id) { open.chapterId = id; flush(); },
      openProject(scope, firstChapterId) { open.scope = scope; open.chapterId = firstChapterId; flush(); },
      pending: () => draft.pending()
    };
  }

  test('typing, then a pause: one write to the open chapter, and the project is marked changed once', () => {
    const f = field();
    f.change('A');
    f.change('Aino saapuu.');
    expect(f.value('Vanha.')).toBe('Aino saapuu.');
    expect(f.saved).toEqual([]);
    f.timers.advance(600);
    expect(f.saved).toEqual([['chapter-1', 'Aino saapuu.']]);
    expect(f.dirty).toHaveBeenCalledTimes(1);
    expect(f.value('Aino saapuu.')).toBe('Aino saapuu.');
  });

  test('the focus leaves inside the pause: written at once, and the pause writes nothing more', () => {
    const f = field();
    f.change('Aino saapuu.');
    f.flush();
    expect(f.saved).toEqual([['chapter-1', 'Aino saapuu.']]);
    f.timers.advance(600);
    expect(f.saved).toHaveLength(1);
  });

  test('another chapter opens inside the pause: the text goes to the chapter it was typed in', () => {
    const f = field();
    f.change('Luvun 1 tiivistelmä.');
    f.openChapter('chapter-2');
    expect(f.saved).toEqual([['chapter-1', 'Luvun 1 tiivistelmä.']]);
    // The field of chapter 2 shows chapter 2's own summary, and the pause brings nothing into it
    expect(f.value('Luvun 2 oma.')).toBe('Luvun 2 oma.');
    f.timers.advance(600);
    expect(f.saved).toHaveLength(1);
  });

  test('another project opens inside the pause: nothing is written, although its first chapter has the same id', () => {
    const f = field();
    f.change('Kirjan A luvun tiivistelmä.');
    f.openProject(2, 'chapter-1');
    expect(f.saved).toEqual([]);
    expect(f.pending()).toBe(false);
    expect(f.value('Kirjan B oma.')).toBe('Kirjan B oma.');
    f.timers.advance(600);
    expect(f.saved).toEqual([]);
    // Typing in the new project is a batch of the new project
    f.change('Kirjan B uusi.');
    f.timers.advance(600);
    expect(f.saved).toEqual([['chapter-1', 'Kirjan B uusi.']]);
    expect(f.dirty).toHaveBeenCalledTimes(2);
  });

  test('a save inside the pause writes the batch first, and knows beforehand that one waits', () => {
    const f = field();
    expect(f.pending()).toBe(false);
    f.change('Aino saapuu.');
    expect(f.pending()).toBe(true);
    f.flush();                                    // the app: draftsRef.current.flush() before the file is written
    expect(f.saved).toEqual([['chapter-1', 'Aino saapuu.']]);
    expect(f.pending()).toBe(false);
  });

  test('the tab closes inside the pause: the cleanup writes the batch', () => {
    const f = field();
    f.change('Aino saapuu.');
    f.flush();                                    // the effect's cleanup at unmount, same project
    expect(f.saved).toEqual([['chapter-1', 'Aino saapuu.']]);
  });
});
