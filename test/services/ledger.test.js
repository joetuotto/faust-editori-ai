/** @jest-environment node */
// Jatkuvuuskirja (long-manuscript stage P4): the entry's shape, the author's decisions, the place of a
// quote and how it follows the text, the link to Tarinakansio, the stored list and its limit, and the lists
// the panel and the later stages read. Finnish text throughout: ä, ö and inflected names.

const {
  KINDS, KIND_LABELS, KIND_PLURALS, STATUSES, STATUS_LABELS, PROMISE_LABELS, LEDGER, LEDGER_TEXT, entryCount,
  createEntry, normalizeLedger, sourceChanged, canConfirm, confirm, reject, confirmAll, editEntry, resolvePromise,
  anchorQuoteIn, reanchorLedger, linkSubject, linkPicked, capLedger, addProposals, addEntry, groupByKind, countLedger,
  needsReminder, numberedChapters, chapterLabel, bookLedger, openPromises, stateBefore, selectForReview, formatEntryLine
} = require('../../src/services/story/ledger');
const { locateQuote } = require('../../src/editor/locateQuote');

const DEPS = { locateQuote };
const NOW = '2026-11-28T10:00:00.000Z';
const LATER = '2026-11-28T11:00:00.000Z';

const AVAIN = [
  '# Avain',
  '',
  'Pekka Aaltonen ajoi punaisen lava-autonsa Myllytien päähän tiistaiaamuna vähän ennen puolta kymmentä.',
  '',
  'Marketta Lind odotti kuistilla keppiinsä nojaten. Hän oli täyttänyt keväällä seitsemänkymmentäyksi, mutta harmaat silmät olivat yhtä terävät kuin ennen.',
  '',
  '– En kerro kenellekään, Pekka sanoi. – En edes Annalle.',
  '',
  'Varissaareen on satamasta neljä kilometriä, ei sinne uimalla mennä.'
].join('\n');

const AGE = 'Hän oli täyttänyt keväällä seitsemänkymmentäyksi';
const EYES = 'harmaat silmät olivat yhtä terävät kuin ennen';
const PROMISE = '– En kerro kenellekään, Pekka sanoi. – En edes Annalle.';
const DISTANCE = 'Varissaareen on satamasta neljä kilometriä';

const CODEX = [
  { id: 'cx-pekka', type: 'hahmo', name: 'Pekka Aaltonen', aliases: ['Pekka', 'Peka'], exclude: [], description: 'Kirvesmies.', state: 'mentioned' },
  { id: 'cx-marketta', type: 'hahmo', name: 'Marketta Lind', aliases: ['Marketta', 'Marketa'], exclude: [], description: 'Pekan täti.', state: 'mentioned' },
  { id: 'cx-anna', type: 'hahmo', name: 'Anna Virta', aliases: ['Anna'], exclude: [], description: 'Kirjastonhoitaja.', state: 'mentioned' },
  { id: 'cx-kuuranta', type: 'paikka', name: 'Kuuranta', aliases: ['Kuuranna'], exclude: [], description: 'Kaupunki.', state: 'mentioned' },
  { id: 'cx-varissaari', type: 'paikka', name: 'Varissaari', aliases: ['Varissaar'], exclude: [], description: 'Saari.', state: 'never' },
  { id: 'cx-avain', type: 'esine', name: 'Merimiesarkun avain', aliases: ['avain', 'avaime'], exclude: [], description: 'Messinkinen.', state: 'mentioned' }
];

const at = (text, quote) => ({ from: text.indexOf(quote), to: text.indexOf(quote) + quote.length });
const draft = (kind, subject, quote, text, source = AVAIN) => ({ kind, subject, quote, text, ...at(source, quote), located: true });
// A stored entry on its quote, with an id of its own
const stored = (id, kind, quote, extra = {}, source = AVAIN) => createEntry(
  { kind, subject: 'Marketta Lind', text: `Kirjaus ${id}.`, quote, ...at(source, quote), ...extra },
  { id, source: 'model', status: 'confirmed', now: NOW, ...(extra.meta || {}) }
);

describe('the words of the ledger', () => {
  test('the five kinds, the three statuses and the two states of a promise have their Finnish names', () => {
    expect(KINDS).toEqual(['event', 'state', 'fact', 'time', 'promise']);
    expect(KIND_LABELS).toEqual({ event: 'Tapahtuma', state: 'Tila', fact: 'Fakta', time: 'Aika', promise: 'Lupaus' });
    expect(Object.keys(KIND_PLURALS)).toEqual(KINDS);
    expect(STATUSES).toEqual(['proposed', 'confirmed', 'rejected']);
    expect(STATUS_LABELS).toEqual({ proposed: 'Ehdotettu', confirmed: 'Vahvistettu', rejected: 'Hylätty' });
    expect(PROMISE_LABELS).toEqual({ open: 'Avoin', resolved: 'Lunastettu' });
    expect(LEDGER_TEXT.changed).toBe('Lähde muuttunut');
    expect(LEDGER_TEXT.changedTip).toBe('Kohta, johon kirjaus viittaa, on muuttunut tai poistettu.');
    expect(LEDGER.MAX_PER_CHAPTER).toBe(300);
  });

  test('entryCount inflects kirjaus', () => {
    expect(entryCount(1)).toBe('1 kirjaus');
    expect(entryCount(5)).toBe('5 kirjausta');
    expect(entryCount(0)).toBe('0 kirjausta');
    expect(entryCount(1200)).toBe('1 200 kirjausta');
  });
});

describe('createEntry', () => {
  test('a model\'s entry is a proposal with every field of the shape', () => {
    const entry = createEntry(draft('fact', 'Marketta Lind', AGE, 'Marketta on 71-vuotias.'),
      { source: 'model', model: 'deepseek-v4.1-flash', logId: 'log-1', now: NOW, id: 'k-1' });
    expect(entry).toEqual({
      id: 'k-1', kind: 'fact', subject: 'Marketta Lind', subjectId: null, text: 'Marketta on 71-vuotias.', quote: AGE,
      ...at(AVAIN, AGE), located: true, status: 'proposed', resolved: false, resolvedIn: null, note: '',
      createdAt: NOW, statusAt: null, source: 'model', model: 'deepseek-v4.1-flash', logId: 'log-1'
    });
  });

  test('the author\'s entry is confirmed when it is made', () => {
    const entry = createEntry(draft('promise', 'Pekka', PROMISE, 'Pekka lupaa, ettei kerro mökin myynnistä.'), { source: 'author', now: NOW });
    expect(entry).toMatchObject({ status: 'confirmed', statusAt: NOW, source: 'author', model: null, logId: null, located: true });
    expect(entry.id).toMatch(/^k-/);
  });

  test('an entry whose quote has no place is a proposal whatever was asked, and has no offsets', () => {
    const entry = createEntry({ kind: 'state', subject: 'Anna', text: 'Anna tietää kirjeistä.', quote: 'Anna tiesi jo kaiken', from: null, to: null, located: false },
      { source: 'author', status: 'confirmed', now: NOW });
    expect(entry).toMatchObject({ status: 'proposed', statusAt: null, located: false, from: null, to: null });
    expect(sourceChanged(entry)).toBe(true);
    expect(canConfirm(entry)).toBe(false);
  });

  test('an entry without a quote is the author\'s own statement: no source to change, and it can be confirmed', () => {
    const entry = createEntry({ kind: 'fact', subject: 'Tiira', text: 'Riston vene on puuvene.' }, { source: 'author', now: NOW });
    expect(entry).toMatchObject({ quote: '', located: false, from: null, to: null, status: 'confirmed' });
    expect(sourceChanged(entry)).toBe(false);
    expect(canConfirm(entry)).toBe(true);
  });

  test('the sentence and the name are one line each, and only a promise can be resolved', () => {
    const entry = createEntry({ kind: 'fact', subject: '  Marketta \n Lind ', text: 'Marketalla on\nharmaat   silmät.', quote: EYES, ...at(AVAIN, EYES), resolved: true, resolvedIn: 'ch-3' }, { now: NOW });
    expect(entry).toMatchObject({ subject: 'Marketta Lind', text: 'Marketalla on harmaat silmät.', resolved: false, resolvedIn: null });
    const promise = createEntry({ kind: 'promise', text: 'Pekka lupaa palata torstaina.', resolved: true, resolvedIn: 'ch-3' }, { source: 'author', now: NOW });
    expect(promise).toMatchObject({ resolved: true, resolvedIn: 'ch-3' });
  });
});

describe('normalizeLedger', () => {
  test('a file without the field, or with anything else in it, gives an empty list', () => {
    expect(normalizeLedger(undefined)).toEqual([]);
    expect(normalizeLedger(null)).toEqual([]);
    expect(normalizeLedger('kirjaukset')).toEqual([]);
    expect(normalizeLedger({ a: 1 })).toEqual([]);
  });

  test('what is not an entry is dropped; missing fields are filled; unknown fields are kept', () => {
    const list = normalizeLedger([
      null, 'x', { kind: 'fact' }, { id: '', kind: 'fact' }, { id: 'k-0', kind: 'huhu', text: 'Ei laji.' },
      { id: 'k-1', kind: 'time', text: 'Tiistaiaamu.', quote: 'tiistaiaamuna', from: 10, to: 23, tulevaKentta: 'säilyy' },
      { id: 'k-1', kind: 'fact', text: 'Sama tunnus toisen kerran.' },
      { id: 'k-2', kind: 'promise', text: 'Lupaus.', status: 'confirmed', resolved: true, resolvedIn: 'ch-2', source: 'author', statusAt: NOW }
    ]);
    expect(list.map(entry => entry.id)).toEqual(['k-1', 'k-2']);
    expect(list[0]).toMatchObject({
      kind: 'time', subject: '', subjectId: null, quote: 'tiistaiaamuna', from: 10, to: 23, located: true, status: 'proposed',
      resolved: false, resolvedIn: null, note: '', createdAt: '', statusAt: null, source: 'model', model: null, logId: null,
      tulevaKentta: 'säilyy'
    });
    expect(list[1]).toMatchObject({ status: 'confirmed', resolved: true, resolvedIn: 'ch-2', source: 'author', located: false, from: null, to: null });
  });

  test('offsets that are not a range, or a located mark without them, leave the entry without a place', () => {
    const list = normalizeLedger([
      { id: 'a', kind: 'fact', text: 'A.', quote: 'sana', from: 5, to: 5, located: true },
      { id: 'b', kind: 'fact', text: 'B.', quote: 'sana', from: -1, to: 4, located: true },
      { id: 'c', kind: 'fact', text: 'C.', quote: 'sana', from: 3, to: 7, located: false },
      { id: 'd', kind: 'fact', text: 'D.', quote: '', from: 3, to: 7 }
    ]);
    for (const entry of list) expect(entry).toMatchObject({ located: false, from: null, to: null });
  });
});

