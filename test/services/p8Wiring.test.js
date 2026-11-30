/** @jest-environment node */
// Long-manuscript stage P8: Runko and Magnum Opus rebuilt on it. The rules are tested in their own modules (beats,
// outlinePass, outlineRun, chapterVersions, quickEdit's writeStep, suggestionController's onBlockDecision); this file
// reads the sources that Jest cannot load (app.js and the components are ES modules for webpack) and checks how they
// are wired: the step goes through the write flow as a draft, an accepted draft marks the step, the outline is edited
// by hand also without AI, and no path the stage touched writes model output into a chapter's text.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const app = read('app.js');
const editorComponent = read('src/components/OutlineEditor.js');
const bar = read('src/components/OutlineBar.js');
const bodyOf = (name) => {
  const start = app.indexOf(`  const ${name} = `);
  if (start === -1) throw new Error(`app.js has no ${name}`);
  const next = app.indexOf('\n  const ', start + 10);
  return app.slice(start, next === -1 ? undefined : next);
};

describe('Magnum Opus writes from the outline through the write flow, one draft at a time', () => {
  test('the run is created once with the app\'s chapter lookup and write, the step\'s task and the suggestion layer\'s decisions', () => {
    expect(app).toContain('outlineRunRef.current = createOutlineRun({');
    expect(app).toContain('findChapter: (chapterId) => findChapter(projectRef.current.structure, chapterId),');
    expect(app).toContain('setProject(prev => ({ ...prev, structure: updateChapter(prev.structure, chapterId, fn) }));');
    expect(app).toContain('writeStep: (options) => quickEditRef.current.writeStep({');
    expect(app).toContain('? stepTask({ beats: chapter.beats, beatId: options.beatId, projectKind: projectKind(current), language: current.language })');
    expect(app).toContain('suggestionsRef.current.onBlockDecision((event) => outlineRunRef.current.onBlockDecision(event));');
    expect((app.match(/onBlockDecision\(\(event\)/g) || []).length).toBe(1);
  });

  test('the outline run writes only the outline: no content of a chapter is set by it or by its commands', () => {
    const run = read('src/services/story/outlineRun.js');
    expect(run).not.toMatch(/content\s*:/);
    for (const name of ['writeFromOutline', 'writeNextStep', 'runProposeOutline', 'writeBeats', 'writeOutlineChapter', 'showOutlineEditor']) {
      expect(bodyOf(name)).not.toMatch(/content\s*:|updateChapterContent|setChapterText/);
    }
    // The proposals go into the chapter as proposals, never as steps or text
    expect(bodyOf('runProposeOutline')).toContain('ch => withProposals(ch, result.steps, startedAt)');
  });

  test('the stone, the menu, the Tekoäly tab and the Runko section start the same command; a disabled one says why', () => {
    expect(app).toContain("case 'magnum-opus-outline': writeFromOutline(); break;");
    expect(app).toContain('onClick: () => writeFromOutline()');
    expect(bodyOf('outlineCommands')).toContain('write: { onClick: () => writeFromOutline(chapter.id), disabled: !!writeReason, busy: writing, title: writeReason || MAGNUM_OPUS_TIP },');
    // The reasons and their order are outlineRun.js outlineCommandState's (tested there); no model rule (C-05)
    expect(bodyOf('outlineCommands')).toContain('const state = outlineCommandState({');
    expect(bodyOf('outlineCommands')).not.toMatch(/noDefaultModel|NO_MODEL_REASON/);
    expect(app).not.toContain('NO_MODEL_REASON');
    // The Tekoäly tab gives the command as the stone does: a chapter without an outline opens the editor (C-06)
    expect(bodyOf('outlineCommands')).toContain('start: { onClick: () => writeFromOutline(chapter.id), disabled: !!state.write.reason,');
    expect(app).toContain('const write = activeChapter ? outlineCommands(activeChapter).start : null;');
    // A chapter without an outline opens the Runko editor with the hint instead
    expect(bodyOf('writeFromOutline')).toContain('const action = startAction(run.open(id));');
    expect(bodyOf('writeFromOutline')).toContain("if (action === 'editor-hint') { showOutlineEditor(id, { hint: true }); return; }");
    expect(bodyOf('writeFromOutline')).toContain("if (action === 'noAI') { notify('warning', MESSAGES.noAI); return; }");
    // The command itself never sends a step: only the bar's button does (A-05)
    expect(bodyOf('writeFromOutline')).not.toMatch(/writeNextStep|writeNext\(/);
    expect(bodyOf('writeNextStep')).toContain('const result = await run.writeNext();');
    expect((app.match(/writeNextStep\(\)/g) || []).length).toBe(1);
  });

  test('the bar stands in the dock after pending suggestions; its command and place go to the run', () => {
    // The voice edit's comparison card left the dock in stage P11: its answer is suggestions, shown by the suggestion bar
    // The order is outlineRun.js dockOccupant (a running voice edit wins over the bar: the final review, S2-02)
    expect(app).toContain("return e('div', { className: 'faust-dock' }, occupant === 'outline' ? dockOutlineBar : occupant === 'voice' ? voiceBar : dockSuggestionBar);");
    expect(app).toContain('suggestionsPending: dockSuggestionsFirst,');
    expect(app).toContain('onPlace: (place) => outlineRunRef.current.setPlace(place),');
    expect(app).toContain('onWrite: () => writeNextStep(),');
    expect(app).toContain('onShow: () => showStepDraft(),');
    expect(app).toContain('held: waitReason(\'write\', sigilHeld()),');
    expect(bar).toContain("'aria-label': OUTLINE_RUN_TEXT.placeLabel");
    // Every control of the bar keeps the caret where the author put it for Kohdistimeen
    expect((bar.match(/onMouseDown: keep/g) || []).length).toBe(4);
    // The bar never accepts or rejects: the draft's own buttons do (its only callbacks are these four)
    expect(bar).not.toMatch(/acceptCurrent|rejectCurrent|acceptInsertBlock|rejectInsertBlock|controller/);
    expect(bar).toContain('export function OutlineBar({ view, onPlace, onWrite, onShow, onClose }) {');
    // Näytä luonnos only scrolls: the page goes to the draft, nothing of the text changes (A-01)
    expect(bodyOf('showStepDraft')).toContain('editor.scrollToPos(block.pos,');
    expect(bodyOf('showStepDraft')).not.toMatch(/setSelectionRange|acceptInsertBlock|updateChapterContent|dispatch/);
  });

  test('Ehdota runko and the failed step name their chapter; the notices are kept by chapter and closed by the next run and another project', () => {
    expect(bodyOf('runProposeOutline')).toContain("outlineNotices.close('propose', id);");
    // What the notices say is outlinePass.js proposeNotice's and stepNotice's (tested there, C-04 / C-07)
    expect(bodyOf('runProposeOutline')).toContain('const told = proposeNotice({');
    expect(bodyOf('runProposeOutline')).toContain("outlineNotices.put('propose', id, notify(kind, text, options));");
    expect(bodyOf('runProposeOutline')).toContain('action: showOutlineAction(id)');
    expect(app).toContain("const showOutlineAction = (chapterId) => ({ label: OUTLINE_TEXT.show, onClick: () => openOutlineRef.current(chapterId) });");
    expect(app).toContain('openOutlineRef.current = showOutlineEditor;');
    expect(bodyOf('stepGoneNotice')).toContain('const said = stepNotice(kind, text, titleOfChapter(chapterId));');
    // The run is made once: it reaches the notice of the newest render through a ref (C-11)
    expect(app).toContain('onGone: (kind, text) => stepGoneRef.current(options.chapterId, kind, text)');
    expect(app).toContain('stepGoneRef.current = stepGoneNotice;');
    expect(bodyOf('writeNextStep')).toContain("outlineNotices.close('step', current.chapterId);");
    expect(bodyOf('openProject')).toContain('outlineNotices.closeAll();');
    // Ehdota runko waits and holds like the other run commands, and a project switch drops its answer
    expect(bodyOf('runProposeOutline')).toContain("setAnalysisBusy('outline');");
    expect(bodyOf('runProposeOutline')).toContain('if (projectEpochRef.current !== epoch) return;');
  });
});

describe('the Runko editor: Tietopaneeli ▸ Luku and the card view', () => {
  test('the Luku tab has the section for the open chapter, also with Tekoäly pois and in a protected chapter', () => {
    expect(app).toMatch(/inspectorTab === 'chapter' && activeChapter && \(\(\) => \{\s*const commands = outlineCommands\(activeChapter\);\s*return e\(OutlineEditor, \{/);
    expect(app).not.toMatch(/!aiDisabled && [^\n]*e\(OutlineEditor/);
  });

  test('the card shows Runko: N askelta (or Lisää runko…) and opens the same editor in a popover; the press is the link\'s', () => {
    expect(app).toContain('}, outlineLabel(chapter.beats) || BEATS_TEXT.cardEmpty),');
    expect(app).toMatch(/className: 'faust-link faust-card__outline',[\s\S]{0,300}ev\.stopPropagation\(\);/);
    expect(app).toMatch(/e\(OutlineEditor, \{\s*chapter,\s*compact: true,/);
  });

  test('the editor writes through its two callbacks only, and its AI commands carry their reason on a span', () => {
    expect(editorComponent).not.toMatch(/setProject|electronAPI|getAIClient/);
    expect(editorComponent).toContain("e('span', { title: command.title || undefined, style: { display: 'block' } },");
    // The removals waiting for Kumoa are a list since fix round 1 of the P11 follow-up 2 (A-01)
    expect(editorComponent).toContain('onClick: () => { setRemoved([]); onChapter(ch => acceptProposals(ch, [proposal.id])); }');
    expect(editorComponent).toContain('onClick: () => onChapter(ch => rejectProposals(ch))');
    // Unmarked by hand, a step no longer says it was written from an accepted draft (C-13)
    expect(editorComponent).toContain('markDone(list, beat.id, false, { draftedAt: null })');
  });
});

describe('Kirjoita tekoälyn kanssa… and the old dialog', () => {
  test('the menu item and the Tekoäly tab open the write prompt of Pikamuokkaus', () => {
    expect(bodyOf('openWritePrompt')).toContain("quickEditRef.current.open({ mode: 'write' });");
    expect(app).toContain('onClick: () => openWritePrompt(),');
    expect(app).not.toMatch(/e\(ErrorBoundary, \{ label: 'Kirjoita tekoälyn kanssa'/);
    expect(app).not.toContain("'Lisää luvun loppuun')");
    expect(app).not.toContain("'Korvaa koko luku…'");
  });
});

describe('no path the stage touched writes model output into a chapter\'s text', () => {
  test('every write of a chapter\'s content in app.js is one of the known writers, none of them a model\'s answer', () => {
    // The writers that set `content:` on a chapter: the editor's change (typing, an accepted suggestion or draft) when
    // there is no history step, a change of another chapter through the history (Korvaa kaikki), and Palauta versio
    // (a stored version, the author's own act after a question)
    const writes = app.match(/ch => \(\{ \.\.\.ch, content: [^}]+\}\)/g) || [];
    expect(writes).toEqual([
      'ch => ({ ...ch, content: newContent, wordCount: words.length })',
      'ch => ({ ...ch, content: newContent, wordCount: countWords(newContent) })'
    ]);
    expect(bodyOf('restoreVersion')).toContain('restoreChapterVersion(ch, versionId, now)');
    // The replaced writers of the old Magnum Opus and of Kirjoita luku uudelleen are gone
    expect(app).not.toMatch(/content: result\.content|content: version\.content|newContent = result|new window\.(RefinementManager|BatchProcessor)/);
  });

  test('the callers of updateChapterContent are the editor and the author\'s own tools', () => {
    const callers = [];
    const re = /updateChapterContent\(/g;
    let match;
    while ((match = re.exec(app)) !== null) {
      const before = app.lastIndexOf('\n  const ', match.index);
      const name = /\n {2}const (\w+) = /.exec(app.slice(before, match.index + 1));
      callers.push(name ? name[1] : '?');
    }
    // The formatting tools (applyEdit), Korvaa (replaceCurrent) and Korvaa kaikki (setChapterText), and one call in the
    // render after the last const of the component (read here as dockSuggestionBar): the editor's onChange. Stage P9
    // removed Liminal Engine's Korvaa valittu teksti (applyAiSuggestion) and the keskustelu's Lisää luvun loppuun
    // (ClaudeChat onInsertText); stage P11 the voice edit's accept (acceptVoiceEdit), whose answer is suggestions now.
    // So no path writes model output into a chapter's content outside the suggestion layer and the draft block
    expect(Array.from(new Set(callers)).sort()).toEqual(['applyEdit', 'dockSuggestionBar', 'replaceCurrent', 'setChapterText'].sort());
    expect(app).not.toMatch(/acceptVoiceEdit|placeOldPathText/);
    expect(callers.filter(name => name === 'dockSuggestionBar')).toHaveLength(1);
    expect(callers).not.toEqual(expect.arrayContaining(['acceptContinuation', 'acceptRewrite', 'acceptExpansion', 'generateChapter']));
  });
});
