/**
 * @jest-environment node
 *
 * One rule for the usage rows of answers that could not be used (long-manuscript stage P11 follow-up 1): an answer cut
 * at its limit, an empty answer and an answer a feature could not read are said in words in Viimeisimmät pyynnöt and
 * in the export, never `valmis`. Old rows read as they did.
 */
const usageLog = require('../../src/services/ai/usageLog');
const { createAIClient, answerIssue } = require('../../src/services/ai/aiClient');
const { createSettingsStore } = require('../../src/services/settingsStore');

const { createLog, appendRow, requestRow, runEndRow, answerIssueRow, recentRequests, exportText, outcomeText, ISSUES, ISSUE_LABELS, REASON_LABELS } = usageLog;

const at = (hour, minute) => new Date(2026, 10, 30, hour, minute).toISOString();
const MODEL = 'c91f:deepseek-v4.1-flash-abliterated';
const row = (fields = {}, when = at(10, 0), id) => requestRow({
  action: 'character-questions', actionLabel: 'Uusi hahmo: kysymykset', provider: 'cherry', model: MODEL,
  outcome: 'ok', stopReason: 'end_turn', tokensIn: 900, tokensOut: 200, ...fields
}, when, id);
const build = (rows) => rows.reduce((log, item) => appendRow(log, item, at(9, 0)), createLog(at(9, 0)));

