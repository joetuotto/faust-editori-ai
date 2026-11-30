/**
 * @jest-environment node
 */
const usageLog = require('../../src/services/ai/usageLog');

const {
  MAX_ROWS,
  MAX_TEXT,
  MAX_READS,
  SOURCES,
  SOURCE_LABELS,
  createLog,
  normalizeLog,
  appendRow,
  requestRow,
  decisionRow,
  runEndRow,
  summarize,
  exportText,
  REASON_LABELS,
  reasonLabel,
  recentRequests
} = usageLog;

// Times are built from local parts, so the printed clock is the same in every time zone
const at = (hour, minute, day = 16) => new Date(2026, 10, day, hour, minute).toISOString();
const START = at(9, 5);
const MODEL = 'c91fb219-b725-43d2-925d-3c6e66bef527:glm-5.3-flash';

const request = (fields = {}, when = at(19, 2), id) => requestRow({
  action: 'quick-edit',
  actionLabel: 'Tiivistä',
  instruction: 'Tiivistä tämä kappale.',
  provider: 'cherry',
  model: MODEL,
  outcome: 'ok',
  stopReason: 'end_turn',
  chapterId: 'c1',
  tokensIn: 1200,
  tokensOut: 300,
  window: 32000,
  promptChars: 3300,
  ...fields
}, when, id);

const decision = (fields = {}, when = at(19, 3), id) => decisionRow({
  decision: 'accepted',
  scope: 'single',
  source: 'faust',
  action: 'quick-edit',
  actionLabel: 'Tiivistä',
  instruction: 'Tiivistä tämä kappale.',
  provider: 'cherry',
  model: MODEL,
  chapterId: 'c1',
  chapterTitle: 'Ensimmäinen luku',
  count: 1,
  charsAdded: 12,
  charsRemoved: 20,
  before: 'vanha teksti',
  after: 'uusi teksti',
  ...fields
}, when, id);

const build = (rows, start = START) => rows.reduce((log, row) => appendRow(log, row, start), createLog(start));

describe('constants', () => {
  test('limits, sources and their Finnish names', () => {
    expect(MAX_ROWS).toBe(2000);
    expect(MAX_TEXT).toBe(500);
    expect(SOURCES).toEqual(['faust', 'editor', 'external-ai']);
    expect(SOURCE_LABELS).toEqual({ faust: 'FAUSTin pyyntö', editor: 'kustannustoimittaja', 'external-ai': 'tekoäly muualla' });
  });

  test('the date and model-name rules live in format.fi.js, not here', () => {
    expect('fiDate' in usageLog).toBe(false);
    expect('fiDateTime' in usageLog).toBe(false);
    expect('modelLabel' in usageLog).toBe(false);
  });
});

describe('createLog and normalizeLog', () => {
  test('createLog sets version, startedAt and empty rows', () => {
    expect(createLog(START)).toEqual({ version: 1, startedAt: START, rows: [], archived: null });
    // Two logs never share their rows array
    expect(createLog(START).rows).not.toBe(createLog(START).rows);
  });

  test('normalizeLog repairs a missing or malformed log and keeps an existing startedAt', () => {
    for (const broken of [undefined, null, 'loki', 7, []]) {
      expect(normalizeLog(broken, START)).toEqual({ version: 1, startedAt: START, rows: [], archived: null });
    }

    const earlier = at(8, 0, 2);
    expect(normalizeLog({ version: 1, startedAt: earlier, rows: 'rikki' }, START))
      .toEqual({ version: 1, startedAt: earlier, rows: [], archived: null });
    expect(normalizeLog({ rows: [] }, START).startedAt).toBe(START);
    expect(normalizeLog({ startedAt: 'ei päivä', rows: [] }, START).startedAt).toBe(START);

    const row = request();
    const kept = normalizeLog({ version: 1, startedAt: earlier, rows: [row, null, 'x'], archived: 'rikki' }, START);
    expect(kept.startedAt).toBe(earlier);
    expect(kept.rows).toEqual([row]);
    expect(kept.archived).toBeNull();
  });
});

describe('requestRow', () => {
  test('requestRow fills the whole row shape', () => {
    const row = request({ runId: 'run-1' }, at(19, 2), 'log-test-1');
    expect(row).toEqual({
      id: 'log-test-1',
      at: at(19, 2),
      kind: 'request',
      action: 'quick-edit',
      actionLabel: 'Tiivistä',
      instruction: 'Tiivistä tämä kappale.',
      source: 'faust',
      provider: 'cherry',
      model: MODEL,
      role: null,
      outcome: 'ok',
      reason: null,
      stopReason: 'end_turn',
      requests: 1,
      runId: 'run-1',
      chapterId: 'c1',
      tokensIn: 1200,
      tokensOut: 300,
      contextUsed: 0.04,
      promptChars: 3300,
      sawThinking: false
    });
  });

  // Review C-05 of long-manuscript stage P1-P2: the log itself says which role a request was sent with
  test('requestRow keeps the role the request was sent with; none given is null', () => {
    expect(request({ role: 'analysis' }).role).toBe('analysis');
    expect(request({ role: 'prose' }).role).toBe('prose');
    [undefined, null, '', 5, {}].forEach(role => expect(request({ role }).role).toBeNull());
  });

  test('the requests of one run keep their role when they are merged, and an older log without the field still reads', () => {
    const run = build([
      request({ runId: 'run-9', role: 'analysis', action: 'summary', actionLabel: 'Tee tiivistelmä' }, at(19, 2)),
      request({ runId: 'run-9', role: 'analysis', action: 'summary', actionLabel: 'Tee tiivistelmä' }, at(19, 3))
    ]);
    expect(run.rows).toHaveLength(1);
    expect(run.rows[0]).toMatchObject({ actionLabel: 'Tee tiivistelmä', role: 'analysis', requests: 2 });

    // A row written before the field has no role: it is counted and printed as before
    const { role, ...old } = request({ runId: 'run-10' }, at(19, 4));
    const mixed = appendRow({ version: 1, startedAt: START, rows: [old], archived: null }, request({ runId: 'run-10', role: 'analysis' }, at(19, 5)), START);
    expect(mixed.rows).toHaveLength(1);
    expect(mixed.rows[0].role).toBe('analysis');
    const untouched = normalizeLog({ version: 1, startedAt: START, rows: [old], archived: null }, START);
    expect(untouched.rows[0]).toEqual(old);
    expect(summarize(untouched).requests).toBe(1);
    expect(exportText(untouched, { now: new Date(2026, 10, 16, 20, 0) })).toContain('· Pyyntö · Tiivistä · malli glm-5.3-flash · valmis');
  });

  test('requestRow may be called with the fields alone: the time and a fresh id are filled in', () => {
    const before = Date.now();
    const first = requestRow({ action: 'review' });
    const second = requestRow({ action: 'review' });

    expect(first.id).toMatch(/^log-[0-9a-z]+-\d+$/);
    expect(second.id).not.toBe(first.id);
    expect(Date.parse(first.at)).toBeGreaterThanOrEqual(before);
    expect(first).toMatchObject({
      kind: 'request', action: 'review', actionLabel: '', instruction: '', source: 'faust', provider: '', model: '',
      outcome: 'ok', reason: null, stopReason: '', requests: 1, runId: null, chapterId: null,
      tokensIn: null, tokensOut: null, contextUsed: null, promptChars: null, sawThinking: false
    });
    expect(requestRow(undefined).kind).toBe('request');
  });

  test('requestRow cuts the instruction at 500 characters with `…` and does not split a surrogate pair', () => {
    const exact = 'ä'.repeat(500);
    expect(requestRow({ instruction: exact }).instruction).toBe(exact);

    const long = 'ö'.repeat(501);
    const cut = requestRow({ instruction: long }).instruction;
    expect(cut).toBe('ö'.repeat(500) + '…');
    expect(cut.length).toBe(501);

    // The emoji straddles the limit: both of its halves go, not one
    const straddling = 'a'.repeat(499) + '😀' + 'loppu';
    const safe = requestRow({ instruction: straddling }).instruction;
    expect(safe).toBe('a'.repeat(499) + '…');
    expect(safe).not.toMatch(/[\ud800-\udbff]…$/);

    // An emoji that fits whole is kept
    const fitting = 'a'.repeat(498) + '😀' + 'loppu';
    expect(requestRow({ instruction: fitting }).instruction).toBe('a'.repeat(498) + '😀…');
  });

  test('requestRow leaves token fields null when the server sent none', () => {
    const row = request({ tokensIn: null, tokensOut: undefined });
    expect(row.tokensIn).toBeNull();
    expect(row.tokensOut).toBeNull();
    expect(row.contextUsed).toBeNull();

    // One number alone is kept; the context share needs the prompt size and the window
    const half = request({ tokensIn: null, tokensOut: 55 });
    expect(half.tokensOut).toBe(55);
    expect(half.contextUsed).toBeNull();
    expect(request({ window: undefined }).contextUsed).toBeNull();
  });

  test('requestRow gives the share of the window with two decimals, between 0 and 1', () => {
    expect(request({ tokensIn: 8000, window: 32000 }).contextUsed).toBe(0.25);
    expect(request({ tokensIn: 12345, window: 32000 }).contextUsed).toBe(0.39);
    expect(request({ tokensIn: 40000, window: 32000 }).contextUsed).toBe(1);
    // A share the caller worked out itself wins
    expect(request({ contextUsed: 0.5 }).contextUsed).toBe(0.5);
  });

  test('requestRow keeps promptChars and sawThinking', () => {
    const row = request({ promptChars: 8421, sawThinking: true });
    expect(row.promptChars).toBe(8421);
    expect(row.sawThinking).toBe(true);

    const bare = request({ promptChars: undefined, sawThinking: undefined });
    expect(bare.promptChars).toBeNull();
    expect(bare.sawThinking).toBe(false);
  });

  test('requestRow keeps the outcome, the reason and the number of requests', () => {
    const row = request({ outcome: 'no_suggestion', reason: 'missing_tag', stopReason: 'end_turn', requests: 2 });
    expect(row).toMatchObject({ outcome: 'no_suggestion', reason: 'missing_tag', requests: 2 });
    expect(request({ outcome: 'error', reason: 'unreachable', stopReason: 'error' }).reason).toBe('unreachable');
  });
});

