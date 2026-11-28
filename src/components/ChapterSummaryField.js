/**
 * src/components/ChapterSummaryField.js - the chapter's summary where the author writes
 * (long-manuscript stage P2).
 *
 *   ChapterSummaryField({ chapter, onSave, onAccept, onReject, onDirty, draftsRef, scope })
 *       Tiivistelmä on Tietopaneeli ▸ Luku: the summary in use in a serif field, under it one line
 *       that says whose it is and, when the chapter's text has changed since, that it is older than
 *       the text; under that the AI's proposal, when one waits.
 *   SummaryProposal({ chapter, onAccept, onReject, bare })
 *       The proposal with Ota käyttöön and Hylkää. `bare` draws it without the callout's frame, for
 *       the result popover of Tee tiivistelmä, whose head names it.
 *
 * onSave(chapterId, text) writes the author's words (the same rule as the chapter form's field:
 * withOwnSummary). The field keeps what is typed and saves it after a short pause and when the
 * focus leaves; so that the pause is never lost, onDirty() is called with the first key of every
 * such batch (the app marks the project changed) and draftsRef.current = { flush(), pending() }
 * lets the app write the batch before a save, as Tarinakansio's form does. A batch belongs to the
 * chapter it was typed in: it is written there when another chapter opens or the tab closes. It
 * also belongs to the project it was typed in: `scope` names the open project (the app's project
 * epoch), and a batch of another scope is dropped, never written into the project that took its
 * place (projects reuse chapter ids such as 'chapter-1').
 * onAccept(chapterId) and onReject(chapterId) decide about the proposal.
 *
 * Which text is the summary, whose it is and what is proposed are decided in
 * src/services/project/chapterSummary.js; its age in chapterTimes.js; which chapter and which project a
 * typed batch belongs to, and when it is written or dropped, in summaryDraft.js. This file draws them
 * and ties the batch to React (the effects below).
 * Classes of styles/faust-components.css, style objects for layout only.
 *
 * Bundled with app.js by webpack. Uses the global React like the rest of the app.
 */
import { Callout } from './ui.js';
import { summaryText, proposedSummary, summarySource, summaryLine, SUMMARY_TEXT } from '../services/project/chapterSummary.js';
import { summaryState } from '../services/project/chapterTimes.js';
import { createSummaryDraft } from '../services/project/summaryDraft.js';

const { createElement: e, useState, useEffect, useLayoutEffect, useRef } = React;

const MAX_CHARS = 5000;           // the chapter form's limit for the same field
const FIELD_ID = 'inspector-chapter-summary';

/** The AI's proposed summary with its two buttons; nothing when no proposal waits. */
export function SummaryProposal({ chapter, onAccept, onReject, bare = false }) {
  const proposal = proposedSummary(chapter);
  if (!proposal) return null;
  // Taking it into use replaces a summary the chapter already has: the button says so
  const replaces = summarySource(chapter) !== null;
  const actions = [
    e('button', {
      key: 'accept',
      type: 'button',
      className: 'faust-btn faust-btn--sm faust-btn--primary',
      title: replaces ? SUMMARY_TEXT.acceptReplaces : undefined,
      onClick: () => onAccept(chapter.id)
    }, SUMMARY_TEXT.accept),
    e('button', {
      key: 'reject',
      type: 'button',
      className: 'faust-btn faust-btn--sm',
      onClick: () => onReject(chapter.id)
    }, SUMMARY_TEXT.reject)
  ];
  const text = e('div', { className: 'faust-serif', style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, proposal);
  if (bare) {
    return e('div', { className: 'faust-summary-proposal', style: { display: 'flex', flexDirection: 'column', gap: 'var(--sp-3)' } },
      text,
      e('div', { style: { display: 'flex', gap: 'var(--sp-2)' } }, actions));
  }
  return e('div', { className: 'faust-summary-proposal', style: { marginTop: 'var(--sp-2)' } },
    e(Callout, { role: 'hint', title: SUMMARY_TEXT.proposalTitle, actions }, text));
}

/** Tiivistelmä on the Luku tab. */
export function ChapterSummaryField({ chapter, onSave, onAccept, onReject, onDirty, draftsRef, scope }) {
  const stored = summaryText(chapter);
  // Typed text that is not in the project yet, and its rule (summaryDraft.js). The batch lives outside
  // React's state, so the counter is what asks for a new drawing when it changes.
  const draftRef = useRef(null);
  if (!draftRef.current) draftRef.current = createSummaryDraft();
  const draft = draftRef.current;
  const [, redraw] = useState(0);
  const saveRef = useRef(onSave);
  saveRef.current = onSave;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;

  const flush = () => {
    const ended = draft.end(scopeRef.current);
    if (!ended) return;
    // Typed in a project that is no longer the open one: dropped (ended.write is false)
    if (ended.write) saveRef.current(ended.chapterId, ended.text);
    redraw(n => n + 1);
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;

  // The app writes the typed batch before a save, and asks whether one is waiting
  useLayoutEffect(() => {
    if (!draftsRef) return undefined;
    const drafts = { flush: () => flushRef.current(), pending: () => draft.pending() };
    draftsRef.current = drafts;
    return () => { if (draftsRef.current === drafts) draftsRef.current = null; };
  }, [draftsRef]);

  // Another chapter opens, or the tab closes: what was typed is written to the chapter it was typed in.
  // Another project opens: by then the scope is the new one, and the batch is dropped.
  useEffect(() => () => flushRef.current(), [chapter.id, scope]);

  const change = (text) => {
    const first = draft.type(chapter.id, scope, text, () => flushRef.current());
    if (first && typeof onDirty === 'function') onDirty();
    redraw(n => n + 1);
  };

  const typed = draft.shown(chapter.id, scope);
  const value = typed === null ? stored : typed;
  const line = summaryLine(chapter, summaryState(chapter));

  return e('div', { className: 'faust-field' },
    e('label', { className: 'faust-field__label', htmlFor: FIELD_ID }, SUMMARY_TEXT.label),
    e('textarea', {
      id: FIELD_ID,
      className: 'faust-textarea faust-textarea--author faust-textarea--fit faust-textarea--capped',
      rows: 4,
      maxLength: MAX_CHARS,
      value,
      placeholder: SUMMARY_TEXT.placeholder,
      'aria-describedby': line.text ? FIELD_ID + '-hint' : undefined,
      onChange: (ev) => change(ev.target.value),
      onBlur: flush
    }),
    line.text && e('div', { id: FIELD_ID + '-hint', className: 'faust-field__hint', 'data-summary-state': line.stale ? 'stale' : undefined }, line.text),
    e(SummaryProposal, { chapter, onAccept, onReject })
  );
}
