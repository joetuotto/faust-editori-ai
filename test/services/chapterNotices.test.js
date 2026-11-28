/**
 * @jest-environment node
 */
// Notices that speak of one chapter are kept by kind and chapter, and closed when what they speak of is over
// (reviews A-02 and A-04 of long-manuscript stage P1-P2: a failed run's notice stayed over later runs and over
// other projects).
const { createChapterNotices } = require('../../src/services/project/chapterNotices');

const notice = () => ({ close: jest.fn(), update: jest.fn() });

describe('createChapterNotices', () => {
  test('a kept notice is closed by its kind and chapter, once', () => {
    const notices = createChapterNotices();
    const failed = notice();
    notices.put('failed', 'chapter-1', failed);
    expect(notices.close('failed', 'chapter-2')).toBe(0);
    expect(notices.close('done', 'chapter-1')).toBe(0);
    expect(failed.close).not.toHaveBeenCalled();
    expect(notices.close('failed', 'chapter-1')).toBe(1);
    expect(failed.close).toHaveBeenCalledTimes(1);
    expect(notices.close('failed', 'chapter-1')).toBe(0);
    expect(failed.close).toHaveBeenCalledTimes(1);
  });

  test('the next run of a chapter: its earlier failure goes, the failure of another chapter stays', () => {
    const notices = createChapterNotices();
    const first = notice();
    const other = notice();
    notices.put('failed', 'chapter-1', first);
    notices.put('failed', 'chapter-2', other);
    notices.close('failed', 'chapter-1');                // runSummary starts on chapter 1
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(other.close).not.toHaveBeenCalled();
    expect(notices.list('failed')).toEqual([{ chapterId: 'chapter-2', data: undefined }]);
  });

  test('a second notice of the same kind and chapter takes the place of the first', () => {
    const notices = createChapterNotices();
    const first = notice();
    const second = notice();
    notices.put('failed', 'chapter-1', first);
    notices.put('failed', 'chapter-1', second);
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(second.close).not.toHaveBeenCalled();
    expect(notices.list('failed')).toHaveLength(1);
  });

  test('without a chapter, every notice of the kind closes and the other kinds stay', () => {
    const notices = createChapterNotices();
    const a = notice();
    const b = notice();
    const failed = notice();
    notices.put('done', 'chapter-1', a);
    notices.put('done', 'chapter-2', b);
    notices.put('failed', 'chapter-1', failed);
    expect(notices.close('done')).toBe(2);
    expect(a.close).toHaveBeenCalledTimes(1);
    expect(b.close).toHaveBeenCalledTimes(1);
    expect(failed.close).not.toHaveBeenCalled();
    expect(notices.close('done')).toBe(0);
  });

  test('another project opens: everything closes', () => {
    const notices = createChapterNotices();
    const held = [notice(), notice(), notice()];
    notices.put('done', 'chapter-1', held[0]);
    notices.put('failed', 'chapter-1', held[1]);
    notices.put('accepted', 'chapter-3', held[2], { synopsis: 'Aino saapuu.' });
    expect(notices.closeAll()).toBe(3);
    held.forEach(item => expect(item.close).toHaveBeenCalledTimes(1));
    expect(notices.list('done')).toEqual([]);
    expect(notices.list('accepted')).toEqual([]);
    expect(notices.closeAll()).toBe(0);
  });

  test('the caller\'s own data comes back with the list: what the notice was shown for', () => {
    const notices = createChapterNotices();
    const accepted = { synopsis: 'Aino saapuu.', synopsisSource: 'ai' };
    notices.put('accepted', 'chapter-1', notice(), accepted);
    expect(notices.list('accepted')).toEqual([{ chapterId: 'chapter-1', data: accepted }]);
    expect(notices.list('accepted')[0].data).toBe(accepted);
    expect(notices.list('failed')).toEqual([]);
  });

  test('a notice the author closed already, or one that cannot be closed, breaks nothing', () => {
    const notices = createChapterNotices();
    notices.put('failed', 'chapter-1', { close: () => { throw new Error('poissa'); } });
    expect(() => notices.close('failed', 'chapter-1')).not.toThrow();
    // Nothing that is not a notice is kept
    notices.put('failed', 'chapter-1', null);
    notices.put('failed', 'chapter-1', {});
    notices.put('failed', 'chapter-1', undefined);
    expect(notices.list('failed')).toEqual([]);
    expect(notices.closeAll()).toBe(0);
  });

  test('a chapter id may be any value an id can be', () => {
    const notices = createChapterNotices();
    const numbered = notice();
    notices.put('done', 7, numbered);
    expect(notices.close('done', '7')).toBe(0);
    expect(notices.close('done', 7)).toBe(1);
  });
});
