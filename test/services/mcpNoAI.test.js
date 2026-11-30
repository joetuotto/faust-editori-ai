/**
 * @jest-environment node
 *
 * The MCP server (mcp-server/index.js, for Claude Desktop) and the chapters marked "Ei tekoälylle" (the final review,
 * K-01; the lead's ruling): every read leaves out a protected chapter's text, summaries and anything taken from it, and
 * write_chapter refuses such a chapter. The filter is the pure CommonJS file mcp-server/noAI.cjs; index.js is an ES
 * module of its own package, so its wiring is read as source.
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

const {
  NOAI_TEXT, protectionOf, adoptMarks, isProtected, filterItems, chapterRows, chapterRefusal, resourceDescription, projectForModel,
  withoutProtectedText, withoutProtectedAppearances, wordTotal, guardText
} = require('../../mcp-server/noAI.cjs');

const SECRET = 'Kellarissa haisi kostea paperi. Anna löysi hyllyn takaa vanhan karttakirjan, jonka kanteen oli kirjoitettu Ilmari Lind.';
const SECRET_CHILD = 'Arkun kannessa oli ankkurin kuva, ja sen alla luki vuosiluku, jota kukaan ei ollut nähnyt ennen tätä iltaa.';

function book() {
  return {
    title: 'Testikirja',
    structure: [
      { id: 'c1', type: 'chapter', title: 'Avain', content: '# Avain\n\nPekka ajoi punaisen lava-autonsa Myllytien päähän.', synopsis: 'Pekka saapuu.', wordCount: 7 },
      {
        id: 'c2', type: 'chapter', title: 'Kirjasto', noAI: true, order: 1,
        content: `# Kirjasto\n\n${SECRET}`, synopsis: 'Anna löytää kartan.', synopsisAI: 'Tekoälyn tiivistelmä kartasta.',
        synopsisManual: 'Oma tiivistelmä.', notes: 'Muistiinpano', versions: [{ content: SECRET }], ledger: [{ id: 'e1', text: 'Kartta on Ilmarin.' }],
        findings: [{ id: 'f1', quote: 'kostea paperi' }], beats: [{ id: 'b1', text: 'Anna löytää kartan.' }], wordCount: 20
      },
      {
        id: 'osa', type: 'folder', title: 'Osa 2', content: '',
        children: [
          { id: 'c3', type: 'chapter', title: 'Kellari', noAI: true, content: SECRET_CHILD, synopsis: 'Arkku.' },
          { id: 'c4', type: 'chapter', title: 'Satama', content: 'Lautta lähti kuudelta.', synopsis: 'Lautta.' }
        ]
      }
    ],
    snapshots: [{ id: 's1', name: 'Ennen', structure: [{ id: 'c2', title: 'Kirjasto', content: SECRET }, { id: 'c1', title: 'Avain', content: 'Vanha teksti.' }] }],
    bookmarks: [{ id: 'b1', chapterId: 'c2', context: 'vanhan karttakirjan, jonka kanteen' }, { id: 'b2', chapterId: 'c1', context: 'lava-autonsa' }],
    aiLog: { version: 1, rows: [{ id: 'r1', chapterId: 'c2', before: 'kostea paperi', after: 'kostea, vanha paperi' }, { id: 'r2', chapterId: 'c1', instruction: 'Tiivistä.' }] },
    characters: [{ id: 'h1', name: 'Anna' }]
  };
}

describe('the protected chapters are the app\'s: noAI true, at any depth, each by its own mark', () => {
  test('protectionOf reads the marks of every project given, nested chapters too', () => {
    const marks = protectionOf(book());
    expect(Array.from(marks.ids).sort()).toEqual(['c2', 'c3']);
    expect(marks.titles.sort()).toEqual(['Kellari', 'Kirjasto']);
    expect(marks.index).toHaveLength(2);
    // A mark set in the file on disk after the project was loaded protects the loaded copy's chapter too
    const loaded = book();
    const onDisk = book();
    onDisk.structure[0].noAI = true;
    const both = protectionOf(loaded, onDisk);
    expect(isProtected(loaded.structure[0], both)).toBe(true);
    expect(isProtected(loaded.structure[0], protectionOf(loaded))).toBe(false);
    // Only `true` marks a chapter, as in the app; a folder does not mark its children
    expect(isProtected({ id: 'x', noAI: 'true' }, protectionOf())).toBe(false);
    expect(isProtected(loaded.structure[2], protectionOf(loaded))).toBe(false);
    expect(protectionOf(null, undefined, 'x')).toMatchObject({ titles: [], index: [] });
  });
});

describe('every read leaves the protected chapter out', () => {
  test('get_chapters lists it by its title and the note, without its summary or word count', () => {
    const project = book();
    const rows = chapterRows(project, protectionOf(project));
    expect(rows[1]).toEqual({ index: 1, id: 'c2', title: 'Kirjasto', noAI: true, note: 'merkitty ”Ei tekoälylle”' });
    // An unprotected chapter's row is as it always was
    expect(rows[0]).toEqual({ index: 0, id: 'c1', title: 'Avain', synopsis: 'Pekka saapuu.', wordCount: 8 });
    expect(JSON.stringify(rows)).not.toMatch(/Anna löytää|karttakirjan|Tekoälyn tiivistelmä/);
  });

  test('get_chapter_content and the chapter resource are refused; write_chapter too, each with its sentence', () => {
    const project = book();
    const marks = protectionOf(project);
    expect(chapterRefusal(project.structure[1], marks, 'read'))
      .toBe('Luku ”Kirjasto” on merkitty ”Ei tekoälylle”: sen tekstiä, tiivistelmää tai muuta siitä otettua ei anneta mallille.');
    expect(chapterRefusal(project.structure[1], marks, 'write')).toBe('Luku ”Kirjasto” on merkitty ”Ei tekoälylle”: tekoäly ei kirjoita siihen.');
    expect(chapterRefusal(project.structure[2].children[0], marks, 'read')).toMatch(/^Luku ”Kellari” on merkitty/);
    expect(chapterRefusal(project.structure[0], marks, 'read')).toBeNull();
    expect(chapterRefusal(project.structure[0], marks, 'write')).toBeNull();
    expect(chapterRefusal({ id: 'n', noAI: true }, marks, 'write')).toBe('Luku ”Nimetön luku” on merkitty ”Ei tekoälylle”: tekoäly ei kirjoita siihen.');
  });

  test('the resource list describes it by the note, not its summary', () => {
    const project = book();
    const marks = protectionOf(project);
    expect(resourceDescription(project.structure[1], marks)).toBe(NOAI_TEXT.note);
    expect(resourceDescription(project.structure[0], marks)).toBe('Pekka saapuu.');
    expect(resourceDescription({ id: 'z' }, marks)).toBe('');
  });

  test('faust://project/current: the chapter, its copy in a Tilannekuva, its bookmarks and usage rows left out', () => {
    const project = book();
    const before = JSON.stringify(project);
    const marks = protectionOf(project);
    const shown = projectForModel(project, marks);
    // The loaded project is not changed
    expect(JSON.stringify(project)).toBe(before);
    expect(shown.structure[1]).toEqual({ id: 'c2', title: 'Kirjasto', noAI: true, note: NOAI_TEXT.note, type: 'chapter', order: 1 });
    expect(shown.structure[2].children[0]).toEqual({ id: 'c3', title: 'Kellari', noAI: true, note: NOAI_TEXT.note, type: 'chapter' });
    expect(shown.structure[2].children[1]).toBe(project.structure[2].children[1]);
    expect(shown.structure[0]).toBe(project.structure[0]);
    expect(shown.snapshots[0].structure[0]).toEqual({ id: 'c2', title: 'Kirjasto', noAI: true, note: NOAI_TEXT.note });
    expect(shown.snapshots[0].structure[1]).toEqual({ id: 'c1', title: 'Avain', content: 'Vanha teksti.' });
    expect(shown.bookmarks.map(mark => mark.id)).toEqual(['b2']);
    expect(shown.aiLog.rows.map(row => row.id)).toEqual(['r2']);
    expect(shown.characters).toBe(project.characters);
    const text = JSON.stringify(shown, null, 2);
    for (const piece of ['Kellarissa haisi', 'karttakirjan', 'Arkun kannessa', 'Anna löytää kartan', 'Tekoälyn tiivistelmä', 'Oma tiivistelmä', 'Muistiinpano', 'Kartta on Ilmarin', 'kostea']) {
      expect([piece, text.includes(piece)]).toEqual([piece, false]);
    }
    // Nothing is left for the last check to find
    expect(guardText(text, marks)).toBeNull();
  });

  test('a structure without protected chapters comes back as it was', () => {
    const items = [{ id: 'a', content: 'x', children: [{ id: 'b', content: 'y' }] }];
    expect(filterItems(items, protectionOf({ structure: items }))).toEqual(items);
    expect(filterItems(null, protectionOf())).toBeNull();
    expect(projectForModel(null, protectionOf())).toBeNull();
  });
});

describe('a text of the project that holds a passage of a protected chapter is replaced by a note', () => {
  test('withoutProtectedText replaces only the strings that hold one, and keeps the rest as they were', () => {
    const project = book();
    const marks = protectionOf(project);
    const value = { a: 'Lyhyt.', b: [`Lainaus: ${SECRET}`, 'Pekka ajoi punaisen lava-autonsa Myllytien päähän.'], c: { d: 7 } };
    const shown = withoutProtectedText(value, marks);
    expect(shown.b[0]).toBe('(jätetty pois: tekstiä luvusta ”Kirjasto”, joka on merkitty ”Ei tekoälylle”)');
    expect(NOAI_TEXT.leftOut('Kirjasto')).toBe(shown.b[0]);
    expect(shown.b[1]).toBe(value.b[1]);
    expect(shown.c).toBe(value.c);
    expect(shown.a).toBe('Lyhyt.');
    // Nothing protected: the same value back
    const clean = { a: 'Pekka ajoi punaisen lava-autonsa Myllytien päähän.' };
    expect(withoutProtectedText(clean, marks)).toBe(clean);
    expect(withoutProtectedText(clean, protectionOf())).toBe(clean);
  });

  test('another chapter that quotes a protected passage: its text and its summary are left out in the listings', () => {
    const project = book();
    project.structure[0].content = `# Avain\n\nPekka muisti kirjeen: ${SECRET}`;
    project.structure[0].synopsis = `Pekka lukee: ${SECRET_CHILD}`;
    const marks = protectionOf(project);
    const shown = projectForModel(project, marks);
    expect(shown.structure[0].content).toBe(NOAI_TEXT.leftOut('Kirjasto'));
    expect(shown.structure[0].synopsis).toBe(NOAI_TEXT.leftOut('Kellari'));
    expect(shown.structure[0].title).toBe('Avain');
    expect(guardText(JSON.stringify(shown, null, 2), marks)).toBeNull();
    expect(chapterRows(project, marks)[0].synopsis).toBe(NOAI_TEXT.leftOut('Kellari'));
    expect(resourceDescription(project.structure[0], marks)).toBe(NOAI_TEXT.leftOut('Kellari'));
    // Reading that chapter itself is refused by the last check, as the app's wire guard refuses such a request
    expect(guardText(project.structure[0].content, marks)).toBe(NOAI_TEXT.answer('Kirjasto'));
  });
});

describe('the last check: an answer that still carries protected text is not given', () => {
  test('a passage of a protected chapter inside any answer is found, its title alone is not', () => {
    const project = book();
    const marks = protectionOf(project);
    expect(guardText(`# Avain\n\nPekka sanoi: ${SECRET.slice(0, 60)}`, marks))
      .toBe('Vastausta ei annettu: siinä oli tekstiä luvusta ”Kirjasto”, joka on merkitty ”Ei tekoälylle”.');
    expect(guardText(JSON.stringify({ text: SECRET_CHILD }), marks)).toMatch(/luvusta ”Kellari”/);
    // The listing by title and note passes, and so does unprotected text
    expect(guardText(JSON.stringify(chapterRows(project, marks), null, 2), marks)).toBeNull();
    expect(guardText('# Avain\n\nPekka ajoi punaisen lava-autonsa Myllytien päähän.', marks)).toBeNull();
    // A long protected title is listed, not refused: the title is not the chapter's text
    const long = { structure: [{ id: 'p', noAI: true, title: 'Kirjaston kellarin pitkä ja synkkä salaisuus vuodelta 1952', content: '# Kirjaston kellarin pitkä ja synkkä salaisuus vuodelta 1952\n\nTeksti, jota kukaan ei saa lukea, jatkuu tässä pitkään.' }] };
    const longMarks = protectionOf(long);
    expect(guardText(JSON.stringify(chapterRows(long, longMarks), null, 2), longMarks)).toBeNull();
    // Without protected chapters nothing is checked
    expect(guardText(SECRET, protectionOf({ structure: [{ id: 'a', content: SECRET }] }))).toBeNull();
  });
});

describe('the server reads every answer through the filter (mcp-server/index.js)', () => {
  const server = read('mcp-server/index.js');

  test('index.js imports noAI.cjs and reads the marks of the loaded copy and of the file on disk', () => {
    expect(server).toMatch(/import noAI from '\.\/noAI\.cjs';/);
    expect(server).toMatch(/async function currentMarks\(\) \{[\s\S]*?fs\.readFile\(currentProjectPath, 'utf-8'\)[\s\S]*?const marks = protectionOf\(currentProject, onDisk\);\s*adoptMarks\(currentProject, marks\);\s*return marks;/);
  });

  test('get_chapters, get_chapter_content, write_chapter, analyze_continuity and both resources use it', () => {
    const tool = (name) => {
      const start = server.indexOf(`case '${name}':`);
      // Up to the next tool's case (a tool's own switch is indented deeper)
      return server.slice(start, server.indexOf('\n      case \'', start + 10));
    };
    expect(tool('get_chapters')).toMatch(/chapterRows\(currentProject, await currentMarks\(\)\)/);
    expect(tool('get_chapter_content')).toMatch(/chapterRefusal\(chapter, await currentMarks\(\), 'read'\)[\s\S]*isError: true/);
    // The refusal comes before anything of the chapter is changed or saved
    const write = tool('write_chapter');
    expect(write.indexOf("chapterRefusal(chapter, await currentMarks(), 'write')")).toBeGreaterThan(-1);
    expect(write.indexOf("chapterRefusal(chapter, await currentMarks(), 'write')")).toBeLessThan(write.indexOf('chapter.content = '));
    expect(write.indexOf("chapterRefusal(chapter, await currentMarks(), 'write')")).toBeLessThan(write.indexOf('saveProject()'));
    expect(tool('analyze_continuity')).toMatch(/if \(isProtected\(ch, marks\)\) \{\s*leftOut\.push\(chapterNum\);\s*return;\s*\}\s*const content = ch\.content/);
    expect(server).toMatch(/description: resourceDescription\(ch, marks\)/);
    expect(server).toMatch(/guarded\(JSON\.stringify\(projectForModel\(currentProject, marks\), null, 2\), marks\)/);
    expect(server).toMatch(/const readRefusal = chapterRefusal\(chapter, marks, 'read'\);\s*if \(readRefusal\) throw new Error\(readRefusal\);/);
    expect(server).toMatch(/text: guarded\(chapter\.content \|\| '', marks\)/);
    // The whole project goes out only filtered (saveProject still writes the whole copy into its own file)
    expect(server).not.toMatch(/text: JSON\.stringify\(currentProject/);
    expect(server).not.toMatch(/description: ch\.synopsis/);
  });

  test('every tool answer passes the last check before it is given', () => {
    expect(server).toMatch(/server\.setRequestHandler\(CallToolRequestSchema, async \(request\) => \{\s*const result = await handleTool\(request\);\s*const marks = await currentMarks\(\);[\s\S]*?guardText\(part\.text, marks\)[\s\S]*?return result;\s*\}\);/);
    // The direct write into an unprotected chapter stays as it was (the owner decides about it)
    expect(server).toMatch(/default:\s*chapter\.content = args\.content;/);
  });
});

// The lead's nit round, repair (NR1-01): the server saves its loaded copy over the file (write_chapter, create_chapter).
// A mark the author set in FAUST after load_project protected the chapter only while the file still had it; the save
// took it away, and the chapter then went to the model
describe('the server never writes the file with fewer marks than it read (NR1-01)', () => {
  const copy = (value) => JSON.parse(JSON.stringify(value));

  test('a mark on disk, a write to another chapter, the save: the marked chapter is still refused, and the file keeps the mark', () => {
    // load_project: the loaded copy has Avain unmarked
    const loaded = copy(book());
    loaded.structure.push({ id: 'c5', type: 'chapter', title: 'Satama', content: 'Lautta lähti kuudelta.' });
    // The author marks Avain in FAUST, which saves the file
    let disk = copy(loaded);
    disk.structure[0].noAI = true;

    // Before the server saves: currentMarks reads both and sets the disk's mark on the loaded copy
    let marks = protectionOf(loaded, disk);
    expect(adoptMarks(loaded, marks)).toBe(1);
    expect(loaded.structure[0].noAI).toBe(true);
    expect(chapterRefusal(loaded.structure[0], marks, 'read')).toBe(NOAI_TEXT.read('Avain'));

    // write_chapter into Satama (another chapter), then saveProject writes the loaded copy over the file
    loaded.structure[3].content = 'Lautta lähti seitsemältä.';
    adoptMarks(loaded, protectionOf(loaded, disk));
    disk = copy(loaded);

    // After the save: the file still marks Avain, and a read of it (get_chapter_content, faust://chapter/…) is refused
    expect(disk.structure[0].noAI).toBe(true);
    marks = protectionOf(loaded, disk);
    expect(chapterRefusal(loaded.structure[0], marks, 'read')).toBe(NOAI_TEXT.read('Avain'));
    expect(chapterRefusal(loaded.structure[0], marks, 'write')).toBe(NOAI_TEXT.write('Avain'));
    expect(chapterRows(loaded, marks)[0]).toEqual({ index: 0, id: 'c1', title: 'Avain', noAI: true, note: NOAI_TEXT.note });
    // The rest of the write is as it was: Satama's new text is in the file
    expect(disk.structure[3].content).toBe('Lautta lähti seitsemältä.');

    // Without the adoption the save took the mark away (the defect): the stale copy written over the file
    const stale = copy(book());
    const markedOnDisk = copy(stale);
    markedOnDisk.structure[0].noAI = true;
    expect(chapterRefusal(stale.structure[0], protectionOf(stale, markedOnDisk), 'read')).not.toBeNull();
    const savedStale = copy(stale);
    expect(chapterRefusal(stale.structure[0], protectionOf(stale, savedStale), 'read')).toBeNull();
  });

  test('adoptMarks marks by id at any depth, never takes a mark away and changes nothing else', () => {
    const loaded = copy(book());
    const disk = copy(loaded);
    disk.structure[2].children[1].noAI = true;
    delete disk.structure[1].noAI;
    const before = copy(loaded);
    expect(adoptMarks(loaded, protectionOf(loaded, disk))).toBe(1);
    expect(loaded.structure[2].children[1].noAI).toBe(true);
    // The loaded copy's own mark stays though the disk lost it (the safe side; the stale overwrite is the owner's)
    expect(loaded.structure[1].noAI).toBe(true);
    const { noAI: added, ...rest } = loaded.structure[2].children[1];
    expect(added).toBe(true);
    expect(rest).toEqual(before.structure[2].children[1]);
    expect(loaded.structure[0]).toEqual(before.structure[0]);
    // Nothing more to mark, nothing given, an item without an id
    expect(adoptMarks(loaded, protectionOf(loaded, disk))).toBe(0);
    expect(adoptMarks(null, protectionOf(disk))).toBe(0);
    expect(adoptMarks(loaded, null)).toBe(0);
    const noId = { structure: [{ title: 'Ilman tunnusta', content: 'x' }] };
    expect(adoptMarks(noId, protectionOf({ structure: [{ title: 'Ilman tunnusta', noAI: true, content: 'x' }] }))).toBe(0);
  });

  test('index.js: currentMarks sets the marks on the loaded copy, and saveProject reads them before it writes', () => {
    const server = read('mcp-server/index.js');
    const save = server.slice(server.indexOf('async function saveProject()'), server.indexOf('async function currentMarks()'));
    expect(save.indexOf('await currentMarks();')).toBeGreaterThan(-1);
    expect(save.indexOf('await currentMarks();')).toBeLessThan(save.indexOf('fs.writeFile(currentProjectPath'));
    expect(server).toMatch(/const \{\s*protectionOf, adoptMarks,/);
    // write_chapter and create_chapter save through it
    expect(server.match(/await saveProject\(\)/g)).toHaveLength(2);
    expect(server).not.toMatch(/fs\.writeFile\((?!currentProjectPath, JSON\.stringify\(currentProject, null, 2\)\))/);
  });
});

// The lead's nit round, repair (NR1-02): get_characters, get_locations and get_project_info wrote raw project data as
// JSON, and only the last check read it; JSON writes a line break as \n and a straight quote as \", so the guard's
// windows and lines did not match
describe('JSON answers are read by their strings (NR1-02)', () => {
  const LINES = ['– Missä olit? Anna kysyi.', '– Kellarissa, Pekka sanoi.', '– Mitä siellä on?', 'He said "the map was never ours" and left the room.'];
  function dialogueBook() {
    const project = book();
    project.structure[1].content = `# Kirjasto\n\n${LINES.join('\n')}\n\nAnna sulki oven perässään ja jäi kuuntelemaan sadetta.`;
    project.characters = [
      { id: 'h1', name: 'Anna', notes: `${LINES[0]}\n${LINES[1]}`, basicInfo: { name: 'Anna', role: 'päähenkilö', traits: ['utelias'] } },
      { id: 'h2', name: 'Pekka', notes: 'Ajaa punaista lava-autoa.' }
    ];
    project.locations = [
      { id: 'p1', name: 'Satama', type: 'paikka', description: LINES[3] },
      { id: 'p2', name: 'Myllytie', type: 'tie', description: 'Tie päättyy kääntöpaikkaan.' }
    ];
    return project;
  }

  test('a multi-line note and a straight-quoted line: refused raw, and now in their JSON form too', () => {
    const project = dialogueBook();
    const marks = protectionOf(project);
    const refusal = NOAI_TEXT.answer('Kirjasto');
    // Each string as it is was always refused
    expect(guardText(project.characters[0].notes, marks)).toBe(refusal);
    expect(guardText(project.locations[0].description, marks)).toBe(refusal);
    // The JSON of the answers (as get_characters detailed and get_locations wrote them) gave null before
    expect(guardText(JSON.stringify(project.characters, null, 2), marks)).toBe(refusal);
    expect(guardText(JSON.stringify(project.locations.map(l => ({ id: l.id, name: l.name, type: l.type, description: l.description.substring(0, 100) })), null, 2), marks)).toBe(refusal);
    expect(guardText(JSON.stringify({ characters: project.characters }), marks)).toBe(refusal);
    // Clean JSON and text that only looks like JSON pass
    expect(guardText(JSON.stringify([project.characters[1], project.locations[1]], null, 2), marks)).toBeNull();
    expect(guardText('[ei JSONia', marks)).toBeNull();
    expect(guardText('{"a": ', marks)).toBeNull();
  });

  test('the payloads of get_characters, get_locations and get_project_info: the string replaced by the note, the rest kept', () => {
    const project = dialogueBook();
    const marks = protectionOf(project);
    const note = NOAI_TEXT.leftOut('Kirjasto');
    // get_characters, detailed: the raw characters
    const detailed = withoutProtectedText(project.characters, marks);
    expect(detailed[0]).toEqual({ ...project.characters[0], notes: note });
    expect(detailed[1]).toBe(project.characters[1]);
    expect(guardText(JSON.stringify(detailed, null, 2), marks)).toBeNull();
    // get_locations: the description as shown
    const shown = withoutProtectedText(project.locations.map(l => ({ id: l.id, name: l.name, type: l.type, description: l.description.substring(0, 100) })), marks);
    expect(shown[0]).toEqual({ id: 'p1', name: 'Satama', type: 'paikka', description: note });
    expect(shown[1].description).toBe('Tie päättyy kääntöpaikkaan.');
    expect(guardText(JSON.stringify(shown, null, 2), marks)).toBeNull();
    // get_project_info: a theme that quotes the chapter
    const info = withoutProtectedText({ title: 'Testikirja', theme: `${LINES[2]}\n${LINES[1]}`, chapters: 3 }, marks);
    expect(info).toEqual({ title: 'Testikirja', theme: note, chapters: 3 });
    // faust://project/current replaces the same strings
    const resource = projectForModel(project, marks);
    expect(resource.characters[0].notes).toBe(note);
    expect(resource.locations[0].description).toBe(note);
    expect(guardText(JSON.stringify(resource, null, 2), marks)).toBeNull();
  });

  test('index.js runs withoutProtectedText over the three payloads before JSON.stringify', () => {
    const server = read('mcp-server/index.js');
    const tool = (name) => {
      const start = server.indexOf(`case '${name}':`);
      return server.slice(start, server.indexOf('\n      case \'', start + 10));
    };
    // NR1-10: the marks are read once at the top of the case, then passed on
    expect(tool('get_project_info')).toMatch(/const marks = await currentMarks\(\);\s*const info = withoutProtectedText\(\{[\s\S]*?\}, marks\);[\s\S]*?text: JSON\.stringify\(info, null, 2\)/);
    expect(tool('get_characters')).toMatch(/const marks = await currentMarks\(\);\s*const characters = withoutProtectedText\(withoutProtectedAppearances\(currentProject\.characters \|\| \[\], currentProject, marks\)\.map\([\s\S]*?\), marks\);[\s\S]*?JSON\.stringify\(characters, null, 2\)/);
    expect(tool('get_locations')).toMatch(/const locations = withoutProtectedText\(\(currentProject\.locations \|\| \[\]\)\.map\([\s\S]*?\), await currentMarks\(\)\);[\s\S]*?JSON\.stringify\(locations, null, 2\)/);
    // The header no longer claims that the last check alone covers every answer
    const header = read('mcp-server/noAI.cjs').split('*/')[0];
    expect(header).toContain('A JSON answer is read both');
    expect(header).toContain('NR1-02');
  });
});