describe('decisionRow', () => {
  test('a decision of a deterministic tool (source local) is never logged or counted', () => {
    const local = decision({ source: 'local', chapterId: 'c1', charsAdded: 3, count: 3 });
    expect(local.source).toBe('local');

    const log = appendRow(createLog(START), local, START);
    expect(log.rows).toEqual([]);
    expect(summarize(log).accepted).toEqual({ count: 0, chars: 0 });

    // A local row that is already in a project file is left out too
    const stored = { ...createLog(START), rows: [local, decision({ chapterId: 'c1', charsAdded: 20 })] };
    expect(summarize(stored).bySource).toEqual({ faust: 1, editor: 0, 'external-ai': 0 });
    expect(exportText(stored, { projectTitle: 'Kirja', now: new Date(2026, 10, 20, 14, 30) })).not.toContain('3 ehdotusta');
  });

  test('decisionRow keeps before and after only for a single change and caps them at 500 characters', () => {
    const short = decision({ before: 'Hän meni', after: 'Hän lähti' });
    expect(short.before).toBe('Hän meni');
    expect(short.after).toBe('Hän lähti');
    expect(short.truncated).toBe(false);

    const long = decision({ before: 'x'.repeat(700), after: 'lyhyt' });
    expect(long.before).toBe('x'.repeat(500) + '…');
    expect(long.after).toBe('lyhyt');
    expect(long.truncated).toBe(true);

    const longAfter = decision({ before: 'lyhyt', after: 'y'.repeat(501) });
    expect(longAfter.after).toBe('y'.repeat(500) + '…');
    expect(longAfter.truncated).toBe(true);

    // An insertion has an empty "before": that is a text, not a missing one
    expect(decision({ before: '', after: ', ' }).before).toBe('');
  });

  test('decisionRow for a group stores the counts and the snapshot id and no texts', () => {
    const row = decision({
      scope: 'group', count: 14, charsAdded: 230, charsRemoved: 180, snapshotId: 'snapshot-1794859460964',
      before: 'ei saa tallentua', after: 'ei tämäkään', requestLogId: 'log-abc-7'
    }, at(19, 10), 'log-test-2');

    expect(row).toEqual({
      id: 'log-test-2',
      at: at(19, 10),
      kind: 'decision',
      decision: 'accepted',
      redo: false,
      scope: 'group',
      source: 'faust',
      action: 'quick-edit',
      actionLabel: 'Tiivistä',
      instruction: 'Tiivistä tämä kappale.',
      provider: 'cherry',
      model: MODEL,
      chapterId: 'c1',
      chapterTitle: 'Ensimmäinen luku',
      count: 14,
      charsAdded: 230,
      charsRemoved: 180,
      before: null,
      after: null,
      truncated: false,
      snapshotId: 'snapshot-1794859460964',
      requestLogId: 'log-abc-7'
    });
  });

  test('decisionRow fills defaults and may be called with the fields alone', () => {
    const row = decisionRow({ decision: 'rejected', source: 'editor' });
    expect(row.id).toMatch(/^log-[0-9a-z]+-\d+$/);
    expect(row).toMatchObject({
      kind: 'decision', decision: 'rejected', redo: false, scope: 'single', source: 'editor',
      action: '', actionLabel: '', instruction: '', provider: null, model: null, chapterId: null, chapterTitle: '',
      count: 1, charsAdded: 0, charsRemoved: 0, before: null, after: null, truncated: false, snapshotId: null, requestLogId: null
    });
    expect(decisionRow({ decision: 'accepted', redo: true }).redo).toBe(true);
    expect(decisionRow({ decision: 'accept_undone' }).decision).toBe('accept_undone');
  });
});