describe('the author\'s decisions', () => {
  const list = () => [
    stored('k-1', 'fact', AGE, { meta: { status: 'proposed' } }),
    stored('k-2', 'fact', EYES, { meta: { status: 'proposed' } }),
    createEntry({ kind: 'state', text: 'Lainaus ei ole tekstissä.', quote: 'tätä ei ole', located: false }, { id: 'k-3', now: NOW }),
    stored('k-4', 'promise', PROMISE, { meta: { status: 'rejected' } })
  ];

  test('Vahvista confirms a proposal, also a rejected entry, and leaves the given list alone', () => {
    const before = list();
    const after = confirm(before, 'k-1', LATER);
    expect(after).not.toBe(before);
    expect(after[0]).toMatchObject({ status: 'confirmed', statusAt: LATER });
    expect(before[0].status).toBe('proposed');
    expect(after[1]).toBe(before[1]);
    expect(confirm(before, 'k-4', LATER)[3]).toMatchObject({ status: 'confirmed', statusAt: LATER });
  });

  test('an entry whose quote is not in the text cannot be confirmed; an unknown id and a second confirm change nothing', () => {
    const before = list();
    expect(confirm(before, 'k-3', LATER)).toBe(before);
    expect(confirm(before, 'ei-ole', LATER)).toBe(before);
    const once = confirm(before, 'k-1', LATER);
    expect(confirm(once, 'k-1', '2026-12-01T00:00:00.000Z')).toBe(once);
  });

  test('Hylkää keeps the entry in the list as rejected', () => {
    const before = list();
    const after = reject(before, 'k-2', LATER);
    expect(after).toHaveLength(before.length);
    expect(after[1]).toMatchObject({ id: 'k-2', status: 'rejected', statusAt: LATER, quote: EYES });
    expect(reject(after, 'k-2', LATER)).toBe(after);
  });

  test('Vahvista kaikki takes the proposals that have their quote, and nothing else', () => {
    const before = list();
    const after = confirmAll(before, LATER);
    expect(after.map(entry => entry.status)).toEqual(['confirmed', 'confirmed', 'proposed', 'rejected']);
    expect(after[0].statusAt).toBe(LATER);
    expect(confirmAll(after, LATER)).toBe(after);
    expect(countLedger(before)).toMatchObject({ proposed: 3, confirmed: 0, rejected: 1, shown: 3, confirmable: 2, changed: 1 });
  });

  test('Vahvista kaikki leaves a proposal without any quote to its own Vahvista button', () => {
    // A model's proposal whose quote was not found, its quote then cleared in Muokkaa: a statement that rests
    // on no passage. Contract P4: Vahvista kaikki takes only proposed and located entries
    const before = editEntry(list(), 'k-3', { quote: '' }, { text: AVAIN, deps: DEPS });
    expect(before[2]).toMatchObject({ id: 'k-3', quote: '', located: false, status: 'proposed', source: 'model' });
    expect(sourceChanged(before[2])).toBe(false);
    expect(countLedger(before)).toMatchObject({ proposed: 3, confirmable: 2, changed: 0 });
    const after = confirmAll(before, LATER);
    expect(after.map(entry => entry.status)).toEqual(['confirmed', 'confirmed', 'proposed', 'rejected']);
    expect(confirmAll(after, LATER)).toBe(after);
    // One at a time it can be confirmed: the author has read it
    expect(canConfirm(after[2])).toBe(true);
    expect(confirm(after, 'k-3', LATER)[2]).toMatchObject({ status: 'confirmed', statusAt: LATER });
  });

  test('a promise is marked resolved in a chapter and can be opened again; other kinds are left alone', () => {
    const before = [stored('k-1', 'promise', PROMISE), stored('k-2', 'fact', AGE)];
    const resolved = resolvePromise(before, 'k-1', 'ch-4');
    expect(resolved[0]).toMatchObject({ resolved: true, resolvedIn: 'ch-4', status: 'confirmed' });
    expect(resolvePromise(resolved, 'k-1', 'ch-4')).toBe(resolved);
    expect(resolvePromise(resolved, 'k-1', null)[0]).toMatchObject({ resolved: false, resolvedIn: null });
    expect(resolvePromise(before, 'k-2', 'ch-4')).toBe(before);
  });
});

describe('editEntry (Muokkaa)', () => {
  test('the kind, the name, its link, the sentence and the note change; the place and the status stay', () => {
    const before = [stored('k-1', 'fact', AGE)];
    const after = editEntry(before, 'k-1', { kind: 'time', subject: 'Marketta', subjectId: 'cx-marketta', text: 'Marketta täytti keväällä 71.', note: 'Tarkista vuosi.' }, { text: AVAIN, deps: DEPS });
    expect(after[0]).toMatchObject({
      kind: 'time', subject: 'Marketta', subjectId: 'cx-marketta', text: 'Marketta täytti keväällä 71.', note: 'Tarkista vuosi.',
      quote: AGE, ...at(AVAIN, AGE), located: true, status: 'confirmed', statusAt: NOW
    });
    expect(editEntry(after, 'k-1', { kind: 'time', text: 'Marketta täytti keväällä 71.' }, { text: AVAIN, deps: DEPS })).toBe(after);
    expect(editEntry(after, 'k-1', { subjectId: null }, {})[0].subjectId).toBeNull();
  });

  test('a changed quote is looked for in the chapter\'s text, also when the author typed straight quotation marks and a hyphen', () => {
    const before = [stored('k-1', 'fact', AGE)];
    const moved = editEntry(before, 'k-1', { quote: EYES }, { text: AVAIN, deps: DEPS });
    expect(moved[0]).toMatchObject({ quote: EYES, ...at(AVAIN, EYES), located: true });
    const typed = editEntry(before, 'k-1', { quote: '- En kerro kenellekään, Pekka sanoi. - En edes Annalle.' }, { text: AVAIN, deps: DEPS });
    // The text's own words, with its own dashes
    expect(typed[0]).toMatchObject({ quote: PROMISE, ...at(AVAIN, PROMISE), located: true });
  });

  test('a quote that is not in the text leaves the entry with its status and without a place', () => {
    const before = [stored('k-1', 'fact', AGE)];
    const after = editEntry(before, 'k-1', { quote: 'Hän oli täyttänyt syksyllä kahdeksankymmentä' }, { text: AVAIN, deps: DEPS });
    expect(after[0]).toMatchObject({ quote: 'Hän oli täyttänyt syksyllä kahdeksankymmentä', located: false, from: null, to: null, status: 'confirmed' });
    expect(sourceChanged(after[0])).toBe(true);
    // Saved again with the right words, it has its place again
    expect(editEntry(after, 'k-1', { quote: AGE }, { text: AVAIN, deps: DEPS })[0]).toMatchObject({ located: true, ...at(AVAIN, AGE) });
  });

  test('an entry that lost its place is looked for again when it is saved with the same quote', () => {
    const lost = [{ ...stored('k-1', 'fact', AGE), from: null, to: null, located: false }];
    expect(editEntry(lost, 'k-1', { quote: AGE }, { text: AVAIN, deps: DEPS })[0]).toMatchObject({ located: true, ...at(AVAIN, AGE) });
  });

  test('a cleared quote leaves the author\'s own statement; a kind that is no longer a promise loses Lunastettu', () => {
    const before = [stored('k-1', 'promise', PROMISE, { resolved: true, resolvedIn: 'ch-4' })];
    expect(before[0]).toMatchObject({ resolved: true, resolvedIn: 'ch-4' });
    const after = editEntry(before, 'k-1', { kind: 'event', quote: '   ' }, { text: AVAIN, deps: DEPS });
    expect(after[0]).toMatchObject({ kind: 'event', quote: '', located: false, from: null, to: null, resolved: false, resolvedIn: null });
    expect(sourceChanged(after[0])).toBe(false);
  });
});

describe('anchorQuoteIn', () => {
  test('the words as written; with several places the one nearest to the hint, else the first', () => {
    const text = 'Lupaan. Hän nyökkäsi. Lupaan. Sitten hän lähti. Lupaan.';
    expect(anchorQuoteIn(text, 'Lupaan.', null, DEPS)).toMatchObject({ from: 0, to: 7, located: true });
    expect(anchorQuoteIn(text, 'Lupaan.', { near: 25 }, DEPS)).toMatchObject({ from: 22, to: 29 });
    expect(anchorQuoteIn(text, 'Lupaan.', { near: 400 }, DEPS)).toMatchObject({ from: 48, to: 55 });
  });

  test('a quote in quotation marks or with other dashes is found, as the text\'s own words; a beginning alone is not a hit', () => {
    expect(anchorQuoteIn(AVAIN, `”${AGE}”`, null, DEPS)).toEqual({ quote: AGE, ...at(AVAIN, AGE), located: true });
    expect(anchorQuoteIn(AVAIN, 'Hän oli täyttänyt keväällä seitsemänkymmentäyksi vuotta ja juhli sitä', null, DEPS))
      .toEqual({ quote: 'Hän oli täyttänyt keväällä seitsemänkymmentäyksi vuotta ja juhli sitä', from: null, to: null, located: false });
    expect(anchorQuoteIn(AVAIN, '   ', null, DEPS)).toEqual({ quote: '', from: null, to: null, located: false });
    expect(anchorQuoteIn(undefined, AGE, null, DEPS).located).toBe(false);
  });
});

