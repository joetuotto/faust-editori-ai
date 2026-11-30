/**
 * @jest-environment node
 *
 * The final review of the long-manuscript program, fix round 1 (30 Nov 2026): the findings S1-F01, S1-F02, S2-02, S2-04,
 * S2-05, S3-F01, S3-F02, S3-F03, S3-F04 (Poimi kirjaukset), S3-F06, S3-F07, K-03 and K-05, as unit tests of the pure
 * parts and wiring tests of the components that draw them. S2-01, S2-03, S2-07, K-02 and the book run of S3-F04 have
 * their tests beside the module's own (quickEdit, answerIssues, assistantTools, proofreadPass, reviewController).
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

const { dockOccupant, draftScrollStep } = require('../../src/services/story/outlineRun');
const { BEATS, BEATS_TEXT, acceptAllCommand, acceptProposals, normalizeBeats } = require('../../src/services/story/beats');
const { ASSISTANT_TEXT } = require('../../src/services/ai/assistantSession');
const { SUMMARY_ONLY } = require('../../src/services/review/findings');
const { folderCases } = require('../../src/services/story/codex');
const { extractionReport } = require('../../src/services/ai/ledgerPass');
const { proposeTask, proposeRules, runOutline } = require('../../src/services/ai/outlinePass');
const { deniesItself } = require('../../src/services/ai/reviewPass');
const { CONNECTION_TEST, connectionTestStatus } = require('../../src/services/ai/aiClient');

const FICTION = { genre: 'fiction', language: 'fi' };
const NONFICTION = { genre: 'nonfiction', language: 'fi' };

describe('S2-02: the dock shows a running voice edit over the outline bar', () => {
  test('dockOccupant: suggestions first, a running voice edit, the outline bar, the voice bar for a selection', () => {
    expect(dockOccupant({ suggestionsPending: true, outline: true, voiceShown: true, voiceActive: true })).toBe('suggestions');
    // Listening (or its request runs): the author must see it whatever else is open
    expect(dockOccupant({ outline: true, voiceShown: true, voiceActive: true })).toBe('voice');
    // An idle voice bar for a selection: the outline bar keeps the dock (Kohdistimeen reads the selection)
    expect(dockOccupant({ outline: true, voiceShown: true, voiceActive: false })).toBe('outline');
    expect(dockOccupant({ outline: false, voiceShown: true })).toBe('voice');
    expect(dockOccupant({ outline: true })).toBe('outline');
    expect(dockOccupant({})).toBe('suggestions');
    expect(dockOccupant(null)).toBe('suggestions');
    // A voice edit without its bar (no selection, AI off, a protected chapter) shows nothing of it
    expect(dockOccupant({ outline: true, voiceShown: false, voiceActive: true })).toBe('outline');
  });

  test('app.js draws the dock by dockOccupant, with the voice edit listening or processing as active', () => {
    const app = read('app.js');
    expect(app).toContain("voiceActive: voiceState === 'listening' || voiceState === 'processing'");
    expect(app).toContain("return e('div', { className: 'faust-dock' }, occupant === 'outline' ? dockOutlineBar : occupant === 'voice' ? voiceBar : dockSuggestionBar);");
    expect(app).not.toContain('dockOutlineBar || (voiceBarShown ? voiceBar : dockSuggestionBar)');
  });
});

describe('S1-F01: Näytä luonnos brings the draft\'s buttons above the bar', () => {
  test('draftScrollStep: the draft\'s foot 16 px above the bar; nothing when it is clear or the dock is empty', () => {
    // 1024 × 640 as the reviewer measured it: the bar 478–596, the draft's row 570–595
    expect(draftScrollStep({ blockBottom: 595, barTop: 478 })).toBe(133);
    expect(draftScrollStep({ blockBottom: 651, barTop: 738 })).toBe(0);
    expect(draftScrollStep({ blockBottom: 500, barTop: null })).toBe(0);
    expect(draftScrollStep({ blockBottom: 470, barTop: 478, gap: 4 })).toBe(0);
    expect(draftScrollStep({ blockBottom: 480.4, barTop: 478, gap: 0 })).toBe(3);
    expect(draftScrollStep({})).toBe(0);
  });

  test('showStepDraft measures the drawn block and the dock\'s occupant after the page has moved', () => {
    const app = read('app.js');
    const at = app.indexOf('const showStepDraft = () => {');
    const body = app.slice(at, app.indexOf('};', app.indexOf('}));', at)) + 2);
    expect(body).toContain("scroller.querySelector('.cm-faust-block')");
    expect(body).toContain("page.querySelector(':scope > .faust-dock > *')");
    expect(body).toContain('const step = draftScrollStep({ blockBottom: drawn.getBoundingClientRect().bottom, barTop });');
    expect(body).toContain('if (step > 0) scroller.scrollTop += step;');
  });
});

describe('S1-F02: the card view\'s Runko popover stays inside the card view, up and down too', () => {
  test('Popover keeps withinRef as its ceiling and floor', () => {
    const ui = read('src/components/ui.js');
    expect(ui).toContain('const ceiling = boxed ? Math.max(margin, withinRect.top + margin) : margin;');
    expect(ui).toContain('boxed ? withinRect.bottom - margin : Infinity');
    expect(ui).toContain('const above = rect.top - gap - ceiling;');
    // The card view gives its box
    expect(read('app.js')).toContain('withinRef: corkboardRef,');
  });
});

describe('S2-04: the voice edit marks an answer it dropped', () => {
  test('the client quickEdit gets has markUnusable', () => {
    const setup = read('src/services/ai/quickEditSetup.js');
    expect(setup).toContain('markUnusable: (result, reason) => ai.markUnusable(result, reason),');
  });
});

describe('S2-05: Hyväksy kaikki at the cap says how many it takes', () => {
  test('acceptAllCommand: all fit, some fit, none fit', () => {
    expect(acceptAllCommand(10, 7)).toEqual({ label: 'Hyväksy kaikki (7)', disabled: false, title: undefined });
    expect(acceptAllCommand(33, 7)).toEqual({ label: 'Hyväksy kaikki (7)', disabled: false, title: undefined });
    expect(acceptAllCommand(39, 7)).toEqual({ label: 'Hyväksy ensimmäinen', disabled: false, title: 'Runkoon mahtuu vielä 1 askel. 6 ehdotusta jää odottamaan.' });
    expect(acceptAllCommand(37, 7)).toEqual({ label: 'Hyväksy 3 ensimmäistä', disabled: false, title: 'Runkoon mahtuu vielä 3 askelta. 4 ehdotusta jää odottamaan.' });
    expect(acceptAllCommand(36, 5).title).toBe('Runkoon mahtuu vielä 4 askelta. 1 ehdotus jää odottamaan.');
    expect(acceptAllCommand(BEATS.MAX_BEATS, 7)).toEqual({ label: 'Hyväksy kaikki (7)', disabled: true, title: BEATS_TEXT.full });
  });

  test('what the button says is what acceptProposals does', () => {
    const beats = Array.from({ length: 37 }, (_unused, i) => ({ id: `b${i}`, text: `Askel ${i + 1}.`, done: false, draftedAt: null }));
    const proposals = Array.from({ length: 7 }, (_unused, i) => ({ id: `p${i}`, text: `Ehdotus ${i + 1}.` }));
    const after = acceptProposals({ id: 'c1', beats, beatProposals: proposals, beatProposalsAt: '2026-11-30T08:00:00.000Z' });
    expect(normalizeBeats(after.beats)).toHaveLength(40);
    expect(after.beatProposals.map(item => item.id)).toEqual(['p3', 'p4', 'p5', 'p6']);
  });

  test('OutlineEditor draws the button from acceptAllCommand', () => {
    const editor = read('src/components/OutlineEditor.js');
    expect(editor).toContain('const acceptAll = acceptAllCommand(beats.length, proposals.length);');
    expect(editor).toContain('}, acceptAll.label))),');
  });
});

describe('S3-F01 and S3-F02: the folder by its name in a nonfiction project', () => {
  test('Liminal Engine\'s empty hint and the summary-only chip', () => {
    expect(ASSISTANT_TEXT.emptyHint(folderCases(NONFICTION).of)).toMatch(/^Liminal Engine näkee Käsikirjoituksen kansion, Jatkuvuuskirjan/);
    expect(ASSISTANT_TEXT.emptyHint(folderCases(FICTION).of)).toMatch(/^Liminal Engine näkee Tarinakansion, Jatkuvuuskirjan/);
    expect(ASSISTANT_TEXT.emptyHint()).toBe(ASSISTANT_TEXT.emptyHint('Tarinakansion'));
    expect(SUMMARY_ONLY.hintFor(folderCases(NONFICTION).into)).toBe('Havainto ei nojaa Jatkuvuuskirjan kirjaukseen eikä Käsikirjoituksen kansioon. Tiivistelmästä voi puuttua yksityiskohtia: tarkista kohta aiemmasta luvusta.');
    expect(SUMMARY_ONLY.hintFor(folderCases(FICTION).into)).toBe(SUMMARY_ONLY.hint);
  });

  test('the panels pass the project\'s folder', () => {
    expect(read('src/components/AssistantPanel.js')).toContain('hint: ASSISTANT_TEXT.emptyHint(folderCases(project).of)');
    expect(read('src/components/ReviewPanel.js')).toContain('title: SUMMARY_ONLY.hintFor(folderCases(project).into)');
  });
});

describe('S3-F03: a long chip wraps inside its card', () => {
  test('the class exists and the noCompare chip has it', () => {
    const css = read('styles/faust-components.css');
    expect(css).toMatch(/\.faust-chip--wrap\s*\{[^}]*white-space: normal;[^}]*\}/);
    expect(css).toMatch(/\.faust-chip--wrap\s*\{[^}]*height: auto;/);
    expect(read('src/components/ReviewPanel.js')).toContain("e('span', { className: 'faust-chip faust-chip--plain faust-chip--wrap' }, TEXT.noCompare)");
  });
});

describe('S3-F04: Poimi kirjaukset cut by Tekoäly pois says so', () => {
  test('extractionReport with cutBy ai_off; the author\'s stop as before', () => {
    expect(extractionReport({ outcome: 'stopped', cutBy: 'ai_off' }, { added: 0 }, 'Pitkä luku')).toMatchObject({
      kind: 'info', text: 'Poiminta keskeytyi luvussa ”Pitkä luku”. Tekoäly pois -asetus on päällä.', open: false
    });
    expect(extractionReport({ outcome: 'stopped', cutBy: 'ai_off' }, { added: 2 }, 'Pitkä luku')).toMatchObject({
      text: 'Poiminta keskeytyi luvussa ”Pitkä luku”. Tekoäly pois -asetus on päällä. 2 uutta kirjausta ehti valmistua.', open: true
    });
    expect(extractionReport({ outcome: 'stopped' }, { added: 2 }, 'Pitkä luku').text).toBe('Poiminta pysäytettiin luvussa ”Pitkä luku”. 2 uutta kirjausta ehti valmistua.');
    expect(extractionReport({ outcome: 'stopped' }, { added: 0 }, 'Pitkä luku').text).toBe('Pyyntö pysäytettiin.');
  });

  test('the app marks a stop that came with Tekoäly pois on; the book run carries the chapter\'s cut', () => {
    expect(read('app.js')).toContain("const cutByAiOff = result.outcome === 'stopped' && getSettingsStore().get('aiOff', false) === true;");
    expect(read('src/services/review/reviewController.js')).toContain("...(!gone && summary.cutBy === 'ai_off' ? { cutBy: 'ai_off' } : null)");
  });
});

describe('S3-F06: Ehdota runko in a nonfiction project', () => {
  test('the nonfiction task has its own role and rules; the fiction task is as it was', () => {
    const fiction = proposeTask({ beats: [], projectKind: 'fiction' });
    expect(fiction).not.toHaveProperty('role');
    expect(fiction.rules).toEqual(proposeRules());
    expect(proposeTask({ beats: [] })).toEqual(fiction);
    const nf = proposeTask({ beats: [{ id: 'b1', text: 'Silakkamarkkinoiden synty.', done: false }], projectKind: 'nonfiction' });
    expect(nf.role).toBe('Olet kustannustoimittaja. Suunnittelet tietokirjan käsikirjoituksen luvulle rungon.');
    const text = [nf.role, ...nf.rules, nf.instruction].join('\n');
    expect(text).not.toMatch(/kohtaus|vuorosan|kuka toimii|tapahtuu/);
    expect(nf.rules.join('\n')).toContain('mitä luvussa käsitellään tai esitetään');
    expect(nf.instruction).toBe('Ehdota luvun rungolle jatkoa: mitä luvussa käsitellään nykyisten askelten jälkeen.');
  });

  test('runOutline builds the task of the project\'s kind; runChapterOutline reads the kind from the project', async () => {
    const tasks = [];
    const build = (task) => { tasks.push(task); return { system: 's', messages: [{ role: 'user', content: 'u' }], budgetTokens: 1000 }; };
    const request = () => ({ result: Promise.resolve({ ok: true, text: 'ASKEL: Markkinoiden synty.', model: 'm' }), cancel: () => {} });
    await runOutline({ build, request, beats: [], chapterId: 'c1', projectKind: 'nonfiction' }).done;
    expect(tasks.every(task => task.role === 'Olet kustannustoimittaja. Suunnittelet tietokirjan käsikirjoituksen luvulle rungon.')).toBe(true);
    expect(read('src/services/ai/outlinePass.js')).toContain('projectKind: projectKind(project),');
  });

  test('the Runko section speaks of what a nonfiction chapter treats', () => {
    expect(BEATS_TEXT.hintNonfiction).not.toMatch(/kohtau/);
    expect(read('src/components/OutlineEditor.js')).toContain('nonfiction ? BEATS_TEXT.hintNonfiction : BEATS_TEXT.hint');
    expect((read('app.js').match(/nonfiction: projectKind\(project\) === 'nonfiction'/g) || []).length).toBe(2);
  });
});

describe('S3-F07: an English self-denial is dropped like Ei ristiriitaa', () => {
  test('the openings in English; a finding in English stays', () => {
    for (const note of ['No contradiction: the key opens the chest on the island as before.', 'No contradictions.', 'Consistent with K3.', '– No finding.', '"No contradiction"']) {
      expect([note, deniesItself({ note })]).toEqual([note, true]);
    }
    for (const note of ['Contradiction: her eyes were blue in chapter 1.', 'Inconsistent: the wrist was the left one.', 'Consistently, the key is silver here but iron in K2.', 'No one saw the key, yet in K2 Anna holds it.']) {
      expect([note, deniesItself({ note })]).toEqual([note, false]);
    }
  });
});

describe('K-03: Testaa yhteys on the request layer', () => {
  test('connectionTestStatus: the time of an answer, a stop, a failure in the request layer\'s sentence', () => {
    const seconds = (ms) => (ms / 1000).toFixed(1).replace('.', ',');
    expect(connectionTestStatus({ ok: true, ms: 10500, text: 'toimii' }, seconds)).toEqual({ kind: 'ok', text: 'Yhteys toimii: malli vastasi 10,5 sekunnissa.' });
    // An answer that came is a connection, whatever its words
    expect(connectionTestStatus({ ok: true, ms: 900, text: '', stopReason: 'max_tokens' }, seconds).kind).toBe('ok');
    expect(connectionTestStatus({ ok: true, cancelled: true }, seconds)).toEqual({ kind: 'info', text: 'Pyyntö pysäytettiin.' });
    expect(connectionTestStatus({ ok: false, error: { code: 'no_model', message: 'Claude-mallia ei ole valittu. Valitse malli tietopaneelin Tekoäly-välilehdellä.' } }, seconds))
      .toEqual({ kind: 'error', text: 'Claude-mallia ei ole valittu. Valitse malli tietopaneelin Tekoäly-välilehdellä.' });
    expect(connectionTestStatus(null, seconds)).toEqual({ kind: 'error', text: 'Tekoälypyyntö epäonnistui: sovellus ei palauttanut vastausta.' });
    expect(CONNECTION_TEST).toMatchObject({ action: 'connection-test', label: 'Testaa yhteys', question: 'Vastaa yhdellä sanalla: toimii' });
  });

  test('the panel sends through aiClient with its usage row; main and the preload have no channel of their own', () => {
    const panel = read('src/components/AIProviderSettings.js');
    expect(panel).toContain('const result = await getAIClient().request({');
    expect(panel).toContain("meta: { action: CONNECTION_TEST.action, actionLabel: CONNECTION_TEST.label, instruction: '' }");
    expect(panel).toContain("thinking: 'off',");
    expect(panel).not.toContain('aiTestProvider');
    expect(read('preload.js')).not.toMatch(/aiTestProvider|ai:test-provider/);
    expect(read('electron.js')).not.toMatch(/ipcMain\.handle\('ai:test-provider'|function (getClaudeClient|createCherryClient|createDirectClient)\(/);
  });
});

describe('K-05: Vie… knows a chapter under another chapter', () => {
  test('the dialog\'s chapters are every chapter with text in reading order, as the export takes them', () => {
    const app = read('app.js');
    expect(app).toContain('const exportItems = flatChapters(project.structure);');
    expect(app).toContain('const exportableChapters = exportItems');
    expect(app).toContain('skipped: exportItems.length - exportableChapters.length,');
    // The export itself walks the children (utils/manuscript.js)
    const { collectChapters } = require('../../utils/manuscript');
    const project = {
      structure: [
        { id: 'c1', title: 'Yksi', content: 'Teksti.', children: [{ id: 'c1a', title: 'Alaluku', content: 'Lisää.' }] },
        { id: 'c2', title: 'Tyhjä', content: '' }
      ]
    };
    expect(collectChapters(project).map(chapter => chapter.id)).toEqual(['c1', 'c1a']);
  });
});
