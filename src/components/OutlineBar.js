/**
 * src/components/OutlineBar.js - the bar of Kirjoita rungosta in the page's bottom dock (long-manuscript stage P8).
 *
 *   OutlineBar({ view, onPlace, onWrite, onShow, onClose })
 *     view     what the run shows for the open chapter (outlineRun.js view()), or null: no bar
 *     onPlace  (place: 'end' | 'cursor') => void: Luvun loppuun / Kohdistimeen
 *     onWrite  () => void: Kirjoita seuraava askel (Yritä uudelleen after a rejected draft)
 *     onShow   () => void: Näytä luonnos: the page goes to the step's draft (it may stand out of sight)
 *     onClose  () => void: the run ends; the outline and a waiting draft stay
 *
 * Three lines: Magnum Opus and the step's number, the step's text (the author's words, serif, at most two
 * lines), and the controls: where the step goes and the command, or what the draft waits for with a way to
 * it (Näytä luonnos). The draft itself has its own buttons in the text (Hylkää, Uusi yritys, Hyväksy); this
 * bar never decides it.
 * Every control keeps the focus in the manuscript (preventDefault on mousedown), so the caret the author
 * placed for Kohdistimeen stays where it is.
 *
 * Bundled with app.js by webpack. Uses the global React like the rest of the app.
 */
import { icons } from './icons.js';
import { IconButton } from './ui.js';
import { OUTLINE_RUN_TEXT } from '../services/story/outlineRun.js';

const { createElement: e } = React;

const keep = (ev) => ev.preventDefault();

export function OutlineBar({ view, onPlace, onWrite, onShow, onClose }) {
  if (!view) return null;
  const busy = view.phase === 'starting' || view.phase === 'writing';
  const places = [
    { value: 'end', label: OUTLINE_RUN_TEXT.end, title: OUTLINE_RUN_TEXT.endTip },
    { value: 'cursor', label: OUTLINE_RUN_TEXT.cursor, title: OUTLINE_RUN_TEXT.cursorTip }
  ];
  const primary = view.primary;

  return e('div', {
    className: 'faust-outlinebar',
    role: 'toolbar',
    'aria-label': OUTLINE_RUN_TEXT.label,
    'aria-busy': busy ? 'true' : undefined,
    'data-phase': view.phase
  },
    e('div', { className: 'faust-outlinebar__head' },
      e('span', { className: 'faust-outlinebar__title' },
        busy ? e('span', { className: 'faust-spinner faust-spinner--sm', 'aria-hidden': 'true' }) : icons.stone({ size: 14, className: 'faust-icon--sigil' }),
        e('span', { className: 'faust-kept-name' }, view.title)),
      e(IconButton, {
        icon: 'close',
        size: 'sm',
        label: OUTLINE_RUN_TEXT.close,
        title: OUTLINE_RUN_TEXT.closeTip,
        onMouseDown: keep,
        onClick: onClose
      })
    ),
    view.step && e('div', { className: 'faust-outlinebar__step', title: view.step.text }, view.step.text),
    view.note && e('div', { className: 'faust-outlinebar__note', role: 'status' }, view.note),
    (view.showPlace || primary || view.show) && e('div', { className: 'faust-outlinebar__controls' },
      view.show && e('button', {
        type: 'button',
        className: 'faust-btn faust-btn--sm faust-btn--quiet',
        title: OUTLINE_RUN_TEXT.showTip,
        onMouseDown: keep,
        onClick: onShow
      }, OUTLINE_RUN_TEXT.show),
      view.showPlace && e('div', { className: 'faust-segmented', role: 'group', 'aria-label': OUTLINE_RUN_TEXT.placeLabel },
        places.map(place => e('button', {
          key: place.value,
          type: 'button',
          className: 'faust-segmented__option',
          'aria-pressed': view.place === place.value,
          title: place.title,
          onMouseDown: keep,
          onClick: () => onPlace(place.value)
        }, place.label))),
      primary && e('span', { title: primary.title || undefined, className: 'faust-outlinebar__go' },
        e('button', {
          type: 'button',
          className: 'faust-btn faust-btn--primary faust-btn--sm',
          disabled: primary.disabled,
          title: primary.title || undefined,
          onMouseDown: keep,
          onClick: onWrite
        }, primary.label))
    )
  );
}
