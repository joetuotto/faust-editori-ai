/**
 * @jest-environment node
 */
// Runko and Magnum Opus on the request layer (long-manuscript stage P8): Ehdota runko (role analysis, the builder's
// `outline` profile, plain ASKEL lines, proposals only) and the task of one step of Kirjoita rungosta (the builder's
// `write` profile, the step as the instruction, the outline with it). A chapter marked "Ei tekoälylle" sends nothing,
// and its outline never goes out with another chapter's request.
const {
  OUTLINE, OUTLINE_TEXT, REASONS, outlineLines, proposeRules, proposeTask, parseOutline, judgeOutline, runOutline,
  stepRules, stepTask, proposeNotice, stepReason, stepNotice
} = require('../../src/services/ai/outlinePass');
const { buildContext, TASK_PROFILES, MESSAGES } = require('../../src/services/ai/contextBuilder');

const T = '2026-11-29T10:00:00.000Z';
const BEATS = [
  { id: 'b1', text: 'Åke saapuu mökille yöjunalla.', done: true, draftedAt: T },
  { id: 'b2', text: 'Hän löytää äidin kirjeen keittiön pöydältä.', done: false, draftedAt: null },
  { id: 'b3', text: 'Pekka soittaa ja kertoo, että järven jää on pettänyt.', done: false, draftedAt: null }
];
const CHAPTER_TEXT = 'Juna pysähtyi Kemijärven asemalle puoli yhdeltä. Åke nosti laukkunsa ja käveli lumen läpi mökille.';
const SECRET = 'Salainen askel: Ainon isä on elossa.';

const book = (overrides = {}) => ({
  title: 'Lumen alla',
  language: 'fi',
  brief: 'Romaani paluusta pohjoiseen. Imperfekti, Åken näkökulma.',
  style: 'Lyhyitä päälauseita.',
  codex: [{ id: 'e1', type: 'hahmo', name: 'Åke', aliases: [], description: 'Kääntäjä, 43.', state: 'always' }],
  structure: [
    { id: 'c1', title: 'Talvi', content: 'Ensimmäinen luku.', synopsis: 'Ainon isä katoaa.', noAI: true, beats: [{ id: 'b1', text: SECRET, done: false }] },
    { id: 'c2', title: 'Paluu', content: CHAPTER_TEXT, synopsis: 'Åke palaa mökille ja löytää äidin kirjeen.', beats: BEATS }
  ],
  ...overrides
});
const budget = { promptBudgetChars: 60000, charsPerToken: 3, calibrated: true };
const builderFor = (project, chapterId = 'c2') => (task) => buildContext({ task, project, chapterId, text: '', budget });
const answerOf = (text, extra = {}) => ({
  ok: true, text, cancelled: false, truncated: false, refused: false, promptTruncated: false, sawThinking: false,
  model: 'cherry:analyysi', logId: 'log-7', error: null, ...extra
});
function fakeRequests(answers) {
  const sent = [];
  const request = (options) => {
    sent.push(options);
    const next = answers[sent.length - 1];
    return { result: Promise.resolve(typeof next === 'function' ? next(options) : next), cancel: jest.fn() };
  };
  return { request, sent };
}

describe('the outline as lines', () => {
  test('numbered, the step being written marked, a written step said', () => {
    expect(outlineLines(BEATS, 'b2')).toEqual([
      '1. Åke saapuu mökille yöjunalla. (kirjoitettu)',
      '→ 2. Hän löytää äidin kirjeen keittiön pöydältä.',
      '3. Pekka soittaa ja kertoo, että järven jää on pettänyt.'
    ]);
    expect(outlineLines(BEATS, null)[1]).toBe('2. Hän löytää äidin kirjeen keittiön pöydältä.');
    expect(outlineLines(undefined, null)).toEqual([]);
  });
});

