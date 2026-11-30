/**
 * @jest-environment node
 *
 * The wiring of the P11 follow-up 1 in the files Jest cannot run (app.js and the React components are ES modules),
 * read as text. The rules themselves are unit-tested with their modules.
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const APP = read('app.js');
const body = (source, name) => {
  const from = source.indexOf(`const ${name} = `);
  expect(from).toBeGreaterThan(-1);
  const next = source.indexOf('\n  const ', from + 10);
  return source.slice(from, next === -1 ? undefined : next);
};

describe('the usage rows of answers that could not be used', () => {
  test('every pass that reads the format of an answer tells the request layer of one it could not read', () => {
    for (const file of ['src/services/ai/reviewPass.js', 'src/services/ai/ledgerPass.js', 'src/services/ai/threadPass.js', 'src/services/ai/outlinePass.js', 'src/services/ai/summaryPass.js']) {
      const code = read(file);
      expect({ file, marks: /tellUnusable\(params(?: && params)?\.markUnusable, answer, 'unreadable'\)/.test(code) }).toEqual({ file, marks: true });
    }
    // The app's runners give them the client's markUnusable; the review controller gives its own client's
    for (const file of ['src/services/ai/ledgerPass.js', 'src/services/ai/threadPass.js', 'src/services/ai/outlinePass.js', 'src/services/ai/summaryPass.js']) {
      expect(read(file)).toContain('markUnusable: (answer, reason) => getAIClient().markUnusable(answer, reason)');
    }
    expect(read('src/services/review/reviewController.js')).toContain('(answer, reason) => given.ai.markUnusable(answer, reason)');
    // The voice edit's answer that came after its chapter was marked Ei tekoälylle
    expect(read('src/services/ai/quickEdit.js')).toMatch(/later\.code === 'noAI' \? 'marked_protected'/);
    // Uusi hahmo hands its client to builderResult
    expect(APP).toContain("builderResult('questions', outcome, {}, getAIClient())");
  });

  test('a request cut off by opening another project is stopped and logged once the switch is certain (A-06 of P1–P2; fix round 1 C-01 / A-02)', () => {
    // The question stops nothing: Peruuta, there or in the file dialog, leaves a running request alone, and a
    // project with no unsaved change is not asked
    const ask = body(APP, 'confirmLeavingProject');
    expect(ask).not.toContain('stopAndSettle');
    expect(ask).not.toContain('cancelAll');
    expect(ask).toContain("if (!unsavedChanges) return { left: leftBy(false), at: projectRef.current };");
    // The stop, the wait for its rows and the write into the file are leaveProject's
    const leave = body(APP, 'leaveProject');
    expect(leave).toContain('await getAIClient().stopAndSettle()');
    expect(leave).toContain('writeAfterStop({ left: leaving.left, changed, filePath })');
    expect(leave).toContain('window.electronAPI.autosaveProject({ projectData, filePath })');
    // It runs after the file is chosen and read, just before the other project opens
    const shown = body(APP, 'showLoadedProject');
    expect(shown.indexOf('normalizeProject(rawData)')).toBeLessThan(shown.indexOf('await leaveProject(leaving)'));
    expect(shown.indexOf('await leaveProject(leaving)')).toBeLessThan(shown.indexOf('openProject(data, filePath)'));
    const load = body(APP, 'loadProject');
    expect(load.indexOf('confirmLeavingProject()')).toBeLessThan(load.indexOf('window.electronAPI.loadProject()'));
    expect(load).toContain('await showLoadedProject(result.data, result.filePath, leaving)');
    expect(load).not.toContain('leaveProject(');
    expect(body(APP, 'loadRecentFile')).toContain('await showLoadedProject(result.data, filePath, leaving)');
    const fresh = body(APP, 'newProject');
    expect(fresh.indexOf('await leaveProject(leaving)')).toBeLessThan(fresh.indexOf('openProject(createDefaultProject(), null)'));
    // The file of a project saved under a new name in the same press is known to the write (the state is the next render's)
    expect(body(APP, 'saveProject')).toContain('filePathRef.current = result.path;');
    expect(body(APP, 'openProject')).toContain('filePathRef.current = filePath || null;');
  });

  test('Viimeisimmät pyynnöt shows the outcome words recentRequests gives', () => {
    expect(read('src/components/AiUsageLogSection.js')).toMatch(/recentRequests\(/);
  });
});

describe('the backlog of A2 (stages P1–P2)', () => {
  test('Ne ovat luetteloita is stored through the tree helper; the split view finds and lists a chapter under another one', () => {
    const panel = read('src/components/LanguagePanel.js');
    expect(panel).toContain('updateProject(prev => confirmDashLines(prev, chapterId, dashLines))');
    expect(panel).not.toMatch(/structure \|\| \[\]\)\.map\(item => \(item\.id === chapterId/);
    expect(APP).toContain('const refChapter = findChapter(project.structure, splitViewChapterId);');
    // Numbered by chapterNumbers since fix round 1 of the P11 follow-up 2 (review C-07); every item is still listed
    expect(APP).toContain('itemNumbers(project.structure).map((row) =>');
    expect(APP).not.toContain('project.structure.find(ch => ch.id === splitViewChapterId)');
  });

  // Fix round 1, review C-07: the sweep left three lists that read the top level only
  test('the split view\'s summaries, the collections and Kielen työkalut\'s other chapters read a chapter under another one', () => {
    expect(APP).toContain('itemNumbers(project.structure).map((row) => {\n                    const ch = row.chapter;\n                    const summary = readSummary(ch);');
    expect(APP).not.toContain('`${idx + 1}. ${ch.title || \'Nimetön luku\'}`');
    const collections = body(APP, 'getCollectionChapters');
    expect(collections.match(/flatChapters\(project\.structure\)\.filter\(/g)).toHaveLength(4);
    expect(collections).not.toContain('project.structure.filter(');
    const panel = read('src/components/LanguagePanel.js');
    expect(panel).toContain('for (const item of flatChapters(project.structure)) {');
    expect(panel).not.toContain('for (const item of project.structure || []) {');
  });

  test('the chapter form\'s comment says how the summary is saved now (review C-10)', () => {
    const form = read('src/components/Modals/ChapterSheetModal.js');
    expect(form).not.toContain('which alone sees synopsisAI');
    expect(form).toContain('withOwnSummary');
  });

  test('the line under a stale row starts under the row\'s label (review A-10)', () => {
    const row = read('src/components/ContextRow.js');
    expect(row.match(/className: 'faust-field__hint faust-context-row__note'/g)).toHaveLength(3);
    expect(read('styles/faust-components.css')).toMatch(/\.faust-context-row__note \{ margin-left: calc\(14px \+ var\(--sp-2\)\); \}/);
  });
});

describe('the backlog of A3 (stage P3)', () => {
  test('Tee tiivistelmä\'s tooltip comes from summaryTip', () => {
    expect(APP).toContain('tooltip: summaryTip(held),');
  });

  test('tyylinayte.html no longer shows the old Parannusehdotukset heading', () => {
    expect(read('tyylinayte.html')).not.toMatch(/>Parannusehdotukset</);
  });

  test('the review controller hears of Tekoäly pois from the settings store, not only from the next render', () => {
    expect(APP).toMatch(/aiOffNow: \(\) => getSettingsStore\(\)\.get\('aiOff', false\) === true/);
  });
});

describe('the backlog of A5 (stage P5)', () => {
  test('the thread confirmation is confirmProposals\'s; a second run keeps the waiting proposals (review C-07)', () => {
    expect(APP).toContain('confirmProposals(threadProposals, projectRef.current.plotThreads, { index, project: projectRef.current })');
    expect(APP).toContain('const waiting = keepWaiting(earlier, fresh.proposals.map(item => ({ ...item, model })));');
    expect(APP).not.toMatch(/threadFromProposal\(/);
  });

  test('the old marks count goes through formatCount (review C-08)', () => {
    expect(APP).toContain('`Vanhan tarkistuksen merkintöjä tämän luvun marginaalissa: ${formatCount(markCount)}`');
  });

  test('only the open card looks up its ledger entries; Yritä uudelleen repeats the slow run; the way back to a card (C-09, A-14)', () => {
    const panel = read('src/components/ReviewPanel.js');
    expect(panel).toContain('const entries = !active ? [] : ledgerRefs(finding).map((source) => {');
    expect(panel).toContain('onClick: slowAgain ? () => onRunThorough(choice) : startRun');
    // The chapter the passage opens in is remembered: only there does the tab lead back (fix round 1, C-04)
    expect(panel).toContain('controller.showEarlier(finding.id, live.chapterId);');
    expect(panel).toContain('const chapterId = controller.backToOrigin();');
    expect(panel).toContain("backToFinding: 'Näytä havainto'");
  });

  // Fix round 1, review A-03: on arrival the way back stood under the run buttons, out of view, and the passage on the
  // editor's last line
  test('the way back is the first thing of the tab and is scrolled into view; the passage stands in the middle of the editor', () => {
    const panel = read('src/components/ReviewPanel.js');
    expect(panel).toMatch(/e\(Section, null,\n\s+originPart,\n\s+e\('div', \{ className: 'faust-review__part' \}, checkPart\),/);
    expect(panel).toContain("const originPart = view.origin && onSelectChapter");
    expect(panel).toContain("if (originKey && originRef.current && originRef.current.scrollIntoView) originRef.current.scrollIntoView({ block: 'nearest' });");
    expect(panel).not.toContain("key: 'origin'");
    const reveal = body(APP, 'revealPassage');
    expect(reveal.indexOf("editor.scrollToPos(place.from)")).toBeGreaterThan(reveal.indexOf('editor.setSelectionRange(place.from, place.to);'));
  });

  // The lead's close, app review A-04: the line broke as `Tekoäly pois -` / `asetus` at 1024×640
  test('the run\'s lines keep Tekoäly pois -asetus whole on its line, the text unchanged', () => {
    const panel = read('src/components/ReviewPanel.js');
    expect(panel).toContain("const WHOLE_TERM = /(Tekoäly pois -asetus)/;");
    expect(panel).toContain("e('span', { key: at, style: { whiteSpace: 'nowrap' } }, part)");
    expect(panel).toContain("set.lines.map((line, index) => e('div', { key: index }, keepTerms(line)))");
    expect(panel).toContain("last.lines.map((line, index) => e('div', { key: index }, keepTerms(line)))");
    expect(panel).toContain(': keepTerms(line));');
    expect(panel).not.toMatch(/lines\.map\(\(line, index\) => e\('div', \{ key: index \}, line\)\)/);
  });

  test('the first chapter label of Avoimet lupaukset has its gap under the hint (A-12)', () => {
    expect(read('styles/faust-components.css')).toContain('.faust-field__hint + .faust-ledger__entries > .faust-ledger__where:first-child { margin-top: var(--sp-2); }');
  });
});
