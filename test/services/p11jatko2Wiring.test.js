/** @jest-environment node */
// The P11 follow-up 2 (Tarinakansio, Jatkuvuus, Etsi and Runko): how the app and the components (ES modules for
// webpack, which Jest cannot load) call the rules that are tested in their own modules (ledgerForm, ledger, ledgerPass,
// reviewPass, aiClient, findings, reviewChecks, lemmaSearch, codex, beats, outlineRun, quickEdit, fieldHistory,
// chapterTimes, assistantTools, assistantSession).
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const app = read('app.js');
const bodyOf = (name) => {
  const start = app.indexOf(`  const ${name} = `);
  if (start === -1) throw new Error(`app.js has no ${name}`);
  const next = app.indexOf('\n  const ', start + 10);
  return app.slice(start, next === -1 ? undefined : next);
};

describe('Jatkuvuuskirja (amendment A4\'s backlog)', () => {
  const panel = read('src/components/LedgerPanel.js');

  test('the form\'s logic is ledgerForm.js\'s; the panel only draws it and writes what planSave returns', () => {
    expect(panel).toContain("import { trimmedSelection, quoteAsShown, openFormValues, changedForm, formChanged, formView, replaceQuestion, nextKind, planSave } from '../services/story/ledgerForm.js';");
    expect(panel).not.toMatch(/function trimmedSelection/);
    expect(panel).toContain('updateChapter(plan.chapterId, plan.apply);');
    expect(panel).toContain('lastKindRef.current = nextKind(form, lastKindRef.current);');
    // A refusal is said in the form and nothing is written
    expect(panel).toContain('if (plan.error) {');
  });

  test('a form with changes is not replaced without the app\'s question; the app passes its askConfirm', () => {
    expect(panel).toContain('if (open && formChanged(open)) {');
    // Losing the author's words is the destructive answer (danger), as other questions of the app mark it
    expect(panel).toContain('await askConfirm(question.title, question.message, question.confirm, question.cancel, { danger: true })');
    expect(app).toMatch(/onStop: stopLedgerExtraction,\s*askConfirm\s*\}\)/);
  });

  test('fix round 1 (C-06): the question names a form out of sight, and Jatka muokkausta shows it', () => {
    expect(panel).toContain("import { trimmedSelection, quoteAsShown, openFormValues, changedForm, formChanged, formView, replaceQuestion, nextKind, planSave } from '../services/story/ledgerForm.js';");
    expect(panel).toContain('const question = replaceQuestion(open, where());');
    expect(panel).toContain('const target = formView(open, where());');
    expect(panel).toContain('if (target) showView(target);');
    // Where the panel is when the answer comes, not where it was when the question was asked
    // and the promises Avoimet lupaukset lists, where an edit form stands at its row (the lead's close: the verifier's N-1)
    expect(panel).toContain('chapterId: chapterIdRef.current, view: viewRef.current, project, listed: promisesRef.current.map(item => item.entry.id)');
    expect(panel).toContain('promisesRef.current = promises;');
    expect(panel).toContain("mode: 'edit', chapterId: ownerId, view, entryId: entry.id,");
  });

  test('A-04: the panel\'s width counts in the editor pane, so a notice that stays does not lie over its view switch', () => {
    expect(app).toContain("'--right-col-w': rightNow.engine || rightNow.language || rightNow.ledger ? 'var(--aipanel-w)' : rightNow.inspector ? 'var(--inspector-w)' : '0px'");
  });

  test('Poimi kirjaukset keeps its primary look while a form of another chapter is open; a quote is shown without marks', () => {
    expect(panel).toContain("className: 'faust-btn faust-btn--block' + (formHere ? '' : ' faust-btn--primary'),");
    expect(panel).toContain('const shownQuote = quoteAsShown;');
  });
});

