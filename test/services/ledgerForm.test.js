/**
 * @jest-environment node
 *
 * Jatkuvuuskirja's form and the P4 backlog of amendment A4 (P11 follow-up 2): the form's logic out of the component
 * (C-09), Muokkaa refusing a quote that is not in the text (C-06 / A-06), a form with changes not replaced without asking
 * (C-10), an alias two Tarinakansio entries share (C-10), a quote of bold text shown without its marks (A-07), a new
 * entry's kind from the last new entry only (A-08), an entry without a quote hiding its sentence on a re-run (L-2), the
 * parser's continuation lines (C-08) and the run's notice saying how many of the model's entries were already there.
 */
const {
  FORM_TEXT, trimmedSelection, quoteAsShown, openFormValues, changedForm, formChanged, formView, replaceQuestion, nextKind, planSave
} = require('../../src/services/story/ledgerForm');
const ledger = require('../../src/services/story/ledger');
const { parseEntries, extractionReport } = require('../../src/services/ai/ledgerPass');
const { locateQuote } = require('../../src/editor/locateQuote');
const { formatCount } = require('../../src/services/format.fi');

const DEPS = { locateQuote };
const NOW = '2026-11-30T10:00:00.000Z';
const TEXT = 'Marketta istui keittiössä. **Aino** nosti laukkunsa hyllyltä ja lähti. Kuurannan satamaan oli talolta kymmenen minuutin kävelymatka.';
const chapter = (ledgerList = []) => ({ id: 'c1', title: 'Saapuminen', content: TEXT, ledger: ledgerList });
const project = (ch) => ({ structure: [ch, { id: 'c2', title: 'Toinen', content: 'Pekka palasi saarelta myöhään.', ledger: [] }] });

