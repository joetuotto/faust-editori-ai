/**
 * @jest-environment node
 */
// Long-manuscript stage P9: Liminal Engine's conversation, its history, the role of a question, the rules, the request
// and what an answer's actions can do now (src/services/ai/assistantSession.js)
const {
  ASSISTANT, ASKING_RULE, ASSISTANT_RULES, ASSISTANT_TEXT, ACTION_REASONS,
  createTurn, appendTurn, updateTurn, answeredPairs, recapLine, protectedPairs, createPairGuard, historyForRequest, historyBudget,
  asksForText, asksToChange, quotedPassages, questionNames, requestRole, assistantRules, openChapterLabel, assistantTask, assistantRequest,
  plainAnswer, askingOf, answerFromResult, questionTarget, draftOf, answerActions, startQuestion, chapterTextNow, prepareRequest,
  followsUp, previousTurnBlock, chosenRole, choiceAfter, questionReading
} = require('../../src/services/ai/assistantSession');
const { buildContext } = require('../../src/services/ai/contextBuilder');
const { relocateTarget } = require('../../src/editor/suggestionModel');
const { reasonText } = require('../../src/services/ai/aiClient');
const { AI_OFF_SENTENCE } = require('../../src/services/format.fi');

const AT = '2026-11-29T10:00:00.000Z';
const q = (text, extra) => createTurn('user', text, AT, extra);
const a = (text, extra = {}) => createTurn('assistant', text, AT, { status: 'done', ...extra });

describe('turns', () => {
  test('a turn has an id, its role, its text and its time; extra fields stay', () => {
    const turn = createTurn('user', 'Kuka on Pekka?', AT, { chapterId: 'c1' });
    expect(turn).toMatchObject({ role: 'user', text: 'Kuka on Pekka?', at: AT, chapterId: 'c1' });
    expect(turn.id).toMatch(/^t\d+$/);
    expect(createTurn('assistant', 'Vastaus.', Date.parse(AT)).at).toBe(AT);
    expect(createTurn('muu', null, AT)).toMatchObject({ role: 'user', text: '' });
    expect(createTurn('user', 'x', AT).id).not.toBe(createTurn('user', 'x', AT).id);
  });

  test('appendTurn keeps at most MAX_TURNS and never starts with an answer; updateTurn changes one turn', () => {
    let turns = [];
    for (let i = 0; i < ASSISTANT.MAX_TURNS + 3; i += 1) turns = appendTurn(turns, i % 2 === 0 ? q(`Kysymys ${i}`) : a(`Vastaus ${i}`));
    expect(turns.length).toBeLessThanOrEqual(ASSISTANT.MAX_TURNS);
    expect(turns[0].role).toBe('user');
    const one = q('Mitä?');
    const changed = updateTurn([one, a('')], one.id, { text: 'Mitä nyt?' });
    expect(changed[0].text).toBe('Mitä nyt?');
    expect(changed[1].text).toBe('');
    expect(appendTurn(null, one)).toEqual([one]);
  });
});

describe('historyForRequest: what of the conversation goes with the next request', () => {
  test('every answered question goes as it is, as turns of the user and the assistant', () => {
    const turns = [q('Kuka on Marketta?'), a('Marketta Lind on Pekan täti.'), q('Minkä ikäinen hän on?'), a('Hän on 71-vuotias.')];
    const history = historyForRequest(turns, 10000);
    expect(history.messages).toEqual([
      { role: 'user', content: 'Kuka on Marketta?' },
      { role: 'assistant', content: 'Marketta Lind on Pekan täti.' },
      { role: 'user', content: 'Minkä ikäinen hän on?' },
      { role: 'assistant', content: 'Hän on 71-vuotias.' }
    ]);
    expect(history).toMatchObject({ recap: '', folded: 0, kept: 2, keptFrom: 0 });
    expect(history.chars).toBe(turns.reduce((sum, turn) => sum + turn.text.length, 0));
  });

  test('a failed, empty or streaming answer and its question are not part of what the model is told', () => {
    const turns = [
      q('Ensimmäinen?'), a('', { status: 'error', error: 'Vastaus epäonnistui: aikakatkaisu.' }),
      q('Toinen?'), a('Toinen vastaus.'),
      q('Kolmas?'), a('Kesken', { status: 'streaming' })
    ];
    expect(answeredPairs(turns).map(pair => pair.question.text)).toEqual(['Toinen?']);
    expect(historyForRequest(turns, 10000).messages.map(m => m.content)).toEqual(['Toinen?', 'Toinen vastaus.']);
    // A cut answer and a stopped one with text are what the author saw: they go
    const cut = [q('Pitkä?'), a('Hän avasi oven ja', { status: 'cut' }), q('Pysäytetty?'), a('Osa vastausta.', { status: 'stopped' })];
    expect(historyForRequest(cut, 10000).kept).toBe(2);
  });

  test('over the budget the oldest questions are folded into one short recap line, without a gap in what is kept', () => {
    const long = 'ä'.repeat(900);
    const turns = [
      q('Missä Varissaari on?'), a(long),
      q('Kuka asuu Lehtolassa?'), a(long),
      q('Entä hänen veljensä?'), a('Ilmari Lind.')
    ];
    const history = historyForRequest(turns, 1200);
    expect(history.folded).toBe(2);
    expect(history.kept).toBe(1);
    expect(history.keptFrom).toBe(4);
    expect(history.messages.map(m => m.content)).toEqual(['Entä hänen veljensä?', 'Ilmari Lind.']);
    expect(history.recap).toBe('Aiemmin tässä keskustelussa kirjailija kysyi: ”Missä Varissaari on?”; ”Kuka asuu Lehtolassa?”.');
    expect(history.recap.length).toBeLessThanOrEqual(ASSISTANT.RECAP_MAX_CHARS);
    // The recap block is counted with the turns
    expect(history.chars).toBeGreaterThan('Entä hänen veljensä?Ilmari Lind.'.length + history.recap.length);
    // A newer pair that does not fit folds everything before it too
    const big = [q('Vanha?'), a('Lyhyt.'), q('Iso?'), a(long)];
    expect(historyForRequest(big, 700)).toMatchObject({ folded: 2, kept: 0, keptFrom: null, messages: [] });
  });

  test('the recap line quotes each folded question briefly and keeps the newest when there are many', () => {
    expect(recapLine([])).toBe('');
    const many = Array.from({ length: 30 }, (_, i) => `Kysymys numero ${i + 1} Annan ja Pekan välisestä riidasta, joka alkoi Kuurannassa?`);
    const line = recapLine(many);
    expect(line.length).toBeLessThanOrEqual(ASSISTANT.RECAP_MAX_CHARS);
    expect(line).toMatch(/^Aiemmin tässä keskustelussa kirjailija kysyi: \(\d+ aiempaa kysymystä\) ”/);
    expect(line).toContain('Kysymys numero 30');
    expect(line).not.toContain('Kysymys numero 1 ');
    const longQuestion = recapLine(['Hyvin pitkä kysymys ' + 'öljylamppu '.repeat(30)]);
    expect(longQuestion).toMatch(/…”\.$/);
  });

  test('the earlier turns may take a share of the prompt\'s room, never more than the cap', () => {
    expect(historyBudget({ promptBudgetChars: 10000 })).toBe(Math.floor(10000 * 0.9 * ASSISTANT.HISTORY_SHARE));
    expect(historyBudget({ promptBudgetChars: 1000000 })).toBe(ASSISTANT.HISTORY_MAX_CHARS);
    expect(historyBudget(null)).toBe(0);
  });
});