describe('appendRow', () => {
  test('appendRow returns a new log and does not mutate the old one', () => {
    const log = build([request()]);
    const frozen = JSON.parse(JSON.stringify(log));
    Object.freeze(log);
    Object.freeze(log.rows);

    const next = appendRow(log, decision(), START);

    expect(next).not.toBe(log);
    expect(next.rows).not.toBe(log.rows);
    expect(next.rows).toHaveLength(2);
    expect(log).toEqual(frozen);
    expect(next.startedAt).toBe(log.startedAt);
  });

  test('appendRow accepts an undefined log', () => {
    const row = request();
    const log = appendRow(undefined, row, START);
    expect(log).toEqual({ version: 1, startedAt: START, rows: [row], archived: null });

    // And a log that the project file has damaged
    expect(appendRow({ rows: 'rikki' }, row, START).rows).toEqual([row]);
  });

  test('appendRow merges request rows that share a runId and keeps the worse outcome', () => {
    const first = request({ runId: 'run-7', tokensIn: 1000, tokensOut: 200, promptChars: 2700 }, at(19, 2), 'log-a');
    const failed = request({ runId: 'run-7', outcome: 'no_suggestion', reason: 'max_tokens', stopReason: 'max_tokens', tokensIn: 1100, tokensOut: null, promptChars: 3000, sawThinking: true }, at(19, 3), 'log-b');
    const last = request({ runId: 'run-7', tokensIn: null, tokensOut: 150, promptChars: 2500 }, at(19, 4), 'log-c');

    const two = build([first, failed]);
    expect(two.rows).toHaveLength(1);
    expect(two.rows[0]).toMatchObject({
      id: 'log-a',
      at: at(19, 3),
      outcome: 'no_suggestion',
      reason: 'max_tokens',
      stopReason: 'max_tokens',
      requests: 2,
      tokensIn: 2100,
      tokensOut: 200,
      promptChars: 5700,
      sawThinking: true,
      runId: 'run-7'
    });

    // The newer row is fine, the older was not: the worse outcome and its time stay
    const three = appendRow(two, last, START);
    expect(three.rows).toHaveLength(1);
    expect(three.rows[0]).toMatchObject({
      at: at(19, 3),
      outcome: 'no_suggestion',
      reason: 'max_tokens',
      stopReason: 'max_tokens',
      requests: 3,
      tokensIn: 2100,
      tokensOut: 350
    });

    // Both unknown stays unknown
    const blind = build([
      request({ runId: 'r', tokensIn: null, tokensOut: null }),
      request({ runId: 'r', tokensIn: null, tokensOut: null })
    ]);
    expect(blind.rows[0].tokensIn).toBeNull();
    expect(blind.rows[0].tokensOut).toBeNull();

    // A newer failure replaces an older success
    const worse = build([request({ runId: 'x' }, at(19, 2)), request({ runId: 'x', outcome: 'error', reason: 'unreachable', stopReason: 'error' }, at(19, 6))]);
    expect(worse.rows[0]).toMatchObject({ at: at(19, 6), outcome: 'error', reason: 'unreachable', requests: 2 });

    // The merged row is a new object: the row that was appended first is untouched
    expect(first.requests).toBe(1);
    expect(first.tokensIn).toBe(1000);
  });

  // Ruling K-2 at the close of long-manuscript stage P5: the second question of the Jatkuvuus check is a request
  // its run does not depend on. When it failed, the run's row read "virhe" although the run was ok
  test('a failed request the run does not depend on is counted with the run, and the row keeps the run\'s outcome', () => {
    const run = build([
      request({ runId: 'run-k2', actionLabel: 'Tarkistus: Jatkuvuus', tokensIn: 4000, tokensOut: 300 }, at(19, 2)),
      request({ runId: 'run-k2', actionLabel: 'Tarkistus: Jatkuvuus (varmistus)', aside: true, outcome: 'error', reason: 'http_502', stopReason: 'error', tokensIn: null, tokensOut: null }, at(19, 3))
    ]);
    expect(run.rows).toHaveLength(1);
    expect(run.rows[0]).toMatchObject({
      actionLabel: 'Tarkistus: Jatkuvuus', at: at(19, 2), outcome: 'ok', reason: null, requests: 2, tokensIn: 4000, tokensOut: 300
    });
    // The merged row is the run's own, not an aside
    expect(run.rows[0]).not.toHaveProperty('aside');
    expect(exportText(run, { now: new Date(2026, 10, 16, 20, 0) })).toContain('· Pyyntö · Tarkistus: Jatkuvuus · malli glm-5.3-flash · valmis');

    // An aside that went through adds its tokens; one that was stopped stops the run's row too
    const fine = build([request({ runId: 'r2', tokensIn: 100, tokensOut: 10 }, at(19, 2)), request({ runId: 'r2', aside: true, tokensIn: 50, tokensOut: 5 }, at(19, 3))]);
    expect(fine.rows[0]).toMatchObject({ outcome: 'ok', requests: 2, tokensIn: 150, tokensOut: 15 });
    const stopped = build([request({ runId: 'r3' }, at(19, 2)), request({ runId: 'r3', aside: true, outcome: 'cancelled' }, at(19, 3))]);
    expect(stopped.rows[0]).toMatchObject({ outcome: 'cancelled', requests: 2 });
    // The run's own failure before it stays: the worse outcome is kept as before
    const failedFirst = build([
      request({ runId: 'r4', outcome: 'error', reason: 'unparsed' }, at(19, 2)),
      request({ runId: 'r4' }, at(19, 3)),
      request({ runId: 'r4', aside: true, outcome: 'error', reason: 'http_502' }, at(19, 4))
    ]);
    expect(failedFirst.rows[0]).toMatchObject({ outcome: 'error', reason: 'unparsed', requests: 3 });
    // A request that is no aside and fails is the run's failure, as before
    const own = build([request({ runId: 'r5' }, at(19, 2)), request({ runId: 'r5', outcome: 'error', reason: 'http_502' }, at(19, 3))]);
    expect(own.rows[0]).toMatchObject({ outcome: 'error', reason: 'http_502' });
    // The field is written only when it is true: every other row is as it was
    expect(request({ aside: true }).aside).toBe(true);
    for (const value of [undefined, false, null, 'true', 1]) expect(request({ aside: value })).not.toHaveProperty('aside');
    // Standing alone (its run's row is not the last one), a failed aside is its own row and says what it is
    const alone = build([request({ runId: 'r6', aside: true, outcome: 'error', actionLabel: 'Tarkistus: Jatkuvuus (varmistus)' })]);
    expect(alone.rows[0]).toMatchObject({ aside: true, outcome: 'error', actionLabel: 'Tarkistus: Jatkuvuus (varmistus)' });
  });

  test('appendRow keeps rows without a runId, and rows of different runs, apart', () => {
    const log = build([request(), request(), request({ runId: 'a' }), request({ runId: 'b' }), request({ runId: 'b' })]);
    expect(log.rows.map(row => row.requests)).toEqual([1, 1, 1, 2]);
  });

  test('appendRow does not merge across a decision row', () => {
    const log = build([request({ runId: 'run-7' }), decision(), request({ runId: 'run-7' })]);
    expect(log.rows.map(row => row.kind)).toEqual(['request', 'decision', 'request']);
    expect(log.rows[0].requests).toBe(1);
    expect(log.rows[2].requests).toBe(1);

    // Also when the row in between happens to carry the same run id: only request rows merge
    const tagged = { ...decision(), runId: 'run-7' };
    const second = build([tagged, request({ runId: 'run-7' })]);
    expect(second.rows.map(row => row.kind)).toEqual(['decision', 'request']);
    expect(second.rows[0]).toBe(tagged);
  });

  test('appendRow folds the oldest rows into `archived` above MAX_ROWS, and summarize gives the same totals before and after', () => {
    // A mixed log: requests (some merged runs), accepts from all three sources, rejects and undos in five chapters
    const rows = [];
    for (let i = 0; i < MAX_ROWS; i += 1) {
      const when = at(8, 0, 1 + Math.floor(i / 100));
      const chapter = `c${i % 5}`;
      const kind = i % 6;
      if (kind === 0) rows.push(request({ chapterId: chapter, requests: 1 + (i % 3) }, when));
      else if (kind === 1) rows.push(decision({ chapterId: chapter, chapterTitle: `Luku ${i % 5}`, charsAdded: 10 + (i % 7), count: 1 }, when));
      else if (kind === 2) rows.push(decision({ chapterId: chapter, chapterTitle: `Luku ${i % 5}`, source: 'editor', scope: 'group', count: 4, charsAdded: 40 }, when));
      else if (kind === 3) rows.push(decision({ chapterId: chapter, chapterTitle: `Luku ${i % 5}`, source: 'external-ai', charsAdded: 5 }, when));
      else if (kind === 4) rows.push(decision({ chapterId: chapter, decision: 'rejected', count: 2 }, when));
      else rows.push(decision({ chapterId: chapter, chapterTitle: `Luku ${i % 5}`, decision: 'accept_undone', charsAdded: 10 + ((i - 4) % 7), count: 1 }, when));
    }
    const full = { version: 1, startedAt: START, rows, archived: null };
    expect(full.rows).toHaveLength(MAX_ROWS);
    expect(appendRow(full, null, START).archived).toBeNull();

    const extra = decision({ chapterId: 'c9', chapterTitle: 'Uusi luku', charsAdded: 77 }, at(8, 0, 25));
    // The same rows in a log that was never folded
    const expected = summarize({ ...full, rows: [...rows, extra] });

    const folded = appendRow(full, extra, START);

    expect(folded.rows).toHaveLength(MAX_ROWS + 1 - 500);
    expect(folded.rows[0]).toBe(rows[500]);
    expect(folded.rows[folded.rows.length - 1]).toBe(extra);
    expect(folded.archived.rows).toBe(500);
    expect(folded.archived.until).toBe(rows[499].at);
    expect(summarize(folded)).toEqual(expected);
    expect(expected.requests).toBeGreaterThan(300);
    expect(expected.accepted.chars).toBeGreaterThan(0);
    expect(expected.undone.count).toBeGreaterThan(0);
    // By first appearance in an accepted or undone row: rows 1, 2, 3, 5 (c0), 9 (c4), then the new one
    expect(expected.byChapter.map(chapter => chapter.chapterId)).toEqual(['c1', 'c2', 'c3', 'c0', 'c4', 'c9']);

    // The input was not touched
    expect(full.rows).toHaveLength(MAX_ROWS);
    expect(full.archived).toBeNull();

    // Folding again adds to the archive instead of replacing it
    let again = folded;
    const later = [];
    for (let i = 0; i < 500; i += 1) {
      const row = i % 2 === 0
        ? request({ chapterId: 'c1' }, at(9, 0, 26))
        : decision({ chapterId: 'c1', chapterTitle: 'Luku 1', decision: 'accept_undone', charsAdded: 3 }, at(9, 0, 26));
      later.push(row);
      again = appendRow(again, row, START);
    }
    expect(again.archived.rows).toBe(1000);
    expect(again.rows).toHaveLength(MAX_ROWS + 1 - 500);
    expect(summarize(again)).toEqual(summarize({ ...full, rows: [...rows, extra, ...later] }));
  });
});

