// The times follow every path that writes a chapter's text or its summary, and a chapter under another
// chapter is found by its id (long-manuscript stage P1).
//
// The rules are in src/services/project/chapterTimes.js (test/services/chapterTimes.test.js). This file runs
// the writers themselves through the app's project setter as app.js composes it (followEdits, then stampEdits):
// the step of the undo history (typing, accepted suggestions and drafts, Korvaa kaikki, undo and redo), the
// version restore, a restored tilannekuva, an import, and a project that opens. Then it reads app.js for the
// wiring that Jest cannot run.
//
// The version restore is src/services/project/chapterVersions.js since the long-manuscript stage P8 (RefinementManager.js
// went with Kirjoita luku uudelleen).
const fs = require('fs');
const path = require('path');
const { followEdits } = require('../../src/editor/annotationMapping');
const { stampEdits, summaryState, findChapter, updateChapter } = require('../../src/services/project/chapterTimes');
const { withOwnSummary } = require('../../src/services/project/chapterSummary');
const { CommandManager, UpdateContentCommand } = require('../../src/utils/CommandManager');
const { buildSelection, buildChapterDocs, applyImport } = require('../../src/services/project/importPlan');
const { restoreVersion } = require('../../src/services/project/chapterVersions');

const read = (file) => fs.readFileSync(path.join(__dirname, '../..', file), 'utf8');

beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterAll(() => console.log.mockRestore());

const TEXT = 'Aino astui laiturille. Asemalla ei ollut ketään.';
const noteOn = (text, words, id) => ({ id, type: 'user_note', position: text.indexOf(words), length: words.length, content: 'Huomautus' });

// The app's state and its one setter, with a clock the test moves
function createApp(project) {
  let state = project;
  let clock = Date.parse('2026-11-28T10:00:00.000Z');
  const setProject = (update, edit) => {
    state = stampEdits(state, followEdits(state, typeof update === 'function' ? update(state) : update, edit), edit, clock);
  };
  return {
    setProject,
    state: () => state,
    chapter: (id) => findChapter(state.structure, id),
    tick: (minutes = 1) => { clock += minutes * 60000; return new Date(clock).toISOString(); },
    now: () => new Date(clock).toISOString()
  };
}

const oldFile = () => ({
  title: 'Lumen alla',
  bookmarks: [],
  structure: [
    { id: 'chapter-1', title: 'Saapuminen', content: TEXT, wordCount: 7, synopsis: 'Aino saapuu.', synopsisManual: 'Aino saapuu.', annotations: [] },
    {
      id: 'chapter-2', title: 'Talo mäellä', content: 'Talo oli kylmä.', wordCount: 3, annotations: [],
      children: [{ id: 'scene-1', type: 'scene', title: 'Kohtaus rannalla', content: 'Lippaassa oli kirje.', wordCount: 3, annotations: [] }]
    }
  ]
});

describe('an older file', () => {
  test('opens with no times and claims nothing about its summaries', () => {
    const app = createApp({ title: 'Nimetön projekti', structure: [{ id: 'chapter-1', title: 'Luku 1', content: '' }], bookmarks: [] });
    const file = oldFile();
    // openProject: setProject(data, { opened: true }). The opened project's chapter has the id of the one before it.
    app.setProject(file, { opened: true });
    expect(app.state()).toBe(file);
    expect(app.chapter('chapter-1').textModified).toBeUndefined();
    expect(app.chapter('chapter-1').synopsisAt).toBeUndefined();
    expect(summaryState(app.chapter('chapter-1'))).toBe('unknown');
  });

  test('the first edit of the text gives it a time; the summary\'s age is still not known', () => {
    const app = createApp(oldFile());
    new CommandManager().execute(new UpdateContentCommand(app.setProject, 'chapter-1', TEXT, TEXT + ' Lunta satoi.'));
    expect(app.chapter('chapter-1').textModified).toBe(app.now());
    expect(summaryState(app.chapter('chapter-1'))).toBe('unknown');
  });
});

