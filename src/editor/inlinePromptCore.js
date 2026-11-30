/**
 * The inline prompt in the editor (Cmd+K): CodeMirror extension, as a factory
 *
 * CommonJS core. The CodeMirror classes arrive as the argument `cm`, so this
 * file never requires @codemirror/* (a require would put a second copy of the
 * state package into the bundle) and Jest can run it against a real
 * EditorView (test/editor/inlinePrompt.view.test.js). The ESM shell
 * src/editor/inlinePrompt.js imports the classes and calls the factory once.
 *
 * The prompt is a tooltip under the end of its target. It holds no positions:
 * the target is a captured range of the suggestion layer (`rangeId`), read
 * from `suggestionField`. When that range disappears, the prompt closes.
 * It stays off its target while it can: when it opens, the text scrolls to
 * make room under the target's end; when there is still no room it goes above
 * the target's start. A prompt that the room on its side cannot hold (a low
 * window, a target as tall as the text pane, an opened "Mitä malli näkee"
 * list) reaches over the lines next to its anchor by what is missing (lead
 * decision F3, promptLayoutFor): it stays between the window's gutters, its
 * foot in view, and it scrolls inside itself only when the whole height
 * between the gutters cannot hold it.
 *
 * What the author does is reported to the host as intents:
 *   host().handle(intent, view)
 * The host is the quick-edit controller (src/services/ai/quickEdit.js).
 */

// Layout numbers of the placement (px): the space kept between the prompt and the target or the
// window edge, the least height the prompt is ever given (promptLayoutFor), and the height a new
// prompt is expected to have before one was measured (the idle prompt measured 286 to 308 px in
// the app) and at most
const ROOM_GAP = 16;
const MIN_ROOM = 120;
const HEIGHT_ESTIMATE = 300;
const HEIGHT_ESTIMATE_MAX = 480;
// The band at the bottom of the editor pane where the dock shows the suggestion bar and the voice
// bar (.faust-dock: a bar of --h-xl, 40 px, inset by --sp-4, 16 px). The room made for a prompt
// ends above it, so that after a result the bar's buttons are not under the prompt.
const DOCK_BAND = 56;
// The custom property the stylesheet caps the prompt's height with (I-05 block of faust-components.css)
const ROOM_PROPERTY = '--cm-faust-prompt-room';
// The opened "Mitä malli näkee" list (ContextRow) is the one part of the prompt that gives way when
// the prompt does not fit the room on its side (promptLayoutFor below): first its rows go onto one
// line each, then the prompt takes the height it needs over the lines next to its anchor, and only
// a list that still does not fit scrolls inside itself, under a foot that stays where it is.
const LIST_SELECTOR = '.faust-context-row__list';
const LIST_ROOM_PROPERTY = '--cm-faust-prompt-list-room';
const LIST_CAPPED_ATTRIBUTE = 'data-list-capped';
// One-line rows (the stylesheet lays them out; the attribute stands on the prompt)
const LIST_COMPACT_ATTRIBUTE = 'data-list-compact';
const LIST_MIN = 96;
// What the prompt's top is moved by between a change made here and CodeMirror's next placement
// (the stylesheet's margin-top). CodeMirror moves a tooltip only when it measures, at the earliest
// in the next frame; until then this margin holds the prompt where CodeMirror will put it.
const BRIDGE_PROPERTY = '--cm-faust-prompt-bridge';

// The prompt's width as the theme below sets it (min(520px, 90vw)): what promptSpace makes room for
const PROMPT_WIDTH = 520;
const PROMPT_WIDTH_VW = 0.9;

/**
 * The room CodeMirror places the prompt in (FaustEditor.js's tooltipSpace). Pure; px.
 *
 * The window less a gutter of ROOM_GAP at every edge (lead, final pass: I-05 live-14), and from side to side the
 * editor pane that holds the text: opened at a caret near a line's end at 1400 × 900 the write prompt lay over the
 * Liminal Engine panel beside the pane (the final review, S2-12). The rule of ui.js Popover's withinRef: the pane is
 * the prompt's room when it holds the prompt with its gutters. A narrower pane: the room starts at the pane's left
 * gutter (CodeMirror puts a tooltip wider than its room at the room's left), so the prompt reaches past the pane on its
 * right side only, by what the pane lacks, and never past the window's gutter. Up and down the window stays the room
 * (the prompt's own height is fitted in it, positioned() below). The caret is always inside the pane's gutter: the
 * text column keeps --page-gutter (40 px at least) from the pane's edges, so CodeMirror never hides the prompt as
 * outside its room.
 * @param {{ width: number, height: number, column?: {left: number, right: number}|null, promptWidth?: number, gutter?: number }} m
 *   width, height: the window's client size; column: the editor pane's rectangle, or null (the window is the room)
 * @returns {{ top: number, left: number, right: number, bottom: number }}
 */