describe('Ehdota runko: the request', () => {
  test('the outline profile: the book\'s core, the names, the summary in use and the steps there are; never the chapter\'s text', () => {
    expect(TASK_PROFILES.outline.parts).toEqual(['brief', 'names', 'chapterSummary']);
    const built = builderFor(book())(proposeTask({ beats: BEATS }));
    const sent = built.system + '\n' + built.messages.map(m => m.content).join('\n');
    expect(built.blocked).toBeNull();
    expect(built.system).toContain('Suunnittelet käsikirjoituksen luvulle kohtausrungon.');
    expect(built.system).toContain('Kirjoita ja vastaa suomeksi.');
    expect(built.system).toContain('Romaani paluusta pohjoiseen.');
    expect(sent).toContain('<luvun_tiivistelma>');
    expect(sent).toContain('Åke palaa mökille ja löytää äidin kirjeen.');
    expect(sent).toContain('<runko>');
    // The steps there are, unmarked: none is being written
    expect(sent).toContain('<runko>\n1. Åke saapuu mökille yöjunalla. (kirjoitettu)\n2. Hän löytää äidin kirjeen keittiön pöydältä.');
    expect(sent).not.toContain('→');
    expect(sent).not.toContain('Kemijärven');
    expect(sent).not.toContain('Lyhyitä päälauseita.');
    // The chapter marked "Ei tekoälylle" gives nothing: not its summary, not its outline
    expect(sent).not.toContain('Ainon isä');
    expect(sent).not.toContain(SECRET);
    for (const rule of proposeRules()) expect(built.system).toContain(rule);
  });

  test('without steps the request asks for an outline, and no chapter text stands in for the missing payload', () => {
    const task = proposeTask({ beats: [] });
    expect(task.payload).toBe('');
    expect(task.instruction).toBe('Ehdota tälle luvulle runko.');
    const built = buildContext({ task, project: book(), chapterId: 'c2', text: CHAPTER_TEXT, budget });
    expect(built.messages[0].content).not.toContain('Kemijärven');
    expect(built.messages[0].content).not.toContain('<runko>');
    expect(task.answerTokens).toBe(OUTLINE.ANSWER_TOKENS);
  });

  test('a chapter marked "Ei tekoälylle" is refused by the builder', () => {
    expect(builderFor(book(), 'c1')(proposeTask({ beats: [] })).blocked).toBe('noAI');
  });
});

describe('Ehdota runko: reading the answer', () => {
  test('ASKEL lines are steps, at most eight, none twice; quotation marks, bold and spaces go', () => {
    const answer = [
      'ASKEL: Åke saapuu mökille yöjunalla.',
      '**ASKEL:** ”Hän löytää äidin kirjeen.”',
      'askel 3: Pekka soittaa   ja kertoo jäästä.',
      'ASKEL: Åke saapuu mökille yöjunalla.',
      'Tämä on selitys, ei askel.'
    ].join('\n');
    expect(parseOutline(answer)).toEqual({ format: 'ok', steps: ['Åke saapuu mökille yöjunalla.', 'Hän löytää äidin kirjeen.', 'Pekka soittaa ja kertoo jäästä.'] });
    const many = Array.from({ length: 11 }, (_, i) => `ASKEL: Askel ${i + 1}.`).join('\n');
    expect(parseOutline(many).steps).toHaveLength(8);
  });

  test('without ASKEL lines, numbered or bulleted lines are read; a reasoning block is skipped', () => {
    expect(parseOutline('<think>mietin</think>\n1. Åke saapuu.\n2) Hän löytää kirjeen.\n- Pekka soittaa.').steps)
      .toEqual(['Åke saapuu.', 'Hän löytää kirjeen.', 'Pekka soittaa.']);
    expect(parseOutline('```\nASKEL: Äiti soittaa.\n```').steps).toEqual(['Äiti soittaa.']);
    expect(parseOutline('').format).toBe('empty');
    expect(parseOutline('<think>kesken').format).toBe('empty');
    expect(parseOutline('Luku kertoo paluusta.').format).toBe('unparsed');
  });

  test('judgeOutline: every way an answer can end', () => {
    expect(judgeOutline(answerOf('ASKEL: Yksi.\nASKEL: Kaksi.'))).toEqual({ status: 'ok', steps: ['Yksi.', 'Kaksi.'] });
    // A cut answer: its last step may be half a sentence
    expect(judgeOutline(answerOf('ASKEL: Yksi.\nASKEL: Kak', { truncated: true }))).toEqual({ status: 'ok', steps: ['Yksi.'] });
    expect(judgeOutline(answerOf('', { cancelled: true }))).toEqual({ status: 'stopped' });
    expect(judgeOutline({ ok: false, error: { code: 'auth', message: 'Avain puuttuu.' } })).toEqual({ status: 'failed', reason: 'auth', message: 'Avain puuttuu.' });
    expect(judgeOutline(answerOf('x', { refused: true })).reason).toBe('refusal');
    expect(judgeOutline(answerOf('x', { promptTruncated: true })).reason).toBe('prompt-truncated');
    expect(judgeOutline(answerOf('', { truncated: true, sawThinking: true }))).toMatchObject({ reason: 'reasoning-exhausted', message: REASONS.reasoningExhausted });
    expect(judgeOutline(answerOf('')).reason).toBe('empty');
    expect(judgeOutline(answerOf('Pelkkää proosaa.')).reason).toBe('unparsed');
    expect(judgeOutline(null).reason).toBe('no-answer');
  });
});

