/**
 * @jest-environment node
 */
// Jatkuvuuskirja in the app (long-manuscript stage P4): what cannot be run under Jest is read from the source.
// The panel is its own file and app.js only mounts it; the extraction waits for the other AI commands and holds
// them; its entries reach a chapter only through the chapter tree's helpers; and no path of the feature writes
// a chapter's text.
const fs = require('fs');
const path = require('path');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', '..', file), 'utf8');
const APP = read('app.js');
const PANEL = read('src/components/LedgerPanel.js');
const LEDGER = read('src/services/story/ledger.js');
const PASS = read('src/services/ai/ledgerPass.js');
// The P11 follow-up 2: the form's logic moved out of the panel (review C-09 of stage P4)
const FORM = read('src/services/story/ledgerForm.js');
const MAIN = read('electron.js');
const body = (name) => {
  const from = APP.indexOf(`const ${name} = `);
  expect(from).toBeGreaterThan(-1);
  const next = APP.indexOf('\n  const ', from + 10);
  return APP.slice(from, next === -1 ? undefined : next);
};
// Code without its comments: a rule about what the code does must not be met, or broken, by a comment
const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

describe('the panel in the right column', () => {
  test('app.js mounts LedgerPanel in the slot of Kielen työkalut and keeps it mounted', () => {
    expect(APP).toContain("import { LedgerPanel } from './src/components/LedgerPanel.js';");
    expect(APP).toMatch(/e\('aside', \{ className: 'faust-aipanel faust-ledgerpanel', 'data-state': ledgerOpen \? 'open' : 'closed', 'aria-label': 'Jatkuvuuskirja' \},/);
    expect(APP).toMatch(/e\(LedgerPanel, \{\s*key: projectEpoch,\s*open: ledgerOpen,/);
  });

  test('one right-column panel at a time: the panel opened last closes the others, and Jatkuvuuskirja is one of them', () => {
    expect(APP).toContain('const rightNow = { inspector: showInspector, engine: engineShown, language: !!languagePanel, ledger: ledgerOpen };');
    expect(APP).toContain("if (opened !== 'ledger' && rightNow.ledger) setLedgerOpen(false);");
    expect(APP).toContain('const rightColumnOpen = rightNow.inspector || rightNow.engine || rightNow.language || rightNow.ledger;');
    expect(APP).toContain('const closeRightColumn = () => { setShowInspector(false); setAiAssistantOpen(false); setLanguagePanel(null); setLedgerOpen(false); };');
    // Focus mode closes it and brings it back as it was
    expect(APP).toMatch(/panelsBeforeFocusRef\.current = \{[^}]*languagePanel, ledgerOpen \};/);
    expect(APP).toContain('setLedgerOpen(!!before.ledgerOpen);');
  });

  test('closing it gives the place back to the Tietopaneeli it displaced, as Kielen työkalut does (review A-02)', () => {
    // The panel that opens remembers whether Tietopaneeli was there; another panel that opens forgets it
    expect(APP).toContain("rightDisplacedRef.current = opened === 'language' || opened === 'ledger' ? !!rightNow.inspector : false;");
    const close = body('closeLedgerPanel');
    expect(close).toMatch(/const giveBack = rightDisplacedRef\.current;\s*rightDisplacedRef\.current = false;\s*closePanelKeepingFocus\('\.faust-ledgerpanel', \(\) => setLedgerOpen\(false\)\);\s*if \(giveBack\) showInspectorTab\(\);/);
    // The same words in the two closers: one rule, two panels
    expect(body('closeLanguagePanel')).toMatch(/const giveBack = rightDisplacedRef\.current;\s*rightDisplacedRef\.current = false;[\s\S]*if \(giveBack\) showInspectorTab\(\);/);
    expect(APP).toContain("e(ErrorBoundary, { label: 'Jatkuvuuskirja', onDismiss: closeLedgerPanel },");
    expect(APP).toMatch(/open: ledgerOpen,\s*onClose: closeLedgerPanel,/);
  });

  test('a view opens from its top: the three views share one scrolling element (review A-03)', () => {
    // Fix round 1 of the P11 follow-up 2 (C-06): the view the next render draws is kept in a ref, for a question answered later
    expect(PANEL).toMatch(/const showView = \(next\) => \{\s*if \(next !== viewRef\.current && bodyRef\.current\) bodyRef\.current\.scrollTop = 0;\s*viewRef\.current = next;\s*setView\(next\);\s*\};/);
    expect(PANEL).toContain("e(Segmented, { value: view, onChange: showView, items: VIEWS, label: 'Näkymä' })");
    expect(PANEL).toContain("e('div', { className: 'faust-panel__body', ref: bodyRef,");
    // No other path changes the view
    expect(code(PANEL).match(/setView\(/g)).toHaveLength(1);
  });

  test('Muokkaa: a link the name gives by itself follows a corrected name; a link the author picked stays (review C-05)', () => {
    // Since stage P6 the name is read with Voikko's base forms when the app has them (lemmaTable is null otherwise)
    expect(PANEL).toContain('linkTouched: linkPicked(entry.subject, entry.subjectId, codex, lemmaTable),');
    // The rule is ledgerForm.js changedForm's (the P11 follow-up 2; unit-tested in ledgerForm.test.js)
    expect(PANEL).toContain('const changeForm = (patch) => setForm((current) => changedForm(current, patch, codex, lemmaTable));');
    expect(FORM).toContain("if (typeof given.subject === 'string' && !next.linkTouched) next.subjectId = linkSubject(given.subject, codex, lemmas);");
    expect(PANEL).toContain('const { table: lemmaTable, active: lemmaActive } = useLemmas();');
    // A link nobody picked follows the table when the typed name's words have been analysed
    expect(PANEL).toContain('const id = linkSubject(current.subject, codex, lemmaTable);');
    // The new entry's links are made by ledgerForm.js planSave with the panel's codex and table (the P11 follow-up 2)
    expect(PANEL).toContain('planSave(form, { chapter, chapterId, text, project, codex, lemmas: lemmaTable, deps: DEPS, now: now() })');
    expect(PANEL).toContain("onChange: (ev) => onChange({ subjectId: ev.target.value || null, linkTouched: true })");
  });

  test('it opens from Työkalut, from the head of Tarinakansio and from Kirjaa valinta… of the manuscript', () => {
    expect(MAIN).toContain("item('Jatkuvuuskirja', 'show-ledger'),");
    expect(MAIN).toContain("{ label: 'Kirjaa valinta…', click: () => menuAction('ledger-add-selection') }");
    expect(APP).toContain("case 'show-ledger': setLedgerOpen(true); break;");
    expect(APP).toContain("case 'ledger-add-selection': askLedgerEntry(); break;");
    // A docked panel is never open inside focus mode: both commands leave it first
    expect(APP).toMatch(/const LEAVES_FOCUS = \[[\s\S]*?'show-ledger', 'ledger-add-selection'\s*\];/);
    expect(APP).toContain('onToggleLedger: () => (ledgerOpen ? closeLedgerPanel() : setLedgerOpen(true))');
    const codex = read('src/components/CodexPanel.js');
    expect(codex).toMatch(/action: typeof onToggleLedger === 'function' \? e\(IconButton, \{[\s\S]{0,200}label: 'Jatkuvuuskirja',/);
  });

  test('a right click in the manuscript is reported to main also when no AI command can be offered', () => {
    // Kirjaa valinta… is local: with Tekoäly pois and in a chapter marked Ei tekoälylle Pikamuokkaus reports nothing
    expect(APP).toContain('aiHost: manuscriptHostRef.current,');
    expect(APP).toMatch(/intent\.type === 'contextmenu'[\s\S]{0,200}api\.reportManuscriptContext\(\{ x: intent\.x, y: intent\.y, hasSelection: !!intent\.hasSelection, actions: \[\] \}\);\s*\}\s*quickEditRef\.current\.host\.handle\(intent, view\);/);
  });

  test('the panel\'s words are those of the contract', () => {
    for (const word of ['Jatkuvuuskirja', 'Tämä luku', 'Koko kirja', 'Avoimet lupaukset', 'Poimi kirjaukset', 'Poimitaan kirjauksia…',
      'Uusi kirjaus…', 'Kirjaa valinta…', 'Vahvista', 'Muokkaa', 'Hylkää', 'Vahvista kaikki', 'Kuka tai mikä',
      'Poiminta löytää osan. Lisää puuttuvat itse.']) {
      expect(PANEL).toContain(`'${word}'`);
    }
    expect(LEDGER).toContain("changed: 'Lähde muuttunut'");
    expect(LEDGER).toContain("changedTip: 'Kohta, johon kirjaus viittaa, on muuttunut tai poistettu.'");
    // Counts through the helpers, never a bare number glued to a word
    expect(PANEL).toContain('entryCount(');
    expect(PANEL).toContain('formatCount(');
  });

  test('a command from outside opens what it names: a form for Kirjaa valinta…, the list alone for a notice\'s Näytä', () => {
    expect(APP).toContain("setLedgerRequest(prev => ({ tick: prev.tick + 1, kind: picked ? 'selection' : 'new', selection: picked }));");
    expect(APP).toContain("setLedgerRequest(prev => ({ tick: prev.tick + 1, kind: 'show', selection: null }));");
    expect(PANEL).toMatch(/if \(request\.kind === 'selection'\) openFromSelection\(request\.selection\);\s*else if \(request\.kind === 'new'\) openNew\(\);/);
  });

  test('Tekoäly pois hides Poimi kirjaukset and not the panel; a chapter marked Ei tekoälylle says why it cannot be extracted', () => {
    expect(PANEL).toMatch(/const extraction = !aiDisabled && e\(/);
    expect(PANEL).toContain('const reason = noAI ? MESSAGES.noAI : other ? TEXT.elsewhere : held ? `${TEXT.extract}: ${held}` : noModel ? TEXT.noModel : null;');
    expect(PANEL).toMatch(/title: reason \|\| TEXT\.extractTip,\s*disabled: !!reason \|\| !!mine,/);
    // The hand-made entry does not depend on either
    expect(PANEL).toMatch(/const byHand = e\('div', \{ className: 'faust-ledger__buttons' \},\s*e\('button', \{ type: 'button', className: 'faust-btn faust-btn--sm faust-ledger__new', onClick: openNew \}, TEXT\.newEntry\),/);
  });
});

describe('the extraction in the app', () => {
  const run = body('runLedgerExtraction');

  test('it goes through the one request layer: no old caller', () => {
    expect(APP).toContain("import { runChapterLedger, extractionReport, LEDGER_PASS_TEXT } from './src/services/ai/ledgerPass.js';");
    expect(run).toContain('runChapterLedger({');
    for (const old of ['callAIWithMode', 'claudeAPI', 'claudeAPIStream']) {
      expect(run).not.toContain(old);
      expect(code(PASS)).not.toContain(old);
      expect(code(PANEL)).not.toContain(old);
    }
    expect(PASS).toContain("request: (options) => getAIClient().request({ role: 'analysis', ...options, retryOnEmpty: true }),");
    expect(PASS).toMatch(/getContextSession\(\)\.build\(\{\s*task, project: getProject\(\), chapterId, text, role: 'analysis', answerTokens: task\.answerTokens, measure\s*\}\)/);
  });

  test('it waits for the other AI commands and holds them while it runs', () => {
    expect(run).toContain("if (!activeChapter || aiDisabled || sigilBusy('ledger')) return;");
    expect(run).toContain("if (chapterNoAI) { notify('warning', MESSAGES.noAI); return; }");
    expect(run).toContain("setAnalysisBusy('ledger');");
    expect(run).toMatch(/finally \{\s*ledgerRunRef\.current = null;\s*setLedgerRun\(null\);\s*setAnalysisBusy\(null\);\s*\}/);
    // The panel's button gets the reason; the tiles get theirs through sigilHeld, which reads the same state
    expect(APP).toContain("held: analysisBusy === 'ledger' ? null : waitReason('ledger', sigilHeld()),");
    expect(APP).toContain('const toolsOff = tooShort || isGenerating || !!analysisBusy;');
  });

  test('its entries are proposals written through the chapter tree, and a result of another project is dropped', () => {
    expect(run).toContain('if (projectEpochRef.current !== epoch) return;');
    expect(run).toContain('const chapter = findChapter(projectRef.current.structure, chapterId);');
    expect(run).toContain('structure: updateChapter(prev.structure, chapterId, ch => ({ ...ch, ledger: addProposals(ch, result.drafts, meta).ledger }))');
    expect(LEDGER).toMatch(/source: 'model', status: 'proposed', model: info\.model, logId: info\.logId, now: info\.now/);
  });

  test('its notice names the chapter, is kept by chapter and reads its action through a ref', () => {
    // A stop that Tekoäly pois made is marked as such (the final review, S3-F04)
    expect(run).toContain("const report = extractionReport(cutByAiOff ? { ...result, cutBy: 'ai_off' } : result, merged, titleOfChapter(chapterId));");
    expect(run).toContain("ledgerNotices.close('run', chapterId);");
    expect(run).toContain("if (stays) ledgerNotices.put('run', chapterId, notice);");
    expect(APP).toContain('const showLedgerAction = (chapterId) => ({ label: LEDGER_PASS_TEXT.show, onClick: () => openLedgerRef.current(chapterId) });');
    expect(APP).toContain('openLedgerRef.current = openChapterLedger;');
    // Another project closes what the one before left on screen
    expect(body('openProject')).toContain('ledgerNotices.closeAll();');
  });
});

describe('nothing of Jatkuvuuskirja writes a chapter\'s text', () => {
  test('the panel, the ledger module and the pass never assign or spread a `content` into a chapter', () => {
    // The panel's and the form's only writes: chapter.ledger through updateChapter
    const writes = [...(code(PANEL).match(/\{ \.\.\.ch, [^}]*\}/g) || []), ...(code(FORM).match(/\{ \.\.\.ch, [^}]*\}/g) || [])];
    expect(writes.length).toBeGreaterThan(0);
    for (const write of writes) expect(write).toMatch(/^\{ \.\.\.ch, ledger: [^,}]+ \}$/);
    // An object made of a chapter with a `content` of its own: none, but the form's read-only copy for a check (the live
    // text of the open chapter; ledgerForm.js planSave)
    const CHAPTER_WITH_CONTENT = /\{\s*\.\.\.\w+(?:\.\w+)?\s*,[^{}]*\bcontent\s*:/g;
    for (const source of [LEDGER, PASS, PANEL]) expect(code(source).match(CHAPTER_WITH_CONTENT)).toBeNull();
    expect(code(FORM).match(CHAPTER_WITH_CONTENT)).toEqual(['{ ...ctx.chapter, content:']);
    expect(PANEL).toContain('const plan = planSave(form, { chapter, chapterId, text, project, codex, lemmas: lemmaTable, deps: DEPS, now: now() });');
    for (const source of [PANEL, LEDGER, PASS, FORM]) {
      expect(code(source)).not.toMatch(/\.content\s*=[^=]/);
      expect(code(source)).not.toMatch(/updateChapterContent|setChapterText|proposeChanges|\.propose\(/);
    }
  });

  test('the app\'s own writers of the feature write the ledger field only', () => {
    const run = body('runLedgerExtraction');
    expect(run).not.toMatch(/content\s*:/);
    expect(APP).toMatch(/updateChapter: \(chapterId, fn\) => \{\s*setProject\(prev => \(\{ \.\.\.prev, structure: updateChapter\(prev\.structure, chapterId, fn\) \}\)\);\s*setUnsavedChanges\(true\);\s*\},\s*onReveal: revealPassage,/);
    // Showing a quote selects text in the editor; it changes none
    const reveal = body('revealPassage');
    expect(reveal).toContain('editor.setSelectionRange(place.from, place.to);');
    expect(reveal).not.toMatch(/updateChapterContent|setProject\(/);
  });

  test('the entries follow the text in the project setter\'s one pass, with no second mechanism', () => {
    const mapping = read('src/editor/annotationMapping.js');
    expect(mapping).toContain("const { reanchorLedger } = require('../services/story/ledger.js');");
    expect(mapping).toContain('let followed = followLedger(old, followChapter(old, chapter, known), known);');
    expect(APP).toContain('stampEdits(prev, followEdits(prev, typeof update === \'function\' ? update(prev) : update, edit), edit))).current;');
    // No other caller re-anchors on a text change: the panel and the writers only read the place as it stands
    expect(code(APP)).not.toContain('reanchorLedger');
  });
});
