/**
 * Magnum Opus from the outline: the run of Kirjoita rungosta (long-manuscript stage P8)
 *
 * The command opens a bar for the open chapter (src/components/OutlineBar.js). Before a step is written the
 * author chooses where it goes: at the end of the chapter (Luvun loppuun) or at the cursor (Kohdistimeen).
 * Kirjoita seuraava askel writes the first step that is not written as one pending Tekoälyn luonnos block
 * (quickEdit.js writeStep, role prose). The draft is not part of the chapter until the author accepts it:
 * - Hyväksy (the block's, the bar's of the suggestion layer, ⌘↩): the text goes in by the author's act and
 *   the step is marked written (`done`, `draftedAt`); the bar offers Kirjoita seuraava askel.
 * - Hylkää: the step stays not written; the bar offers Yritä uudelleen, which writes the same step again.
 * - Uusi yritys of the block writes the same step again inside the block.
 * - Kumoa of an accept marks the step not written again (the draft comes back pending); Tee uudelleen marks it again.
 * Nothing here writes a chapter's text. What it writes is the outline: `beats` through setChapter.
 *
 * Which draft belongs to which step is kept by its block id for the session, also after the bar is closed,
 * so that a draft accepted later still marks its step, and so that the other AI commands wait while a step's
 * draft streams whether the bar is open or not (the waiting rule follows the draft, not the bar). The run
 * belongs to one project: reset() forgets it.
 *
 * Also the rule of the two commands on screen (outlineCommandState): when Kirjoita rungosta and Ehdota runko
 * can run, and when not, why, in one order for every place that shows them.
 *
 * Pure logic with injected dependencies, no DOM (test/services/outlineRun.test.js).
 */

const { normalizeBeats, nextBeat, beatPosition, markDone, proposalsOf, BEATS } = require('./beats.js');
const { waitReason } = require('../review/chapterReview.js');

const PLACES = Object.freeze(['end', 'cursor']);

const OUTLINE_RUN_TEXT = Object.freeze({
  label: 'Kirjoita rungosta',
  title: 'Magnum Opus',
  step: (index, total) => `askel ${index}/${total}`,
  allDoneTitle: 'runko kirjoitettu',
  placeLabel: 'Mihin askel kirjoitetaan',
  end: 'Luvun loppuun',
  endTip: 'Askel kirjoitetaan luvun loppuun.',
  cursor: 'Kohdistimeen',
  cursorTip: 'Askel kirjoitetaan omaksi kappaleekseen sen kappaleen jälkeen, jossa kohdistin on. Kappaleen alussa askel tulee ennen kappaletta.',
  next: 'Kirjoita seuraava askel',
  retry: 'Yritä uudelleen',
  starting: 'Valmistellaan askelta…',
  writing: 'Kirjoitetaan askelta…',
  pending: 'Luonnos odottaa: hyväksy tai hylkää se.',
  show: 'Näytä luonnos',
  showTip: 'Vierittää tekstin luonnoksen kohdalle.',
  accepted: (n) => `Askel ${n} on nyt luvussa.`,
  rejected: 'Luonnos hylättiin. Askel jäi kirjoittamatta.',
  allDone: 'Rungon kaikki askeleet on kirjoitettu.',
  otherDraft: 'Luvussa odottaa jo luonnos. Hyväksy tai hylkää se ensin.',
  close: 'Sulje',
  closeTip: 'Sulje rungosta kirjoittaminen. Runko ja luonnos säilyvät.',
  noChapter: 'Avaa ensin luku.',
  noBeats: 'Luvulla ei ole vielä runkoa.'
});

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * @param {object} deps
 * @param {(chapterId: string) => object|null} deps.findChapter the chapter wherever it stands (chapterTimes.findChapter)
 * @param {(chapterId: string, fn: (chapter: object) => object) => void} deps.setChapter an immutable write of one chapter
 * @param {(options: {chapterId: string, place: string, beatId: string, direction: string}) => Promise<{ok: boolean,
 *   blockId?: string, code?: string, message?: string}>} deps.writeStep starts the draft of one step
 * @param {() => string} [deps.now] an ISO time
 * @param {() => void} [deps.onChange] something the bar shows changed
 */