function promptSpace({ width, height, column = null, promptWidth, gutter = ROOM_GAP } = {}) {
  const space = { top: gutter, left: gutter, right: width - gutter, bottom: height - gutter };
  const pane = column && Number.isFinite(column.left) && Number.isFinite(column.right) && column.right > column.left ? column : null;
  if (!pane) return space;
  const wide = Number.isFinite(promptWidth) && promptWidth > 0 ? promptWidth : Math.min(PROMPT_WIDTH, PROMPT_WIDTH_VW * width);
  const left = Math.max(space.left, pane.left + gutter);
  const right = Math.min(space.right, pane.right - gutter);
  if (right - left >= wide) return { ...space, left, right };
  return { ...space, left: Math.max(space.left, Math.min(left, space.right - wide)), right: Math.max(right, left) };
}

/**
 * The layout of the prompt in the room it has (lead decision F3). Pure; px.
 *
 * A prompt that fits the room on its side stands there, as high as it is. One that does not takes
 * the height it needs, at most `fullRoom` (the height between the window's gutters), and reaches
 * over the lines next to its anchor by `shift`: what its side cannot hold. So its far end stays
 * where the side's room ends, also when that room is a few pixels or none (a target as tall as the
 * text pane ends at the pane's lower edge). The prompt is never given less than MIN_ROOM, and the
 * pixels its side lacks for that go into the shift as well.
 *
 * With an open "Mitä malli näkee" list, in this order:
 *   1. the two-line rows, when the whole prompt fits the room on its side: nothing else changes;
 *   2. the rows on one line each, when that fits the room on its side;
 *   3. the one-line rows in a prompt as high as it needs, over its anchor as above;
 *   4. only a list that does not fit even so is capped, and scrolls inside itself.
 * The list never gets less than LIST_MIN; only a window that cannot hold the other rows and that
 * much (lower than the application's smallest) leaves the prompt to scroll as a whole.
 * @param {{ sideRoom: number, fullRoom: number, others: number, border?: number, twoLine?: number, oneLine?: number }} m
 *   sideRoom: the room between the anchor and the gutter on the prompt's side (it may be negative);
 *   others: the height of everything in the prompt but the list (padding included); border: the
 *   prompt's two edges; twoLine / oneLine: the height of the whole list in each form, both left
 *   out when no list is open
 * @returns {{ compact: boolean, room: number, shift: number, listRoom: number|null, capped: boolean }}
 *   room: the prompt's greatest height; shift: how far it reaches past its side's room, over the
 *   anchor; listRoom: null without a list
 */
function promptLayoutFor({ sideRoom, fullRoom, others, border = 0, twoLine, oneLine }) {
  const side = Number.isFinite(sideRoom) ? Math.floor(sideRoom) : MIN_ROOM;
  const full = Math.max(MIN_ROOM, side, Number.isFinite(fullRoom) ? Math.floor(fullRoom) : side);
  const rest = Math.max(0, Number.isFinite(others) ? others : 0) + border;
  // A prompt that wants `wanted` px: its side's room when that holds it, else what it wants, within
  // the least and the whole height. One pixel more than the rows measure, so a height the browser
  // rounded down never makes a scroller.
  const roomFor = (wanted) => Math.max(MIN_ROOM, Math.min(full, Math.max(side, Math.ceil(wanted) + 1)));
  const over = (room) => Math.max(0, room - side);

  if (twoLine === undefined && oneLine === undefined) {
    const room = rest <= side ? Math.max(MIN_ROOM, side) : roomFor(rest);
    return { compact: false, room, shift: over(room), listRoom: null, capped: false };
  }

  const fits = (list) => Number.isFinite(list) && rest + list <= side;
  if (fits(twoLine)) return { compact: false, room: side, shift: 0, listRoom: side - rest, capped: false };
  if (fits(oneLine)) return { compact: true, room: side, shift: 0, listRoom: side - rest, capped: false };
  const room = Number.isFinite(oneLine) ? roomFor(rest + oneLine) : full;
  const listRoom = Math.max(LIST_MIN, room - rest);
  return { compact: true, room, shift: over(room), listRoom, capped: !(oneLine <= listRoom + 1) };
}

// Sets or removes one attribute or style property, only when it changes
function setFlag(dom, name, on) {
  if (dom.hasAttribute(name) !== on) dom.toggleAttribute(name, on);
}

function setPx(dom, name, px) {
  const value = px === null ? '' : `${px}px`;
  if (dom.style.getPropertyValue(name) === value) return;
  if (value) dom.style.setProperty(name, value);
  else dom.style.removeProperty(name);
}