describe('summarize', () => {
  test('summarize counts accepted characters per chapter and per source and subtracts undone acceptances', () => {
    const log = build([
      request({ requests: 1 }),
      request({ runId: 'run-1' }),
      request({ runId: 'run-1' }),
      decision({ chapterId: 'c2', chapterTitle: 'Toinen luku', charsAdded: 100, count: 3, scope: 'group' }),
      decision({ chapterId: 'c1', chapterTitle: 'Ensimmäinen luku', charsAdded: 40 }),
      decision({ chapterId: 'c1', chapterTitle: 'Ensimmäinen luku', source: 'editor', charsAdded: 25, count: 2, scope: 'group', model: null, provider: null }),
      decision({ chapterId: 'c1', chapterTitle: 'Ensimmäinen luku', source: 'external-ai', charsAdded: 7 }),
      decision({ chapterId: 'c1', decision: 'rejected', count: 4, scope: 'group' }),
      decision({ chapterId: 'c1', chapterTitle: 'Ensimmäinen luku', decision: 'accept_undone', charsAdded: 40 }),
      decision({ chapterId: 'c1', chapterTitle: 'Ensimmäinen luku (uusi nimi)', charsAdded: 15 })
    ]);

    expect(summarize(log)).toEqual({
      startedAt: START,
      requests: 3,
      accepted: { count: 7, chars: 147 },
      rejected: { count: 4 },
      undone: { count: 1, chars: 40 },
      bySource: { faust: 4, editor: 2, 'external-ai': 1 },
      byChapter: [
        { chapterId: 'c2', chapterTitle: 'Toinen luku', chars: 100, faust: 100, editor: 0, 'external-ai': 0 },
        { chapterId: 'c1', chapterTitle: 'Ensimmäinen luku (uusi nimi)', chars: 47, faust: 15, editor: 25, 'external-ai': 7 }
      ]
    });
  });

  test('summarize never goes below zero', () => {
    // The acceptance was made before the log began: only its undo is in the log
    const log = build([
      decision({ chapterId: 'c1', decision: 'accept_undone', charsAdded: 500, count: 3, scope: 'group' }),
      decision({ chapterId: 'c1', source: 'editor', charsAdded: 20, count: 1 }),
      decision({ chapterId: 'c2', decision: 'accept_undone', charsAdded: 10 })
    ]);
    const summary = summarize(log);

    // The count is the sum of the clamped sources: it describes the same acceptances as the characters
    expect(summary.accepted).toEqual({ count: 1, chars: 20 });
    expect(summary.bySource).toEqual({ faust: 0, editor: 1, 'external-ai': 0 });
    expect(summary.byChapter).toEqual([
      { chapterId: 'c1', chapterTitle: 'Ensimmäinen luku', chars: 20, faust: 0, editor: 20, 'external-ai': 0 }
    ]);
    expect(summary.undone).toEqual({ count: 4, chars: 510 });
  });

  test('summarize of a missing or empty log is all zeros', () => {
    for (const log of [undefined, null, createLog(START)]) {
      expect(summarize(log)).toMatchObject({
        requests: 0,
        accepted: { count: 0, chars: 0 },
        rejected: { count: 0 },
        undone: { count: 0, chars: 0 },
        bySource: { faust: 0, editor: 0, 'external-ai': 0 },
        byChapter: []
      });
    }
    expect(summarize(createLog(START)).startedAt).toBe(START);
  });

  test('a chapter whose only acceptance was undone is not listed, a deletion-only acceptance is', () => {
    const undone = build([
      decision({ chapterId: 'c1', charsAdded: 30 }),
      decision({ chapterId: 'c1', decision: 'accept_undone', charsAdded: 30 })
    ]);
    expect(summarize(undone).byChapter).toEqual([]);
    expect(summarize(undone).accepted).toEqual({ count: 0, chars: 0 });

    const deletion = build([decision({ chapterId: 'c1', charsAdded: 0, charsRemoved: 14 })]);
    expect(summarize(deletion).byChapter).toEqual([
      { chapterId: 'c1', chapterTitle: 'Ensimmäinen luku', chars: 0, faust: 0, editor: 0, 'external-ai': 0 }
    ]);
    expect(summarize(deletion).accepted).toEqual({ count: 1, chars: 0 });
  });
});

