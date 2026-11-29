/** @jest-environment node */
// Etsi ▸ Kaikki taivutusmuodot (long-manuscript stage P7): every form of a word in every chapter, the hits by
// chapter, and the run that analyses the chapters first. The lemma table is what the build machine's
// voikkospell answered (test/fixtures/voikko-baseforms.json).

const {
  LEMMA_SEARCH, LEMMA_SEARCH_TEXT, searchWord, searchAllForms, searchParts, searchNear, groupByChapter, formsFound, runFormSearch, createFormSearch
} = require('../../src/services/language/lemmaSearch');
const { buildLemmaTable } = require('../../src/services/language/lemmas');
const { createLemmaCache } = require('../../src/services/language/lemmaCache');
const { flatChapters } = require('../../src/services/project/chapterTimes');
const { findMatches } = require('../../src/editor/textTools');
const ANALYSIS = require('../fixtures/voikko-baseforms.json');

const TABLE = buildLemmaTable(ANALYSIS);
const KNOWN = new Map(ANALYSIS.map(row => [row.word, row]));

// A book with a chapter stored under another chapter and a chapter marked Ei tekoälylle
const BOOK = {
  structure: [
    { id: 'c1', title: 'Avain', content: 'Talossa oli hiljaista. Pekka katsoi talon ikkunoita.', children: [
      { id: 'c1a', title: 'Kellari', content: 'Hän meni taloon ja haki avaimen. Talouden kirjat olivat pöydällä.' }
    ] },
    { id: 'c2', title: '', content: 'Äidin ääni kuului yöllä.\n\nPekan vene oli laiturissa, mutta taloja ei näkynyt.', noAI: true },
    { id: 'c3', title: 'Saari', content: 'Zorblaxin laiva nousi. Talonmies vei avaimen Pekalle.' },
    { id: 'c4', title: 'Tyhjä', content: '' }
  ]
};
const chapters = () => flatChapters(BOOK.structure).map(chapter => ({ id: chapter.id, title: chapter.title, content: chapter.content }));
const found = (term, table = TABLE) => searchAllForms(chapters(), term, table).map(hit => [hit.chapterId, hit.text]);

