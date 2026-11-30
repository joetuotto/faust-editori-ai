/**
 * @jest-environment node
 *
 * One chapter numbering everywhere the author or the model reads a chapter number (ruling 4.1 of amendment A13 of the
 * long-manuscript program, P11 follow-up 2): a chapter under another is 2.1 after its parent, in the summaries part,
 * the Jatkuvuuskirja labels and lines, the assistant's and the passes' `Luku N` lines and the tools; every reader of a
 * model's `Luku N` reads 2.1, and `Luku 2` never means chapter 2.1. A book without nested chapters is numbered 1, 2, 3
 * as before, so its prompts are the same.
 */
const {
  chapterNumbers, isChapterNumber, readChapterNumber, sameChapterNumber, compareChapterNumbers, hasNestedChapters, outlineNumbers,
  itemNumbers, itemLabel
} = require('../../src/services/project/chapterTimes');
const ledger = require('../../src/services/story/ledger');
const { buildContext } = require('../../src/services/ai/contextBuilder');
const { resolveSource, ledgerSources, contextSources } = require('../../src/services/ai/reviewPass');
const tools = require('../../src/services/ai/assistantTools');
const { openChapterLabel } = require('../../src/services/ai/assistantSession');
const threads = require('../../src/services/ai/threadPass');

const at = '2026-11-30T10:00:00.000Z';
const entry = (id, fields = {}) => ({
  id, kind: 'fact', subject: 'Anna Virta', subjectId: null, text: 'Annan silmät ovat vihreät.', quote: 'vihreät silmät',
  from: null, to: null, located: false, status: 'confirmed', source: 'author', createdAt: at, statusAt: at, ...fields
});
const chapter = (id, title, content, extra = {}) => ({ id, title, type: 'chapter', content, synopsis: `${title}: mitä tapahtuu.`, ...extra });

// Avain (1), Kirjasto (2) with Kohtaus (2.1) and Laituri (2.2) under it, Varissaari (3)
const nested = () => ({
  title: 'Kirja', language: 'fi', codex: [],
  structure: [
    chapter('c1', 'Avain', 'Anna katsoi vihreillä silmillään.', { ledger: [entry('e1')] }),
    chapter('c2', 'Kirjasto', 'Kirjastossa oli hiljaista.', {
      children: [
        chapter('c21', 'Kohtaus', 'Pekka tuli sisään.', { ledger: [entry('e21', { kind: 'state', subject: 'Pekka', text: 'Pekka on kirjastossa.', quote: 'Pekka tuli sisään' })] }),
        chapter('c22', 'Laituri', 'Vene odotti laiturissa.')
      ]
    }),
    chapter('c3', 'Varissaari', 'Anna nousi saareen. Hänen silmänsä olivat ruskeat.')
  ]
});

// The same book without nesting, with an empty folder at the top level (a heading that holds nothing)
const flat = () => ({
  title: 'Kirja', language: 'fi', codex: [],
  structure: [
    chapter('c1', 'Avain', 'Anna katsoi vihreillä silmillään.', { ledger: [entry('e1')] }),
    { id: 'f1', title: 'Tyhjä kansio', type: 'folder', content: '' },
    chapter('c2', 'Kirjasto', 'Kirjastossa oli hiljaista.', { ledger: [entry('e2', { subject: 'Pekka', text: 'Pekka on kirjastossa.' })] }),
    chapter('c3', 'Varissaari', 'Anna nousi saareen. Hänen silmänsä olivat ruskeat.')
  ]
});

