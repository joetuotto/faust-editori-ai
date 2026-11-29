/**
 * @jest-environment node
 */
// What the old AI paths of app.js share (I-02 review): the failure reason, the sentences shown as
// they are (reconcile R-21), the whole-book run without the chapters marked "Ei tekoälylle"
// (contracts.md rule 16), and the guard that sends an old path's result back to the text it was
// made for (I-03 step 8, R-18, R-19; contracts.md 10.2, 11.2 C and rule 14). Final pass, package E:
// the answer language of the old prompts (T-096, menu spec D.7). Long-manuscript stages P1 and P2: what
// Magnum Opus is told about the chapter it writes (chapterOutline), and Tee tiivistelmä's old path is gone
// (summaryPass.js has the new one). Stage P3: Analysoi luku and Pika-arvio are checks of Tarkistus, and with
// their old paths went the summary Analysoi luku wrote next to the author's own (T-010, summaryFields).
const fs = require('fs');
const path = require('path');
const {
  failureReason, asIsNotice, bookRunPlan, sentTarget, placeSentText,
  answerLanguageRule, chapterOutline
} = require('../../src/services/ai/oldPaths');
const oldPaths = require('../../src/services/ai/oldPaths');
const BatchProcessor = require('../../src/services/ai/BatchProcessor');

const WIRE = 'Kehotteessa on tekstiä luvusta ”Saapuminen”, joka on merkitty Ei tekoälylle (”Laiturilla ei ollut ketään, vain lumi, j…”). Mitään ei lähetetty.';

describe('failureReason', () => {
  test('leaves the full stop to the template and names a missing reason', () => {
    expect(failureReason(new Error('Yhteys katkesi.'))).toBe('Yhteys katkesi');
    expect(failureReason('Yhteys katkesi...')).toBe('Yhteys katkesi');
    expect(failureReason(null)).toBe('tuntematon virhe');
    expect(failureReason(new Error('Unknown error'))).toBe('tuntematon virhe');
  });
});

describe('asIsNotice (R-21)', () => {
  test('a stop, the switch and the wire guard are shown as they are, with their kinds', () => {
    expect(asIsNotice(new Error('Pyyntö pysäytettiin.'))).toEqual({ kind: 'info', text: 'Pyyntö pysäytettiin.' });
    expect(asIsNotice('Tekoäly pois -asetus on päällä.')).toEqual({ kind: 'warning', text: 'Tekoäly pois -asetus on päällä.' });
    expect(asIsNotice(new Error(WIRE))).toEqual({ kind: 'error', text: WIRE });
  });

  test('a sentence that went through failureReason gets its full stop back (Kirjoita luku uudelleen)', () => {
    // RefinementManager's caller used to throw failureReason(response.error): the stop then lost its full stop
    expect(asIsNotice(new Error(failureReason('Pyyntö pysäytettiin.')))).toEqual({ kind: 'info', text: 'Pyyntö pysäytettiin.' });
    expect(asIsNotice(new Error(failureReason('Tekoäly pois -asetus on päällä.')))).toEqual({ kind: 'warning', text: 'Tekoäly pois -asetus on päällä.' });
    expect(asIsNotice(new Error(failureReason(WIRE)))).toEqual({ kind: 'error', text: WIRE });
  });

  test('any other failure is not shown as it is', () => {
    expect(asIsNotice(new Error('Cherry Studioon ei saada yhteyttä.'))).toBeNull();
    expect(asIsNotice(new Error('Pyyntö pysäytettiin, koska jokin muu.'))).toBeNull();
    expect(asIsNotice(new Error(''))).toBeNull();
    expect(asIsNotice(null)).toBeNull();
  });
});

