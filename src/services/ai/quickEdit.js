/**
 * Quick edit controller (Cmd+K, the right-click "Tekoäly" submenu, write at cursor, and since the long-manuscript
 * stage P11 the voice edit's request, editPassage)
 *
 * Owns the flow between the inline prompt, the model request and the
 * suggestion layer. Every dependency is injected, so the whole flow runs in
 * tests without an editor, a model or a DOM (test/services/quickEdit.test.js).
 *
 * Rules that hold everywhere in this file:
 * - Nothing is written to the manuscript here. An edit becomes suggestions
 *   (proposeChanges), generated text an insert block; the author accepts.
 * - One request at a time.
 * - Offsets are never converted to "the document now": changes of a model
 *   rewrite are offsets in the captured range's text and are proposed with
 *   its rangeId; changes of the Kielenhuolto run are offsets in its baseText.
 * - A result is used only when the request layer accepted it. No tags are
 *   parsed here.
 */

const { actionsFor, findAction, menuEntries, addSavedPrompt, removeSavedPrompt } = require('./actions.js');
const {
  LIMITS,
  QUICK_EDIT_THINKING,
  ACTION_SENDS_AT_ONCE,
  editTask,
  refineMessages,
  writeTask,
  previewUnmask,
  promptMessage
} = require('./editRequest.js');
const { resolveEditTarget } = require('../../editor/promptTarget.js');
const { findChapter: findInTree } = require('../project/chapterTimes.js');
const { createState, reduce } = require('../../editor/inlinePromptState.js');

const MAX_SESSIONS = 30;
const MAX_WRITES = 20;
const TITLE_CHARS = 40;
const DETAIL_CHARS = 400;
const REWRITE_RATIO = 0.3;
const WRITE_LABEL = 'Kirjoita kohdistimeen';
// A step of a chapter's outline (writeStep, long-manuscript stage P8): Magnum Opus's command
const STEP_LABEL = 'Kirjoita rungosta';
const STEP_GONE_TEXT = 'Askelta ei enää ole luvun rungossa.';
const BUSY_TEXT = 'Edellinen tekoälypyyntö on vielä käynnissä.';
const PROMPT_OPEN_TEXT = 'Pikamuokkaus on auki. Sulje se ensin.';
// Pysäytä tekoäly before anything was sent (the wait for the base forms): the words of a stopped request elsewhere
// (inlinePromptState's 'cancelled', outlinePass's OUTLINE_TEXT.stopped)
const REQUEST_STOPPED_TEXT = 'Pyyntö pysäytettiin.';
// The action of a write's draft and request: a step of an outline, or a write at the caret
const actionOf = (record) => (record.step ? record.step.action : 'write-here');
const labelOf = (record) => (record.step ? record.step.actionLabel : WRITE_LABEL);
const STOPPED_NOTE = 'Pysäytetty. Teksti on leikattu viimeiseen kokonaiseen virkkeeseen.';
const CUT_NOTE = 'Vastaus katkesi pituusrajaan. Teksti on leikattu viimeiseen kokonaiseen virkkeeseen.';
const RESERVED_TAG = /<\/?teksti/i;
// ⌘K or Muokkaa ▸ Pikamuokkaus… with no chapter on screen (Korttinäkymä, an empty project): the item is
// there, so it says why nothing opens (the wording of Liitä muokkauksina, pasteEdits.js)
const NO_EDITOR_TEXT = 'Pikamuokkaus toimii, kun jokin luku on auki.';
// A step's chapter was left while its request waited for Voikko's base forms (review C-14 of stage P8: the answer was
// NO_EDITOR_TEXT, which is not what happened)
// Uusi yritys of a step's draft whose record is gone (review C-12 of stage P8)
const STEP_RETRY_GONE_TEXT = 'Askeleen luonnosta ei voi enää kirjoittaa uudelleen tästä. Hylkää luonnos ja kirjoita askel uudelleen rungon palkista.';
const STEP_CHAPTER_LEFT_TEXT = 'Askelta ei kirjoitettu, koska avasit toisen luvun. Mitään ei lähetetty.';
// A draft whose chapter was left while it was written: the notice says why it stopped (review A-08 of stage P8), and its
// Näytä opens the chapter at the draft
const DRAFT_LEFT_TEXT = (title) => `${title ? `Luvun ”${title}” luonnoksen` : 'Luonnoksen'} kirjoittaminen pysähtyi, koska avasit toisen luvun.`;
const SHOW_TEXT = 'Näytä';
// The context row's name for the rule text of a built-in quick action ("oma ohje" is what the author wrote)
const ACTION_INSTRUCTION_LABEL = 'ohje';
// Liminal Engine's answer into the text (insertDraft, suggestText; long-manuscript stage P9)
const ANSWER_NO_EDITOR_TEXT = 'Vastauksen voi lisätä, kun jokin luku on auki.';
const ANSWER_EMPTY_TEXT = 'Vastauksessa ei ole tekstiä.';
const ANSWER_NO_SENTENCE_TEXT = 'Vastaus jäi kesken ennen ensimmäisen virkkeen loppua.';
const TARGET_GONE_TEXT = 'Valittu kohta on muuttunut kysymyksen jälkeen. Ehdotuksia ei tehty.';
// An edit of a passage without the prompt (editPassage: Muokkaa valintaa puhumalla, long-manuscript stage P11): the
// passage changed before anything was sent (while the instruction was spoken), or no instruction came
const PASSAGE_GONE_TEXT = 'Valittu teksti on muuttunut. Mitään ei lähetetty.';
const PASSAGE_NO_INSTRUCTION_TEXT = 'Ohjetta ei saatu. Mitään ei lähetetty.';
// The chapter of the press is no longer the one on screen (another chapter opened while the instruction was spoken,
// or no chapter is open): Liminal Engine's 'Vastauksen voi lisätä…' does not fit, nothing was sent (P11 review C-03)
const PASSAGE_NO_CHAPTER_TEXT = 'Valinnan luku ei ole enää auki. Mitään ei lähetetty.';
// The chapter was marked "Ei tekoälylle" while the request was on its way (the final review, S2-01 and S2-04): the
// request had gone, so 'Mitään ei lähetetä.' is not true; what came is dropped and nothing of it enters the text
const DRAFT_PROTECTED_TEXT = 'Luku merkittiin ”Ei tekoälylle”, joten luonnos hylättiin. Tekstiin ei lisätty mitään.';
const ANSWER_PROTECTED_TEXT = 'Luku merkittiin ”Ei tekoälylle”, joten vastausta ei käytetty. Tekstiin ei tehty ehdotuksia.';
// Kielenhuolto's changes came and none could be placed in the text (another suggestion in the way, a mismatch)
const UNPLACED_TEXT = 'Ehdotuksia ei voitu sijoittaa tekstiin.';

// Why Lähetä, Kirjoita and the quick actions are disabled while no model is chosen (menu spec B.8)
const NO_MODEL_REASON = 'Valitse ensin malli';
// Token numbers are grouped like every other count (5 200); the formatter is taken when the text is built
const overBudgetText = (built) => {
  const { formatCount } = require('../format.fi.js');
  return `Teksti on liian pitkä tälle mallille: noin ${formatCount(built.totalTokens)} tokenia, tilaa ${formatCount(built.budgetTokens)}. Lyhennä valintaa tai vaihda mallia.`;
};
/**
 * Where a write at the caret lands. Notes and underline tags are only marks in
 * the editor, so the caret can stand inside one, and inside a word: the draft
 * then goes after the note, the underlined span or the word, never into it
 * (blockInsertText adds the spaces). A heading line (# Otsikko) is not text to write into: with the caret inside it, or
 * at the start of the chapter's own heading (a chapter opened from the sidebar has its caret there), the draft goes
 * after the heading as a paragraph of its own, as a step of Kirjoita rungosta goes after the line the caret is in (P9
 * review A-08). At the start of a later heading the draft goes before it, where the author put the caret.
 * textTools is taken when needed (contract 0.7).
 */
const HEADING_LINE = /^[ \t]*#{1,6}(?:[ \t]|$)/;
function writePlace(value, pos) {
  const { WORD_CHAR, TODO_PATTERN_SOURCE, UNDERLINE_PATTERN_SOURCE } = require('../../editor/textTools.js');
  const source = String(value == null ? '' : value);
  let at = Math.max(0, Math.min(source.length, Number.isFinite(pos) ? pos : source.length));
  const lineStart = source.lastIndexOf('\n', at - 1) + 1;
  let lineEnd = source.indexOf('\n', at);
  if (lineEnd === -1) lineEnd = source.length;

  if (HEADING_LINE.test(source.slice(lineStart, lineEnd))) {
    const atLineStart = source.slice(lineStart, at).trim() === '';
    const firstLine = source.slice(0, lineStart).trim() === '';
    if (!atLineStart || firstLine) return lineEnd;
  }

  const marks = new RegExp(`${TODO_PATTERN_SOURCE}|${UNDERLINE_PATTERN_SOURCE}|<\\/?u>`, 'g');
  for (const match of source.slice(lineStart, lineEnd).matchAll(marks)) {
    const from = lineStart + match.index;
    const to = from + match[0].length;
    if (from < at && at < to) at = to;
  }
  if (at > lineStart && at < lineEnd && WORD_CHAR.test(source[at - 1]) && WORD_CHAR.test(source[at])) {
    while (at < lineEnd && WORD_CHAR.test(source[at])) at += 1;
  }
  return at;
}

/**
 * Where a step of an outline (writeStep) lands at the caret. A step is a scene part of one to three paragraphs,
 * so it never goes inside a paragraph: with the caret in the middle of one it goes after the paragraph, and with
 * the caret at a paragraph's start (only spaces before it on its line) before it. blockInsertText then makes it
 * a paragraph of its own (review of the stage, A-02: a step split a sentence in two).
 */
function stepPlace(value, pos) {
  const source = String(value == null ? '' : value);
  const at = Math.max(0, Math.min(source.length, Number.isFinite(pos) ? pos : source.length));
  const lineStart = source.lastIndexOf('\n', at - 1) + 1;
  if (!source.slice(lineStart, at).trim()) return at;
  const lineEnd = source.indexOf('\n', at);
  return lineEnd === -1 ? source.length : lineEnd;
}

// The draft of a step can start out of sight (at the end of a long chapter): the page goes to it, unless its
// place is on screen with room under it for the text that streams in (review of the stage, A-01). The bar of
// Kirjoita rungosta covers the foot of the editor, so the place goes near the top: an eighth of the height.
function showDraftPlace(editor, pos) {
  if (!editor || typeof editor.scrollToPos !== 'function') return;
  const height = Number(editor.clientHeight) || 0;
  const line = typeof editor.lineTopOf === 'function' ? editor.lineTopOf(pos) : null;
  if (line && height > 0 && line.top >= 0 && line.bottom <= height * 0.5) return;
  editor.scrollToPos(pos, Math.round(height / 8));
}

const repairedNote = (count) => (
  count === 1
    ? '1 suojattu kohta puuttui vastauksesta, ja se palautettiin paikalleen.'
    : `${count} suojattua kohtaa puuttui vastauksesta, ja ne palautettiin paikalleen.`
);

/**
 * @param {object} deps see the list in the task brief: getView, getEditor, getProject, getChapterId, settings, ai,
 *   modelLabel, text, context, projectKind, controller, ui, and the optional normalizeTypography,
 *   proofreadSelection, reportContext, schedule, now, writeAtCursor, confirmDelete, notify, showDraft
 *   (confirmDelete(savedPrompt) → boolean | Promise<boolean>: asked before a saved prompt is deleted;
 *   notify(kind, text, options?): the word for an insert block's outcome that has no prompt to show it in;
 *   showDraft(chapterId): opens that chapter at its draft block, the Näytä of a notice about another chapter)
 * @returns {{ open(options?: object): boolean, writeStep(options: object): Promise<object>,
 *             insertDraft(options: object): object, suggestText(options: object): object,
 *             editPassage(options: object): Promise<object>, checkPassage(options: object): object|null,
 *             host: { handle(intent: object, view: object): void },
 *             isPromptFocused(): boolean, fieldOwnsUndo(): boolean, blocksMenuAction(action: string): boolean,
 *             contextChanged(): void, contextChecked(built: object): void, cancelAll(): void, reset(): void }}
 */
