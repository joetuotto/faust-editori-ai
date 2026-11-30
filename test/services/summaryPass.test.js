/**
 * @jest-environment node
 */
// Tee tiivistelmä on the request layer (long-manuscript stage P2): the request the context builder's
// `summary` profile makes, the answer as plain prose of at most 500 characters, a long chapter in parts,
// and every way a run can end. The result is a text: nothing here writes a chapter.
const {
  SUMMARY, REASONS, summaryRules, mergeRules, summaryTask, mergeTask, mergePayload,
  planSummary, cleanSummary, judgeAnswer, runSummary
} = require('../../src/services/ai/summaryPass');
const { buildContext, TASK_PROFILES, MESSAGES } = require('../../src/services/ai/contextBuilder');

const CHAPTER = [
  '# Saapuminen',
  '',
  'Aino astui yöjunasta laiturille, jolla ei ollut ketään. [TODO: tarkista aseman nimi]',
  '',
  '– Te olette varmaan Lehtosen tytär, sanoi asianajaja Pekka Mäkelä ja ojensi kolme avainta.',
  '',
  '* * *',
  '',
  'Kolmatta avainta hän ei osannut selittää. Äidin kirje jäi pöydälle avaamatta.'
].join('\n');

const project = (overrides = {}) => ({
  title: 'Lumen alla',
  language: 'fi',
  brief: 'Romaani paluusta pohjoiseen pikkukaupunkiin. Imperfekti, Ainon näkökulma.',
  style: 'Lyhyitä päälauseita. Ei adverbeja.',
  avoidWords: ['hehku'],
  codex: [
    { id: 'e1', type: 'hahmo', name: 'Aino', aliases: [], description: 'Kääntäjä, 43.', state: 'always' },
    { id: 'e2', type: 'hahmo', name: 'Pekka Mäkelä', aliases: ['Mäkelä'], description: 'Asianajaja.', state: 'mentioned' }
  ],
  structure: [
    { id: 'c1', title: 'Saapuminen', content: CHAPTER, synopsis: 'Vanha tiivistelmä.' },
    { id: 'c2', title: 'Talo mäellä', content: 'Toinen luku.', synopsis: 'Toisen tiivistelmä.' }
  ],
  ...overrides
});

// The context builder bound as the app binds it, with a budget in characters
// A chapter of sixty paragraphs, about 5 000 characters: more than a small window takes at once
const LONG = Array.from({ length: 60 }, (_, i) => `Kappale ${i + 1}: Aino käveli järven jäälle ja kuunteli, miten se narisi hänen allaan pitkään.`).join('\n\n');
const SMALL = { budgetChars: 6000 };

const builderFor = (book, { chapterId = 'c1', budgetChars = 200000 } = {}) => (task) => buildContext({
  task, project: book, chapterId, text: CHAPTER, budget: { promptBudgetChars: budgetChars, charsPerToken: 3, calibrated: true }
});

const answerOf = (text, extra = {}) => ({
  ok: true, text, stopReason: 'end_turn', cancelled: false, truncated: false, refused: false,
  promptTruncated: false, sawThinking: false, model: 'cherry:analyysi', logId: 'log-1', error: null, ...extra
});

// A request layer that answers from a list (a function gets the request) and records what it was sent
function fakeRequests(answers) {
  const sent = [];
  let cancelled = 0;
  const request = (options) => {
    sent.push(options);
    const next = answers[sent.length - 1];
    const answer = typeof next === 'function' ? next(options) : next;
    return { result: Promise.resolve(answer), cancel: () => { cancelled += 1; } };
  };
  return { request, sent, cancels: () => cancelled };
}

describe('cleanSummary: a model\'s answer as one paragraph of plain prose', () => {
  test('a plain answer is kept, with its ä and ö, without the white space around it', () => {
    expect(cleanSummary('  Aino saapuu yöjunalla. Mäkelä ojentaa avaimet.\n')).toBe('Aino saapuu yöjunalla. Mäkelä ojentaa avaimet.');
  });

  test('a label, a heading, list marks, bold marks, a code fence and wrapping quotation marks go', () => {
    expect(cleanSummary('Tiivistelmä: Aino saapuu.')).toBe('Aino saapuu.');
    expect(cleanSummary('**Tiivistelmä:** Aino saapuu.')).toBe('Aino saapuu.');
    expect(cleanSummary('## Luvun tiivistelmä\n\nAino saapuu. Äiti ei ole vastassa.')).toBe('Aino saapuu. Äiti ei ole vastassa.');
    expect(cleanSummary('- Aino saapuu.\n- Mäkelä ojentaa avaimet.')).toBe('Aino saapuu. Mäkelä ojentaa avaimet.');
    expect(cleanSummary('1. Aino saapuu.\n2) Hän saa avaimet.')).toBe('Aino saapuu. Hän saa avaimet.');
    expect(cleanSummary('Aino saa **kolme avainta**.')).toBe('Aino saa kolme avainta.');
    expect(cleanSummary('```\nAino saapuu.\n```')).toBe('Aino saapuu.');
    expect(cleanSummary('”Aino saapuu yöllä.”')).toBe('Aino saapuu yöllä.');
    // Quotation marks inside the text are the text's own
    expect(cleanSummary('Aino sanoo ”hyvää yötä” ja lähtee.')).toBe('Aino sanoo ”hyvää yötä” ja lähtee.');
    expect(cleanSummary('”Hyvää yötä”, Aino sanoo. Mäkelä vastaa: ”Huomenna.”')).toBe('”Hyvää yötä”, Aino sanoo. Mäkelä vastaa: ”Huomenna.”');
  });

  test('several lines become one paragraph', () => {
    expect(cleanSummary('Aino saapuu.\n\nHän saa avaimet.\nKolmas jää selittämättä.')).toBe('Aino saapuu. Hän saa avaimet. Kolmas jää selittämättä.');
  });

  test('a reasoning block in front goes; an answer cut inside one is empty', () => {
    expect(cleanSummary('<think>Mietin lukua.</think>\nAino saapuu.')).toBe('Aino saapuu.');
    expect(cleanSummary('<think>Mietin lukua')).toBe('');
    expect(cleanSummary('')).toBe('');
    expect(cleanSummary(null)).toBe('');
    expect(cleanSummary('Tiivistelmä:')).toBe('');
  });

  test('over the limit: the last whole sentence that fits, never a half word', () => {
    const long = 'Aino saapuu yöjunalla kotikaupunkiinsa. Asianajaja Mäkelä ojentaa hänelle kolme avainta. Kolmatta hän ei selitä.';
    expect(cleanSummary(long, 90)).toBe('Aino saapuu yöjunalla kotikaupunkiinsa. Asianajaja Mäkelä ojentaa hänelle kolme avainta.');
    expect(cleanSummary(long, 60)).toBe('Aino saapuu yöjunalla kotikaupunkiinsa.');
    expect(cleanSummary(long, long.length)).toBe(long);
    // 500 characters is the limit of the contract
    const many = Array.from({ length: 30 }, (_, i) => `Virke numero ${i + 1} kertoo jäästä.`).join(' ');
    const cut = cleanSummary(many);
    expect(cut.length).toBeLessThanOrEqual(500);
    expect(cut.endsWith('kertoo jäästä.')).toBe(true);
  });

  test('not even one sentence fits: cut at a word, with an ellipsis', () => {
    const one = 'Aino saapuu yöjunalla kotikaupunkiinsa, jossa asianajaja Mäkelä odottaa häntä asemalla avainten kanssa';
    const cut = cleanSummary(one, 40);
    expect(cut).toBe('Aino saapuu yöjunalla kotikaupunkiinsa…');
    expect(cut.length).toBeLessThanOrEqual(40);
  });

  test('an answer that ended at the answer limit loses its unfinished sentence', () => {
    expect(cleanSummary('Aino saapuu. Mäkelä ojentaa hänelle kol', 500, { cut: true })).toBe('Aino saapuu.');
    expect(cleanSummary('Aino saapuu. Mäkelä ojentaa avaimet.', 500, { cut: true })).toBe('Aino saapuu. Mäkelä ojentaa avaimet.');
    expect(cleanSummary('Aino saapuu yöjunalla ja', 500, { cut: true })).toBe('');
    // Without the flag the same text is a whole answer that happens to lack its full stop
    expect(cleanSummary('Aino saapuu yöjunalla ja', 500)).toBe('Aino saapuu yöjunalla ja');
  });
});

