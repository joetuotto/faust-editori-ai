/**
 * src/components/CharacterContextRow.js - "Mitä malli näkee" in Suunnittele hahmot and Uusi hahmo
 * (the long-manuscript P11 follow-up 3).
 *
 *   CharacterContextRow({ kind, input, project, holder, onBudget })
 *       The row under the step that sends one of the three character requests (kind 'cast', 'questions',
 *       'profile'; input as characterPass.characterTask takes it): what goes to the model and how big it is,
 *       Muuta to switch parts off or add a Tarinakansio entry, Näytä kehote to read the request as it is
 *       sent. The request is built by the one assembler (contextBuilder's task profile `character`), the same
 *       build the dialog sends. `holder` ({ current }, a React ref) gets what the author switched off and added
 *       ({ exclude, include }), which app.js passes to sendCharacterRequest, so what the row shows is what goes.
 *       `onBudget(over)` is told whether the request is over the model's room, when the row mounts, when that changes
 *       and (false) when it goes: the dialog disables its send button with characterOverBudget's reason (the final
 *       review, S3-F14). The over-budget line names what the author can shorten in the dialog, not a selection.
 *
 * No chapter is read by these requests: the row is built without one, also while a chapter marked
 * "Ei tekoälylle" is open. Composition of ContextRow.js; classes of styles/faust-components.css, style
 * objects for layout only.
 *
 * Bundled with app.js by webpack. Uses the global React like the rest of the app.
 */
import { ContextRow, useContextPreview } from './ContextRow.js';
import { characterTask, characterOverBudget, CHARACTER } from '../services/ai/characterPass.js';

const { createElement: e, useEffect, useRef } = React;

export function CharacterContextRow({ kind, input, project, holder, onBudget }) {
  // The project's language as the request takes it (characterPass.prepareCharacterRequest): the row shows what goes
  const task = characterTask(kind, input, project ? project.language : undefined);
  const preview = useContextPreview({
    task,
    project,
    chapterId: null,
    role: CHARACTER.ROLE,
    answerTokens: task.answerTokens,
    disabled: !project
  });
  const rowProps = preview.rowProps;
  if (holder && typeof holder === 'object') {
    holder.current = rowProps ? { exclude: rowProps.exclude, include: rowProps.include } : null;
  }
  // The dialog's send button follows the row: over the model's room it is disabled with the reason (S3-F14)
  const over = !!(preview.built && preview.built.overBudget);
  const budgetRef = useRef(onBudget);
  budgetRef.current = onBudget;
  useEffect(() => {
    if (typeof budgetRef.current === 'function') budgetRef.current(over);
  }, [over]);
  useEffect(() => () => {
    if (typeof budgetRef.current === 'function') budgetRef.current(false);
  }, []);
  if (!rowProps) return null;
  return e('div', { style: { marginTop: 'var(--sp-4)' } }, e(ContextRow, { ...rowProps, overBudgetHint: characterOverBudget(kind).hint }));
}
