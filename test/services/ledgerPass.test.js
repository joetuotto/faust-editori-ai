/**
 * @jest-environment node
 */
// Poimi kirjaukset on the request layer (long-manuscript stage P4): the request as the model trial measured
// it, the answer read as entries, each entry placed in the chapter by its quote, a chapter read in batches,
// and every way a run can end. The result is drafts: nothing here writes a chapter.
const {
  LEDGER_PASS, LABELS, NONE_MARKERS, KIND_WORDS, LEDGER_ROLE, LEDGER_INSTRUCTION, ledgerRules, ledgerTask,
  renderLedgerRequest, planLedger, readKind, parseEntries, anchorEntries, runLedger, extractionReport
} = require('../../src/services/ai/ledgerPass');
const { buildContext, TASK_PROFILES, MESSAGES } = require('../../src/services/ai/contextBuilder');
const { plainView } = require('../../src/editor/plainView');
const { locateQuote } = require('../../src/editor/locateQuote');
const { splitBlocks, proseLines } = require('../../src/editor/blocks');
const { batchParagraphs } = require('../../src/services/ai/batchParagraphs');

const DEPS = { locateQuote, splitBlocks, proseLines, batchParagraphs };

// "Version 2" of the model trial, as it was measured (.claude-tyotila/pitkat/p0/results.md, section 8)
const TRIAL_SYSTEM = [
  'Olet kustannustoimittaja. Luet käsikirjoituksen kohdan ja poimit siitä kirjaukset kirjan jatkuvuuskirjaan.',
  'Kirjoita ja vastaa suomeksi.',
  '- Poimi vain asiat, jotka voivat myöhemmin joutua ristiriitaan: kuka on missä, kuka tietää mitä, kenellä jokin esine on, iät, värit, etäisyydet, lukumäärät, viikonpäivät, päivämäärät, kellonajat, kestot ja annetut lupaukset. Älä kirjaa tunnelmaa, tyyliä, vertauksia äläkä omia tulkintojasi.',
  '- Kirjaa vain se, minkä <teksti> sanoo suoraan. Älä päättele äläkä lisää mitään, mille et voi antaa lainausta.',
  '- Jokainen kirjaus on neljä riviä täsmälleen tässä muodossa:',
  'LAJI: Tapahtuma, Tila, Fakta, Aika tai Lupaus',
  'KUKA: henkilö, paikka tai esine, jota asia koskee, nimi perusmuodossa',
  'LAINAUS: kohta tekstistä sanasta sanaan, enintään 25 sanaa',
  'KIRJAUS: asia yhtenä virkkeenä',
  '- Lajit: Tapahtuma on se, mitä joku teki. Tila on se, missä joku tai jokin on, mitä hän tietää tai mitä hänellä on kohdan lopussa. Fakta on pysyvä yksityiskohta, kuten ikä, väri tai etäisyys. Aika on päivä, kellonaika tai kesto. Lupaus on annettu lupaus tai avoin asia, joka pitää myöhemmin lunastaa.',
  '- Yksi asia kirjausta kohti. Lainauksen pitää yksin riittää todisteeksi kirjauksesta: älä lisää kirjaukseen mitään, mitä lainaus ei sano.',
  '- Kun lainaat vuorosanaa, tarkista, kuka sen sanoo ja kenelle. Lupauksesta kirjoita, kuka lupaa kenelle ja mitä; kielteinen lupaus kirjoitetaan muotoon ”lupaa, ettei”.',
  '- Lainaa vain <teksti>-osasta ja täsmälleen niin kuin se on kirjoitettu: samat sanat, sama järjestys, samat välimerkit. Lainaus on yhdestä kappaleesta. Älä lyhennä kolmella pisteellä, älä yhdistä kahta kohtaa äläkä pane lainausta lainausmerkkeihin.',
  '- Jätä tyhjä rivi kirjausten väliin. Älä numeroi, älä käytä lihavointia, älä kirjoita johdantoa tai yhteenvetoa.',
  '- Jos kirjattavaa ei ole, vastaa vain: EI KIRJAUKSIA',
  '- Enintään 8 kirjausta. Valitse ne, joiden muuttuminen myöhemmin olisi selvin virhe.'
].join('\n');

const CHAPTER = [
  '# Avain',
  '',
  'Pekka Aaltonen ajoi punaisen lava-autonsa Myllytien päähän tiistaiaamuna vähän ennen puolta kymmentä. [TODO: tarkista kellonaika]',
  '',
  'Marketta Lind odotti kuistilla keppiinsä nojaten. Hän oli täyttänyt keväällä seitsemänkymmentäyksi, mutta <u>harmaat silmät</u> olivat yhtä terävät kuin ennen.',
  '',
  '– En kerro kenellekään, Pekka sanoi. – En edes Annalle.',
  '',
  '* * *',
  '',
  '> Rakas Marketta, kirjoitan sinulle Varissaaresta kolmantena päivänä toukokuuta.',
  '',
  'Varissaareen on satamasta neljä kilometriä, ei sinne uimalla mennä.'
].join('\n');

const project = (overrides = {}) => ({
  title: 'Testikirja',
  language: 'fi',
  brief: 'Romaani saaresta ja kirjeistä.',
  style: 'Lyhyitä päälauseita.',
  avoidWords: ['hehku'],
  codex: [
    { id: 'e1', type: 'hahmo', name: 'Pekka Aaltonen', aliases: ['Pekka'], description: 'Kirvesmies, 34.', state: 'always' },
    { id: 'e2', type: 'hahmo', name: 'Marketta Lind', aliases: ['Marketta'], description: 'Pekan täti.', state: 'mentioned' }
  ],
  structure: [
    { id: 'c0', title: 'Alku', content: 'Ensimmäinen luku.', synopsis: 'Aiemman luvun tiivistelmä.' },
    { id: 'c1', title: 'Avain', content: CHAPTER, synopsis: 'Luvun oma tiivistelmä.' }
  ],
  ...overrides
});