describe('chapterNumbers: one numbering', () => {
  test('a nested chapter is 2.1 after its parent; a whole number stays a number', () => {
    expect(chapterNumbers(nested().structure).map(row => [row.id, row.number, row.depth]))
      .toEqual([['c1', 1, 0], ['c2', 2, 0], ['c21', '2.1', 1], ['c22', '2.2', 1], ['c3', 3, 0]]);
    expect(hasNestedChapters(nested().structure)).toBe(true);
  });

  test('a book without nested chapters is numbered as the flat count numbered it: an empty folder takes no number', () => {
    expect(chapterNumbers(flat().structure).map(row => [row.id, row.number])).toEqual([['c1', 1], ['c2', 2], ['c3', 3]]);
    expect(hasNestedChapters(flat().structure)).toBe(false);
    // outlineNumbers (the split view's list) numbers every item, as before
    expect(outlineNumbers(flat().structure).map(row => row.number)).toEqual(['1', '2', '3', '4']);
  });

  test('a heading folder without text takes a place when it holds chapters', () => {
    const structure = [
      { id: 'o1', title: 'Osa 1', type: 'folder', content: '', children: [chapter('a', 'A', 'a'), chapter('b', 'B', 'b')] },
      chapter('c', 'C', 'c')
    ];
    expect(chapterNumbers(structure).map(row => [row.id, row.number])).toEqual([['a', '1.1'], ['b', '1.2'], ['c', 2]]);
  });

  test('numbers are read, compared and ordered as numbers of chapters', () => {
    expect(isChapterNumber(2)).toBe(true);
    expect(isChapterNumber('2.1')).toBe(true);
    expect(isChapterNumber(0)).toBe(false);
    expect(isChapterNumber('luku')).toBe(false);
    expect(readChapterNumber('Luku 2.1: Kohtaus')).toBe('2.1');
    expect(readChapterNumber('luku 2')).toBe(2);
    expect(readChapterNumber('Luvussa 2.')).toBe(2);
    expect(readChapterNumber('2.1.')).toBe('2.1');
    expect(readChapterNumber(3)).toBe(3);
    expect(readChapterNumber('ei numeroa')).toBeNull();
    expect(sameChapterNumber(2, '2')).toBe(true);
    expect(sameChapterNumber(2, '2.1')).toBe(false);
    expect([3, '2.10', 2, '2.9', '2.1'].sort(compareChapterNumbers)).toEqual([2, '2.1', '2.9', '2.10', 3]);
  });
});

describe('the author reads the same numbers: the split view and the card view (fix round 1, review C-07)', () => {
  test('every item is listed; a chapter takes its number of chapterNumbers, a folder that is no chapter none', () => {
    const book = {
      structure: [
        chapter('c1', 'Avain', 'Teksti.'),
        { id: 'f0', type: 'folder', title: 'Tyhjä kansio', content: '' },
        chapter('c2', 'Kirjasto', 'Teksti.', { children: [chapter('c21', 'Kellari', 'Teksti.')] }),
        { id: 'f1', type: 'folder', title: 'Osa', content: '', children: [chapter('c31', 'Laituri', 'Teksti.')] }
      ]
    };
    const rows = itemNumbers(book.structure);
    expect(rows.map(row => [row.chapter.id, row.number, row.depth])).toEqual([
      ['c1', 1, 0], ['f0', null, 0], ['c2', 2, 0], ['c21', '2.1', 1], ['f1', 3, 0], ['c31', '3.1', 1]
    ]);
    // The same numbers as Jatkuvuuskirja and the model read
    const read = new Map(chapterNumbers(book.structure).map(row => [row.id, row.number]));
    for (const row of rows.filter(item => item.number !== null && item.chapter.type !== 'folder')) expect(row.number).toBe(read.get(row.chapter.id));
    // The lead's close (the verifier's N-2): a heading folder shows the place its chapters' numbers begin with; the
    // model's numbering is unchanged (chapterNumbers lists chapters only, with no heading field)
    expect(chapterNumbers(book.structure).map(row => row.id)).toEqual(['c1', 'c2', 'c21', 'c31']);
    expect(Object.keys(chapterNumbers(book.structure)[0]).sort()).toEqual(['chapter', 'depth', 'id', 'number']);
    // Before: the empty folder took number 2, so Kirjasto read 3 in the split view
    expect(outlineNumbers(book.structure)[2].number).toBe('3');
    expect(rows.map(row => itemLabel(row, row.chapter.title))).toEqual([
      '1. Avain', 'Tyhjä kansio', '2. Kirjasto', '2.1 Kellari', '3. Osa', '3.1 Laituri'
    ]);
    expect(itemLabel({ number: 4, depth: 0 }, '  ')).toBe('4. Nimetön luku');
    expect(itemLabel(null, 'Avain')).toBe('Avain');
  });

  test('a flat book is numbered 1, 2, 3 in the split view as before', () => {
    const flat = [chapter('c1', 'Avain', 'A.'), chapter('c2', 'Kirjasto', 'B.'), chapter('c3', 'Varissaari', 'C.')];
    expect(itemNumbers(flat).map(row => itemLabel(row, row.chapter.title))).toEqual(['1. Avain', '2. Kirjasto', '3. Varissaari']);
  });
});

