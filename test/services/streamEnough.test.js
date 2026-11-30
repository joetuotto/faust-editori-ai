/**
 * @jest-environment node
 *
 * Ruling 4.4 of amendment A13 (P11 follow-up 2): the quick Jatkuvuus run stops reading its first answer after the
 * twelfth whole row. The request layer ends the stream on the caller's word (`enough`): the answer is what was asked
 * for, its usage row reads as a whole answer (not pysäytetty), and the author's own stop still reads as a stop.
 */
const { createAIClient, stopNote, answerIssue, CLIENT_CONSTANTS } = require('../../src/services/ai/aiClient');
const usageLog = require('../../src/services/ai/usageLog');
const { answerRowsEnd, countsAsCard, deniesItself, runReview, parseFindings, REVIEW } = require('../../src/services/ai/reviewPass');
const { createSettingsStore } = require('../../src/services/settingsStore');
const { locateQuote } = require('../../src/editor/locateQuote');
const { splitSentences } = require('../../src/editor/sentences');
const { splitBlocks, proseLines } = require('../../src/editor/blocks');
const { wordDiff } = require('../../src/editor/wordDiff');
const { batchParagraphs } = require('../../src/services/ai/batchParagraphs');

const MODEL = 'c91f:deepseek-v4.1-flash-abliterated';
const row = (n) => `LAINAUS: Anna nosti ${n}. nauhan kaulastaan.\nVERTAA: sininen nauha\nLÄHDE: K${n}\nHUOMIO: Nauha on sininen, ei punainen (${n}).\n`;
const rows = (count) => Array.from({ length: count }, (_, i) => row(i + 1)).join('\n');
// A row the pass drops by its own words: it denies itself, or says it repeats another
const denied = (n) => `LAINAUS: Anna nosti ${n}. nauhan kaulastaan.\nVERTAA: sininen nauha\nLÄHDE: K${n}\nHUOMIO: Ei ristiriitaa: nauha on sininen molemmissa (${n}).\n`;
const repeated = (n) => `LAINAUS: Anna nosti ${n}. nauhan kaulastaan.\nVERTAA: sininen nauha\nLÄHDE: K${n}\nHUOMIO: Toistettu havainto nauhasta (${n}).\n`;
// Rows 1–14 of which 3 denies itself and 5 repeats another, then 15–25
const mixed = () => Array.from({ length: 25 }, (_, i) => (i + 1 === 3 ? denied(3) : i + 1 === 5 ? repeated(5) : row(i + 1))).join('\n');

describe('answerRowsEnd: where the row after the twelfth begins', () => {
  test('no more rows than asked: -1; one more: the start of its first line', () => {
    expect(answerRowsEnd(rows(12), 12)).toBe(-1);
    const text = rows(25);
    const end = answerRowsEnd(text, 12);
    expect(end).toBe(rows(12).length + 1);
    expect(text.slice(end)).toMatch(/^LAINAUS: Anna nosti 13\./);
    expect(parseFindings(text.slice(0, end)).findings).toHaveLength(12);
    expect(parseFindings(text.slice(0, end)).findings.every(finding => finding.complete !== false)).toBe(true);
  });

  test('a row begins where parseFindings begins one: a second quote or note label, any field order, Finnish labels', () => {
    const odd = 'HUOMIO: Väite yksi.\nLAINAUS: ”Hän sanoi äänekkäästi.”\n\n**HUOMIO:** Toinen väite.\nLAINAUS: Pekka kävi.\nHUOMIO: Kolmas.\n';
    expect(answerRowsEnd(odd, 2)).toBe(odd.indexOf('HUOMIO: Kolmas'));
    expect(answerRowsEnd(odd, 3)).toBe(-1);
    // A label that has just begun in the stream starts its row
    expect(answerRowsEnd(`${rows(2)}\nLAI`, 2)).toBe(-1);
    expect(answerRowsEnd(`${rows(2)}\nLAINAUS: Ka`, 2)).toBe(rows(2).length + 1);
  });

  test('fix round 1 (C-08): with countsAsCard a row that denies itself or says it repeats another does not count', () => {
    expect(deniesItself(parseFindings(denied(3)).findings[0])).toBe(true);
    expect(countsAsCard(parseFindings(denied(3)).findings[0])).toBe(false);
    expect(countsAsCard(parseFindings(repeated(5)).findings[0])).toBe(false);
    expect(countsAsCard(parseFindings(row(1)).findings[0])).toBe(true);
    // A row without its note is no card either
    expect(countsAsCard(parseFindings('LAINAUS: Anna nosti nauhan.\n').findings[0])).toBe(false);
    expect(countsAsCard(null)).toBe(false);
    const text = mixed();
    // Without the predicate: the twelfth row is the end, as before
    expect(text.slice(answerRowsEnd(text, 12))).toMatch(/^LAINAUS: Anna nosti 13\./);
    // With it: twelve rows that can become cards are read, so rows 13 and 14 are read too
    const end = answerRowsEnd(text, 12, countsAsCard);
    expect(text.slice(end)).toMatch(/^LAINAUS: Anna nosti 15\./);
    expect(parseFindings(text.slice(0, end)).findings.filter(countsAsCard)).toHaveLength(12);
    // Eleven rows that count and one that does not: the thirteenth is still read
    expect(answerRowsEnd(`${rows(11)}\n${denied(12)}\n${row(13)}`, 12, countsAsCard)).toBe(-1);
  });

  test('reasoning at the start, no rows, a bad limit: never cut', () => {
    expect(answerRowsEnd(`<think>${rows(20)}`, 12)).toBe(-1);
    expect(answerRowsEnd('EI HAVAINTOJA', 12)).toBe(-1);
    expect(answerRowsEnd(rows(20), 0)).toBe(-1);
  });
});

