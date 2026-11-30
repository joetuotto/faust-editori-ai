/** @jest-environment node */
// Tunnista juonilangat on the request layer (long-manuscript stage P5): what is sent of the book, how the
// model's labelled lines are read, how a long book goes in parts, and what a confirmed proposal becomes.
// The command proposes; nothing here writes project.plotThreads. Finnish text throughout.
const {
  THREADS, THREAD_TEXT, THREAD_TYPE_LABELS, REASONS, threadCount, proposalCount, threadMaterial, chapterBlock, threadPayload,
  threadRules, threadTask, planThreads, parseThreads, mergeProposals, judgeAnswer, runThreads, alreadyThread,
  threadFromProposal, chapterWords, threadChapters, withoutRejected, rejectedSentence, leftOutSentence, threadsReport
} = require('../../src/services/ai/threadPass');
const { createEntry } = require('../../src/services/story/ledger');
const { buildContext, TASK_PROFILES } = require('../../src/services/ai/contextBuilder');
const { failureReason, asIsNotice } = require('../../src/services/ai/failureNotice');

const NOW = '2026-11-29T10:00:00.000Z';
const promise = (id, text, quote, extra = {}) => createEntry(
  { kind: 'promise', subject: 'Pekka Aaltonen', text, quote, from: 0, to: quote.length, ...extra }, { id, source: 'author', now: NOW });

const book = () => ({
  title: 'Varissaaren kirjeet',
  language: 'fi',
  brief: 'Romaani kirjeistä, joita ei saa lukea.',
  structure: [
    { id: 'l1', title: 'Avain', content: 'Ensimmäisen luvun teksti.', synopsis: 'Marketta pyytää Pekkaa hakemaan Ilmarin kirjeet Varissaaren mökiltä.',
      ledger: [promise('p1', 'Pekka lupaa, ettei lue kirjeitä.', '– En lue niitä')] },
    { id: 'l2', title: 'Salainen', content: 'SALAINEN TEKSTI.', synopsis: 'SALAINEN TIIVISTELMÄ.', noAI: true,
      ledger: [promise('p-salainen', 'SALAINEN LUPAUS.', 'SALAINEN LAINAUS')] },
    { id: 'osa', type: 'folder', title: 'Toinen osa', content: '', children: [
      { id: 'l3', title: 'Vene', content: 'Anna ja Pekka ajoivat Tiiralla Varissaareen. [TODO: tarkista matka] Arkussa oli kaksikymmentäkolme kirjettä.\nPekka liukastui rantakalliolla.' }
    ] },
    { id: 'l4', title: '', content: '   ' },
    { id: 'l5', title: 'Paluu', content: 'Viides luku.', synopsisAI: 'Odottava ehdotus, jota ei lähetetä.', synopsisAIPending: true, synopsis: 'Pekka palaa Marketan luo kirjeiden kanssa.',
      ledger: [promise('p5', 'Marketta lupaa kertoa totuuden.', 'Kerron sinulle kaiken'), promise('p-done', 'Lunastettu lupaus.', 'Tuon veneen takaisin', { resolved: true, resolvedIn: 'l5' })] }
  ]
});

const answer = (text, extra = {}) => ({
  ok: true, text, cancelled: false, truncated: false, refused: false, promptTruncated: false, sawThinking: false, error: null,
  model: 'c91f:deepseek-test', logId: 'log-1', ...extra
});
const failure = (code, message) => answer('', { ok: false, error: { code, message, status: null } });

// The context builder over a book, as the app's session calls it; `room` limits the prompt in characters
const builderFor = (project, anchor, room) => jest.fn((task, measure) => {
  const built = buildContext({
    task, project, chapterId: anchor, text: '',
    budget: room ? { promptBudgetChars: room, charsPerToken: measure ? measure.charsPerToken : 3, calibrated: true } : { promptBudgetChars: 90000, charsPerToken: 3, calibrated: true }
  });
  return { ...built, budget: { charsPerToken: measure ? measure.charsPerToken : 3, calibrated: true } };
});
function fakeRequest(answers) {
  const queue = answers.slice();
  const fn = jest.fn(() => {
    const next = queue.shift();
    return { result: Promise.resolve(typeof next === 'function' ? next() : next), cancel: jest.fn() };
  });
  return fn;
}

const TWO = [
  'LANKA: Kirjeiden salaisuus',
  'LAJI: arvoitus',
  'LUVUT: 1, 3, 5',
  'TILA: avoin',
  'KUVAUS: Marketta haluaa Ilmarin kirjeet, eikä kukaan saa lukea niitä.',
  'KYSYMYS: Mitä kirjeissä lukee?',
  'KYSYMYS: Miksi niitä ei saa lukea?',
  '',
  'LANKA: Pekan ja Annan luottamus',
  'LAJI: ihmissuhde',
  'LUVUT: 3',
  'TILA: ratkaistu luvussa 5',
  'KUVAUS: Pekka salaa Annalta, miksi kirjeet haetaan.'
].join('\n');

