/**
 * src/components/ThreadProposals.js - the plot threads Tunnista juonilangat proposed (long-manuscript stage P5).
 *
 *   ThreadProposals(props)
 *     proposals    { items: Proposal[], model: string|null, leftOut: number } | null: what the last run proposed and
 *                  the author has not decided yet; null or an empty list draws nothing
 *     existing     project.plotThreads: a proposal of a name that is there already cannot be confirmed
 *     onConfirm(index), onReject(index), onConfirmAll()
 *
 * The list of the Projekti tab's Juonilangat section. A proposal is not a plot thread: nothing here is in
 * project.plotThreads until the author presses Vahvista, and then the proposal is added beside the threads
 * that are there (the old command replaced the whole list with the model's answer). The rules (how a
 * proposal is read from a model's answer, what a confirmed one becomes) are in
 * src/services/ai/threadPass.js, which Jest tests; this file draws them. Classes of
 * styles/faust-components.css; style objects hold layout only.
 *
 * Bundled with app.js by webpack. Uses the global React like the rest of the app.
 */
import { THREAD_TEXT, THREAD_TYPE_LABELS, alreadyThread, leftOutSentence, chapterWords, proposalModels } from '../services/ai/threadPass.js';
import { formatCount } from '../services/format.fi.js';

const { createElement: e } = React;

export function ThreadProposals({ proposals, existing, onConfirm, onReject, onConfirmAll }) {
  const items = proposals && Array.isArray(proposals.items) ? proposals.items : [];
  if (items.length === 0) return null;
  const taken = items.map(item => alreadyThread(item, existing));
  const free = taken.filter(is => !is).length;
  const leftOut = leftOutSentence(proposals.leftOut);
  // Each proposal carries the model of its own run: one kept from an earlier run may come from another model
  const models = proposalModels(proposals);

  return e('div', { style: { display: 'flex', flexDirection: 'column', gap: 'var(--sp-2)' }, role: 'group', 'aria-label': THREAD_TEXT.proposals },
    e('div', { className: 'faust-label' }, `${THREAD_TEXT.proposals} (${formatCount(items.length)})`),
    e('div', { className: 'faust-field__hint' }, THREAD_TEXT.hint),
    items.map((item, index) => {
      const kind = [THREAD_TYPE_LABELS[item.type] || '', chapterWords(item.chapters)].filter(Boolean).join(' · ');
      const resolved = item.resolved === true;
      return e('div', { key: `${index}:${item.name}`, className: 'faust-card faust-card--compact' },
        e('div', { className: 'faust-card__head' },
          e('span', { className: 'faust-card__title' }, item.name || THREAD_TEXT.untitled),
          e('span', { className: resolved ? 'faust-chip faust-chip--success faust-chip--dot' : 'faust-chip faust-chip--hollow' },
            resolved ? THREAD_TEXT.resolved : THREAD_TEXT.open)),
        kind && e('div', { className: 'faust-meta' }, kind + (resolved && item.resolvedIn ? ` · ratkeaa luvussa ${item.resolvedIn}` : '')),
        item.description && e('div', { className: 'faust-ui' }, item.description),
        (item.questions || []).map((question, at) => e('div', { key: at, className: 'faust-meta' }, `Avoin kysymys: ${question}`)),
        taken[index] && e('div', null, e('span', { className: 'faust-chip faust-chip--plain', title: THREAD_TEXT.existsTip }, THREAD_TEXT.exists)),
        e('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 'var(--sp-2)' } },
          // A disabled button shows no tooltip of its own: the span carries its reason (menu spec B.8)
          e('span', { title: taken[index] ? THREAD_TEXT.existsTip : undefined },
            e('button', {
              type: 'button',
              className: 'faust-btn faust-btn--sm',
              disabled: taken[index],
              title: taken[index] ? THREAD_TEXT.existsTip : undefined,
              onClick: () => onConfirm(index)
            }, THREAD_TEXT.confirm)),
          e('button', { type: 'button', className: 'faust-btn faust-btn--sm faust-btn--quiet', onClick: () => onReject(index) }, THREAD_TEXT.reject)));
    }),
    free > 1 && e('button', { type: 'button', className: 'faust-btn faust-btn--block', onClick: onConfirmAll },
      `${THREAD_TEXT.confirmAll} (${formatCount(free)})`),
    (models || leftOut) && e('div', { className: 'faust-meta', style: { overflowWrap: 'anywhere' } },
      [models, leftOut].filter(Boolean).join(' · '))
  );
}
