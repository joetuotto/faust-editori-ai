/**
 * Field history: the own undo and redo of the app's text fields
 *
 * Kumoa and Tee uudelleen (Cmd+Z, ⇧⌘Z) come from the menu and reach
 * runHistory in app.js. With the focus in a text field outside the manuscript
 * (a chapter title, the notes, Etsi, Liminal Engine's question field) the field's own
 * steps are undone. The browser's own undo (document.execCommand) is one stack
 * for the whole window: past the field's steps it went on into the
 * manuscript's editing steps and changed the text out of sight. So every field
 * keeps its steps here, and a field with none left does nothing at all.
 *
 * - A step is a run of typing (a word with the space after it, or what came
 *   before a pause of MERGE_MS), a run of deleting, or one paste, cut, drop or
 *   line break.
 * - The fields are React-controlled: a value is set through the native value
 *   setter and an `input` event, so React's onChange takes it as typed.
 * - A value that changed without the author typing in the field (the next
 *   chapter's title in the same input, a search term put in by the app)
 *   starts the field's history afresh: an undo never brings back the text the
 *   field showed for something else.
 * - A field that keeps its own history (`field.faustHistory`, the Pikamuokkaus
 *   prompt) is left alone here; it steps by the same rule through
 *   createStepLog (inlinePromptView.js), so every field undoes by words.
 * - Password fields (the API key) deliberately have no undo: a key's text is
 *   kept out of every undo stack, so Kumoa does nothing there.
 * - A number field (Tarkistus ▸ Pitkät virkkeet ▸ Raja) is a text field here:
 *   its typing is undone as in any other field.
 *
 * Plain DOM; the document is passed in, so it is unit-tested with jsdom
 * (test/editor/fieldHistory.test.js).
 */

const MAX_STEPS = 200;
// Typing or deleting within this many milliseconds of the last key is one step
const MERGE_MS = 1000;
// The input types that hold text; '' is an input without a type attribute. Not 'password' (see above).
const TEXT_TYPES = new Set(['', 'text', 'search', 'url', 'email', 'tel', 'number']);

/** A text field whose history this module keeps: a textarea, or an input that holds text. */
function isTextField(el) {
  if (!el || el.nodeType !== 1 || el.disabled || el.readOnly) return false;
  if (el.tagName === 'TEXTAREA') return true;
  if (el.tagName !== 'INPUT') return false;
  return TEXT_TYPES.has(String(el.type || '').toLowerCase());
}

const tracked = (el) => isTextField(el) && typeof el.faustHistory !== 'function';

// The edits that make a step together with the one before
function kindOf(inputType) {
  if (inputType === 'insertText' || inputType === 'insertCompositionText') return 'type';
  if (inputType === 'deleteContentBackward' || inputType === 'deleteContentForward') return 'delete';
  return 'other';
}

// The value setter of the element's class: React keeps its own on the element itself
function nativeSetter(field) {
  for (let proto = Object.getPrototypeOf(field); proto; proto = Object.getPrototypeOf(proto)) {
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
    if (descriptor && typeof descriptor.set === 'function') return descriptor.set;
  }
  return null;
}