describe('searchAllForms: every form of the word in every chapter', () => {
  test('talo finds talossa, talon, taloon and taloja across the chapters, the chapter under a chapter too', () => {
    expect(found('talo')).toEqual([
      ['c1', 'Talossa'], ['c1', 'talon'], ['c1a', 'taloon'], ['c2', 'taloja']
    ]);
    // Talouden and Talonmies begin like the word and are other words
    expect(found('talo').some(([, text]) => /talouden|talonmies/i.test(text))).toBe(false);
    // The plain search for the same letters finds every word that holds them, and none of the forms whose stem changes
    const plain = chapters().flatMap(chapter => findMatches(chapter.content, 'talo', {}).map(match => match.text));
    expect(plain).toEqual(['Talo', 'talo', 'talo', 'Talo', 'talo', 'Talo']);
  });

  test('a name is found in the forms whose stem changes, in a chapter marked Ei tekoälylle as in any other', () => {
    expect(found('Pekka')).toEqual([['c1', 'Pekka'], ['c2', 'Pekan'], ['c3', 'Pekalle']]);
    // The search knows no case: pekka is the same search
    expect(found('pekka')).toEqual(found('Pekka'));
    expect(found('  PEKKA ')).toEqual(found('Pekka'));
    expect(found('äiti')).toEqual([['c2', 'Äidin']]);
    expect(found('yö')).toEqual([['c2', 'yöllä']]);
    expect(found('avain')).toEqual([['c1a', 'avaimen'], ['c3', 'avaimen']]);
  });

  test('a word searched in an inflected form finds the other forms of its base form', () => {
    expect(found('talossa')).toEqual(found('talo'));
    expect(found('Pekan')).toEqual(found('Pekka'));
  });

  test('a word Voikko does not know is found by its beginning', () => {
    expect(found('Zorblax')).toEqual([['c3', 'Zorblaxin']]);
    expect(found('zorb')).toEqual([['c3', 'Zorblaxin']]);
    expect(found('kissa')).toEqual([]);
  });

  test('a hit carries its place, its chapter and the words around it, in the shape of the plain search\'s hits', () => {
    const hits = searchAllForms(chapters(), 'talo', TABLE);
    const second = hits[1];
    expect(second).toEqual({
      start: BOOK.structure[0].content.indexOf('talon'),
      end: BOOK.structure[0].content.indexOf('talon') + 5,
      text: 'talon',
      // The space on each side of the hit stays with its neighbour: the row joins the three as they are
      context: { before: 'Talossa oli hiljaista. Pekka katsoi ', hit: 'talon', after: ' ikkunoita.' },
      chapterId: 'c1',
      chapterTitle: 'Avain'
    });
    for (const hit of hits) {
      const chapter = flatChapters(BOOK.structure).find(item => item.id === hit.chapterId);
      expect(chapter.content.slice(hit.start, hit.end)).toBe(hit.text);
    }
    // A chapter without a title is named as the app names it; the app's own excerpt function is used when given
    expect(hits[3].chapterTitle).toBe('Nimetön luku');
    const own = searchAllForms(chapters(), 'talo', TABLE, { snippet: (text, start, end, radius) => ({ before: `<${radius}`, hit: text.slice(start, end), after: '>' }) });
    expect(own[0].context).toEqual({ before: `<${LEMMA_SEARCH.SNIPPET_RADIUS}`, hit: 'Talossa', after: '>' });
  });

  test('several words are matched word by word; a line break parts them', () => {
    const book = [{ id: 'x', title: 'Luku', content: 'Anna Virran talo oli Pekka Aaltosen talon vieressä.\nAnna\nVirran talo.' }];
    expect(searchAllForms(book, 'anna virta', TABLE).map(hit => hit.text)).toEqual(['Anna Virran']);
    expect(searchAllForms(book, 'Pekka  Aaltonen', TABLE).map(hit => hit.text)).toEqual(['Pekka Aaltosen']);
  });

  // Review of the stage, A-07: "antaa" listed the character Anna 32 times of 42 hits
  test('a capital in the middle of a sentence is a name, and a word in lower case is not one', () => {
    const book = [{ id: 'x', title: 'Luku', content: 'Pekka ja Anna tulivat. Minä annoin kirjan Annalle, ja Annan piti antaa se takaisin.\n– Anna se tänne! Hän antoi sen.' }];
    const texts = (term) => searchAllForms(book, term, TABLE).map(hit => hit.text);
    // The verb: not the Anna, Annalle and Annan of the middle of a sentence; the Anna that opens a line of
    // dialogue can be the verb's imperative and is listed
    expect(texts('antaa')).toEqual(['annoin', 'antaa', 'Anna', 'antoi']);
    // The name: not the verb form annoin written small; the word itself in either case
    expect(texts('Anna')).toEqual(['Anna', 'Annalle', 'Annan', 'Anna']);
    expect(texts('anna')).toEqual(texts('Anna'));
    // A name that is also a common word: onni finds both, in every form
    const luck = [{ id: 'y', title: 'Luku', content: 'Onnen hetki. Sitten Onnin takki ja onnea.' }];
    expect(searchAllForms(luck, 'onni', TABLE).map(hit => hit.text)).toEqual(['Onnen', 'Onnin', 'onnea']);
  });

  test('without a table the prefix rule alone decides, and nothing to search for gives nothing', () => {
    expect(found('talo', null)).toEqual([
      ['c1', 'Talossa'], ['c1', 'talon'], ['c1a', 'taloon'], ['c1a', 'Talouden'], ['c2', 'taloja'], ['c3', 'Talonmies']
    ]);
    expect(found('Pekka', null)).toEqual([['c1', 'Pekka']]);
    expect(searchAllForms(chapters(), '', TABLE)).toEqual([]);
    expect(searchAllForms(chapters(), '   ', TABLE)).toEqual([]);
    expect(searchAllForms(chapters(), '...', TABLE)).toEqual([]);
    expect(searchAllForms(null, 'talo', TABLE)).toEqual([]);
    expect(searchAllForms([null, { id: 'a' }, { id: 'b', content: 5 }], 'talo', TABLE)).toEqual([]);
    expect(searchWord(' Talo\n ja  Vene ')).toBe('talo ja vene');
    expect(searchWord(undefined)).toBe('');
  });
});