describe('the form, out of the component', () => {
  test('trimmedSelection: the quote without the spaces at its ends, with its offsets', () => {
    expect(trimmedSelection({ text: '  Aino nosti\n', start: 30, end: 43 })).toEqual({ quote: 'Aino nosti', from: 32, to: 42 });
    expect(trimmedSelection({ text: '   ', start: 0 })).toBeNull();
    expect(trimmedSelection({ text: 'x' })).toBeNull();
    expect(trimmedSelection(null)).toBeNull();
  });

  test('quoteAsShown: a quote of bold text is shown as the author sees the sentence; the stored words stay', () => {
    expect(quoteAsShown('**Aino** nosti laukkunsa hyllyltä')).toBe('Aino nosti laukkunsa hyllyltä');
    expect(quoteAsShown('Hän sanoi\n*hiljaa*.')).toBe('Hän sanoi hiljaa.');
    expect(quoteAsShown('”**Aino nosti')).toBe('”Aino nosti');
    expect(quoteAsShown('Laukku oli __raskas__ ja _vanha_.')).toBe('Laukku oli raskas ja vanha.');
    // A star that is not a mark of emphasis stays (a footnote star after a word, a lone one in the middle)
    expect(quoteAsShown('2 * 3 on kuusi')).toBe('2 * 3 on kuusi');
    expect(quoteAsShown(null)).toBe('');
  });

  test('a form opens with what it was opened with, and knows when the author has changed it', () => {
    const form = openFormValues({ mode: 'edit', chapterId: 'c1', entryId: 'e1', kind: 'state', subject: 'Aino', text: 'Aino lähtee.', quote: 'Aino', note: '' }, 'fact');
    expect(form.kind).toBe('state');
    expect(formChanged(form)).toBe(false);
    expect(formChanged(changedForm(form, { text: 'Aino lähtee.  ' }, []))).toBe(false);
    expect(formChanged(changedForm(form, { text: 'Aino lähtee junalla.' }, []))).toBe(true);
    expect(formChanged(changedForm(form, { kind: 'fact' }, []))).toBe(true);
    const fresh = openFormValues({ mode: 'new', chapterId: 'c1' }, 'promise');
    expect(fresh.kind).toBe('promise');
    expect(formChanged(fresh)).toBe(false);
    expect(formChanged(null)).toBe(false);
    expect(FORM_TEXT.replaceConfirm).toBe('Hylkää muutokset');
    // A link nobody picked, moved by Voikko's answer, is no change of the author's (fix round 1, review C-11)
    expect(formChanged({ ...form, subjectId: 'cx-aino' })).toBe(false);
    expect(formChanged({ ...form, subjectId: 'cx-aino', linkTouched: true })).toBe(true);
  });

  test('fix round 1 (C-06): a form out of sight is named by its chapter, and the view that shows it is known', () => {
    const book = project(chapter());
    const edit = (view, chapterId = 'c1') => openFormValues({ mode: 'edit', chapterId, view, entryId: 'e1', text: 'Aino lähtee.' }, 'fact');
    // Muokkaa in Tämä luku of Saapuminen, then Toinen opened (and Kirjaa valinta… shows Tämä luku): Koko kirja shows it
    expect(formView(edit('chapter'), { chapterId: 'c2', view: 'chapter' })).toBe('book');
    expect(formView(edit('chapter'), { chapterId: 'c1', view: 'chapter' })).toBeNull();
    expect(formView(edit('chapter'), { chapterId: 'c2', view: 'book' })).toBeNull();
    // Muokkaa in Koko kirja: the request's switch to Tämä luku hid it; back to Koko kirja
    expect(formView(edit('book', 'c2'), { chapterId: 'c1', view: 'chapter' })).toBe('book');
    // Muokkaa in Avoimet lupaukset: shown there again
    expect(formView(edit('promises'), { chapterId: 'c2', view: 'chapter' })).toBe('promises');
    // Its own chapter's Tämä luku shows it too
    expect(formView(edit('promises'), { chapterId: 'c1', view: 'chapter' })).toBeNull();
    expect(formView(edit('promises'), { chapterId: 'c2', view: 'promises' })).toBeNull();
    // The lead's close (the verifier's N-1): Avoimet lupaukset draws the form at its promise's row whatever view it was
    // opened in, so a listed promise's form is on screen there; an entry the list does not hold is not
    expect(formView(edit('chapter'), { chapterId: 'c2', view: 'promises', listed: ['e0', 'e1'] })).toBeNull();
    expect(formView(edit('book', 'c2'), { chapterId: 'c1', view: 'promises', listed: ['e1'] })).toBeNull();
    expect(formView(edit('chapter'), { chapterId: 'c2', view: 'promises', listed: ['e0'] })).toBe('book');
    expect(formView(edit('chapter'), { chapterId: 'c1', view: 'promises', listed: [] })).toBe('chapter');
    expect(replaceQuestion(edit('chapter'), { chapterId: 'c1', view: 'promises', project: book, listed: ['e1'] }))
      .toMatchObject({ away: false, message: FORM_TEXT.replaceMessage });
    // A new entry's form stands in Tämä luku of its chapter
    const fresh = openFormValues({ mode: 'new', chapterId: 'c1' }, 'fact');
    expect(formView(fresh, { chapterId: 'c1', view: 'book' })).toBe('chapter');
    expect(formView(fresh, { chapterId: 'c1', view: 'chapter' })).toBeNull();
    expect(formView(null, { chapterId: 'c1', view: 'chapter' })).toBeNull();

    const away = replaceQuestion(edit('chapter'), { chapterId: 'c2', view: 'chapter', project: book });
    expect(away).toMatchObject({
      title: 'Hylätäänkö kirjauksen muutokset?', confirm: 'Hylkää muutokset', cancel: 'Jatka muokkausta', away: true,
      message: 'Luvun ”Saapuminen” kirjauksen lomakkeessa on tallentamattomia muutoksia. Ne katoavat, jos avaat toisen kirjauksen. Jatka muokkausta tuo lomakkeen näkyviin.'
    });
    // On screen: the words as before
    expect(replaceQuestion(edit('chapter'), { chapterId: 'c1', view: 'chapter', project: book }))
      .toMatchObject({ away: false, message: FORM_TEXT.replaceMessage });
    // A chapter without a title
    const untitled = { structure: [{ id: 'c1', title: '', content: TEXT }, { id: 'c2', title: 'Toinen', content: '' }] };
    expect(replaceQuestion(edit('chapter'), { chapterId: 'c2', view: 'chapter', project: untitled }).message)
      .toMatch(/^Kirjauksen lomakkeessa on tallentamattomia muutoksia\./);
  });

  test('a typed name links itself until the author picks the link; a change clears the refusal', () => {
    const codex = [{ id: 'cx-aino', type: 'hahmo', name: 'Aino' }];
    const form = { ...openFormValues({ mode: 'new' }, 'fact'), error: 'x' };
    const typed = changedForm(form, { subject: 'Aino' }, codex);
    expect(typed).toMatchObject({ subjectId: 'cx-aino', error: null });
    const picked = changedForm({ ...typed, linkTouched: true, subjectId: null }, { subject: 'Ainon' }, codex);
    expect(picked.subjectId).toBeNull();
  });

  test('nextKind: the next new entry opens with the last new entry\'s kind, never with an edited one\'s', () => {
    expect(nextKind({ mode: 'new', kind: 'time' }, 'fact')).toBe('time');
    expect(nextKind({ mode: 'selection', kind: 'promise' }, 'fact')).toBe('promise');
    expect(nextKind({ mode: 'edit', kind: 'state' }, 'fact')).toBe('fact');
    expect(nextKind(null, 'event')).toBe('event');
  });
});

