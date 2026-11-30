/**
 * FaustEditor - the manuscript editor (CodeMirror 6)
 *
 * Replaces the plain <textarea>. What it adds:
 *  - Markdown markers are rendered while you write (**bold**, *italic*,
 *    ~~strikethrough~~, # headings, > quotes)
 *  - content changes coming from outside the editor (AI edits, toolbar
 *    formatting, find & replace, undo) are applied as the smallest possible
 *    change, so the cursor and the scroll position stay where they were
 *  - real cursor centering for typewriter mode
 *  - scene breaks (* * *) set as a centred line; a readOnly mode for reference texts
 *
 * Its colours are not here: section 14 of styles/faust-components.css themes the editor.
 *
 * The rest of app.js was written against a textarea, so the element handed to
 * `ref` is the editor's scroll element extended with the textarea members the
 * app uses: value, selectionStart, selectionEnd, setSelectionRange(), focus(),
 * select(), plus scrollTop / clientHeight / scrollHeight / scroll events, which
 * the element has natively. Extra members: replaceRange(), scrollToPos(),
 * centerCursor(), lineTopOf() (where a position's line stands, for the annotation
 * margin), setHighlights(), clearHighlights(), faustView.
 *
 * The suggestion layer (src/editor/suggestions.js, stage I-03) adds, except in a read-only editor:
 * captureSelection(), captureRange(), getRange(), setRangeHighlight(), releaseRange(),
 * proposeChanges(), removeSuggestions(), acceptSuggestion(), rejectSuggestion(), acceptGroup(),
 * rejectGroup(), restoreRejected(), stepSuggestion(), getSuggestions(), setSuggestionView(),
 * clearSuggestionNotice(), revealPos(), flushQueuedSuggestions(), and the insert block's
 * startInsertBlock(), appendInsertBlock(), finishInsertBlock(), retryInsertBlock(),
 * showInsertBlockAttempt(), acceptInsertBlock(), rejectInsertBlock(), getInsertBlock().
 * Nothing a model proposes is document text before it is accepted: onChange(text, meta) carries the
 * accept's undo meta, and the props suggestionSeed / onSuggestionsChange connect the editor to the
 * suggestion controller (contracts.md 4.1).
 *
 * The inline prompt (src/editor/inlinePrompt.js, stage I-05) is the Cmd+K prompt under a captured
 * range of the suggestion layer: a tooltip in the layer host. Its intents go to the prop `aiHost`
 * (the quick-edit controller, { handle(intent, view) }), read through a ref, so the editor always
 * reaches the current one; the controller reaches the view through faustView. No facade member is
 * added for it.
 *
 * Smart typing (src/editor/smartTyping.js, stage I-06, "Älykäs kirjoitus"): a typed " becomes ”, ' becomes ’
 * and -- becomes – while the prop `smartTyping` ({ enabled }) says so, read through a ref, so the switch
 * changes nothing else in the editor. The replacement is a transaction of its own after the typed
 * character: onChange reports it with { noMerge: true, source: 'smart-typing' }, so one Cmd+Z right after
 * it gives back exactly what was typed.
 *
 * Vältettävät sanat and Tarinakansio (src/editor/termHighlight.js, stage I-07): the prop `termHighlights`
 * ({ avoid, codex }) marks the avoid words (cm-faust-avoid) and underlines the mentions of the entries
 * (cm-faust-mention); a change of the prop replaces the lists by an effect, never by touching the text, so
 * undo, onChange and the typewriter centring do not see it. Cmd-click (Ctrl-click elsewhere) on an
 * underlined name calls `onMentionClick(entryId)`, read through a ref.
 *
 * Tarkistus (src/editor/reviewHighlights.js, stage I-08): the prop `findingHighlights` ({ version, items,
 * activeId } or null) underlines the passages of the open findings in a state field of their own, so the
 * search marks and these never touch. A new version replaces the set by an effect; between versions the
 * marks follow the text, and an outside change (undo, Korvaa kaikki) puts this render's set back. A press
 * inside a mark calls `onFindingClick(findingId)`, read through a ref; the caret still lands there.
 *
 * Margin marks (src/editor/annotationMapping.js): onChange(text, meta, changes) also carries the change as
 * CodeMirror made it, [{ from, to, insert }] in offsets of the text before it, so the app moves the chapter's
 * marks exactly; `onExternalChange()` is called after a change made outside the editor has been put into it,
 * so the app can measure the marks' lines again.
 *
 * How the marks are drawn (src/editor/markDrawing.js, F4): an insertion suggestion stands in the face of its
 * place (faceClassesAt below, given to the suggestion layer as `faceAt`), and no line of a suggestion, a
 * finding, an avoid word or a mention lies under the space at a soft wrap (src/editor/wrapGaps.js).
 *
 * Bundled with app.js by webpack. Uses the global React like the rest of the app.
 */