// Found with NR1-02's test: the last check took every protected title out of the text before it read it, inside longer
// words too, so a chapter `Kellari` hid `Kellarissa, Pekka sanoi.` of the protected Kirjasto
describe('the last check passes over a protected title only where the server writes it (the lead\'s nit round, repair and NR2-01)', () => {
  test('a word that begins with a protected title is read; the title itself, in quotes or alone, is not text', () => {
    const project = book();
    project.structure[1].content = '# Kirjasto\n\n– Mitä siellä on?\n– Kellarissa, Pekka sanoi.\n\nAnna sulki oven.';
    const marks = protectionOf(project);
    expect(marks.titles).toContain('Kellari');
    expect(guardText('– Kellarissa, Pekka sanoi.', marks)).toBe(NOAI_TEXT.answer('Kirjasto'));
    expect(withoutProtectedText({ note: '– Kellarissa, Pekka sanoi.' }, marks)).toEqual({ note: NOAI_TEXT.leftOut('Kirjasto') });
    // The listings and the refusals name the titles: still no hit
    expect(guardText(JSON.stringify(chapterRows(project, marks), null, 2), marks)).toBeNull();
    expect(guardText(`${NOAI_TEXT.read('Kellari')}\n${NOAI_TEXT.read('Kirjasto')}`, marks)).toBeNull();
    // A title with characters a pattern would read is taken as it is
    const odd = { structure: [{ id: 'o', noAI: true, title: 'Luku (1) + kysymys? [osa]', content: '# Luku (1) + kysymys? [osa]\n\nTämä teksti on suojattu eikä sitä anneta mallille koskaan.' }] };
    const oddMarks = protectionOf(odd);
    expect(guardText(JSON.stringify(chapterRows(odd, oddMarks), null, 2), oddMarks)).toBeNull();
    expect(guardText('Tämä teksti on suojattu eikä sitä anneta mallille koskaan.', oddMarks)).toBe(NOAI_TEXT.answer('Luku (1) + kysymys? [osa]'));
  });
});