describe('the role of a question: prose only when the author asks for text to insert', () => {
  test.each([
    'Kirjoita kaksi virkettä, joissa Anna saapuu saarelle.',
    'kirjoita uudelleen tämä kappale lyhyemmin',
    'Jatka kohtausta Pekan näkökulmasta.',
    'Lyhennä valittua kohtaa.',
    'Laajenna tätä repliikkiä.',
    'Muotoile tämä virke uudelleen.',
    'Voisitko kirjoittaa Marketan vuorosanan?',
    'Voitko jatkaa tästä?',
    'Ehdota kolme vaihtoehtoista avausvirkettä.',
    'Ehdota luvulle uusi lopetus.',
    'Keksi Pekalle repliikki, jossa hän valehtelee.',
    'Anna kaksi versiota tästä lauseesta.',
    '”Kirjoita” lyhyt kohtaus satamasta.',
    'Write the opening line again.',
    // Fix round 1 of the stage (A-03): requests for text that were read as talk
    'Saisinko kolme vaihtoehtoista avausvirkettä tälle luvulle?',
    'Tee tästä kappaleesta lyhyempi.',
    'Tarvitsen lopetusvirkkeen tälle luvulle.',
    'Haluaisin, että kirjoitat kohtauksen satamasta.',
    'Kirjoita minulle kohtaus satamasta.',
    'Keksi loppukappale.'
  ])('asks for text: %s', (question) => {
    expect(asksForText(question)).toBe(true);
    expect(requestRole(question)).toBe('prose');
  });

  test.each([
    'Kuka on Marketta Lind?',
    'Minkä väriset silmät Annalla on?',
    'Kirjoitinko Annan silmät jo aiemmin vihreiksi?',
    'Mitä Pekka lupasi luvussa 1?',
    'Onko tässä luvussa liikaa adjektiiveja?',
    'Ehdota, mitä Anna voisi tehdä seuraavaksi.',
    'Anna palaute tästä kohtauksesta?',
    'Keksi idea Pekan ja Annan kohtaukseen.',
    'Miksi Risto lähti?',
    '',
    '   ',
    // Fix round 1 of the stage (C-01): talk that was read as a request for text
    'Anna avasi oven kohtauksessa kolme. Miksi?',
    'Anna jatkoi matkaa yksin, eikö?',
    'Anna sanoi lauseen, jota en muista. Mikä se oli?',
    'Haluan kirjoittaa riidan itse. Mistä aloittaisin?',
    'Haluaisin jatkaa tätä huomenna, mitä pitäisi muistaa?',
    'Korjaa minua, jos olen väärässä: onko Pekka Annan veli?',
    'Muokkaa ajatusta: mitä jos Marketta ei myykään mökkiä?',
    'Jatka keskustelua: mitä mieltä olet Pekasta?',
    'Voitko korjata käsitykseni: onko Risto naimisissa?',
    'Tee lista luvun henkilöistä.',
    'Kirjoita yhteenveto tästä luvusta.',
    'Anna virkeä vastaus.'
  ])('is talk: %s', (question) => {
    expect(asksForText(question)).toBe(false);
    expect(requestRole(question)).toBe('analysis');
  });

  // Stage P10, fix round 2 (A-05): of the requests for text, those that change a passage that is already there
  test.each([
    'Muotoile virke ”Hän oli valehdellut.” iskevämmäksi ja ehdota muutos suoraan tekstiin.',
    'Lyhennä virke ”Hän oli valehdellut.”',
    'Muotoile tämä virke uudelleen.',
    'kirjoita uudelleen tämä kappale lyhyemmin',
    'Laajenna tätä repliikkiä.',
    'Voisitko korjata virkkeen ”Hän oli valehdellut.”?',
    'Ehdota parempi muotoilu virkkeelle ”Keittiössä tuoksui kardemumma.”',
    'Tee tästä kappaleesta lyhyempi.',
    'Tee virkkeestä ”Hän oli valehdellut.” iskevämpi.',
    'Write the opening line again.',
    'Hio «Keittiössä tuoksui kardemumma.»'
  ])('asks to change a passage: %s', (question) => {
    expect(asksToChange(question)).toBe(true);
    expect(requestRole(question)).toBe('prose');
  });

  test.each([
    'Kirjoita kaksi virkettä, joissa Anna saapuu saarelle.',
    'Kirjoita jatko virkkeelle ”Hän oli valehdellut.”',
    'Jatka kohtausta Pekan näkökulmasta.',
    'Kirjoita kohtaus, jossa Anna sanoo ”Tämä on parempi.”',
    'Ehdota kolme vaihtoehtoista avausvirkettä.',
    'Ehdota kolme muotoilua virkkeelle ”Hän oli valehdellut.”',
    'Muotoile virke ”Hän oli valehdellut.” kahdella tavalla.',
    'Anna kaksi versiota tästä lauseesta.',
    'Keksi loppukappale.',
    '”Kirjoita” lyhyt kohtaus satamasta.',
    // Talk stays talk
    'Mitä mieltä olet virkkeestä ”Hän oli valehdellut.”?',
    'Korjaa minua, jos olen väärässä: onko Pekka Annan veli?',
    ''
  ])('is not a change of a passage: %s', (question) => {
    expect(asksToChange(question)).toBe(false);
  });

  test('a change is read from the words outside the quotes, and a name of the book is not a verb', () => {
    // The quote's own words decide nothing: a comparative inside it does not make Tee a change
    expect(asksToChange('Tee kohtaus, jossa Anna sanoo ”Tämä on parempi.”')).toBe(false);
    expect(asksToChange('Anna parempi muotoilu virkkeelle ”Hän oli valehdellut.”')).toBe(true);
    expect(asksToChange('Anna parempi muotoilu virkkeelle ”Hän oli valehdellut.”', { names: ['Anna Virta'] })).toBe(false);
    expect(quotedPassages('Korjaa ”Hän oli valehdellut.” ja "Anna lähti." sekä «Pekka nauroi.» ja ”x”')).toEqual(['Hän oli valehdellut.', 'Anna lähti.', 'Pekka nauroi.']);
    expect(quotedPassages('Ei lainauksia.')).toEqual([]);
    expect(quotedPassages(null)).toEqual([]);
  });

  test('in Kysyvä tila every question is talk', () => {
    expect(requestRole('Kirjoita kohtaus.', { asking: true })).toBe('analysis');
    expect(requestRole('Kirjoita kohtaus.', { asking: false })).toBe('prose');
  });

  test('a first word that is a name of the book is the name, not a verb (Anna is not antaa); in lower case it is the verb', () => {
    const names = ['Anna Virta', 'Pekka', 'avain'];
    expect(asksForText('Anna kaksi versiota tästä lauseesta.')).toBe(true);
    expect(asksForText('Anna kaksi versiota tästä lauseesta.', { names })).toBe(false);
    expect(requestRole('Anna kaksi versiota tästä lauseesta.', { names })).toBe('analysis');
    expect(asksForText('anna kaksi versiota tästä lauseesta.', { names })).toBe(true);
    // A name elsewhere changes nothing
    expect(asksForText('Kirjoita Annalle repliikki.', { names })).toBe(true);
    // The book's names: Tarinakansio's names and aliases and the character list
    const project = { codex: [{ id: 'a', name: 'Anna Virta', aliases: ['Annu'] }], characters: [{ name: 'Pekka Lind' }], structure: [] };
    expect(questionNames(project)).toEqual(expect.arrayContaining(['Anna Virta', 'Annu', 'Pekka Lind']));
    expect(asksForText('Annu jatkoi matkaa.', { names: questionNames(project) })).toBe(false);
  });
});