describe('planSave: the two branches of Tallenna', () => {
  const entry = ledger.addEntry(chapter(), { kind: 'state', subject: 'Aino', text: 'Aino lähtee.', quote: 'nosti laukkunsa hyllyltä' }, { now: NOW, deps: DEPS }).entry;
  const ctx = (ch, extra = {}) => ({ chapter: ch, chapterId: 'c1', text: TEXT, project: project(ch), codex: [], deps: DEPS, now: NOW, ...extra });
  const editForm = (fields) => ({ ...openFormValues({ mode: 'edit', chapterId: 'c1', entryId: entry.id, kind: entry.kind, subject: entry.subject, subjectId: null, text: entry.text, quote: entry.quote, from: entry.from, to: entry.to, note: '' }, 'fact'), ...fields });

  test('Muokkaa: a changed quote that is not in the text is refused with the new-entry form\'s sentence', () => {
    const ch = chapter([entry]);
    expect(planSave(editForm({ quote: 'Aino ajoi pyörällä' }), ctx(ch))).toEqual({ error: ledger.LEDGER_TEXT.quoteNotFound });
    expect(ledger.LEDGER_TEXT.quoteNotFound).toBe('Lainausta ei löydy luvun tekstistä. Tarkista se tai jätä kenttä tyhjäksi.');
  });

  test('Muokkaa: a changed quote that is there is saved and placed; a cleared quote is saved as Ei lainausta', () => {
    const ch = chapter([entry]);
    const plan = planSave(editForm({ quote: 'Kuurannan satamaan' }), ctx(ch));
    expect(plan.chapterId).toBe('c1');
    const saved = plan.apply(ch).ledger[0];
    expect(saved).toMatchObject({ quote: 'Kuurannan satamaan', located: true });
    expect(TEXT.slice(saved.from, saved.to)).toBe('Kuurannan satamaan');
    const cleared = planSave(editForm({ quote: '' }), ctx(ch)).apply(ch).ledger[0];
    expect(cleared).toMatchObject({ quote: '', located: false });
  });

  test('Muokkaa: an unchanged quote that no longer stands in the text is kept (Lähde muuttunut, as before)', () => {
    const changedText = TEXT.replace('nosti laukkunsa hyllyltä', 'otti laukun');
    const ch = { ...chapter([entry]), content: changedText };
    const plan = planSave(editForm({ text: 'Aino lähtee kotiin.' }), ctx(ch, { text: changedText }));
    expect(plan.error).toBeUndefined();
    const saved = plan.apply(ch).ledger[0];
    expect(saved).toMatchObject({ text: 'Aino lähtee kotiin.', quote: 'nosti laukkunsa hyllyltä', located: false });
    expect(ledger.sourceChanged(saved)).toBe(true);
  });

  test('Muokkaa of another chapter\'s entry (Koko kirja) reads that chapter\'s text', () => {
    const other = { id: 'c2', title: 'Toinen', content: 'Pekka palasi saarelta myöhään.', ledger: [] };
    const made = ledger.addEntry(other, { kind: 'event', subject: 'Pekka', text: 'Pekka palaa.', quote: 'Pekka palasi' }, { now: NOW, deps: DEPS }).entry;
    const book = { structure: [chapter(), { ...other, ledger: [made] }] };
    const form = { ...openFormValues({ mode: 'edit', chapterId: 'c2', entryId: made.id, kind: 'event', subject: 'Pekka', text: 'Pekka palaa.', quote: 'Pekka palasi', note: '' }, 'fact') };
    expect(planSave({ ...form, quote: 'saarelta myöhään' }, { chapter: chapter(), chapterId: 'c1', text: TEXT, project: book, deps: DEPS }).chapterId).toBe('c2');
    expect(planSave({ ...form, quote: 'keittiössä' }, { chapter: chapter(), chapterId: 'c1', text: TEXT, project: book, deps: DEPS }).error).toBe(ledger.LEDGER_TEXT.quoteNotFound);
  });

  test('a new entry: refused when its quote is not in the text, too long or without a sentence; made confirmed otherwise', () => {
    const ch = chapter();
    const form = (fields) => ({ ...openFormValues({ mode: 'new', chapterId: 'c1' }, 'fact'), ...fields });
    expect(planSave(form({ text: 'Aino lähtee.', quote: 'Aino ajoi' }), ctx(ch)).error).toBe(ledger.LEDGER_TEXT.quoteNotFound);
    expect(planSave(form({ text: 'Aino lähtee.', quote: 'x'.repeat(ledger.LEDGER.QUOTE_MAX_CHARS + 1) }), ctx(ch)).error).toBe(ledger.LEDGER_TEXT.quoteTooLong);
    expect(planSave(form({ text: '  ' }), ctx(ch)).error).toBe(ledger.LEDGER_TEXT.textMissing);
    const plan = planSave(form({ kind: 'fact', subject: 'Kuuranta', text: 'Satamaan on kymmenen minuuttia.', quote: 'kymmenen minuutin kävelymatka' }), ctx(ch));
    const made = plan.apply(ch).ledger[0];
    expect(made).toMatchObject({ status: 'confirmed', source: 'author', located: true, kind: 'fact' });
    // A selection of bold text keeps the stored words
    const picked = planSave(form({ mode: 'selection', text: 'Aino lähtee.', quote: '**Aino** nosti', from: TEXT.indexOf('**Aino**'), to: TEXT.indexOf('**Aino**') + 14 }), ctx(ch)).apply(ch).ledger[0];
    expect(picked.quote).toBe('**Aino** nosti');
    expect(quoteAsShown(picked.quote)).toBe('Aino nosti');
  });
});