// The P10 follow-up: Liminal Engine's search with several words (`keittiön pöydällä` found nothing as one phrase)
describe('searchNear: several words near each other, each in any of its forms', () => {
  const passages = (term, table = TABLE, options) => searchNear(chapters(), term, table, options).passages
    .map(passage => [passage.chapterId, passage.words, chapters().find(chapter => chapter.id === passage.chapterId).content.slice(passage.start, passage.end)]);

  test('searchParts: the words between spaces without their marks, each once; a hyphened word is one; a quoted search is the phrase', () => {
    expect(searchParts('keittiön pöydällä')).toEqual(['keittiön', 'pöydällä']);
    expect(searchParts('  Keittiön,  ”pöydällä”  ')).toEqual(['keittiön', 'pöydällä']);
    expect(searchParts('Torstai-iltana kello')).toEqual(['torstai-iltana', 'kello']);
    expect(searchParts('Pekka pekka')).toEqual(['pekka']);
    expect(searchParts('”keittiön pöydällä”')).toEqual(['”keittiön pöydällä”']);
    expect(searchParts('"Pekan vene"')).toEqual(['"pekan vene"']);
    expect(searchParts(' – , ')).toEqual([]);
    expect(searchParts('')).toEqual([]);
  });

  test('both words in their own forms (Pekan, veneessä → Pekan vene), in any order; the passage is from the first to the last', () => {
    expect(passages('Pekan veneessä')).toEqual([['c2', 2, 'Pekan vene']]);
    expect(passages('veneessä Pekka')).toEqual([['c2', 2, 'Pekan vene']]);
    // Three words: avain stands twice, Pekka (Pekalle) once
    expect(passages('avaimen talonmies Pekka')).toEqual([['c3', 4, 'Talonmies vei avaimen Pekalle']]);
  });

  test('with base forms a word that only begins like another is no hit; without them the beginning decides', () => {
    // talo is not Talonmies with Voikko's base forms: only Kellari's passage holds talo and avain
    expect(passages('talo avain')).toEqual([['c1a', 4, 'taloon ja haki avaimen']]);
    // Talouden is talous with them: the passage runs from taloon; by the beginning of the word it is a talo, closer
    expect(passages('talo kirjat')).toEqual([['c1a', 6, 'taloon ja haki avaimen. Talouden kirjat']]);
    expect(passages('talo kirjat', null)).toEqual([['c1a', 2, 'Talouden kirjat']]);
    // Without base forms avaimen is no avain (its stem changes): no passage
    expect(passages('talo avain', null)).toEqual([]);
  });

  test('the closest first, then reading order; of overlapping passages the shortest is kept', () => {
    const book = [
      { id: 'a', title: 'Yksi', content: 'Keittiössä oli hiljaista, ja kaukana ikkunan takana näkyi pöytä. Pöydällä keittiössä oli kuppi.' },
      { id: 'b', title: 'Kaksi', content: 'Pöytä keittiössä.' }
    ];
    const table = buildLemmaTable([
      { word: 'Keittiössä', baseForms: ['keittiö'] }, { word: 'keittiössä', baseForms: ['keittiö'] }, { word: 'keittiön', baseForms: ['keittiö'] },
      { word: 'pöytä', baseForms: ['pöytä'] }, { word: 'Pöytä', baseForms: ['pöytä'] }, { word: 'Pöydällä', baseForms: ['pöytä'] }, { word: 'pöydällä', baseForms: ['pöytä'] }
    ]);
    const result = searchNear(book, 'keittiön pöydällä', table);
    expect(result.passages.map(passage => [passage.chapterId, passage.words, book.find(c => c.id === passage.chapterId).content.slice(passage.start, passage.end)])).toEqual([
      ['a', 2, 'Pöydällä keittiössä'],
      ['b', 2, 'Pöytä keittiössä'],
      ['a', 9, 'Keittiössä oli hiljaista, ja kaukana ikkunan takana näkyi pöytä']
    ]);
    // "pöytä. Pöydällä keittiössä" overlaps the 2-word passage and is not listed again
    expect(result.passages).toHaveLength(3);
    expect(result.counts).toEqual([
      { part: 'keittiön', total: 3, chapterIds: ['a', 'b'] },
      { part: 'pöydällä', total: 3, chapterIds: ['a', 'b'] }
    ]);
  });

  test(`at most ${LEMMA_SEARCH.NEAR_WORDS} words from the first word to the last; the limit can be given`, () => {
    expect(LEMMA_SEARCH.NEAR_WORDS).toBe(20);
    const gap = (n) => [{ id: 'g', title: 'Väli', content: `Pekka ${Array.from({ length: n }, (_, i) => `sana${i}`).join(' ')} vene.` }];
    expect(searchNear(gap(18), 'Pekka vene', TABLE).passages).toHaveLength(1);
    expect(searchNear(gap(18), 'Pekka vene', TABLE).passages[0].words).toBe(20);
    expect(searchNear(gap(19), 'Pekka vene', TABLE).passages).toHaveLength(0);
    expect(searchNear(gap(19), 'Pekka vene', TABLE).counts.map(item => item.total)).toEqual([1, 1]);
    expect(searchNear(gap(3), 'Pekka vene', TABLE, { near: 4 }).passages).toHaveLength(0);
    expect(searchNear(gap(2), 'Pekka vene', TABLE, { near: 4 }).passages).toHaveLength(1);
  });

  test('keep leaves a word\'s hit out (the author\'s own note); a word not in the book gives no passage and a count of 0', () => {
    const book = [{ id: 'n', title: 'Muistiinpano', content: 'Pekka katsoi. [TODO: vene puuttuu]' }];
    const notes = (chapterId, start) => !(start >= book[0].content.indexOf('[TODO') && start < book[0].content.length);
    expect(searchNear(book, 'Pekka vene', TABLE).passages).toHaveLength(1);
    expect(searchNear(book, 'Pekka vene', TABLE, { keep: notes }).passages).toHaveLength(0);
    expect(searchNear(chapters(), 'Pekka kärpässieni', TABLE).counts).toEqual([
      { part: 'pekka', total: 3, chapterIds: ['c1', 'c2', 'c3'] },
      { part: 'kärpässieni', total: 0, chapterIds: [] }
    ]);
    expect(searchNear(chapters(), '', TABLE)).toEqual({ parts: [], passages: [], counts: [] });
    expect(searchNear(null, 'Pekka vene', TABLE).passages).toEqual([]);
  });

  test('ä and ö in the words and their forms: Äidin ääni, yöllä', () => {
    expect(passages('äiti yö')).toEqual([['c2', 4, 'Äidin ääni kuului yöllä']]);
  });
});