describe('the rules and the task of the assistant profile', () => {
  test('the base rules always; the open chapter, the selection, Kysyvä tila and a text request when they apply', () => {
    const base = [ASSISTANT_RULES.material, ASSISTANT_RULES.blocks, ASSISTANT_RULES.conversation, ASSISTANT_RULES.brevity, ASSISTANT_RULES.plain];
    expect(assistantRules()).toEqual(base);
    expect(assistantRules({ chapterLabel: 'luku 3: ”Varissaari”' })).toEqual([...base, 'Kirjailijalla on auki luku 3: ”Varissaari”.']);
    // A request for text reads the summaries of the chapters before only (C-04): the blocks rule names <aiemmat_luvut>
    const earlier = [ASSISTANT_RULES.material, ASSISTANT_RULES.blocksEarlier, ASSISTANT_RULES.conversation, ASSISTANT_RULES.brevity, ASSISTANT_RULES.plain];
    expect(assistantRules({ role: 'prose' })).toEqual([...earlier, ASSISTANT_RULES.text]);
    expect(ASSISTANT_RULES.blocks).toContain('<kirjan_luvut>');
    expect(ASSISTANT_RULES.blocksEarlier).toContain('<aiemmat_luvut>');
    expect(ASSISTANT_RULES.plain).toMatch(/ilman markdown-merkintöjä/);
    expect(assistantRules({ asking: true, role: 'prose' })).toEqual([...base, ASKING_RULE]);
    expect(assistantRules({ hasSelection: true })).toEqual([...base, ASSISTANT_RULES.selection]);
    expect(assistantRules({ hasSelection: true, asking: true })).toEqual([...base, ASSISTANT_RULES.selectionAsking, ASKING_RULE]);
    expect(assistantRules({ recap: true })).toEqual([...base, ASSISTANT_RULES.recap]);
    // A protected chapter: neither its name nor the selection is told
    expect(assistantRules({ blocked: true, chapterLabel: 'luku 2: ”Salainen”', hasSelection: true })).toEqual([...base, ASSISTANT_RULES.blockedChapter]);
    expect(ASKING_RULE).toMatch(/^Kysyvä tila on päällä: älä kirjoita/);
    expect(ASSISTANT_TEXT.askingHint).toBe('Liminal Engine kysyy ja ehdottaa vaihtoehtoja, mutta ei kirjoita tekstiä.');
  });

  test('the open chapter is named by its number in reading order and its title', () => {
    const chapters = [{ id: 'c1', title: 'Avain' }, { id: 'c2', title: ' Kirjasto ' }, { id: 'c3', title: '' }];
    expect(openChapterLabel(chapters, 'c2')).toBe('luku 2: ”Kirjasto”');
    expect(openChapterLabel(chapters, 'c3')).toBe('luku 3');
    expect(openChapterLabel(chapters, 'x')).toBe('');
    expect(openChapterLabel(null, 'c1')).toBe('');
  });

  test('the task: the question is the instruction, the selection the payload, the earlier turns its overhead', () => {
    const task = assistantTask({ question: '  Kuka on Anna? ', role: 'analysis', hasSelection: true, chapterLabel: 'luku 1: ”Avain”', overheadChars: 812.7 });
    expect(task).toMatchObject({
      id: 'assistant', instruction: 'Kuka on Anna?', instructionLabel: 'kysymys', payloadTag: 'valinta', payloadLabel: 'valinta',
      answerTokens: ASSISTANT.ANSWER_TOKENS.analysis, overheadChars: 812
    });
    expect(task.rules).toContain(ASSISTANT_RULES.selection);
    expect(task.summariesAll).toBe(true);
    expect(assistantTask({ question: 'Kirjoita.', role: 'prose' })).toMatchObject({ payloadTag: null, answerTokens: ASSISTANT.ANSWER_TOKENS.prose, summariesAll: false });
    expect(assistantTask({ question: 'Kirjoita.', role: 'prose', asking: true }).summariesAll).toBe(true);
    expect(assistantTask({ question: 'Mitä?', hasSelection: true, blocked: true }).payloadTag).toBeNull();
  });

  test('the request: the built system text, the earlier turns, the recap at the start of the new question\'s turn', () => {
    const built = { system: 'JÄRJESTELMÄ', messages: [{ role: 'user', content: '<kysymys>\nEntä hänen veljensä?\n</kysymys>' }], blocked: null };
    const history = { messages: [{ role: 'user', content: 'Kuka asuu Lehtolassa?' }, { role: 'assistant', content: 'Marketta Lind.' }], recap: 'Aiemmin tässä keskustelussa kirjailija kysyi: ”Missä?”.' };
    expect(assistantRequest(built, history)).toEqual({
      system: 'JÄRJESTELMÄ',
      messages: [
        { role: 'user', content: 'Kuka asuu Lehtolassa?' },
        { role: 'assistant', content: 'Marketta Lind.' },
        { role: 'user', content: '<aiempi_keskustelu>\nAiemmin tässä keskustelussa kirjailija kysyi: ”Missä?”.\n</aiempi_keskustelu>\n\n<kysymys>\nEntä hänen veljensä?\n</kysymys>' }
      ]
    });
    expect(assistantRequest(built, { messages: [], recap: '' }).messages).toEqual([built.messages[0]]);
    expect(assistantRequest({ ...built, blocked: 'noAI' }, history)).toBeNull();
    expect(assistantRequest({ system: 'x', messages: [] }, history)).toBeNull();
    expect(assistantRequest(null, history)).toBeNull();
  });
});

describe('the answer as a turn (answerFromResult)', () => {
  const ok = { ok: true, text: 'Annan silmät ovat vihreät.', stopReason: 'end_turn', model: 'cherry:analyysi-malli', ms: 8400, logMeta: { requestLogId: 'log-1' } };

  test('a finished answer, one cut by its limit, and a stop with and without text', () => {
    expect(answerFromResult(ok)).toEqual({ status: 'done', text: 'Annan silmät ovat vihreät.', note: null, error: null, model: 'cherry:analyysi-malli', ms: 8400, logMeta: { requestLogId: 'log-1' } });
    expect(answerFromResult({ ...ok, stopReason: 'max_tokens' })).toMatchObject({ status: 'cut', note: 'vastaus katkesi' });
    expect(answerFromResult({ ...ok, cancelled: true, text: '' }, 'Annan silmät')).toMatchObject({ status: 'stopped', text: 'Annan silmät', note: 'pysäytetty' });
    expect(answerFromResult({ ok: true, cancelled: true, text: '' })).toMatchObject({ status: 'stopped', text: '', error: 'Pysäytetty ennen vastausta.' });
  });

  test('a failure reads Vastaus epäonnistui: <syy>.; the stop, the switch and the wire guard are said as they are', () => {
    expect(answerFromResult({ ok: false, error: { message: 'Tekoälypyyntö epäonnistui: yhteys katkesi.' } }))
      .toMatchObject({ status: 'error', error: 'Vastaus epäonnistui: yhteys katkesi.' });
    expect(answerFromResult({ ok: false, error: { message: AI_OFF_SENTENCE } }).error).toBe(AI_OFF_SENTENCE);
    expect(answerFromResult({ ok: false, error: { message: reasonText('cancelled') } }).error).toBe('Pyyntö pysäytettiin.');
    const wire = 'Kehotteessa on tekstiä luvusta ”Varissaari”, joka on merkitty Ei tekoälylle (”Saarella ei ollut…”). Mitään ei lähetetty.';
    expect(answerFromResult({ ok: false, error: { message: wire } }).error).toBe(wire);
    expect(answerFromResult({ ok: true, text: '', stopReason: 'end_turn' }).error).toBe('Vastaus epäonnistui: malli palautti tyhjän vastauksen.');
    expect(answerFromResult({ ok: true, text: '', stopReason: 'refusal' }).error).toBe('Vastaus epäonnistui: malli kieltäytyi vastaamasta.');
    expect(answerFromResult(null)).toMatchObject({ status: 'error', error: 'Vastaus epäonnistui: tuntematon virhe.' });
  });
});

