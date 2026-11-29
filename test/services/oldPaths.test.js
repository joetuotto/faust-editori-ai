/**
 * @jest-environment node
 */
// The old AI paths of app.js, and that they are gone. Until the long-manuscript stage P11 this file tested oldPaths.js,
// what those paths shared (I-02 review). Stage P2 took Tee tiivistelmä's old path away (summaryPass.js has the new one);
// stage P3 Analysoi luku and Pika-arvio, which are checks of Tarkistus now, and with them the summary Analysoi luku wrote
// next to the author's own (T-010, summaryFields); stage P8 the old Magnum Opus (one chapter, the whole book), Kirjoita
// luku uudelleen and the Hybrid dialog. Stage P11 moved the last three callers to the request layer (the voice edit, the
// cast planner, the character builder) and took oldPaths.js away: the failure reason and the sentences shown as they are
// live in failureNotice.js (test/services/failureNotice.test.js), the old prompts' answer language in characterPass.js
// (test/services/characterPass.test.js), and the guard that sent the voice edit's result back to the text it was made
// for (sentTarget, placeSentText) went with the accept that wrote it into the chapter.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const exists = (file) => fs.existsSync(path.join(ROOT, file));

describe('the old paths of app.js are gone, and what replaced them belongs to the project it was made for', () => {
  // app.js is one component that Jest cannot render: these read how it is written
  const app = fs.readFileSync(path.join(__dirname, '..', '..', 'app.js'), 'utf8');
  const body = (name) => {
    const from = app.indexOf(`const ${name} = `);
    expect(from).toBeGreaterThan(-1);
    const next = app.indexOf('\n  const ', from + 10);
    return app.slice(from, next === -1 ? undefined : next);
  };

  test('oldPaths.js is gone, and no file requires it; the voice edit keeps no result of its own (stage P11)', () => {
    expect(exists('src/services/ai/oldPaths.js')).toBe(false);
    const walk = (dir) => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap(entry => (
      entry.name.startsWith('._') ? [] : entry.isDirectory() ? walk(path.join(dir, entry.name)) : entry.name.endsWith('.js') ? [path.join(dir, entry.name)] : []));
    const requiring = ['app.js', 'electron.js', ...walk('src'), ...walk('utils')]
      .filter(file => /oldPaths\.js['"]|ai\/oldPaths['"]/.test(fs.readFileSync(path.join(ROOT, file), 'utf8')));
    expect(requiring).toEqual([]);
    // The stored target and the shown result of the voice edit (the last old path) went with its accept: its answer is
    // suggestions over the passage (quickEdit.js editPassage), and Liminal Engine's Korvaa valittu teksti went in P9
    expect(app).not.toMatch(/oldPathTargetRef|voiceDiffView|setVoiceDiffView|placeOldPathText|sentTarget|placeSentText/);
    expect(app).not.toMatch(/sendAiAssistantMessage|applyAiSuggestion|setAiSuggestion/);
  });

  test('openProject leaves no result behind (X-25): the voice edit on its way is the quick-edit controller\'s', () => {
    expect(body('openProject')).toMatch(/suggestionsRef\.current\.reset\(\);[\s\S]*if \(quickEditRef\.current\) quickEditRef\.current\.reset\(\);/);
    // The run of Kirjoita rungosta and its notices are the previous book's (stage P8)
    expect(body('openProject')).toMatch(/outlineRunRef\.current\.reset\(\);\s*outlineNotices\.closeAll\(\);/);
  });

  // Final-pass review (T-101, measured): Vie… opened from the menu over the start-up recovery question held it inert
  // while it was drawn on top; a click on Palauta muutokset changed Vie's format instead
  test('the menu does nothing while a question that only a button answers is open', () => {
    const from = app.indexOf('menuHandlerRef.current = (action, arg) => {');
    expect(from).toBeGreaterThan(-1);
    const head = app.slice(from, app.indexOf('switch (action) {', from));
    expect(head).toMatch(/^menuHandlerRef\.current = \(action, arg\) => \{\n(\s*\/\/[^\n]*\n)+\s*if \(confirmRequest && confirmRequest\.requireChoice\) return;/);
    // The recovery question is that question
    expect(app.match(/\{ requireChoice: true, dangerCancel: true \}/g)).toHaveLength(2);
  });

  // Final-pass review: Uusi hahmo stayed open over the next project, and Tallenna hahmo would have saved there
  test('openProject closes Uusi hahmo and Suunnittele hahmot and drops their running requests', () => {
    const open = body('openProject');
    expect(open).toMatch(/resetCharacterBuilder\(\);\s*setShowCharacterBuilder\(false\);\s*castPlanRunRef\.current \+= 1;\s*setShowCastPlanDialog\(false\);\s*setSelectedCharacter\(null\);\s*setCharacterSheetMode\('list'\);/);
    // Its question (Hylätäänkö keskeneräinen hahmo?) goes too, answered as its cancel; never the recovery question
    expect(open).toMatch(/setConfirmRequest\(prev => \{\s*if \(!prev \|\| prev\.requireChoice\) return prev;\s*prev\.resolve\(false\);\s*return null;\s*\}\);\s*(?:\/\/[^\n]*\n\s*)?setProject\(data, \{ opened: true \}\);/);
    // The builder's reset makes a running request's number stale, as Peruuta does
    expect(body('resetCharacterBuilder')).toContain('builderRunRef.current += 1;');
  });
});

// app.js is one component that Jest cannot render: the blocks below read how it uses the functions
const APP = fs.readFileSync(path.join(__dirname, '..', '..', 'app.js'), 'utf8');
const appBody = (name) => {
  const from = APP.indexOf(`const ${name} = `);
  expect(from).toBeGreaterThan(-1);
  const next = APP.indexOf('\n  const ', from + 10);
  return APP.slice(from, next === -1 ? undefined : next);
};

describe('the analyses that were old paths stay gone (stages P2, P3)', () => {
  test('☿ analysis, ⚗ quick check and 🜍 Tee tiivistelmä have no old prompt, no JSON answer and no caller', () => {
    // Final-pass review: a Pika-arvio commented on a [TODO: …] note, and it read the first 2 000 characters only.
    // Both are checks of Tarkistus now: plainView in reviewPass.js leaves the notes out, and the whole chapter is read
    ['analyzeChapterContent', 'quickQualityCheck', 'runChapterAnalysis'].forEach(name => expect(APP).not.toContain(name));
    ['You are an expert writing analyst', 'Rate this text quality', '"score": 7.5', 'substring(0, 2000)']
      .forEach(text => expect(APP).not.toContain(text));
    // Tee tiivistelmä's request is built by the context builder (test/services/summaryPass.test.js)
    expect(APP).not.toContain('generateSynopsis');
    expect(APP).not.toContain('Summarize this chapter');
    // The thread detection, the last old prompt that read chapter text, moved to the request layer in stage P5
    // (threadPass.js reads summaries through plainView, which leaves the notes out): app.js strips nothing itself
    expect(APP).not.toContain('readText: stripTodos');
    expect(APP).not.toMatch(/import \{[^}]*\bstripTodos\b[^}]*\} from '\.\/src\/services\/ai\/contextBuilder\.js';/);
    // Stage P11: the last old prompts (Suunnittele hahmot, Uusi hahmo) are built by characterPass.js, not in app.js
    expect(APP).not.toContain('You are a character psychologist');
    expect(APP).not.toContain('Return ONLY valid JSON');
  });
});

// Stage P3 (contract amendment A2): Analysoi luku made its AI summary the summary in use when the chapter had
// none. That writer went with the command's old path. Tee tiivistelmä is the only AI path that writes a
// summary, and it writes a proposal (test/services/summaryPass.test.js).
describe('no old path writes a chapter\'s summary any more (stage P3)', () => {
  const SOURCES = ['app.js', 'src/services/ai/failureNotice.js', 'src/services/review/reviewController.js', 'src/services/ai/reviewPass.js',
    'src/services/review/chapterReview.js', 'src/components/ReviewPanel.js', 'src/components/QuickCheckResult.js', 'src/components/ChapterReviewBadge.js'];
  const read = (file) => fs.readFileSync(path.join(__dirname, '..', '..', file), 'utf8');

  test('summaryFields and ownSummary are gone, with their call', () => {
    expect(APP).not.toMatch(/\bsummaryFields\b/);
    expect(APP).not.toMatch(/\bownSummary\b/);
    expect(read('src/services/ai/failureNotice.js')).not.toMatch(/function (summaryFields|ownSummary|summaryNote)\b|SUMMARY_NOTES/);
    // What stage P2 took away stays away
    expect(APP).not.toContain('generateSynopsis');
    expect(APP).not.toContain('summaryNote');
    expect(APP).not.toContain('Se näkyy myös luvun kortissa');
    expect(APP).not.toMatch(/synopsis: ch\.synopsisManual \|\|/);
  });

  test('nothing of the two analyses or of Tarkistus assigns a summary field', () => {
    for (const file of SOURCES.slice(2)) {
      expect(read(file)).not.toMatch(/\bsynopsis(AI|Manual|Source|AIPending|At|AIAt)?\s*:/);
      expect(read(file)).not.toMatch(/withProposal|withOwnSummary|acceptProposal/);
    }
  });

  test('in app.js the proposal is stored in one place, by Tee tiivistelmä', () => {
    // One call in the whole file: the write of runSummary (the import and a comment name it too)
    expect(APP.match(/\bwithProposal\(/g)).toHaveLength(1);
    expect(appBody('runSummary')).toContain('ch => withProposal(ch, result.summary, startedAt)');
    // (a body runs to the next function, whose lead comment may name these: calls and assignments are looked for)
    expect(appBody('runAnalyze')).not.toMatch(/synopsis\w*\s*:|withProposal\(|setProject\(/);
    expect(appBody('runQuickCheck')).not.toMatch(/synopsis\w*\s*:|withProposal\(|setProject\(/);
  });
});

describe('the old Magnum Opus, Kirjoita luku uudelleen and the Hybrid dialog are gone (long-manuscript stage P8)', () => {
  const ELECTRON = fs.readFileSync(path.join(__dirname, '..', '..', 'electron.js'), 'utf8');
  const POST_BUILD = fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', 'post-build.js'), 'utf8');

  test('their functions, services, constants and state are not in the app, and their files are gone', () => {
    for (const name of ['generateChapter', 'generateAllChapters', 'askAndGenerateAllChapters', 'regenerateChapter', 'versionsKeepingOwnText',
      'handleContinueWriting', 'handleExpandOutline', 'handleRewriteSection', 'handleGenerateScene', 'acceptContinuation',
      'acceptRewrite', 'acceptExpansion', 'openAiWriting', 'refinementCall', 'callAIStable']) {
      expect(APP).not.toMatch(new RegExp(`const ${name} = `));
    }
    for (const word of ['batchProcessorRef', 'refinementManagerRef', 'hybridFlowRef', 'continuityTrackerRef', 'bookRunRef', 'BOOK_RUN_SHOWN',
      'magnumOpusRun', 'setIsGenerating', 'showContinueDialog', 'continuePreview', 'showRegenerateDialog', 'regenerateFeedback',
      'bookRunPlan', 'chapterOutline', 'window.BatchProcessor', 'window.RefinementManager', 'window.HybridWritingFlow', 'window.StoryContinuityTracker']) {
      expect(APP).not.toContain(word);
    }
    expect(ELECTRON).not.toContain('BOOK_RUN_SHOWN');
    expect(ELECTRON).not.toMatch(/magnum-opus-(chapter|all)/);
    expect(ELECTRON).not.toContain("'Kirjoita luku…'");
    expect(ELECTRON).not.toContain("'Kirjoita kaikki luvut…'");
    for (const name of ['BatchProcessor', 'RefinementManager', 'HybridWritingFlow', 'StoryContinuityTracker']) {
      expect(exists(`src/services/ai/${name}.js`)).toBe(false);
      expect(POST_BUILD).not.toContain(`${name}.js`);
    }
    // The AI writing modes' cost counter went in stage P11 (decision 6 of the program; test/services/p11Wiring.test.js)
    expect(exists('src/services/ai/CostOptimizer.js')).toBe(false);
    expect(POST_BUILD).not.toContain('CostOptimizer.js');
  });

  test('Magnum Opus\'s menu holds Kirjoita rungosta and Ehdota runko, and Kirjoita tekoälyn kanssa… opens the write prompt', () => {
    expect(ELECTRON).toContain("item('Kirjoita rungosta', 'magnum-opus-outline'),");
    expect(ELECTRON).toContain("item('Ehdota runko', 'propose-outline')");
    expect(ELECTRON).toContain("item('Kirjoita tekoälyn kanssa…', 'show-ai-writing'),");
    expect(APP).toContain("case 'magnum-opus-outline': writeFromOutline(); break;");
    expect(APP).toContain("case 'propose-outline': runProposeOutline(); break;");
    expect(APP).toContain("case 'show-ai-writing': openWritePrompt(); break;");
    expect(appBody('openWritePrompt')).toContain("quickEditRef.current.open({ mode: 'write' });");
    // The stone and the Tekoäly tab start the same command
    expect(APP).toContain('onClick: () => writeFromOutline()');
    expect(APP.match(/\bwriteFromOutline\(/g).length).toBeGreaterThanOrEqual(4);
  });

  test('project.continuity stays readable: the places and the Tarinan tiedot section read it, nothing in the app extracts into it', () => {
    expect(APP).toContain("inspectorTab === 'project' && (() => {\n            const cont = project.continuity || {};");
    expect(APP).not.toMatch(/extractFromChapter|continuityData/);
    // The places are kept under it as before
    expect(APP).toContain('const locations = project.continuity.locations;');
  });

  test('Luvun versiot are read, rated and restored without RefinementManager', () => {
    expect(appBody('restoreVersion')).toContain('restoreChapterVersion(ch, versionId, now)');
    expect(appBody('rateVersion')).toContain('rateChapterVersion(ch, versionId, rating, feedback)');
    expect(APP).not.toContain("'Kirjoita luku uudelleen…'");
  });
});