// The context builder bound as the app binds it; `budget` on the result is what the context session adds
const builderFor = (book, { chapterId = 'c1', budgetChars = 200000, withMeasure = false } = {}) => {
  const calls = [];
  const build = (task, measure) => {
    calls.push({ task, measure });
    const built = buildContext({ task, project: book, chapterId, text: CHAPTER, budget: { promptBudgetChars: budgetChars, charsPerToken: 3, calibrated: true } });
    return withMeasure ? { ...built, budget: { charsPerToken: 3, calibrated: true } } : built;
  };
  build.calls = calls;
  return build;
};

const answerOf = (text, extra = {}) => ({
  ok: true, text, stopReason: 'end_turn', cancelled: false, truncated: false, refused: false,
  promptTruncated: false, sawThinking: false, model: 'cherry:deepseek-v4.1-flash-abliterated', logId: 'log-1', error: null, ...extra
});

// A request layer that answers from a list (a function gets the request) and records what it was sent
function fakeRequests(answers) {
  const sent = [];
  let cancelled = 0;
  const request = (options) => {
    sent.push(options);
    const next = answers[Math.min(sent.length - 1, answers.length - 1)];
    const answer = typeof next === 'function' ? next(options) : next;
    return { result: Promise.resolve(answer), cancel: () => { cancelled += 1; } };
  };
  return { request, sent, cancels: () => cancelled };
}

const entryText = (kind, who, quote, text) => `LAJI: ${kind}\nKUKA: ${who}\nLAINAUS: ${quote}\nKIRJAUS: ${text}`;
const AGE = 'Hän oli täyttänyt keväällä seitsemänkymmentäyksi';
const CLEAN = [
  entryText('Aika', 'Pekka Aaltonen', 'Pekka Aaltonen ajoi punaisen lava-autonsa Myllytien päähän tiistaiaamuna vähän ennen puolta kymmentä.', 'Pekka tuli Marketan luo tiistaiaamuna vähän ennen puolta kymmentä.'),
  entryText('Fakta', 'Marketta Lind', AGE, 'Marketta on 71-vuotias.'),
  entryText('Lupaus', 'Pekka Aaltonen', '– En kerro kenellekään, Pekka sanoi. – En edes Annalle.', 'Pekka lupaa, ettei kerro asiasta kenellekään, ei edes Annalle.')
].join('\n\n');

describe('the request', () => {
  test('the settings of the model trial: no reasoning, temperature 0, 1 300 tokens, batches of 3 000 characters, eight entries', () => {
    expect(LEDGER_PASS).toMatchObject({
      ANSWER_TOKENS: 1300, THINKING: 'off', TEMPERATURE: 0, BATCH_MAX_CHARS: 3000, MAX_PER_BATCH: 8,
      ACTION: 'ledger', ACTION_LABEL: 'Poimi kirjaukset'
    });
  });

  test('the system text is version 2 of the trial, word for word', () => {
    expect([LEDGER_ROLE, 'Kirjoita ja vastaa suomeksi.', ...ledgerRules()].join('\n')).toBe(TRIAL_SYSTEM);
    expect(renderLedgerRequest('Teksti.').system).toBe(TRIAL_SYSTEM);
    expect(renderLedgerRequest('Teksti.').messages).toEqual([{
      role: 'user',
      content: '<teksti>\nTeksti.\n</teksti>\n\n<ohje>\nPoimi tästä kohdasta kirjaukset jatkuvuuskirjaan.\n</ohje>'
    }]);
    // Plain labelled lines, never JSON (contract rule 8)
    expect(TRIAL_SYSTEM).not.toMatch(/json/i);
  });

  test('the task: the rules and the text and nothing else, an answer of 1 300 tokens', () => {
    const task = ledgerTask();
    expect(task).toMatchObject({ id: 'ledger', role: LEDGER_ROLE, instruction: LEDGER_INSTRUCTION, payloadTag: 'teksti', parts: [], answerTokens: 1300 });
    expect(TASK_PROFILES.ledger).toMatchObject({ role: LEDGER_ROLE, parts: [], payloadTag: 'teksti' });
  });

  test('through the context builder the request is the trial\'s: no style, book fields, Tarinakansio or summaries', () => {
    const built = buildContext({
      task: { ...ledgerTask(), payload: 'Pekka ajoi satamaan.' }, project: project(), chapterId: 'c1', text: CHAPTER,
      budget: { promptBudgetChars: 200000, charsPerToken: 3, calibrated: true }
    });
    expect(built.blocked).toBeNull();
    expect(built.system).toBe(TRIAL_SYSTEM);
    expect(built.messages).toEqual(renderLedgerRequest('Pekka ajoi satamaan.').messages);
    for (const leak of ['Lyhyitä päälauseita', 'Romaani saaresta', 'hehku', 'Kirvesmies', 'tiivistelmä']) {
      expect(built.system + built.messages[0].content).not.toContain(leak);
    }
  });

  test('a book in another language keeps the Finnish rules; the builder\'s language rule decides the answer', () => {
    const built = buildContext({ task: { ...ledgerTask(), payload: 'Text.' }, project: project({ language: 'en' }), chapterId: 'c1', text: CHAPTER, budget: {} });
    expect(built.system.split('\n')[1]).toBe('Write and answer in English.');
    expect(built.system).toContain('LAJI: Tapahtuma, Tila, Fakta, Aika tai Lupaus');
  });

  test('a chapter marked Ei tekoälylle gives no request', () => {
    const book = project();
    book.structure[1].noAI = true;
    const built = buildContext({ task: { ...ledgerTask(), payload: 'Pekka.' }, project: book, chapterId: 'c1', text: CHAPTER, budget: {} });
    expect(built).toMatchObject({ blocked: 'noAI', system: '', messages: [] });
  });
});