import { EditorState, Annotation, StateField, StateEffect, RangeSetBuilder } from '@codemirror/state';
import {
  EditorView, keymap, placeholder as placeholderExtension,
  Decoration, MatchDecorator, ViewPlugin, tooltips
} from '@codemirror/view';
import { standardKeymap, insertNewline } from '@codemirror/commands';
import {
  Language, defineLanguageFacet, syntaxHighlighting, HighlightStyle,
  syntaxTree, ensureSyntaxTree, highlightingFor
} from '@codemirror/language';
import { parser as markdownParser, Strikethrough } from '@lezer/markdown';
import { tags } from '@lezer/highlight';
import { continueList, TODO_PATTERN_SOURCE, UNDERLINE_PATTERN_SOURCE } from '../editor/textTools.js';
import {
  suggestionExtension, installSuggestionFacade,
  readSuggestionMeta, suggestionEvents, suggestionSnapshot, suggestionState
} from '../editor/suggestions.js';
import { wordDiff } from '../editor/wordDiff.js';
import { inlinePrompt } from '../editor/inlinePrompt.js';
import { promptSpace } from '../editor/inlinePromptCore.js';
import { smartTyping, SmartTyping } from '../editor/smartTyping.js';
import { termHighlight, setTermHighlightConfig } from '../editor/termHighlight.js';
import { reviewHighlights, setFindingHighlights } from '../editor/reviewHighlights.js';
import { wrapGaps } from '../editor/wrapGaps.js';
import { faceAt } from '../editor/markDrawing.js';
import { modelLabel } from '../services/format.fi.js';
import { useLemmas } from './useLemmas.js';

const { createElement: e, useRef, useLayoutEffect, useMemo, forwardRef } = React;

// The manuscript faces of Tietopaneeli ▸ Ulkoasu ▸ Fontti, in the order of that select: the key is
// the stored setting and the option's text, `stack` the family the editor is set in, `face` the
// width of the face relative to EB Garamond (V 2.2, measured on Finnish prose). The page element
// carries `face` as --measure-face beside --ms-size, so every face holds the same number of
// characters per line.
export const MANUSCRIPT_FONTS = {
  'EB Garamond': { stack: 'var(--font-serif)', face: 1 },
  'Georgia': { stack: 'Georgia, "Times New Roman", serif', face: 1.15 },
  'SF Pro': { stack: '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif', face: 1.15 },
  'Times': { stack: '"Times New Roman", Times, serif', face: 1.05 },
  'Palatino': { stack: 'Palatino, "Palatino Linotype", "Book Antiqua", serif', face: 1.15 },
  'Courier': { stack: '"Courier Prime", "Courier New", Courier, monospace', face: 1.6 }
};

// Marks a transaction that mirrors a change made elsewhere in the app
const External = Annotation.define();

// Prose-friendly Markdown: no indented code blocks (authors indent paragraphs)
// and no "text + --- line = heading" rule (--- is a scene break).
const proseMarkdown = new Language(
  defineLanguageFacet({}),
  markdownParser.configure([Strikethrough, { remove: ['IndentedCode', 'SetextHeading'] }]),
  [],
  'markdown'
);