describe('the list: hits by chapter', () => {
  test('one group per chapter in reading order, each hit with its place in the whole list', () => {
    const hits = searchAllForms(chapters(), 'talo', TABLE);
    const { groups, listed, total } = groupByChapter(hits);
    expect(groups.map(group => [group.chapterId, group.chapterTitle, group.count, group.hits.map(hit => hit.index)])).toEqual([
      ['c1', 'Avain', 2, [0, 1]], ['c1a', 'Kellari', 1, [2]], ['c2', 'Nimetön luku', 1, [3]]
    ]);
    expect(groups[0].hits[1].result).toBe(hits[1]);
    expect([listed, total]).toEqual([4, 4]);
    // Where each chapter's hits begin in the whole list: what a press on the chapter's name opens
    expect(groups.map(group => group.first)).toEqual([0, 2, 3]);
  });

  test('a long list is cut, and a chapter whose hits were cut is still named with its count', () => {
    const hits = searchAllForms(chapters(), 'talo', TABLE);
    const cut = groupByChapter(hits, { max: 3 });
    expect(cut.groups.map(group => [group.chapterId, group.count, group.hits.length])).toEqual([['c1', 2, 2], ['c1a', 1, 1], ['c2', 1, 0]]);
    expect([cut.listed, cut.total]).toEqual([3, 4]);
    // The chapter past the limit has no row, and still its first hit's place (review of the stage, A-06)
    expect(cut.groups[2].first).toBe(3);
    expect(hits[cut.groups[2].first].chapterId).toBe('c2');
    expect(LEMMA_SEARCH.MAX_LISTED).toBe(300);
    // A hit outside the chapters (the plain search's characters and places) is not a row of this list
    expect(groupByChapter([{ chapterId: null, type: 'character' }, null, 'x']).groups).toEqual([]);
    expect(groupByChapter(undefined)).toEqual({ groups: [], listed: 0, total: 0 });
  });

  test('formsFound: the forms a search found, the most frequent first, a capital not making another form', () => {
    const book = [{ id: 'x', content: 'Talossa ja talossa, talon ja taloon. Talon ovi, talossa.' }];
    expect(formsFound(searchAllForms(book, 'talo', TABLE))).toEqual([
      { form: 'talossa', count: 3 }, { form: 'talon', count: 2 }, { form: 'taloon', count: 1 }
    ]);
    expect(formsFound([])).toEqual([]);
    expect(formsFound(null)).toEqual([]);
  });
});