describe('parseEntries', () => {
  test('a clean answer: four labelled lines per entry, a blank line between', () => {
    const parsed = parseEntries(CLEAN);
    expect(parsed).toMatchObject({ none: false, stray: 0, extra: 0, dropped: 0, format: 'ok' });
    expect(parsed.entries).toEqual([
      { kind: 'time', subject: 'Pekka Aaltonen', quote: 'Pekka Aaltonen ajoi punaisen lava-autonsa Myllytien päähän tiistaiaamuna vähän ennen puolta kymmentä.', text: 'Pekka tuli Marketan luo tiistaiaamuna vähän ennen puolta kymmentä.' },
      { kind: 'fact', subject: 'Marketta Lind', quote: AGE, text: 'Marketta on 71-vuotias.' },
      { kind: 'promise', subject: 'Pekka Aaltonen', quote: '– En kerro kenellekään, Pekka sanoi. – En edes Annalle.', text: 'Pekka lupaa, ettei kerro asiasta kenellekään, ei edes Annalle.' }
    ]);
  });

  test('the five words of LAJI, in any case and with decoration; any other word is no kind', () => {
    expect(readKind('Tapahtuma')).toBe('event');
    expect(readKind('tila')).toBe('state');
    expect(readKind('**Fakta**')).toBe('fact');
    expect(readKind('AIKA.')).toBe('time');
    expect(readKind('Lupaus (kielteinen)')).toBe('promise');
    expect(readKind('Huhu')).toBeNull();
    expect(readKind('')).toBeNull();
    expect(readKind(undefined)).toBeNull();
    expect(Object.values(KIND_WORDS)).toEqual(expect.arrayContaining(['event', 'state', 'fact', 'time', 'promise']));
  });

  test('a kind word alone on its line is the LAJI field (seen in the trial)', () => {
    const answer = [
      'Tila', 'KUKA: Merimiesarkun avain', 'LAINAUS: Hän pani avaimen työhousujensa rintataskuun ja napitti läpän kiinni.', 'KIRJAUS: Avain on Pekalla rintataskussa.',
      '',
      '**Fakta**', 'KUKA: Varissaari', 'LAINAUS: Varissaareen on satamasta neljä kilometriä', 'KIRJAUS: Varissaareen on satamasta neljä kilometriä.'
    ].join('\n');
    const parsed = parseEntries(answer);
    expect(parsed.entries.map(entry => [entry.kind, entry.subject])).toEqual([['state', 'Merimiesarkun avain'], ['fact', 'Varissaari']]);
    expect(parsed).toMatchObject({ stray: 0, dropped: 0, format: 'ok' });
  });

  test('a bare kind line directly under the entry before it starts the next entry', () => {
    const answer = 'LAJI: Fakta\nKUKA: Anna\nLAINAUS: vihreät silmät kapenivat\nKIRJAUS: Annalla on vihreät silmät.\nAika\nKUKA: Tiira\nLAINAUS: torstaiaamuna tasan kahdeksalta\nKIRJAUS: Tiira lähti torstaiaamuna kahdeksalta.';
    const parsed = parseEntries(answer);
    expect(parsed.entries.map(entry => [entry.kind, entry.text])).toEqual([
      ['fact', 'Annalla on vihreät silmät.'], ['time', 'Tiira lähti torstaiaamuna kahdeksalta.']
    ]);
  });

  test('numbers, bold marks, other label names and a code fence are read through', () => {
    const answer = [
      '```',
      '1. **LAJI:** Fakta',
      '**KUKA TAI MIKÄ:** Marketta Lind',
      '- SITAATTI: harmaat silmät olivat yhtä terävät',
      '**KIRJAUS: Marketalla on harmaat silmät.**',
      '```'
    ].join('\n');
    expect(parseEntries(answer).entries).toEqual([
      { kind: 'fact', subject: 'Marketta Lind', quote: 'harmaat silmät olivat yhtä terävät', text: 'Marketalla on harmaat silmät.' }
    ]);
    expect(LABELS.kind[0]).toBe('LAJI');
    expect(LABELS.subject[0]).toBe('KUKA');
    expect(LABELS.quote[0]).toBe('LAINAUS');
    expect(LABELS.text[0]).toBe('KIRJAUS');
  });

  test('a quote keeps its quotation marks and its dashes; a quote on two lines keeps the line break', () => {
    const answer = 'LAJI: Lupaus\nKUKA: Pekka\nLAINAUS: ”– Lupaan.”\nKIRJAUS: Pekka lupaa.\n\nLAJI: Tila\nKUKA: Anna\nLAINAUS: Anna otti avaimen.\nHän pujotti nauhan kaulaansa.\nKIRJAUS: Avain on Annalla.';
    const parsed = parseEntries(answer);
    expect(parsed.entries[0].quote).toBe('”– Lupaan.”');
    expect(parsed.entries[1].quote).toBe('Anna otti avaimen.\nHän pujotti nauhan kaulaansa.');
    expect(parsed.entries[1].text).toBe('Avain on Annalla.');
  });

  test('at most eight entries of one answer are taken; the rest are counted', () => {
    const many = Array.from({ length: 11 }, (_unused, i) => entryText('Fakta', `Asia ${i}`, `lainaus numero ${i}`, `Kirjaus ${i}.`)).join('\n\n');
    const parsed = parseEntries(many);
    expect(parsed.entries).toHaveLength(8);
    expect(parsed.extra).toBe(3);
    expect(parsed.entries[7].subject).toBe('Asia 7');
    expect(parseEntries(many, { max: 2 })).toMatchObject({ extra: 9 });
  });

  test('an entry of another kind, or without a kind, a quote or a sentence, is dropped', () => {
    const answer = [
      entryText('Huhu', 'Risto', 'Risto Harjulla on.', 'Ristolla on vene.'),
      'KUKA: Anna\nLAINAUS: Anna nauroi.\nKIRJAUS: Anna nauroi.',
      'LAJI: Fakta\nKUKA: Anna\nKIRJAUS: Anna on kirjastonhoitaja.',
      'LAJI: Fakta\nKUKA: Anna\nLAINAUS: Anna oli kaksikymmentäyhdeksän',
      entryText('Fakta', 'Anna Virta', 'Anna oli kaksikymmentäyhdeksän', 'Anna on 29-vuotias.')
    ].join('\n\n');
    const parsed = parseEntries(answer);
    expect(parsed.entries).toEqual([{ kind: 'fact', subject: 'Anna Virta', quote: 'Anna oli kaksikymmentäyhdeksän', text: 'Anna on 29-vuotias.' }]);
    expect(parsed.dropped).toBe(4);
    expect(parsed.format).toBe('ok');
  });

  test('EI KIRJAUKSIA is a finished answer; so is an entry list that ends with it', () => {
    for (const marker of ['EI KIRJAUKSIA', 'Ei kirjauksia.', '**EI KIRJAUKSIA**', '- ei kirjattavaa']) {
      expect(parseEntries(marker)).toMatchObject({ entries: [], none: true, format: 'ok' });
    }
    expect(NONE_MARKERS[0]).toBe('EI KIRJAUKSIA');
    expect(parseEntries(`${CLEAN}\n\nEI KIRJAUKSIA`).entries).toHaveLength(3);
  });

  test('nothing, reasoning only, prose or JSON is not an answer', () => {
    expect(parseEntries('').format).toBe('empty');
    expect(parseEntries(null).format).toBe('empty');
    expect(parseEntries('<think>Luen tekstiä ja mietin').format).toBe('empty');
    expect(parseEntries('Tässä luvussa Pekka saa avaimen ja lupaa vaieta.')).toMatchObject({ format: 'unparsed', stray: 1 });
    expect(parseEntries('[{"laji": "Fakta", "kuka": "Anna", "lainaus": "x", "kirjaus": "y"}]').format).toBe('unparsed');
    // Entries that were all dropped leave nothing to take
    expect(parseEntries(entryText('Huhu', 'Risto', 'Risto Harjulla on.', 'Huhu.'))).toMatchObject({ format: 'unparsed', dropped: 1 });
  });

  test('a closed reasoning block in front of the answer is not part of it; CRLF line ends are read', () => {
    const parsed = parseEntries(`<think>Poimin iän.</think>\r\n${entryText('Fakta', 'Marketta', AGE, 'Marketta on 71-vuotias.').replace(/\n/g, '\r\n')}`);
    expect(parsed.entries).toEqual([{ kind: 'fact', subject: 'Marketta', quote: AGE, text: 'Marketta on 71-vuotias.' }]);
  });
});