// Headings in em of the manuscript size, so they follow the zoom: a large heading is set by its
// size at the display weight, heading 3 and below keep the title weight. Links carry no
// underline: the parser reads any bracketed text as a link, a [TODO: …] note included.
const proseHighlight = HighlightStyle.define([
  { tag: tags.heading1, fontSize: '1.556em', fontWeight: 'var(--w-serif-display)', lineHeight: '1.25', letterSpacing: '-0.01em' },
  { tag: tags.heading2, fontSize: '1.278em', fontWeight: 'var(--w-serif-display)', lineHeight: '1.3' },
  { tag: tags.heading3, fontSize: '1.111em', fontWeight: 'var(--w-serif-title)', lineHeight: '1.4' },
  { tag: [tags.heading4, tags.heading5, tags.heading6], fontWeight: 'var(--w-serif-title)' },
  { tag: tags.strong, fontWeight: 'var(--w-serif-bold)' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: tags.quote, fontStyle: 'italic' },
  // The markers themselves (**, #, >, ***) stay visible but step back: dimmed, regular, upright
  { tag: [tags.processingInstruction, tags.contentSeparator, tags.url], color: 'var(--text-3)', fontWeight: '400', fontStyle: 'normal' }
]);

// The face of the manuscript at a position, as the classes proseHighlight gives real text there: an
// insertion suggestion is a widget, which the highlighter never sets, so the suggestion layer asks here and
// draws it in the face of its place (italic inside emphasis, bold inside strong, the heading's or the
// quotation's face). The tree is the editor's own, parsed to the end of the text first (CodeMirror parses
// only the part on screen at once), so the answer depends on the text alone.
const FACE_PARSE_MS = 50;
const HEADING_TAGS = [null, tags.heading1, tags.heading2, tags.heading3, tags.heading4, tags.heading5, tags.heading6];

function faceClassesAt(state, pos) {
  const face = faceAt(ensureSyntaxTree(state, state.doc.length, FACE_PARSE_MS) || syntaxTree(state), pos);
  const faceTags = [];
  if (face.heading) faceTags.push(HEADING_TAGS[face.heading]);
  if (face.quote) faceTags.push(tags.quote);
  if (face.strong) faceTags.push(tags.strong);
  if (face.emphasis) faceTags.push(tags.emphasis);
  return faceTags.length ? highlightingFor(state, faceTags) || '' : '';
}

// --- Search highlights: set from outside with setHighlights(), follow edits ---

const setHighlightsEffect = StateEffect.define();
const matchMark = Decoration.mark({ class: 'cm-faust-match' });
const currentMatchMark = Decoration.mark({ class: 'cm-faust-match-current' });

const highlightField = StateField.define({
  create: () => Decoration.none,
  update(value, transaction) {
    let next = value.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (!effect.is(setHighlightsEffect)) continue;
      const { ranges, current } = effect.value;
      const length = transaction.state.doc.length;
      const marks = ranges
        .map((range, index) => ({ from: Math.min(range.start, length), to: Math.min(range.end, length), index }))
        .filter(range => range.to > range.from)
        .sort((a, b) => a.from - b.from)
        .map(range => (range.index === current ? currentMatchMark : matchMark).range(range.from, range.to));
      next = Decoration.set(marks, true);
    }
    return next;
  },
  provide: field => EditorView.decorations.from(field)
});

// --- Markers Markdown has no syntax for: <u>underline</u> and [TODO: notes] ---
// The two patterns come from textTools.js, the one source that the modules' own copies are tested against

const underlineMark = Decoration.mark({ class: 'cm-faust-underline' });
const tagMark = Decoration.mark({ class: 'cm-faust-tag' });
const todoMark = Decoration.mark({ class: 'cm-faust-todo' });

function decoratorPlugin(decorator) {
  return ViewPlugin.fromClass(class {
    constructor(view) { this.decorations = decorator.createDeco(view); }
    update(update) { this.decorations = decorator.updateDeco(update, this.decorations); }
  }, { decorations: plugin => plugin.decorations });
}

const underlinePlugin = decoratorPlugin(new MatchDecorator({
  regexp: new RegExp(UNDERLINE_PATTERN_SOURCE, 'g'),
  decorate: (add, from, to) => {
    add(from, from + 3, tagMark);
    add(from + 3, to - 4, underlineMark);
    add(to - 4, to, tagMark);
  }
}));

const todoPlugin = decoratorPlugin(new MatchDecorator({
  regexp: new RegExp(TODO_PATTERN_SOURCE, 'g'),
  decoration: todoMark
}));

// --- The settled flash: text an accept has just put in fades from the strong insertion tint (VF-12) ---
// Outside the suggestion core on purpose: it is a look, not a state of the suggestions.

const setSettled = StateEffect.define();
const settledMark = Decoration.mark({ class: 'faust-mark faust-mark--settled' });
const SETTLE_MS = 1200;