describe('the step of the undo history (typing, accepted suggestions and drafts, Korvaa kaikki)', () => {
  test('a write, an undo and a redo each mark the text as changed at their own moment', () => {
    const app = createApp(oldFile());
    const manager = new CommandManager();
    const first = app.tick();
    manager.execute(new UpdateContentCommand(app.setProject, 'chapter-1', TEXT, TEXT + ' Lunta satoi.', { noMerge: true }));
    expect(app.chapter('chapter-1').textModified).toBe(first);

    const second = app.tick();
    manager.undo();
    expect(app.chapter('chapter-1').content).toBe(TEXT);
    expect(app.chapter('chapter-1').textModified).toBe(second);

    const third = app.tick();
    manager.redo();
    expect(app.chapter('chapter-1').content).toBe(TEXT + ' Lunta satoi.');
    expect(app.chapter('chapter-1').textModified).toBe(third);
  });

  test('a summary saved, then the text edited: stale; an undo of that edit is still a change of the text', () => {
    const app = createApp(oldFile());
    const manager = new CommandManager();
    app.tick();
    manager.execute(new UpdateContentCommand(app.setProject, 'chapter-1', TEXT, TEXT + ' Lunta satoi.', { noMerge: true }));
    app.tick();
    app.setProject(prev => ({ ...prev, structure: updateChapter(prev.structure, 'chapter-1', ch => withOwnSummary(ch, 'Aino saapuu lumisateessa.')) }));
    expect(summaryState(app.chapter('chapter-1'))).toBe('fresh');

    app.tick();
    manager.execute(new UpdateContentCommand(app.setProject, 'chapter-1', TEXT + ' Lunta satoi.', TEXT + ' Lunta satoi. Juna lähti.', { noMerge: true }));
    expect(summaryState(app.chapter('chapter-1'))).toBe('stale');
    app.tick();
    manager.undo();
    expect(summaryState(app.chapter('chapter-1'))).toBe('stale');
  });

  test('a chapter under another chapter is written, stamped, undone, and its marks and bookmarks follow', () => {
    const file = oldFile();
    const sceneText = file.structure[1].children[0].content;
    file.structure[1].children[0].annotations = [noteOn(sceneText, 'kirje', 'm1')];
    file.bookmarks = [{ id: 'b1', chapterId: 'scene-1', position: sceneText.indexOf('kirje') }];
    const app = createApp(file);
    const manager = new CommandManager();
    const parentBefore = app.state().structure[1];

    app.tick();
    manager.execute(new UpdateContentCommand(app.setProject, 'scene-1', sceneText, 'Rannalla oli lipas. ' + sceneText, { noMerge: true }));
    const scene = app.chapter('scene-1');
    expect(scene.content).toBe('Rannalla oli lipas. Lippaassa oli kirje.');
    expect(scene.wordCount).toBe(6);
    expect(scene.textModified).toBe(app.now());
    // The parent is a new object; its own text and time did not change, and the first chapter is the same object
    expect(app.state().structure[1]).not.toBe(parentBefore);
    expect(app.state().structure[1].textModified).toBeUndefined();
    expect(app.state().structure[0]).toBe(file.structure[0]);
    expect(parentBefore.children[0].content).toBe(sceneText);        // nothing was changed in place
    // The mark and the bookmark stand on the same word (F1 for a nested chapter)
    const [mark] = scene.annotations;
    expect(scene.content.slice(mark.position, mark.position + mark.length)).toBe('kirje');
    expect(scene.content.slice(app.state().bookmarks[0].position).startsWith('kirje')).toBe(true);

    manager.undo();
    expect(app.chapter('scene-1').content).toBe(sceneText);
    expect(app.chapter('scene-1').annotations[0].position).toBe(sceneText.indexOf('kirje'));
    expect(app.state().bookmarks[0].position).toBe(sceneText.indexOf('kirje'));
  });

  test('a step for a chapter that is gone writes nothing', () => {
    const app = createApp(oldFile());
    const before = app.state();
    new CommandManager().execute(new UpdateContentCommand(app.setProject, 'poistettu', 'a', 'b'));
    expect(app.state().structure).toBe(before.structure);
  });
});