describe('anchorEntries: an entry is placed by its quote, inside the batch the model read', () => {
  const view = plainView(CHAPTER);
  const whole = { from: 0, to: view.text.length };
  const place = (entries, batch = whole) => anchorEntries({ entries }, { raw: CHAPTER, view, batch }, DEPS);
  const entry = (quote, kind = 'fact', text = 'Kirjaus.') => ({ kind, subject: 'Marketta Lind', quote, text });

  test('a quote found word for word has its place as raw offsets, and the text\'s own words', () => {
    const { drafts, unlocated } = place([entry(AGE)]);
    expect(unlocated).toBe(0);
    expect(drafts[0]).toMatchObject({ kind: 'fact', subject: 'Marketta Lind', text: 'Kirjaus.', located: true, quote: AGE });
    expect(CHAPTER.slice(drafts[0].from, drafts[0].to)).toBe(AGE);
  });

  test('a quote in quotation marks, with a hyphen for a dash, or in other case is located (locateQuote, as a finding\'s)', () => {
    const { drafts } = place([
      entry(`”${AGE}”`),
      entry('- En kerro kenellekään, Pekka sanoi. - En edes Annalle.', 'promise'),
      entry('varissaareen on satamasta neljä kilometriä')
    ]);
    expect(drafts.map(draft => draft.located)).toEqual([true, true, true]);
    expect(drafts[0].quote).toBe(AGE);
    expect(drafts[1].quote).toBe('– En kerro kenellekään, Pekka sanoi. – En edes Annalle.');
    expect(drafts[2].quote).toBe('Varissaareen on satamasta neljä kilometriä');
  });

  test('a quote that runs over a paragraph break is located, with the break in the stored words', () => {
    const { drafts } = place([entry('yhtä terävät kuin ennen. – En kerro kenellekään, Pekka sanoi.')]);
    expect(drafts[0].located).toBe(true);
    expect(drafts[0].quote).toBe('yhtä terävät kuin ennen.\n\n– En kerro kenellekään, Pekka sanoi.');
    expect(CHAPTER.slice(drafts[0].from, drafts[0].to)).toBe(drafts[0].quote);
  });

  test('the offsets are those of the stored text: a note and an underline tag in front do not shift them', () => {
    const { drafts } = place([entry('harmaat silmät olivat yhtä terävät kuin ennen'), entry('Varissaareen on satamasta neljä kilometriä')]);
    // The model read the text without the tags; the stored words have them
    expect(drafts[0].quote).toBe('harmaat silmät</u> olivat yhtä terävät kuin ennen');
    expect(CHAPTER.slice(drafts[1].from, drafts[1].to)).toBe('Varissaareen on satamasta neljä kilometriä');
  });

  test('a quote that is not in the text has no place and keeps the model\'s words', () => {
    const { drafts, unlocated } = place([entry('Marketta oli täyttänyt syksyllä kahdeksankymmentä')]);
    expect(unlocated).toBe(1);
    expect(drafts[0]).toMatchObject({ located: false, from: null, to: null, quote: 'Marketta oli täyttänyt syksyllä kahdeksankymmentä' });
  });

  test('a quote found only in part (a shortened middle, a changed beginning, only the beginning) has no place', () => {
    const { drafts, unlocated } = place([
      entry('Marketta Lind odotti … yhtä terävät kuin ennen.'),
      entry('Marketta oli täyttänyt keväällä seitsemänkymmentäyksi'),
      entry('Hän oli täyttänyt keväällä seitsemänkymmentäyksi vuotta ja juhli sitä viikon')
    ]);
    expect(unlocated).toBe(3);
    expect(drafts.every(draft => !draft.located && draft.from === null)).toBe(true);
  });

  test('the search never leaves the batch: the same words elsewhere in the chapter are another passage', () => {
    const second = { from: view.text.indexOf('– En kerro'), to: view.text.length };
    const { drafts } = place([entry(AGE), entry('Varissaareen on satamasta neljä kilometriä')], second);
    expect(drafts.map(draft => draft.located)).toEqual([false, true]);
  });

  test('the same thing said twice of one passage is one entry; two things said of it are two', () => {
    const { drafts, duplicates } = place([
      entry(AGE, 'fact', 'Marketta on 71-vuotias.'),
      entry(`”${AGE}”`, 'fact', 'Marketta on 71-vuotias.'),
      entry(AGE, 'fact', 'Marketta täytti vuosia keväällä.'),
      entry(AGE, 'time', 'Marketta on 71-vuotias.')
    ]);
    expect(duplicates).toBe(1);
    expect(drafts.map(draft => [draft.kind, draft.text])).toEqual([
      ['fact', 'Marketta on 71-vuotias.'], ['fact', 'Marketta täytti vuosia keväällä.'], ['time', 'Marketta on 71-vuotias.']
    ]);
  });
});