describe('what is sent of the book', () => {
  test('of every chapter its number, name and summary in use, or the beginning of its text; nothing of a protected chapter', () => {
    const material = threadMaterial(book());
    expect(material.chapters).toEqual([
      { id: 'l1', number: 1, title: 'Avain', from: 'summary', text: 'Marketta pyytää Pekkaa hakemaan Ilmarin kirjeet Varissaaren mökiltä.' },
      // No summary: the beginning of the text, without the author's note
      // Under the part (the third item): numbered 3.1 after it (ruling 4.1 of amendment A13, the P11 follow-up 2)
      { id: 'l3', number: '3.1', title: 'Vene', from: 'text', text: 'Anna ja Pekka ajoivat Tiiralla Varissaareen. Arkussa oli kaksikymmentäkolme kirjettä.\nPekka liukastui rantakalliolla.' },
      // A proposal that waits for the author's decision is not the summary
      { id: 'l5', number: 5, title: 'Paluu', from: 'summary', text: 'Pekka palaa Marketan luo kirjeiden kanssa.' }
    ]);
    // One chapter is marked Ei tekoälylle; the chapter without text is simply not there
    expect(material.leftOut).toBe(1);
    expect(material.anchorId).toBe('l1');
    // The open promises, the newest first; the resolved one and the protected chapter's are not there
    expect(material.promises).toEqual([
      'Luku 5 | Lupaus | Pekka Aaltonen | Marketta lupaa kertoa totuuden. | ”Kerron sinulle kaiken”',
      'Luku 1 | Lupaus | Pekka Aaltonen | Pekka lupaa, ettei lue kirjeitä. | ”– En lue niitä”'
    ]);
    const payload = threadPayload(material.chapters, material.promises);
    expect(payload).not.toContain('SALAINEN');
    expect(payload).not.toContain('Odottava ehdotus');
    expect(payload).not.toContain('TODO');
    expect(payload.startsWith('Luku 1: Avain\nMarketta pyytää Pekkaa')).toBe(true);
    expect(payload).toContain('Luku 3.1: Vene (luvun alku, ei tiivistelmää)\nAnna ja Pekka ajoivat');
    expect(payload.endsWith('Avoimet lupaukset:\n' + material.promises.join('\n'))).toBe(true);
  });

  test('a long text gives its beginning only, cut at a word; a long summary is cut like the summaries elsewhere', () => {
    const long = { structure: [{ id: 'a', title: 'Pitkä', content: 'Sana '.repeat(600) }, { id: 'b', title: 'Tiivis', content: 'x', synopsis: 'Tiivistelmän virke. '.repeat(80) }] };
    const { chapters } = threadMaterial(long);
    expect(chapters[0].text.length).toBeLessThanOrEqual(THREADS.TEXT_CHARS + 2);
    expect(chapters[0].text.endsWith(' …')).toBe(true);
    expect(chapters[1].text.length).toBeLessThanOrEqual(THREADS.SUMMARY_CHARS + 2);
    expect(chapterBlock({ number: 7, title: '', from: 'summary', text: 'Teksti.' })).toBe('Luku 7\nTeksti.');
  });

  test('a book with nothing to read, an old file and odd input give an empty material', () => {
    expect(threadMaterial({ structure: [{ id: 'a', content: '' }] })).toEqual({ chapters: [], leftOut: 0, promises: [], anchorId: null });
    expect(threadMaterial({ structure: [{ id: 'a', content: 'Teksti.', noAI: true }] })).toMatchObject({ chapters: [], leftOut: 1, anchorId: null });
    expect(threadMaterial(null)).toMatchObject({ chapters: [], leftOut: 0 });
  });

  test('the task: the rules ask for labelled lines, never JSON, and the builder\'s profile sends the book\'s core with them', () => {
    const task = threadTask();
    expect(task).toMatchObject({ id: 'threads', payloadTag: 'luvut', instruction: 'Tunnista näistä luvuista kirjan juonilangat.', answerTokens: 1500 });
    expect(task.rules).toEqual(threadRules());
    const rules = task.rules.join('\n');
    for (const label of ['LANKA:', 'LAJI:', 'LUVUT:', 'TILA:', 'KUVAUS:', 'KYSYMYS:']) expect(rules).toContain(label);
    expect(rules).toContain('- Jos juonilankoja ei voi tunnistaa, vastaa vain: EI JUONILANKOJA');
    expect(rules).toContain('- Enintään 8 juonilankaa. Valitse tärkeimmät.');
    expect(rules).not.toMatch(/JSON|json|\{/);
    expect(threadTask({ part: 2, parts: 3 }).instruction).toBe('Luvut ovat kirjan osa 2/3. Tunnista näistä luvuista juonilangat.');
    expect(TASK_PROFILES.threads).toMatchObject({ parts: ['brief'], payloadTag: 'luvut' });

    // Through the real builder: the system text has the role, the language rule, the rules and the book's core;
    // the user message the chapters and the instruction. Nothing of the chapter the request is built on.
    const project = book();
    const material = threadMaterial(project);
    const built = buildContext({ task: { ...task, payload: threadPayload(material.chapters, material.promises) }, project, chapterId: material.anchorId, text: '', budget: { promptBudgetChars: 90000, charsPerToken: 3, calibrated: true } });
    expect(built.blocked).toBeNull();
    expect(built.system.startsWith('Olet kustannustoimittaja. Luet kirjan lukujen tiivistelmät ja tunnistat kirjan juonilangat.\nKirjoita ja vastaa suomeksi.')).toBe(true);
    expect(built.system).toContain('<kirjan_ydin>\nRomaani kirjeistä, joita ei saa lukea.\n</kirjan_ydin>');
    const user = built.messages[0].content;
    expect(user.startsWith('<luvut>\nLuku 1: Avain\n')).toBe(true);
    expect(user).toContain('</luvut>\n\n<ohje>\nTunnista näistä luvuista kirjan juonilangat.\n</ohje>');
    expect(built.system + user).not.toContain('Ensimmäisen luvun teksti.');
    expect(built.system + user).not.toContain('SALAINEN');
    expect(built.parts.map(part => part.id)).toEqual(['task', 'brief', 'payload', 'instruction']);
  });
});

describe('the answer', () => {
  test('threads are read from labelled lines in any order; types, chapters and states in the model\'s spellings', () => {
    const parsed = parseThreads(TWO);
    expect(parsed).toMatchObject({ none: false, extra: 0, format: 'ok' });
    expect(parsed.threads).toEqual([
      { name: 'Kirjeiden salaisuus', type: 'mystery', chapters: [1, 3, 5], resolved: false, resolvedIn: null,
        description: 'Marketta haluaa Ilmarin kirjeet, eikä kukaan saa lukea niitä.', questions: ['Mitä kirjeissä lukee?', 'Miksi niitä ei saa lukea?'] },
      { name: 'Pekan ja Annan luottamus', type: 'relationship', chapters: [3], resolved: true, resolvedIn: 5,
        description: 'Pekka salaa Annalta, miksi kirjeet haetaan.', questions: [] }
    ]);

    const odd = parseThreads([
      'Tässä ovat juonilangat:',
      '',
      '1. **LANKA:** ”Mökin myynti”',
      '   - LUVUT: luvut 1–3 ja 5',
      '   - LAJI: Pääjuoni.',
      '   - TILA: Ratkaistu (luku 5)',
      '   - KUVAUS: Marketta myy',
      '     mökin lokakuussa.',
      '   - KYSYMYS: -',
      '',
      '### JUONILANKA: Rannevamma',
      'TYYPPI: jokin muu',
      'TILA: Avoin'
    ].join('\n'));
    expect(odd.threads).toEqual([
      { name: 'Mökin myynti', type: 'main_plot', chapters: [1, 2, 3, 5], resolved: true, resolvedIn: 5, description: 'Marketta myy mökin lokakuussa.', questions: [] },
      // A type that is none of the known ones is a subplot; a thread may come without chapters or a description
      { name: 'Rannevamma', type: 'subplot', chapters: [], resolved: false, resolvedIn: null, description: '', questions: [] }
    ]);
  });

  test('every type word of the request, in Finnish and in English, gives its stored value', () => {
    const typeOf = (word) => parseThreads(`LANKA: X\nLAJI: ${word}`).threads[0].type;
    expect(['pääjuoni', 'sivujuoni', 'arvoitus', 'hahmon kehityskaari', 'ihmissuhde', 'teema', 'rakkausjuoni'].map(typeOf))
      .toEqual(['main_plot', 'subplot', 'mystery', 'character_arc', 'relationship', 'theme', 'romance']);
    expect(['Main plot', 'SUBPLOT', 'mystery', 'character arc', 'Relationship', 'theme'].map(typeOf))
      .toEqual(['main_plot', 'subplot', 'mystery', 'character_arc', 'relationship', 'theme']);
    expect(Object.keys(THREAD_TYPE_LABELS).sort()).toEqual(['character_arc', 'main_plot', 'mystery', 'relationship', 'romance', 'subplot', 'theme']);
    expect(THREAD_TYPE_LABELS.mystery).toBe('Arvoitus');
  });

  test('EI JUONILANKOJA is an answer; text that cannot be read, and no text, are not', () => {
    expect(parseThreads('EI JUONILANKOJA')).toEqual({ threads: [], none: true, extra: 0, format: 'ok' });
    expect(parseThreads('**Ei juonilankoja.**').none).toBe(true);
    expect(parseThreads('Kirjassa on monta kiinnostavaa juonta.').format).toBe('unparsed');
    expect(parseThreads('{"threads": [{"name": "Kirjeet"}]}').format).toBe('unparsed');
    expect(parseThreads('').format).toBe('empty');
    expect(parseThreads('<think>Mietin lankoja…</think>\nLANKA: Kirjeet').threads.map(thread => thread.name)).toEqual(['Kirjeet']);
    expect(parseThreads('<think>Katkesi kesken').format).toBe('empty');
  });

  test('a thread without a name is no thread, a name twice is one thread, and more than the limit are counted, not kept', () => {
    expect(parseThreads('LAJI: arvoitus\nLUVUT: 1').format).toBe('unparsed');
    expect(parseThreads('LANKA: Kirjeet\nLAJI: arvoitus\n\nLANKA: kirjeet\nLAJI: teema').threads).toHaveLength(1);
    const many = Array.from({ length: 15 }, (_unused, i) => `LANKA: Lanka ${i + 1}\nLAJI: sivujuoni`).join('\n\n');
    expect(parseThreads(many)).toMatchObject({ extra: 3 });
    expect(parseThreads(many).threads).toHaveLength(THREADS.MAX_PARSED);
    expect(parseThreads('LANKA: X\nKYSYMYS: a\nKYSYMYS: b\nKYSYMYS: c\nKYSYMYS: d').threads[0].questions).toEqual(['a', 'b', 'c']);
  });

  test('judgeAnswer: a failed call, a refusal, a cut prompt, an answer that cannot be read; a cut answer loses its last thread', () => {
    expect(judgeAnswer(answer(TWO))).toMatchObject({ status: 'ok' });
    expect(judgeAnswer(answer(TWO)).threads).toHaveLength(2);
    expect(judgeAnswer(answer('EI JUONILANKOJA'))).toEqual({ status: 'ok', threads: [] });
    expect(judgeAnswer(answer('', { cancelled: true }))).toEqual({ status: 'stopped' });
    expect(judgeAnswer(failure('http_502', 'Yhdyskäytävä ei vastannut (502).'))).toEqual({ status: 'failed', reason: 'http_502', message: 'Yhdyskäytävä ei vastannut (502).' });
    expect(judgeAnswer(answer('x', { refused: true }))).toMatchObject({ reason: 'refusal', message: REASONS.refusal });
    expect(judgeAnswer(answer(TWO, { promptTruncated: true }))).toMatchObject({ reason: 'prompt-truncated' });
    expect(judgeAnswer(answer('', { truncated: true, sawThinking: true }))).toMatchObject({ reason: 'reasoning-exhausted' });
    expect(judgeAnswer(answer(''))).toMatchObject({ reason: 'empty' });
    expect(judgeAnswer(answer('Juonia on monta.'))).toMatchObject({ reason: 'unparsed', message: REASONS.unparsed });
    expect(judgeAnswer(answer(TWO, { truncated: true })).threads.map(thread => thread.name)).toEqual(['Kirjeiden salaisuus']);
    expect(judgeAnswer(null)).toMatchObject({ status: 'failed', reason: 'no-answer' });
  });

  test('the proposals of several parts: a thread of one name is one thread, with its chapters together and the later state', () => {
    const first = parseThreads('LANKA: Kirjeet\nLAJI: arvoitus\nLUVUT: 1, 2\nTILA: avoin\nKYSYMYS: Mitä niissä lukee?').threads;
    const second = parseThreads('LANKA: kirjeet\nLAJI: arvoitus\nLUVUT: 2, 7\nTILA: ratkaistu luvussa 7\nKUVAUS: Kirjeet luetaan.\n\nLANKA: Mökki\nLUVUT: 6').threads;
    expect(mergeProposals([first, second])).toEqual([
      { name: 'Kirjeet', type: 'mystery', chapters: [1, 2, 7], resolved: true, resolvedIn: 7, description: 'Kirjeet luetaan.', questions: ['Mitä niissä lukee?'] },
      { name: 'Mökki', type: 'subplot', chapters: [6], resolved: false, resolvedIn: null, description: '', questions: [] }
    ]);
    expect(mergeProposals([first, second], 1)).toHaveLength(1);
    expect(mergeProposals(null)).toEqual([]);
  });
});

describe('the run', () => {
  test('one request for a book that fits: role analysis is the caller\'s, no reasoning, the proposals and what was left out', async () => {
    const project = book();
    const material = threadMaterial(project);
    const build = builderFor(project, material.anchorId);
    const request = fakeRequest([answer(TWO)]);
    const progress = [];
    const result = await runThreads({ material, build, request, onProgress: (step) => progress.push(step), makeId: () => 't-1' }).done;

    expect(result).toMatchObject({ runId: 't-1', outcome: 'ok', requests: 1, parts: 1, chapters: 3, leftOut: 1, model: 'c91f:deepseek-test', logId: 'log-1', reason: null, message: null });
    expect(result.proposals.map(thread => thread.name)).toEqual(['Kirjeiden salaisuus', 'Pekan ja Annan luottamus']);
    expect(progress).toEqual([{ step: 1, steps: 1 }]);
    expect(request).toHaveBeenCalledTimes(1);
    const sent = request.mock.calls[0][0];
    expect(sent).toMatchObject({ thinking: 'off', temperature: 0, maxTokens: THREADS.ANSWER_TOKENS + THREADS.REASONING_TOKENS });
    expect(sent.meta).toEqual({ action: 'threads', actionLabel: 'Tunnista juonilangat', instruction: '', runId: 't-1' });
    expect(sent.messages[0].content).toContain('Luku 3.1: Vene (luvun alku, ei tiivistelmää)');
    expect(JSON.stringify(sent)).not.toContain('SALAINEN');
    // The probe without the chapters, then the one request, built by the probe's measurement
    expect(build).toHaveBeenCalledTimes(2);
    expect(build.mock.calls[1][1]).toEqual({ charsPerToken: 3, calibrated: true });
  });

  test('a book that does not fit goes in parts of consecutive chapters, every part by the plan\'s measurement; the threads are merged', async () => {
    const project = { structure: Array.from({ length: 12 }, (_unused, i) => ({ id: `l${i + 1}`, title: `Luku ${i + 1}`, content: 'x', synopsis: `Tiivistelmä ${i + 1}: `.padEnd(550, 'ä') })) };
    const material = threadMaterial(project);
    const build = builderFor(project, material.anchorId, 9000);
    const plan = planThreads({ material, build });
    expect(plan.batches.length).toBeGreaterThan(1);
    expect(plan.batches.flatMap(batch => batch.chapters.map(chapter => chapter.number))).toEqual(Array.from({ length: 12 }, (_unused, i) => i + 1));
    for (const batch of plan.batches) expect(threadPayload(batch.chapters, batch.promises).length).toBeLessThanOrEqual(plan.maxChars);

    const request = fakeRequest(plan.batches.map((_batch, index) => answer(`LANKA: Yhteinen lanka\nLUVUT: ${index + 1}\n\nLANKA: Osan ${index + 1} lanka\nLUVUT: ${index + 1}`)));
    const progress = [];
    const run = builderFor(project, material.anchorId, 9000);
    const result = await runThreads({ material, build: run, request, onProgress: (step) => progress.push(step) }).done;
    expect(result).toMatchObject({ outcome: 'ok', parts: plan.batches.length, requests: plan.batches.length, chapters: 12 });
    expect(result.proposals[0]).toMatchObject({ name: 'Yhteinen lanka', chapters: plan.batches.map((_batch, index) => index + 1) });
    expect(result.proposals).toHaveLength(Math.min(THREADS.MAX_THREADS, plan.batches.length + 1));
    expect(progress.map(step => step.step)).toEqual(plan.batches.map((_batch, index) => index + 1));
    expect(run.mock.calls.slice(1).every(call => call[1] && call[1].charsPerToken === 3)).toBe(true);
    expect(request.mock.calls[1][0].messages[0].content).toContain(`Luvut ovat kirjan osa 2/${plan.batches.length}.`);
  });

  test('a failure midway keeps what the earlier parts gave; a failure at once gives nothing; a stop is a stop', async () => {
    const project = { structure: Array.from({ length: 12 }, (_unused, i) => ({ id: `l${i + 1}`, title: `Luku ${i + 1}`, content: 'x', synopsis: 'ä'.repeat(550) })) };
    const material = threadMaterial(project);
    const partial = await runThreads({
      material, build: builderFor(project, material.anchorId, 9000),
      request: fakeRequest([answer('LANKA: Ensimmäinen\nLUVUT: 1'), failure('http_502', 'Yhdyskäytävä ei vastannut (502).')])
    }).done;
    expect(partial).toMatchObject({ outcome: 'partial', reason: 'http_502', message: 'Yhdyskäytävä ei vastannut (502).', requests: 2 });
    expect(partial.proposals.map(thread => thread.name)).toEqual(['Ensimmäinen']);

    const failed = await runThreads({ material, build: builderFor(project, material.anchorId, 9000), request: fakeRequest([answer('Ei mitään luettavaa muotoa.')]) }).done;
    expect(failed).toMatchObject({ outcome: 'failed', reason: 'unparsed', proposals: [], requests: 1 });

    const stopped = await runThreads({ material, build: builderFor(project, material.anchorId, 9000), request: fakeRequest([answer('', { cancelled: true })]) }).done;
    expect(stopped).toMatchObject({ outcome: 'stopped', reason: 'cancelled', proposals: [] });

    // Pysäytä while the first part is being read: the request's own handle is cancelled, the part's answer is
    // still read, and no further part is sent
    const request = fakeRequest([answer('LANKA: Ensimmäinen\nLUVUT: 1'), answer('LANKA: Toinen\nLUVUT: 9')]);
    const run = runThreads({ material, build: builderFor(project, material.anchorId, 9000), request });
    run.cancel();
    const cut = await run.done;
    expect(cut).toMatchObject({ outcome: 'stopped', reason: 'cancelled', requests: 1 });
    expect(cut.proposals.map(thread => thread.name)).toEqual(['Ensimmäinen']);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.results[0].value.cancel).toHaveBeenCalledTimes(1);
  });

  test('nothing to read, and a book whose every chapter is protected, send nothing and say why', async () => {
    const request = fakeRequest([]);
    const empty = await runThreads({ material: threadMaterial({ structure: [] }), build: jest.fn(), request }).done;
    expect(empty).toMatchObject({ outcome: 'blocked', reason: 'empty', message: 'Kirjassa ei ole lukuja, joista juonilangat voisi tunnistaa.' });
    const secret = await runThreads({ material: threadMaterial({ structure: [{ id: 'a', content: 'Teksti.', noAI: true }] }), build: jest.fn(), request }).done;
    expect(secret).toMatchObject({ outcome: 'blocked', reason: 'noAI', message: 'Kaikki luvut on merkitty ”Ei tekoälylle”. Mitään ei lähetetä.', leftOut: 1 });
    expect(request).not.toHaveBeenCalled();
    // A builder that throws never rejects the run
    const broken = await runThreads({ material: threadMaterial(book()), build: () => { throw new Error('rikki'); }, request }).done;
    expect(broken).toMatchObject({ outcome: 'failed', reason: 'exception' });
    expect(broken.message).toContain('rikki');
  });
});