// Where the caret goes after a step: at the end of what changed, in the value now shown
function changedEnd(before, after) {
  let start = 0;
  const shorter = Math.min(before.length, after.length);
  while (start < shorter && before[start] === after[start]) start += 1;
  let tail = 0;
  while (tail < shorter - start && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
  return after.length - tail;
}

/**
 * The steps of one field's text, by the rule above: a run of typing (a word with the space after it, or what
 * came before a pause of mergeMs), a run of deleting, or one paste, cut, drop or line break. Plain values, no
 * DOM: createFieldHistory keeps one per field, and the Pikamuokkaus prompt keeps one for its field
 * (inlinePromptView.js), so both undo by the same steps.
 *
 * @param {string} value the field's value to start from
 * @param {{ now?: () => number, maxSteps?: number, mergeMs?: number }} [options]
 * @returns {{ readonly last: string, record(value: string, inputType?: string, data?: string): boolean,
 *             rebase(value: string): void, canStep(direction: 'undo'|'redo'): boolean,
 *             step(direction: 'undo'|'redo', current: string): string|null }}
 */
function createStepLog(value, options = {}) {
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const maxSteps = Number.isFinite(options.maxSteps) && options.maxSteps > 0 ? options.maxSteps : MAX_STEPS;
  const mergeMs = Number.isFinite(options.mergeMs) && options.mergeMs >= 0 ? options.mergeMs : MERGE_MS;
  const log = { undo: [], redo: [], last: String(value == null ? '' : value), kind: null, at: 0, word: false, endsWord: false };

  return {
    get last() { return log.last; },

    /** An edit of the author's left `next` in the field. False when nothing changed. */
    record(next, inputType, data) {
      const text = String(next == null ? '' : next);
      if (text === log.last) return false;
      const kind = kindOf(inputType);
      const at = now();
      const joins = kind !== 'other' && kind === log.kind && at - log.at <= mergeMs && !log.endsWord && log.undo.length > 0;
      if (!joins) {
        log.undo.push(log.last);
        if (log.undo.length > maxSteps) log.undo.shift();
        log.word = false;
      }
      // A space ends the step once the step has a word: " ja avain" is undone as "avain", then " ja"
      const typed = String(data || '');
      log.word = log.word || /\S/.test(typed);
      log.redo = [];
      log.last = text;
      log.kind = kind;
      log.at = at;
      log.endsWord = kind === 'type' && log.word && /\s$/.test(typed);
      return true;
    },

    /** The program set the value (not an edit): the steps stay, the next edit starts a step from it. */
    rebase(next) {
      log.last = String(next == null ? '' : next);
      log.kind = null;
    },

    canStep(direction) {
      return (direction === 'redo' ? log.redo : log.undo).length > 0;
    },

    /** One step back or forward from `current` (the value shown): the value to show, or null when there is none. */
    step(direction, current) {
      const from = direction === 'redo' ? log.redo : log.undo;
      const to = direction === 'redo' ? log.undo : log.redo;
      if (!from.length) return null;
      const value = from.pop();
      to.push(String(current == null ? '' : current));
      log.last = value;
      log.kind = null;
      return value;
    }
  };
}

/**
 * @param {{ now?: () => number, maxSteps?: number, mergeMs?: number }} options
 * @returns {{ attach(doc: Document): () => void, step(field: Element, direction: 'undo'|'redo'): boolean,
 *             canStep(field: Element, direction: 'undo'|'redo'): boolean, isTextField: typeof isTextField }}
 */
function createFieldHistory(options = {}) {
  const entries = new WeakMap();    // field → { log (createStepLog), armed }

  const fresh = (value) => ({ log: createStepLog(value, options), armed: false });

  // The field's history, started afresh when its value changed without an edit seen here
  function entryOf(field) {
    const value = String(field.value);
    let entry = entries.get(field);
    if (!entry || entry.log.last !== value) {
      entry = fresh(value);
      entries.set(field, entry);
    }
    return entry;
  }

  // Before an edit of the author's: the value the edit starts from
  function onBeforeInput(event) {
    const field = event.target;
    if (!tracked(field)) return;
    entryOf(field).armed = true;
  }

  function onInput(event) {
    const field = event.target;
    if (!tracked(field)) return;
    const value = String(field.value);
    const entry = entries.get(field);
    // A step of this module's own, or nothing changed
    if (entry && entry.log.last === value) return;
    // An input event with no edit before it (a script set the value): nothing to go back to
    if (!entry || !entry.armed) {
      entries.set(field, fresh(value));
      return;
    }
    entry.log.record(value, event.inputType, event.data);
    entry.armed = false;
  }

  function canStep(field, direction) {
    if (!tracked(field)) return false;
    return entryOf(field).log.canStep(direction);
  }

  /**
   * Undo or redo one step of the field. False when it has nothing of its own to
   * undo or redo: then nothing happens, nothing reaches the manuscript.
   */
  function step(field, direction) {
    if (!tracked(field)) return false;
    const entry = entryOf(field);
    const before = String(field.value);
    const value = entry.log.step(direction, before);
    if (value === null) return false;
    entry.armed = false;

    const setter = nativeSetter(field);
    if (setter) setter.call(field, value);
    else field.value = value;
    // The event of the field's own window, as React listens for it
    const view = field.ownerDocument && field.ownerDocument.defaultView;
    const EventOfView = view && typeof view.Event === 'function' ? view.Event : Event;
    field.dispatchEvent(new EventOfView('input', { bubbles: true }));

    const caret = changedEnd(before, value);
    try {
      field.setSelectionRange(caret, caret);
    } catch (error) {
      // An email or number field has no selection API; the value is set all the same
    }
    return true;
  }

  function attach(doc) {
    doc.addEventListener('beforeinput', onBeforeInput, true);
    doc.addEventListener('input', onInput, true);
    return () => {
      doc.removeEventListener('beforeinput', onBeforeInput, true);
      doc.removeEventListener('input', onInput, true);
    };
  }

  return { attach, step, canStep, isTextField };
}

const perDocument = new WeakMap();

/** The one field history of a document, listening from the first call on (app.js calls it on every render). */
function fieldHistoryFor(doc, options) {
  let history = perDocument.get(doc);
  if (!history) {
    history = createFieldHistory(options);
    history.attach(doc);
    perDocument.set(doc, history);
  }
  return history;
}

/**
 * Kumoa and Tee uudelleen with the focus in a field of Etsi ja korvaa, after a replace (the P11 follow-up 2; older than the
 * long-manuscript program, noted in amendment A4): the replace just made is undone, not the field's last typing. A replace
 * leaves a mark (`replaceMark`): the fields as they read then and the project's undo steps it made, in the order it made
 * them (Korvaa kaikki makes one per chapter). Kumoa and Tee uudelleen in those fields are the project's only while the
 * field still reads as it did and the replace's own steps are where the mark left them: on top of the project's undo
 * stack (the steps still done) and of its redo stack (the steps undone). A step typed, undone or redone in the
 * manuscript since then moves the stacks, and the mark is gone: the field's own history is used (fix round 1 of the
 * P11 follow-up 2, review C-02: Kumoa in the field undid the typing made after the replace, or a step from before it).
 * So is typing in the field.
 * @param {{fields: Object<string, string>, steps: Array<object>, done: number}|null} mark
 * @param {'undo'|'redo'} direction
 * @param {string} fieldId the focused field's id
 * @param {string} value the focused field's value now
 * @param {{undo?: object, redo?: object}} [tops] the last step of the project's undo stack and of its redo stack now
 * @returns {{owner: 'project'|'field', mark: object|null}}
 */
function replaceUndoOwner(mark, direction, fieldId, value, tops) {
  if (!mark || typeof mark !== 'object' || !mark.fields || !Object.prototype.hasOwnProperty.call(mark.fields, fieldId)) {
    return { owner: 'field', mark: mark || null };
  }
  if (mark.fields[fieldId] !== value) return { owner: 'field', mark: null };
  const steps = Array.isArray(mark.steps) ? mark.steps : [];
  const done = Number.isInteger(mark.done) ? Math.min(Math.max(mark.done, 0), steps.length) : steps.length;
  const top = tops && typeof tops === 'object' ? tops : {};
  // The project's history has moved since the replace: its steps are no longer the next ones either way
  const inPlace = steps.length > 0
    && (done === 0 || top.undo === steps[done - 1])
    && (done === steps.length || top.redo === steps[done]);
  if (!inPlace) return { owner: 'field', mark: null };
  if (direction === 'undo' && done > 0) return { owner: 'project', mark: { ...mark, done: done - 1 } };
  if (direction === 'redo' && done < steps.length) return { owner: 'project', mark: { ...mark, done: done + 1 } };
  return { owner: 'field', mark };
}

/**
 * The mark a replace leaves: the find fields as they read, and the project's undo steps the replace made (the commands,
 * oldest first), all of them done.
 * @param {Object<string, string>} fields
 * @param {Array<object>} steps
 */
function replaceMark(fields, steps) {
  const list = Array.isArray(steps) ? steps.filter(step => step && typeof step === 'object') : [];
  return { fields: { ...(fields || {}) }, steps: list, done: list.length };
}

module.exports = { createFieldHistory, createStepLog, changedEnd, fieldHistoryFor, isTextField, replaceUndoOwner, replaceMark, MAX_STEPS, MERGE_MS };