describe('the author reads the same numbers: Jatkuvuuskirja labels', () => {
  test('Koko kirja, Avoimet lupaukset and the chapter choices name a nested chapter Luku 2.1', () => {
    const project = nested();
    expect(ledger.bookLedger(project).map(row => row.label)).toEqual(['Luku 1: Avain', 'Luku 2.1: Kohtaus']);
    expect(ledger.numberedChapters(project).map(row => ledger.chapterLabel(row)))
      .toEqual(['Luku 1: Avain', 'Luku 2: Kirjasto', 'Luku 2.1: Kohtaus', 'Luku 2.2: Laituri', 'Luku 3: Varissaari']);
    const promise = nested();
    promise.structure[1].children[0].ledger = [entry('p1', { kind: 'promise', text: 'Pekka lupaa palata.' })];
    expect(ledger.openPromises(promise).map(row => row.label)).toEqual(['Luku 2.1: Kohtaus']);
    expect(ledger.resolveChoices(promise, 'c21', 'c3').options.map(option => option.label)).toEqual(['Luku 2.1: Kohtaus', 'Luku 2.2: Laituri', 'Luku 3: Varissaari']);
  });

  test('an entry line and an entry name carry the nested number; a flat book reads Luku 2 as before', () => {
    expect(ledger.formatEntryLine({ key: 'K1', number: '2.1', entry: entry('x') })).toBe('K1 | Luku 2.1 | Fakta | Anna Virta | Annan silmät ovat vihreät. | ”vihreät silmät”');
    expect(ledger.entryName({ number: '2.1', entry: entry('x') })).toBe('Luku 2.1 · Fakta · Anna Virta');
    expect(ledger.formatEntryLine({ number: 2, entry: entry('x') })).toBe('Luku 2 | Fakta | Anna Virta | Annan silmät ovat vihreät. | ”vihreät silmät”');
  });
});

