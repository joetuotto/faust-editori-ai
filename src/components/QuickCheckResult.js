/**
 * src/components/QuickCheckResult.js - what Pika-arvio found, in the result popover under its sigil
 * (long-manuscript stage P3).
 *
 *   QuickCheckResult({ findings, warning, onShow, onOpenReview })
 *     findings        the open findings of the check `quick` in the open chapter, in the order of the text
 *                     (reviewController.listFor)
 *     warning         a sentence when part of the chapter was not read (chapterReview.quickReport), or null
 *     onShow(id)      Näytä tekstissä: the app opens Tarkistus and shows the finding at its quote
 *     onOpenReview()  Avaa Tarkistus: the same list with its statuses
 *
 * Pika-arvio gives no score. Each finding is the quote, what is wrong with it, and a link to the place;
 * a finding whose quote was not found in the text says so instead of offering the link. A run that found
 * nothing says Ei havaintoja: that is a result, not a failure. The same findings are in Tarkistus, where
 * the author marks them done.
 *
 * Classes of styles/faust-components.css; style objects hold layout only. A press on a link keeps the
 * editor's selection (mousedown is not let through).
 *
 * Bundled with app.js by webpack. Uses the global React like the rest of the app.
 */
import { Callout } from './ui.js';
// A quote as a card of Tarkistus shows it: the author's notes and the text's own markers left out
import { shownQuote } from './ReviewPanel.js';
import { REVIEW_TEXT } from '../services/review/chapterReview.js';
// and between its quotation marks, unless the quote has its own (the final review, S3-F12)
import { cardQuote } from '../services/review/findings.js';

const { createElement: e } = React;

// A quote of at most 25 words is shown whole; a model that quoted a whole paragraph gets it cut
const QUOTE_MAX = 320;
const column = (gap) => ({ display: 'flex', flexDirection: 'column', gap });
const keepEditor = (ev) => ev.preventDefault();

export function QuickCheckResult({ findings, warning, onShow, onOpenReview }) {
  const list = Array.isArray(findings) ? findings : [];

  const body = list.length === 0
    ? e('div', { style: column('var(--sp-1)') },
        e('div', { className: 'faust-ui' }, REVIEW_TEXT.quickNone),
        // After a run that was cut short, "found nothing" is not a claim about the whole chapter
        !warning && e('div', { className: 'faust-meta' }, REVIEW_TEXT.quickNoneHint))
    : e('ol', { className: 'faust-quick-result', style: { ...column('var(--sp-4)'), margin: 0, padding: 0, listStyle: 'none' } },
        list.map((finding) => {
          const quote = shownQuote(finding.quote, QUOTE_MAX);
          return e('li', { key: finding.id, 'data-id': finding.id, style: column('var(--sp-1)') },
            e('div', { className: 'faust-finding__quote', style: { overflowWrap: 'anywhere' } }, quote ? cardQuote(quote) : REVIEW_TEXT.noQuote),
            finding.note && e('div', { className: 'faust-finding__note' }, finding.note),
            e('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--sp-2)' } },
              finding.located
                ? e('button', { type: 'button', className: 'faust-link', onMouseDown: keepEditor, onClick: () => onShow(finding.id) }, REVIEW_TEXT.showInText)
                : e('span', { className: 'faust-chip faust-chip--plain', title: REVIEW_TEXT.unlocatedTip }, REVIEW_TEXT.unlocated),
              finding.located && finding.approx && e('span', { className: 'faust-chip faust-chip--plain', title: REVIEW_TEXT.approxTip }, REVIEW_TEXT.approx)));
        }));

  return e('div', { className: 'faust-result', style: { gap: 'var(--sp-3)', padding: '0 var(--sp-2) var(--sp-2)' } },
    warning && e(Callout, { role: 'warning' }, warning),
    body,
    e('div', { className: 'faust-meta', style: { display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: 'var(--sp-1) var(--sp-2)' } },
      list.length > 0 && e('span', null, REVIEW_TEXT.quickPlace),
      e('button', { type: 'button', className: 'faust-link', onMouseDown: keepEditor, onClick: onOpenReview }, REVIEW_TEXT.openReview)));
}
