// Margin marks follow every path that writes a chapter's text (F1).
//
// The rule is in src/editor/annotationMapping.js (test/editor/annotationMapping.test.js) and the history's part in
// src/utils/CommandManager.js (test/utils/CommandManager.test.js). This file checks the paths around them: the one
// project setter of app.js that every write passes, the change list from the editor and from Korvaa kaikki, the
// version restore (which used to change the chapter in place, so no update ever saw the text before it), and the
// consistency checker's marks arriving on a text that changed during the run.
//
// The version restore lived in RefinementManager.js until the long-manuscript stage P8 removed it with Kirjoita luku
// uudelleen; it is src/services/project/chapterVersions.js now, written through the setter as app.js does.
const fs = require('fs');
const path = require('path');
const { followEdits } = require('../../src/editor/annotationMapping');
const { restoreVersion, findVersion } = require('../../src/services/project/chapterVersions');
const { findChapter, updateChapter } = require('../../src/services/project/chapterTimes');

const read = (file) => fs.readFileSync(path.join(__dirname, '../..', file), 'utf8');

beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterAll(() => console.log.mockRestore());

const V1 = 'Aino astui laiturille. Asemalla ei ollut ketään. Hän nosti laukkunsa ja lähti kävelemään.';
const V2 = 'Oli jo ilta, kun juna pysähtyi. Aino astui laiturille. Asemalla ei ollut ketään. Hän nosti laukkunsa ja lähti kävelemään.';
const noteOn = (text, words, id) => ({ id, type: 'user_note', position: text.indexOf(words), length: words.length, content: 'Huomautus' });

describe('Palauta versio (chapterVersions.restoreVersion through the setter, as app.js restoreVersion)', () => {
  // The app's state and its setter: every update through followEdits, as in app.js
  function setup() {
    const marks = [noteOn(V2, 'laukkunsa', 'm1')];
    let project = {
      title: 'Talo mäellä',
      structure: [{
        id: 'ch1', title: 'Saapuminen', content: V2, wordCount: 18, currentVersion: 'v2', annotations: marks,
        versions: [{ id: 'v1', content: V1, timestamp: '2026-11-01T10:00:00.000Z' }, { id: 'v2', content: V2, timestamp: '2026-11-02T10:00:00.000Z' }]
      }]
    };
    const setProject = (update, edit) => { project = followEdits(project, typeof update === 'function' ? update(project) : update, edit); };
    // app.js: a version that is not there writes nothing; else the chapter through updateChapter and the one setter
    const manager = {
      restoreVersion(chapterId, versionId) {
        const chapter = findChapter(project.structure, chapterId);
        if (!chapter || !findVersion(chapter, versionId)) return false;
        setProject(prev => ({ ...prev, structure: updateChapter(prev.structure, chapterId, ch => restoreVersion(ch, versionId, '2026-11-29T10:00:00.000Z')) }));
        return true;
      }
    };
    return { manager, marks, state: () => project, rendered: project };
  }

  test('the restored text is written as a new chapter object: the state before is not changed in place', () => {
    const { manager, state, rendered } = setup();
    const before = rendered.structure[0];
    manager.restoreVersion('ch1', 'v1');
    expect(before.content).toBe(V2);                 // was overwritten in place before F1
    expect(before.currentVersion).toBe('v2');
    expect(state().structure[0]).not.toBe(before);
    expect(state().structure[0]).toMatchObject({ content: V1, currentVersion: 'v1', wordCount: 13 });
    expect(state().structure[0].versions).toHaveLength(2);
  });

  test('the chapter\'s marks follow the restored text', () => {
    const { manager, marks, state } = setup();
    manager.restoreVersion('ch1', 'v1');
    const [moved] = state().structure[0].annotations;
    expect(V1.slice(moved.position, moved.position + moved.length)).toBe('laukkunsa');
    expect(moved.position).toBe(marks[0].position - 'Oli jo ilta, kun juna pysähtyi. '.length);
    expect(marks[0].position).toBe(V2.indexOf('laukkunsa'));
  });

  test('an unknown version or chapter writes nothing', () => {
    const { manager, state, rendered } = setup();
    expect(manager.restoreVersion('ch1', 'v9')).toBe(false);
    expect(manager.restoreVersion('ch9', 'v1')).toBe(false);
    expect(state()).toBe(rendered);
    expect(restoreVersion(rendered.structure[0], 'v9')).toBe(rendered.structure[0]);
  });
});