// NR2-01: the last check took every protected title out of the text before it read it. A chapter titled `Anna` or `3`
// then let a short protected line that names the chapter pass, which the app's wire guard refuses. Now a title is
// passed over only where the server writes it and only when it is long enough to match on its own
describe('the last check is never weaker than the app\'s wire guard (the lead\'s nit round, NR2-01)', () => {
  const { findProtected, protectedChapters, MIN_SEGMENT } = require('../../utils/noAIGuard.js');
  const shortTitles = () => ({
    structure: [
      { id: 'a', noAI: true, title: 'Anna', content: '# Anna\n\n– Tule, Anna, äiti huusi ovelta.\nMeri oli tyyni, ja Anna katsoi sitä.' },
      { id: 't', noAI: true, title: '3', content: 'Kello oli 3 ja laiva lähti satamasta.\nMuuta tekstiä tässä luvussa pitkään.' },
      { id: 'b', title: 'Satama', content: 'Hän muisti:\n– Tule, Anna, äiti huusi ovelta.' },
      { id: 'c', title: 'Laituri', content: 'Kello oli 3 ja laiva lähti satamasta.' }
    ],
    characters: [{ id: 'h', name: 'Anna', notes: 'Meri oli tyyni, ja Anna katsoi sitä.' }]
  });

  test('a short protected line that names its chapter is refused, as the app refuses it', () => {
    const project = shortTitles();
    const marks = protectionOf(project);
    for (const line of ['– Tule, Anna, äiti huusi ovelta.', 'Meri oli tyyni, ja Anna katsoi sitä.', 'Kello oli 3 ja laiva lähti satamasta.']) {
      // The app's own guard refuses it
      expect(findProtected(line, protectedChapters(project))).not.toBeNull();
      expect(guardText(line, marks)).not.toBeNull();
    }
    // In a character's note (get_characters detailed, faust://project/current) the note is replaced
    expect(withoutProtectedText(project.characters, marks)[0].notes).toBe(NOAI_TEXT.leftOut('Anna'));
    expect(projectForModel(project, marks).characters[0].notes).toBe(NOAI_TEXT.leftOut('Anna'));
    // Another chapter that quotes such a line on a line of its own is refused (get_chapter_content, faust://chapter/…)
    expect(guardText(project.structure[2].content, marks)).toBe(NOAI_TEXT.answer('Anna'));
    expect(guardText(project.structure[3].content, marks)).toBe(NOAI_TEXT.answer('3'));
  });

  test('the server\'s own listings and sentences that name a short title still pass', () => {
    const project = shortTitles();
    const marks = protectionOf(project);
    expect(guardText(JSON.stringify(chapterRows(project, marks), null, 2), marks)).toBeNull();
    expect(guardText(`${NOAI_TEXT.read('Anna')}\n${NOAI_TEXT.read('3')}\n${NOAI_TEXT.write('Anna')}`, marks)).toBeNull();
    const shown = projectForModel({ structure: project.structure.slice(0, 2) }, marks);
    expect(guardText(JSON.stringify(shown, null, 2), marks)).toBeNull();
  });

  test('a long title is passed over only where the server writes it, not in running text', () => {
    const title = 'Kirjaston kellarin pitkä ja synkkä salaisuus vuodelta 1952';
    expect(title.length).toBeGreaterThanOrEqual(MIN_SEGMENT);
    const long = { structure: [{ id: 'p', noAI: true, title, content: `# ${title}\n\nTeksti, jota kukaan ei saa lukea, jatkuu tässä pitkään.` }] };
    const marks = protectionOf(long);
    // The listing, the stub and the refusal pass
    expect(guardText(JSON.stringify(chapterRows(long, marks), null, 2), marks)).toBeNull();
    expect(guardText(JSON.stringify(projectForModel(long, marks), null, 2), marks)).toBeNull();
    expect(guardText(NOAI_TEXT.read(title), marks)).toBeNull();
    // The same title inside running text is read as the app reads it (the app refuses it too)
    const running = `Tämä liittyy lukuun ${title} ja sen tapahtumiin.`;
    expect(findProtected(running, protectedChapters(long))).not.toBeNull();
    expect(guardText(running, marks)).toBe(NOAI_TEXT.answer(title));
  });

  // The check of the lead's fixes (LC-01, P-1, LC-03, LC-04): a long title in quotation marks the author wrote, on a
  // line of its own before a short protected line, or between U+2028 separators was still passed over
  test('a protected line that quotes its chapter\'s long title is refused wherever the title stands in it', () => {
    const title = 'Kirjaston kellarin pitkä salaisuus';
    const quoted = `Hän kirjoitti kirjeen otsikolla ”${title}” ja sulki kuoren hitaasti.`;
    const said = `Isä sanoi aina, että ”${title}” oli hänen elämänsä suurin virhe.`;
    const separated = `Hän luki: \u2028${title}\u2028 ja itki.`;
    const project = {
      structure: [
        { id: 'p', noAI: true, title, content: `# ${title}\n\n${quoted}\n${said}\nLyhyt rivi tässä nyt.\nHän luki: ${title} ja itki.` },
        { id: 'a', noAI: true, title: 'Anna', content: '# Anna\n\n”Anna”, hän kuiskasi hiljaa.' },
        { id: 'u', title: 'Varissaari', content: `Muistiinpano:\n${quoted}` }
      ],
      characters: [{ id: 'h', name: 'Aino', notes: said }]
    };
    const marks = protectionOf(project);
    const app = protectedChapters(project);
    for (const text of [quoted, said, separated, `${title}\nLyhyt rivi tässä nyt.`, '”Anna”, hän kuiskasi hiljaa.', project.structure[2].content]) {
      expect([text, findProtected(text, app) !== null]).toEqual([text, true]);
      expect([text, guardText(text, marks) !== null]).toEqual([text, true]);
    }
    expect(withoutProtectedText(project.characters, marks)[0].notes).toBe(NOAI_TEXT.leftOut(title));
    expect(projectForModel(project, marks).structure[2].content).toBe(NOAI_TEXT.leftOut(title));
    // What the server writes still passes: the title alone, the rows, the stubs, the four sentences
    expect(guardText(title, marks)).toBeNull();
    expect(withoutProtectedText({ title }, marks)).toEqual({ title });
    expect(guardText(JSON.stringify(chapterRows(project, marks), null, 2), marks)).toBeNull();
    expect(guardText(JSON.stringify(chapterRows(project, marks)), marks)).toBeNull();
    expect(guardText(JSON.stringify(projectForModel({ structure: project.structure.slice(0, 2) }, marks), null, 2), marks)).toBeNull();
    expect(guardText([NOAI_TEXT.read(title), NOAI_TEXT.write(title), NOAI_TEXT.answer(title), NOAI_TEXT.leftOut(title)].join('\n'), marks)).toBeNull();
    // A title in straight quotes in plain text is not a JSON value: read as the app reads it
    const plain = `Hän sanoi: "${title}", ja lähti pois kotiin.`;
    expect(guardText(plain, marks) !== null).toBe(findProtected(plain, app) !== null);
  });
});