describe('reanchorLedger: the entries on the text as it is now', () => {
  const chapter = (ledger, content = AVAIN) => ({ id: 'ch-1', content, ledger });

  test('nothing moved: the very same list comes back', () => {
    const ledger = [stored('k-1', 'fact', AGE), stored('k-2', 'promise', PROMISE)];
    expect(reanchorLedger(chapter(ledger), AVAIN, DEPS)).toBe(ledger);
    expect(reanchorLedger({ id: 'x' }, AVAIN, DEPS)).toEqual([]);
    expect(reanchorLedger(null, AVAIN, DEPS)).toEqual([]);
  });

  test('with the mapped place an entry follows text put in above it', () => {
    const ledger = [stored('k-1', 'fact', AGE), stored('k-2', 'promise', PROMISE)];
    const insert = 'Oli syyskuu. ';
    const pos = AVAIN.indexOf('Marketta Lind odotti');
    const text = AVAIN.slice(0, pos) + insert + AVAIN.slice(pos);
    const moved = reanchorLedger(chapter(ledger), text, { ...DEPS, mapRange: (from, to) => ({ from: from + insert.length, to: to + insert.length }) });
    expect(moved).not.toBe(ledger);
    for (const entry of moved) {
      expect(entry.located).toBe(true);
      expect(text.slice(entry.from, entry.to)).toBe(entry.quote);
    }
    expect(ledger[0].from).toBe(AVAIN.indexOf(AGE));
  });

  test('an edit inside a quote takes that entry\'s place away and no other entry\'s; its status stays', () => {
    const ledger = [stored('k-1', 'fact', AGE), stored('k-2', 'fact', EYES), stored('k-3', 'promise', PROMISE)];
    const text = AVAIN.replace('seitsemänkymmentäyksi', 'seitsemänkymmentäkaksi');
    const delta = text.length - AVAIN.length;
    const edge = AVAIN.indexOf('seitsemänkymmentäyksi') + 'seitsemänkymmentä'.length;
    const mapRange = (from, to) => ({ from: from > edge ? from + delta : from, to: to > edge ? to + delta : to });
    const after = reanchorLedger(chapter(ledger), text, { ...DEPS, mapRange });
    expect(after[0]).toMatchObject({ id: 'k-1', located: false, from: null, to: null, status: 'confirmed', quote: AGE });
    expect(sourceChanged(after[0])).toBe(true);
    expect(after[1]).toMatchObject({ located: true, from: ledger[1].from + delta });
    expect(text.slice(after[2].from, after[2].to)).toBe(PROMISE);

    // Read again as it stands (the panel, a save), the entry stays without its place
    expect(reanchorLedger(chapter(after, text), text, DEPS)).toBe(after);

    // An update writes the words back (an undo): so does the place
    const word = AVAIN.indexOf('seitsemänkymmentäyksi');
    const back = reanchorLedger(chapter(after, text), AVAIN, {
      ...DEPS,
      mapRange: (from, to) => ({ from: from > edge ? from - delta : from, to: to > edge ? to - delta : to }),
      changed: [{ from: word, to: word + 'seitsemänkymmentäyksi'.length }]
    });
    expect(back[0]).toMatchObject({ located: true, ...at(AVAIN, AGE), status: 'confirmed' });
    expect(back[1]).toMatchObject({ located: true, ...at(AVAIN, EYES) });
  });

  test('a deleted passage leaves its entry without a place', () => {
    const ledger = [stored('k-1', 'fact', DISTANCE)];
    const text = AVAIN.slice(0, AVAIN.indexOf(DISTANCE));
    const after = reanchorLedger(chapter(ledger), text, { ...DEPS, mapRange: () => ({ from: text.length, to: text.length }) });
    expect(after[0]).toMatchObject({ located: false, from: null, to: null, quote: DISTANCE });
  });

  test('a dash, a quotation mark or a capital changed inside the passage: it is still the passage, in its new words', () => {
    const ledger = [stored('k-1', 'promise', PROMISE)];
    const changed = '— En kerro kenellekään, Pekka sanoi. — En edes Annalle.';
    const text = AVAIN.replace(PROMISE, changed);
    const after = reanchorLedger(chapter(ledger), text, { ...DEPS, mapRange: (from, to) => ({ from, to }) });
    expect(after[0]).toMatchObject({ located: true, quote: changed, from: text.indexOf(changed), to: text.indexOf(changed) + changed.length });
  });

  test('without a mapper a stale place is repaired by the words, when they stand in the text once', () => {
    const ledger = [{ ...stored('k-1', 'fact', AGE), from: 3, to: 3 + AGE.length }];
    expect(reanchorLedger(chapter(ledger), AVAIN, DEPS)[0]).toMatchObject({ located: true, ...at(AVAIN, AGE) });
  });

  test('words that stand in several places: the nearest to the entry\'s place; an entry without a place takes none', () => {
    const text = 'Lupaan. Hän nyökkäsi. Lupaan. Sitten hän lähti. Lupaan.';
    const base = createEntry({ kind: 'promise', text: 'Pekka lupaa.', quote: 'Lupaan.', from: 22, to: 29 }, { id: 'k-1', now: NOW });
    const shifted = 'Ei. ' + text;
    // The place moved by four and the mapper is not there: the nearest occurrence is the entry's own
    expect(reanchorLedger({ ledger: [base] }, shifted, DEPS)[0]).toMatchObject({ from: 26, to: 33, located: true });
    const lost = { ...base, from: null, to: null, located: false };
    expect(reanchorLedger({ ledger: [lost] }, text, DEPS)[0]).toBe(lost);
  });

  test('an entry without a place gets none from words that stand in the text from before, also when they stand once', () => {
    // A model's quote that was not found where it was looked for, a passage that was edited away: the same
    // words elsewhere are another passage. The author gives the place in Muokkaa (editEntry)
    const lost = [{ ...stored('k-1', 'fact', AGE), from: null, to: null, located: false }];
    expect(reanchorLedger(chapter(lost), AVAIN, DEPS)).toBe(lost);
    // Nor in an update that wrote something else
    const typed = 'Yö. ' + AVAIN;
    const after = reanchorLedger(chapter(lost), typed, { ...DEPS, mapRange: (from, to) => ({ from: from + 4, to: to + 4 }), changed: [{ from: 0, to: 4 }] });
    expect(after).toBe(lost);
    expect(editEntry(lost, 'k-1', { quote: AGE }, { text: AVAIN, deps: DEPS })[0]).toMatchObject({ located: true, ...at(AVAIN, AGE) });
  });

  describe('a quote whose words stand in the chapter twice', () => {
    // The test book's chapter 1 in small: the agreed time is said twice, and the entry rests on the second
    const TWICE = 'Bussi lähti puoli kymmenen. Pekka tuli vasta puoli kymmenen jälkeen, ja Marketta odotti.';
    const Q = 'puoli kymmenen';
    const first = TWICE.indexOf(Q);
    const second = TWICE.indexOf(Q, first + 1);
    const onSecond = () => [createEntry({ kind: 'time', subject: 'Pekka', text: 'Pekka tuli puoli kymmenen jälkeen.', quote: Q, from: second, to: second + Q.length },
      { id: 'k-1', source: 'author', now: NOW })];
    // One replacement of [from, to) of the old text by `insert`: what followEdits hands over
    const replacing = (from, to, insert) => {
      const delta = insert.length - (to - from);
      return {
        ...DEPS,
        mapRange: (a, b) => {
          const start = a < from ? a : a >= to ? a + delta : (a === from ? from : from + insert.length);
          const end = b <= from ? b : b >= to ? b + delta : from;
          return { from: start, to: Math.max(start, end) };
        },
        changed: [{ from, to: from + insert.length }]
      };
    };

    test('the entry\'s own passage is edited: it loses its place and is not moved onto the other one', () => {
      const text = TWICE.slice(0, second) + 'puoli yksitoista' + TWICE.slice(second + Q.length);
      const after = reanchorLedger({ ledger: onSecond() }, text, replacing(second, second + Q.length, 'puoli yksitoista'));
      expect(after[0]).toMatchObject({ located: false, from: null, to: null, status: 'confirmed', quote: Q });
      expect(sourceChanged(after[0])).toBe(true);
      // The next keystroke elsewhere, and the panel's own reading, leave it so
      expect(reanchorLedger({ ledger: after }, 'A' + text, replacing(0, 0, 'A'))).toBe(after);
      expect(reanchorLedger({ ledger: after }, text, DEPS)).toBe(after);

      // The words are written back at that very place: the entry has it again, not the first one
      const back = reanchorLedger({ ledger: after }, TWICE, replacing(second, second + 'puoli yksitoista'.length, Q));
      expect(back[0]).toMatchObject({ located: true, from: second, to: second + Q.length });
    });

    test('the other passage is edited: the entry stays where it is', () => {
      const text = TWICE.slice(0, first) + 'kymmeneltä' + TWICE.slice(first + Q.length);
      const after = reanchorLedger({ ledger: onSecond() }, text, replacing(first, first + Q.length, 'kymmeneltä'));
      expect(after[0].located).toBe(true);
      expect(text.slice(after[0].from, after[0].to)).toBe(Q);
      expect(after[0].from).toBe(text.lastIndexOf(Q));
    });

    test('a space typed inside the entry\'s passage keeps it there, and not on the other passage beside it', () => {
      const gap = second + 'puoli'.length;
      const text = TWICE.slice(0, gap) + ' ' + TWICE.slice(gap);
      const after = reanchorLedger({ ledger: onSecond() }, text, replacing(gap, gap, ' '));
      expect(after[0]).toMatchObject({ located: true, from: second, to: second + Q.length + 1, quote: 'puoli  kymmenen' });
    });

    test('an update that writes the words in two places gives the place to neither; the noted place of an undo does', () => {
      const lost = [{ ...onSecond()[0], from: null, to: null, located: false }];
      const cutFrom = TWICE.indexOf('puoli');
      const emptied = TWICE.slice(0, cutFrom);
      const pasted = { ...DEPS, mapRange: (a, b) => ({ from: Math.min(a, cutFrom), to: Math.min(b, cutFrom) }), changed: [{ from: cutFrom, to: TWICE.length }] };
      expect(emptied.includes(Q)).toBe(false);
      expect(reanchorLedger({ ledger: lost }, TWICE, pasted)).toBe(lost);
      // An undo knows the entries as they stood on the text it puts back
      const back = reanchorLedger({ ledger: lost }, TWICE, { ...pasted, noted: onSecond() });
      expect(back[0]).toMatchObject({ located: true, from: second, to: second + Q.length, quote: Q });
      // A note that does not fit the text (another quote, a place that reads other words) is not used
      const other = [{ ...onSecond()[0], quote: 'vasta puoli', from: second - 6, to: second + 5 }];
      expect(reanchorLedger({ ledger: lost }, TWICE, { ...pasted, noted: other })).toBe(lost);
      const stale = [{ ...onSecond()[0], from: 0, to: Q.length }];
      expect(reanchorLedger({ ledger: lost }, TWICE, { ...pasted, noted: stale })).toBe(lost);
    });
  });

  test('a passage moved in one update is followed to where the update wrote it', () => {
    const sentence = 'Varissaareen on satamasta neljä kilometriä, ei sinne uimalla mennä.';
    const ledger = [stored('k-1', 'fact', DISTANCE)];
    const without = AVAIN.slice(0, AVAIN.indexOf(sentence));
    const moved = sentence + '\n\n' + without;
    const deps = {
      ...DEPS,
      // Everything before the cut moved right; the cut passage itself collapsed to the end
      mapRange: (from, to) => (from >= without.length ? { from: moved.length, to: moved.length } : { from: from + sentence.length + 2, to: to + sentence.length + 2 }),
      changed: [{ from: 0, to: sentence.length + 2 }, { from: moved.length, to: moved.length }]
    };
    const after = reanchorLedger(chapter(ledger), moved, deps);
    expect(after[0]).toMatchObject({ located: true, from: 0, to: DISTANCE.length, quote: DISTANCE });
  });

  test('words written back with another dash or spacing than the entry holds: the place is back, in the text\'s words', () => {
    // A space typed into the passage made the stored quote the text's new words; a word after it took the
    // place away; then the original text comes back in one step (Kumoa)
    const spaced = AGE.replace('täyttänyt ', 'täyttänyt  ');
    const lost = [{ ...stored('k-1', 'fact', AGE), quote: spaced, from: null, to: null, located: false }];
    const gap = AVAIN.indexOf(AGE) + 'Hän oli täyttänyt '.length;
    const back = reanchorLedger(chapter(lost), AVAIN, { ...DEPS, mapRange: (from, to) => ({ from, to }), changed: [{ from: gap, to: gap }] });
    expect(back[0]).toMatchObject({ located: true, quote: AGE, ...at(AVAIN, AGE) });
    // The same words standing in the text from before, in another spelling, are not taken
    const elsewhere = reanchorLedger(chapter(lost), AVAIN, { ...DEPS, mapRange: (from, to) => ({ from, to }), changed: [{ from: 0, to: 1 }] });
    expect(elsewhere).toBe(lost);
  });

  test('an entry without a quote, and anything that is not an entry, never stop the pass', () => {
    const own = createEntry({ kind: 'fact', text: 'Oma toteamus.' }, { source: 'author', id: 'k-1', now: NOW });
    const ledger = [own, null, 'x'];
    expect(reanchorLedger({ ledger }, AVAIN, DEPS)).toBe(ledger);
  });
});