describe('Ehdota runko: the run', () => {
  test('one request with the role\'s options: no reasoning, the answer budget and room for a model that reasons anyway', async () => {
    const { request, sent } = fakeRequests([answerOf('ASKEL: Åke lukee kirjeen ääneen.\nASKEL: Pekka saapuu jäälle.')]);
    const result = await runOutline({ build: builderFor(book()), request, beats: BEATS, chapterId: 'c2' }).done;
    expect(result).toMatchObject({ outcome: 'ok', steps: ['Åke lukee kirjeen ääneen.', 'Pekka saapuu jäälle.'], model: 'cherry:analyysi', logId: 'log-7' });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ thinking: 'off', maxTokens: OUTLINE.ANSWER_TOKENS + OUTLINE.REASONING_TOKENS });
    expect(sent[0].meta).toEqual({ action: 'outline', actionLabel: 'Ehdota runko', instruction: '', chapterId: 'c2' });
  });

  test('a chapter marked "Ei tekoälylle", or one without a summary, sends nothing', async () => {
    const first = fakeRequests([answerOf('ASKEL: x.')]);
    const blocked = await runOutline({ build: builderFor(book(), 'c1'), request: first.request, beats: [], noAIMessage: MESSAGES.noAI }).done;
    expect(blocked).toMatchObject({ outcome: 'blocked', reason: 'noAI', message: MESSAGES.noAI });
    const second = fakeRequests([answerOf('ASKEL: x.')]);
    const bare = await runOutline({ build: builderFor(book()), request: second.request, beats: [], hasSummary: false }).done;
    expect(bare).toMatchObject({ outcome: 'blocked', reason: 'no-summary', message: OUTLINE_TEXT.noSummary });
    expect(first.sent).toHaveLength(0);
    expect(second.sent).toHaveLength(0);
  });

  test('a failure, a stop and a builder that throws each end the run with their reason; done never rejects', async () => {
    const failing = fakeRequests([{ ok: false, error: { code: 'unreachable', message: 'Yhteys katkesi.' } }]);
    expect(await runOutline({ build: builderFor(book()), request: failing.request, beats: BEATS }).done)
      .toMatchObject({ outcome: 'failed', reason: 'unreachable', message: 'Yhteys katkesi.', steps: [] });
    const stopped = fakeRequests([answerOf('', { cancelled: true })]);
    expect((await runOutline({ build: builderFor(book()), request: stopped.request, beats: BEATS }).done).outcome).toBe('stopped');
    const broken = await runOutline({ build: () => { throw new Error('rikki'); }, request: stopped.request }).done;
    expect(broken).toMatchObject({ outcome: 'failed', reason: 'exception' });
    expect(broken.message).toContain(REASONS.unexpected);
    const over = await runOutline({ build: () => ({ overBudget: true, blocked: null, budgetTokens: 100 }), request: stopped.request }).done;
    expect(over).toMatchObject({ outcome: 'failed', reason: 'over-budget' });
  });

  test('cancel stops the request on its way', async () => {
    let cancelled = 0;
    let settle;
    const request = () => ({ result: new Promise((resolve) => { settle = resolve; }), cancel: () => { cancelled += 1; settle(answerOf('', { cancelled: true })); } });
    const run = runOutline({ build: builderFor(book()), request, beats: BEATS });
    await Promise.resolve();
    await Promise.resolve();
    run.cancel();
    expect((await run.done).outcome).toBe('stopped');
    expect(cancelled).toBe(1);
  });
});