// Review C-02: a number and a full stop are a date or an ordinal in Finnish, not a list mark or a sentence end
describe('cleanSummary keeps Finnish dates, ordinals and abbreviations whole', () => {
  test('a date or an ordinal at the start of the answer stays', () => {
    expect(cleanSummary('12. joulukuuta Aino löytää kirjeen.')).toBe('12. joulukuuta Aino löytää kirjeen.');
    expect(cleanSummary('3. luvussa Aino palaa taloon.')).toBe('3. luvussa Aino palaa taloon.');
    expect(cleanSummary('1. adventtina Aino avaa lippaan.\n\nÄidin kirje on sen pohjalla.')).toBe('1. adventtina Aino avaa lippaan. Äidin kirje on sen pohjalla.');
    // Two paragraphs that each begin with a date are not a list: a list counts from one
    expect(cleanSummary('12. joulukuuta Aino lähtee.\n13. joulukuuta hän palaa.')).toBe('12. joulukuuta Aino lähtee. 13. joulukuuta hän palaa.');
    expect(cleanSummary('Tiivistelmä: 12. joulukuuta Aino löytää kirjeen.')).toBe('12. joulukuuta Aino löytää kirjeen.');
  });

  test('a numbered list still loses its marks: at least two lines, counted from one', () => {
    expect(cleanSummary('1. Aino saapuu.\n2. Hän saa avaimet.\n3. Kolmas jää selittämättä.')).toBe('Aino saapuu. Hän saa avaimet. Kolmas jää selittämättä.');
    expect(cleanSummary('## Tiivistelmä\n1) Aino saapuu.\n2) Hän saa avaimet.')).toBe('Aino saapuu. Hän saa avaimet.');
    // A date inside a list item is the item's own text
    expect(cleanSummary('1. Aino saapuu 12. joulukuuta.\n2. Hän saa avaimet.')).toBe('Aino saapuu 12. joulukuuta. Hän saa avaimet.');
  });

  test('a text over the limit is never cut after a number and a full stop that a small letter follows', () => {
    const long = 'Aino matkustaa 12. joulukuuta Helsinkiin ja tapaa ' + 'x'.repeat(480) + '. Loppu.';
    const cut = cleanSummary(long);
    expect(cut).not.toBe('Aino matkustaa 12.');
    expect(cut.startsWith('Aino matkustaa 12. joulukuuta Helsinkiin ja tapaa')).toBe(true);
    expect(cut.length).toBeLessThanOrEqual(500);

    const dated = 'Aino saapuu taloon. Hän löytää kirjeen 12. joulukuuta ullakolta, lukitusta lippaasta, jonka avain on kadonnut.';
    expect(cleanSummary(dated, 45)).toBe('Aino saapuu taloon.');
    expect(cleanSummary(dated, 19)).toBe('Aino saapuu taloon.');
    // A year at the end of a sentence is still an end: a capital letter follows
    expect(cleanSummary('Aino syntyi vuonna 1962. Hän palaa taloon vasta äitinsä kuoltua, eikä tunne enää ketään.', 30)).toBe('Aino syntyi vuonna 1962.');
  });

  test('nor after an abbreviation or inside a line of speech that the sentence continues', () => {
    const abbreviated = 'Aino ostaa mm. leipää ja lähtee sitten kävellen asemalle, jossa asianajaja jo odottaa. Juna on myöhässä.';
    expect(cleanSummary(abbreviated, 40)).toBe('Aino ostaa mm. leipää ja lähtee sitten…');
    const spoken = '”Minne sinä menet?” hän kysyi ja jäi seisomaan portaille, kunnes auto oli kadonnut. Aino ei vastannut.';
    expect(cleanSummary(spoken, 60)).toBe('”Minne sinä menet?” hän kysyi ja jäi seisomaan portaille…');
    expect(cleanSummary(spoken, 90)).toBe('”Minne sinä menet?” hän kysyi ja jäi seisomaan portaille, kunnes auto oli kadonnut.');
  });

  test('an answer cut at the limit ends at its last real sentence end', () => {
    expect(cleanSummary('Aino saapuu taloon. Hän löytää kirjeen 12. joulukuuta ulla', 500, { cut: true })).toBe('Aino saapuu taloon.');
  });
});

describe('judgeAnswer: what one answer is worth', () => {
  test('a readable answer is the summary', () => {
    expect(judgeAnswer(answerOf('Aino saapuu.'), 500)).toEqual({ status: 'ok', text: 'Aino saapuu.' });
  });

  test('a stop is a stop, not a failure', () => {
    expect(judgeAnswer(answerOf('', { cancelled: true, stopReason: 'cancelled' }), 500)).toEqual({ status: 'stopped' });
  });

  test('a failed request keeps the request layer\'s own sentence', () => {
    const off = judgeAnswer({ ok: false, error: { code: 'ai_off', message: 'Tekoäly pois -asetus on päällä.' } }, 500);
    expect(off).toMatchObject({ status: 'failed', reason: 'ai_off', message: 'Tekoäly pois -asetus on päällä.' });
    expect(judgeAnswer({ ok: false }, 500)).toMatchObject({ status: 'failed', reason: 'error', message: REASONS.noAnswer });
    expect(judgeAnswer(undefined, 500)).toMatchObject({ status: 'failed', reason: 'no-answer' });
  });

  test('a refusal, a prompt the model did not see whole, an empty answer and a cut one each have their reason', () => {
    expect(judgeAnswer(answerOf('En voi.', { refused: true }), 500)).toMatchObject({ status: 'failed', reason: 'refusal', message: 'malli kieltäytyi tehtävästä' });
    expect(judgeAnswer(answerOf('Aino saapuu.', { promptTruncated: true }), 500)).toMatchObject({ status: 'failed', reason: 'prompt-truncated' });
    expect(judgeAnswer(answerOf('  '), 500)).toMatchObject({ status: 'failed', reason: 'empty', message: 'malli palautti tyhjän vastauksen' });
    expect(judgeAnswer(answerOf('', { truncated: true, sawThinking: true }), 500)).toMatchObject({ status: 'failed', reason: 'reasoning-exhausted' });
    expect(judgeAnswer(answerOf('Aino saapuu yöjunalla ja', { truncated: true }), 500)).toMatchObject({ status: 'failed', reason: 'max-tokens', message: 'vastaus katkesi kesken' });
  });

  test('a cut answer with whole sentences is used up to its last one', () => {
    expect(judgeAnswer(answerOf('Aino saapuu. Mäkelä ojentaa hänelle kol', { truncated: true }), 500)).toEqual({ status: 'ok', text: 'Aino saapuu.' });
  });

  test('the reasons read after "Tiivistelmän tekeminen epäonnistui: " (lower case, no full stop at the end)', () => {
    Object.values(REASONS).forEach(reason => {
      expect(reason).toMatch(/^[a-zåäö]/);
      expect(reason.endsWith('.')).toBe(false);
    });
  });
});