describe('exportText', () => {
  const now = new Date(2026, 10, 20, 14, 30);

  test('exportText: the fourth line is `Loki on ollut käytössä 16.11.2026 alkaen. Sitä aiempi tekoälyn käyttö ei näy tässä lokissa.`', () => {
    for (const log of [createLog(START), build([request(), decision()])]) {
      const lines = exportText(log, { projectTitle: 'Sateen kirja', now }).split('\n');
      expect(lines[0]).toBe('Tekoälyn käyttöloki');
      expect(lines[1]).toBe('Projekti: Sateen kirja');
      expect(lines[2]).toBe('Viety: 20.11.2026 klo 14.30');
      expect(lines[3]).toBe('Loki on ollut käytössä 16.11.2026 alkaen. Sitä aiempi tekoälyn käyttö ei näy tässä lokissa.');
      expect(lines[4]).toBe('');
    }
  });

  test('exportText prints the whole layout', () => {
    const log = build([
      request({ runId: 'run-1', tokensIn: 1200, tokensOut: 300, window: 4000 }, at(19, 2)),
      request({ runId: 'run-1', tokensIn: 800, tokensOut: 100, window: 4000 }, at(19, 3)),
      decision({ before: 'meni', after: 'lähti', charsAdded: 5, charsRemoved: 4, requestLogId: 'log-x' }, at(19, 4)),
      decision({ scope: 'group', count: 3, charsAdded: 40, charsRemoved: 12, snapshotId: 'snapshot-17', chapterId: 'c2', chapterTitle: 'Toinen luku' }, at(19, 5)),
      request({ action: 'proofread', actionLabel: '', instruction: '', outcome: 'no_suggestion', reason: 'missing_tag', tokensIn: null, tokensOut: null, window: undefined }, at(19, 6)),
      request({ action: '', actionLabel: '', instruction: '', outcome: 'cancelled', stopReason: 'cancelled', tokensIn: 10, tokensOut: null, window: undefined }, at(19, 7)),
      request({ actionLabel: 'Koepyyntö', instruction: '', outcome: 'error', reason: 'unreachable', stopReason: 'error', tokensIn: null, tokensOut: null, model: 'claude-test-model' }, at(19, 8)),
      decision({ decision: 'rejected', source: 'editor', action: 'paste-edits', actionLabel: 'Liitä muokkauksina', model: null, provider: null, scope: 'group', count: 2, charsAdded: 9, charsRemoved: 3 }, at(19, 9)),
      decision({ decision: 'accept_undone', before: 'meni', after: 'lähti', charsAdded: 5, charsRemoved: 4 }, at(19, 10))
    ]);

    const text = exportText(log, { projectTitle: 'Sateen kirja', now, chapterTitles: { c1: 'Ensimmäinen luku', c2: 'Toinen luku' } });

    expect(text).toBe([
      'Tekoälyn käyttöloki',
      'Projekti: Sateen kirja',
      'Viety: 20.11.2026 klo 14.30',
      'Loki on ollut käytössä 16.11.2026 alkaen. Sitä aiempi tekoälyn käyttö ei näy tässä lokissa.',
      '',
      'Yhteenveto',
      'Pyyntöjä tekoälylle: 5',
      'Hyväksyttyjä ehdotuksia: 3 (40 merkkiä)',
      'Hylättyjä ehdotuksia: 2',
      'Kumottuja hyväksyntöjä: 1',
      '',
      'Hyväksytyt merkit luvuittain',
      'Toinen luku: 40 merkkiä (FAUSTin pyyntö 40, kustannustoimittaja 0, tekoäly muualla 0)',
      '',
      'Tapahtumat',
      '16.11.2026 klo 19.03 · Pyyntö · Tiivistä · malli glm-5.3-flash · valmis · 2000 → 400 tokenia · konteksti 30 % · 2 pyyntöä',
      '    ohje: ”Tiivistä tämä kappale.”',
      '16.11.2026 klo 19.04 · Hyväksytty · Ensimmäinen luku · FAUSTin pyyntö · Tiivistä · malli glm-5.3-flash · 1 ehdotus · +5 / −4 merkkiä',
      '    ennen: ”meni”',
      '    jälkeen: ”lähti”',
      '16.11.2026 klo 19.05 · Hyväksytty · Toinen luku · FAUSTin pyyntö · Tiivistä · malli glm-5.3-flash · 3 ehdotusta · +40 / −12 merkkiä · tilannekuva snapshot-17',
      '16.11.2026 klo 19.06 · Pyyntö · proofread · malli glm-5.3-flash · ei ehdotusta (vastaus ei ollut pyydetyssä muodossa)',
      '16.11.2026 klo 19.07 · Pyyntö · tekoälypyyntö · malli glm-5.3-flash · pysäytetty',
      '16.11.2026 klo 19.08 · Pyyntö · Koepyyntö · malli claude-test-model · virhe (ei yhteyttä)',
      '16.11.2026 klo 19.09 · Hylätty · Ensimmäinen luku · kustannustoimittaja · Liitä muokkauksina · 2 ehdotusta · +9 / −3 merkkiä',
      '16.11.2026 klo 19.10 · Hyväksyntä kumottu · Ensimmäinen luku · FAUSTin pyyntö · Tiivistä · malli glm-5.3-flash · 1 ehdotus · +5 / −4 merkkiä',
      '    ennen: ”meni”',
      '    jälkeen: ”lähti”',
      ''
    ].join('\n'));

    // The minus sign is U+2212, not a hyphen
    expect(text).toContain('/ \u22124 merkkiä');
    expect(text).not.toContain('/ -4');
  });

  test('exportText prints a request line with tokens and context percentage, and without them when they are null', () => {
    const withNumbers = exportText(build([request({ tokensIn: 12345, tokensOut: 678, window: 32000 })]), { now });
    expect(withNumbers).toContain(' · valmis · 12345 → 678 tokenia · konteksti 39 %\n');

    const without = exportText(build([request({ tokensIn: null, tokensOut: null })]), { now });
    expect(without).toContain('16.11.2026 klo 19.02 · Pyyntö · Tiivistä · malli glm-5.3-flash · valmis\n');
    expect(without).not.toContain('tokenia');
    expect(without).not.toContain('konteksti');

    // One number alone is not printed as a pair, but the share of the window is
    const half = exportText(build([request({ tokensIn: 3200, tokensOut: null, window: 32000 })]), { now });
    expect(half).not.toContain('tokenia');
    expect(half).toContain(' · valmis · konteksti 10 %\n');

    // One request is not counted aloud, and an empty instruction has no line
    expect(withNumbers).not.toContain('pyyntöä');
    expect(exportText(build([request({ instruction: '' })]), { now })).not.toContain('ohje:');
  });

  test('exportText prints the three sources as `FAUSTin pyyntö`, `kustannustoimittaja`, `tekoäly muualla`', () => {
    const log = build([
      decision({ source: 'faust', charsAdded: 10 }, at(19, 3)),
      decision({ source: 'editor', model: null, provider: null, action: 'paste-edits', actionLabel: 'Liitä muokkauksina', charsAdded: 20 }, at(19, 4)),
      decision({ source: 'external-ai', model: null, provider: null, action: 'paste-edits', actionLabel: 'Liitä muokkauksina', charsAdded: 30 }, at(19, 5))
    ]);
    const text = exportText(log, { now });

    expect(text).toContain('Ensimmäinen luku: 60 merkkiä (FAUSTin pyyntö 10, kustannustoimittaja 20, tekoäly muualla 30)\n');
    expect(text).toContain('klo 19.03 · Hyväksytty · Ensimmäinen luku · FAUSTin pyyntö · Tiivistä · malli glm-5.3-flash · 1 ehdotus');
    expect(text).toContain('klo 19.04 · Hyväksytty · Ensimmäinen luku · kustannustoimittaja · Liitä muokkauksina · 1 ehdotus');
    expect(text).toContain('klo 19.05 · Hyväksytty · Ensimmäinen luku · tekoäly muualla · Liitä muokkauksina · 1 ehdotus');
  });

  test('exportText leaves the action part out of a decision line when there is neither a label nor an id', () => {
    const text = exportText(build([decision({ action: '', actionLabel: '', model: null, source: 'editor' })]), { now });
    expect(text).toContain('klo 19.03 · Hyväksytty · Ensimmäinen luku · kustannustoimittaja · 1 ehdotus · +12 / −20 merkkiä\n');
  });

  test('exportText prints before and after texts unchanged: `”Hän meni Åboon – eikä palannut.”`, a dialogue dash, `[TODO: …]` and `<u>…</u>`', () => {
    const before = '”Hän meni Åboon – eikä palannut.” [TODO: tarkista vuosi] <u>tärkeä</u>';
    const after = '– Hän meni Åboon – eikä palannut, äiti sanoi. [TODO: tarkista vuosi] <u>tärkeä</u>';
    const instruction = 'Muuta vuorosanaksi – älä koske ”sitaatteihin”';
    const log = build([
      request({ instruction }),
      decision({ before, after, instruction })
    ]);

    const text = exportText(log, { now });

    expect(text).toContain(`    ohje: ”${instruction}”\n`);
    expect(text).toContain(`    ennen: ”${before}”\n`);
    expect(text).toContain(`    jälkeen: ”${after}”\n`);
  });

  test('exportText leaves the before and after lines out when either is missing', () => {
    const group = exportText(build([decision({ scope: 'group', count: 5 })]), { now });
    expect(group).not.toContain('ennen:');
    expect(group).not.toContain('jälkeen:');

    const onlyAfter = exportText(build([decision({ before: undefined, after: 'lisäys' })]), { now });
    expect(onlyAfter).not.toContain('ennen:');
    expect(onlyAfter).not.toContain('jälkeen:');
  });

  test('exportText uses the current chapter title, then the stored one, then `(poistettu luku)`', () => {
    const log = build([
      decision({ chapterId: 'c1', chapterTitle: 'Vanha nimi', charsAdded: 10 }, at(19, 3)),
      decision({ chapterId: 'c2', chapterTitle: 'Tallennettu nimi', charsAdded: 20 }, at(19, 4)),
      decision({ chapterId: 'c3', chapterTitle: '', charsAdded: 30 }, at(19, 5))
    ]);
    const text = exportText(log, { now, chapterTitles: { c1: 'Nykyinen nimi' } });

    expect(text).toContain('Nykyinen nimi: 10 merkkiä');
    expect(text).toContain('Tallennettu nimi: 20 merkkiä');
    expect(text).toContain('(poistettu luku): 30 merkkiä');
    expect(text).toContain('klo 19.03 · Hyväksytty · Nykyinen nimi · ');
    expect(text).toContain('klo 19.04 · Hyväksytty · Tallennettu nimi · ');
    expect(text).toContain('klo 19.05 · Hyväksytty · (poistettu luku) · ');
    expect(text).not.toContain('Vanha nimi');
  });

  test('exportText on an empty log says `Lokissa ei ole vielä tapahtumia.` and `Ei hyväksyttyjä ehdotuksia.`', () => {
    const text = exportText(createLog(START), { projectTitle: 'Tyhjä', now });
    expect(text).toBe([
      'Tekoälyn käyttöloki',
      'Projekti: Tyhjä',
      'Viety: 20.11.2026 klo 14.30',
      'Loki on ollut käytössä 16.11.2026 alkaen. Sitä aiempi tekoälyn käyttö ei näy tässä lokissa.',
      '',
      'Yhteenveto',
      'Pyyntöjä tekoälylle: 0',
      'Hyväksyttyjä ehdotuksia: 0 (0 merkkiä)',
      'Hylättyjä ehdotuksia: 0',
      'Kumottuja hyväksyntöjä: 0',
      '',
      'Hyväksytyt merkit luvuittain',
      'Ei hyväksyttyjä ehdotuksia.',
      '',
      'Tapahtumat',
      'Lokissa ei ole vielä tapahtumia.',
      ''
    ].join('\n'));

    // A log with requests only has events but nothing accepted
    const requestsOnly = exportText(build([request()]), { now });
    expect(requestsOnly).toContain('Ei hyväksyttyjä ehdotuksia.\n');
    expect(requestsOnly).not.toContain('Lokissa ei ole vielä tapahtumia.');
  });

  test('exportText mentions the archive line when rows were folded', () => {
    let log = createLog(START);
    for (let i = 0; i < MAX_ROWS + 1; i += 1) {
      log = appendRow(log, decision({ charsAdded: 1 }, at(10, 0, 1 + Math.floor(i / 500))), START);
    }
    expect(log.archived.rows).toBe(500);

    const lines = exportText(log, { now }).split('\n');
    const events = lines.indexOf('Tapahtumat');
    expect(lines[events + 1]).toBe('Vanhemmat tapahtumat (500 kpl, 1.11.2026 asti) on tiivistetty yhteenvetoon.');
    expect(lines[events + 2]).toContain(' · Hyväksytty · ');
    // The totals still cover every row
    expect(lines).toContain(`Hyväksyttyjä ehdotuksia: ${MAX_ROWS + 1} (${MAX_ROWS + 1} merkkiä)`);

    expect(exportText(build([decision()]), { now })).not.toContain('Vanhemmat tapahtumat');
  });

  test('a redo row is printed as Hyväksytty (tehty uudelleen) and counted as accepted', () => {
    const log = build([
      decision({ charsAdded: 12 }, at(19, 3)),
      decision({ decision: 'accept_undone', charsAdded: 12 }, at(19, 4)),
      decision({ decision: 'accepted', redo: true, charsAdded: 12 }, at(19, 5))
    ]);

    const text = exportText(log, { now });
    expect(text).toContain('16.11.2026 klo 19.03 · Hyväksytty · Ensimmäinen luku');
    expect(text).toContain('16.11.2026 klo 19.04 · Hyväksyntä kumottu · Ensimmäinen luku');
    expect(text).toContain('16.11.2026 klo 19.05 · Hyväksytty (tehty uudelleen) · Ensimmäinen luku');

    const summary = summarize(log);
    expect(summary.accepted).toEqual({ count: 1, chars: 12 });
    expect(summary.undone).toEqual({ count: 1, chars: 12 });
    expect(summary.bySource.faust).toBe(1);
    expect(text).toContain('Hyväksyttyjä ehdotuksia: 1 (12 merkkiä)\n');

    // redo belongs to an acceptance only
    expect(exportText(build([decision({ decision: 'rejected', redo: true })]), { now })).toContain(' · Hylätty · ');
  });

  test('exportText prints numbers as plain digits and model names without the provider id', () => {
    const text = exportText(build([
      request({ tokensIn: 1234567, tokensOut: 20000, window: undefined }),
      decision({ charsAdded: 12345, charsRemoved: 6789, count: 1000, scope: 'group' })
    ]), { now });

    expect(text).toContain('1234567 → 20000 tokenia');
    expect(text).toContain('1000 ehdotusta · +12345 / −6789 merkkiä');
    expect(text).toContain('Hyväksyttyjä ehdotuksia: 1000 (12345 merkkiä)');
    expect(text).not.toContain('\u00a0');
    expect(text).toContain('malli glm-5.3-flash');
    expect(text).not.toContain('c91fb219');
  });

  test('exportText ends with exactly one line break', () => {
    for (const log of [createLog(START), build([request()]), build([request(), decision()]), undefined]) {
      const text = exportText(log, { now });
      expect(text.endsWith('\n')).toBe(true);
      expect(text.endsWith('\n\n')).toBe(false);
      expect(text).not.toContain('\r');
    }
    // Options may be left out altogether
    expect(exportText(createLog(START)).endsWith('tapahtumia.\n')).toBe(true);
  });
});