describe('Palauta versio (chapterVersions.restoreVersion through the setter)', () => {
  test('the restored text is a change of the text now; the summary written for the later text is stale', () => {
    const V1 = TEXT;
    const V2 = 'Oli jo ilta. ' + TEXT;
    const app = createApp({
      title: 'Lumen alla',
      bookmarks: [],
      structure: [{
        id: 'ch1', title: 'Saapuminen', content: V2, wordCount: 10, currentVersion: 'v2', annotations: [],
        textModified: '2026-11-20T10:00:00.000Z', synopsis: 'Aino saapuu illalla.', synopsisManual: 'Aino saapuu illalla.', synopsisAt: '2026-11-21T10:00:00.000Z',
        versions: [{ id: 'v1', content: V1, timestamp: '2026-11-01T10:00:00.000Z' }, { id: 'v2', content: V2, timestamp: '2026-11-02T10:00:00.000Z' }]
      }]
    });
    expect(summaryState(app.chapter('ch1'))).toBe('fresh');
    app.setProject(prev => ({ ...prev, structure: updateChapter(prev.structure, 'ch1', ch => restoreVersion(ch, 'v1')) }));
    expect(app.chapter('ch1').content).toBe(V1);
    expect(app.chapter('ch1').textModified).toBe(app.now());
    expect(summaryState(app.chapter('ch1'))).toBe('stale');
  });
});

describe('Palauta tilannekuva (restoreSnapshot: the chapters as the tilannekuva holds them)', () => {
  test('a tilannekuva brings its own times: text and summary are again as old as they were', () => {
    const app = createApp(oldFile());
    const manager = new CommandManager();
    app.tick();
    manager.execute(new UpdateContentCommand(app.setProject, 'chapter-1', TEXT, TEXT + ' Lunta satoi.', { noMerge: true }));
    app.tick();
    app.setProject(prev => ({ ...prev, structure: updateChapter(prev.structure, 'chapter-1', ch => withOwnSummary(ch, 'Aino saapuu lumisateessa.')) }));
    const snapshot = JSON.parse(JSON.stringify(app.state().structure));     // createSnapshot
    const then = { text: app.chapter('chapter-1').textModified, summary: app.chapter('chapter-1').synopsisAt };

    app.tick(30);
    manager.execute(new UpdateContentCommand(app.setProject, 'chapter-1', TEXT + ' Lunta satoi.', 'Kokonaan toinen teksti.', { noMerge: true }));
    expect(summaryState(app.chapter('chapter-1'))).toBe('stale');

    app.tick(30);
    app.setProject(prev => ({ ...prev, structure: JSON.parse(JSON.stringify(snapshot)), modified: app.now() }));   // restoreSnapshot
    expect(app.chapter('chapter-1').content).toBe(TEXT + ' Lunta satoi.');
    expect(app.chapter('chapter-1').textModified).toBe(then.text);
    expect(app.chapter('chapter-1').synopsisAt).toBe(then.summary);
    expect(summaryState(app.chapter('chapter-1'))).toBe('fresh');
  });

  test('a tilannekuva from before the times, restored over an older file, marks the text as changed now', () => {
    const app = createApp(oldFile());
    const snapshot = [{ ...oldFile().structure[0], content: 'Vanhempi teksti.' }, oldFile().structure[1]];
    app.tick();
    app.setProject(prev => ({ ...prev, structure: JSON.parse(JSON.stringify(snapshot)) }));
    expect(app.chapter('chapter-1').textModified).toBe(app.now());
    // The summary came with the tilannekuva unchanged: its age is not known, and nothing is claimed
    expect(summaryState(app.chapter('chapter-1'))).toBe('unknown');
    // A chapter the restore did not change gets no time
    expect(app.chapter('chapter-2').textModified).toBeUndefined();
    expect(app.chapter('scene-1').textModified).toBeUndefined();
  });
});