describe('Jatkuvuus and Näytä kehote (amendment A6\'s backlog)', () => {
  test('the prompt view says near its top that a second request may follow', () => {
    const row = read('src/components/ContextRow.js');
    expect(row).toContain("&& e('div', { style: { marginBottom: 'var(--sp-4)' } }, e(Callout, { role: 'info' }, followUp.lead)),");
    // Before the system text
    expect(row.indexOf('followUp.lead)')).toBeLessThan(row.indexOf("system && e(Field, { label: 'Järjestelmäviesti' },"));
  });

  test('the quick Jatkuvuus run gives the request layer its row limit (ruling 4.4)', () => {
    const pass = read('src/services/ai/reviewPass.js');
    // Fix round 1 (C-08): only rows that can become cards count toward the twelve
    expect(pass).toContain("...(confirms(check) ? { enough: (streamed) => { const end = answerRowsEnd(streamed, askedOf(check), countsAsCard); return end >= 0 ? end : null; } } : {}),");
  });
});

describe('Etsi (amendment A6\'s backlog)', () => {
  test('another project opening forgets the last word and a waiting search, and an open Etsi searches the new project', () => {
    const open = app.slice(app.indexOf('    setUnsavedChanges(false);\n    setSearchResults([]);'), app.indexOf('    // The undo history belongs to the project that was open'));
    expect(open).toContain("lastSearchRef.current = '';");
    expect(open).toContain('formSearch.cancel();');
    expect(open).toContain('replaceMarkRef.current = null;');
    expect(app).toContain('    if (projectEpoch === 0 || !showFindDialog || !searchTerm) return;\n    performSearch(searchTerm);\n  }, [projectEpoch]);');
  });

  test('Kumoa in the find fields after Korvaa and Korvaa kaikki undoes the replace (fieldHistory.js replaceUndoOwner)', () => {
    expect(app).toContain("import { fieldHistoryFor, replaceUndoOwner, replaceMark } from './src/editor/fieldHistory.js';");
    expect(app).toContain("if (fieldUndo && !inPrompt && (active.id === 'search-term' || active.id === 'replace-term')) {");
    // Fix round 1 (C-02): the mark holds the steps the replace made, each its own step; Kumoa claims them only while
    // they are next in the history, and Etsi closing ends the mark
    expect(bodyOf('replaceCurrent')).toContain("const made = newSteps(() => updateChapterContent(content.slice(0, result.start) + replaceTerm + content.slice(result.end), false, { noMerge: true }));");
    expect(bodyOf('replaceCurrent')).toContain("replaceMarkRef.current = replaceMark({ 'search-term': searchTerm, 'replace-term': replaceTerm }, made);");
    expect(bodyOf('replaceAll')).toContain("const made = newSteps(() => changes.forEach(change => setChapterText(change.chapter.id, change.content, change.text, { noMerge: true }, change.ranges)));");
    expect(bodyOf('replaceAll')).toContain("replaceMarkRef.current = replaceMark({ 'search-term': term, 'replace-term': replaceTerm }, made);");
    expect(bodyOf('runHistory')).toContain('const routed = replaceUndoOwner(replaceMarkRef.current, direction, active.id, active.value, tops);');
    expect(bodyOf('runHistory')).toContain('const tops = history ? { undo: history.undoStack[history.undoStack.length - 1], redo: history.redoStack[history.redoStack.length - 1] } : null;');
    const closing = app.slice(app.indexOf('  const closeFindDialog = () => setShowFindDialog(false);'), app.indexOf('  }, [showFindDialog]);'));
    expect(closing).toContain('replaceMarkRef.current = null;');
  });

  test('the forms option waits with its reason; the hit list scrolls only when the current hit moves', () => {
    const list = read('src/components/SearchFormsList.js');
    expect(list).toContain('const moved = first || hitMoved(shownHitRef.current, hit);');
    expect(list).toContain('if (!moved) return;');
  });
});

describe('Tarinakansio (amendment A6\'s backlog)', () => {
  test('the switch\'s hint follows the switch, and its limits are a disclosure under it', () => {
    const codex = read('src/components/CodexPanel.js');
    expect(codex).toContain("formsSwitchHint({ available: lemmas.available, on: formsOn !== false })");
    expect(codex).toContain('e(\'summary\', null, icons.chevronRight({ size: 14 }), FORMS_SWITCH_TEXT.limitsTitle),');
  });
});