function createOutlineRun(deps) {
  const { findChapter, setChapter, writeStep } = deps;
  const now = typeof deps.now === 'function' ? deps.now : () => new Date().toISOString();
  const changed = () => { if (typeof deps.onChange === 'function') deps.onChange(); };

  let run = null;            // the open bar: { chapterId, place, last: null|{decision, beatId} }
  let place = 'end';         // the author's last choice, for the next run of this session
  let epoch = 0;             // raised by reset(): a step started before it belongs to the previous project
  // The step being started (from the press until its draft block stands in the text): { chapterId } or null.
  // Kept apart from the bar, so that closing the bar meanwhile does not let another AI command start.
  let starting = null;
  const tracked = new Map(); // blockId → { chapterId, beatId, markedAt }
  const startingIn = (chapterId) => !!starting && starting.chapterId === chapterId;

  const beatsOf = (chapterId) => {
    const chapter = findChapter(chapterId);
    return chapter ? normalizeBeats(chapter.beats) : [];
  };

  /**
   * Open the bar for a chapter (Kirjoita rungosta). A run of the same chapter stays as it is.
   * @returns {{ok: true} | {ok: false, code: 'no-chapter'|'noAI'|'no-beats'|'all-done'}}
   */
  function open(chapterId) {
    const chapter = chapterId == null ? null : findChapter(chapterId);
    if (!chapter) return { ok: false, code: 'no-chapter' };
    if (chapter.noAI === true) return { ok: false, code: 'noAI' };
    const beats = normalizeBeats(chapter.beats);
    if (beats.length === 0) {
      // An outline emptied while its bar was open: the bar goes, and the command opens the Runko editor with the hint
      // (review C-14 of stage P8: the bar read `runko kirjoitettu`)
      if (run && run.chapterId === chapterId) {
        run = null;
        changed();
      }
      return { ok: false, code: 'no-beats' };
    }
    if (!nextBeat(beats)) return { ok: false, code: 'all-done' };
    if (!run || run.chapterId !== chapterId) {
      run = { chapterId, place, last: null };
      changed();
    }
    return { ok: true };
  }

  function close() {
    if (!run) return;
    run = null;
    changed();
  }

  function setPlace(next) {
    if (!PLACES.includes(next)) return;
    place = next;
    if (run && run.place !== next) {
      run = { ...run, place: next };
      changed();
    }
  }

  /**
   * Kirjoita seuraava askel (and Yritä uudelleen): the first step not written, as one draft.
   * @returns {Promise<{ok: boolean, blockId?: string, code?: string, message?: string}>}
   */
  async function writeNext() {
    if (!run) return { ok: false, code: 'no-run' };
    // One step at a time, also when the bar was closed and opened again while the step before was starting
    if (starting) return { ok: false, code: 'busy' };
    const { chapterId } = run;
    const chapter = findChapter(chapterId);
    if (!chapter) return { ok: false, code: 'no-chapter' };
    if (chapter.noAI === true) return { ok: false, code: 'noAI' };
    // No outline at all is not an outline written to its end (review C-14 of stage P8)
    if (normalizeBeats(chapter.beats).length === 0) return { ok: false, code: 'no-beats' };
    const beat = nextBeat(chapter.beats);
    if (!beat) return { ok: false, code: 'all-done' };

    const startedIn = epoch;
    const mine = { chapterId };
    starting = mine;
    changed();
    let result;
    try {
      result = await writeStep({ chapterId, place: run.place, beatId: beat.id, direction: beat.text });
    } catch (error) {
      result = { ok: false, code: 'error', message: error && error.message ? String(error.message) : '' };
    }
    if (startedIn !== epoch) return { ok: false, code: 'reset' };
    if (starting === mine) starting = null;
    const outcome = isRecord(result) ? result : { ok: false, code: 'error' };
    if (outcome.ok && typeof outcome.blockId === 'string') {
      tracked.set(outcome.blockId, { chapterId, beatId: beat.id, markedAt: null });
    }
    // The decision of the step before is no longer the news
    if (run && run.chapterId === chapterId && outcome.ok) run = { ...run, last: null };
    changed();
    return outcome;
  }

  /**
   * A decision on a draft (suggestionController.onBlockDecision). A draft that is not a step's is left alone.
   * @param {{decision: 'accepted'|'rejected'|'accept_undone', blockId: string, chapterId?: string}} event
   * @returns {boolean} whether the draft was a step's
   */
  function onBlockDecision(event) {
    const entry = isRecord(event) ? tracked.get(event.blockId) : null;
    if (!entry) return false;
    const { decision } = event;
    if (decision === 'accepted') {
      const at = now();
      entry.markedAt = at;
      setChapter(entry.chapterId, (chapter) => ({ ...chapter, beats: markDone(chapter.beats, entry.beatId, true, { draftedAt: at }) }));
      if (run && run.chapterId === entry.chapterId) run = { ...run, last: { decision: 'accepted', beatId: entry.beatId } };
    } else if (decision === 'rejected') {
      if (run && run.chapterId === entry.chapterId) run = { ...run, last: { decision: 'rejected', beatId: entry.beatId } };
    } else if (decision === 'accept_undone') {
      // Only the mark the accept made goes: a step the author marked again by hand since keeps its mark
      const at = entry.markedAt;
      entry.markedAt = null;
      if (at) {
        setChapter(entry.chapterId, (chapter) => {
          const beat = normalizeBeats(chapter.beats).find(item => item.id === entry.beatId);
          if (!beat || beat.draftedAt !== at) return chapter;
          return { ...chapter, beats: markDone(chapter.beats, entry.beatId, false, { draftedAt: null }) };
        });
      }
      if (run && run.chapterId === entry.chapterId) run = { ...run, last: null };
    } else {
      return false;
    }
    changed();
    return true;
  }

  // Is the draft on screen a step's of this chapter?
  const ownDraft = (info, chapterId) => {
    if (!isRecord(info) || info.chapterId !== chapterId || !info.blockStatus || typeof info.blockId !== 'string') return null;
    const entry = tracked.get(info.blockId);
    return entry && entry.chapterId === chapterId ? entry : null;
  };

  /**
   * True while a step is being written: from the press until its draft block stands in the text, and while a
   * step's draft streams in the open chapter. The other AI commands wait for it (chapterReview.js waitReason,
   * `generating`), and Magnum Opus's tile shows it running. It follows the step's draft, not the bar: closing
   * the bar while the step is written changes nothing here (review of the stage, C-02).
   * @param {object|null} info the suggestion bar's BarInfo of the open chapter
   */
  function isWriting(info) {
    if (starting) return true;
    if (!isRecord(info) || info.blockStatus !== 'streaming') return false;
    return !!ownDraft(info, info.chapterId);
  }

  /** The same for one chapter: a step of it is being started, or its step's draft streams on screen. */
  function writingIn(chapterId, info) {
    if (chapterId == null) return false;
    if (startingIn(chapterId)) return true;
    return isRecord(info) && info.chapterId === chapterId && info.blockStatus === 'streaming' && !!ownDraft(info, chapterId);
  }

  /**
   * What the bar shows for the open chapter, or null when no run belongs to it.
   * @param {{chapterId: string|null, info?: object|null, aiOff?: boolean, held?: string|null, noAIMessage?: string,
   *   aiOffMessage?: string}} input  held: why Magnum Opus waits now (waitReason), or null
   * @returns {null | {chapterId, place, phase: 'starting'|'writing'|'pending'|'idle'|'other-draft'|'done'|'empty',
   *   title: string, step: null|{number: number, total: number, text: string}, note: string|null,
   *   primary: null|{label: string, disabled: boolean, title: string|undefined}, showPlace: boolean}}
   */
  function view({ chapterId, info = null, aiOff = false, held = null, noAIMessage = '', aiOffMessage = '' } = {}) {
    if (!run || chapterId == null || run.chapterId !== chapterId) return null;
    const chapter = findChapter(chapterId);
    if (!chapter) return null;
    const beats = normalizeBeats(chapter.beats);
    const stepOf = (beatId) => {
      const position = beatPosition(beats, beatId);
      return position ? { number: position.index + 1, total: position.total, text: beats[position.index].text } : null;
    };
    const next = nextBeat(beats);
    const own = ownDraft(info, chapterId);
    const base = { chapterId, place: run.place, showPlace: false, primary: null, show: false };

    if (startingIn(chapterId)) {
      const step = next ? stepOf(next.id) : null;
      return { ...base, phase: 'starting', title: titleOf(step), step, note: OUTLINE_RUN_TEXT.starting };
    }
    if (own) {
      const step = stepOf(own.beatId);
      const writing = info.blockStatus === 'streaming';
      // The draft may stand out of sight (at the end of a long chapter): the bar offers a way to it
      return { ...base, phase: writing ? 'writing' : 'pending', title: titleOf(step), step, note: writing ? OUTLINE_RUN_TEXT.writing : OUTLINE_RUN_TEXT.pending, show: true };
    }

    const last = run.last;
    const lastNumber = last ? (beatPosition(beats, last.beatId) || { index: -1 }).index + 1 : 0;
    // The outline was emptied while the bar is open: it says so, not that the outline is written (review C-14 of P8)
    if (beats.length === 0) {
      return { ...base, phase: 'empty', title: OUTLINE_RUN_TEXT.title, step: null, note: OUTLINE_RUN_TEXT.noBeats };
    }
    if (!next) {
      return { ...base, phase: 'done', title: `${OUTLINE_RUN_TEXT.title} · ${OUTLINE_RUN_TEXT.allDoneTitle}`, step: null, note: OUTLINE_RUN_TEXT.allDone };
    }
    const step = stepOf(next.id);
    let note = null;
    if (last && last.decision === 'accepted' && lastNumber > 0) note = OUTLINE_RUN_TEXT.accepted(lastNumber);
    if (last && last.decision === 'rejected' && last.beatId === next.id) note = OUTLINE_RUN_TEXT.rejected;
    const again = !!last && last.decision === 'rejected' && last.beatId === next.id;

    // Another draft (Kirjoita kohdistimeen of Pikamuokkaus) waits in the chapter: a chapter holds one at a time
    const otherDraft = isRecord(info) && info.chapterId === chapterId && !!info.blockStatus;
    const reason = aiOff ? aiOffMessage
      : chapter.noAI === true ? noAIMessage
      : otherDraft ? OUTLINE_RUN_TEXT.otherDraft
      : held || null;
    return {
      ...base,
      phase: otherDraft ? 'other-draft' : 'idle',
      title: titleOf(step),
      step,
      note: otherDraft ? OUTLINE_RUN_TEXT.otherDraft : note,
      showPlace: true,
      primary: { label: again ? OUTLINE_RUN_TEXT.retry : OUTLINE_RUN_TEXT.next, disabled: !!reason, title: reason || undefined }
    };
  }

  function titleOf(step) {
    return step ? `${OUTLINE_RUN_TEXT.title} · ${OUTLINE_RUN_TEXT.step(step.number, step.total)}` : OUTLINE_RUN_TEXT.title;
  }

  /** The run that is open: { chapterId, place, status } or null. */
  function current() {
    return run ? { chapterId: run.chapterId, place: run.place, status: startingIn(run.chapterId) ? 'starting' : 'idle' } : null;
  }

  /** Whether the draft on screen (BarInfo of the open chapter) is a step's of this run's chapters. */
  function isStepDraft(info) {
    return !!(isRecord(info) && ownDraft(info, info.chapterId));
  }

  /** The step a draft was written for, or null: { chapterId, beatId }. */
  function stepOfBlock(blockId) {
    const entry = tracked.get(blockId);
    return entry ? { chapterId: entry.chapterId, beatId: entry.beatId } : null;
  }

  /** Another project: nothing of this one stays. */
  function reset() {
    epoch += 1;
    run = null;
    starting = null;
    tracked.clear();
    changed();
  }

  return { open, close, setPlace, writeNext, onBlockDecision, isWriting, writingIn, isStepDraft, view, current, stepOfBlock, reset };
}