describe('planLedger', () => {
  test('paragraphs and quoted lines go out; headings, scene breaks and the author\'s notes do not', () => {
    const plan = planLedger({ text: CHAPTER, build: builderFor(project()), deps: DEPS });
    expect(plan.blocked).toBeNull();
    expect(plan.batches).toHaveLength(1);
    const sent = plan.batches[0].text;
    expect(sent).toContain('Pekka Aaltonen ajoi punaisen lava-autonsa');
    expect(sent).toContain('Rakas Marketta, kirjoitan sinulle Varissaaresta');
    expect(sent).toContain('harmaat silmät olivat');
    for (const out of ['# Avain', '* * *', 'TODO', '<u>', '> Rakas']) expect(sent).not.toContain(out);
    expect(plan.maxChars).toBe(3000);
    // The reserve for a model that reasons anyway is part of the answer limit
    expect(plan.task.answerTokens).toBe(LEDGER_PASS.ANSWER_TOKENS + LEDGER_PASS.REASONING_TOKENS);
  });

  test('a long chapter is cut into batches of at most 3 000 characters, at paragraph ends', () => {
    const paragraph = (i) => `Kappale ${i}: Pekka souti Varissaareen ja laski airot veneen pohjalle, kun ranta tuli vastaan. Kello oli yhdeksän.`;
    const long = Array.from({ length: 90 }, (_unused, i) => paragraph(i + 1)).join('\n\n');
    const plan = planLedger({ text: long, build: builderFor(project()), deps: DEPS });
    expect(plan.batches.length).toBeGreaterThan(3);
    for (const batch of plan.batches) {
      expect(batch.text.length).toBeLessThanOrEqual(3000);
      expect(batch.text.startsWith('Kappale ')).toBe(true);
      expect(batch.text.endsWith('Kello oli yhdeksän.')).toBe(true);
    }
    // Nothing is left out and nothing is sent twice
    expect(plan.batches.map(batch => batch.text).join('\n\n')).toBe(long);
  });

  test('a small window gives smaller batches, never under the floor', () => {
    const long = Array.from({ length: 40 }, (_unused, i) => `Kappale ${i + 1}: Anna odotti satamassa varttia vaille kahdeksan ja katsoi, kuinka Tiira lähestyi.`).join('\n\n');
    const plan = planLedger({ text: long, build: builderFor(project(), { budgetChars: 7500 }), deps: DEPS });
    expect(plan.maxChars).toBeLessThan(3000);
    expect(plan.maxChars).toBeGreaterThanOrEqual(LEDGER_PASS.BATCH_MIN_CHARS);
  });

  test('blocked before any request: no text to read, a chapter marked Ei tekoälylle, a chapter that is not there', () => {
    expect(planLedger({ text: '# Otsikko\n\n* * *\n', build: builderFor(project()), deps: DEPS }).blocked)
      .toEqual({ reason: 'empty', message: 'Luvussa ei ole tekstiä, josta kirjauksia voisi poimia.' });
    const protectedBook = project();
    protectedBook.structure[1].noAI = true;
    expect(planLedger({ text: CHAPTER, build: builderFor(protectedBook), deps: DEPS, noAIMessage: MESSAGES.noAI }).blocked)
      .toEqual({ reason: 'noAI', message: MESSAGES.noAI });
    expect(planLedger({ text: CHAPTER, build: builderFor(project(), { chapterId: 'poissa' }), deps: DEPS }).blocked)
      .toMatchObject({ reason: 'no-chapter' });
  });
});