describe('what an answer\'s actions can do now (answerActions)', () => {
  const TEXT = 'Ilta pimeni. Åke käveli hitaasti pitkin öistä rantaa. Loppu.';
  const PASSAGE = 'Åke käveli hitaasti pitkin öistä rantaa.';
  const start = TEXT.indexOf(PASSAGE);
  const target = questionTarget('c1', { text: PASSAGE, start, end: start + PASSAGE.length }, 3);
  const asked = q('Lyhennä tätä.', { target });
  const plain = q('Kuka on Åke?');
  const answer = a('Åke käveli rantaa.', { requestRole: 'prose' });
  const here = (extra = {}) => ({ chapterId: 'c1', epoch: 3, view: 'editor', blocked: false, draftWaits: false, text: TEXT, titleOf: () => 'Ranta', relocate: relocateTarget, ...extra });

  test('a question about a selection offers all three; another question no Ehdota valintaan', () => {
    expect(answerActions(answer, asked, here())).toEqual({
      draft: { reason: null, title: ASSISTANT_TEXT.draftTip },
      suggest: { reason: null, title: ASSISTANT_TEXT.suggestTip },
      copy: { reason: null, title: ASSISTANT_TEXT.copyTip }
    });
    expect(answerActions(answer, plain, here())).toMatchObject({ draft: { reason: null }, suggest: null, copy: { reason: null } });
  });

  // Fix round 1 of the stage, A-02: a comment is not put over the author's words
  test('an answer to talk: Ehdota valintaan waits with its reason, and Lisää luonnoksena says the answer goes in as it is', () => {
    const talk = a('Virke on pitkä mutta toimiva. Voisit harkita sen jakamista kahtia.', { requestRole: 'analysis' });
    const actions = answerActions(talk, q('Mitä mieltä olet tästä virkkeestä?', { target }), here());
    expect(actions.suggest).toEqual({ reason: ACTION_REASONS.notText, title: ASSISTANT_TEXT.suggestTip });
    // The P9 follow-up (D-1): the way to a text request is the choice under the field
    expect(ACTION_REASONS.notText).toBe('Vastaus on keskustelua, ei muutettua tekstiä. Kirjoita kysymys uudelleen ja valitse kentän alta Tekstipyyntö. Kysyvässä tilassa jokainen vastaus on keskustelua.');
    expect(actions.draft).toEqual({ reason: null, title: ASSISTANT_TEXT.draftTipTalk });
    expect(actions.copy).toEqual({ reason: null, title: ASSISTANT_TEXT.copyTip });
  });

  test('an answer without text, a failure, a streaming answer: nothing; an answer given in Kysyvä tila: Kopioi only', () => {
    const none = { draft: null, suggest: null, copy: null };
    expect(answerActions(a(''), asked, here())).toEqual(none);
    expect(answerActions(a('x', { status: 'error' }), asked, here())).toEqual(none);
    expect(answerActions(a('Kesken', { status: 'streaming' }), asked, here())).toEqual(none);
    expect(answerActions(plain, null, here())).toEqual(none);
    expect(answerActions(a('Mitä Åke haluaa tässä kohdassa?', { asking: true }), asked, here())).toEqual({ draft: null, suggest: null, copy: { reason: null, title: ASSISTANT_TEXT.copyTip } });
  });

  // Fix round 1, C-03 and A-05: the write flow's rule, the whole sentences only
  test('an answer that stopped short goes into a draft up to its last whole sentence; without one, Lisää luonnoksena waits', () => {
    const cut = a('Ilta pimeni. Åke käveli hitaasti pitkin ', { status: 'cut', requestRole: 'prose' });
    expect(draftOf(cut)).toEqual({ text: 'Ilta pimeni.', stop: 'cut' });
    expect(answerActions(cut, plain, here()).draft).toEqual({ reason: null, title: ASSISTANT_TEXT.draftTipCut });
    const stopped = a('Taivas oli ollut kirk', { status: 'stopped', requestRole: 'prose' });
    expect(draftOf(stopped)).toEqual({ text: '', stop: 'stopped' });
    expect(answerActions(stopped, plain, here()).draft).toEqual({ reason: ACTION_REASONS.noWholeSentence, title: ASSISTANT_TEXT.draftTipCut });
    expect(draftOf(answer)).toEqual({ text: 'Åke käveli rantaa.', stop: null });
  });

  test('Lisää luonnoksena waits with its reason: no chapter on screen, the card view, Ei tekoälylle, a draft already waiting', () => {
    expect(answerActions(answer, plain, here({ view: 'none' })).draft.reason).toBe(ACTION_REASONS.noChapter);
    expect(answerActions(answer, plain, here({ chapterId: null })).draft.reason).toBe('Avaa ensin luku.');
    expect(answerActions(answer, plain, here({ view: 'cards' })).draft.reason).toBe('Kätke ensin korttinäkymä.');
    expect(answerActions(answer, plain, here({ blocked: true })).draft.reason).toBe('Luku on merkitty ”Ei tekoälylle”: siihen ei lisätä tekoälyn tekstiä.');
    expect(answerActions(answer, plain, here({ draftWaits: true })).draft.reason).toBe('Luvussa odottaa jo luonnos. Hyväksy tai hylkää se ensin.');
  });

  test('Ehdota valintaan only while the selection still stands in the same chapter and project', () => {
    expect(answerActions(answer, asked, here({ chapterId: 'c2' })).suggest.reason).toBe('Valinta on luvussa ”Ranta”. Avaa ensin se luku.');
    expect(answerActions(answer, asked, here({ chapterId: 'c2', titleOf: () => '' })).suggest.reason).toBe('Valinta on toisessa luvussa. Avaa ensin se luku.');
    expect(answerActions(answer, asked, here({ epoch: 4 })).suggest.reason).toBe(ACTION_REASONS.otherProject);
    expect(answerActions(answer, asked, here({ text: TEXT.replace('hitaasti', 'nopeasti') })).suggest.reason).toBe('Valittu kohta on muuttunut kysymyksen jälkeen.');
    // Moved but still there once: it stands
    expect(answerActions(answer, asked, here({ text: `Uusi alku. ${TEXT}` })).suggest.reason).toBeNull();
    expect(answerActions(answer, asked, here({ blocked: true })).suggest.reason).toBe(ACTION_REASONS.blocked);
    expect(answerActions(a('Åke kä', { status: 'cut', requestRole: 'prose' }), asked, here()).suggest.reason).toBe('Vastaus katkesi kesken, joten sitä ei ehdoteta valinnan tilalle.');
    expect(answerActions(a('Åke', { status: 'stopped', requestRole: 'prose' }), asked, here()).suggest.reason).toBe('Vastaus pysäytettiin kesken, joten sitä ei ehdoteta valinnan tilalle.');
  });

  test('a question\'s selection: its chapter, its text and offsets, the project; none without text or offsets', () => {
    expect(target).toEqual({ chapterId: 'c1', text: PASSAGE, start, end: start + PASSAGE.length, epoch: 3 });
    expect(questionTarget('c1', { text: '  ', start: 0, end: 2 }, 1)).toBeNull();
    expect(questionTarget('c1', { text: 'x' }, 1)).toBeNull();
    expect(questionTarget('c1', null, 1)).toBeNull();
  });

  test('the words of the panel', () => {
    expect(ASSISTANT_TEXT.folded(1)).toBe('Keskustelu ei mahdu kokonaan: vanhin kysymys vastauksineen lähtee mallille vain yhteenvetorivinä.');
    expect(ASSISTANT_TEXT.folded(12)).toBe('Keskustelu ei mahdu kokonaan: 12 vanhinta kysymystä vastauksineen lähtevät mallille vain yhteenvetorivinä.');
    expect(ASSISTANT_TEXT.seconds(8400)).toBe('8 s');
    expect(ASSISTANT_TEXT.seconds(120)).toBe('1 s');
    expect(ASSISTANT_TEXT.failed('aikakatkaisu')).toBe('Vastaus epäonnistui: aikakatkaisu.');
    expect([ASSISTANT_TEXT.draft, ASSISTANT_TEXT.suggest, ASSISTANT_TEXT.copy, ASSISTANT_TEXT.asking, ASSISTANT_TEXT.clear])
      .toEqual(['Lisää luonnoksena', 'Ehdota valintaan', 'Kopioi', 'Kysyvä tila', 'Tyhjennä']);
  });
});