const settledField = StateField.define({
  create: () => Decoration.none,
  update(value, transaction) {
    let next = value.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (effect.is(setSettled)) next = Decoration.set(effect.value.map(range => settledMark.range(range.from, range.to)), true);
    }
    return next;
  },
  provide: field => EditorView.decorations.from(field)
});

const reducedMotion = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// --- Scene break: a line that holds only * * *, *** or --- is set centred and dimmed ---

const SCENE_BREAK = /^\s*([*\-_])(?:\s*\1){2,}\s*$/;
const sceneBreakLine = Decoration.line({ class: 'cm-faust-scenebreak' });

function sceneBreakDecorations(view) {
  const builder = new RangeSetBuilder();
  let lastLine = -1;
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to;) {
      const line = view.state.doc.lineAt(pos);
      if (line.number > lastLine && SCENE_BREAK.test(line.text)) builder.add(line.from, line.from, sceneBreakLine);
      lastLine = line.number;
      pos = line.to + 1;
    }
  }
  return builder.finish();
}

const sceneBreakPlugin = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = sceneBreakDecorations(view); }
  update(update) {
    if (update.docChanged || update.viewportChanged) this.decorations = sceneBreakDecorations(update.view);
  }
}, { decorations: plugin => plugin.decorations });

// Enter in a list or quote continues it; on an empty item it ends it
function continueListOnEnter(view) {
  const selection = view.state.selection.main;
  if (!selection.empty) return false;

  const line = view.state.doc.lineAt(selection.head);
  const edit = continueList(line.text, selection.head - line.from);
  if (!edit) return false;

  view.dispatch({
    changes: { from: line.from, to: line.to, insert: edit.text },
    selection: { anchor: line.from + edit.selStart },
    scrollIntoView: true,
    userEvent: 'input'
  });
  return true;
}

// Layout only. Colours, the caret, the search hits, the TODO chip, the dimmed tags and the
// placeholder come from section 14 of styles/faust-components.css (.faust-editor-host .cm-editor …),
// so they follow the theme; the selectors stay here as the editor's own list of its classes.
const editorTheme = EditorView.theme({
  '&': {
    height: '100%',
    background: 'transparent',
    color: 'inherit'
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': {
    fontFamily: 'inherit',
    lineHeight: 'inherit',
    overflow: 'auto'
  },
  '.cm-content': {
    padding: 'var(--fe-pad-top, 0px) 0 var(--fe-pad-bottom, 0px) var(--fe-pad-left, 0px)',
    cursor: 'text'
  },
  '.cm-line': {
    // Each line is a paragraph: the gap below it is the paragraph spacing
    padding: '0 0 var(--fe-para-gap, 0px) 0',
    textAlign: 'var(--fe-align, left)'
  },
  '.cm-placeholder': {},
  '.cm-faust-match': {},
  '.cm-faust-match-current': {},
  '.cm-faust-underline': {
    textDecoration: 'underline'
  },
  '.cm-faust-tag': {},
  '.cm-faust-todo': {},
  '.cm-faust-scenebreak': {}
});

const normalizeNewlines = (text) => (text || '').replace(/\r\n?/g, '\n');

const clamp = (n, max) => Math.max(0, Math.min(Number.isFinite(n) ? n : 0, max));

