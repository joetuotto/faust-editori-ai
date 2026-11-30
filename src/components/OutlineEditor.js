/**
 * src/components/OutlineEditor.js - Runko, the scene outline of a chapter (long-manuscript stage P8).
 *
 *   OutlineEditor(props)
 *     chapter       the chapter whose outline is shown (chapter.beats, chapter.beatProposals)
 *     onBeats(fn)   (beats) => beats: a write of the outline; the app passes it through updateChapter
 *     onChapter(fn) (chapter) => chapter: a write of the proposals with the outline (Hyväksy, Hylkää)
 *     write         { onClick, disabled, title, busy } | null: Kirjoita rungosta (Magnum Opus); null leaves it out
 *     propose       { onClick, disabled, title, busy } | null: Ehdota runko; null leaves it out
 *     hint          true: Kirjoita rungosta was given for a chapter without an outline: the hint says what to do
 *     focusKey      a number that changes when the add field should take the focus
 *     model         the model the last proposals came from, or null
 *     compact       true in the card view's popover: no section head of its own
 *
 * The list: each step has its number, its text (the author's words, serif; a press edits it in place: Enter
 * saves, Esc goes back), a box that marks it written, and the actions up, down and remove (icon buttons,
 * shown at rest: the list is short and the actions are its work). Under it the field of a new step, then
 * the proposals of Ehdota runko with Hyväksy and Hylkää each and for all, then the two AI commands, which
 * carry their reason when they cannot run (menu spec B.8): with Tekoäly pois and in a chapter marked
 * "Ei tekoälylle" the outline is still written by hand.
 *
 * The rules are in src/services/story/beats.js (Jest tests them); this file draws them and passes the
 * author's acts on. Classes of styles/faust-components.css; style objects hold layout only.
 *
 * Bundled with app.js by webpack. Uses the global React like the rest of the app.
 */
import { icons } from './icons.js';
import {
  BEATS, BEATS_TEXT, normalizeBeats, addBeat, editBeat, moveBeat, removeBeat, restoreBeat, rememberRemoval, removalLine, markDone, proposalsOf,
  acceptProposals, acceptAllCommand, rejectProposals, outlineSummary
} from '../services/story/beats.js';
import { OUTLINE_TEXT } from '../services/ai/outlinePass.js';
import { formatCount } from '../services/format.fi.js';

const { createElement: e, useEffect, useRef, useState } = React;

// One step: its number, its text or the field that edits it, the box and the actions
function StepRow({ beat, index, total, editing, onEdit, onSave, onCancel, onToggle, onMove, onRemove }) {
  const [draft, setDraft] = useState(beat.text);
  const fieldRef = useRef(null);
  // Esc leaves the field without saving: the blur that may follow must not save what it leaves
  const cancelledRef = useRef(false);
  useEffect(() => {
    if (!editing) return;
    cancelledRef.current = false;
    setDraft(beat.text);
    const field = fieldRef.current;
    if (field) {
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
    }
  }, [editing]);

  const number = `${formatCount(index + 1)}.`;
  const first = index === 0;
  const last = index === total - 1;
  const save = () => onSave(draft);
  return e('li', { className: 'faust-outline__step', 'data-done': beat.done ? 'true' : undefined },
    e('label', { className: 'faust-outline__box', title: beat.done ? BEATS_TEXT.markOpen : BEATS_TEXT.markDone },
      e('input', {
        type: 'checkbox',
        checked: beat.done,
        'aria-label': `Askel ${formatCount(index + 1)}: ${BEATS_TEXT.done}`,
        onChange: (ev) => onToggle(ev.target.checked)
      })),
    e('span', { className: 'faust-outline__num', 'aria-hidden': 'true' }, number),
    editing
      ? e('textarea', {
          ref: fieldRef,
          className: 'faust-textarea faust-textarea--fit faust-textarea--author faust-outline__field',
          'aria-label': BEATS_TEXT.editLabel,
          rows: 1,
          maxLength: BEATS.MAX_TEXT,
          value: draft,
          onChange: (ev) => setDraft(ev.target.value.replace(/\n/g, ' ')),
          onKeyDown: (ev) => {
            if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); save(); }
            else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); cancelledRef.current = true; onCancel(); }
          },
          onBlur: () => { if (!cancelledRef.current) save(); }
        })
      : e('button', {
          type: 'button',
          className: 'faust-outline__text',
          title: beat.draftedAt ? `${BEATS_TEXT.editTip}. ${BEATS_TEXT.draftedTip}.` : BEATS_TEXT.editTip,
          onClick: onEdit
        }, beat.text),
    e('span', { className: 'faust-outline__actions' },
      // A disabled move gives its reason, on the button and on its span (menu spec B.8; the final review, S2-09)
      withReason(first ? BEATS_TEXT.upFirst : null, e('button', {
        type: 'button', className: 'faust-btn faust-btn--icon faust-btn--sm', 'aria-label': BEATS_TEXT.up, title: first ? BEATS_TEXT.upFirst : BEATS_TEXT.up,
        disabled: first, onClick: () => onMove(-1)
      }, icons.chevronUp({ size: 14 }))),
      withReason(last ? BEATS_TEXT.downLast : null, e('button', {
        type: 'button', className: 'faust-btn faust-btn--icon faust-btn--sm', 'aria-label': BEATS_TEXT.down, title: last ? BEATS_TEXT.downLast : BEATS_TEXT.down,
        disabled: last, onClick: () => onMove(1)
      }, icons.chevronDown({ size: 14 }))),
      e('button', {
        type: 'button', className: 'faust-btn faust-btn--icon faust-btn--sm faust-btn--danger', 'aria-label': BEATS_TEXT.remove, title: BEATS_TEXT.remove,
        onClick: onRemove
      }, icons.close({ size: 14 }))
    )
  );
}