describe('linkSubject: the name against Tarinakansio, by the rule of mentions', () => {
  test('a name, an alias and an inflected form link to their entry', () => {
    expect(linkSubject('Pekka Aaltonen', CODEX)).toBe('cx-pekka');
    expect(linkSubject('Pekka', CODEX)).toBe('cx-pekka');
    expect(linkSubject('Marketta', CODEX)).toBe('cx-marketta');
    expect(linkSubject('Marketan', CODEX)).toBe('cx-marketta');
    expect(linkSubject('Anna Virta', CODEX)).toBe('cx-anna');
    expect(linkSubject('Merimiesarkun avain', CODEX)).toBe('cx-avain');
    expect(linkSubject('Avain', CODEX)).toBe('cx-avain');
  });

  test('an entry that is never sent to a model can still be the link: matching is local', () => {
    expect(linkSubject('Varissaari', CODEX)).toBe('cx-varissaari');
  });

  test('two entries in the name, a word no entry covers, an unknown name or no folder give no link', () => {
    expect(linkSubject('Pekka ja Anna Virta', CODEX)).toBeNull();
    expect(linkSubject('Pekan vene', CODEX)).toBeNull();
    expect(linkSubject('Kuurannan kirjasto', CODEX)).toBeNull();
    expect(linkSubject('Tiira', CODEX)).toBeNull();
    expect(linkSubject('matka', CODEX)).toBeNull();
    expect(linkSubject('', CODEX)).toBeNull();
    expect(linkSubject('Pekka', [])).toBeNull();
    expect(linkSubject('Pekka', undefined)).toBeNull();
  });
});

describe('linkPicked: whose choice an entry\'s link is (Muokkaa)', () => {
  test('a link that is what the name gives by itself is automatic, and so is no link for a name that gives none', () => {
    expect(linkPicked('Pekka', 'cx-pekka', CODEX)).toBe(false);
    expect(linkPicked('Pekka Aaltonen', 'cx-pekka', CODEX)).toBe(false);
    expect(linkPicked('Tiira', null, CODEX)).toBe(false);
    expect(linkPicked('', null, CODEX)).toBe(false);
  });

  test('another entry than the name gives, or none although the name gives one, is the author\'s pick', () => {
    expect(linkPicked('Täti', 'cx-marketta', CODEX)).toBe(true);
    expect(linkPicked('Pekka', 'cx-anna', CODEX)).toBe(true);
    expect(linkPicked('Pekka', null, CODEX)).toBe(true);
  });

  test('a link to an entry that is gone from Tarinakansio is nobody\'s pick', () => {
    expect(linkPicked('Pekka', 'cx-poistettu', CODEX)).toBe(false);
    expect(linkPicked('Täti', 'cx-marketta', [])).toBe(false);
    expect(linkPicked('Täti', 'cx-marketta', undefined)).toBe(false);
  });

  test('the wrong name of a model, corrected: the automatic link follows the new name', () => {
    // KUKA said Pekka, the passage is about Marketta (7 of 97 subjects were wrong in the model trial)
    const entry = createEntry({ kind: 'fact', subject: 'Pekka', subjectId: linkSubject('Pekka', CODEX), text: 'Hän on 71.', quote: AGE, ...at(AVAIN, AGE) }, { now: NOW });
    expect(linkPicked(entry.subject, entry.subjectId, CODEX)).toBe(false);
    expect(linkSubject('Marketta', CODEX)).toBe('cx-marketta');
  });
});

describe('capLedger', () => {
  const make = (id, status, source, when) => ({ ...createEntry({ kind: 'fact', text: id, quote: 'q ' + id, from: 0, to: 2 + id.length }, { id, source, status, now: when }) });

  test('under the limit the list is the same list', () => {
    const list = [make('a', 'proposed', 'model', NOW)];
    expect(capLedger(list, 3)).toBe(list);
  });

  test('over it the oldest rejected go first, then the oldest proposals of a model; confirmed and own entries stay', () => {
    const list = [
      make('r-new', 'rejected', 'model', '2026-11-03T00:00:00.000Z'),
      make('c-1', 'confirmed', 'model', '2026-11-01T00:00:00.000Z'),
      make('r-old', 'rejected', 'model', '2026-11-01T00:00:00.000Z'),
      make('p-old', 'proposed', 'model', '2026-11-01T00:00:00.000Z'),
      make('own', 'proposed', 'author', '2026-10-01T00:00:00.000Z'),
      make('p-new', 'proposed', 'model', '2026-11-05T00:00:00.000Z')
    ];
    expect(capLedger(list, 5).map(entry => entry.id)).toEqual(['r-new', 'c-1', 'p-old', 'own', 'p-new']);
    expect(capLedger(list, 4).map(entry => entry.id)).toEqual(['c-1', 'p-old', 'own', 'p-new']);
    expect(capLedger(list, 3).map(entry => entry.id)).toEqual(['c-1', 'own', 'p-new']);
    // Nothing more can go: the author's work is never dropped
    expect(capLedger(list, 1).map(entry => entry.id)).toEqual(['c-1', 'own']);
  });
});

