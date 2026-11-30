/**
 * @jest-environment node
 */
const { createReviewController, createDefaultReviewController } = require('../../src/services/review/reviewController');
const { BUILTIN_CHECKS } = require('../../src/services/review/reviewChecks');
const { renderReviewRequest } = require('../../src/services/ai/reviewPass');
const { textFingerprint } = require('../../src/services/review/findings');
// The tree helpers the app writes a chapter with (app.js binds updateChapter of this module), so that a
// chapter under another chapter is found and written here as it is there
const { findChapter: findInTree, updateChapter: updateInTree } = require('../../src/services/project/chapterTimes');
const { chapterBadge, oldReview, hasQuickRun } = require('../../src/services/review/chapterReview');

// ---------------------------------------------------------------------------
// Stand-ins for the modules of other tasks: the text modules, the avoid-list
// matcher, the typography checker, the request layer and the context builder.
// The same shapes, with the rules these tests need.
// ---------------------------------------------------------------------------

function foldText(source) {
  let text = '';
  const starts = [];
  const ends = [];
  for (let i = 0; i < source.length; i++) {
    let ch = source[i];
    if (/\s/.test(ch)) {
      if (text.endsWith(' ')) {
        ends[ends.length - 1] = i + 1;
        continue;
      }
      ch = ' ';
    } else if ('"“”„«»'.includes(ch)) ch = '"';
    else if ('\'‘’'.includes(ch)) ch = '\'';
    else if ('-‐–—'.includes(ch)) ch = '-';
    else if (ch === '…') ch = '...';
    else ch = ch.toLowerCase();
    for (const folded of ch) {
      text += folded;
      starts.push(i);
      ends.push(i + 1);
    }
  }
  return { text, starts, ends };
}

// src/editor/locateQuote.js
function locateQuote(text, quote, options = {}) {
  const from = Number.isFinite(options.from) ? Math.max(0, options.from) : 0;
  const to = Number.isFinite(options.to) ? Math.min(text.length, options.to) : text.length;
  const scope = text.slice(from, Math.max(from, to));
  const wanted = String(quote || '').trim();
  if (!wanted || !scope) return null;

  const all = (hay, needle) => {
    const found = [];
    for (let at = hay.indexOf(needle); at !== -1; at = hay.indexOf(needle, at + 1)) found.push(at);
    return found;
  };
  const nearest = (found, near) => found.reduce(
    (best, at) => (Number.isFinite(near) && Math.abs(at - near) < Math.abs(best - near) ? at : best),
    found[0]
  );
  const near = Number.isFinite(options.near) ? options.near - from : NaN;

  const exact = all(scope, wanted);
  if (exact.length > 0) {
    const at = nearest(exact, near);
    return { from: from + at, to: from + at + wanted.length, method: 'exact', count: exact.length, coverage: 1 };
  }

  const folded = foldText(scope);
  const needle = foldText(wanted).text.trim();
  let nearFolded = NaN;
  if (Number.isFinite(near)) {
    nearFolded = folded.starts.findIndex(start => start >= near);
    if (nearFolded === -1) nearFolded = folded.text.length;
  }
  const pick = (found, length, method, coverage) => {
    const at = nearest(found, nearFolded);
    return { from: from + folded.starts[at], to: from + folded.ends[at + length - 1], method, count: found.length, coverage };
  };
  if (needle.length >= 2) {
    const found = all(folded.text, needle);
    if (found.length > 0) return pick(found, needle.length, 'normalized', 1);
  }
  const words = needle.split(' ');
  for (let k = words.length - 1; k >= 3; k--) {
    const prefix = words.slice(0, k).join(' ');
    if (prefix.length < 12) break;
    const found = all(folded.text, prefix);
    if (found.length > 0) return pick(found, prefix.length, 'prefix', prefix.length / needle.length);
  }
  return null;
}

// src/editor/blocks.js
function splitBlocks(text) {
  const blocks = [];
  let from = 0;
  for (const line of String(text).split('\n')) {
    const to = from + line.length;
    let kind = 'paragraph';
    let prefix = '';
    let match;
    if (!line.trim()) kind = 'blank';
    else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) kind = 'break';
    else if ((match = /^#{1,6}\s+/.exec(line))) {
      kind = 'heading';
      prefix = match[0];
    } else if ((match = /^>\s?/.exec(line))) {
      kind = 'quote';
      prefix = match[0];
    } else if ((match = /^\s*(?:[-*+]|\d+[.)])\s+/.exec(line))) {
      kind = 'list';
      prefix = match[0];
    }
    const empty = kind === 'blank' || kind === 'break';
    const rest = empty ? '' : line.slice(prefix.length);
    const body = rest.trim();
    const bodyFrom = empty ? from : from + prefix.length + (rest.length - rest.trimStart().length);
    blocks.push({ n: blocks.length + 1, from, to, kind, text: line, prefix: text.slice(from, bodyFrom), body, bodyFrom, bodyTo: bodyFrom + body.length });
    from = to + 1;
  }
  return blocks;
}

function proseLines(blocks, { quotes = false, from = 0, to = Infinity } = {}) {
  return blocks
    .filter(block => block.body && !(block.to < from || block.from > to))
    .filter(block => block.kind === 'paragraph' || block.kind === 'list' || (block.kind === 'quote' && quotes))
    .map(block => ({ n: block.n, from: block.bodyFrom, to: block.bodyTo, text: block.body, kind: block.kind }));
}

// src/editor/sentences.js
function splitSentences(text) {
  const out = [];
  let lineStart = 0;
  for (const line of String(text).split('\n')) {
    let start = -1;
    let i = 0;
    while (i < line.length) {
      if (start === -1) {
        if (/\s/.test(line[i])) {
          i++;
          continue;
        }
        start = i;
      }
      if (!'.!?…'.includes(line[i])) {
        i++;
        continue;
      }
      let end = i + 1;
      while (end < line.length && '.!?…”"’\')]'.includes(line[end])) end++;
      let next = end;
      while (next < line.length && /\s/.test(line[next])) next++;
      if (next >= line.length || (next > end && !/\p{Ll}/u.test(line[next]))) {
        out.push({ from: lineStart + start, to: lineStart + end, terminated: true });
        start = -1;
      }
      i = end;
    }
    if (start !== -1) out.push({ from: lineStart + start, to: lineStart + line.trimEnd().length, terminated: false });
    lineStart += line.length + 1;
  }
  return out;
}

// src/editor/wordDiff.js
function wordDiff(original, revised) {
  const tokens = (text) => text.match(/[\p{L}\p{N}'’]+|\s+|[^\p{L}\p{N}\s]/gu) || [];
  const a = tokens(original);
  const b = tokens(revised);
  const common = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      common[i][j] = a[i] === b[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
    }
  }
  const changes = [];
  let current = null;
  let pos = 0;
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      current = null;
      pos += a[i].length;
      i++;
      j++;
      continue;
    }
    if (!current) {
      current = { from: pos, to: pos, insert: '' };
      changes.push(current);
    }
    if (j < b.length && (i === a.length || common[i][j + 1] >= common[i + 1][j])) {
      current.insert += b[j];
      j++;
    } else {
      pos += a[i].length;
      current.to = pos;
      i++;
    }
  }
  return changes.map(change => ({ ...change, original: original.slice(change.from, change.to) }));
}

// src/services/ai/batchParagraphs.js
function batchParagraphs(lines, { max, maxLines = 40, lineOverhead = 8 }) {
  const batches = [];
  let current = null;
  const close = () => {
    if (current) batches.push(current);
    current = null;
  };
  for (const line of lines) {
    const cost = line.text.length + lineOverhead;
    if (cost > max) {
      close();
      batches.push({ index: batches.length, lines: [line], size: cost, oversize: true });
      continue;
    }
    if (current && (current.size + cost > max || current.lines.length >= maxLines)) close();
    if (!current) current = { index: batches.length, lines: [], size: 0, oversize: false };
    current.lines.push(line);
    current.size += cost;
  }
  close();
  return batches;
}

const text = { locateQuote, splitBlocks, proseLines, splitSentences, wordDiff, batchParagraphs };