// Give the scroll element the textarea members the app relies on; withSuggestions adds the members
// of the suggestion layer (not in a read-only editor)
function installTextareaFacade(view, withSuggestions) {
  const el = view.scrollDOM;
  const docLength = () => view.state.doc.length;

  const setSelection = (start, end, scroll = true) => {
    const anchor = clamp(start, docLength());
    const head = clamp(end === undefined ? start : end, docLength());
    view.dispatch({ selection: { anchor, head }, scrollIntoView: scroll });
  };

  Object.defineProperties(el, {
    value: {
      configurable: true,
      get: () => view.state.doc.toString(),
      set: (text) => {
        view.dispatch({ changes: { from: 0, to: docLength(), insert: normalizeNewlines(text) } });
      }
    },
    selectionStart: {
      configurable: true,
      get: () => view.state.selection.main.from,
      set: (pos) => setSelection(pos, Math.max(pos, view.state.selection.main.to), false)
    },
    selectionEnd: {
      configurable: true,
      get: () => view.state.selection.main.to,
      set: (pos) => setSelection(Math.min(pos, view.state.selection.main.from), pos, false)
    }
  });

  el.setSelectionRange = (start, end) => setSelection(start, end, true);
  el.select = () => setSelection(0, docLength(), false);
  el.focus = () => view.focus();

  // Replace a range as one change; the cursor ends up after the inserted text
  el.replaceRange = (from, to, text) => {
    const start = clamp(from, docLength());
    const stop = clamp(to, docLength());
    const insert = normalizeNewlines(text);
    view.dispatch({
      changes: { from: start, to: stop, insert },
      selection: { anchor: start + insert.length },
      scrollIntoView: true
    });
  };

  // Scroll a document position into the middle of the editor; with topMargin (px), to that distance
  // under the editor's top edge instead (a hit kept clear of a popover lying over the pane's upper part)
  el.scrollToPos = (pos, topMargin) => {
    const target = clamp(pos, docLength());
    view.dispatch({
      effects: EditorView.scrollIntoView(target, typeof topMargin === 'number'
        ? { y: 'start', yMargin: topMargin }
        : { y: 'center' })
    });
  };

  el.centerCursor = () => el.scrollToPos(view.state.selection.main.head);

  // Where the text of a document position stands, in px from the top of the visible area (this element):
  // { top, bottom } of its character on its own visual line, so a marker beside the text (AnnotationMargin)
  // stands at the line, also inside a long wrapped paragraph. Outside the drawn part of the text, the line's
  // place from the editor's height map. null once the editor is gone.
  el.lineTopOf = (pos) => {
    if (!el.isConnected) return null;
    const at = clamp(pos, docLength());
    const origin = el.getBoundingClientRect().top;
    const rect = view.coordsAtPos(at, 1) || view.coordsAtPos(at, -1);
    if (rect) return { top: rect.top - origin, bottom: rect.bottom - origin };
    const block = view.lineBlockAt(at);
    return { top: view.documentTop + block.top - origin, bottom: view.documentTop + block.bottom - origin };
  };

  // Mark search matches ([{ start, end }]); `current` is the index of the active one
  el.setHighlights = (ranges, current = -1) => {
    view.dispatch({ effects: setHighlightsEffect.of({ ranges: ranges || [], current }) });
  };
  el.clearHighlights = () => el.setHighlights([], -1);

  if (withSuggestions) installSuggestionFacade(view, el);
  el.faustView = view;
  return el;
}

function setRef(ref, value) {
  if (typeof ref === 'function') ref(value);
  else if (ref) ref.current = value;
}