/**
 * What the prompt's rows measure, or null when no list is open. Reads the layout. The list's two
 * forms are both measured (the attribute is switched for the reading), except when the two-line
 * list is whole now and fits `sideRoom`: then nothing is switched, and `oneLine` is not needed.
 * Leaves the attributes as they were; the caller writes the layout it decides on.
 */
function measureList(dom, sideRoom) {
  const list = dom && typeof dom.querySelector === 'function' ? dom.querySelector(LIST_SELECTOR) : null;
  if (!list) return null;
  const border = dom.offsetHeight - dom.clientHeight;
  const compact = dom.hasAttribute(LIST_COMPACT_ATTRIBUTE);
  const capped = dom.hasAttribute(LIST_CAPPED_ATTRIBUTE);
  const others = () => Math.max(0, dom.scrollHeight - list.clientHeight);
  if (!compact && !capped) {
    const m = { others: others(), border, twoLine: list.scrollHeight, oneLine: NaN };
    if (m.others + border + m.twoLine <= sideRoom) return m;
  }
  // A capped list carries a foot padding under its fade: measured without it
  setFlag(dom, LIST_CAPPED_ATTRIBUTE, false);
  setFlag(dom, LIST_COMPACT_ATTRIBUTE, false);
  const twoLine = list.scrollHeight;
  setFlag(dom, LIST_COMPACT_ATTRIBUTE, true);
  const m = { others: others(), border, twoLine, oneLine: list.scrollHeight };
  setFlag(dom, LIST_COMPACT_ATTRIBUTE, compact);
  setFlag(dom, LIST_CAPPED_ATTRIBUTE, capped);
  return m;
}

/**
 * Lays the prompt out in the room it has and writes that on it: its greatest height, and for an
 * open list its form, its room and whether it is capped. Returns how far the prompt reaches over
 * its anchor (0 when the room on its side holds it).
 */
function fitPrompt(dom, { sideRoom, fullRoom }) {
  // A prompt that is capped now (its rows grew since it was laid out) scrolls inside itself, and its
  // scroller's bar narrows the rows: the quick actions wrap onto a second line, 28px more. The rows
  // are measured without the cap, which is put back for setPx to compare with.
  const cap = dom.scrollHeight > dom.clientHeight ? dom.style.getPropertyValue(ROOM_PROPERTY) : '';
  if (cap) dom.style.removeProperty(ROOM_PROPERTY);
  // Without a list the prompt's rows are its whole content
  const m = measureList(dom, sideRoom) || { others: dom.scrollHeight, border: dom.offsetHeight - dom.clientHeight };
  if (cap) dom.style.setProperty(ROOM_PROPERTY, cap);
  const layout = promptLayoutFor({ sideRoom, fullRoom, ...m });
  setPx(dom, ROOM_PROPERTY, layout.room);
  setPx(dom, LIST_ROOM_PROPERTY, layout.listRoom);
  setFlag(dom, LIST_COMPACT_ATTRIBUTE, layout.compact);
  setFlag(dom, LIST_CAPPED_ATTRIBUTE, layout.capped);
  return layout.shift;
}

// What a capped list hides: the prompt's natural height is that much more than what is drawn
function hiddenListHeight(dom) {
  const list = dom && typeof dom.querySelector === 'function' ? dom.querySelector(LIST_SELECTOR) : null;
  return list ? Math.max(0, list.scrollHeight - list.clientHeight) : 0;
}

/**
 * How far to scroll the text so that a prompt of `height` fits under the target's end:
 * never further than the text can scroll, nor so far that the target's start leaves the view.
 * Pure; all values are screen pixels. Returns 0 when there is room already or none can be made.
 * @param {{ endBottom: number, startTop: number, visibleTop: number, visibleBottom: number,
 *           height: number, maxScroll: number, gap?: number }} m
 */
function scrollForRoom({ endBottom, startTop, visibleTop, visibleBottom, height, maxScroll, gap = ROOM_GAP }) {
  const need = endBottom + gap + height - visibleBottom;
  if (!(need > 0)) return 0;
  const keepStart = startTop - (visibleTop + gap);
  const delta = Math.floor(Math.min(need, maxScroll, keepStart));
  return Number.isFinite(delta) && delta > 0 ? delta : 0;
}

/**
 * @param {{ StateField, StateEffect, EditorView, Decoration, showTooltip, ViewPlugin }} cm
 * @param {{ suggestionField: object, createPromptView?: Function }} options
 */