describe('bookRunPlan (Magnum Opus, all chapters)', () => {
  const chapter = (id, extra = {}) => ({
    id, title: `Luku ${id}`, content: `Teksti ${id}, jonka pituus on yli kaksikymmentä merkkiä.`, synopsis: `Tiivistelmä ${id}`, ...extra
  });

  test('without a protected chapter the whole book is one run and the project is lent as it is', () => {
    const project = { title: 'Kirja', structure: [chapter('a'), chapter('b'), chapter('c')] };
    const plan = bookRunPlan(project);
    expect(plan.runs).toEqual([{ startFrom: 0, stopAt: 3 }]);
    expect(plan.written).toBe(3);
    expect(plan.skipped).toEqual([]);
    expect(plan.lent).toBe(project);
  });

  test('a protected chapter is not written, keeps its place, and lends no text or summary to the others', () => {
    const own = chapter('b', { noAI: true, synopsisAI: 'Oma tiivistelmä', synopsisManual: 'Käsin' });
    const project = { title: 'Kirja', structure: [chapter('a'), own, chapter('c'), chapter('d'), chapter('e', { noAI: true })] };
    const plan = bookRunPlan(project);
    expect(plan.runs).toEqual([{ startFrom: 0, stopAt: 1 }, { startFrom: 2, stopAt: 4 }]);
    expect(plan.written).toBe(3);
    expect(plan.skipped).toEqual([{ id: 'b', title: 'Luku b' }, { id: 'e', title: 'Luku e' }]);

    // The run reads the book at its full length: a chapter's number and the chapters before it stay
    expect(plan.lent.structure.map(ch => ch.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(plan.lent.structure[1]).toMatchObject({ id: 'b', title: 'Luku b', noAI: true, content: '', synopsis: '', synopsisAI: '', synopsisManual: '' });
    expect(plan.lent.structure[2]).toBe(project.structure[2]);
    // The author's project is not changed
    expect(project.structure[1].content).toBe(own.content);
    expect(JSON.stringify(plan.lent)).not.toContain('Oma tiivistelmä');
  });

  test('a book whose chapters are all protected has nothing to write', () => {
    const plan = bookRunPlan({ structure: [chapter('a', { noAI: true })] });
    expect(plan.runs).toEqual([]);
    expect(plan.written).toBe(0);
    expect(bookRunPlan(null)).toMatchObject({ runs: [], written: 0, skipped: [] });
  });
});

describe('the old-path guard (voice editing, Hybrid rewrite, Liminal Engine)', () => {
  const TEXT = 'Laiturilla ei ollut ketään. Kaupunki oli pienempi kuin hän muisti. Asema oli kylmä.';
  const SENT = 'Kaupunki oli pienempi kuin hän muisti.';
  const start = TEXT.indexOf(SENT);
  const selection = { text: SENT, start, end: start + SENT.length };
  const here = { chapterId: 'chapter-1', epoch: 3 };

  test('sentTarget keeps the chapter, the text, its offsets and the project epoch; no selection, no target', () => {
    expect(sentTarget('chapter-1', selection, 3)).toEqual({ chapterId: 'chapter-1', text: SENT, start, end: start + SENT.length, epoch: 3 });
    expect(sentTarget('chapter-1', null, 3)).toBeNull();
    expect(sentTarget('chapter-1', { text: '', start: 0, end: 0 }, 3)).toBeNull();
  });

  test('the result replaces exactly the text that was sent, also after an edit in front of it (C-L21 a)', () => {
    const target = sentTarget('chapter-1', selection, 3);
    expect(placeSentText(TEXT, target, here, 'UUSI.')).toBe(TEXT.replace(SENT, 'UUSI.'));
    const typedInFront = 'Ja niin. ' + TEXT;
    expect(placeSentText(typedInFront, target, here, 'UUSI.')).toBe(typedInFront.replace(SENT, 'UUSI.'));
  });

  test('a changed word inside the sent text, or the text twice, refuses (C-L21 b)', () => {
    const target = sentTarget('chapter-1', selection, 3);
    expect(placeSentText(TEXT.replace('pienempi', 'pieni'), target, here, 'UUSI.')).toBeNull();
    expect(placeSentText(SENT + ' ' + TEXT.replace('Laiturilla', 'Laiturilla taas'), target, here, 'UUSI.')).toBeNull();
  });

  test('a result never goes into another chapter or into a project opened after it was asked for (rule 14)', () => {
    const target = sentTarget('chapter-1', selection, 3);
    // B is a copy of A: the same chapter id and the sentence at the same offsets
    expect(placeSentText(TEXT, target, { chapterId: 'chapter-1', epoch: 4 }, 'A:N EHDOTUS')).toBeNull();
    expect(placeSentText(TEXT, target, { chapterId: 'chapter-2', epoch: 3 }, 'UUSI.')).toBeNull();
    expect(placeSentText(TEXT, null, here, 'UUSI.')).toBeNull();
  });

  // app.js is one component that Jest cannot render: these read how it uses the two functions
  const app = fs.readFileSync(path.join(__dirname, '..', '..', 'app.js'), 'utf8');
  const body = (name) => {
    const from = app.indexOf(`const ${name} = `);
    expect(from).toBeGreaterThan(-1);
    const next = app.indexOf('\n  const ', from + 10);
    return app.slice(from, next === -1 ? undefined : next);
  };

  test('each target is stored together with the result it answers, never when the request is sent (I-03 review)', () => {
    const stores = app.match(/oldPathTargetRef\.current\.(voice|rewrite|liminal) = [^;]+;/g) || [];
    expect(stores).toEqual([
      'oldPathTargetRef.current.voice = target;',
      'oldPathTargetRef.current.rewrite = target;',
      'oldPathTargetRef.current.liminal = target;'
    ]);
    expect(body('handleVoiceEdit')).toMatch(/oldPathTargetRef\.current\.voice = target;\s*setVoiceDiffView\(diffResult\);/);
    expect(body('handleRewriteSection')).toMatch(/oldPathTargetRef\.current\.rewrite = target;\s*setContinuePreview\(result\.rewritten\);/);
    expect(body('sendAiAssistantMessage')).toMatch(/oldPathTargetRef\.current\.liminal = target;\s*setAiSuggestion\(\{/);
    // A new request with a selection takes the older result off the screen
    expect(body('handleVoiceEdit')).toMatch(/setVoiceDiffView\(null\);[\s\S]*sentTarget\(/);
    expect(body('sendAiAssistantMessage')).toMatch(/if \(target\) setAiSuggestion\(null\);/);
  });

  test('accepting goes through placeSentText with the open chapter and the project epoch', () => {
    expect(body('placeOldPathText')).toMatch(/placeSentText\(liveText, target, \{ chapterId: activeChapter\.id, epoch: projectEpochRef\.current \}, revised\)/);
    ['acceptVoiceEdit', 'acceptRewrite', 'applyAiSuggestion'].forEach(name => {
      expect(body(name)).toMatch(/placeOldPathText\(oldPathTargetRef\.current\.(voice|rewrite|liminal), /);
      expect(body(name)).not.toMatch(/textSelection\.(start|end|text)/);
    });
  });

  test('openProject leaves no old-path result or target behind (X-25)', () => {
    expect(body('openProject')).toMatch(/suggestionsRef\.current\.reset\(\);[\s\S]*oldPathTargetRef\.current = \{ voice: null, rewrite: null, liminal: null \};\s*setVoiceDiffView\(null\); setAiSuggestion\(null\); setContinuePreview\(''\);/);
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

describe('answerLanguageRule: the old prompts ask for free text in the project language (T-096, menu spec D.7)', () => {
  test('a JSON answer: free text in the language, the keys and the named fixed values as the format gives them', () => {
    expect(answerLanguageRule('fi', ['type', 'severity', 'readiness', 'speed'])).toBe(
      'Write every free-text value in Finnish, names as they are. Keep the JSON keys and the values of "type", "severity", "readiness" and "speed" exactly as given above, in English.'
    );
    expect(answerLanguageRule('fi', ['category'])).toBe(
      'Write every free-text value in Finnish, names as they are. Keep the JSON keys and the values of "category" exactly as given above, in English.'
    );
    expect(answerLanguageRule('fi', [])).toBe(
      'Write every free-text value in Finnish, names as they are. Keep the JSON keys exactly as given above, in English.'
    );
    expect(answerLanguageRule('fi', ['', null, 'stage'])).toMatch(/Keep the JSON keys and the values of "stage" exactly/);
  });

  test('a plain answer names only the language', () => {
    expect(answerLanguageRule('fi')).toBe('Write the answer in Finnish.');
    expect(answerLanguageRule('en')).toBe('Write the answer in English.');
  });

  test('the project language decides; an unset language is Finnish, an unknown code is named by its code', () => {
    expect(answerLanguageRule('en', [])).toMatch(/^Write every free-text value in English, /);
    [undefined, null, '', '  '].forEach(language => {
      expect(answerLanguageRule(language)).toBe('Write the answer in Finnish.');
    });
    expect(answerLanguageRule(' sv ')).toBe('Write the answer in the language whose code is "sv".');
  });

  test('every old prompt of app.js ends with the sentence, after its format', () => {
    // ☿ Analysoi luku and ⚗ Pika-arvio left the old paths in stage P3: their requests are built by the review
    // pass and the context builder, whose language rule decides the answer's language
    // (test/services/reviewPass.test.js)
    // Suunnittele hahmot: free text only; the cast plan's type is copied from the input
    const cast = appBody('analyzeCast');
    expect(cast).toMatch(/\}\n\n\$\{answerLanguageRule\(project\.language, \[\]\)\}`;/);
    expect(cast).toContain('"type": "the character type exactly as written above"');
    // 🜍 Tee tiivistelmä left the old paths in stage P2: its request is built by the context builder,
    // whose language rule decides the answer's language (test/services/summaryPass.test.js)
    expect(APP).not.toContain('generateSynopsis');
    expect(APP).not.toContain('Summarize this chapter');
    // Uusi hahmo: the questions and the profile
    const questions = appBody('generateCharacterQuestions');
    expect(questions).toMatch(/\}\n\n\$\{answerLanguageRule\(project\.language, \['category'\]\)\}`;/);
    expect(appBody('generateCharacterProfile')).toContain(
      'languageRule: answerLanguageRule(project.language, window.CharacterGenerator.FIXED_VALUES)'
    );
  });

  test('☿ analysis and ⚗ quick check are gone from the old paths: no prompt, no JSON answer, no caller (stage P3)', () => {
    // Final-pass review: a Pika-arvio commented on a [TODO: …] note, and it read the first 2 000 characters only.
    // Both are checks of Tarkistus now: plainView in reviewPass.js leaves the notes out, and the whole chapter is read
    ['analyzeChapterContent', 'quickQualityCheck', 'runChapterAnalysis'].forEach(name => expect(APP).not.toContain(name));
    ['You are an expert writing analyst', 'Rate this text quality', '"score": 7.5', 'substring(0, 2000)', 'Return ONLY valid JSON.\n${answerLanguageRule(project.language, [\'type\', \'severity\', \'readiness\', \'speed\'])}']
      .forEach(text => expect(APP).not.toContain(text));
    // The thread detection, the last old prompt that read chapter text, moved to the request layer in stage P5
    // (threadPass.js reads summaries through plainView, which leaves the notes out): app.js strips nothing itself
    expect(APP).not.toContain('readText: stripTodos');
    expect(APP).not.toMatch(/import \{[^}]*\bstripTodos\b[^}]*\} from '\.\/src\/services\/ai\/contextBuilder\.js';/);
  });

  test('the old JSON paths leave room for reasoning and the Finnish answer: max_tokens 8 000 (T-062)', () => {
    // The cast plan and the questions; the profile in CharacterGenerator.js (Analysoi luku had it until stage P3)
    expect(appBody('analyzeCast')).toContain('await callAIWithMode(prompt, { max_tokens: 8000 });');
    expect(appBody('generateCharacterQuestions')).toContain('await callAIWithMode(prompt, { max_tokens: 8000 });');
  });

  test('the question categories the prompt lists are the ones the builder shows in Finnish', () => {
    const listed = appBody('generateCharacterQuestions').match(/"category": "([a-z|]+)"/);
    expect(listed).not.toBeNull();
    const map = APP.match(/const questionCategory = \{([^}]*)\}/);
    expect(map).not.toBeNull();
    const mapped = Array.from(map[1].matchAll(/(\w+):/g), m => m[1]);
    expect(listed[1].split('|')).toEqual(mapped);
  });
});

// Stage P3 (contract amendment A2): Analysoi luku made its AI summary the summary in use when the chapter had
// none. That writer went with the command's old path. Tee tiivistelmä is the only AI path that writes a
// summary, and it writes a proposal (test/services/summaryPass.test.js).
describe('no old path writes a chapter\'s summary any more (stage P3)', () => {
  const SOURCES = ['app.js', 'src/services/ai/oldPaths.js', 'src/services/review/reviewController.js', 'src/services/ai/reviewPass.js',
    'src/services/review/chapterReview.js', 'src/components/ReviewPanel.js', 'src/components/QuickCheckResult.js', 'src/components/ChapterReviewBadge.js'];
  const read = (file) => fs.readFileSync(path.join(__dirname, '..', '..', file), 'utf8');

  test('summaryFields and ownSummary are gone, with their call', () => {
    expect(oldPaths.summaryFields).toBeUndefined();
    expect(oldPaths.ownSummary).toBeUndefined();
    expect(APP).not.toMatch(/\bsummaryFields\b/);
    expect(APP).not.toMatch(/\bownSummary\b/);
    expect(read('src/services/ai/oldPaths.js')).not.toMatch(/function (summaryFields|ownSummary)\b/);
    // What stage P2 took away stays away
    expect(APP).not.toContain('generateSynopsis');
    expect(APP).not.toContain('summaryNote');
    expect(oldPaths.summaryNote).toBeUndefined();
    expect(oldPaths.SUMMARY_NOTES).toBeUndefined();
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

describe('Magnum Opus is told the chapter\'s title, summary and notes (long-manuscript stage P1)', () => {
  const project = {
    title: 'Lumen alla',
    language: 'fi',
    targets: { totalWords: 80000 },
    ai: { currentMode: 'production', modes: { production: { temperature: 0.7, maxTokens: 4096 } } },
    characters: [],
    structure: []
  };
  const chapter = {
    id: 'c3',
    title: 'Talo mäellä',
    synopsis: 'Aino löytää isän työhuoneesta lukitun lippaan. [TODO: tarkista vuosi]',
    synopsisManual: 'Aino löytää isän työhuoneesta lukitun lippaan. [TODO: tarkista vuosi]',
    notes: '  Yö, pakkasta. Äidin kirje jää avaamatta.  '
  };

  test('chapterOutline: the title, the summary in use and the notes, without [TODO: …] notes', () => {
    expect(chapterOutline(chapter)).toEqual({
      title: 'Talo mäellä',
      synopsis: 'Aino löytää isän työhuoneesta lukitun lippaan.',
      notes: 'Yö, pakkasta. Äidin kirje jää avaamatta.'
    });
  });

  test('the summary is the one in use: an older file\'s AI summary counts, a proposal that waits does not', () => {
    expect(chapterOutline({ title: 'Luku', synopsis: '', synopsisAI: 'Koneen tiivistelmä.' }).synopsis).toBe('Koneen tiivistelmä.');
    expect(chapterOutline({ title: 'Luku', synopsis: '', synopsisAI: 'Ehdotus.', synopsisAIPending: true }).synopsis).toBe('');
    expect(chapterOutline({ title: 'Luku', synopsis: 'Oma.', synopsisAI: 'Ehdotus.', synopsisAIPending: true }).synopsis).toBe('Oma.');
  });

  test('a chapter without fields, or no chapter, gives empty strings', () => {
    expect(chapterOutline({})).toEqual({ title: '', synopsis: '', notes: '' });
    expect(chapterOutline(null)).toEqual({ title: '', synopsis: '', notes: '' });
    expect(chapterOutline({ title: 5, notes: null })).toEqual({ title: '', synopsis: '', notes: '' });
  });

  test('the prompt BatchProcessor builds from it names the chapter and carries its summary and notes', () => {
    const processor = new BatchProcessor({}, project, null, null, null);
    const prompt = processor.buildGenerationPrompt(chapterOutline(chapter), 2, '');
    expect(prompt).toContain('CHAPTER 3: Talo mäellä\n');
    expect(prompt).toContain('Synopsis: Aino löytää isän työhuoneesta lukitun lippaan.\n');
    expect(prompt).toContain('Notes: Yö, pakkasta. Äidin kirje jää avaamatta.\n');
    expect(prompt).not.toContain('undefined');
    expect(prompt).not.toContain('TODO');
    // What the old call sites gave the prompt: a bare title, and an object whose summary sat in `outline`
    expect(processor.buildGenerationPrompt('Talo mäellä', 2, '')).toContain('CHAPTER 3: undefined');
    expect(processor.buildGenerationPrompt({ title: 'Talo mäellä', outline: 'Tiivistelmä.' }, 2, '')).not.toContain('Tiivistelmä.');
  });

  test('both commands hand the processor that shape', () => {
    expect(appBody('generateChapter')).toMatch(/batchProcessorRef\.current\.generateChapter\(\s*chapterOutline\(chapter\),\s*chapterIndex,\s*project\.ai\.currentMode\s*\)/);
    expect(appBody('generateAllChapters')).toContain('const outlineChapters = plan.lent.structure.map(chapterOutline);');
    expect(APP).not.toMatch(/outline: ch\.synopsis/);
    expect(APP).not.toMatch(/generateChapter\(\s*chapter\.title,/);
  });

  test('the whole-book run reads no summary of a chapter marked "Ei tekoälylle"', () => {
    const book = {
      structure: [
        { id: 'a', title: 'Yksi', content: 'x', synopsis: 'Ensimmäinen.' },
        { id: 'b', title: 'Kaksi', content: 'y', synopsis: 'Suojattu.', synopsisManual: 'Suojattu.', noAI: true }
      ]
    };
    const outlines = bookRunPlan(book).lent.structure.map(chapterOutline);
    expect(outlines[0].synopsis).toBe('Ensimmäinen.');
    expect(outlines[1]).toEqual({ title: 'Kaksi', synopsis: '', notes: '' });
  });
});

describe('Kirjoita kaikki luvut… is not reachable (owner\'s decision 2.3 of the long-manuscript plan)', () => {
  const ELECTRON = fs.readFileSync(path.join(__dirname, '..', '..', 'electron.js'), 'utf8');

  test('the switch is off in both files', () => {
    expect(APP).toMatch(/^const BOOK_RUN_SHOWN = false;$/m);
    expect(ELECTRON).toMatch(/^const BOOK_RUN_SHOWN = false;$/m);
  });

  test('the menu item, the button and the menu action all stand behind it', () => {
    expect(ELECTRON).toContain("...(BOOK_RUN_SHOWN ? [item('Kirjoita kaikki luvut…', 'magnum-opus-all')] : [])");
    expect(ELECTRON.match(/magnum-opus-all/g)).toHaveLength(1);
    expect(APP).toContain("case 'magnum-opus-all': if (BOOK_RUN_SHOWN) askAndGenerateAllChapters(); break;");
    // The one button that offers it, and no other caller of the question or of the run
    expect(APP).toMatch(/BOOK_RUN_SHOWN && e\('button', \{\s*className: 'faust-btn faust-btn--block',\s*style: \{ marginTop: 'var\(--sp-2\)' \},\s*onClick: \(\) => askAndGenerateAllChapters\(\),/);
    expect(APP.match(/askAndGenerateAllChapters\(\)/g)).toHaveLength(2);
    expect(APP.match(/\bgenerateAllChapters\(\)/g)).toHaveLength(1);
    expect(APP.match(/'Kirjoita kaikki luvut…'/g)).toHaveLength(1);
  });

  test('the code of the run is still there for stage P8 to remove', () => {
    expect(APP).toContain('const askAndGenerateAllChapters = async () => {');
    expect(APP).toContain('const generateAllChapters = async () => {');
  });
});