describe('from a proposal to a thread', () => {
  // The book's chapter Vene stands under a part and is numbered 3.1 (the P11 follow-up 2): the request names it so, and
  // the model's LUVUT line reads it so
  const [parsedLetters, parsedTrust] = parseThreads(TWO.replace(/(LUVUT:[^\n]*?)\b3\b/g, '$13.1')).threads;
  const letters = parsedLetters;
  const trust = parsedTrust;

  test('a confirmed proposal becomes a thread of the stored shape, with its chapters by id; it is never the model\'s own write', () => {
    const project = book();
    const thread = threadFromProposal(letters, project, { now: NOW, makeId: () => 'thread_1', model: 'deepseek-test' });
    expect(thread).toEqual({
      id: 'thread_1', name: 'Kirjeiden salaisuus', description: 'Marketta haluaa Ilmarin kirjeet, eikä kukaan saa lukea niitä.',
      type: 'mystery', status: 'active', priority: 'medium',
      // Chapter 3 stands under the part that is the third item of the structure: the old displays count by that place
      introduced: { chapterIndex: 0, chapterId: 'l1' },
      developments: [{ chapterIndex: 2, chapterId: 'l3', timestamp: NOW }, { chapterIndex: 4, chapterId: 'l5', timestamp: NOW }],
      resolved: null,
      openQuestions: ['Mitä kirjeissä lukee?', 'Miksi niitä ei saa lukea?'],
      lastMentioned: 4,
      relatedCharacters: [], relatedLocations: [], keyEvents: [], resolution: '', notes: '',
      source: 'ai', model: 'deepseek-test', created: NOW, modified: NOW
    });
    const resolved = threadFromProposal(trust, project, { now: NOW, makeId: () => 'thread_2' });
    expect(resolved).toMatchObject({ status: 'resolved', type: 'relationship', introduced: { chapterIndex: 2, chapterId: 'l3' }, developments: [], resolved: { chapterIndex: 4, chapterId: 'l5' }, lastMentioned: 4 });
    // The project is not touched
    expect(project.plotThreads).toBeUndefined();
  });

  test('chapter numbers the book does not have are left out; a thread without chapters has no place', () => {
    const odd = threadFromProposal({ ...letters, chapters: ['3.1', 99, 3], resolved: true, resolvedIn: 42 }, book(), { now: NOW, makeId: () => 't' });
    expect(odd.introduced).toEqual({ chapterIndex: 2, chapterId: 'l3' });
    expect(odd.resolved).toEqual({ chapterIndex: 2, chapterId: 'l3' });
    const placeless = threadFromProposal({ name: 'Irrallinen', type: 'outo', chapters: [], resolved: false, questions: [] }, book(), { now: NOW, makeId: () => 't' });
    expect(placeless).toMatchObject({ type: 'subplot', introduced: null, developments: [], resolved: null, lastMentioned: 0 });
    expect(typeof threadFromProposal(letters, book()).id).toBe('string');
  });

  // Review of stage P5, A-07: a proposal of chapters 1, 3–4 (chapter 2 was not read) became a thread whose card
  // read "Luvut 1–4": the card printed the span from the first chapter to the last
  test('the card of a thread lists the chapters the thread names, as the proposal did, not the span between them', () => {
    const project = book();
    expect(chapterWords(letters.chapters)).toBe('luvut 1, 3.1, 5');
    const thread = threadFromProposal(letters, project, { now: NOW, makeId: () => 'thread_1' });
    // By chapter id: chapter 3.1 stands under a part, at another top-level place than its number
    expect(threadChapters(thread, project)).toEqual(letters.chapters);
    expect(chapterWords(threadChapters(thread, project))).toBe('luvut 1, 3.1, 5');
    // A resolved thread names the chapter of its resolution once
    const resolved = threadFromProposal(trust, project, { now: NOW, makeId: () => 'thread_2' });
    expect(chapterWords(threadChapters(resolved, project))).toBe(chapterWords(Array.from(new Set(trust.chapters.concat(trust.resolvedIn ? [trust.resolvedIn] : []))).sort((a, b) => a - b)));

    // Runs of consecutive chapters are joined; one chapter is "luku"
    expect(chapterWords([1, 3, 4])).toBe('luvut 1, 3–4');
    expect(chapterWords([2])).toBe('luku 2');
    expect(chapterWords([1, 2, 3, 5, 7, 8])).toBe('luvut 1–3, 5, 7–8');
    expect(chapterWords([])).toBe('');
    expect(chapterWords(undefined)).toBe('');

    // An old thread and one of the thread form: bare places, counted from one; odd values are no chapters
    expect(threadChapters({ introduced: { chapterIndex: 0 }, developments: [{ chapterIndex: 2 }, { chapterIndex: 2 }, null, { chapterIndex: 'x' }], resolved: { chapterIndex: 3 } }, project)).toEqual([1, 3, 4]);
    expect(threadChapters({ introduced: 1, developments: 'x', resolved: null }, project)).toEqual([2]);
    expect(threadChapters({ name: 'Ilman paikkaa' }, project)).toEqual([]);
    expect(threadChapters(null, project)).toEqual([]);
    // A chapter that was removed after the thread was confirmed: its stored place is what is left
    expect(threadChapters({ introduced: { chapterIndex: 6, chapterId: 'poistettu' } }, project)).toEqual([7]);
  });

  // Review of stage P5, A-08: a proposal rejected after one run came back in the next
  test('a proposal rejected in this session is not offered again, whatever the case and spacing of its name', () => {
    const proposals = [letters, trust];
    expect(withoutRejected(proposals, new Set())).toEqual({ proposals, rejected: 0 });
    expect(withoutRejected(proposals, new Set()).proposals).toBe(proposals);
    const left = withoutRejected(proposals, new Set([`  ${letters.name.toUpperCase()} `]));
    expect(left.proposals).toEqual([trust]);
    expect(left.rejected).toBe(1);
    expect(withoutRejected(proposals, [letters.name, trust.name, 'Jokin muu'])).toEqual({ proposals: [], rejected: 2 });
    expect(withoutRejected(undefined, ['x'])).toEqual({ proposals: [], rejected: 0 });
    expect(withoutRejected(proposals, null).rejected).toBe(0);
    expect([rejectedSentence(0), rejectedSentence(1), rejectedSentence(3)]).toEqual([
      '', '1 aiemmin hylkäämäsi ehdotus jätettiin pois.', '3 aiemmin hylkäämääsi ehdotusta jätettiin pois.'
    ]);
  });

  test('a proposal of a name that is in the list already is not added a second time', () => {
    const threads = [{ id: 't1', name: 'kirjeiden  salaisuus' }, null, { id: 't2' }];
    expect(alreadyThread(letters, threads)).toBe(true);
    expect(alreadyThread(trust, threads)).toBe(false);
    expect(alreadyThread(letters, undefined)).toBe(false);
    expect(alreadyThread({ name: '' }, [{ name: '' }])).toBe(false);
  });
});