describe('runFormSearch: the chapters are analysed first, then searched', () => {
  const answerFor = (words) => words.map(word => KNOWN.get(word) || { word, known: false, baseForms: [] });
  const makeCache = (options = {}) => {
    const calls = [];
    const cache = createLemmaCache({
      analyze: async ({ words }) => {
        calls.push(words.slice());
        if (options.fail) return { success: false, error: 'Voikko-ohjelma päättyi virheeseen' };
        return { success: true, results: answerFor(words) };
      },
      status: async () => ({ available: options.available !== false, reason: null }),
      enabled: options.enabled
    });
    return { cache, calls };
  };

  test('a book that was never analysed: one batch per chapter with the progress told, then the hits', async () => {
    const { cache, calls } = makeCache();
    const progress = [];
    const outcome = await runFormSearch({ cache, term: 'Talo', getChapters: chapters, onProgress: (state) => progress.push(state ? `${state.done}/${state.total}` : null) });
    expect(outcome.analysed).toBe(true);
    expect(outcome.results.map(hit => [hit.chapterId, hit.text])).toEqual(found('talo'));
    // The search word first, then the chapters in reading order: the nested one too, and the one marked Ei tekoälylle
    expect(calls[0]).toEqual(['talo', 'Talo']);
    expect(calls).toHaveLength(1 + 4);
    expect(calls[2]).toContain('taloon');
    expect(progress).toEqual(['1/5', '2/5', '3/5', '4/5', '5/5', null]);
    // A second search asks Voikko nothing but the new word
    const again = await runFormSearch({ cache, term: 'pekka', getChapters: chapters });
    expect(again.results.map(hit => hit.text)).toEqual(['Pekka', 'Pekan', 'Pekalle']);
    expect(calls).toHaveLength(6);
    // "Pekka" stands in the first chapter and was asked with it: only the form in lower case is new
    expect(calls[5]).toEqual(['pekka']);
  });

  test('the Tarinakansio setting does not switch the search off: it has its own switch', async () => {
    const { cache } = makeCache({ enabled: false });
    const outcome = await runFormSearch({ cache, term: 'talo', getChapters: chapters });
    expect(cache.table()).toBeNull();
    expect(outcome.results.map(hit => hit.text)).toEqual(['Talossa', 'talon', 'taloon', 'taloja']);
  });

  test('the text is read again after the analysis: what the author typed meanwhile is searched', async () => {
    const { cache } = makeCache();
    let reads = 0;
    const getChapters = () => {
      reads += 1;
      return reads === 1 ? [{ id: 'x', title: 'Luku', content: 'Talossa oli hiljaista.' }] : [{ id: 'x', title: 'Luku', content: 'Hän meni taloon. Talossa oli hiljaista.' }];
    };
    const outcome = await runFormSearch({ cache, term: 'talo', getChapters });
    // "taloon" was typed during the analysis: Voikko was not asked about it, and the prefix rule finds it
    expect(outcome.results.map(hit => hit.text)).toEqual(['taloon', 'Talossa']);
    expect(reads).toBe(2);
  });

  test('a newer search ends the older one without a result', async () => {
    const { cache } = makeCache();
    let latest = 1;
    const first = runFormSearch({ cache, term: 'talo', getChapters: chapters, isCurrent: () => latest === 1 });
    latest = 2;
    const second = runFormSearch({ cache, term: 'pekka', getChapters: chapters, isCurrent: () => latest === 2 });
    expect(await first).toBeNull();
    expect((await second).results.map(hit => hit.text)).toEqual(['Pekka', 'Pekan', 'Pekalle']);
  });

  test('Voikko fails or is not there: the hits are those of the prefix rule, and the result says so', async () => {
    const broken = makeCache({ fail: true });
    const outcome = await runFormSearch({ cache: broken.cache, term: 'talo', getChapters: chapters });
    expect(outcome.analysed).toBe(false);
    expect(outcome.results.map(hit => hit.text)).toEqual(['Talossa', 'talon', 'taloon', 'Talouden', 'taloja', 'Talonmies']);
    const none = makeCache({ available: false });
    const without = await runFormSearch({ cache: none.cache, term: 'Pekka', getChapters: chapters });
    expect(without).toEqual({ results: [expect.objectContaining({ text: 'Pekka', chapterId: 'c1' })], analysed: false });
    // No cache
    expect(await runFormSearch({ term: 'talo', getChapters: chapters })).toEqual({ results: [], analysed: false });
  });

  // Review of the stage, A-04: three spaces gave "Voikko ei vastannut" though Voikko was never asked
  test('nothing to search for is no failure, and asks Voikko nothing', async () => {
    const { cache, calls } = makeCache();
    for (const term of ['', '   ', '\n', undefined]) {
      expect(await runFormSearch({ cache, term, getChapters: chapters })).toEqual({ results: [], analysed: true });
    }
    expect(calls).toEqual([]);
  });
});