// The avoid-list matcher behind the controller's wrapper (src/editor/termMatch.js): an item
// matches from the start of a word with any ending, an item in quotation marks only the word itself
function matchTerms(value, words) {
  const notes = Array.from(value.matchAll(/\[TODO:[^\]\n]*\]/g), match => [match.index, match.index + match[0].length]);
  const hits = [];
  for (const raw of words) {
    const exact = /^[”"].+[”"]$/.test(raw);
    const term = exact ? raw.slice(1, -1) : raw;
    const source = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${source}${exact ? '' : '[\\p{L}\\p{N}]*'}(?![\\p{L}\\p{N}])`, 'giu');
    for (const match of value.matchAll(pattern)) {
      const end = match.index + match[0].length;
      if (notes.some(([from, to]) => match.index < to && end > from)) continue;
      hits.push({ start: match.index, end, text: match[0], term });
    }
  }
  return hits.sort((a, b) => a.start - b.start);
}

const DASH_URL = 'https://kielitoimistonohjepankki.fi/ohje/ajatusviiva/';
const DASH_MESSAGE = 'Rivi alkaa yhdysmerkillä ja välillä, joten FAUST käsittelee sen luettelokohtana. Jos rivi on repliikki, sen alkuun kuuluu vuorosanaviiva (– ).';

// The typography checker (src/editor/typography.fi.js), as far as its one question goes
function checkTypography(value, { language = 'fi', lineStartDash = 'dialogue' } = {}) {
  if (language !== 'fi' || lineStartDash !== 'dialogue') return [];
  const findings = [];
  let offset = 0;
  for (const row of value.split('\n')) {
    const dash = /^[ \t]*-[ \t]+(?=\S)/.exec(row);
    if (dash) {
      const from = offset + dash[0].indexOf('-');
      const to = offset + dash[0].length;
      findings.push({
        id: `rivin-alun-viiva@${from}`, ruleId: 'rivin-alun-viiva', level: 'kysymys', from, to, quote: value.slice(from, to),
        message: DASH_MESSAGE, url: DASH_URL, fix: null, convert: { from, to, insert: '– ' }
      });
    }
    offset += row.length + 1;
  }
  return findings;
}

// The project's own setting, else a list in nonfiction and dialogue elsewhere
const effectiveLineStartDash = (project) => {
  const setting = project && project.typography ? project.typography.lineStartDash : null;
  if (setting === 'list' || setting === 'dialogue') return setting;
  return project && project.genre === 'nonfiction' ? 'list' : 'dialogue';
};

const NO_AI = 'Tämä luku on merkitty ”Ei tekoälylle”. Mitään ei lähetetä.';

// ---------------------------------------------------------------------------
// The harness: an in-memory project, a fake editor facade and a fake request layer
// ---------------------------------------------------------------------------

const check = (id) => BUILTIN_CHECKS.find(entry => entry.id === id);

const CHAPTER_1 = 'Aamu oli jotenkin harmaa. Hän vain katsoi merta.\n\nAika tuntui pysähtyvän. Lopuksi hän vain lähti kotiin.';
const CHAPTER_2 = 'Mökissä oli hiljaista. Antti vain istui.';

const FILLER_ANSWER = [
  'LAINAUS: Hän vain katsoi merta.',
  'HUOMIO: Vain on täytesana.',
  'EHDOTUS: Hän katsoi merta.',
  '',
  'LAINAUS: Lopuksi hän vain lähti kotiin.',
  'HUOMIO: Toinen vain.',
  'EHDOTUS: Lopuksi hän lähti kotiin.'
].join('\n');

function makeProject(extra = {}) {
  return {
    title: 'Järven kirja',
    genre: 'fiction',
    language: 'fi',
    keepNote: '',
    avoidWords: ['jotenkin', '”vain”'],
    review: { longSentenceWords: 30 },
    typography: { lineStartDash: null },
    structure: [
      { id: 'c1', title: 'Laituri', content: CHAPTER_1 },
      { id: 'c2', title: 'Mökki', content: CHAPTER_2 }
    ],
    ...extra
  };
}

const answer = (answerText, extra = {}) => ({
  ok: true,
  text: answerText,
  cancelled: false,
  truncated: false,
  refused: false,
  promptTruncated: false,
  sawThinking: false,
  error: null,
  model: 'c91f:deepseek-test',
  logId: 'log-1',
  ...extra
});
const failure = (code, message) => answer('', { ok: false, error: { code, message, status: null } });

// An answer that arrives when the test says so
function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { deferred: true, promise, resolve };
}

// One turn of the event loop: every promise of a finished run has settled after it
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

const payloadOf = (options) => /<teksti>\n([\s\S]*)\n<\/teksti>/.exec(options.messages[0].content)[1];

function setup(options = {}) {
  const store = {
    project: options.project || makeProject(),
    chapterId: options.chapterId || 'c1',
    liveText: undefined,
    selection: null,
    visible: true,
    aiOff: false
  };
  const counters = { notify: 0, updateChapter: 0, updateProject: 0 };
  const chapter = (id = store.chapterId) => findInTree(store.project.structure, id) || undefined;

  const editor = {
    selectionStart: 0,
    selectionEnd: 0,
    setSelectionRange: jest.fn(),
    scrollToPos: jest.fn(),
    focus: jest.fn(),
    suggestions: { pending: [], rejected: [] },
    getSuggestions: jest.fn(() => editor.suggestions)
  };

  // Answers are taken from the queue in order; a deferred one stays open until it is resolved or cancelled
  const queue = [];
  const handles = [];
  const ai = {
    request: jest.fn((request) => {
      const next = queue.shift();
      const handle = { id: `req-${handles.length + 1}`, cancel: jest.fn() };
      if (next && next.deferred) {
        handle.result = next.promise;
        handle.cancel = jest.fn(() => next.resolve(answer('', { cancelled: true })));
      } else {
        handle.result = Promise.resolve(typeof next === 'function' ? next(request) : next);
      }
      handles.push(handle);
      return handle;
    }),
    modelFor: jest.fn(() => 'c91f:deepseek-test'),
    modelLabel: (id) => String(id).split(':').pop()
  };

  const context = options.context === null ? null : {
    build: jest.fn(({ task, project, chapterId }) => {
      const target = findInTree(project.structure, chapterId);
      if (!target) return { system: '', messages: [], parts: [], blocked: 'no-chapter' };
      if (target.noAI) return { system: '', messages: [], parts: [], blocked: 'noAI' };
      const request = renderReviewRequest(task, task.payload, project.language);
      return {
        ...request,
        parts: [],
        blocked: null,
        overBudget: false,
        dropped: [],
        totalChars: request.system.length + request.messages[0].content.length,
        ...(options.built || {})
      };
    }),
    isBlocked: (project, chapterId) => !!(findInTree(project.structure, chapterId) || {}).noAI,
    noAIMessage: NO_AI,
    describeParts: (built) => ({ dropped: built.dropped && built.dropped.length > 0 ? 'Ei mahtunut: tiivistelmät' : '' })
  };

  const propose = jest.fn(() => ({ ok: true, groupId: 'g1', ids: ['s1', 's2'], skipped: [] }));
  const askConfirm = jest.fn(() => Promise.resolve(true));
  const ids = {};
  const controller = createReviewController({
    text,
    matchTerms,
    checkTypography,
    effectiveLineStartDash,
    ai,
    context,
    projectType: (project) => (project && project.genre === 'nonfiction' ? 'nonfiction' : 'fiction'),
    formatTime: (iso) => `<${iso.slice(11, 16)}>`,
    now: () => new Date('2026-11-16T17:02:00.000Z'),
    makeId: (prefix) => {
      ids[prefix] = (ids[prefix] || 0) + 1;
      return `${prefix}-${ids[prefix]}`;
    },
    ...(options.deps || {})
  });

  // One render of the app: the controller gets the state of this moment
  function render() {
    const open = chapter();
    controller.bind({
      project: store.project,
      activeChapterId: store.chapterId,
      liveText: store.liveText !== undefined ? store.liveText : (open ? open.content : ''),
      selection: store.selection,
      getEditor: () => editor,
      getProject: () => store.project,
      updateChapter: (chapterId, fn) => {
        counters.updateChapter += 1;
        store.project = { ...store.project, structure: updateInTree(store.project.structure, chapterId, fn) };
        // deferRender: the app has not rendered again yet (two clicks in one frame)
        if (!options.deferRender) render();
      },
      updateProject: (fn) => {
        counters.updateProject += 1;
        store.project = fn(store.project);
        render();
      },
      propose,
      askConfirm,
      visible: store.visible,
      aiOff: store.aiOff,
      notify: () => {
        counters.notify += 1;
      }
    });
  }

  const harness = {
    controller,
    store,
    counters,
    editor,
    ai,
    context,
    queue,
    handles,
    propose,
    askConfirm,
    chapter,
    render,
    view: () => controller.view(),
    // The author types: the open chapter gets a new text and the app renders
    type(next) {
      store.project = { ...store.project, structure: updateInTree(store.project.structure, store.chapterId, entry => ({ ...entry, content: next })) };
      render();
    },
    open(chapterId) {
      store.chapterId = chapterId;
      store.selection = null;
      render();
    },
    set(patch) {
      Object.assign(store, patch);
      render();
    },
    // Run the selected model check to its end with these answers
    async runWith(...answers) {
      queue.push(...answers);
      const started = controller.run();
      await settle();
      render();
      return started;
    },
    quotes: () => controller.view().findings.map(finding => finding.quote),
    byQuote: (quote) => controller.view().findings.find(finding => finding.quote === quote)
  };
  render();
  return harness;
}

// A harness with the filler check selected and its two findings stored
async function withFillerFindings(options) {
  const h = setup(options);
  h.controller.selectCheck(check('filler'));
  await h.runWith(answer(FILLER_ANSWER));
  return h;
}

// ---------------------------------------------------------------------------
// Local checks
// ---------------------------------------------------------------------------

describe('local checks', () => {
  test('the first view selects Vältettävät sanat when the project has avoid words, else Pitkät virkkeet', () => {
    expect(setup().view().check).toBe(check('avoid-words'));
    expect(setup({ project: makeProject({ avoidWords: [] }) }).view().check).toBe(check('long-sentences'));
    expect(setup({ project: makeProject({ avoidWords: ['', '  '] }) }).view().check.id).toBe('long-sentences');
    expect(setup({ project: makeProject({ avoidWords: undefined }) }).view().check.id).toBe('long-sentences');

    // The first view decides; a list that is emptied later does not change the selection
    const h = setup();
    expect(h.view().check.id).toBe('avoid-words');
    h.set({ project: { ...h.store.project, avoidWords: [] } });
    expect(h.view().check.id).toBe('avoid-words');
    expect(h.view().localMessage).toBe('Vältettävien sanojen lista on tyhjä. Lisää sanat projektin asetuksissa.');

    // A view before the first bind is empty, not an error
    const bare = createReviewController({ text, matchTerms, ai: { modelFor: () => '', modelLabel: () => '' }, context: null, projectType: () => 'fiction', formatTime: String });
    expect(bare.view()).toMatchObject({ chapterId: null, findings: [], hasText: false, running: null, modelName: '' });
  });

  test('a local check lists hits from the live text without a run', () => {
    const h = setup();
    const view = h.view();

    expect(view).toMatchObject({
      chapterId: 'c1',
      chapterTitle: 'Laituri',
      hasText: true,
      blocked: false,
      scope: 'chapter',
      scopeLocked: false,
      hasSelection: false,
      running: null,
      lastRun: null,
      localMessage: null,
      filter: { status: 'open', onlyCheck: true },
      selectedId: null,
      selectedBy: null,
      position: null,
      notice: null,
      note: '',
      longSentenceWords: 30,
      modelName: 'deepseek-test',
      modelStats: [],
      feedback: null
    });
    expect(h.quotes()).toEqual(['jotenkin', 'vain', 'vain']);
    expect(view.findings.map(finding => finding.from)).toEqual([CHAPTER_1.indexOf('jotenkin'), CHAPTER_1.indexOf('vain'), CHAPTER_1.lastIndexOf('vain')]);
    expect(view.findings[0]).toMatchObject({
      id: `avoid-words@${CHAPTER_1.indexOf('jotenkin')}`, checkId: 'avoid-words', checkLabel: 'Vältettävät sanat', kind: 'local',
      status: 'open', located: true, note: 'Vältettävä sana: jotenkin', data: { term: 'jotenkin' }, model: null
    });
    expect(view.counts).toEqual({ open: 3, done: 0, disagree: 0, invalid: 0, all: 3, unlocated: 0 });

    // No request, no write, no notification: the list is computed when it is read
    expect(h.ai.request).not.toHaveBeenCalled();
    expect(h.counters).toEqual({ notify: 0, updateChapter: 0, updateProject: 0 });
    // Two reads without a change in between are the same object
    expect(h.view()).toBe(view);

    // The other local checks, selected by hand
    h.controller.selectCheck(check('long-sentences'));
    expect(h.quotes()).toEqual([]);
    h.controller.setLongSentenceWords(3);
    expect(h.store.project.review.longSentenceWords).toBe(8);
    h.type(`${CHAPTER_1} Sitten hän käveli hitaasti pitkin rantaa kohti vanhaa punaista mökkiä.`);
    expect(h.view().findings.map(finding => finding.note)).toEqual(['Virkkeessä on 10 sanaa (raja 8).']);
    expect(h.view().longSentenceWords).toBe(8);
  });

  test('typing changes the list on the next view without notify', () => {
    const h = setup();
    expect(h.quotes()).toEqual(['jotenkin', 'vain', 'vain']);
    const before = { ...h.counters };

    h.type(`Jotenkin kaikki alkoi tästä. ${CHAPTER_1}`);
    expect(h.quotes()).toEqual(['Jotenkin', 'jotenkin', 'vain', 'vain']);
    // The hits moved with the text
    expect(h.view().findings[1].from).toBe(CHAPTER_1.indexOf('jotenkin') + 29);

    h.type('Aivan muuta tekstiä.');
    expect(h.quotes()).toEqual([]);
    expect(h.counters).toEqual(before);
    expect(h.chapter().findings).toBeUndefined();

    // The live text wins over the stored content when the two differ
    h.set({ liveText: 'Editorissa on jo vain tämä.' });
    expect(h.quotes()).toEqual(['vain']);
  });

  test('marking a local hit Eri mieltä stores it and the hit is not listed as open again', () => {
    const h = setup();
    const [, first] = h.view().findings;
    expect(first.quote).toBe('vain');

    expect(h.controller.setStatus(first.id, 'disagree')).toBe(true);
    expect(h.counters.updateChapter).toBe(1);
    expect(h.chapter().findings).toEqual([{
      ...first,
      id: 'f-1',
      status: 'disagree',
      statusAt: '2026-11-16T17:02:00.000Z',
      createdAt: '2026-11-16T17:02:00.000Z'
    }]);
    // The other hits of the same word are still open
    expect(h.view().findings.map(finding => [finding.quote, finding.from])).toEqual([
      ['jotenkin', CHAPTER_1.indexOf('jotenkin')],
      ['vain', CHAPTER_1.lastIndexOf('vain')]
    ]);
    expect(h.view().counts).toMatchObject({ open: 2, disagree: 1, all: 3 });

    h.controller.setFilter({ status: 'disagree' });
    expect(h.view().findings.map(finding => finding.id)).toEqual(['f-1']);
    h.controller.setFilter({ status: 'open' });

    // The decision follows its passage through edits and survives a reload of the file
    h.type(`Uusi alku. ${CHAPTER_1}`);
    expect(h.quotes()).toEqual(['jotenkin', 'vain']);
    expect(h.view().findings[1].from).toBe(CHAPTER_1.lastIndexOf('vain') + 11);
    const reloaded = setup({ project: JSON.parse(JSON.stringify(h.store.project)) });
    expect(reloaded.quotes()).toEqual(['jotenkin', 'vain']);
    expect(reloaded.view().counts).toMatchObject({ open: 2, disagree: 1 });

    // Virheellinen is not a status of a local hit
    const [other] = h.view().findings;
    expect(h.controller.setStatus(other.id, 'invalid')).toBe(false);
    expect(h.controller.setStatus('missing', 'done')).toBe(false);
    expect(h.counters.updateChapter).toBe(1);
  });

  test('two decisions on a fresh local hit before the next render store one finding with the last status', () => {
    const h = setup({ deferRender: true });
    const hit = h.view().findings[1];
    expect(h.controller.setStatus(hit.id, 'disagree')).toBe(true);
    expect(h.controller.setStatus(hit.id, 'done')).toBe(true);
    expect(h.chapter().findings.map(finding => [finding.id, finding.status, finding.from])).toEqual([['f-1', 'done', hit.from]]);

    h.render();
    h.controller.setFilter({ status: 'all' });
    expect(h.view().findings.filter(finding => finding.from === hit.from).map(finding => [finding.id, finding.status])).toEqual([['f-1', 'done']]);
  });

  test('setting a stored local finding back to Avoin removes it from the chapter', () => {
    const h = setup();
    const hit = h.view().findings[1];
    h.controller.setStatus(hit.id, 'done');
    expect(h.chapter().findings).toHaveLength(1);
    expect(h.chapter().findings[0]).toMatchObject({ id: 'f-1', status: 'done', kind: 'local' });
    expect(h.quotes()).toEqual(['jotenkin', 'vain']);

    h.controller.setFilter({ status: 'all' });
    expect(h.controller.setStatus('f-1', 'open')).toBe(true);
    expect(h.chapter().findings).toEqual([]);
    // The hit is back as a fresh one, with the id of its position
    h.controller.setFilter({ status: 'open' });
    expect(h.view().findings.map(finding => finding.id)).toEqual([
      `avoid-words@${CHAPTER_1.indexOf('jotenkin')}`, hit.id, `avoid-words@${CHAPTER_1.lastIndexOf('vain')}`
    ]);
  });

  test('open local findings are never written to the chapter', async () => {
    const h = setup();
    const stored = () => h.chapter().findings || [];
    const openLocal = () => stored().filter(finding => finding.kind === 'local' && finding.status === 'open');

    // Reading, selecting and deciding on one hit: only the decided one is stored
    h.controller.select(h.view().findings[0].id);
    h.controller.setStatus(h.view().findings[2].id, 'done');
    expect(stored().map(finding => [finding.kind, finding.status])).toEqual([['local', 'done']]);

    // A model run writes its findings next to it; the open hits of the local check stay in memory
    h.controller.selectCheck(check('filler'));
    await h.runWith(answer(FILLER_ANSWER));
    expect(stored().map(finding => [finding.kind, finding.status])).toEqual([['local', 'done'], ['model', 'open'], ['model', 'open']]);
    h.controller.setStatus(stored()[1].id, 'invalid');
    expect(openLocal()).toEqual([]);

    // An open local finding left in an old file is dropped by the next write and never shown twice
    const old = { id: 'old-1', checkId: 'avoid-words', checkLabel: 'Vältettävät sanat', kind: 'local', quote: 'jotenkin', from: 9, to: 17, status: 'open' };
    const legacy = setup({ project: makeProject({ structure: [{ id: 'c1', title: 'Laituri', content: CHAPTER_1, findings: [old] }] }) });
    expect(legacy.quotes()).toEqual(['jotenkin', 'vain', 'vain']);
    legacy.controller.setStatus(legacy.view().findings[1].id, 'disagree');
    expect(legacy.chapter().findings.map(finding => finding.id)).toEqual(['f-1']);
  });

  test('typography questions follow the project\'s line-start setting', () => {
    const content = 'Alku.\n- Tuletko sinä jo?\n- Tulen.\nLoppu.';
    const project = (extra) => makeProject({ structure: [{ id: 'c1', title: 'Laituri', content }], ...extra });

    const fiction = setup({ project: project() });
    fiction.controller.selectCheck(check('typography-questions'));
    expect(fiction.quotes()).toEqual(['- Tuletko sinä jo?', '- Tulen.']);
    expect(fiction.view().localMessage).toBeNull();

    // In a project whose line-start dash is a list nobody asks
    for (const extra of [{ typography: { lineStartDash: 'list' } }, { genre: 'nonfiction' }]) {
      const listed = setup({ project: project(extra) });
      listed.controller.selectCheck(check('typography-questions'));
      expect(listed.quotes()).toEqual([]);
      expect(listed.view().localMessage).toBe('Projektin asetuksissa rivin alun viiva on luettelo, joten kysyttävää ei ole.');
    }
    // Without the setting's reader the lines are taken as dialogue
    const plain = setup({ project: project({ genre: 'nonfiction' }), deps: { effectiveLineStartDash: undefined } });
    plain.controller.selectCheck(check('typography-questions'));
    expect(plain.quotes()).toHaveLength(2);

    const english = setup({ project: project({ language: 'en' }) });
    english.controller.selectCheck(check('typography-questions'));
    expect(english.view().localMessage).toBe('Typografian tarkistus on tehty suomenkieliselle tekstille.');
  });

  // I-08 review fixes (live-6): a local hit's id holds its place, so typing above it gives it a new
  // id; the author's selection stays on the same hit
  test('the selected hit of a local check stays selected when text is typed above it', () => {
    const h = setup();
    const second = h.view().findings[1];
    h.controller.select(second.id);
    expect(h.view().position).toEqual({ index: 2, total: 3 });

    h.type(`Yö. ${CHAPTER_1}`);
    const view = h.view();
    expect(view.findings[1].id).toBe(`avoid-words@${second.from + 4}`);
    expect(view.selectedId).toBe(view.findings[1].id);
    expect(view.position).toEqual({ index: 2, total: 3 });
    expect(h.controller.highlightProps().activeId).toBe(view.findings[1].id);

    // Typing after it changes nothing; a deletion above it moves it back
    h.type(`Yö. ${CHAPTER_1} Loppu.`);
    expect(h.view().selectedId).toBe(view.findings[1].id);
    h.type(`${CHAPTER_1} Loppu.`);
    expect(h.view().selectedId).toBe(second.id);

    // A hit that is gone (vaino is not on the list) leaves nothing selected in the list
    h.type(CHAPTER_1.replace('vain katsoi', 'vaino katsoi'));
    expect(h.view().findings.some(finding => finding.id === h.view().selectedId)).toBe(false);
    expect(h.view().position).toBeNull();
  });

  // I-08 review fixes (conformance-2): leaving the Raja field without a change is no change of the project
  test('setLongSentenceWords writes only a limit that differs from the project\'s', () => {
    const h = setup();
    h.controller.selectCheck(check('long-sentences'));
    h.controller.setLongSentenceWords(30);
    h.controller.setLongSentenceWords('30');
    expect(h.counters.updateProject).toBe(0);

    h.controller.setLongSentenceWords(12);
    expect(h.counters.updateProject).toBe(1);
    expect(h.store.project.review.longSentenceWords).toBe(12);
    // A value that clamps to the limit already set is no change either
    h.controller.setLongSentenceWords(8);
    h.controller.setLongSentenceWords(3);
    expect(h.counters.updateProject).toBe(2);
  });

  test('a local check with the scope Valinta lists the hits of the selection of this render', () => {
    const h = setup();
    h.controller.setScope('selection');
    // Without a selection the whole chapter is listed
    expect(h.quotes()).toHaveLength(3);
    expect(h.view().hasSelection).toBe(false);

    const from = CHAPTER_1.indexOf('Aika');
    h.set({ selection: { from, to: CHAPTER_1.length } });
    expect(h.view()).toMatchObject({ scope: 'selection', hasSelection: true });
    expect(h.view().findings.map(finding => finding.from)).toEqual([CHAPTER_1.lastIndexOf('vain')]);

    h.controller.setScope('chapter');
    expect(h.quotes()).toHaveLength(3);
    h.controller.setScope('book');
    expect(h.view().scope).toBe('chapter');
  });
});

// ---------------------------------------------------------------------------
// Model checks: run
// ---------------------------------------------------------------------------

describe('running a model check', () => {
  test('run is refused with a notice while another run is active', async () => {
    const h = setup();
    h.controller.selectCheck(check('filler'));
    const pending = deferred();
    h.queue.push(pending);

    expect(h.controller.run()).toBe(true);
    expect(h.view().running).toEqual({ here: true, chapterId: 'c1', chapterTitle: 'Laituri', checkLabel: 'Täytesanat', batch: 1, batches: 1, found: 0, startedAt: '2026-11-16T17:02:00.000Z' });

    const notified = h.counters.notify;
    expect(h.controller.run()).toBe(false);
    expect(h.view().notice).toBe('Edellinen tarkistus on vielä käynnissä.');
    expect(h.counters.notify).toBe(notified + 1);
    expect(h.ai.request).toHaveBeenCalledTimes(1);

    // Also for another check and from another chapter: one run at a time
    h.controller.selectCheck(check('cliche'));
    h.open('c2');
    expect(h.controller.run()).toBe(false);
    expect(h.view().notice).toBe('Edellinen tarkistus on vielä käynnissä.');
    h.controller.dismissNotice();
    expect(h.view().notice).toBeNull();

    pending.resolve(answer('EI HAVAINTOJA'));
    await settle();
    expect(h.view().running).toBeNull();
    // A new check can start at once
    h.queue.push(answer('EI HAVAINTOJA'));
    expect(h.controller.run()).toBe(true);
    await settle();
  });

  test('run is refused in a chapter marked Ei tekoälylle and sends nothing', async () => {
    const project = makeProject();
    project.structure[0].noAI = true;
    const h = setup({ project });
    h.controller.selectCheck(check('filler'));

    expect(h.view().blocked).toBe(true);
    expect(h.controller.run()).toBe(false);
    await settle();
    expect(h.view().notice).toBe(NO_AI);
    expect(h.ai.request).not.toHaveBeenCalled();
    expect(h.context.build).not.toHaveBeenCalled();
    expect(h.counters.updateChapter).toBe(0);
    expect(h.view().running).toBeNull();

    // The local checks still list their hits there
    h.controller.selectCheck(check('avoid-words'));
    expect(h.quotes()).toHaveLength(3);
    // and the preview says why nothing would be sent
    h.controller.selectCheck(check('filler'));
    expect(h.controller.preview()).toMatchObject({ batches: 0, payload: '', blocked: NO_AI });

    // Without a context builder the chapter's own flag is still obeyed
    const bare = setup({ project, context: null });
    bare.controller.selectCheck(check('filler'));
    expect(bare.controller.run()).toBe(false);
    expect(bare.view().notice).toBe(NO_AI);
    expect(bare.ai.request).not.toHaveBeenCalled();

    // The other chapter is free
    h.open('c2');
    expect(h.view().blocked).toBe(false);
  });

  test('run with scope Valinta reads the selection from the editor at that moment', async () => {
    const h = setup();
    h.controller.selectCheck(check('filler'));
    h.controller.setScope('selection');
    // The render knew another selection: the first paragraph
    h.set({ selection: { from: 0, to: 10 } });
    // Since then the author selected a few words of the second one
    const from = CHAPTER_1.indexOf('tuntui');
    h.editor.selectionStart = from + 6;
    h.editor.selectionEnd = from;

    h.queue.push(answer('LAINAUS: Lopuksi hän vain lähti kotiin.\nHUOMIO: Täytesana.\nEHDOTUS: Lopuksi hän lähti kotiin.'));
    expect(h.controller.run()).toBe(true);
    await settle();

    expect(h.ai.request).toHaveBeenCalledTimes(1);
    // Widened to the whole line; the first paragraph was not sent
    expect(payloadOf(h.ai.request.mock.calls[0][0])).toBe('Aika tuntui pysähtyvän. Lopuksi hän vain lähti kotiin.');
    expect(h.chapter().reviewRuns.filler).toMatchObject({ scope: 'selection', outcome: 'ok', found: 1 });
    expect(h.chapter().findings.map(finding => finding.quote)).toEqual(['Lopuksi hän vain lähti kotiin.']);
  });

  test('run with an empty selection gives the notice and sends nothing', async () => {
    const h = setup();
    h.controller.selectCheck(check('filler'));
    h.controller.setScope('selection');
    // The render still had a selection; the editor has only a caret now
    h.set({ selection: { from: 0, to: 10 } });
    h.editor.selectionStart = 12;
    h.editor.selectionEnd = 12;

    expect(h.controller.run()).toBe(false);
    await settle();
    expect(h.view().notice).toBe('Valitse ensin tekstiä tai vaihda laajuudeksi Luku.');
    expect(h.ai.request).not.toHaveBeenCalled();
    expect(h.counters.updateChapter).toBe(0);

    // An empty chapter has nothing to check either
    h.controller.setScope('chapter');
    h.type('  \n ');
    expect(h.controller.run()).toBe(false);
    expect(h.view().notice).toBe('Luvussa ei ole tekstiä.');
    expect(h.view().hasText).toBe(false);
    expect(h.ai.request).not.toHaveBeenCalled();
  });

  test('a finished run writes findings and the run record with one updateChapter call', async () => {
    const h = setup();
    h.controller.selectCheck(check('filler'));
    expect(h.view().lastRun).toEqual({ kind: 'none', lines: ['Tätä tarkistusta ei ole vielä ajettu tässä luvussa.'], outcome: null, failed: [], denied: [] });

    const projectAtStart = h.store.project;
    h.queue.push(answer(FILLER_ANSWER));
    expect(h.controller.run()).toBe(true);
    await settle();

    expect(h.counters.updateChapter).toBe(1);
    const first = CHAPTER_1.indexOf('Hän vain');
    const second = CHAPTER_1.indexOf('Lopuksi');
    expect(h.chapter().findings).toEqual([
      {
        id: 'f-1', checkId: 'filler', checkLabel: 'Täytesanat', kind: 'model',
        quote: 'Hän vain katsoi merta.', from: first, to: first + 22, located: true, approx: false,
        before: 'Aamu oli jotenkin harmaa. ', after: '\n\nAika tuntui pysähtyvän. Lopuks',
        note: 'Vain on täytesana.', suggestion: 'Hän katsoi merta.', ref: null, data: null,
        status: 'open', statusAt: null, createdAt: '2026-11-16T17:02:00.000Z',
        // The display name of the model, not its gateway id
        runId: 'r-1', model: 'deepseek-test', logId: 'log-1'
      },
      {
        id: 'f-2', checkId: 'filler', checkLabel: 'Täytesanat', kind: 'model',
        quote: 'Lopuksi hän vain lähti kotiin.', from: second, to: CHAPTER_1.length, located: true, approx: false,
        before: 'merta.\n\nAika tuntui pysähtyvän. ', after: '',
        note: 'Toinen vain.', suggestion: 'Lopuksi hän lähti kotiin.', ref: null, data: null,
        status: 'open', statusAt: null, createdAt: '2026-11-16T17:02:00.000Z',
        runId: 'r-1', model: 'deepseek-test', logId: 'log-1'
      }
    ]);
    expect(h.chapter().reviewRuns).toEqual({
      filler: {
        at: '2026-11-16T17:02:00.000Z', model: 'deepseek-test', scope: 'chapter', outcome: 'ok', batches: 1, failedBatches: 0,
        found: 2, unlocated: 0, suppressed: 0, message: null, dropped: null, fingerprint: textFingerprint(CHAPTER_1)
      }
    });

    h.render();
    const view = h.view();
    expect(view.running).toBeNull();
    expect(view.findings.map(finding => finding.id)).toEqual(['f-1', 'f-2']);
    expect(view.lastRun).toEqual({ kind: 'ok', lines: ['Tarkistettu <17:02>. 2 havaintoa.'], outcome: 'ok', failed: [], denied: [] });
    expect(view.modelStats).toEqual([{ model: 'deepseek-test', total: 2, invalid: 0 }]);

    // The request: role analysis, the builder's two strings, the answer budget and the log meta
    expect(h.ai.request).toHaveBeenCalledTimes(1);
    const sent = h.ai.request.mock.calls[0][0];
    // retryOnEmpty: the request layer's one resend when reasoning used the whole limit (I-08 review fixes)
    expect(Object.keys(sent).sort()).toEqual(['maxTokens', 'messages', 'meta', 'retryOnEmpty', 'role', 'system']);
    // maxTokens: the answer and the reasoning reserve (final pass T-065; was 1500); the builder gives no
    // room here, so the whole reserve. The batch is built with the same number
    expect(sent).toMatchObject({
      role: 'analysis',
      maxTokens: 11500,
      meta: { action: 'review', actionLabel: 'Tarkistus: Täytesanat', instruction: '', chapterId: 'c1', runId: 'r-1' }
    });
    expect(payloadOf(sent)).toBe(CHAPTER_1);
    const builderCall = h.context.build.mock.calls[1][0];
    expect(builderCall).toMatchObject({ chapterId: 'c1', text: CHAPTER_1, role: 'analysis', answerTokens: 11500, exclude: undefined, include: undefined });
    expect(builderCall.task).toMatchObject({ id: 'review', payload: CHAPTER_1, payloadTag: 'teksti', parts: ['style', 'brief'] });
    // The project as it was when the batch was built
    expect(builderCall.project).toBe(projectAtStart);
  });

  test('a second run replaces the open findings, keeps the decided ones and leaves a decided passage out', async () => {
    const h = await withFillerFindings();
    h.controller.setStatus('f-1', 'invalid');
    expect(h.counters.updateChapter).toBe(2);

    // The model reports the same two passages again, and a new one
    await h.runWith(answer(`${FILLER_ANSWER}\n\nLAINAUS: Aamu oli jotenkin harmaa.\nHUOMIO: Jotenkin on täytesana.\nEHDOTUS: Aamu oli harmaa.`));

    expect(h.chapter().findings.map(finding => [finding.id, finding.status, finding.quote])).toEqual([
      ['f-1', 'invalid', 'Hän vain katsoi merta.'],
      ['f-4', 'open', 'Lopuksi hän vain lähti kotiin.'],
      ['f-5', 'open', 'Aamu oli jotenkin harmaa.']
    ]);
    expect(h.chapter().reviewRuns.filler).toMatchObject({ outcome: 'ok', found: 2, suppressed: 1 });
    expect(h.view().lastRun.lines).toEqual(['Tarkistettu <17:02>. 2 havaintoa.', '1 aiemmin käsitelty havainto jätettiin pois.']);
    expect(h.view().modelStats).toEqual([{ model: 'deepseek-test', total: 3, invalid: 1 }]);
  });

  test('a failed run writes only the run record and leaves earlier findings alone', async () => {
    const h = await withFillerFindings();
    const before = h.chapter().findings;
    expect(before).toHaveLength(2);

    await h.runWith(failure('http_502', 'Yhdyskäytävä ei vastannut (502).'));

    expect(h.counters.updateChapter).toBe(2);
    // The very same array: not even rewritten
    expect(h.chapter().findings).toBe(before);
    expect(h.chapter().reviewRuns.filler).toMatchObject({
      outcome: 'failed', batches: 1, failedBatches: 1, found: 0, suppressed: 0, message: 'Yhdyskäytävä ei vastannut (502).'
    });

    const view = h.view();
    expect(view.findings.map(finding => finding.id)).toEqual(['f-1', 'f-2']);
    expect(view.lastRun).toEqual({
      kind: 'error',
      lines: ['Tarkistus epäonnistui <17:02>.', 'Yhdyskäytävä ei vastannut (502).'],
      outcome: 'failed',
      failed: [{ index: 0, message: 'Yhdyskäytävä ei vastannut (502).' }],
      denied: []
    });
    // A failure never reads as "no findings"
    expect(view.lastRun.lines.join(' ')).not.toContain('Ei havaintoja');

    // An answer that cannot be read is a failure too, and its beginning is kept for the author
    await h.runWith(answer('Teksti on oikein hyvää, en muuttaisi siinä mitään.'));
    expect(h.chapter().findings).toBe(before);
    expect(h.view().lastRun).toMatchObject({
      kind: 'error',
      failed: [{ index: 0, message: 'Mallin vastausta ei voitu tulkita. Se ei ollut pyydetyssä muodossa.', answer: 'Teksti on oikein hyvää, en muuttaisi siinä mitään.' }]
    });

    // The next good run clears the failure details
    await h.runWith(answer('EI HAVAINTOJA'));
    expect(h.view().lastRun).toEqual({ kind: 'ok', lines: ['Tarkistettu <17:02>. Ei havaintoja.'], outcome: 'ok', failed: [], denied: [] });
    expect(h.chapter().findings).toEqual([]);
  });

  test('a run finishes into its own chapter after the author moved to another one', async () => {
    const h = setup();
    h.controller.selectCheck(check('filler'));
    const pending = deferred();
    h.queue.push(pending);
    h.controller.run();

    h.open('c2');
    expect(h.view().running).toMatchObject({ here: false, chapterId: 'c1', chapterTitle: 'Laituri', checkLabel: 'Täytesanat' });
    expect(h.view().chapterId).toBe('c2');

    pending.resolve(answer(FILLER_ANSWER));
    await settle();

    expect(h.counters.updateChapter).toBe(1);
    expect(h.chapter('c1').findings.map(finding => finding.quote)).toEqual(['Hän vain katsoi merta.', 'Lopuksi hän vain lähti kotiin.']);
    expect(h.chapter('c1').reviewRuns.filler.outcome).toBe('ok');
    expect(h.chapter('c2').findings).toBeUndefined();
    expect(h.chapter('c2').reviewRuns).toBeUndefined();
    // The open chapter shows nothing of it
    expect(h.view().findings).toEqual([]);
    expect(h.view().running).toBeNull();
    h.open('c1');
    expect(h.view().findings).toHaveLength(2);
  });

  test('findings are re-anchored onto the text the chapter has when the run ends', async () => {
    const h = setup();
    h.controller.selectCheck(check('filler'));
    const pending = deferred();
    h.queue.push(pending);
    h.controller.run();

    // The author goes on writing while the model reads
    const edited = `Uusi alku. ${CHAPTER_1.replace('Lopuksi hän vain lähti kotiin.', 'Lopuksi hän käveli pois.')}`;
    h.type(edited);
    pending.resolve(answer(FILLER_ANSWER));
    await settle();

    const [first, second] = h.chapter().findings;
    expect(first).toMatchObject({ quote: 'Hän vain katsoi merta.', located: true, from: edited.indexOf('Hän vain') });
    expect(edited.slice(first.from, first.to)).toBe(first.quote);
    // 32 characters of the text as it is now
    expect(first.before).toBe('alku. Aamu oli jotenkin harmaa. ');
    expect(first.before).toBe(edited.slice(first.from - 32, first.from));
    // The passage that was rewritten meanwhile is kept, without a place
    expect(second).toMatchObject({ quote: 'Lopuksi hän vain lähti kotiin.', located: false, from: null, to: null });
    expect(h.chapter().reviewRuns.filler).toMatchObject({ found: 2, unlocated: 1, fingerprint: textFingerprint(CHAPTER_1) });

    // The record belongs to the text the model read, so the chapter counts as changed since
    h.render();
    expect(h.view().lastRun.lines).toEqual(['Tarkistettu <17:02>. 2 havaintoa. 1 ilman sijaintia.', 'Luku on muuttunut tarkistuksen jälkeen.']);
    expect(h.view().counts).toMatchObject({ open: 2, unlocated: 1 });
  });

  test('a stopped run keeps the findings of the batches that finished', async () => {
    const long = (start, word) => `${start} ${Array.from({ length: 110 }, (_unused, index) => `${word}${index}`).join(' ')}.`;
    const content = [long('Hän vain katsoi merta.', 'alku'), long('Aika tuntui pysähtyvän.', 'loppu')].join('\n\n');
    // A window so small that each paragraph is its own batch
    const h = setup({
      project: makeProject({ structure: [{ id: 'c1', title: 'Laituri', content }] }),
      built: { budgetTokens: 400, charsPerToken: 3 }
    });
    h.controller.selectCheck(check('filler'));
    const pending = deferred();
    h.queue.push(answer('LAINAUS: Hän vain katsoi merta.\nHUOMIO: Täytesana.\nEHDOTUS: Hän katsoi merta.'), pending);

    h.controller.run();
    await settle();
    expect(h.view().running).toMatchObject({ batch: 2, batches: 2, found: 1 });
    expect(h.ai.request).toHaveBeenCalledTimes(2);

    h.controller.stop();
    await settle();
    expect(h.handles[1].cancel).toHaveBeenCalledTimes(1);
    expect(h.chapter().findings.map(finding => finding.quote)).toEqual(['Hän vain katsoi merta.']);
    expect(h.chapter().reviewRuns.filler).toMatchObject({ outcome: 'stopped', batches: 2, found: 1 });
    h.render();
    expect(h.view().lastRun).toMatchObject({ kind: 'warn', lines: ['Tarkistus pysäytettiin <17:02>. Havaintoja voi puuttua.'] });
    expect(h.view().running).toBeNull();

    // Only the first batch was read: an open finding in the second part would have stayed
    // (the covered ranges, not the whole chapter, decide what a stopped run replaces)
    const kept = { ...h.chapter().findings[0], id: 'old-2', quote: 'Aika tuntui pysähtyvän.', from: content.indexOf('Aika'), to: content.indexOf('Aika') + 23 };
    h.set({ project: { ...h.store.project, structure: [{ ...h.chapter(), findings: [...h.chapter().findings, kept] }] } });
    const again = deferred();
    h.queue.push(answer('EI HAVAINTOJA'), again);
    h.controller.run();
    await settle();
    h.controller.stop();
    await settle();
    expect(h.chapter().findings.map(finding => finding.id)).toEqual(['old-2']);
  });

  test('the note of the project goes into the request and setNote writes project.keepNote', async () => {
    const h = setup();
    h.controller.selectCheck(check('dialogue'));

    h.controller.setNote(`Liisan repliikit ovat murretta.${'x'.repeat(1200)}`);
    expect(h.counters.updateProject).toBe(1);
    // One field of the project, shared with Kielenhuolto, at most 1 000 characters
    expect(h.store.project.keepNote).toHaveLength(1000);
    expect(h.store.project.review).toEqual({ longSentenceWords: 30 });
    h.controller.setNote('Liisan repliikit ovat murretta.');
    expect(h.store.project.keepNote).toBe('Liisan repliikit ovat murretta.');
    expect(h.view().note).toBe('Liisan repliikit ovat murretta.');
    h.controller.setNote(null);
    expect(h.store.project.keepNote).toBe('');
    h.controller.setNote('Liisan repliikit ovat murretta.');

    // The preview shows what a run would send, and sends nothing
    const preview = h.controller.preview();
    expect(preview).toMatchObject({ batches: 1, payload: CHAPTER_1, blocked: null });
    expect(preview.task.instruction.endsWith('\n\nTahallista: Liisan repliikit ovat murretta.')).toBe(true);
    expect(h.controller.preview()).toBe(preview);
    expect(h.ai.request).not.toHaveBeenCalled();

    await h.runWith(answer('EI HAVAINTOJA'));
    const content = h.ai.request.mock.calls[0][0].messages[0].content;
    expect(content.endsWith('Tahallista: Liisan repliikit ovat murretta.\n</ohje>')).toBe(true);

    // The choices of the "Mitä malli näkee" row go to the builder with the run
    h.queue.push(answer('EI HAVAINTOJA'));
    h.controller.run({ exclude: ['style'], include: ['cx-1'] });
    await settle();
    const last = h.context.build.mock.calls[h.context.build.mock.calls.length - 1][0];
    expect(last).toMatchObject({ exclude: ['style'], include: ['cx-1'] });

    // A local check has no preview
    h.controller.selectCheck(check('avoid-words'));
    expect(h.controller.preview()).toBeNull();
  });

  test('an own check runs like a built-in one and its instruction goes to the log meta', async () => {
    const own = {
      id: 'custom:pov', kind: 'model', types: ['fiction', 'nonfiction'], builtin: false, suggest: false, label: 'Näkökulma',
      instruction: 'Etsi kohdat, joissa näkökulma vaihtuu kesken kappaleen.', description: 'Etsi kohdat, joissa näkökulma vaihtuu kesken kappaleen.'
    };
    const h = setup();
    h.controller.selectCheck(own);
    await h.runWith(answer('LAINAUS: Aika tuntui pysähtyvän.\nHUOMIO: Näkökulma vaihtuu.'));

    expect(h.ai.request.mock.calls[0][0].meta).toEqual({
      action: 'review', actionLabel: 'Tarkistus: Näkökulma', instruction: own.instruction, chapterId: 'c1', runId: 'r-1'
    });
    expect(h.chapter().findings[0]).toMatchObject({ checkId: 'custom:pov', checkLabel: 'Näkökulma', kind: 'model', suggestion: null });
    expect(h.chapter().reviewRuns['custom:pov'].outcome).toBe('ok');
    expect(h.view().findings).toHaveLength(1);
  });

  test('continuity without anything to compare with writes a blocked record and sends nothing', async () => {
    const h = setup();
    h.controller.selectCheck(check('continuity'));
    expect(h.controller.run()).toBe(true);
    await settle();

    expect(h.ai.request).not.toHaveBeenCalled();
    expect(h.chapter().reviewRuns.continuity).toMatchObject({
      outcome: 'blocked',
      message: 'Ei vertailtavaa: Tarinakansiossa ei ole tähän tekstiin liittyviä kohteita, eikä aiemmilla luvuilla ole tiivistelmiä tai vahvistettuja kirjauksia.'
    });
    h.render();
    // The panel tells a refusal from a failure by the outcome: no Yritä uudelleen for it
    expect(h.view().lastRun).toMatchObject({ kind: 'error', outcome: 'blocked', lines: [h.chapter().reviewRuns.continuity.message] });

    // A nonfiction project calls the folder by its other name
    const nonfiction = setup({ project: makeProject({ genre: 'nonfiction' }) });
    nonfiction.controller.selectCheck(check('continuity'));
    nonfiction.controller.run();
    await settle();
    expect(nonfiction.chapter().reviewRuns.continuity.message).toContain('Käsikirjoituksen kansiossa ei ole');
  });

  // I-08 review fixes (conformance-4, live-2, live-3): the panel knows before a run that Jatkuvuus
  // has nothing to compare with, and offers no Tarkista that would only be refused
  test('preview says Ei vertailtavaa for Jatkuvuus when no part has anything to compare with', () => {
    const h = setup();
    h.controller.selectCheck(check('continuity'));
    expect(h.controller.preview()).toMatchObject({
      batches: 1,
      blocked: 'Ei vertailtavaa: Tarinakansiossa ei ole tähän tekstiin liittyviä kohteita, eikä aiemmilla luvuilla ole tiivistelmiä tai vahvistettuja kirjauksia.'
    });
    expect(h.ai.request).not.toHaveBeenCalled();
    expect(h.counters.updateChapter).toBe(0);

    // An entry the text mentions: something to compare with, and nothing refused
    const withEntry = setup({
      built: { parts: [{ id: 'codexMentioned', state: 'sent', items: [{ key: 'codex:liisa', label: 'Liisa', text: 'Liisa: siniset silmät.' }] }] }
    });
    withEntry.controller.selectCheck(check('continuity'));
    expect(withEntry.controller.preview()).toMatchObject({ batches: 1, blocked: null });

    // Another check is never refused for this
    h.controller.selectCheck(check('filler'));
    expect(h.controller.preview().blocked).toBeNull();
    // A nonfiction project names its folder
    const nonfiction = setup({ project: makeProject({ genre: 'nonfiction' }) });
    nonfiction.controller.selectCheck(check('continuity'));
    expect(nonfiction.controller.preview().blocked).toContain('Käsikirjoituksen kansiossa ei ole');
  });

  // I-08 review fixes (live-1): a reasoning model that spends the whole limit before its first word
  // gets one resend with a doubled limit from the request layer (CLIENT_CONSTANTS.RETRY_ON_REASONING_EXHAUSTED)
  test('a model check asks the request layer for its one resend when reasoning used the whole limit', async () => {
    const h = setup();
    h.controller.selectCheck(check('filler'));
    await h.runWith(answer(FILLER_ANSWER));
    // maxTokens with the reasoning reserve (final pass T-065; was 1500)
    expect(h.ai.request.mock.calls[0][0]).toMatchObject({ role: 'analysis', maxTokens: 11500, retryOnEmpty: true });
  });

  // Final pass T-065: the default model needed 8 978 tokens on a full batch; 1 500 + Päättelyvara cut it
  test('a model check sends its answer and the reasoning reserve, and the preview row counts with the same numbers (T-065)', async () => {
    // About what a 32 000-token window leaves for the prompt
    const roomy = setup({ built: { budgetTokens: 25000, charsPerToken: 2.43 } });
    roomy.controller.selectCheck(check('filler'));
    expect(roomy.controller.preview().task.answerTokens).toBe(11500);
    await roomy.runWith(answer(FILLER_ANSWER));
    expect(roomy.ai.request.mock.calls[0][0].maxTokens).toBe(11500);
    expect(roomy.context.build.mock.calls.slice(-1)[0][0].answerTokens).toBe(11500);

    // A small window keeps room for the text: half of its room
    const small = setup({ built: { budgetTokens: 4000, charsPerToken: 3 } });
    small.controller.selectCheck(check('cliche'));
    await small.runWith(answer('EI HAVAINTOJA'));
    expect(small.ai.request.mock.calls[0][0].maxTokens).toBe(3500);
    expect(small.view().lastRun.lines).toEqual(['Tarkistettu <17:02>. Ei havaintoja.']);
  });

  // Final pass T-069 (I-08 For the lead 6): the cut answer's message repeated the run line's sentence
  test('a run with a cut answer says Havaintoja voi puuttua. once and keeps the cut part\'s complete findings (T-069)', async () => {
    const long = (start, word) => `${start} ${Array.from({ length: 110 }, (_unused, index) => `${word}${index}`).join(' ')}.`;
    const content = [long('Hän vain katsoi merta.', 'alku'), long('Aika tuntui pysähtyvän.', 'loppu')].join('\n\n');
    const h = setup({
      project: makeProject({ structure: [{ id: 'c1', title: 'Laituri', content }] }),
      built: { budgetTokens: 400, charsPerToken: 3 }
    });
    h.controller.selectCheck(check('filler'));
    await h.runWith(
      answer('LAINAUS: Hän vain katsoi merta.\nHUOMIO: Täytesana.\nEHDOTUS: Hän katsoi merta.\n\nLAINAUS: alku1 alku2 al', { truncated: true }),
      answer('EI HAVAINTOJA')
    );

    expect(h.ai.request).toHaveBeenCalledTimes(2);
    expect(h.chapter().findings.map(finding => finding.quote)).toEqual(['Hän vain katsoi merta.']);
    expect(h.chapter().reviewRuns.filler).toMatchObject({ outcome: 'partial', batches: 2, failedBatches: 1, message: 'Vastaus katkesi kesken.' });
    const last = h.view().lastRun;
    expect(last).toMatchObject({
      kind: 'warn',
      outcome: 'partial',
      lines: ['Tarkistus jäi kesken <17:02>: 1 osa 2:stä epäonnistui. Havaintoja voi puuttua.', 'Vastaus katkesi kesken.'],
      failed: [{ index: 0, message: 'Vastaus katkesi kesken.' }]
    });
    expect(last.lines.join(' ').split('Havaintoja voi puuttua.')).toHaveLength(2);
  });

  // I-08 review fixes (live-5): a check of a deleted chapter is not left running
  test('a run whose chapter is deleted is cancelled at the next render', async () => {
    const h = setup();
    h.controller.selectCheck(check('filler'));
    const pending = deferred();
    h.queue.push(pending);
    expect(h.controller.run()).toBe(true);
    await settle();
    expect(h.view().running).toMatchObject({ chapterId: 'c1' });

    // Another chapter is open and the checked one is deleted
    h.open('c2');
    expect(h.handles[0].cancel).not.toHaveBeenCalled();
    h.set({ project: { ...h.store.project, structure: h.store.project.structure.filter(entry => entry.id !== 'c1') } });
    expect(h.handles[0].cancel).toHaveBeenCalledTimes(1);
    // Later renders do not cancel it again
    h.render();
    expect(h.handles[0].cancel).toHaveBeenCalledTimes(1);

    await settle();
    h.render();
    expect(h.view().running).toBeNull();
    // Nothing was written to the chapter that is left
    expect(h.chapter('c2').findings).toBeUndefined();
    expect(h.chapter('c2').reviewRuns).toBeUndefined();
    // A new check can start at once
    h.queue.push(answer('EI HAVAINTOJA'));
    expect(h.controller.run()).toBe(true);
  });

  test('without a context builder the plain layout is used', async () => {
    const h = setup({ context: null, project: makeProject({ language: 'en' }) });
    h.controller.selectCheck(check('cliche'));
    await h.runWith(answer('LAINAUS: Aika tuntui pysähtyvän.\nHUOMIO: Kulunut kuva.'));

    const sent = h.ai.request.mock.calls[0][0];
    expect(sent.system.split('\n')[1]).toBe('Write and answer in English.');
    expect(payloadOf(sent)).toBe(CHAPTER_1);
    expect(h.chapter().findings.map(finding => finding.quote)).toEqual(['Aika tuntui pysähtyvän.']);
  });
});

// ---------------------------------------------------------------------------
// Reading feedback
// ---------------------------------------------------------------------------

describe('reading feedback', () => {
  const FEEDBACK_ANSWER = [
    'LAINAUS: Lopuksi hän vain lähti kotiin.',
    'HUOMIO: Loppu jää ilmaan.',
    'VAKAVUUS: pieni',
    '',
    'LAINAUS: Aamu oli jotenkin harmaa.',
    'HUOMIO: Alku asettaa sävyn.',
    'VAKAVUUS: toimii',
    '',
    'LAINAUS: Aika tuntui pysähtyvän.',
    'HUOMIO: Kulunut kuva katkaisee lukemisen.',
    'VAKAVUUS: suuri',
    'EHDOTUS: Hetki venyi.',
    '',
    'LAINAUS: Hän vain katsoi merta.',
    'HUOMIO: Lukija ei tiedä miksi.',
    'VAKAVUUS: jokin muu'
  ].join('\n');

  test('while the reading feedback is selected the scope is the chapter and it is locked', async () => {
    const h = setup();
    h.controller.setScope('selection');
    h.set({ selection: { from: 0, to: 10 } });
    h.controller.selectCheck(check('reading-feedback'));

    expect(h.view()).toMatchObject({ scope: 'chapter', scopeLocked: true, feedback: { works: [], concerns: [] } });
    // The editor has a selection; the whole chapter is sent all the same
    h.editor.selectionStart = 0;
    h.editor.selectionEnd = 10;
    await h.runWith(answer(FEEDBACK_ANSWER));

    expect(h.ai.request).toHaveBeenCalledTimes(1);
    expect(payloadOf(h.ai.request.mock.calls[0][0])).toBe(CHAPTER_1);
    // Without reasoning since the P11 follow-up 1: the answer and the quiet reserve (12 000 with reasoning)
    expect(h.ai.request.mock.calls[0][0]).toMatchObject({ maxTokens: 3000, thinking: 'off', temperature: 0, meta: { actionLabel: 'Tarkistus: Lukupalaute', instruction: '' } });
    expect(h.chapter().reviewRuns['reading-feedback']).toMatchObject({ scope: 'chapter', outcome: 'ok', found: 4 });

    // With another check the author's own choice of scope is back
    h.controller.selectCheck(check('filler'));
    expect(h.view()).toMatchObject({ scope: 'selection', scopeLocked: false, feedback: null });
  });

  test('a reading-feedback finding stores its severity in data and has no suggestion', async () => {
    const h = setup();
    h.controller.selectCheck(check('reading-feedback'));
    await h.runWith(answer(FEEDBACK_ANSWER));

    expect(h.chapter().findings.map(finding => [finding.quote, finding.data, finding.suggestion])).toEqual([
      ['Lopuksi hän vain lähti kotiin.', { severity: 'low' }, null],
      ['Aamu oli jotenkin harmaa.', { severity: 'works' }, null],
      // An EHDOTUS that came although none was asked is not kept
      ['Aika tuntui pysähtyvän.', { severity: 'high' }, null],
      // A severity word that could not be read
      ['Hän vain katsoi merta.', { severity: null }, null]
    ]);
    expect(h.chapter().findings.every(finding => finding.kind === 'model' && finding.checkLabel === 'Lukupalaute')).toBe(true);

    // The panel's two groups: what works, then the concerns from suuri to pieni, the unreadable one last
    const view = h.view();
    expect(view.feedback.works.map(finding => finding.quote)).toEqual(['Aamu oli jotenkin harmaa.']);
    expect(view.feedback.concerns.map(finding => finding.quote)).toEqual(['Aika tuntui pysähtyvän.', 'Lopuksi hän vain lähti kotiin.', 'Hän vain katsoi merta.']);
    // The list itself stays in reading order, and nothing in the view is a number about the text
    expect(view.findings.map(finding => finding.from)).toEqual([...view.findings.map(finding => finding.from)].sort((a, b) => a - b));
    expect(Object.keys(view.feedback)).toEqual(['works', 'concerns', 'others']);
    expect(view.feedback.others).toEqual([]);

    // "Näytä ehdotus" has nothing to show for these
    expect(h.controller.showFix(view.findings[0].id)).toBe(false);
    expect(h.propose).not.toHaveBeenCalled();
    // The groups follow the filter: a concern marked Eri mieltä leaves the open list
    h.controller.setStatus(view.feedback.concerns[0].id, 'disagree');
    expect(h.view().feedback.concerns.map(finding => finding.quote)).toEqual(['Lopuksi hän vain lähti kotiin.', 'Hän vain katsoi merta.']);
  });

  // I-08 review fixes (conformance-3): with Vain valittu tarkistus off the other checks' findings are
  // not drawn as concerns (where they would also offer Näytä ehdotus)
  test('the reading feedback groups hold its own findings and the other checks\' findings follow', async () => {
    const h = await withFillerFindings();
    h.controller.selectCheck(check('reading-feedback'));
    await h.runWith(answer(FEEDBACK_ANSWER));
    h.controller.setFilter({ onlyCheck: false });

    const view = h.view();
    expect(view.feedback.works.map(finding => finding.checkId)).toEqual(['reading-feedback']);
    expect(view.feedback.concerns.map(finding => finding.checkId)).toEqual(['reading-feedback', 'reading-feedback', 'reading-feedback']);
    expect(view.feedback.others.map(finding => [finding.checkId, finding.quote])).toEqual([
      ['filler', 'Hän vain katsoi merta.'],
      ['filler', 'Lopuksi hän vain lähti kotiin.']
    ]);
    // Nothing is lost: the groups and the rest are the listed findings
    expect(view.feedback.works.length + view.feedback.concerns.length + view.feedback.others.length).toBe(view.findings.length);

    h.controller.setFilter({ onlyCheck: true });
    expect(h.view().feedback.others).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Selecting and highlighting
// ---------------------------------------------------------------------------

describe('selection and highlights', () => {
  test('select places the caret at the passage, scrolls to it and focuses the editor', async () => {
    const h = await withFillerFindings();
    const second = CHAPTER_1.indexOf('Lopuksi');
    const notified = h.counters.notify;

    h.controller.select('f-2');
    // A caret, not a selection: a key press cannot replace the passage
    expect(h.editor.setSelectionRange).toHaveBeenCalledTimes(1);
    expect(h.editor.setSelectionRange).toHaveBeenCalledWith(second, second);
    expect(h.editor.scrollToPos).toHaveBeenCalledWith(second);
    expect(h.editor.focus).toHaveBeenCalledTimes(1);
    expect(h.view()).toMatchObject({ selectedId: 'f-2', selectedBy: 'list', position: { index: 2, total: 2 } });
    expect(h.counters.notify).toBe(notified + 1);

    // The place is the one the passage has now
    h.type(`Uusi alku. ${CHAPTER_1}`);
    h.controller.select('f-1');
    expect(h.editor.setSelectionRange).toHaveBeenLastCalledWith(CHAPTER_1.indexOf('Hän vain') + 11, CHAPTER_1.indexOf('Hän vain') + 11);

    // The stepper: next and previous finding with a place, wrapping
    h.controller.step(1);
    expect(h.view().selectedId).toBe('f-2');
    h.controller.step(1);
    expect(h.view().selectedId).toBe('f-1');
    h.controller.step(-1);
    expect(h.view().selectedId).toBe('f-2');
    h.controller.step('previous');
    expect(h.view().selectedId).toBe('f-1');
    expect(h.editor.focus).toHaveBeenCalledTimes(6);

    // Another chapter: the selection does not carry over
    h.open('c2');
    expect(h.view()).toMatchObject({ selectedId: null, selectedBy: null, position: null });
    h.controller.step(1);
    expect(h.view().selectedId).toBeNull();
  });

  test('select of a finding without a place does not touch the editor', async () => {
    const h = setup();
    h.controller.selectCheck(check('filler'));
    await h.runWith(answer(`LAINAUS: Tätä virkettä ei ole luvussa lainkaan.\nHUOMIO: Malli keksi lainauksen.\n\n${FILLER_ANSWER}`));
    const lost = h.view().findings.find(finding => !finding.located);
    expect(lost).toMatchObject({ quote: 'Tätä virkettä ei ole luvussa lainkaan.', from: null });
    // Findings without a place come last and stay in the list
    expect(h.view().findings.map(finding => finding.located)).toEqual([true, true, false]);
    expect(h.view().counts).toMatchObject({ open: 3, unlocated: 1 });

    h.controller.select(lost.id);
    expect(h.editor.setSelectionRange).not.toHaveBeenCalled();
    expect(h.editor.scrollToPos).not.toHaveBeenCalled();
    expect(h.editor.focus).not.toHaveBeenCalled();
    expect(h.view()).toMatchObject({ selectedId: lost.id, selectedBy: 'list', position: { index: 3, total: 3 } });

    // The stepper passes over it
    h.controller.step(1);
    expect(h.view().selectedId).toBe(h.view().findings[0].id);
    h.controller.step(-1);
    expect(h.view().selectedId).toBe(h.view().findings[1].id);
    // It is never searched for elsewhere in the chapter, even when the same words appear there later
    h.type(`${CHAPTER_1} Tätä virkettä ei ole luvussa lainkaan.`);
    expect(h.view().findings.find(finding => finding.id === lost.id).located).toBe(false);
  });

  test('onFindingClick selects without scrolling the text', async () => {
    const h = await withFillerFindings();
    const notified = h.counters.notify;

    h.controller.onFindingClick('f-2');
    expect(h.view()).toMatchObject({ selectedId: 'f-2', selectedBy: 'editor', position: { index: 2, total: 2 } });
    expect(h.counters.notify).toBe(notified + 1);
    // The caret is already where the author clicked
    expect(h.editor.setSelectionRange).not.toHaveBeenCalled();
    expect(h.editor.scrollToPos).not.toHaveBeenCalled();
    expect(h.editor.focus).not.toHaveBeenCalled();
    expect(h.controller.highlightProps().activeId).toBe('f-2');
  });

  test('highlightProps is null when the tab is not visible', async () => {
    const h = await withFillerFindings();
    expect(h.controller.highlightProps()).toEqual({
      version: expect.any(Number),
      items: [
        { id: 'f-1', from: CHAPTER_1.indexOf('Hän vain'), to: CHAPTER_1.indexOf('Hän vain') + 22 },
        { id: 'f-2', from: CHAPTER_1.indexOf('Lopuksi'), to: CHAPTER_1.length }
      ],
      activeId: null
    });

    h.set({ visible: false });
    expect(h.controller.highlightProps()).toBeNull();
    h.set({ visible: true });
    expect(h.controller.highlightProps().items).toHaveLength(2);

    // Only open findings of the list are underlined
    h.controller.setStatus('f-1', 'done');
    expect(h.controller.highlightProps().items.map(item => item.id)).toEqual(['f-2']);
    // Local hits are underlined the same way
    h.controller.selectCheck(check('avoid-words'));
    expect(h.controller.highlightProps().items.map(item => [item.from, item.to])).toEqual([
      [CHAPTER_1.indexOf('jotenkin'), CHAPTER_1.indexOf('jotenkin') + 8],
      [CHAPTER_1.indexOf('vain'), CHAPTER_1.indexOf('vain') + 4],
      [CHAPTER_1.lastIndexOf('vain'), CHAPTER_1.lastIndexOf('vain') + 4]
    ]);
    // Before the first bind there is nothing to show
    expect(createReviewController({ text, matchTerms, ai: h.ai, context: null, projectType: () => 'fiction', formatTime: String }).highlightProps()).toBeNull();
  });

  test('highlightProps keeps its version while the author types and raises it on select, status and filter changes', async () => {
    const h = await withFillerFindings();
    const first = h.controller.highlightProps();
    const again = h.controller.highlightProps();
    // A new object on every call, the same version
    expect(again).not.toBe(first);
    expect(again).toEqual(first);

    // Typing after, between and in front of the findings: the editor moves its marks by itself
    h.type(`${CHAPTER_1} Ja vielä yksi virke.`);
    expect(h.controller.highlightProps().version).toBe(first.version);
    h.type(`Uusi alku. ${CHAPTER_1} Ja vielä yksi virke.`);
    const typed = h.controller.highlightProps();
    expect(typed.version).toBe(first.version);
    // The items handed out are those of the text of this render
    expect(typed.items[0].from).toBe(first.items[0].from + 11);

    let last = typed.version;
    const raised = () => {
      const version = h.controller.highlightProps().version;
      const grew = version > last;
      last = version;
      return grew;
    };
    h.controller.select('f-2');
    expect(raised()).toBe(true);
    h.controller.onFindingClick('f-1');
    expect(raised()).toBe(true);
    h.controller.setStatus('f-1', 'done');
    expect(raised()).toBe(true);
    h.controller.setFilter({ status: 'all' });
    expect(raised()).toBe(true);
    h.controller.setFilter({ onlyCheck: false });
    expect(raised()).toBe(true);
    h.controller.setScope('selection');
    expect(raised()).toBe(true);
    h.controller.selectCheck(check('cliche'));
    expect(raised()).toBe(true);
    h.controller.selectCheck(check('filler'));
    expect(raised()).toBe(true);
    expect(raised()).toBe(false);

    // An edit that takes a finding's passage away changes the set of marks
    h.type(h.chapter().content.replace('Lopuksi hän vain lähti kotiin.', 'Lopuksi hän jäi.'));
    expect(h.controller.highlightProps().items).toEqual([]);
    expect(raised()).toBe(true);
    // and the passage coming back changes it again
    h.type(`Uusi alku. ${CHAPTER_1}`);
    expect(raised()).toBe(true);
    expect(raised()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// "Näytä ehdotus"
// ---------------------------------------------------------------------------

describe('showing a fix', () => {
  test('showFix proposes the changes through propose with baseText and the model meta', async () => {
    const h = await withFillerFindings();
    const before = h.chapter();

    expect(h.controller.showFix('f-1')).toBe(true);
    expect(h.propose).toHaveBeenCalledTimes(1);
    const [chapterId, changes, options] = h.propose.mock.calls[0];
    expect(chapterId).toBe('c1');
    expect(changes).toEqual([{ from: CHAPTER_1.indexOf('vain '), to: CHAPTER_1.indexOf('katsoi'), insert: '', original: 'vain ' }]);
    // The offsets are those of the text named in the same call
    expect(options).toEqual({
      baseText: CHAPTER_1,
      meta: {
        source: 'faust',
        action: 'review-fix',
        actionLabel: 'Tarkistus: Täytesanat',
        instruction: '',
        provider: null,
        model: 'deepseek-test',
        requestLogId: 'log-1'
      }
    });
    expect(options.meta).not.toHaveProperty('requestId');

    // Nothing was written: the change is a pending suggestion, the finding is still open
    expect(h.chapter()).toBe(before);
    expect(h.view().findings[0].status).toBe('open');
    // The finding is selected and its passage shown
    expect(h.view()).toMatchObject({ selectedId: 'f-1', selectedBy: 'list', notice: null });
    expect(h.editor.scrollToPos).toHaveBeenCalledWith(CHAPTER_1.indexOf('Hän vain'));

    // With the typography module's helper the model's straight marks do not become changes
    const normalise = jest.fn((modelText) => modelText.replace(/"/g, '”'));
    const quoted = setup({
      project: makeProject({ structure: [{ id: 'c1', title: 'Laituri', content: 'Hän sanoi vain: ”Tule jo.”' }] }),
      deps: { normaliseModelText: normalise }
    });
    quoted.controller.selectCheck(check('filler'));
    await quoted.runWith(answer('LAINAUS: Hän sanoi vain: ”Tule jo.”\nHUOMIO: Täytesana.\nEHDOTUS: Hän sanoi: "Tule jo."'));
    expect(quoted.controller.showFix('f-1')).toBe(true);
    expect(normalise).toHaveBeenCalledWith('Hän sanoi: "Tule jo."', 'Hän sanoi vain: ”Tule jo.”');
    expect(quoted.propose.mock.calls[0][1]).toEqual([{ from: 9, to: 14, insert: '', original: ' vain' }]);
  });

  test('showFix of a typography question proposes – for - with source local', () => {
    const content = 'Alku.\n  - Tuletko sinä jo?\nLoppu.';
    const h = setup({ project: makeProject({ structure: [{ id: 'c1', title: 'Laituri', content }] }) });
    h.controller.selectCheck(check('typography-questions'));
    const [question] = h.view().findings;
    expect(question).toMatchObject({ quote: '  - Tuletko sinä jo?', kind: 'local', note: DASH_MESSAGE, data: { ruleId: 'rivin-alun-viiva', url: DASH_URL } });

    expect(h.controller.showFix(question.id)).toBe(true);
    const dash = content.indexOf('- Tuletko');
    expect(h.propose).toHaveBeenCalledWith('c1', [{ from: dash, to: dash + 2, insert: '– ', original: '- ' }], {
      baseText: content,
      meta: { source: 'local', action: 'typography', actionLabel: '', instruction: '', provider: null, model: null, requestLogId: null }
    });
    expect(h.counters.updateChapter).toBe(0);

    // A question that was decided earlier is stored with the offsets of that moment; the change
    // is taken from the line as it is now
    h.controller.setStatus(question.id, 'disagree');
    const moved = `Uusi rivi alkuun.\n${content}`;
    h.type(moved);
    h.controller.setFilter({ status: 'disagree' });
    expect(h.view().findings.map(finding => finding.id)).toEqual(['f-1']);
    expect(h.controller.showFix('f-1')).toBe(true);
    const movedDash = moved.indexOf('- Tuletko');
    expect(h.propose).toHaveBeenLastCalledWith('c1', [{ from: movedDash, to: movedDash + 2, insert: '– ', original: '- ' }], expect.objectContaining({ baseText: moved }));

    // The other local hits have nothing to propose
    const avoid = setup();
    expect(avoid.controller.showFix(avoid.view().findings[0].id)).toBe(false);
    expect(avoid.propose).not.toHaveBeenCalled();
    expect(avoid.view().notice).toBeNull();
  });

  test('showFix gives a notice and proposes nothing for a protected, approximate or changed passage', async () => {
    const content = 'Hän vain käveli <u>hitaasti</u> rantaa kohti. Hän oli ajanut mökille omalla autollaan jo edellisenä iltana. Lopuksi hän vain lähti kotiin. Sitten satoi.';
    const h = setup({ project: makeProject({ structure: [{ id: 'c1', title: 'Laituri', content }] }) });
    h.controller.selectCheck(check('filler'));
    await h.runWith(answer([
      // The suggestion rewrites across the opening tag
      'LAINAUS: Hän vain käveli hitaasti rantaa kohti.',
      'HUOMIO: Täytesana.',
      'EHDOTUS: Hän asteli rantaa kohti.',
      '',
      // The model wrote the name where the text has "Hän": found by its tail only
      'LAINAUS: Antti oli ajanut mökille omalla autollaan jo edellisenä iltana.',
      'HUOMIO: Pitkä.',
      'EHDOTUS: Antti oli ajanut mökille jo illalla.',
      '',
      'LAINAUS: Lopuksi hän vain lähti kotiin.',
      'HUOMIO: Täytesana.',
      'EHDOTUS: Lopuksi hän lähti kotiin.',
      '',
      // The same words with tags of the model's own
      'LAINAUS: Sitten satoi.',
      'HUOMIO: Lyhyt.',
      'EHDOTUS: <u>Sitten</u> satoi.'
    ].join('\n')));
    const [tagged, approximate, plain, same] = h.view().findings;
    expect(approximate).toMatchObject({ approx: true, modelQuote: 'Antti oli ajanut mökille omalla autollaan jo edellisenä iltana.' });

    const notices = [];
    const refused = (id) => {
      expect(h.controller.showFix(id)).toBe(false);
      notices.push(h.view().notice);
      h.controller.dismissNotice();
    };
    refused(tagged.id);
    refused(approximate.id);
    refused(same.id);
    // The author rewrites the third passage: its finding has no place any more
    h.type(content.replace('Lopuksi hän vain lähti kotiin.', 'Lopuksi hän käveli pois.'));
    refused(plain.id);
    // The suggestion layer refuses: something is already pending at that place
    h.type(content);
    h.propose.mockReturnValueOnce({ ok: false, groupId: null, ids: [], skipped: [{ index: 0, reason: 'conflict' }] });
    refused(plain.id);
    h.propose.mockReturnValueOnce({ ok: true, groupId: 'g9', ids: [], skipped: [{ index: 0, reason: 'target-changed' }] });
    refused(plain.id);

    expect(notices).toEqual([
      'Ehdotusta ei voi näyttää muutoksena, koska se osuisi muistutukseen tai alleviivaukseen. Tee muutos käsin.',
      'Sijainti on likimääräinen, joten ehdotusta ei voi näyttää muutoksena. Tee muutos käsin.',
      'Ehdotus ei muuta tekstiä.',
      'Ehdotusta ei voi näyttää, koska kohtaa ei löytynyt tekstistä.',
      'Ehdotusta ei voitu avata. Kohdassa on jo käsittelemätön ehdotus tai teksti on muuttunut.',
      'Ehdotusta ei voitu avata. Kohdassa on jo käsittelemätön ehdotus tai teksti on muuttunut.'
    ]);
    // Only the two calls that the suggestion layer itself refused
    expect(h.propose).toHaveBeenCalledTimes(2);
    expect(h.view().selectedId).toBeNull();
    expect(h.chapter().findings.every(finding => finding.status === 'open')).toBe(true);
    // A finding without a suggestion, or an unknown one: nothing happens and nothing is said
    expect(h.controller.showFix('missing')).toBe(false);
    expect(h.view().notice).toBeNull();
  });

  const pendingOf = (...ids) => ids.map(id => ({ id, groupId: 'g1', state: 'pending' }));

  test('reconcileFixes marks the finding Tehty when its suggestion group was accepted', async () => {
    const h = await withFillerFindings();
    h.controller.showFix('f-1');
    const writes = h.counters.updateChapter;

    // Both suggestions are still waiting: nothing changes
    h.editor.suggestions = { pending: pendingOf('s1', 's2'), rejected: [] };
    h.controller.reconcileFixes();
    expect(h.chapter().findings[0].status).toBe('open');
    // One accepted, one waiting: still open
    h.editor.suggestions = { pending: pendingOf('s2'), rejected: [] };
    h.controller.reconcileFixes();
    expect(h.counters.updateChapter).toBe(writes);

    // Accepted suggestions are in neither list
    h.editor.suggestions = { pending: [], rejected: [] };
    h.controller.reconcileFixes();
    expect(h.chapter().findings[0]).toMatchObject({ id: 'f-1', status: 'done', statusAt: '2026-11-16T17:02:00.000Z' });
    expect(h.chapter().findings[1].status).toBe('open');
    expect(h.counters.updateChapter).toBe(writes + 1);
    // Once is enough
    h.controller.reconcileFixes();
    expect(h.counters.updateChapter).toBe(writes + 1);

    // The app does not call it: every render schedules it in a microtask, never during the render
    const auto = await withFillerFindings();
    auto.controller.showFix('f-2');
    auto.editor.suggestions = { pending: [], rejected: [] };
    auto.render();
    expect(auto.chapter().findings[1].status).toBe('open');
    await Promise.resolve();
    expect(auto.chapter().findings[1].status).toBe('done');

    // Suggestions of another group do not count
    const other = await withFillerFindings();
    other.controller.showFix('f-1');
    other.editor.suggestions = { pending: [...pendingOf('s1', 's2'), { id: 's7', groupId: 'g7', state: 'pending' }], rejected: [] };
    other.controller.reconcileFixes();
    expect(other.chapter().findings[0].status).toBe('open');
    // In another chapter the open editor's snapshot says nothing about this fix
    other.open('c2');
    other.editor.suggestions = { pending: [], rejected: [] };
    other.controller.reconcileFixes();
    expect(other.chapter('c1').findings[0].status).toBe('open');
  });

  test('reconcileFixes puts it back to Avoin when the acceptance was undone', async () => {
    const h = await withFillerFindings();
    h.controller.showFix('f-1');
    h.editor.suggestions = { pending: [], rejected: [] };
    h.controller.reconcileFixes();
    expect(h.chapter().findings[0].status).toBe('done');

    // Undo: the text and the pending suggestions are back
    h.editor.suggestions = { pending: pendingOf('s1', 's2'), rejected: [] };
    h.controller.reconcileFixes();
    expect(h.chapter().findings[0].status).toBe('open');
    // Redo: accepted again
    h.editor.suggestions = { pending: [], rejected: [] };
    h.controller.reconcileFixes();
    expect(h.chapter().findings[0].status).toBe('done');

    // A status the author set by hand is not overruled: only the automatic Tehty is taken back
    const manual = await withFillerFindings();
    manual.controller.showFix('f-1');
    manual.controller.setStatus('f-1', 'done');
    manual.editor.suggestions = { pending: pendingOf('s1', 's2'), rejected: [] };
    manual.controller.reconcileFixes();
    expect(manual.chapter().findings[0].status).toBe('done');
    // and an automatic Tehty the author set back to Avoin stays open
    h.controller.setFilter({ status: 'all' });
    h.controller.setStatus('f-1', 'open');
    h.controller.reconcileFixes();
    expect(h.chapter().findings[0].status).toBe('open');
  });

  test('reconcileFixes leaves the finding open when the suggestion was rejected', async () => {
    const h = await withFillerFindings();
    h.controller.showFix('f-1');
    const writes = h.counters.updateChapter;

    h.editor.suggestions = { pending: [], rejected: [{ id: 's1', groupId: 'g1', state: 'rejected' }, { id: 's2', groupId: 'g1', state: 'rejected' }] };
    h.controller.reconcileFixes();
    expect(h.chapter().findings[0].status).toBe('open');
    expect(h.counters.updateChapter).toBe(writes);

    // The link is gone: whatever the snapshot says later, this finding is not touched
    h.editor.suggestions = { pending: [], rejected: [] };
    h.controller.reconcileFixes();
    expect(h.chapter().findings[0].status).toBe('open');
    expect(h.counters.updateChapter).toBe(writes);

    // One accepted and one rejected is an accepted fix
    const mixed = await withFillerFindings();
    mixed.controller.showFix('f-1');
    mixed.editor.suggestions = { pending: [], rejected: [{ id: 's2', groupId: 'g1', state: 'rejected' }] };
    mixed.controller.reconcileFixes();
    expect(mixed.chapter().findings[0].status).toBe('done');

    // An editor without the suggestion layer: nothing to read, nothing changes
    const bare = await withFillerFindings();
    bare.controller.showFix('f-1');
    bare.editor.getSuggestions = undefined;
    expect(() => bare.controller.reconcileFixes()).not.toThrow();
    expect(bare.chapter().findings[0].status).toBe('open');
  });
});

// ---------------------------------------------------------------------------
// The session
// ---------------------------------------------------------------------------

describe('the session', () => {
  test('aiOff moves the selection to a local check', async () => {
    const h = await withFillerFindings();
    h.controller.select('f-1');
    expect(h.view().check.id).toBe('filler');
    const notified = h.counters.notify;

    h.set({ aiOff: true });
    // Already in the view of the same render, without a notification of its own
    expect(h.view().check).toBe(check('avoid-words'));
    expect(h.view().check.kind).toBe('local');
    expect(h.view().selectedId).toBeNull();
    expect(h.counters.notify).toBe(notified);
    expect(h.quotes()).toEqual(['jotenkin', 'vain', 'vain']);
    // The stored model findings are still there for the "all checks" list
    h.controller.setFilter({ onlyCheck: false });
    expect(h.view().findings.map(finding => finding.kind)).toEqual(['local', 'model', 'local', 'model', 'local']);

    // A model check cannot be started while the switch is on
    h.controller.selectCheck(check('filler'));
    h.render();
    expect(h.view().check.kind).toBe('local');
    h.controller.selectCheck(check('filler'));
    expect(h.controller.run()).toBe(false);
    expect(h.view().notice).toBe('Tekoäly pois -asetus on päällä.');
    expect(h.ai.request).toHaveBeenCalledTimes(1);

    // A local check that was selected stays selected
    const local = setup();
    local.controller.selectCheck(check('long-sentences'));
    local.set({ aiOff: true });
    expect(local.view().check.id).toBe('long-sentences');
  });

  test('clearCheck asks first and removes the check\'s findings and run record', async () => {
    const h = await withFillerFindings();
    // A decided local finding and another check's record stay
    h.controller.selectCheck(check('avoid-words'));
    h.controller.setStatus(h.view().findings[0].id, 'disagree');
    h.controller.selectCheck(check('cliche'));
    await h.runWith(answer('LAINAUS: Aika tuntui pysähtyvän.\nHUOMIO: Kulunut kuva.'));
    h.controller.selectCheck(check('filler'));
    h.controller.setStatus('f-1', 'done');
    h.controller.select('f-2');
    expect(h.chapter().findings.map(finding => finding.checkId)).toEqual(['filler', 'filler', 'avoid-words', 'cliche']);

    // "Peruuta": nothing happens
    h.askConfirm.mockResolvedValueOnce(false);
    const writes = h.counters.updateChapter;
    await expect(h.controller.clearCheck()).resolves.toBe(false);
    expect(h.askConfirm).toHaveBeenCalledWith(
      'Tyhjennetäänkö havainnot?',
      'Tarkistuksen ”Täytesanat” kaikki havainnot tästä luvusta poistetaan, myös käsitellyt. Poistoa ei voi kumota.',
      'Tyhjennä havainnot',
      'Peruuta'
    );
    expect(h.counters.updateChapter).toBe(writes);
    expect(h.chapter().findings).toHaveLength(4);

    await expect(h.controller.clearCheck()).resolves.toBe(true);
    expect(h.counters.updateChapter).toBe(writes + 1);
    // Decided findings of the check go too; the other checks keep theirs
    expect(h.chapter().findings.map(finding => finding.checkId)).toEqual(['avoid-words', 'cliche']);
    expect(Object.keys(h.chapter().reviewRuns)).toEqual(['cliche']);
    expect(h.view()).toMatchObject({ findings: [], selectedId: null });
    expect(h.view().lastRun).toEqual({ kind: 'none', lines: ['Tätä tarkistusta ei ole vielä ajettu tässä luvussa.'], outcome: null, failed: [], denied: [] });
  });

  test('reset cancels a run and forgets the session', async () => {
    const h = await withFillerFindings();
    h.controller.setScope('selection');
    h.controller.setFilter({ status: 'all', onlyCheck: false });
    h.controller.select('f-1');
    h.controller.showFix('f-1');
    const pending = deferred();
    h.queue.push(pending);
    h.set({ selection: { from: 0, to: 30 } });
    h.editor.selectionStart = 0;
    h.editor.selectionEnd = 30;
    expect(h.controller.run()).toBe(true);
    expect(h.controller.run()).toBe(false);
    expect(h.view().notice).not.toBeNull();
    const versionBefore = h.controller.highlightProps().version;
    const writes = h.counters.updateChapter;

    h.controller.reset();
    expect(h.handles[h.handles.length - 1].cancel).toHaveBeenCalledTimes(1);

    // Another project opens: the same chapter id, another book
    const next = makeProject({ title: 'Toinen kirja', avoidWords: [] });
    h.set({ project: next, selection: null });
    expect(h.view()).toMatchObject({
      running: null,
      notice: null,
      scope: 'chapter',
      filter: { status: 'open', onlyCheck: true },
      selectedId: null,
      selectedBy: null
    });
    // The default check is chosen again, for the new project
    expect(h.view().check.id).toBe('long-sentences');
    expect(h.controller.highlightProps().version).toBeGreaterThan(versionBefore);

    // The cancelled run ends later: nothing of it reaches the new project
    await settle();
    expect(h.counters.updateChapter).toBe(writes);
    expect(h.chapter().findings).toBeUndefined();
    expect(h.chapter().reviewRuns).toBeUndefined();
    // The link from the old finding to its suggestion is gone as well
    h.editor.suggestions = { pending: [], rejected: [] };
    h.controller.reconcileFixes();
    expect(h.counters.updateChapter).toBe(writes);
    // A new run can start
    h.controller.selectCheck(check('filler'));
    h.queue.push(answer('EI HAVAINTOJA'));
    expect(h.controller.run()).toBe(true);
    await settle();
    expect(h.chapter().reviewRuns.filler.outcome).toBe('ok');
  });

  test('the filter and the counts follow the selected check', async () => {
    const h = await withFillerFindings();
    h.controller.setStatus('f-1', 'disagree');
    expect(h.view().counts).toEqual({ open: 1, done: 0, disagree: 1, invalid: 0, all: 2, unlocated: 0 });
    expect(h.view().findings.map(finding => finding.id)).toEqual(['f-2']);

    h.controller.setFilter({ status: 'all' });
    expect(h.view().findings.map(finding => finding.id)).toEqual(['f-1', 'f-2']);
    // Every check: the stored findings of all of them (open local hits belong to their own check's list)
    h.controller.selectCheck(check('cliche'));
    expect(h.view().findings).toEqual([]);
    h.controller.setFilter({ onlyCheck: false });
    expect(h.view().findings.map(finding => finding.id)).toEqual(['f-1', 'f-2']);
    expect(h.view().counts.all).toBe(2);
    // A value that is not a filter changes nothing
    h.controller.setFilter({ status: 'kaikki', onlyCheck: 'ehkä' });
    expect(h.view().filter).toEqual({ status: 'all', onlyCheck: false });
  });
});

// ---------------------------------------------------------------------------
// Long-manuscript stage P3: Pika-arvio and Analysoi luku run here
// ---------------------------------------------------------------------------

const QUICK_ANSWER = [
  'LAINAUS: Aamu oli jotenkin harmaa.',
  'HUOMIO: Jotenkin vesittää luvun ensimmäisen virkkeen.',
  '',
  'LAINAUS: Aika tuntui pysähtyvän.',
  'HUOMIO: Kulunut kielikuva juuri käännekohdassa.'
].join('\n');

describe('Pika-arvio: one check started from outside the panel (runCheck)', () => {
  test('it runs the check on the whole open chapter, without reasoning, and answers with what the run came to', async () => {
    const h = setup();
    // The panel shows another check and the scope Valinta: neither matters
    h.controller.selectCheck(check('cliche'));
    h.controller.setScope('selection');
    h.queue.push(answer(QUICK_ANSWER));

    const started = h.controller.runCheck(check('quick'));
    expect(started).toMatchObject({ ok: true, notice: null });
    expect(h.controller.isRunning()).toBe(true);
    // The picker shows the check that runs, so its progress and its findings are there too
    expect(h.view().check).toBe(check('quick'));
    expect(h.view().running).toEqual({ here: true, chapterId: 'c1', chapterTitle: 'Laituri', checkLabel: 'Pika-arvio', batch: 1, batches: 1, found: 0, startedAt: '2026-11-16T17:02:00.000Z' });

    const summary = await started.done;
    h.render();
    expect(summary).toEqual({
      checkId: 'quick',
      checkLabel: 'Pika-arvio',
      chapterId: 'c1',
      chapterTitle: 'Laituri',
      runId: 'r-1',
      outcome: 'ok',
      found: 2,
      unlocated: 0,
      suppressed: 0,
      message: null,
      reasons: []
    });
    expect(h.controller.isRunning()).toBe(false);

    // One request: the whole chapter, the role analysis, no reasoning
    expect(h.ai.request).toHaveBeenCalledTimes(1);
    const sent = h.ai.request.mock.calls[0][0];
    expect(payloadOf(sent)).toBe(CHAPTER_1);
    expect(sent).toMatchObject({ role: 'analysis', thinking: 'off', temperature: 0, retryOnEmpty: true });
    expect(sent.meta).toMatchObject({ action: 'review', actionLabel: 'Tarkistus: Pika-arvio', chapterId: 'c1' });
    expect(sent.system).toContain('- Enintään 3 havaintoa. Valitse tärkeimmät.');

    // The findings are the chapter's, each at its quote, and the run is recorded under the check's id
    expect(h.chapter().findings.map(finding => [finding.checkId, finding.checkLabel, finding.kind, finding.quote, finding.located])).toEqual([
      ['quick', 'Pika-arvio', 'model', 'Aamu oli jotenkin harmaa.', true],
      ['quick', 'Pika-arvio', 'model', 'Aika tuntui pysähtyvän.', true]
    ]);
    for (const finding of h.chapter().findings) expect(CHAPTER_1.slice(finding.from, finding.to)).toBe(finding.quote);
    expect(h.chapter().reviewRuns.quick).toMatchObject({ outcome: 'ok', scope: 'chapter', found: 2, unlocated: 0 });
    // Nothing else of the chapter was written: no score, no advice, no summary, and the text is as it was.
    // reviewRead: the lasting mark that the check has read the chapter (findings.js markRead)
    expect(Object.keys(h.chapter()).sort()).toEqual(['content', 'findings', 'id', 'reviewRead', 'reviewRuns', 'title']);
    expect(h.chapter().reviewRead).toEqual({ quick: '2026-11-16T17:02:00.000Z' });
    expect(h.chapter().content).toBe(CHAPTER_1);
  });

  test('EI HAVAINTOJA is a finished run with no findings', async () => {
    const h = setup();
    h.queue.push(answer('EI HAVAINTOJA'));
    const summary = await h.controller.runCheck(check('quick')).done;
    h.render();
    expect(summary).toMatchObject({ outcome: 'ok', found: 0, message: null, reasons: [] });
    expect(h.chapter().findings).toEqual([]);
    expect(h.chapter().reviewRuns.quick).toMatchObject({ outcome: 'ok', found: 0 });
    expect(h.view().lastRun).toMatchObject({ kind: 'ok', lines: ['Tarkistettu <17:02>. Ei havaintoja.'] });
    expect(h.controller.listFor('quick')).toEqual([]);
  });

  test('a finding whose quote is not in the text is kept and marked as not located', async () => {
    const h = setup();
    h.queue.push(answer('LAINAUS: Ilta oli jotenkin synkkä ja pimeä.\nHUOMIO: Tätä virkettä ei ole luvussa.\n\nLAINAUS: Hän vain katsoi merta.\nHUOMIO: Löytyy.'));
    const summary = await h.controller.runCheck(check('quick')).done;
    h.render();
    expect(summary).toMatchObject({ outcome: 'ok', found: 2, unlocated: 1 });
    // In the order of the text; the one without a place last
    expect(h.controller.listFor('quick').map(finding => [finding.quote, finding.located])).toEqual([
      ['Hän vain katsoi merta.', true],
      ['Ilta oli jotenkin synkkä ja pimeä.', false]
    ]);
  });

  test('a refusal is told to the caller and not written to the panel', async () => {
    const h = setup();
    const pending = deferred();
    h.queue.push(pending);
    expect(h.controller.runCheck(check('quick')).ok).toBe(true);

    // One run at a time, whoever started it
    expect(h.controller.runCheck(check('quick'))).toEqual({ ok: false, notice: 'Edellinen tarkistus on vielä käynnissä.', done: null });
    expect(h.controller.runSet([check('filler')])).toEqual({ ok: false, notice: 'Edellinen tarkistus on vielä käynnissä.', done: null });
    expect(h.view().notice).toBeNull();
    pending.resolve(answer('EI HAVAINTOJA'));
    await settle();

    h.set({ aiOff: true });
    expect(h.controller.runCheck(check('quick'))).toEqual({ ok: false, notice: 'Tekoäly pois -asetus on päällä.', done: null });
    h.set({ aiOff: false });

    // A check that works without a model is not run this way, nor is something that is not a check
    for (const odd of [check('long-sentences'), null, undefined, 'quick', {}]) {
      const refused = h.controller.runCheck(odd);
      expect(refused.ok).toBe(false);
      expect(refused.done).toBeNull();
    }
    expect(h.ai.request).toHaveBeenCalledTimes(1);
    expect(h.view().notice).toBeNull();
  });

  test('a chapter marked Ei tekoälylle and an empty chapter are refused, and nothing is sent', async () => {
    const project = makeProject();
    project.structure[0].noAI = true;
    project.structure[1].content = '  \n ';
    const h = setup({ project });
    expect(h.controller.runCheck(check('quick'))).toEqual({ ok: false, notice: NO_AI, done: null });
    // The picker stays where it was: nothing ran
    expect(h.view().check.id).toBe('avoid-words');
    h.open('c2');
    expect(h.controller.runCheck(check('quick'))).toEqual({ ok: false, notice: 'Luvussa ei ole tekstiä.', done: null });
    expect(h.ai.request).not.toHaveBeenCalled();
    expect(h.counters.updateChapter).toBe(0);
    expect(h.controller.isRunning()).toBe(false);
  });

  test('found counts what reached the list: a passage the author has decided on is not reported again', async () => {
    const h = setup();
    h.queue.push(answer(QUICK_ANSWER));
    await h.controller.runCheck(check('quick')).done;
    h.render();
    const first = h.controller.listFor('quick')[0];
    h.controller.setStatus(first.id, 'disagree');

    h.queue.push(answer(QUICK_ANSWER));
    const again = await h.controller.runCheck(check('quick')).done;
    h.render();
    expect(again).toMatchObject({ outcome: 'ok', found: 1, suppressed: 1 });
    expect(h.controller.listFor('quick').map(finding => finding.quote)).toEqual(['Aika tuntui pysähtyvän.']);
    expect(h.controller.listFor('quick', 'disagree').map(finding => finding.quote)).toEqual(['Aamu oli jotenkin harmaa.']);
    expect(h.controller.listFor('quick', 'all')).toHaveLength(2);
  });

  test('a failed run answers with its outcome, its message and the reason codes, and changes no findings', async () => {
    const h = setup();
    h.queue.push(answer(QUICK_ANSWER));
    await h.controller.runCheck(check('quick')).done;
    h.render();

    h.queue.push(failure('http_502', 'Yhdyskäytävä ei vastannut (502).'));
    const failed = await h.controller.runCheck(check('quick')).done;
    h.render();
    expect(failed).toMatchObject({ outcome: 'failed', found: 0, message: 'Yhdyskäytävä ei vastannut (502).', reasons: ['http_502'] });
    // The earlier findings stand; the record says the last run failed
    expect(h.controller.listFor('quick')).toHaveLength(2);
    expect(h.chapter().reviewRuns.quick.outcome).toBe('failed');
  });

  test('a stop answers with stopped', async () => {
    const h = setup();
    const pending = deferred();
    h.queue.push(pending);
    const started = h.controller.runCheck(check('quick'));
    h.controller.stop();
    expect(await started.done).toMatchObject({ outcome: 'stopped', found: 0 });
    expect(h.controller.isRunning()).toBe(false);
  });

  // Decision 2.2 of the long-manuscript contract: an old score is shown until the chapter's first run of the new
  // quick check; after that it is not shown, whatever the later runs come to
  describe('a chapter with an old score, after its first Pika-arvio', () => {
    const OLD = {
      aiQuality: { score: 7.5, lastAnalyzed: '2026-11-01T10:00:00.000Z', strengths: ['Tunnelma'], suggestions: ['Tiivistä keskikohtaa.'] },
      pacing: { speed: 'medium', tension: 5 }
    };
    const oldProject = () => {
      const project = makeProject();
      project.structure[0] = { ...project.structure[0], ...OLD };
      return project;
    };
    const badge = (h) => (chapterBadge(h.chapter()) || {}).text;
    const firstRun = async (h, answerText = QUICK_ANSWER) => {
      h.queue.push(answer(answerText));
      const summary = await h.controller.runCheck(check('quick')).done;
      h.render();
      return summary;
    };

    test('ok, then a run that fails: the old score does not come back and the findings stay reachable', async () => {
      const h = setup({ project: oldProject() });
      expect(badge(h)).toBe('Vanha arvio 7,5/10 · tempo keskinopea');
      expect(await firstRun(h)).toMatchObject({ outcome: 'ok', found: 2 });
      expect(badge(h)).toBe('2 havaintoa');

      h.queue.push(failure('unreachable', 'Cherry Studioon ei saada yhteyttä.'));
      expect(await h.controller.runCheck(check('quick')).done).toMatchObject({ outcome: 'failed', found: 0 });
      h.render();
      // The record is the failed run's; the mark of the first reading is as it was written
      expect(h.chapter().reviewRuns.quick.outcome).toBe('failed');
      expect(h.chapter().reviewRead).toEqual({ quick: '2026-11-16T17:02:00.000Z' });
      expect(hasQuickRun(h.chapter())).toBe(true);
      expect(oldReview(h.chapter())).toBeNull();
      expect(chapterBadge(h.chapter())).toMatchObject({ kind: 'findings', count: 2, text: '2 havaintoa' });
      // The old values are still in the file, unread and unwritten
      expect(h.chapter().aiQuality).toEqual(OLD.aiQuality);
      expect(h.chapter().pacing).toEqual(OLD.pacing);
    });

    test('ok with no findings, then a run that is stopped', async () => {
      const h = setup({ project: oldProject() });
      expect(await firstRun(h, 'EI HAVAINTOJA')).toMatchObject({ outcome: 'ok', found: 0 });
      expect(badge(h)).toBe('Ei havaintoja');

      h.queue.push(deferred());
      const again = h.controller.runCheck(check('quick'));
      h.controller.stop();
      expect(await again.done).toMatchObject({ outcome: 'stopped' });
      h.render();
      expect(h.chapter().reviewRuns.quick.outcome).toBe('stopped');
      expect(oldReview(h.chapter())).toBeNull();
      expect(badge(h)).toBe('Ei havaintoja');
    });

    test('ok, then an answer that cannot be read, then a run that is refused for want of text to check', async () => {
      const h = setup({ project: oldProject() });
      await firstRun(h);
      h.queue.push(answer('Tässä on arvioni luvusta, toivottavasti siitä on apua.'));
      expect(await h.controller.runCheck(check('quick')).done).toMatchObject({ outcome: 'failed', reasons: ['unparsed'] });
      h.render();
      expect(badge(h)).toBe('2 havaintoa');

      // Only a heading is left: the run ends blocked, and its record replaces the one before
      h.type('# Laituri');
      expect(await h.controller.runCheck(check('quick')).done).toMatchObject({ outcome: 'blocked' });
      h.render();
      expect(h.chapter().reviewRuns.quick.outcome).toBe('blocked');
      expect(oldReview(h.chapter())).toBeNull();
      expect(chapterBadge(h.chapter()).kind).toBe('findings');
    });

    test('Tyhjennä tämän tarkistuksen havainnot on Pika-arvio does not bring the old score back either', async () => {
      const h = setup({ project: oldProject() });
      await firstRun(h);
      h.controller.selectCheck(check('quick'));
      expect(await h.controller.clearCheck()).toBe(true);
      h.render();
      expect(h.chapter().findings).toEqual([]);
      expect(h.chapter().reviewRuns).toEqual({});
      expect(h.chapter().reviewRead).toEqual({ quick: '2026-11-16T17:02:00.000Z' });
      expect(oldReview(h.chapter())).toBeNull();
      expect(badge(h)).toBe('Ei havaintoja');
    });

    test('a first Pika-arvio that fails or is stopped leaves no mark: the old score stays until a run reads the chapter', async () => {
      const h = setup({ project: oldProject() });
      h.queue.push(failure('http_502', 'Yhdyskäytävä ei vastannut (502).'));
      await h.controller.runCheck(check('quick')).done;
      h.render();
      expect(h.chapter()).not.toHaveProperty('reviewRead');
      expect(badge(h)).toBe('Vanha arvio 7,5/10 · tempo keskinopea');

      h.queue.push(deferred());
      const stopped = h.controller.runCheck(check('quick'));
      h.controller.stop();
      await stopped.done;
      h.render();
      expect(h.chapter()).not.toHaveProperty('reviewRead');
      expect(badge(h)).toBe('Vanha arvio 7,5/10 · tempo keskinopea');

      await firstRun(h);
      expect(badge(h)).toBe('2 havaintoa');
    });

    test('Analysoi luku alone keeps the old score, with the link to its findings beside it', async () => {
      const h = setup({ project: oldProject() });
      h.queue.push(answer(FILLER_ANSWER), answer('EI HAVAINTOJA'));
      const summary = await h.controller.runSet(['filler', 'cliche'].map(check), { label: 'Analysoi luku' }).done;
      h.render();
      expect(summary).toMatchObject({ outcome: 'ok', found: 2 });
      expect(Object.keys(h.chapter().reviewRead)).toEqual(['filler', 'cliche']);
      expect(chapterBadge(h.chapter())).toMatchObject({
        kind: 'old', text: 'Vanha arvio 7,5/10 · tempo keskinopea', findings: { kind: 'findings', count: 2, text: '2 havaintoa' }
      });
      // The first Pika-arvio then ends the old state: the count of every open finding
      await firstRun(h);
      expect(chapterBadge(h.chapter())).toMatchObject({ kind: 'findings', count: 4, text: '4 havaintoa' });
    });
  });

  // A chapter under another chapter (scenes under a chapter, an imported tree): found by walking children and
  // written through the tree-aware updateChapter, as app.js binds it
  describe('a chapter under another chapter', () => {
    const nestedProject = () => makeProject({
      structure: [
        {
          id: 'osa', title: 'Ensimmäinen osa', content: 'Osan oma johdanto on lyhyt.',
          children: [
            { id: 'c1', title: 'Laituri', content: CHAPTER_1 },
            { id: 'c2', title: 'Mökki', content: CHAPTER_2 }
          ]
        },
        { id: 'c3', title: 'Loppu', content: 'Loppu tuli nopeasti.' }
      ]
    });

    test('Pika-arvio reads the nested chapter and writes its findings and its run to that chapter only', async () => {
      const h = setup({ project: nestedProject(), chapterId: 'c1' });
      h.queue.push(answer(QUICK_ANSWER));
      const summary = await h.controller.runCheck(check('quick')).done;
      h.render();
      expect(summary).toMatchObject({ chapterId: 'c1', chapterTitle: 'Laituri', outcome: 'ok', found: 2, unlocated: 0 });
      expect(payloadOf(h.ai.request.mock.calls[0][0])).toBe(CHAPTER_1);

      const nested = h.store.project.structure[0].children[0];
      expect(nested.id).toBe('c1');
      expect(nested.findings.map(finding => [finding.checkId, finding.quote])).toEqual([
        ['quick', 'Aamu oli jotenkin harmaa.'], ['quick', 'Aika tuntui pysähtyvän.']
      ]);
      for (const finding of nested.findings) expect(CHAPTER_1.slice(finding.from, finding.to)).toBe(finding.quote);
      expect(nested.reviewRuns.quick).toMatchObject({ outcome: 'ok', found: 2 });
      expect(nested.reviewRead).toEqual({ quick: '2026-11-16T17:02:00.000Z' });
      expect(h.controller.listFor('quick')).toHaveLength(2);
      expect(chapterBadge(nested)).toMatchObject({ kind: 'findings', count: 2, text: '2 havaintoa' });

      // The parent, the sibling and the chapter after them are as they were
      const [parent, last] = h.store.project.structure;
      for (const other of [parent, parent.children[1], last]) {
        expect(other).not.toHaveProperty('findings');
        expect(other).not.toHaveProperty('reviewRuns');
        expect(other).not.toHaveProperty('reviewRead');
      }
      expect(parent.content).toBe('Osan oma johdanto on lyhyt.');
      expect(parent.children).toHaveLength(2);
    });

    test('Analysoi luku runs its set on the nested chapter, also after the author has opened its parent', async () => {
      const h = setup({ project: nestedProject(), chapterId: 'c2' });
      const answers = [deferred(), deferred()];
      h.queue.push(...answers);
      const started = h.controller.runSet(['filler', 'cliche'].map(check), { label: 'Analysoi luku' });
      expect(started.ok).toBe(true);
      h.open('osa');
      expect(h.view().running).toMatchObject({ here: false, chapterId: 'c2', chapterTitle: 'Mökki' });
      answers[0].resolve(answer('LAINAUS: Antti vain istui.\nHUOMIO: Vain on täytesana.'));
      await settle();
      h.render();
      // The second check reads the nested chapter's text, not the open parent's
      expect(payloadOf(h.ai.request.mock.calls[1][0])).toBe(CHAPTER_2);
      answers[1].resolve(answer('EI HAVAINTOJA'));
      const summary = await started.done;
      h.render();
      expect(summary).toMatchObject({ chapterId: 'c2', outcome: 'ok', found: 1 });
      expect(summary.rows.map(row => [row.checkId, row.outcome, row.found])).toEqual([['filler', 'ok', 1], ['cliche', 'ok', 0]]);

      const [parent] = h.store.project.structure;
      expect(parent.children[1].findings.map(finding => [finding.checkId, finding.quote, finding.located])).toEqual([['filler', 'Antti vain istui.', true]]);
      expect(Object.keys(parent.children[1].reviewRuns)).toEqual(['filler', 'cliche']);
      expect(parent).not.toHaveProperty('findings');
      expect(parent.children[0]).not.toHaveProperty('findings');
      // The set's outcome is shown on the chapter it belongs to
      expect(h.view().set).toBeNull();
      h.open('c2');
      expect(h.view().set).toBe(summary);
      expect(h.quotes()).toEqual(['Antti vain istui.']);
    });

    test('a nested chapter marked Ei tekoälylle is refused, and one removed during the run writes nothing', async () => {
      const project = nestedProject();
      project.structure[0].children[0].noAI = true;
      const h = setup({ project, chapterId: 'c1' });
      expect(h.controller.runCheck(check('quick'))).toEqual({ ok: false, notice: NO_AI, done: null });
      expect(h.ai.request).not.toHaveBeenCalled();

      h.open('c2');
      const pending = deferred();
      h.queue.push(pending);
      const started = h.controller.runCheck(check('quick'));
      // The author deletes the nested chapter while the answer is on its way
      h.store.project = { ...h.store.project, structure: [{ ...h.store.project.structure[0], children: [h.store.project.structure[0].children[0]] }, h.store.project.structure[1]] };
      h.store.chapterId = 'osa';
      h.render();
      pending.resolve(answer(QUICK_ANSWER));
      const summary = await started.done;
      expect(summary).toMatchObject({ chapterId: 'c2', found: 0 });
      expect(JSON.stringify(h.store.project.structure)).not.toContain('"findings"');
    });
  });

  test('another project opened during the run: the promise still resolves, as dropped, and nothing is written', async () => {
    const h = setup();
    const pending = deferred();
    h.queue.push(pending);
    const started = h.controller.runCheck(check('quick'));
    const writes = h.counters.updateChapter;

    h.controller.reset();
    h.set({ project: makeProject({ title: 'Toinen kirja' }) });
    const summary = await started.done;
    expect(summary).toMatchObject({ checkId: 'quick', chapterId: 'c1', outcome: 'dropped', found: 0 });
    expect(h.counters.updateChapter).toBe(writes);
    expect(h.chapter().findings).toBeUndefined();
    expect(h.chapter().reviewRuns).toBeUndefined();
  });

  test('the caller hears of the progress: the part being read of how many', async () => {
    const long = ['Yksi virke on tässä.', 'Toinen virke on tässä.', 'Kolmas virke on tässä.'].map(line => `${line} ${'sana '.repeat(280)}loppu.`).join('\n\n');
    const project = makeProject();
    project.structure[0].content = long;
    // A window so small that every paragraph is a part of its own
    const h = setup({ project, built: { budgetTokens: 400, charsPerToken: 3 } });
    h.queue.push(answer('EI HAVAINTOJA'), answer('EI HAVAINTOJA'), answer('EI HAVAINTOJA'));
    const progress = [];
    const summary = await h.controller.runCheck(check('quick'), { onProgress: (step) => progress.push(step) }).done;
    expect(summary.outcome).toBe('ok');
    expect(h.ai.request).toHaveBeenCalledTimes(3);
    expect(progress).toEqual([
      { batch: 1, batches: 3, found: 0 },
      { batch: 2, batches: 3, found: 0 },
      { batch: 3, batches: 3, found: 0 },
      { batch: 3, batches: 3, found: 0 }
    ]);
    // A listener that throws does not end the run
    h.queue.push(answer('EI HAVAINTOJA'), answer('EI HAVAINTOJA'), answer('EI HAVAINTOJA'));
    const second = await h.controller.runCheck(check('quick'), { onProgress: () => { throw new Error('rikki'); } }).done;
    expect(second.outcome).toBe('ok');
  });

  test('while Pika-arvio is selected the scope is the chapter and it is locked, as for the reading feedback', () => {
    const h = setup();
    h.controller.setScope('selection');
    h.set({ selection: { from: 0, to: 10 } });
    h.controller.selectCheck(check('filler'));
    expect(h.view()).toMatchObject({ scope: 'selection', scopeLocked: false });
    h.controller.selectCheck(check('quick'));
    expect(h.view()).toMatchObject({ scope: 'chapter', scopeLocked: true, hasSelection: true });
    // Tarkista of the panel reads the whole chapter too
    h.editor.selectionStart = 0;
    h.editor.selectionEnd = 10;
    h.queue.push(answer('EI HAVAINTOJA'));
    expect(h.controller.run()).toBe(true);
    expect(payloadOf(h.ai.request.mock.calls[0][0])).toBe(CHAPTER_1);
  });

  test('a run in parts is built with one measurement of characters per token, the plan\'s', async () => {
    const long = ['Yksi virke on tässä.', 'Toinen virke on tässä.'].map(line => `${line} ${'sana '.repeat(280)}loppu.`).join('\n\n');
    const project = makeProject();
    project.structure[0].content = long;
    let builds = 0;
    const h = setup({ project });
    // The session reports the measurement it counted with; the client's own moves with every answer
    h.context.build.mockImplementation(({ task, project: given }) => {
      builds += 1;
      const request = renderReviewRequest(task, task.payload, given.language);
      return {
        ...request, parts: [], blocked: null, overBudget: false, dropped: [], totalChars: 100,
        budgetTokens: 400, charsPerToken: 3, budget: { charsPerToken: 3 + builds, calibrated: false }
      };
    });
    h.controller.selectCheck(check('quick'));
    h.queue.push(answer('EI HAVAINTOJA'), answer('EI HAVAINTOJA'));
    await h.controller.runCheck(check('quick')).done;
    const runBuilds = h.context.build.mock.calls.slice(-3).map(call => call[0]);
    // The probe without a measurement, both parts with the probe's
    expect(runBuilds[0]).not.toHaveProperty('measure');
    expect(runBuilds[1].measure).toEqual(runBuilds[2].measure);
    expect(runBuilds[1].measure.calibrated).toBe(false);
    expect(runBuilds[1].measure.charsPerToken).toBe(runBuilds[2].measure.charsPerToken);
  });
});

describe('Analysoi luku: a set of checks run one after another (runSet)', () => {
  const SET = ['filler', 'cliche', 'reading-feedback'].map(check);
  const CLICHE_ANSWER = 'LAINAUS: Aika tuntui pysähtyvän.\nHUOMIO: Kulunut kielikuva.';
  const FEEDBACK_ANSWER = 'LAINAUS: Lopuksi hän vain lähti kotiin.\nHUOMIO: Loppu jää ilmaan.\nVAKAVUUS: keskisuuri';

  test('the checks run in order in the same chapter, the panel follows, and the set answers with a row for each', async () => {
    const h = setup();
    const answers = [deferred(), deferred(), deferred()];
    h.queue.push(...answers);
    h.controller.setFilter({ status: 'done', onlyCheck: true });

    const started = h.controller.runSet(SET, { label: 'Analysoi luku' });
    expect(started).toMatchObject({ ok: true, notice: null });
    // Everything the set finds is listed
    expect(h.view().filter).toEqual({ status: 'open', onlyCheck: false });
    expect(h.view().check).toBe(check('filler'));
    expect(h.view().running).toMatchObject({ here: true, chapterId: 'c1', checkLabel: 'Täytesanat', set: { label: 'Analysoi luku', index: 1, total: 3 } });
    expect(h.view().set).toBeNull();
    expect(h.ai.request).toHaveBeenCalledTimes(1);

    answers[0].resolve(answer(FILLER_ANSWER));
    await settle();
    h.render();
    // The next check started by itself, and the picker shows it
    expect(h.ai.request).toHaveBeenCalledTimes(2);
    expect(h.view().check).toBe(check('cliche'));
    expect(h.view().running).toMatchObject({ checkLabel: 'Kliseet', set: { label: 'Analysoi luku', index: 2, total: 3 } });
    expect(h.quotes()).toEqual(['Hän vain katsoi merta.', 'Lopuksi hän vain lähti kotiin.']);

    answers[1].resolve(answer(CLICHE_ANSWER));
    await settle();
    h.render();
    expect(h.view().running).toMatchObject({ checkLabel: 'Lukupalaute', set: { index: 3, total: 3 } });

    answers[2].resolve(answer(FEEDBACK_ANSWER));
    const summary = await started.done;
    h.render();
    expect(summary).toEqual({
      label: 'Analysoi luku',
      chapterId: 'c1',
      at: '2026-11-16T17:02:00.000Z',
      outcome: 'ok',
      found: 4,
      rows: [
        { checkId: 'filler', label: 'Täytesanat', outcome: 'ok', found: 2, message: null },
        { checkId: 'cliche', label: 'Kliseet', outcome: 'ok', found: 1, message: null },
        { checkId: 'reading-feedback', label: 'Lukupalaute', outcome: 'ok', found: 1, message: null }
      ]
    });
    expect(h.view().running).toBeNull();
    expect(h.controller.isRunning()).toBe(false);
    // The panel keeps the outcome until the next run or Sulje
    expect(h.view().set).toBe(summary);
    // Every request carried the whole chapter; only the checks differ
    expect(h.ai.request.mock.calls.map(call => payloadOf(call[0]))).toEqual([CHAPTER_1, CHAPTER_1, CHAPTER_1]);
    expect(h.ai.request.mock.calls.map(call => call[0].meta.actionLabel)).toEqual(['Tarkistus: Täytesanat', 'Tarkistus: Kliseet', 'Tarkistus: Lukupalaute']);
    // Täytesanat and Kliseet reason as before (no thinking field); Lukupalaute goes without reasoning since the P11
    // follow-up 1's measurement
    expect(h.ai.request.mock.calls.map(call => call[0].thinking || 'on')).toEqual(['on', 'on', 'off']);
    // Findings and run records of all three, and nothing but them
    expect(h.chapter().findings.map(finding => finding.checkId)).toEqual(['filler', 'filler', 'cliche', 'reading-feedback']);
    expect(Object.keys(h.chapter().reviewRuns)).toEqual(['filler', 'cliche', 'reading-feedback']);
    expect(Object.keys(h.chapter().reviewRead)).toEqual(['filler', 'cliche', 'reading-feedback']);
    expect(Object.keys(h.chapter()).sort()).toEqual(['content', 'findings', 'id', 'reviewRead', 'reviewRuns', 'title']);
    // The picker rests on the last check: its two groups first, the other checks' findings after them
    expect(h.view().check).toBe(check('reading-feedback'));
    expect(h.view().feedback.concerns.map(finding => finding.quote)).toEqual(['Lopuksi hän vain lähti kotiin.']);
    expect(h.view().feedback.others).toHaveLength(3);
  });

  test('a check the author picked meanwhile stays picked', async () => {
    const h = setup();
    const answers = [deferred(), deferred()];
    h.queue.push(...answers);
    const started = h.controller.runSet(SET.slice(0, 2), { label: 'Analysoi luku' });
    h.controller.selectCheck(check('long-sentences'));
    answers[0].resolve(answer('EI HAVAINTOJA'));
    await settle();
    h.render();
    expect(h.view().check.id).toBe('long-sentences');
    expect(h.view().running).toMatchObject({ checkLabel: 'Kliseet', set: { index: 2, total: 2 } });
    answers[1].resolve(answer('EI HAVAINTOJA'));
    expect(await started.done).toMatchObject({ outcome: 'ok', found: 0 });
    expect(h.view().check.id).toBe('long-sentences');
  });

  test('a check that fails does not end the set: the others run, and the set is partial', async () => {
    const h = setup();
    h.queue.push(answer(FILLER_ANSWER), failure('http_502', 'Yhdyskäytävä ei vastannut (502).'), answer(FEEDBACK_ANSWER));
    const summary = await h.controller.runSet(SET, { label: 'Analysoi luku' }).done;
    h.render();
    expect(h.ai.request).toHaveBeenCalledTimes(3);
    expect(summary).toMatchObject({ outcome: 'partial', found: 3 });
    expect(summary.rows.map(row => [row.label, row.outcome, row.found, row.message])).toEqual([
      ['Täytesanat', 'ok', 2, null],
      ['Kliseet', 'failed', 0, 'Yhdyskäytävä ei vastannut (502).'],
      ['Lukupalaute', 'ok', 1, null]
    ]);
  });

  test('Pysäytä ends the whole set: the checks after the stopped one are not run', async () => {
    const h = setup();
    const answers = [deferred(), deferred()];
    h.queue.push(...answers);
    const started = h.controller.runSet(SET, { label: 'Analysoi luku' });
    answers[0].resolve(answer(FILLER_ANSWER));
    await settle();
    h.controller.stop();
    const summary = await started.done;
    h.render();
    expect(h.ai.request).toHaveBeenCalledTimes(2);
    expect(summary).toMatchObject({ outcome: 'stopped', found: 2 });
    expect(summary.rows.map(row => [row.checkId, row.outcome])).toEqual([['filler', 'ok'], ['cliche', 'stopped'], ['reading-feedback', 'skipped']]);
    // What was found before the stop is kept
    expect(h.chapter().findings.map(finding => finding.checkId)).toEqual(['filler', 'filler']);
    expect(h.controller.isRunning()).toBe(false);
  });

  test('a failure that every other check would meet too ends the set at once', async () => {
    for (const [code, message] of [['no_model', 'Mallia ei ole valittu.'], ['ai_off', 'Tekoäly pois -asetus on päällä.'], ['no_bridge', 'Sovellus ei saa yhteyttä pääprosessiin.']]) {
      const h = setup();
      h.queue.push(failure(code, message), answer('EI HAVAINTOJA'));
      const summary = await h.controller.runSet(SET, { label: 'Analysoi luku' }).done;
      expect(h.ai.request).toHaveBeenCalledTimes(1);
      expect(summary.outcome).toBe('failed');
      expect(summary.rows.map(row => [row.checkId, row.outcome, row.message])).toEqual([
        ['filler', 'failed', message], ['cliche', 'skipped', null], ['reading-feedback', 'skipped', null]
      ]);
    }
  });

  test('no service to ask ends the set too: a gateway that cannot be reached, a rejected key, a model that is not there', async () => {
    const cases = [
      ['unreachable', 'Cherry Studioon ei saada yhteyttä (http://127.0.0.1:23333). Varmista, että Cherry Studio on käynnissä ja sen API Gateway päällä.'],
      ['auth', 'Cherry Studio hylkäsi API-avaimen.'],
      ['model_not_found', 'Mallia ”deepseek-test” ei löydy Cherry Studiosta. Valitse malli uudelleen tietopaneelin Tekoäly-välilehdellä.']
    ];
    for (const [code, message] of cases) {
      // The first check meets it: one request, one failure, the rest not run
      const first = setup();
      first.queue.push(failure(code, message), answer('EI HAVAINTOJA'), answer('EI HAVAINTOJA'));
      const failed = await first.controller.runSet(SET, { label: 'Analysoi luku' }).done;
      expect(first.ai.request).toHaveBeenCalledTimes(1);
      expect(failed.outcome).toBe('failed');
      expect(failed.rows.map(row => [row.checkId, row.outcome, row.message])).toEqual([
        ['filler', 'failed', message], ['cliche', 'skipped', null], ['reading-feedback', 'skipped', null]
      ]);

      // The service goes away after a check that worked: what was found is kept, the rest is not sent
      const later = setup();
      later.queue.push(answer(FILLER_ANSWER), failure(code, message), answer('EI HAVAINTOJA'));
      const cut = await later.controller.runSet(SET, { label: 'Analysoi luku' }).done;
      later.render();
      expect(later.ai.request).toHaveBeenCalledTimes(2);
      expect(cut).toMatchObject({ outcome: 'partial', found: 2 });
      expect(cut.rows.map(row => [row.checkId, row.outcome])).toEqual([['filler', 'ok'], ['cliche', 'failed'], ['reading-feedback', 'skipped']]);
      expect(later.chapter().findings.map(finding => finding.checkId)).toEqual(['filler', 'filler']);
      expect(later.controller.isRunning()).toBe(false);
    }
  });

  test('a failure that is the one request\'s own does not end the set: a busy server, a timeout, an answer that cannot be read', async () => {
    for (const second of [failure('overloaded', 'Palvelin ei pysty juuri nyt vastaamaan (virhe 503).'), failure('timeout', 'Malli ei vastannut ajoissa.'), failure('rate_limit', 'Palvelin rajoittaa pyyntöjä juuri nyt.'), answer('En löytänyt mitään erityistä.')]) {
      const h = setup();
      h.queue.push(answer(FILLER_ANSWER), second, answer(FEEDBACK_ANSWER));
      const summary = await h.controller.runSet(SET, { label: 'Analysoi luku' }).done;
      expect(h.ai.request).toHaveBeenCalledTimes(3);
      expect(summary.rows.map(row => row.outcome)).toEqual(['ok', 'failed', 'ok']);
    }
  });

  test('the set goes on in its own chapter after the author has opened another one', async () => {
    const h = setup();
    const answers = [deferred(), deferred()];
    h.queue.push(...answers);
    const started = h.controller.runSet(SET.slice(0, 2), { label: 'Analysoi luku' });
    h.open('c2');
    expect(h.view().running).toMatchObject({ here: false, chapterId: 'c1', chapterTitle: 'Laituri' });
    answers[0].resolve(answer(FILLER_ANSWER));
    await settle();
    h.render();
    // The second check reads the first chapter's text, not the open one's
    expect(payloadOf(h.ai.request.mock.calls[1][0])).toBe(CHAPTER_1);
    expect(h.view().running).toMatchObject({ here: false, chapterId: 'c1', checkLabel: 'Kliseet' });
    answers[1].resolve(answer(CLICHE_ANSWER));
    const summary = await started.done;
    h.render();
    expect(summary).toMatchObject({ chapterId: 'c1', outcome: 'ok', found: 3 });
    expect(h.chapter('c1').findings.map(finding => finding.checkId)).toEqual(['filler', 'filler', 'cliche']);
    expect(h.chapter('c2').findings).toBeUndefined();
    // The outcome is shown on the chapter it belongs to
    expect(h.view().set).toBeNull();
    h.open('c1');
    expect(h.view().set).toBe(summary);
  });

  // The check of the lead's fixes (RC-3): the first check's answer arrived after the mark and became findings, whose
  // suggestions Näytä ehdotus proposed into the marked chapter. Now the answer is not used and its row says why
  test('a chapter marked Ei tekoälylle between two checks: the answer after the mark is not used, the rest is not sent', async () => {
    const h = setup();
    h.ai.markUnusable = jest.fn(() => true);
    const first = deferred();
    h.queue.push(first, answer('EI HAVAINTOJA'));
    const started = h.controller.runSet(SET, { label: 'Analysoi luku' });
    h.store.project = { ...h.store.project, structure: h.store.project.structure.map(entry => (entry.id === 'c1' ? { ...entry, noAI: true } : entry)) };
    h.render();
    first.resolve(answer(FILLER_ANSWER));
    const summary = await started.done;
    expect(h.ai.request).toHaveBeenCalledTimes(1);
    // Cut short, not failed (the final check of the lead's fixes, FR-3 / LF-1): the first check was run
    expect(summary.outcome).toBe('partial');
    expect(summary.rows.map(row => [row.checkId, row.outcome, row.message, row.reason || null])).toEqual([
      ['filler', 'blocked', 'Luku merkittiin ”Ei tekoälylle”, joten vastausta ei käytetty.', 'marked_protected'],
      ['cliche', 'blocked', NO_AI, null], ['reading-feedback', 'skipped', null, null]
    ]);
    expect(h.chapter('c1').findings || []).toEqual([]);
    expect(h.ai.markUnusable).toHaveBeenCalledWith({ logId: 'log-1' }, 'marked_protected');
    const { describeSet, analysisReport } = require('../../src/services/review/chapterReview.js');
    const described = describeSet(summary);
    expect(described.kind).toBe('warn');
    expect(described.lines[0]).toBe('Täytesanat: luku merkittiin ”Ei tekoälylle”, joten vastausta ei käytetty');
    expect(analysisReport(summary, 'Avain').text).toBe('Analyysi jäi kesken luvussa ”Avain”: luku merkittiin ”Ei tekoälylle”, joten vastausta ei käytetty.');
  });

  // FR2-1: a failed run in a chapter marked during it stays failed, but keeps no sample of the answer that came
  test('marked, then an answer that cannot be read: failed, and no sample of it is kept', async () => {
    const h = setup();
    const first = deferred();
    h.queue.push(first);
    h.controller.selectCheck(check('filler'));
    const started = h.controller.runCheck(check('filler'));
    h.store.project = { ...h.store.project, structure: h.store.project.structure.map(entry => (entry.id === 'c1' ? { ...entry, noAI: true } : entry)) };
    h.render();
    first.resolve(answer('Tässä mallin oma vapaa teksti luvusta, jota ei pyydetty muodossa.'));
    const summary = await started.done;
    expect(summary.outcome).toBe('failed');
    const last = h.view().lastRun;
    expect(last.failed.length).toBeGreaterThan(0);
    for (const row of last.failed) expect(row).not.toHaveProperty('answer');
    // The control: without the mark the sample is shown (Vastauksen alku)
    const plain = setup();
    plain.queue.push(answer('Tässä mallin oma vapaa teksti luvusta, jota ei pyydetty muodossa.'));
    plain.controller.selectCheck(check('filler'));
    await plain.controller.runCheck(check('filler')).done;
    expect(plain.view().lastRun.failed.some(row => typeof row.answer === 'string' && row.answer !== '')).toBe(true);
  });

  // FR-1: Pysäytä after the mark: the run stays stopped, so a set ends there (and a book run, below)
  test('marked, then Pysäytä: the set ends stopped, nothing more is sent, nothing of the run is kept', async () => {
    const h = setup();
    h.ai.markUnusable = jest.fn(() => true);
    const first = deferred();
    h.queue.push(first, answer('EI HAVAINTOJA'));
    const started = h.controller.runSet(SET, { label: 'Analysoi luku' });
    h.store.project = { ...h.store.project, structure: h.store.project.structure.map(entry => (entry.id === 'c1' ? { ...entry, noAI: true } : entry)) };
    h.render();
    h.controller.stop();
    first.resolve(answer('', { cancelled: true }));
    const summary = await started.done;
    expect(h.ai.request).toHaveBeenCalledTimes(1);
    expect(summary.outcome).toBe('stopped');
    expect(h.chapter('c1').findings || []).toEqual([]);
  });

  test('Näytä ehdotus never proposes a model\'s suggestion into a chapter marked Ei tekoälylle, whenever it was made', async () => {
    const h = await withFillerFindings();
    h.store.project = { ...h.store.project, structure: h.store.project.structure.map(entry => (entry.id === 'c1' ? { ...entry, noAI: true } : entry)) };
    h.render();
    expect(h.controller.showFix('f-1')).toBe(false);
    expect(h.propose).not.toHaveBeenCalled();
    expect(h.view().notice).toBe(NO_AI);
    // The panel's button is disabled with the reason
    const panel = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'src/components/ReviewPanel.js'), 'utf8');
    expect(panel).toContain("const fixBlocked = view.blocked && finding.kind !== 'local' ? MESSAGES.noAI : null;");
    expect(panel).toContain('canFix && withReason(fixBlocked, e(\'button\', {');
    expect(panel).toContain('disabled: !!fixBlocked,');
  });

  test('a set is refused like a single check, and a list without a model check is no set', async () => {
    const project = makeProject();
    project.structure[0].noAI = true;
    const h = setup({ project });
    expect(h.controller.runSet(SET, { label: 'Analysoi luku' })).toEqual({ ok: false, notice: NO_AI, done: null });
    h.open('c2');
    h.set({ aiOff: true });
    expect(h.controller.runSet(SET)).toEqual({ ok: false, notice: 'Tekoäly pois -asetus on päällä.', done: null });
    h.set({ aiOff: false });
    for (const odd of [[], null, undefined, [check('avoid-words'), check('long-sentences')], ['filler'], [null, {}]]) {
      expect(h.controller.runSet(odd)).toEqual({ ok: false, notice: null, done: null });
    }
    expect(h.ai.request).not.toHaveBeenCalled();
    // The filter is not touched by a set that never started
    expect(h.view().filter).toEqual({ status: 'open', onlyCheck: true });
    // Checks that work without a model are left out of a mixed list
    h.queue.push(answer('EI HAVAINTOJA'));
    const mixed = await h.controller.runSet([check('avoid-words'), check('filler')], { label: 'Analysoi luku' }).done;
    expect(mixed.rows.map(row => row.checkId)).toEqual(['filler']);
  });

  test('another project opened during the set: the promise resolves as dropped and nothing more is sent', async () => {
    const h = setup();
    const pending = deferred();
    h.queue.push(pending, answer('EI HAVAINTOJA'));
    const started = h.controller.runSet(SET, { label: 'Analysoi luku' });
    h.controller.reset();
    h.set({ project: makeProject({ title: 'Toinen kirja' }) });
    expect(await started.done).toEqual({ label: 'Analysoi luku', chapterId: 'c1', outcome: 'dropped', found: 0, rows: [] });
    await settle();
    expect(h.ai.request).toHaveBeenCalledTimes(1);
    expect(h.view().set).toBeNull();
    expect(h.chapter().findings).toBeUndefined();
  });

  test('the outcome of a set is closed by Sulje and by the next run', async () => {
    const h = setup();
    h.queue.push(answer('EI HAVAINTOJA'), answer('EI HAVAINTOJA'));
    await h.controller.runSet(SET.slice(0, 2), { label: 'Analysoi luku' }).done;
    h.render();
    expect(h.view().set).toMatchObject({ outcome: 'ok', found: 0 });
    const notified = h.counters.notify;
    h.controller.dismissSet();
    expect(h.view().set).toBeNull();
    expect(h.counters.notify).toBe(notified + 1);
    // Nothing to close: no notification
    h.controller.dismissSet();
    expect(h.counters.notify).toBe(notified + 1);

    h.queue.push(answer('EI HAVAINTOJA'), answer('EI HAVAINTOJA'));
    await h.controller.runSet(SET.slice(0, 2), { label: 'Analysoi luku' }).done;
    h.render();
    expect(h.view().set).not.toBeNull();
    // A single check run afterwards replaces one of the set's runs: its lines would be stale
    h.controller.selectCheck(check('filler'));
    await h.runWith(answer(FILLER_ANSWER));
    expect(h.view().set).toBeNull();
  });
});

describe('opening the findings from outside the panel (showFindings, listFor)', () => {
  test('the count link lists every open finding, and a check without a model gives way to the named one', async () => {
    const h = await withFillerFindings();
    h.controller.setFilter({ status: 'done', onlyCheck: true });
    h.controller.selectCheck(check('avoid-words'));
    expect(h.view().findings.every(finding => finding.kind === 'local')).toBe(true);

    h.controller.showFindings({ checkId: 'filler' });
    expect(h.view().filter).toEqual({ status: 'open', onlyCheck: false });
    expect(h.view().check).toBe(check('filler'));
    // The stored open findings and nothing else: no fresh hits of a local check among them
    expect(h.view().findings.map(finding => finding.id)).toEqual(['f-1', 'f-2']);
  });

  test('without a name, or with one that is not a built-in model check, Pika-arvio is shown', async () => {
    for (const options of [undefined, {}, { checkId: 'custom:pov' }, { checkId: 'long-sentences' }, { checkId: 7 }]) {
      const h = await withFillerFindings();
      h.controller.selectCheck(check('long-sentences'));
      h.controller.showFindings(options);
      expect(h.view().check).toBe(check('quick'));
      expect(h.view().findings.map(finding => finding.id)).toEqual(['f-1', 'f-2']);
    }
  });

  test('a model check that is selected stays selected', async () => {
    const h = await withFillerFindings();
    h.controller.selectCheck(check('cliche'));
    h.controller.showFindings({ checkId: 'quick' });
    expect(h.view().check).toBe(check('cliche'));
    expect(h.view().filter).toEqual({ status: 'open', onlyCheck: false });
    expect(h.view().findings).toHaveLength(2);
  });

  test('Näytä tekstissä: the finding is selected, the caret goes to its quote and the picker shows its check', async () => {
    const h = setup();
    h.queue.push(answer(QUICK_ANSWER));
    await h.controller.runCheck(check('quick')).done;
    h.render();
    h.controller.selectCheck(check('avoid-words'));
    const second = h.controller.listFor('quick')[1];

    h.controller.showFindings({ findingId: second.id });
    expect(h.view().check).toBe(check('quick'));
    expect(h.view()).toMatchObject({ selectedId: second.id, selectedBy: 'list', filter: { status: 'open', onlyCheck: false } });
    const at = CHAPTER_1.indexOf('Aika tuntui pysähtyvän.');
    expect(h.editor.setSelectionRange).toHaveBeenLastCalledWith(at, at);
    expect(h.editor.scrollToPos).toHaveBeenLastCalledWith(at);
    expect(h.editor.focus).toHaveBeenCalled();
    // The mark in the text is the active one once the tab is on screen
    expect(h.controller.highlightProps()).toMatchObject({ activeId: second.id });
    // A finding that is not there selects nothing and breaks nothing
    h.controller.showFindings({ findingId: 'ei-ole' });
    expect(h.view().filter).toEqual({ status: 'open', onlyCheck: false });
  });

  test('with Tekoäly pois the picker keeps its check without a model', async () => {
    const h = await withFillerFindings();
    h.set({ aiOff: true });
    h.controller.showFindings({ checkId: 'filler' });
    expect(h.view().check.kind).toBe('local');
    expect(h.view().filter).toEqual({ status: 'open', onlyCheck: false });
  });

  test('listFor follows the text: a finding keeps its quote\'s place while the author types above it', async () => {
    const h = setup();
    h.queue.push(answer(QUICK_ANSWER));
    await h.controller.runCheck(check('quick')).done;
    h.render();
    const before = h.controller.listFor('quick').map(finding => finding.from);

    h.type(`Öinen lisäys alkuun. ${CHAPTER_1}`);
    const after = h.controller.listFor('quick');
    expect(after.map(finding => finding.from)).toEqual(before.map(from => from + 'Öinen lisäys alkuun. '.length));
    expect(after.every(finding => finding.located)).toBe(true);
    // The quoted passage rewritten: the finding stays and says it has no place
    h.type(h.chapter().content.replace('Aika tuntui pysähtyvän.', 'Kello löi kahdesti.'));
    expect(h.controller.listFor('quick').map(finding => [finding.quote, finding.located])).toEqual([
      ['Aamu oli jotenkin harmaa.', true],
      ['Aika tuntui pysähtyvän.', false]
    ]);
    // Another check's findings are not in the list, and an unknown check has none
    expect(h.controller.listFor('filler')).toEqual([]);
    expect(h.controller.listFor('ei-ole')).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The default controller
// ---------------------------------------------------------------------------

describe('createDefaultReviewController', () => {
  // The modules of the other tasks are required inside the function. When they are all in the
  // tree, the controller is built over them; while one is missing, this case is skipped.
  const REQUIRED = [
    '../../src/editor/locateQuote.js', '../../src/editor/blocks.js', '../../src/editor/sentences.js', '../../src/editor/wordDiff.js',
    '../../src/services/ai/batchParagraphs.js', '../../src/editor/termMatch.js', '../../src/editor/typography.fi.js',
    '../../src/services/ai/aiClient.js', '../../src/services/format.fi.js', '../../src/services/ai/contextSession.js',
    '../../src/services/ai/contextBuilder.js', '../../src/services/story/codex.js',
    // Stage P5: the naming rule of the check Nimen kirjoitusasu, and Jatkuvuuskirja's own readers
    '../../src/services/validation/consistencyRules.js', '../../src/services/story/ledger.js',
    // Stage P6: Voikko's base forms, for the naming rule and for the wait before a model check
    '../../src/services/language/lemmaCache.js'
  ];
  const present = REQUIRED.every((file) => {
    try {
      require.resolve(file);
      return true;
    } catch (error) {
      return false;
    }
  });
  const withAllModules = present ? test : test.skip;

  test('requiring the module loads none of the other tasks\' modules', () => {
    const fs = require('fs');
    const path = require('path');
    const root = path.join(__dirname, '../..');
    const source = fs.readFileSync(path.join(root, 'src/services/review/reviewController.js'), 'utf8');
    const requiresOf = (code) => Array.from(code.matchAll(/require\('([^']+)'\)/g), match => match[1]);

    // At module load: only this feature's own files
    const [head, body] = source.split('function createDefaultReviewController(options)');
    expect(requiresOf(head).sort()).toEqual(['../ai/reviewPass.js', './findings.js', './localChecks.js', './reviewChecks.js']);
    // Inside the function: the modules of the other tasks, each by the path the contract names
    expect(requiresOf(body).map(file => path.join('src/services/review', file).replace(/\\/g, '/')).sort())
      .toEqual(REQUIRED.map(file => file.replace('../../', '')).sort());
    expect(typeof createDefaultReviewController).toBe('function');

    // None of this feature's modules loads CodeMirror or React, and the pure ones load only plainView
    const files = {
      'src/editor/plainView.js': [],
      // F4: the finding marks are drawn by the pure drawing rule (until then this file had no require)
      'src/editor/reviewHighlightsCore.js': ['./markDrawing.js'],
      'src/editor/markDrawing.js': [],
      'src/services/review/reviewChecks.js': [],
      // The P11 follow-up 1: the count of the line of denied rows goes through formatCount (rule 9), a pure module
      'src/services/review/findings.js': ['../format.fi.js'],
      'src/services/review/localChecks.js': ['../../editor/plainView.js'],
      'src/services/ai/reviewPass.js': ['../../editor/plainView.js']
    };
    for (const [file, allowed] of Object.entries(files)) {
      const code = fs.readFileSync(path.join(root, file), 'utf8');
      expect([file, requiresOf(code)]).toEqual([file, allowed]);
      expect(code).not.toMatch(/@codemirror|@lezer|\breact\b/i);
      expect(code).not.toMatch(/^\s*(import|export)\s/m);
    }
    expect(source).not.toMatch(/@codemirror|@lezer|require\('react/i);
  });

  withAllModules('the default controller compiles the avoid list once while only the text changes', () => {
    const termMatch = '../../src/editor/termMatch.js';
    let compileTerms;
    jest.isolateModules(() => {
      const real = jest.requireActual(termMatch);
      compileTerms = jest.fn(real.compileTerms);
      jest.doMock(termMatch, () => ({ ...real, compileTerms }));
      const { createDefaultReviewController: makeController } = require('../../src/services/review/reviewController');
      const controller = makeController();
      const bindTo = (project, liveText) => controller.bind({
        project,
        activeChapterId: 'c1',
        liveText,
        selection: null,
        getEditor: () => null,
        getProject: () => project,
        updateChapter: jest.fn(),
        updateProject: jest.fn(),
        propose: jest.fn(),
        askConfirm: jest.fn(),
        visible: true,
        aiOff: true,
        notify: jest.fn()
      });

      const project = makeProject();
      bindTo(project, CHAPTER_1);
      expect(controller.view().findings).toHaveLength(3);
      bindTo(project, `${CHAPTER_1} Hän vain istui.`);
      expect(controller.view().findings).toHaveLength(4);
      expect(compileTerms).toHaveBeenCalledTimes(1);

      // Another list is compiled again
      const other = { ...project, avoidWords: ['harmaa'] };
      bindTo(other, CHAPTER_1);
      expect(controller.view().findings.map(finding => finding.quote)).toEqual(['harmaa']);
      expect(compileTerms).toHaveBeenCalledTimes(2);
    });
    jest.dontMock(termMatch);
  });

  withAllModules('the default controller runs the local checks over the real modules', () => {
    const controller = createDefaultReviewController();
    const project = makeProject();
    const notify = jest.fn();
    controller.bind({
      project,
      activeChapterId: 'c1',
      liveText: CHAPTER_1,
      selection: null,
      getEditor: () => null,
      getProject: () => project,
      updateChapter: jest.fn(),
      updateProject: jest.fn(),
      propose: jest.fn(),
      askConfirm: jest.fn(),
      visible: true,
      aiOff: true,
      notify
    });

    const view = controller.view();
    expect(view.check.id).toBe('avoid-words');
    expect(view.findings.map(finding => [finding.quote, finding.note])).toEqual([
      ['jotenkin', 'Vältettävä sana: jotenkin'],
      ['vain', 'Vältettävä sana: vain'],
      ['vain', 'Vältettävä sana: vain']
    ]);
    expect(view.blocked).toBe(false);
    expect(controller.highlightProps().items).toHaveLength(3);

    controller.selectCheck(check('long-sentences'));
    expect(controller.view().findings).toEqual([]);
    controller.selectCheck(check('typography-questions'));
    expect(controller.view().localMessage).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Long-manuscript stage P5: Jatkuvuus against Jatkuvuuskirja, over the whole book and with reasoning
// ---------------------------------------------------------------------------

describe('Jatkuvuus over the whole book and with reasoning (stage P5)', () => {
  const continuity = check('continuity');
  const AVAIN = 'Marketta Lind odotti kuistilla. Hänellä oli harmaat silmät.';
  const PALUU = 'Marketta katsoi häntä sinisillä silmillään. Pekka nyökkäsi.';
  // One line of Jatkuvuuskirja as the context builder lists it in a built request
  const LEDGER_PART = {
    id: 'ledger', where: 'user', label: 'Jatkuvuuskirja: aiemmat kirjaukset', state: 'sent', locked: false,
    text: 'K1 | Luku 1 | Fakta | Marketta Lind | Marketalla on harmaat silmät. | ”harmaat silmät”',
    items: [{
      key: 'ledger:e-eyes', label: 'K1', text: 'K1 | Luku 1 | Fakta | Marketta Lind | Marketalla on harmaat silmät. | ”harmaat silmät”',
      ledger: { key: 'K1', id: 'e-eyes', chapterId: 'c1', number: 1, title: 'Avain', quote: 'harmaat silmät', located: true }
    }]
  };
  const EYES_ANSWER = 'LAINAUS: Marketta katsoi häntä sinisillä silmillään.\nVERTAA: harmaat silmät\nLÄHDE: K1\nHUOMIO: Silmät olivat harmaat.';
  // The quick run asks the model about every row once more before it becomes a card (reviewPass.js confirmTask,
  // fix round 2 of the stage): the answer to that second request, when the model stands behind its one row
  const STANDS = '1: saman ihmisen silmien väri on toinen RISTIRIITA';
  const book = () => makeProject({
    structure: [
      { id: 'c1', title: 'Avain', content: AVAIN },
      { id: 'c2', title: 'Salainen', content: 'SALAINEN TEKSTI, jota ei lähetetä.', noAI: true },
      { id: 'c3', title: 'Tyhjä', content: '   ' },
      { id: 'c4', title: 'Paluu', content: PALUU },
      { id: 'osa', title: 'Toinen osa', type: 'folder', content: '', children: [{ id: 'c5', title: 'Jälkeen', content: 'Pekka lähti kotiin illalla.' }] }
    ]
  });
  const BUILT = { parts: [LEDGER_PART], budgetTokens: 4000, charsPerToken: 3, budget: { charsPerToken: 3, calibrated: true } };
  const start = (options = {}) => setup({ project: book(), built: BUILT, ...options });
  const sentChapters = (h) => h.ai.request.mock.calls.map(call => call[0].meta.chapterId);

  test('the chapters are read one after another, each whole; a chapter marked Ei tekoälylle and one without text are not', async () => {
    const h = start();
    const answers = [deferred(), deferred(), deferred(), deferred()];
    h.queue.push(...answers);
    h.controller.selectCheck(check('filler'));

    const started = h.controller.runBook(continuity, { label: 'Tarkista koko kirja' });
    expect(started).toMatchObject({ ok: true, notice: null, total: 3, leftOut: 1 });
    // The picker shows the check that runs, with its own findings only
    expect(h.view().check).toBe(continuity);
    expect(h.view().filter).toEqual({ status: 'open', onlyCheck: true });
    expect(h.view().running).toMatchObject({ here: true, chapterId: 'c1', chapterTitle: 'Avain', book: { label: 'Tarkista koko kirja', index: 1, total: 3 } });
    expect(h.view().book).toBeNull();
    expect(h.ai.request).toHaveBeenCalledTimes(1);

    answers[0].resolve(answer('EI HAVAINTOJA'));
    await settle();
    h.render();
    // The next chapter that may be sent started by itself: the protected one and the empty one are passed
    expect(h.ai.request).toHaveBeenCalledTimes(2);
    expect(h.view().running).toMatchObject({ here: false, chapterId: 'c4', chapterTitle: 'Paluu', book: { index: 2, total: 3 } });

    answers[1].resolve(answer(EYES_ANSWER));
    await settle();
    h.render();
    // The chapter's one row is asked of the model once more before the run goes on: the same chapter still
    expect(h.ai.request).toHaveBeenCalledTimes(3);
    expect(h.ai.request.mock.calls[2][0].meta).toMatchObject({ actionLabel: 'Tarkistus: Jatkuvuus (varmistus)', chapterId: 'c4' });
    expect(h.view().running).toMatchObject({ chapterId: 'c4', book: { index: 2, total: 3 } });
    answers[2].resolve(answer(STANDS));
    await settle();
    h.render();
    // A chapter under a part is a chapter of the book
    expect(h.view().running).toMatchObject({ chapterId: 'c5', book: { index: 3, total: 3 } });
    answers[3].resolve(answer('EI HAVAINTOJA'));
    const summary = await started.done;
    h.render();

    expect(summary).toEqual({
      label: 'Tarkista koko kirja',
      checkId: 'continuity',
      at: '2026-11-16T17:02:00.000Z',
      outcome: 'ok',
      found: 1,
      total: 3,
      leftOut: 1,
      rows: [
        { chapterId: 'c1', number: 1, title: 'Avain', outcome: 'ok', found: 0, message: null },
        { chapterId: 'c4', number: 4, title: 'Paluu', outcome: 'ok', found: 1, message: null },
        { chapterId: 'c5', number: 5, title: 'Jälkeen', outcome: 'ok', found: 0, message: null }
      ]
    });
    expect(h.view().running).toBeNull();
    expect(h.controller.isRunning()).toBe(false);
    expect(h.view().book).toBe(summary);

    // What was sent: the three chapters' own texts, without reasoning; never the protected chapter. The chapter
    // with a row went out twice: the check, and the second look at its row with the same text
    expect(sentChapters(h)).toEqual(['c1', 'c4', 'c4', 'c5']);
    expect(h.ai.request.mock.calls.map(call => payloadOf(call[0]))).toEqual([AVAIN, PALUU, PALUU, 'Pekka lähti kotiin illalla.']);
    for (const call of h.ai.request.mock.calls) {
      expect(call[0]).toMatchObject({ thinking: 'off', temperature: 0, role: 'analysis' });
      expect(JSON.stringify(call[0])).not.toContain('SALAINEN');
    }
    // Each chapter got its own findings and run record, through the tree, also the one that was not open
    const stored = findInTree(h.store.project.structure, 'c4');
    expect(stored.findings).toHaveLength(1);
    expect(stored.findings[0]).toMatchObject({ checkId: 'continuity', kind: 'continuity', located: true, quote: 'Marketta katsoi häntä sinisillä silmillään.' });
    expect(stored.findings[0].ref).toEqual({ kind: 'ledger', id: 'e-eyes', chapterId: 'c1', label: 'Luku 1: Avain', quote: 'harmaat silmät', located: true });
    expect(stored.reviewRuns.continuity).toMatchObject({ outcome: 'ok', found: 1, scope: 'chapter' });
    expect(findInTree(h.store.project.structure, 'c5').reviewRuns.continuity).toMatchObject({ outcome: 'ok', found: 0 });
    expect(findInTree(h.store.project.structure, 'c2')).toEqual({ id: 'c2', title: 'Salainen', content: 'SALAINEN TEKSTI, jota ei lähetetä.', noAI: true });
    expect(findInTree(h.store.project.structure, 'c3')).not.toHaveProperty('reviewRuns');

    h.controller.dismissBook();
    expect(h.view().book).toBeNull();
  });

  test('every chapter of the run is counted by the measurement the first one was planned with', async () => {
    const h = start();
    h.queue.push(answer('EI HAVAINTOJA'), answer('EI HAVAINTOJA'), answer('EI HAVAINTOJA'));
    await h.controller.runBook(continuity, { label: 'Tarkista koko kirja' }).done;
    const calls = h.context.build.mock.calls.map(call => call[0]).filter(args => args.task.id === 'review');
    const of = (chapterId) => calls.filter(args => args.chapterId === chapterId);
    // The first chapter's probe has no measurement to hold; its part, and everything of the later chapters, has
    expect(of('c1')[0].measure).toBeUndefined();
    expect(of('c1').slice(1).every(args => args.measure && args.measure.charsPerToken === 3)).toBe(true);
    for (const id of ['c4', 'c5']) {
      expect(of(id).length).toBeGreaterThanOrEqual(2);
      expect(of(id).every(args => args.measure && args.measure.charsPerToken === 3 && args.measure.calibrated === true)).toBe(true);
    }
  });

  test('Pysäytä ends the whole run: what was read is kept, the later chapters are not sent', async () => {
    const h = start();
    const second = deferred();
    h.queue.push(answer(EYES_ANSWER.replace('Marketta katsoi häntä sinisillä silmillään.', 'Hänellä oli harmaat silmät.')), answer(STANDS), second);
    const started = h.controller.runBook(continuity, { label: 'Tarkista koko kirja' });
    await settle();
    await settle();
    h.render();
    expect(h.view().running).toMatchObject({ chapterId: 'c4', book: { index: 2, total: 3 } });
    h.controller.stop();
    const summary = await started.done;
    expect(summary).toMatchObject({ outcome: 'stopped', total: 3, found: 1 });
    expect(summary.rows.map(row => [row.chapterId, row.outcome])).toEqual([['c1', 'ok'], ['c4', 'stopped']]);
    // The first chapter twice: its check and the second look at its row
    expect(sentChapters(h)).toEqual(['c1', 'c1', 'c4']);
    expect(findInTree(h.store.project.structure, 'c1').findings).toHaveLength(1);
    expect(h.controller.isRunning()).toBe(false);
  });

  // The final check of the lead's fixes, FR-1: a chapter marked while it is read, then Pysäytä: the stop held only
  // without the mark; with it the run went on to the next chapters
  test('marked while it is read, then Pysäytä: the whole run stops, nothing more is sent', async () => {
    const h = start();
    const first = deferred();
    h.queue.push(first, answer('EI HAVAINTOJA'), answer('EI HAVAINTOJA'));
    const started = h.controller.runBook(continuity, { label: 'Tarkista koko kirja' });
    h.store.project = { ...h.store.project, structure: h.store.project.structure.map(entry => (entry.id === 'c1' ? { ...entry, noAI: true } : entry)) };
    h.render();
    h.controller.stop();
    first.resolve(answer('', { cancelled: true }));
    const summary = await started.done;
    expect(sentChapters(h)).toEqual(['c1']);
    expect(summary.outcome).toBe('stopped');
  });

  // FRn-1: a stop before any answer keeps its own words, with no `vastausta ei käytetty`
  test('marked, then Pysäytä before any answer: the row reads as stopped, with no reason of its own', async () => {
    const h = start();
    const first = deferred();
    h.queue.push(first);
    const started = h.controller.runBook(continuity, { label: 'Tarkista koko kirja' });
    h.store.project = { ...h.store.project, structure: h.store.project.structure.map(entry => (entry.id === 'c1' ? { ...entry, noAI: true } : entry)) };
    h.render();
    h.controller.stop();
    first.resolve(answer('', { cancelled: true }));
    const summary = await started.done;
    expect(summary.rows[0]).toMatchObject({ chapterId: 'c1', outcome: 'stopped' });
    expect(summary.rows[0]).not.toHaveProperty('reason');
    const { describeBook } = require('../../src/services/review/chapterReview.js');
    expect(describeBook(summary).lines[0]).toBe('Luku 1: Avain – pysäytettiin');
  });

  // FR-3: the chapter's answer not used reads as cut short there, not as `vertailtavaa ei ollut` or `ei tarkistettu`
  test('marked while it is read, its answer arrives: the chapter reads so, the run goes on and ends cut short', async () => {
    const h = start();
    h.ai.markUnusable = jest.fn(() => true);
    const first = deferred();
    h.queue.push(first, answer('EI HAVAINTOJA'), answer('EI HAVAINTOJA'));
    const started = h.controller.runBook(continuity, { label: 'Tarkista koko kirja' });
    h.store.project = { ...h.store.project, structure: h.store.project.structure.map(entry => (entry.id === 'c1' ? { ...entry, noAI: true } : entry)) };
    h.render();
    first.resolve(answer(EYES_ANSWER));
    const summary = await started.done;
    expect(sentChapters(h)).toEqual(['c1', 'c4', 'c5']);
    expect(summary.outcome).toBe('partial');
    expect(summary.rows[0]).toMatchObject({ chapterId: 'c1', outcome: 'blocked', reason: 'marked_protected' });
    expect(findInTree(h.store.project.structure, 'c1').findings || []).toEqual([]);
    // FR-2: nothing of the dropped answer is stored with the run
    const record = findInTree(h.store.project.structure, 'c1').reviewRuns.continuity;
    expect(record).toMatchObject({ outcome: 'blocked', message: 'Luku merkittiin ”Ei tekoälylle”, joten vastausta ei käytetty.', failedBatches: 0 });
    expect(record).not.toHaveProperty('deniedRows');
    expect(record).not.toHaveProperty('denied');
    expect(record).not.toHaveProperty('unasked');
    const { describeBook } = require('../../src/services/review/chapterReview.js');
    const described = describeBook(summary);
    expect(described.kind).toBe('warn');
    expect(described.title).toMatch(/^Koko kirjan tarkistus jäi kesken: /);
    expect(described.lines[0]).toBe('Luku 1: Avain – luku merkittiin ”Ei tekoälylle”, joten vastausta ei käytetty');
  });

  // The final review, S3-F04: a run cut by Tekoäly pois read `pysäytettiin`, as if the author had stopped it
  test('Tekoäly pois during the run: the chapter and the whole read as cut by the setting, not as stopped', async () => {
    let off = false;
    const h = start({ deps: { aiOffNow: () => off } });
    const second = deferred();
    h.queue.push(answer(EYES_ANSWER.replace('Marketta katsoi häntä sinisillä silmillään.', 'Hänellä oli harmaat silmät.')), answer(STANDS), second);
    const started = h.controller.runBook(continuity, { label: 'Tarkista koko kirja' });
    await settle();
    await settle();
    // Main stops every request when the switch is turned; the answer that still comes is not read
    off = true;
    second.resolve(answer('EI HAVAINTOJA'));
    const summary = await started.done;
    expect(summary).toMatchObject({ outcome: 'stopped', total: 3 });
    expect(summary.rows.map(row => [row.chapterId, row.outcome, row.cutBy || null])).toEqual([['c1', 'ok', null], ['c4', 'stopped', 'ai_off']]);
    const { describeBook, bookReport } = require('../../src/services/review/chapterReview');
    const described = describeBook(summary);
    expect(described.title).toBe('Koko kirjan tarkistus keskeytyi: tarkistettu 1 luku 3:sta, 1 havainto. Tekoäly pois -asetus on päällä.');
    expect(described.lines[1]).toMatch(/^Luku \d+: .+ – keskeytyi\. Tekoäly pois -asetus on päällä\.$/);
    expect(bookReport(summary).text).toBe(described.title);
    // The author's own stop still reads pysäytettiin
    const own = describeBook({ ...summary, rows: summary.rows.map(({ cutBy, ...row }) => row) });
    expect(own.title).toBe('Koko kirjan tarkistus pysäytettiin: tarkistettu 1 luku 3:sta, 1 havainto.');
    expect(own.lines[1]).toMatch(/ – pysäytettiin$/);
  });

  test('a chapter that fails by itself does not end the run; a failure every chapter would meet does', async () => {
    const h = start();
    h.queue.push(failure('http_502', 'Yhdyskäytävä ei vastannut (502).'), answer(EYES_ANSWER), answer(STANDS), answer('EI HAVAINTOJA'));
    const partial = await h.controller.runBook(continuity, { label: 'Tarkista koko kirja' }).done;
    expect(partial).toMatchObject({ outcome: 'partial', found: 1 });
    expect(partial.rows.map(row => [row.chapterId, row.outcome])).toEqual([['c1', 'failed'], ['c4', 'ok'], ['c5', 'ok']]);
    expect(partial.rows[0].message).toBe('Yhdyskäytävä ei vastannut (502).');

    const down = start();
    down.queue.push(failure('unreachable', 'Yhdyskäytävään ei saada yhteyttä.'));
    const failed = await down.controller.runBook(continuity, { label: 'Tarkista koko kirja' }).done;
    expect(failed).toMatchObject({ outcome: 'failed', found: 0, total: 3 });
    expect(failed.rows.map(row => row.chapterId)).toEqual(['c1']);
    expect(down.ai.request).toHaveBeenCalledTimes(1);
  });

  test('a chapter with nothing to be compared with is passed with its reason, and the run goes on', async () => {
    const context = {
      build: jest.fn(({ task, project, chapterId }) => {
        const request = renderReviewRequest(task, task.payload, project.language);
        // The first chapter of a book has nothing before it
        return { ...request, parts: chapterId === 'c1' ? [] : [LEDGER_PART], blocked: null, overBudget: false, dropped: [], totalChars: 100 };
      }),
      isBlocked: () => false,
      noAIMessage: NO_AI
    };
    const h = start({ deps: { context } });
    h.queue.push(answer(EYES_ANSWER), answer(STANDS), answer('EI HAVAINTOJA'));
    const summary = await h.controller.runBook(continuity, { label: 'Tarkista koko kirja' }).done;
    expect(summary.outcome).toBe('ok');
    expect(summary.rows.map(row => [row.chapterId, row.outcome, row.found])).toEqual([['c1', 'blocked', 0], ['c4', 'ok', 1], ['c5', 'ok', 0]]);
    expect(summary.rows[0].message).toMatch(/^Ei vertailtavaa: /);
    expect(sentChapters(h)).toEqual(['c4', 'c4', 'c5']);

    // Nothing to compare with anywhere: the run says so, and it is not a failure of the model
    const none = start({ deps: { context: { ...context, build: jest.fn(({ task, project }) => ({ ...renderReviewRequest(task, task.payload, project.language), parts: [], blocked: null, overBudget: false, dropped: [], totalChars: 100 })) } } });
    expect(await none.controller.runBook(continuity, { label: 'Tarkista koko kirja' }).done).toMatchObject({ outcome: 'blocked', found: 0 });
    expect(none.ai.request).not.toHaveBeenCalled();
  });

  test('a chapter marked Ei tekoälylle, emptied or removed while the run is going on is passed', async () => {
    const h = start();
    const first = deferred();
    h.queue.push(first, answer('EI HAVAINTOJA'));
    const started = h.controller.runBook(continuity, { label: 'Tarkista koko kirja' });
    // While the first chapter is read the author protects the next one
    h.store.project = { ...h.store.project, structure: updateInTree(h.store.project.structure, 'c4', chapter => ({ ...chapter, noAI: true })) };
    h.render();
    first.resolve(answer('EI HAVAINTOJA'));
    const summary = await started.done;
    expect(summary.rows.map(row => [row.chapterId, row.outcome])).toEqual([['c1', 'ok'], ['c4', 'blocked'], ['c5', 'ok']]);
    expect(summary.rows[1].message).toBe(NO_AI);
    // Left out by the author's own mark, like the chapters that were protected from the start: not a failure
    expect(summary.outcome).toBe('ok');
    expect(sentChapters(h)).toEqual(['c1', 'c5']);
    expect(JSON.stringify(h.ai.request.mock.calls)).not.toContain(PALUU);
  });

  test('the run is refused with its reason: another run, Tekoäly pois, nothing to read, a check without a model', async () => {
    const h = start();
    h.queue.push(deferred());
    expect(h.controller.runBook(continuity).ok).toBe(true);
    expect(h.controller.runBook(continuity)).toEqual({ ok: false, notice: 'Edellinen tarkistus on vielä käynnissä.', done: null });
    h.controller.stop();
    await settle();

    const off = start();
    off.set({ aiOff: true });
    expect(off.controller.runBook(continuity)).toEqual({ ok: false, notice: 'Tekoäly pois -asetus on päällä.', done: null });

    const secret = setup({ project: makeProject({ structure: [{ id: 'c1', title: 'A', content: 'Teksti.', noAI: true }, { id: 'c2', title: 'B', content: 'Toinen.', noAI: true }] }), built: BUILT });
    expect(secret.controller.runBook(continuity)).toEqual({ ok: false, notice: 'Kaikki luvut on merkitty ”Ei tekoälylle”. Mitään ei lähetetä.', done: null });
    expect(secret.ai.request).not.toHaveBeenCalled();

    const empty = setup({ project: makeProject({ structure: [{ id: 'c1', title: 'A', content: '' }] }), built: BUILT });
    expect(empty.controller.runBook(continuity)).toEqual({ ok: false, notice: 'Kirjassa ei ole tarkistettavaa tekstiä.', done: null });
    expect(start().controller.runBook(check('long-sentences'))).toEqual({ ok: false, notice: null, done: null });
  });

  test('another project opens during the run: nothing is written, and the run answers dropped', async () => {
    const h = start();
    const first = deferred();
    h.queue.push(first);
    const started = h.controller.runBook(continuity, { label: 'Tarkista koko kirja' });
    h.controller.reset();
    const summary = await started.done;
    expect(summary).toMatchObject({ outcome: 'dropped', found: 0, rows: [] });
    expect(h.counters.updateChapter).toBe(0);
    expect(h.view().book).toBeNull();
  });

  test('Tarkista perusteellisesti: the same check with reasoning; the picker keeps the check itself', async () => {
    const h = start({ chapterId: 'c4' });
    h.controller.selectCheck(continuity);
    const slow = deferred();
    h.queue.push(slow, answer('EI HAVAINTOJA'));
    const started = h.controller.runCheck(continuity, { thorough: true });
    expect(started.ok).toBe(true);
    expect(h.view().check).toBe(continuity);
    expect(h.view().running).toMatchObject({ here: true, checkLabel: 'Jatkuvuus', thorough: true });

    const sent = h.ai.request.mock.calls[0][0];
    expect(sent).not.toHaveProperty('thinking');
    expect(sent).not.toHaveProperty('temperature');
    expect(sent.meta.actionLabel).toBe('Tarkistus: Jatkuvuus (perusteellinen)');
    expect(sent.system).not.toContain('Käy taustatiedot läpi kerran.');
    // The answer and the whole reasoning reserve, capped at half of the room: 2000 + min(10 000, 4000 / 2)
    expect(sent.maxTokens).toBe(4000);
    // One request: the slow run is not sent again with a doubled limit when reasoning used the whole of it
    // (review of stage P5, C-06 and A-03: the resend made a clean chapter a wait of 14 min 41 s)
    expect(sent.retryOnEmpty).toBe(false);
    // The progress line counts from here
    expect(h.view().running.startedAt).toBe('2026-11-16T17:02:00.000Z');

    slow.resolve(answer(EYES_ANSWER));
    const summary = await started.done;
    h.render();
    expect(summary).toMatchObject({ checkId: 'continuity', outcome: 'ok', found: 1, thorough: true });
    // Its findings are the check's findings: one list, one run record
    expect(h.chapter().findings.map(finding => [finding.checkId, finding.checkLabel])).toEqual([['continuity', 'Jatkuvuus']]);
    expect(Object.keys(h.chapter().reviewRuns)).toEqual(['continuity']);

    // Tarkista after it is the quick check again
    expect(h.controller.run()).toBe(true);
    expect(h.ai.request.mock.calls[1][0]).toMatchObject({ thinking: 'off', temperature: 0, retryOnEmpty: true });
    expect(h.ai.request.mock.calls[1][0].system).toContain('Käy taustatiedot läpi kerran.');
    await settle();
    // A check that has no slower form is not run in its place
    expect(h.controller.runCheck(check('filler'), { thorough: true })).toEqual({ ok: false, notice: null, done: null });
  });

  test('the thorough run reads the panel\'s scope: the selection when that is asked for and there is one', async () => {
    // A selection is widened to whole paragraphs: the second paragraph alone
    const two = `${PALUU}\n\nIllalla Pekka lähti kotiin.`;
    const project = book();
    project.structure[3] = { ...project.structure[3], content: two };
    const h = start({ chapterId: 'c4', project });
    h.editor.selectionStart = two.indexOf('Illalla');
    h.editor.selectionEnd = two.length;
    h.queue.push(answer('EI HAVAINTOJA'));
    const started = h.controller.runCheck(continuity, { thorough: true, scope: 'selection' });
    expect(payloadOf(h.ai.request.mock.calls[0][0])).toBe('Illalla Pekka lähti kotiin.');
    await started.done;
    expect(h.chapter().reviewRuns.continuity.scope).toBe('selection');
  });

  test('the rules speak of Jatkuvuuskirja only when the chapters before hold confirmed entries; the preview says the same', async () => {
    const counts = { c4: 3 };
    const ledger = {
      confirmedBeforeCount: jest.fn((_project, chapterId) => counts[chapterId] || 0),
      numberedChapters: (project) => project.structure.map((chapter, index) => ({ chapter, id: chapter.id, number: index + 1, title: chapter.title }))
    };
    const h = start({ chapterId: 'c4', deps: { ledger } });
    h.controller.selectCheck(continuity);
    expect(h.controller.preview().task.rules.join('\n')).toContain('<jatkuvuuskirja> on kirjailijan vahvistamia kirjauksia');
    await h.runWith(answer('EI HAVAINTOJA'));
    expect(h.ai.request.mock.calls[0][0].system).toContain('kirjauksen tunnus (esimerkiksi K12)');
    expect(ledger.confirmedBeforeCount).toHaveBeenCalledWith(expect.objectContaining({ title: 'Järven kirja' }), 'c4');

    h.open('c5');
    expect(h.controller.preview().task.rules.join('\n')).not.toContain('jatkuvuuskirja');
    await h.runWith(answer('EI HAVAINTOJA'));
    expect(h.ai.request.mock.calls[1][0].system).not.toContain('jatkuvuuskirja');
    expect(h.ai.request.mock.calls[1][0].system).toContain('Käy taustatiedot läpi kerran.');
    // Another check is not asked about the ledger at all
    ledger.confirmedBeforeCount.mockClear();
    h.controller.selectCheck(check('filler'));
    await h.runWith(answer('EI HAVAINTOJA'));
    expect(ledger.confirmedBeforeCount).not.toHaveBeenCalled();
  });

  test('the thorough run that ends at its limit is a failure told in its own words, after one request', async () => {
    const h = start({ chapterId: 'c4' });
    h.controller.selectCheck(continuity);
    h.queue.push(answer('', { truncated: true, sawThinking: true, stopReason: 'max_tokens' }));
    const summary = await h.controller.runCheck(continuity, { thorough: true }).done;
    h.render();
    expect(h.ai.request).toHaveBeenCalledTimes(1);
    expect(summary).toMatchObject({ outcome: 'failed', thorough: true, reasons: ['reasoning-exhausted'] });
    expect(summary.message).toBe('Mallin päättely täytti koko mallin ikkunan, eikä vastausta tullut. Näin käy usein luvussa, jossa ristiriitoja ei ole: tavallinen Tarkista vastaa silloin nopeasti.');
    expect(h.view().lastRun).toMatchObject({ kind: 'error', outcome: 'failed' });
    expect(h.view().lastRun.lines[1]).toBe(summary.message);
  });

  // Review of stage P5, A-01, A-04 and C-02: what was left out, and what the chapter was compared with. Ruling
  // K-3 at the close of the stage: the rows are kept with the run's record, not in the session's memory
  test('the run\'s line says how many rows the model denied itself, and the rows are kept with the run\'s record', async () => {
    const DENYING = [
      EYES_ANSWER,
      '',
      'LAINAUS: Pekka nyökkäsi.',
      'LÄHDE: K1',
      'HUOMIO: Nyökkäys ei liity K1:een; ei ristiriitaa.'
    ].join('\n');
    const h = start({ chapterId: 'c4' });
    h.controller.selectCheck(continuity);
    await h.runWith(answer(DENYING), answer(STANDS));
    h.render();
    const record = h.chapter().reviewRuns.continuity;
    expect(record).toMatchObject({ outcome: 'ok', found: 1, denied: 1 });
    expect(record).not.toHaveProperty('basis');
    expect(record).not.toHaveProperty('unasked');
    // The row itself is in the record: its quote and its note, the entry named as the author knows it
    expect(record.deniedRows).toEqual([{ quote: 'Pekka nyökkäsi.', note: 'Nyökkäys ei liity kirjaukseen (Luku 1: Avain); ei ristiriitaa.' }]);
    expect(h.view().lastRun.lines).toEqual([
      'Tarkistettu <17:02>. 1 havainto.',
      'Malli listasi 1 kohdan, jota se ei lopulta pitänyt ristiriitana. Sitä ei näytetä havaintona.'
    ]);
    expect(h.view().lastRun.denied).toEqual([{ quote: 'Pekka nyökkäsi.', note: 'Nyökkäys ei liity kirjaukseen (Luku 1: Avain); ei ristiriitaa.' }]);
    expect(h.view().findings).toHaveLength(1);

    // The next run without such rows clears them
    await h.runWith(answer('EI HAVAINTOJA'));
    h.render();
    expect(h.view().lastRun.denied).toEqual([]);
    expect(h.chapter().reviewRuns.continuity).not.toHaveProperty('denied');
    expect(h.chapter().reviewRuns.continuity).not.toHaveProperty('deniedRows');
    await h.runWith(answer('LAINAUS: Pekka nyökkäsi.\nLÄHDE: K1\nHUOMIO: Ei ristiriitaa.'));
    h.render();
    expect(h.view().lastRun.denied).toHaveLength(1);
    expect(h.view().lastRun.lines).toEqual(['Tarkistettu <17:02>. Ei havaintoja.', 'Malli listasi 1 kohdan, jota se ei lopulta pitänyt ristiriitana. Sitä ei näytetä havaintona.']);
    // The session ends (another project was opened and this one again): the rows are read from the record
    h.controller.reset();
    h.render();
    h.controller.selectCheck(continuity);
    expect(h.view().lastRun.lines[1]).toBe('Malli listasi 1 kohdan, jota se ei lopulta pitänyt ristiriitana. Sitä ei näytetä havaintona.');
    expect(h.view().lastRun.denied).toEqual([{ quote: 'Pekka nyökkäsi.', note: 'Ei ristiriitaa.' }]);
    // A row the model took back when asked again says so, also after the session
    await h.runWith(answer(EYES_ANSWER), answer('1: eri valo, sama väri EI RISTIRIITAA'));
    h.render();
    expect(h.chapter().reviewRuns.continuity.deniedRows).toEqual([{ quote: 'Marketta katsoi häntä sinisillä silmillään.', note: 'Silmät olivat harmaat.', second: true }]);
    h.controller.reset();
    h.render();
    h.controller.selectCheck(continuity);
    expect(h.view().lastRun.denied).toEqual([{ quote: 'Marketta katsoi häntä sinisillä silmillään.', note: 'Silmät olivat harmaat.', second: true }]);
    // A record of stage P5 has the count and no rows: the line stands, the list is empty
    const { deniedRows, ...countOnly } = h.chapter().reviewRuns.continuity;
    h.store.project = { ...h.store.project, structure: h.store.project.structure.map(function strip(entry) {
      if (entry.id === 'c4') return { ...entry, reviewRuns: { continuity: countOnly } };
      return Array.isArray(entry.children) ? { ...entry, children: entry.children.map(strip) } : entry;
    }) };
    h.render();
    expect(deniedRows).toHaveLength(1);
    expect(h.view().lastRun.denied).toEqual([]);
    expect(h.view().lastRun.lines[1]).toContain('Malli listasi 1 kohdan');
    // Tyhjennä takes the record, and the rows with it
    h.controller.selectCheck(continuity);
    await h.controller.clearCheck();
    h.render();
    expect(h.chapter().reviewRuns.continuity).toBeUndefined();
    expect(h.view().lastRun.denied).toEqual([]);
  });

  // Ruling K-2 at the close of stage P5: a second question that failed was silent, and the run's usage row took
  // the failed request's outcome
  test('a second question that fails is said on the tab, and the run is still what its first answer made it', async () => {
    const h = start({ chapterId: 'c4' });
    h.controller.selectCheck(continuity);
    await h.runWith(answer(EYES_ANSWER), failure('http_502', 'Yhdyskäytävä ei vastannut (502).'));
    h.render();
    expect(h.ai.request).toHaveBeenCalledTimes(2);
    // The second request is marked as one the run does not depend on (the usage row keeps the run's outcome)
    expect(h.ai.request.mock.calls[0][0].meta.aside).toBeUndefined();
    expect(h.ai.request.mock.calls[1][0].meta).toMatchObject({ aside: true, actionLabel: 'Tarkistus: Jatkuvuus (varmistus)', runId: h.ai.request.mock.calls[0][0].meta.runId });
    const record = h.chapter().reviewRuns.continuity;
    expect(record).toMatchObject({ outcome: 'ok', found: 1, unasked: 1 });
    expect(h.view().lastRun).toMatchObject({ kind: 'ok', outcome: 'ok' });
    expect(h.view().lastRun.lines).toEqual([
      'Tarkistettu <17:02>. 1 havainto.',
      'Listatusta kohdasta ei saatu mallilta toista vastausta, joten se näytetään sellaisena kuin malli sen ensin listasi.'
    ]);
    expect(h.view().findings).toHaveLength(1);

    // An answer that says nothing readable of any row is no answer either; a readable one clears the line
    await h.runWith(answer(EYES_ANSWER), answer('En osaa sanoa.'));
    h.render();
    expect(h.chapter().reviewRuns.continuity).toMatchObject({ outcome: 'ok', unasked: 1 });
    await h.runWith(answer(EYES_ANSWER), answer(STANDS));
    h.render();
    expect(h.chapter().reviewRuns.continuity).not.toHaveProperty('unasked');
    expect(h.view().lastRun.lines).toEqual(['Tarkistettu <17:02>. 1 havainto.']);
  });

  // Review of stage P6–P7, A-08: the book's result was silent about a chapter whose rows were not asked again
  test('a run over the book carries, chapter by chapter, that the listed rows could not be asked again', async () => {
    const h = start();
    // Avain: nothing listed. Paluu: one row, and the second question fails. Jälkeen: nothing listed.
    h.queue.push(answer('EI HAVAINTOJA'), answer(EYES_ANSWER), failure('http_502', 'Yhdyskäytävä ei vastannut (502).'), answer('EI HAVAINTOJA'));
    const summary = await h.controller.runBook(continuity, { label: 'Tarkista koko kirja' }).done;
    expect(summary).toMatchObject({ outcome: 'ok', found: 1 });
    expect(summary.rows).toEqual([
      { chapterId: 'c1', number: 1, title: 'Avain', outcome: 'ok', found: 0, message: null },
      { chapterId: 'c4', number: 4, title: 'Paluu', outcome: 'ok', found: 1, message: null, unasked: 1 },
      { chapterId: 'c5', number: 5, title: 'Jälkeen', outcome: 'ok', found: 0, message: null }
    ]);
    const { describeBook, bookReport } = require('../../src/services/review/chapterReview');
    expect(describeBook(summary).lines).toEqual([
      'Luku 1: Avain – ei havaintoja',
      'Luku 4: Paluu – 1 havainto, listattuja kohtia ei voitu kysyä mallilta uudelleen',
      'Luku 5: Jälkeen – ei havaintoja',
      '1 luku on merkitty ”Ei tekoälylle”, joten sitä ei tarkistettu.'
    ]);
    expect(bookReport(summary).detail).toContain('Listattuja kohtia ei voitu kysyä mallilta uudelleen: Luku 4: Paluu.');
  });

  test('a chapter compared with no entry of Jatkuvuuskirja says so in its result and before the run; the first chapter does not', async () => {
    const SUMMARY_PART = {
      id: 'summaries', where: 'user', label: 'tiivistelmät', state: 'sent', locked: false, text: 'Luku 1: Avain – Marketta odottaa.',
      items: [{ key: 'summary:c1', label: 'Luku 1: Avain', text: 'Luku 1: Avain – Marketta odottaa.' }]
    };
    // The book's own numbering (a chapter under a part is a chapter), and no confirmed entry anywhere
    const none = { confirmedBeforeCount: () => 0, numberedChapters: require('../../src/services/story/ledger').numberedChapters };
    const h = start({ chapterId: 'c4', built: { ...BUILT, parts: [SUMMARY_PART] }, deps: { ledger: none } });
    h.controller.selectCheck(continuity);
    // Before the run: the panel reads this flag and says what the check will be compared with
    expect(h.controller.preview().ledger).toBe(false);
    await h.runWith(answer('EI HAVAINTOJA'));
    h.render();
    expect(h.chapter().reviewRuns.continuity).toMatchObject({ outcome: 'ok', found: 0, basis: 'no-entries' });
    expect(h.view().lastRun.lines).toEqual([
      'Tarkistettu <17:02>. Ei havaintoja.',
      'Aiemmissa luvuissa ei ole vahvistettuja Jatkuvuuskirjan kirjauksia, joten lukua verrattiin vain Tarinakansioon ja aiempien lukujen tiivistelmiin.'
    ]);

    // The first chapter of the book has no chapter before it: nothing is missing there
    h.open('c1');
    await h.runWith(answer('EI HAVAINTOJA'));
    h.render();
    expect(h.chapter().reviewRuns.continuity).not.toHaveProperty('basis');
    expect(h.view().lastRun.lines).toEqual(['Tarkistettu <17:02>. Ei havaintoja.']);

    // Tarkista koko kirja carries it to the book's result: every chapter after the first was read without entries
    const whole = start({ built: { ...BUILT, parts: [SUMMARY_PART] }, deps: { ledger: none } });
    whole.queue.push(answer('EI HAVAINTOJA'), answer('EI HAVAINTOJA'), answer('EI HAVAINTOJA'));
    const bookSummary = await whole.controller.runBook(continuity, { label: 'Tarkista koko kirja' }).done;
    expect(bookSummary.rows.map(row => [row.chapterId, row.outcome, row.basis])).toEqual([
      ['c1', 'ok', undefined], ['c4', 'ok', 'no-entries'], ['c5', 'ok', 'no-entries']
    ]);

    // Entries before the chapter, and none of them in the request
    const some = { ...none, confirmedBeforeCount: () => 3 };
    const other = start({ chapterId: 'c4', built: { ...BUILT, parts: [SUMMARY_PART] }, deps: { ledger: some } });
    other.controller.selectCheck(continuity);
    expect(other.controller.preview().ledger).toBe(true);
    await other.runWith(answer('EI HAVAINTOJA'));
    other.render();
    expect(other.view().lastRun.lines[1]).toBe('Pyynnössä ei ollut Jatkuvuuskirjan kirjauksia, joten lukua verrattiin vain Tarinakansioon ja aiempien lukujen tiivistelmiin.');
    // With entries in the request nothing is said, and another check's preview has no such flag
    const full = start({ chapterId: 'c4', deps: { ledger: some } });
    full.controller.selectCheck(continuity);
    await full.runWith(answer('EI HAVAINTOJA'));
    full.render();
    expect(full.view().lastRun.lines).toEqual(['Tarkistettu <17:02>. Ei havaintoja.']);
    full.controller.selectCheck(check('filler'));
    expect(full.controller.preview()).not.toHaveProperty('ledger');
  });

  // Fix round 2 of stage P5 (A-01, A-02): the second look at the rows of the quick run
  test('a row the model takes back when asked again is no finding: it is counted and listed with the rows that deny themselves', async () => {
    const h = start({ chapterId: 'c4' });
    h.controller.selectCheck(continuity);
    await h.runWith(
      answer(`${EYES_ANSWER}\n\nLAINAUS: Pekka nyökkäsi.\nVERTAA: harmaat silmät\nLÄHDE: K1\nHUOMIO: Nyökkäys on ristiriidassa K1:n kanssa.`),
      answer('1: saman ihmisen silmien väri on toinen RISTIRIITA\n2: eri asia, nyökkäys ja silmien väri EI RISTIRIITAA')
    );
    await settle();
    h.render();
    expect(h.ai.request).toHaveBeenCalledTimes(2);
    expect(h.ai.request.mock.calls.map(call => call[0].meta.actionLabel)).toEqual(['Tarkistus: Jatkuvuus', 'Tarkistus: Jatkuvuus (varmistus)']);
    // Both requests of the run go to the analysis role without reasoning, and may be sent again when empty
    for (const call of h.ai.request.mock.calls) expect(call[0]).toMatchObject({ role: 'analysis', thinking: 'off', temperature: 0, retryOnEmpty: true });
    expect(h.chapter().reviewRuns.continuity).toMatchObject({ outcome: 'ok', found: 1, denied: 1 });
    expect(h.chapter().findings.map(finding => finding.quote)).toEqual(['Marketta katsoi häntä sinisillä silmillään.']);
    expect(h.view().lastRun.lines).toEqual([
      'Tarkistettu <17:02>. 1 havainto.',
      'Malli listasi 1 kohdan, jota se ei lopulta pitänyt ristiriitana. Sitä ei näytetä havaintona.'
    ]);
    // The row says that it was taken back at the second look; a row that denied itself has no such mark
    expect(h.view().lastRun.denied).toEqual([{ quote: 'Pekka nyökkäsi.', note: 'Nyökkäys on ristiriidassa kirjauksen (Luku 1: Avain) kanssa.', second: true }]);

    // A clean chapter: every row taken back reads as a chapter without findings
    await h.runWith(answer(EYES_ANSWER), answer('1: EI RISTIRIITAA'));
    await settle();
    h.render();
    expect(h.chapter().findings || []).toEqual([]);
    expect(h.view().lastRun.lines).toEqual([
      'Tarkistettu <17:02>. Ei havaintoja.',
      'Malli listasi 1 kohdan, jota se ei lopulta pitänyt ristiriitana. Sitä ei näytetä havaintona.'
    ]);
    // The slower run asks once
    h.queue.push(answer(EYES_ANSWER), answer('1: EI RISTIRIITAA'));
    const slow = await h.controller.runCheck(continuity, { thorough: true }).done;
    expect(slow).toMatchObject({ outcome: 'ok', found: 1, thorough: true });
    expect(h.ai.request).toHaveBeenCalledTimes(5);
    h.queue.length = 0;
  });

  test('Analysoi luku runs Jatkuvuus with the other checks since it is sent without reasoning', async () => {
    const { analysisChecks } = require('../../src/services/review/reviewChecks');
    const h = start({ chapterId: 'c4' });
    const set = analysisChecks('fiction');
    h.queue.push(...set.flatMap(item => (item.id === 'continuity' ? [answer(EYES_ANSWER), answer(STANDS)] : [answer('EI HAVAINTOJA')])));
    const summary = await h.controller.runSet(set, { label: 'Analysoi luku' }).done;
    expect(summary.rows.map(row => [row.checkId, row.outcome, row.found])).toEqual([
      ['filler', 'ok', 0], ['cliche', 'ok', 0], ['dialogue', 'ok', 0], ['continuity', 'ok', 1], ['reading-feedback', 'ok', 0]
    ]);
    // Jatkuvuus, the second look at its row and Lukupalaute (since the P11 follow-up 1) go without reasoning
    const quiet = h.ai.request.mock.calls.filter(call => call[0].thinking === 'off').map(call => call[0].meta.actionLabel);
    expect(quiet).toEqual(['Tarkistus: Jatkuvuus', 'Tarkistus: Jatkuvuus (varmistus)', 'Tarkistus: Lukupalaute']);
  });
});

describe('Nimen kirjoitusasu: the naming rule of the old consistency check as a check without a model (stage P5)', () => {
  const naming = check('name-variation');
  const TEXT_1 = 'Illalla tuli Katarina kotiin. Sitten Katarinan veli soitti.';

  test('the hits of the rule are listed for the open chapter\'s live text, and a decision on one sticks', () => {
    const nameVariations = jest.fn((_project, value) => Array.from(value.matchAll(/Katarina\p{L}*/gu), match => ({
      from: match.index, to: match.index + match[0].length, text: match[0], name: 'Katariina', variant: 'Katarina'
    })));
    const h = setup({
      project: makeProject({ characters: [{ id: 'h1', name: 'Katariina Lehto' }], structure: [{ id: 'c1', title: 'Laituri', content: TEXT_1 }] }),
      deps: { nameVariations }
    });
    h.controller.selectCheck(naming);
    expect(h.quotes()).toEqual(['Katarina', 'Katarinan']);
    expect(h.view().findings[0]).toMatchObject({ kind: 'local', checkId: 'name-variation', located: true, note: 'Nimi on muualla kirjoitettu ”Katariina”.', suggestion: null });
    expect(nameVariations).toHaveBeenLastCalledWith(h.store.project, TEXT_1, 'c1');
    expect(h.ai.request).not.toHaveBeenCalled();

    // The list follows the text as it is typed
    h.type('Illalla tuli Katariina kotiin. Sitten Katarinan veli soitti.');
    expect(h.quotes()).toEqual(['Katarinan']);
    // Eri mieltä: the name is written so on purpose, and the hit is not listed as open again
    h.controller.setStatus(h.view().findings[0].id, 'disagree');
    h.render();
    expect(h.quotes()).toEqual([]);
    expect(h.chapter().findings).toHaveLength(1);
  });

  test('without people to compare with, and without the rule, the check says so and lists nothing', () => {
    const none = setup({ project: makeProject({ structure: [{ id: 'c1', title: 'Laituri', content: TEXT_1 }] }), deps: { nameVariations: () => [] } });
    none.controller.selectCheck(naming);
    expect(none.view().findings).toEqual([]);
    expect(none.view().localMessage).toBe('Hahmoja ei ole vielä lisätty, joten nimiä ei voi verrata.');
    // The persons of Tarinakansio are people too
    const folder = setup({
      project: makeProject({ codex: [{ id: 'x', type: 'hahmo', name: 'Katariina' }], structure: [{ id: 'c1', title: 'Laituri', content: TEXT_1 }] }),
      deps: { nameVariations: () => [] }
    });
    folder.controller.selectCheck(naming);
    expect(folder.view().localMessage).toBeNull();
    const bare = setup({ project: makeProject({ characters: [{ id: 'h1', name: 'Katariina' }] }) });
    bare.controller.selectCheck(naming);
    expect(bare.view().localMessage).toBe('Nimien tarkistin ei ole käytettävissä.');
    // A nonfiction project keeps its people as henkilö entries, and is spoken to in its own words (fix round 1, C-05)
    const book = (codex) => makeProject({ genre: 'nonfiction', codex, structure: [{ id: 'c1', title: 'Johdanto', content: TEXT_1 }] });
    const persons = setup({ project: book([{ id: 'x', type: 'henkilo', name: 'Katariina Lind' }]), deps: { nameVariations: () => [] } });
    persons.controller.selectCheck(naming);
    expect(persons.view().localMessage).toBeNull();
    const terms = setup({ project: book([{ id: 't', type: 'termi', name: 'Katariina' }]), deps: { nameVariations: () => [] } });
    terms.controller.selectCheck(naming);
    expect(terms.view().localMessage).toBe('Henkilöitä ei ole vielä lisätty, joten nimiä ei voi verrata.');
  });
});

// Long-manuscript stage P6: Voikko's base forms reach the controller as `deps.lemmas` (the app's lemma cache)
describe('Voikko\'s base forms: awaited before a model check, and followed by Nimen kirjoitusasu (stage P6)', () => {
  test('a model check waits for the base forms of its chapter\'s text before anything is built or sent', async () => {
    let release;
    const ready = jest.fn(() => new Promise((resolve) => { release = resolve; }));
    const h = setup({ deps: { lemmas: { table: () => null, ready } } });
    h.controller.selectCheck(check('filler'));
    h.queue.push(answer(FILLER_ANSWER));
    expect(h.controller.run()).toBe(true);
    await settle();
    // Asked once, for the open chapter and the text the run reads, and for the words of the check's
    // instruction: mentions are looked for in it too (review of the stage, C-05)
    expect(ready).toHaveBeenCalledTimes(1);
    expect(ready.mock.calls[0][0]).toEqual({ project: h.store.project, chapterId: 'c1', text: CHAPTER_1, words: [check('filler').instruction] });
    expect(check('filler').instruction).toMatch(/täytesanat/);
    // Nothing was planned, built for sending or sent while the wait lasts, and the tab shows the run
    expect(h.ai.request).not.toHaveBeenCalled();
    expect(h.view().running).toMatchObject({ here: true, batches: 0 });
    release(true);
    await settle();
    h.render();
    expect(h.ai.request).toHaveBeenCalledTimes(1);
    expect(h.view().running).toBeNull();
    expect(h.quotes()).toEqual(['Hän vain katsoi merta.', 'Lopuksi hän vain lähti kotiin.']);
  });

  test('nothing to wait for, a wait that ran out and a wait that failed all let the run go on', async () => {
    for (const ready of [() => null, () => Promise.resolve(false), () => Promise.reject(new Error('Voikko kaatui')), () => { throw new Error('rikki'); }]) {
      const h = setup({ deps: { lemmas: { table: () => null, ready } } });
      h.controller.selectCheck(check('filler'));
      await h.runWith(answer(FILLER_ANSWER));
      expect(h.ai.request).toHaveBeenCalledTimes(1);
      expect(h.chapter().reviewRuns.filler.outcome).toBe('ok');
    }
    // Pysäytä during the wait: nothing is sent
    let release;
    const h = setup({ deps: { lemmas: { table: () => null, ready: () => new Promise((resolve) => { release = resolve; }) } } });
    h.controller.selectCheck(check('filler'));
    h.queue.push(answer(FILLER_ANSWER));
    h.controller.run();
    await settle();
    h.controller.stop();
    release(true);
    await settle();
    h.render();
    expect(h.ai.request).not.toHaveBeenCalled();
    expect(h.chapter().reviewRuns.filler.outcome).toBe('stopped');
  });

  test('the hits of Nimen kirjoitusasu are read again when the table of base forms is another one', () => {
    let table = null;
    const nameVariations = jest.fn(() => []);
    const h = setup({
      project: makeProject({ characters: [{ id: 'h1', name: 'Pekka' }], structure: [{ id: 'c1', title: 'Laituri', content: 'Illalla tuli Peka ja istui. Sitten Pekan veli soitti.' }] }),
      deps: { nameVariations, lemmas: { table: () => table, ready: () => null } }
    });
    h.controller.selectCheck(check('name-variation'));
    h.view();
    const before = nameVariations.mock.calls.length;
    // Nothing changed: the view is the memoised one
    h.render();
    h.view();
    expect(nameVariations).toHaveBeenCalledTimes(before);
    // The cache's table grew (a new Map): the same project and text are read again
    table = new Map([['pekan', ['pekka']]]);
    h.render();
    h.view();
    expect(nameVariations).toHaveBeenCalledTimes(before + 1);
    h.view();
    expect(nameVariations).toHaveBeenCalledTimes(before + 1);
  });
});

// ---------------------------------------------------------------------------
// The P11 follow-up 1 (backlog of A3 and A5 in the contract)
// ---------------------------------------------------------------------------

describe('the P11 follow-up 1', () => {
  test('only a run on the whole chapter marks it as read (reviewRead); a run on a selection does not', async () => {
    const h = setup();
    h.controller.selectCheck(check('filler'));
    h.controller.setScope('selection');
    h.editor.selectionStart = CHAPTER_1.indexOf('Hän vain');
    h.editor.selectionEnd = CHAPTER_1.indexOf('merta.') + 'merta.'.length;
    await h.runWith(answer('LAINAUS: Hän vain katsoi merta.\nHUOMIO: Vain on täytesana.\nEHDOTUS: Hän katsoi merta.'));
    expect(h.chapter().reviewRuns.filler).toMatchObject({ outcome: 'ok', scope: 'selection' });
    expect(h.chapter()).not.toHaveProperty('reviewRead');
    h.controller.setScope('chapter');
    await h.runWith(answer('EI HAVAINTOJA'));
    expect(Object.keys(h.chapter().reviewRead)).toEqual(['filler']);
  });

  test('a check cut by Tekoäly pois reads cut, with the reason, never ei havaintoja (review A-06 of P3)', async () => {
    let off = false;
    const h = setup({ deps: { aiOffNow: () => off } });
    const pending = deferred();
    h.queue.push(pending);
    const done = h.controller.runSet(['filler', 'cliche'].map(check), { label: 'Analysoi luku' }).done;
    await settle();
    // Main stops the requests when the switch is turned; an answer that still comes is not read as a run that ended
    off = true;
    pending.resolve(answer('EI HAVAINTOJA'));
    const summary = await done;
    expect(summary.rows).toEqual([
      expect.objectContaining({ checkId: 'filler', outcome: 'stopped', cutBy: 'ai_off', found: 0 }),
      expect.objectContaining({ checkId: 'cliche', outcome: 'skipped' })
    ]);
    const { describeSet, analysisReport } = require('../../src/services/review/chapterReview');
    expect(describeSet(summary)).toEqual({
      kind: 'warn',
      title: 'Analysoi luku keskeytyi. Havaintoja voi puuttua.',
      lines: ['Täytesanat: keskeytyi. Tekoäly pois -asetus on päällä.', 'Kliseet: ei ajettu']
    });
    expect(analysisReport(summary, 'Laituri')).toMatchObject({ kind: 'info', text: 'Analyysi keskeytyi luvussa ”Laituri”. Tekoäly pois -asetus on päällä.' });
    // The env says it too, after the app's next render
    const again = setup();
    again.controller.selectCheck(check('filler'));
    const slow = deferred();
    again.queue.push(slow);
    again.controller.run();
    await settle();
    again.set({ aiOff: true });
    slow.resolve(answer(FILLER_ANSWER));
    await settle();
    expect(again.chapter().reviewRuns.filler).toMatchObject({ outcome: 'stopped', message: 'Tekoäly pois -asetus on päällä.' });
  });

  test('a stop by the author still reads pysäytettiin', async () => {
    const h = setup();
    const pending = deferred();
    h.queue.push(pending);
    const done = h.controller.runSet(['filler', 'cliche'].map(check), { label: 'Analysoi luku' }).done;
    await settle();
    h.controller.stop();
    const summary = await done;
    const { describeSet } = require('../../src/services/review/chapterReview');
    expect(describeSet(summary).lines[0]).toBe('Täytesanat: pysäytettiin');
    expect(summary.rows[0]).not.toHaveProperty('cutBy');
  });

  test('Tarkista perusteellisesti says so in its record, and the tab knows it for Yritä uudelleen (review C-09 of P5)', async () => {
    const project = makeProject();
    project.structure[1].ledger = [];
    const h = setup({ project, chapterId: 'c1' });
    h.queue.push(failure('timeout', 'Malli ei vastannut ajoissa.'));
    const started = h.controller.runCheck(check('continuity'), { thorough: true });
    expect(started.ok).toBe(true);
    await started.done;
    h.render();
    expect(h.chapter().reviewRuns.continuity).toMatchObject({ thorough: true });
    expect(h.view().lastRun.thorough).toBe(true);
    // The quick run's record has no such mark
    h.queue.push(answer('EI HAVAINTOJA'));
    await h.controller.runCheck(check('continuity')).done;
    h.render();
    expect(h.chapter().reviewRuns.continuity).not.toHaveProperty('thorough');
    expect(h.view().lastRun).not.toHaveProperty('thorough');
  });

  test('Näytä kohta aiemmassa luvussa leaves a way back to the card (review A-14 of P5)', async () => {
    const h = await withFillerFindings();
    const [first] = h.view().findings;
    expect(h.view().origin).toBe(null);
    h.controller.showEarlier(first.id);
    // Still in the card's chapter: nothing to lead back to
    expect(h.view().origin).toBe(null);
    h.open('c2');
    expect(h.view().origin).toEqual({ chapterId: 'c1', chapterTitle: 'Laituri' });
    expect(h.controller.backToOrigin()).toBe('c1');
    expect(h.view().origin).toBe(null);
    h.open('c1');
    await settle();
    expect(h.view().selectedId).toBe(first.id);
    expect(h.editor.scrollToPos).toHaveBeenCalledWith(first.from);
    // Back by another way: the lead back goes
    h.controller.showEarlier(first.id);
    h.open('c2');
    h.open('c1');
    h.open('c2');
    expect(h.view().origin).toBe(null);
    expect(h.controller.backToOrigin()).toBe(null);
  });

  // Fix round 1 of the P11 follow-up 1, review C-04: a third chapter's tab said a passage was selected there
  test('the way back shows only in the chapter the passage opened; on to another chapter it goes', async () => {
    const project = makeProject();
    project.structure.push({ id: 'c3', title: 'Saari', content: 'Saarella oli hiljaista koko illan.' });
    const h = await withFillerFindings({ project });
    const [first] = h.view().findings;
    h.controller.showEarlier(first.id, 'c2');
    h.open('c2');
    expect(h.view().origin).toEqual({ chapterId: 'c1', chapterTitle: 'Laituri' });
    h.open('c3');
    expect(h.view().origin).toBe(null);
    // Gone, not only hidden: back in the earlier chapter there is nothing to lead back to
    h.open('c2');
    expect(h.view().origin).toBe(null);
    expect(h.controller.backToOrigin()).toBe(null);
  });
});