describe('runLedger', () => {
  const run = (answers, options = {}) => {
    const requests = fakeRequests(answers);
    const build = options.build || builderFor(options.book || project(), options.builder);
    const handle = runLedger({
      text: options.text || CHAPTER, build, request: requests.request, deps: DEPS, meta: { chapterId: 'c1' },
      makeId: () => 'l-testi', noAIMessage: MESSAGES.noAI, onProgress: options.onProgress
    });
    return { handle, requests, build };
  };
  const LONG = Array.from({ length: 60 }, (_unused, i) => `Kappale ${i + 1}: Risto Harju oli viisikymmentäkahdeksan ja kalastanut Kuurannan vesillä koko ikänsä, sanoi hän itse numero ${i + 1}.`).join('\n\n');

  test('one request for a short chapter, sent without reasoning at temperature 0, logged as Poimi kirjaukset', async () => {
    const { handle, requests } = run([answerOf(CLEAN)]);
    const result = await handle.done;
    expect(requests.sent).toHaveLength(1);
    const [sent] = requests.sent;
    expect(sent.system).toBe(TRIAL_SYSTEM);
    expect(sent.messages[0].content.startsWith('<teksti>\nPekka Aaltonen ajoi')).toBe(true);
    expect(sent.messages[0].content.endsWith('<ohje>\nPoimi tästä kohdasta kirjaukset jatkuvuuskirjaan.\n</ohje>')).toBe(true);
    expect(sent).toMatchObject({
      thinking: 'off', temperature: 0, maxTokens: LEDGER_PASS.ANSWER_TOKENS + LEDGER_PASS.REASONING_TOKENS,
      meta: { action: 'ledger', actionLabel: 'Poimi kirjaukset', instruction: '', chapterId: 'c1', runId: 'l-testi' }
    });
    expect(result).toMatchObject({
      runId: 'l-testi', outcome: 'ok', reason: null, batches: 1, done: 1, failed: [], unlocated: 0, duplicates: 0,
      model: 'cherry:deepseek-v4.1-flash-abliterated', logId: 'log-1', message: null
    });
    expect(result.drafts.map(draft => [draft.kind, draft.subject, draft.located])).toEqual([
      ['time', 'Pekka Aaltonen', true], ['fact', 'Marketta Lind', true], ['promise', 'Pekka Aaltonen', true]
    ]);
    for (const draft of result.drafts) expect(CHAPTER.slice(draft.from, draft.to)).toBe(draft.quote);
  });

  test('nothing in the result is the chapter\'s text: the run gives drafts and leaves the text as it was', async () => {
    const text = CHAPTER;
    const { handle } = run([answerOf(CLEAN)], { text });
    const result = await handle.done;
    expect(Object.keys(result).sort()).toEqual(['batches', 'done', 'drafts', 'duplicates', 'extra', 'failed', 'logId', 'message', 'model', 'outcome', 'reason', 'runId', 'unlocated']);
    expect(text).toBe(CHAPTER);
  });

  test('EI KIRJAUKSIA ends the run ok with no drafts', async () => {
    const { handle } = run([answerOf('EI KIRJAUKSIA')]);
    expect(await handle.done).toMatchObject({ outcome: 'ok', drafts: [], failed: [] });
  });

  test('a long chapter: one request per batch, the drafts placed in the whole text, progress after every batch', async () => {
    const quoteOf = (n) => `Kappale ${n}: Risto Harju oli viisikymmentäkahdeksan`;
    const seen = [];
    // Each answer quotes the first paragraph of the batch it was sent
    const answer = (options) => {
      const n = /Kappale (\d+):/.exec(options.messages[0].content)[1];
      return answerOf(entryText('Fakta', 'Risto Harju', quoteOf(n), `Risto on 58-vuotias (${n}).`));
    };
    const { handle, requests, build } = run([answer], { text: LONG, onProgress: (progress) => seen.push(progress), builder: { withMeasure: true } });
    const result = await handle.done;
    expect(result.batches).toBeGreaterThan(2);
    expect(requests.sent).toHaveLength(result.batches);
    expect(result.drafts).toHaveLength(result.batches);
    for (const draft of result.drafts) {
      expect(draft.located).toBe(true);
      expect(LONG.slice(draft.from, draft.to)).toBe(draft.quote);
    }
    expect(new Set(result.drafts.map(draft => draft.from)).size).toBe(result.batches);
    expect(seen[0]).toEqual({ batch: 0, batches: result.batches, found: 0 });
    expect(seen[seen.length - 1]).toEqual({ batch: result.batches, batches: result.batches, found: result.batches });
    // One measurement of characters per token for the whole run: the plan's, handed back with every batch
    const batchBuilds = build.calls.slice(1);
    expect(build.calls[0].measure).toBeUndefined();
    expect(batchBuilds).toHaveLength(result.batches);
    for (const call of batchBuilds) expect(call.measure).toEqual({ charsPerToken: 3, calibrated: true });
  });

  test('a builder that reports no measurement is called with the task alone', async () => {
    const { handle, build } = run([answerOf('EI KIRJAUKSIA')]);
    await handle.done;
    expect(build.calls.every(call => call.measure === undefined)).toBe(true);
  });

  test('an answer that cannot be read is a failed batch, never "no entries"; the readable ones are kept', async () => {
    const good = (options) => answerOf(entryText('Fakta', 'Risto Harju', `Kappale ${/Kappale (\d+):/.exec(options.messages[0].content)[1]}: Risto Harju oli viisikymmentäkahdeksan`, 'Risto on 58-vuotias.'));
    const { handle } = run([good, answerOf('Tässä osassa ei tapahdu mitään merkittävää.'), good], { text: LONG });
    const result = await handle.done;
    expect(result.outcome).toBe('partial');
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]).toMatchObject({ index: 1, reason: 'unparsed', message: 'Mallin vastausta ei voitu tulkita. Se ei ollut pyydetyssä muodossa.' });
    expect(result.failed[0].answer).toContain('ei tapahdu mitään');
    expect(result.reason).toBe('unparsed');
    expect(result.drafts.length).toBe(result.batches - 1);
  });

  test('two failed batches in a row end the run; with nothing read it has failed', async () => {
    const { handle, requests } = run([answerOf('', { text: '' })], { text: LONG });
    const result = await handle.done;
    expect(requests.sent).toHaveLength(2);
    expect(result).toMatchObject({ outcome: 'failed', reason: 'empty', message: 'Malli palautti tyhjän vastauksen.', drafts: [] });
    expect(result.done).toBe(2);
    expect(result.done).toBeLessThan(result.batches);
  });

  test('a failure of the request layer that every batch would meet ends the run at once, with its own sentence', async () => {
    const off = answerOf('', { ok: false, error: { code: 'ai_off', message: 'Tekoäly pois -asetus on päällä.' } });
    const { handle, requests } = run([off], { text: LONG });
    const result = await handle.done;
    expect(requests.sent).toHaveLength(1);
    expect(result).toMatchObject({ outcome: 'failed', reason: 'ai_off', message: 'Tekoäly pois -asetus on päällä.' });
  });

  test('a batch the Ei tekoälylle wire guard refused is one failed batch with the guard\'s sentence, and the run goes on', async () => {
    // The batch repeats a sentence of a protected chapter: main refuses it, nothing leaves the machine
    const guard = 'Kehotteessa on tekstiä luvusta ”Torstai-ilta”, joka on merkitty Ei tekoälylle (”Kaksikymmentäkolme, hän sanoi…”). Mitään ei lähetetty.';
    const refused = answerOf('', { ok: false, error: { code: 'protected', message: guard } });
    const good = (options) => answerOf(entryText('Fakta', 'Risto Harju', `Kappale ${/Kappale (\d+):/.exec(options.messages[0].content)[1]}: Risto Harju oli viisikymmentäkahdeksan`, 'Risto on 58-vuotias.'));
    const { handle, requests } = run([refused, good], { text: LONG });
    const result = await handle.done;
    expect(requests.sent).toHaveLength(result.batches);
    expect(result).toMatchObject({ outcome: 'partial', reason: 'protected', message: guard });
    expect(result.failed).toHaveLength(1);
    expect(result.drafts).toHaveLength(result.batches - 1);
  });

  test('a refusal, a prompt the model did not see whole and reasoning that used the whole limit are failures with their reasons', async () => {
    const cases = [
      [answerOf('', { refused: true }), 'refusal'],
      [answerOf(CLEAN, { promptTruncated: true }), 'prompt-truncated'],
      [answerOf('', { truncated: true, sawThinking: true }), 'reasoning-exhausted']
    ];
    for (const [answer, reason] of cases) {
      const result = await run([answer]).handle.done;
      expect(result).toMatchObject({ outcome: 'failed', reason, drafts: [] });
      expect(typeof result.message).toBe('string');
    }
  });

  test('an answer cut at the limit keeps its whole entries and drops the one that was cut mid-sentence', async () => {
    const cut = `${CLEAN}\n\n${entryText('Fakta', 'Varissaari', 'Varissaareen on satamasta neljä kilometriä', 'Varissaareen on satamasta neljä kilo')}`;
    const result = await run([answerOf(cut, { truncated: true })]).handle.done;
    expect(result.outcome).toBe('partial');
    expect(result.drafts).toHaveLength(3);
    expect(result.failed[0]).toMatchObject({ reason: 'max-tokens' });
    // An answer cut exactly after a whole sentence loses nothing
    const whole = await run([answerOf(CLEAN, { truncated: true })]).handle.done;
    expect(whole.drafts).toHaveLength(3);
  });

  test('Pysäytä: the request is cancelled, the run ends stopped and keeps what the batches before gave', async () => {
    const good = (options) => answerOf(entryText('Fakta', 'Risto Harju', `Kappale ${/Kappale (\d+):/.exec(options.messages[0].content)[1]}: Risto Harju oli viisikymmentäkahdeksan`, 'Risto on 58-vuotias.'));
    let handle = null;
    const stopping = () => { handle.cancel(); return answerOf('', { cancelled: true }); };
    const started = run([good, stopping], { text: LONG });
    handle = started.handle;
    const result = await handle.done;
    expect(started.requests.sent).toHaveLength(2);
    expect(started.requests.cancels()).toBeGreaterThanOrEqual(0);
    expect(result).toMatchObject({ outcome: 'stopped', reason: 'cancelled' });
    expect(result.drafts).toHaveLength(1);
  });

  test('a run cancelled while its first request is out cancels that request and sends no other', async () => {
    const { handle, requests } = run([answerOf('', { cancelled: true })], { text: LONG });
    handle.cancel();
    const result = await handle.done;
    expect(requests.sent).toHaveLength(1);
    expect(requests.cancels()).toBe(1);
    expect(result).toMatchObject({ outcome: 'stopped', reason: 'cancelled', drafts: [], done: 0 });
  });

  test('a chapter marked Ei tekoälylle sends nothing; marked during the run, the next batch is refused', async () => {
    const book = project();
    book.structure[1].noAI = true;
    const blocked = run([answerOf(CLEAN)], { book });
    expect(await blocked.handle.done).toMatchObject({ outcome: 'blocked', reason: 'noAI', message: MESSAGES.noAI, drafts: [] });
    expect(blocked.requests.sent).toHaveLength(0);

    const live = project();
    const good = (options) => {
      live.structure[1].noAI = true;      // the author marks the chapter while the first batch is out
      return answerOf(entryText('Fakta', 'Risto Harju', `Kappale ${/Kappale (\d+):/.exec(options.messages[0].content)[1]}: Risto Harju oli viisikymmentäkahdeksan`, 'Risto on 58-vuotias.'));
    };
    const during = run([good], { book: live, text: LONG });
    const result = await during.handle.done;
    expect(during.requests.sent).toHaveLength(1);
    expect(result.outcome).toBe('partial');
    expect(result.failed[0]).toMatchObject({ reason: 'noAI', message: MESSAGES.noAI });
    expect(result.drafts).toHaveLength(1);
  });

  test('an empty chapter is blocked with its reason, and a broken builder fails the run without throwing', async () => {
    expect(await run([answerOf(CLEAN)], { text: '\n\n' }).handle.done)
      .toMatchObject({ outcome: 'blocked', reason: 'empty', message: 'Luvussa ei ole tekstiä, josta kirjauksia voisi poimia.' });
    const broken = run([answerOf(CLEAN)], { build: () => { throw new Error('rikki'); } });
    const result = await broken.handle.done;
    expect(result.outcome).toBe('failed');
    expect(result.message).toBe('Kirjausten poiminta epäonnistui odottamatta. (rikki)');
  });

  test('a listener that throws does not end the run', async () => {
    const { handle } = run([answerOf(CLEAN)], { onProgress: () => { throw new Error('kuuntelija'); } });
    expect(await handle.done).toMatchObject({ outcome: 'ok' });
  });
});