describe('usage rows: what became of an answer that arrived', () => {
  test('the issues and their words; the new reason codes have words', () => {
    expect(ISSUES).toEqual(['cut', 'empty', 'unusable']);
    expect(ISSUE_LABELS).toEqual({ cut: 'vastaus katkesi', empty: 'tyhjä vastaus', unusable: 'vastausta ei voitu käyttää' });
    expect(REASON_LABELS.unreadable).toBe('vastauksen muotoa ei tunnistettu');
    expect(REASON_LABELS.marked_protected).toBe('luku merkittiin Ei tekoälylle');
  });

  test('a cut, an empty and an unusable answer read in words; an answer without an issue reads valmis', () => {
    expect(outcomeText(row({ issue: 'cut', issueReason: 'max_tokens', stopReason: 'max_tokens' }))).toBe('vastaus katkesi (vastausraja täyttyi)');
    expect(outcomeText(row({ issue: 'empty' }))).toBe('tyhjä vastaus');
    expect(outcomeText(row({ issue: 'empty', issueReason: 'reasoning_exhausted', stopReason: 'max_tokens' }))).toBe('tyhjä vastaus (päättely käytti vastausrajan)');
    expect(outcomeText(row({ issue: 'unusable', issueReason: 'unreadable' }))).toBe('vastausta ei voitu käyttää (vastauksen muotoa ei tunnistettu)');
    expect(outcomeText(row({}))).toBe('valmis');
  });

  test('only an answer that arrived has an issue: a failed, stopped or refused request keeps its own outcome', () => {
    expect(row({ outcome: 'error', reason: 'timeout', issue: 'cut' })).not.toHaveProperty('issue');
    expect(row({ outcome: 'cancelled', issue: 'empty' })).not.toHaveProperty('issue');
    expect(row({ outcome: 'no_suggestion', reason: 'max_tokens', issue: 'cut' })).not.toHaveProperty('issue');
    // An unknown issue is none
    expect(row({ issue: 'odd' })).not.toHaveProperty('issue');
    expect(row({})).not.toHaveProperty('issue');
    expect(row({})).not.toHaveProperty('issueReason');
  });

  test('old rows (no issue field) read as they did, also an old cut row that said ok', () => {
    const old = { id: 'log-old-1', at: at(8, 0), kind: 'request', action: 'summary', actionLabel: 'Tee tiivistelmä', instruction: '', source: 'faust', provider: 'cherry', model: MODEL, outcome: 'ok', reason: null, stopReason: 'max_tokens', requests: 1, runId: null, chapterId: 'c1', tokensIn: 1, tokensOut: 2, contextUsed: null, promptChars: 3, sawThinking: false };
    const log = { version: 1, startedAt: at(8, 0), rows: [old], archived: null };
    expect(recentRequests(log).rows[0].parts).toContain('valmis');
    expect(exportText(log)).toContain('· Tee tiivistelmä · malli');
    expect(exportText(log)).toContain('· valmis ·');
  });

  test('Viimeisimmät pyynnöt and the export say it', () => {
    const log = build([
      row({ issue: 'cut', issueReason: 'max_tokens', stopReason: 'max_tokens' }, at(10, 0)),
      row({ action: 'summary', actionLabel: 'Tee tiivistelmä', issue: 'empty' }, at(10, 1))
    ]);
    const recent = recentRequests(log).rows;
    expect(recent[0].parts).toContain('tyhjä vastaus');
    expect(recent[1].head).toContain('Uusi hahmo: kysymykset · malli deepseek-v4.1-flash-abliterated · vastaus katkesi (vastausraja täyttyi)');
    const text = exportText(log, { projectTitle: 'Testikirja' });
    expect(text).toContain('· Uusi hahmo: kysymykset · malli deepseek-v4.1-flash-abliterated · vastaus katkesi (vastausraja täyttyi) · 900 → 200 tokenia');
    expect(text).toContain('· Tee tiivistelmä · malli deepseek-v4.1-flash-abliterated · tyhjä vastaus · ');
    expect(text).not.toMatch(/\((max_tokens|unreadable|cut|empty)\)/);
  });

  test('a feature marks an answer it could not use: by the row id, or the newest row of its run', () => {
    const first = row({}, at(10, 0), 'log-a');
    let log = build([first]);
    log = appendRow(log, answerIssueRow({ logId: 'log-a', reason: 'unreadable' }), at(10, 1));
    expect(log.rows[0]).toMatchObject({ outcome: 'ok', issue: 'unusable', issueReason: 'unreadable' });
    expect(recentRequests(log).rows[0].parts).toContain('vastausta ei voitu käyttää (vastauksen muotoa ei tunnistettu)');

    // A request merged into its run's row: its own id is gone, the run's row takes the mark
    const runA = row({ action: 'review', actionLabel: 'Tarkistus: Kliseet', runId: 'r-1' }, at(11, 0), 'log-r1');
    const runB = row({ action: 'review', actionLabel: 'Tarkistus: Kliseet', runId: 'r-1' }, at(11, 1), 'log-r2');
    let run = build([runA, runB]);
    expect(run.rows).toHaveLength(1);
    run = appendRow(run, answerIssueRow({ logId: 'log-r2', runId: 'r-1', reason: 'unreadable' }), at(11, 2));
    expect(run.rows[0]).toMatchObject({ id: 'log-r1', issue: 'unusable', issueReason: 'unreadable', requests: 2 });

    // Not a row of its own; a mark for a row that is not there, or whose request failed, changes nothing
    const failed = build([row({ outcome: 'error', reason: 'timeout' }, at(12, 0), 'log-f')]);
    expect(appendRow(failed, answerIssueRow({ logId: 'log-f', reason: 'unreadable' }), at(12, 1)).rows[0]).not.toHaveProperty('issue');
    expect(appendRow(log, answerIssueRow({ logId: 'nowhere', reason: 'unreadable' }), at(12, 2)).rows).toEqual(log.rows);
  });

  test('the request layer\'s word stands: an empty answer stays empty, a cut one keeps the cut\'s reason (review C-09)', () => {
    const empty = build([row({ issue: 'empty', issueReason: 'reasoning_exhausted' }, at(14, 0), 'log-e')]);
    const emptyMarked = appendRow(empty, answerIssueRow({ logId: 'log-e', reason: 'unreadable' }), at(14, 1));
    expect(emptyMarked.rows[0]).toMatchObject({ issue: 'empty', issueReason: 'reasoning_exhausted' });
    expect(recentRequests(emptyMarked).rows[0].parts).toContain('tyhjä vastaus (päättely käytti vastausrajan)');

    const cut = build([row({ issue: 'cut', issueReason: 'max_tokens', stopReason: 'max_tokens' }, at(14, 2), 'log-c')]);
    const cutMarked = appendRow(cut, answerIssueRow({ logId: 'log-c', reason: 'unreadable' }), at(14, 3));
    expect(cutMarked.rows[0]).toMatchObject({ issue: 'unusable', issueReason: 'max_tokens' });
    expect(recentRequests(cutMarked).rows[0].parts).toContain('vastausta ei voitu käyttää (vastausraja täyttyi)');
  });

  test('a run keeps the worse: an issue over a clean answer, a failure over an issue; an aside\'s issue is not the run\'s', () => {
    const batch = (fields, minute, id) => row({ action: 'review', actionLabel: 'Tarkistus: Jatkuvuus', runId: 'r-9', ...fields }, at(13, minute), id);
    const cutFirst = build([batch({ issue: 'cut', issueReason: 'max_tokens', stopReason: 'max_tokens' }, 0, 'b1'), batch({}, 1, 'b2')]);
    expect(cutFirst.rows[0]).toMatchObject({ issue: 'cut', issueReason: 'max_tokens', stopReason: 'max_tokens', requests: 2 });
    const cutLast = build([batch({}, 0, 'b1'), batch({ issue: 'cut', issueReason: 'max_tokens', stopReason: 'max_tokens' }, 1, 'b2')]);
    expect(cutLast.rows[0]).toMatchObject({ issue: 'cut', stopReason: 'max_tokens' });
    const failedLast = build([batch({ issue: 'cut', issueReason: 'max_tokens' }, 0, 'b1'), batch({ outcome: 'error', reason: 'timeout', stopReason: 'error' }, 1, 'b2')]);
    expect(failedLast.rows[0].outcome).toBe('error');
    expect(failedLast.rows[0]).not.toHaveProperty('issue');
    expect(outcomeText(failedLast.rows[0])).toBe('virhe (malli ei vastannut ajoissa)');
    // The second question of Jatkuvuus (aside) came back empty: the run is what its first answer made it
    const aside = build([batch({}, 0, 'b1'), batch({ aside: true, issue: 'empty' }, 1, 'b2')]);
    expect(aside.rows[0]).not.toHaveProperty('issue');
    expect(outcomeText(aside.rows[0])).toBe('valmis');
    // A run's end that says it failed is the run's outcome, whatever its answers were
    const ended = appendRow(cutFirst, runEndRow({ runId: 'r-9', outcome: 'error', reason: 'round_cap' }), at(13, 5));
    expect(outcomeText(ended.rows[0])).toBe('virhe (kierrosraja täyttyi)');
  });
});