describe('Runko and Magnum Opus (amendment A7\'s backlog)', () => {
  const editor = read('src/components/OutlineEditor.js');

  test('three disabled controls carry their reason on a span (C-08)', () => {
    expect(editor).toContain("const addReason = full ? BEATS_TEXT.full : !draft.trim() ? BEATS_TEXT.addFirst : null;");
    expect(editor).toContain('withReason(addReason, e(\'button\', {');
    // A proposal's Hyväksy; Hyväksy kaikki takes its reason from acceptAllCommand (the final review, S2-05)
    expect((editor.match(/withReason\(full \? BEATS_TEXT\.full : null,/g) || []).length).toBe(1);
    expect(editor).toContain('withReason(acceptAll.disabled ? acceptAll.title : null, e(\'button\', {');
    expect(app).toContain("return reason ? e('span', { title: reason, style: { display: 'block' } }, button) : button;");
  });

  test('a removed step can be put back (A-09): Kumoa restores it where it stood', () => {
    // Fix round 1 (A-01): every removal since the outline was last otherwise changed, the last one back first
    expect(editor).toContain('setRemoved(list => rememberRemoval(list, beat, index));');
    expect(editor).toContain('const back = removed[removed.length - 1];');
    expect(editor).toContain('setRemoved(removed.slice(0, -1));');
    expect(editor).toContain('onBeats(list => restoreBeat(list, back.beat, back.index));');
    expect(editor).toContain("e('span', { className: 'faust-meta' }, removalLine(removed)),");
    expect(editor).toContain('const change = (fn) => { setRemoved([]); onBeats(fn); };');
  });

  test('an emptied outline opens the Runko editor with its hint (C-14)', () => {
    expect(bodyOf('writeNextStep')).toContain("if (result.code === 'no-beats') { run.open(current.chapterId); showOutlineEditor(current.chapterId, { hint: true }); return; }");
    expect(bodyOf('writeFromOutline')).toContain('if (current && current.chapterId === id && onScreen && !emptied) {');
  });

  test('a draft stopped by a chapter switch says why; a step\'s lost record is not retried as an ordinary write', () => {
    const quick = read('src/services/ai/quickEdit.js');
    // Fix round 1 (C-05): the notice offers Näytä, which the app answers through openDraftRef as the newest render
    expect(quick).toContain("notify('info', DRAFT_LEFT_TEXT(chapterTitle(leftId)), showDraft ? { duration: 0, action: { label: SHOW_TEXT, onClick: () => showDraft(leftId) } } : undefined);");
    expect(read('src/services/ai/quickEditSetup.js')).toContain("showDraft: typeof showDraft === 'function' ? showDraft : null");
    expect(app).toContain('showDraft: (chapterId) => { if (openDraftRef.current) openDraftRef.current(chapterId); }');
    expect(app).toContain('openDraftRef.current = openChapterDraft;');
    expect(bodyOf('openChapterDraft')).toContain('setTimeout(showStepDraft, 100);');
    expect(quick).toContain("if (!record && block.meta && block.meta.action === 'outline-step') {");
    // Fix round 1 (C-04): the chapter switch is named only when another chapter is open
    const controller = read('src/services/suggestions/suggestionController.js');
    expect(controller).toContain("note: kept ? (switched ? TEXT.leftNote : TEXT.stoppedNote) : null");
    expect(controller).toContain('const switched = env.activeChapterId != null && env.activeChapterId !== chapterId;');
  });

  test('the card\'s Runko popover stays inside the card view, not over the Tietopaneeli at 1024 × 640', () => {
    const ui = read('src/components/ui.js');
    expect(ui).toContain('if (withinRect && withinRect.width > width + 2 * margin) {');
    expect(app).toContain('withinRef: corkboardRef,');
    expect(app).toContain('ref: corkboardRef,');
  });

  test('Keskeiset kohtaukset says which list Magnum Opus reads (A-10); Tarinan tiedot no longer says the AI extracts', () => {
    const sheet = read('src/components/Modals/ChapterSheetModal.js');
    expect(sheet).toContain("const KEY_SCENES_HINT = 'Omia muistiinpanojasi. Magnum Opus kirjoittaa luvun rungosta (Luku ▸ Runko), ei tästä luettelosta.';");
    expect(app).not.toContain('jotka tekoäly on poiminut luvuista');
    expect(app).toContain('Uusia ei enää poimita: kirjaa nimet ${folderCases(project).into}.');
    // The lead's close (review C-14): no component chooses the folder's case by comparing its name
    for (const file of ['app.js', 'src/components/ReviewPanel.js', 'src/components/LedgerPanel.js', 'src/components/CodexPanel.js']) {
      expect({ file, compares: /=== 'Käsikirjoituksen kansio'/.test(read(file)) }).toEqual({ file, compares: false });
    }
    expect(read('src/components/LedgerPanel.js')).toContain('`${folder.of} kohde`');
    expect(read('src/components/LedgerPanel.js')).toContain('title: `Avaa kohde ${folder.in}`,');
    expect(read('src/components/ReviewPanel.js')).toContain('openRef = { title: `Avaa kohde ${folderCases(project).in}`,');
    expect(read('src/components/CodexPanel.js')).toContain('const folderOf = folderCases;');
  });
});

describe('one chapter numbering (ruling 4.1 of amendment A13)', () => {
  test('fix round 1 (C-07): the split view and the card view number by chapterNumbers, a folder that is no chapter has no number', () => {
    expect(app).toContain("import { stampEdits, summaryState, flatChapters, chapterNumbers, itemNumbers, itemLabel, storedChapterNumber, storedChapterList, findChapter, updateChapter } from './src/services/project/chapterTimes.js';");
    expect(app).not.toContain('outlineNumbers(');
    expect(app).toContain("`${itemLabel(row, row.chapter.title)}${row.chapter.id === activeChapterId ? ' (auki vasemmalla)' : ''}`)");
    expect(app).toContain("e('h3', { className: 'faust-card__title', style: { margin: 0 } }, itemLabel(row, ch.title)),");
    expect(app).toContain("cardNumbers.get(chapter) != null && e('span', { className: 'faust-meta' }, String(cardNumbers.get(chapter)))");
    expect(app).toContain('))(new Map(itemNumbers(project.structure).map(row => [row.chapter, row.number]))),');
    expect(app).not.toContain("e('span', { className: 'faust-meta' }, String(idx + 1))");
  });

  test('the assistant\'s panel names the open chapter by chapterNumbers and sends nested definitions only for a nested book', () => {
    const panel = read('src/components/AssistantPanel.js');
    expect(panel).toContain('const definitions = toolDefinitions({ write: mode.write, nested: hasNestedChapters(project && project.structure) });');
    expect(panel).toContain('chapterLabel: openChapterLabel(numbered, chapterId), recap');
  });
});

// The lead's close of the P11 follow-up 2: the fixer's recommendation 2 (the Aikajana read `Luku ${idx + 1}` over the
// top-level items, so an empty folder shifted the numbers after it)
describe('the Aikajana numbers its chapter cards as Jatkuvuuskirja and the model do (ruling 4.1 of A13)', () => {
  test('a card reads Luku N of chapterNumbers; a folder has no number line; the bars stay under the cards', () => {
    expect(app).toContain('const chapterNumberOf = new Map(chapterNumbers(chapters).map(row => [row.chapter, row.number]));');
    expect(app).toContain("const numberLine = chapterNumberOf.has(chapter) ? `Luku ${chapterNumberOf.get(chapter)}` : '';");
    expect(app).toContain("e('span', { className: 'faust-meta' }, numberLine || '\\u00a0'),");
    expect(app).toContain("!numberLine || (chapter.title || '').trim() !== numberLine");
    expect(app).not.toContain('`Luku ${idx + 1}`');
    expect(app).toContain("style: { gridColumn: String(idx + 2), gridRow: '1', alignSelf: 'stretch' },");
  });
});