// ---------------------------------------------------------------------------
// Fix round 1 of the stage
// ---------------------------------------------------------------------------

const { protectedChapters, findProtected } = require('../../utils/noAIGuard');

const LIBRARY = 'Kirjasto oli entisessä kansakoulussa torin laidalla, ja sen ovi oli yhä maalattu samalla vihreällä kuin niinä kesinä.';
const book = (marked = []) => ({
  language: 'fi',
  codex: [{ id: 'cx-anna', type: 'hahmo', name: 'Anna Virta', aliases: ['Anna'], exclude: [], description: 'Kirjastonhoitaja Kuurannassa.', notes: '', state: 'mentioned' }],
  structure: [
    { id: 'k1', title: 'Avain', content: 'Marketta antoi avaimen Pekalle torstaina iltapäivällä.', synopsis: 'Marketta antaa avaimen.' },
    { id: 'k2', title: 'Kirjasto', content: `${LIBRARY} Anna nosti katseensa tiskiltä.`, synopsis: 'Anna kirjastossa.' },
    { id: 'k3', title: 'Paluu', content: 'Pekka palasi kaupunkiin junalla.', synopsis: 'Pekka palaa kaupunkiin.' }
  ].map(chapter => (marked.includes(chapter.id) ? { ...chapter, noAI: true } : chapter))
});
const BUDGET = { promptBudgetChars: 60000, charsPerToken: 3, calibrated: true };
const build = (args) => buildContext({ ...args, budget: BUDGET });
const sentText = (request) => [request.system, ...request.messages.map(m => m.content)].join('\n');

describe('a pair of a chapter marked Ei tekoälylle stays out of the conversation (A-01, C-02)', () => {
  // In Kirjasto about its first sentence (the answer repeats its words), then elsewhere
  const turns = () => [
    q('Lyhennä tämä virke noin puoleen.', { chapterId: 'k2', target: { chapterId: 'k2', text: LIBRARY, start: 0, end: LIBRARY.length, epoch: 1 } }),
    a(`${LIBRARY.slice(0, 60)} ja sen ovi oli vihreä.`, { requestRole: 'prose' }),
    q('Kuka on Anna?', { chapterId: 'k1' }),
    a('Anna Virta on kirjastonhoitaja.'),
    q('Mitä tiedät Kirjastosta?', { chapterId: 'k3' }),
    a(`Luvussa lukee: ”${LIBRARY}”`),
    q('Missä Marketta asuu?', { chapterId: 'k2', bookOnly: true }),
    a('Lehtolassa.')
  ];

  test('before the mark every pair goes; after it the pairs asked there or holding its text do not, with the chapter named', () => {
    expect(historyForRequest(turns(), 100000, { leaveOut: protectedPairs(book()) })).toMatchObject({ kept: 4, leftOut: [] });
    const project = book(['k2']);
    const list = turns();
    const history = historyForRequest(list, 100000, { leaveOut: protectedPairs(project) });
    expect(history.leftOut).toEqual([
      { index: 0, answerId: list[1].id, title: 'Kirjasto' },
      { index: 4, answerId: list[5].id, title: 'Kirjasto' }
    ]);
    // A question asked while Kirjasto was already marked carried nothing of it: it goes on
    expect(history.messages.map(m => m.content)).toEqual(['Kuka on Anna?', 'Anna Virta on kirjastonhoitaja.', 'Missä Marketta asuu?', 'Lehtolassa.']);
    // What is sent passes the main process's wire guard
    expect(findProtected(history.messages.map(m => m.content).join('\n'), protectedChapters(project))).toBeNull();
    expect(ASSISTANT_TEXT.leftOut('Kirjasto')).toBe('Kysymys ja vastaus eivät enää lähde mallille: luku ”Kirjasto” on merkitty ”Ei tekoälylle”.');
  });

  test('a left-out pair is not in the recap either; without leaveOut nothing changes', () => {
    const list = turns();
    const tight = historyForRequest(list, 120, { leaveOut: protectedPairs(book(['k2'])) });
    expect(tight.recap).not.toContain('Lyhennä tämä virke');
    expect(tight.recap).not.toContain('Mitä tiedät Kirjastosta');
    expect(historyForRequest(list, 100000).leftOut).toEqual([]);
  });

  test('createPairGuard reads each answer once, and again when a protected chapter changes', () => {
    const guard = createPairGuard();
    const list = turns();
    const marked = book(['k2']);
    expect(historyForRequest(list, 100000, { leaveOut: guard(marked) }).leftOut).toHaveLength(2);
    expect(historyForRequest(list, 100000, { leaveOut: guard(marked) }).leftOut).toHaveLength(2);
    // The mark taken off: the pairs go again
    expect(historyForRequest(list, 100000, { leaveOut: guard(book()) }).leftOut).toEqual([]);
  });

  test('the request of the next question, built by prepareRequest, passes the wire guard', () => {
    const project = book(['k2']);
    const start = startQuestion({ input: 'Mitä Pekka teki torstaina?', chapterId: 'k1', epoch: 1, now: Date.parse(AT) });
    const prepared = prepareRequest({ start, project, chapterId: 'k1', text: project.structure[0].content, past: turns(), historyChars: 100000, build });
    expect(prepared.ok).toBe(true);
    expect(prepared.history.leftOut).toHaveLength(2);
    expect(findProtected(sentText(prepared.request), protectedChapters(project))).toBeNull();
    // Without leaving them out the guard would refuse it (the case of the review)
    const unguarded = assistantRequest(prepared.built, historyForRequest(turns(), 100000));
    expect(findProtected(sentText(unguarded), protectedChapters(project))).toMatchObject({ title: 'Kirjasto' });
  });
});

describe('the answer without markdown marks (A-04)', () => {
  test('bold and heading marks go; a single * or _ (the author\'s italics) stays', () => {
    expect(plainAnswer('1. **Riston vene keskiössä**: hän __lähtee__ aamulla.')).toBe('1. Riston vene keskiössä: hän lähtee aamulla.');
    expect(plainAnswer('## Vaihtoehdot\nYksi *kursiivi* sana.')).toBe('Vaihtoehdot\nYksi *kursiivi* sana.');
    expect(plainAnswer(null)).toBe('');
    // The answer is stored as it is shown: Kopioi and Lisää luonnoksena take the same text
    expect(answerFromResult({ ok: true, text: '**Tiira.**', stopReason: 'end_turn' }).text).toBe('Tiira.');
    expect(answerFromResult({ ok: true, cancelled: true, text: '' }, 'Vene oli **Tiira')).toMatchObject({ status: 'stopped', text: 'Vene oli **Tiira' });
  });
});

describe('Kysyvä tila of a project (askingOf)', () => {
  test('on only when the project says so; an old file without the field opens with it off', () => {
    expect(askingOf({ assistantAsking: true })).toBe(true);
    expect(askingOf({ title: 'Vanha kirja' })).toBe(false);
    expect(askingOf({ assistantAsking: 'true' })).toBe(false);
    expect(askingOf(null)).toBe(false);
  });
});