describe('the request', () => {
  test('the profile: the book\'s core and the names go along, the style guide and the summaries do not', () => {
    expect(TASK_PROFILES.summary.parts).toEqual(['brief', 'names']);
    expect(TASK_PROFILES.summary.payloadTag).toBe('luku');
  });

  test('the task for a whole chapter and for a part of it', () => {
    const whole = summaryTask();
    expect(whole).toMatchObject({ id: 'summary', payloadTag: 'luku', payloadLabel: 'luku', answerTokens: SUMMARY.ANSWER_TOKENS });
    expect(whole.instruction).toBe('Kirjoita tämän luvun tiivistelmä.');
    expect(whole.rules).toEqual(summaryRules(500));
    const part = summaryTask({ part: 2, parts: 3 });
    expect(part.instruction).toBe('Teksti on luvun osa 2/3. Kirjoita tämän osan tiivistelmä.');
    expect(part.rules).toEqual(summaryRules(400));
    expect(part.payloadLabel).toBe('luvun osa');
  });

  test('the rules ask for what happens, to whom and where, plain prose within the limit, and no judgement', () => {
    const rules = summaryRules(500).join('\n');
    expect(rules).toContain('mitä tapahtuu, keille ja missä, ja mikä tekstin aikana muuttuu');
    expect(rules).toContain('enintään 500 merkkiä');
    expect(rules).toContain('Älä arvioi tekstiä');
    expect(rules).toContain('Älä lisää mitään, mitä tekstissä ei sanota');
    // Plain lines, never JSON (contract rule 8)
    expect(rules).not.toMatch(/json/i);
    expect(mergeRules(500).join('\n')).toContain('Yhdistä ne yhdeksi luvun tiivistelmäksi');
  });

  test('what the model is sent for a Finnish book: role, language rule, rules, core, names, text, task', () => {
    const { request, sent } = fakeRequests([answerOf('Aino saapuu.')]);
    return runSummary({ text: CHAPTER, build: builderFor(project()), request, meta: { chapterId: 'c1' } }).done.then(() => {
      const [{ system, messages }] = sent;
      expect(system.split('\n')[0]).toBe(TASK_PROFILES.summary.role);
      expect(system).toContain('Kirjoita ja vastaa suomeksi.');
      expect(system).toContain('- Tiivistä vain <luku>-osan teksti.');
      expect(system).toContain('<kirjan_ydin>\nRomaani paluusta pohjoiseen pikkukaupunkiin. Imperfekti, Ainon näkökulma.\n</kirjan_ydin>');
      expect(system).toContain('Erisnimet ja termit kirjoitetaan näin: Aino, Pekka Mäkelä');
      // Not the proofreader's wording, and nothing of what the profile leaves out
      expect(system).not.toContain('joita ei korjata');
      expect(system).not.toContain('Lyhyitä päälauseita');
      expect(system).not.toContain('hehku');
      expect(system).not.toContain('Kääntäjä, 43.');

      expect(messages).toHaveLength(1);
      const user = messages[0].content;
      expect(user).toMatch(/^<luku>\n# Saapuminen\n\nAino astui yöjunasta laiturille, jolla ei ollut ketään\.\n\n/);
      expect(user).toContain('– Te olette varmaan Lehtosen tytär, sanoi asianajaja Pekka Mäkelä ja ojensi kolme avainta.');
      expect(user).toContain('Äidin kirje jäi pöydälle avaamatta.\n</luku>');
      expect(user.endsWith('<ohje>\nKirjoita tämän luvun tiivistelmä.\n</ohje>')).toBe(true);
      // The author's note is not text to summarise, and no other chapter's summary goes along
      expect(user).not.toContain('TODO');
      expect(user).not.toContain('Toisen tiivistelmä');
      expect(user).not.toContain('Vanha tiivistelmä');
    });
  });

  test('an English book gets the builder\'s English language rule', () => {
    const { request, sent } = fakeRequests([answerOf('Aino arrives.')]);
    return runSummary({ text: CHAPTER, build: builderFor(project({ language: 'en' })), request }).done.then(() => {
      expect(sent[0].system).toContain('Write and answer in English.');
    });
  });

  test('the usage row is Tee tiivistelmä\'s own, without an instruction of the author', () => {
    const { request, sent } = fakeRequests([answerOf('Aino saapuu.')]);
    return runSummary({ text: CHAPTER, build: builderFor(project()), request, meta: { chapterId: 'c1' }, makeId: () => 's-testi' }).done.then((result) => {
      expect(sent[0].meta).toEqual({ action: 'summary', actionLabel: 'Tee tiivistelmä', instruction: '', chapterId: 'c1', runId: 's-testi' });
      expect(result.runId).toBe('s-testi');
    });
  });
});

describe('planSummary', () => {
  test('a chapter that fits is one batch; the reasoning reserve comes out of the room', () => {
    const plan = planSummary({ text: CHAPTER, build: builderFor(project()) });
    expect(plan.blocked).toBeNull();
    expect(plan.batches).toHaveLength(1);
    expect(plan.reserve).toBe(SUMMARY.REASONING_TOKENS);
    expect(plan.maxChars).toBe(SUMMARY.BATCH_MAX_CHARS);
  });

  test('a small window: the reserve is at most half of the prompt\'s room, and the text goes in parts', () => {
    const plan = planSummary({ text: LONG, build: builderFor(project(), SMALL) });
    // 6 000 characters at 3 per token are 2 000 tokens of room: half of it is the reserve
    expect(plan.reserve).toBe(1000);
    expect(plan.maxChars).toBeGreaterThanOrEqual(SUMMARY.BATCH_MIN_CHARS);
    expect(plan.maxChars).toBeLessThan(3000);
    expect(plan.batches.length).toBeGreaterThan(1);
    plan.batches.forEach(batch => expect(batch.text.length).toBeLessThanOrEqual(plan.maxChars));
    // Every line is in exactly one batch, in order
    expect(plan.batches.map(batch => batch.text).join('\n\n')).toBe(LONG);
  });

  // Review A-01
  test('parts are cut with a margin: each takes at most nine tenths of the room a whole text may take', () => {
    const build = builderFor(project(), SMALL);
    const plan = planSummary({ text: LONG, build });
    const probe = build({ ...summaryTask(), payload: '' });
    const room = Math.floor((probe.budgetTokens - plan.reserve) * probe.charsPerToken) - probe.totalChars - 40;
    expect(SUMMARY.PART_MARGIN).toBe(0.9);
    expect(plan.maxChars).toBe(Math.floor(room * 0.9));
    plan.batches.forEach(batch => expect(batch.text.length).toBeLessThanOrEqual(Math.floor(room * 0.9)));
  });

  test('a text that fits whole is not cut by the margin', () => {
    const build = builderFor(project(), { budgetChars: 9000 });
    const probe = build({ ...summaryTask(), payload: '' });
    const reserve = Math.min(SUMMARY.REASONING_TOKENS, Math.floor(probe.budgetTokens * SUMMARY.REASONING_SHARE));
    const room = Math.floor((probe.budgetTokens - reserve) * probe.charsPerToken) - probe.totalChars - 40;
    // A text between nine tenths of the room and the whole of it
    const paragraph = 'Aino käveli järven jäälle ja kuunteli, miten se narisi hänen allaan pitkään.';
    const lines = [];
    while (lines.join('\n\n').length < room * 0.94) lines.push(paragraph);
    const text = lines.join('\n\n');
    expect(text.length).toBeLessThan(room - 2 * lines.length);
    expect(text.length).toBeGreaterThan(Math.floor(room * 0.9));

    const plan = planSummary({ text, build });
    expect(plan.batches).toHaveLength(1);
    expect(plan.batches[0].text).toBe(text);
    expect(plan.maxChars).toBe(room);
  });

  test('the plan carries the measurement the room was counted with, when the builder reports one', () => {
    expect(planSummary({ text: CHAPTER, build: builderFor(project()) }).measure).toBeNull();
    const withBudget = (task) => ({ ...builderFor(project())(task), budget: { charsPerToken: 2.4, calibrated: true, promptBudgetTokens: 5000 } });
    expect(planSummary({ text: CHAPTER, build: withBudget }).measure).toEqual({ charsPerToken: 2.4, calibrated: true });
    const uncalibrated = (task) => ({ ...builderFor(project())(task), budget: { charsPerToken: 2.7 } });
    expect(planSummary({ text: CHAPTER, build: uncalibrated }).measure).toEqual({ charsPerToken: 2.7, calibrated: false });
  });

  test('too little text, a protected chapter and a missing chapter are blocked before any request', () => {
    expect(planSummary({ text: 'Lyhyt.', build: builderFor(project()) }).blocked).toEqual({ reason: 'empty', message: REASONS.tooShort });
    expect(planSummary({ text: '[TODO: kirjoita tämä luku myöhemmin, kunhan juoni on selvä]', build: builderFor(project()) }).blocked.reason).toBe('empty');

    const guarded = project();
    guarded.structure[0].noAI = true;
    expect(planSummary({ text: CHAPTER, build: builderFor(guarded), noAIMessage: MESSAGES.noAI }).blocked).toEqual({ reason: 'noAI', message: MESSAGES.noAI });
    expect(planSummary({ text: CHAPTER, build: builderFor(project(), { chapterId: 'poissa' }) }).blocked).toEqual({ reason: 'no-chapter', message: REASONS.noChapter });
  });
});

describe('runSummary', () => {
  test('one request, and the answer is the summary', async () => {
    const { request, sent } = fakeRequests([answerOf('Tiivistelmä: Aino saapuu yöjunalla ja saa isänsä talon avaimet.')]);
    const progress = [];
    const result = await runSummary({ text: CHAPTER, build: builderFor(project()), request, onProgress: (p) => progress.push(p) }).done;
    expect(result).toMatchObject({
      outcome: 'ok', summary: 'Aino saapuu yöjunalla ja saa isänsä talon avaimet.', requests: 1, parts: 1,
      reason: null, message: null, model: 'cherry:analyysi', logId: 'log-1'
    });
    expect(sent).toHaveLength(1);
    expect(progress).toEqual([{ step: 1, steps: 1 }]);
    // The answer limit carries the reasoning reserve (the request layer adds the model's own headroom)
    expect(sent[0].maxTokens).toBe(SUMMARY.ANSWER_TOKENS + SUMMARY.REASONING_TOKENS);
  });

  // Review A-03: a text of at most 500 characters is not asked with room for thousands of reasoning tokens
  test('the model is asked not to reason, and the reserve is in proportion to the answer', async () => {
    expect(SUMMARY.THINKING).toBe('off');
    expect(SUMMARY.ANSWER_TOKENS).toBe(500);
    expect(SUMMARY.REASONING_TOKENS).toBeLessThanOrEqual(2 * SUMMARY.ANSWER_TOKENS);
    const one = fakeRequests([answerOf('Aino saapuu.')]);
    await runSummary({ text: CHAPTER, build: builderFor(project()), request: one.request }).done;
    expect(one.sent[0].thinking).toBe('off');
    expect(one.sent[0].maxTokens).toBe(1500);

    // Every request of a long chapter the same: the parts and the merge
    const parts = planSummary({ text: LONG, build: builderFor(project(), SMALL) }).batches.length;
    const many = fakeRequests([...Array.from({ length: parts }, (_, i) => answerOf(`Osan ${i + 1} tapahtumat.`)), answerOf('Aino kävelee jäälle.')]);
    await runSummary({ text: LONG, build: builderFor(project(), SMALL), request: many.request }).done;
    expect(many.sent).toHaveLength(parts + 1);
    many.sent.forEach(sent => {
      expect(sent.thinking).toBe('off');
      expect(sent.maxTokens).toBeLessThanOrEqual(1500);
    });
  });

  test('a long chapter: one request per part, then one that merges the part summaries', async () => {
    const long = LONG;
    const build = builderFor(project(), SMALL);
    const parts = planSummary({ text: long, build }).batches.length;
    expect(parts).toBeGreaterThan(1);
    const answers = Array.from({ length: parts }, (_, i) => answerOf(`Osan ${i + 1} tapahtumat.`));
    answers.push(answerOf('Aino kävelee jäälle, ja jää pettää.'));
    const { request, sent } = fakeRequests(answers);
    const progress = [];
    const result = await runSummary({ text: long, build, request, onProgress: (p) => progress.push(p) }).done;

    expect(result).toMatchObject({ outcome: 'ok', summary: 'Aino kävelee jäälle, ja jää pettää.', requests: parts + 1, parts });
    expect(sent).toHaveLength(parts + 1);
    expect(sent[0].messages[0].content).toContain(`<ohje>\nTeksti on luvun osa 1/${parts}. Kirjoita tämän osan tiivistelmä.\n</ohje>`);
    expect(sent[0].system).toContain('enintään 400 merkkiä');
    const merge = sent[parts];
    expect(merge.system).toContain('- <osat> sisältää saman luvun peräkkäisten osien tiivistelmät järjestyksessä.');
    expect(merge.system).toContain('enintään 500 merkkiä');
    expect(merge.messages[0].content).toContain('<osat>\nOsa 1: Osan 1 tapahtumat.\n\nOsa 2: Osan 2 tapahtumat.');
    expect(merge.messages[0].content).toContain('<ohje>\nYhdistä osien tiivistelmät yhdeksi luvun tiivistelmäksi.\n</ohje>');
    expect(progress).toEqual(Array.from({ length: parts + 1 }, (_, i) => ({ step: i + 1, steps: parts + 1 })));
    expect(mergePayload(['Yksi.', 'Kaksi.'])).toBe('Osa 1: Yksi.\n\nOsa 2: Kaksi.');
    expect(mergeTask().payloadTag).toBe('osat');
  });

  // Review A-01: the measurement of characters per token moves with every answer. A part that was cut to
  // fit by the measurement of the run's start must be sent, not refused as too large at its turn.
  describe('a planned part is always sent, although the measurement moves during the run', () => {
    const { createContextSession } = require('../../src/services/ai/contextSession');
    const BIG = Array.from({ length: 400 }, (_, i) => `Kappale ${i + 1}: Aino käveli järven jäälle ja kuunteli, miten se narisi hänen allaan pitkään.`).join('\n\n');

    // A client like the app's: the room is counted from the window and the present measurement
    const movingSession = (ratios) => {
      let at = 0;
      const client = {
        modelFor: () => 'malli-analyysi',
        budgetFor: (model, answerTokens) => {
          const charsPerToken = ratios[Math.min(at, ratios.length - 1)];
          const promptBudgetTokens = 8000 - (answerTokens + 2000) - 200;
          return { model, promptBudgetTokens, charsPerToken, promptBudgetChars: Math.floor(promptBudgetTokens * charsPerToken), calibrated: true };
        }
      };
      const session = createContextSession({ aiClient: client, settings: { get: (key, fallback) => fallback, set: () => {} } });
      return { session, answered: () => { at += 1; } };
    };
    const book = () => project({ structure: [{ id: 'c1', title: 'Pitkä', content: BIG }] });
    const run = (ratios, { hold = true } = {}) => {
      const { session, answered } = movingSession(ratios);
      const sent = [];
      const request = (options) => {
        sent.push(options);
        answered();
        return { result: Promise.resolve(answerOf(`Vastaus ${sent.length}.`)), cancel: () => {} };
      };
      const build = (task, measure) => session.build({
        task, project: book(), chapterId: 'c1', text: BIG, role: 'analysis', answerTokens: task.answerTokens, measure: hold ? measure : undefined
      });
      const plan = planSummary({ text: BIG, build });
      return runSummary({ text: BIG, build, request }).done.then(result => ({ result, sent, plan }));
    };

    test('the reviewer\'s case: 2.4 characters per token when the parts are cut, 2.3 after the first answer', async () => {
      const { result, sent, plan } = await run([2.4, 2.3, 2.3, 2.3, 2.3]);
      expect(plan.batches.length).toBeGreaterThanOrEqual(3);
      expect(plan.measure).toEqual({ charsPerToken: 2.4, calibrated: true });
      expect(result).toMatchObject({ outcome: 'ok', parts: plan.batches.length, requests: plan.batches.length + 1 });
      expect(sent).toHaveLength(plan.batches.length + 1);
      // The chapter went out from its first line to its last, each part once
      const texts = sent.slice(0, -1).map(options => /<luku>\n([\s\S]*)\n<\/luku>/.exec(options.messages[0].content)[1]);
      expect(texts.join('\n\n')).toBe(BIG);
    });

    test('a larger move than the margin covers: the part is still sent, by the measurement it was cut with', async () => {
      const ratios = [2.4, 2.0, 1.9, 1.9, 1.9, 1.9];
      const { result, sent, plan } = await run(ratios);
      expect(result).toMatchObject({ outcome: 'ok', requests: plan.batches.length + 1 });
      expect(sent).toHaveLength(plan.batches.length + 1);

      // The same run with every request counted by the measurement of its own moment is the old defect:
      // the first part is paid for, the second is refused, and the author is sent to the window setting
      const old = await run(ratios, { hold: false });
      expect(old.result).toMatchObject({ outcome: 'failed', reason: 'over-budget', message: REASONS.overBudget });
      expect(old.sent).toHaveLength(1);
    });

    test('a measurement that moves up changes nothing either', async () => {
      const { result, sent, plan } = await run([2.4, 2.9, 3.1, 3.1, 3.1]);
      expect(result.outcome).toBe('ok');
      expect(sent).toHaveLength(plan.batches.length + 1);
    });
  });

  test('a part that fails ends the run: a summary that leaves a part of the chapter out is not offered', async () => {
    const { request, sent } = fakeRequests([answerOf('Osan 1 tapahtumat.'), answerOf('')]);
    const result = await runSummary({ text: LONG, build: builderFor(project(), SMALL), request }).done;
    expect(result).toMatchObject({ outcome: 'failed', summary: '', reason: 'empty', message: REASONS.empty });
    expect(sent).toHaveLength(2);
  });

  test('a failed request: the outcome and the request layer\'s sentence', async () => {
    const { request } = fakeRequests([{ ok: false, error: { code: 'no_model', message: 'Mallia ei ole valittu.' }, model: '' }]);
    const result = await runSummary({ text: CHAPTER, build: builderFor(project()), request }).done;
    expect(result).toMatchObject({ outcome: 'failed', summary: '', reason: 'no_model', message: 'Mallia ei ole valittu.' });
  });

  test('Pysäytä tekoäly: the request is cancelled and the run ends as stopped, with no summary', async () => {
    let finish;
    const sent = [];
    const cancel = jest.fn(() => finish(answerOf('', { cancelled: true, stopReason: 'cancelled' })));
    const request = (options) => {
      sent.push(options);
      return { result: new Promise((resolve) => { finish = resolve; }), cancel };
    };
    const run = runSummary({ text: CHAPTER, build: builderFor(project()), request });
    await Promise.resolve();
    run.cancel();
    const result = await run.done;
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ outcome: 'stopped', summary: '', reason: 'cancelled', message: null });
  });

  test('a stop between two parts: no further request is sent, and the parts read so far are not a summary', async () => {
    const sent = [];
    let release;
    // A request layer that does not notice the stop: the run's own flag must end it
    const request = (options) => {
      sent.push(options);
      return { result: new Promise((resolve) => { release = resolve; }), cancel: () => {} };
    };
    const run = runSummary({ text: LONG, build: builderFor(project(), SMALL), request });
    run.cancel();
    release(answerOf('Osan 1 tapahtumat.'));
    const result = await run.done;
    expect(result).toMatchObject({ outcome: 'stopped', summary: '', reason: 'cancelled' });
    expect(sent).toHaveLength(1);
  });

  test('a chapter marked "Ei tekoälylle" sends nothing, also when it is marked during the run', async () => {
    const guarded = project();
    guarded.structure[0].noAI = true;
    const first = fakeRequests([answerOf('Aino saapuu.')]);
    const blocked = await runSummary({ text: CHAPTER, build: builderFor(guarded), request: first.request, noAIMessage: MESSAGES.noAI }).done;
    expect(blocked).toMatchObject({ outcome: 'blocked', reason: 'noAI', message: MESSAGES.noAI, summary: '' });
    expect(first.sent).toHaveLength(0);

    // Marked after the plan was made: the next build refuses
    const book = project();
    let builds = 0;
    const build = (task) => {
      builds += 1;
      if (builds > 1) book.structure[0].noAI = true;
      return builderFor(book)(task);
    };
    const second = fakeRequests([answerOf('Aino saapuu.')]);
    const late = await runSummary({ text: CHAPTER, build, request: second.request, noAIMessage: MESSAGES.noAI }).done;
    expect(late).toMatchObject({ outcome: 'blocked', reason: 'noAI' });
    expect(second.sent).toHaveLength(0);
  });

  test('a text that does not fit the window even alone fails with its reason', async () => {
    const { request, sent } = fakeRequests([answerOf('Aino saapuu.')]);
    // The fixed parts of the request alone are over this budget
    const result = await runSummary({ text: CHAPTER, build: builderFor(project(), { budgetChars: 300 }), request }).done;
    expect(result).toMatchObject({ outcome: 'failed', reason: 'over-budget', message: REASONS.overBudget });
    expect(sent).toHaveLength(0);
  });

  test('a builder or a request layer that throws never rejects the run', async () => {
    const broken = await runSummary({ text: CHAPTER, build: () => { throw new Error('rikki'); }, request: () => ({}) }).done;
    expect(broken).toMatchObject({ outcome: 'failed', reason: 'exception' });
    expect(broken.message).toBe(`${REASONS.unexpected} (rikki)`);
    const noLayer = await runSummary({ text: CHAPTER, build: builderFor(project()), request: () => { throw new Error('ei siltaa'); } }).done;
    expect(noLayer.outcome).toBe('failed');
  });

  test('nothing in the result is a chapter: the caller stores the text as a proposal', async () => {
    const book = project();
    const frozen = JSON.stringify(book);
    const { request } = fakeRequests([answerOf('Aino saapuu.')]);
    const result = await runSummary({ text: CHAPTER, build: builderFor(book), request }).done;
    expect(Object.keys(result).sort()).toEqual(['logId', 'message', 'model', 'outcome', 'parts', 'reason', 'requests', 'runId', 'summary']);
    expect(JSON.stringify(book)).toBe(frozen);
  });
});