// Review of the stage, C-06 and C-03: the run as the Etsi popover drives it
describe('createFormSearch: one search at a time, with a progress line when it takes a while', () => {
  const answerFor = (words) => words.map(word => KNOWN.get(word) || { word, known: false, baseForms: [] });
  // Every promise that can run has run (the timers of the search are the test's own, fired by hand)
  const settle = () => new Promise(resolve => setImmediate(resolve));

  // A cache whose Voikko answers when the test lets it, and timers the test fires by hand
  function setup(options = {}) {
    const waiting = [];
    const calls = [];
    const cache = createLemmaCache({
      analyze: ({ words }) => {
        calls.push(words.slice());
        const answer = () => (options.fail ? { success: false, error: 'Voikko-ohjelma päättyi virheeseen' } : { success: true, results: answerFor(words) });
        if (!options.hold) return Promise.resolve(answer());
        return new Promise((resolve) => { waiting.push(() => resolve(answer())); });
      },
      status: async () => ({ available: true, reason: null })
    });
    const timers = new Map();
    let nextTimer = 1;
    const states = [];
    const shown = [];
    const deps = {
      cache,
      getChapters: chapters,
      onResults: (term, results) => shown.push([term, results.map(hit => hit.text)]),
      onState: (state) => states.push(state.busy ? (state.progress ? `${state.progress.done}/${state.progress.total}` : 'busy') : (state.note ? 'note' : 'idle')),
      setTimer: (fn, ms) => { const id = nextTimer++; timers.set(id, { fn, ms }); return id; },
      clearTimer: (id) => { timers.delete(id); }
    };
    const search = createFormSearch(deps);
    const fire = () => { for (const [id, entry] of Array.from(timers)) { timers.delete(id); entry.fn(); } };
    const release = async (n = 1) => { for (let i = 0; i < n; i++) { const go = waiting.shift(); if (go) go(); await settle(); } };
    return { search, deps, cache, calls, timers, states, shown, fire, release, waiting };
  }

  test('a search that is quick shows its hits and never a progress line', async () => {
    const h = setup();
    expect(h.search.start('talo')).toBe(true);
    expect(h.search.state()).toEqual({ busy: true, progress: null, note: null });
    expect(Array.from(h.timers.values()).map(entry => entry.ms)).toEqual([LEMMA_SEARCH.PROGRESS_AFTER_MS]);
    await settle();
    expect(h.shown).toEqual([['talo', ['Talossa', 'talon', 'taloon', 'taloja']]]);
    expect(h.states).toEqual(['busy', 'idle']);
    expect(h.search.state()).toEqual({ busy: false, progress: null, note: null });
    // The timer of the progress line went with the search
    expect(h.timers.size).toBe(0);
    expect(LEMMA_SEARCH.PROGRESS_AFTER_MS).toBe(200);
  });

  test('the progress line shows only after the delay, with the chapters read so far, and follows them from then on', async () => {
    const h = setup({ hold: true });
    h.search.start('talo');
    await settle();
    // The search word, then two chapters: nothing is said yet
    await h.release(3);
    expect(h.states).toEqual(['busy']);
    h.fire();
    expect(h.states).toEqual(['busy', '2/5']);
    await h.release(1);
    expect(h.states).toEqual(['busy', '2/5', '3/5']);
    await h.release(3);
    expect(h.states.slice(-1)).toEqual(['idle']);
    expect(h.shown).toEqual([['talo', ['Talossa', 'talon', 'taloon', 'taloja']]]);
  });

  test('a delay that ends before the first chapter is read says nothing until there is something to say', async () => {
    const h = setup({ hold: true });
    h.search.start('talo');
    await settle();
    h.fire();
    expect(h.states).toEqual(['busy']);
    await h.release(2);
    expect(h.states).toEqual(['busy', '1/5']);
  });

  test('cancel gives a waiting search up: another word, another option or Etsi closed', async () => {
    const h = setup({ hold: true });
    h.search.start('talo');
    await settle();
    await h.release(2);
    h.search.cancel();
    expect(h.search.state()).toEqual({ busy: false, progress: null, note: null });
    expect(h.timers.size).toBe(0);
    // What Voikko answers later is kept by the cache, and nothing is shown
    await h.release(6);
    h.fire();
    expect(h.shown).toEqual([]);
    expect(h.states).toEqual(['busy', 'idle']);
    // Cancelling again, or with nothing running, tells nothing
    h.search.cancel();
    expect(h.states).toEqual(['busy', 'idle']);
  });

  test('a newer search ends the one that waits: only the newer one shows its hits', async () => {
    const h = setup({ hold: true });
    h.search.start('talo');
    await settle();
    await h.release(1);
    h.search.start('pekka');
    await h.release(8);
    expect(h.shown).toEqual([['pekka', ['Pekka', 'Pekan', 'Pekalle']]]);
    expect(h.states).toEqual(['busy', 'idle', 'busy', 'idle']);
  });

  test('the hits are handed to the handler that is there when the search ends, and the chapters are read then (C-03)', async () => {
    const h = setup({ hold: true });
    const early = [];
    h.deps.onResults = (term, results) => early.push(results.length);
    h.search.start('talo');
    await settle();
    await h.release(2);
    // The author opened another chapter and typed while the search waited: the app's handlers are others now
    const late = [];
    h.deps.onResults = (term, results) => late.push(results.map(hit => [hit.chapterId, hit.text]));
    h.deps.getChapters = () => [{ id: 'uusi', title: 'Uusi', content: 'Talossa oli valo.' }];
    await h.release(6);
    expect(early).toEqual([]);
    expect(late).toEqual([[['uusi', 'Talossa']]]);
  });

  test('nothing but spaces starts nothing, asks Voikko nothing, and gives a waiting search up (A-04)', async () => {
    const h = setup({ hold: true });
    expect(h.search.start('   ')).toBe(false);
    expect(h.search.start('')).toBe(false);
    expect(h.search.start(undefined)).toBe(false);
    await settle();
    expect(h.calls).toEqual([]);
    expect(h.states).toEqual([]);
    expect(h.timers.size).toBe(0);
    h.search.start('talo');
    await settle();
    expect(h.search.start('  ')).toBe(false);
    await h.release(8);
    expect(h.shown).toEqual([]);
    expect(h.search.state()).toEqual({ busy: false, progress: null, note: null });
  });

  test('Voikko does not answer: the hits of the prefix rule are shown with the note; the next search starts clean', async () => {
    const h = setup({ fail: true });
    h.search.start('talo');
    await settle();
    expect(h.shown).toEqual([['talo', ['Talossa', 'talon', 'taloon', 'Talouden', 'taloja', 'Talonmies']]]);
    expect(h.search.state()).toEqual({ busy: false, progress: null, note: LEMMA_SEARCH_TEXT.failed });
    expect(h.states).toEqual(['busy', 'note']);
    h.search.cancel();
    expect(h.search.state().note).toBeNull();
  });

  test('a listener that throws, and missing handlers, stop nothing', async () => {
    const { cache } = setup();
    const quiet = createFormSearch({ cache, getChapters: chapters });
    expect(quiet.start('talo')).toBe(true);
    await settle();
    expect(quiet.state().busy).toBe(false);
    const loud = createFormSearch({ cache, getChapters: chapters, onState: () => { throw new Error('rikki'); }, onResults: () => {} });
    expect(() => loud.start('talo')).not.toThrow();
    await settle();
    expect(loud.state().busy).toBe(false);
    expect(createFormSearch().start('talo')).toBe(true);
  });
});