describe('the rules of ledger.js the backlog touched', () => {
  test('a name two Tarinakansio entries share as an alias links to neither (it stays a plain name)', () => {
    const codex = [
      { id: 'cx-marketta', type: 'hahmo', name: 'Marketta Lind', aliases: ['Lind'] },
      { id: 'cx-ilmari', type: 'hahmo', name: 'Ilmari Lind', aliases: ['Lind'] }
    ];
    expect(ledger.linkSubject('Lind', codex)).toBeNull();
    expect(ledger.linkSubject('Lindin', codex)).toBeNull();
    expect(ledger.linkSubject('Marketta Lind', codex)).toBe('cx-marketta');
    expect(ledger.linkSubject('Ilmari Lind', codex)).toBe('cx-ilmari');
  });

  test('L-2: an entry without a quote hides the same sentence offered again with a quote (Tapahtuma, Tila and Fakta alike)', () => {
    const own = ledger.createEntry({ kind: 'fact', subject: 'Kuuranta', text: 'Kuurannan satamaan on talolta kymmenen minuutin kävelymatka.', quote: '' }, { source: 'author', status: 'confirmed', now: NOW });
    const ch = chapter([own]);
    const quote = 'Kuurannan satamaan oli talolta kymmenen minuutin kävelymatka';
    const at = TEXT.indexOf(quote);
    const draft = (kind, text) => ({ kind, subject: 'Kuuranta', text, quote, from: at, to: at + quote.length, located: true });
    const again = ledger.addProposals(ch, [draft('state', 'Kuurannan satamaan on talolta kymmenen  minuutin kävelymatka.')], { deps: DEPS, now: NOW });
    expect(again).toMatchObject({ added: 0, skipped: 1 });
    // Another sentence on the same quote is a new proposal; an Aika is another entry
    expect(ledger.addProposals(ch, [draft('fact', 'Satama on lähellä taloa.')], { deps: DEPS, now: NOW }).added).toBe(1);
    expect(ledger.addProposals(ch, [draft('time', 'Kuurannan satamaan on talolta kymmenen minuutin kävelymatka.')], { deps: DEPS, now: NOW }).added).toBe(1);
  });
});