export const FaustEditor = forwardRef(function FaustEditor(props, ref) {
  const {
    value,
    onChange,
    // Called after a text change that was made outside the editor has been mirrored into it (no arguments)
    onExternalChange,
    placeholder,
    typewriterMode,
    style,
    className,
    onMouseUp,
    onKeyUp,
    onClick,
    // A reference text that cannot be edited (the second pane, a preview). Read once, when the
    // editor is created: change it by remounting with a new key. A read-only editor has no
    // suggestion layer and sends no suggestion event.
    readOnly = false,
    // From the suggestion controller (controller.editorProps(chapterId)): the chapter's stored
    // suggestions when the editor mounts, and every change of them
    suggestionSeed,
    onSuggestionsChange,
    // The quick-edit controller ({ handle(intent, view) }) that the inline prompt reports to (I-05)
    aiHost,
    // Smart typing ({ enabled }): " → ”, ' → ’, -- → – while typing (I-06)
    smartTyping: smartTypingOptions,
    // Vältettävät sanat and Tarinakansio ({ avoid: string[], codex: Entry[] } or null) and the Cmd-click
    // on an underlined name (entryId) (I-07)
    termHighlights: termLists,
    onMentionClick,
    // The open findings of the Tarkistus tab ({ version, items: [{ id, from, to }], activeId } or null:
    // null while the tab is not on screen) and a click on an underlined passage (findingId) (I-08)
    findingHighlights,
    onFindingClick,
    // The text's accessible name; a read-only text is never spell-checked
    label = 'Käsikirjoitus'
  } = props;

  // The lists with Voikko's base forms beside them (long-manuscript stage P6): a mention is underlined in every
  // inflected form Tarinakansio counts it in. A new object only when a list, a switch or the table changed; the
  // table is looked words up in and nothing else, so typing asks Voikko nothing.
  const { table: lemmaTable } = useLemmas();
  const termHighlights = useMemo(
    () => (termLists ? { ...termLists, lemmas: lemmaTable } : null),
    [termLists, lemmaTable]
  );

  const hostRef = useRef(null);
  const viewRef = useRef(null);
  const onChangeRef = useRef(onChange);
  const onExternalChangeRef = useRef(onExternalChange);
  const onSuggestionsRef = useRef(onSuggestionsChange);
  const aiHostRef = useRef(aiHost);
  const typewriterRef = useRef(!!typewriterMode);
  const smartTypingRef = useRef(null);
  const termHighlightsRef = useRef(termHighlights || null);
  const onMentionClickRef = useRef(onMentionClick);
  const findingHighlightsRef = useRef(findingHighlights);
  const onFindingClickRef = useRef(onFindingClick);
  // The lists the view holds now: a render with the same lists dispatches nothing
  const appliedTermsRef = useRef(null);
  // Texts this editor has reported through onChange and not yet seen come back as `value`
  const pendingRef = useRef([]);
  const centerFrameRef = useRef(0);
  const settleTimerRef = useRef(0);

  onChangeRef.current = onChange;
  onExternalChangeRef.current = onExternalChange;
  onSuggestionsRef.current = onSuggestionsChange;
  aiHostRef.current = aiHost;
  typewriterRef.current = !!typewriterMode;
  // Read at every typed character, so the switch takes effect without rebuilding the editor
  smartTypingRef.current = smartTypingOptions || null;
  // The lists the editor starts with (it is created per chapter) and the click handler of this render
  termHighlightsRef.current = termHighlights || null;
  onMentionClickRef.current = onMentionClick;
  // The findings of this render (computed against this render's text) and the click handler
  findingHighlightsRef.current = findingHighlights;
  onFindingClickRef.current = onFindingClick;

  // Create the editor once per mount (the parent remounts it per chapter with `key`)
  useLayoutEffect(() => {
    const scheduleCenter = (view) => {
      cancelAnimationFrame(centerFrameRef.current);
      centerFrameRef.current = requestAnimationFrame(() => {
        if (viewRef.current !== view) return;
        view.dispatch({
          effects: EditorView.scrollIntoView(view.state.selection.main.head, { y: 'center' })
        });
      });
    };

    // The text that was just put in by an accept flashes once (skipped under reduced motion)
    const settle = (update) => {
      const view = update.view;
      if (reducedMotion() || view.state.doc !== update.state.doc) return;
      const ranges = [];
      update.changes.iterChangedRanges((fromA, toA, fromB, toB) => { if (toB > fromB) ranges.push({ from: fromB, to: toB }); });
      if (!ranges.length) return;
      clearTimeout(settleTimerRef.current);
      view.dispatch({ effects: setSettled.of(ranges) });
      settleTimerRef.current = setTimeout(() => {
        if (viewRef.current === view) view.dispatch({ effects: setSettled.of([]) });
      }, SETTLE_MS);
    };

    const doc = normalizeNewlines(value);
    // The chapter's suggestions as the controller kept them, already moved onto this text
    const seed = !readOnly && suggestionSeed ? suggestionSeed(doc) : null;

    const view = new EditorView({
      parent: hostRef.current,
      state: EditorState.create({
        doc,
        // Writing aids go inside the three readOnly spreads below, never outside them: a read-only
        // editor keeps only the Markdown, the marks, the scene breaks, the tooltips and the theme.
        extensions: [
          ...(readOnly ? [] : [         // typing aids go here, before the keymap
            smartTyping(() => smartTypingRef.current)
          ]),
          keymap.of([
            { key: 'Enter', run: continueListOnEnter },
            { key: 'Enter', run: insertNewline },
            ...standardKeymap
          ]),
          EditorView.lineWrapping,
          proseMarkdown,
          syntaxHighlighting(proseHighlight),
          highlightField,
          ...(readOnly ? [] : [         // suggestion and review marks go here
            suggestionExtension({
              external: External, diff: (a, b) => wordDiff(a, b, { raw: true }), seed: seed && seed.state, modelLabel,
              faceAt: faceClassesAt
            }),
            settledField,
            // The Tarkistus tab's findings: a field of their own, never shared with the search marks (I-08)
            reviewHighlights({ onFindingClick: (id) => onFindingClickRef.current && onFindingClickRef.current(id) }),
            // No line of a suggestion, a finding, an avoid word or a mention under the space at a soft wrap (F4)
            wrapGaps()
          ]),
          underlinePlugin,
          todoPlugin,
          ...(readOnly ? [] : [         // story-folder mentions and the inline prompt go here
            termHighlight(termHighlightsRef.current, {
              onMentionClick: (id) => onMentionClickRef.current && onMentionClickRef.current(id)
            }),
            inlinePrompt({ host: () => aiHostRef.current })
          ]),
          placeholderExtension(placeholder || ''),
          sceneBreakPlugin,
          // Spell checking is switched on and off for the whole window (Työkalut → Oikoluku)
          // A read-only reference text has its own name (label) and no spelling marks (lead, 18 Nov 2026)
          EditorView.contentAttributes.of({ 'aria-label': label, spellcheck: readOnly ? 'false' : 'true' }),
          // The page is a size container that clips: tooltips (the inline prompt) render in the layer host.
          // They keep a 16px gutter at the window's edges (lead, final pass: I-05 live-14) and stay inside the editor
          // pane from side to side, off the panels beside it (the final review, S2-12): CodeMirror places them inside
          // this rectangle (promptSpace in inlinePromptCore.js), and the prompt's room (positioned()) is measured in it
          tooltips({
            parent: document.querySelector('.faust-layer'),
            tooltipSpace: (view) => {
              const root = view.dom.ownerDocument.documentElement;
              const pane = view.dom.closest('.faust-editor');
              const prompt = view.dom.ownerDocument.querySelector('.faust-layer .cm-tooltip.cm-faust-prompt');
              return promptSpace({
                width: root.clientWidth,
                height: root.clientHeight,
                column: pane ? pane.getBoundingClientRect() : null,
                promptWidth: prompt ? prompt.getBoundingClientRect().width : undefined
              });
            }
          }),
          editorTheme,
          ...(readOnly ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : []),
          EditorView.updateListener.of((update) => {
            const external = update.transactions.some(tr => tr.annotation(External));

            // onChange first: the undo step of an accept exists before the controller logs it.
            // A smart-typing replacement is an undo step of its own (the typed character was the one before)
            if (update.docChanged && !external) {
              const text = update.state.doc.toString();
              pendingRef.current.push(text);
              if (pendingRef.current.length > 20) pendingRef.current.shift();
              const smart = update.transactions.some(tr => tr.annotation(SmartTyping) !== undefined);
              if (onChangeRef.current) {
                // The change itself, in offsets of the text before it: the chapter's margin marks follow by it.
                // Range by range (individual), not with touching ranges joined: joined, two accepted suggestions
                // side by side would be one replacement, and a mark inside it would lose its words
                const changes = [];
                update.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
                  changes.push({ from: fromA, to: toA, insert: inserted.toString() });
                }, true);
                onChangeRef.current(text, smart ? { noMerge: true, source: 'smart-typing' } : readSuggestionMeta(update), changes);
              }
            }

            if (!readOnly) {
              const events = suggestionEvents(update);
              if (events.length && onSuggestionsRef.current) {
                for (const event of events) onSuggestionsRef.current(suggestionSnapshot(update.view.state), event);
              }
              // Last: the flush may dispatch a nested update, whose snapshot is the newer one
              if (update.docChanged) update.view.scrollDOM.flushQueuedSuggestions(external);
              if (events.some(event => event.type === 'accepted')) settle(update);
            }

            if (typewriterRef.current && update.view.hasFocus && (update.docChanged || update.selectionSet)) {
              scheduleCenter(update.view);
            }
          })
        ]
      })
    });

    viewRef.current = view;
    appliedTermsRef.current = termHighlightsRef.current;
    setRef(ref, installTextareaFacade(view, !readOnly));

    if (!readOnly) {
      // Undo and redo of a step in this chapter show where the text changed
      if (seed && seed.revealPos != null) {
        const at = clamp(seed.revealPos, view.state.doc.length);
        view.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: 'center' }) });
      }
      // Always once, so the bar shows this chapter's state (restored suggestions, a notice, or nothing)
      if (onSuggestionsRef.current) onSuggestionsRef.current(suggestionSnapshot(view.state), { type: 'seeded' });
      // The editor is created again for every chapter: the findings shown now are set here first
      if (findingHighlightsRef.current) view.dispatch({ effects: setFindingHighlights.of(findingHighlightsRef.current) });
    }

    return () => {
      // The controller keeps what is still pending in this chapter until it is opened again
      if (!readOnly && onSuggestionsRef.current) {
        onSuggestionsRef.current(suggestionSnapshot(view.state), {
          type: 'unmount', docText: view.state.doc.toString(), state: suggestionState(view.state)
        });
      }
      clearTimeout(settleTimerRef.current);
      cancelAnimationFrame(centerFrameRef.current);
      setRef(ref, null);
      viewRef.current = null;
      view.destroy();
    };
  }, []);

  // Mirror content changes that were made outside the editor
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view) return;

    const incoming = normalizeNewlines(value);
    const current = view.state.doc.toString();

    if (incoming === current) {
      pendingRef.current = [];
      // A proposal waiting for this text (undo of an accept) is applied now
      if (typeof view.scrollDOM.flushQueuedSuggestions === 'function') view.scrollDOM.flushQueuedSuggestions(true);
      return;
    }

    // An older text of our own arriving late (the user is typing faster than
    // React re-renders): the editor is already ahead, leave it alone
    const echoed = pendingRef.current.lastIndexOf(incoming);
    if (echoed !== -1) {
      pendingRef.current = pendingRef.current.slice(echoed + 1);
      return;
    }
    pendingRef.current = [];

    // Smallest change that turns `current` into `incoming`
    let start = 0;
    const shortest = Math.min(current.length, incoming.length);
    while (start < shortest && current.charCodeAt(start) === incoming.charCodeAt(start)) start++;

    let currentEnd = current.length;
    let incomingEnd = incoming.length;
    while (
      currentEnd > start && incomingEnd > start &&
      current.charCodeAt(currentEnd - 1) === incoming.charCodeAt(incomingEnd - 1)
    ) {
      currentEnd--;
      incomingEnd--;
    }

    view.dispatch({
      changes: { from: start, to: currentEnd, insert: incoming.slice(start, incomingEnd) },
      annotations: External.of(true)
    });
    // An undo, a redo or a replace-all arrives as one coarse change that can swallow the finding marks;
    // the findings of this render were computed against the new text, so they put them back
    if (!readOnly && findingHighlightsRef.current) view.dispatch({ effects: setFindingHighlights.of(findingHighlightsRef.current) });
    // The render that brought this text measured the margin marks against the text before it
    if (onExternalChangeRef.current) onExternalChangeRef.current();
  }, [value]);

  // The findings changed (a run ended, a status, the tab shown or hidden, another finding selected). Typing does
  // not change the version: while the author writes, the marks follow the text through the field's own mapping.
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view || readOnly) return;
    view.dispatch({ effects: setFindingHighlights.of(findingHighlights || null) });
  }, [findingHighlights ? findingHighlights.version : -1]);

  // Vältettävät sanat and the Tarinakansio entries changed (the list was edited, a Näytä toggle): the new
  // lists replace the old ones by an effect. The document, the selection and the scroll stay as they are.
  useLayoutEffect(() => {
    const view = viewRef.current;
    const next = termHighlights || null;
    if (!view || readOnly || next === appliedTermsRef.current) return;
    appliedTermsRef.current = next;
    view.dispatch({ effects: setTermHighlightConfig.of(next) });
  }, [termHighlights]);

  const { paddingTop, paddingBottom, paddingLeft, textAlign, paragraphGap, ...wrapperStyle } = style || {};

  return e('div', {
    className: ['faust-editor-host', className].filter(Boolean).join(' '),
    onMouseUp,
    onKeyUp,
    onClick,
    style: {
      position: 'relative',
      minHeight: 0,
      ...wrapperStyle,
      '--fe-pad-top': paddingTop || '0px',
      '--fe-pad-bottom': paddingBottom || '0px',
      '--fe-pad-left': paddingLeft || '0px',
      '--fe-align': textAlign || 'left',
      '--fe-para-gap': paragraphGap || '0px'
    }
  },
    e('div', { ref: hostRef, style: { position: 'absolute', inset: 0 } })
  );
});