describe('sending a question (startQuestion, chapterTextNow, prepareRequest; C-06)', () => {
  const selection = (text, passage) => ({ text: passage, start: text.indexOf(passage), end: text.indexOf(passage) + passage.length });

  test('startQuestion: nothing for an empty field; the role, the budget, the selection and the two turns', () => {
    expect(startQuestion({ input: '   ', chapterId: 'k2' })).toBeNull();
    const text = book().structure[1].content;
    const started = startQuestion({ input: ' Lyhennä tätä virkettä. ', chapterId: 'k2', epoch: 4, selection: selection(text, LIBRARY), now: Date.parse(AT) });
    expect(started).toMatchObject({ question: 'Lyhennä tätä virkettä.', role: 'prose', tokens: ASSISTANT.ANSWER_TOKENS.prose });
    expect(started.target).toEqual({ chapterId: 'k2', text: LIBRARY, start: 0, end: LIBRARY.length, epoch: 4 });
    expect(started.questionTurn).toMatchObject({ role: 'user', text: 'Lyhennä tätä virkettä.', chapterId: 'k2', target: started.target, at: AT });
    expect(started.answerTurn).toMatchObject({ role: 'assistant', text: '', status: 'streaming', requestRole: 'prose', asking: false });
    // Kysyvä tila: talk; a chapter marked Ei tekoälylle: no selection; the book's names
    expect(startQuestion({ input: 'Kirjoita kohtaus.', asking: true, chapterId: 'k2' })).toMatchObject({ role: 'analysis', tokens: ASSISTANT.ANSWER_TOKENS.analysis });
    expect(startQuestion({ input: 'Mitä tämä tarkoittaa?', chapterId: 'k2', selection: selection(text, LIBRARY), blocked: true }).target).toBeNull();
    expect(startQuestion({ input: 'Anna kaksi versiota tästä lauseesta.', names: ['Anna Virta'], chapterId: 'k2' }).role).toBe('analysis');
  });

  test('chapterTextNow: the editor\'s text while the asked chapter is open, else the stored one, also under another chapter', () => {
    const project = { structure: [{ id: 'k1', title: 'Yksi', content: 'Tallennettu.', children: [{ id: 'k1a', title: 'Alaluku', content: 'Alaluvun teksti.' }] }] };
    expect(chapterTextNow({ project, chapterId: 'k1', openChapterId: 'k1', editorValue: 'Kirjoitettu juuri.' })).toBe('Kirjoitettu juuri.');
    expect(chapterTextNow({ project, chapterId: 'k1', openChapterId: 'k1a', editorValue: 'Toisen luvun teksti.' })).toBe('Tallennettu.');
    expect(chapterTextNow({ project, chapterId: 'k1a', openChapterId: null })).toBe('Alaluvun teksti.');
    expect(chapterTextNow({ project, chapterId: 'puuttuu', openChapterId: null })).toBe('');
  });

  test('prepareRequest: the context of the assistant profile, the earlier turns, the question last; the selection where it stands now', () => {
    const project = book();
    const text = project.structure[1].content;
    const start = startQuestion({ input: 'Lyhennä tätä virkettä.', chapterId: 'k2', epoch: 1, selection: selection(text, LIBRARY), now: Date.parse(AT) });
    const past = [q('Kuka on Anna?', { chapterId: 'k2' }), a('Kirjastonhoitaja.')];
    // The author typed at the chapter's start while the base forms were asked: the passage moved
    const moved = `Uusi alku. ${text}`;
    const prepared = prepareRequest({ start, project, chapterId: 'k2', text: moved, cursor: 0, past, historyChars: 10000, build });
    expect(prepared).toMatchObject({ ok: true, bookOnly: false });
    const { messages, system } = prepared.request;
    expect(messages.slice(0, 2)).toEqual([{ role: 'user', content: 'Kuka on Anna?' }, { role: 'assistant', content: 'Kirjastonhoitaja.' }]);
    const last = messages[2].content;
    expect(last).toContain(`<valinta>\n${LIBRARY}\n</valinta>`);
    expect(last).toMatch(/<kysymys>\nLyhennä tätä virkettä\.\n<\/kysymys>$/);
    expect(system).toContain(ASSISTANT_RULES.text);
    expect(system).toContain('Kirjailijalla on auki luku 2: ”Kirjasto”.');
    // A request for text knows only the chapters before (C-04)
    expect(last).toContain('<aiemmat_luvut>\nLuku 1: Avain – Marketta antaa avaimen.\n</aiemmat_luvut>');
    expect(last).not.toContain('Pekka palaa kaupunkiin.');
    // Talk knows the whole book
    const talk = prepareRequest({ start: startQuestion({ input: 'Mitä Pekka tekee lopuksi?', chapterId: 'k2' }), project, chapterId: 'k2', text, past: [], historyChars: 10000, build });
    expect(talk.request.messages[0].content).toContain('Luku 3: Paluu – Pekka palaa kaupunkiin.');
  });

  test('prepareRequest: a passage that changed goes without a selection; a chapter marked meanwhile sends nothing of itself', () => {
    const project = book();
    const text = project.structure[1].content;
    const start = startQuestion({ input: 'Mitä tämä virke kertoo?', chapterId: 'k2', epoch: 1, selection: selection(text, LIBRARY), now: Date.parse(AT) });
    const changed = prepareRequest({ start, project, chapterId: 'k2', text: text.replace('vihreällä', 'sinisellä'), past: [], historyChars: 10000, build });
    expect(changed.ok).toBe(true);
    expect(changed.request.messages[0].content).not.toContain('<valinta>');
    expect(changed.request.system).not.toContain(ASSISTANT_RULES.selection);
    const marked = book(['k2']);
    const blocked = prepareRequest({ start, project: marked, chapterId: 'k2', text, past: [], historyChars: 10000, build });
    expect(blocked).toMatchObject({ ok: true, bookOnly: true });
    expect(sentText(blocked.request)).not.toContain('kansakoulussa');
    expect(sentText(blocked.request)).toContain(ASSISTANT_RULES.blockedChapter);
    expect(findProtected(sentText(blocked.request), protectedChapters(marked))).toBeNull();
  });

  test('prepareRequest: over the budget and nothing to send are said as failures; nothing is sent', () => {
    const project = book();
    const start = startQuestion({ input: 'Kuka on Anna?', chapterId: 'k2' });
    const args = { start, project, chapterId: 'k2', text: '', past: [], historyChars: 0 };
    expect(prepareRequest({ ...args, build: () => ({ overBudget: true, messages: [{ role: 'user', content: 'x' }] }) }))
      .toMatchObject({ ok: false, error: 'Vastaus epäonnistui: kysymys ja sen aineisto eivät mahdu mallin ikkunaan.' });
    expect(prepareRequest({ ...args, build: () => ({ blocked: 'no-chapter', messages: [] }) }))
      .toMatchObject({ ok: false, error: 'Vastaus epäonnistui: lähetettävää ei ole.' });
    expect(prepareRequest({ ...args, build: () => null })).toMatchObject({ ok: false });
  });
});

// ---------------------------------------------------------------------------
// The P9 follow-up (contract A8): the follow-up reference, the reading as a choice (D-1), the nits
// ---------------------------------------------------------------------------