function createQuickEdit(deps) {
  const { getView, getEditor, getProject, getChapterId, settings, ai, modelLabel, text, context, projectKind, controller, ui } = deps;
  const normalizeTypography = typeof deps.normalizeTypography === 'function' ? deps.normalizeTypography : null;
  const proofreadSelection = typeof deps.proofreadSelection === 'function' ? deps.proofreadSelection : null;
  const reportContext = typeof deps.reportContext === 'function' ? deps.reportContext : () => {};
  const schedule = typeof deps.schedule === 'function' ? deps.schedule : (fn) => fn();
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
  const writeAtCursor = deps.writeAtCursor === true;
  const confirmDelete = typeof deps.confirmDelete === 'function' ? deps.confirmDelete : null;
  const notify = typeof deps.notify === 'function' ? deps.notify : () => {};
  // showDraft(chapterId): the app opens that chapter at its draft block (Näytä of a notice about another chapter)
  const showDraft = typeof deps.showDraft === 'function' ? deps.showDraft : null;
  // Voikko's base forms of the chapter as it is now and of the words of the instruction (long-manuscript stage
  // P6): lemmasReady(chapterId, text, [instruction]) gives null when there is nothing to wait for, else a
  // promise that ends when they are there or a moment has passed (lemmaCache.js ready)
  const lemmasReady = typeof deps.lemmasReady === 'function' ? deps.lemmasReady : null;
  // The client's Pysäytä tekoäly (aiClient.onCancelAll): it reaches a run that is still waiting for those base forms
  const onCancelAll = ai && typeof ai.onCancelAll === 'function' ? (listener) => ai.onCancelAll(listener) : null;

  let sessions = [];        // edit sessions of this project, oldest first (memory only)
  let writes = [];          // one record per insert block, for "Uusi yritys"
  let prompt = null;        // the open prompt: { view, mode, rangeId, state, session, chapterId, last }
  let active = null;        // the running request: { kind, handle, view, prompt?, record? }
  let closingSelf = false;  // true while this controller closes the prompt
  let modelList = null;     // the gateway's models, once loaded
  let counter = 0;
  let generation = 0;       // one more on every reset (another project): a run of an earlier one says nothing

  const nextId = (prefix) => `${prefix}${++counter}`;

  // ---------------------------------------------------------------------------
  // Small readers
  // ---------------------------------------------------------------------------

  // Off, or not known yet: nothing of this feature may show
  const aiOn = () => settings.isLoaded() && settings.get('aiOff', false) === false;
  const savedPrompts = () => settings.get('savedPrompts', []);
  const prefs = () => ({ otherModel: null, length: 'paragraph', ...(settings.get('quickEdit', null) || {}) });
  const project = () => getProject() || {};
  // A chapter of the project by its id, also one under another chapter (chapterTimes.findChapter); its title for a notice
  const findChapter = (id) => (id == null ? null : findInTree(project().structure, id));
  const chapterTitle = (id) => {
    const chapter = findChapter(id);
    return chapter && typeof chapter.title === 'string' ? chapter.title.trim() : '';
  };
  const chipList = (kind, saved) => actionsFor(kind, saved).map(({ id, label, builtin }) => ({ id, label, builtin }));
  const viewAttempt = ({ id, title, modelName, changeCount, note }) => ({ id, title, modelName, changeCount, note });
  // A long instruction is cut at a word's end where it can be, and says that it was cut
  const titleOf = (instruction) => {
    const whole = String(instruction).trim();
    return whole.length > TITLE_CHARS ? `${whole.slice(0, TITLE_CHARS).trimEnd()}…` : whole;
  };

  const pendingOf = (editor, groupId) => {
    if (!groupId || !editor || typeof editor.getSuggestions !== 'function') return [];
    const snapshot = editor.getSuggestions();
    return (snapshot && snapshot.pending ? snapshot.pending : []).filter((item) => item.groupId === groupId);
  };

  function setState(p, next) {
    p.state = next;
    if (prompt === p) ui.updatePrompt(p.view, next);
  }
  const dispatchState = (p, event) => setState(p, reduce(p.state, event));

  // What the field holds again after a stop or a failure: what the author typed
  // for this run. A run not started from the field (Kokeile toisella mallilla)
  // says so with its own fieldText.
  const fieldOf = (run) => (typeof run.fieldText === 'string' ? run.fieldText : run.typed);

  // A failure before anything was sent still has to keep the typed instruction in the field
  function failRun(p, run, error) {
    const sent = reduce(p.state, { type: 'send', instruction: fieldOf(run), title: run.title });
    setState(p, reduce(sent, { type: 'fail', error }));
  }
  const failWith = (p, code) => dispatchState(p, { type: 'fail', error: { code, message: promptMessage(code), detail: '' } });

  // ---------------------------------------------------------------------------
  // Opening and closing
  // ---------------------------------------------------------------------------

  function baseState(mode, kind, extra) {
    const current = project();
    const projectType = projectKind(current) === 'nonfiction' ? 'nonfiction' : 'fiction';
    const modelId = ai.modelFor(mode === 'edit' ? 'edit' : 'prose');
    const stored = prefs();
    return createState({
      mode,
      kind,
      projectType,
      actions: chipList(projectType, savedPrompts()),
      model: { id: modelId, name: modelLabel(modelId) },
      length: stored.length,
      otherModel: stored.otherModel,
      ...extra
    });
  }

  function removeSession(session) {
    sessions = sessions.filter((item) => item !== session);
  }

  // What the target says now: the next Cmd+K finds the session's place by this text
  function targetTextNow(p, editor) {
    const range = editor.getRange(p.rangeId);
    return range ? editor.value.slice(range.from, range.to) : null;
  }

  // Stop a request whose prompt is gone: its result has nowhere to go
  function abandon() {
    const request = active;
    active = null;
    if (request && request.handle) request.handle.cancel();
  }

  function closeSelf(restore) {
    const p = prompt;
    if (!p) return;
    prompt = null;
    if (active && active.prompt === p) abandon();
    if (p.session && p.session.attempts.length === 0) removeSession(p.session);

    const editor = getView() === p.view ? getEditor() : null;
    // Kept as it was when the editor is already gone
    if (p.session && editor) p.session.lastText = targetTextNow(p, editor);

    closingSelf = true;
    try {
      // First the prompt, then its range: 'cursor' and 'selection' read the range
      ui.closePrompt(p.view, { restore });
    } finally {
      closingSelf = false;
    }
    if (editor) editor.releaseRange(p.rangeId);
  }

  function showPrompt(view, coreMode, record) {
    // A caret anchor needs the core's 'write' mode: in 'edit' mode an empty range closes the prompt
    const opened = ui.openPrompt(view, { mode: coreMode, rangeId: record.rangeId, ui: record.state });
    if (opened === false) {
      const editor = getEditor();
      if (editor) editor.releaseRange(record.rangeId);
      return false;
    }
    prompt = record;
    return true;
  }

  function openBlocked(view, editor, mode, pos, code, message) {
    const captured = editor.captureRange(pos, pos, { highlight: false });
    const state = reduce(baseState(mode, mode === 'write' ? 'cursor' : 'selection'), { type: 'block', code, message });
    return showPrompt(view, 'write', { view, mode, rangeId: captured.rangeId, state, session: null, chapterId: getChapterId(), last: null });
  }

  // Where a stored session's text lies inside a new target: an occurrence of
  // `needle` that holds every given suggestion. -1 when there is none.
  function locate(needle, haystack, offset, items) {
    if (typeof needle !== 'string' || !needle) return -1;
    for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) {
      const from = offset + at;
      const to = from + needle.length;
      if (items.every((item) => item.from >= from && item.to <= to)) return at;
    }
    return -1;
  }

  /**
   * Resume (open, step 9): the newest stored session of this chapter whose
   * answer changed nothing and whose original is the target text, or whose
   * suggestions are still pending inside the target. A session whose
   * suggestions have all been decided is over and is dropped.
   * The attempts are rewrites of the session's own text, so they are never
   * shown on another one: when the target is larger (a paragraph around the
   * edited sentence), the session opens on its own text inside it; when that
   * text is no longer there, the place is reported as taken.
   * @returns {{ session: object, from: number, to: number } | { conflict: true } | null}
   */
  function findSession(editor, chapterId, targetText, from, to) {
    for (let i = sessions.length - 1; i >= 0; i -= 1) {
      const session = sessions[i];
      if (session.chapterId !== chapterId || session.attempts.length === 0) continue;
      if (!session.groupId) {
        if (session.original === targetText) return { session, from, to };
        continue;
      }
      const own = pendingOf(editor, session.groupId);
      if (own.length === 0) {
        sessions.splice(i, 1);
        continue;
      }
      const inside = own.filter((item) => item.from >= from && item.to <= to);
      if (inside.length === 0) continue;
      if (session.lastText === targetText) return { session, from, to };
      for (const known of [session.lastText, session.original]) {
        const at = locate(known, targetText, from, inside);
        if (at !== -1) return { session, from: from + at, to: from + at + known.length };
      }
      return { conflict: true };
    }
    return null;
  }

  function openAt(view, editor, { value, start, end, actionId, forceEdit }) {
    const current = project();
    const chapterId = getChapterId();
    const mode = start !== end || forceEdit || !writeAtCursor ? 'edit' : 'write';

    if (context.isBlocked(current, chapterId)) {
      return openBlocked(view, editor, mode, end, 'noAI', context.noAIMessage);
    }

    if (mode === 'write') {
      // A draft already waits in this chapter, and a chapter holds one (brief step 8): say so and show it,
      // instead of a prompt that could only be refused and that would stand over the draft
      const block = typeof editor.getInsertBlock === 'function' ? editor.getInsertBlock() : null;
      if (block && block.state === 'pending') {
        notify('warning', promptMessage('conflict'));
        if (typeof editor.revealPos === 'function' && Number.isFinite(block.pos)) editor.revealPos(block.pos);
        return true;
      }
      const pos = writePlace(value, start);
      // A pending suggestion at the place: the block could not start there either
      const shot = typeof editor.getSuggestions === 'function' ? editor.getSuggestions() : null;
      if (shot && Array.isArray(shot.pending) && shot.pending.some((item) => item.from <= pos && pos <= item.to)) {
        return openBlocked(view, editor, mode, pos, 'conflict', promptMessage('conflict'));
      }
      // A write opened after a selection (open with mode 'write') is anchored at the selection's end, not over it
      const collapsed = editor.selectionStart === editor.selectionEnd;
      const captured = pos === start && collapsed
        ? editor.captureSelection({ fallback: 'caret' })
        : editor.captureRange(pos, pos, { highlight: false });
      if (!captured) return false;
      const state = baseState('write', 'cursor', { canEditParagraph: resolveEditTarget(value, start, start, text).ok });
      return showPrompt(view, 'write', { view, mode, rangeId: captured.rangeId, state, session: null, chapterId, last: null });
    }

    const target = resolveEditTarget(value, start, end, text);
    if (!target.ok) return openBlocked(view, editor, mode, end, target.code, promptMessage(target.code));

    const targetText = value.slice(target.from, target.to);
    if (targetText.length > LIMITS.maxTarget) {
      const message = promptMessage('too-long', { chars: targetText.length, max: LIMITS.maxTarget });
      return openBlocked(view, editor, mode, target.to, 'too-long', message);
    }
    if (RESERVED_TAG.test(targetText)) {
      return openBlocked(view, editor, mode, target.to, 'reserved-tag', promptMessage('reserved-tag'));
    }

    // Resume: the suggestions already show the place, so the target is not marked again
    const found = findSession(editor, chapterId, targetText, target.from, target.to);
    if (found && found.conflict) {
      // A new request here would only collide with the session's own suggestions
      return openBlocked(view, editor, mode, target.to, 'conflict', promptMessage('conflict'));
    }
    const session = found ? found.session : null;
    const captured = session
      ? editor.captureRange(found.from, found.to, { highlight: false })
      : editor.captureRange(target.from, target.to, { highlight: true });
    const extra = session ? { attempts: session.attempts.map(viewAttempt), index: session.index } : {};
    const state = baseState('edit', target.kind, extra);
    if (session) session.rangeId = captured.rangeId;

    const record = { view, mode, rangeId: captured.rangeId, state, session, chapterId, last: null };
    if (!showPrompt(view, 'edit', record)) return false;

    if (actionId && actionId !== 'custom' && ACTION_SENDS_AT_ONCE) runAction(record, actionId, '');
    return true;
  }

  function open(options) {
    const { actionId = null, requireSelection = false, mode = null } = options || {};
    if (!aiOn()) return false;
    const view = getView();
    const editor = getEditor();
    if (!view || !editor) {
      // The right-click submenu exists only over the manuscript: it never gets here without an editor
      if (!requireSelection) notify('info', NO_EDITOR_TEXT);
      return false;
    }

    // A draft is being written into the text: Cmd+K waits for it
    const block = typeof editor.getInsertBlock === 'function' ? editor.getInsertBlock() : null;
    if (block && block.status === 'streaming') return true;

    if (prompt && prompt.view === view && ui.getPrompt(view)) {
      if (!requireSelection) ui.focusPrompt(view);
      return true;
    }
    if (prompt) {
      // The prompt went away with its target or its editor
      if (active && active.prompt === prompt) abandon();
      prompt = null;
    }

    // The selection is read from the editor now, never from an earlier copy
    const value = editor.value;
    let start = Math.min(editor.selectionStart, editor.selectionEnd);
    const end = Math.max(editor.selectionStart, editor.selectionEnd);
    if (requireSelection && start === end) return false;
    // The write prompt (Työkalut ▸ Tekoäly ▸ Kirjoita tekoälyn kanssa…, long-manuscript stage P8): at the caret,
    // or after a selection, never over it
    if (mode === 'write' && writeAtCursor) start = end;

    return openAt(view, editor, { value, start, end, actionId, forceEdit: false });
  }

  // ---------------------------------------------------------------------------
  // Edit flow
  // ---------------------------------------------------------------------------

  // The captured text no longer stands (part of an attempt was accepted, or the
  // author typed in the target): take the range as it is now. The prompt is
  // pointed at the new range before the old one is released, or it would
  // close with it.
  function recapture(p, editor, range, highlight) {
    const target = editor.captureRange(range.from, range.to, { highlight });
    const old = p.rangeId;
    p.rangeId = target.rangeId;
    if (p.session) p.session.rangeId = target.rangeId;
    ui.openPrompt(p.view, { mode: 'edit', rangeId: target.rangeId, ui: p.state });
    editor.releaseRange(old);
    return editor.getRange(target.rangeId) || { from: target.from, to: target.to, text: target.text, intact: true };
  }

  function sessionOf(p) {
    if (!p.session) {
      p.session = {
        id: nextId('q'),
        chapterId: p.chapterId,
        original: '',
        instruction: '',
        typed: '',
        log: '',
        title: '',
        actionId: null,
        task: null,
        built: null,
        mask: null,
        attempts: [],
        index: -1,
        groupId: null,
        lastText: null,
        rangeId: p.rangeId,
        instructionLabel: null,
        contextRev: 0,
        exclude: undefined,
        include: undefined
      };
    }
    // The session in use is the newest one
    removeSession(p.session);
    sessions.push(p.session);
    while (sessions.length > MAX_SESSIONS) sessions.shift();
    return p.session;
  }

  function runAction(p, actionId, extraText) {
    const action = findAction(actionId, savedPrompts());
    if (!action) return;
    const extra = String(extraText || '').trim();
    const instruction = extra ? `${action.prompt}\nLisäohje: ${extra}` : action.prompt;
    runEdit(p, {
      kind: 'edit',
      actionId: action.id,
      instruction,
      typed: extra,
      // The log gets the author's own words: never the text of a built-in prompt
      log: action.builtin ? extra : instruction,
      title: action.label,
      // The row names a built-in prompt's rule text "ohje", not the author's own instruction
      instructionLabel: action.builtin ? ACTION_INSTRUCTION_LABEL : null
    });
  }

  // A request is built only when the base forms of the chapter's text and of the instruction's words are in
  // (or a moment has passed): the entries its context mentions are then found in their inflected forms, also
  // a name the author wrote only in the instruction ("Kirjoita Pekan lähdöstä"; review of the stage, C-05).
  // With nothing to wait for the run starts in the same call, as it always did; during the wait a second
  // press starts nothing. `holder` is what the wait belongs to: the prompt, or the record of a draft.
  // Pysäytä tekoäly during the wait (the client's cancelAll, heard through onCancelAll) ends it at once: nothing is
  // built or sent, and `stopped` tells the owner a moment later (P9 follow-up, review A-03; Liminal Engine's panel
  // does the same, C-07). A stop that comes with another project (openProject stops everything, then resets this
  // controller) finds the owner gone by then, so it says nothing.
  function whenLemmas(holder, chapterId, instruction, go, stopped) {
    if (holder.awaitingLemmas) return;
    const editor = getEditor();
    let waiting = null;
    if (lemmasReady && editor) {
      try {
        const words = typeof instruction === 'string' && instruction.trim() !== '' ? [instruction] : [];
        waiting = lemmasReady(chapterId, editor.value, words);
      } catch (error) {
        waiting = null;
      }
    }
    if (!waiting || typeof waiting.then !== 'function') {
      go();
      return;
    }
    holder.awaitingLemmas = true;
    let over = false;
    let unlisten = null;
    const end = (next) => {
      if (over) return;
      over = true;
      holder.awaitingLemmas = false;
      if (unlisten) unlisten();
      next();
    };
    if (onCancelAll) {
      try {
        const off = onCancelAll(() => end(() => {
          if (typeof stopped === 'function') Promise.resolve().then(stopped);
        }));
        unlisten = typeof off === 'function' ? off : null;
      } catch (error) {
        unlisten = null;
      }
    }
    const start = () => end(go);
    waiting.then(start, start);
  }

  // The wait of the open prompt; a prompt that was closed meanwhile is stopped by the run's own first check. A stop
  // during the wait leaves the field as it is and says so under it (the words of the prompt's own stop)
  function afterLemmas(p, instruction, go) {
    if (prompt !== p) {
      go();
      return;
    }
    whenLemmas(p, p.chapterId, instruction, go, () => {
      if (prompt === p) dispatchState(p, { type: 'note', note: REQUEST_STOPPED_TEXT });
    });
  }

  function runEdit(p, run) {
    afterLemmas(p, run.instruction, () => runEditNow(p, run));
  }

  /**
   * Steps 1–8 of the edit flow.
   * run = { kind: 'edit', instruction, typed, log, title, actionId?, overrideModel?, attemptTitle?, instructionLabel? }
   */
  function runEditNow(p, run) {
    const editor = getEditor();
    if (prompt !== p || !editor || active || !aiOn()) return;

    let range = editor.getRange(p.rangeId);
    if (!range || range.from === range.to) {
      closeSelf('none');
      return;
    }
    if (!range.intact) range = recapture(p, editor, range, p.state.phase !== 'result');
    const original = range.text;
    if (!original.trim()) {
      closeSelf('none');
      return;
    }

    const current = project();
    const session = sessionOf(p);
    const sameBase = session.original === original && session.instruction === run.instruction;
    session.original = original;
    session.instruction = run.instruction;
    session.typed = run.typed;
    session.log = run.log;
    session.title = run.title;
    session.actionId = run.actionId || null;
    session.instructionLabel = run.instructionLabel || null;
    p.last = run;

    if (run.actionId === 'proofread' && proofreadSelection) {
      session.task = null;
      session.built = null;
      session.mask = null;
      runProofread(p, session, run, range);
      return;
    }

    // A suggestion of something else in the target: a rewrite is proposed whole or not at all,
    // so the answer could not be shown. Refused before anything is sent.
    if (foreignPendingIn(editor, range, session)) {
      failRun(p, run, { code: 'conflict', message: promptMessage('conflict'), detail: '' });
      return;
    }

    const mask = text.maskSpans(original, { structure: original.includes('\n') });
    const task = editTask({
      instruction: run.instruction,
      target: mask.text,
      placeholderRule: mask.spans.length ? text.placeholderInstruction(current.language) : '',
      language: current.language,
      instructionLabel: run.instructionLabel || undefined
    });
    const built = context.build({
      task,
      project: current,
      chapterId: p.chapterId,
      text: editor.value,
      selection: { from: range.from, to: range.to },
      role: 'edit',
      model: run.overrideModel,
      answerTokens: task.answerTokens,
      exclude: session.exclude,
      include: session.include
    });

    session.task = task;
    session.mask = mask;
    // A built request belongs to one model. The session keeps the one of its
    // own model, for "Tarkenna"; a run on another model leaves it alone as
    // long as the text and the instruction are still the same.
    if (!run.overrideModel || !sameBase) session.built = null;

    if (built.blocked) {
      const noAI = built.blocked === 'noAI';
      dispatchState(p, { type: 'block', code: built.blocked, message: noAI ? context.noAIMessage : promptMessage('no-paragraph') });
      return;
    }
    if (built.overBudget) {
      failRun(p, run, { code: 'over-budget', message: overBudgetText(built), detail: '' });
      return;
    }
    if (!run.overrideModel) session.built = built;

    // The base of the attempt this request may bring. It goes with the attempt,
    // not the session: a stopped or failed request must not make "Tarkenna"
    // continue an older attempt as if it were a version of the new text.
    const base = { original, mask, task, built: session.built, contextRev: session.contextRev };

    dispatchState(p, { type: 'send', instruction: fieldOf(run), title: run.title });
    sendEdit(p, session, {
      system: built.system,
      messages: built.messages,
      maxTokens: task.answerTokens,
      mask,
      original,
      base,
      model: run.overrideModel,
      title: run.attemptTitle || run.title,
      meta: { action: 'quick-edit', actionLabel: run.title, instruction: run.log, chapterId: p.chapterId }
    });
  }

  function sendEdit(p, session, { system, messages, maxTokens, mask, original, base, model, title, meta }) {
    const request = { kind: 'edit', prompt: p, view: p.view, handle: null };
    active = request;

    const options = {
      role: 'edit',
      system,
      messages,
      maxTokens,
      thinking: QUICK_EDIT_THINKING,
      original: mask.text,
      onText: (delta, full) => schedule(() => {
        if (active !== request || prompt !== p) return;
        const shown = previewUnmask(text.cleanModelOutput(full, { tag: 'teksti' }).text, mask);
        dispatchState(p, { type: 'delta', preview: shown });
      }),
      meta
    };
    if (model) options.model = model;

    const handle = ai.requestEdit(options);
    request.handle = handle;

    Promise.resolve(handle.result).then(
      (result) => {
        if (active !== request) return;   // reset, or the prompt was closed
        active = null;
        if (prompt !== p) return;
        onEditResult(p, session, result, { mask, original, base, title });
      },
      (error) => {
        // The client never rejects; if it ever does, the author still gets an answer
        if (active !== request) return;
        active = null;
        if (prompt !== p) return;
        const message = `Ei ehdotusta: ${error && error.message ? error.message : String(error)}`;
        dispatchState(p, { type: 'fail', error: { code: 'error', message, detail: '' } });
      }
    );
  }

  function onEditResult(p, session, result, { mask, original, base, title }) {
    if (result.cancelled) {
      dispatchState(p, { type: 'cancelled' });
      return;
    }
    if (!result.accepted) {
      const detail = String(result.text || '').slice(0, DETAIL_CHARS);
      dispatchState(p, { type: 'fail', error: { code: result.reason, message: result.reasonText || '', detail } });
      return;
    }

    // The chapter was marked "Ei tekoälylle" while the request ran (the lead's nit round, found in the final review's
    // fix round): the answer is not used, as the voice edit and a draft drop theirs. Its usage row says why, and the
    // prompt says what happened. Attempts shown before the mark were made before it and stay, as a draft's do
    if (context.isBlocked(project(), p.chapterId)) {
      if (typeof ai.markUnusable === 'function') ai.markUnusable(result, 'marked_protected');
      dispatchState(p, { type: 'fail', error: { code: 'noAI', message: ANSWER_PROTECTED_TEXT, detail: '' } });
      return;
    }

    const un = text.unmaskSpans(result.inner, mask);
    const core = normalizeTypography ? normalizeTypography(un.text, original) : un.text;

    // The target is checked before anything is proposed
    const editor = getEditor();
    const range = editor ? editor.getRange(p.rangeId) : null;
    if (!range || !range.intact) {
      failWith(p, 'changed');
      return;
    }

    showAttempt(p, session, {
      id: nextId('a'),
      title,
      modelId: result.model,
      modelName: modelLabel(result.model),
      core,
      masked: result.inner,
      repaired: un.restored.length + un.repositioned.length,
      base,
      logMeta: result.logMeta,
      changeCount: null,
      note: null
    }, { isNew: true });
  }

  // The Kielenhuolto chip: the same run as the panel's, limited to the target
  function runProofread(p, session, run, range) {
    const editor = getEditor();
    // "Pysäytä" reaches the run through an abort signal, where the platform has one
    const Abort = typeof globalThis === 'object' ? globalThis.AbortController : undefined;
    const abort = typeof Abort === 'function' ? new Abort() : null;
    const request = { kind: 'proofread', prompt: p, view: p.view, handle: { cancel: () => { request.cancelled = true; if (abort) abort.abort(); } }, cancelled: false };
    active = request;
    dispatchState(p, { type: 'send', instruction: fieldOf(run), title: run.title });

    const args = {
      text: editor.value,
      range: { from: range.from, to: range.to },
      chapterId: p.chapterId,
      model: run.overrideModel,
      onProgress: () => {}
    };
    if (abort) args.signal = abort.signal;

    const finish = (outcome) => {
      if (active !== request) return;
      active = null;
      if (prompt !== p) return;
      if (request.cancelled) {
        dispatchState(p, { type: 'cancelled' });
        return;
      }
      if (!outcome || !outcome.ok) {
        const message = outcome && outcome.reasonText ? outcome.reasonText : '';
        dispatchState(p, { type: 'fail', error: { code: 'proofread', message, detail: '' } });
        return;
      }
      // The chapter was marked "Ei tekoälylle" while the run went on (the check of the lead's fixes, P-2 / LC-02): the
      // answer is not used, as an edit's is not (onEditResult); the rows of its requests say why
      if (context.isBlocked(project(), p.chapterId)) {
        if (typeof ai.markUnusable === 'function') {
          const seen = new Set();
          for (const change of outcome.changes || []) {
            const id = change && change.meta && change.meta.requestLogId;
            if (!id || seen.has(id)) continue;
            seen.add(id);
            ai.markUnusable(change.meta, 'marked_protected');
          }
        }
        dispatchState(p, { type: 'fail', error: { code: 'noAI', message: ANSWER_PROTECTED_TEXT, detail: '' } });
        return;
      }
      const logMeta = outcome.logMeta || null;
      const modelId = (logMeta && logMeta.model) || run.overrideModel || ai.modelFor('edit');
      showAttempt(p, session, {
        id: nextId('a'),
        title: run.attemptTitle || run.title,
        modelId,
        modelName: modelLabel(modelId),
        proofread: { changes: outcome.changes || [], baseText: outcome.baseText },
        runNote: outcome.note || null,
        logMeta,
        changeCount: null,
        note: null
      }, { isNew: true });
    };

    Promise.resolve()
      .then(() => proofreadSelection(args))
      .then(finish, (error) => finish({ ok: false, reasonText: `Ei ehdotusta: ${error && error.message ? error.message : String(error)}` }));
  }

  // Take the suggestions of an earlier attempt out of the text without a log line
  function withdraw(editor, groupId) {
    const ids = pendingOf(editor, groupId).map((item) => item.id);
    if (ids.length > 0) editor.removeSuggestions(ids);
  }

  // After a result the keys of the suggestion bar must work without a click.
  // The focus is left alone only when the author is typing in another field
  // meanwhile (notes, Find): a button or a tab clicked during the wait does not count.
  function typingElsewhere() {
    if (typeof document === 'undefined') return false;
    const element = document.activeElement;
    if (!element || element === document.body) return false;
    if (typeof element.closest === 'function' && (element.closest('.cm-faust-prompt') || element.closest('.cm-editor'))) return false;
    if (element.isContentEditable === true) return true;
    const tag = String(element.tagName || '').toUpperCase();
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (tag !== 'INPUT') return false;
    const type = String(element.type || 'text').toLowerCase();
    return !['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'color', 'file', 'image', 'hidden'].includes(type);
  }

  /**
   * After a result the author reviews in the text. A selection still lying over the target would
   * be replaced, with the attempt's suggestions, by the first key pressed, so it becomes a caret:
   * at the target's end, where a letter typed by mistake touches no suggestion and the bar's
   * current suggestion stays current; when a suggestion lies at that end, at the current
   * suggestion of this attempt (a caret inside it keeps it current), else at the attempt's first.
   * An attempt without suggestions leaves the selection as it is (Cmd+K on it shows the attempt
   * again), and so does a selection the author made elsewhere.
   */
  function collapseOverTarget(p, editor) {
    if (typeof editor.setSelectionRange !== 'function') return;
    const range = editor.getRange(p.rangeId);
    if (!range) return;
    const start = Math.min(editor.selectionStart, editor.selectionEnd);
    const end = Math.max(editor.selectionStart, editor.selectionEnd);
    if (start === end || end < range.from || start > range.to) return;
    const own = (p.session ? pendingOf(editor, p.session.groupId) : [])
      .filter((item) => item.from >= range.from && item.to <= range.to)
      .sort((a, b) => a.from - b.from);
    if (own.length === 0) return;
    const snapshot = typeof editor.getSuggestions === 'function' ? editor.getSuggestions() : null;
    const pending = snapshot && Array.isArray(snapshot.pending) ? snapshot.pending : own;
    let at = range.to;
    if (pending.some((item) => item.from <= range.to && item.to >= range.to)) {
      const current = snapshot ? own.find((item) => item.id === snapshot.currentId) : null;
      at = (current || own[0]).from;
    }
    editor.setSelectionRange(at, at);
  }

  function focusManuscript(p, editor) {
    if (typingElsewhere()) return;
    collapseOverTarget(p, editor);
    editor.focus();
  }

  // Pending suggestions of something else (not this session's attempt) inside the target
  function foreignPendingIn(editor, range, session) {
    if (typeof editor.getSuggestions !== 'function') return false;
    const snapshot = editor.getSuggestions();
    const own = session ? session.groupId : null;
    return (snapshot && Array.isArray(snapshot.pending) ? snapshot.pending : []).some((item) => (
      item.groupId !== own && (
        (item.from < range.to && item.to > range.from) ||
        (item.from === item.to && item.from > range.from && item.from < range.to)
      )
    ));
  }

  /**
   * Put an attempt into the text as suggestions and show it in the prompt.
   * Used for a new answer and for showing an earlier attempt again.
   * @returns {boolean} false when nothing could be proposed
   */
  function showAttempt(p, session, attempt, { isNew }) {
    const editor = getEditor();
    if (!editor) return false;
    const notes = [];
    let changeCount = 0;

    if (attempt.proofread) {
      // Offsets of the run are offsets in its baseText; each change keeps its own meta
      const previous = session.groupId;
      const res = editor.proposeChanges(attempt.proofread.changes, {
        baseText: attempt.proofread.baseText,
        replaceGroupId: previous || undefined,
        meta: attempt.logMeta
      }) || {};
      const ids = Array.isArray(res.ids) ? res.ids : [];
      const moved = (res.skipped || []).filter((item) => item && item.reason === 'target-changed').length;
      changeCount = ids.length;
      // The run's note as a sentence (it ran on into the next one: `1 rivi ohitettu Malli ei …`; the check of the lead's
      // fixes, R-5)
      if (attempt.runNote) notes.push(/[.!?…]$/.test(attempt.runNote) ? attempt.runNote : `${attempt.runNote}.`);
      if (ids.length === 0) {
        withdraw(editor, previous);
        session.groupId = null;
        // The run's note already says what came of its lines (`Ei korjattavaa.`, `1 rivi ohitettu.`): `Malli ei
        // ehdottanut muutoksia.` only when the run said nothing (R-5). Changes that came and could not be placed are
        // said as such, and a moved one by the line below (the final check of the lead's fixes, LF-2 / FN-3)
        if (attempt.proofread.changes.length > 0) {
          // Unless the moved line below explains every one of them (R-5f)
          if (moved < attempt.proofread.changes.length) notes.push(UNPLACED_TEXT);
        } else if (!attempt.runNote) notes.push(promptMessage('no-changes'));
      } else {
        session.groupId = res.groupId;
      }
      if (moved === 1) notes.push('1 korjaus jäi pois, koska teksti sen kohdalla muuttui.');
      else if (moved > 1) notes.push(`${moved} korjausta jäi pois, koska teksti niiden kohdalla muuttui.`);
    } else {
      let range = editor.getRange(p.rangeId);
      if (!range) {
        failWith(p, 'changed');
        return false;
      }
      if (!range.intact) range = recapture(p, editor, range, false);
      const current = range.text;

      // A model trims its answer: the whitespace at the ends of the target stays as it is
      const lead = /^\s*/.exec(current)[0];
      const trail = lead.length === current.length ? '' : /\s*$/.exec(current)[0];
      const revised = lead + attempt.core.trim() + trail;

      if (revised === current) {
        withdraw(editor, session.groupId);
        session.groupId = null;
        notes.push(promptMessage('no-changes'));
      } else {
        const changes = text.wordDiff(current, revised).map((change) => (
          typeof change.original === 'string' ? change : { ...change, original: current.slice(change.from, change.to) }
        ));
        const res = editor.proposeChanges(changes, {
          rangeId: p.rangeId,
          keepRange: true,
          replaceGroupId: session.groupId || undefined,
          meta: attempt.logMeta
        });
        if (!res || res.ok === false) {
          failWith(p, res && res.error === 'target-changed' ? 'changed' : 'conflict');
          return false;
        }
        // A rewrite is proposed whole or not at all: with part of it skipped
        // (another suggestion in the way), accepting the rest would give a text
        // that is neither the original nor the model's answer
        if (Array.isArray(res.skipped) && res.skipped.length > 0) {
          if (Array.isArray(res.ids) && res.ids.length > 0) editor.removeSuggestions(res.ids);
          const previous = session.groupId;
          session.groupId = previous && pendingOf(editor, previous).length > 0 ? previous : null;
          failWith(p, res.skipped.some((item) => item && item.reason === 'target-changed') ? 'changed' : 'conflict');
          return false;
        }
        session.groupId = res.groupId;
        changeCount = Array.isArray(res.ids) ? res.ids.length : 0;
      }

      const action = session.actionId ? findAction(session.actionId, savedPrompts()) : null;
      if (action && action.strict) {
        const ratio = text.changeRatio(current, revised);
        if (ratio > REWRITE_RATIO) notes.push(`Malli kirjoitti tekstiä laajasti uudelleen (muutoksia ${Math.round(ratio * 100)} %).`);
      }
      if (attempt.repaired > 0) notes.push(repairedNote(attempt.repaired));
    }

    attempt.changeCount = changeCount;
    attempt.note = notes.length > 0 ? notes.join(' ') : null;
    // Also remembered here: the editor may go away (a chapter switch) without the prompt being closed
    session.lastText = targetTextNow(p, editor);

    // The suggestions now show the place
    editor.setRangeHighlight(p.rangeId, false);

    if (isNew) {
      session.attempts.push(attempt);
      while (session.attempts.length > LIMITS.maxAttempts) session.attempts.shift();
      session.index = session.attempts.length - 1;
      setState(p, reduce(p.state, { type: 'result', attempt: viewAttempt(attempt) }));
    } else {
      const index = session.attempts.indexOf(attempt);
      session.index = index;
      let next = reduce(p.state, { type: 'attempt', index, changeCount, note: attempt.note });
      next = reduce(next, { type: 'show', index });
      next = reduce(next, { type: 'note', note: null });
      setState(p, next);
    }

    focusManuscript(p, editor);
    return true;
  }

  function runRefine(p, refineText) {
    const instruction = String(refineText || '').trim();
    const editor = getEditor();
    const session = p.session;
    if (!instruction || !session || !editor || active || !aiOn()) return;

    const shown = session.attempts[session.index] || null;
    const range = editor.getRange(p.rangeId);
    if (!range || range.from === range.to) {
      closeSelf('none');
      return;
    }
    const title = titleOf(instruction);

    // Marked "Ei tekoälylle" since the attempt: Tarkenna would send the request the attempt came from again, built
    // before the mark (the lead's nit round). Nothing is sent; the attempts on screen stay, as a draft's do
    if (context.isBlocked(project(), p.chapterId)) {
      dispatchState(p, { type: 'send', instruction, title });
      dispatchState(p, { type: 'fail', error: { code: 'noAI', message: context.noAIMessage, detail: '' } });
      p.last = { kind: 'refine', instruction };
      return;
    }

    // A Kielenhuolto attempt has no rewrite to refine: an ordinary edit with the typed instruction
    if (shown && shown.proofread) {
      runEdit(p, { kind: 'edit', instruction, typed: instruction, log: instruction, title });
      return;
    }

    // The three-message form only while the attempt on screen is a version of
    // the target as it reads now, and with the request that attempt came from
    // A part switched off or added in the row since that request also makes it a new request
    const base = shown && shown.base ? shown.base : null;
    const intact = !!base && range.intact && range.text === base.original && base.contextRev === session.contextRev;
    if (intact && base.built && base.mask && base.task && typeof shown.masked === 'string') {
      if (foreignPendingIn(editor, range, session)) {
        dispatchState(p, { type: 'send', instruction, title });
        failWith(p, 'conflict');
        p.last = { kind: 'refine', instruction };
        return;
      }
      const refined = refineMessages(base.built, shown.masked, instruction);
      p.last = { kind: 'refine', instruction };
      dispatchState(p, { type: 'send', instruction, title });
      sendEdit(p, session, {
        system: refined.system,
        messages: refined.messages,
        maxTokens: base.task.answerTokens,
        mask: base.mask,
        original: base.original,
        base,
        title,
        meta: { action: 'quick-edit', actionLabel: title, instruction, chapterId: p.chapterId }
      });
      return;
    }

    // Part of an attempt was accepted, or the attempt belongs to older text: a
    // fresh request on the text as it is now
    runEdit(p, {
      kind: 'edit',
      actionId: session.actionId,
      instruction: `${session.instruction}\nTarkennus: ${instruction}`,
      typed: instruction,
      log: session.log ? `${session.log}\nTarkennus: ${instruction}` : `Tarkennus: ${instruction}`,
      title,
      instructionLabel: session.instructionLabel
    });
  }

  function runTryModel(p, modelValue) {
    const modelId = String(modelValue || '').trim();
    const session = p.session;
    if (!modelId || !session || active || !aiOn()) return;

    settings.set('quickEdit', { ...prefs(), otherModel: modelId });

    // The same task again; the request itself is built anew for the other model
    const shown = session.attempts[session.index] || null;
    runEdit(p, {
      kind: 'edit',
      actionId: shown && shown.proofread ? 'proofread' : session.actionId,
      instruction: session.instruction,
      typed: session.typed,
      log: session.log,
      title: session.title,
      attemptTitle: modelLabel(modelId),
      overrideModel: modelId,
      instructionLabel: session.instructionLabel,
      // Nothing was typed for this run: after a stop the field is as it was
      fieldText: p.state.phase === 'error' ? p.state.draft : ''
    });
  }

  function runSelect(p, wanted) {
    const session = p.session;
    if (!session || active || session.attempts.length === 0) return;
    const index = Math.max(0, Math.min(session.attempts.length - 1, Number.isFinite(wanted) ? Math.trunc(wanted) : session.index));
    if (index === session.index && p.state.phase === 'result') return;
    p.last = { kind: 'select', index };
    showAttempt(p, session, session.attempts[index], { isNew: false });
  }

  function openPicker(p) {
    const apply = (list) => {
      if (prompt !== p) return;
      const shown = p.session ? p.session.attempts[p.session.index] : null;
      const onScreen = shown ? shown.modelId : p.state.model && p.state.model.id;
      const models = list.filter((model) => model && model.id && model.id !== onScreen);
      const listed = (id) => models.some((model) => model.id === id);
      const stored = prefs().otherModel;
      const prose = ai.modelFor('prose');
      const choice = listed(stored) ? stored : listed(prose) ? prose : models.length > 0 ? models[0].id : stored || '';
      const next = reduce(p.state, { type: 'models', models, otherModel: choice });
      setState(p, reduce(next, { type: 'picker', open: true }));
    };

    if (modelList) {
      apply(modelList);
      return;
    }
    Promise.resolve()
      .then(() => ai.listModels())
      .then(
        (list) => {
          const models = Array.isArray(list) ? list : [];
          if (models.length > 0) modelList = models;
          apply(models);
        },
        () => apply([])   // no list: the author types the model id
      );
  }

  function acceptAll(p) {
    const session = p.session;
    const editor = getEditor();
    if (!session || !session.groupId || !editor || active) return;
    const attempt = session.attempts[session.index];

    // Through the suggestion controller, so the snapshot, the log row and the
    // dialogue rule are the same as for the bar's button
    controller.acceptAll({ groupId: session.groupId, reason: `Ennen pikamuokkausta: ${attempt ? attempt.title : ''}` });

    const left = pendingOf(editor, session.groupId).length;
    if (left > 0) {
      dispatchState(p, { type: 'note', note: `Vuorosanojen ehdotuksia: ${left}. Käy ne läpi yksitellen.` });
      collapseOverTarget(p, editor);
      editor.focus();
      return;
    }
    removeSession(session);
    closeSelf('cursor');
  }

  function rejectAll(p) {
    const session = p.session;
    if (!session || !session.groupId || active) return;
    controller.rejectAll({ groupId: session.groupId });
    removeSession(session);
    closeSelf('none');
  }

  // Everything of the attempt was decided in the text: the prompt has nothing left to offer
  function onTick(p) {
    const session = p.session;
    const editor = getEditor();
    if (p.state.phase !== 'result' || active || !editor || !session || !session.groupId) return;
    // The tick follows every change of the text: the next Cmd+K recognises the
    // place also after a suggestion was accepted here and the editor was replaced
    session.lastText = targetTextNow(p, editor);
    if (pendingOf(editor, session.groupId).length > 0) return;
    removeSession(session);
    closeSelf('none');
  }

  function retry(p) {
    const last = p.last;
    if (!last || active) return;
    if (last.kind === 'refine') runRefine(p, last.instruction);
    else if (last.kind === 'select') runSelect(p, last.index);
    else runEdit(p, last);
  }

  function savePrompt(p, promptText) {
    const result = addSavedPrompt(savedPrompts(), promptText, now());
    if (!result.added) return;
    storeSaved(p, result.list);
  }

  // Deleting a saved prompt asks first (rule 0.6); the list is read again after the answer
  function deletePrompt(p, id) {
    const item = savedPrompts().find((entry) => entry && entry.id === id);
    if (!item) return;
    const remove = () => storeSaved(p, removeSavedPrompt(savedPrompts(), id));
    if (!confirmDelete) {
      remove();
      return;
    }
    Promise.resolve()
      .then(() => confirmDelete({ id: item.id, label: item.label, prompt: item.prompt }))
      .then((ok) => { if (ok === true) remove(); }, () => {});
  }

  function storeSaved(p, list) {
    // The stored shape has no `builtin` field
    settings.set('savedPrompts', list.map(({ id, label, prompt: promptText, created }) => ({ id, label, prompt: promptText, created })));
    dispatchState(p, { type: 'actions', actions: chipList(p.state.projectType, list) });
  }

  // ---------------------------------------------------------------------------
  // Write flow (write at cursor)
  // ---------------------------------------------------------------------------

  const manuscriptHasFocus = () => {
    if (typeof document === 'undefined') return false;
    const element = document.activeElement;
    return !!(element && typeof element.closest === 'function' && element.closest('.cm-content'));
  };

  // afterRequest: the prompt comes back when a request ended, maybe long after
  // Enter; an author typing in the manuscript meanwhile keeps the focus there
  // (the core focuses the field of every prompt it opens). Cmd+K or a click
  // puts it into the field.
  function reopenWrite(record, pos, { note = null, blocked = null, afterRequest = false } = {}) {
    const view = getView();
    const editor = getEditor();
    if (!aiOn() || !view || !editor || view !== record.view || prompt) return;
    const keepTyping = afterRequest && manuscriptHasFocus();

    const at = Math.max(0, Math.min(editor.value.length, pos));
    const captured = editor.captureRange(at, at, { highlight: false });
    let state = baseState('write', 'cursor', {
      length: record.length,
      draft: record.direction,
      note,
      canEditParagraph: resolveEditTarget(editor.value, at, at, text).ok
    });
    if (blocked) state = reduce(state, { type: 'block', code: 'noAI', message: blocked });
    const opened = showPrompt(view, 'write', { view, mode: 'write', rangeId: captured.rangeId, state, session: null, chapterId: record.chapterId, last: null });
    if (opened && keepTyping) editor.focus();
  }

  // Task and context of a write request, stored in the record. False, with the
  // reason handed to onRefused, when it cannot be sent.
  function prepareWrite(record, editor, pos, onRefused) {
    const current = project();
    // A step of a chapter's outline (writeStep) builds its own task from the outline as it is now
    const task = record.step
      ? record.step.buildTask(current)
      : writeTask({
        direction: record.direction,
        length: record.length,
        projectKind: projectKind(current),
        language: current.language
      });
    if (!task) {
      onRefused({ note: STEP_GONE_TEXT });
      return false;
    }
    const built = context.build({
      task,
      project: current,
      chapterId: record.chapterId,
      text: editor.value,
      cursor: pos,
      role: 'prose',
      answerTokens: task.answerTokens
    });
    if (built.blocked === 'noAI') {
      onRefused({ blocked: context.noAIMessage });
      return false;
    }
    if (built.blocked) {
      onRefused({ note: promptMessage('no-paragraph') });
      return false;
    }
    if (built.overBudget) {
      onRefused({ note: overBudgetText(built) });
      return false;
    }
    record.system = built.system;
    record.messages = built.messages;
    record.maxTokens = task.answerTokens;
    return true;
  }

  function runWrite(p, directionText) {
    afterLemmas(p, directionText, () => runWriteNow(p, directionText));
  }

  function runWriteNow(p, directionText) {
    const editor = getEditor();
    if (prompt !== p || !editor || active || !aiOn()) return;

    const range = editor.getRange(p.rangeId);
    // The text may have changed under the open prompt: never into a word, a note or a tag
    const pos = writePlace(editor.value, range ? range.from : Math.min(editor.selectionStart, editor.selectionEnd));
    const record = {
      blockId: null,
      chapterId: p.chapterId,
      view: p.view,
      pos,
      direction: String(directionText || '').trim(),
      length: p.state.length,
      system: '',
      messages: [],
      maxTokens: 0
    };

    // The prompt gives way to the block; closing returns the focus to the manuscript
    closeSelf('cursor');

    if (!prepareWrite(record, editor, pos, (reason) => reopenWrite(record, pos, reason))) return;

    const started = editor.startInsertBlock({
      pos,
      meta: {
        source: 'faust',
        action: actionOf(record),
        actionLabel: labelOf(record),
        instruction: record.direction,
        provider: null,
        model: ai.modelFor('prose'),
        requestLogId: null
      }
    });
    if (!started || !started.ok) {
      reopenWrite(record, pos, { note: promptMessage('conflict') });
      return;
    }
    record.blockId = started.blockId;
    writes.push(record);
    while (writes.length > MAX_WRITES) writes.shift();

    sendWrite(record);
  }

  // A step of an outline has no prompt to come back to: what would reopen the write prompt is a notice instead
  function reopenOrTell(record, pos, reason) {
    if (!record.step) {
      reopenWrite(record, pos, reason);
      return;
    }
    const text = (reason && (reason.blocked || reason.note)) || '';
    if (!text) return;
    const kind = reason && reason.blocked ? 'warning' : reason && reason.kind === 'info' ? 'info' : 'error';
    if (typeof record.step.onGone === 'function') record.step.onGone(kind, text);
    else notify(kind, text);
  }

  /**
   * One step of a chapter's outline as a draft (Magnum Opus, Kirjoita rungosta; long-manuscript stage P8): the
   * write flow of Kirjoita kohdistimeen without its prompt. The draft goes at the end of the chapter or at the
   * caret, as a paragraph of its own (stepPlace); the page goes to it when it starts out of sight
   * (showDraftPlace). It is one pending block, and the author accepts, rejects or retries it. buildTask(project) gives the
   * step's task (outlinePass.js stepTask), built again for Uusi yritys from the outline as it is then.
   * @param {{chapterId: string, place?: 'end'|'cursor', direction?: string, buildTask: (project: object) => object|null,
   *   action?: string, actionLabel?: string, onGone?: (kind: string, text: string) => void}} options
   *   onGone: what to say when an attempt ends with nothing to show and the draft is gone (a failure, a stop before
   *   the first sentence); without it a notice says it as it is
   * @returns {Promise<{ok: true, blockId: string} | {ok: false, code: string, message: string}>}
   */
  function writeStep(options) {
    const { chapterId, place = 'end', direction = '', buildTask, action = 'outline-step', actionLabel = STEP_LABEL, onGone = null } = options || {};
    const refuse = (code, message) => Promise.resolve({ ok: false, code, message: message || '' });
    const check = () => {
      if (!aiOn()) return { code: 'ai-off', message: '' };
      const view = getView();
      const editor = getEditor();
      if (!view || !editor || chapterId == null) return { code: 'no-editor', message: NO_EDITOR_TEXT };
      if (chapterId !== getChapterId()) return { code: 'chapter-left', message: STEP_CHAPTER_LEFT_TEXT };
      if (typeof buildTask !== 'function') return { code: 'no-task', message: STEP_GONE_TEXT };
      if (context.isBlocked(project(), chapterId)) return { code: 'noAI', message: context.noAIMessage };
      // One request at a time, and a chapter holds one draft
      if (active) return { code: 'busy', message: BUSY_TEXT };
      const block = typeof editor.getInsertBlock === 'function' ? editor.getInsertBlock() : null;
      if (block && block.state === 'pending') {
        if (typeof editor.revealPos === 'function' && Number.isFinite(block.pos)) editor.revealPos(block.pos);
        return { code: 'conflict', message: promptMessage('conflict') };
      }
      if (prompt) return { code: 'prompt', message: PROMPT_OPEN_TEXT };
      return null;
    };
    const first = check();
    if (first) return refuse(first.code, first.message);

    const holder = { awaitingLemmas: false };
    return new Promise((resolve) => {
      const go = () => {
        // The wait may have taken a moment: everything is read again
        const again = check();
        if (again) {
          resolve({ ok: false, code: again.code, message: again.message });
          return;
        }
        const view = getView();
        const editor = getEditor();
        const value = editor.value;
        const at = place === 'cursor' ? stepPlace(value, Math.max(editor.selectionStart, editor.selectionEnd)) : value.length;
        const pos = writePlace(value, at);
        const shot = typeof editor.getSuggestions === 'function' ? editor.getSuggestions() : null;
        if (shot && Array.isArray(shot.pending) && shot.pending.some((item) => item.from <= pos && pos <= item.to)) {
          resolve({ ok: false, code: 'conflict', message: promptMessage('conflict') });
          return;
        }
        const record = {
          blockId: null,
          chapterId,
          view,
          pos,
          direction: String(direction || '').trim(),
          length: 'step',
          step: { buildTask, action, actionLabel, onGone },
          system: '',
          messages: [],
          maxTokens: 0
        };
        let refusal = null;
        if (!prepareWrite(record, editor, pos, (reason) => { refusal = reason; })) {
          const text = (refusal && (refusal.blocked || refusal.note)) || STEP_GONE_TEXT;
          resolve({ ok: false, code: refusal && refusal.blocked ? 'noAI' : 'refused', message: text });
          return;
        }
        const started = editor.startInsertBlock({
          pos,
          meta: {
            source: 'faust',
            action,
            actionLabel,
            instruction: record.direction,
            provider: null,
            model: ai.modelFor('prose'),
            requestLogId: null
          }
        });
        if (!started || !started.ok) {
          resolve({ ok: false, code: 'conflict', message: promptMessage('conflict') });
          return;
        }
        record.blockId = started.blockId;
        writes.push(record);
        while (writes.length > MAX_WRITES) writes.shift();
        sendWrite(record);
        showDraftPlace(editor, pos);
        resolve({ ok: true, blockId: started.blockId });
      };
      // Pysäytä tekoäly during the wait: no draft, no request; the bar's owner says it as info (P9 follow-up, A-03)
      whenLemmas(holder, chapterId, direction, go, () => resolve({ ok: false, code: 'cancelled', message: REQUEST_STOPPED_TEXT }));
    });
  }

  function sendWrite(record) {
    const request = { kind: 'write', record, view: record.view, handle: null, textSoFar: '', sent: '' };
    active = request;

    const handle = ai.requestEdit({
      role: 'prose',
      system: record.system,
      messages: record.messages,
      maxTokens: record.maxTokens,
      thinking: QUICK_EDIT_THINKING,
      onText: (delta, full) => {
        if (active !== request) return;
        // Marked "Ei tekoälylle" while the draft streams: the request stops at once and nothing more is shown (the final
        // review, S2-01); onWriteResult drops what came
        if (request.protectedStop || context.isBlocked(project(), record.chapterId)) {
          if (!request.protectedStop) {
            request.protectedStop = true;
            if (request.handle && typeof request.handle.cancel === 'function') request.handle.cancel();
          }
          return;
        }
        request.textSoFar = full;
        const editor = getView() === record.view ? getEditor() : null;
        if (!editor) return;
        // Only what is new goes to the block. If the cleaned text no longer
        // starts with what was sent, the final text will replace it.
        const shown = text.cleanModelOutput(full, { tag: 'teksti' }).text;
        if (!shown.startsWith(request.sent)) return;
        const more = shown.slice(request.sent.length);
        if (more) {
          editor.appendInsertBlock(record.blockId, more);
          request.sent = shown;
        }
      },
      meta: { action: actionOf(record), actionLabel: labelOf(record), instruction: record.direction, chapterId: record.chapterId }
    });
    request.handle = handle;

    const settle = (result) => {
      if (active !== request) return;   // reset: the block belonged to the previous project
      active = null;
      onWriteResult(request, result);
    };
    Promise.resolve(handle.result).then(settle, (error) => settle({
      cancelled: false,
      accepted: false,
      reason: 'error',
      reasonText: `Ei ehdotusta: ${error && error.message ? error.message : String(error)}`,
      cleaned: null,
      logMeta: null
    }));
  }

  function onWriteResult(request, result) {
    const { record } = request;
    const editor = getView() === record.view ? getEditor() : null;
    const blockNow = () => (editor && typeof editor.getInsertBlock === 'function' ? editor.getInsertBlock() : null);
    const first = blockNow();
    const ours = !!first && first.id === record.blockId;
    const pos = ours && Number.isFinite(first.pos) ? first.pos : record.pos;
    const gone = () => {
      const block = blockNow();
      return !block || block.id !== record.blockId;
    };
    const tidy = (value) => (value && normalizeTypography ? normalizeTypography(value) : value);

    // The chapter was left while the draft was written: the suggestion layer stored it as stopped (trimmed,
    // with the stop note). Its request row is known only now; the stored attempt takes it (contracts 1.1).
    if (!ours) {
      if (result.logMeta && controller && typeof controller.linkStoredBlock === 'function') {
        controller.linkStoredBlock(record.chapterId, record.blockId, result.logMeta);
      }
      // The author pressed nothing: the notice says why the draft stopped (the block's own note says it too). It names
      // the chapter and offers Näytä, which opens it at the draft (rule A3; fix round 1 of the P11 follow-up 2, C-05). The
      // chapter is never on screen when it comes, so it stays until closed, as the other notices with Näytä do then
      if (result.cancelled && record.chapterId !== getChapterId() && findChapter(record.chapterId)) {
        const leftId = record.chapterId;
        notify('info', DRAFT_LEFT_TEXT(chapterTitle(leftId)), showDraft ? { duration: 0, action: { label: SHOW_TEXT, onClick: () => showDraft(leftId) } } : undefined);
      }
      return;
    }

    // The chapter was marked "Ei tekoälylle" while this attempt was written (the final review, S2-01): nothing of it
    // may become text the author can accept, as the voice edit drops its answer and Liminal Engine adds none. The
    // attempt goes (with the block when it was the only one), its usage row says why, and a notice says what happened.
    // Earlier attempts of the block were written before the mark and stay, as a draft that waited before it does.
    if (request.protectedStop || context.isBlocked(project(), record.chapterId)) {
      if (first.status !== 'streaming') return;
      if (!result.cancelled && typeof ai.markUnusable === 'function') ai.markUnusable(result, 'marked_protected');
      editor.finishInsertBlock(record.blockId, { status: 'error', text: '', note: DRAFT_PROTECTED_TEXT });
      if (gone() && record.step) reopenOrTell(record, pos, { blocked: DRAFT_PROTECTED_TEXT });
      else notify('warning', DRAFT_PROTECTED_TEXT);
      return;
    }

    // A stop is finished here and nowhere else: the block's "Pysäytä", Esc in
    // the manuscript and "Pysäytä tekoäly" only cancel the request.
    if (result.cancelled) {
      if (first.status !== 'streaming') return;
      const out = tidy(text.trimToSentence(text.cleanModelOutput(request.textSoFar, { tag: 'teksti' }).text));
      if (out) {
        editor.finishInsertBlock(record.blockId, { status: 'stopped', text: out, note: STOPPED_NOTE, meta: result.logMeta });
        return;
      }
      editor.finishInsertBlock(record.blockId, { status: 'stopped', text: '' });
      // A stop is not a failure (R-21): a step's owner says it as an info notice, as Pikamuokkaus does
      if (gone()) reopenOrTell(record, pos, { note: promptMessage('no-sentence'), afterRequest: true, kind: 'info' });
      // Earlier attempts stay on screen: say why the new one went
      else notify('info', promptMessage('no-sentence'));
      return;
    }

    let out = '';
    let note = null;
    if (result.accepted) {
      out = tidy(result.inner);
    } else if (result.reason === 'max_tokens') {
      // The client rejects a cut answer without cleaning it (cleaned: null):
      // the text inside the tags is read here, from the answer or the stream
      const raw = typeof result.text === 'string' && result.text ? result.text : request.textSoFar;
      const cleaned = result.cleaned || text.cleanModelOutput(raw || '', { tag: 'teksti' });
      if (cleaned && cleaned.hadOpenTag && cleaned.text) {
        out = tidy(text.trimToSentence(cleaned.text));
        note = CUT_NOTE;
      }
    }

    if (out && out.trim()) {
      const done = { status: 'done', text: out, meta: result.logMeta };
      if (note) done.note = note;
      editor.finishInsertBlock(record.blockId, done);
      return;
    }

    // An empty attempt disappears; when it was the only one, so does the block
    editor.finishInsertBlock(record.blockId, { status: 'error', text: '', note: result.reasonText });
    if (gone()) reopenOrTell(record, pos, { note: result.reasonText || null, afterRequest: true });
    // Earlier attempts stay on screen: the reason has no other place
    else if (result.reasonText) notify('error', result.reasonText);
  }

  // The block's own buttons that need the owner of the request
  function onBlockAction(action, block, chapterId) {
    if (action === 'stop') {
      // Nothing else: the cancelled result finishes the block
      if (active && active.kind === 'write' && active.handle) active.handle.cancel();
      return;
    }
    if (action !== 'retry' || !block || active || !aiOn()) return;

    const view = getView();
    const editor = getEditor();
    if (!view || !editor || chapterId !== getChapterId()) return;

    let record = writes.find((item) => item.blockId === block.id && item.chapterId === chapterId) || null;
    // A step's draft whose record is gone cannot be written again as a step (the outline's task went with the record):
    // as an ordinary write it would lose the outline and its rule to stop before the next step (review C-12 of stage
    // P8). The notice says the way that writes it as a step
    if (!record && block.meta && block.meta.action === 'outline-step') {
      notify('info', STEP_RETRY_GONE_TEXT);
      return;
    }
    if (!record) {
      // The block outlived its record: ask again from what the block itself knows
      record = {
        blockId: block.id,
        chapterId,
        view,
        pos: block.pos,
        direction: block.meta && typeof block.meta.instruction === 'string' ? block.meta.instruction : '',
        length: prefs().length,
        system: '',
        messages: [],
        maxTokens: 0
      };
      writes.push(record);
      while (writes.length > MAX_WRITES) writes.shift();
    }

    // The same task (direction and length) again, built now: the chapter may have been marked
    // "Ei tekoälylle" meanwhile (contract rule 16 a, brief step 8), and the text before the block
    // may have changed. A refusal leaves the block as it is and says why.
    if (context.isBlocked(project(), chapterId)) {
      notify('warning', context.noAIMessage);
      return;
    }
    // Built like the first attempt: after the base forms of the text as it is now and of the direction are
    // in (review of the stage, C-05: the retry used to build its context without the wait)
    // Pysäytä tekoäly during that wait: the draft stays as it is and a notice says the new attempt was stopped (a
    // record that went with another project says nothing: P9 follow-up, A-03)
    whenLemmas(record, chapterId, record.direction, () => retryWrite(record, block.id, chapterId), () => {
      if (writes.includes(record)) notify('info', REQUEST_STOPPED_TEXT);
    });
  }

  // The retry itself. It may start a moment after the press (whenLemmas), so everything is read again: the
  // editor, the chapter on screen, the switch, the block.
  function retryWrite(record, blockId, chapterId) {
    const view = getView();
    const editor = getEditor();
    if (active || !aiOn() || !view || !editor || chapterId !== getChapterId()) return;
    const block = typeof editor.getInsertBlock === 'function' ? editor.getInsertBlock() : null;
    if (!block || block.id !== blockId) return;
    if (context.isBlocked(project(), chapterId)) {
      notify('warning', context.noAIMessage);
      return;
    }
    record.pos = Number.isFinite(block.pos) ? block.pos : record.pos;
    const refused = (reason) => notify('warning', (reason && (reason.blocked || reason.note)) || promptMessage('no-paragraph'));
    if (!prepareWrite(record, editor, record.pos, refused)) return;

    // Earlier attempts stay; -1 means one is still streaming
    if (editor.retryInsertBlock(blockId) < 0) return;
    record.view = view;
    sendWrite(record);
  }

  if (controller && typeof controller.onBlockAction === 'function') controller.onBlockAction(onBlockAction);

  // ---------------------------------------------------------------------------
  // Liminal Engine's answer into the text (long-manuscript stage P9). The answer was already shown in the panel:
  // nothing is requested here, and nothing is written either. Lisää luonnoksena makes the answer one pending
  // draft block, Ehdota valintaan makes it suggestions over the passage its question was about.
  // ---------------------------------------------------------------------------

  // What stops an answer from going into the open chapter now; null when nothing does
  function answerRefusal(chapterId) {
    if (!aiOn()) return { code: 'ai-off', message: '' };
    const editor = getEditor();
    if (!getView() || !editor || chapterId == null || chapterId !== getChapterId()) return { code: 'no-editor', message: ANSWER_NO_EDITOR_TEXT };
    if (context.isBlocked(project(), chapterId)) return { code: 'noAI', message: context.noAIMessage };
    if (prompt) return { code: 'prompt', message: PROMPT_OPEN_TEXT };
    return null;
  }

  /**
   * Lisää luonnoksena: an answer as one pending Tekoälyn luonnos at the caret, in the write flow's place (writePlace:
   * after a selection, never inside a word, a note or a tag) and under its rules: one pending draft in a chapter, and
   * none over a pending suggestion. The text gets the app's typography, as a written draft does. An answer that stopped
   * short (stop: 'cut' by its limit, or 'stopped') goes in up to its last whole sentence and carries the write flow's
   * note, as a written draft that stopped short does (onWriteResult; stage P9 fix round 1, C-03). The block's Uusi
   * yritys writes from the question through the write flow (its record is a write's, with the question as direction).
   * @param {{chapterId: string, text: string, direction?: string, meta?: object, stop?: 'cut'|'stopped'|null}} options
   *   meta: the answer's request (aiClient's logMeta), so that the decision on the draft is logged against it
   * @returns {{ok: true, blockId: string} | {ok: false, code: string, message: string}}
   */
  function insertDraft(options) {
    const { chapterId, text: answer = '', direction = '', meta = null, stop = null } = options || {};
    const refused = answerRefusal(chapterId);
    if (refused) return { ok: false, ...refused };
    const view = getView();
    const editor = getEditor();
    const block = typeof editor.getInsertBlock === 'function' ? editor.getInsertBlock() : null;
    if (block && block.state === 'pending') {
      if (typeof editor.revealPos === 'function' && Number.isFinite(block.pos)) editor.revealPos(block.pos);
      return { ok: false, code: 'conflict', message: promptMessage('conflict') };
    }
    const value = String(answer == null ? '' : answer).trim();
    if (!value) return { ok: false, code: 'empty', message: ANSWER_EMPTY_TEXT };
    const short = stop === 'cut' || stop === 'stopped';
    const whole = short ? text.trimToSentence(value) : value;
    const out = whole && normalizeTypography ? normalizeTypography(whole) : whole;
    if (!out || !out.trim()) return { ok: false, code: 'no-sentence', message: ANSWER_NO_SENTENCE_TEXT };

    const pos = writePlace(editor.value, Math.max(editor.selectionStart, editor.selectionEnd));
    const shot = typeof editor.getSuggestions === 'function' ? editor.getSuggestions() : null;
    if (shot && Array.isArray(shot.pending) && shot.pending.some((item) => item.from <= pos && pos <= item.to)) {
      return { ok: false, code: 'conflict', message: promptMessage('conflict') };
    }
    const blockMeta = meta && typeof meta === 'object' ? { ...meta } : { source: 'faust', action: 'assistant', actionLabel: 'Liminal Engine', instruction: String(direction || ''), provider: null, model: null, requestLogId: null };
    const started = editor.startInsertBlock({ pos, meta: blockMeta });
    if (!started || !started.ok) return { ok: false, code: 'conflict', message: promptMessage('conflict') };
    const finished = { status: stop === 'stopped' ? 'stopped' : 'done', text: out, meta: blockMeta };
    if (short) finished.note = stop === 'stopped' ? STOPPED_NOTE : CUT_NOTE;
    editor.finishInsertBlock(started.blockId, finished);

    const record = {
      blockId: started.blockId,
      chapterId,
      view,
      pos,
      direction: String(direction || '').trim(),
      length: prefs().length,
      system: '',
      messages: [],
      maxTokens: 0
    };
    writes.push(record);
    while (writes.length > MAX_WRITES) writes.shift();
    showDraftPlace(editor, pos);
    return { ok: true, blockId: started.blockId };
  }

  /**
   * Ehdota valintaan: an answer as suggestions over the passage its question was about. The passage is found where it
   * was sent, else at its one occurrence (relocateTarget), never in another chapter; the answer is compared with it
   * word by word and proposed whole or not at all, as a rewrite of Pikamuokkaus is.
   * @param {{chapterId: string, target: {text: string, start: number, end: number}, text: string, meta?: object}} options
   * @returns {{ok: true, count: number, groupId: string} | {ok: false, code: string, message: string}}
   */
  function suggestText(options) {
    const { chapterId, target = null, text: answer = '', meta = null } = options || {};
    const refused = answerRefusal(chapterId);
    if (refused) return { ok: false, ...refused };
    const editor = getEditor();
    const { relocateTarget } = require('../../editor/suggestionModel.js');
    const place = relocateTarget(editor.value, target);
    if (!place) return { ok: false, code: 'changed', message: TARGET_GONE_TEXT };
    const current = editor.value.slice(place.from, place.to);

    // A model trims its answer: the whitespace at the ends of the passage stays as it is
    const lead = /^\s*/.exec(current)[0];
    const trail = lead.length === current.length ? '' : /\s*$/.exec(current)[0];
    const value = String(answer == null ? '' : answer).trim();
    const core = value && normalizeTypography ? normalizeTypography(value) : value;
    if (!core || !core.trim()) return { ok: false, code: 'empty', message: ANSWER_EMPTY_TEXT };
    const revised = lead + core.trim() + trail;
    if (revised === current) return { ok: false, code: 'no-changes', message: promptMessage('no-changes') };
    if (foreignPendingIn(editor, place, null)) return { ok: false, code: 'conflict', message: promptMessage('conflict') };

    const changes = text.wordDiff(current, revised).map((change) => ({
      ...change,
      from: change.from + place.from,
      to: change.to + place.from,
      original: typeof change.original === 'string' ? change.original : current.slice(change.from, change.to)
    }));
    const res = editor.proposeChanges(changes, { meta: meta && typeof meta === 'object' ? { ...meta } : null });
    if (!res || res.ok === false) {
      return { ok: false, code: res && res.error === 'target-changed' ? 'changed' : 'conflict', message: res && res.error === 'target-changed' ? TARGET_GONE_TEXT : promptMessage('conflict') };
    }
    // Whole or not at all: with a part skipped, accepting the rest would give a text that is neither
    if (Array.isArray(res.skipped) && res.skipped.length > 0) {
      if (Array.isArray(res.ids) && res.ids.length > 0) editor.removeSuggestions(res.ids);
      return { ok: false, code: 'conflict', message: promptMessage('conflict') };
    }
    // A selection still lying over the passage would be replaced, with the suggestions, by the first key pressed:
    // it becomes a caret at the passage's end, or at the first suggestion when one lies at that end (as after a
    // rewrite of Pikamuokkaus, collapseOverTarget)
    const start = Math.min(editor.selectionStart, editor.selectionEnd);
    const end = Math.max(editor.selectionStart, editor.selectionEnd);
    if (typeof editor.setSelectionRange === 'function' && start !== end && end >= place.from && start <= place.to) {
      const own = pendingOf(editor, res.groupId).sort((x, y) => x.from - y.from);
      const atEnd = own.some((item) => item.from <= place.to && item.to >= place.to);
      const caret = atEnd && own.length > 0 ? own[0].from : place.to;
      editor.setSelectionRange(caret, caret);
    }
    return { ok: true, count: Array.isArray(res.ids) ? res.ids.length : 0, groupId: res.groupId };
  }

  // ---------------------------------------------------------------------------
  // An edit of a passage without the prompt: Muokkaa valintaa puhumalla (long-manuscript stage P11)
  // ---------------------------------------------------------------------------

  /**
   * The spoken instruction over the passage the author had selected. The request is a Pikamuokkaus edit in all but
   * the prompt: the same edit task (the <teksti> rule, the notes and underline tags masked), the same context with
   * role `edit`, the same wait for Voikko's base forms, one request at a time. The answer becomes suggestions over the
   * passage it was made for (captured while the request runs, so it follows the author's edits around it), proposed
   * whole or not at all; nothing is written until Hyväksy. A chapter marked Ei tekoälylle sends nothing and says why,
   * as Pikamuokkaus does; so does a chapter marked while the request was on its way.
   * @param {{chapterId: string, target: {text: string, start: number, end: number}, instruction: string,
   *   action?: string, actionLabel?: string}} options  action, actionLabel: the usage row's (the menu's words)
   * @returns {Promise<{ok: true, count: number, groupId: string, note: string|null} | {ok: false, code: string, message: string}>}
   *   code 'gone': the result has nowhere to go (another project, another chapter, the editor went away); nothing to say
   */
  /**
   * What stops an edit of this passage now, before anything is sent; null when nothing does. The same checks run at
   * the press of the voice edit (checkPassage, before the microphone starts: P11 app review A-02) and again when the
   * instruction has been heard (editPassage).
   */
  function passageRefusal(chapterId, target) {
    const refused = answerRefusal(chapterId);
    // The answer's words speak of an answer: here nothing was asked yet (P11 review C-03)
    if (refused) return refused.code === 'no-editor' ? { code: 'no-editor', message: PASSAGE_NO_CHAPTER_TEXT } : refused;
    if (active) return { code: 'busy', message: BUSY_TEXT };
    const editor = getEditor();
    const { relocateTarget } = require('../../editor/suggestionModel.js');
    const place = relocateTarget(editor.value, target);
    if (!place) return { code: 'changed', message: PASSAGE_GONE_TEXT };
    const sent = editor.value.slice(place.from, place.to);
    if (!sent.trim()) return { code: 'empty', message: PASSAGE_GONE_TEXT };
    if (sent.length > LIMITS.maxTarget) return { code: 'too-long', message: promptMessage('too-long', { chars: sent.length, max: LIMITS.maxTarget }) };
    if (RESERVED_TAG.test(sent)) return { code: 'reserved-tag', message: promptMessage('reserved-tag') };
    if (foreignPendingIn(editor, place, null)) return { code: 'conflict', message: promptMessage('conflict') };
    return null;
  }

  /**
   * The voice edit's press: whether an edit of the selected passage could be sent now. Nothing is sent or held.
   * @param {{chapterId: string, target: {text: string, start: number, end: number}}} options
   * @returns {{code: string, message: string} | null}
   */
  function checkPassage(options) {
    const { chapterId, target = null } = options || {};
    return passageRefusal(chapterId, target);
  }

  function editPassage(options) {
    const { chapterId, target = null, instruction = '', action = 'voice-edit', actionLabel = '' } = options || {};
    return new Promise((resolve) => {
      const said = String(instruction == null ? '' : instruction).trim();
      const no = (code, message) => resolve({ ok: false, code, message });
      // A reset (another project) during the wait for the base forms: the run belongs to nobody and says nothing,
      // also when the reset came with the client's cancelAll (openProject does both)
      const born = generation;

      const refused = passageRefusal(chapterId, target);
      if (refused) return no(refused.code, refused.message);
      if (!said) return no('empty', PASSAGE_NO_INSTRUCTION_TEXT);

      const view = getView();
      const editor = getEditor();
      const { relocateTarget } = require('../../editor/suggestionModel.js');
      const placeOf = () => relocateTarget(editor.value, target);

      const holder = { awaitingLemmas: false };
      whenLemmas(holder, chapterId, said, () => send(), () => (generation === born ? no('cancelled', REQUEST_STOPPED_TEXT) : no('gone', '')));

      function send() {
        // The wait may have taken the editor, the chapter, the project or the passage away
        if (generation !== born || getView() !== view || getEditor() !== editor || getChapterId() !== chapterId) return no('gone', '');
        const again = answerRefusal(chapterId);
        if (again) return no(again.code, again.message);
        if (active) return no('busy', BUSY_TEXT);
        const place = placeOf();
        if (!place) return no('changed', PASSAGE_GONE_TEXT);
        const original = editor.value.slice(place.from, place.to);
        if (foreignPendingIn(editor, place, null)) return no('conflict', promptMessage('conflict'));

        const current = project();
        const mask = text.maskSpans(original, { structure: original.includes('\n') });
        const task = editTask({
          instruction: said,
          target: mask.text,
          placeholderRule: mask.spans.length ? text.placeholderInstruction(current.language) : '',
          language: current.language
        });
        const built = context.build({
          task,
          project: current,
          chapterId,
          text: editor.value,
          selection: { from: place.from, to: place.to },
          role: 'edit',
          answerTokens: task.answerTokens
        });
        if (built.blocked) {
          return no(built.blocked === 'noAI' ? 'noAI' : built.blocked, built.blocked === 'noAI' ? context.noAIMessage : promptMessage('no-paragraph'));
        }
        if (built.overBudget) return no('over-budget', overBudgetText(built));

        // The passage is held while the request runs: the suggestions go where it stands when the answer comes
        const captured = editor.captureRange(place.from, place.to, { highlight: true });
        const request = { kind: 'passage', view, handle: null };
        active = request;
        const release = () => {
          if (getView() === view && getEditor() === editor && editor.getRange(captured.rangeId)) editor.releaseRange(captured.rangeId);
        };

        const handle = ai.requestEdit({
          role: 'edit',
          system: built.system,
          messages: built.messages,
          maxTokens: task.answerTokens,
          thinking: QUICK_EDIT_THINKING,
          original: mask.text,
          meta: { action, actionLabel, instruction: said, chapterId }
        });
        request.handle = handle;

        const finish = (result) => {
          // reset (another project), the editor went away, or a stop of the controller: nothing to show
          if (active !== request) {
            release();
            return no('gone', '');
          }
          active = null;
          if (result.cancelled) {
            release();
            return no('cancelled', REQUEST_STOPPED_TEXT);
          }
          if (!result.accepted) {
            release();
            return no(result.reason || 'error', result.reasonText || '');
          }
          if (getView() !== view || getEditor() !== editor || getChapterId() !== chapterId) {
            release();
            return no('gone', '');
          }
          // Marked Ei tekoälylle, Tekoäly pois or a prompt opened while the answer was on its way
          const later = answerRefusal(chapterId);
          if (later) {
            release();
            // The answer came and was dropped: its usage row says why, not `valmis` (the P11 follow-up 1, P11 review A-04)
            const why = later.code === 'noAI' ? 'marked_protected' : later.code === 'ai-off' ? 'ai_off' : null;
            if (why && typeof ai.markUnusable === 'function') ai.markUnusable(result, why);
            // The request had gone: 'Mitään ei lähetetä.' would not be true (the final review, S2-04)
            return no(later.code, later.code === 'noAI' ? ANSWER_PROTECTED_TEXT : later.message);
          }
          const range = editor.getRange(captured.rangeId);
          if (!range || !range.intact) {
            release();
            return no('changed', promptMessage('changed'));
          }

          const un = text.unmaskSpans(result.inner, mask);
          const core = normalizeTypography ? normalizeTypography(un.text, original) : un.text;
          // A model trims its answer: the whitespace at the ends of the passage stays as it is
          const lead = /^\s*/.exec(range.text)[0];
          const trail = lead.length === range.text.length ? '' : /\s*$/.exec(range.text)[0];
          const revised = lead + String(core).trim() + trail;
          if (!String(core).trim()) {
            release();
            return no('empty', require('./aiClient.js').reasonText('empty'));
          }
          if (revised === range.text) {
            release();
            return no('no-changes', promptMessage('no-changes'));
          }
          if (foreignPendingIn(editor, range, null)) {
            release();
            return no('conflict', promptMessage('conflict'));
          }

          const changes = text.wordDiff(range.text, revised).map((change) => (
            typeof change.original === 'string' ? change : { ...change, original: range.text.slice(change.from, change.to) }
          ));
          // The layer releases the captured range with the proposal
          const res = editor.proposeChanges(changes, { rangeId: captured.rangeId, meta: result.logMeta || null });
          if (!res || res.ok === false) {
            release();
            const changed = !!res && res.error === 'target-changed';
            return no(changed ? 'changed' : 'conflict', promptMessage(changed ? 'changed' : 'conflict'));
          }
          // Whole or not at all, as a rewrite of Pikamuokkaus
          if (Array.isArray(res.skipped) && res.skipped.length > 0) {
            if (Array.isArray(res.ids) && res.ids.length > 0) editor.removeSuggestions(res.ids);
            return no('conflict', promptMessage('conflict'));
          }
          // A selection still over the passage would be replaced, with the suggestions, by the first key pressed: it
          // becomes a caret at the passage's end, or at the first suggestion when one lies at that end (suggestText)
          const start = Math.min(editor.selectionStart, editor.selectionEnd);
          const end = Math.max(editor.selectionStart, editor.selectionEnd);
          if (typeof editor.setSelectionRange === 'function' && start !== end && end >= range.from && start <= range.to) {
            const own = pendingOf(editor, res.groupId).sort((x, y) => x.from - y.from);
            const atEnd = own.some((item) => item.from <= range.to && item.to >= range.to);
            const caret = atEnd && own.length > 0 ? own[0].from : range.to;
            editor.setSelectionRange(caret, caret);
          }
          // The keys of the suggestion bar work at once, unless the author is typing in another field
          if (!typingElsewhere() && typeof editor.focus === 'function') editor.focus();
          const repaired = un.restored.length + un.repositioned.length;
          return resolve({ ok: true, count: Array.isArray(res.ids) ? res.ids.length : 0, groupId: res.groupId, note: repaired > 0 ? repairedNote(repaired) : null });
        };

        Promise.resolve(handle.result).then(finish, (error) => finish({
          accepted: false,
          reason: 'error',
          reasonText: `Ei ehdotusta: ${error && error.message ? error.message : String(error)}`
        }));
        return undefined;
      }
      return undefined;
    });
  }

  // ---------------------------------------------------------------------------
  // Intents from the editor and the prompt
  // ---------------------------------------------------------------------------

  // The prompt closed by itself (its target was deleted). Runs inside the
  // editor's update: nothing may be dispatched here.
  function onPromptClosed(view) {
    if (closingSelf || !prompt || prompt.view !== view) return;
    const p = prompt;
    prompt = null;
    if (active && active.prompt === p) abandon();
    if (p.session && p.session.attempts.length === 0) removeSession(p.session);
    Promise.resolve().then(() => {
      const editor = getEditor();
      if (editor && getView() === p.view && editor.getRange(p.rangeId)) editor.releaseRange(p.rangeId);
    });
  }

  function onViewDestroyed(view) {
    if (prompt && prompt.view === view) prompt = null;
    if (!active || active.view !== view) return;
    // A write is only cancelled: its result finds no block and does nothing
    if (active.kind === 'write') active.handle.cancel();
    else abandon();
  }

  function onContextMenu(intent) {
    if (!aiOn()) return;
    const current = project();
    if (context.isBlocked(current, getChapterId())) return;
    reportContext({
      x: intent.x,
      y: intent.y,
      hasSelection: Boolean(intent.hasSelection),
      actions: menuEntries(projectKind(current), savedPrompts())
    });
  }

  function handle(intent, view) {
    if (!intent || typeof intent.type !== 'string') return;

    // These two come from an editor on its way out: compared with their own view
    if (intent.type === 'view-destroyed') {
      onViewDestroyed(view);
      return;
    }
    if (intent.type === 'prompt-closed') {
      onPromptClosed(view);
      return;
    }

    // Anything else from a replaced editor is ignored
    if (!view || view !== getView()) return;

    if (intent.type === 'contextmenu') {
      onContextMenu(intent);
      return;
    }
    if (intent.type === 'block-stop') {
      if (active && active.kind === 'write' && active.handle) active.handle.cancel();
      return;
    }
    if (intent.type === 'view-ready') return;   // a pending block returns through the suggestion layer's seed

    const p = prompt;
    if (!p || p.view !== view) return;
    // "Tekoäly pois" was switched on while the prompt was open: an entry point of
    // the AI is never left on screen in a dead state. Suggestions stay as they are.
    if (!aiOn()) {
      closeSelf('none');
      return;
    }
    const { phase } = p.state;

    switch (intent.type) {
      case 'submit':
        if (phase !== 'idle' && phase !== 'error') return;
        if (p.mode === 'write') {
          runWrite(p, intent.instruction);
        } else {
          const instruction = String(intent.instruction || '').trim();
          if (!instruction) return;
          // Enter after a failed refinement sends the (edited) refinement again, not a new instruction
          if (phase === 'error' && p.last && p.last.kind === 'refine') runRefine(p, instruction);
          else runEdit(p, { kind: 'edit', instruction, typed: instruction, log: instruction, title: titleOf(instruction) });
        }
        return;

      case 'action':
        if (p.mode !== 'edit' || phase === 'sending' || phase === 'blocked') return;
        runAction(p, intent.actionId, intent.extra);
        return;

      case 'retry':
        if (phase === 'error') retry(p);
        return;

      case 'cancel':
        // The cancelled result returns the prompt to its field, with the instruction in it
        if (active && active.prompt === p && active.handle) active.handle.cancel();
        return;

      case 'refine':
        if (phase === 'result') runRefine(p, intent.instruction);
        return;

      case 'try-model':
        if (phase === 'result' || phase === 'error') runTryModel(p, intent.modelId);
        return;

      case 'picker':
        if (intent.open) openPicker(p);
        else dispatchState(p, { type: 'picker', open: false });
        return;

      case 'select':
        if (phase === 'result') runSelect(p, intent.index);
        return;

      case 'accept-all':
        if (phase === 'result') acceptAll(p);
        return;

      case 'reject-all':
        if (phase === 'result') rejectAll(p);
        return;

      case 'close': {
        // Suggestions in the text are left as they are; the session stays for the next Cmd+K.
        // Only a selected target is selected again: a paragraph target was opened
        // from a bare caret, which is still where the author left it. After a result
        // a selection still over the target gives way to a caret, as when the result came.
        if (phase === 'result') {
          const editor = getEditor();
          if (editor && getView() === p.view) collapseOverTarget(p, editor);
        }
        closeSelf(phase === 'result' || phase === 'blocked' || p.state.kind !== 'selection' ? 'none' : 'selection');
        return;
      }

      case 'tick':
        onTick(p);
        return;

      case 'save-prompt':
        savePrompt(p, intent.text);
        return;

      case 'delete-prompt':
        deletePrompt(p, intent.id);
        return;

      case 'length':
        dispatchState(p, { type: 'length', length: intent.length });
        settings.set('quickEdit', { ...prefs(), length: p.state.length });
        return;

      case 'edit-paragraph': {
        if (p.mode !== 'write') return;
        const editor = getEditor();
        if (!editor) return;
        const range = editor.getRange(p.rangeId);
        const pos = range ? range.from : Math.min(editor.selectionStart, editor.selectionEnd);
        closeSelf('none');
        openAt(view, editor, { value: editor.value, start: pos, end: pos, actionId: null, forceEdit: true });
        return;
      }

      default:
        return;
    }
  }

  // ---------------------------------------------------------------------------
  // For app.js
  // ---------------------------------------------------------------------------

  function isPromptFocused() {
    if (typeof document === 'undefined') return false;
    const element = document.activeElement;
    return !!(element && typeof element.closest === 'function' && element.closest('.cm-faust-prompt'));
  }

  // Cmd+Z in the prompt's field undoes what is typed there, never the manuscript: also when the
  // field is empty again, so a held Cmd+Z stops there instead of undoing text out of sight. One
  // exception: after a result an empty "Tarkenna…" field leaves Cmd+Z to the project history, so
  // the accept just made (with the bar's button, say) can be undone.
  function fieldOwnsUndo() {
    if (!prompt || !isPromptFocused()) return false;
    const element = document.activeElement;
    if (element.tagName !== 'TEXTAREA') return false;
    const { phase } = prompt.state;
    if (phase === 'idle' || phase === 'error') return true;
    return phase === 'result' && element.value !== '';
  }

  // The formatting and insert commands (Cmd+B, Lisää ▸ Muistutus, Erikoismerkki …) must not
  // change the manuscript while an instruction is typed
  function blocksMenuAction(action) {
    return isPromptFocused() && /^(format-|text-|insert-)/.test(String(action));
  }

  // The context row (stage I-05's setup) switched a part off or added one. The attempt on screen
  // came from the request before the change, so the next "Tarkenna" is a new request built with
  // the row's parts, not a continuation of the old one.
  function contextChanged() {
    const session = prompt ? prompt.session : null;
    if (!session) return;
    session.built = null;
    session.contextRev += 1;
  }

  // The row's dry build: a request that cannot fit the model's window cannot be sent, and the
  // prompt's send controls say why (M B.8). Sending is still refused with the same text.
  function contextChecked(built) {
    const p = prompt;
    if (!p) return;
    // No model chosen (the session resolved the role to ''): the request would only be refused, so the
    // send controls are disabled with what to do first
    const reason = built && built.model === '' ? NO_MODEL_REASON
      : built && built.overBudget ? overBudgetText(built) : null;
    if (p.state.sendBlocked === reason) return;
    dispatchState(p, { type: 'send-blocked', reason });
  }

  function cancelAll() {
    // Stopping everything because the AI was switched off: the prompt goes too
    // (closing it stops its own request)
    if (prompt && !aiOn()) closeSelf('none');
    if (active && active.handle) active.handle.cancel();
  }

  // A new project: nothing of the previous one may show up in it
  function reset() {
    generation += 1;
    abandon();
    if (prompt) {
      const p = prompt;
      prompt = null;
      if (getView() === p.view) {
        closingSelf = true;
        try {
          ui.closePrompt(p.view, { restore: 'none' });
        } finally {
          closingSelf = false;
        }
        const editor = getEditor();
        if (editor) editor.releaseRange(p.rangeId);
      }
    }
    sessions = [];
    writes = [];
    modelList = null;
  }

  return { open, writeStep, insertDraft, suggestText, editPassage, checkPassage, host: { handle }, isPromptFocused, fieldOwnsUndo, blocksMenuAction, contextChanged, contextChecked, cancelAll, reset };
}

module.exports = { createQuickEdit };