// Long-manuscript stage P10: what Liminal Engine read with its tools is a line of the request row
describe('reads of Liminal Engine (stage P10)', () => {
  const assistant = (fields, when) => request({ action: 'assistant', actionLabel: 'Liminal Engine', instruction: 'Mitä Pekka hukkasi kesällä?', runId: 'assistant-t4-1', ...fields }, when);

  test('a row without reads has no field; reads are kept as strings, cut to 200 characters and at most MAX_READS', () => {
    expect('reads' in request()).toBe(false);
    expect('reads' in request({ reads: [] })).toBe(false);
    expect(assistant({ reads: ['luku 2', '', 7, null, 'haku ”työhanskat”'] }).reads).toEqual(['luku 2', 'haku ”työhanskat”']);
    expect(assistant({ reads: ['ä'.repeat(250)] }).reads[0]).toBe('ä'.repeat(200) + '…');
    expect(assistant({ reads: Array.from({ length: MAX_READS + 5 }, (_, i) => `luku ${i + 1}`) }).reads).toHaveLength(MAX_READS);
  });

  test('the rounds of one question are one row: their reads stay together in the order they were sent', () => {
    const log = build([
      assistant({ reads: undefined }, at(19, 2)),
      assistant({ reads: ['haku ”työhanskat”'] }, at(19, 3)),
      assistant({ reads: ['luku 2, kohta ”Hän oli hukannut kesän aikana”'], tried: ['luku 3 (Ei tekoälylle)'] }, at(19, 4))
    ]);
    expect(log.rows).toHaveLength(1);
    expect(log.rows[0].requests).toBe(3);
    expect(log.rows[0].reads).toEqual(['haku ”työhanskat”', 'luku 2, kohta ”Hän oli hukannut kesän aikana”']);
    expect(log.rows[0].tried).toEqual(['luku 3 (Ei tekoälylle)']);
  });

  // Review C-06: what a tool could not read is never written as read
  test('what could not be read is its own field and its own line, `Liminal Engine yritti lukea: …`', () => {
    expect('tried' in assistant({ reads: ['luku 1'] })).toBe(false);
    expect(assistant({ tried: ['luku 9 (ei löytynyt)', '', 3] }).tried).toEqual(['luku 9 (ei löytynyt)']);
    const log = build([assistant({ reads: ['haku ”arkku”'] }, at(19, 2)), assistant({ tried: ['luku 3 (Ei tekoälylle)'], reads: ['luku 2'] }, at(19, 3))]);
    const text = exportText(log, { projectTitle: 'Testikirja', now: new Date(2026, 10, 16, 20, 0) });
    expect(text).toContain('    Liminal Engine luki: haku ”arkku”\n    Liminal Engine luki: luku 2\n    Liminal Engine yritti lukea: luku 3 (Ei tekoälylle)\n');
    expect(text).not.toMatch(/luki: luku 3/);
  });

  test('the exported text has one line `Liminal Engine luki: …` for each read, under the question', () => {
    const log = build([assistant({ reads: ['luku 7'] }, at(19, 2)), assistant({ reads: ['kirjaukset: ”Pekka”'] }, at(19, 3))]);
    const text = exportText(log, { projectTitle: 'Testikirja', now: new Date(2026, 10, 16, 20, 0) });
    expect(text).toContain('    ohje: ”Mitä Pekka hukkasi kesällä?”\n    Liminal Engine luki: luku 7\n    Liminal Engine luki: kirjaukset: ”Pekka”\n');
  });

  // Fix round 1 of P10, A-03: the row tells how the question ended, not how its last request did
  test('a run\'s end writes its outcome into the run\'s row: Tekoäly pois between rounds, the cap, a stop between rounds', () => {
    const rounds = [assistant({ reads: undefined }, at(19, 2)), assistant({ reads: ['luku 1'] }, at(19, 3))];
    const off = appendRow(build(rounds), runEndRow({ runId: 'assistant-t4-1', outcome: 'error', reason: 'ai_off' }, at(19, 4)), at(19, 4));
    expect(off.rows).toHaveLength(1);
    expect(off.rows[0]).toMatchObject({ requests: 2, reads: ['luku 1'], outcome: 'error', reason: 'ai_off' });
    const offText = exportText(off, { projectTitle: 'Testikirja', now: new Date(2026, 10, 16, 20, 0) });
    expect(offText).toContain('· virhe (Tekoäly pois -asetus päällä) · ');
    expect(offText).not.toContain('ai_off');
    expect(offText).not.toContain('· valmis · ');

    const capped = appendRow(build(rounds), runEndRow({ runId: 'assistant-t4-1', outcome: 'error', reason: 'round_cap' }), at(19, 4));
    expect(exportText(capped, { projectTitle: 'Testikirja', now: new Date(2026, 10, 16, 20, 0) })).toMatch(/· virhe \(kierrosraja täyttyi\) · .* · 2 pyyntöä\n/);
    const stopped = appendRow(build(rounds), runEndRow({ runId: 'assistant-t4-1', outcome: 'cancelled' }), at(19, 4));
    expect(stopped.rows[0]).toMatchObject({ outcome: 'cancelled', reason: null });

    // A decision logged after the run (a suggestion accepted) does not keep the end from its row
    const withDecision = appendRow(build([...rounds, decisionRow({ decision: 'accepted', count: 1, chars: 5, chapterId: 'c1', requestLogId: rounds[0].id })]), runEndRow({ runId: 'assistant-t4-1', outcome: 'cancelled' }), at(19, 5));
    expect(withDecision.rows[0].outcome).toBe('cancelled');
    expect(withDecision.rows[1].kind).toBe('decision');
  });

  test('a run\'s end is never a row of its own: without the run\'s row, or without a runId, nothing changes', () => {
    const log = build([request()]);
    expect(appendRow(log, runEndRow({ runId: 'muu', outcome: 'cancelled' }), at(19, 5)).rows).toEqual(log.rows);
    expect(appendRow(log, runEndRow({ outcome: 'cancelled' }), at(19, 5)).rows).toEqual(log.rows);
    expect(runEndRow({ runId: 'r', outcome: 'outo' }, at(19, 5))).toEqual({ kind: 'run_end', at: at(19, 5), runId: 'r', outcome: 'ok', reason: null });
    expect(summarize(appendRow(log, runEndRow({ runId: 'muu', outcome: 'error' }), at(19, 5))).requests).toBe(summarize(log).requests);
  });
});