// ---------------------------------------------------------------------------
// The two commands on screen: whether they can run, and why not (menu spec B.8)
// ---------------------------------------------------------------------------

/**
 * Kirjoita rungosta and Ehdota runko of one chapter, for every place that shows them (the Runko section, the
 * card's popover, the Tekoäly tab). The order of the reasons is the rule:
 *   1. Tekoäly pois, then a chapter marked "Ei tekoälylle": the outline is still written by hand, the two send nothing;
 *   2. the chapter's own state: for Kirjoita rungosta no outline or every step written (`empty`), then a draft that
 *      waits in the chapter; for Ehdota runko no summary, proposals that wait, a full outline;
 *   3. the waiting rule (chapterReview.js waitReason): another AI command runs. A command's own run is no reason:
 *      it is `busy`.
 * There is no model rule: like the other commands of the request layer, a request without a model fails after the
 * press with the request layer's reason (review of the stage, C-05).
 *
 * `write.empty` is apart from `write.reason`: in the Runko section, where the editor is on screen, it disables the
 * button; elsewhere the command is enabled and opens the Runko editor (with the hint when there is no outline).
 *
 * @param {object} input
 * @param {object} input.chapter the chapter (beats, beatProposals and the summary are read from it)
 * @param {boolean} [input.hasSummary] the chapter has a summary in use (chapterSummary.readSummary)
 * @param {boolean} [input.aiOff] Tekoäly pois
 * @param {boolean} [input.writing] a step of this chapter is being written now
 * @param {boolean} [input.generating] a step is being written anywhere (Magnum Opus runs)
 * @param {boolean} [input.proposing] Ehdota runko runs for this chapter
 * @param {boolean} [input.draftWaits] a draft (of any tool) waits in this chapter
 * @param {{busy?: string|null, checkRunning?: boolean}} [input.held] what else runs (as waitReason reads it)
 * @param {{aiOff: string, noAI: string, noBeats: string, allDone: string, otherDraft: string, noSummary: string,
 *   waiting: string, full: string}} input.texts
 * @returns {{write: {reason: string|null, empty: string|null, busy: boolean},
 *   propose: {reason: string|null, busy: boolean}}}
 */