describe('the request layer marks a cut and an empty answer itself', () => {
  test('answerIssue', () => {
    expect(answerIssue({ ok: true, text: 'Puoli lausetta ja', stopReason: 'max_tokens' })).toEqual({ issue: 'cut', reason: 'max_tokens' });
    expect(answerIssue({ ok: true, text: '', stopReason: 'max_tokens', sawThinking: true })).toEqual({ issue: 'empty', reason: 'reasoning_exhausted' });
    expect(answerIssue({ ok: true, text: '  \n', stopReason: 'max_tokens' })).toEqual({ issue: 'empty', reason: 'max_tokens' });
    expect(answerIssue({ ok: true, text: '', stopReason: 'end_turn' })).toEqual({ issue: 'empty', reason: null });
    // A round of Liminal Engine that only called a tool is not empty
    expect(answerIssue({ ok: true, text: '', stopReason: 'tool_use', toolUses: [{ id: 't1', name: 'lue_luku', input: {} }] })).toBe(null);
    expect(answerIssue({ ok: true, text: 'Valmis vastaus.', stopReason: 'end_turn' })).toBe(null);
    expect(answerIssue({ ok: false, text: '', stopReason: 'error' })).toBe(null);
    expect(answerIssue({ ok: true, text: '', stopReason: 'cancelled', cancelled: true })).toBe(null);
  });

  // A small bridge that answers at once with what the test gives
  function setup(answers) {
    const queue = answers.slice();
    const bridge = {
      aiGetProvider: async () => ({ success: true, provider: 'cherry', model: MODEL, roles: {}, modelSettings: {}, defaults: {} }),
      aiRequest: jest.fn(async (request) => ({ ok: true, id: request.id, text: '', stopReason: 'end_turn', usage: null, model: MODEL, requestedModel: MODEL, provider: 'cherry', maxTokens: request.maxTokens, ...(queue.shift() || {}) })),
      aiCancel: jest.fn(async () => ({ ok: true }))
    };
    const rows = [];
    let scope = 1;
    const client = createAIClient({ bridge, settings: createSettingsStore(null), getScope: () => scope });
    client.setUsageSink((item) => rows.push(item));
    const log = () => rows.reduce((acc, item) => appendRow(acc, item, at(9, 0)), createLog(at(9, 0)));
    return { client, rows, log, setScope: (value) => { scope = value; } };
  }

  test('a cut answer and an empty answer are written so; a whole answer reads valmis', async () => {
    const ctx = setup([
      { text: '{"questions": [{"id": 1, "question": "Mi', stopReason: 'max_tokens' },
      { text: '' },
      { text: 'Aino saapuu taloon.' }
    ]);
    for (let i = 0; i < 3; i += 1) await ctx.client.request({ messages: [{ role: 'user', content: 'Hei' }], maxTokens: 100, meta: { actionLabel: `Pyyntö ${i + 1}` } }).result;
    const recent = recentRequests(ctx.log()).rows.map(item => item.parts[2]);
    expect(recent).toEqual(['malli deepseek-v4.1-flash-abliterated', 'malli deepseek-v4.1-flash-abliterated', 'malli deepseek-v4.1-flash-abliterated']);
    expect(recentRequests(ctx.log()).rows.map(item => item.parts[3])).toEqual(['valmis', 'tyhjä vastaus', 'vastaus katkesi (vastausraja täyttyi)']);
  });

  test('markUnusable writes the feature\'s reason into the row, only in the project the row was written in', async () => {
    const ctx = setup([{ text: 'Tämä ei ole JSON-muotoa.' }, { text: 'Toinen.' }]);
    const result = await ctx.client.request({ messages: [{ role: 'user', content: 'Hei' }], maxTokens: 100, meta: { actionLabel: 'Uusi hahmo: profiili' } }).result;
    expect(ctx.client.markUnusable(result, 'unreadable')).toBe(true);
    expect(ctx.log().rows[0]).toMatchObject({ issue: 'unusable', issueReason: 'unreadable' });
    expect(recentRequests(ctx.log()).rows[0].parts[3]).toBe('vastausta ei voitu käyttää (vastauksen muotoa ei tunnistettu)');
    // The logMeta alone will do (what the suggestion layer and the dialogs keep)
    const second = await ctx.client.request({ messages: [{ role: 'user', content: 'Hei' }], maxTokens: 100 }).result;
    ctx.setScope(2);
    expect(ctx.client.markUnusable(second.logMeta, 'unreadable')).toBe(false);
    ctx.setScope(1);
    expect(ctx.client.markUnusable(second.logMeta, 'marked_protected')).toBe(true);
    expect(recentRequests(ctx.log()).rows[0].parts[3]).toBe('vastausta ei voitu käyttää (luku merkittiin Ei tekoälylle)');
    // Nothing to mark
    expect(ctx.client.markUnusable(null, 'unreadable')).toBe(false);
    expect(ctx.client.markUnusable({ logId: 'unknown' }, 'unreadable')).toBe(false);
  });
});