describe('one step of Kirjoita rungosta', () => {
  test('the step is the instruction, the outline follows with the step marked; the write profile carries the context', () => {
    const task = stepTask({ beats: BEATS, beatId: 'b2', projectKind: 'fiction', language: 'fi' });
    expect(task).toMatchObject({ id: 'write', instructionLabel: 'rungon askel', answerTokens: OUTLINE.STEP_ANSWER_TOKENS });
    expect(task.instruction).toBe([
      'Kirjoita rungon askel 2/3: Hän löytää äidin kirjeen keittiön pöydältä.',
      '',
      'Luvun runko:',
      '1. Åke saapuu mökille yöjunalla. (kirjoitettu)',
      '→ 2. Hän löytää äidin kirjeen keittiön pöydältä.',
      '3. Pekka soittaa ja kertoo, että järven jää on pettänyt.'
    ].join('\n'));
    // About a scene part, and the rule against running into the next step
    expect(task.rules.join('\n')).toContain('Kirjoita noin 250 sanaa');
    expect(task.rules.join('\n')).toContain('Älä kirjoita seuraavien askelten tapahtumia');
    expect(task.rules).toContain('- Käytä suomalaisia lainausmerkkejä ” ja ajatusviivaa –. Merkitse vuorosanat samalla tavalla kuin edeltävässä tekstissä.');
    expect(task.rules[task.rules.length - 1]).toMatch(/^- Vastaa vain näin: <teksti>/);
    expect(stepRules({ nonfiction: true, language: 'en' }).join('\n')).toContain('[TODO: lähde]');
    expect(stepRules({ nonfiction: true, language: 'en' }).join('\n')).not.toContain('suomalaisia lainausmerkkejä');
    expect(stepTask({ beats: BEATS, beatId: 'b2', projectKind: 'nonfiction' }).role).toContain('tietokirjan');
  });

  test('built for the chapter: the text before the place, the summary, Tarinakansio; the protected chapter gives nothing', () => {
    const task = stepTask({ beats: BEATS, beatId: 'b2', projectKind: 'fiction', language: 'fi' });
    const built = buildContext({ task, project: book(), chapterId: 'c2', text: CHAPTER_TEXT, cursor: CHAPTER_TEXT.length, budget });
    const sent = built.system + '\n' + built.messages.map(m => m.content).join('\n');
    expect(built.blocked).toBeNull();
    expect(sent).toContain('<edeltava_teksti>');
    expect(sent).toContain('Kemijärven asemalle');
    expect(sent).toContain('<luvun_tiivistelma>');
    expect(sent).toContain('<ohje>\nKirjoita rungon askel 2/3');
    expect(built.system).toContain('Kääntäjä, 43.');
    expect(sent).not.toContain(SECRET);
    expect(sent).not.toContain('Ainon isä katoaa');
    // The step of a protected chapter is refused whole
    const own = buildContext({ task: stepTask({ beats: book().structure[0].beats, beatId: 'b1' }), project: book(), chapterId: 'c1', text: 'x', budget });
    expect(own.blocked).toBe('noAI');
  });

  test('no step of that id: no task', () => {
    expect(stepTask({ beats: BEATS, beatId: 'b9' })).toBeNull();
    expect(stepTask({ beats: undefined, beatId: 'b1' })).toBeNull();
  });

  test('the words of the commands are the program\'s vocabulary', () => {
    expect(OUTLINE_TEXT.write).toBe('Kirjoita rungosta');
    expect(OUTLINE_TEXT.next).toBe('Kirjoita seuraava askel');
    expect(OUTLINE_TEXT.propose).toBe('Ehdota runko');
    expect(OUTLINE_TEXT.done(1, 'Paluu')).toBe('Ehdotettu runko on valmis: 1 askel luvulle ”Paluu”. Hyväksy tai hylkää askeleet tietopaneelin Luku-välilehdellä.');
    expect(OUTLINE_TEXT.done(6, '')).toBe('Ehdotettu runko on valmis: 6 askelta. Hyväksy tai hylkää askeleet tietopaneelin Luku-välilehdellä.');
    expect(OUTLINE_TEXT.none('Paluu')).toBe('Malli ei ehdottanut uusia askelia luvulle ”Paluu”.');
  });
});