function outlineCommandState(input) {
  const given = isRecord(input) ? input : {};
  const texts = isRecord(given.texts) ? given.texts : {};
  const chapter = isRecord(given.chapter) ? given.chapter : {};
  const beats = normalizeBeats(chapter.beats);
  const held = isRecord(given.held) ? given.held : {};
  const writing = given.writing === true;
  const generating = writing || given.generating === true || held.generating === true;
  const proposing = given.proposing === true;
  const common = given.aiOff === true ? texts.aiOff || null : chapter.noAI === true ? texts.noAI || null : null;

  const empty = beats.length === 0 ? texts.noBeats || null : !nextBeat(beats) ? texts.allDone || null : null;
  const writeOwn = !writing && given.draftWaits === true ? texts.otherDraft || null : null;
  // A step of another chapter being written holds this one: Magnum Opus writes one step at a time
  const writeWait = writing ? null : generating ? waitReason('outline', { generating: true }) : waitReason('write', held);

  const proposeOwn = given.hasSummary !== true ? texts.noSummary || null
    : proposalsOf(chapter).length > 0 ? texts.waiting || null
      : beats.length >= BEATS.MAX_BEATS ? texts.full || null : null;
  const proposeWait = proposing ? null : waitReason('outline', { ...held, generating });

  return {
    write: { reason: common || writeOwn || writeWait || null, empty: common ? null : empty, busy: writing },
    propose: { reason: common || proposeOwn || proposeWait || null, busy: proposing }
  };
}

