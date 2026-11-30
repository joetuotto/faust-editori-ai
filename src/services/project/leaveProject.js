/**
 * Leaving the open project: when its running AI requests are stopped, and whether their usage rows are written
 * into its file
 *
 * Review A-06 of stages P1–P2: a request cut off by opening another project was in neither project's log, because
 * its row came after the switch. The P11 follow-up 1 stopped the requests before the save question; its fix round 1
 * (review C-01 / A-02) moved the stop to the moment the switch is certain. The author's Peruuta, in the save
 * question or in the file dialog after it, leaves a running request alone, and a project whose only change would
 * be the row of that stop is not asked to be saved.
 *
 * The app (app.js `confirmLeavingProject`, `leaveProject`) asks first, stops when the new project is about to
 * open, waits until the stopped requests' rows are in the project (aiClient `stopAndSettle`, then `changedFrom`),
 * and then writes the project into its file again when `writeAfterStop` says so. No React and no DOM
 * (test/services/leaveProject.test.js).
 */

/** How the author left the open project: nothing to save, saved it, or chose not to save. */
const LEFT = Object.freeze({ clean: 'clean', saved: 'save', discarded: 'discard' });

/**
 * The author's answer to the save question as the way the project was left, or null to stay. A project with no
 * unsaved change is not asked (`unsaved` false gives 'clean' whatever `answer` is).
 * @param {boolean} unsaved
 * @param {'save'|'discard'|'cancel'|null|undefined} answer the save question's answer
 * @param {boolean} [saved] for 'save': whether the save went through (a cancelled name dialog stays)
 * @returns {'clean'|'save'|'discard'|null}
 */
function leftBy(unsaved, answer, saved) {
  if (!unsaved) return LEFT.clean;
  if (answer === 'save') return saved ? LEFT.saved : null;
  if (answer === 'discard') return LEFT.discarded;
  return null;
}

/**
 * Whether the project is written into its file again once its stopped requests have handed their rows over: only
 * when something came after the author's answer (`changed`: the rows of the stop, or a request that ended while the
 * file dialog was open), the project has a file, and the author saved it or had nothing unsaved (the app's own
 * autosave writes such a file too). Never after Älä tallenna.
 * @param {{ left?: string|null, changed?: boolean, filePath?: string|null }} state
 * @returns {boolean}
 */
function writeAfterStop(state) {
  const { left, changed, filePath } = state || {};
  if (changed !== true) return false;
  if (typeof filePath !== 'string' || !filePath) return false;
  return left === LEFT.clean || left === LEFT.saved;
}

/**
 * Wait until `read()` gives something other than `before` (the project of the render after the rows came: the
 * app's project ref is the latest render's), at most `waitMs`. Resolves with what `read()` gives then. Never rejects.
 * @param {() => any} read
 * @param {any} before
 * @param {{ waitMs?: number, stepMs?: number, sleep?: (ms: number) => Promise<void> }} [options]
 * @returns {Promise<any>}
 */
async function changedFrom(read, before, options = {}) {
  const waitMs = Math.max(0, Number(options.waitMs) || 1000);
  const stepMs = Math.max(1, Number(options.stepMs) || 20);
  const sleep = typeof options.sleep === 'function'
    ? options.sleep
    : (ms) => new Promise(resolve => setTimeout(resolve, ms));
  const current = () => {
    try {
      return read();
    } catch {
      return before;
    }
  };
  for (let waited = 0; current() === before && waited < waitMs; waited += stepMs) {
    await sleep(stepMs);
  }
  return current();
}

module.exports = { LEFT, leftBy, writeAfterStop, changedFrom };