describe('runChapterSummary: the app\'s own request layer and context session', () => {
  afterEach(() => {
    jest.resetModules();
    jest.dontMock('../../src/services/ai/aiClient.js');
    jest.dontMock('../../src/services/ai/contextSession.js');
  });

  test('the role is analysis for the model\'s budget and for the request, and an exhausted answer is asked once more', async () => {
    const built = [];
    const sent = [];
    jest.doMock('../../src/services/ai/aiClient.js', () => ({
      getAIClient: () => ({
        request: (options) => {
          sent.push(options);
          return { result: Promise.resolve(answerOf('Aino saapuu.')), cancel: () => {} };
        }
      })
    }));
    jest.doMock('../../src/services/ai/contextSession.js', () => ({
      getContextSession: () => ({
        build: (args) => {
          built.push(args);
          return { ...builderFor(args.project, { chapterId: args.chapterId })(args.task), budget: { charsPerToken: 2.4, calibrated: true } };
        }
      })
    }));
    const { runChapterSummary } = require('../../src/services/ai/summaryPass');
    const book = project();
    const result = await runChapterSummary({ getProject: () => book, chapterId: 'c1', text: CHAPTER }).done;

    expect(result).toMatchObject({ outcome: 'ok', summary: 'Aino saapuu.' });
    expect(built.every(args => args.role === 'analysis' && args.project === book && args.chapterId === 'c1')).toBe(true);
    expect(built[built.length - 1].answerTokens).toBe(SUMMARY.ANSWER_TOKENS + SUMMARY.REASONING_TOKENS);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ role: 'analysis', retryOnEmpty: true, thinking: 'off' });
    // The first build measures; every later one is counted by that measurement (review A-01)
    expect(built[0].measure).toBeUndefined();
    expect(built.length).toBeGreaterThan(1);
    built.slice(1).forEach(args => expect(args.measure).toEqual({ charsPerToken: 2.4, calibrated: true }));
    expect(sent[0].meta).toMatchObject({ action: 'summary', actionLabel: 'Tee tiivistelmä', chapterId: 'c1' });
  });
});