describe('the words of the option', () => {
  test('the option, its reasons and the progress line', () => {
    expect(LEMMA_SEARCH_TEXT.option).toBe('Kaikki taivutusmuodot');
    expect(LEMMA_SEARCH_TEXT.needsVoikko).toBe('Vaatii Voikon.');
    expect(LEMMA_SEARCH_TEXT.noReplace).toBe('Korvaus ei ole käytössä, kun haetaan kaikkia taivutusmuotoja.');
    expect(LEMMA_SEARCH_TEXT.progress(3, 12)).toBe('Tunnistetaan taivutusmuotoja… Luku 3/12');
    expect(LEMMA_SEARCH_TEXT.capped(300)).toBe('Luettelossa on 300 ensimmäistä osumaa. Luvun nimi avaa luvun ensimmäisen osuman, ja Seuraava ja Edellinen käyvät läpi kaikki.');
    expect(LEMMA_SEARCH_TEXT.openChapter).toBe('Näytä luvun ensimmäinen osuma');
    // Two sentences (menu spec B.8): what the option does, and the limit that is left
    expect(LEMMA_SEARCH_TEXT.optionTip).toBe('Etsi sanan kaikki taivutusmuodot kaikista luvuista: talo löytää myös muodot talossa ja taloon. Virkkeen alussa nimi ja samoin kirjoitettu sana eivät erotu toisistaan: Anna voi olla nimi tai sanan antaa muoto.');
    // No emoji, no three full stops, sentence case
    for (const value of Object.values(LEMMA_SEARCH_TEXT)) {
      const text = typeof value === 'function' ? value(2, 5) : value;
      expect(text).not.toMatch(/\.\.\./);
      expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
      expect(text.charAt(0)).toBe(text.charAt(0).toLocaleUpperCase('fi'));
    }
  });
});