describe('the extraction pass', () => {
  test('C-08: a continuation line that is a kind word or looks like a label stays in the open field', () => {
    const cut = parseEntries('LAJI: Aika\nKUKA: juna\nLAINAUS: Kello oli kolme\nKIRJAUS: Juna tulee, kun on\naika.');
    expect(cut.entries).toEqual([{ kind: 'time', subject: 'juna', quote: 'Kello oli kolme', text: 'Juna tulee, kun on aika.' }]);
    expect(cut.dropped).toBe(0);
    const label = parseEntries('LAJI: Fakta\nKUKA: Anna\nLAINAUS: Anna sanoi:\nKohta: lähdetään.\nKIRJAUS: Anna lähtee pian.');
    expect(label.entries).toEqual([{ kind: 'fact', subject: 'Anna', quote: 'Anna sanoi:\nKohta: lähdetään.', text: 'Anna lähtee pian.' }]);
    const note = parseEntries('LAJI: Tila\nKUKA: Pekka\nLAINAUS: Pekka nukkui\nKIRJAUS: Pekka nukkuu, vaikka\nNote: on päivä.');
    expect(note.entries[0].text).toBe('Pekka nukkuu, vaikka Note: on päivä.');
  });

  test('C-08: a kind word alone still opens the next entry after a whole sentence, and the asked labels open fields in any case', () => {
    const two = parseEntries('LAJI: Fakta\nKUKA: Anna\nLAINAUS: vihreät silmät\nKIRJAUS: Annan silmät ovat vihreät.\nAika\nKUKA: juna\nLAINAUS: Kello oli kolme\nKIRJAUS: Juna lähtee kolmelta.');
    expect(two.entries.map(item => item.kind)).toEqual(['fact', 'time']);
    const lower = parseEntries('laji: Fakta\nkuka: Anna\nlainaus: vihreät silmät\nkirjaus: Annan silmät ovat vihreät.');
    expect(lower.entries).toHaveLength(1);
    // An alias in capitals opens its field as before
    expect(parseEntries('LAJI: Fakta\nKOHDE: Anna\nKOHTA: vihreät silmät\nMERKINTÄ: Annan silmät ovat vihreät.').entries[0]).toMatchObject({ subject: 'Anna', quote: 'vihreät silmät' });
  });

  test('C-08 (fix round 1, review C-01): without a blank line a capitalised kind word opens the next entry after a value without its stop', () => {
    // The sentence last, without its full stop
    const sentence = parseEntries('Fakta\nKUKA: Anna\nLAINAUS: vihreät silmät\nKIRJAUS: Annan silmät ovat vihreät\nAika\nKUKA: juna\nLAINAUS: Kello oli kolme\nKIRJAUS: Juna lähtee kolmelta');
    expect(sentence.entries).toEqual([
      { kind: 'fact', subject: 'Anna', quote: 'vihreät silmät', text: 'Annan silmät ovat vihreät' },
      { kind: 'time', subject: 'juna', quote: 'Kello oli kolme', text: 'Juna lähtee kolmelta' }
    ]);
    expect(sentence.dropped).toBe(0);
    // The quote last (a quote usually ends without a stop): it is not given the next entry's kind
    const quote = parseEntries('LAJI: Fakta\nKUKA: Anna\nKIRJAUS: Annan silmät ovat vihreät.\nLAINAUS: vihreät silmät\nAika\nKUKA: juna\nKIRJAUS: Juna lähtee kolmelta.\nLAINAUS: Kello oli kolme');
    expect(quote.entries.map(item => [item.kind, item.quote])).toEqual([['fact', 'vihreät silmät'], ['time', 'Kello oli kolme']]);
    expect(quote.dropped).toBe(0);
    // A lower-case kind word after a whole sentence is not a continuation either: it opens the entry
    const lower = parseEntries('LAJI: Fakta\nKUKA: Anna\nLAINAUS: vihreät silmät\nKIRJAUS: Annan silmät ovat vihreät.\naika\nKUKA: juna\nLAINAUS: Kello oli kolme\nKIRJAUS: Juna lähtee kolmelta.');
    expect(lower.entries.map(item => item.kind)).toEqual(['fact', 'time']);
  });

  test('fix round 1 (C-03, A-03): the count is of what the list had before the run, not of the run\'s own repeats', () => {
    const DRAFT = { kind: 'fact', subject: 'Aino', quote: 'Aino nosti laukkunsa hyllyltä', text: 'Ainolla on laukku.' };
    // An empty list and two identical drafts: one entry, nothing "already recorded"
    const fresh = ledger.addProposals(chapter([]), [DRAFT, { ...DRAFT }], { deps: DEPS, now: NOW });
    expect(fresh).toMatchObject({ added: 1, skipped: 0, repeated: 1 });
    expect(extractionReport({ outcome: 'ok' }, fresh, 'Saapuminen').detail).toBe('Kirjaus on voimassa vasta, kun vahvistat sen Jatkuvuuskirjassa.');
    // A chapter read in two parts that both gave the recorded draft: it was recorded once
    const twice = ledger.addProposals(chapter(fresh.ledger), [DRAFT, { ...DRAFT }], { deps: DEPS, now: NOW });
    expect(twice).toMatchObject({ added: 0, skipped: 1, repeated: 1 });
    expect(extractionReport({ outcome: 'ok' }, twice, 'Saapuminen').detail).toBe('Mallin ehdotuksista 1 oli jo kirjattu.');
  });

  test('the run\'s notice says how many of the model\'s entries the list already had', () => {
    expect(extractionReport({ outcome: 'ok' }, { added: 2, skipped: 3 }, 'Kirjasto').detail)
      .toBe(`Mallin ehdotuksista 3 oli jo kirjattu. ${'Kirjaus on voimassa vasta, kun vahvistat sen Jatkuvuuskirjassa.'}`);
    expect(extractionReport({ outcome: 'ok' }, { added: 0, skipped: 4 }, 'Kirjasto')).toMatchObject({
      text: 'Poiminta valmis luvussa ”Kirjasto”. Ei uusia kirjauksia.', detail: 'Mallin ehdotuksista 4 oli jo kirjattu.'
    });
    expect(extractionReport({ outcome: 'ok' }, { added: 1, skipped: 0 }, '').detail).toBe('Kirjaus on voimassa vasta, kun vahvistat sen Jatkuvuuskirjassa.');
    expect(extractionReport({ outcome: 'stopped' }, { added: 0, skipped: 1 }, 'Avain').detail).toBe('Mallin ehdotuksista 1 oli jo kirjattu.');
    expect(extractionReport({ outcome: 'partial', message: 'Vastaus katkesi kesken.' }, { added: 0, skipped: 1200 }, 'Avain').detail).toBe(`Vastaus katkesi kesken. Mallin ehdotuksista ${formatCount(1200)} oli jo kirjattu.`);
  });
});
