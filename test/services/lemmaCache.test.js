/** @jest-environment node */
// The lemma cache (long-manuscript stage P6): one batch per chapter, keyed by a hash of the text, warmed after a
// pause, awaited with a timeout, and nothing asked when Voikko is not there. The bridge is a fake that answers
// from what the build machine's voikkospell said (test/fixtures/voikko-baseforms.json).

const { createLemmaCache, createSweep, followTable, LEMMA_CACHE } = require('../../src/services/language/lemmaCache');
const { matchLemma, lemmaKey } = require('../../src/services/language/lemmas');
const ANALYSIS = require('../fixtures/voikko-baseforms.json');

const KNOWN = new Map(ANALYSIS.map(row => [row.word, row]));
const answerFor = (words) => words.map(word => KNOWN.get(word) || { word, known: false, baseForms: [] });

// A bridge whose calls are recorded. `hold` keeps the answers back until release() is called.
function bridge(options = {}) {
  const calls = [];
  const waiting = [];
  let found = options.available !== false;
  const state = {
    calls,
    statusCalls: [],
    fail: null,
    set available(value) { found = value; },
    release() { waiting.splice(0).forEach(go => go()); },
    analyze: jest.fn((payload) => {
      calls.push(payload.words.slice());
      const respond = () => (state.fail ? { success: false, error: state.fail } : { success: true, results: answerFor(payload.words) });
      if (!options.hold) return Promise.resolve(respond());
      return new Promise((resolve) => { waiting.push(() => resolve(respond())); });
    }),
    status: jest.fn((asked) => {
      state.statusCalls.push(asked);
      return Promise.resolve(found ? { available: true, reason: null } : { available: false, reason: 'not-found' });
    })
  };
  return state;
}

// Timers the test fires by hand
function timers() {
  const pending = new Map();
  let next = 1;
  return {
    setTimer: (fn, ms) => { const id = next++; pending.set(id, { fn, ms }); return id; },
    clearTimer: (id) => { pending.delete(id); },
    pending,
    fire(ms) {
      for (const [id, entry] of Array.from(pending)) {
        if (ms === undefined || entry.ms === ms) { pending.delete(id); entry.fn(); }
      }
    }
  };
}

const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