// A disabled button shows no tooltip of its own: the span around it carries its reason (menu spec B.8; review C-08 of
// stage P8: Hyväksy, Hyväksy kaikki and Lisää askel had theirs on the button or none)
const withReason = (reason, button) => (reason ? e('span', { title: reason, style: { display: 'inline-flex' } }, button) : button);

// A command button that names its reason when it cannot run: a disabled button shows no tooltip of its own,
// so the span carries it (menu spec B.8)
function Command({ command, label, busyLabel, icon, primary }) {
  if (!command) return null;
  const blocked = !!command.disabled || !!command.busy;
  return e('span', { title: command.title || undefined, style: { display: 'block' } },
    e('button', {
      type: 'button',
      className: 'faust-btn faust-btn--block' + (primary ? ' faust-btn--primary' : ''),
      disabled: blocked,
      'aria-busy': command.busy ? 'true' : undefined,
      title: command.title || undefined,
      onClick: command.onClick
    },
      command.busy ? e('span', { className: 'faust-spinner faust-spinner--sm', 'aria-hidden': 'true' }) : icon,
      command.busy && busyLabel ? busyLabel : label)
  );
}

// nonfiction: the section's hint and the new step's placeholder speak of what a chapter treats, not of scenes (the
// final review, S3-F06)
export function OutlineEditor({ chapter, onBeats, onChapter, write = null, propose = null, hint = false, focusKey = 0, model = null, compact = false, nonfiction = false }) {
  const beats = normalizeBeats(chapter && chapter.beats);
  const proposals = proposalsOf(chapter);
  const [editingId, setEditingId] = useState(null);
  const [draft, setDraft] = useState('');
  // The steps removed since the outline was last otherwise changed, each with its place: Kumoa puts them back one at a
  // time, the last first (review A-09 of stage P8; fix round 1 of the P11 follow-up 2, review A-01). Another act on the
  // outline, or another chapter, ends the offer
  const [removed, setRemoved] = useState([]);
  const addRef = useRef(null);
  const chapterId = chapter ? chapter.id : null;

  // Another chapter: nothing typed or opened for the one before stays
  useEffect(() => { setEditingId(null); setDraft(''); setRemoved([]); }, [chapterId]);
  useEffect(() => {
    if (focusKey && addRef.current) addRef.current.focus();
  }, [focusKey]);

  if (!chapter) return null;
  const full = beats.length >= BEATS.MAX_BEATS;
  // Every write of the outline but Kumoa itself ends the offer to bring a removed step back
  const change = (fn) => { setRemoved([]); onBeats(fn); };
  const add = () => {
    if (!draft.trim() || full) return;
    change(list => addBeat(list, draft));
    setDraft('');
  };
  const addReason = full ? BEATS_TEXT.full : !draft.trim() ? BEATS_TEXT.addFirst : null;
  const summary = outlineSummary(beats);
  const acceptAll = acceptAllCommand(beats.length, proposals.length);

  const body = e(React.Fragment, null,
    // Kirjoita rungosta was given for a chapter without an outline: what to do first
    hint && beats.length === 0 && e('div', { className: 'faust-callout faust-callout--info', role: 'status' },
      icons.info({ size: 16, className: 'faust-callout__icon' }),
      e('div', { className: 'faust-callout__body' }, BEATS_TEXT.noOutlineHint)),
    beats.length === 0 && !hint && e('div', { className: 'faust-field__hint' }, nonfiction ? BEATS_TEXT.hintNonfiction : BEATS_TEXT.hint),
    beats.length > 0 && e('ol', { className: 'faust-outline', 'aria-label': BEATS_TEXT.title },
      beats.map((beat, index) => e(StepRow, {
        key: beat.id,
        beat,
        index,
        total: beats.length,
        editing: editingId === beat.id,
        onEdit: () => setEditingId(beat.id),
        onSave: (text) => {
          setEditingId(null);
          if (text.trim() && text.trim() !== beat.text) change(list => editBeat(list, beat.id, text));
        },
        onCancel: () => setEditingId(null),
        // Unmarked by hand, a step no longer says it was written from an accepted draft (review of P8, C-13)
        onToggle: (done) => change(list => (done ? markDone(list, beat.id, true) : markDone(list, beat.id, false, { draftedAt: null }))),
        onMove: (delta) => change(list => moveBeat(list, beat.id, delta)),
        onRemove: () => {
          onBeats(list => removeBeat(list, beat.id));
          setRemoved(list => rememberRemoval(list, beat, index));
        }
      }))),

    // The steps just removed can be put back where they stood, the last first
    removed.length > 0 && e('div', { className: 'faust-outline__removed', role: 'status' },
      e('span', { className: 'faust-meta' }, removalLine(removed)),
      e('button', {
        type: 'button',
        className: 'faust-btn faust-btn--sm faust-btn--quiet',
        title: BEATS_TEXT.undoRemoveTip,
        onClick: () => {
          const back = removed[removed.length - 1];
          setRemoved(removed.slice(0, -1));
          onBeats(list => restoreBeat(list, back.beat, back.index));
        }
      }, BEATS_TEXT.undoRemove)),

    // A new step
    e('div', { className: 'faust-outline__add', title: full ? BEATS_TEXT.full : undefined },
      e('input', {
        ref: addRef,
        type: 'text',
        className: 'faust-input faust-input--sm faust-input--author',
        'aria-label': BEATS_TEXT.addLabel,
        placeholder: nonfiction ? BEATS_TEXT.addPlaceholderNonfiction : BEATS_TEXT.addPlaceholder,
        maxLength: BEATS.MAX_TEXT,
        disabled: full,
        value: draft,
        onChange: (ev) => setDraft(ev.target.value),
        onKeyDown: (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); add(); } }
      }),
      withReason(addReason, e('button', {
        type: 'button',
        className: 'faust-btn faust-btn--sm',
        disabled: !!addReason,
        title: addReason || undefined,
        onClick: add
      }, icons.plus({ size: 14 }), BEATS_TEXT.add))
    ),

    // The proposals of Ehdota runko: nothing of them is in the outline before Hyväksy
    proposals.length > 0 && e('div', { className: 'faust-outline__proposals', role: 'group', 'aria-label': BEATS_TEXT.proposals },
      e('div', { className: 'faust-label' }, `${BEATS_TEXT.proposals} (${formatCount(proposals.length)})`),
      e('div', { className: 'faust-field__hint' }, BEATS_TEXT.proposalsHint),
      e('ol', { className: 'faust-outline__proposed' },
        proposals.map(proposal => e('li', { key: proposal.id, className: 'faust-outline__proposal' },
          e('div', { className: 'faust-serif' }, proposal.text),
          e('div', { className: 'faust-outline__decide' },
            e('button', { type: 'button', className: 'faust-btn faust-btn--sm faust-btn--quiet', onClick: () => onChapter(ch => rejectProposals(ch, [proposal.id])) }, BEATS_TEXT.reject),
            withReason(full ? BEATS_TEXT.full : null, e('button', {
              type: 'button',
              className: 'faust-btn faust-btn--sm',
              disabled: full,
              title: full ? BEATS_TEXT.full : undefined,
              onClick: () => { setRemoved([]); onChapter(ch => acceptProposals(ch, [proposal.id])); }
            }, BEATS_TEXT.accept)))))),
      e('div', { className: 'faust-outline__decide' },
        e('button', { type: 'button', className: 'faust-btn faust-btn--sm faust-btn--quiet', onClick: () => onChapter(ch => rejectProposals(ch)) }, BEATS_TEXT.rejectAll),
        // When not all fit, the button says how many it takes and its title how many wait (the final review, S2-05)
        proposals.length > 1 && withReason(acceptAll.disabled ? acceptAll.title : null, e('button', {
          type: 'button',
          className: 'faust-btn faust-btn--sm',
          disabled: acceptAll.disabled,
          title: acceptAll.title,
          onClick: () => { setRemoved([]); onChapter(ch => acceptProposals(ch)); }
        }, acceptAll.label))),
      model && e('div', { className: 'faust-meta', style: { overflowWrap: 'anywhere' } }, `Malli: ${model}`)
    ),

    // The two AI commands, in the section's foot
    (write || propose) && e('div', { className: 'faust-outline__commands' },
      e(Command, { command: write, label: OUTLINE_TEXT.write, icon: icons.stone({ size: 14, className: 'faust-icon--sigil' }) }),
      e(Command, { command: propose, label: OUTLINE_TEXT.propose, busyLabel: OUTLINE_TEXT.busy, icon: icons.idea({ size: 14 }) })
    )
  );

  if (compact) return e('div', { className: 'faust-outline__body' }, body);
  return e('section', { className: 'faust-section', 'data-outline': 'section' },
    e('div', { className: 'faust-section__head' },
      e('div', { className: 'faust-section__title', role: 'heading', 'aria-level': 3 }, BEATS_TEXT.title),
      summary && e('span', { className: 'faust-meta' }, summary)),
    e('div', { className: 'faust-outline__body' }, body));
}