describe('extractionReport: what the command tells when its run ends', () => {
  test('new entries: how many and in which chapter, where they are decided, and the way to them', () => {
    expect(extractionReport({ outcome: 'ok' }, { added: 6 }, 'Kirjasto')).toEqual({
      show: 'notice', kind: 'success', text: 'Poiminta valmis: 6 uutta kirjausta luvussa ”Kirjasto”.',
      detail: 'Kirjaus on voimassa vasta, kun vahvistat sen Jatkuvuuskirjassa.', keep: false, open: true
    });
    expect(extractionReport({ outcome: 'ok' }, { added: 1 }, '').text).toBe('Poiminta valmis: 1 uusi kirjaus.');
  });

  test('nothing new is a finished run, not a failure', () => {
    expect(extractionReport({ outcome: 'ok' }, { added: 0 }, 'Avain')).toEqual({
      show: 'notice', kind: 'success', text: 'Poiminta valmis luvussa ”Avain”. Ei uusia kirjauksia.', detail: undefined, keep: false, open: false
    });
  });

  test('a run cut short says so and stays; a stopped one says what was ready', () => {
    expect(extractionReport({ outcome: 'partial', message: 'Vastaus katkesi kesken.' }, { added: 3 }, 'Varissaari')).toMatchObject({
      kind: 'warning', text: 'Poiminta jäi kesken luvussa ”Varissaari”: osa luvusta jäi lukematta. 3 uutta kirjausta ehti valmistua.',
      detail: 'Vastaus katkesi kesken. Kirjaus on voimassa vasta, kun vahvistat sen Jatkuvuuskirjassa.', keep: true, open: true
    });
    expect(extractionReport({ outcome: 'partial' }, { added: 0 }, 'Varissaari')).toMatchObject({
      text: 'Poiminta jäi kesken luvussa ”Varissaari”: osa luvusta jäi lukematta.', detail: undefined, keep: true, open: false
    });
    // A part the wire guard refused (it repeats a sentence of a chapter marked Ei tekoälylle): the guard's own sentence is the reason
    const guard = 'Kehotteessa on tekstiä luvusta ”Torstai-ilta”, joka on merkitty Ei tekoälylle (”Kaksikymmentäkolme, hän sanoi…”). Mitään ei lähetetty.';
    expect(extractionReport({ outcome: 'partial', message: guard }, { added: 0 }, 'Varissaari').detail).toBe(guard);
    expect(extractionReport({ outcome: 'stopped' }, { added: 0 }, 'Avain')).toMatchObject({ kind: 'info', text: 'Pyyntö pysäytettiin.', keep: false, open: false });
    expect(extractionReport({ outcome: 'stopped' }, { added: 2 }, 'Avain')).toMatchObject({
      kind: 'info', text: 'Poiminta pysäytettiin luvussa ”Avain”. 2 uutta kirjausta ehti valmistua.', open: true
    });
  });

  test('a blocked run gives its reason as a warning', () => {
    expect(extractionReport({ outcome: 'blocked', message: MESSAGES.noAI }, null, 'Avain')).toMatchObject({ kind: 'warning', text: MESSAGES.noAI, keep: false, open: false });
    expect(extractionReport({ outcome: 'blocked' }, null, 'Avain').text).toBe('Luvussa ei ole tekstiä, josta kirjauksia voisi poimia.');
  });

  test('a failure reads <Toiminto> epäonnistui: <syy>. with one full stop, names its chapter and stays', () => {
    expect(extractionReport({ outcome: 'failed', message: 'Mallin vastausta ei voitu tulkita. Se ei ollut pyydetyssä muodossa.' }, null, 'Kirjasto')).toEqual({
      show: 'notice', kind: 'error',
      text: 'Luvun ”Kirjasto” kirjausten poiminta epäonnistui: Mallin vastausta ei voitu tulkita. Se ei ollut pyydetyssä muodossa.',
      detail: undefined, keep: true, open: false
    });
    expect(extractionReport({ outcome: 'failed', message: null }, null, '').text).toBe('Kirjausten poiminta epäonnistui: tuntematon virhe.');
  });

  test('the switch and a stop are shown as they are, never inside "epäonnistui"', () => {
    expect(extractionReport({ outcome: 'failed', message: 'Tekoäly pois -asetus on päällä.' }, null, 'Avain'))
      .toMatchObject({ kind: 'warning', text: 'Tekoäly pois -asetus on päällä.', keep: false });
    expect(extractionReport({ outcome: 'failed', message: 'Pyyntö pysäytettiin.' }, null, 'Avain'))
      .toMatchObject({ kind: 'info', text: 'Pyyntö pysäytettiin.' });
  });

  test('a run whose project was closed tells nothing', () => {
    expect(extractionReport({ outcome: 'dropped' }, null, 'Avain')).toEqual({ show: 'none' });
  });
});

// The P11 follow-up 1: an answer that came but was not in the asked format says so on its usage row
describe('an unreadable answer is marked on its usage row (markUnusable)', () => {
  test('runLedger tells of an unparsed answer, never of a readable one or of EI KIRJAUKSIA', async () => {
    const marks = [];
    const markUnusable = (given, reason) => marks.push([given.logId, reason]);
    const go = (text) => runLedger({
      text: CHAPTER, build: builderFor(project()), request: fakeRequests([answerOf(text, { logId: 'log-l' })]).request,
      deps: DEPS, meta: { chapterId: 'c1' }, markUnusable
    }).done;
    await go('Luvussa on paljon kiinnostavaa, mutta en osaa sanoa siitä kirjauksia.');
    expect(marks.length).toBeGreaterThan(0);
    expect(marks.every(([id, reason]) => id === 'log-l' && reason === 'unreadable')).toBe(true);
    const before = marks.length;
    await go(CLEAN);
    await go('EI KIRJAUKSIA');
    expect(marks).toHaveLength(before);
  });
});