function createInlinePromptKit(cm, options = {}) {
  const { StateField, StateEffect, EditorView, showTooltip, ViewPlugin } = cm;
  const { suggestionField } = options;
  const createPromptView = options.createPromptView || require('./inlinePromptView.js').createPromptView;

  if (!suggestionField) throw new TypeError('createInlinePromptKit: suggestionField is required');

  const setPrompt = StateEffect.define();   // { mode, rangeId, ui } opens or replaces, null closes
  const setUi = StateEffect.define();       // a new PromptState for the open prompt

  /** The captured range of the suggestion layer, or null when it is gone. */
  function rangeOf(state, rangeId) {
    const suggestions = state.field(suggestionField, false);
    const ranges = suggestions && Array.isArray(suggestions.ranges) ? suggestions.ranges : [];
    return ranges.find((range) => range.id === rangeId) || null;
  }

  const promptField = StateField.define({
    create: () => null,
    update(value, tr) {
      let next = value;
      for (const effect of tr.effects) {
        if (effect.is(setPrompt)) next = effect.value;
        else if (effect.is(setUi) && next) next = { ...next, ui: effect.value };
      }
      if (next) {
        // The target was deleted or released: nothing is left to edit
        const range = rangeOf(tr.state, next.rangeId);
        if (!range || (next.mode === 'edit' && range.from === range.to)) next = null;
      }
      return next;
    }
  });

  // The open prompt of each editor: its DOM view, for focus and for closing
  const live = new WeakMap();

  // The height the next prompt is expected to have (positioned() keeps it current)
  let expectedHeight = HEIGHT_ESTIMATE;

  /**
   * The prompt's anchor on screen: the target from the top of its first line to the bottom of
   * its last. Below, the prompt hangs under the target's end; when CodeMirror flips it above,
   * it stands over the target's start, so a wrapped target is never covered. A caret anchor
   * (write mode) and a start out of the rendered text give the end's own rectangle.
   */
  function spanRect(view, range, pos) {
    const span = !!range && range.from < range.to;
    const end = (span && view.coordsAtPos(pos, -1)) || view.coordsAtPos(pos, 1);
    if (!end || !span) return end;
    const start = view.coordsAtPos(range.from, 1);
    if (!start || !(start.top < end.top)) return end;
    return { left: end.left, right: end.right, top: start.top, bottom: end.bottom };
  }

  function anchorRect(view, pos) {
    const value = view.state.field(promptField, false);
    return spanRect(view, value ? rangeOf(view.state, value.rangeId) : null, pos);
  }

  /**
   * Room under the target for a prompt that is about to open, when the text can scroll that far
   * (never so far that the target's start leaves the view). Done before the prompt exists:
   * CodeMirror places a new tooltip before it applies a scroll of the same transaction, and then
   * keeps the side it chose, so a scroll made afterwards would leave the prompt above.
   */
  // How far the text should scroll for a prompt of `height` under the range (reads the layout)
  function roomDelta(view, range, height) {
    const rect = spanRect(view, range, range.to);
    if (!rect) return 0;
    const scroller = view.scrollDOM;
    const box = scroller.getBoundingClientRect();
    const win = view.dom.ownerDocument.defaultView;
    return scrollForRoom({
      endBottom: rect.bottom,
      startTop: rect.top,
      visibleTop: box.top,
      visibleBottom: (win && win.innerHeight ? Math.min(box.bottom, win.innerHeight) : box.bottom) - DOCK_BAND,
      height,
      maxScroll: scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop
    });
  }

  function makeRoom(view, range) {
    try {
      const delta = roomDelta(view, range, expectedHeight);
      if (delta > 0) view.scrollDOM.scrollTop += delta;
    } catch (error) {
      // The layout cannot be read now (inside an update): the prompt goes where there is room
    }
  }

  const hostOf = (host) => {
    const target = typeof host === 'function' ? host() : null;
    return target && typeof target.handle === 'function' ? target : null;
  };

  // Role tokens only (styles/faust-tokens.css): no colour, no font name, no pixel font size.
  // The binding block of styles/faust-components.css outranks these rules; layout numbers stay here.
  const theme = EditorView.theme({
    '.cm-tooltip.cm-faust-prompt': {
      width: 'min(520px, 90vw)',
      boxSizing: 'border-box',
      padding: '10px 12px',
      background: 'var(--surface-raised)',
      color: 'var(--text)',
      border: '1px solid var(--border)',
      borderRadius: '4px',
      font: 'var(--type-meta)',
      outline: 'none'
    },
    '.cm-faust-prompt [hidden]': { display: 'none !important' },
    '.cm-faust-prompt.cm-faust-prompt-busy': { borderColor: 'var(--accent-line)' },
    '.cm-faust-prompt-field': {
      display: 'block',
      width: '100%',
      boxSizing: 'border-box',
      margin: '6px 0',
      padding: '6px 8px',
      resize: 'none',
      background: 'transparent',
      color: 'var(--text)',
      border: '1px solid var(--border)',
      borderRadius: '3px',
      font: 'var(--type-input)'
    },
    '.cm-faust-prompt-field:focus': { outline: 'none', borderColor: 'var(--accent-line)' },
    '.cm-faust-prompt-field[aria-invalid="true"]': { borderColor: 'var(--error)' },
    '.cm-faust-prompt-field::placeholder': { color: 'var(--text-3)' },
    // The prompt's own controls; the context row in its slot keeps the look of its component classes
    '.cm-faust-prompt button:not(:where(.cm-faust-prompt-context *)), .cm-faust-prompt select:not(:where(.cm-faust-prompt-context *)), .cm-faust-prompt input:not(:where(.cm-faust-prompt-context *))': {
      font: 'inherit',
      color: 'var(--text)',
      background: 'transparent',
      border: '1px solid var(--border)',
      borderRadius: '3px',
      padding: '3px 8px'
    },
    '.cm-faust-prompt button:not(:where(.cm-faust-prompt-context *))': { cursor: 'pointer' },
    '.cm-faust-prompt button:not(:where(.cm-faust-prompt-context *)):hover': { borderColor: 'var(--accent-line)' },
    '.cm-faust-prompt button:not(:where(.cm-faust-prompt-context *)):disabled': { color: 'var(--text-3)', cursor: 'default', borderColor: 'var(--border)' },
    '.cm-faust-prompt button.cm-faust-prompt-primary': { borderColor: 'var(--accent-line)', color: 'var(--accent-text)' },
    '.cm-faust-prompt button.cm-faust-prompt-link': {
      border: 'none',
      padding: '0',
      color: 'var(--text-2)',
      textDecoration: 'underline'
    },
    '.cm-faust-prompt-chips, .cm-faust-prompt-saved, .cm-faust-prompt-actions, .cm-faust-prompt-attempts, .cm-faust-prompt-picker': {
      display: 'flex',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: '6px',
      margin: '6px 0'
    },
    // Hylkää muutokset · Hyväksy muutokset: one group at the end of the row, also when it wraps
    '.cm-faust-prompt-decide': { display: 'inline-flex', gap: '6px', marginLeft: 'auto' },
    '.cm-faust-prompt-own': { display: 'inline-flex', gap: '2px' },
    '.cm-faust-prompt-caption, .cm-faust-prompt-keys, .cm-faust-prompt-hint, .cm-faust-prompt-model': { color: 'var(--text-3)' },
    '.cm-faust-prompt-length, .cm-faust-prompt-picker label': { display: 'inline-flex', alignItems: 'center', gap: '6px' },
    '.cm-faust-prompt-summary, .cm-faust-prompt-instruction': { color: 'var(--text-2)' },
    '.cm-faust-prompt-note, .cm-faust-prompt-status': { color: 'var(--text-2)', margin: '4px 0' },
    '.cm-faust-prompt-error, .cm-faust-prompt-blocked': { color: 'var(--error)', margin: '4px 0' },
    '.cm-faust-prompt-preview, .cm-faust-prompt-detail': {
      maxHeight: '9em',
      overflow: 'auto',
      whiteSpace: 'pre-wrap',
      margin: '6px 0',
      padding: '6px 8px',
      color: 'var(--text-2)',
      border: '1px solid var(--border)',
      borderRadius: '3px',
      font: 'var(--type-serif)'
    },
    // The foot is a grid of fixed places: the model at the left of the first row (cut with an
    // ellipsis only when it would push the button), the button at that row's right end in every
    // phase, the key hint under it. As a wrapping row the button changed place with the length of
    // the model's name, and stood before the hint when there was no model line.
    '.cm-faust-prompt-foot': {
      display: 'grid',
      gridTemplateColumns: 'minmax(0, 1fr) auto',
      alignItems: 'center',
      gap: '4px 8px',
      marginTop: '6px'
    },
    '.cm-faust-prompt-foot .cm-faust-prompt-model': {
      gridColumn: '1', gridRow: '1', minWidth: '0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'
    },
    '.cm-faust-prompt-foot button': { gridColumn: '2', gridRow: '1', justifySelf: 'end' },
    '.cm-faust-prompt-foot .cm-faust-prompt-keys': { gridColumn: '1 / -1', gridRow: '2', textAlign: 'right' }
  });

  /**
   * The extension. `host` is a function, so the editor can be created before
   * the controller exists and always reaches the current one.
   * @param {{ host: () => ({ handle(intent: object, view: object): void } | null) }} config
   */
  function inlinePrompt(config = {}) {
    const { host } = config;
    // A host error must not reach CodeMirror: thrown from the tooltip's update
    // or destroy it crashes the tooltip plugin, and no prompt is drawn again
    const send = (view, intent) => {
      try {
        const target = hostOf(host);
        if (target) target.handle(intent, view);
      } catch (error) {
        console.error('Inline prompt: the host failed on', intent && intent.type, error);
      }
    };

    // One function per extension instance: CodeMirror keeps the same tooltip
    // DOM for as long as the tooltip's `create` stays the same, also when the
    // target moves.
    const create = (view) => {
      const doc = view.dom.ownerDocument;
      const promptView = createPromptView(doc, { onIntent: (intent) => send(view, intent) });
      let shown = null;
      let tickTimer = null;

      const draw = (ui) => {
        if (!ui || ui === shown) return;
        shown = ui;
        promptView.render(ui);
        promptView.dom.classList.toggle('cm-faust-prompt-busy', ui.phase === 'sending');
      };

      const entry = { promptView, closing: false };
      live.set(view, entry);
      const first = view.state.field(promptField, false);
      draw(first && first.ui);

      // A result makes the prompt and its target taller (the marks of the suggestions) and brings
      // the suggestion bar into the dock: a prompt below its target gets the room again, by the
      // same rule as when it opened. Above the target it stays where it is.
      let lastPhase = first && first.ui ? first.ui.phase : null;
      const roomKey = {};
      const roomAgain = () => view.requestMeasure({
        key: roomKey,
        read(current) {
          const value = current.state.field(promptField, false);
          const range = value ? rangeOf(current.state, value.rangeId) : null;
          if (!range || !promptView.dom.isConnected || promptView.dom.classList.contains('cm-tooltip-above')) return 0;
          // The whole content, also the part a capped prompt or its capped list scrolls inside itself
          const dom = promptView.dom;
          return roomDelta(current, range, Math.max(dom.getBoundingClientRect().height, dom.scrollHeight || 0) + hiddenListHeight(dom));
        },
        write(delta, current) {
          if (delta > 0) current.scrollDOM.scrollTop += delta;
        }
      });

      // Where CodeMirror last placed the prompt: the tooltip space, the side, the prompt's top as
      // CodeMirror wrote it, and the anchor's edge on the prompt's side
      let placed = null;

      /**
       * Lays the prompt out in the room it has (fitPrompt) and puts it there. A prompt that needs
       * more than its side's room reaches over its anchor, with or without an open list: CodeMirror
       * gets that as the tooltip's offset (so it keeps the prompt on its side and places it there
       * from then on), and the bridge margin holds the prompt in that place until CodeMirror has
       * placed it again. The side's room is taken as it is, also when it is next to nothing.
       */
      const place = () => {
        const dom = promptView.dom;
        if (!placed || !dom.isConnected) return;
        const { space, above, edge, top } = placed;
        const sideRoom = Math.floor(above ? edge - space.top - ROOM_GAP : space.bottom - edge - ROOM_GAP);
        // The ends the prompt keeps on either side: the gutter of the tooltip space and the gap
        const fullRoom = Math.floor(space.bottom - space.top - 2 * ROOM_GAP);
        const shift = fitPrompt(dom, { sideRoom, fullRoom });
        // Added to the anchor's edge by CodeMirror on either side: a negative y is towards the anchor
        tip.offset = { x: 0, y: shift > 0 ? -shift : 0 };
        const wanted = above ? edge + shift - dom.getBoundingClientRect().height : edge - shift;
        const bridge = Math.round(wanted - top);
        setPx(dom, BRIDGE_PROPERTY, Number.isFinite(bridge) && bridge !== 0 ? bridge : null);
      };

      // The "Mitä malli näkee" row changes height when the author opens or closes its list (Muuta,
      // Valmis). An opened list: first the text gives the prompt room for the whole two-line list, as
      // far as it can scroll (a prompt below its target; the same rule as when it opened), then the
      // prompt is laid out in the room it has, at once: the scroll and the layout show in one frame.
      const slotResized = () => {
        const dom = promptView.dom;
        if (!dom.isConnected) return;
        const rows = measureList(dom, Infinity);
        if (!rows) {
          roomAgain();
          place();
          return;
        }
        if (!dom.classList.contains('cm-tooltip-above')) {
          let delta = 0;
          try {
            const value = view.state.field(promptField, false);
            const range = value ? rangeOf(view.state, value.rangeId) : null;
            // Reading the layout may let CodeMirror finish a pending measure, which places the prompt
            if (range) delta = roomDelta(view, range, rows.others + rows.border + rows.twoLine);
          } catch (error) {
            // The layout cannot be read now: the prompt is laid out in the room it has
          }
          if (delta > 0 && placed && !placed.above) {
            const scroller = view.scrollDOM;
            const before = scroller.scrollTop;
            scroller.scrollTop = before + delta;
            // The anchor went up with the text; CodeMirror places the prompt by it in the next frame
            placed.edge -= scroller.scrollTop - before;
          }
        }
        place();
      };
      const ownerWindow = doc.defaultView;
      const slotWatch = ownerWindow && typeof ownerWindow.ResizeObserver === 'function' && promptView.contextSlot
        ? new ownerWindow.ResizeObserver(slotResized)
        : null;
      if (slotWatch) slotWatch.observe(promptView.contextSlot);

      const tip = {
        dom: promptView.dom,
        resize: false,
        overlap: true,
        // How far the prompt stands from its anchor's edge (CodeMirror reads it when it places the prompt)
        offset: { x: 0, y: 0 },
        // Once, when the prompt opens: the author starts typing the instruction
        mount() {
          promptView.focus();
        },
        getCoords: (pos) => anchorRect(view, pos),
        // After CodeMirror has placed it (below, or flipped above): the prompt is laid out in the
        // room it has (promptLayoutFor), so it never runs past the window and its controls stay
        // reachable
        positioned(space) {
          const dom = promptView.dom;
          if (!dom.isConnected || !space) return;
          const rect = dom.getBoundingClientRect();
          const above = dom.classList.contains('cm-tooltip-above');
          // CodeMirror's own top is the rectangle's less the bridge; the anchor's edge is where the
          // prompt would stand without its offset
          const bridge = parseFloat(dom.style.getPropertyValue(BRIDGE_PROPERTY)) || 0;
          const shift = -tip.offset.y || 0;
          placed = { space, above, top: rect.top - bridge, edge: above ? rect.bottom - bridge - shift : rect.top - bridge + shift };
          place();
          // The whole content, also the part scrolled inside a capped prompt
          const natural = Math.max(rect.height, dom.scrollHeight || 0);
          if (natural > 0) expectedHeight = Math.min(HEIGHT_ESTIMATE_MAX, Math.round(natural));
        },
        update(update) {
          const value = update.state.field(promptField, false);
          if (!value) return;
          draw(value.ui);
          const phase = value.ui ? value.ui.phase : null;
          if (phase === 'result' && lastPhase !== 'result') roomAgain();
          lastPhase = phase;
          // The controller closes the prompt when the last suggestion of the
          // attempt is decided. It may dispatch, and a view cannot be
          // dispatched to during its own update: ask after it.
          if (value.ui && value.ui.phase === 'result' && update.transactions.length > 0 && tickTimer === null) {
            tickTimer = setTimeout(() => {
              tickTimer = null;
              if (live.get(view) === entry && view.state.field(promptField, false)) send(view, { type: 'tick' });
            }, 0);
          }
        },
        destroy() {
          if (slotWatch) slotWatch.disconnect();
          if (tickTimer !== null) clearTimeout(tickTimer);
          tickTimer = null;
          const hadFocus = entry.focused === true;
          if (live.get(view) === entry) live.delete(view);
          promptView.destroy();
          send(view, { type: 'prompt-closed' });
          // Closed because its target was deleted, while the author was in the
          // field: the removed field leaves the focus on <body>, where no
          // editor key works. closePrompt handles its own case.
          if (hadFocus && !entry.closing && !entry.viewGone) {
            setTimeout(() => {
              if (entry.viewGone || !view.dom.isConnected) return;
              const active = doc.activeElement;
              if (!active || active === doc.body) view.focus();
            }, 0);
          }
        }
      };
      return tip;
    };

    const tooltip = showTooltip.compute([promptField, suggestionField], (state) => {
      const value = state.field(promptField, false);
      if (!value) return null;
      const range = rangeOf(state, value.rangeId);
      if (!range) return null;
      return { pos: range.to, above: false, strictSide: false, arrow: false, create };
    });

    const handlers = EditorView.domEventHandlers({
      // Escape with the focus in the manuscript. It never accepts or rejects anything.
      keydown(event, view) {
        if (event.key !== 'Escape') return false;
        const value = view.state.field(promptField, false);
        if (value) {
          event.stopPropagation();
          send(view, value.ui && value.ui.phase === 'sending' ? { type: 'cancel' } : { type: 'close', reason: 'escape' });
          return true;
        }
        const facade = view.scrollDOM;
        const block = facade && typeof facade.getInsertBlock === 'function' ? facade.getInsertBlock() : null;
        if (block && block.status === 'streaming') {
          // Stopped here, or the same key press would also close the Find bar
          event.stopPropagation();
          send(view, { type: 'block-stop' });
          return true;
        }
        return false;
      },
      // The native menu still opens (false); the host only learns where it was asked for.
      // The DOM selection is read, because macOS selects the word under the
      // pointer on a right click and the editor state learns that a task later.
      contextmenu(event, view) {
        const root = view.dom.ownerDocument;
        const selection = root.getSelection ? root.getSelection() : null;
        const hasSelection = !!(selection && !selection.isCollapsed &&
          view.contentDOM.contains(selection.anchorNode) && view.contentDOM.contains(selection.focusNode));
        send(view, { type: 'contextmenu', x: event.clientX, y: event.clientY, hasSelection });
        return false;
      }
    });

    const lifecycle = ViewPlugin.fromClass(class {
      constructor(view) {
        this.view = view;
        // A view may not be dispatched to from a plugin constructor
        this.timer = setTimeout(() => {
          this.timer = null;
          send(view, { type: 'view-ready' });
        }, 0);
      }

      update(update) {
        // Runs while the prompt's DOM is still in the document or just removed:
        // remember whether the author was typing in it
        const entry = live.get(this.view);
        if (entry) {
          const active = update.view.dom.ownerDocument.activeElement;
          entry.focused = !!active && entry.promptView.dom.contains(active);
        }
      }

      destroy() {
        if (this.timer !== null) clearTimeout(this.timer);
        this.timer = null;
        const entry = live.get(this.view);
        if (entry) entry.viewGone = true;
        send(this.view, { type: 'view-destroyed' });
      }
    });

    // The lifecycle plugin comes first, so its update runs before the tooltip plugin removes the DOM
    return [promptField, lifecycle, tooltip, handlers, theme];
  }

  /**
   * Open the prompt on a captured range, or replace the one that is open.
   * @returns {boolean} false when the range does not exist (or is empty in edit mode)
   */
  function openPrompt(view, { mode, rangeId, ui } = {}) {
    const range = rangeOf(view.state, rangeId);
    const kind = mode === 'write' ? 'write' : 'edit';
    if (!range || (kind === 'edit' && range.from === range.to)) return false;
    // A new prompt: room under the target first. The same prompt on a new range stays where it is.
    if (!view.state.field(promptField, false)) makeRoom(view, range);
    view.dispatch({
      effects: [
        setPrompt.of({ mode: kind, rangeId, ui }),
        // The target's end in view (it is when the author has just selected it)
        EditorView.scrollIntoView(range.to, { y: 'nearest', yMargin: ROOM_GAP })
      ]
    });
    return true;
  }

  /** Show a new PromptState. Does nothing when no prompt is open. */
  function updatePrompt(view, ui) {
    if (!view.state.field(promptField, false)) return false;
    view.dispatch({ effects: setUi.of(ui) });
    return true;
  }

  /**
   * Close the prompt. `restore`: 'selection' selects the target again,
   * 'cursor' puts the caret at its end, 'none' leaves the selection.
   * When the focus was inside the prompt it goes back to the manuscript, in
   * all three modes: the removed tooltip would leave it on <body>, and then
   * no key bound on the editor works until the author clicks in the text.
   */
  function closePrompt(view, { restore = 'none' } = {}) {
    const value = view.state.field(promptField, false);
    if (!value) return false;

    const entry = live.get(view);
    const active = view.dom.ownerDocument.activeElement;
    const hadFocus = !!(entry && active && entry.promptView.dom.contains(active));
    if (entry) entry.closing = true;

    const range = rangeOf(view.state, value.rangeId);
    const spec = { effects: setPrompt.of(null) };
    if (range && restore === 'selection') spec.selection = { anchor: range.from, head: range.to };
    else if (range && restore === 'cursor') spec.selection = { anchor: range.to };
    view.dispatch(spec);

    if (hadFocus) view.focus();
    return true;
  }

  /** The open prompt with the current position of its target, or null. */
  function getPrompt(view) {
    const value = view.state.field(promptField, false);
    if (!value) return null;
    const range = rangeOf(view.state, value.rangeId);
    if (!range) return null;
    return { mode: value.mode, rangeId: value.rangeId, from: range.from, to: range.to, ui: value.ui };
  }

  /** Put the focus into the prompt's field. False when no prompt is open. */
  function focusPrompt(view) {
    const entry = live.get(view);
    if (!entry || !view.state.field(promptField, false)) return false;
    entry.promptView.focus();
    return true;
  }

  return { inlinePrompt, openPrompt, updatePrompt, closePrompt, getPrompt, focusPrompt };
}

module.exports = { createInlinePromptKit, scrollForRoom, promptLayoutFor, promptSpace };