describe('addProposals: a run\'s drafts into the chapter\'s list', () => {
  const chapterOf = (ledger, content = AVAIN) => ({ id: 'ch-1', title: 'Avain', content, ledger });
  const META = { text: AVAIN, codex: CODEX, model: 'deepseek-v4.1-flash', logId: 'log-7', now: NOW, deps: DEPS };
  const DRAFTS = [
    draft('fact', 'Marketta Lind', AGE, 'Marketta on 71-vuotias.'),
    draft('fact', 'Marketta Lind', EYES, 'Marketalla on harmaat silmät.'),
    draft('promise', 'Pekka', PROMISE, 'Pekka lupaa, ettei kerro mökin myynnistä kenellekään, ei edes Annalle.'),
    draft('fact', 'matka', DISTANCE, 'Varissaareen on satamasta neljä kilometriä.')
  ];

  test('every draft becomes a proposal with its place, its model and its link; an old file needs no ledger field', () => {
    const result = addProposals(chapterOf(undefined), DRAFTS, META);
    expect(result).toMatchObject({ added: 4, skipped: 0, unlocated: 0 });
    expect(result.ledger.map(entry => entry.status)).toEqual(['proposed', 'proposed', 'proposed', 'proposed']);
    expect(result.ledger.map(entry => entry.subjectId)).toEqual(['cx-marketta', 'cx-marketta', 'cx-pekka', null]);
    expect(result.ledger[3].subject).toBe('matka');
    for (const entry of result.ledger) {
      expect(entry).toMatchObject({ source: 'model', model: 'deepseek-v4.1-flash', logId: 'log-7', createdAt: NOW, located: true });
      expect(AVAIN.slice(entry.from, entry.to)).toBe(entry.quote);
    }
  });

  test('a second run proposes nothing that is in the list, whatever its status, and words its sentence as it likes', () => {
    const first = addProposals(chapterOf([]), DRAFTS, META).ledger;
    const decided = reject(confirm(first, first[0].id, LATER), first[1].id, LATER);
    const again = [
      draft('fact', 'Marketta', AGE, 'Marketta täytti keväällä seitsemänkymmentäyksi vuotta.'),
      { ...draft('fact', 'Marketta Lind', EYES, 'Marketan silmät ovat harmaat.'), quote: EYES.toUpperCase() },
      draft('time', 'Pekka Aaltonen', 'tiistaiaamuna vähän ennen puolta kymmentä', 'Pekka tuli tiistaiaamuna vähän ennen puolta kymmentä.')
    ];
    const result = addProposals(chapterOf(decided), again, META);
    expect(result).toMatchObject({ added: 1, skipped: 2 });
    expect(result.ledger).toHaveLength(5);
    expect(result.ledger[4]).toMatchObject({ kind: 'time', status: 'proposed', subjectId: 'cx-pekka' });
    expect(result.ledger.slice(0, 2).map(entry => entry.status)).toEqual(['confirmed', 'rejected']);
  });

  test('within one run two things said of one quote are two entries, under one kind or two; the same thing twice is one', () => {
    const both = [
      draft('fact', 'Marketta Lind', AGE, 'Marketta on 71-vuotias.'),
      draft('time', 'Marketta Lind', AGE, 'Marketan syntymäpäivä on keväällä.'),
      draft('fact', 'Marketta Lind', AGE, 'Marketta täytti vuosia keväällä.'),
      draft('fact', 'Marketta Lind', AGE, 'Marketta on 71-vuotias.')
    ];
    const result = addProposals(chapterOf([]), both, META);
    expect(result).toMatchObject({ added: 3, skipped: 1 });
    expect(result.ledger.map(entry => entry.kind)).toEqual(['fact', 'time', 'fact']);
  });

  test('a recorded quote is not proposed again under another of Tapahtuma, Tila and Fakta; an Aika or a Lupaus on it is another entry', () => {
    // Contract P4 as amended in A4. Seen with the real model on the test book (28 Nov 2026): every re-run
    // filed a recorded quote under another of the three (Tila after Fakta, Fakta after Tila, Tapahtuma after
    // Tila). The author may have changed the kind in Muokkaa: the entry is then what it is now
    const first = addProposals(chapterOf([]), [draft('state', 'Marketta', AGE, 'Marketta on täyttänyt 71.')], META).ledger;
    const rekinded = editEntry(first, first[0].id, { kind: 'event' }, { text: AVAIN, deps: DEPS });
    const again = [
      draft('event', 'Marketta', AGE, 'Marketta täytti 71.'),
      draft('fact', 'Marketta Lind', AGE, 'Marketta on 71-vuotias.'),
      draft('state', 'Marketta Lind', AGE, 'Marketta on 71.'),
      draft('time', 'Marketta Lind', AGE, 'Marketan syntymäpäivä on keväällä.'),
      draft('fact', 'Marketta Lind', EYES, 'Marketalla on harmaat silmät.')
    ];
    const result = addProposals(chapterOf(rekinded), again, META);
    expect(result).toMatchObject({ added: 2, skipped: 3 });
    expect(result.ledger.map(entry => [entry.kind, entry.quote])).toEqual([['event', AGE], ['time', AGE], ['fact', EYES]]);
    // Whatever the entry's status: rejected under one of the three, the quote does not come back under another
    for (const decide of [list => confirm(list, list[0].id, LATER), list => reject(list, list[0].id, LATER)]) {
      const list = decide(first);
      for (const kind of ['event', 'state', 'fact']) {
        expect(addProposals(chapterOf(list), [draft(kind, 'Marketta', AGE, 'Marketta on 71.')], META)).toMatchObject({ added: 0, skipped: 1 });
      }
    }
    // An Aika that was rejected does not come back as an Aika, and hides nothing of the three
    const timed = addProposals(chapterOf([]), [draft('time', 'Marketta Lind', AGE, 'Marketan syntymäpäivä on keväällä.')], META).ledger;
    const rejected = reject(timed, timed[0].id, LATER);
    const later = [
      draft('time', 'Marketta', AGE, 'Syntymäpäivä on keväällä.'),
      draft('fact', 'Marketta', AGE, 'Marketta on 71.'),
      draft('promise', 'Marketta', AGE, 'Marketta lupaa täyttää 72.')
    ];
    const afterwards = addProposals(chapterOf(rejected), later, META);
    expect(afterwards).toMatchObject({ added: 2, skipped: 1 });
    expect(afterwards.ledger.slice(1).map(entry => entry.kind)).toEqual(['fact', 'promise']);
  });

  test('within one run two drafts on one quote stand when their kind or their sentence differs, also inside the three', () => {
    const both = [
      draft('state', 'Marketta', AGE, 'Marketta on juuri täyttänyt vuosia.'),
      draft('fact', 'Marketta', AGE, 'Marketta on 71-vuotias.'),
      draft('fact', 'Marketta', AGE, 'Marketta on 71-vuotias.')
    ];
    const result = addProposals(chapterOf([]), both, META);
    expect(result).toMatchObject({ added: 2, skipped: 1 });
    expect(result.ledger.map(entry => entry.kind)).toEqual(['state', 'fact']);
  });

  describe('a second run gives the same thing with a quote that begins or ends elsewhere', () => {
    // As seen with the real model on the test book (28 Nov 2026): five of ten proposals of two re-runs
    const WHOLE = `${AGE}, mutta ${EYES}`;
    const recorded = () => addProposals(chapterOf([]), [
      draft('fact', 'Marketta Lind', WHOLE, 'Marketta täytti keväällä 71, ja hänen silmänsä ovat harmaat.'),
      draft('promise', 'Pekka', PROMISE, 'Pekka lupaa, ettei kerro kenellekään.')
    ], META).ledger;

    test('a shorter quote inside an entry of its kind is not proposed, whatever the entry\'s status', () => {
      const shorter = [draft('fact', 'Marketta', AGE, 'Marketta täytti keväällä seitsemänkymmentäyksi.')];
      for (const decide of [list => list, list => confirm(list, list[0].id, LATER), list => reject(list, list[0].id, LATER)]) {
        const list = decide(recorded());
        const result = addProposals(chapterOf(list), shorter, META);
        expect(result).toMatchObject({ added: 0, skipped: 1 });
        expect(result.ledger).toEqual(list);
      }
    });

    test('a quote without the dash that opens the line, or without the last full stop, is the same quote', () => {
      const bare = PROMISE.replace(/^– /, '').replace(/\.$/, '');
      expect(bare).toBe('En kerro kenellekään, Pekka sanoi. – En edes Annalle');
      expect(addProposals(chapterOf(recorded()), [draft('promise', 'Pekka Aaltonen', bare, 'Pekka lupaa vaieta.')], META)).toMatchObject({ added: 0, skipped: 1 });
      // Also when neither has a place: the words decide
      const lost = recorded().map(entry => ({ ...entry, from: null, to: null, located: false }));
      const loose = { kind: 'promise', subject: 'Pekka', quote: bare, text: 'Pekka lupaa vaieta.', from: null, to: null, located: false };
      expect(addProposals(chapterOf(lost, 'Toinen teksti.'), [loose], { ...META, text: 'Toinen teksti.' })).toMatchObject({ added: 0, skipped: 1 });
    });

    test('a quote that two entries of its kind cover between them is not proposed', () => {
      const halves = addProposals(chapterOf([]), [
        draft('promise', 'Pekka', '– En kerro kenellekään, Pekka sanoi.', 'Pekka lupaa, ettei kerro kenellekään.'),
        draft('promise', 'Pekka', '– En edes Annalle.', 'Pekka lupaa, ettei kerro Annalle.')
      ], META).ledger;
      expect(addProposals(chapterOf(halves), [draft('promise', 'Pekka', PROMISE, 'Pekka lupaa vaieta, myös Annalle.')], META)).toMatchObject({ added: 0, skipped: 1 });
    });

    describe('a longer quote that holds an entry a model proposed earlier', () => {
      // As seen with the real model (28 Nov 2026): the confirmed quote and two words more, the confirmed
      // promise with the sentence before it, "Pekka otti avaimen." with the sentence after it
      const LAST = '– En edes Annalle.';
      const narrow = () => addProposals(chapterOf([]), [
        draft('fact', 'Marketta', AGE, 'Marketta on 71-vuotias.'),
        draft('promise', 'Pekka Aaltonen', LAST, 'Pekka lupaa, ettei kerro Annalle.')
      ], META).ledger;

      test('of its kind and about the same subject: not proposed, whatever the entry\'s status', () => {
        const longer = [
          draft('fact', 'Marketta Lind', WHOLE, 'Marketta täytti keväällä seitsemänkymmentäyksi.'),
          draft('promise', 'Pekka', PROMISE, 'Pekka lupaa, ettei kerro kenellekään, ei edes Annalle.')
        ];
        const decisions = [
          list => list,
          list => confirmAll(list, LATER),
          list => reject(reject(list, list[0].id, LATER), list[1].id, LATER)
        ];
        for (const decide of decisions) {
          const list = decide(narrow());
          const result = addProposals(chapterOf(list), longer, META);
          expect(result).toMatchObject({ added: 0, skipped: 2 });
          expect(result.ledger).toEqual(list);
        }
      });

      test('the four seen on the test book are not proposed, and what the run found beside them is', () => {
        const BOOK = [
          'Hän oli täyttänyt keväällä seitsemänkymmentäyksi, mutta harmaat silmät olivat yhtä terävät kuin silloin, kun hän oli seissyt Kuurannan apteekin tiskin takana.',
          '',
          '– Se ei kuulu vielä kenellekään. Paperit tehdään lokakuussa. Kukaan muu ei tiedä, vain sinä, ja niin sen pitää pysyäkin, kunnes kaupat on tehty.',
          '',
          'Pekka otti avaimen. Se oli painavampi kuin miltä näytti, ja nauha tuntui sormissa kuluneelta kuin vanhan kirjan selkä.',
          '',
          '– Minulla on huomenna työmaa Lehtolassa, hän sanoi. – Käyn saaressa torstaina. Palaan torstaina illalla ja tuon kirjeet suoraan tänne.'
        ].join('\n');
        const meta = { ...META, text: BOOK };
        const KEPT = 'Kukaan muu ei tiedä, vain sinä, ja niin sen pitää pysyäkin, kunnes kaupat on tehty.';
        const BACK = 'Palaan torstaina illalla ja tuon kirjeet suoraan tänne.';
        // The author's own promise on words that reach over two sentences, then the first run, all confirmed
        const HAND = 'hän sanoi. – Käyn saaressa torstaina. Palaan torstaina illalla';
        const own = addEntry(chapterOf([], BOOK), { kind: 'promise', subject: 'Pekka', text: 'Pekka lupaa käydä saaressa torstaina.', quote: HAND, ...at(BOOK, HAND) }, { codex: CODEX, now: NOW, deps: DEPS }).ledger;
        const first = addProposals(chapterOf(own, BOOK), [
          draft('fact', 'Marketta Lind', 'Hän oli täyttänyt keväällä seitsemänkymmentäyksi, mutta harmaat silmät olivat yhtä terävät', 'Marketta täytti keväällä seitsemänkymmentäyksi ja hänen silmänsä ovat harmaat.', BOOK),
          draft('promise', 'Marketta Lind', KEPT, 'Marketta lupaa, että mökin myynnistä tietää vain Pekka, kunnes kaupat on tehty.', BOOK),
          draft('state', 'Pekka Aaltonen', 'Pekka otti avaimen.', 'Pekka otti merimiesarkun avaimen itselleen.', BOOK),
          draft('promise', 'Pekka', BACK, 'Pekka lupaa Marketalle palata torstaina illalla ja tuoda kirjeet.', BOOK)
        ], meta);
        expect(first).toMatchObject({ added: 4, skipped: 0 });
        const list = confirmAll(first.ledger, LATER);

        const again = addProposals(chapterOf(list, BOOK), [
          draft('fact', 'Marketta Lind', 'Hän oli täyttänyt keväällä seitsemänkymmentäyksi, mutta harmaat silmät olivat yhtä terävät kuin silloin', 'Marketta täytti keväällä seitsemänkymmentäyksi ja hänen silmänsä ovat harmaat.', BOOK),
          draft('promise', 'Marketta Lind', `Paperit tehdään lokakuussa. ${KEPT}`, 'Marketta lupaa, että paperit tehdään lokakuussa ja että vain Pekka tietää asiasta.', BOOK),
          draft('state', 'Pekka Aaltonen', 'Pekka otti avaimen. Se oli painavampi kuin miltä näytti, ja nauha tuntui sormissa kuluneelta kuin vanhan kirjan selkä.', 'Pekalla on Ilmarin merimiesarkun avain.', BOOK),
          draft('promise', 'Pekka', `Käyn saaressa torstaina. ${BACK}`, 'Pekka lupaa käydä saaressa torstaina ja tuoda kirjeet torstai-iltana.', BOOK),
          draft('time', 'Marketta Lind', 'Paperit tehdään lokakuussa.', 'Mökkikaupan paperit tehdään lokakuussa.', BOOK)
        ], meta);
        expect(again).toMatchObject({ added: 1, skipped: 4 });
        expect(again.ledger).toHaveLength(6);
        expect(again.ledger[5]).toMatchObject({ kind: 'time', quote: 'Paperit tehdään lokakuussa.', status: 'proposed' });
        // Avoimet lupaukset has each promise once
        expect(confirmAll(again.ledger, LATER).filter(entry => entry.kind === 'promise')).toHaveLength(3);
      });

      test('about someone else, or of another kind: proposed, it may say something new', () => {
        const about = draft('promise', 'Anna', PROMISE, 'Annalle ei kerrota mökin myynnistä.');
        const kind = draft('event', 'Pekka', PROMISE, 'Pekka sanoo, ettei kerro kenellekään.');
        const result = addProposals(chapterOf(narrow()), [about, kind], META);
        expect(result).toMatchObject({ added: 2, skipped: 0 });
        expect(result.ledger.slice(2).map(entry => [entry.kind, entry.subjectId])).toEqual([['promise', 'cx-anna'], ['event', 'cx-pekka']]);
      });

      test('the same subject is the same Tarinakansio entry, and where a link is missing the same name as written', () => {
        // Nothing in Tarinakansio is called "matka": the name decides, whatever its case and spacing
        const LINE = 'Varissaareen on satamasta neljä kilometriä, ei sinne uimalla mennä.';
        const list = addProposals(chapterOf([]), [draft('fact', 'matka', DISTANCE, 'Saareen on neljä kilometriä.')], META).ledger;
        expect(list[0].subjectId).toBeNull();
        expect(addProposals(chapterOf(list), [draft('fact', '  Matka ', LINE, 'Varissaareen on satamasta neljä kilometriä.')], META)).toMatchObject({ added: 0, skipped: 1 });
        expect(addProposals(chapterOf(list), [draft('fact', 'satama', LINE, 'Satamasta on saareen neljä kilometriä.')], META)).toMatchObject({ added: 1, skipped: 0 });
        // The name got its Tarinakansio entry after the first run: one of the two has the link, the name is the same
        const folder = CODEX.concat([{ id: 'cx-matka', type: 'muu', name: 'matka', aliases: [], exclude: [], description: 'Matka saareen.', state: 'mentioned' }]);
        expect(linkSubject('matka', folder)).toBe('cx-matka');
        const linked = addProposals(chapterOf(list), [draft('fact', 'matka', LINE, 'Saareen on neljä kilometriä.')], { ...META, codex: folder });
        expect(linked).toMatchObject({ added: 0, skipped: 1 });
        // Two links say who: another entry than the earlier one's is someone else, whatever the names
        const other = list.map(entry => ({ ...entry, subjectId: 'cx-varissaari' }));
        expect(addProposals(chapterOf(other), [draft('fact', 'matka', LINE, 'Saareen on neljä kilometriä.')], { ...META, codex: folder })).toMatchObject({ added: 1, skipped: 0 });
        // An entry without a name is about nobody that can be compared
        const nameless = list.map(entry => ({ ...entry, subject: '' }));
        expect(addProposals(chapterOf(nameless), [draft('fact', '', LINE, 'Saareen on neljä kilometriä.')], META)).toMatchObject({ added: 1, skipped: 0 });
      });

      test('a quote that only overlaps the earlier one, neither inside the other, is proposed', () => {
        const list = addProposals(chapterOf([]), [draft('promise', 'Pekka', '– En kerro kenellekään, Pekka sanoi.', 'Pekka lupaa, ettei kerro kenellekään.')], META).ledger;
        const across = draft('promise', 'Pekka', 'Pekka sanoi. – En edes Annalle.', 'Pekka lupaa, ettei kerro Annalle.');
        expect(addProposals(chapterOf(list), [across], META)).toMatchObject({ added: 1, skipped: 0 });
      });

      test('the place decides, not the words: an entry on the same words elsewhere in the chapter hides nothing', () => {
        const TWICE = 'Kello oli puoli kymmenen, kun Pekka tuli.\n\nMarketta katsoi kelloa. Kello oli puoli kymmenen, kun Pekka lähti.';
        const meta = { ...META, text: TWICE };
        const second = TWICE.lastIndexOf('puoli kymmenen');
        const time = { kind: 'time', subject: 'Pekka', text: 'Pekka lähti puoli kymmeneltä.', quote: 'puoli kymmenen', from: second, to: second + 14, located: true };
        const list = addProposals(chapterOf([], TWICE), [time], meta).ledger;
        expect(TWICE.slice(list[0].from, list[0].to)).toBe('puoli kymmenen');

        const came = draft('time', 'Pekka', 'Kello oli puoli kymmenen, kun Pekka tuli', 'Pekka tuli puoli kymmeneltä.', TWICE);
        expect(came.from).toBe(0);
        expect(addProposals(chapterOf(list, TWICE), [came], meta)).toMatchObject({ added: 1, skipped: 0 });
        const leftQuote = 'Kello oli puoli kymmenen, kun Pekka lähti';
        const left = { kind: 'time', subject: 'Pekka', text: 'Pekka lähti puoli kymmeneltä.', quote: leftQuote, from: TWICE.lastIndexOf(leftQuote), to: TWICE.lastIndexOf(leftQuote) + leftQuote.length, located: true };
        expect(addProposals(chapterOf(list, TWICE), [left], meta)).toMatchObject({ added: 0, skipped: 1 });
      });

      test('an entry that has lost its place hides only its own quote', () => {
        const lost = narrow().map(entry => ({ ...entry, from: null, to: null, located: false }));
        const result = addProposals(chapterOf(lost), [draft('fact', 'Marketta Lind', WHOLE, 'Marketta täytti keväällä 71.'), draft('fact', 'Marketta', AGE, 'Marketta on 71.')], META);
        expect(result).toMatchObject({ added: 1, skipped: 1 });
        expect(result.ledger[2].quote).toBe(WHOLE);
      });

      test('the first run after the author\'s own entries loses nothing: a model\'s wider quote over a hand-made entry is proposed', () => {
        // Seen three times of three: the author recorded the eyes by hand, the model's wider quote holds the age too
        const own = addEntry(chapterOf([]), { kind: 'fact', subject: 'Marketta', text: 'Marketalla on harmaat silmät.', quote: EYES, ...at(AVAIN, EYES) }, { codex: CODEX, now: NOW, deps: DEPS }).ledger;
        const wider = draft('fact', 'Marketta Lind', WHOLE, 'Marketta täytti keväällä 71, ja hänen silmänsä ovat harmaat.');
        const first = addProposals(chapterOf(own), [wider], META);
        expect(first).toMatchObject({ added: 1, skipped: 0 });
        // A later run's still longer quote holds the model's own proposal: that one the list has
        const both = `Marketta Lind odotti kuistilla keppiinsä nojaten. ${WHOLE}`;
        const again = draft('fact', 'Marketta', both, 'Marketta on 71, ja hänen silmänsä ovat harmaat.');
        expect(again.from).toBeGreaterThan(0);
        expect(addProposals(chapterOf(first.ledger), [again], META)).toMatchObject({ added: 0, skipped: 1 });
      });

      test('the text changed during the run: the longer quote is compared where it stands now', () => {
        const insert = 'Oli syyskuu.\n\n';
        const now = insert + AVAIN;
        const list = narrow().map(entry => ({ ...entry, from: entry.from + insert.length, to: entry.to + insert.length }));
        const drafts = [draft('fact', 'Marketta', WHOLE, 'Marketta on 71.'), draft('fact', 'matka', DISTANCE, 'Saareen on neljä kilometriä.')];
        const result = addProposals(chapterOf(list, now), drafts, META);
        expect(result).toMatchObject({ added: 1, skipped: 1 });
        expect(now.slice(result.ledger[2].from, result.ledger[2].to)).toBe(DISTANCE);
      });
    });

    test('the same passage under another kind is another entry', () => {
      const timed = draft('time', 'Marketta Lind', AGE, 'Marketan syntymäpäivä on keväällä.');
      expect(addProposals(chapterOf(recorded()), [timed], META)).toMatchObject({ added: 1, skipped: 0 });
    });

    test('an entry the author made by hand hides only its own quote: what a model finds inside a hand-picked passage is proposed', () => {
      // The author recorded one fact on the whole sentence; the model finds the age and the eyes in it
      const own = addEntry(chapterOf([]), { kind: 'fact', subject: 'Marketta', text: 'Marketta on terävä.', quote: WHOLE, ...at(AVAIN, WHOLE) }, { codex: CODEX, now: NOW, deps: DEPS }).ledger;
      const found = [draft('fact', 'Marketta Lind', AGE, 'Marketta on 71-vuotias.'), draft('fact', 'Marketta Lind', EYES, 'Marketalla on harmaat silmät.')];
      expect(addProposals(chapterOf(own), found, META)).toMatchObject({ added: 2, skipped: 0 });
      // The very quote of the author's entry, under its kind, is in the list already
      expect(addProposals(chapterOf(own), [draft('fact', 'Marketta Lind', WHOLE, 'Marketta on 71 ja teräväsilmäinen.')], META)).toMatchObject({ added: 0, skipped: 1 });
    });

    test('the text changed during the run: the draft is compared where it stands now', () => {
      const insert = 'Oli syyskuu.\n\n';
      const now = insert + AVAIN;
      const list = recorded().map(entry => ({ ...entry, from: entry.from + insert.length, to: entry.to + insert.length }));
      const result = addProposals(chapterOf(list, now), [draft('fact', 'Marketta', AGE, 'Marketta on 71.'), draft('fact', 'matka', DISTANCE, 'Saareen on neljä kilometriä.')], META);
      expect(result).toMatchObject({ added: 1, skipped: 1 });
      expect(now.slice(result.ledger[2].from, result.ledger[2].to)).toBe(DISTANCE);
    });
  });

  test('nothing new gives the list as it stands, re-anchored, and no write is needed', () => {
    const first = addProposals(chapterOf([]), DRAFTS, META).ledger;
    const result = addProposals(chapterOf(first), DRAFTS, META);
    expect(result).toMatchObject({ added: 0, skipped: 4, unlocated: 0 });
    expect(result.ledger).toEqual(first);
  });

  test('a draft whose quote was not found is kept as a proposal without a place, and cannot be confirmed', () => {
    const loose = { kind: 'state', subject: 'Anna', quote: 'Anna tiesi jo mökin myynnistä', text: 'Anna tietää mökin myynnistä.', from: null, to: null, located: false };
    const result = addProposals(chapterOf([]), [loose], META);
    expect(result).toMatchObject({ added: 1, unlocated: 1 });
    expect(result.ledger[0]).toMatchObject({ status: 'proposed', located: false, from: null, to: null, subjectId: 'cx-anna' });
    expect(confirm(result.ledger, result.ledger[0].id, LATER)).toBe(result.ledger);
  });

  test('a draft without a quote, without a sentence or of another kind is no entry', () => {
    const result = addProposals(chapterOf([]), [
      { kind: 'fact', subject: 'Pekka', quote: '', text: 'Pekka on kirvesmies.' },
      { kind: 'fact', subject: 'Pekka', quote: AGE, text: '  ', ...at(AVAIN, AGE), located: true },
      { kind: 'huhu', subject: 'Pekka', quote: AGE, text: 'Huhu.', ...at(AVAIN, AGE), located: true },
      null
    ], META);
    expect(result).toMatchObject({ added: 0, skipped: 0 });
    expect(result.ledger).toEqual([]);
  });

  test('the author typed while the run was going on: the drafts land on the text as it is now', () => {
    const insert = 'Oli syyskuu, ja satoi.\n\n';
    const pos = AVAIN.indexOf('Marketta Lind odotti');
    const now = AVAIN.slice(0, pos) + insert + AVAIN.slice(pos);
    const result = addProposals(chapterOf([], now), DRAFTS, META);
    expect(result).toMatchObject({ added: 4, unlocated: 0 });
    for (const entry of result.ledger) expect(now.slice(entry.from, entry.to)).toBe(entry.quote);

    // And a passage rewritten during the run leaves its draft without a place
    const rewritten = AVAIN.replace(EYES, 'siniset silmät olivat yhtä terävät kuin ennen');
    const other = addProposals(chapterOf([], rewritten), DRAFTS, META);
    expect(other).toMatchObject({ added: 4, unlocated: 1 });
    expect(other.ledger[1]).toMatchObject({ quote: EYES, located: false, status: 'proposed' });
  });

  test('the list stays under its limit: the oldest rejected entries make room', () => {
    const old = Array.from({ length: LEDGER.MAX_PER_CHAPTER }, (_unused, index) => createEntry(
      { kind: 'fact', text: `Vanha ${index}.`, quote: `ei tekstissä ${index}`, located: false },
      { id: `old-${index}`, status: index < 2 ? 'rejected' : 'proposed', now: `2026-10-${String(1 + (index % 28)).padStart(2, '0')}T00:00:00.000Z` }
    ));
    const result = addProposals(chapterOf(old), DRAFTS.slice(0, 2), META);
    expect(result.added).toBe(2);
    expect(result.ledger).toHaveLength(LEDGER.MAX_PER_CHAPTER);
    expect(result.ledger.some(entry => entry.status === 'rejected')).toBe(false);
    expect(result.ledger.filter(entry => entry.model === 'deepseek-v4.1-flash')).toHaveLength(2);
  });
});