describe('what the command tells when its run ends', () => {
  const words = { failureReason, asIsNotice };
  const result = (extra) => ({ outcome: 'ok', proposals: parseThreads(TWO).threads, leftOut: 0, message: null, ...extra });

  test('a finished run says how many threads were proposed and where they wait for the author', () => {
    expect(threadsReport(result(), words)).toEqual({
      show: 'notice', kind: 'success', text: 'Juonilankojen tunnistus valmis: 2 ehdotusta.',
      detail: 'Ehdotukset ovat tietopaneelin Projekti-välilehdellä. Ne tulevat juonilangoiksi vasta, kun vahvistat ne, eivätkä vahvistamattomat tallennu projektiin.',
      keep: false, open: true
    });
    expect(threadsReport(result({ leftOut: 2 }), words).detail).toBe(
      'Ehdotukset ovat tietopaneelin Projekti-välilehdellä. Ne tulevat juonilangoiksi vasta, kun vahvistat ne, eivätkä vahvistamattomat tallennu projektiin. 2 lukua on merkitty ”Ei tekoälylle”, joten niitä ei luettu.');
    expect(threadsReport(result({ proposals: [], leftOut: 1 }), words)).toEqual({
      show: 'notice', kind: 'success', text: 'Juonilankojen tunnistus valmis. Juonilankoja ei tunnistettu.',
      detail: '1 luku on merkitty ”Ei tekoälylle”, joten sitä ei luettu.', keep: false, open: false
    });
    // Proposals left out because the author rejected them earlier are said; a run that gave nothing else says that
    expect(threadsReport(result({ proposals: parseThreads(TWO).threads.slice(0, 1), rejected: 1 }), words)).toMatchObject({
      text: 'Juonilankojen tunnistus valmis: 1 ehdotus.',
      detail: 'Ehdotukset ovat tietopaneelin Projekti-välilehdellä. Ne tulevat juonilangoiksi vasta, kun vahvistat ne, eivätkä vahvistamattomat tallennu projektiin. 1 aiemmin hylkäämäsi ehdotus jätettiin pois.',
      open: true
    });
    expect(threadsReport(result({ proposals: [], rejected: 2 }), words)).toEqual({
      show: 'notice', kind: 'success', text: 'Juonilankojen tunnistus valmis. Uusia ehdotuksia ei tullut.',
      detail: '2 aiemmin hylkäämääsi ehdotusta jätettiin pois.', keep: false, open: false
    });
    expect(proposalCount(1)).toBe('1 ehdotus');
    expect(threadCount(4)).toBe('4 juonilankaa');
    expect(leftOutSentence(0)).toBe('');
  });

  test('a failure reads Juonilankojen tunnistus epäonnistui: syy. and stays; a stop, the switch and a refusal as they are', () => {
    expect(threadsReport(result({ outcome: 'failed', proposals: [], message: REASONS.unparsed }), words)).toEqual({
      show: 'notice', kind: 'error', text: 'Juonilankojen tunnistus epäonnistui: mallin vastausta ei voitu tulkita. Se ei ollut pyydetyssä muodossa.', keep: true, open: false
    });
    expect(threadsReport(result({ outcome: 'failed', proposals: [], message: 'Tekoäly pois -asetus on päällä.' }), words).text).toBe('Tekoäly pois -asetus on päällä.');
    expect(threadsReport(result({ outcome: 'partial', proposals: parseThreads(TWO).threads.slice(0, 1), message: 'Yhdyskäytävä ei vastannut (502).' }), words)).toMatchObject({
      kind: 'warning', text: 'Juonilankojen tunnistus jäi kesken: 1 ehdotus.', detail: 'Juonilankojen tunnistus epäonnistui: Yhdyskäytävä ei vastannut (502).', keep: true, open: true
    });
    expect(threadsReport(result({ outcome: 'stopped', proposals: [] }), words)).toMatchObject({ kind: 'info', text: 'Pyyntö pysäytettiin.', open: false });
    expect(threadsReport(result({ outcome: 'blocked', proposals: [], message: THREAD_TEXT.allProtected }), words)).toMatchObject({ kind: 'warning', text: 'Kaikki luvut on merkitty ”Ei tekoälylle”. Mitään ei lähetetä.' });
    expect(threadsReport({ outcome: 'dropped' }, words)).toEqual({ show: 'none' });
    // Without the app's words the reason is still a sentence
    expect(threadsReport(result({ outcome: 'failed', proposals: [], message: 'Jokin meni vikaan.' })).text).toBe('Juonilankojen tunnistus epäonnistui: Jokin meni vikaan.');
  });

  test('the words of the command: its name, that it proposes, and that the present threads stay', () => {
    expect(THREAD_TEXT.label).toBe('Tunnista juonilangat');
    expect(THREAD_TEXT.tip).toContain('Ehdotus tulee juonilangaksi vasta, kun vahvistat sen.');
    expect(THREAD_TEXT.tip).toContain('Nykyiset juonilangat säilyvät.');
    // The list says how long a proposal lasts (fix round 1, A-08: the proposals of a session vanished without a word)
    expect(THREAD_TEXT.hint).toBe('Ehdotus tulee juonilangaksi vasta, kun vahvistat sen. Vahvistamattomat ehdotukset eivät tallennu projektiin: ne poistuvat, kun avaat toisen projektin tai suljet sovelluksen.');
    expect([THREAD_TEXT.confirm, THREAD_TEXT.reject, THREAD_TEXT.confirmAll]).toEqual(['Vahvista', 'Hylkää', 'Vahvista kaikki']);
  });
});

