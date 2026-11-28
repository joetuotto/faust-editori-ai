/**
 * Notices that speak of one chapter and must not outlive what they speak of
 *
 * A notice that stays until closed (a failure, a result that waits for a decision, an offer to
 * undo) is right only for a while: until the next run of the same chapter, until the decision is
 * made, until another project opens. The app keeps such notices here by kind and chapter, and
 * closes them when their time is over (app.js: Tee tiivistelmä's 'done', 'failed' and 'accepted').
 *
 * A notice is whatever notify() of ui.js returned: an object with close(). Closing one that the
 * author already closed does nothing. No React and no DOM (test/services/chapterNotices.test.js).
 */

function createChapterNotices() {
  // kind → Map(chapterId → { close, data })
  const kinds = new Map();

  const shut = (kind, chapterId) => {
    const held = kinds.get(kind);
    const notice = held && held.get(chapterId);
    if (!notice) return false;
    held.delete(chapterId);
    if (held.size === 0) kinds.delete(kind);
    try {
      notice.close();
    } catch (error) {
      // A notice that cannot be closed any more is gone already
    }
    return true;
  };

  // Every notice of a kind; the number that were closed
  const shutKind = (kind) => {
    const held = kinds.get(kind);
    return held ? Array.from(held.keys()).filter(id => shut(kind, id)).length : 0;
  };

  return {
    /**
     * Keep a notice of a kind for a chapter. An earlier notice of the same kind and chapter closes:
     * the new one takes its place. `data` is the caller's own (what the notice was shown for).
     */
    put(kind, chapterId, notice, data) {
      shut(kind, chapterId);
      if (!notice || typeof notice.close !== 'function') return;
      if (!kinds.has(kind)) kinds.set(kind, new Map());
      kinds.get(kind).set(chapterId, { close: notice.close, data });
    },

    /**
     * Close the notices of a kind: the one of a chapter, or all of the kind when no chapter is named.
     * @returns {number} how many were closed
     */
    close(kind, chapterId) {
      if (chapterId !== undefined) return shut(kind, chapterId) ? 1 : 0;
      return shutKind(kind);
    },

    /** Another project opens: nothing that speaks of the one before stays on screen. */
    closeAll() {
      return Array.from(kinds.keys()).reduce((closed, kind) => closed + shutKind(kind), 0);
    },

    /** The notices of a kind that are kept now, as [{ chapterId, data }]. */
    list(kind) {
      const held = kinds.get(kind);
      return held ? Array.from(held, ([chapterId, notice]) => ({ chapterId, data: notice.data })) : [];
    }
  };
}

module.exports = { createChapterNotices };