describe('addEntry: an entry made by hand', () => {
  const chapter = { id: 'ch-1', content: AVAIN };

  test('Kirjaa valinta…: the selection is the quote, the entry is confirmed and linked', () => {
    const made = addEntry(chapter, { kind: 'fact', subject: 'Marketta', text: 'Marketalla on harmaat silmät.', quote: EYES, ...at(AVAIN, EYES) }, { codex: CODEX, now: NOW, deps: DEPS });
    expect(made.reason).toBeNull();
    expect(made.entry).toMatchObject({
      kind: 'fact', subject: 'Marketta', subjectId: 'cx-marketta', quote: EYES, ...at(AVAIN, EYES), located: true,
      status: 'confirmed', statusAt: NOW, source: 'author', model: null
    });
    expect(made.ledger).toEqual([made.entry]);
  });

  test('a typed quote is looked for in the text; the link the author chose, or chose to leave out, is kept', () => {
    const made = addEntry(chapter, { kind: 'promise', subject: 'Pekka', subjectId: null, text: 'Pekka lupaa vaieta.', quote: `"${PROMISE}"` }, { codex: CODEX, deps: DEPS });
    expect(made.entry).toMatchObject({ quote: PROMISE, ...at(AVAIN, PROMISE), located: true, subjectId: null, status: 'confirmed' });
    expect(addEntry(chapter, { kind: 'fact', subject: 'Täti', subjectId: 'cx-marketta', text: 'Täti on Marketta.' }, { codex: CODEX }).entry.subjectId).toBe('cx-marketta');
  });

  test('Uusi kirjaus… without a quote makes the author\'s own statement', () => {
    const made = addEntry(chapter, { kind: 'fact', subject: 'Tiira', text: 'Riston vene on puuvene.' }, { codex: CODEX, now: NOW });
    expect(made.entry).toMatchObject({ quote: '', located: false, from: null, to: null, status: 'confirmed', subjectId: null });
  });

  test('a range that no longer reads the quote is not trusted: the words decide', () => {
    const made = addEntry(chapter, { kind: 'fact', text: 'Ikä.', quote: AGE, from: 0, to: AGE.length }, { deps: DEPS });
    expect(made.entry).toMatchObject({ ...at(AVAIN, AGE), located: true });
  });

  test('refused with its reason: no sentence, a quote that is not in the text, a quote that is a whole passage', () => {
    expect(addEntry(chapter, { kind: 'fact', text: '  ', quote: AGE }, { deps: DEPS })).toMatchObject({ entry: null, reason: 'text', ledger: [] });
    expect(addEntry(chapter, { kind: 'fact', text: 'Ikä.', quote: 'tätä ei tekstissä ole' }, { deps: DEPS })).toMatchObject({ entry: null, reason: 'quote' });
    expect(addEntry(chapter, { kind: 'fact', text: 'Pitkä.', quote: 'a'.repeat(LEDGER.QUOTE_MAX_CHARS + 1) }, { deps: DEPS })).toMatchObject({ entry: null, reason: 'long' });
  });

  test('the entry joins the list that is there', () => {
    const before = [stored('k-1', 'fact', AGE)];
    const made = addEntry({ ...chapter, ledger: before }, { kind: 'time', text: 'Tiistaiaamu.', quote: 'tiistaiaamuna', ...at(AVAIN, 'tiistaiaamuna') }, { deps: DEPS });
    expect(made.ledger.map(entry => entry.kind)).toEqual(['fact', 'time']);
    expect(before).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// A small book: three chapters, one of them under a part, one protected
// ---------------------------------------------------------------------------

const KIRJASTO = 'Kuurannan kirjasto sulkeutui keskiviikkoisin kuudelta. Anna Virta oli kaksikymmentäyhdeksän. – Kahteen mennessä. Lupaan.';
const SAARI = 'Tiira irtosi Kuurannan laiturista torstaiaamuna tasan kahdeksalta. Annan vihreät silmät kapenivat.';

function book() {
  const entry = (id, kind, subject, subjectId, quote, source, status = 'confirmed', extra = {}) => createEntry(
    { kind, subject, subjectId, text: `${subject}: ${id}.`, quote, ...at(source, quote), ...extra }, { id, status, now: NOW });
  return {
    title: 'Testikirja',
    codex: CODEX,
    structure: [
      { id: 'osa-1', type: 'folder', title: 'Ensimmäinen osa', content: '', children: [
        { id: 'ch-1', title: 'Avain', content: AVAIN, status: 'final', ledger: [
          entry('a-age', 'fact', 'Marketta Lind', 'cx-marketta', AGE, AVAIN),
          entry('a-eyes', 'fact', 'Marketta Lind', 'cx-marketta', EYES, AVAIN),
          entry('a-time', 'time', 'Pekka Aaltonen', 'cx-pekka', 'tiistaiaamuna vähän ennen puolta kymmentä', AVAIN),
          entry('a-promise', 'promise', 'Pekka Aaltonen', 'cx-pekka', PROMISE, AVAIN),
          entry('a-proposed', 'fact', 'Varissaari', 'cx-varissaari', DISTANCE, AVAIN, 'proposed'),
          entry('a-rejected', 'state', 'Marketta Lind', 'cx-marketta', 'Marketta Lind odotti kuistilla', AVAIN, 'rejected')
        ] }
      ] },
      { id: 'ch-2', title: 'Kirjasto', content: KIRJASTO, status: 'draft', ledger: [
        entry('b-time', 'time', 'Kuurannan kirjasto', null, 'Kuurannan kirjasto sulkeutui keskiviikkoisin kuudelta', KIRJASTO),
        entry('b-age', 'fact', 'Anna Virta', 'cx-anna', 'Anna Virta oli kaksikymmentäyhdeksän', KIRJASTO),
        entry('b-promise', 'promise', 'Pekka', 'cx-pekka', '– Kahteen mennessä. Lupaan.', KIRJASTO, 'confirmed', { resolved: true, resolvedIn: 'ch-3' })
      ] },
      { id: 'ch-salainen', title: 'Päiväkirja', content: 'Salainen teksti. Marketta itki.', noAI: true, ledger: [
        entry('s-state', 'state', 'Marketta Lind', 'cx-marketta', 'Marketta itki', 'Salainen teksti. Marketta itki.'),
        entry('s-promise', 'promise', 'Marketta Lind', 'cx-marketta', 'Salainen teksti', 'Salainen teksti. Marketta itki.')
      ] },
      { id: 'ch-3', title: 'Varissaari', content: SAARI, status: 'final', ledger: [
        entry('c-boat', 'fact', 'Tiira', null, 'Tiira irtosi Kuurannan laiturista', SAARI),
        entry('c-eyes', 'fact', 'Anna Virta', 'cx-anna', 'Annan vihreät silmät kapenivat', SAARI, 'proposed')
      ] },
      { id: 'ch-4', title: '', content: 'Torstai-iltana Marketta odotti. Tiiran moottori sammui.' }
    ]
  };
}

describe('the lists of the panel', () => {
  test('the chapters are numbered in reading order, under a part too; a part without text is not a chapter', () => {
    const rows = numberedChapters(book());
    expect(rows.map(row => [row.id, row.number])).toEqual([['ch-1', 1], ['ch-2', 2], ['ch-salainen', 3], ['ch-3', 4], ['ch-4', 5]]);
    expect(chapterLabel(rows[1])).toBe('Luku 2: Kirjasto');
    expect(chapterLabel(rows[4])).toBe('Luku 5');
    expect(numberedChapters({})).toEqual([]);
  });

  test('groupByKind: one group per kind in the fixed order, each in reading order, rejected only when asked', () => {
    const entries = normalizeLedger(book().structure[0].children[0].ledger);
    const groups = groupByKind(entries);
    expect(groups.map(group => [group.kind, group.label, group.items.map(entry => entry.id)])).toEqual([
      ['fact', 'Faktat', ['a-age', 'a-eyes', 'a-proposed']],
      ['time', 'Ajat', ['a-time']],
      ['promise', 'Lupaukset', ['a-promise']]
    ]);
    expect(groupByKind(entries, { rejected: true }).map(group => group.kind)).toEqual(['state', 'fact', 'time', 'promise']);
    expect(groupByKind(undefined)).toEqual([]);
    // An entry without a place comes after those that have one
    const lost = entries.map(entry => (entry.id === 'a-age' ? { ...entry, located: false, from: null, to: null } : entry));
    expect(groupByKind(lost)[0].items.map(entry => entry.id)).toEqual(['a-eyes', 'a-proposed', 'a-age']);
  });

  test('Koko kirja: every chapter that has entries, in reading order', () => {
    const rows = bookLedger(book());
    expect(rows.map(row => [row.label, row.entries.length])).toEqual([
      ['Luku 1: Avain', 5], ['Luku 2: Kirjasto', 3], ['Luku 3: Päiväkirja', 2], ['Luku 4: Varissaari', 2]
    ]);
    expect(bookLedger(book(), { rejected: true })[0].entries).toHaveLength(6);
    expect(bookLedger({ structure: [{ id: 'x', title: 'Vanha luku', content: 'Teksti.' }] })).toEqual([]);
  });

  test('Avoimet lupaukset: every confirmed promise that is not marked Lunastettu, with its chapter', () => {
    const open = openPromises(book());
    expect(open.map(row => [row.entry.id, row.label])).toEqual([['a-promise', 'Luku 1: Avain'], ['s-promise', 'Luku 3: Päiväkirja']]);
    expect(openPromises(book(), { newestFirst: true }).map(row => row.entry.id)).toEqual(['s-promise', 'a-promise']);
    expect(openPromises(book(), { newestFirst: true, limit: 1 }).map(row => row.entry.id)).toEqual(['s-promise']);
    // What goes into a request never comes from a chapter marked Ei tekoälylle
    expect(openPromises(book(), { forModel: true }).map(row => row.entry.id)).toEqual(['a-promise']);
  });

  test('the reminder: a chapter marked Valmis that has no confirmed entry', () => {
    const project = book();
    expect(needsReminder(project.structure[0].children[0])).toBe(false);
    expect(needsReminder({ id: 'x', status: 'final' })).toBe(true);
    expect(needsReminder({ id: 'x', status: 'final', ledger: [createEntry({ kind: 'fact', text: 'Ehdotus.', quote: 'q', from: 0, to: 1 }, { now: NOW })] })).toBe(true);
    expect(needsReminder({ id: 'x', status: 'draft' })).toBe(false);
    expect(needsReminder(project.structure[1])).toBe(false);
  });
});

describe('what a model is told (for stage P5)', () => {
  test('stateBefore: the latest confirmed Tila and Fakta of the named subjects in earlier chapters, three per subject at most', () => {
    const rows = stateBefore(book(), 'ch-4', ['cx-marketta', 'cx-anna']);
    // Newest first; the protected chapter's entry, the proposal and the rejected one are not there
    expect(rows.map(row => [row.entry.id, row.number])).toEqual([['b-age', 2], ['a-eyes', 1], ['a-age', 1]]);
    expect(stateBefore(book(), 'ch-2', new Set(['cx-marketta'])).map(row => row.entry.id)).toEqual(['a-eyes', 'a-age']);
    expect(stateBefore(book(), 'ch-1', ['cx-marketta'])).toEqual([]);
    expect(stateBefore(book(), 'ei-ole', ['cx-marketta'])).toEqual([]);
    expect(stateBefore(book(), 'ch-4', ['cx-marketta'], { perSubject: 1 }).map(row => row.entry.id)).toEqual(['a-eyes']);
    expect(stateBefore(book(), 'ch-4', [])).toEqual([]);
  });

  test('formatEntryLine: tunnus | luku | laji | kuka tai mikä | kirjaus | lainaus', () => {
    const entry = createEntry({ kind: 'fact', subject: 'Marketta Lind', text: 'Marketta on 71-vuotias; hän täytti vuosia keväällä.', quote: AGE, ...at(AVAIN, AGE) }, { now: NOW });
    expect(formatEntryLine({ key: 'K5', number: 1, entry }))
      .toBe('K5 | Luku 1 | Fakta | Marketta Lind | Marketta on 71-vuotias; hän täytti vuosia keväällä. | ”Hän oli täyttänyt keväällä seitsemänkymmentäyksi”');
    expect(formatEntryLine({ entry })).toBe('Fakta | Marketta Lind | Marketta on 71-vuotias; hän täytti vuosia keväällä. | ”Hän oli täyttänyt keväällä seitsemänkymmentäyksi”');
  });

  test('the line never carries the author\'s notes, a line break or a column mark, and a long quote is cut at a word', () => {
    const entry = createEntry({
      kind: 'state', subject: '', text: 'Avain on Pekalla | taskussa.',
      quote: 'Hän pani avaimen [TODO: tarkista tasku] <u>rintataskuun</u>\nja napitti läpän.', from: 0, to: 10
    }, { now: NOW });
    expect(formatEntryLine({ key: 'K1', number: 2, entry }))
      .toBe('K1 | Luku 2 | Tila | – | Avain on Pekalla / taskussa. | ”Hän pani avaimen rintataskuun ja napitti läpän.”');
    const long = createEntry({ kind: 'fact', text: 'Pitkä.', quote: 'sana '.repeat(100).trim(), from: 0, to: 499 }, { now: NOW });
    const line = formatEntryLine({ key: 'K2', number: 1, entry: long });
    expect(line.endsWith(' …”')).toBe(true);
    expect(line.length).toBeLessThan(LEDGER.LINE_QUOTE_CHARS + 60);
    const bare = createEntry({ kind: 'fact', subject: 'Tiira', text: 'Tiira on puuvene.' }, { source: 'author', now: NOW });
    expect(formatEntryLine({ key: 'K3', number: 4, entry: bare })).toBe('K3 | Luku 4 | Fakta | Tiira | Tiira on puuvene. | –');
  });

  test('selectForReview: the mentioned subjects\' entries and every Aika entry of earlier chapters, in reading order with short ids', () => {
    const picked = selectForReview(book(), 'ch-4', ['cx-marketta']);
    expect(picked.dropped).toBe(0);
    expect(picked.items.map(item => [item.key, item.entry.id, item.number])).toEqual([
      ['K1', 'a-time', 1], ['K2', 'a-age', 1], ['K3', 'a-eyes', 1], ['K4', 'b-time', 2]
    ]);
    expect(picked.items[1].line).toBe(`K2 | Luku 1 | Fakta | Marketta Lind | Marketta Lind: a-age. | ”${AGE}”`);
    expect(picked.items[3]).toMatchObject({ chapterId: 'ch-2', title: 'Kirjasto' });
    // Nothing of the protected chapter, of a proposal or of a later chapter
    expect(picked.items.some(item => ['s-state', 'a-proposed', 'c-boat'].includes(item.entry.id))).toBe(false);
  });

  test('an entry whose subject has no Tarinakansio link is chosen when its name is in the text, in any inflection', () => {
    const text = 'Torstai-iltana Marketta odotti. Tiiran moottori sammui.';
    const picked = selectForReview(book(), 'ch-4', ['cx-marketta'], { text });
    expect(picked.items.map(item => item.entry.id)).toEqual(['a-time', 'a-age', 'a-eyes', 'b-time', 'c-boat']);
    expect(selectForReview(book(), 'ch-4', [], { text: 'Ei ketään.' }).items.map(item => item.entry.id)).toEqual(['a-time', 'b-time']);
  });

  test('over the budget the oldest are left out first, and the ids are of what is sent', () => {
    const all = selectForReview(book(), 'ch-4', ['cx-marketta', 'cx-anna', 'cx-pekka']);
    expect(all.items.map(item => item.entry.id)).toEqual(['a-time', 'a-age', 'a-eyes', 'a-promise', 'b-time', 'b-age', 'b-promise']);
    const tight = selectForReview(book(), 'ch-4', ['cx-marketta', 'cx-anna', 'cx-pekka'], { chars: 330 });
    expect(tight.items.map(item => item.entry.id)).toEqual(['b-time', 'b-age', 'b-promise']);
    expect(tight.items.map(item => item.key)).toEqual(['K1', 'K2', 'K3']);
    expect(tight.dropped).toBe(4);
    expect(selectForReview(book(), 'ch-1', ['cx-marketta'])).toEqual({ items: [], dropped: 0 });
  });
});