// NR1-10: numbers taken from a protected chapter. The app sends neither the word total nor the stored appearances to a
// model; the server leaves out the protected chapters' share of both
describe('numbers taken from a protected chapter are left out (the lead\'s nit round, NR1-10)', () => {
  const counted = () => ({
    targets: { currentTotal: 999, totalWords: 80000 },
    structure: [
      { id: 'x', title: 'Yksi', content: 'yksi kaksi kolme' },
      { id: 'y', title: 'Kaksi', noAI: true, content: 'neljä viisi kuusi seitsemän', children: [{ id: 'y1', title: 'Alaluku', content: 'kahdeksan yhdeksän' }] },
      { id: 'z', title: 'Kolme', content: '', children: [{ id: 'z1', title: 'Suojattu', noAI: true, content: 'kymmenen' }] }
    ],
    characters: [{ id: 'h1', name: 'Pekka', appearances: [0, 1, 2] }, { id: 'h2', name: 'Anna', appearances: [0] }],
    locations: [{ id: 'l1', name: 'Satama', appearances: [1], firstMentioned: 1 }, { id: 'l2', name: 'Tori', firstMentioned: 2 }]
  });

  test('wordTotal counts the words of every item that is not protected, children by their own mark', () => {
    const project = counted();
    const marks = protectionOf(project);
    // yksi kaksi kolme (3) + kahdeksan yhdeksän (2); the protected y and z1 are left out
    expect(wordTotal(project, marks)).toBe(5);
    // With no protected chapter the text is counted too: the app never writes the stored total (LC-07)
    expect(wordTotal({ targets: { currentTotal: 0 }, structure: [{ id: 'q', content: 'a b' }] }, protectionOf({ structure: [] }))).toBe(2);
    expect(wordTotal({ title: 'Ei rakennetta' }, protectionOf({ structure: [] }))).toBeNull();
  });

  test('appearances and a first mention that point at a protected top-level chapter are left out', () => {
    const project = counted();
    const marks = protectionOf(project);
    const characters = withoutProtectedAppearances(project.characters, project, marks);
    expect(characters[0]).toEqual({ id: 'h1', name: 'Pekka', appearances: [0, 2] });
    expect(characters[1]).toBe(project.characters[1]);
    const locations = withoutProtectedAppearances(project.locations, project, marks);
    expect(locations[0]).toEqual({ id: 'l1', name: 'Satama', appearances: [] });
    expect(locations[1]).toBe(project.locations[1]);
    // Nothing to leave out: the same list
    const none = { structure: [{ id: 'x', content: 'a' }], characters: [{ id: 'h', appearances: [0] }] };
    expect(withoutProtectedAppearances(none.characters, none, protectionOf(none))).toBe(none.characters);
  });

  test('faust://project/current gives the total and the lists without them; the project is not changed', () => {
    const project = counted();
    const before = JSON.stringify(project);
    const shown = projectForModel(project, protectionOf(project));
    expect(JSON.stringify(project)).toBe(before);
    expect(shown.targets).toEqual({ currentTotal: 5, totalWords: 80000 });
    expect(shown.characters[0].appearances).toEqual([0, 2]);
    expect(shown.locations[0]).not.toHaveProperty('firstMentioned');
  });

  test('index.js gives the total through wordTotal and the detailed characters without protected appearances', () => {
    const server = read('mcp-server/index.js');
    expect(server).toMatch(/Words: \$\{projectWords\(marks\)\}/);
    expect(server).toMatch(/wordCount: projectWords\(marks\)/);
    expect(server).toMatch(/withoutProtectedAppearances\(currentProject\.characters \|\| \[\], currentProject, marks\)/);
  });
});