// A bridge whose answer streams piece by piece; aiCancel ends it as main does (stopReason cancelled, the text so far)
function streamingBridge(pieces) {
  const calls = [];
  const bridge = {
    calls,
    aiCancel: jest.fn(async (id) => {
      const call = calls.find(item => item.request.id === id);
      if (call) call.cancelled = true;
      return { ok: true, found: !!call };
    }),
    aiRequest: jest.fn((request, onChunk) => new Promise((resolve) => {
      const call = { request, cancelled: false, sent: 0 };
      calls.push(call);
      let text = '';
      const next = () => {
        if (call.cancelled || call.sent === pieces.length) {
          resolve({ ok: true, id: request.id, text, stopReason: call.cancelled ? 'cancelled' : 'end_turn', usage: call.cancelled ? { inputTokens: 900, outputTokens: null } : { inputTokens: 900, outputTokens: 1200 }, model: MODEL, requestedModel: MODEL, provider: 'cherry', maxTokens: request.maxTokens, ms: 10 });
          return;
        }
        const piece = pieces[call.sent];
        call.sent += 1;
        text += piece;
        onChunk({ id: request.id, type: 'text', text: piece });
        setTimeout(next, 0);
      };
      setTimeout(next, 0);
    }))
  };
  return bridge;
}

const pieces = (text, size = 40) => Array.from({ length: Math.ceil(text.length / size) }, (_, i) => text.slice(i * size, (i + 1) * size));

describe('the request layer stops a streamed answer on the caller\'s word', () => {
  test('enough ends the stream in main; the answer is whole as asked, its row reads valmis', async () => {
    const answer = rows(25);
    const bridge = streamingBridge(pieces(answer));
    const client = createAIClient({ bridge, settings: createSettingsStore(null) });
    const logged = [];
    client.setUsageSink((item) => logged.push(item));
    const seen = [];
    const handle = client.request({
      messages: [{ role: 'user', content: 'Tarkista.' }], maxTokens: 2000, thinking: 'off',
      meta: { action: 'review', actionLabel: 'Tarkistus: Jatkuvuus' },
      onText: (delta, soFar) => seen.push(soFar.length),
      enough: (streamed) => { const end = answerRowsEnd(streamed, 12); return end >= 0 ? end : null; }
    });
    const result = await handle.result;
    expect(bridge.aiCancel).toHaveBeenCalledTimes(1);
    expect(bridge.calls[0].sent).toBeLessThan(pieces(answer).length);
    expect(result.ok).toBe(true);
    expect(result.cancelled).toBe(false);
    expect(result.enough).toBe(true);
    expect(result.stopReason).toBe(CLIENT_CONSTANTS.ENOUGH_STOP_REASON);
    expect(result.text).toBe(rows(12) + '\n');
    expect(parseFindings(result.text).findings).toHaveLength(12);
    expect(stopNote(result)).toBe('');
    expect(answerIssue(result)).toBeNull();
    // The usage row: a whole answer, not a stop
    expect(logged).toHaveLength(1);
    expect(logged[0].outcome).toBe('ok');
    expect(logged[0]).not.toHaveProperty('issue');
    expect(usageLog.outcomeText(logged[0])).toBe('valmis');
    // The callback stopped being called once it had enough
    expect(Math.max(...seen)).toBeLessThan(answer.length);
  });

  test('an answer of twelve rows or fewer runs to its end; enough is never true', async () => {
    const answer = rows(4);
    const bridge = streamingBridge(pieces(answer));
    const client = createAIClient({ bridge, settings: createSettingsStore(null) });
    const result = await client.request({
      messages: [{ role: 'user', content: 'x' }], maxTokens: 2000,
      enough: (streamed) => { const end = answerRowsEnd(streamed, 12); return end >= 0 ? end : null; }
    }).result;
    expect(bridge.aiCancel).not.toHaveBeenCalled();
    expect(result.stopReason).toBe('end_turn');
    expect(result.text).toBe(answer);
    expect(result.enough).toBeUndefined();
  });

  test('the author\'s stop is still a stop; a callback that throws changes nothing', async () => {
    const bridge = streamingBridge(pieces(rows(25), 10));
    const client = createAIClient({ bridge, settings: createSettingsStore(null) });
    const logged = [];
    client.setUsageSink((item) => logged.push(item));
    const handle = client.request({ messages: [{ role: 'user', content: 'x' }], maxTokens: 2000, enough: () => { throw new Error('rikki'); } });
    await new Promise(resolve => setTimeout(resolve, 5));
    handle.cancel();
    const result = await handle.result;
    expect(result.cancelled).toBe(true);
    expect(result.stopReason).toBe('cancelled');
    expect(stopNote(result)).toBe('pysäytetty');
    expect(logged[0].outcome).toBe('cancelled');
  });
});

