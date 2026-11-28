/**
 * src/components/ChapterReviewBadge.js - what stands where a chapter's score used to
 * (long-manuscript stage P3).
 *
 *   ChapterReviewBadge({ chapter, onOpen, tempo })
 *       The card's foot and the meta row under the chapter's title. While the chapter holds a score of
 *       the old analyses and the new Pika-arvio has not run on it: `Vanha arvio 7,5/10`, muted, with a
 *       tooltip that says why it is old. Otherwise the number of the chapter's open findings as a link
 *       (`3 havaintoa`, `Ei havaintoja`) that opens Tarkistus through onOpen(chapterId), or nothing when
 *       the chapter was never checked. When another check has read a chapter that still shows its old
 *       score (Analysoi luku), the link stands after the old score. tempo false leaves the old tempo
 *       word out (the card).
 *   OldAdviceSection({ chapter })
 *       Tietopaneeli ▸ Luku: the advice of an old analysis, under a heading that says it is old. Gone
 *       with the old score, by the same rule.
 *
 * The rules are in src/services/review/chapterReview.js (chapterBadge, oldReview); this file draws them.
 * Nothing here writes to the chapter: the old values are read, never written again.
 * Classes of styles/faust-components.css; style objects hold layout only.
 *
 * Bundled with app.js by webpack. Uses the global React like the rest of the app.
 */
import { chapterBadge, oldReview, REVIEW_TEXT } from '../services/review/chapterReview.js';

const { createElement: e } = React;

export function ChapterReviewBadge({ chapter, onOpen, tempo = true }) {
  const badge = chapterBadge(chapter, { tempo });
  if (!badge) return null;
  // The open findings as a link to Tarkistus
  const link = (findings) => e('button', {
    key: 'findings',
    type: 'button',
    className: 'faust-link',
    'data-review-badge': 'findings',
    title: findings.title,
    // On a card the press belongs to the link, not to the card under it
    onClick: (ev) => {
      ev.stopPropagation();
      if (typeof onOpen === 'function') onOpen(chapter.id);
    },
    onKeyDown: (ev) => ev.stopPropagation()
  }, findings.text);
  if (badge.kind !== 'old') return link(badge);
  // No strong number: the whole readout is the weakest text level
  const old = e('span', { key: 'old', className: 'faust-stat', 'data-review-badge': 'old', title: badge.title }, badge.text);
  // Another check has read the chapter since: its findings are reached from here too
  return badge.findings ? e(React.Fragment, null, old, link(badge.findings)) : old;
}

export function OldAdviceSection({ chapter }) {
  const old = oldReview(chapter);
  if (!old || old.suggestions.length === 0) return null;
  return e('section', { className: 'faust-section', 'data-review-badge': 'old-advice' },
    e('div', { className: 'faust-section__head' }, e('div', { className: 'faust-section__title' }, REVIEW_TEXT.oldAdviceTitle)),
    e('div', { className: 'faust-field__hint', style: { marginBottom: 'var(--sp-2)' } }, REVIEW_TEXT.oldAdviceHint),
    e('ul', { className: 'faust-serif', style: { margin: 0, paddingLeft: 'var(--sp-4)', display: 'flex', flexDirection: 'column', gap: 'var(--sp-2)' } },
      old.suggestions.map((suggestion, index) => e('li', { key: index }, suggestion))));
}