describe('Tuo tekstiä… (applyImport)', () => {
  const rows = [
    { included: true, title: 'Åke ja öljylamppu', content: 'Åke sytytti öljylampun. Yö oli pitkä.', synopsis: 'Åke valvoo.' },
    { included: true, title: 'Aamu', content: 'Aamulla satoi.', synopsis: '' },
    { included: true, title: 'Tyhjä', content: '', synopsis: '' }
  ];
  const createChapter = (title) => ({ id: 'chapter-' + title, type: 'chapter', title, content: '', synopsis: '', synopsisManual: '', children: [] });
  const now = new Date('2026-11-28T12:00:00.000Z');

  ['replace', 'append'].forEach(mode => {
    test(`${mode}: an imported chapter's text and summary are of the import's moment`, () => {
      const app = createApp(oldFile());
      const selection = buildSelection(rows, { mode, bookTitle: 'Tuotu kirja', sourceName: 'kirja.md' });
      const docs = buildChapterDocs(selection, createChapter);
      app.setProject(prev => applyImport(prev, selection, docs, { now }));

      const first = app.chapter('chapter-Åke ja öljylamppu');
      expect(first).toMatchObject({ textModified: now.toISOString(), synopsisAt: now.toISOString(), synopsis: 'Åke valvoo.' });
      expect(summaryState(first)).toBe('fresh');
      const second = app.chapter('chapter-Aamu');
      expect(second.textModified).toBe(now.toISOString());
      expect(second.synopsisAt).toBeUndefined();
      expect(summaryState(second)).toBe('none');
      expect(app.chapter('chapter-Tyhjä').textModified).toBeUndefined();
      // The chapters that were there are not touched by an append, and are gone after a replace
      if (mode === 'append') expect(app.chapter('chapter-1').textModified).toBeUndefined();
      else expect(app.chapter('chapter-1')).toBeNull();
    });
  });
});