describe('a question that leans on the previous turn (followsUp)', () => {
  test.each([
    'Missä kylässä hän asuu?',
    'Entä hänen veljensä?',
    'Mitä hän lupasi Annalle?',
    'Mitä hänen terveydestään tiedetään?',
    'Entä Pekka?',
    'Ja Marketta?',
    'Mutta miksi?',
    'Miksi?',
    'Kuinka vanha?',
    'Missä he asuivat ennen Kuurantaa?',
    'Kenelle heidän kirjeensä oli osoitettu?',
    'Mikä se on?',
    'Mitä mieltä olet tästä?',
    'Onko tämä totta?',
    'Kuinka vanha vaimonsa on?',
    // The -Vn possessive after a local case or the essive (C-06)
    'Mitä vaimolleen tapahtui?',
    'Mitä veljellään on?',
    'Missä kotonaan on?',
    'Mitä talostaan tiedetään?',
    // A short request for more (A-06)
    'Kerro lisää.',
    'Selitä tarkemmin.',
    'Kirjoita kaksi virkettä, joissa hän odottaa laiturilla.',
    'Where does she live?'
  ])('leans on the previous turn: %s', (question) => {
    expect(followsUp(question)).toBe(true);
  });

  test.each([
    'Kuka on Risto?',
    'Kuinka vanha Marketta on?',
    'Kuka rakensi Varissaaren mökin?',
    'Lyhennä tätä kohtaa.',
    'Kirjoita jatko tälle kohtaukselle.',
    'Mitä tässä luvussa tapahtuu?',
    'Kirjoita kaksi virkettä, joissa Anna lukitsee oven.',
    'Onko kansa vihainen?',
    'Mitä sinä ajattelet Pekasta?',
    'Kuka on päähenkilö?',
    'Mikä Tiira?',
    // A bare illative is not a possessive, and tänään is not one either (C-06)
    'Miksi Pekka meni saareen?',
    'Mitä Annalle tapahtui tänään?',
    'Kirjoita lisää kohtauksia, joissa Anna kalastaa.',
    '',
    '   '
  ])('stands on its own: %s', (question) => {
    expect(followsUp(question)).toBe(false);
  });

  test('with a selection a demonstrative points at it; a personal pronoun and Entä still lean on the previous turn', () => {
    expect(followsUp('Lyhennä tätä.')).toBe(true);
    expect(followsUp('Lyhennä tätä.', { selection: true })).toBe(false);
    expect(followsUp('Mitä se tarkoittaa?', { selection: true })).toBe(false);
    expect(followsUp('Mitä hän tässä tarkoittaa?', { selection: true })).toBe(true);
    expect(followsUp('Entä tämä?', { selection: true })).toBe(true);
    // With a selection "lisää" is the verb (A-06)
    expect(followsUp('Lisää tähän kuvausta.', { selection: true })).toBe(false);
    // A sentence that ends after the demonstrative: the word after it is not its noun
    expect(followsUp('Mitä mieltä olet tästä? Kohta on pitkä.')).toBe(true);
  });
});

describe('the previous turn next to a follow-up question (historyForRequest previous, assistantRequest)', () => {
  const risto = [q('Kuka on Risto?'), a('Risto Harju on kalastaja, jolla on vene Tiira.')];

  test('the previous question and its answer\'s start, in <edellinen_vuoro>, counted with the history', () => {
    expect(previousTurnBlock({ question: risto[0], answer: risto[1] }))
      .toBe('<edellinen_vuoro>\nKysymys: Kuka on Risto?\nVastaus: Risto Harju on kalastaja, jolla on vene Tiira.\n</edellinen_vuoro>');
    const history = historyForRequest(risto, 10000, { question: 'Missä kylässä hän asuu?' });
    expect(history.previous).toBe(previousTurnBlock({ question: risto[0], answer: risto[1] }));
    expect(history.chars).toBe('Kuka on Risto?'.length + risto[1].text.length + history.previous.length + 2);
    // A question that stands on its own, no question, no earlier pair: nothing
    expect(historyForRequest(risto, 10000, { question: 'Kuinka vanha Marketta on?' }).previous).toBe('');
    expect(historyForRequest(risto, 10000).previous).toBe('');
    expect(historyForRequest([], 10000, { question: 'Missä hän asuu?' }).previous).toBe('');
  });

  test('the newest pair that goes: a long answer is cut, bold marks go, a folded pair is still quoted, a protected one never', () => {
    const long = [q('Kuka rakensi Varissaaren mökin?'), a(`**Ilmari Lind**, Marketan edesmennyt aviomies. ${'Hän oli merimies. '.repeat(30)}`)];
    const block = historyForRequest(long, 10000, { question: 'Milloin hän kuoli?' }).previous;
    expect(block).toMatch(/^<edellinen_vuoro>\nKysymys: Kuka rakensi Varissaaren mökin\?\nVastaus: Ilmari Lind, Marketan edesmennyt aviomies\. Hän oli merimies\./);
    expect(block).toMatch(/…\n<\/edellinen_vuoro>$/);
    expect(block.split('\n')[2].length).toBeLessThanOrEqual('Vastaus: '.length + ASSISTANT.PREVIOUS_ANSWER_CHARS);
    // Over the budget the pair is folded into the recap, and the block still quotes it
    const folded = historyForRequest(long, 100, { question: 'Milloin hän kuoli?' });
    expect(folded).toMatchObject({ kept: 0, folded: 1 });
    expect(folded.previous).toContain('Kysymys: Kuka rakensi Varissaaren mökin?');
    // A pair that does not go (a chapter marked Ei tekoälylle) is not quoted either: the one before it is
    const turns = [...risto, q('Mitä Kirjastossa lukee?'), a('SALAINEN.')];
    const leaveOut = (pair) => (pair.answer.text === 'SALAINEN.' ? 'Kirjasto' : null);
    expect(historyForRequest(turns, 10000, { question: 'Entä hänen ikänsä?', leaveOut }).previous).toContain('Kysymys: Kuka on Risto?');
  });

  test('the block stands right before the question, after the chapter\'s text; the recap stays at the turn\'s start', () => {
    const question = 'Missä kylässä hän asuu?';
    const built = {
      system: 'JÄRJESTELMÄ',
      messages: [{ role: 'user', content: `<seuraava_teksti>\nMarketta Lind odotti kuistilla.\n</seuraava_teksti>\n\n<kysymys>\n${question}\n</kysymys>` }],
      parts: [{ id: 'instruction', text: question }],
      blocked: null
    };
    const history = { ...historyForRequest(risto, 10000, { question }), recap: 'Aiemmin tässä keskustelussa kirjailija kysyi: ”Missä?”.' };
    const last = assistantRequest(built, history).messages[2].content;
    expect(last).toBe(`<aiempi_keskustelu>\nAiemmin tässä keskustelussa kirjailija kysyi: ”Missä?”.\n</aiempi_keskustelu>\n\n<seuraava_teksti>\nMarketta Lind odotti kuistilla.\n</seuraava_teksti>\n\n${history.previous}\n\n<kysymys>\n${question}\n</kysymys>`);
    // Without the parts the question's block is found by its tag
    const bare = assistantRequest({ ...built, parts: undefined }, { ...history, recap: '' }).messages[2].content;
    expect(bare.indexOf('<edellinen_vuoro>')).toBeGreaterThan(bare.indexOf('</seuraava_teksti>'));
    expect(bare).toMatch(/<\/edellinen_vuoro>\n\n<kysymys>\nMissä kylässä hän asuu\?\n<\/kysymys>$/);
  });

  test('the rule of the system text: a pronoun or a follow-up means the previous turn\'s subject, not the person by the caret', () => {
    expect(ASSISTANT_RULES.conversation).toMatch(/^Aiemmat kysymykset ja vastaukset ovat saman keskustelun vuoroja\./);
    expect(ASSISTANT_RULES.conversation).toContain('(hän, se, he, tämä)');
    expect(ASSISTANT_RULES.conversation).toContain('<edellinen_vuoro>');
    expect(ASSISTANT_RULES.conversation).toContain('ei sitä, joka puhuu tai mainitaan tekstissä kohdistimen kohdalla');
    expect(ASSISTANT_RULES.conversation).toContain('Jos kysymys koskee valittua kohtaa (<valinta>), valinta ratkaisee.');
    // One rule, the same for every question: the system text does not change with the question's form
    expect(assistantRules().filter(rule => rule === ASSISTANT_RULES.conversation)).toHaveLength(1);
  });

  test('prepareRequest: the failing scenario of P9 gets the Risto turn next to the question; a selection with a demonstrative does not', () => {
    const project = book();
    const text = project.structure[1].content;
    const ask = (input, extra = {}) => prepareRequest({
      start: startQuestion({ input, chapterId: 'k2', epoch: 1, ...extra }), project, chapterId: 'k2', text, cursor: 0, past: risto, historyChars: 10000, build
    });
    const last = (prepared) => prepared.request.messages[prepared.request.messages.length - 1].content;
    const follow = last(ask('Missä kylässä hän asuu?'));
    expect(follow).toMatch(/<\/seuraava_teksti>\n\n<edellinen_vuoro>\nKysymys: Kuka on Risto\?\nVastaus: Risto Harju on kalastaja, jolla on vene Tiira\.\n<\/edellinen_vuoro>\n\n<kysymys>\nMissä kylässä hän asuu\?\n<\/kysymys>$/);
    expect(last(ask('Kuinka vanha Anna on?'))).not.toContain('<edellinen_vuoro>');
    const selected = selection => ({ text: selection, start: text.indexOf(selection), end: text.indexOf(selection) + selection.length });
    expect(last(ask('Lyhennä tätä.', { selection: selected(LIBRARY) }))).not.toContain('<edellinen_vuoro>');
    // The earlier turns still go as turns, and the system text is the same with or without the block
    expect(ask('Missä kylässä hän asuu?').request.messages.slice(0, 2).map(m => m.content)).toEqual(['Kuka on Risto?', risto[1].text]);
    expect(ask('Missä kylässä hän asuu?').request.system).toBe(ask('Kuinka vanha Anna on?').request.system);
  });
});