describe('the quick Jatkuvuus run asks for no more than its twelve rows', () => {
  const deps = { locateQuote, splitBlocks, proseLines, splitSentences, wordDiff, batchParagraphs };
  const check = { id: 'continuity', kind: 'continuity', label: 'Jatkuvuus', builtin: true, thinking: 'off', confirm: true, maxPerBatch: 12 };
  const text = Array.from({ length: 25 }, (_, i) => `Anna nosti ${i + 1}. nauhan kaulastaan.`).join('\n\n');
  const build = () => ({
    system: 'järjestelmä', messages: [{ role: 'user', content: 'luku' }], totalChars: 10, budgetTokens: 10000, charsPerToken: 3.5,
    parts: [{ id: 'ledger', state: 'sent', items: [{ key: 'ledger:e1', text: 'K1 | Luku 1 | Fakta | Anna | Nauha on sininen. | ”sininen nauha”', ledger: { key: 'K1', id: 'e1', chapterId: 'c1', number: 1, title: 'Avain', name: 'Luku 1 · Fakta · Anna', quote: 'sininen nauha', located: true } }] }]
  });

  test('the first request carries enough; the second look does not; the run shows twelve cards', async () => {
    const sent = [];
    const request = (options) => {
      sent.push(options);
      if (sent.length === 1) {
        const end = options.enough(rows(25));
        return { result: Promise.resolve({ ok: true, text: rows(25).slice(0, end), stopReason: 'enough', enough: true, model: MODEL }), cancel: () => {} };
      }
      // The second look keeps every row
      return { result: Promise.resolve({ ok: true, text: Array.from({ length: 12 }, (_, i) => `${i + 1}: RISTIRIITA`).join('\n'), stopReason: 'end_turn', model: MODEL }), cancel: () => {} };
    };
    const { done } = runReview({ check, text, build, request, deps, ledger: true, meta: { chapterId: 'c3' } });
    const result = await done;
    expect(typeof sent[0].enough).toBe('function');
    expect(sent[1].enough).toBeUndefined();
    expect(result.outcome).toBe('ok');
    expect(result.drafts).toHaveLength(12);
    expect(result.failed).toEqual([]);
    expect(REVIEW.MAX_PER_BATCH).toBe(12);
  });

  test('fix round 1 (C-08): rows the pass drops do not take the place of a row past the twelfth', async () => {
    const sent = [];
    const answer = mixed();
    const request = (options) => {
      sent.push(options);
      if (sent.length === 1) {
        const end = options.enough(answer);
        return { result: Promise.resolve({ ok: true, text: answer.slice(0, end), stopReason: 'enough', enough: true, model: MODEL }), cancel: () => {} };
      }
      return { result: Promise.resolve({ ok: true, text: Array.from({ length: 12 }, (_, i) => `${i + 1}: RISTIRIITA`).join('\n'), stopReason: 'end_turn', model: MODEL }), cancel: () => {} };
    };
    // The built-in check as reviewChecks.js defines it: no limit of its own, so the whole answer read is parsed
    const builtin = { ...check, maxPerBatch: undefined };
    const result = await runReview({ check: builtin, text, build, request, deps, ledger: true, meta: { chapterId: 'c3' } }).done;
    expect(result.outcome).toBe('ok');
    // Twelve cards, the rows 13 and 14 among them; the row that denied itself is listed as before
    expect(result.drafts).toHaveLength(12);
    expect(result.drafts.map(draft => draft.quote)).toContain('Anna nosti 14. nauhan kaulastaan.');
    expect(result.denied).toBe(1);
  });

  test('another check sends no enough (the ruling is the quick Jatkuvuus run\'s)', async () => {
    const sent = [];
    const request = (options) => {
      sent.push(options);
      return { result: Promise.resolve({ ok: true, text: 'EI HAVAINTOJA', stopReason: 'end_turn', model: MODEL }), cancel: () => {} };
    };
    const thorough = { ...check, thinking: undefined, thorough: true, confirm: false };
    await runReview({ check: thorough, text, build, request, deps, ledger: true }).done;
    await runReview({ check: { id: 'filler', kind: 'model', label: 'Täytesanat', builtin: true, instruction: 'x' }, text, build, request, deps }).done;
    expect(sent.every(options => options.enough === undefined)).toBe(true);
  });
});
