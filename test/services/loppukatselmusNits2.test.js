/**
 * @jest-environment node
 *
 * The final review of the long-manuscript program, the lead's nit round, fixer 2 (30 Nov 2026): S2-08, S2-13, S3-F12,
 * S3-F13, S2-10, PR-1 and PR-2, as unit tests of the pure parts and wiring tests of the components that use them
 * (React components are ES modules, so their source is read). K-01 (the MCP server) is test/services/mcpNoAI.test.js.
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

const { recapLine, ACTION_REASONS, answerActions, ASSISTANT } = require('../../src/services/ai/assistantSession');
const { cardQuote } = require('../../src/services/review/findings');
const { nameEntries, ledgerReference } = require('../../src/services/ai/reviewPass');
const { createLemmaCache, createSweep } = require('../../src/services/language/lemmaCache');
const { runProofread } = require('../../src/services/ai/proofreadPass');
const { TEXT_DEPS, runSummary, runTotals, emptyTotals, UNUSED_ANSWER } = require('../../src/services/language/languageTools');

// ---------------------------------------------------------------------------
// S2-08: two reasons no path reaches today stay as guards, said so where they stand
// ---------------------------------------------------------------------------

describe('S2-08: the unreachable reasons are kept as guards and say so', () => {
  test('Valinta on toisessa projektissa. stays, with its comment, and still guards a target of another project', () => {
    expect(ACTION_REASONS.otherProject).toBe('Valinta on toisessa projektissa.');
    const source = read('src/services/ai/assistantSession.js');
    const at = source.indexOf("otherProject: 'Valinta on toisessa projektissa.'");
    const comment = source.slice(source.lastIndexOf('// Unreachable today', at), at);
    expect(comment).toMatch(/S2-08/);
    expect(comment).toMatch(/Unreachable today/);
    expect(comment).toMatch(/key: projectEpoch/);
    expect(comment).toMatch(/guards/);
    // No behaviour change: a target of an older epoch still reads the reason
    const answer = { role: 'assistant', text: 'Uusi teksti.', status: 'done', requestRole: 'prose' };
    const question = { role: 'user', text: 'Muuta.', target: { chapterId: 'c1', text: 'Vanha.', start: 0, end: 6, epoch: 1 } };
    const here = { chapterId: 'c1', epoch: 2, view: 'editor', blocked: false, draftWaits: false, text: 'Vanha.', relocate: () => ({ from: 0, to: 6 }) };
    expect(answerActions(answer, question, here).suggest.reason).toBe('Valinta on toisessa projektissa.');
  });

  test('Avaa ensin luku. stays in the panel and in the actions, each with its comment', () => {
    expect(ACTION_REASONS.noChapter).toBe('Avaa ensin luku.');
    const session = read('src/services/ai/assistantSession.js');
    const sessionAt = session.indexOf("noChapter: 'Avaa ensin luku.'");
    expect(session.slice(session.lastIndexOf('//', sessionAt - 2) - 200, sessionAt)).toMatch(/S2-08[\s\S]*kept as a guard/);
    const panel = read('src/components/AssistantPanel.js');
    const panelAt = panel.indexOf("const NO_CHAPTER = 'Avaa ensin luku.';");
    expect(panelAt).toBeGreaterThan(-1);
    const panelComment = panel.slice(panel.lastIndexOf('const NONE = [];', panelAt), panelAt);
    expect(panelComment).toMatch(/Unreachable today \(the final review, S2-08; kept as a guard/);
    expect(panelComment).toMatch(/last chapter cannot be deleted/);
    expect(panelComment).toMatch(/It guards a question from being sent/);
    // The send reason still reads it when there is no chapter
    expect(panel).toMatch(/const sendReason = !chapter \? NO_CHAPTER/);
    // and the actions without an editor
    const answer = { role: 'assistant', text: 'Teksti.', status: 'done', requestRole: 'prose' };
    expect(answerActions(answer, null, { view: 'none', chapterId: null }).draft.reason).toBe('Avaa ensin luku.');
  });
});

// ---------------------------------------------------------------------------
// S2-13: no full stop after a closing quotation mark when the question already ended its sentence
// ---------------------------------------------------------------------------

describe('S2-13: the recap line ends the way its last question does', () => {
  test('a last question ending in ? ! . or … takes no full stop after its closing mark', () => {
    expect(recapLine(['Kysymys numero 1: mitä satamassa tapahtuu?']))
      .toBe('Aiemmin tässä keskustelussa kirjailija kysyi: ”Kysymys numero 1: mitä satamassa tapahtuu?”');
    expect(recapLine(['Kerro lisää!'])).toBe('Aiemmin tässä keskustelussa kirjailija kysyi: ”Kerro lisää!”');
    expect(recapLine(['Tiivistä luku.'])).toBe('Aiemmin tässä keskustelussa kirjailija kysyi: ”Tiivistä luku.”');
    expect(recapLine(['Ja sitten…'])).toBe('Aiemmin tässä keskustelussa kirjailija kysyi: ”Ja sitten…”');
    // A question cut to its room ends in … too
    expect(recapLine(['Hyvin pitkä kysymys ' + 'öljylamppu '.repeat(30)])).toMatch(/…”$/);
  });

  test('a last question without its own stop keeps the full stop, and only the last question decides', () => {
    expect(recapLine(['Kuka on Marketta'])).toBe('Aiemmin tässä keskustelussa kirjailija kysyi: ”Kuka on Marketta”.');
    expect(recapLine(['Missä Varissaari on?', 'kerro Annasta'])).toBe('Aiemmin tässä keskustelussa kirjailija kysyi: ”Missä Varissaari on?”; ”kerro Annasta”.');
    expect(recapLine(['kerro Annasta', 'Missä Varissaari on?'])).toBe('Aiemmin tässä keskustelussa kirjailija kysyi: ”kerro Annasta”; ”Missä Varissaari on?”');
    // The count of the earlier questions stays as it was
    const many = Array.from({ length: 30 }, (_, i) => `Kysymys numero ${i + 1}: mitä satamassa tapahtuu?`);
    const line = recapLine(many);
    expect(line.length).toBeLessThanOrEqual(ASSISTANT.RECAP_MAX_CHARS);
    expect(line).toMatch(/^Aiemmin tässä keskustelussa kirjailija kysyi: \(\d+ aiempaa kysymystä\) ”/);
    expect(line).toMatch(/tapahtuu\?”$/);
    expect(line).not.toMatch(/”\.$/);
  });
});

// ---------------------------------------------------------------------------
// S3-F12: a quote with its own quotation marks is not wrapped again
// ---------------------------------------------------------------------------

describe('S3-F12: a card quote that opens and ends with its own marks is shown as it is', () => {
  test('the reviewer\'s case: a line of English dialogue in straight marks', () => {
    const quote = '"The chest is still there. In the back room, under the window." She pushed the key across the table. "There are letters in it. I want them."';
    expect(cardQuote(quote)).toBe(quote);
    expect(cardQuote(quote)).not.toMatch(/^”"/);
  });

  test('every mark the item names, on both ends or at one end; one mark alone or none gets the pair', () => {
    for (const [open, close] of [['”', '”'], ['“', '”'], ['"', '"'], ['»', '»'], ['«', '»'], ['’', '’'], ['\'', '\''], ['‘', '’']]) {
      expect(cardQuote(`${open}Tule sisään.${close}`)).toBe(`${open}Tule sisään.${close}`);
    }
    expect(cardQuote('Hän tuli kotiin.')).toBe('”Hän tuli kotiin.”');
    // A mark at one end only: shown as it is too (the check of the lead's fixes, P-4: `””Tule sisään”, hän sanoi.”`)
    expect(cardQuote('”Tule sisään”, hän sanoi.')).toBe('”Tule sisään”, hän sanoi.');
    expect(cardQuote('Hän sanoi: ”Tule.”')).toBe('Hän sanoi: ”Tule.”');
    expect(cardQuote('"')).toBe('”"”');
    expect(cardQuote('')).toBe('');
    expect(cardQuote(null)).toBe('');
    // A quote cut to the card's length that opens with a mark is shown as it is; one that opens without is wrapped
    expect(cardQuote('"Pitkä lainaus…')).toBe('"Pitkä lainaus…');
    expect(cardQuote('Pitkä lainaus…')).toBe('”Pitkä lainaus…”');
  });

  test('Tarkistus\'s cards, its denied rows, the compared entry and Pika-arvio\'s result wrap through cardQuote', () => {
    const panel = read('src/components/ReviewPanel.js');
    expect(panel).toMatch(/import \{[^}]*\bcardQuote\b[^}]*\} from '\.\.\/services\/review\/findings\.js'/);
    expect(panel).not.toMatch(/`”\$\{quote\}”`/);
    expect(panel).not.toMatch(/`”\$\{shownQuote\(/);
    expect(panel.match(/cardQuote\(/g).length).toBeGreaterThanOrEqual(5);
    const quick = read('src/components/QuickCheckResult.js');
    expect(quick).toMatch(/import \{ cardQuote \} from '\.\.\/services\/review\/findings\.js'/);
    expect(quick).toMatch(/quote \? cardQuote\(quote\) : REVIEW_TEXT\.noQuote/);
  });
});

// ---------------------------------------------------------------------------
// S3-F13: the id of an entry in brackets or after the word kirjaus
// ---------------------------------------------------------------------------

describe('S3-F13: nameEntries writes neither the word kirjaus twice nor brackets in brackets', () => {
  const sources = [
    { key: 'K1', name: 'Luku 1 · Tila · Anna Virta', label: 'Luku 1' },
    { key: 'K3', name: 'Luku 1 · Fakta · Marketta Lind', label: 'Luku 1' },
    { key: 'K12', name: 'Luku 2 · Fakta · kirjeet', label: 'Luku 2' }
  ];

  test('the reviewer\'s case: an id alone in brackets after kirjauksen', () => {
    expect(nameEntries('Ks. kirjauksen (K3) mukaan Marketta oli apteekkari.', sources))
      .toBe('Ks. kirjauksen (Luku 1 · Fakta · Marketta Lind) mukaan Marketta oli apteekkari.');
  });

  test('an id alone in brackets takes the name inside them, after any word', () => {
    expect(nameEntries('Tämä on ristiriidassa (K12) kanssa.', sources)).toBe('Tämä on ristiriidassa (Luku 2 · Fakta · kirjeet) kanssa.');
    expect(nameEntries('Vertaa (K1).', sources)).toBe('Vertaa (Luku 1 · Tila · Anna Virta).');
    expect(nameEntries('Vertaa [K1].', sources)).toBe('Vertaa [Luku 1 · Tila · Anna Virta].');
    expect(nameEntries('Ks. kirjauksen (K3:n) mukaan.', sources)).toBe('Ks. kirjauksen (Luku 1 · Fakta · Marketta Lind) mukaan.');
    // An entry without a name: its label
    expect(nameEntries('Vertaa (K1).', [{ key: 'K1', name: '', label: 'Luku 1: Avain' }])).toBe('Vertaa (Luku 1: Avain).');
    // Mismatched brackets are no pair
    expect(nameEntries('Vertaa (K1].', sources)).toBe('Vertaa (kirjaus (Luku 1 · Tila · Anna Virta)].');
  });

  test('a form of kirjaus before the id, across a colon or an opening mark, is not written again', () => {
    for (const word of ['kirjaus', 'kirjauksen', 'kirjausta', 'kirjauksessa', 'kirjaukseen', 'Kirjauksen']) {
      expect(nameEntries(`${word} K3 mukaan`, sources)).toBe(`${word} (Luku 1 · Fakta · Marketta Lind) mukaan`);
    }
    expect(nameEntries('Ristiriita on kirjaus: K3.', sources)).toBe('Ristiriita on kirjaus: (Luku 1 · Fakta · Marketta Lind).');
    expect(nameEntries('kirjauksen ”K3” mukaan', sources)).toBe('kirjauksen ”(Luku 1 · Fakta · Marketta Lind)” mukaan');
  });

  test('the old cases read as before, A13 C-02\'s accepted limits too', () => {
    expect(nameEntries('Tämä on ristiriidassa K12:n kanssa.', sources)).toBe('Tämä on ristiriidassa kirjauksen (Luku 2 · Fakta · kirjeet) kanssa.');
    expect(nameEntries('Kirjauksen K12 mukaan kirjeitä on 23.', sources)).toBe('Kirjauksen (Luku 2 · Fakta · kirjeet) mukaan kirjeitä on 23.');
    expect(nameEntries('Vertaa K1.', sources)).toBe('Vertaa kirjaus (Luku 1 · Tila · Anna Virta).');
    expect(nameEntries('(K12 mukaan kirjeitä on 23.)', sources)).toBe('(kirjauksen (Luku 2 · Fakta · kirjeet) mukaan kirjeitä on 23.)');
    expect(nameEntries('(Vertaa K1.)', sources)).toBe('(Vertaa kirjaus (Luku 1 · Tila · Anna Virta).)');
    expect(nameEntries('Ks. K12:n kanssa.', sources)).toBe('Ks. kirjauksen (Luku 2 · Fakta · kirjeet) kanssa.');
    expect(nameEntries('huone k12 oli tyhjä.', sources)).toBe('huone k12 oli tyhjä.');
    expect(nameEntries('K99 on tuntematon (K99).', sources)).toBe('K99 on tuntematon (K99).');
    // A13 C-02's accepted limits: ": Huone K1" and "(Talo K12)" are read as ids, as before
    expect(nameEntries('Ristiriita: Huone K1 on lukossa (Talo K12).', sources))
      .toBe('Ristiriita: Huone kirjaus (Luku 1 · Tila · Anna Virta) on lukossa (Talo kirjaus (Luku 2 · Fakta · kirjeet)).');
    // The card's references are as before: the bracketed id is a source
    const listed = sources.map((source, i) => ({ ...source, id: `e${i}`, chapterId: 'c1', quote: '', located: false }));
    expect(ledgerReference({ source: 'K1', note: 'Ks. kirjauksen (K3) mukaan.' }, listed).also.map(entry => entry.id)).toEqual(['e1']);
  });
});

// ---------------------------------------------------------------------------
// S2-10: another project cancels the previous project's queued Voikko batches
// ---------------------------------------------------------------------------

describe('S2-10: a project switch cancels the batches that wait their turn', () => {
  function heldBridge() {
    const calls = [];
    const waiting = [];
    return {
      calls,
      release() { waiting.splice(0).forEach(go => go()); },
      analyze: jest.fn((payload) => {
        calls.push(payload.words.slice());
        return new Promise((resolve) => {
          waiting.push(() => resolve({ success: true, results: payload.words.map(word => ({ word, known: true, baseForms: [word.toLowerCase()] })) }));
        });
      }),
      status: jest.fn(() => Promise.resolve({ available: true, reason: null }))
    };
  }
  const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  const setup = () => {
    const api = heldBridge();
    const cache = createLemmaCache({ analyze: api.analyze, status: api.status, setTimer: () => 0, clearTimer: () => {} });
    return { api, cache };
  };

  test('a batch already sent finishes; the queued ones are not sent, and the new project\'s batch is next', async () => {
    const { api, cache } = setup();
    await cache.detect();
    const sent = cache.warm('old-1', 'Pekka souti saareen.');
    const queued = cache.warm('old-2', 'Marketta odotti kuistilla.');
    const terms = cache.warmTerms(['Varissaari']);
    await settle();
    expect(api.calls).toEqual([['Pekka', 'souti', 'saareen']]);
    expect(cache.stats().pending).toBe(3);

    cache.reset();
    const fresh = cache.warm('new-1', 'Marketta souti Varissaareen.');
    api.release();
    await settle();
    expect(await sent).toBe(true);
    expect(await queued).toBe(false);
    expect(await terms).toBe(false);
    // Marketta was in a cancelled batch: the new project asks it again; souti came with the batch that was sent
    expect(api.calls).toEqual([['Pekka', 'souti', 'saareen'], ['Marketta', 'Varissaareen']]);
    api.release();
    expect(await fresh).toBe(true);
    expect(cache.isCurrent('new-1', 'Marketta souti Varissaareen.')).toBe(true);
    expect(cache.table().get('marketta')).toEqual(['marketta']);
    expect(cache.stats()).toMatchObject({ pending: 0, failures: 0 });
  });

  test('the sent batch\'s result does not land in the new project: not even in a chapter of the same id', async () => {
    const { api, cache } = setup();
    await cache.detect();
    const old = cache.warm('c1', 'Vanha teksti luvussa.');
    await settle();
    cache.reset();
    const next = cache.warm('c1', 'Uusi teksti toisessa kirjassa.');
    api.release();
    expect(await old).toBe(true);
    // The old text's record is gone; the new chapter waits for its own batch
    expect(cache.isCurrent('c1', 'Vanha teksti luvussa.')).toBe(false);
    expect(cache.isCurrent('c1', 'Uusi teksti toisessa kirjassa.')).toBe(false);
    expect(cache.stamp('c1')).toMatch(/:0:/);
    await settle();
    api.release();
    expect(await next).toBe(true);
    expect(cache.isCurrent('c1', 'Uusi teksti toisessa kirjassa.')).toBe(true);
  });

  test('the previous project\'s sweep hands over no more chapters and records nothing in the new one', async () => {
    const { api, cache } = setup();
    await cache.detect();
    const sweep = createSweep(cache);
    const oldBook = [
      { id: 'a', content: 'Ensimmäinen luku alkaa.' },
      { id: 'b', content: 'Toinen luku jatkuu.' },
      { id: 'c', content: 'Kolmas luku päättyy.' }
    ];
    const run = sweep.run(oldBook);
    await settle();
    expect(api.calls).toEqual([['Ensimmäinen', 'luku', 'alkaa']]);
    // Avaa…: the warmup resets both (useLemmas.js)
    cache.reset();
    sweep.reset();
    api.release();
    expect(await run).toEqual({ asked: 3, failed: 0 });
    await settle();
    // Nothing of b or c was sent
    expect(api.calls).toEqual([['Ensimmäinen', 'luku', 'alkaa']]);
    // The new project's sweep starts from nothing: its chapter a is handed over
    expect(cache.isCurrent('a', 'Ensimmäinen luku alkaa.')).toBe(false);
    // The forms of the first batch are in the store already (a word is a word in every book): nothing is asked again
    expect(await sweep.run([{ id: 'a', content: 'Ensimmäinen luku alkaa.' }])).toEqual({ asked: 1, failed: 0 });
    expect(api.calls).toHaveLength(1);
    expect(cache.isCurrent('a', 'Ensimmäinen luku alkaa.')).toBe(true);
  });

  test('the switch is the warmup\'s reset of the cache and the sweep (useLemmas.js), on the project key', () => {
    const hook = read('src/components/useLemmas.js');
    expect(hook).toMatch(/useEffect\(\(\) => \{\s*cache\.reset\(\);\s*sweepRef\.current\.reset\(\);[\s\S]*?\}, \[projectKey\]\);/);
  });
});

// ---------------------------------------------------------------------------
// PR-1 and PR-2: Kielenhuolto's count and its summary after an unusable answer
// ---------------------------------------------------------------------------

const THREE = 'Kellarissa haisi kostea paperi että.\n\nIlmarin arkku oli maalattu punaiseksi että.\n\nKirjan välissä oli punainen nauha että.';
const accepted = (inner) => ({ ok: true, accepted: true, cancelled: false, reason: null, reasonText: null, inner, text: `<teksti>\n${inner}\n</teksti>`, model: 'm', logMeta: { requestLogId: 'log-1', model: 'm' } });
const errored = (message) => ({ ok: false, accepted: false, cancelled: false, reason: 'error', reasonText: `Ei ehdotusta: ${message}`, inner: null, text: '', model: 'm', error: { code: 'network', message }, logMeta: null });
const sentLines = (opts) => opts.original.split('\n').map(line => /^\[(\d+)\] (.*)$/.exec(line)).filter(Boolean).map(match => ({ n: Number(match[1]), text: match[2] }));
const whole = (lines) => accepted(lines.map(line => `[${line.n}] ${line.text}`).join('\n'));
const onlyFirst = (lines) => accepted(`[1] ${lines[0].text}`);

async function proofread(text, reply, extra = {}) {
  const calls = [];
  const result = await runProofread({
    text,
    deps: TEXT_DEPS,
    meta: { chapterId: 'c1' },
    runId: 'ajo',
    request: (opts) => {
      const index = calls.length;
      calls.push(opts);
      return { result: Promise.resolve().then(() => reply(sentLines(opts), index)), cancel: () => {} };
    },
    ...extra
  });
  return { result, calls };
}

describe('PR-1: each line of the chapter is counted as sent once', () => {
  test('a batch asked again in halves counts its three lines once', async () => {
    const { result, calls } = await proofread(THREE, (lines, index) => (index === 0 ? onlyFirst(lines) : whole(lines)));
    expect(calls.map(call => sentLines(call).length)).toEqual([3, 2, 1]);
    expect(result).toMatchObject({ status: 'done', linesSent: 3, linesToResend: 0, unusedAnswer: false });
    expect(runTotals(emptyTotals(), result, []).linesSent).toBe(3);
  });

  test('Jatka after a failed batch: the lines it sends again are not counted a second time', async () => {
    const first = await proofread(THREE, (lines, index) => (index === 0 ? onlyFirst(lines) : errored(`katko ${index}`)));
    expect(first.result).toMatchObject({ status: 'failed', linesSent: 3, linesToResend: 3, batchesDone: 0 });
    expect(first.result.resumeLine).toMatchObject({ index: 0 });
    const afterFirst = runTotals(emptyTotals(), first.result, []);
    expect(afterFirst).toMatchObject({ linesSent: 3, linesToResend: 3 });

    // Jatka sends the same three lines and gets them answered
    const second = await proofread(THREE, (lines) => whole(lines));
    expect(second.result).toMatchObject({ status: 'done', linesSent: 3, linesToResend: 0 });
    const afterSecond = runTotals(afterFirst, second.result, []);
    expect(afterSecond).toMatchObject({ linesSent: 3, linesUnchanged: 3, linesToResend: 0 });
  });

  test('a Jatka that sent nothing leaves the count and what a later Jatka sends again as they were', () => {
    const before = { ...emptyTotals(), linesSent: 3, linesToResend: 3 };
    const nothing = { linesSent: 0, linesToResend: 0, corrections: 0, linesUnchanged: 0, linesChanged: 0, unusedAnswer: false };
    expect(runTotals(before, nothing, [])).toMatchObject({ linesSent: 3, linesToResend: 3 });
    // A run that sent more than the earlier one left waiting adds only its new lines
    expect(runTotals(before, { ...nothing, linesSent: 5, linesUnchanged: 5 }, [])).toMatchObject({ linesSent: 5, linesToResend: 0 });
  });

  test('a stopped batch\'s lines are sent again by Jatka; a failed batch before a done one is not', async () => {
    const controller = new AbortController();
    const stopped = await runProofread({
      text: THREE, deps: TEXT_DEPS, meta: { chapterId: 'c1' }, budget: { maxChars: 2000, maxLines: 1 }, signal: controller.signal,
      request: (opts) => ({
        result: Promise.resolve().then(() => {
          const lines = sentLines(opts);
          if (lines[0].text.startsWith('Ilmarin')) {
            controller.abort();
            return { ok: true, accepted: false, cancelled: true, reason: 'cancelled', reasonText: '', inner: null, text: '', model: 'm', logMeta: null };
          }
          return whole(lines);
        }),
        cancel: () => {}
      })
    });
    expect(stopped).toMatchObject({ status: 'stopped', linesSent: 2, linesToResend: 1 });

    const mixed = await proofread(THREE, (lines, index) => (index === 0 ? errored('katko') : whole(lines)), { budget: { maxChars: 2000, maxLines: 1 } });
    expect(mixed.result).toMatchObject({ status: 'done', linesSent: 3, linesToResend: 0 });
  });

  test('the panel keeps its totals through runTotals', () => {
    const panel = read('src/components/LanguagePanel.js');
    expect(panel).toMatch(/totals: previous \? previous\.totals : emptyTotals\(\)/);
    expect(panel).toMatch(/const totals = runTotals\(current\.totals, result, result\.setAside\.map\(tag\)\);/);
    expect(panel).not.toMatch(/linesSent: before\.linesSent \+ result\.linesSent/);
  });
});

describe('PR-2: an answer that came and could not be used is not "before the first answer"', () => {
  test('the first answer unusable and both halves failing: the summary says so', async () => {
    const { result, calls } = await proofread(THREE, (lines, index) => (index === 0 ? onlyFirst(lines) : errored(`katko ${index}`)));
    expect(calls).toHaveLength(3);
    expect(result).toMatchObject({ status: 'failed', unusedAnswer: true });
    const totals = runTotals(emptyTotals(), result, result.setAside);
    expect(runSummary({ ...totals, status: result.status })).toBe('Vastausta ei voitu käyttää, ja uusi yritys keskeytyi virheeseen.');
    expect(UNUSED_ANSWER.failed).toBe('Vastausta ei voitu käyttää, ja uusi yritys keskeytyi virheeseen.');
  });

  test('a failure before any answer keeps its sentence; a stopped retry after an unusable answer says it was stopped', async () => {
    const none = await proofread(THREE, () => errored('katko'));
    expect(none.result).toMatchObject({ status: 'failed', unusedAnswer: false });
    expect(runSummary({ ...runTotals(emptyTotals(), none.result, []), status: 'failed' })).toBe('Keskeytyi virheeseen ennen ensimmäistä vastausta.');
    expect(runSummary({ ...emptyTotals(), status: 'stopped' })).toBe('Pysäytetty ennen ensimmäistä vastausta.');
    expect(runSummary({ ...emptyTotals(), unusedAnswer: true, status: 'stopped' })).toBe('Vastausta ei voitu käyttää, ja uusi yritys pysäytettiin.');
    // An answered line wins over the flag: the summary counts what was done
    expect(runSummary({ ...emptyTotals(), unusedAnswer: true, linesUnchanged: 2, status: 'failed' })).toBe('Keskeytyi virheeseen: Ei korjattavaa');
  });

  test('Jatka keeps the flag: a later failure before any answer still says an answer came', () => {
    const before = runTotals(emptyTotals(), { linesSent: 3, linesToResend: 3, unusedAnswer: true }, []);
    const after = runTotals(before, { linesSent: 0, linesToResend: 0, unusedAnswer: false }, []);
    expect(runSummary({ ...after, status: 'failed' })).toBe(UNUSED_ANSWER.failed);
  });
});