function setup(options = {}) {
  const api = bridge(options);
  const clock = timers();
  const cache = createLemmaCache({ analyze: api.analyze, status: api.status, enabled: options.enabled, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  return { api, clock, cache };
}

const CHAPTER = 'Pekan vene oli laiturissa. Anna antoi avaimen Pekalle ja katsoi Pekkaa. Zorblaxin talossa oli hiljaista.';

describe('one batch per chapter, keyed by the text', () => {
  test('a chapter is analysed in one call with its distinct words and the base forms asked for', async () => {
    const { api, cache } = setup();
    expect(cache.table()).toBeNull();
    expect(await cache.warm('c1', CHAPTER)).toBe(true);
    expect(api.status).toHaveBeenCalledTimes(1);
    expect(api.analyze).toHaveBeenCalledTimes(1);
    expect(api.analyze.mock.calls[0][0]).toEqual({
      words: ['Pekan', 'vene', 'oli', 'laiturissa', 'Anna', 'antoi', 'avaimen', 'Pekalle', 'ja', 'katsoi', 'Pekkaa', 'Zorblaxin', 'talossa', 'hiljaista'],
      baseForms: true
    });
    const table = cache.table();
    expect(table).toBeInstanceOf(Map);
    expect(table.get('pekan')).toEqual(['Pekka']);
    expect(table.get('talossa')).toEqual(['talo']);
    // A word Voikko does not know is in the table as one it was asked about
    expect(table.get('zorblaxin')).toEqual([]);
    expect(cache.isCurrent('c1', CHAPTER)).toBe(true);
    expect(cache.isCurrent('c1', `${CHAPTER} `)).toBe(false);
    expect(cache.isCurrent('c2', CHAPTER)).toBe(false);
  });

  test('the same text again asks nothing; an edit sends only the words that are new', async () => {
    const { api, cache } = setup();
    await cache.warm('c1', CHAPTER);
    await cache.warm('c1', CHAPTER);
    await cache.warm('c1', String(CHAPTER));
    expect(api.analyze).toHaveBeenCalledTimes(1);

    const edited = `${CHAPTER} Marketan keppi kolahti.`;
    expect(await cache.warm('c1', edited)).toBe(true);
    expect(api.analyze).toHaveBeenCalledTimes(2);
    expect(api.calls[1]).toEqual(['Marketan', 'keppi', 'kolahti']);
    expect(cache.isCurrent('c1', edited)).toBe(true);
    expect(cache.isCurrent('c1', CHAPTER)).toBe(false);
    // Back to the first text: its words are all known, and nothing is asked
    expect(await cache.warm('c1', CHAPTER)).toBe(true);
    expect(api.analyze).toHaveBeenCalledTimes(2);
    expect(cache.isCurrent('c1', CHAPTER)).toBe(true);
  });

  test('a word is asked once for the whole book: the second chapter sends only what the first did not', async () => {
    const { api, cache } = setup();
    await cache.warm('c1', 'Pekan vene oli laiturissa.');
    await cache.warm('c2', 'Pekan talo oli laiturissa, Annan vene ei.');
    expect(api.calls).toEqual([['Pekan', 'vene', 'oli', 'laiturissa'], ['talo', 'Annan', 'ei']]);
    // Both chapters read the same table
    expect(matchLemma(cache.table(), 'Pekan', 'Pekka')).toBeNull();
    await cache.warmTerms(['Pekka Aaltonen']);
    expect(matchLemma(cache.table(), 'Pekan', 'Pekka')).toBe(true);
  });

  test('the table is replaced, never changed, when answers arrive: a table handed out stays as it was', async () => {
    const { cache } = setup();
    await cache.warm('c1', 'Pekan vene.');
    const first = cache.table();
    await cache.warm('c2', 'Marketan keppi.');
    const second = cache.table();
    expect(second).not.toBe(first);
    expect(first.has('marketan')).toBe(false);
    expect(second.get('marketan')).toEqual(['Marketta']);
    // No new word, no new table
    await cache.warm('c3', 'Pekan keppi.');
    expect(cache.table()).toBe(second);
  });

  test('the batches run one after another, and two warms of one text share one batch', async () => {
    const { api, cache } = setup({ hold: true });
    await cache.detect();
    const a = cache.warm('c1', 'Pekan vene.');
    const again = cache.warm('c1', 'Pekan vene.');
    const b = cache.warm('c2', 'Marketan keppi.');
    expect(again).toBe(a);
    await settle();
    // The second chapter waits for the first
    expect(api.analyze).toHaveBeenCalledTimes(1);
    api.release();
    await settle();
    expect(api.analyze).toHaveBeenCalledTimes(2);
    api.release();
    expect(await Promise.all([a, b])).toEqual([true, true]);
  });

  test('a text that changes while its batch is out: the newer text is the chapter\'s, and the older answer does not mark it done', async () => {
    const { api, cache } = setup({ hold: true });
    await cache.detect();
    const old = cache.warm('c1', 'Pekan vene.');
    const next = cache.warm('c1', 'Pekan vene ja Marketan keppi.');
    await settle();
    api.release();
    await settle();
    expect(await old).toBe(true);
    expect(cache.isCurrent('c1', 'Pekan vene.')).toBe(false);
    expect(cache.isCurrent('c1', 'Pekan vene ja Marketan keppi.')).toBe(false);
    api.release();
    expect(await next).toBe(true);
    expect(cache.isCurrent('c1', 'Pekan vene ja Marketan keppi.')).toBe(true);
  });
});

describe('warmed after a pause: no call for a key press', () => {
  test('every change starts the wait again; one batch is sent when typing stops', async () => {
    const { api, clock, cache } = setup();
    await cache.detect();
    let text = 'Pekan vene';
    for (const key of ' oli laiturissa.') {
      text += key;
      cache.warmLater('c1', text);
    }
    await settle();
    // Sixteen key presses: one timer waiting, nothing sent
    expect(clock.pending.size).toBe(1);
    expect(Array.from(clock.pending.values())[0].ms).toBe(LEMMA_CACHE.WARM_DELAY_MS);
    expect(api.analyze).not.toHaveBeenCalled();
    clock.fire();
    await settle();
    expect(api.analyze).toHaveBeenCalledTimes(1);
    expect(api.calls[0]).toEqual(['Pekan', 'vene', 'oli', 'laiturissa']);
    expect(cache.isCurrent('c1', 'Pekan vene oli laiturissa.')).toBe(true);
  });

  test('a warm that comes first takes the place of the waiting one; each chapter has its own wait', async () => {
    const { api, clock, cache } = setup();
    await cache.detect();
    cache.warmLater('c1', 'Pekan vene.');
    cache.warmLater('c2', 'Marketan keppi.', 50);
    expect(clock.pending.size).toBe(2);
    await cache.warm('c1', 'Pekan vene.');
    expect(clock.pending.size).toBe(1);
    clock.fire(50);
    await settle();
    expect(api.calls).toEqual([['Pekan', 'vene'], ['Marketan', 'keppi']]);
    expect(clock.pending.size).toBe(0);
  });
});

describe('the terms themselves', () => {
  test('each word of a name is asked as written, in lower case and with a capital, once', async () => {
    const { api, cache } = setup();
    expect(await cache.warmTerms(['Pekka Aaltonen', 'avain', 'Peka'])).toBe(true);
    expect(api.calls[0]).toEqual(['Pekka', 'pekka', 'Aaltonen', 'aaltonen', 'avain', 'Avain', 'Peka', 'peka']);
    const table = cache.table();
    // Pekka is a word with its capital only: the row joins the two
    expect(table.get('pekka')).toEqual(['Pekka']);
    // A stem given as an alias is no word: the matcher will read it by the prefix rule
    expect(table.get('peka')).toEqual([]);
    await cache.warmTerms(['Pekka Aaltonen', 'Pekka']);
    expect(api.analyze).toHaveBeenCalledTimes(1);
  });

  test('new terms change the stamp of every chapter; a chapter\'s own batch changes only its own', async () => {
    const { cache } = setup();
    await cache.warm('c1', 'Pekan vene.');
    await cache.warm('c2', 'Marketan keppi.');
    const before = [cache.stamp('c1'), cache.stamp('c2')];
    expect(before[0]).toBe(`${lemmaKey('Pekan vene.')}:1:0:1`);
    await cache.warm('c2', 'Marketan keppi kolahti.');
    expect(cache.stamp('c1')).toBe(before[0]);
    expect(cache.stamp('c2')).not.toBe(before[1]);
    await cache.warmTerms(['Marketta']);
    expect(cache.stamp('c1')).not.toBe(before[0]);
    // A chapter that was never analysed has a stamp too
    expect(cache.stamp('ei-ole')).toBe(':0:1:1');
  });
});

describe('awaited before a request, with a timeout', () => {
  test('nothing to wait for when the chapter and the terms are there: the caller goes on at once', async () => {
    const { cache } = setup();
    await cache.warm('c1', CHAPTER);
    await cache.warmTerms(['Pekka']);
    expect(cache.ready({ chapterId: 'c1', text: CHAPTER, terms: ['Pekka'] })).toBeNull();
  });

  test('a text that was typed a moment ago is analysed first, and the wait ends when the answer is in', async () => {
    const { api, clock, cache } = setup();
    await cache.warm('c1', CHAPTER);
    const edited = `${CHAPTER} Marketan keppi.`;
    const waiting = cache.ready({ chapterId: 'c1', text: edited, terms: ['Marketta Lind'] });
    expect(waiting).toBeInstanceOf(Promise);
    expect(await waiting).toBe(true);
    expect(cache.isCurrent('c1', edited)).toBe(true);
    expect(matchLemma(cache.table(), 'Marketan', 'Marketta')).toBe(true);
    // The timer of the wait was cleared
    expect(clock.pending.size).toBe(0);
    expect(api.analyze).toHaveBeenCalledTimes(3);
  });

  test('when the time runs out the caller goes on with what there is; the answer still lands later', async () => {
    const { api, clock, cache } = setup({ hold: true });
    await cache.detect();
    const waiting = cache.ready({ chapterId: 'c1', text: 'Pekan vene.' }, 300);
    await settle();
    expect(Array.from(clock.pending.values()).map(entry => entry.ms)).toEqual([300]);
    clock.fire(300);
    expect(await waiting).toBe(false);
    // Built now, the request reads a table without these words: the prefix rule decides for them
    expect(matchLemma(cache.table(), 'Pekan', 'Pekka')).toBeNull();
    api.release();
    await settle();
    expect(cache.isCurrent('c1', 'Pekan vene.')).toBe(true);
    expect(LEMMA_CACHE.READY_TIMEOUT_MS).toBe(1500);
  });

  test('the first request of a session waits for the question whether Voikko is there', async () => {
    const { api, cache } = setup();
    const waiting = cache.ready({ chapterId: 'c1', text: 'Pekan vene.', terms: ['Pekka'] });
    expect(waiting).toBeInstanceOf(Promise);
    expect(await waiting).toBe(true);
    expect(api.status).toHaveBeenCalledTimes(1);
    expect(cache.isCurrent('c1', 'Pekan vene.')).toBe(true);
    expect(matchLemma(cache.table(), 'Pekan', 'Pekka')).toBe(true);
  });

  // Review of the stage, C-05: mentions are looked for in the instruction too
  test('the words of an instruction are asked as they are written, once, without redoing the counts of the chapters', async () => {
    const { api, cache } = setup();
    await cache.warm('c1', 'Marketan keppi.');
    await cache.warmTerms(['Pekka']);
    const stamp = cache.stamp('c1');
    const heard = jest.fn();
    cache.subscribe(heard);
    const calls = api.calls.length;
    const waiting = cache.ready({ chapterId: 'c1', text: 'Marketan keppi.', terms: ['Pekka'], words: ['Kirjoita Pekan lähdöstä', ''] });
    expect(waiting).toBeInstanceOf(Promise);
    expect(await waiting).toBe(true);
    expect(api.calls.slice(calls)).toEqual([['Kirjoita', 'Pekan', 'lähdöstä']]);
    // The name written only in the instruction is now found by its base form
    expect(matchLemma(cache.table(), 'Pekan', 'Pekka')).toBe(true);
    // The table grew, so its readers are told; the words are no terms, so no chapter's count is redone
    expect(heard).toHaveBeenCalledTimes(1);
    expect(cache.stamp('c1')).toBe(stamp);
    // The same instruction again: nothing to wait for
    expect(cache.ready({ chapterId: 'c1', text: 'Marketan keppi.', terms: ['Pekka'], words: ['Kirjoita Pekan lähdöstä'] })).toBeNull();
    expect(cache.ready({ chapterId: 'c1', text: 'Marketan keppi.', words: 'ei lista' })).toBeNull();
  });

  test('a failed call ends the wait with false, and the words can be asked again', async () => {
    const { api, cache } = setup();
    await cache.detect();
    api.fail = 'Voikko-ohjelma päättyi virheeseen';
    expect(await cache.ready({ chapterId: 'c1', text: 'Pekan vene.' })).toBe(false);
    expect(cache.isCurrent('c1', 'Pekan vene.')).toBe(false);
    expect(cache.stats().failures).toBe(1);
    api.fail = null;
    expect(await cache.warm('c1', 'Pekan vene.')).toBe(true);
    expect(api.calls).toEqual([['Pekan', 'vene'], ['Pekan', 'vene']]);
  });
});

describe('several chapters one after another', () => {
  test('each chapter that is not analysed gets its batch, with the progress told after each', async () => {
    const { api, cache } = setup();
    await cache.warm('a', 'Pekan vene.');
    const seen = [];
    const result = await cache.ensureChapters([
      { id: 'a', content: 'Pekan vene.' },
      { id: 'b', content: 'Marketan keppi.' },
      { id: 'c', content: '' },
      { id: 'd', content: 'Annan avain ja Pekan vene.' }
    ], { onProgress: (state) => seen.push(`${state.done}/${state.total}`) });
    expect(result).toEqual({ ok: true, done: 4, total: 4, stopped: false });
    expect(seen).toEqual(['1/4', '2/4', '3/4', '4/4']);
    expect(api.calls).toEqual([['Pekan', 'vene'], ['Marketan', 'keppi'], ['Annan', 'avain', 'ja']]);
    expect(cache.isCurrent('d', 'Annan avain ja Pekan vene.')).toBe(true);
    // Again: nothing is sent
    await cache.ensureChapters([{ id: 'b', content: 'Marketan keppi.' }]);
    expect(api.analyze).toHaveBeenCalledTimes(3);
  });

  test('it can be stopped between chapters, and without Voikko it does nothing', async () => {
    const { cache } = setup();
    let asked = 0;
    const stopped = await cache.ensureChapters(
      [{ id: 'a', content: 'Pekan vene.' }, { id: 'b', content: 'Marketan keppi.' }],
      { shouldStop: () => asked++ > 0 }
    );
    expect(stopped).toEqual({ ok: false, done: 1, total: 2, stopped: true });

    const none = setup({ available: false });
    expect(await none.cache.ensureChapters([{ id: 'a', content: 'Pekan vene.' }])).toEqual({ ok: false, done: 0, total: 1, stopped: false });
    expect(none.api.analyze).not.toHaveBeenCalled();
  });
});

describe('without Voikko, and with the setting off', () => {
  test('Voikko is not found: no table, nothing is ever sent, and nothing is waited for', async () => {
    const { api, clock, cache } = setup({ available: false });
    expect(await cache.warm('c1', CHAPTER)).toBe(false);
    expect(await cache.warmTerms(['Pekka'])).toBe(false);
    expect(cache.table()).toBeNull();
    expect(cache.table({ any: true })).toBeNull();
    expect(cache.ready({ chapterId: 'c1', text: CHAPTER })).toBeNull();
    cache.warmLater('c1', CHAPTER);
    expect(clock.pending.size).toBe(0);
    expect(api.analyze).not.toHaveBeenCalled();
    expect(cache.snapshot()).toMatchObject({ available: false, known: true, enabled: true, active: false, reason: 'not-found' });
  });

  test('installed while the app runs: a recheck finds it, and the listeners hear of it', async () => {
    const { api, cache } = setup({ available: false });
    const heard = jest.fn();
    cache.subscribe(heard);
    await cache.detect();
    expect(cache.snapshot().available).toBe(false);
    api.available = true;
    await cache.detect();
    expect(cache.snapshot().available).toBe(false);
    heard.mockClear();
    expect(await cache.detect({ recheck: true })).toMatchObject({ available: true, active: true, reason: null });
    expect(api.statusCalls).toEqual([undefined, { recheck: true }]);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(await cache.warm('c1', 'Pekan vene.')).toBe(true);
  });

  test('a status someone else asked for is taken as the cache\'s own, without a second question to the main process', async () => {
    const { api, cache } = setup({ available: false });
    await cache.detect();
    const heard = jest.fn();
    cache.subscribe(heard);
    // Kielen työkalut ▸ Tarkista uudelleen found the tools
    cache.noteStatus({ available: true, reason: null, binDir: '/opt/homebrew/bin' });
    expect(cache.snapshot()).toMatchObject({ available: true, active: true, reason: null });
    expect(heard).toHaveBeenCalledTimes(1);
    expect(api.status).toHaveBeenCalledTimes(1);
    expect(await cache.warm('c1', 'Pekan vene.')).toBe(true);
    // The same status again changes nothing; a status that says they are gone withdraws the table
    cache.noteStatus({ available: true });
    expect(heard).toHaveBeenCalledTimes(2);   // the warm told once; the repeated status did not
    cache.noteStatus({ available: false, reason: 'no-dictionary' });
    expect(cache.snapshot()).toMatchObject({ available: false, reason: 'no-dictionary' });
    expect(cache.table()).toBeNull();
    cache.noteStatus(null);
    expect(cache.snapshot().reason).toBe('not-found');
    // A cache without a bridge stays without Voikko whatever it is told
    const bare = createLemmaCache({});
    bare.noteStatus({ available: true });
    expect(bare.snapshot().available).toBe(false);
  });

  test('the tools go away while the app runs: the table is withdrawn and the prefix rule is back', async () => {
    const { api, cache } = setup();
    await cache.warm('c1', 'Pekan vene.');
    expect(cache.table()).not.toBeNull();
    api.fail = 'Voikko ei ole käytettävissä';
    expect(await cache.warm('c2', 'Marketan keppi.')).toBe(false);
    expect(cache.table()).toBeNull();
    expect(cache.snapshot()).toMatchObject({ available: false, reason: 'not-found' });
  });

  test('the setting off: mention matching gets no table and nothing is waited for; the search still has it', async () => {
    const { cache } = setup({ enabled: false });
    await cache.warm('c1', 'Pekan vene.');
    expect(cache.table()).toBeNull();
    expect(cache.table({ any: true }).get('pekan')).toEqual(['Pekka']);
    expect(cache.ready({ chapterId: 'c1', text: 'Uusi teksti.' })).toBeNull();
    expect(cache.snapshot()).toMatchObject({ available: true, enabled: false, active: false });
    const heard = jest.fn();
    const stop = cache.subscribe(heard);
    cache.setEnabled(true);
    cache.setEnabled(true);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(cache.table().get('pekan')).toEqual(['Pekka']);
    expect(cache.stamp('c1').endsWith(':1')).toBe(true);
    stop();
    cache.setEnabled(false);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(cache.stamp('c1').endsWith(':0')).toBe(true);
  });

  test('no bridge at all: the cache says Voikko is not there and never throws', async () => {
    const cache = createLemmaCache({});
    expect(cache.snapshot()).toMatchObject({ available: false, known: true, reason: 'not-found' });
    expect(await cache.detect()).toMatchObject({ available: false });
    expect(await cache.warm('c1', 'Teksti.')).toBe(false);
    expect(cache.table()).toBeNull();
    expect(createLemmaCache().table()).toBeNull();
  });
});

describe('another project, and the numbers', () => {
  test('reset forgets the chapters and keeps the answers: a word is a word in every book', async () => {
    const { api, clock, cache } = setup();
    await cache.warm('c1', 'Pekan vene.');
    cache.warmLater('c1', 'Pekan vene ja keppi.');
    cache.reset();
    expect(clock.pending.size).toBe(0);
    expect(cache.isCurrent('c1', 'Pekan vene.')).toBe(false);
    expect(cache.table().get('pekan')).toEqual(['Pekka']);
    // The same id in the next project is analysed for its own text, and its known words are not sent again
    expect(await cache.warm('c1', 'Pekan vene.')).toBe(true);
    expect(api.analyze).toHaveBeenCalledTimes(1);
  });

  test('stats count the batches and the words, and nothing of the text', async () => {
    const { cache } = setup();
    await cache.warm('c1', 'Pekan vene oli laiturissa.');
    await cache.warm('c2', 'Pekan keppi.');
    expect(cache.stats()).toMatchObject({ batches: 2, words: 5, lastBatchWords: 1, tableWords: 5, chapters: 2, pending: 0, failures: 0 });
    expect(JSON.stringify(cache.stats())).not.toContain('Pekan');
  });
});

// Review of the stage, C-04: a failed Voikko call
describe('a batch that fails', () => {
  // A bridge that holds every call and lets the test end each one in order, well or badly
  function stepped() {
    const waiting = [];
    const calls = [];
    return {
      calls,
      analyze: jest.fn((payload) => {
        calls.push(payload.words.slice());
        return new Promise((resolve) => { waiting.push((ok) => resolve(ok ? { success: true, results: answerFor(payload.words) } : { success: false, error: 'Voikko-ohjelma päättyi virheeseen' })); });
      }),
      status: jest.fn(() => Promise.resolve({ available: true, reason: null })),
      end(ok) { waiting.shift()(ok); }
    };
  }

  test('a chapter whose word was on its way in a batch that failed is not marked analysed, and asks for the word again', async () => {
    const api = stepped();
    const cache = createLemmaCache({ analyze: api.analyze, status: api.status });
    await cache.detect();
    const first = cache.warm('A', 'Pekan talo');
    // B shares Pekan with A: only vene is new to ask
    const second = cache.warm('B', 'Pekan vene');
    await settle();
    expect(api.calls).toEqual([['Pekan', 'talo']]);
    api.end(false);
    await settle();
    expect(api.calls).toEqual([['Pekan', 'talo'], ['vene']]);
    api.end(true);
    expect(await first).toBe(false);
    expect(await second).toBe(false);
    expect(cache.isCurrent('A', 'Pekan talo')).toBe(false);
    expect(cache.isCurrent('B', 'Pekan vene')).toBe(false);
    expect(cache.table().has('pekan')).toBe(false);
    // Asked again, B sends the word it lacks, and only that one
    const again = cache.warm('B', 'Pekan vene');
    await settle();
    expect(api.calls[2]).toEqual(['Pekan']);
    api.end(true);
    expect(await again).toBe(true);
    expect(cache.isCurrent('B', 'Pekan vene')).toBe(true);
    expect(cache.table().get('pekan')).toEqual(['Pekka']);
  });

  test('a chapter with no new word waits for the batches before it, and is done only when they ended well', async () => {
    const api = stepped();
    const cache = createLemmaCache({ analyze: api.analyze, status: api.status });
    await cache.detect();
    const first = cache.warm('A', 'Pekan talo');
    const same = cache.warm('B', 'talo Pekan');
    const terms = cache.warmTerms(['talo']);
    await settle();
    api.end(false);
    await settle();
    expect(await first).toBe(false);
    expect(await same).toBe(false);
    expect(cache.isCurrent('B', 'talo Pekan')).toBe(false);
    // The term batch asked for Talo with a capital; talo itself was in the batch that failed
    api.end(true);
    expect(await terms).toBe(false);
    const retry = cache.warmTerms(['talo']);
    await settle();
    expect(api.calls[api.calls.length - 1]).toEqual(['talo']);
    api.end(true);
    expect(await retry).toBe(true);
  });

  test('the background sweep hands a chapter over again after a failed batch, and leaves it alone after three', async () => {
    const { api, cache } = setup();
    await cache.detect();
    const sweep = createSweep(cache);
    const book = [{ id: 'a', content: 'Pekan vene.' }, { id: 'b', content: 'Marketan keppi.' }];

    api.fail = 'Voikko-ohjelma päättyi virheeseen';
    expect(await sweep.run(book)).toEqual({ asked: 2, failed: 2 });
    expect(cache.isCurrent('a', 'Pekan vene.')).toBe(false);
    // The same texts again: both are asked again, because neither was analysed
    api.fail = null;
    expect(await sweep.run(book)).toEqual({ asked: 2, failed: 0 });
    expect(cache.isCurrent('a', 'Pekan vene.')).toBe(true);
    expect(cache.isCurrent('b', 'Marketan keppi.')).toBe(true);
    // Analysed chapters cost nothing; an edited one is the only one handed over
    const calls = api.calls.length;
    expect(await sweep.run(book)).toEqual({ asked: 0, failed: 0 });
    expect(await sweep.run([book[0], { id: 'b', content: 'Marketan keppi ja vene.' }])).toEqual({ asked: 1, failed: 0 });
    expect(api.calls.length).toBe(calls + 1);
    expect(api.calls[calls]).toEqual(['ja']);

    // A text Voikko keeps failing on: three tries, then nothing until the text changes
    api.fail = 'Voikko-ohjelma päättyi virheeseen';
    const stuck = [{ id: 'c', content: 'Riitan talo.' }];
    expect(await sweep.run(stuck)).toEqual({ asked: 1, failed: 1 });
    expect(await sweep.run(stuck)).toEqual({ asked: 1, failed: 1 });
    expect(await sweep.run(stuck)).toEqual({ asked: 1, failed: 1 });
    expect(await sweep.run(stuck)).toEqual({ asked: 0, failed: 0 });
    expect(LEMMA_CACHE.SWEEP_MAX_TRIES).toBe(3);
    api.fail = null;
    expect(await sweep.run([{ id: 'c', content: 'Riitan talo paloi.' }])).toEqual({ asked: 1, failed: 0 });
  });

  test('the sweep forgets a chapter that is gone, starts anew after reset, and reads odd input as nothing', async () => {
    const { api, cache } = setup();
    await cache.detect();
    const sweep = createSweep(cache);
    await sweep.run([{ id: 'a', content: 'Pekan vene.' }]);
    await sweep.run([]);
    cache.reset();
    // The chapter comes back (an undo of its removal): it is handed over again
    expect(await sweep.run([{ id: 'a', content: 'Pekan vene.' }])).toEqual({ asked: 1, failed: 0 });
    sweep.reset();
    cache.reset();
    expect(await sweep.run([{ id: 'a', content: 'Pekan vene.' }, null, { content: 'x' }, { id: 'e' }])).toEqual({ asked: 2, failed: 0 });
    expect(await sweep.run(undefined)).toEqual({ asked: 0, failed: 0 });
    // The words were asked once in all: the answers outlive the chapters' records
    expect(api.calls).toEqual([['Pekan', 'vene']]);
  });

  test('without Voikko the sweep asks nothing and hands the chapters over again when it is found', async () => {
    const { api, cache } = setup({ available: false });
    const sweep = createSweep(cache);
    const book = [{ id: 'a', content: 'Pekan vene.' }];
    expect(await sweep.run(book)).toEqual({ asked: 1, failed: 1 });
    expect(api.analyze).not.toHaveBeenCalled();
    api.available = true;
    await cache.detect({ recheck: true });
    expect(await sweep.run(book)).toEqual({ asked: 1, failed: 0 });
    expect(cache.isCurrent('a', 'Pekan vene.')).toBe(true);
  });
});

// Review of the stage, A-01: a view that is no React component follows the table
describe('followTable', () => {
  test('a listener is told once after a burst of batches, with the table as it then is', async () => {
    const { cache, clock } = setup();
    await cache.detect();
    const heard = [];
    const stop = followTable(cache, table => heard.push(table), { setTimer: clock.setTimer, clearTimer: clock.clearTimer });
    await cache.warm('c1', 'Pekan vene.');
    await cache.warm('c2', 'Marketan keppi.');
    await cache.warmTerms(['Pekka']);
    expect(heard).toEqual([]);
    expect(Array.from(clock.pending.values()).map(entry => entry.ms)).toEqual([LEMMA_CACHE.FOLLOW_DELAY_MS]);
    clock.fire(LEMMA_CACHE.FOLLOW_DELAY_MS);
    expect(heard).toEqual([cache.table()]);
    // A change of the cache that leaves the table as it was (a chapter with no new word) is not told
    await cache.warm('c3', 'Pekan keppi.');
    expect(clock.pending.size).toBe(0);
    stop();
  });

  test('the setting switched off and on is a change of the table; after stop nothing is told', async () => {
    const { cache, clock } = setup();
    await cache.warm('c1', 'Pekan vene.');
    const heard = [];
    const stop = followTable(cache, table => heard.push(table), { setTimer: clock.setTimer, clearTimer: clock.clearTimer, delayMs: 50 });
    cache.setEnabled(false);
    clock.fire(50);
    expect(heard).toEqual([null]);
    cache.setEnabled(true);
    clock.fire(50);
    expect(heard.length).toBe(2);
    expect(heard[1]).toBe(cache.table());
    // Off and on again within one wait: the table is the one the listener has, nothing to tell
    cache.setEnabled(false);
    cache.setEnabled(true);
    clock.fire(50);
    expect(heard.length).toBe(2);
    cache.setEnabled(false);
    stop();
    expect(clock.pending.size).toBe(0);
    cache.setEnabled(true);
    expect(clock.pending.size).toBe(0);
    expect(heard.length).toBe(2);
  });

  test('a listener that throws does not break the cache', async () => {
    const { cache, clock } = setup();
    await cache.detect();
    followTable(cache, () => { throw new Error('rikki'); }, { setTimer: clock.setTimer, clearTimer: clock.clearTimer });
    await cache.warm('c1', 'Pekan vene.');
    expect(() => clock.fire()).not.toThrow();
    expect(await cache.warm('c2', 'Marketan keppi.')).toBe(true);
  });
});

describe('the terms of a project', () => {
  const { projectTerms } = require('../../src/services/language/lemmaCache');

  test('the names and aliases of Tarinakansio, the character list and the subjects of Jatkuvuuskirja, each once', () => {
    const project = {
      codex: [
        { id: 'a', name: 'Pekka Aaltonen', aliases: ['Pekka', ' Peka '], exclude: ['Pekkanen'] },
        { id: 'b', name: ' Öljymäki ', aliases: 'ei lista' },
        null,
        { id: 'c', name: '' }
      ],
      characters: [{ id: 'h1', name: 'Marketta Lind' }, { id: 'h2', basicInfo: { name: 'Äiti' } }, 'x'],
      structure: [
        { id: 'osa', type: 'folder', content: '', children: [
          { id: 'c1', content: 'Teksti.', ledger: [{ id: 'k1', subject: 'Tiira' }, { id: 'k2', subject: 'Pekka' }, { id: 'k3', subject: '' }, null] }
        ] },
        { id: 'c2', content: 'Toinen.', noAI: true, ledger: [{ id: 'k4', subject: 'Varissaari' }] },
        { id: 'c3', content: 'Kolmas.' }
      ]
    };
    // An exclusion is no term: it is read by the prefix rule. A chapter marked Ei tekoälylle is read like any
    // other: Voikko is no model, and nothing of this leaves the machine
    expect(projectTerms(project)).toEqual(['Pekka Aaltonen', 'Pekka', 'Peka', 'Öljymäki', 'Marketta Lind', 'Äiti', 'Tiira', 'Varissaari']);
    expect(projectTerms({})).toEqual([]);
    expect(projectTerms(null)).toEqual([]);
    expect(projectTerms({ codex: 'x', characters: 5, structure: null })).toEqual([]);
  });

  test('the terms of a project are what a request waits for with its chapter', async () => {
    const { api, cache } = setup();
    const project = { codex: [{ id: 'a', name: 'Marketta Lind', aliases: [] }], structure: [{ id: 'c1', content: 'Marketan keppi kolahti.' }] };
    expect(await cache.ready({ chapterId: 'c1', text: project.structure[0].content, terms: projectTerms(project) })).toBe(true);
    expect(api.calls).toEqual([['Marketan', 'keppi', 'kolahti'], ['Marketta', 'marketta', 'Lind', 'lind']]);
    expect(matchLemma(cache.table(), 'Marketan', 'Marketta')).toBe(true);
    expect(cache.ready({ chapterId: 'c1', text: project.structure[0].content, terms: projectTerms(project) })).toBeNull();
  });
});