describe('stopAndSettle: a request cut off by opening another project keeps its usage row (review A-06 of P1–P2)', () => {
  test('the running requests are stopped and their rows reach the sink before it resolves', async () => {
    let answerCancel = null;
    const bridge = {
      aiGetProvider: async () => ({ success: true, provider: 'cherry', model: MODEL, roles: {}, modelSettings: {}, defaults: {} }),
      aiRequest: jest.fn((request) => new Promise((resolve) => {
        answerCancel = () => resolve({ ok: true, id: request.id, text: 'Kesken', stopReason: 'cancelled', usage: null, model: MODEL, requestedModel: MODEL, provider: 'cherry', maxTokens: request.maxTokens });
      })),
      aiCancel: jest.fn(async () => {
        setTimeout(() => answerCancel && answerCancel(), 5);
        return { ok: true, found: true };
      })
    };
    const rows = [];
    const client = createAIClient({ bridge, settings: createSettingsStore(null) });
    client.setUsageSink((item) => rows.push(item));
    expect(await client.stopAndSettle()).toEqual({ stopped: 0, rows: 0 });
    const handle = client.request({ messages: [{ role: 'user', content: 'Hei' }], maxTokens: 100, meta: { actionLabel: 'Tee tiivistelmä' } });
    for (let i = 0; i < 20 && bridge.aiRequest.mock.calls.length === 0; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
    const settled = await client.stopAndSettle(1000);
    expect(settled).toEqual({ stopped: 1, rows: 1 });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actionLabel: 'Tee tiivistelmä', outcome: 'cancelled' });
    expect((await handle.result).cancelled).toBe(true);
    expect(client.activeCount()).toBe(0);
  });

  // The final review, S2-03: a request that ignored the stop for 10 s lost its row, also after Tallenna
  test('a request that does not end in time does not hold the switch, and its row is written as stopped when the wait ends', async () => {
    let late = null;
    const bridge = {
      aiGetProvider: async () => ({ success: true, provider: 'cherry', model: MODEL, roles: {}, modelSettings: {}, defaults: {} }),
      aiRequest: jest.fn((request) => new Promise((resolve) => {
        late = () => resolve({ ok: true, id: request.id, text: 'Myöhäinen vastaus.', stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 5 }, model: MODEL, requestedModel: MODEL, provider: 'cherry', maxTokens: request.maxTokens });
      })),
      aiCancel: jest.fn(async () => ({ ok: true, found: true }))
    };
    let scope = 1;
    const rows = [];
    const client = createAIClient({ bridge, settings: createSettingsStore(null), getScope: () => scope });
    client.setUsageSink((item) => rows.push(item));
    const handle = client.request({ messages: [{ role: 'user', content: 'Hei' }], maxTokens: 100, meta: { action: 'assistant', actionLabel: 'Liminal Engine', chapterId: 'c1' } });
    for (let i = 0; i < 20 && bridge.aiRequest.mock.calls.length === 0; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
    const started = Date.now();
    expect(await client.stopAndSettle(30)).toEqual({ stopped: 1, rows: 1 });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actionLabel: 'Liminal Engine', outcome: 'cancelled', model: MODEL, requests: 1, chapterId: 'c1', tokensIn: null, tokensOut: null });
    expect(recentRequests(rows.reduce((acc, item) => appendRow(acc, item, at(9, 0)), createLog(at(9, 0)))).rows[0].parts).toContain('pysäytetty');
    // The other project opens; the late answer writes no second row, in neither project
    scope = 2;
    late();
    const result = await handle.result;
    expect(result.cancelled).toBe(true);
    expect(rows).toHaveLength(1);
    expect(client.activeCount()).toBe(0);
    // A second stop has nothing left to write
    expect(await client.stopAndSettle(30)).toEqual({ stopped: 0, rows: 0 });
  });

  test('a request stopped before it was sent gets no stop row: it was never sent', async () => {
    let answerConfig = null;
    const bridge = {
      aiGetProvider: () => new Promise((resolve) => { answerConfig = () => resolve({ success: true, provider: 'cherry', model: MODEL, roles: {}, modelSettings: {}, defaults: {} }); }),
      aiRequest: jest.fn(),
      aiCancel: jest.fn(async () => ({ ok: true, found: true }))
    };
    const rows = [];
    const client = createAIClient({ bridge, settings: createSettingsStore(null) });
    client.setUsageSink((item) => rows.push(item));
    const handle = client.request({ messages: [{ role: 'user', content: 'Hei' }], maxTokens: 100 });
    expect(await client.stopAndSettle(10)).toEqual({ stopped: 1, rows: 0 });
    expect(rows).toEqual([]);
    answerConfig();
    expect((await handle.result).cancelled).toBe(true);
    expect(bridge.aiRequest).not.toHaveBeenCalled();
    expect(rows).toEqual([]);
  });
});