/**
 * What Kirjoita rungosta does after the run was asked to open (open's result): open the bar, open the Runko
 * editor (with the hint when the chapter has no outline, with a notice when every step is written), or say why
 * not. The command never sends a request itself: only the bar's Kirjoita seuraava askel does (review of the
 * stage, A-05).
 * @param {{ok: boolean, code?: string}} opened
 * @returns {'bar'|'editor-hint'|'editor-done'|'noAI'|'no-chapter'}
 */
function startAction(opened) {
  if (isRecord(opened) && opened.ok === true) return 'bar';
  const code = isRecord(opened) ? opened.code : null;
  if (code === 'no-beats') return 'editor-hint';
  if (code === 'all-done') return 'editor-done';
  if (code === 'noAI') return 'noAI';
  return 'no-chapter';
}

/**
 * Which bar the editor's dock shows (R-62: one occupant). Pending suggestions first (the bar of Kirjoita rungosta yields
 * to the suggestion bar, A7). Then a running voice edit: while the microphone listens, or the edit's request runs, the
 * voice bar shows it whatever else is open (the final review, S2-02: with the outline bar open the author never saw
 * `Kuunnellaan – puhu nyt`). Then the outline bar, which keeps the dock over a selection: Kohdistimeen reads the
 * selection, and the voice edit can be started from the menu. Then the voice bar for a selection, then the suggestion
 * bar's other states.
 * @param {{suggestionsPending?: boolean, outline?: boolean, voiceShown?: boolean, voiceActive?: boolean}} input
 *   outline: the outline bar has something to show; voiceShown: the voice bar would show (a selection, AI on, the
 *   chapter not marked); voiceActive: the voice edit listens or its request runs
 * @returns {'suggestions'|'voice'|'outline'}
 */