describe('the reading of a question as a choice under the field (ruling D-1)', () => {
  const names = ['Anna Virta'];

  test('inference: the question\'s words decide while the author has not chosen', () => {
    expect(chosenRole({ question: 'Kirjoita kaksi virkettä satamasta.' })).toBe('prose');
    expect(chosenRole({ question: 'Kuka on Marketta?' })).toBe('analysis');
    expect(chosenRole({ question: 'Anna kaksi versiota tästä lauseesta.', names })).toBe('analysis');
    expect(questionReading({ question: 'Kirjoita kaksi virkettä satamasta.' })).toEqual({ role: 'prose', own: false, note: ASSISTANT_TEXT.choiceInferred });
  });

  test('override: the author\'s choice wins for the question being typed, either way', () => {
    expect(chosenRole({ question: 'Anna kaksi versiota tästä lauseesta.', names, choice: 'prose' })).toBe('prose');
    expect(chosenRole({ question: 'Kirjoita kaksi virkettä satamasta.', choice: 'analysis' })).toBe('analysis');
    expect(questionReading({ question: 'Kuka on Marketta?', choice: 'prose' })).toEqual({ role: 'prose', own: true, note: ASSISTANT_TEXT.choiceOwn });
    // A choice equal to the inference is the author's too: it holds while the words change
    expect(questionReading({ question: 'Kuka on Marketta?', choice: 'analysis' })).toMatchObject({ role: 'analysis', own: true });
    // Anything else is no choice
    expect(chosenRole({ question: 'Kuka on Marketta?', choice: 'write' })).toBe('analysis');
  });

  test('reset: the choice goes when the field is empty again (sent or cleared), so the next question starts from the inference', () => {
    expect(choiceAfter('prose', 'Anna kaksi versiota.')).toBe('prose');
    expect(choiceAfter('prose', '')).toBeNull();
    expect(choiceAfter('analysis', '   ')).toBeNull();
    expect(choiceAfter(null, 'Kuka?')).toBeNull();
    expect(choiceAfter('muu', 'Kuka?')).toBeNull();
    // Nothing typed: no choice is shown
    expect(questionReading({ question: '  ', choice: 'prose' })).toBeNull();
  });

  test('Kysyvä tila: every question is talk, whatever was chosen, and no choice is shown', () => {
    expect(chosenRole({ question: 'Kirjoita kaksi virkettä satamasta.', asking: true })).toBe('analysis');
    expect(chosenRole({ question: 'Kuka on Marketta?', asking: true, choice: 'prose' })).toBe('analysis');
    expect(questionReading({ question: 'Kirjoita kaksi virkettä.', asking: true, choice: 'prose' })).toBeNull();
  });

  test('the role sent: startQuestion takes the choice, its budget and the answer turn\'s role follow it', () => {
    const talk = startQuestion({ input: 'Kirjoita kaksi virkettä satamasta.', choice: 'analysis', chapterId: 'k2' });
    expect(talk).toMatchObject({ role: 'analysis', tokens: ASSISTANT.ANSWER_TOKENS.analysis });
    expect(talk.answerTurn.requestRole).toBe('analysis');
    const text = startQuestion({ input: 'Anna kaksi versiota tästä lauseesta.', names, choice: 'prose', chapterId: 'k2' });
    expect(text).toMatchObject({ role: 'prose', tokens: ASSISTANT.ANSWER_TOKENS.prose });
    expect(startQuestion({ input: 'Kirjoita kohtaus.', asking: true, choice: 'prose', chapterId: 'k2' }).role).toBe('analysis');
    // A text request's answer can be proposed over the selection; talk's cannot (answerActions reads requestRole)
    expect(text.answerTurn.requestRole).toBe('prose');
  });

  test('the words: two nouns of the panel\'s own reading, each with what Liminal Engine then does', () => {
    expect([ASSISTANT_TEXT.choiceTalk, ASSISTANT_TEXT.choiceText]).toEqual(['Kysymys', 'Tekstipyyntö']);
    expect(ASSISTANT_TEXT.choiceTalkTip).toBe('Liminal Engine vastaa omin sanoin.');
    expect(ASSISTANT_TEXT.choiceTextTip).toMatch(/^Liminal Engine kirjoittaa pelkkää tekstiä kirjan äänellä\./);
    expect(ASSISTANT_TEXT.choiceLabel).toBe('Miten kysymys luetaan');
  });
});

describe('the nits of P9 in this module', () => {
  test('C-11: one folded question is "1 aiempi kysymys"', () => {
    const questions = ['Ensimmäinen kysymys, joka on pitkä ' + 'ja jatkuu '.repeat(8), ...Array.from({ length: 5 }, (_, i) => `Kysymys ${i + 2} ${'sana '.repeat(14)}`)];
    let line = '';
    for (let n = questions.length; n > 0 && !/\(1 aiempi kysymys\)/.test(line); n -= 1) line = recapLine(questions.slice(0, n));
    expect(line).toMatch(/^Aiemmin tässä keskustelussa kirjailija kysyi: \(1 aiempi kysymys\) ”/);
    expect(line).not.toContain('1 aiempaa');
  });

  test('A-09: Lähetä\'s reason ends with a full stop; the low window note: Lähetä\'s title carries the whole key hint', () => {
    expect(ASSISTANT_TEXT.needQuestion).toBe('Kirjoita ensin kysymys.');
    const keys = { newline: '⇧Enter', hide: '⇧⌘K' };
    expect(ASSISTANT_TEXT.sendTip(keys)).toBe('Lähetä kysymys (Enter). ⇧Enter vaihtaa riviä, ⇧⌘K tai Esc kätkee paneelin.');
    expect(ASSISTANT_TEXT.keys(keys)).toBe('Enter lähettää · ⇧Enter vaihtaa riviä · ⇧⌘K tai Esc kätkee paneelin');
  });
});