describe('the model reads the same numbers', () => {
  const summaries = (built) => (built.parts.find(part => part.id === 'summaries') || { items: [] }).items.map(item => item.text);

  test('the summaries part: a nested chapter is Luku 2.1, the row names it as such', () => {
    const built = buildContext({ task: 'write', project: nested(), chapterId: 'c3' });
    expect(summaries(built)).toEqual([
      'Luku 1: Avain – Avain: mitä tapahtuu.',
      'Luku 2: Kirjasto – Kirjasto: mitä tapahtuu.',
      'Luku 2.1: Kohtaus – Kohtaus: mitä tapahtuu.',
      'Luku 2.2: Laituri – Laituri: mitä tapahtuu.'
    ]);
    expect(built.parts.find(part => part.id === 'summaries').label).toBe('tiivistelmät (luvut 1–2, 2.1, 2.2)');
  });

  test('a flat book: the summaries are Luku 1 and Luku 2, the empty folder takes no number (as before)', () => {
    const built = buildContext({ task: 'write', project: flat(), chapterId: 'c3' });
    expect(summaries(built)).toEqual(['Luku 1: Avain – Avain: mitä tapahtuu.', 'Luku 2: Kirjasto – Kirjasto: mitä tapahtuu.']);
    expect(built.parts.find(part => part.id === 'summaries').label).toBe('tiivistelmät (luvut 1–2)');
  });

  test('the ledger lines of a continuity check carry Luku 2.1, and the card label built from them reads it', () => {
    const built = buildContext({ task: { id: 'review', parts: ['ledger', 'summaries'], limits: { ledger: 16000 } }, project: nested(), chapterId: 'c3', text: 'Anna nousi saareen. Hänen silmänsä olivat ruskeat.' });
    const lines = built.parts.find(part => part.id === 'ledger').items.map(item => item.text);
    expect(lines).toEqual([
      'K1 | Luku 1 | Fakta | Anna Virta | Annan silmät ovat vihreät. | ”vihreät silmät”',
      'K2 | Luku 2.1 | Tila | Pekka | Pekka on kirjastossa. | ”Pekka tuli sisään”'
    ]);
    const sources = ledgerSources(built);
    expect(sources.map(source => source.label)).toEqual(['Luku 1: Avain', 'Luku 2.1: Kohtaus']);
    expect(sources[1].name).toBe('Luku 2.1 · Tila · Pekka');
  });

  test('resolveSource: Luku 2.1 is chapter 2.1, and Luku 2 never is', () => {
    const built = buildContext({ task: { id: 'review', parts: ['summaries'] }, project: nested(), chapterId: 'c3', text: 'Anna nousi saareen.' });
    const sources = contextSources(built);
    expect(resolveSource('Luku 2.1', sources).label).toBe('Luku 2.1: Kohtaus');
    expect(resolveSource('luku 2.1: Kohtaus', sources).label).toBe('Luku 2.1: Kohtaus');
    expect(resolveSource('Luku 2', sources).label).toBe('Luku 2: Kirjasto');
    expect(resolveSource('Luku 2.', sources).label).toBe('Luku 2: Kirjasto');
    expect(resolveSource('Luku 2.2', sources).label).toBe('Luku 2.2: Laituri');
    expect(resolveSource('Luku 2.3', sources)).toBeNull();
    // Without the chapter 2 summary, Luku 2 does not fall to 2.1
    const without = sources.filter(source => source.label !== 'Luku 2: Kirjasto');
    expect(resolveSource('Luku 2', without)).toBeNull();
  });

  test('the assistant names the open chapter luku 2.1; a flat book luku 2 as before', () => {
    expect(openChapterLabel(chapterNumbers(nested().structure), 'c21')).toBe('luku 2.1: ”Kohtaus”');
    expect(openChapterLabel(chapterNumbers(flat().structure), 'c2')).toBe('luku 2: ”Kirjasto”');
    // The old call with chapters in reading order still reads them by place
    expect(openChapterLabel([{ id: 'a', title: 'A' }, { id: 'b', title: '' }], 'b')).toBe('luku 2');
  });

  test('the tools: rows, the chapter list and lue_luku read 2.1; 2 never finds 2.1', async () => {
    const project = nested();
    const rows = tools.chapterRows(project);
    expect(rows.map(row => row.number)).toEqual([1, 2, '2.1', '2.2', 3]);
    expect(tools.chapterListLine(rows)).toContain('2.1 ”Kohtaus”');
    const read = (luku) => tools.runTool('lue_luku', { luku }, { project });
    expect((await read('2.1')).content).toMatch(/^Luku 2\.1 ”Kohtaus”/);
    expect((await read(2.1)).content).toMatch(/^Luku 2\.1 ”Kohtaus”/);
    expect((await read('luku 2.2')).content).toMatch(/^Luku 2\.2 ”Laituri”/);
    expect((await read(2)).content).toMatch(/^Luku 2 ”Kirjasto”/);
    expect((await read('3')).content).toMatch(/^Luku 3 ”Varissaari”/);
  });

  test('tool definitions: a nested book takes the number as text; a flat book sends the same frozen definitions as before', () => {
    expect(tools.toolDefinitions({ write: true })).toBe(tools.TOOL_DEFINITIONS);
    expect(tools.toolDefinitions({ write: true, nested: false })).toBe(tools.TOOL_DEFINITIONS);
    expect(tools.toolDefinitions({})).toBe(tools.toolDefinitions({ nested: false }));
    const nestedDefs = tools.toolDefinitions({ write: true, nested: true });
    expect(nestedDefs.map(tool => tool.name)).toEqual(tools.TOOL_NAMES);
    const luku = nestedDefs.filter(tool => tool.input_schema.properties.luku).map(tool => tool.input_schema.properties.luku.type);
    expect(luku).toEqual(['string', 'string', 'string', 'string']);
    expect(JSON.stringify(tools.TOOL_DEFINITIONS)).not.toContain('2.1');
    expect(Object.isFrozen(nestedDefs[1].input_schema.properties.luku)).toBe(true);
  });

  test('the thread pass: the request names Luku 2.1, and the answer\'s LUVUT and resolved chapter read 2.1', () => {
    const project = nested();
    const material = threads.threadMaterial(project);
    expect(material.chapters.map(item => item.number)).toEqual([1, 2, '2.1', '2.2', 3]);
    expect(threads.chapterBlock(material.chapters[2])).toMatch(/^Luku 2\.1: Kohtaus\n/);
    const parsed = threads.parseThreads('LANKA: Avain\nLAJI: mysteeri\nLUVUT: 1, 2.1, 3\nTILA: ratkaistu luvussa 2.2\nKUVAUS: Avaimen arvoitus.');
    expect(parsed.threads[0].chapters).toEqual([1, '2.1', 3]);
    expect(parsed.threads[0].resolvedIn).toBe('2.2');
    const stored = threads.threadFromProposal(parsed.threads[0], project, { now: at, makeId: () => 't1' });
    expect(stored.introduced.chapterId).toBe('c1');
    expect(stored.developments.map(place => place.chapterId)).toEqual(['c21', 'c3']);
    expect(stored.resolved.chapterId).toBe('c22');
    expect(threads.threadChapters(stored, project)).toEqual([1, '2.1', '2.2', 3]);
    expect(threads.chapterWords(threads.threadChapters(stored, project))).toBe('luvut 1, 2.1, 2.2, 3');
    expect(threads.chapterWords([1, 2, '2.1', 3, 4])).toBe('luvut 1–2, 2.1, 3–4');
  });

  test('the thread pass of a flat book reads LUVUT as before', () => {
    const parsed = threads.parseThreads('LANKA: Avain\nLUVUT: 1–3, 5\nTILA: ratkaistu (4)\nKUVAUS: x');
    expect(parsed.threads[0].chapters).toEqual([1, 2, 3, 5]);
    expect(parsed.threads[0].resolvedIn).toBe(4);
    expect(threads.chapterWords([1, 2, 3, 5])).toBe('luvut 1–3, 5');
  });

  test('a stored label of an old finding is read as stored (nothing is renumbered)', () => {
    const { normalizeFindings } = require('../../src/services/review/findings');
    // A file from before the ruling numbered chapter 2.1 as Luku 3 (flat): its finding keeps those words
    const [old] = normalizeFindings([{
      id: 'f1', checkId: 'continuity', kind: 'model', quote: 'ruskeat', from: 10, to: 17, located: true, status: 'open',
      ref: { kind: 'summary', id: 'c21', label: 'Luku 3: Kohtaus', quote: 'Pekka tuli sisään', located: true }
    }]);
    expect(old.ref.label).toBe('Luku 3: Kohtaus');
  });
});