// The second check of the lead's fixes: RC-4 (the server's own left-out note in a JSON answer was refused for a long
// title holding a straight quote, a backslash or a tab, as JSON writes those escaped) and RN-2 (get_chapters' word count)
describe('the server\'s own output passes for any long title, and its rows count words as wordTotal does', () => {
  test('RC-4: a long title with a straight quote, a backslash or a tab: the notes, rows and project pass, the text is refused', () => {
    const para = 'Tämä on suojatun luvun kappale, jota ei saa antaa mallille missään muodossa koskaan.';
    for (const title of ['Hän sanoi "ei" ja lähti yksin pimeään talviseen yöhön kohti kotia', 'Polku C:\\kansio ja muuta pitkää tekstiä tähän', 'Sarkain\tvälissä ja pitkä otsikko jatkuu tässä']) {
      const project = { structure: [{ id: 'p', noAI: true, title, content: `# ${title}\n\n${para}` }, { id: 'u', title: 'Muu', content: 'Vapaa teksti.' }], characters: [{ name: 'X', notes: para }] };
      const marks = protectionOf(project);
      const characters = withoutProtectedText(project.characters, marks);
      expect(characters[0].notes).toBe(NOAI_TEXT.leftOut(title.trim()));
      expect([title, guardText(JSON.stringify(characters, null, 2), marks)]).toEqual([title, null]);
      expect([title, guardText(JSON.stringify(chapterRows(project, marks), null, 2), marks)]).toEqual([title, null]);
      expect([title, guardText(JSON.stringify(projectForModel(project, marks), null, 2), marks)]).toEqual([title, null]);
      expect(guardText(para, marks)).toBe(NOAI_TEXT.answer(title.trim()));
    }
  });

  test('RN-2: an empty chapter has 0 words in get_chapters\' rows', () => {
    const project = { structure: [{ id: 'a', title: 'Tyhjä', content: '' }, { id: 'b', title: 'Kaksi', content: '  kaksi sanaa ' }, { id: 'c', title: 'Ei tekstiä' }] };
    const marks = protectionOf(project);
    expect(chapterRows(project, marks).map(row => row.wordCount)).toEqual([0, 2, 0]);
    expect(wordTotal(project, marks)).toBe(2);
  });
});