// Review of the stage, A-07: the names part held only the names of the steps, none of the summary's
describe('Ehdota runko: the names of the summary go into the names part', () => {
  test('a Tarinakansio entry named in the summary (in any form the prefix rule reads) is in <erisnimet>', () => {
    const project = book({
      codex: [
        { id: 'e1', type: 'hahmo', name: 'Åke', aliases: [], description: 'Kääntäjä, 43.', state: 'auto' },
        { id: 'e2', type: 'hahmo', name: 'Anna Virta', aliases: ['Anna'], description: 'Kirjastonhoitaja.', state: 'auto' },
        { id: 'e3', type: 'hahmo', name: 'Risto Harju', aliases: ['Risto'], description: 'Kalastaja.', state: 'auto' },
        { id: 'e4', type: 'paikka', name: 'Lehtola', aliases: [], description: 'Kaupunki.', state: 'auto' }
      ],
      structure: [
        { id: 'c2', title: 'Kirjasto', content: 'Teksti, jossa ei ole nimiä.', synopsis: 'Åke pyytää Annan mukaan saareen. Risto lupaa veneensä.', beats: [{ id: 'b1', text: 'Åke tulee kirjastoon.', done: false }] }
      ]
    });
    const built = buildContext({ task: proposeTask({ beats: project.structure[0].beats }), project, chapterId: 'c2', text: '', budget });
    const names = built.system.split('\n').find(line => line.startsWith('Erisnimet ja termit kirjoitetaan näin'));
    expect(names).toContain('Åke');
    expect(names).toContain('Anna Virta');
    expect(names).toContain('Risto Harju');
    // A name neither the summary nor the steps mention stays out
    expect(names).not.toContain('Lehtola');
    // The summary excluded by the author is not searched either
    const without = buildContext({ task: proposeTask({ beats: project.structure[0].beats }), project, chapterId: 'c2', text: '', budget, exclude: ['chapterSummary'] });
    const left = without.system.split('\n').find(line => line.startsWith('Erisnimet ja termit kirjoitetaan näin')) || '';
    expect(left).not.toContain('Risto');
  });

  test('the write profile does not search the chapter\'s summary for names (only Ehdota runko\'s main text is its summary)', () => {
    expect(TASK_PROFILES.outline.mentionsInSummary).toBe(true);
    expect(TASK_PROFILES.write.mentionsInSummary).toBeUndefined();
  });
});

