/**
 * What is typed in the Tiivistelmä field before it is written into the project
 *
 * The field of the Luku tab (ChapterSummaryField.js) keeps the typed text and writes it after a
 * short pause, when the focus leaves, when another chapter opens and before a save. The typed text
 * between two writes is a batch. This file holds the rule of the batch, so that it can be tested:
 *
 *   - A batch belongs to the chapter it was typed in: it is written there, whichever chapter is
 *     open when the write happens.
 *   - A batch belongs to the project it was typed in (`scope`, the app's project epoch): when the
 *     write happens under another scope the batch is dropped, never written. Projects reuse
 *     chapter ids such as 'chapter-1', so the id alone would put the text into the wrong book.
 *   - The first key of a batch is told to the caller (the app marks the project changed), so a
 *     save inside the pause knows there is something to write, and writes it first (end).
 *
 * No React and no DOM: the timer functions are injected (test/services/summaryDraft.test.js).
 */

const WRITE_DELAY = 600;          // typed text is written this long after the last key

/**
 * @param {object} [deps]
 * @param {number} [deps.delay] the pause after the last key, in milliseconds
 * @param {(fn: Function, ms: number) => any} [deps.setTimer]
 * @param {(id: any) => void} [deps.clearTimer]
 * @returns {{ type: Function, end: Function, pending: Function, shown: Function }}
 */
function createSummaryDraft({ delay = WRITE_DELAY, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let batch = null;               // { chapterId, scope, text }
  let timer = null;

  const stopTimer = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
  };

  return {
    /**
     * A key in the field: `text` is the whole text of the field now. The pause starts over;
     * `onPause` is called when it ends (the caller ends the batch there).
     * @returns {boolean} true when this key began a batch
     */
    type(chapterId, scope, text, onPause) {
      const first = batch === null;
      batch = { chapterId, scope, text: typeof text === 'string' ? text : '' };
      stopTimer();
      timer = setTimer(() => {
        timer = null;
        if (typeof onPause === 'function') onPause();
      }, delay);
      return first;
    },

    /**
     * The batch ends: the pause ran out, the focus left, another chapter or project opened, the
     * field closed, or the project is about to be saved. `scope` is the open project now.
     * @returns {null | { chapterId: any, text: string, write: boolean }} null when nothing was typed;
     *   `write` is false for a batch of another project, which the caller drops
     */
    end(scope) {
      stopTimer();
      const ended = batch;
      batch = null;
      if (!ended) return null;
      return { chapterId: ended.chapterId, text: ended.text, write: ended.scope === scope };
    },

    /** True while typed text waits to be written. */
    pending() {
      return batch !== null;
    },

    /**
     * The typed text the field of this chapter and this project shows; null when it shows the
     * stored summary (nothing typed, or the batch is another chapter's or another project's).
     */
    shown(chapterId, scope) {
      return batch && batch.chapterId === chapterId && batch.scope === scope ? batch.text : null;
    }
  };
}

module.exports = { WRITE_DELAY, createSummaryDraft };