// The P11 follow-up 1: an answer that came but was not in the asked format says so on its usage row
describe('an unreadable answer is marked on its usage row (markUnusable)', () => {
  test('runThreads tells of an unparsed answer, never of a readable one', async () => {
    const project = { structure: [{ id: 'l1', title: 'Luku 1', content: 'x', synopsis: 'Aino saapuu taloon ja löytää kirjeen.' }] };
    const material = threadMaterial(project);
    const marks = [];
    const markUnusable = (given, reason) => marks.push([given.logId, reason]);
    const failed = await runThreads({ material, build: builderFor(project, material.anchorId, 9000), request: fakeRequest([answer('Ei mitään luettavaa muotoa.', { logId: 'log-t' })]), markUnusable }).done;
    expect(failed.reason).toBe('unparsed');
    expect(marks).toEqual([['log-t', 'unreadable']]);
    await runThreads({ material, build: builderFor(project, material.anchorId, 9000), request: fakeRequest([answer('LANKA: Kirje\nLUVUT: 1')]), markUnusable }).done;
    expect(marks).toHaveLength(1);
  });
});

// Review C-07 of stage P5 (the confirmation's split was app.js's) and the verifier's note 7 (a second run replaced the
// first run's waiting proposals without a word): the P11 follow-up 1
describe('confirming proposals and a second run (the P11 follow-up 1)', () => {
  const { confirmProposals, keepWaiting, waitingSentence } = require('../../src/services/ai/threadPass');
  const project = { structure: [{ id: 'l1', title: 'Avain', content: 'x' }, { id: 'l2', title: 'Kirjasto', content: 'y' }] };
  const proposal = (name, chapters = [1]) => ({ name, type: 'subplot', chapters, resolved: false, resolvedIn: null, description: `${name} kulkee.`, questions: [] });
  const waiting = { items: [proposal('Kirjeet'), proposal('Mökin myynti', [1, 2]), proposal('Avain')], model: 'deepseek' };
  let id = 0;
  const makeId = () => `thread-${++id}`;

  test('Vahvista: the proposal becomes a thread unless its name is one, and leaves the list either way', () => {
    const one = confirmProposals(waiting, [], { index: 1, project, now: '2026-11-30T10:00:00.000Z', makeId });
    expect(one.add).toHaveLength(1);
    expect(one.add[0]).toMatchObject({ name: 'Mökin myynti', source: 'ai', model: 'deepseek', introduced: { chapterId: 'l1' } });
    expect(one.proposals.items.map(item => item.name)).toEqual(['Kirjeet', 'Avain']);
    const there = confirmProposals(waiting, [{ name: 'kirjeet' }], { index: 0, project, makeId });
    expect(there.add).toEqual([]);
    expect(there.proposals.items.map(item => item.name)).toEqual(['Mökin myynti', 'Avain']);
    // The last one leaves no list; an index that is not there changes nothing
    expect(confirmProposals({ items: [proposal('Yksi')] }, [], { index: 0, project, makeId }).proposals).toBe(null);
    expect(confirmProposals(waiting, [], { index: 9, project, makeId })).toEqual({ add: [], proposals: waiting });
  });

  test('Vahvista kaikki: every new name becomes a thread once; a name that is a thread stays a proposal', () => {
    const twice = { items: [proposal('Kirjeet'), proposal('Avain'), proposal('KIRJEET')], model: null };
    const all = confirmProposals(twice, [{ name: 'Avain' }], { project, now: '2026-11-30T10:00:00.000Z', makeId });
    expect(all.add.map(thread => thread.name)).toEqual(['Kirjeet']);
    expect(all.proposals.items.map(item => item.name)).toEqual(['Avain', 'KIRJEET']);
    // Nothing new: the list as it was, the same object
    expect(confirmProposals(all.proposals, [{ name: 'Avain' }, { name: 'Kirjeet' }], { project, makeId })).toEqual({ add: [], proposals: all.proposals });
    expect(confirmProposals(null, [], { project })).toEqual({ add: [], proposals: null });
  });

  test('a second run keeps the proposals that wait; its proposal of a name takes the earlier one\'s place', () => {
    const fresh = [proposal('Avain', [1, 2]), proposal('Ristön verkot', [2])];
    const merged = keepWaiting(waiting.items, fresh);
    expect(merged.items.map(item => [item.name, item.chapters])).toEqual([['Kirjeet', [1]], ['Mökin myynti', [1, 2]], ['Avain', [1, 2]], ['Ristön verkot', [2]]]);
    expect(merged.kept).toBe(2);
    expect(keepWaiting([], fresh)).toEqual({ items: fresh, kept: 0 });
    expect(keepWaiting(undefined, undefined)).toEqual({ items: [], kept: 0 });
    // A proposal carries the model of its own run (confirmProposals reads it before the list's)
    const own = confirmProposals({ items: [{ ...proposal('Ristön verkot'), model: 'glm' }], model: 'deepseek' }, [], { index: 0, project, makeId });
    expect(own.add[0].model).toBe('glm');
  });

  test('the notice says how many earlier proposals still wait', () => {
    expect(waitingSentence(0)).toBe('');
    expect(waitingSentence(1)).toBe('1 aiempi ehdotus odottaa yhä vahvistusta.');
    expect(waitingSentence(1200)).toBe('1\u00a0200 aiempaa ehdotusta odottaa yhä vahvistusta.');
    const report = threadsReport({ outcome: 'ok', proposals: [proposal('Uusi')], waiting: 2 }, { failureReason, asIsNotice });
    expect(report.detail).toContain('2 aiempaa ehdotusta odottaa yhä vahvistusta.');
    expect(threadsReport({ outcome: 'ok', proposals: [proposal('Uusi')] }, { failureReason, asIsNotice }).detail).not.toContain('odottaa');
  });

  // Fix round 1, review C-03: a second run that proposed nothing new kept the waiting ones without a word
  test('a run with no new proposal says that the earlier ones still wait, and offers the way to them', () => {
    const none = keepWaiting(waiting.items, []);
    expect(none).toEqual({ items: waiting.items, kept: 3 });
    expect(threadsReport({ outcome: 'ok', proposals: [], waiting: none.kept }, { failureReason, asIsNotice })).toEqual({
      show: 'notice', kind: 'success',
      text: 'Juonilankojen tunnistus valmis. Uusia ehdotuksia ei tullut.',
      detail: '3 aiempaa ehdotusta odottaa yhä vahvistusta.',
      keep: false, open: true
    });
    // With nothing waiting it reads as before
    expect(threadsReport({ outcome: 'ok', proposals: [], waiting: 0 }, { failureReason, asIsNotice })).toMatchObject({
      text: 'Juonilankojen tunnistus valmis. Juonilankoja ei tunnistettu.', open: false
    });
  });

  test('the line under the list names the model of each proposal\'s own run, each once', () => {
    const { proposalModels } = require('../../src/services/ai/threadPass');
    expect(proposalModels(waiting)).toBe('Malli: deepseek');
    const mixed = { items: [{ ...proposal('Kirjeet'), model: 'glm' }, { ...proposal('Avain'), model: 'deepseek' }, { ...proposal('Uusi'), model: 'deepseek' }], model: 'deepseek' };
    expect(proposalModels(mixed)).toBe('Mallit: glm, deepseek');
    expect(proposalModels({ items: [proposal('Kirjeet')], model: null })).toBe('');
    expect(proposalModels(null)).toBe('');
  });
});