// Review of the stage, C-04 and A-03
describe('what the two requests tell when they end', () => {
  test('a failed step: the write flow\'s lead-in goes, the chapter is named, the notice stays', () => {
    expect(stepReason('Ei ehdotusta: malli palautti tyhjän tekstin.')).toBe('malli palautti tyhjän tekstin');
    expect(stepReason('Ei ehdotusta: Yhdyskäytävään ei saatu yhteyttä.')).toBe('Yhdyskäytävään ei saatu yhteyttä');
    expect(stepReason('Ei ehdotusta: Tekoälypyyntö epäonnistui: sovellus ei palauttanut vastausta.')).toBe('sovellus ei palauttanut vastausta');
    expect(stepReason('Ei ehdotusta.')).toBe('tuntematon virhe');
    expect(stepNotice('error', 'Ei ehdotusta: malli palautti tyhjän tekstin.', 'Satama')).toEqual({
      kind: 'error', text: 'Luvun ”Satama” askeleen kirjoittaminen epäonnistui: malli palautti tyhjän tekstin.', keep: true
    });
    expect(stepNotice('error', 'Ei ehdotusta: Yhteys katkesi.', '').text).toBe('Askeleen kirjoittaminen epäonnistui: Yhteys katkesi.');
    // Never two failures in one sentence
    for (const reason of ['Ei ehdotusta: Tekoälypyyntö epäonnistui: sovellus ei palauttanut vastausta.', 'Ei ehdotusta: malli ei vastannut.']) {
      const { text } = stepNotice('error', reason, 'Satama');
      expect(text.match(/epäonnistui/g)).toHaveLength(1);
      expect(text).not.toContain('Ei ehdotusta');
    }
  });

  test('a stop before the first sentence is info, a refusal a warning, a stop and the switch as they are', () => {
    expect(stepNotice('info', 'Pysäytetty ennen ensimmäistä kokonaista virkettä.', 'Satama')).toEqual({
      kind: 'info', text: 'Pysäytetty ennen ensimmäistä kokonaista virkettä.', keep: false
    });
    expect(stepNotice('warning', MESSAGES.noAI, 'Satama')).toEqual({ kind: 'warning', text: MESSAGES.noAI, keep: false });
    expect(stepNotice('error', 'Pyyntö pysäytettiin.', 'Satama')).toEqual({ kind: 'info', text: 'Pyyntö pysäytettiin.', keep: false });
    expect(stepNotice('error', 'Tekoäly pois -asetus on päällä.', 'Satama')).toMatchObject({ kind: 'warning', keep: false });
  });

  test('a stop or the wire guard wrapped in the write flow\'s lead-in is still shown as it is (verify, P8)', () => {
    expect(stepNotice('error', 'Ei ehdotusta: Pyyntö pysäytettiin.', 'Satama')).toEqual({ kind: 'info', text: 'Pyyntö pysäytettiin.', keep: false });
    const guard = 'Kehotteessa on tekstiä luvusta ”Varissaari”, joka on merkitty: Ei tekoälylle. Mitään ei lähetetty.';
    const said = stepNotice('error', `Ei ehdotusta: ${guard}`, 'Torstai-ilta');
    expect(said).toEqual({ kind: 'error', text: guard, keep: false });
    expect(said.text).not.toMatch(/epäonnistui/);
  });

  test('Ehdota runko: new proposals, none, a stop, a refusal and a failure', () => {
    const ok = { outcome: 'ok', steps: ['A.', 'B.'] };
    expect(proposeNotice({ result: ok, fresh: 2, title: 'Avain', shown: false })).toEqual({
      write: true, notice: { kind: 'success', text: OUTLINE_TEXT.done(2, 'Avain'), keep: true, show: true }
    });
    // With the Runko on screen the proposals are seen where they stand
    expect(proposeNotice({ result: ok, fresh: 2, title: 'Avain', shown: true })).toEqual({ write: true, notice: null });
    expect(proposeNotice({ result: ok, fresh: 0, title: 'Avain' })).toEqual({
      write: false, notice: { kind: 'info', text: 'Malli ei ehdottanut uusia askelia luvulle ”Avain”.', keep: false, show: false }
    });
    expect(proposeNotice({ result: { outcome: 'stopped' } }).notice).toMatchObject({ kind: 'info', text: 'Pyyntö pysäytettiin.' });
    expect(proposeNotice({ result: { outcome: 'blocked', message: null }, noAIMessage: MESSAGES.noAI }).notice).toMatchObject({ kind: 'warning', text: MESSAGES.noAI });
    expect(proposeNotice({ result: { outcome: 'failed', message: 'Yhdyskäytävään ei saatu yhteyttä.' }, title: 'Avain' })).toEqual({
      write: false, notice: { kind: 'error', text: 'Luvun ”Avain” rungon ehdotus epäonnistui: Yhdyskäytävään ei saatu yhteyttä.', keep: true, show: false }
    });
    expect(proposeNotice({ result: { outcome: 'failed', message: REASONS.unparsed } }).notice.text).toBe('Rungon ehdotus epäonnistui: mallin vastauksesta ei löytynyt askelia.');
    expect(proposeNotice({ result: { outcome: 'failed', message: 'Pyyntö pysäytettiin.' } }).notice).toMatchObject({ kind: 'info', keep: false });
  });

  test('the press of Kirjoita rungosta says what it does: it opens the bar (review of the stage, A-05)', () => {
    expect(OUTLINE_TEXT.writeTip).toContain('avaa palkin');
  });
});

// The P11 follow-up 1: an answer that came but held no steps it could read says so on its usage row
describe('an unreadable answer is marked on its usage row (markUnusable)', () => {
  test('runOutline tells of an unparsed answer, never of a readable one', async () => {
    const marks = [];
    const markUnusable = (given, reason) => marks.push([given.logId, reason]);
    const failed = await runOutline({ build: builderFor(book()), request: fakeRequests([answerOf('Tässä ei ole yhtään askelta vaan vapaata pohdintaa.')]).request, beats: BEATS, chapterId: 'c2', markUnusable }).done;
    expect(failed).toMatchObject({ outcome: 'failed', reason: 'unparsed' });
    expect(marks).toEqual([['log-7', 'unreadable']]);
    await runOutline({ build: builderFor(book()), request: fakeRequests([answerOf('ASKEL: Åke avaa kirjeen.\nASKEL: Hän soittaa Pekalle.')]).request, beats: BEATS, chapterId: 'c2', markUnusable }).done;
    expect(marks).toHaveLength(1);
  });
});