function dockOccupant(input) {
  const given = isRecord(input) ? input : {};
  if (given.suggestionsPending === true) return 'suggestions';
  if (given.voiceShown === true && given.voiceActive === true) return 'voice';
  if (given.outline === true) return 'outline';
  if (given.voiceShown === true) return 'voice';
  return 'suggestions';
}

/**
 * Näytä luonnos: how much further down the page goes, after the draft's start was brought near the top, so that the
 * draft's foot (its last lines and the row Hylkää · Uusi yritys · Hyväksy) stands `gap` px above the dock's occupant.
 * At 1024 × 640 the bar of Kirjoita rungosta covered that row (the final review, S1-F01). When the draft is taller than
 * the room above the bar, its foot wins: the buttons are what the author needs to reach. 0 when nothing lies under the
 * bar. All values in px of the window.
 * @param {{blockBottom: number, barTop: number|null, gap?: number}} input  barTop: null when the dock is empty
 * @returns {number}
 */
function draftScrollStep(input) {
  const given = isRecord(input) ? input : {};
  const bottom = Number(given.blockBottom);
  const bar = Number(given.barTop);
  const gap = Number.isFinite(given.gap) ? Math.max(0, given.gap) : 16;
  if (given.barTop == null || !Number.isFinite(bottom) || !Number.isFinite(bar)) return 0;
  return Math.max(0, Math.ceil(bottom - (bar - gap)));
}

module.exports = { createOutlineRun, outlineCommandState, startAction, dockOccupant, draftScrollStep, OUTLINE_RUN_TEXT, PLACES };