describe('the wiring of app.js and FaustEditor.js', () => {
  const app = read('app.js');
  const editor = read('src/components/FaustEditor.js');

  test('there is one project setter, and every update goes through followEdits in it', () => {
    expect(app).toContain("import { followEdits } from './src/editor/annotationMapping.js';");
    expect(app).toMatch(/const \[project, setProjectState\] = useState\(createDefaultProject\);/);
    // The times of the change are written in the same pass, on what followEdits returned (stampEdits, stage P1)
    expect(app).toMatch(/const setProject = useRef\(\(update, edit\) => setProjectState\(prev =>\s*stampEdits\(prev, followEdits\(prev, typeof update === 'function' \? update\(prev\) : update, edit\), edit\)\)\)\.current;/);
    // React's own setter is used nowhere else: no write of the project can pass the marks by
    expect(app.match(/setProjectState\(/g)).toHaveLength(1);
  });

  test('the editor hands its change list to onChange, and the app hands it to the step of the history', () => {
    expect(editor).toMatch(/onChangeRef\.current\(text, smart \? \{ noMerge: true, source: 'smart-typing' \} : readSuggestionMeta\(update\), changes\);/);
    expect(app).toContain('onChange: (text, meta, changes) => updateChapterContent(text, false, meta, changes),');
    expect(app).toContain('const updateChapterContent = (newContent, skipHistory = false, meta = null, changes = null) => {');
    expect(app).toMatch(/new window\.UpdateContentCommand\(\s*setProject,\s*activeChapter\.id,\s*oldContent,\s*newContent,\s*meta,\s*changes\s*\)/);
    // The two writes without a history step tell the setter the same
    expect(app).toMatch(/\}\), \{ chapterId: activeChapter\.id, changes \}\);/);
    expect(app).toMatch(/\}\), \{ chapterId, changes \}\);/);
  });

  test('Korvaa kaikki hands the hits of each chapter as its change list', () => {
    expect(app).toContain('changes.push({ chapter, content, text: replaced.text, ranges: replaced.changes });');
    expect(app).toContain('changes.forEach(change => setChapterText(change.chapter.id, change.content, change.text, { noMerge: true }, change.ranges))');
    expect(app).toContain('new window.UpdateContentCommand(setProject, chapterId, oldContent, newContent, meta, changes)');
  });

  test('a change from outside the editor has the margin measured again, only where there are marks', () => {
    // In the effect that mirrors an outside change, after the change has been dispatched into the editor
    const mirrored = editor.indexOf('annotations: External.of(true)');
    const called = editor.indexOf('if (onExternalChangeRef.current) onExternalChangeRef.current();');
    const effectEnd = editor.indexOf('}, [value]);');
    expect(mirrored).toBeGreaterThan(-1);
    expect(called).toBeGreaterThan(mirrored);
    expect(effectEnd).toBeGreaterThan(called);
    expect(editor).toContain('onExternalChangeRef.current = onExternalChange;');
    expect(app).toMatch(/onExternalChange: \(\) => \{\s*if \(\(activeChapter\.annotations \|\| \[\]\)\.length > 0\) setEditorDimensions\(dimensions => \(\{ \.\.\.dimensions \}\)\);\s*\},/);
  });

  test('the old consistency checker is gone, and with it the one writer that placed marks on a text read earlier (stage P5)', () => {
    expect(app).not.toContain('mapAnnotationsBetween');
    expect(app).not.toContain('AI_CONSISTENCY');
  });

  // Bookmarks are moved by the same setter (followEdits), so the app only has to read them as they are now
  test('a bookmark\'s row reads its words from the chapter\'s text now, and a jump needs a chapter that exists', () => {
    expect(app).toContain("const context = chapter ? excerptAround(chapter.content, bookmark.position) : stripMarkers(bookmark.context).trim();");
    // The words kept with the bookmark are read the same way when it is made
    expect(app).toContain('const context = excerptAround(activeChapter.content, position);');
    // (the chapter is looked up through the tree since the long-manuscript stage P1: a chapter under a chapter counts)
    expect(app).toMatch(/const jumpToBookmark = \(bookmark\) => \{[^}]*if \(!findChapter\(project\.structure, bookmark\.chapterId\)\) \{\s*notify\('warning', 'Kirjanmerkin luku on poistettu\.'\);\s*return;/);
    // No path of the app writes a bookmark's position itself: the list is only added to and filtered
    expect(app.match(/bookmarks: /g)).toHaveLength(3);
  });
});