// The P10 follow-up: the reason codes in words, and the newest requests as Projektin asetukset ▸ Tekoälyn käyttö lists them
describe('reasons in words and the newest requests (P10 follow-up)', () => {
  const assistant = (fields, when) => request({ action: 'assistant', actionLabel: 'Liminal Engine', instruction: 'Mitä Pekka hukkasi kesällä?', runId: 'assistant-t9', model: MODEL, ...fields }, when);
  const now = new Date(2026, 10, 16, 20, 0);

  test('every code the request layer, an edit and a run\'s end give has its words; nothing raw is printed', () => {
    const codes = [
      'no_key', 'auth', 'no_model', 'model_not_found', 'ai_off', 'protected', 'busy', 'invalid_request', 'duplicate_id', 'no_bridge',
      'unreachable', 'timeout', 'stream_error', 'too_long', 'system_rejected', 'bad_request', 'rate_limit', 'overloaded', 'unknown',
      'round_cap',
      'error', 'cancelled', 'refusal', 'reasoning_exhausted', 'max_tokens', 'stop_reason', 'empty', 'missing_tag', 'prompt_truncated',
      // Why a feature could not use an answer (the P11 follow-up 1, answerIssueRow); incomplete: Uusi hahmo's profile
      // without its name or a whole layer (the P11 follow-up 3)
      'unreadable', 'marked_protected', 'incomplete'
    ];
    for (const code of codes) {
      const label = reasonLabel(code);
      expect({ code, label: typeof label }).toEqual({ code, label: 'string' });
      expect(label).not.toContain('_');
      expect(label).not.toBe(code);
      expect(label.length).toBeLessThanOrEqual(40);
    }
    expect(Object.keys(REASON_LABELS).sort()).toEqual([...codes].sort());
    expect(reasonLabel('round_cap')).toBe('kierrosraja täyttyi');
    expect(reasonLabel('ai_off')).toBe('Tekoäly pois -asetus päällä');
    expect(reasonLabel('protected')).toBe('Ei tekoälylle -tekstiä, ei lähetetty');
    expect(reasonLabel('bad_request')).toBe('palvelin hylkäsi pyynnön');
    // An unknown code without its underscores (rule B.14); no reason is none
    expect(reasonLabel('http_502')).toBe('http 502');
    expect(reasonLabel(null)).toBe(null);
    expect(reasonLabel('')).toBe(null);
  });

  test('the export prints the words in brackets, also for an old row with a code this version does not know', () => {
    const log = build([
      assistant({ outcome: 'error', reason: 'protected', stopReason: 'error' }, at(19, 2)),
      request({ runId: 'r2', outcome: 'error', reason: 'timeout', stopReason: 'error' }, at(19, 3)),
      request({ runId: 'r3', outcome: 'no_suggestion', reason: 'max_tokens' }, at(19, 4)),
      request({ runId: 'r4', outcome: 'error', reason: 'http_502' }, at(19, 5))
    ]);
    const text = exportText(log, { projectTitle: 'Testikirja', now });
    expect(text).toContain('· virhe (Ei tekoälylle -tekstiä, ei lähetetty)');
    expect(text).toContain('· virhe (malli ei vastannut ajoissa)');
    expect(text).toContain('· ei ehdotusta (vastausraja täyttyi)');
    expect(text).toContain('· virhe (http 502)');
    expect(text).not.toMatch(/\((protected|timeout|max_tokens|http_502)\)/);
  });

  test('recentRequests: the newest request rows first, each with its outcome in words, its instruction and its read lines', () => {
    const rounds = [assistant({ reads: ['haku ”työhanskat”'] }, at(19, 2)), assistant({ reads: ['luku 2'], tried: ['luku 3 (Ei tekoälylle)'] }, at(19, 3))];
    const log = appendRow(build([
      request({ runId: 'r0', outcome: 'error', reason: 'unreachable', stopReason: 'error' }, at(18, 0)),
      decision({}, at(18, 30)),
      ...rounds
    ]), runEndRow({ runId: 'assistant-t9', outcome: 'error', reason: 'round_cap' }), at(19, 4));
    const recent = recentRequests(log);
    expect(recent.total).toBe(2);
    expect(recent.rows).toEqual([
      {
        id: rounds[0].id,
        head: '16.11.2026 klo 19.03 · Liminal Engine · malli glm-5.3-flash · virhe (kierrosraja täyttyi) · 2 pyyntöä',
        parts: ['16.11.2026 klo 19.03', 'Liminal Engine', 'malli glm-5.3-flash', 'virhe (kierrosraja täyttyi)', '2 pyyntöä'],
        instruction: 'Mitä Pekka hukkasi kesällä?',
        quoted: '”Mitä Pekka hukkasi kesällä?”',
        read: 'Liminal Engine luki: haku ”työhanskat” · luku 2',
        tried: 'Liminal Engine yritti lukea: luku 3 (Ei tekoälylle)'
      },
      {
        id: expect.any(String),
        head: '16.11.2026 klo 18.00 · Tiivistä · malli glm-5.3-flash · virhe (ei yhteyttä)',
        parts: ['16.11.2026 klo 18.00', 'Tiivistä', 'malli glm-5.3-flash', 'virhe (ei yhteyttä)'],
        instruction: 'Tiivistä tämä kappale.',
        quoted: '”Tiivistä tämä kappale.”',
        read: null,
        tried: null
      }
    ]);
    // At most `limit` rows; an old file without a log has none
    const many = build(Array.from({ length: 14 }, (_, i) => request({ runId: `m${i}` }, at(10, i))));
    expect(recentRequests(many).rows).toHaveLength(10);
    expect(recentRequests(many).total).toBe(14);
    expect(recentRequests(many, { limit: 3 }).rows.map(row => row.head.slice(0, 20))).toEqual(['16.11.2026 klo 10.13', '16.11.2026 klo 10.12', '16.11.2026 klo 10.11']);
    expect(recentRequests(undefined)).toEqual({ total: 0, rows: [] });
  });

  // The lead's close of the P10 follow-up, review A-03: an instruction that quotes a sentence ended in two marks in the
  // list; the export prints it unchanged
  test('recentRequests: marks inside an instruction become the inner ones (’…’) in the list, never in the export', () => {
    const ask = 'Lyhennä virke ”Pekka ei tiennyt, mitä sanoa.”';
    const log = build([request({ runId: 'q1', instruction: ask }, at(20, 0))]);
    const [row] = recentRequests(log).rows;
    expect(row.instruction).toBe(ask);
    expect(row.quoted).toBe('”Lyhennä virke ’Pekka ei tiennyt, mitä sanoa.’”');
    expect(exportText(log)).toContain(`    ohje: ”${ask}”`);
    expect(recentRequests(build([request({ runId: 'q2', instruction: '' }, at(20, 1))])).rows[0].quoted).toBe('');
  });

  // The lead's close, review C-08: a question that took the bad_request fallback and was answered is logged as answered
  test('a question whose first round failed with bad_request and whose resend answered ends as valmis', () => {
    const first = assistant({ outcome: 'error', reason: 'bad_request', stopReason: 'error' }, at(21, 0));
    const second = assistant({ reads: ['luku 2'] }, at(21, 1));
    const log = appendRow(build([first, second]), runEndRow({ runId: 'assistant-t9', outcome: 'ok' }), at(21, 2));
    const [row] = recentRequests(log).rows;
    expect(row.parts[3]).toBe('valmis');
    expect(row.read).toBe('Liminal Engine luki: luku 2');
    expect(exportText(log)).not.toContain('palvelin hylkäsi pyynnön');
  });
});