describe('the wiring of app.js', () => {
  const app = read('app.js');
  const body = (name) => {
    const from = app.indexOf(`const ${name} = `);
    expect(from).toBeGreaterThan(-1);
    const next = app.indexOf('\n  const ', from + 10);
    return app.slice(from, next === -1 ? undefined : next);
  };

  test('the one project setter writes the times after the marks have followed', () => {
    expect(app).toContain("import { stampEdits, summaryState, flatChapters, chapterNumbers, itemNumbers, itemLabel, storedChapterNumber, storedChapterList, findChapter, updateChapter } from './src/services/project/chapterTimes.js';");
    expect(app).toMatch(/const setProject = useRef\(\(update, edit\) => setProjectState\(prev =>\s*stampEdits\(prev, followEdits\(prev, typeof update === 'function' \? update\(prev\) : update, edit\), edit\)\)\)\.current;/);
    expect(app.match(/setProjectState\(/g)).toHaveLength(1);
  });

  test('a project that opens says so (New, Open, Recent, the recovery copy all go through openProject)', () => {
    expect(body('openProject')).toContain('setProject(data, { opened: true });');
    expect(app.match(/setProject\(data/g)).toHaveLength(1);
    expect(app.match(/\bopenProject\(/g)).toHaveLength(3);
  });

  test('the writers of a chapter\'s text go through the setter: the fallbacks without a history step, Palauta versio', () => {
    // The old Magnum Opus and Kirjoita luku uudelleen are gone (stage P8): no model output is written to a chapter's text
    expect(app).not.toMatch(/const (generateChapter|generateAllChapters|regenerateChapter) = /);
    expect(body('updateChapterContent')).toContain('structure: updateChapter(prev.structure, activeChapter.id, ch => ({ ...ch, content: newContent, wordCount: words.length }))');
    expect(body('setChapterText')).toContain('structure: updateChapter(prev.structure, chapterId, ch => ({ ...ch, content: newContent, wordCount: countWords(newContent) }))');
    // Palauta versio writes the stored version through the same setter (chapterVersions.js, no RefinementManager)
    expect(body('restoreVersion')).toContain('setProject(prev => ({ ...prev, structure: updateChapter(prev.structure, activeChapterId, ch => restoreChapterVersion(ch, versionId, now)), modified: now }));');
    expect(app).not.toContain('RefinementManager(');
  });

  test('the open chapter and the chapter of an analysis are found by id wherever they stand', () => {
    expect(app).toContain('const activeChapter = findChapter(project.structure, activeChapterId) || project.structure[0];');
    expect(app).toContain('if (project.structure.length > 0 && !findChapter(project.structure, activeChapterId)) {');
    // Analysoi luku and Pika-arvio are checks of Tarkistus since stage P3: the review controller finds their chapter
    // in the tree (its own walk over children) and writes through the binding below, which is updateChapter's
    ['analyzeChapterContent', 'quickQualityCheck'].forEach(name => expect(app).not.toContain(name));
    ['runAnalyze', 'runQuickCheck'].forEach(name => {
      expect(body(name)).toContain('reviewRef.current.');
      expect(body(name)).not.toMatch(/structure\.(find|map)\(/);
    });
    expect(body('openChapterFindings')).toContain('const chapter = findChapter(projectRef.current.structure, chapterId);');
    expect(app).toMatch(/updateChapter: \(chapterId, fn\) => \{\s*setProject\(prev => \(\{ \.\.\.prev, structure: updateChapter\(prev\.structure, chapterId, fn\) \}\)\);/);
    // No write of the open chapter maps the top level only
    expect(app).not.toMatch(/structure\.map\(ch =>\s*\(?ch\.id === (activeChapterId|activeChapter\.id|chapterId)/);
  });

  test('Etsi and Korvaa kaikki over Kaikki luvut read every chapter of the tree', () => {
    expect(body('collectSearchResults')).toContain('const chapters = searchInAllChapters ? flatChapters(project.structure) : [activeChapter];');
    expect(body('replaceAll')).toContain('const chapters = (searchInAllChapters ? flatChapters(project.structure) : [activeChapter]).filter(Boolean);');
  });

  test('the summary has one save rule for the chapter form and the Luku tab, and the form reads the summary in use', () => {
    expect(body('saveChapterSummary')).toContain('structure: updateChapter(prev.structure, chapterId, ch => withOwnSummary(ch, text))');
    const sheet = body('handleChapterSheetSave');
    expect(sheet).toContain('const { synopsis, ...fields } = chapterData;');
    expect(sheet).toContain('return synopsis !== undefined ? withOwnSummary(saved, synopsis) : saved;');
    expect(app).toContain('chapter: activeChapter && { ...activeChapter, synopsis: summaryText(activeChapter) },');
    expect(app).not.toContain('synopsisManual: chapterData.synopsis');
  });

  // Review C-04: the MCP server writes chapter text into the project file from outside the app. It is an ES
  // module with its own dependencies, so this reads its two writers; they were run against a project file once
  // (stages/P1-P2/fix-report.md).
  test('the MCP server sets textModified wherever it writes a chapter\'s text', () => {
    const mcp = read('mcp-server/index.js');
    const toolCase = (name) => {
      const from = mcp.indexOf(`case '${name}': {`);
      expect(from).toBeGreaterThan(-1);
      const next = mcp.indexOf('\n      case \'', from + 10);
      return mcp.slice(from, next === -1 ? undefined : next);
    };
    const write = toolCase('write_chapter');
    // Replace, append and prepend all end in the one stamp, written only when the text really changed
    expect(write.match(/chapter\.content = /g)).toHaveLength(3);
    expect(write).toContain("const textBefore = chapter.content || '';");
    expect(write).toContain("if ((chapter.content || '') !== textBefore) chapter.textModified = writtenAt;");
    expect(write.indexOf('chapter.textModified = writtenAt;')).toBeLessThan(write.indexOf('await saveProject()'));

    const create = toolCase('create_chapter');
    expect(create).toContain('if (String(newChapter.content).trim()) newChapter.textModified = createdAt;');
    expect(create).toContain('if (String(newChapter.synopsis).trim()) newChapter.synopsisAt = createdAt;');
    expect(create.indexOf('newChapter.textModified = createdAt;')).toBeLessThan(create.indexOf('await saveProject()'));

    // No other place of the server writes a chapter's text
    expect(mcp.match(/\.content = /g)).toHaveLength(3);
    expect(mcp.match(/\bcontent: args\.content/g)).toHaveLength(1);
  });

  test('the card view and the split view show the summary in use, never a proposal that waits', () => {
    expect(app).not.toMatch(/\.synopsis \|\| \w+\.synopsisAI/);
    expect(app).toContain('const summary = readSummary(ch);');
    expect(app).toMatch(/\(readSummary\(chapter\) \|\| chapter\.content\)/);
  });
});