// app.js is one component that Jest cannot render: this reads how it uses the run and the proposal
describe('the wiring of app.js, ChapterSummaryField.js and ContextRow.js', () => {
  const fs = require('fs');
  const path = require('path');
  const read = (file) => fs.readFileSync(path.join(__dirname, '..', '..', file), 'utf8');
  const APP = read('app.js');
  const FIELD = read('src/components/ChapterSummaryField.js');
  const body = (name) => {
    const from = APP.indexOf(`const ${name} = `);
    expect(from).toBeGreaterThan(-1);
    const next = APP.indexOf('\n  const ', from + 10);
    return APP.slice(from, next === -1 ? undefined : next);
  };

  test('Tee tiivistelmä runs through the request layer, and its answer is stored as a proposal only', () => {
    const run = body('runSummary');
    expect(run).toContain('const run = runChapterSummary({');
    expect(run).toContain('getProject: () => projectRef.current,');
    expect(run).toContain('structure: updateChapter(prev.structure, chapterId, ch => withProposal(ch, result.summary, startedAt))');
    // The proposal is as old as the text it was made from: the time is taken before the request
    expect(run.indexOf('const startedAt = new Date().toISOString();')).toBeLessThan(run.indexOf('runChapterSummary({'));
    // Nothing in the run takes the proposal into use or writes the summary in use
    expect(run).not.toContain('acceptProposal');
    expect(run).not.toContain('withOwnSummary');
    expect(run).not.toMatch(/synopsis\w*:/);
    // The guards a disabled button gives, for the menu item; and the answer of another project is dropped
    expect(run).toContain("if (chapterNoAI) { notify('warning', MESSAGES.noAI); return; }");
    expect(run).toContain('if (!chapterHasEnoughText()) return;');
    expect(run).toContain('if (projectEpochRef.current !== epoch) return;');
    // A failure reads '<Toiminto> epäonnistui: <syy>.' (menu spec B.12); a stop and the switch as they are
    expect(run).toContain(": notify('error', 'Tiivistelmän tekeminen epäonnistui: ' + failureReason(result.message) + '.'));");
    expect(run).toContain('? notify(asIs.kind, asIs.text)');
    expect(run).toContain("notify('info', reasonText('cancelled'));");
  });

  // Review A-04: a failure notice stays until closed, so something must close it when it is no longer the news
  test('a failed run\'s notice is kept, and the next run of that chapter or another project closes it', () => {
    const run = body('runSummary');
    expect(run).toContain("summaryNotices.put('failed', chapterId, asIs");
    const closes = run.indexOf("summaryNotices.close('failed', chapterId);");
    expect(closes).toBeGreaterThan(-1);
    expect(closes).toBeLessThan(run.indexOf('runChapterSummary({'));
    // Only this chapter's: the failure of another chapter is still what happened there
    expect(run).not.toContain("summaryNotices.close('failed');");
    expect(body('openProject')).toContain('summaryNotices.closeAll();');
    expect(APP).toContain('if (!summaryNoticesRef.current) summaryNoticesRef.current = createChapterNotices();');
    // The notice of a result that waits is kept the same way, one at a time
    expect(body('showSigilResult')).toMatch(/summaryNotices\.close\('done'\);\s*summaryNotices\.put\('done', result\.chapterId, notify\('success', 'Tekoälyn tiivistelmä on valmis\.', \{/);
    expect(body('rejectSummaryProposal')).toContain("summaryNotices.close('done', chapterId);");
  });

  test('the old path is gone: no caller of the old request functions is left for the summary', () => {
    expect(APP).not.toContain('generateSynopsis');
    expect(body('runSummary')).not.toContain('callAIWithMode');
    expect(body('runSummary')).not.toContain('runChapterAnalysis');
    expect(read('src/services/ai/summaryPass.js')).not.toMatch(/callAIWithMode|claudeAPI/);
  });

  test('the proposal becomes the summary only through Ota käyttöön: one caller of acceptProposal', () => {
    // The import, and in acceptSummaryProposal the write and the note of what the write leaves (for Kumoa)
    expect(APP.match(/\bacceptProposal\b/g)).toHaveLength(3);
    const accept = body('acceptSummaryProposal');
    expect(accept.match(/\bacceptProposal\b/g)).toHaveLength(2);
    expect(accept).toContain('structure: updateChapter(prev.structure, chapterId, acceptProposal)');
    expect(accept).toContain('const accepted = acceptProposal(chapter);');
    // What it replaced comes back with Kumoa, in the same project only
    expect(accept).toContain('const saved = summaryFieldsOf(chapter);');
    expect(accept).toContain('restoreSummary(ch, saved)');
    expect(accept).toContain('if (projectEpochRef.current !== epoch) return;');
    expect(body('rejectSummaryProposal')).toContain('structure: updateChapter(prev.structure, chapterId, rejectProposal)');
  });

  // Review A-02: the author's own summary must not be lost to a timer of eight seconds
  test('Kumoa after Ota käyttöön: the notice stays when the author\'s own summary was replaced, and never undoes a newer text', () => {
    const accept = body('acceptSummaryProposal');
    expect(accept).toContain('const replaced = summarySource(chapter);');
    expect(accept).toContain("duration: replaced === 'own' ? 0 : 8000,");
    expect(accept).toContain("detail: replaced === 'own' ? replacedOwnNote(chapter) : undefined,");
    // Kumoa acts only on the summary the acceptance left (review C-09) …
    expect(accept).toContain('ch => (sameSummary(ch, accepted) ? restoreSummary(ch, saved) : ch)');
    // … and the notice that offers it closes when the summary is something else, or another project opens
    expect(accept).toMatch(/summaryNotices\.put\('accepted', chapterId, notify\('success', SUMMARY_TEXT\.accepted, \{[\s\S]*\}\), accepted\);/);
    expect(APP).toMatch(/summaryNotices\.list\('accepted'\)\.forEach\(\(\{ chapterId, data \}\) => \{\s*if \(!sameSummary\(findChapter\(project\.structure, chapterId\), data\)\) summaryNotices\.close\('accepted', chapterId\);\s*\}\);\s*\}, \[project\.structure\]\);/);
  });

  test('the Luku tab mounts the field, and the result popover shows the same proposal with the same two buttons', () => {
    expect(APP).toMatch(/e\(ChapterSummaryField, \{\s*chapter: activeChapter,\s*onSave: saveChapterSummary,\s*onAccept: acceptSummaryProposal,\s*onReject: rejectSummaryProposal,/);
    expect(APP).toContain('e(SummaryProposal, { chapter: activeChapter, onAccept: acceptSummaryProposal, onReject: rejectSummaryProposal, bare: true })');
    // The sigil and the menu item keep their names
    expect(APP).toContain("label: 'Tee tiivistelmä',");
    expect(read('electron.js')).toContain("item('Tee tiivistelmä', 'ai-summary')");
    // The popover goes when the proposal is decided, here or on the tab
    expect(APP).toContain("(sigilResult.kind === 'summary' && !proposedSummary(activeChapter))");
  });

  test('typed text in the field is written before a save, and never into another project', () => {
    expect(APP).toContain('[codexDraftsRef, summaryDraftsRef].forEach(ref => { if (ref.current) ReactDOM.flushSync(() => ref.current.flush()); });');
    expect(APP).toContain('draftsRef: summaryDraftsRef,');
    expect(APP).toContain('scope: projectEpoch');
    // The rule of the typed batch is summaryDraft.js (test/services/summaryDraft.test.js); the field ties it to React
    expect(FIELD).toContain("import { createSummaryDraft } from '../services/project/summaryDraft.js';");
    expect(FIELD).toContain('if (!draftRef.current) draftRef.current = createSummaryDraft();');
    expect(FIELD).toContain('const ended = draft.end(scopeRef.current);');
    expect(FIELD).toContain('if (ended.write) saveRef.current(ended.chapterId, ended.text);');
    expect(FIELD).toContain('const first = draft.type(chapter.id, scope, text, () => flushRef.current());');
    expect(FIELD).toContain("if (first && typeof onDirty === 'function') onDirty();");
    expect(FIELD).toContain('const typed = draft.shown(chapter.id, scope);');
    expect(FIELD).toContain('const drafts = { flush: () => flushRef.current(), pending: () => draft.pending() };');
    expect(FIELD).toContain('onBlur: flush');
    expect(FIELD).toContain('useEffect(() => () => flushRef.current(), [chapter.id, scope]);');
    // No timer and no batch of its own is left in the component
    expect(FIELD).not.toMatch(/setTimeout|clearTimeout|pendingRef|timerRef/);
  });

  test('the field draws what the pure modules decide, with the words of the contract', () => {
    expect(FIELD).toContain("import { summaryText, proposedSummary, summarySource, summaryLine, SUMMARY_TEXT } from '../services/project/chapterSummary.js';");
    expect(FIELD).toContain("import { summaryState } from '../services/project/chapterTimes.js';");
    expect(FIELD).toContain('const line = summaryLine(chapter, summaryState(chapter));');
    expect(FIELD).toContain("className: 'faust-textarea faust-textarea--author faust-textarea--fit faust-textarea--capped',");
    // No Finnish sentence of its own: the strings come from SUMMARY_TEXT (the code, without its comments)
    const code = FIELD.slice(FIELD.indexOf('import { Callout }')).split('\n').filter(line => !/^\s*\/\//.test(line)).join('\n');
    expect(code).not.toMatch(/'[^'\n]*(tiivistelmä|Hylkää|käyttöön)[^'\n]*'/i);
    expect(code).toContain('SUMMARY_TEXT.accept');
    expect(code).toContain('SUMMARY_TEXT.reject');
  });

  test('Mitä malli näkee explains the word after a stale summary\'s label', () => {
    const row = read('src/components/ContextRow.js');
    expect(row).toContain("e('div', { className: 'faust-field__hint faust-context-row__note' }, MESSAGES.staleSummary)");
    expect(row).toContain('part.staleChapters');
  });
});

// Long-manuscript stage P6: the app waits for Voikko's base forms before the run plans its request (params.prepare),
// so the names the request spells out are the entries the chapter mentions in any inflected form
describe('prepare: awaited before the plan is made (stage P6)', () => {
  test('nothing is built or sent before prepare has ended; its ending badly is not the run\'s failure', async () => {
    let release;
    const prepare = jest.fn(() => new Promise((resolve) => { release = resolve; }));
    const { request, sent } = fakeRequests([answerOf('Aino saapuu yöjunalla.')]);
    const build = jest.fn(builderFor(project()));
    const run = runSummary({ text: CHAPTER, build, request, prepare, meta: { chapterId: 'c1' } });
    await Promise.resolve();
    await Promise.resolve();
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(build).not.toHaveBeenCalled();
    expect(sent).toHaveLength(0);
    release(false);
    const result = await run.done;
    expect(result.outcome).toBe('ok');
    expect(result.summary).toBe('Aino saapuu yöjunalla.');
    expect(sent).toHaveLength(1);

    for (const failing of [() => Promise.reject(new Error('Voikko kaatui')), () => { throw new Error('rikki'); }, () => null]) {
      const again = fakeRequests([answerOf('Aino saapuu.')]);
      const ended = await runSummary({ text: CHAPTER, build: builderFor(project()), request: again.request, prepare: failing }).done;
      expect(ended.outcome).toBe('ok');
      expect(again.sent).toHaveLength(1);
    }
  });
});

// Review A-05 of stages P1–P2, the verifier's and the fixer's notes, and the P11 follow-up 1's usage rule
describe('cleanSummary after the P11 follow-up 1', () => {
  test('a lone bold mark and italics go; underscores only as marks', () => {
    expect(cleanSummary('Tiivistelmä: **Markdown-tiedostossa** on kursiivia ja lihavointia.')).toBe('Markdown-tiedostossa on kursiivia ja lihavointia.');
    expect(cleanSummary('Markdown-tiedostossa** on kursiivia ja lihavointia.')).toBe('Markdown-tiedostossa on kursiivia ja lihavointia.');
    expect(cleanSummary('Aino löytää **avaimen** ja lähtee *heti* talosta.')).toBe('Aino löytää avaimen ja lähtee heti talosta.');
    expect(cleanSummary('Sana _kursiivi_ ja tiedosto_nimi jäävät **.')).toBe('Sana kursiivi ja tiedosto_nimi jäävät.');
  });

  test('a JSON answer gives its text: the summary key first, else its sentences; JSON without text is no summary', () => {
    expect(cleanSummary('{"tiivistelma": "Aino saapuu taloon."}')).toBe('Aino saapuu taloon.');
    expect(cleanSummary('```json\n{"summary": "Äiti saapuu taloon.", "henkilöt": ["Äiti"]}\n```')).toBe('Äiti saapuu taloon.');
    expect(cleanSummary('{ "luku": 3, "tapahtumat": "Aino saapuu taloon ja löytää avaimen." }')).toBe('Aino saapuu taloon ja löytää avaimen.');
    expect(cleanSummary('["Aino saapuu taloon.", "Hän löytää avaimen."]')).toBe('Aino saapuu taloon. Hän löytää avaimen.');
    expect(cleanSummary('{"henkilöt": ["Aino", "Pekka"], "paikka": "talo"}')).toBe('');
    // Cut at its limit: the pairs as far as they go, the unfinished sentence dropped
    expect(cleanSummary('{"tiivistelmä": "Aino saapuu taloon. Hän löytää avai', 500, { cut: true })).toBe('Aino saapuu taloon.');
    // Braces in prose are prose
    expect(cleanSummary('{Aino} saapuu taloon.')).toBe('{Aino} saapuu taloon.');
  });

  test('judgeAnswer: JSON without a summary is unreadable, not empty', () => {
    expect(judgeAnswer(answerOf('{"henkilöt": ["Aino"]}'), 500)).toMatchObject({ status: 'failed', reason: 'unreadable', message: 'tekoälyn vastausta ei voitu lukea tiivistelmäksi' });
    expect(judgeAnswer(answerOf(''), 500)).toMatchObject({ status: 'failed', reason: 'empty' });
    expect(judgeAnswer(answerOf('{"tiivistelmä": "Aino saapuu."}'), 500)).toEqual({ status: 'ok', text: 'Aino saapuu.' });
  });

  test('two paragraphs that open with dates are not a list; a numbered list is', () => {
    expect(cleanSummary('1. joulukuuta Aino saapuu.\n2. joulukuuta hän lähtee.')).toBe('1. joulukuuta Aino saapuu. 2. joulukuuta hän lähtee.');
    expect(cleanSummary('1. Aino saapuu.\n2. Hän lähtee.')).toBe('Aino saapuu. Hän lähtee.');
    expect(cleanSummary('1) aino saapuu.\n2) hän lähtee.')).toBe('aino saapuu. hän lähtee.');
  });

  test('the full stop of a day and month is not a sentence end; a year at the end of a sentence is', () => {
    expect(cleanSummary('Aino saapui 12.5. Helsingissä hän tapasi Pekan ja he puhuivat pitkään menneistä vuosista ja tulevasta.', 60))
      .toBe('Aino saapui 12.5. Helsingissä hän tapasi Pekan ja he…');
    expect(cleanSummary('Aino matkustaa 12.5. Helsinkiin. Siellä hän tapaa Pekan, joka on odottanut häntä pitkään asemalla.', 60))
      .toBe('Aino matkustaa 12.5. Helsinkiin.');
    expect(cleanSummary('Talo rakennettiin vuonna 1968. Siellä asui kolme sukupolvea, ja jokainen jätti siihen jälkensä seiniin.', 40))
      .toBe('Talo rakennettiin vuonna 1968.');
  });

  // Fix round 1 of the P11 follow-up 1, review C-06: the date rule read every stop after two numbers as a date's
  test('a time of day ends its sentence: after klo or kello, or when the second number is no month', () => {
    expect(cleanSummary('Kokous alkoi kello 9.30. Pekka myöhästyi. Aino odotti häntä käytävällä pitkään.', 45)).toBe('Kokous alkoi kello 9.30. Pekka myöhästyi.');
    expect(cleanSummary('Kokous alkoi kello 9.30. Pekka myöhästyi pitkästä aikaa.', 30)).toBe('Kokous alkoi kello 9.30.');
    expect(cleanSummary('Juna lähti klo 18.45. Aino jäi asemalle odottamaan seuraavaa junaa yksin.', 60)).toBe('Juna lähti klo 18.45.');
    // klo before a time whose second number could be a month
    expect(cleanSummary('Juna lähti klo 9.05. Aino jäi asemalle odottamaan seuraavaa junaa yksin.', 60)).toBe('Juna lähti klo 9.05.');
    expect(cleanSummary('Ovi aukesi Kello 7.10. Kukaan ei tullut sisään, vaikka kaikki odottivat.', 40)).toBe('Ovi aukesi Kello 7.10.');
    // Without the word, a second number past twelve is a time
    expect(cleanSummary('Hän tuli 21.40. Ketään ei ollut vastassa, ja asema oli jo suljettu yöksi.', 30)).toBe('Hän tuli 21.40.');
    // A day and month stays inside the sentence, also December
    expect(cleanSummary('Aino saapui 24.12. Helsingissä hän tapasi Pekan ja he puhuivat pitkään menneistä vuosista.', 60))
      .toBe('Aino saapui 24.12. Helsingissä hän tapasi Pekan ja he…');
  });

  test('runSummary marks an unreadable answer on its usage row, never an empty one (the request layer says that)', async () => {
    const marks = [];
    const markUnusable = (given, reason) => marks.push([given.logId, reason]);
    const unreadable = fakeRequests([answerOf('{"henkilöt": ["Aino"]}', { logId: 'log-j' })]);
    const result = await runSummary({ text: CHAPTER, build: builderFor(project()), request: unreadable.request, markUnusable }).done;
    expect(result).toMatchObject({ outcome: 'failed', reason: 'unreadable' });
    expect(marks).toEqual([['log-j', 'unreadable']]);
    await runSummary({ text: CHAPTER, build: builderFor(project()), request: fakeRequests([answerOf('')]).request, markUnusable }).done;
    await runSummary({ text: CHAPTER, build: builderFor(project()), request: fakeRequests([answerOf('Aino saapuu taloon.')]).request, markUnusable }).done;
    expect(marks).toHaveLength(1);
  });
});
