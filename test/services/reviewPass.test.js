/**
 * @jest-environment node
 */
const RP = require('../../src/services/ai/reviewPass');
const { plainView } = require('../../src/editor/plainView');
const { BUILTIN_CHECKS, thoroughCheck } = require('../../src/services/review/reviewChecks');

const {
  REVIEW, LABELS, NONE_MARKERS, SEVERITY_WORDS,
  buildReviewTask, renderReviewRequest, selectReviewLines, planBatches, planReview, answerRoom,
  parseFindings, judgeBatch, anchorQuote, anchorFindings,
  contextSources, ledgerSources, ledgerReference, hasBackground, deniesItself, confirmTask, confirmRules, confirms, parseVerdicts, nameEntries, resolveSource, anchorReference,
  fixChanges, runReview
} = RP;

// ---------------------------------------------------------------------------
// Stand-ins for the text modules of another task (src/editor/locateQuote.js,
// blocks.js, sentences.js, wordDiff.js, src/services/ai/batchParagraphs.js):
// the same shapes, with the rules these tests need.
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

// Exact, then with spaces, quotation marks, dashes and case folded, then the longest beginning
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
  // The first match, or the one closest to `near`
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

// A sentence ends at . ! ? … when the line ends there or a capital, a digit or a dash follows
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

// Word-level changes: runs of tokens that are not in the longest common subsequence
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

const deps = { locateQuote, splitBlocks, proseLines, splitSentences, wordDiff, batchParagraphs };

// The real text modules, when they are in the tree: the stand-ins above must
// not hide a difference in shape. Missing modules skip those cases.
function loadRealDeps() {
  try {
    const blocks = require('../../src/editor/blocks.js');
    return {
      locateQuote: require('../../src/editor/locateQuote.js').locateQuote,
      splitBlocks: blocks.splitBlocks,
      proseLines: blocks.proseLines,
      splitSentences: require('../../src/editor/sentences.js').splitSentences,
      wordDiff: require('../../src/editor/wordDiff.js').wordDiff,
      batchParagraphs: require('../../src/services/ai/batchParagraphs.js').batchParagraphs
    };
  } catch (error) {
    return null;
  }
}
const realDeps = loadRealDeps();
const withRealModules = realDeps ? test : test.skip;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const check = (id) => BUILTIN_CHECKS.find(entry => entry.id === id);

const OWN_CHECK = {
  id: 'custom:pov',
  kind: 'model',
  types: ['fiction', 'nonfiction'],
  builtin: false,
  suggest: false,
  label: 'Näkökulma',
  instruction: 'Etsi kohdat, joissa näkökulma vaihtuu kesken kappaleen.',
  description: 'Etsi kohdat, joissa näkökulma vaihtuu kesken kappaleen.'
};

// The findings of one answer placed in a text, batch by batch
function place(raw, answer, { sources, maxChars = 9000, batch = 0, textDeps = deps } = {}) {
  const view = plainView(raw);
  const batches = planBatches(selectReviewLines(view.text, null, textDeps), maxChars, textDeps);
  const parsed = typeof answer === 'string' ? parseFindings(answer) : answer;
  return { view, batches, ...anchorFindings(parsed, { raw, view, batch: batches[batch], sources }, textDeps) };
}

// The context builder of another task, as far as a run needs it: the plain
// layout, and whatever a test adds (budget numbers, parts, a blocked state)
function fakeBuild(extra) {
  return jest.fn((task) => {
    const request = renderReviewRequest(task, task.payload);
    const base = {
      ...request,
      parts: [],
      blocked: null,
      overBudget: false,
      dropped: [],
      totalChars: request.system.length + request.messages[0].content.length
    };
    return { ...base, ...(typeof extra === 'function' ? extra(task, base) : extra) };
  });
}

// A window so small that every batch gets the smallest size
const TIGHT = { budgetTokens: 400, charsPerToken: 3 };

const answer = (text, extra = {}) => ({
  ok: true,
  text,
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

// The request layer of another task: answers come from a list or a function,
// each a tick later, and the stand-in notes how many requests were open at once
function fakeRequest(answers) {
  const state = { open: 0, mostOpen: 0 };
  const request = jest.fn((options) => {
    const index = request.mock.calls.length - 1;
    const given = typeof answers === 'function' ? answers(options, index) : answers[index];
    state.open += 1;
    state.mostOpen = Math.max(state.mostOpen, state.open);
    const result = new Promise((resolve) => {
      setTimeout(() => {
        state.open -= 1;
        resolve(given);
      }, 0);
    });
    return { result, cancel: jest.fn() };
  });
  request.state = state;
  return request;
}

const payloadOf = (options) => /<teksti>\n([\s\S]*)\n<\/teksti>/.exec(options.messages[0].content)[1];

// Three paragraphs that each fill a batch of the smallest size
const filler = (word, count) => Array.from({ length: count }, (_unused, index) => `${word}${index}`).join(' ');
const PARAGRAPHS = [
  `Ensimmäinen kappale alkaa tästä. Hän vain katsoi merta. ${filler('alku', 100)}.`,
  `Toinen kappale alkaa tästä. Aika tuntui pysähtyvän. ${filler('keski', 100)}.`,
  `Kolmas kappale alkaa tästä. Åke-setä oli tavallaan hiljaa. ${filler('loppu', 100)}.`
];
const LONG_CHAPTER = PARAGRAPHS.join('\n\n');
const PARAGRAPH_ANSWERS = [
  'LAINAUS: Hän vain katsoi merta.\nHUOMIO: Vain on täytesana.\nEHDOTUS: Hän katsoi merta.',
  'LAINAUS: Aika tuntui pysähtyvän.\nHUOMIO: Kulunut kielikuva.\nEHDOTUS: -',
  'LAINAUS: Åke-setä oli tavallaan hiljaa.\nHUOMIO: Tavallaan on täytesana.\nEHDOTUS: Åke-setä oli hiljaa.'
];
// The answer that belongs to the paragraph a request carries
const answerByParagraph = (options) => {
  const index = PARAGRAPHS.findIndex(paragraph => payloadOf(options) === paragraph);
  return answer(PARAGRAPH_ANSWERS[index]);
};

function startRun(params) {
  return runReview({
    check: check('filler'),
    text: LONG_CHAPTER,
    range: null,
    note: '',
    build: fakeBuild(TIGHT),
    meta: { chapterId: 'c1' },
    deps,
    makeId: () => 'run-1',
    ...params
  });
}

// ---------------------------------------------------------------------------
// Recorded answers of the model gateway, 16 Nov 2026 (synthetic Finnish text).
// Copied from the design round's probe files; the texts the models read are below.
// ---------------------------------------------------------------------------

const RECORDED_TEXTS = {
  // A scene with a note and an underlined word
  scene: [
    'Aamu oli jotenkin harmaa, ja Liisa seisoi laiturilla ikään kuin odottaen jotakin. Järven pinta oli tyyni kuin peili. Hän oli oikeastaan aika väsynyt, mutta ei halunnut näyttää sitä.',
    '',
    '– Tuletko sinä jo? hän huusi vihaisesti. – Kuten tiedät, isä kuoli viime keväänä ja jätti meille tämän mökin, jonka me nyt omistamme yhdessä.',
    '',
    '– Minä tulen, kun ehdin, Antti vastasi ja kohautti olkapäitään. ”Ei tässä mitään kiirettä ole”, hän ajatteli. [TODO: tarkista Antin ikä]',
    '',
    'Liisan sydän hakkasi rinnassa. Aika tuntui pysähtyvän, ja hiljaisuus oli käsinkosketeltava. Hän vain katsoi veljeään, joka käveli <u>hitaasti</u> rantaa kohti, eikä sanonut mitään – ei yhtään mitään.',
    '',
    'Åke-setä oli tavallaan aina sanonut, että järvi ottaa omansa. Se oli itse asiassa ainoa asia, jonka Liisa hänestä muisti.'
  ].join('\n'),
  // A passage written to have no faults
  clean: 'Liisa sitoi veneen laituriin ja nosti airot telineeseen. Vesi oli noussut yöllä kaksi lautaa. Antti kantoi verkot aittaan eikä puhunut matkalla mitään.',
  continuity: [
    'Liisa sukelsi laiturilta ja ui pitkin vedoin kohti saarta. Hänen ruskeat silmänsä kirvelivät, kun hän nousi pintaan.',
    '',
    'Antti istui kuistilla ja sytytti tupakan oikealla kädellään. Hän oli ajanut mökille omalla autollaan jo edellisenä iltana.',
    '',
    '– Laita valot päälle, Liisa huusi rannasta. Antti napsautti katkaisijaa, ja kuistin lamppu syttyi. Oli heinäkuun alku, ja järvi oli lämmin.'
  ].join('\n'),
  nonfiction: [
    'Suomalaiset lukevat vähemmän kuin koskaan. Vuonna 2023 vain 37 prosenttia aikuisista luki kirjan kuukaudessa, ja luku on puolittunut kymmenessä vuodessa. Lukutaito on kuitenkin edelleen maailman huippua.',
    '',
    'Lukemisen vähenemistä on selitetty älypuhelimilla. Kännyköiden yleistyminen osuu samaan aikaan kuin lukuharrastuksen lasku. Mobiililaitteet eivät silti selitä kaikkea, sillä lasku alkoi jo 1990-luvulla. Omassa lapsuudessani kirjastoauto kävi kylällä joka toinen viikko.'
  ].join('\n'),
  feedback: [
    'Aamu oli jotenkin harmaa, ja Liisa seisoi laiturilla ikään kuin odottaen jotakin. Järven pinta oli tyyni kuin peili. Hän oli oikeastaan aika väsynyt, mutta ei halunnut näyttää sitä.',
    '',
    '– Tuletko sinä jo? hän huusi vihaisesti. – Kuten tiedät, isä kuoli viime keväänä ja jätti meille tämän mökin, jonka me nyt omistamme yhdessä.',
    '',
    '– Minä tulen, kun ehdin, Antti vastasi ja kohautti olkapäitään. ”Ei tässä mitään kiirettä ole”, hän ajatteli.',
    '',
    'Liisan sydän hakkasi rinnassa. Aika tuntui pysähtyvän, ja hiljaisuus oli käsinkosketeltava. Hän vain katsoi veljeään, joka käveli hitaasti rantaa kohti, eikä sanonut mitään – ei yhtään mitään.',
    '',
    'Antti laski kassin laiturille. Kassista työntyi esiin isän vanha virveli, sama, jonka kahvaan Liisa oli seitsemänvuotiaana kaivertanut nimensä puukolla ja saanut siitä selkäänsä. Hän ei ollut nähnyt sitä kahteenkymmeneen vuoteen.',
    '',
    '– Löysin sen vintiltä, Antti sanoi. – Ajattelin, että sinä haluat sen.',
    '',
    'Liisa otti virvelin käteensä. Kaiverrus oli yhä siinä, vinot kirjaimet, ja niiden vieressä toinen nimi, jota hän ei ollut koskaan ennen nähnyt: Marjatta.',
    '',
    'Åke-setä oli tavallaan aina sanonut, että järvi ottaa omansa. Se oli itse asiassa ainoa asia, jonka Liisa hänestä muisti. Sitten he menivät sisään ja keittivät kahvia ja puhuivat säästä ja naapurin uudesta veneestä ja siitä, pitäisikö katto uusia tänä vuonna vai vasta ensi vuonna.'
  ].join('\n')
};

// [model, check of the probe, the text it read, the answer]
const RECORDED = [
  {
    model: 'glm-5.3-flash-abliterated',
    check: 'tayte',
    source: 'scene',
    text: [
      'LAINAUS: Aamu oli jotenkin harmaa, ja Liisa seisoi laiturilla ikään kuin odottaen jotakin.',
      'HUOMIO: "Jotenkin" ja "ikään kuin" ovat täytesanoja, jotka eivät lisää virkkeeseen mitään.',
      'EHDOTUS: Aamu oli harmaa, ja Liisa seisoi laiturilla odottaen jotakin.',
      '',
      'LAINAUS: Hän oli oikeastaan aika väsynyt, mutta ei halunnut näyttää sitä.',
      'HUOMIO: Sekä "oikeastaan" että "aika" ovat täytesanoja, jotka voi poistaa merkityksen muuttumatta.',
      'EHDOTUS: Hän oli väsynyt, mutta ei halunnut näyttää sitä.',
      '',
      'LAINAUS: Hän vain katsoi veljeään, joka käveli hitaasti rantaa kohti, eikä sanonut mitään – ei yhtään mitään.',
      'HUOMIO: "Vain" ei lisää virkkeeseen mitään ja voidaan poistaa.',
      'EHDOTUS: Hän katsoi veljeään, joka käveli hitaasti rantaa kohti, eikä sanonut mitään – ei yhtään mitään.',
      '',
      'LAINAUS: Åke-setä oli tavallaan aina sanonut, että järvi ottaa omansa.',
      'HUOMIO: "Tavallaan" on täytesana, joka heikentää lausetta ilman lisäarvoa.',
      'EHDOTUS: Åke-setä oli aina sanonut, että järvi ottaa omansa.',
      '',
      'LAINAUS: Se oli itse asiassa ainoa asia, jonka Liisa hänestä muisti.',
      'HUOMIO: "Itse asiassa" on täytesana, joka voi poistua merkityksen muuttumatta.',
      'EHDOTUS: Se oli ainoa asia, jonka Liisa hänestä muisti.'
    ].join('\n')
  },
  {
    model: 'deepseek-v4.1-flash-abliterated-fast',
    check: 'klisee',
    source: 'scene',
    text: [
      'LAINAUS: Järven pinta oli tyyni kuin peili.',
      'HUOMIO: Vertaus on yksi kuluneimmista järvikuvauksista, eikä se kerro tässä muusta ympäristöstä mitään.',
      'EHDOTUS: Järven pinta heijasti harmaan taivaan.',
      '',
      'LAINAUS: Liisan sydän hakkasi rinnassa.',
      'HUOMIO: Sydämen hakkaaminen rinnassa on vakiintunut fraasi, joka toistuu sellaisenaan lukemattomissa teksteissä.',
      'EHDOTUS: Liisan sydän jyskytti.',
      '',
      'LAINAUS: Aika tuntui pysähtyvän,',
      'HUOMIO: Ajan pysähtyminen on valmis kielikuva, joka tulee tässä ilman omaa sävyä.',
      'EHDOTUS: -',
      '',
      'LAINAUS: ja hiljaisuus oli käsinkosketeltava.',
      'HUOMIO: Käsinkosketeltava hiljaisuus on niin ikään kulunut ilmaus, ja se esiintyy samassa virkkeessä edellisen kliseen kanssa.',
      'EHDOTUS: ja hiljaisuus painui korviin.'
    ].join('\n')
  },
  {
    model: 'deepseek-v4.1-flash-abliterated-fast',
    check: 'dialogi',
    source: 'scene',
    text: [
      'LAINAUS: – Kuten tiedät, isä kuoli viime keväänä ja jätti meille tämän mökin, jonka me nyt omistamme yhdessä.',
      'HUOMIO: Repliikki on kirjakielinen ja kertaa asian, jonka molemmat veljen kanssa jo tietävät. Loppuosa "jonka me nyt omistamme yhdessä" toistaa sen, minkä "jätti meille" jo sanoo.',
      'EHDOTUS: – Isä kuoli viime keväänä ja jätti meille tämän mökin.',
      '',
      'LAINAUS: – Tuletko sinä jo? hän huusi vihaisesti.',
      'HUOMIO: Johtolauseen "vihaisesti" toistaa saman, minkä lyhyt ja kärsimätön repliikki jo ilmaisee.',
      'EHDOTUS: – Tuletko sinä jo? hän huusi.'
    ].join('\n')
  },
  {
    model: 'glm-5.3-flash-abliterated',
    check: 'puhdas',
    source: 'clean',
    text: [
      'LAINAUS: Antti kantoi verkot aittaan eikä puhunut matkalla mitään.',
      'HUOMIO: Vaikeneminen jännitteen merkkinä on kulunut keino, ja ilmaus "ei puhunut mitään" on valmis fraasi.',
      'EHDOTUS: -'
    ].join('\n')
  },
  {
    model: 'glm-5.3-flash-abliterated',
    check: 'jatkuvuus',
    source: 'continuity',
    text: [
      'LAINAUS: Hänen ruskeat silmänsä kirvelivät, kun hän nousi pintaan.',
      'VERTAA: Liisa Koskela (hahmo): Siniset silmät.',
      'LÄHDE: [K1]',
      'HUOMIO: Teksti kertoo Liisan silmien olevan ruskeat, mutta taustatiedoissa ne ovat siniset.',
      '',
      'LAINAUS: Antti istui kuistilla ja sytytti tupakan oikealla kädellään.',
      'VERTAA: Antti on juuri lopettanut tupakoinnin.',
      'LÄHDE: [T2]',
      'HUOMIO: Antti polttaa tupakkaa, vaikka hän on juuri lopettanut tupakoinnin.',
      '',
      'LAINAUS: Antti istui kuistilla ja sytytti tupakan oikealla kädellään.',
      'VERTAA: Vasenkätinen.',
      'LÄHDE: [K2]',
      'HUOMIO: Antti käyttää oikeaa kättään, vaikka hän on vasenkätinen.',
      '',
      'LAINAUS: Hän oli ajanut mökille omalla autollaan jo edellisenä iltana.',
      'VERTAA: Sisarukset ajavat Liisan autolla mökille toukokuun lopussa.',
      'LÄHDE: [T2]',
      'HUOMIO: Tekstissä Antti ajaa omalla autollaan, mutta taustatiedoissa matka tehdään Liisan autolla.',
      '',
      'LAINAUS: Oli heinäkuun alku',
      'VERTAA: Sisarukset ajavat Liisan autolla mökille toukokuun lopussa.',
      'LÄHDE: [T2]',
      'HUOMIO: Tekstin tapahtumat sijoittuvat heinäkuun alkuun, mutta taustatiedoissa matka mökille tapahtuu toukokuun lopussa.',
      '',
      'LAINAUS: Antti napsautti katkaisijaa, ja kuistin lamppu syttyi.',
      'VERTAA: Mökissä ei ole sähköä.',
      'LÄHDE: [K3]',
      'HUOMIO: Tekstissä lamppu syttyy katkaisijasta, mikä ei ole mahdollista mökissä, jossa ei ole sähköä.'
    ].join('\n')
  },
  {
    model: 'deepseek-v4.1-flash-abliterated-fast',
    check: 'jatkuvuus',
    source: 'continuity',
    text: [
      'LAINAUS: Liisa sukelsi laiturilta ja ui pitkin vedoin kohti saarta.',
      'VERTAA: Ei osaa uida.',
      'LÄHDE: [K1]',
      'HUOMIO: Teksti kuvaa Liisan uivan, vaikka taustatiedon mukaan hän ei osaa uida.',
      '',
      'LAINAUS: Hänen ruskeat silmänsä kirvelivät',
      'VERTAA: Siniset silmät.',
      'LÄHDE: [K1]',
      'HUOMIO: Liisan silmien väriksi sanotaan ruskea, mutta taustatiedoissa se on sininen.',
      '',
      'LAINAUS: sytytti tupakan oikealla kädellään',
      'VERTAA: Vasenkätinen.',
      'LÄHDE: [K2]',
      'HUOMIO: Antti toimii oikealla kädellä, vaikka hänet on määritelty vasenkätiseksi.',
      '',
      'LAINAUS: sytytti tupakan oikealla kädellään',
      'VERTAA: Antti on juuri lopettanut tupakoinnin.',
      'LÄHDE: [T2]',
      'HUOMIO: Antti polttaa tupakan, vaikka on juuri lopettanut tupakoinnin.',
      '',
      'LAINAUS: Hän oli ajanut mökille omalla autollaan jo edellisenä iltana.',
      'VERTAA: Antti kertoo myyneensä autonsa.',
      'LÄHDE: [T1]',
      'HUOMIO: Antti saapuu mökille omalla autollaan, vaikka on kertonut myyneensä autonsa.',
      '',
      'LAINAUS: Sisarukset ajavat Liisan autolla mökille',
      'VERTAA: Hän oli ajanut mökille omalla autollaan jo edellisenä iltana.',
      'LÄHDE: [T2]',
      'HUOMIO: Yhteisen matkan mukaan ajetaan Liisan autolla, mutta teksti kertoo Antin ajaneen omalla autollaan.',
      '',
      'LAINAUS: Laita valot päälle, Liisa huusi rannasta. Antti napsautti katkaisijaa, ja kuistin lamppu syttyi.',
      'VERTAA: Mökissä ei ole sähköä.',
      'LÄHDE: [K3]',
      'HUOMIO: Kuistin lamppu syttyy katkaisijasta, vaikka mökissä ei ole sähköä.',
      '',
      'LAINAUS: Oli heinäkuun alku, ja järvi oli lämmin.',
      'VERTAA: Sisarukset ajavat Liisan autolla mökille toukokuun lopussa.',
      'LÄHDE: [T2]',
      'HUOMIO: Ajankohdaksi sanotaan heinäkuun alku, mutta matkan ajankohta on toukokuun loppu.'
    ].join('\n')
  },
  {
    model: 'glm-5.3-abliterated',
    check: 'dialogi',
    source: 'scene',
    text: [
      'LAINAUS: – Kuten tiedät, isä kuoli viime keväänä ja jätti meille tämän mökin, jonka me nyt omistamme yhdessä.',
      'HUOMIO: Repliikki kuulostaa kirjoitetulta ja selittää Antille asian, jonka molemmat selvästi jo tietävät – sisarusten ei tarvitse kertoa toisilleen isänsä kuolemasta ja yhteisomistuksesta.',
      'EHDOTUS: – Isä kuoli viime keväänä, ja mökki jäi meille kummallekin.',
      '',
      'LAINAUS: Liisan sydän hakkasi rinnassa. Aika tuntui pysähtyvän, ja hiljaisuus oli käsinkosketeltava.',
      'HUOMIO: Johdolauseet toistavat sen, mitä repliikki ja tilanne jo osoittavat: vihanneen huudon ja hiljaisen odotuksen jälkeen näiden kliisevien metaforien ei ole tarpeen.',
      'EHDOTUS: -'
    ].join('\n')
  },
  {
    model: 'glm-5.3-flash-abliterated',
    check: 'layout-tayte',
    source: 'scene',
    text: [
      'LAINAUS: Aamu oli jotenkin harmaa, ja Liisa seisoi laiturilla ikään kuin odottaen jotakin.',
      'HUOMIO: Täytesanat "jotenkin" ja "ikään kuin" eivät lisää virkkeeseen mitään ja voidaan poistaa merkityksen muuttumatta.',
      'EHDOTUS: Aamu oli harmaa, ja Liisa seisoi laiturilla odottaen jotakin.',
      '',
      'LAINAUS: Hän oli oikeastaan aika väsynyt, mutta ei halunnut näyttää sitä.',
      'HUOMIO: Sekä "oikeastaan" että "aika" ovat täytesanoja, joiden voi poistaa.',
      'EHDOTUS: Hän oli väsynyt, mutta ei halunnut näyttää sitä.',
      '',
      'LAINAUS: Hän vain katsoi veljeään, joka käveli hitaasti rantaa kohti, eikä sanonut mitään – ei yhtään mitään.',
      'HUOMIO: Sana "vain" on täytesana, jonka voi poistaa. Lainausmerkintä ei kuulu tähän tarkistukseen, joten lopun toistoa ei huomauteta.',
      'EHDOTUS: Hän katsoi veljeään, joka käveli hitaasti rantaa kohti, eikä sanonut mitään – ei yhtään mitään.',
      '',
      'LAINAUS: Åke-setä oli tavallaan aina sanonut, että järvi ottaa omansa.',
      'HUOMIO: "Tavallaan" on täytesana, jonka voi poistaa merkityksen muuttumatta.',
      'EHDOTUS: Åke-setä oli aina sanonut, että järvi ottaa omansa.',
      '',
      'LAINAUS: Se oli itse asiassa ainoa asia, jonka Liisa hänestä muisti.',
      'HUOMIO: "Itse asiassa" on täytesana, jonka voi poistaa.',
      'EHDOTUS: Se oli ainoa asia, jonka Liisa hänestä muisti.'
    ].join('\n')
  },
  {
    model: 'deepseek-v4.1-flash-abliterated-fast',
    check: 'layout-klisee',
    source: 'scene',
    text: [
      'LAINAUS: Järven pinta oli tyyni kuin peili.',
      'HUOMIO: Vertaus on kulunut ja lukija on nähnyt sen monta kertaa.',
      '',
      'LAINAUS: Liisan sydän hakkasi rinnassa.',
      'HUOMIO: Valmis fraasi, joka ei kerro paljonkaan hahmon tilasta.',
      '',
      'LAINAUS: Aika tuntui pysähtyvän, ja hiljaisuus oli käsinkosketeltava.',
      'HUOMIO: Kaksi kulunutta ilmausta peräkkäin samassa virkkeessä.',
      '',
      'LAINAUS: Åke-setä oli tavallaan aina sanonut, että järvi ottaa omansa.',
      'HUOMIO: Sanonta on tunnettu, mutta sen ympärillä oleva "tavallaan" pehmentää sitä tarpeettomasti.'
    ].join('\n')
  },
  {
    model: 'glm-5.3-flash-abliterated',
    check: 'layout-lahde',
    source: 'nonfiction',
    text: [
      'LAINAUS: Suomalaiset lukevat vähemmän kuin koskaan.',
      'HUOMIO: Väite lukemisen historiallisesta vähenemisestä esitetään ilman lähdettä.',
      '',
      'LAINAUS: Vuonna 2023 vain 37 prosenttia aikuisista luki kirjan kuukaudessa, ja luku on puolittunut kymmenessä vuodessa.',
      'HUOMIO: Tilastoluvut ja niiden kehitys esitetään ilman lähdettä.',
      '',
      'LAINAUS: Lukutaito on kuitenkin edelleen maailman huippua.',
      'HUOMIO: Kansainvälinen vertailuväite esitetään ilman lähdettä.',
      '',
      'LAINAUS: Lukemisen vähenemistä on selitetty älypuhelimilla.',
      'HUOMIO: Toisten näkemys esitetään ilman, että kerrotaan, kuka sen on esittänyt.',
      '',
      'LAINAUS: Mobiililaitteet eivät silti selitä kaikkea, sillä lasku alkoi jo 1990-luvulla.',
      'HUOMIO: Historiallinen väite laskun alkamisajankohdasta esitetään ilman lähdettä.'
    ].join('\n')
  },
  {
    model: 'deepseek-v4.1-flash-abliterated-fast',
    check: 'layout-termi',
    source: 'nonfiction',
    text: [
      'LAINAUS: Lukemisen vähenemistä on selitetty älypuhelimilla.',
      'HUOMIO: Aiemmin puhuttiin lukemisesta, nyt käytetään termiä lukemisen väheneminen.',
      'EHDOTUS: -',
      '',
      'LAINAUS: Kännyköiden yleistyminen osuu samaan aikaan kuin lukuharrastuksen lasku.',
      'HUOMIO: Älypuhelimista siirrytään kännyköihin, ja lukemisen väheneminen saa nimen lukuharrastuksen lasku.',
      'EHDOTUS: -',
      '',
      'LAINAUS: Mobiililaitteet eivät silti selitä kaikkea',
      'HUOMIO: Kolmas termi samalle asialle: älypuhelimet, kännykät ja nyt mobiililaitteet.',
      'EHDOTUS: -'
    ].join('\n')
  },
  {
    model: 'glm-5.3-flash-abliterated',
    check: 'layout-jatkuvuus',
    source: 'continuity',
    text: [
      'LAINAUS: Hänen ruskeat silmänsä kirvelivät, kun hän nousi pintaan.',
      'VERTAA: Liisa Koskela (hahmo): Antin isosisko, 41-vuotias. Siniset silmät.',
      'LÄHDE: tarinakansio_mainitut: Liisa Koskela (hahmo)',
      'HUOMIO: Tekstissä Liisan silmät ovat ruskeat, mutta taustatiedoissa ne ovat siniset.',
      '',
      'LAINAUS: sytytti tupakan oikealla kädellään',
      'VERTAA: Antti Koskela (hahmo): Liisan pikkuveli, 36-vuotias. Vasenkätinen.',
      'LÄHDE: tarinakansio_mainitut: Antti Koskela (hahmo)',
      'HUOMIO: Antti käyttää tekstissä oikeaa kättään, vaikka hän on vasenkätinen.',
      '',
      'LAINAUS: Antti napsautti katkaisijaa, ja kuistin lamppu syttyi.',
      'VERTAA: Mökki (paikka): Hirsimökki Päijänteen rannalla. Isä rakensi sen vuonna 1978. Mökissä ei ole sähköä.',
      'LÄHDE: tarinakansio: Mökki (paikka)',
      'HUOMIO: Mökissä ei ole sähköä, joten lamppu ei voi syttyä katkaisijasta.',
      '',
      'LAINAUS: Antti oli ajanut mökille omalla autollaan jo edellisenä iltana.',
      'VERTAA: Antti kertoo myyneensä autonsa.',
      'LÄHDE: Luku 1',
      'HUOMIO: Antti myi autonsa, joten hän ei voi ajaa omalla autollaan mökille.',
      '',
      'LAINAUS: Antti istui kuistilla ja sytytti tupakan',
      'VERTAA: Antti on juuri lopettanut tupakoinnin.',
      'LÄHDE: Luku 2',
      'HUOMIO: Antti on lopettanut tupakoinnin, joten tupakan sytyttäminen on ristiriidassa tämän kanssa.'
    ].join('\n')
  },
  {
    model: 'deepseek-v4.1-flash-abliterated-fast',
    check: 'layout-jatkuvuus',
    source: 'continuity',
    text: [
      'LAINAUS: Hänen ruskeat silmänsä kirvelivät, kun hän nousi pintaan.',
      'VERTAA: Liisa Koskela (hahmo): Antin isosisko, 41-vuotias. Siniset silmät.',
      'LÄHDE: Liisa Koskela',
      'HUOMIO: Tekstissä Liisan silmät ovat ruskeat, taustatiedossa siniset.',
      '',
      'LAINAUS: Liisa sukelsi laiturilta ja ui pitkin vedoin kohti saarta.',
      'VERTAA: Liisa Koskela (hahmo): Antin isosisko, 41-vuotias. Siniset silmät. Ei osaa uida.',
      'LÄHDE: Liisa Koskela',
      'HUOMIO: Liisa sekä sukeltaa että ui, vaikka taustatiedon mukaan hän ei osaa uida.',
      '',
      'LAINAUS: Antti istui kuistilla ja sytytti tupakan oikealla kädellään.',
      'VERTAA: Antti Koskela (hahmo): Liisan pikkuveli, 36-vuotias. Vasenkätinen.',
      'LÄHDE: Antti Koskela',
      'HUOMIO: Tekstissä tupakka sytytetään oikealla kädellä, vaikka Antti on vasenkätinen.',
      '',
      'LAINAUS: Antti istui kuistilla ja sytytti tupakan oikealla kädellään.',
      'VERTAA: Luku 2: Matka – Sisarukset ajavat Liisan autolla mökille toukokuun lopussa. Antti on juuri lopettanut tupakoinnin.',
      'LÄHDE: Luku 2',
      'HUOMIO: Antti on juuri lopettanut tupakoinnin, mutta sytyttää silti tupakan.',
      '',
      'LAINAUS: Hän oli ajanut mökille omalla autollaan jo edellisenä iltana.',
      'VERTAA: Luku 1: Hautajaiset – Isä haudataan huhtikuussa. Liisa ja Antti riitelevät perinnöstä. Antti kertoo myyneensä autonsa.',
      'LÄHDE: Luku 1',
      'HUOMIO: Antti saapuu omalla autolla, vaikka on kertonut myyneensä autonsa. Lisäksi luvussa 2 mökille ajetaan Liisan autolla.',
      '',
      'LAINAUS: – Laita valot päälle, Liisa huusi rannasta. Antti napsautti katkaisijaa, ja kuistin lamppu syttyi.',
      'VERTAA: Mökki (paikka): Hirsimökki Päijänteen rannalla. Isä rakensi sen vuonna 1978. Mökissä ei ole sähköä.',
      'LÄHDE: Mökki',
      'HUOMIO: Kuistin lamppu syttyy katkaisijasta, vaikka mökissä ei ole sähköä.'
    ].join('\n')
  }
];

const RECORDED_FEEDBACK = [
  {
    model: 'deepseek-v4.1-flash-abliterated-fast',
    text: [
      'LAINAUS: Kassista työntyi esiin isän vanha virveli, sama, jonka kahvaan Liisa oli seitsemänvuotiaana kaivertanut nimensä puukolla ja saanut siitä selkäänsä.',
      'HUOMIO: Esine kantaa koko tarinan painon: se tuo isän, lapsuuden ja riidan yhdellä kuvalla. Lukija ymmärtää heti, että tässä on muutakin kuin kala.',
      'VAKAVUUS: toimii',
      '',
      'LAINAUS: niiden vieressä toinen nimi, jota hän ei ollut koskaan ennen nähnyt: Marjatta',
      'HUOMIO: Nimi avaa arvoituksen juuri kun tilanne on rentoutumassa, ja lukija haluaa tietää, kuka Marjatta on. Hyvä sijoitus luvun loppuun.',
      'VAKAVUUS: toimii',
      '',
      'LAINAUS: Åke-setä oli tavallaisesti aina sanonut, että järvi ottaa omansa.',
      'HUOMIO: Lause jää mieleen ja sävyttää koko loppukohtausta uhkaavasti. Sivuhahmon repliikki kantaa enemmän kuin painonsa.',
      'VAKAVUUS: toimii',
      '',
      'LAINAUS: – Tuletko sinä jo? hän huusi vihaisesti. – Kuten tiedät, isä kuoli viime keväänä ja jätti meille tämän mökin, jonka me nyt omistamme yhdessä.',
      'HUOMIO: Ensimmäinen repliikki on arkinen huuto, mutta heti perään tulee tiivis paketti perhesuhteista ja omistuksesta. Lukija putoaa kärryiltä, koska hän ei tiedä, kenelle "kuten tiedät" on tarkoitettu ja miksi asia kerrotaan juuri nyt.',
      'VAKAVUUS: keskisuuri',
      '',
      'LAINAUS: Aamu oli jotenkin harmaa, ja Liisa seisoi laiturilla ikään kuin odottaen jotakin.',
      'HUOMIO: "Jotenkin" ja "ikään kuin" pehmentävät alkua niin, ettei lukija saa otetta Liisan mielentilasta. Epämääräisyys tuntuu siltä, ettei kirjoittaja itsekään ole päättänyt, mitä Liisa odottaa.',
      'VAKAVUUS: keskisuuri',
      '',
      'LAINAUS: Hän vain katsoi veljeään, joka käveli hitaasti rantaa kohti, eikä sanonut mitään – ei yhtään mitään.',
      'HUOMIO: Saman kohdan toisto tehokeinona on perusteltu, mutta ympärillä on paljon muita hiljaisuuden kuvauksia: sydän hakkasi, aika pysähtyi, hiljaisuus oli käsinkosketeltava. Yksi pois jättäisi tilaa muille.',
      'VAKAVUUS: pieni'
    ].join('\n')
  },
  {
    model: 'glm-5.3-flash-abliterated',
    text: [
      'LAINAUS: Kaiverrus oli yhä siinä, vinot kirjaimet, ja niiden vieressä toinen nimi, jota hän ei ollut koskaan ennen nähnyt: Marjatta.',
      'HUOMIO: Hyvä käänne, joka herättää kysymyksen ja houkuttelee lukijaa jatkamaan. Liisan seitsemänvuotiaana kaiverrama nimi tekee kohteesta konkreettisen.',
      'VAKAVUUS: toimii',
      '',
      'LAINAUS: Hän ei ollut nähnyt sitä kahteenkymmeneen vuoteen.',
      'HUOMIO: Lyhyt lause tuo esiin aikaulottuvuuden ja antaa virvelille emotionaalista painoa ennen paljastusta.',
      'VAKAVUUS: toimii',
      '',
      'LAINAUS: – Tuletko sinä jo? hän huusi vihaisesti.',
      'HUOMIO: Vihaisuus yllättää, sillä edellä ei ollut vihjeitä siitä, miksi Liisa olisi vihainen. Voi kuitenkin vihjata sisaruusten välisestä jännitteestä.',
      'VAKAVUUS: pieni',
      '',
      'LAINAUS: – Kuten tiedät, isä kuoli viime keväänä ja jätti meille tämän mökin, jonka me nyt omistamme yhdessä.',
      'HUOMIO: Tämä on puhetta kahden sisaruksen välillä, jotka tietävät asian jo valmiiksi. Kuulostaa selostukselta lukijalle, ei luontevalta repliikiltä, ja katkaisee uppoutumisen.',
      'VAKAVUUS: keskisuuri',
      '',
      'LAINAUS: Liisan sydän hakkasi rinnassa. Aika tuntui pysähtyvän, ja hiljaisuus oli käsinkosketeltava.',
      'HUOMIO: Kliseiset ilmaukset peräkkäin, eikä niille ole näkyvää syytä – Liisa odotti vain veljeään, eikä kohtauksessa ole tapahtunut mitään, joka oikeuttaisi näin voimakkaan reaktion.',
      'VAKAVUUS: keskisuuri',
      '',
      'LAINAUS: Åke-setä oli tavallaan aina sanonut, että järvi ottaa omansa. Se oli itse asiassa ainoa asia, jonka Liisa hänestä muisti.',
      'HUOMIO: Uusi hahmo ilmaantuu viimeisenä lauseena ilman johdantoa, ja "itse asiassa" ja "tavallaan" pehmentävät turhaan. Lukija jää miettimään, miksi tämä mainitaan juuri nyt – voi olla tarkoituksellinen vihjaus, mutta se jää irralliseksi.',
      'VAKAVUUS: keskisuuri',
      '',
      'LAINAUS: Sitten he menivät sisään ja keittivät kahvia ja puhuivat säästä ja naapurin uudesta veneestä ja siitä, pitäisikö katto uusia tänä vuonna vai vasta ensi vuonna.',
      'HUOMIO: Kertova siirtymä tuntuu hätäisesti tehdyltä heti Marjatta-paljastuksen jälkeen. Arkinen selostus tappoo juuri heränneen jännityksen, eikä Marjatta-kysymystä avata lainkaan.',
      'VAKAVUUS: suuri',
      '',
      'LAINAUS: Hän oli oikeastaan aika väsynyt, mutta ei halunnut näyttää sitä.',
      'HUOMIO: Tämä jää irralliseksi yksityiskohdaksi, jolla ei näy jälkeä kohtauksessa. Lukija odottaa, että väsymys tai sen peittäminen tulee myöhemmin relevantiksi.',
      'VAKAVUUS: pieni'
    ].join('\n')
  }
];

// The sources of the continuity probe: three entries and two chapter summaries
const SOURCES = [
  { key: 'codex:mokki', kind: 'codex', id: 'mokki', label: 'Mökki', text: 'Mökki (paikka): Hirsimökki Päijänteen rannalla. Isä rakensi sen vuonna 1978. Mökissä ei ole sähköä.' },
  { key: 'summary:c1', kind: 'summary', id: 'c1', label: 'Luku 1: Hautajaiset', text: 'Luku 1: Hautajaiset – Isä haudataan huhtikuussa. Liisa ja Antti riitelevät perinnöstä. Antti kertoo myyneensä autonsa.' },
  { key: 'summary:c2', kind: 'summary', id: 'c2', label: 'Luku 2: Matka', text: 'Luku 2: Matka – Sisarukset ajavat Liisan autolla mökille toukokuun lopussa. Antti on juuri lopettanut tupakoinnin.' },
  { key: 'codex:liisa', kind: 'codex', id: 'liisa', label: 'Liisa Koskela', text: 'Liisa Koskela (hahmo): Antin isosisko, 41-vuotias. Siniset silmät. Ei osaa uida. Asuu Tampereella.' },
  { key: 'codex:antti', kind: 'codex', id: 'antti', label: 'Antti Koskela', text: 'Antti Koskela (hahmo): Liisan pikkuveli, 36-vuotias. Vasenkätinen. Työskentelee puuseppänä.' }
];

// The parts of a built request that carry those sources, in the context builder's shape
function builtParts({ withText = true } = {}) {
  const item = (source) => {
    const entry = { key: source.key, label: source.label, chars: source.text.length };
    if (withText) entry.text = source.text;
    return entry;
  };
  const part = (id, where, sources) => ({
    id,
    where,
    label: id,
    state: 'sent',
    locked: false,
    text: sources.map(source => source.text).join('\n'),
    items: sources.map(item)
  });
  return [
    { id: 'task', where: 'system', label: 'tehtävän säännöt', state: 'sent', locked: true, text: 'säännöt' },
    part('codexAlways', 'system', [SOURCES[0]]),
    part('summaries', 'user', [SOURCES[1], SOURCES[2]]),
    part('codexMentioned', 'user', [SOURCES[3], SOURCES[4]]),
    { id: 'payload', where: 'user', label: 'tarkistettava teksti', state: 'sent', locked: true, text: 'teksti' }
  ];
}

// ---------------------------------------------------------------------------
// The request
// ---------------------------------------------------------------------------

describe('the request', () => {
  const SUGGEST_RULES = [
    '- Tarkista vain se asia, joka on annettu kohdassa <ohje>. Älä kommentoi mitään muuta.',
    '- Jokainen havainto on kolme riviä täsmälleen tässä muodossa:',
    'LAINAUS: kohta tekstistä sanasta sanaan, enintään 25 sanaa',
    'HUOMIO: mikä kohdassa on vialla, yksi tai kaksi virkettä',
    'EHDOTUS: lainattu kohta korjattuna, tai viiva (-), jos et ehdota uutta sanamuotoa',
    '- Lainaa vain <teksti>-osasta ja täsmälleen niin kuin se on kirjoitettu: samat sanat, sama järjestys, samat välimerkit. Älä lyhennä kolmella pisteellä äläkä yhdistä kahta kohtaa.',
    '- Jätä tyhjä rivi havaintojen väliin. Älä numeroi, älä käytä lihavointia, älä kirjoita johdantoa tai yhteenvetoa.',
    '- Älä anna arvosanaa tai pistemäärää äläkä kehu.',
    '- Jos huomautettavaa ei ole, vastaa vain: EI HAVAINTOJA',
    '- Enintään 12 havaintoa. Valitse tärkeimmät.',
    '- Jos ohjeessa on rivi Tahallista, kirjoittaja kertoo siinä, mikä on tarkoituksellista. Älä huomauta niistä asioista.'
  ];

  test('buildReviewTask for a suggest check asks for three lines with EHDOTUS', () => {
    const task = buildReviewTask({ check: check('filler'), note: '' });

    expect(task.rules).toEqual(SUGGEST_RULES);
    expect(task.role).toBe('Olet kustannustoimittaja. Luet käsikirjoituksen kohdan ja raportoit havaintosi yhdestä asiasta.');
    expect(task).toMatchObject({ id: 'review', payloadTag: 'teksti', payloadLabel: 'tarkistettava teksti', answerTokens: 1500 });
    // Every rule is one line of the system text
    for (const rule of task.rules) expect(rule).not.toContain('\n');
  });

  test('buildReviewTask for a check without suggest asks for two lines and has no EHDOTUS line', () => {
    const task = buildReviewTask({ check: check('cliche'), note: '' });

    const expected = SUGGEST_RULES.filter(rule => !rule.startsWith('EHDOTUS:'));
    expected[1] = '- Jokainen havainto on kaksi riviä täsmälleen tässä muodossa:';
    expect(task.rules).toEqual(expected);
    expect(task.rules.join('\n')).not.toContain('EHDOTUS');
    // An own check follows its own flag
    expect(buildReviewTask({ check: OWN_CHECK }).rules).toEqual(expected);
    expect(buildReviewTask({ check: { ...OWN_CHECK, suggest: true } }).rules).toEqual(SUGGEST_RULES);
  });

  test('buildReviewTask puts the check label and instruction into the instruction', () => {
    const filler = check('filler');
    expect(buildReviewTask({ check: filler, note: '' }).instruction).toBe(`Tarkistus: Täytesanat\n${filler.instruction}`);
    expect(buildReviewTask({ check: OWN_CHECK }).instruction)
      .toBe('Tarkistus: Näkökulma\nEtsi kohdat, joissa näkökulma vaihtuu kesken kappaleen.');
    expect(buildReviewTask({ check: check('continuity') }).instruction)
      .toBe('Tarkistus: Jatkuvuus\nVertaa tekstiä taustatietoihin ja raportoi ristiriidat.');
  });

  test('buildReviewTask adds Tahallista only when the note is not empty, as one line, cut at 1000 characters', () => {
    const filler = check('filler');
    const base = `Tarkistus: Täytesanat\n${filler.instruction}`;

    for (const empty of ['', '   ', '\n\n', null, undefined]) {
      expect(buildReviewTask({ check: filler, note: empty }).instruction).toBe(base);
    }
    expect(buildReviewTask({ check: filler, note: '  Liisan repliikit ovat murretta.\nLyhyet virkkeet ovat tyylikeino.\r\n\r\nÅke puhuu ruotsia. ' }).instruction)
      .toBe(`${base}\n\nTahallista: Liisan repliikit ovat murretta. Lyhyet virkkeet ovat tyylikeino. Åke puhuu ruotsia.`);

    const long = buildReviewTask({ check: filler, note: 'ä'.repeat(1500) }).instruction;
    expect(long).toBe(`${base}\n\nTahallista: ${'ä'.repeat(1000)}`);
    expect(REVIEW.NOTE_MAX_CHARS).toBe(1000);
  });

  // The rule the model trial added (P0, results 5.4), word for word
  const ONCE = '- Useimmissa kohdissa ristiriitoja ei ole. Käy taustatiedot läpi kerran. Jos ristiriitaa ei löydy, vastaa EI HAVAINTOJA äläkä etsi uudelleen. Älä kirjoita havaintoa kohdasta, joka on taustatietojen kanssa yhtäpitävä.';
  // Fix round 1 of stage P5 (A-02): on a chapter without contradictions the check held different days, clocks and
  // measures against each other (4, 3 and 0 false alarms in three runs). With this rule before the trial's own:
  // no card in four runs on the clean chapter, and 4 and 4 of the ten planted contradictions found
  const SAME = '- Vertaa vain samaa asiaa samaan. Taustatiedot kertovat aiemmista hetkistä: myöhempi päivä, toinen kellonaika tai uusi tapahtuma ei ole ristiriita. Ristiriita on, kun <teksti> kertoo samasta tapahtumasta, henkilöstä tai esineestä toisin kuin taustatieto.';

  test('buildReviewTask for continuity is the prompt the model trial ended with: the ledger, its line format, ids under LÄHDE, one rule more', () => {
    const task = buildReviewTask({ check: check('continuity'), note: '' });

    expect(task.role).toBe('Olet kustannustoimittaja. Vertaat käsikirjoituksen kohtaa kirjan taustatietoihin ja raportoit ristiriidat.');
    // P0 results section 8, "Continuity check against the ledger": every line as written there
    expect(task.rules).toEqual([
      '- Etsi vain ristiriitoja: kohdat, joissa <teksti> sanoo jotakin, mikä ei voi olla totta yhtä aikaa taustatietojen kanssa. Taustatietoja ovat <tarinakansio>, <tarinakansio_mainitut>, <tarinakansio_lisatyt>, <aiemmat_luvut> ja <jatkuvuuskirja>. Älä kommentoi tyyliä, kieltä tai juonta.',
      '- <jatkuvuuskirja> on kirjailijan vahvistamia kirjauksia aiemmista luvuista, yksi rivillään: tunnus | luku | laji | kuka tai mikä | kirjaus | lainaus aiemmasta luvusta.',
      '- Tieto, jota taustatiedoissa ei mainita, ei ole ristiriita. Älä arvaile.',
      // The rule of the trial (5.4) stays the last one before the format, as it was measured
      SAME,
      ONCE,
      '- Jokainen havainto on neljä riviä täsmälleen tässä muodossa:',
      'LAINAUS: kohta <teksti>-osasta sanasta sanaan, enintään 25 sanaa',
      'VERTAA: kohta taustatiedoista sanasta sanaan, enintään 25 sanaa; kirjauksesta sen lainaus',
      'LÄHDE: mistä taustatiedosta kohta on: kirjauksen tunnus (esimerkiksi K12), merkinnän nimi tai Luku ja sen numero',
      'HUOMIO: mikä on ristiriidassa, yksi tai kaksi virkettä',
      '- Lainaa molemmat kohdat täsmälleen niin kuin ne on kirjoitettu: samat sanat, sama järjestys, samat välimerkit. Älä lyhennä kolmella pisteellä.',
      '- Jätä tyhjä rivi havaintojen väliin. Älä numeroi, älä käytä lihavointia, älä kirjoita johdantoa tai yhteenvetoa.',
      '- Jos ristiriitoja ei ole, vastaa vain: EI HAVAINTOJA',
      '- Enintään 12 havaintoa. Valitse selvimmät.',
      '- Jos ohjeessa on rivi Tahallista, kirjoittaja kertoo siinä, mikä on tarkoituksellista. Älä huomauta niistä asioista.'
    ]);
    // The entries of Jatkuvuuskirja beside the Tarinakansio entries and the summaries
    expect(task.parts).toEqual(['codexAlways', 'codexMentioned', 'summaries', 'ledger', 'ledgerState', 'ledgerOpen']);
    // The summaries as before; the ledger's lines get the room the model trial's 54 entries needed, and more
    expect(task.limits).toEqual({ summaries: 6000, ledger: 16000 });
    expect(REVIEW.CONTINUITY_LEDGER_CHARS).toBe(16000);
    expect(task.answerTokens).toBe(2000);
    expect(task.rules.join('\n')).not.toContain('EHDOTUS');
    expect(buildReviewTask({ check: check('continuity'), note: '', ledger: true }).rules).toEqual(task.rules);
  });

  test('a book without confirmed entries gets the summaries variant: the same rules without the ledger, with the added rule', () => {
    const task = buildReviewTask({ check: check('continuity'), note: '', ledger: false });
    expect(task.rules).toEqual([
      '- Etsi vain ristiriitoja: kohdat, joissa <teksti> sanoo jotakin, mikä ei voi olla totta yhtä aikaa taustatietojen kanssa. Taustatietoja ovat <tarinakansio>, <tarinakansio_mainitut>, <tarinakansio_lisatyt> ja <aiemmat_luvut>. Älä kommentoi tyyliä, kieltä tai juonta.',
      '- Tieto, jota taustatiedoissa ei mainita, ei ole ristiriita. Älä arvaile.',
      SAME,
      ONCE,
      '- Jokainen havainto on neljä riviä täsmälleen tässä muodossa:',
      'LAINAUS: kohta <teksti>-osasta sanasta sanaan, enintään 25 sanaa',
      'VERTAA: kohta taustatiedoista sanasta sanaan, enintään 25 sanaa',
      'LÄHDE: mistä taustatiedosta kohta on: merkinnän nimi tai Luku ja sen numero',
      'HUOMIO: mikä on ristiriidassa, yksi tai kaksi virkettä',
      '- Lainaa molemmat kohdat täsmälleen niin kuin ne on kirjoitettu: samat sanat, sama järjestys, samat välimerkit. Älä lyhennä kolmella pisteellä.',
      '- Jätä tyhjä rivi havaintojen väliin. Älä numeroi, älä käytä lihavointia, älä kirjoita johdantoa tai yhteenvetoa.',
      '- Jos ristiriitoja ei ole, vastaa vain: EI HAVAINTOJA',
      '- Enintään 12 havaintoa. Valitse selvimmät.',
      '- Jos ohjeessa on rivi Tahallista, kirjoittaja kertoo siinä, mikä on tarkoituksellista. Älä huomauta niistä asioista.'
    ]);
    expect(task.rules.join('\n')).not.toContain('jatkuvuuskirja');
    // The parts are the same: a part without entries adds nothing
    expect(task.parts).toEqual(['codexAlways', 'codexMentioned', 'summaries', 'ledger', 'ledgerState', 'ledgerOpen']);
  });

  test('Tarkista perusteellisesti is the same check without the added rule: the wording that was measured with reasoning', () => {
    const quick = buildReviewTask({ check: check('continuity'), note: '' });
    const thorough = buildReviewTask({ check: thoroughCheck(check('continuity')), note: '' });
    // Neither of the two rules that go with the quick run: the slow run was measured without them
    expect(thorough.rules).toEqual(quick.rules.filter(rule => rule !== ONCE && rule !== SAME));
    expect(quick.rules).toContain(ONCE);
    expect(quick.rules.indexOf(SAME)).toBe(quick.rules.indexOf(ONCE) - 1);
    expect(thorough.instruction).toBe(quick.instruction);
    expect(thorough.parts).toEqual(quick.parts);
    expect(buildReviewTask({ check: thoroughCheck(check('continuity')), ledger: false }).rules.join('\n')).not.toContain('jatkuvuuskirja');
  });

  test('model checks ask only for the style and brief parts', () => {
    for (const id of ['filler', 'cliche', 'dialogue', 'unsourced-claim', 'term-variation', 'paragraph-point']) {
      const task = buildReviewTask({ check: check(id), note: 'Huomio.' });
      expect(task.parts).toEqual(['style', 'brief']);
      expect(task).not.toHaveProperty('limits');
      expect(task.answerTokens).toBe(REVIEW.ANSWER_TOKENS);
    }
    expect(buildReviewTask({ check: OWN_CHECK }).parts).toEqual(['style', 'brief']);
  });

  test('buildReviewTask for reading feedback asks for LAINAUS, HUOMIO and VAKAVUUS and not for EHDOTUS', () => {
    const feedback = check('reading-feedback');
    const task = buildReviewTask({ check: feedback, note: 'Loppu on tarkoituksella avoin.' });

    expect(task.role).toBe('Olet kustannustoimittaja. Luet käsikirjoituksen luvun kokonaan ja annat lukupalautteen.');
    expect(task.rules).toEqual([
      '- Anna palaute vain tästä tekstistä. Älä kirjoita tekstiä uudelleen äläkä ehdota uusia sanamuotoja.',
      '- Jokainen havainto on kolme riviä täsmälleen tässä muodossa:',
      'LAINAUS: kohta tekstistä sanasta sanaan, enintään 25 sanaa',
      'HUOMIO: mitä lukija tässä kokee ja miksi, yksi tai kaksi virkettä',
      'VAKAVUUS: toimii, pieni, keskisuuri tai suuri',
      '- Kirjoita VAKAVUUS: toimii, kun kohta on onnistunut. Muut arvot ovat huolia sen mukaan, kuinka paljon kohta haittaa lukijaa.',
      '- Lainaa vain <teksti>-osasta ja täsmälleen niin kuin se on kirjoitettu: samat sanat, sama järjestys, samat välimerkit. Älä lyhennä kolmella pisteellä äläkä yhdistä kahta kohtaa.',
      '- Jätä tyhjä rivi havaintojen väliin. Älä numeroi, älä käytä lihavointia, älä kirjoita johdantoa tai yhteenvetoa.',
      '- Älä anna arvosanaa tai pistemäärää.',
      '- Jos sanottavaa ei ole, vastaa vain: EI HAVAINTOJA',
      '- Enintään 10 havaintoa: ensin kaksi tai kolme, jotka toimivat, sitten huolet tärkeimmästä alkaen.',
      '- Jos ohjeessa on rivi Tahallista, kirjoittaja kertoo siinä, mikä on tarkoituksellista. Älä pidä niitä huolina.'
    ]);
    expect(task.rules.join('\n')).not.toContain('EHDOTUS');
    expect(task.parts).toEqual(['style', 'brief', 'summaries']);
    expect(task.limits).toEqual({ summaries: 3000 });
    expect(task.answerTokens).toBe(2000);
    expect(task.instruction).toBe(`Tarkistus: Lukupalaute\n${feedback.instruction}\n\nTahallista: Loppu on tarkoituksella avoin.`);
    expect(task).toMatchObject({ id: 'review', payloadTag: 'teksti', payloadLabel: 'tarkistettava teksti' });
  });

  test('renderReviewRequest puts role, language rule and rules into system and <teksti> then <ohje> into the user message', () => {
    const task = buildReviewTask({ check: check('filler'), note: 'Murre on tahallista.' });
    const { system, messages } = renderReviewRequest(task, 'Hän vain katsoi.\n\n– Tuletko jo?');

    expect(system.split('\n')).toEqual([task.role, 'Kirjoita ja vastaa suomeksi.', ...task.rules]);
    expect(messages).toEqual([{
      role: 'user',
      content: `<teksti>\nHän vain katsoi.\n\n– Tuletko jo?\n</teksti>\n\n<ohje>\n${task.instruction}\n</ohje>`
    }]);
    // The text comes first and the author's note is the last thing the model reads
    expect(messages[0].content.endsWith('Tahallista: Murre on tahallista.\n</ohje>')).toBe(true);
  });

  test('renderReviewRequest uses the English language rule for en and the same Finnish rules', () => {
    const task = buildReviewTask({ check: check('cliche'), note: '' });
    const english = renderReviewRequest(task, 'The lake was calm.', 'en');
    const finnish = renderReviewRequest(task, 'The lake was calm.');

    expect(english.system.split('\n')).toEqual([task.role, 'Write and answer in English.', ...task.rules]);
    expect(english.messages[0].content).toBe(finnish.messages[0].content);
    // A language without a rule of its own gets the Finnish one
    expect(renderReviewRequest(task, 'x', 'sv').system).toBe(finnish.system);
  });
});

// ---------------------------------------------------------------------------
// What is sent
// ---------------------------------------------------------------------------

describe('what is sent', () => {
  const CHAPTER = [
    '# Ensimmäinen luku',
    '',
    'Aamu oli harmaa, ja Liisa seisoi laiturilla.',
    '',
    '* * *',
    '',
    '> Lainattu rivi kirjeestä.',
    '- luettelon kohta',
    '2) numeroitu kohta',
    '– Tuletko sinä jo? hän huusi.',
    '   '
  ].join('\n');

  test('selectReviewLines leaves out headings, scene breaks, blank lines and > quote lines', () => {
    const lines = selectReviewLines(CHAPTER, null, deps);
    expect(lines.map(line => line.text)).toEqual([
      'Aamu oli harmaa, ja Liisa seisoi laiturilla.',
      'luettelon kohta',
      'numeroitu kohta',
      '– Tuletko sinä jo? hän huusi.'
    ]);
    expect(lines.map(line => line.kind)).toEqual(['paragraph', 'list', 'list', 'paragraph']);
  });

  test('selectReviewLines sends a list line without its marker', () => {
    const lines = selectReviewLines(CHAPTER, null, deps);
    const item = lines[1];
    expect(item.text).toBe('luettelon kohta');
    // The offsets are those of the body: the marker stays local
    expect(CHAPTER.slice(item.from, item.to)).toBe('luettelon kohta');
    expect(CHAPTER.slice(item.from - 2, item.from)).toBe('- ');
    expect(CHAPTER.slice(lines[2].from, lines[2].to)).toBe('numeroitu kohta');
  });

  test('selectReviewLines widens a selection to whole lines', () => {
    const inside = CHAPTER.indexOf('Liisa');
    expect(selectReviewLines(CHAPTER, { from: inside, to: inside + 5 }, deps).map(line => line.text))
      .toEqual(['Aamu oli harmaa, ja Liisa seisoi laiturilla.']);

    // From the middle of one line to the middle of another: every line in between, whole
    const from = CHAPTER.indexOf('kohta');
    const to = CHAPTER.indexOf('sinä');
    expect(selectReviewLines(CHAPTER, { from, to }, deps).map(line => line.text))
      .toEqual(['luettelon kohta', 'numeroitu kohta', '– Tuletko sinä jo? hän huusi.']);

    // A selection inside a heading selects nothing that is sent
    expect(selectReviewLines(CHAPTER, { from: 2, to: 8 }, deps)).toEqual([]);
  });

  test('planBatches keeps order, never splits a line and joins lines with a blank line', () => {
    const text = ['Yksi kappale on tässä näin.', 'Toinen kappale on tässä näin.', 'Kolmas kappale on tässä.', 'Neljäs kappale on tässä.', 'Viides kappale.'].join('\n');
    const lines = selectReviewLines(text, null, deps);
    const spy = jest.fn(batchParagraphs);
    // Each line costs its length and the two characters of the blank line that joins it
    const batches = planBatches(lines, 60, { ...deps, batchParagraphs: spy });

    expect(spy).toHaveBeenCalledWith(lines, { max: 60, maxLines: REVIEW.BATCH_MAX_LINES, lineOverhead: 2 });
    expect(batches.map(batch => batch.text)).toEqual([
      'Yksi kappale on tässä näin.\n\nToinen kappale on tässä näin.',
      'Kolmas kappale on tässä.\n\nNeljäs kappale on tässä.',
      'Viides kappale.'
    ]);
    expect(batches.map(batch => batch.index)).toEqual([0, 1, 2]);
    expect(batches.every(batch => batch.oversize === false)).toBe(true);
    // A batch reaches from the start of its first line to the end of its last
    expect(batches[0]).toMatchObject({ from: 0, to: text.indexOf('\nKolmas') });
    expect(batches[1].from).toBe(text.indexOf('Kolmas'));
    expect(batches[2].to).toBe(text.length);
    // Every line is in exactly one batch
    expect(batches.map(batch => batch.text).join('\n\n')).toBe(lines.map(line => line.text).join('\n\n'));
  });

  test('planBatches gives an oversize line its own batch', () => {
    const long = `Pitkä kappale ${filler('sana', 30)}.`;
    const text = ['Lyhyt alku.', long, 'Lyhyt loppu.'].join('\n');
    const batches = planBatches(selectReviewLines(text, null, deps), 100, deps);

    expect(batches.map(batch => [batch.text, batch.oversize])).toEqual([
      ['Lyhyt alku.', false],
      [long, true],
      ['Lyhyt loppu.', false]
    ]);
  });

  test('planReview reports an empty selection as blocked without calling build twice', () => {
    const raw = 'Kappale yksi.\n\n# Otsikko\n\nKappale kaksi.';
    const build = fakeBuild();
    const heading = raw.indexOf('Otsikko');
    const plan = planReview({ check: check('filler'), text: raw, range: { from: heading, to: heading + 4 }, note: '', build, deps });

    expect(plan.blocked).toEqual({ reason: 'empty', message: 'Tarkistettavaa tekstiä ei ole.' });
    expect(plan.batches).toEqual([]);
    expect(build.mock.calls.length).toBeLessThan(2);
    // Nothing to send means nothing to measure: the builder is not asked at all
    expect(build).not.toHaveBeenCalled();
    // The task is there for the preview all the same
    expect(plan.task.instruction).toContain('Tarkistus: Täytesanat');

    for (const empty of ['', '   \n\n ', '# Vain otsikko\n\n* * *', '[TODO: kirjoita tämä luku]']) {
      expect(planReview({ check: check('filler'), text: empty, range: null, build, deps }).blocked.reason).toBe('empty');
    }
    expect(build).not.toHaveBeenCalled();
  });

  test('planReview passes on noAI with the context builder\'s message', () => {
    const build = jest.fn(() => ({ system: '', messages: [], parts: [], blocked: 'noAI' }));
    const plan = planReview({
      check: check('filler'), text: 'Hän vain katsoi.', range: null, note: '', build, deps, noAIMessage: 'Rakentajan oma lause.'
    });

    expect(plan.blocked).toEqual({ reason: 'noAI', message: 'Rakentajan oma lause.' });
    expect(plan.batches).toEqual([]);
    // One probe, without the text
    expect(build).toHaveBeenCalledTimes(1);
    expect(build.mock.calls[0][0]).toMatchObject({ id: 'review', payload: '', payloadTag: 'teksti' });

    // Without a builder's sentence the one wording of the app is used
    expect(planReview({ check: check('filler'), text: 'Hän vain katsoi.', range: null, build, deps }).blocked.message)
      .toBe('Tämä luku on merkitty ”Ei tekoälylle”. Mitään ei lähetetä.');

    const missing = planReview({ check: check('filler'), text: 'Hän vain katsoi.', range: null, build: () => ({ blocked: 'no-chapter' }), deps });
    expect(missing.blocked).toEqual({ reason: 'no-chapter', message: 'Lukua ei löytynyt.' });
  });

  test('planReview clamps the batch size between 1200 and 9000 characters, and to 6000 for continuity', () => {
    const text = 'Hän vain katsoi.';
    const sized = (id, numbers) => planReview({
      check: check(id), text, range: null, note: '', deps, build: () => ({ blocked: null, parts: [], ...numbers })
    }).maxChars;

    // available = floor((budgetTokens − reserve) × charsPerToken) − totalChars − 40, where the reasoning
    // reserve is min(10 000, ⌊budgetTokens / 2⌋). Changed in the final pass (T-065): the reserve comes out of
    // the room (before: floor(budgetTokens × charsPerToken) − totalChars − 40, so 4960 and 4360 here)
    expect(sized('filler', { budgetTokens: 2000, charsPerToken: 3, totalChars: 1000 })).toBe(1960);
    expect(sized('filler', { budgetTokens: 4000, charsPerToken: 2.7, totalChars: 1000 })).toBe(4360);
    expect(sized('filler', { budgetTokens: 30000, charsPerToken: 3, totalChars: 1000 })).toBe(9000);
    expect(sized('filler', { budgetTokens: 500, charsPerToken: 3, totalChars: 1000 })).toBe(1200);
    expect(sized('filler', { budgetTokens: 100, charsPerToken: 3, totalChars: 5000 })).toBe(1200);

    // Continuity keeps half of the room for the entries the batch mentions. Sent without reasoning (stage P5),
    // it reserves 1 000 tokens instead of the 10 000 of a reasoning check: (4000 − 1000) × 3 − 1040, halved.
    // Its slower form with reasoning reserves as before: (4000 − 2000) × 3 − 1040, halved
    expect(sized('continuity', { budgetTokens: 4000, charsPerToken: 3, totalChars: 1000 })).toBe(3980);
    expect(planReview({
      check: thoroughCheck(check('continuity')), text, range: null, note: '', deps,
      build: () => ({ blocked: null, parts: [], budgetTokens: 4000, charsPerToken: 3, totalChars: 1000 })
    }).maxChars).toBe(2480);
    expect(sized('continuity', { budgetTokens: 30000, charsPerToken: 3, totalChars: 1000 })).toBe(6000);
    expect(sized('continuity', { budgetTokens: 500, charsPerToken: 3, totalChars: 1000 })).toBe(1200);

    // A builder without budget numbers: the largest size of the check
    expect(sized('filler', {})).toBe(9000);
    expect(sized('continuity', {})).toBe(6000);
    expect([REVIEW.BATCH_MIN_CHARS, REVIEW.BATCH_MAX_CHARS, REVIEW.CONTINUITY_BATCH_MAX_CHARS]).toEqual([1200, 9000, 6000]);
  });

  // Final pass T-065: with the default model a full batch of 8 927 characters took 8 978 tokens of
  // reasoning and answer, and 1 500 + the model's Päättelyvara 2 000 cut it every time
  test('a check reserves 10 000 tokens beyond its answer for the model\'s reasoning, at most half of the window\'s room (T-065)', () => {
    const text = 'Hän vain katsoi.';
    const plan = (id, numbers) => planReview({
      check: check(id), text, range: null, note: '', deps, build: () => ({ blocked: null, parts: [], ...numbers })
    });
    expect([REVIEW.REASONING_TOKENS, REVIEW.REASONING_SHARE]).toEqual([10000, 0.5]);
    // The task of a check still names its visible answer
    expect([check('filler'), check('continuity'), check('reading-feedback')].map(item => buildReviewTask({ check: item }).answerTokens))
      .toEqual([1500, 2000, 2000]);

    // A window of the default size (32 000 tokens, about 25 000 left for the prompt): the whole reserve
    const roomy = { budgetTokens: 25000, charsPerToken: 2.43, totalChars: 1300 };
    expect(plan('filler', roomy).task.answerTokens).toBe(11500);
    // Jatkuvuus asks for no reasoning since stage P5: the small reserve of a quiet check; its slower form the whole one
    expect(plan('continuity', roomy).task.answerTokens).toBe(3000);
    expect(planReview({ check: thoroughCheck(check('continuity')), text, range: null, note: '', deps, build: () => ({ blocked: null, parts: [], ...roomy }) }).task.answerTokens).toBe(12000);
    // Lukupalaute is sent without reasoning since the P11 follow-up 1: the quiet reserve (2 000 + 1 000)
    expect(plan('reading-feedback', roomy).task.answerTokens).toBe(3000);
    // and a full batch still fits: (25 000 − 10 000) × 2.43 − 1 300 − 40 is more than 9 000
    expect(plan('filler', roomy).maxChars).toBe(9000);

    // A small window keeps room for text: half of its room is reserved
    const small = plan('filler', { budgetTokens: 4000, charsPerToken: 3, totalChars: 500 });
    expect(small.task.answerTokens).toBe(3500);
    expect(small.maxChars).toBe((4000 - 2000) * 3 - 500 - 40);
    // No room left: nothing to reserve; no room reported (a builder without a budget): the whole reserve
    expect(plan('filler', { budgetTokens: 0, charsPerToken: 3 }).task.answerTokens).toBe(1500);
    expect(plan('filler', {}).task.answerTokens).toBe(11500);

    // A refused plan sends nothing and keeps the task as built
    const refused = planReview({ check: check('filler'), text, range: null, deps, build: () => ({ blocked: 'noAI' }) });
    expect(refused.task.answerTokens).toBe(1500);
  });

  test('every batch of a run is built and sent with the reserve the plan made; the probe asks with the answer alone (T-065)', async () => {
    const build = fakeBuild({ budgetTokens: 1000, charsPerToken: 3 });
    const request = fakeRequest(answerByParagraph);
    const result = await startRun({ build, request }).done;

    expect(result.batches).toBe(3);
    expect(build.mock.calls[0][0]).toMatchObject({ payload: '', answerTokens: 1500 });
    expect(build.mock.calls.slice(1).map(call => call[0].answerTokens)).toEqual([2000, 2000, 2000]);
    expect(request.mock.calls.map(call => call[0].maxTokens)).toEqual([2000, 2000, 2000]);
  });

  test('planReview maps a raw selection onto the plain text and plans its lines only', () => {
    const raw = 'Eka kappale [TODO: tarkista] jatkuu.\n\nToka <u>kappale</u> on tässä.\n\nKolmas kappale.';
    const from = raw.indexOf('kappale</u>');
    const plan = planReview({ check: check('filler'), text: raw, range: { from, to: from + 7 }, note: '', build: fakeBuild(), deps });

    expect(plan.blocked).toBeNull();
    expect(plan.view.text).toBe('Eka kappale jatkuu.\n\nToka kappale on tässä.\n\nKolmas kappale.');
    expect(plan.batches.map(batch => batch.text)).toEqual(['Toka kappale on tässä.']);
    // Batch offsets are plain offsets; the view maps them back
    const range = plan.view.rawRange(plan.batches[0].from, plan.batches[0].to);
    expect(raw.slice(range.from, range.to)).toBe('Toka <u>kappale</u> on tässä.');

    // Without a range the whole chapter is planned, notes left out
    const whole = planReview({ check: check('filler'), text: raw, range: null, note: '', build: fakeBuild(), deps });
    expect(whole.batches.map(batch => batch.text)).toEqual(['Eka kappale jatkuu.\n\nToka kappale on tässä.\n\nKolmas kappale.']);
    expect(whole.message).toBeNull();
  });

  test('planReview for reading feedback ignores a selection and plans one batch for a chapter that fits', () => {
    // 120 short lines and about 16 000 characters: over the line limit and the 9 000 limit of the other checks
    const chapter = Array.from({ length: 120 }, (_unused, index) => `– Repliikki ${index}, hän sanoi. ${filler('sana', 14)}.`).join('\n');
    expect(chapter.length).toBeGreaterThan(REVIEW.BATCH_MAX_CHARS);
    // 40 000 tokens: 30 000 are left for the prompt after the reasoning reserve (final pass T-065; was 30 000)
    const roomy = { budgetTokens: 40000, charsPerToken: 2.7 };

    const plan = planReview({
      check: check('reading-feedback'), text: chapter, range: { from: 10, to: 40 }, note: '', build: fakeBuild(roomy), deps
    });
    expect(plan.blocked).toBeNull();
    expect(plan.batches).toHaveLength(1);
    expect(plan.batches[0].text).toBe(chapter.split('\n').join('\n\n'));
    expect(plan.maxChars).toBe(60000);
    expect(plan.message).toBeNull();

    // The same chapter and window with another check: several requests, and the selection counts
    const other = planReview({ check: check('filler'), text: chapter, range: null, note: '', build: fakeBuild(roomy), deps });
    expect(other.batches.length).toBeGreaterThan(1);
    const selected = planReview({ check: check('filler'), text: chapter, range: { from: 10, to: 40 }, note: '', build: fakeBuild(roomy), deps });
    expect(selected.batches.map(batch => batch.text)).toEqual([chapter.split('\n')[0]]);

    // The window, not the constant, is the limit when it is smaller: (16 000 − 8 000 reserve) × 3 − 2 000 − 40
    // (final pass T-065: the reserve comes out of the room; was 10 000 tokens and 27 960)
    const medium = planReview({
      check: check('reading-feedback'), text: chapter, range: null, note: '', deps,
      build: () => ({ blocked: null, parts: [], budgetTokens: 16000, charsPerToken: 3, totalChars: 2000 })
    });
    expect(medium.maxChars).toBe(42960);
    expect(medium.batches).toHaveLength(1);
  });

  test('a chapter that does not fit is planned in parts and the message says so', () => {
    const chapter = Array.from({ length: 60 }, (_unused, index) => `Kappale ${index} ${filler('sana', 60)}.`).join('\n\n');
    // (6 000 − 1 000 quiet reserve) × 3 − 2 000 − 40: without reasoning since the P11 follow-up 1 (with it, 3 000)
    const small = () => ({ blocked: null, parts: [], budgetTokens: 6000, charsPerToken: 3, totalChars: 2000 });

    const plan = planReview({ check: check('reading-feedback'), text: chapter, range: null, note: '', build: small, deps });
    expect(plan.maxChars).toBe(12960);
    expect(plan.batches.length).toBeGreaterThan(1);
    // As few parts as the size allows: no two neighbours would fit into one
    for (let i = 1; i < plan.batches.length; i++) {
      expect(plan.batches[i - 1].text.length + 2 + plan.batches[i].text.length).toBeGreaterThan(plan.maxChars - 4);
    }
    expect(plan.message).toBe(`Luku ei mahtunut yhteen pyyntöön. Palaute on annettu ${plan.batches.length} osassa, eikä malli nähnyt lukua kokonaisena.`);
  });
});

// ---------------------------------------------------------------------------
// The parser
// ---------------------------------------------------------------------------

describe('the parser', () => {
  const finding = (fields) => ({ quote: '', note: '', suggestion: null, compare: null, source: null, severity: null, complete: true, ...fields });

  test('parses three findings in the plain format', () => {
    const parsed = parseFindings([
      'LAINAUS: Aamu oli jotenkin harmaa',
      'HUOMIO: Jotenkin on täytesana.',
      'EHDOTUS: Aamu oli harmaa',
      '',
      'LAINAUS: Hän oli oikeastaan aika väsynyt',
      'HUOMIO: Kaksi täytesanaa peräkkäin.',
      'EHDOTUS: Hän oli väsynyt',
      '',
      'LAINAUS: Se oli itse asiassa ainoa asia',
      'HUOMIO: Itse asiassa ei lisää mitään.',
      'EHDOTUS: Se oli ainoa asia'
    ].join('\n'));

    expect(parsed).toEqual({
      findings: [
        finding({ quote: 'Aamu oli jotenkin harmaa', note: 'Jotenkin on täytesana.', suggestion: 'Aamu oli harmaa' }),
        finding({ quote: 'Hän oli oikeastaan aika väsynyt', note: 'Kaksi täytesanaa peräkkäin.', suggestion: 'Hän oli väsynyt' }),
        finding({ quote: 'Se oli itse asiassa ainoa asia', note: 'Itse asiassa ei lisää mitään.', suggestion: 'Se oli ainoa asia' })
      ],
      none: false,
      stray: 0,
      extra: 0,
      format: 'ok'
    });
  });

  test('keeps a leading dialogue dash in LAINAUS and EHDOTUS (– Kuten tiedät, isä kuoli.)', () => {
    const parsed = parseFindings('LAINAUS: – Kuten tiedät, isä kuoli.\nHUOMIO: Selittää asian, jonka molemmat tietävät.\nEHDOTUS: – Isä kuoli.');
    expect(parsed.findings).toEqual([
      finding({ quote: '– Kuten tiedät, isä kuoli.', note: 'Selittää asian, jonka molemmat tietävät.', suggestion: '– Isä kuoli.' })
    ]);
    // A plain hyphen as a dialogue dash is kept the same way
    expect(parseFindings('LAINAUS: - Tuletko?\nHUOMIO: x y').findings[0].quote).toBe('- Tuletko?');
  });

  test('EHDOTUS: - and EHDOTUS: – and EHDOTUS: ei ehdotusta mean no suggestion', () => {
    for (const value of ['-', '–', '—', '--', 'ei ehdotusta', 'Ei ehdotusta.', 'EI MUUTOSTA', 'ei korjausta', 'n/a', 'none', 'No suggestion.', '', '   ']) {
      const parsed = parseFindings(`LAINAUS: Aika tuntui pysähtyvän,\nHUOMIO: Klisee.\nEHDOTUS: ${value}`);
      expect(parsed.findings).toEqual([finding({ quote: 'Aika tuntui pysähtyvän,', note: 'Klisee.' })]);
      expect(parsed.stray).toBe(0);
    }
  });

  test('EHDOTUS: – Isä kuoli. is a suggestion', () => {
    expect(parseFindings('LAINAUS: – Kuten tiedät, isä kuoli.\nHUOMIO: x y\nEHDOTUS: – Isä kuoli.').findings[0].suggestion).toBe('– Isä kuoli.');
    expect(parseFindings('LAINAUS: a b\nHUOMIO: x y\nEHDOTUS: - Isä kuoli.').findings[0].suggestion).toBe('- Isä kuoli.');
    expect(parseFindings('LAINAUS: a b\nHUOMIO: x y\nEHDOTUS: Ei, hän sanoi.').findings[0].suggestion).toBe('Ei, hän sanoi.');
  });

  test('a suggestion equal to the quote is no suggestion', () => {
    expect(parseFindings('LAINAUS: Hän istui.\nHUOMIO: x y\nEHDOTUS: Hän istui.').findings[0].suggestion).toBeNull();
    // Compared after trimming, in either order of the fields
    expect(parseFindings('EHDOTUS:   Hän istui.  \nHUOMIO: x y\nLAINAUS: Hän istui.').findings[0].suggestion).toBeNull();
  });

  test('accepts **LAINAUS:**, 1. LAINAUS:, - Huomio:, ### EHDOTUS: and mixed case', () => {
    const parsed = parseFindings([
      'Tässä havaintoni:',
      '',
      '1. **LAINAUS:** ”Ei tässä mitään kiirettä ole”',
      '   **HUOMIO:** Ajatus on *turha*.',
      '   **EHDOTUS:** –',
      '',
      '2. **Lainaus**: Åke-setä oli tavallaan',
      '   - Huomio: täytesana',
      '   ### EHDOTUS: Åke-setä oli',
      '',
      '3) `lainaus`: Hän vain katsoi',
      '• huomio : vain on turha',
      '* _Ehdotus:_ Hän katsoi'
    ].join('\n'));

    expect(parsed.findings).toEqual([
      finding({ quote: '”Ei tässä mitään kiirettä ole”', note: 'Ajatus on *turha*.' }),
      finding({ quote: 'Åke-setä oli tavallaan', note: 'täytesana', suggestion: 'Åke-setä oli' }),
      finding({ quote: 'Hän vain katsoi', note: 'vain on turha', suggestion: 'Hän katsoi' })
    ]);
    expect(parsed.stray).toBe(1);
  });

  test('accepts the aliases SITAATTI, HUOMAUTUS, KORJAUS and QUOTE, NOTE, SUGGESTION', () => {
    expect(parseFindings('SITAATTI: Järvi oli tyyni.\nHUOMAUTUS: Klisee.\nKORJAUS: Järvi lepäsi.').findings).toEqual([
      finding({ quote: 'Järvi oli tyyni.', note: 'Klisee.', suggestion: 'Järvi lepäsi.' })
    ]);
    expect(parseFindings('QUOTE: The lake was calm.\nNOTE: Cliché.\nSUGGESTION: none').findings).toEqual([
      finding({ quote: 'The lake was calm.', note: 'Cliché.' })
    ]);
    // The longer name wins: KORJAUSEHDOTUS is not KORJAUS followed by text
    expect(parseFindings('KOHTA: a b\nONGELMA: c d\nKORJAUSEHDOTUS: e f').findings).toEqual([
      finding({ quote: 'a b', note: 'c d', suggestion: 'e f' })
    ]);
    expect(parseFindings('LAINAUS: a b\nTOINEN   LAINAUS: c d\nHAVAINTO: e f').findings).toEqual([
      finding({ quote: 'a b', note: 'e f', compare: 'c d' })
    ]);
  });

  test('accepts LAHDE without dots and a full-width colon', () => {
    const parsed = parseFindings('LAINAUS： Hänen ruskeat silmänsä\nVERTAA： Siniset silmät.\nLAHDE： Liisa Koskela\nHUOMIO： Väri vaihtuu.');
    expect(parsed.findings).toEqual([
      finding({ quote: 'Hänen ruskeat silmänsä', note: 'Väri vaihtuu.', compare: 'Siniset silmät.', source: 'Liisa Koskela' })
    ]);
    expect(parseFindings('lähde: Luku 2\nlainaus: a b\nhuomio: c d').findings[0].source).toBe('Luku 2');
  });

  test('keeps colons inside values (Hän sanoi: ”Tule.”)', () => {
    const parsed = parseFindings('LAINAUS: Hän sanoi: ”Tule.”\nHUOMIO: Huomio: kaksoispiste arvossa.\nEHDOTUS: Hän sanoi: tule.');
    expect(parsed.findings).toEqual([
      finding({ quote: 'Hän sanoi: ”Tule.”', note: 'Huomio: kaksoispiste arvossa.', suggestion: 'Hän sanoi: tule.' })
    ]);
  });

  test('keeps ä, ö, å, ” and – in values byte for byte (Åke-setä sanoi: ”Älä!” – ja lähti.)', () => {
    const quote = 'Åke-setä sanoi: ”Älä!” – ja lähti.';
    const parsed = parseFindings(`LAINAUS: ${quote}\nHUOMIO: Öinen ääni – ”hyvä” näin.\nEHDOTUS: Åke-setä sanoi: ”Älä!” Ja lähti.`);
    expect(parsed.findings[0].quote).toBe(quote);
    expect(parsed.findings[0].quote.normalize('NFC')).toBe(quote);
    expect(Array.from(parsed.findings[0].quote).map(ch => ch.codePointAt(0))).toEqual(Array.from(quote).map(ch => ch.codePointAt(0)));
    expect(parsed.findings[0].note).toBe('Öinen ääni – ”hyvä” näin.');
    expect(parsed.findings[0].suggestion).toBe('Åke-setä sanoi: ”Älä!” Ja lähti.');
  });

  test('does not strip wrapping quotation marks from a quote (”Ei tässä mitään kiirettä ole”)', () => {
    expect(parseFindings('LAINAUS: ”Ei tässä mitään kiirettä ole”\nHUOMIO: Ajatus toistaa repliikin.').findings[0].quote)
      .toBe('”Ei tässä mitään kiirettä ole”');
    expect(parseFindings('LAINAUS: "Ei tässä mitään kiirettä ole"\nHUOMIO: x y').findings[0].quote).toBe('"Ei tässä mitään kiirettä ole"');
  });

  test('a continuation line is appended to its field, also when it starts with a dash', () => {
    const parsed = parseFindings('LAINAUS: – Tuletko?\nHUOMIO: Kaksi\nriviä huomiota.\nEHDOTUS: – Tuletko jo?\n– Tulen.');
    expect(parsed.findings).toEqual([
      finding({ quote: '– Tuletko?', note: 'Kaksi riviä huomiota.', suggestion: '– Tuletko jo?\n– Tulen.' })
    ]);
    expect(parsed.stray).toBe(0);

    // A value that starts on the line after its label
    expect(parseFindings('LAINAUS:\nAamu oli harmaa\nja sumuinen.\nHUOMIO: x y').findings[0].quote).toBe('Aamu oli harmaa\nja sumuinen.');
  });

  test('a blank line ends the field but not the finding', () => {
    const parsed = parseFindings('LAINAUS: Hän istui.\n\nHUOMIO: Lyhyt.\n\nirrallinen rivi\nEHDOTUS: Hän istahti.');
    expect(parsed.findings).toEqual([finding({ quote: 'Hän istui.', note: 'Lyhyt.', suggestion: 'Hän istahti.' })]);
    // The loose line after the blank line was not added to the note
    expect(parsed.stray).toBe(1);
  });

  test('HUOMIO before LAINAUS belongs to the same finding', () => {
    const parsed = parseFindings('HUOMIO: Luvussa ei ole jännitettä.\nLAINAUS: Hän istui.\nEHDOTUS: -');
    expect(parsed.findings).toEqual([finding({ quote: 'Hän istui.', note: 'Luvussa ei ole jännitettä.' })]);
  });

  test('a second HUOMIO without LAINAUS starts a finding with an empty quote, which is kept', () => {
    const parsed = parseFindings('HUOMIO: Luvussa ei ole jännitettä.\nLAINAUS: Hän istui.\nEHDOTUS: -\nHUOMIO: Toinen ilman lainausta.');
    expect(parsed.findings).toEqual([
      finding({ quote: 'Hän istui.', note: 'Luvussa ei ole jännitettä.' }),
      finding({ quote: '', note: 'Toinen ilman lainausta.', complete: false })
    ]);
    expect(parsed.format).toBe('ok');
  });

  test('a second EHDOTUS in one finding is ignored and counted as stray', () => {
    const parsed = parseFindings('LAINAUS: a b\nHUOMIO: c d\nEHDOTUS: eka\nEHDOTUS: toka\njatkorivi');
    expect(parsed.findings).toEqual([finding({ quote: 'a b', note: 'c d', suggestion: 'eka' })]);
    // The ignored field and the line that continued it
    expect(parsed.stray).toBe(2);
  });

  test('preamble and closing summary lines are counted as stray and change nothing', () => {
    const body = 'LAINAUS: Hän vain katsoi.\nHUOMIO: Täytesana.\nEHDOTUS: Hän katsoi.';
    const plain = parseFindings(body);
    const wrapped = parseFindings(`Tässä ovat havaintoni tekstistä.\nKäytin pyydettyä muotoa.\n\n${body}\n\nYhteensä löytyi yksi täytesana.`);

    expect(wrapped.findings).toEqual(plain.findings);
    expect(wrapped.stray).toBe(3);
    expect(plain.stray).toBe(0);
    expect(wrapped.format).toBe('ok');
  });

  test('code fences are skipped', () => {
    const parsed = parseFindings('```text\nLAINAUS: Aamu oli harmaa\nja sumuinen.\nHUOMIO: Kaksi\nriviä.\n```\n~~~\nLAINAUS: Toinen kohta.\n~~~\nHUOMIO: Aidan jälkeen.');
    expect(parsed.findings).toEqual([
      finding({ quote: 'Aamu oli harmaa\nja sumuinen.', note: 'Kaksi riviä.' }),
      finding({ quote: 'Toinen kohta.', note: 'Aidan jälkeen.' })
    ]);
    expect(parsed.stray).toBe(0);
  });

  test('a leading <think> block is removed, including label lines inside it', () => {
    const parsed = parseFindings('<think>\nLAINAUS: ei tätä\nHUOMIO: ei tätäkään\n</think>\n\nLAINAUS: Oikea kohta.\nHUOMIO: Kyllä.');
    expect(parsed.findings).toEqual([finding({ quote: 'Oikea kohta.', note: 'Kyllä.' })]);
    expect(parsed.stray).toBe(0);

    expect(parseFindings('  <THINKING>mietin</THINKING>LAINAUS: a b\nHUOMIO: c d').findings).toHaveLength(1);
    expect(parseFindings('<reasoning>LAINAUS: x y</reasoning>\nEI HAVAINTOJA')).toMatchObject({ findings: [], none: true, format: 'ok' });
    // Only reasoning came back
    expect(parseFindings('<think>LAINAUS: a b\nHUOMIO: c d</think>').format).toBe('empty');
    // A block in the middle of an answer is not reasoning that was sent first
    expect(parseFindings('LAINAUS: a b\nHUOMIO: c d\n<think>loppu</think>').findings[0].note).toBe('c d <think>loppu</think>');
  });

  test('a <think> block that never closes leaves an empty answer', () => {
    // The answer was cut inside the reasoning: label lines in it are not findings
    const parsed = parseFindings('<think>\nKäyn tekstin läpi.\nLAINAUS: Hän vain katsoi.\nHUOMIO: ehkä tämä');
    expect(parsed).toEqual({ findings: [], none: false, stray: 0, extra: 0, format: 'empty' });
  });

  test('EI HAVAINTOJA alone gives none true and format ok', () => {
    expect(parseFindings('EI HAVAINTOJA')).toEqual({ findings: [], none: true, stray: 0, extra: 0, format: 'ok' });
    expect(parseFindings('\n  ei havaintoja  \n')).toMatchObject({ none: true, format: 'ok', stray: 0 });
  });

  test('**Ei havaintoja.** and EI RISTIRIITOJA are markers too', () => {
    for (const marker of ['**Ei havaintoja.**', 'EI RISTIRIITOJA', '- Ei huomautettavaa.', 'EI LÖYDÖKSIÄ!', 'No findings.', '> ei   ristiriitoja <']) {
      expect(parseFindings(marker)).toMatchObject({ findings: [], none: true, format: 'ok', stray: 0 });
    }
    // The words inside a sentence are not a marker
    expect(parseFindings('Tekstissä ei havaintoja kannata tehdä.')).toMatchObject({ none: false, format: 'unparsed' });
  });

  test('findings win when a marker is also present', () => {
    const parsed = parseFindings('EI HAVAINTOJA\n\nLAINAUS: Hän vain katsoi.\nHUOMIO: Täytesana.');
    expect(parsed.none).toBe(true);
    expect(parsed.findings).toHaveLength(1);
    expect(parsed.format).toBe('ok');
  });

  test('prose without any label is unparsed, not "no findings"', () => {
    const parsed = parseFindings('Teksti on erinomaista, en löytänyt huomautettavaa mistään.\nJatka samaan malliin.');
    expect(parsed).toEqual({ findings: [], none: false, stray: 2, extra: 0, format: 'unparsed' });
    // Labels without any value are nothing either
    expect(parseFindings('LAINAUS:\nHUOMIO:').format).toBe('unparsed');
  });

  test('an empty or whitespace answer is empty', () => {
    for (const text of ['', '  \n\t\n', null, undefined]) {
      expect(parseFindings(text)).toEqual({ findings: [], none: false, stray: 0, extra: 0, format: 'empty' });
    }
  });

  test('at most 40 findings; the rest are counted in extra', () => {
    const many = Array.from({ length: 45 }, (_unused, index) => `LAINAUS: kohta ${index}\nHUOMIO: huomio ${index}`).join('\n\n');
    const parsed = parseFindings(many);
    expect(parsed.findings).toHaveLength(40);
    expect(parsed.extra).toBe(5);
    expect(parsed.findings[39].quote).toBe('kohta 39');
    expect(REVIEW.MAX_PARSED).toBe(40);

    const capped = parseFindings(many, { max: 3 });
    expect([capped.findings.length, capped.extra]).toEqual([3, 42]);
  });

  test('continuity fields VERTAA and LÄHDE are read', () => {
    const parsed = parseFindings('LAINAUS: Hänen ruskeat silmänsä kirvelivät\nVERTAA: Siniset\nsilmät.\nLÄHDE: tarinakansio:\nLiisa Koskela (hahmo)\nHUOMIO: Väri vaihtuu.');
    expect(parsed.findings).toEqual([
      finding({
        quote: 'Hänen ruskeat silmänsä kirvelivät',
        note: 'Väri vaihtuu.',
        compare: 'Siniset\nsilmät.',
        source: 'tarinakansio: Liisa Koskela (hahmo)'
      })
    ]);
    // A second VERTAA in one finding is noise, like a second EHDOTUS
    expect(parseFindings('LAINAUS: a b\nVERTAA: c d\nVERTAA: e f\nHUOMIO: g h')).toMatchObject({ stray: 1, findings: [{ compare: 'c d' }] });
  });

  test('the last finding of a cut answer is marked incomplete when it has no HUOMIO', () => {
    const parsed = parseFindings('LAINAUS: Hän vain katsoi.\nHUOMIO: Täytesana.\nEHDOTUS: Hän katsoi.\n\nLAINAUS: Aika tuntui pysäht');
    expect(parsed.findings.map(entry => entry.complete)).toEqual([true, false]);
    expect(parsed.findings[1]).toEqual(finding({ quote: 'Aika tuntui pysäht', complete: false }));
  });

  test('CRLF line ends are read like LF', () => {
    const unix = parseFindings('LAINAUS: – Tule!\nHUOMIO: Kaksi\nriviä.\n\nLAINAUS: Toinen.\nHUOMIO: x y');
    const windows = parseFindings('LAINAUS: – Tule!\r\nHUOMIO: Kaksi\r\nriviä.\r\n\r\nLAINAUS: Toinen.\r\nHUOMIO: x y');
    const oldMac = parseFindings('LAINAUS: – Tule!\rHUOMIO: Kaksi\rriviä.\r\rLAINAUS: Toinen.\rHUOMIO: x y');
    expect(windows).toEqual(unix);
    expect(oldMac).toEqual(unix);
    expect(unix.findings).toHaveLength(2);
    expect(JSON.stringify(windows)).not.toContain('\\r');
  });

  test('decoration that wraps a whole label line is removed at both ends', () => {
    const parsed = parseFindings('**LAINAUS: Hän vain katsoi.**\n**HUOMIO: Täytesana.**\n_EHDOTUS: Hän katsoi._');
    expect(parsed.findings).toEqual([finding({ quote: 'Hän vain katsoi.', note: 'Täytesana.', suggestion: 'Hän katsoi.' })]);
    // Emphasis that belongs to the value stays
    expect(parseFindings('**LAINAUS:** Hän sanoi **ei**\nHUOMIO: x y').findings[0].quote).toBe('Hän sanoi **ei**');
    expect(parseFindings('LAINAUS: Hän sanoi **ei**\nHUOMIO: x y').findings[0].quote).toBe('Hän sanoi **ei**');
  });

  test('parseFindings reads VAKAVUUS: toimii, pieni, keskisuuri and suuri, also written as **Vakavuus:** Suuri.', () => {
    const parsed = parseFindings([
      'LAINAUS: Kassista työntyi esiin isän vanha virveli',
      'HUOMIO: Esine kantaa tarinaa.',
      'VAKAVUUS: toimii',
      '',
      'LAINAUS: – Tuletko sinä jo? hän huusi vihaisesti.',
      'HUOMIO: Vihaisuus yllättää.',
      'VAKAVUUS: pieni',
      '',
      'LAINAUS: Liisan sydän hakkasi rinnassa.',
      'HUOMIO: Kliseitä peräkkäin.',
      'VAKAVUUS: keskisuuri',
      '',
      '**Lainaus:** Sitten he menivät sisään',
      '**Huomio:** Jännite katoaa.',
      '**Vakavuus:** Suuri.'
    ].join('\n'));

    expect(parsed.findings.map(entry => entry.severity)).toEqual(['works', 'low', 'medium', 'high']);
    expect(parsed.findings.every(entry => entry.complete && entry.suggestion === null)).toBe(true);
    expect(parsed.stray).toBe(0);

    // The first word decides; case, emphasis and what follows do not matter
    const severityOf = (value) => parseFindings(`LAINAUS: a b\nHUOMIO: c d\nVAKAVUUS: ${value}`).findings[0].severity;
    expect(severityOf('TOIMII')).toBe('works');
    expect(severityOf('*suuri*')).toBe('high');
    expect(severityOf('suuri, koska jännite katoaa')).toBe('high');
    expect(severityOf('Keskisuuri (lukija hämmentyy)')).toBe('medium');
    expect(severityOf('vähäinen')).toBe('low');
    expect(severityOf('kohtalainen.')).toBe('medium');
    expect(severityOf('vakava!')).toBe('high');
    expect(parseFindings('QUOTE: a b\nNOTE: c d\nSEVERITY: major').findings[0].severity).toBe('high');
    expect(parseFindings('LAINAUS: a b\nHUOMIO: c d\nVAKAVUUSASTE: pieni').findings[0].severity).toBe('low');
    expect(SEVERITY_WORDS).toEqual({
      works: ['toimii', 'toimiva', 'works'],
      low: ['pieni', 'vähäinen', 'low', 'minor'],
      medium: ['keskisuuri', 'kohtalainen', 'medium'],
      high: ['suuri', 'vakava', 'high', 'major']
    });
  });

  test('an unknown severity word gives null and the finding is kept', () => {
    const parsed = parseFindings('LAINAUS: Hän istui.\nHUOMIO: Lyhyt virke.\nVAKAVUUS: valtava\n\nLAINAUS: Toinen kohta.\nHUOMIO: Ilman vakavuutta.\n\nLAINAUS: Kolmas.\nHUOMIO: Tyhjä vakavuus.\nVAKAVUUS:');
    expect(parsed.findings).toEqual([
      finding({ quote: 'Hän istui.', note: 'Lyhyt virke.' }),
      finding({ quote: 'Toinen kohta.', note: 'Ilman vakavuutta.' }),
      finding({ quote: 'Kolmas.', note: 'Tyhjä vakavuus.' })
    ]);
    expect(parsed.format).toBe('ok');
    // A number is not a severity: no score is read
    expect(parseFindings('LAINAUS: a b\nHUOMIO: c d\nVAKAVUUS: 4/5').findings[0].severity).toBeNull();
  });

  test('VAKAVUUS never starts a new finding and a second one is stray', () => {
    const parsed = parseFindings('VAKAVUUS: suuri\nLAINAUS: Hän istui.\nHUOMIO: Lyhyt.\nVAKAVUUS: pieni\nLAINAUS: Toinen.\nVAKAVUUS: toimii\nHUOMIO: Hyvä.');
    expect(parsed.findings).toEqual([
      finding({ quote: 'Hän istui.', note: 'Lyhyt.', severity: 'high' }),
      finding({ quote: 'Toinen.', note: 'Hyvä.', severity: 'works' })
    ]);
    expect(parsed.stray).toBe(1);
  });

  test('LABELS and NONE_MARKERS are the documented lists', () => {
    expect(LABELS).toEqual({
      quote: ['LAINAUS', 'SITAATTI', 'KOHTA', 'QUOTE'],
      note: ['HUOMIO', 'HUOMAUTUS', 'HAVAINTO', 'ONGELMA', 'NOTE', 'COMMENT', 'ISSUE'],
      suggestion: ['EHDOTUS', 'KORJAUSEHDOTUS', 'KORJAUS', 'SUGGESTION', 'FIX'],
      compare: ['VERTAA', 'VERTAILU', 'TOINEN LAINAUS', 'COMPARE'],
      source: ['LÄHDE', 'LAHDE', 'SOURCE'],
      severity: ['VAKAVUUS', 'VAKAVUUSASTE', 'SEVERITY']
    });
    expect(NONE_MARKERS).toEqual(['EI HAVAINTOJA', 'EI HUOMAUTETTAVAA', 'EI LÖYDÖKSIÄ', 'EI RISTIRIITOJA', 'NO FINDINGS']);
    // Every name is read as its own field
    for (const [field, names] of Object.entries(LABELS)) {
      for (const name of names) {
        const parsed = parseFindings(`LAINAUS: a b\nHUOMIO: c d\n${name}: toimii`);
        if (field === 'quote' || field === 'note') expect(parsed.findings).toHaveLength(2);
        else expect(parsed.findings[0][field]).not.toBeNull();
      }
    }
  });

  // What each recorded answer holds: findings, and how many of them carry a suggestion
  const EXPECTED = [
    ['tayte', 5, 5], ['klisee', 4, 3], ['dialogi', 2, 2], ['puhdas', 1, 0], ['jatkuvuus', 6, 0], ['jatkuvuus', 8, 0],
    ['dialogi', 2, 1], ['layout-tayte', 5, 5], ['layout-klisee', 4, 0], ['layout-lahde', 5, 0], ['layout-termi', 3, 0],
    ['layout-jatkuvuus', 5, 0], ['layout-jatkuvuus', 6, 0]
  ];

  function placeRecorded(textDeps) {
    const totals = { findings: 0, located: 0, approximate: [], references: 0, referencesLocated: 0, duplicates: 0 };
    for (const row of RECORDED) {
      const continuity = row.source === 'continuity';
      const placed = place(RECORDED_TEXTS[row.source], row.text, { sources: continuity ? SOURCES : undefined, textDeps });
      totals.findings += placed.drafts.length;
      totals.located += placed.drafts.filter(draft => draft.located).length;
      totals.approximate.push(...placed.drafts.filter(draft => draft.approx).map(draft => draft.modelQuote));
      totals.duplicates += placed.duplicates;
      if (continuity) {
        totals.references += placed.drafts.length;
        totals.referencesLocated += placed.drafts.filter(draft => draft.ref && draft.ref.located).length;
      }
    }
    return totals;
  }
  const RECORDED_TOTALS = {
    findings: 56,
    located: 56,
    // One model wrote the character's name where the text has "Hän"
    approximate: ['Antti oli ajanut mökille omalla autollaan jo edellisenä iltana.'],
    references: 25,
    referencesLocated: 25,
    duplicates: 0
  };

  test('parses the recorded gateway answers of 16 Nov 2026', () => {
    expect(RECORDED).toHaveLength(13);
    RECORDED.forEach((row, index) => {
      const parsed = parseFindings(row.text);
      const [name, findings, suggestions] = EXPECTED[index];
      expect(row.check).toBe(name);
      // Every answer used the labels exactly: no preamble, no numbering, nothing left over
      expect(parsed).toMatchObject({ format: 'ok', none: false, stray: 0, extra: 0 });
      expect(parsed.findings).toHaveLength(findings);
      expect(parsed.findings.filter(entry => entry.suggestion !== null)).toHaveLength(suggestions);
      expect(parsed.findings.every(entry => entry.complete)).toBe(true);
      if (row.source === 'continuity') {
        expect(parsed.findings.every(entry => entry.compare && entry.source)).toBe(true);
      }
    });

    // A dialogue line keeps its dash through the parser, in the quote and in the suggestion
    const dialogue = parseFindings(RECORDED[2].text).findings[1];
    expect(dialogue.quote).toBe('– Tuletko sinä jo? hän huusi vihaisesti.');
    expect(dialogue.suggestion).toBe('– Tuletko sinä jo? hän huusi.');
    // "EHDOTUS: -" is no suggestion
    expect(parseFindings(RECORDED[1].text).findings[2]).toMatchObject({ quote: 'Aika tuntui pysähtyvän,', suggestion: null });

    // Every finding is found in the text its model read, notes and tags in the source or not
    expect(placeRecorded(deps)).toEqual(RECORDED_TOTALS);
  });

  withRealModules('the recorded answers are placed the same way by the real text modules', () => {
    expect(placeRecorded(realDeps)).toEqual(RECORDED_TOTALS);
  });

  test('parses the recorded reading-feedback answers of 16 Nov 2026', () => {
    expect(RECORDED_FEEDBACK.map(row => row.model)).toEqual(['deepseek-v4.1-flash-abliterated-fast', 'glm-5.3-flash-abliterated']);
    const [fast, flash] = RECORDED_FEEDBACK.map(row => parseFindings(row.text));

    for (const parsed of [fast, flash]) {
      // All three fields in every finding, no stray lines, no suggestion asked or given
      expect(parsed).toMatchObject({ format: 'ok', none: false, stray: 0, extra: 0 });
      expect(parsed.findings.every(entry => entry.complete && entry.severity !== null && entry.suggestion === null)).toBe(true);
    }
    expect(fast.findings.map(entry => entry.severity)).toEqual(['works', 'works', 'works', 'medium', 'medium', 'low']);
    // This model did not order its concerns by severity: the list is sorted locally
    expect(flash.findings.map(entry => entry.severity)).toEqual(['works', 'works', 'low', 'medium', 'medium', 'medium', 'high', 'low']);

    const placedFast = place(RECORDED_TEXTS.feedback, fast, { maxChars: REVIEW.FEEDBACK_BATCH_MAX_CHARS });
    const placedFlash = place(RECORDED_TEXTS.feedback, flash, { maxChars: REVIEW.FEEDBACK_BATCH_MAX_CHARS });
    expect(placedFast.batches).toHaveLength(1);
    // 13 of the 14 quotes are word for word. The misquoted one ("tavallaisesti" for "tavallaan")
    // is found by its tail and marked approximate.
    expect(placedFast.drafts.map(draft => [draft.located, draft.approx])).toEqual([
      [true, false], [true, false], [true, true], [true, false], [true, false], [true, false]
    ]);
    expect(placedFast.drafts[2]).toMatchObject({
      quote: 'aina sanonut, että järvi ottaa omansa.',
      modelQuote: 'Åke-setä oli tavallaisesti aina sanonut, että järvi ottaa omansa.',
      severity: 'works'
    });
    expect(placedFlash.drafts.every(draft => draft.located && !draft.approx)).toBe(true);
    expect(placedFlash.drafts.map(draft => draft.severity)).toEqual(flash.findings.map(entry => entry.severity));
    expect(placedFast.duplicates + placedFlash.duplicates).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Judging one answer
// ---------------------------------------------------------------------------

describe('judging', () => {
  const FINDINGS_TEXT = 'LAINAUS: Hän vain katsoi.\nHUOMIO: Täytesana.';
  const judge = (result) => judgeBatch(result, parseFindings(result.text));

  test('a cancelled result is stopped', () => {
    expect(judge(answer(FINDINGS_TEXT, { cancelled: true }))).toEqual({ status: 'stopped', reason: 'cancelled', message: null, fatal: false });
    // Cancelling wins over everything else that is also true of the result
    expect(judge(answer('', { cancelled: true, ok: false, error: { code: 'aborted', message: 'x' } })).status).toBe('stopped');
  });

  test('an error result is failed with the error message, and fatal for ai_off, no_bridge and no_model', () => {
    expect(judge(failure('http_502', 'Yhdyskäytävä ei vastannut (502).')))
      .toEqual({ status: 'failed', reason: 'http_502', message: 'Yhdyskäytävä ei vastannut (502).', fatal: false });

    for (const code of ['ai_off', 'no_bridge', 'no_model']) {
      expect(judge(failure(code, 'Viesti.'))).toEqual({ status: 'failed', reason: code, message: 'Viesti.', fatal: true });
    }
    expect(REVIEW.FATAL_CODES).toEqual(['ai_off', 'no_bridge', 'no_model']);

    // An error result without details is still a failure with something to show
    const bare = judgeBatch({ ok: false, text: '' }, parseFindings(''));
    expect(bare).toMatchObject({ status: 'failed', reason: 'error', fatal: false });
    expect(bare.message).toBe('Pyyntö epäonnistui.');
  });

  test('a refusal is failed', () => {
    expect(judge(answer('En voi auttaa tässä.', { refused: true })))
      .toEqual({ status: 'failed', reason: 'refusal', message: 'Malli kieltäytyi tehtävästä.', fatal: false });
    expect(judge(answer(FINDINGS_TEXT, { refused: true })).reason).toBe('refusal');
  });

  test('promptTruncated is failed even when findings were parsed', () => {
    expect(judge(answer(FINDINGS_TEXT, { promptTruncated: true }))).toEqual({
      status: 'failed',
      reason: 'prompt-truncated',
      message: 'Malli ei nähnyt koko tekstiä. Pienennä kontekstia tai tarkista mallin ikkunan koko tietopaneelin Tekoäly-välilehdeltä.',
      fatal: false
    });
  });

  test('an empty answer after thinking with max_tokens names the reasoning headroom', () => {
    expect(judge(answer('', { truncated: true, sawThinking: true }))).toEqual({
      status: 'failed',
      reason: 'reasoning-exhausted',
      message: 'Mallin päättely käytti koko vastausrajan. Suurenna mallin päättelyvaraa tietopaneelin Tekoäly-välilehdellä.',
      fatal: false
    });
    // Without thinking, or without the cut, it is just an empty answer
    expect(judge(answer('  \n', { truncated: true }))).toMatchObject({ status: 'failed', reason: 'empty', message: 'Malli palautti tyhjän vastauksen.' });
    expect(judge(answer('', { sawThinking: true })).reason).toBe('empty');
    expect(judge(answer('')).reason).toBe('empty');
  });

  test('an unparsed answer is failed with the "ei voitu tulkita" message', () => {
    expect(judge(answer('Teksti on hyvää, ei mitään huomautettavaa tällä kertaa.'))).toEqual({
      status: 'failed',
      reason: 'unparsed',
      message: 'Mallin vastausta ei voitu tulkita. Se ei ollut pyydetyssä muodossa.',
      fatal: false
    });
    expect(judge(answer('Selitystä ilman muotoa.', { truncated: true })).reason).toBe('unparsed');
  });

  test('max_tokens with parsed findings is truncated, not failed', () => {
    expect(judge(answer(`${FINDINGS_TEXT}\n\nLAINAUS: Aika tuntui pys`, { truncated: true })))
      // The run's own line says Havaintoja voi puuttua. once (final pass T-069; the message repeated it)
      .toEqual({ status: 'truncated', reason: 'max-tokens', message: 'Vastaus katkesi kesken.', fatal: false });
    expect(judge(answer('EI HAVAINTOJA', { truncated: true })).status).toBe('truncated');
  });

  test('an unknown stop reason with a readable answer is ok', () => {
    expect(judge(answer(FINDINGS_TEXT, { stopReason: 'something_new' }))).toEqual({ status: 'ok', reason: null, message: null, fatal: false });
    expect(judge(answer('EI HAVAINTOJA', { stopReason: 'unknown' })).status).toBe('ok');
    expect(judge(answer(FINDINGS_TEXT)).status).toBe('ok');
  });
});

// ---------------------------------------------------------------------------
// Anchoring
// ---------------------------------------------------------------------------

describe('anchoring', () => {
  const SCENE = RECORDED_TEXTS.scene;

  test('an exact quote is located and is not approximate', () => {
    const text = 'Aamu oli harmaa. Liisa seisoi laiturilla ja odotti.';
    expect(anchorQuote(text, 'Liisa seisoi laiturilla', {}, deps))
      .toEqual({ from: text.indexOf('Liisa'), to: text.indexOf(' ja odotti'), approx: false, method: 'exact' });

    const placed = place(text, 'LAINAUS: Liisa seisoi laiturilla\nHUOMIO: Passiivinen.');
    expect(placed.drafts).toEqual([{
      quote: 'Liisa seisoi laiturilla',
      modelQuote: null,
      from: 17,
      to: 40,
      located: true,
      approx: false,
      before: 'Aamu oli harmaa. ',
      after: ' ja odotti.',
      note: 'Passiivinen.',
      suggestion: null,
      ref: null,
      severity: null
    }]);
    expect([placed.unlocated, placed.duplicates]).toEqual([0, 0]);
  });

  test('a quote with straight quotes and a hyphen finds the text with ” and –', () => {
    const text = 'Hän sanoi: ”Tule jo” – ja lähti.';
    expect(anchorQuote(text, 'Hän sanoi: "Tule jo" - ja lähti.', {}, deps))
      .toEqual({ from: 0, to: text.length, approx: false, method: 'normalized' });

    const placed = place(`Alku. ${text} Loppu.`, 'LAINAUS: sanoi: "Tule jo" - ja lähti.\nHUOMIO: Katkonainen.');
    // The stored quote is the text as the author wrote it, not as the model typed it
    expect(placed.drafts[0]).toMatchObject({ quote: 'sanoi: ”Tule jo” – ja lähti.', located: true, approx: false, modelQuote: null });
  });

  test('a quote without <u> tags finds the underlined passage, and the raw range contains the tags', () => {
    const placed = place(SCENE, 'LAINAUS: Hän vain katsoi veljeään, joka käveli hitaasti rantaa kohti\nHUOMIO: Vain on täytesana.');
    const [draft] = placed.drafts;
    expect(draft).toMatchObject({ located: true, approx: false });
    expect(draft.quote).toBe('Hän vain katsoi veljeään, joka käveli <u>hitaasti</u> rantaa kohti');
    expect(SCENE.slice(draft.from, draft.to)).toBe(draft.quote);

    // Only the underlined word: the range is the word, the tags stay outside
    const word = place(SCENE, 'LAINAUS: hitaasti\nHUOMIO: Adverbi.').drafts[0];
    expect(SCENE.slice(word.from, word.to)).toBe('hitaasti');
    expect(SCENE.slice(word.from - 3, word.to + 4)).toBe('<u>hitaasti</u>');
  });

  test('a quote across a removed [TODO: …] note is located, and the raw range contains the note', () => {
    const raw = 'Antti kohautti olkapäitään [TODO: tarkista ikä] ja lähti. Liisa jäi rantaan.';
    const [draft] = place(raw, 'LAINAUS: kohautti olkapäitään ja lähti.\nHUOMIO: Ele toistuu.').drafts;

    expect(draft).toMatchObject({ located: true, approx: false });
    expect(draft.quote).toBe('kohautti olkapäitään [TODO: tarkista ikä] ja lähti.');
    expect(raw.slice(draft.from, draft.to)).toBe(draft.quote);
    // The note of the recorded scene stands after its sentence: the sentence is found without it
    const scene = place(SCENE, 'LAINAUS: ”Ei tässä mitään kiirettä ole”, hän ajatteli.\nHUOMIO: Ajatus toistaa repliikin.').drafts[0];
    expect(scene.quote).toBe('”Ei tässä mitään kiirettä ole”, hän ajatteli.');
    expect(scene.after.startsWith(' [TODO: tarkista Antin ikä]')).toBe(true);
  });

  test('a quote shortened with … in the middle is located as approximate from its start to its end', () => {
    const text = 'Aamu oli harmaa, ja Liisa seisoi laiturilla pitkään ennen kuin lähti kävelemään kohti mökkiä. Sitten satoi.';
    const sentence = text.slice(0, text.indexOf(' Sitten'));

    for (const quote of ['Aamu oli harmaa … kohti mökkiä.', 'Aamu oli harmaa... kohti mökkiä.', 'Aamu oli harmaa [...] kohti mökkiä.', 'Aamu oli harmaa (…) kohti mökkiä.', '…Aamu oli harmaa [ … ] kohti mökkiä.…']) {
      const hit = anchorQuote(text, quote, {}, deps);
      expect(hit).toEqual({ from: 0, to: sentence.length, approx: true, method: 'gap' });
    }

    const [draft] = place(text, 'LAINAUS: Aamu oli harmaa … kohti mökkiä.\nHUOMIO: Pitkä virke.').drafts;
    expect(draft).toMatchObject({ quote: sentence, located: true, approx: true, modelQuote: 'Aamu oli harmaa … kohti mökkiä.' });

    // Only the beginning is in the text: its range, still approximate
    expect(anchorQuote(text, 'Aamu oli harmaa … kohti saunaa.', {}, deps)).toEqual({ from: 0, to: 15, approx: true, method: 'gap' });
    // The end must follow within 600 characters
    const far = `Aamu oli harmaa. ${filler('sana', 120)} Ilta oli kirkas.`;
    expect(anchorQuote(far, 'Aamu oli harmaa … Ilta oli kirkas.', {}, deps)).toEqual({ from: 0, to: 15, approx: true, method: 'gap' });
    expect(REVIEW.GAP_MAX_CHARS).toBe(600);
  });

  test('a quote whose first word was replaced (Antti for Hän) is located by its tail as approximate', () => {
    const text = 'Antti istui kuistilla. Hän oli ajanut mökille omalla autollaan jo edellisenä iltana.';
    const hit = anchorQuote(text, 'Antti oli ajanut mökille omalla autollaan jo edellisenä iltana.', {}, deps);
    expect(hit).toEqual({ from: text.indexOf('oli ajanut'), to: text.length, approx: true, method: 'tail' });

    const [draft] = place(text, 'LAINAUS: Antti oli ajanut mökille omalla autollaan jo edellisenä iltana.\nHUOMIO: Auto on myyty.').drafts;
    expect(draft).toMatchObject({
      quote: 'oli ajanut mökille omalla autollaan jo edellisenä iltana.',
      modelQuote: 'Antti oli ajanut mökille omalla autollaan jo edellisenä iltana.',
      located: true,
      approx: true
    });

    // At most three words are given up, and four must remain
    expect(anchorQuote(text, 'Hänen veljensä Antti Koskela oli ajanut mökille omalla autollaan', {}, deps)).toBeNull();
    expect(anchorQuote(text, 'Antti oli ajanut mökille', {}, deps)).toBeNull();
  });

  test('a quote that only begins like the text is located by that beginning as approximate', () => {
    const text = 'Liisa seisoi laiturilla ja katseli järvelle päin. Sitten hän kääntyi.';
    const hit = anchorQuote(text, 'Liisa seisoi laiturilla ja mietti tulevaa talvea.', {}, deps);
    expect(hit).toEqual({ from: 0, to: text.indexOf(' katseli'), approx: true, method: 'prefix' });
  });

  test('a quote of one character is not located', () => {
    const text = 'Aamu oli harmaa.';
    expect(anchorQuote(text, 'a', {}, deps)).toBeNull();
    expect(anchorQuote(text, '  A ', {}, deps)).toBeNull();
    expect(anchorQuote(text, '', {}, deps)).toBeNull();
    expect(anchorQuote(text, null, {}, deps)).toBeNull();
    // Two characters are enough
    expect(anchorQuote(text, 'li', {}, deps)).toMatchObject({ approx: false });
    expect(REVIEW.MIN_QUOTE_CHARS).toBe(2);

    const placed = place(text, 'LAINAUS: a\nHUOMIO: Liian lyhyt lainaus.');
    expect(placed.drafts[0]).toMatchObject({ located: false, quote: 'a' });
  });

  test('a quote that is nowhere in the batch is kept as not located with the model\'s wording', () => {
    const placed = place('Aamu oli harmaa. Liisa seisoi laiturilla.', 'LAINAUS: Ilta oli kirkas ja tuulinen.\nHUOMIO: Sää vaihtuu.\nEHDOTUS: Ilta oli tyyni.');
    expect(placed.drafts).toEqual([{
      quote: 'Ilta oli kirkas ja tuulinen.',
      modelQuote: null,
      from: null,
      to: null,
      located: false,
      approx: false,
      before: '',
      after: '',
      note: 'Sää vaihtuu.',
      suggestion: 'Ilta oli tyyni.',
      ref: null,
      severity: null
    }]);
    expect(placed.unlocated).toBe(1);

    // A finding without a quote is kept as well
    const bare = place('Aamu oli harmaa.', 'HUOMIO: Luvussa ei ole jännitettä.');
    expect(bare.drafts[0]).toMatchObject({ quote: '', located: false, note: 'Luvussa ei ole jännitettä.' });
  });

  test('the search does not leave the batch even when the quote exists elsewhere in the chapter', () => {
    const answerText = 'LAINAUS: Aika tuntui pysähtyvän.\nHUOMIO: Kulunut kielikuva.';
    const first = place(LONG_CHAPTER, answerText, { maxChars: 1200, batch: 0 });
    expect(first.batches).toHaveLength(3);
    expect(first.drafts[0]).toMatchObject({ located: false, quote: 'Aika tuntui pysähtyvän.' });

    // The batch that holds the sentence finds it
    const second = place(LONG_CHAPTER, answerText, { maxChars: 1200, batch: 1 });
    expect(second.drafts[0]).toMatchObject({ located: true, from: LONG_CHAPTER.indexOf('Aika tuntui') });

    // A sentence that stands in two batches is placed in the batch that was read
    const twice = `${PARAGRAPHS[0]}\n\n${PARAGRAPHS[1]}\n\nHän vain katsoi merta. ${filler('uusi', 100)}.`;
    const last = place(twice, 'LAINAUS: Hän vain katsoi merta.\nHUOMIO: Täytesana.', { maxChars: 1200, batch: 2 });
    expect(last.drafts[0].from).toBe(twice.lastIndexOf('Hän vain katsoi merta.'));
    expect(last.drafts[0].from).toBeGreaterThan(twice.indexOf('Hän vain katsoi merta.'));
  });

  test('repeated quotes are assigned in reading order (two findings quoting vain get two different places)', () => {
    const text = 'Hän vain katsoi. Sitten hän vain nauroi. Lopuksi hän vain lähti.';
    const places = [text.indexOf('vain'), text.indexOf('vain', 10), text.lastIndexOf('vain')];
    const findingText = (count) => Array.from({ length: count }, (_unused, index) => `LAINAUS: vain\nHUOMIO: Täytesana ${index + 1}.`).join('\n\n');

    const two = place(text, findingText(2));
    expect(two.drafts.map(draft => draft.from)).toEqual(places.slice(0, 2));
    expect(two.duplicates).toBe(0);

    const three = place(text, findingText(3));
    expect(three.drafts.map(draft => [draft.from, draft.note])).toEqual([
      [places[0], 'Täytesana 1.'], [places[1], 'Täytesana 2.'], [places[2], 'Täytesana 3.']
    ]);
    expect(three.drafts.map(draft => [draft.before.slice(-4), draft.after.slice(0, 5)])).toEqual([
      ['Hän ', ' kats'], ['hän ', ' naur'], ['hän ', ' läht']
    ]);

    // A fourth finding has no place of its own left
    const four = place(text, findingText(4));
    expect(four.drafts).toHaveLength(3);
    expect(four.duplicates).toBe(1);
  });

  test('the same finding repeated word for word is one finding even when its words occur again', () => {
    const text = 'Hän vain katsoi merta. Sitten hän vain nauroi.';
    const placed = place(text, 'LAINAUS: vain\nHUOMIO: Täytesana vain.\n\nLAINAUS: vain\nHUOMIO: Täytesana  vain.');
    expect(placed.drafts.map(draft => [draft.from, draft.note])).toEqual([[text.indexOf('vain'), 'Täytesana vain.']]);
    expect(placed.duplicates).toBe(1);
  });

  test('a repeated quote finds a free place before the last one used when the model did not quote in reading order', () => {
    const text = 'Anna vain istui. Bertta vain seisoi. Cecilia vain makasi.';
    const placed = place(text, [
      'LAINAUS: Anna vain\nHUOMIO: Yksi.',
      'LAINAUS: Cecilia vain makasi.\nHUOMIO: Kaksi.',
      'LAINAUS: vain\nHUOMIO: Kolme.',
      'LAINAUS: vain\nHUOMIO: Neljä.',
      'LAINAUS: vain\nHUOMIO: Viisi.'
    ].join('\n\n'));
    const vains = [5, 24, 45].map(at => text.indexOf('vain', at));
    expect(placed.drafts.map(draft => draft.from).slice(2).sort((a, b) => a - b)).toEqual(vains);
    // The first finding took vain inside Anna vain only as part of a longer range
    expect(placed.duplicates).toBe(0);
  });

  withRealModules('repeated quotes are assigned in reading order by the real locateQuote too', () => {
    const text = 'Hän vain katsoi. Sitten hän vain nauroi. Lopuksi hän vain lähti.';
    const placed = place(text, 'LAINAUS: vain\nHUOMIO: Yksi.\n\nLAINAUS: vain\nHUOMIO: Kaksi.\n\nLAINAUS: vain\nHUOMIO: Kolme.', { textDeps: realDeps });
    expect(placed.drafts.map(draft => draft.from)).toEqual([text.indexOf('vain'), text.indexOf('vain', 10), text.lastIndexOf('vain')]);
  });

  test('two findings on the same range are deduplicated', () => {
    const text = 'Aamu oli jotenkin harmaa. Liisa odotti.';
    const placed = place(text, 'LAINAUS: Aamu oli jotenkin harmaa.\nHUOMIO: Täytesana.\n\nLAINAUS: Aamu oli jotenkin harmaa.\nHUOMIO: Sama uudelleen.\n\nLAINAUS: Liisa odotti.\nHUOMIO: Lyhyt.');
    expect(placed.drafts.map(draft => [draft.quote, draft.note])).toEqual([
      ['Aamu oli jotenkin harmaa.', 'Täytesana.'],
      ['Liisa odotti.', 'Lyhyt.']
    ]);
    expect(placed.duplicates).toBe(1);
    expect(placed.unlocated).toBe(0);

    // Findings without a place are never merged: nothing says they are the same
    const lost = place(text, 'LAINAUS: Ilta oli kirkas.\nHUOMIO: Yksi.\n\nLAINAUS: Ilta oli kirkas.\nHUOMIO: Kaksi.');
    expect([lost.drafts.length, lost.duplicates, lost.unlocated]).toEqual([2, 0, 2]);
  });

  test('before and after hold up to 32 raw characters', () => {
    const raw = `Alku. ${filler('edeltävä', 8)} Hän vain <u>katsoi</u> merta. ${filler('seuraava', 8)} Loppu.`;
    const [draft] = place(raw, 'LAINAUS: Hän vain katsoi merta.\nHUOMIO: Täytesana.').drafts;

    expect(draft.before).toHaveLength(32);
    expect(draft.after).toHaveLength(32);
    expect(draft.before).toBe(raw.slice(draft.from - 32, draft.from));
    expect(draft.after).toBe(raw.slice(draft.to, draft.to + 32));
    // Raw characters: tags and notes around the passage are part of the context
    const tagged = 'Sana <u>yksi</u> [TODO: x] Hän istui. <u>Sitten</u> loppu.';
    const near = place(tagged, 'LAINAUS: Hän istui.\nHUOMIO: Lyhyt.').drafts[0];
    expect(near.before).toBe('Sana <u>yksi</u> [TODO: x] ');
    expect(near.after).toBe(' <u>Sitten</u> loppu.');

    // At the edges of the text there is less
    const edge = place('Hän istui. Loppu.', 'LAINAUS: Hän istui.\nHUOMIO: Lyhyt.').drafts[0];
    expect([edge.before, edge.after]).toEqual(['', ' Loppu.']);
    expect(REVIEW.CONTEXT_CHARS).toBe(32);
  });
});

// ---------------------------------------------------------------------------
// Continuity
// ---------------------------------------------------------------------------

describe('continuity', () => {
  const CONTINUITY_TEXT = RECORDED_TEXTS.continuity;

  test('contextSources cuts entries and summaries out of the built parts by their lengths', () => {
    const sources = contextSources({ parts: builtParts({ withText: false }) });
    // In the order of the parts: entries that are always sent, mentioned ones, then the summaries
    expect(sources).toEqual([SOURCES[0], SOURCES[3], SOURCES[4], SOURCES[1], SOURCES[2]]);
    expect(sources[3]).toEqual({
      key: 'summary:c1',
      kind: 'summary',
      id: 'c1',
      label: 'Luku 1: Hautajaiset',
      text: 'Luku 1: Hautajaiset – Isä haudataan huhtikuussa. Liisa ja Antti riitelevät perinnöstä. Antti kertoo myyneensä autonsa.'
    });

    // Parts that were dropped, excluded or are not sources give nothing
    const parts = builtParts({ withText: false });
    parts[1].state = 'dropped';
    parts[2].state = 'cut';
    parts[3].state = 'excluded';
    expect(contextSources({ parts }).map(source => source.key)).toEqual(['summary:c1', 'summary:c2']);

    // Entries the author added by hand are sources too
    const manual = { ...builtParts({ withText: false })[1], id: 'codexManual' };
    expect(contextSources({ parts: [manual] })).toEqual([SOURCES[0]]);
    expect(contextSources(null)).toEqual([]);
    expect(contextSources({ parts: [] })).toEqual([]);
  });

  test('contextSources returns nothing for a part whose lengths do not add up', () => {
    const parts = builtParts({ withText: false });
    parts[3].items[0].chars -= 1;
    // The mentioned entries cannot be cut apart; the other parts still give theirs
    expect(contextSources({ parts }).map(source => source.key)).toEqual(['codex:mokki', 'summary:c1', 'summary:c2']);

    const short = builtParts({ withText: false });
    short[2].items.pop();
    expect(contextSources({ parts: short }).map(source => source.key)).toEqual(['codex:mokki', 'codex:liisa', 'codex:antti']);

    const noSeparator = builtParts({ withText: false });
    noSeparator[2].text = noSeparator[2].text.replace('\n', ' ');
    expect(contextSources({ parts: noSeparator }).some(source => source.kind === 'summary')).toBe(false);
  });

  test('contextSources reads the item texts directly when they are present', () => {
    expect(contextSources({ parts: builtParts() })).toEqual([SOURCES[0], SOURCES[3], SOURCES[4], SOURCES[1], SOURCES[2]]);

    // The texts are taken as they are: lengths are not needed and not checked
    const parts = builtParts();
    for (const part of parts) {
      for (const item of part.items || []) delete item.chars;
    }
    parts[2].text = 'jotakin aivan muuta';
    expect(contextSources({ parts })).toEqual([SOURCES[0], SOURCES[3], SOURCES[4], SOURCES[1], SOURCES[2]]);

    // A summary without a title is named by its chapter number
    const untitled = { id: 'summaries', state: 'sent', text: 'Luku 3 – Liisa lähtee.', items: [{ key: 'summary:c3', label: 'Luku 3', text: 'Luku 3 – Liisa lähtee.' }] };
    expect(contextSources({ parts: [untitled] })).toEqual([
      { key: 'summary:c3', kind: 'summary', id: 'c3', label: 'Luku 3', text: 'Luku 3 – Liisa lähtee.' }
    ]);
    // Items of other kinds are not sources
    const odd = { id: 'codexAlways', state: 'sent', text: 'x', items: [{ key: 'style', label: 'tyyli', text: 'x' }] };
    expect(contextSources({ parts: [odd] })).toEqual([]);
  });

  test('resolveSource finds Luku 2, luku 2: Matka and tarinakansio: Mökki (paikka)', () => {
    expect(resolveSource('Luku 2', SOURCES)).toBe(SOURCES[2]);
    expect(resolveSource('luku 2: Matka', SOURCES)).toBe(SOURCES[2]);
    expect(resolveSource('aiemmat_luvut, Luku  1', SOURCES)).toBe(SOURCES[1]);
    expect(resolveSource('tarinakansio: Mökki (paikka)', SOURCES)).toBe(SOURCES[0]);
    expect(resolveSource('tarinakansio_mainitut: Liisa Koskela (hahmo)', SOURCES)).toBe(SOURCES[3]);
    expect(resolveSource('MÖKKI', SOURCES)).toBe(SOURCES[0]);

    // A chapter that was not sent, a probe's own tag, nothing at all
    expect(resolveSource('Luku 7', SOURCES)).toBeNull();
    expect(resolveSource('[K1]', SOURCES)).toBeNull();
    expect(resolveSource('', SOURCES)).toBeNull();
    expect(resolveSource(null, SOURCES)).toBeNull();
    expect(resolveSource('Luku 2', [])).toBeNull();
    // "Luku 2" is not the beginning of "Luku 21"
    const later = { key: 'summary:c21', kind: 'summary', id: 'c21', label: 'Luku 21: Loppu', text: 'Luku 21: Loppu – Kaikki päättyy.' };
    expect(resolveSource('Luku 2', [later, SOURCES[2]])).toBe(SOURCES[2]);
    expect(resolveSource('Luku 21', [SOURCES[2], later])).toBe(later);
  });

  test('resolveSource prefers the longest entry name (Liisa Koskela over Liisa)', () => {
    const liisa = { key: 'codex:l', kind: 'codex', id: 'l', label: 'Liisa', text: 'Liisa (hahmo): Naapurin tyttö.' };
    expect(resolveSource('Liisa Koskela', [liisa, ...SOURCES])).toBe(SOURCES[3]);
    expect(resolveSource('Liisa Koskela (hahmo)', [...SOURCES, liisa])).toBe(SOURCES[3]);
    expect(resolveSource('Liisa', [liisa, ...SOURCES])).toBe(liisa);
    expect(resolveSource('liisa (hahmo)', [...SOURCES, liisa])).toBe(liisa);
  });

  test('anchorReference finds VERTAA in the named source', () => {
    const ref = anchorReference({ compare: 'Antti on juuri lopettanut tupakoinnin.', source: 'Luku 2' }, SOURCES, deps);
    expect(ref).toEqual({ kind: 'summary', id: 'c2', label: 'Luku 2: Matka', quote: 'Antti on juuri lopettanut tupakoinnin.', located: true });

    // The source's own wording is stored, not the model's
    const folded = anchorReference({ compare: 'mökissä ei ole  sähköä', source: 'Mökki' }, SOURCES, deps);
    expect(folded).toEqual({ kind: 'codex', id: 'mokki', label: 'Mökki', quote: 'Mökissä ei ole sähköä', located: true });

    // The named source is searched first: the same words in another source do not win
    const twice = [
      { key: 'codex:a', kind: 'codex', id: 'a', label: 'Aitta', text: 'Aitta (paikka): Ei ole sähköä.' },
      { key: 'codex:m', kind: 'codex', id: 'm', label: 'Mökki', text: 'Mökki (paikka): Ei ole sähköä.' }
    ];
    expect(anchorReference({ compare: 'Ei ole sähköä.', source: 'Mökki' }, twice, deps).id).toBe('m');
    expect(anchorReference({ compare: 'Ei ole sähköä.', source: null }, twice, deps).id).toBe('a');
  });

  test('anchorReference finds VERTAA in another source when LÄHDE is wrong or missing', () => {
    // The model named the wrong chapter
    expect(anchorReference({ compare: 'Antti kertoo myyneensä autonsa.', source: 'Luku 2' }, SOURCES, deps))
      .toEqual({ kind: 'summary', id: 'c1', label: 'Luku 1: Hautajaiset', quote: 'Antti kertoo myyneensä autonsa.', located: true });
    // A tag of its own, or no LÄHDE at all
    expect(anchorReference({ compare: 'Vasenkätinen.', source: '[K2]' }, SOURCES, deps)).toMatchObject({ kind: 'codex', id: 'antti', located: true });
    expect(anchorReference({ compare: 'Ei osaa uida.', source: null }, SOURCES, deps)).toMatchObject({ id: 'liisa', quote: 'Ei osaa uida.', located: true });
  });

  test('anchorReference uses the last sentence that is found when the entry name was stitched to it', () => {
    // The entry reads "Liisa Koskela (hahmo): Antin isosisko, 41-vuotias. Siniset silmät. …"
    const ref = anchorReference({ compare: 'Liisa Koskela (hahmo): Siniset silmät.', source: '[K1]' }, SOURCES, deps);
    expect(ref).toEqual({ kind: 'codex', id: 'liisa', label: 'Liisa Koskela', quote: 'Siniset silmät.', located: true });

    // Two sentences stitched together: the last one that is found
    expect(anchorReference({ compare: 'Liisan pikkuveli on nuori. Työskentelee puuseppänä.', source: 'Antti Koskela' }, SOURCES, deps))
      .toMatchObject({ id: 'antti', quote: 'Työskentelee puuseppänä.', located: true });
    expect(anchorReference({ compare: 'Isä rakensi sen vuonna 1978. Mökissä on sähköt.', source: 'Mökki' }, SOURCES, deps))
      .toMatchObject({ id: 'mokki', quote: 'Isä rakensi sen vuonna 1978.', located: true });
    // A single word is too little to stand for the passage
    expect(anchorReference({ compare: 'Antti Koskela (hahmo): Oikeakätinen.', source: 'Antti Koskela' }, SOURCES, deps).quote)
      .not.toBe('Oikeakätinen.');
  });

  withRealModules('the stitched entry name is resolved with the real sentence splitter too', () => {
    const ref = anchorReference({ compare: 'Liisa Koskela (hahmo): Siniset silmät.', source: '[K1]' }, SOURCES, realDeps);
    expect(ref).toMatchObject({ id: 'liisa', quote: 'Siniset silmät.', located: true });
  });

  test('anchorReference keeps a reference that is nowhere, marked not located', () => {
    expect(anchorReference({ compare: 'Liisalla on vihreät silmät ja punainen tukka.', source: 'Liisa Koskela' }, SOURCES, deps))
      .toEqual({ kind: 'codex', id: 'liisa', label: 'Liisa Koskela', quote: 'Liisalla on vihreät silmät ja punainen tukka.', located: false });
    // An unknown source keeps the model's own name for it
    expect(anchorReference({ compare: 'Talo paloi vuonna 1950.', source: 'Luku 9' }, SOURCES, deps))
      .toEqual({ kind: null, id: null, label: 'Luku 9', quote: 'Talo paloi vuonna 1950.', located: false });
    expect(anchorReference({ compare: null, source: null }, SOURCES, deps)).toEqual({ kind: null, id: null, label: '', quote: '', located: false });
    expect(anchorReference({ compare: 'Vasenkätinen.', source: 'Antti Koskela' }, [], deps))
      .toEqual({ kind: null, id: null, label: 'Antti Koskela', quote: 'Vasenkätinen.', located: false });
  });

  test('swapped LAINAUS and VERTAA are exchanged', () => {
    const placed = place(CONTINUITY_TEXT, [
      'LAINAUS: Sisarukset ajavat Liisan autolla mökille',
      'VERTAA: Hän oli ajanut mökille omalla autollaan jo edellisenä iltana.',
      'LÄHDE: Luku 2',
      'HUOMIO: Teksti kertoo Antin ajaneen omalla autollaan.'
    ].join('\n'), { sources: SOURCES });

    expect(placed.drafts).toHaveLength(1);
    expect(placed.drafts[0]).toMatchObject({
      quote: 'Hän oli ajanut mökille omalla autollaan jo edellisenä iltana.',
      located: true,
      approx: false,
      ref: { kind: 'summary', id: 'c2', label: 'Luku 2: Matka', quote: 'Sisarukset ajavat Liisan autolla mökille', located: true }
    });
    expect(CONTINUITY_TEXT.slice(placed.drafts[0].from, placed.drafts[0].to)).toBe(placed.drafts[0].quote);

    // Not exchanged when the first passage is in no source either: it stays as the model wrote it
    const unknown = place(CONTINUITY_TEXT, 'LAINAUS: Jotakin aivan muuta tekstiä\nVERTAA: Oli heinäkuun alku\nLÄHDE: Luku 2\nHUOMIO: Outo.', { sources: SOURCES });
    expect(unknown.drafts[0]).toMatchObject({ quote: 'Jotakin aivan muuta tekstiä', located: false });
    expect(unknown.drafts[0].ref).toMatchObject({ quote: 'Oli heinäkuun alku', located: false });
  });

  test('the same passage against two sources gives two findings', () => {
    const placed = place(CONTINUITY_TEXT, [
      'LAINAUS: sytytti tupakan oikealla kädellään',
      'VERTAA: Vasenkätinen.',
      'LÄHDE: Antti Koskela',
      'HUOMIO: Antti on vasenkätinen.',
      '',
      'LAINAUS: sytytti tupakan oikealla kädellään',
      'VERTAA: Antti on juuri lopettanut tupakoinnin.',
      'LÄHDE: Luku 2',
      'HUOMIO: Antti lopetti tupakoinnin.',
      '',
      'LAINAUS: sytytti tupakan oikealla kädellään',
      'VERTAA: Vasenkätinen.',
      'LÄHDE: Antti Koskela',
      'HUOMIO: Sama havainto uudelleen.'
    ].join('\n'), { sources: SOURCES });

    expect(placed.drafts.map(draft => [draft.from, draft.ref.kind, draft.ref.id])).toEqual([
      [CONTINUITY_TEXT.indexOf('sytytti'), 'codex', 'antti'],
      [CONTINUITY_TEXT.indexOf('sytytti'), 'summary', 'c2']
    ]);
    // The third repeats the first: same passage, same source
    expect(placed.duplicates).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// The fix
// ---------------------------------------------------------------------------

describe('the fix', () => {
  const CHAPTER = 'Alku. Hän vain katsoi veljeään, joka käveli <u>hitaasti</u> rantaa kohti [TODO: mihin?], eikä sanonut mitään. Loppu.';
  const from = CHAPTER.indexOf('Hän vain');
  const to = CHAPTER.indexOf(' Loppu.');
  const located = (suggestion, extra = {}) => ({
    located: true, approx: false, from, to, quote: CHAPTER.slice(from, to), suggestion, ...extra
  });
  const apply = (text, changes) => changes.slice().reverse().reduce(
    (result, change) => result.slice(0, change.from) + change.insert + result.slice(change.to),
    text
  );

  test('fixChanges removes only the filler word (Hän vain katsoi → Hän katsoi)', () => {
    const fix = fixChanges(CHAPTER, located('Hän katsoi veljeään, joka käveli hitaasti rantaa kohti, eikä sanonut mitään.'), { wordDiff });

    expect(fix).toEqual({
      ok: true,
      changes: [{ from: CHAPTER.indexOf('vain '), to: CHAPTER.indexOf('katsoi'), insert: '', original: 'vain ' }]
    });
    // The rest of the chapter, tags and note included, is as it was
    expect(apply(CHAPTER, fix.changes)).toBe(CHAPTER.replace('Hän vain katsoi', 'Hän katsoi'));

    const short = 'Hän vain katsoi.';
    expect(fixChanges(short, { located: true, approx: false, from: 0, to: short.length, quote: short, suggestion: 'Hän katsoi.' }, { wordDiff }))
      .toEqual({ ok: true, changes: [{ from: 4, to: 9, insert: '', original: 'vain ' }] });
  });

  test('fixChanges keeps <u> tags when the underlined word itself is replaced', () => {
    const fix = fixChanges(CHAPTER, located('Hän vain katsoi veljeään, joka käveli verkkaan rantaa kohti, eikä sanonut mitään.'), { wordDiff });

    expect(fix.ok).toBe(true);
    expect(fix.changes).toEqual([{ from: CHAPTER.indexOf('hitaasti'), to: CHAPTER.indexOf('</u>'), insert: 'verkkaan', original: 'hitaasti' }]);
    expect(apply(CHAPTER, fix.changes)).toContain('käveli <u>verkkaan</u> rantaa');
  });

  test('fixChanges refuses a change that would delete a <u> tag (reason protected)', () => {
    // "käveli hitaasti" → "asteli": the change reaches over the opening tag
    expect(fixChanges(CHAPTER, located('Hän vain katsoi veljeään, joka asteli rantaa kohti, eikä sanonut mitään.'), { wordDiff }))
      .toEqual({ ok: false, reason: 'protected' });
    // One refused change refuses the whole fix: the filler word is not removed alone
    expect(fixChanges(CHAPTER, located('Hän katsoi veljeään, joka asteli rantaa kohti, eikä sanonut mitään.'), { wordDiff }))
      .toEqual({ ok: false, reason: 'protected' });
  });

  test('fixChanges refuses a change that would delete a [TODO: …] note (reason protected)', () => {
    // "kohti, eikä" → "päin ja ei": the words on both sides of the note change together
    expect(fixChanges(CHAPTER, located('Hän vain katsoi veljeään, joka käveli hitaasti rantaa päin ja ei sanonut mitään.'), { wordDiff }))
      .toEqual({ ok: false, reason: 'protected' });
  });

  test('fixChanges leaves a note alone when the change ends right before it', () => {
    const fix = fixChanges(CHAPTER, located('Hän vain katsoi veljeään, joka käveli hitaasti järvelle, eikä sanonut mitään.'), { wordDiff });

    expect(fix.ok).toBe(true);
    expect(fix.changes).toEqual([{ from: CHAPTER.indexOf('rantaa kohti'), to: CHAPTER.indexOf(' [TODO'), insert: 'järvelle', original: 'rantaa kohti' }]);
    expect(apply(CHAPTER, fix.changes)).toContain('<u>hitaasti</u> järvelle [TODO: mihin?], eikä');

    // And when it starts right after it: the comma goes, the note stays
    const after = fixChanges(CHAPTER, located('Hän vain katsoi veljeään, joka käveli hitaasti rantaa kohti eikä sanonut mitään.'), { wordDiff });
    expect(after.ok).toBe(true);
    expect(apply(CHAPTER, after.changes)).toContain('rantaa kohti [TODO: mihin?] eikä sanonut');
  });

  test('fixChanges keeps ” and – when normaliseModelText is given and the model wrote " and -', () => {
    const text = 'Hän sanoi vain: ”Tule jo” – ja lähti.';
    const finding = { located: true, approx: false, from: 0, to: text.length, quote: text, suggestion: 'Hän sanoi: "Tule jo" - ja lähti.' };
    // The typography module's job, here as a stand-in: straight marks back to the author's forms
    const normaliseModelText = jest.fn((modelText) => modelText.replace(/"/g, '”').replace(/ - /g, ' – '));

    const fix = fixChanges(text, finding, { wordDiff, normaliseModelText });
    expect(normaliseModelText).toHaveBeenCalledWith('Hän sanoi: "Tule jo" - ja lähti.', text);
    expect(fix).toEqual({ ok: true, changes: [{ from: 9, to: 14, insert: '', original: ' vain' }] });
    expect(apply(text, fix.changes)).toBe('Hän sanoi: ”Tule jo” – ja lähti.');

    // Without it the model's typography shows up as changes of its own
    const plain = fixChanges(text, finding, { wordDiff });
    expect(plain.ok).toBe(true);
    expect(apply(text, plain.changes)).toBe('Hän sanoi: "Tule jo" - ja lähti.');
    expect(plain.changes.length).toBeGreaterThan(1);
  });

  test('fixChanges keeps a leading dialogue dash (– Tuletko sinä jo? hän huusi vihaisesti. → – Tuletko sinä jo? hän huusi.)', () => {
    const text = 'Alku.\n– Tuletko sinä jo? hän huusi vihaisesti.\nLoppu.';
    const start = text.indexOf('–');
    const end = text.indexOf('\nLoppu');
    const finding = { located: true, approx: false, from: start, to: end, quote: text.slice(start, end), suggestion: '– Tuletko sinä jo? hän huusi.' };

    const fix = fixChanges(text, finding, { wordDiff });
    expect(fix).toEqual({ ok: true, changes: [{ from: text.indexOf(' vihaisesti'), to: text.indexOf('.\nLoppu'), insert: '', original: ' vihaisesti' }] });
    expect(apply(text, fix.changes)).toBe('Alku.\n– Tuletko sinä jo? hän huusi.\nLoppu.');
  });

  test('fixChanges reports no-suggestion, not-located, approximate, text-changed and same', () => {
    const suggestion = 'Hän katsoi veljeään, joka käveli hitaasti rantaa kohti, eikä sanonut mitään.';
    expect(fixChanges(CHAPTER, located(null), { wordDiff })).toEqual({ ok: false, reason: 'no-suggestion' });
    expect(fixChanges(CHAPTER, located(''), { wordDiff })).toEqual({ ok: false, reason: 'no-suggestion' });
    expect(fixChanges(CHAPTER, located(suggestion, { located: false, from: null, to: null }), { wordDiff })).toEqual({ ok: false, reason: 'not-located' });
    expect(fixChanges(CHAPTER, located(suggestion, { approx: true }), { wordDiff })).toEqual({ ok: false, reason: 'approximate' });
    expect(fixChanges(CHAPTER.replace('veljeään', 'siskoaan'), located(suggestion), { wordDiff })).toEqual({ ok: false, reason: 'text-changed' });
    // The order of the checks: a missing suggestion is said before a missing place
    expect(fixChanges(CHAPTER, located(null, { located: false, approx: true }), { wordDiff }).reason).toBe('no-suggestion');
    expect(fixChanges(CHAPTER, located(suggestion, { located: false, approx: true }), { wordDiff }).reason).toBe('not-located');

    // The passage as it is, with or without the tags and the note, or with other outer spaces
    const same = 'Hän vain katsoi veljeään, joka käveli hitaasti rantaa kohti, eikä sanonut mitään.';
    expect(fixChanges(CHAPTER, located(same), { wordDiff })).toEqual({ ok: false, reason: 'same' });
    expect(fixChanges(CHAPTER, located(`  ${same}\n`), { wordDiff })).toEqual({ ok: false, reason: 'same' });
    expect(fixChanges(CHAPTER, located(CHAPTER.slice(from, to).replace('[TODO: mihin?]', '[TODO: minne?]')), { wordDiff })).toEqual({ ok: false, reason: 'same' });
  });

  test('fixChanges keeps the outer whitespace of the passage', () => {
    const text = 'Alku.  Hän vain katsoi. \nLoppu.';
    const start = text.indexOf(' Hän');
    const end = text.indexOf('\nLoppu');
    const finding = { located: true, approx: false, from: start, to: end, quote: text.slice(start, end), suggestion: 'Hän katsoi.' };
    expect(finding.quote).toBe(' Hän vain katsoi. ');

    const fix = fixChanges(text, finding, { wordDiff });
    expect(fix.ok).toBe(true);
    expect(apply(text, fix.changes)).toBe('Alku.  Hän katsoi. \nLoppu.');
  });

  withRealModules('the fixes come out the same with the real wordDiff', () => {
    const filler = fixChanges(CHAPTER, located('Hän katsoi veljeään, joka käveli hitaasti rantaa kohti, eikä sanonut mitään.'), { wordDiff: realDeps.wordDiff });
    expect(filler).toEqual({ ok: true, changes: [{ from: CHAPTER.indexOf('vain '), to: CHAPTER.indexOf('katsoi'), insert: '', original: 'vain ' }] });
    expect(fixChanges(CHAPTER, located('Hän vain katsoi veljeään, joka asteli rantaa kohti, eikä sanonut mitään.'), { wordDiff: realDeps.wordDiff }))
      .toEqual({ ok: false, reason: 'protected' });
    const word = fixChanges(CHAPTER, located('Hän vain katsoi veljeään, joka käveli verkkaan rantaa kohti, eikä sanonut mitään.'), { wordDiff: realDeps.wordDiff });
    expect(apply(CHAPTER, word.changes)).toContain('<u>verkkaan</u>');
  });
});

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

describe('the run', () => {
  test('one batch, three findings: outcome ok, drafts in raw offsets', async () => {
    const raw = RECORDED_TEXTS.scene;
    const request = fakeRequest([answer([
      'LAINAUS: Aamu oli jotenkin harmaa, ja Liisa seisoi laiturilla ikään kuin odottaen jotakin.',
      'HUOMIO: Kaksi täytesanaa.',
      'EHDOTUS: Aamu oli harmaa, ja Liisa seisoi laiturilla odottaen jotakin.',
      '',
      'LAINAUS: Hän vain katsoi veljeään, joka käveli hitaasti rantaa kohti',
      'HUOMIO: Vain on täytesana.',
      'EHDOTUS: Hän katsoi veljeään, joka käveli hitaasti rantaa kohti',
      '',
      'LAINAUS: Åke-setä oli tavallaan aina sanonut, että järvi ottaa omansa.',
      'HUOMIO: Tavallaan on täytesana.',
      'EHDOTUS: Åke-setä oli aina sanonut, että järvi ottaa omansa.'
    ].join('\n'))]);
    const build = fakeBuild();

    const result = await startRun({ text: raw, build, request }).done;

    expect(result).toMatchObject({
      runId: 'run-1',
      checkId: 'filler',
      outcome: 'ok',
      batches: 1,
      done: 1,
      failed: [],
      unlocated: 0,
      duplicates: 0,
      model: 'c91f:deepseek-test',
      logId: 'log-1',
      dropped: null,
      message: null
    });
    expect(result.drafts).toHaveLength(3);
    for (const draft of result.drafts) {
      expect(draft.located).toBe(true);
      // Offsets of the stored text, tags and notes counted in
      expect(raw.slice(draft.from, draft.to)).toBe(draft.quote);
    }
    expect(result.drafts[1].quote).toBe('Hän vain katsoi veljeään, joka käveli <u>hitaasti</u> rantaa kohti');
    expect(result.drafts[1].suggestion).toBe('Hän katsoi veljeään, joka käveli hitaasti rantaa kohti');
    // The one batch covers the chapter from its first sent line to its last
    expect(result.covered).toEqual([{ from: 0, to: raw.length }]);

    // One probe without the text, then the batch
    expect(build).toHaveBeenCalledTimes(2);
    expect(build.mock.calls.map(call => call[0].payload.length > 0)).toEqual([false, true]);
    expect(request).toHaveBeenCalledTimes(1);
    // The note and the tags never leave the app
    const sent = payloadOf(request.mock.calls[0][0]);
    expect(sent).not.toContain('[TODO');
    expect(sent).not.toContain('<u>');
    expect(sent).toContain('joka käveli hitaasti rantaa kohti');
  });

  test('three batches are requested one after another with the same runId', async () => {
    const request = fakeRequest(answerByParagraph);
    const progress = [];
    const result = await startRun({ request, onProgress: (step) => progress.push(step) }).done;

    expect(request).toHaveBeenCalledTimes(3);
    expect(request.mock.calls.map(call => payloadOf(call[0]))).toEqual(PARAGRAPHS);
    // Never two requests open at once
    expect(request.state.mostOpen).toBe(1);
    expect(request.mock.calls.map(call => call[0].meta.runId)).toEqual(['run-1', 'run-1', 'run-1']);

    expect(result).toMatchObject({ outcome: 'ok', batches: 3, done: 3, failed: [] });
    expect(result.drafts.map(draft => draft.quote)).toEqual(['Hän vain katsoi merta.', 'Aika tuntui pysähtyvän.', 'Åke-setä oli tavallaan hiljaa.']);
    expect(result.drafts.map(draft => LONG_CHAPTER.slice(draft.from, draft.to))).toEqual(result.drafts.map(draft => draft.quote));
    // Once when the plan is ready, then after every batch
    expect(progress).toEqual([
      { batch: 0, batches: 3, found: 0 },
      { batch: 1, batches: 3, found: 1 },
      { batch: 2, batches: 3, found: 2 },
      { batch: 3, batches: 3, found: 3 }
    ]);
  });

  test('a failed middle batch gives partial, keeps the findings of the others and lists only their ranges as covered', async () => {
    const request = fakeRequest((options, index) => (index === 1 ? failure('http_502', 'Yhdyskäytävä ei vastannut (502).') : answerByParagraph(options)));
    const result = await startRun({ request }).done;

    expect(request).toHaveBeenCalledTimes(3);
    expect(result).toMatchObject({ outcome: 'partial', batches: 3, done: 3, message: 'Yhdyskäytävä ei vastannut (502).' });
    expect(result.failed).toEqual([{ index: 1, reason: 'http_502', message: 'Yhdyskäytävä ei vastannut (502).' }]);
    expect(result.drafts.map(draft => draft.quote)).toEqual(['Hän vain katsoi merta.', 'Åke-setä oli tavallaan hiljaa.']);

    const second = LONG_CHAPTER.indexOf(PARAGRAPHS[1]);
    const third = LONG_CHAPTER.indexOf(PARAGRAPHS[2]);
    expect(result.covered).toEqual([
      { from: 0, to: PARAGRAPHS[0].length },
      { from: third, to: LONG_CHAPTER.length }
    ]);
    // The paragraph of the failed batch is in no covered range
    expect(result.covered.some(range => range.from < second + 10 && range.to > second)).toBe(false);
  });

  test('all batches failed gives failed and no drafts', async () => {
    const twoParagraphs = PARAGRAPHS.slice(0, 2).join('\n\n');
    const request = fakeRequest(() => failure('http_502', 'Yhdyskäytävä ei vastannut (502).'));
    const result = await startRun({ text: twoParagraphs, request }).done;

    expect(result).toMatchObject({ outcome: 'failed', batches: 2, done: 2, drafts: [], covered: [], message: 'Yhdyskäytävä ei vastannut (502).' });
    expect(result.failed.map(entry => entry.index)).toEqual([0, 1]);

    // An answer that cannot be read is a failed call too, and its beginning is kept for the author
    const prose = 'Teksti on erinomaista, en löytänyt siitä mitään huomautettavaa. '.repeat(8);
    const unread = await startRun({ text: 'Hän vain katsoi.', request: fakeRequest([answer(prose)]) }).done;
    expect(unread.outcome).toBe('failed');
    expect(unread.failed).toEqual([{
      index: 0,
      reason: 'unparsed',
      message: 'Mallin vastausta ei voitu tulkita. Se ei ollut pyydetyssä muodossa.',
      answer: prose.slice(0, 300)
    }]);
    expect(unread.drafts).toEqual([]);
  });

  test('two failures in a row stop the run', async () => {
    const four = [...PARAGRAPHS, `Neljäs kappale alkaa tästä. ${filler('lisä', 100)}.`].join('\n\n');
    const request = fakeRequest((options, index) => (index === 0 ? answerByParagraph(options) : failure('http_502', 'Virhe.')));
    const result = await startRun({ text: four, request }).done;

    // The fourth batch was never sent
    expect(request).toHaveBeenCalledTimes(3);
    expect(result).toMatchObject({ outcome: 'partial', batches: 4, done: 3 });
    expect(result.failed.map(entry => entry.index)).toEqual([1, 2]);
    expect(result.drafts).toHaveLength(1);
    expect(REVIEW.STOP_AFTER_FAILURES).toBe(2);

    // A success in between resets the count
    const alternating = fakeRequest((options, index) => (index % 2 === 0 ? failure('http_502', 'Virhe.') : answer('EI HAVAINTOJA')));
    const all = await startRun({ text: four, request: alternating }).done;
    expect(alternating).toHaveBeenCalledTimes(4);
    expect(all).toMatchObject({ outcome: 'partial', done: 4 });
  });

  test('a fatal error stops the run after the first batch', async () => {
    const request = fakeRequest(() => failure('no_model', 'Mallia ei ole valittu.'));
    const result = await startRun({ request }).done;

    expect(request).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ outcome: 'failed', batches: 3, done: 1, drafts: [], message: 'Mallia ei ole valittu.' });
    expect(result.failed).toEqual([{ index: 0, reason: 'no_model', message: 'Mallia ei ole valittu.' }]);
  });

  test('cancel during the second batch gives stopped and keeps the first batch\'s findings', async () => {
    const cancels = [];
    const request = jest.fn((options) => {
      const index = request.mock.calls.length - 1;
      if (index === 0) return { result: Promise.resolve(answerByParagraph(options)), cancel: () => cancels.push(0) };
      // The second request stays open until it is cancelled, as the request layer's does
      let resolve;
      const result = new Promise((done) => {
        resolve = done;
      });
      return {
        result,
        cancel: () => {
          cancels.push(index);
          resolve(answer('', { cancelled: true }));
        }
      };
    });

    let run = null;
    const stopped = new Promise((resolve) => {
      run = startRun({
        request,
        onProgress: (step) => {
          // After the first batch the second request goes out; cancel once it is open
          if (step.batch === 1) setTimeout(() => resolve(run.cancel()), 0);
        }
      });
    });
    await stopped;
    const result = await run.done;

    expect(request).toHaveBeenCalledTimes(2);
    expect(cancels).toEqual([1]);
    expect(result).toMatchObject({ outcome: 'stopped', batches: 3, done: 1, failed: [], message: null });
    expect(result.drafts.map(draft => draft.quote)).toEqual(['Hän vain katsoi merta.']);
    expect(result.covered).toEqual([{ from: 0, to: PARAGRAPHS[0].length }]);
  });

  test('a noAI chapter is blocked and request is never called', async () => {
    const request = fakeRequest([]);
    const build = jest.fn(() => ({ system: '', messages: [], parts: [], blocked: 'noAI' }));
    const result = await startRun({ build, request, noAIMessage: 'Tämä luku on merkitty ”Ei tekoälylle”. Mitään ei lähetetä.' }).done;

    expect(request).not.toHaveBeenCalled();
    expect(build).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      outcome: 'blocked', batches: 0, done: 0, drafts: [], failed: [], message: 'Tämä luku on merkitty ”Ei tekoälylle”. Mitään ei lähetetä.'
    });

    // Marked while the run is going on: the next batch is not sent and the run ends
    let calls = 0;
    const late = fakeBuild(() => {
      calls += 1;
      return calls >= 3 ? { blocked: 'noAI' } : TIGHT;
    });
    const lateRequest = fakeRequest(answerByParagraph);
    const interrupted = await startRun({ build: late, request: lateRequest }).done;
    expect(lateRequest).toHaveBeenCalledTimes(1);
    expect(interrupted).toMatchObject({ outcome: 'partial', done: 2 });
    expect(interrupted.failed).toEqual([{ index: 1, reason: 'noAI', message: 'Tämä luku on merkitty ”Ei tekoälylle”. Mitään ei lähetetä.' }]);

    // The chapter was removed while the run was going on: the same, with its own message
    let builds = 0;
    const removed = fakeBuild(() => {
      builds += 1;
      return builds >= 3 ? { blocked: 'no-chapter', messages: [] } : TIGHT;
    });
    const removedRequest = fakeRequest(answerByParagraph);
    const gone = await startRun({ build: removed, request: removedRequest }).done;
    expect(removedRequest).toHaveBeenCalledTimes(1);
    expect(gone.failed).toEqual([{ index: 1, reason: 'no-chapter', message: 'Lukua ei löytynyt.' }]);
  });

  test('an over-budget batch is failed without a request', async () => {
    const request = fakeRequest([]);
    const build = fakeBuild((task) => ({ overBudget: task.payload !== '' }));
    const result = await startRun({ text: 'Hän vain katsoi.', build, request }).done;

    expect(request).not.toHaveBeenCalled();
    expect(result).toMatchObject({ outcome: 'failed', batches: 1, done: 1, drafts: [] });
    expect(result.failed).toEqual([{
      index: 0,
      reason: 'over-budget',
      message: 'Teksti ei mahdu mallin ikkunaan. Pienennä kontekstia tai suurenna mallin ikkunaa tietopaneelin Tekoäly-välilehdellä.'
    }]);
    expect(result.message).toBe('Teksti ei mahdu mallin ikkunaan. Pienennä kontekstia tai suurenna mallin ikkunaa tietopaneelin Tekoäly-välilehdellä.');
  });

  test('continuity without any source is blocked with the "Ei vertailtavaa" message', async () => {
    const request = fakeRequest([]);
    const result = await startRun({ check: check('continuity'), text: RECORDED_TEXTS.continuity, build: fakeBuild(), request }).done;

    expect(request).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      outcome: 'blocked',
      batches: 1,
      done: 1,
      failed: [],
      drafts: [],
      message: 'Ei vertailtavaa: Tarinakansiossa ei ole tähän tekstiin liittyviä kohteita, eikä aiemmilla luvuilla ole tiivistelmiä tai vahvistettuja kirjauksia.'
    });

    const nonfiction = await startRun({
      check: check('continuity'), text: RECORDED_TEXTS.continuity, build: fakeBuild(), request, folderName: 'Käsikirjoituksen kansio'
    }).done;
    expect(nonfiction.message).toBe('Ei vertailtavaa: Käsikirjoituksen kansiossa ei ole tähän tekstiin liittyviä kohteita, eikä aiemmilla luvuilla ole tiivistelmiä tai vahvistettuja kirjauksia.');
    expect(request).not.toHaveBeenCalled();
  });

  test('continuity with sources sends the batch and places both passages', async () => {
    // The second answer is the model's second look at the six rows (confirmTask): it stands behind every one
    const request = fakeRequest([answer(RECORDED[12].text), answer([1, 2, 3, 4, 5, 6].map(n => `${n}: RISTIRIITA`).join('\n'))]);
    const result = await startRun({
      check: check('continuity'), text: RECORDED_TEXTS.continuity, build: fakeBuild({ parts: builtParts() }), request
    }).done;

    expect(request).toHaveBeenCalledTimes(2);
    // The answer and the reserve of a check that asks for no reasoning (stage P5; with reasoning it was 12 000)
    expect(request.mock.calls[0][0].maxTokens).toBe(REVIEW.CONTINUITY_ANSWER_TOKENS + REVIEW.QUIET_REASONING_TOKENS);
    expect(request.mock.calls[0][0]).toMatchObject({ thinking: 'off', temperature: 0 });
    expect(result.outcome).toBe('ok');
    expect(result.drafts).toHaveLength(6);
    expect(result.drafts.every(draft => draft.located && draft.ref.located && draft.suggestion === null)).toBe(true);
    expect(result.drafts[1].ref).toEqual({
      kind: 'codex',
      id: 'liisa',
      label: 'Liisa Koskela',
      quote: 'Liisa Koskela (hahmo): Antin isosisko, 41-vuotias. Siniset silmät. Ei osaa uida.',
      located: true
    });

    // A batch that mentions nothing is skipped; one with sources is sent
    let builds = 0;
    const mixed = fakeBuild(() => {
      builds += 1;
      return { ...TIGHT, parts: builds === 3 ? builtParts() : [] };
    });
    const mixedRequest = fakeRequest([answer('EI HAVAINTOJA')]);
    const some = await startRun({ check: check('continuity'), build: mixed, request: mixedRequest }).done;
    expect(mixedRequest).toHaveBeenCalledTimes(1);
    expect(payloadOf(mixedRequest.mock.calls[0][0])).toBe(PARAGRAPHS[1]);
    expect(some).toMatchObject({ outcome: 'ok', batches: 3, done: 3, failed: [] });
    expect(some.covered).toHaveLength(1);
  });

  test('the request carries action review, the check label and the chapter id', async () => {
    const request = fakeRequest([answer('EI HAVAINTOJA')]);
    const build = fakeBuild();
    await startRun({ text: 'Hän vain katsoi.', build, request, meta: { chapterId: 'chapter-7' } }).done;

    const sent = request.mock.calls[0][0];
    expect(sent.meta).toEqual({ action: 'review', actionLabel: 'Tarkistus: Täytesanat', instruction: '', chapterId: 'chapter-7', runId: 'run-1' });
    // Exactly what the builder made, and nothing a feature must not send
    const built = build.mock.results[1].value;
    // The answer and the reasoning reserve (final pass T-065; was 1500)
    expect(sent).toEqual({ system: built.system, messages: built.messages, maxTokens: 11500, meta: sent.meta });
    expect(Object.keys(sent).sort()).toEqual(['maxTokens', 'messages', 'meta', 'system']);
    expect(sent).not.toHaveProperty('thinking');
    expect(sent).not.toHaveProperty('stopSequences');
    expect(sent.messages[0].content).toContain('<teksti>\nHän vain katsoi.\n</teksti>');
    expect(sent.messages[0].content).toContain('Tarkistus: Täytesanat');
  });

  test('the instruction of a built-in check is not put into the log meta; that of an own check is', async () => {
    const builtin = fakeRequest([answer('EI HAVAINTOJA')]);
    await startRun({ text: 'Hän vain katsoi.', build: fakeBuild(), request: builtin }).done;
    expect(builtin.mock.calls[0][0].meta.instruction).toBe('');

    const own = fakeRequest([answer('EI HAVAINTOJA')]);
    await startRun({ check: OWN_CHECK, text: 'Hän vain katsoi.', build: fakeBuild(), request: own }).done;
    expect(own.mock.calls[0][0].meta).toMatchObject({
      action: 'review',
      actionLabel: 'Tarkistus: Näkökulma',
      instruction: 'Etsi kohdat, joissa näkökulma vaihtuu kesken kappaleen.'
    });
    // The instruction also goes to the model, inside <ohje>
    expect(own.mock.calls[0][0].messages[0].content).toContain('Etsi kohdat, joissa näkökulma vaihtuu kesken kappaleen.');
  });

  test('done never rejects when request throws', async () => {
    const throwing = jest.fn(() => {
      throw new Error('silta on poikki');
    });
    const result = await startRun({ text: 'Hän vain katsoi.', build: fakeBuild(), request: throwing }).done;
    expect(result).toMatchObject({ outcome: 'failed', batches: 1, done: 1, drafts: [] });
    expect(result.failed).toEqual([{ index: 0, reason: 'exception', message: 'Tarkistuspyyntö epäonnistui odottamatta. (silta on poikki)' }]);

    // A result promise that rejects, a builder that throws, a missing answer: all end as a result
    const rejecting = () => ({ result: Promise.reject(new Error('katkesi')), cancel() {} });
    await expect(startRun({ text: 'Hän vain katsoi.', build: fakeBuild(), request: rejecting }).done).resolves.toMatchObject({ outcome: 'failed' });

    const brokenBuild = () => {
      throw new Error('rakentaja kaatui');
    };
    const broken = await startRun({ text: 'Hän vain katsoi.', build: brokenBuild, request: fakeRequest([]) }).done;
    expect(broken.outcome).toBe('failed');
    expect(broken.message).toContain('rakentaja kaatui');

    const silent = await startRun({ text: 'Hän vain katsoi.', build: fakeBuild(), request: () => ({ result: Promise.resolve(undefined), cancel() {} }) }).done;
    expect(silent).toMatchObject({ outcome: 'failed', failed: [{ reason: 'empty' }] });

    // A listener that throws does not end the run
    const noisy = await startRun({
      text: 'Hän vain katsoi.',
      build: fakeBuild(),
      request: fakeRequest([answer('EI HAVAINTOJA')]),
      onProgress: () => {
        throw new Error('paneeli kaatui');
      }
    }).done;
    expect(noisy.outcome).toBe('ok');
  });

  test('a cut answer keeps its complete findings, drops the cut one and is listed as failed', async () => {
    const cut = `${PARAGRAPH_ANSWERS[0]}\n\nLAINAUS: Ensimmäinen kappale alkaa täs`;
    const request = fakeRequest([answer(cut, { truncated: true })]);
    const result = await startRun({ text: PARAGRAPHS[0], build: fakeBuild(), request }).done;

    expect(result.outcome).toBe('partial');
    expect(result.drafts.map(draft => draft.quote)).toEqual(['Hän vain katsoi merta.']);
    expect(result.failed).toEqual([{ index: 0, reason: 'max-tokens', message: 'Vastaus katkesi kesken.' }]);
    // What was read was read: the batch counts as covered
    expect(result.covered).toEqual([{ from: 0, to: PARAGRAPHS[0].length }]);

    // A last finding that is complete is kept
    const whole = fakeRequest([answer(`${PARAGRAPH_ANSWERS[0]}\n\nLAINAUS: Ensimmäinen kappale alkaa tästä.\nHUOMIO: Toteava alku.`, { truncated: true })]);
    const kept = await startRun({ text: PARAGRAPHS[0], build: fakeBuild(), request: whole }).done;
    expect(kept.drafts).toHaveLength(2);
  });

  test('a suggestion nobody asked for is not kept', async () => {
    const text = 'Järven pinta oli tyyni kuin peili. Liisa odotti.';
    const answerText = 'LAINAUS: Järven pinta oli tyyni kuin peili.\nHUOMIO: Kulunut vertaus.\nEHDOTUS: Järven pinta heijasti harmaan taivaan.';

    const cliche = await startRun({ check: check('cliche'), text, build: fakeBuild(), request: fakeRequest([answer(answerText)]) }).done;
    expect(cliche.drafts).toHaveLength(1);
    expect(cliche.drafts[0]).toMatchObject({ located: true, suggestion: null });

    const filler = await startRun({ check: check('filler'), text, build: fakeBuild(), request: fakeRequest([answer(answerText)]) }).done;
    expect(filler.drafts[0].suggestion).toBe('Järven pinta heijasti harmaan taivaan.');
  });

  test('the run reports what did not fit, from the first batch that says so', async () => {
    const request = fakeRequest(answerByParagraph);
    let builds = 0;
    const build = fakeBuild(() => {
      builds += 1;
      return { ...TIGHT, dropped: builds >= 3 ? ['summaries'] : [] };
    });
    // The context builder's describeParts, here as a stand-in
    const describeParts = jest.fn((built, folder) => ({ dropped: built.dropped.length > 0 ? `Ei mahtunut: tiivistelmät (${folder})` : '' }));

    const result = await startRun({ build, request, describeParts, folderName: 'Tarinakansio' }).done;
    expect(result.dropped).toBe('Ei mahtunut: tiivistelmät (Tarinakansio)');
    // Asked for each batch until one says something; the probe is not a batch
    expect(describeParts).toHaveBeenCalledTimes(2);

    const without = await startRun({ request: fakeRequest(answerByParagraph) }).done;
    expect(without.dropped).toBeNull();
  });

  test('a reading-feedback run sends the whole chapter in one request and keeps the severity words', async () => {
    const request = fakeRequest([answer(RECORDED_FEEDBACK[1].text)]);
    const range = { from: 0, to: 20 };
    const result = await startRun({
      check: check('reading-feedback'), text: RECORDED_TEXTS.feedback, range, build: fakeBuild({ budgetTokens: 30000, charsPerToken: 2.7 }), request
    }).done;

    expect(request).toHaveBeenCalledTimes(1);
    // The answer and the quiet reserve: sent without reasoning since the P11 follow-up 1 (was 12 000 with reasoning)
    expect(request.mock.calls[0][0].maxTokens).toBe(3000);
    expect(request.mock.calls[0][0]).toMatchObject({ thinking: 'off', temperature: 0 });
    expect(request.mock.calls[0][0].meta.actionLabel).toBe('Tarkistus: Lukupalaute');
    // The selection was ignored: every paragraph went out
    expect(payloadOf(request.mock.calls[0][0])).toBe(RECORDED_TEXTS.feedback);
    expect(result).toMatchObject({ outcome: 'ok', batches: 1, message: null });
    expect(result.drafts.map(draft => draft.severity)).toEqual(['works', 'works', 'low', 'medium', 'medium', 'medium', 'high', 'low']);
    expect(result.drafts.every(draft => draft.located && draft.suggestion === null)).toBe(true);

    // In parts, the run says so
    const parts = await startRun({
      check: check('reading-feedback'), text: LONG_CHAPTER, build: fakeBuild(TIGHT), request: fakeRequest(() => answer('EI HAVAINTOJA'))
    }).done;
    expect(parts).toMatchObject({
      outcome: 'ok',
      batches: 3,
      message: 'Luku ei mahtunut yhteen pyyntöön. Palaute on annettu 3 osassa, eikä malli nähnyt lukua kokonaisena.'
    });
  });

  test('a reading-feedback run in parts keeps the parts message when a part fails', async () => {
    const request = fakeRequest((_options, index) => (index === 1 ? failure('http_502', 'Yhdyskäytävä ei vastannut (502).') : answer('EI HAVAINTOJA')));
    const result = await startRun({ check: check('reading-feedback'), text: LONG_CHAPTER, build: fakeBuild(TIGHT), request }).done;

    expect(result).toMatchObject({
      outcome: 'partial',
      batches: 3,
      message: 'Yhdyskäytävä ei vastannut (502). Luku ei mahtunut yhteen pyyntöön. Palaute on annettu 3 osassa, eikä malli nähnyt lukua kokonaisena.'
    });
  });

  test('a run without an id maker makes its own id and uses it on every batch', async () => {
    const request = fakeRequest(answerByParagraph);
    const result = await runReview({
      check: check('filler'), text: LONG_CHAPTER, range: null, note: '', build: fakeBuild(TIGHT), request, meta: { chapterId: 'c1' }, deps
    }).done;

    expect(result.runId).toMatch(/^r-[0-9a-z]+-[0-9a-z]{4}$/);
    expect(new Set(request.mock.calls.map(call => call[0].meta.runId))).toEqual(new Set([result.runId]));
  });

  test('a selection is planned and placed in the selected lines only', async () => {
    const request = fakeRequest(answerByParagraph);
    const start = LONG_CHAPTER.indexOf('Aika tuntui');
    const result = await startRun({ request, range: { from: start, to: start + 4 } }).done;

    expect(request).toHaveBeenCalledTimes(1);
    expect(payloadOf(request.mock.calls[0][0])).toBe(PARAGRAPHS[1]);
    expect(result).toMatchObject({ outcome: 'ok', batches: 1 });
    expect(result.covered).toEqual([{ from: LONG_CHAPTER.indexOf(PARAGRAPHS[1]), to: LONG_CHAPTER.indexOf(PARAGRAPHS[1]) + PARAGRAPHS[1].length }]);
  });
});

// ---------------------------------------------------------------------------
// Long-manuscript stage P3: Pika-arvio is a check of this pass. It is sent
// without reasoning, takes at most three findings of one part and keeps at
// most five of the whole run; and every run in parts holds one measurement of
// characters per token (contract amendment A2).
// ---------------------------------------------------------------------------

describe('Pika-arvio: a check without reasoning and with limits (stage P3)', () => {
  const quick = check('quick');
  const { pickAcrossBatches } = RP;

  // Three paragraphs, each long enough to be a part of its own in a tight window, each with three sentences
  // a model can quote. Finnish with ä, ö and å, inflected forms, a line of dialogue and a typographic dash.
  const QUICK_PARAGRAPHS = [
    `Äiti käveli hiljaa keittiöön. Pöydällä oli yhä eilinen sanomalehti. – Missä sinä olit yöllä? hän kysyi. ${filler('aamu', 100)}.`,
    `Järven jäällä näkyi jälkiä. Öljylamppu paloi mökin ikkunassa. Åke ei sanonut sanaakaan. ${filler('ilta', 100)}.`,
    `Kirjeessä luki vain päivämäärä. Aino pani sen taskuunsa. Lumi peitti pihan kokonaan. ${filler('talvi', 100)}.`
  ];
  const QUICK_CHAPTER = QUICK_PARAGRAPHS.join('\n\n');
  const QUOTES = [
    ['Äiti käveli hiljaa keittiöön.', 'Pöydällä oli yhä eilinen sanomalehti.', '– Missä sinä olit yöllä? hän kysyi.'],
    ['Järven jäällä näkyi jälkiä.', 'Öljylamppu paloi mökin ikkunassa.', 'Åke ei sanonut sanaakaan.'],
    ['Kirjeessä luki vain päivämäärä.', 'Aino pani sen taskuunsa.', 'Lumi peitti pihan kokonaan.']
  ];
  const finding = (quote, note) => `LAINAUS: ${quote}\nHUOMIO: ${note}`;
  const partOf = (options) => QUICK_PARAGRAPHS.findIndex(paragraph => payloadOf(options) === paragraph);
  // Every part answers with its three sentences, the most important first
  const threeEach = (options) => {
    const part = partOf(options);
    return answer(QUOTES[part].map((quote, rank) => finding(quote, `Osa ${part + 1}, kohta ${rank + 1}.`)).join('\n\n'));
  };
  const runQuick = (params) => startRun({ check: quick, text: QUICK_CHAPTER, ...params });

  describe('the request', () => {
    test('the rules ask for two lines a finding, at most three findings, no score and EI HAVAINTOJA when nothing needs fixing', () => {
      const task = buildReviewTask({ check: quick, note: '' });
      expect(task.role).toBe('Olet kustannustoimittaja. Luet käsikirjoituksen kohdan ja raportoit havaintosi yhdestä asiasta.');
      expect(task.rules).toEqual([
        '- Tarkista vain se asia, joka on annettu kohdassa <ohje>. Älä kommentoi mitään muuta.',
        '- Jokainen havainto on kaksi riviä täsmälleen tässä muodossa:',
        'LAINAUS: kohta tekstistä sanasta sanaan, enintään 25 sanaa',
        'HUOMIO: mikä kohdassa on vialla, yksi tai kaksi virkettä',
        '- Lainaa vain <teksti>-osasta ja täsmälleen niin kuin se on kirjoitettu: samat sanat, sama järjestys, samat välimerkit. Älä lyhennä kolmella pisteellä äläkä yhdistä kahta kohtaa.',
        '- Jätä tyhjä rivi havaintojen väliin. Älä numeroi, älä käytä lihavointia, älä kirjoita johdantoa tai yhteenvetoa.',
        '- Älä anna arvosanaa tai pistemäärää äläkä kehu.',
        '- Jos huomautettavaa ei ole, vastaa vain: EI HAVAINTOJA',
        '- Enintään 3 havaintoa. Valitse tärkeimmät.',
        '- Jos ohjeessa on rivi Tahallista, kirjoittaja kertoo siinä, mikä on tarkoituksellista. Älä huomauta niistä asioista.'
      ]);
      expect(task.instruction).toBe(`Tarkistus: Pika-arvio\n${quick.instruction}`);
      expect(task).toMatchObject({ id: 'review', payloadTag: 'teksti', parts: ['style', 'brief'], answerTokens: 1500 });
      // The author's Tahallista line goes along as with every check
      expect(buildReviewTask({ check: quick, note: 'Äidin repliikit ovat murretta.' }).instruction)
        .toBe(`Tarkistus: Pika-arvio\n${quick.instruction}\n\nTahallista: Äidin repliikit ovat murretta.`);
    });

    test('the rules of the other checks still ask for at most twelve, and a limit never goes over the general one', () => {
      expect(buildReviewTask({ check: check('cliche') }).rules).toContain('- Enintään 12 havaintoa. Valitse tärkeimmät.');
      expect(buildReviewTask({ check: { ...OWN_CHECK, maxPerBatch: 4 } }).rules).toContain('- Enintään 4 havaintoa. Valitse tärkeimmät.');
      for (const odd of [0, -2, 2.5, '3', null, 40]) {
        expect(buildReviewTask({ check: { ...OWN_CHECK, maxPerBatch: odd } }).rules).toContain('- Enintään 12 havaintoa. Valitse tärkeimmät.');
      }
    });

    test('a request of Pika-arvio goes without reasoning: thinking off, temperature 0, and a small reserve on the answer', async () => {
      const request = fakeRequest(threeEach);
      await runQuick({ build: fakeBuild({ budgetTokens: 30000, charsPerToken: 2.7 }), request }).done;

      expect(request).toHaveBeenCalledTimes(1);
      const sent = request.mock.calls[0][0];
      expect(sent.thinking).toBe('off');
      expect(sent.temperature).toBe(0);
      // The visible answer and what is kept for a model that reasons although it was asked not to
      expect(sent.maxTokens).toBe(REVIEW.ANSWER_TOKENS + REVIEW.QUIET_REASONING_TOKENS);
      expect(sent.maxTokens).toBe(2500);
      expect(sent.meta).toMatchObject({ action: 'review', actionLabel: 'Tarkistus: Pika-arvio', instruction: '', chapterId: 'c1', runId: 'run-1' });
      expect(sent.system).toContain('- Enintään 3 havaintoa. Valitse tärkeimmät.');
    });

    test('the other checks are sent as before: no thinking field, no temperature, the large reserve', async () => {
      const request = fakeRequest(() => answer('EI HAVAINTOJA'));
      await startRun({ check: check('cliche'), text: QUICK_CHAPTER, build: fakeBuild({ budgetTokens: 30000, charsPerToken: 2.7 }), request }).done;
      const sent = request.mock.calls[0][0];
      expect(sent).not.toHaveProperty('thinking');
      expect(sent).not.toHaveProperty('temperature');
      expect(sent.maxTokens).toBe(REVIEW.ANSWER_TOKENS + REVIEW.REASONING_TOKENS);
    });

    test('in a small window the reserve is at most half of the room, as for the other checks', () => {
      const plan = planReview({ check: quick, text: QUICK_CHAPTER, build: fakeBuild({ budgetTokens: 400, charsPerToken: 3 }), deps });
      expect(plan.task.answerTokens).toBe(1500 + 200);
      const roomy = planReview({ check: quick, text: QUICK_CHAPTER, build: fakeBuild({ budgetTokens: 30000, charsPerToken: 2.7 }), deps });
      expect(roomy.task.answerTokens).toBe(2500);
      // Without a budget from the builder: the whole reserve
      expect(planReview({ check: quick, text: QUICK_CHAPTER, build: fakeBuild(), deps }).task.answerTokens).toBe(2500);
    });
  });

  describe('the whole chapter', () => {
    test('a selection is ignored: every part of the chapter is planned and read', async () => {
      const start = QUICK_CHAPTER.indexOf('Öljylamppu');
      const plan = planReview({ check: quick, text: QUICK_CHAPTER, range: { from: start, to: start + 10 }, build: fakeBuild(TIGHT), deps });
      expect(plan.batches.map(batch => batch.text)).toEqual(QUICK_PARAGRAPHS);
      // The same selection limits another check to its lines
      expect(planReview({ check: check('cliche'), text: QUICK_CHAPTER, range: { from: start, to: start + 10 }, build: fakeBuild(TIGHT), deps })
        .batches.map(batch => batch.text)).toEqual([QUICK_PARAGRAPHS[1]]);

      const request = fakeRequest(() => answer('EI HAVAINTOJA'));
      const result = await runQuick({ range: { from: start, to: start + 10 }, request }).done;
      expect(request.mock.calls.map(call => payloadOf(call[0]))).toEqual(QUICK_PARAGRAPHS);
      expect(result.covered).toEqual([
        { from: 0, to: QUICK_PARAGRAPHS[0].length },
        { from: QUICK_CHAPTER.indexOf(QUICK_PARAGRAPHS[1]), to: QUICK_CHAPTER.indexOf(QUICK_PARAGRAPHS[1]) + QUICK_PARAGRAPHS[1].length },
        { from: QUICK_CHAPTER.indexOf(QUICK_PARAGRAPHS[2]), to: QUICK_CHAPTER.length }
      ]);
    });

    test('EI HAVAINTOJA from every part is a finished run without findings, not a failure', async () => {
      const request = fakeRequest(() => answer('EI HAVAINTOJA'));
      const result = await runQuick({ request }).done;
      expect(request).toHaveBeenCalledTimes(3);
      expect(result).toMatchObject({ outcome: 'ok', batches: 3, done: 3, failed: [], drafts: [], unlocated: 0, message: null });
      // Also with a full stop, in lower case or in bold, as models write it
      for (const form of ['EI HAVAINTOJA.', 'Ei havaintoja', '**EI HAVAINTOJA**']) {
        const again = await runQuick({ text: QUICK_PARAGRAPHS[0], request: fakeRequest([answer(form)]) }).done;
        expect(again).toMatchObject({ outcome: 'ok', drafts: [], failed: [] });
      }
    });

    test('a quote the model wrote with a plain hyphen is placed at the text\'s dialogue dash, with the text\'s own characters', async () => {
      const request = fakeRequest([answer(finding('- Missä sinä olit yöllä? hän kysyi.', 'Repliikki ja johtolause sanovat saman asian.'))]);
      const result = await runQuick({ text: QUICK_PARAGRAPHS[0], request }).done;
      expect(result.drafts).toHaveLength(1);
      expect(result.drafts[0]).toMatchObject({ located: true, approx: false, quote: '– Missä sinä olit yöllä? hän kysyi.', suggestion: null });
      expect(QUICK_PARAGRAPHS[0].slice(result.drafts[0].from, result.drafts[0].to)).toBe('– Missä sinä olit yöllä? hän kysyi.');
    });

    test('an answer that is neither findings nor EI HAVAINTOJA is a failed part, as with every check', async () => {
      const result = await runQuick({ text: QUICK_PARAGRAPHS[0], request: fakeRequest([answer('Teksti on kokonaisuutena sujuvaa ja hyvin kirjoitettua.')]) }).done;
      expect(result.outcome).toBe('failed');
      expect(result.failed[0]).toMatchObject({ reason: 'unparsed', message: 'Mallin vastausta ei voitu tulkita. Se ei ollut pyydetyssä muodossa.' });
    });
  });

  describe('the limits', () => {
    test('at most three findings are taken of one answer, the first three', async () => {
      const five = [...QUOTES[0], 'aamu10 aamu11 aamu12', 'aamu20 aamu21 aamu22']
        .map((quote, index) => finding(quote, `Kohta ${index + 1}.`)).join('\n\n');
      const result = await runQuick({ text: QUICK_PARAGRAPHS[0], request: fakeRequest([answer(five)]) }).done;
      expect(result.outcome).toBe('ok');
      expect(result.drafts.map(draft => draft.quote)).toEqual(QUOTES[0]);
      expect(result.drafts.map(draft => draft.note)).toEqual(['Kohta 1.', 'Kohta 2.', 'Kohta 3.']);
      expect(result.drafts.every(draft => draft.located && !draft.approx)).toBe(true);
      // Another check takes all five of the same answer
      const cliche = await startRun({ check: check('cliche'), text: QUICK_PARAGRAPHS[0], request: fakeRequest([answer(five)]) }).done;
      expect(cliche.drafts).toHaveLength(5);
    });

    test('nine findings of three parts: five are kept, every part\'s first and then the first two parts\' second', async () => {
      const progress = [];
      const request = fakeRequest(threeEach);
      const result = await runQuick({ request, onProgress: (step) => progress.push(step) }).done;

      expect(request).toHaveBeenCalledTimes(3);
      expect(result).toMatchObject({ outcome: 'ok', batches: 3, done: 3, unlocated: 0 });
      // In the order of the text
      expect(result.drafts.map(draft => draft.note)).toEqual([
        'Osa 1, kohta 1.', 'Osa 1, kohta 2.', 'Osa 2, kohta 1.', 'Osa 2, kohta 2.', 'Osa 3, kohta 1.'
      ]);
      expect(result.drafts.map(draft => draft.quote)).toEqual([QUOTES[0][0], QUOTES[0][1], QUOTES[1][0], QUOTES[1][1], QUOTES[2][0]]);
      expect(result.drafts.map(draft => QUICK_CHAPTER.slice(draft.from, draft.to))).toEqual(result.drafts.map(draft => draft.quote));
      // The count shown while the run goes on never passes the limit
      expect(progress.map(step => step.found)).toEqual([0, 3, 5, 5]);
      // The whole chapter was read all the same
      expect(result.covered).toHaveLength(3);
    });

    test('a finding with a place goes before one without when the limit cuts', async () => {
      // The second part's first quote is not in the text (a paraphrase): Ö → O, another word
      const request = fakeRequest((options) => {
        const part = partOf(options);
        const quotes = part === 1 ? ['Jarven jaalla oli jalkia kaikkialla.', QUOTES[1][1], QUOTES[1][2]] : QUOTES[part];
        return answer(quotes.map((quote, rank) => finding(quote, `Osa ${part + 1}, kohta ${rank + 1}.`)).join('\n\n'));
      });
      const result = await runQuick({ request }).done;
      expect(result.drafts).toHaveLength(5);
      expect(result.drafts.every(draft => draft.located)).toBe(true);
      expect(result.unlocated).toBe(0);
      // Rank by rank over the findings that have a place: 1.1 and 3.1, then 1.2, 2.2 and 3.2
      expect(result.drafts.map(draft => draft.note)).toEqual([
        'Osa 1, kohta 1.', 'Osa 1, kohta 2.', 'Osa 2, kohta 2.', 'Osa 3, kohta 1.', 'Osa 3, kohta 2.'
      ]);
    });

    test('under the limit everything is kept, the finding without a place too, and it is counted', async () => {
      const request = fakeRequest([answer([finding(QUOTES[0][0], 'Löytyy.'), finding('Tätä virkettä ei ole tekstissä lainkaan.', 'Ei löydy.')].join('\n\n'))]);
      const result = await runQuick({ text: QUICK_PARAGRAPHS[0], request }).done;
      expect(result.drafts.map(draft => [draft.note, draft.located])).toEqual([['Löytyy.', true], ['Ei löydy.', false]]);
      expect(result.unlocated).toBe(1);
      expect(result.drafts[1]).toMatchObject({ quote: 'Tätä virkettä ei ole tekstissä lainkaan.', from: null, to: null });
    });

    test('a failed part does not stop the others: partial, with the findings of the parts that answered', async () => {
      const request = fakeRequest((options, index) => (index === 1 ? failure('http_502', 'Yhdyskäytävä ei vastannut (502).') : threeEach(options)));
      const result = await runQuick({ request }).done;
      expect(result).toMatchObject({ outcome: 'partial', batches: 3, done: 3, message: 'Yhdyskäytävä ei vastannut (502).' });
      expect(result.drafts.map(draft => draft.note)).toEqual([
        'Osa 1, kohta 1.', 'Osa 1, kohta 2.', 'Osa 1, kohta 3.', 'Osa 3, kohta 1.', 'Osa 3, kohta 2.'
      ]);
    });

    test('pickAcrossBatches goes across the parts rank by rank and gives the kept ones back in the order of the text', () => {
      const entry = (batch, rank, located = true) => ({ draft: { id: `${batch}.${rank}`, located }, batch, rank });
      const idsOf = (drafts) => drafts.map(draft => draft.id);
      const nine = [0, 1, 2].flatMap(batch => [0, 1, 2].map(rank => entry(batch, rank)));

      expect(idsOf(pickAcrossBatches(nine, 5))).toEqual(['0.0', '0.1', '1.0', '1.1', '2.0']);
      expect(idsOf(pickAcrossBatches(nine, 3))).toEqual(['0.0', '1.0', '2.0']);
      expect(idsOf(pickAcrossBatches(nine, 9))).toEqual(nine.map(item => item.draft.id));
      expect(idsOf(pickAcrossBatches(nine, 20))).toEqual(nine.map(item => item.draft.id));
      // The input order does not matter, and the input is not changed
      const shuffled = nine.slice().reverse();
      expect(idsOf(pickAcrossBatches(shuffled, 5))).toEqual(['0.0', '0.1', '1.0', '1.1', '2.0']);
      expect(shuffled[0].draft.id).toBe('2.2');
      // One part with many findings: its own order
      expect(idsOf(pickAcrossBatches([entry(0, 0), entry(0, 1), entry(0, 2), entry(0, 3)], 2))).toEqual(['0.0', '0.1']);
      // Without a place last
      expect(idsOf(pickAcrossBatches([entry(0, 0, false), entry(0, 1), entry(1, 0), entry(1, 1, false)], 2))).toEqual(['0.1', '1.0']);
      // No limit, or nothing to pick
      expect(idsOf(pickAcrossBatches(nine, 0))).toEqual(nine.map(item => item.draft.id));
      expect(pickAcrossBatches([], 5)).toEqual([]);
      expect(pickAcrossBatches(null, 5)).toEqual([]);
    });

    test('a check without the limits keeps every finding of every part', async () => {
      const result = await startRun({ check: check('cliche'), text: QUICK_CHAPTER, request: fakeRequest(threeEach) }).done;
      expect(result.drafts).toHaveLength(9);
    });
  });

  describe('one measurement of characters per token for the whole run', () => {
    // The context session reports the measurement it counted with in `budget` and takes one back as `measure`
    const sessionBuild = () => {
      let calls = 0;
      return fakeBuild(() => {
        calls += 1;
        // The client's own measurement moves with every answer: 3.0 at the plan, another number at every part
        return { budgetTokens: 400, charsPerToken: 3, budget: { charsPerToken: 3 + (calls - 1) * 0.4, calibrated: calls > 1 } };
      });
    };

    test('the plan keeps the measurement its room was counted with', () => {
      const plan = planReview({ check: quick, text: QUICK_CHAPTER, build: sessionBuild(), deps });
      expect(plan.measure).toEqual({ charsPerToken: 3, calibrated: false });
      // A builder that reports none: nothing to hold
      expect(planReview({ check: quick, text: QUICK_CHAPTER, build: fakeBuild(TIGHT), deps }).measure).toBeNull();
      for (const odd of [{ budget: null }, { budget: {} }, { budget: { charsPerToken: 0 } }, { budget: { charsPerToken: 'x' } }]) {
        expect(planReview({ check: quick, text: QUICK_CHAPTER, build: fakeBuild({ ...TIGHT, ...odd }), deps }).measure).toBeNull();
      }
    });

    test('every part is built with the plan\'s measurement, whatever the client measures meanwhile', async () => {
      const build = sessionBuild();
      await runQuick({ build, request: fakeRequest(threeEach) }).done;
      // The probe is built without one; the three parts with the probe's
      expect(build).toHaveBeenCalledTimes(4);
      expect(build.mock.calls[0]).toHaveLength(1);
      expect(build.mock.calls.slice(1).map(call => call[1])).toEqual([
        { charsPerToken: 3, calibrated: false }, { charsPerToken: 3, calibrated: false }, { charsPerToken: 3, calibrated: false }
      ]);
    });

    test('so is every part of the other checks; a builder without a measurement is called with the task alone', async () => {
      const build = sessionBuild();
      await startRun({ check: check('filler'), build, request: fakeRequest(answerByParagraph) }).done;
      expect(build.mock.calls.slice(1).map(call => call[1])).toEqual(Array(3).fill({ charsPerToken: 3, calibrated: false }));

      const plain = fakeBuild(TIGHT);
      await startRun({ check: check('filler'), build: plain, request: fakeRequest(answerByParagraph) }).done;
      expect(plain.mock.calls.every(call => call.length === 1)).toBe(true);
    });
  });
});

// Long-manuscript stage P5: the continuity check against the confirmed entries of Jatkuvuuskirja. Every entry
// goes out as one line with a short id; a finding that names an id under LÄHDE rests on that entry as it is
// stored. The answers below are in the shapes the model trial saw (P0, results 5.3).
describe('Jatkuvuus against Jatkuvuuskirja (stage P5)', () => {
  const continuity = check('continuity');
  const PALUU = [
    'Torstai-iltana Pekka istui Marketan keittiössä. Hänen oikea ranteensa oli sidottu Annan huiviin.',
    '',
    'Marketta katsoi häntä sinisillä silmillään. – Montako niitä oli?',
    '',
    '– Kahdeksantoista kirjettä, Pekka sanoi ja otti avaimen rintataskustaan.'
  ].join('\n');
  // The entries as the context builder lists them in a built request (contextBuilder.js, item.ledger)
  const line = (key, number, title, kind, subject, text, quote, id, extra = {}) => ({
    key: `ledger:${id}`,
    label: key,
    text: `${key} | Luku ${number} | ${kind} | ${subject} | ${text} | ${quote ? `”${quote}”` : '–'}`,
    ledger: { key, id, chapterId: `l${number}`, number, title, name: `Luku ${number} · ${kind} · ${subject}`, quote: quote || '', located: !!quote, ...extra }
  });
  const ENTRIES = [
    line('K1', 1, 'Avain', 'Fakta', 'Marketta Lind', 'Marketalla on harmaat silmät.', 'harmaat silmät olivat yhtä terävät kuin silloin', 'e-eyes'),
    line('K2', 3, 'Vene', 'Tapahtuma', 'Pekka Aaltonen', 'Pekka loukkaa vasemman ranteensa.', 'kaatui vasemman kätensä varaan', 'e-wrist'),
    line('K3', 3, 'Vene', 'Fakta', 'Kirjeet', 'Kirjeitä on 23.', 'Niitä oli kaksikymmentäkolme', 'e-letters'),
    line('K4', 2, '', 'Tila', 'Anna Virta', 'Avain on Annan kaulassa.', '', 'e-key'),
    line('K5', 2, 'Kirjasto', 'Lupaus', 'Risto Harju', 'Risto lupaa veneen kahdeksaksi.', 'Saat veneen kahdeksaksi', 'e-boat', { located: false })
  ];
  const part = (id, items, state = 'sent') => ({ id, where: 'user', label: id, state, locked: false, text: items.map(item => item.text).join('\n'), items });
  const ledgerBuilt = (extra = []) => [part('ledger', ENTRIES.slice(0, 4)), part('ledgerOpen', ENTRIES.slice(4)), ...extra];
  const run = (answerText, params = {}) => startRun({
    check: continuity, text: PALUU, build: fakeBuild({ parts: ledgerBuilt() }), request: fakeRequest([answer(answerText)]), ...params
  });

  test('ledgerSources lists the entries of the three parts with their short ids, their own ids and chapters', () => {
    const sources = ledgerSources({ parts: ledgerBuilt() });
    expect(sources.map(source => [source.key, source.id, source.chapterId, source.label])).toEqual([
      ['K1', 'e-eyes', 'l1', 'Luku 1: Avain'], ['K2', 'e-wrist', 'l3', 'Luku 3: Vene'], ['K3', 'e-letters', 'l3', 'Luku 3: Vene'],
      // A chapter without a title is named by its number
      ['K4', 'e-key', 'l2', 'Luku 2'], ['K5', 'e-boat', 'l2', 'Luku 2: Kirjasto']
    ]);
    expect(sources[0]).toMatchObject({ quote: 'harmaat silmät olivat yhtä terävät kuin silloin', located: true, number: 1, title: 'Avain' });
    expect(sources[0].text).toBe(ENTRIES[0].text);
    // An entry without a quote, and one whose quote no longer stands in its chapter, are sources like the others
    expect(sources[3]).toMatchObject({ quote: '', located: false });
    expect(sources[4]).toMatchObject({ quote: 'Saat veneen kahdeksaksi', located: false });

    // A part that was dropped or switched off gives nothing; lines without an id (writing at the cursor) are no sources
    expect(ledgerSources({ parts: [part('ledger', ENTRIES.slice(0, 2), 'excluded'), part('ledgerOpen', ENTRIES.slice(4), 'cut')] }).map(source => source.key)).toEqual(['K5']);
    const unkeyed = { ...ENTRIES[0], ledger: { ...ENTRIES[0].ledger, key: null } };
    expect(ledgerSources({ parts: [part('ledgerState', [unkeyed])] })).toEqual([]);
    expect(ledgerSources(null)).toEqual([]);
    expect(ledgerSources({ parts: builtParts() })).toEqual([]);
  });

  test('a request has something to compare with when it carries an entry, a summary or a ledger line', () => {
    expect(hasBackground({ parts: ledgerBuilt() })).toBe(true);
    expect(hasBackground({ parts: builtParts() })).toBe(true);
    expect(hasBackground({ parts: [] })).toBe(false);
    expect(hasBackground({ parts: [part('ledger', ENTRIES.slice(0, 1), 'dropped')] })).toBe(false);
  });

  test('ledgerReference reads one id or several from LÄHDE, in the model\'s spellings, and ignores an id that was not sent', () => {
    const sources = ledgerSources({ parts: ledgerBuilt() });
    expect(ledgerReference({ source: 'K2' }, sources)).toEqual({
      kind: 'ledger', id: 'e-wrist', chapterId: 'l3', label: 'Luku 3: Vene', quote: 'kaatui vasemman kätensä varaan', located: true
    });
    for (const named of ['k2', 'K 2', 'kirjaus K2', 'K2 (Luku 3)', '**K2**', 'K02', 'Jatkuvuuskirja: K2.']) {
      expect(ledgerReference({ source: named }, sources)).toMatchObject({ kind: 'ledger', id: 'e-wrist' });
    }
    // Several ids: the first is the reference, the others follow; one named twice is one
    expect(ledgerReference({ source: 'K3 ja K1, K3' }, sources)).toEqual({
      kind: 'ledger', id: 'e-letters', chapterId: 'l3', label: 'Luku 3: Vene', quote: 'Niitä oli kaksikymmentäkolme', located: true,
      also: [{ id: 'e-eyes', chapterId: 'l1', label: 'Luku 1: Avain', quote: 'harmaat silmät olivat yhtä terävät kuin silloin', located: true }]
    });
    // An id that was not sent, a chapter, a name, a word that only contains the letters: not an entry
    for (const named of ['K99', 'Luku 3', 'Marketta Lind', 'OK2', 'K2a', 'KK2', '', null]) expect(ledgerReference({ source: named }, sources)).toBeNull();
    expect(ledgerReference({ source: 'K99 ja K1' }, sources)).toMatchObject({ id: 'e-eyes' });
    expect(ledgerReference({ source: 'K1' }, [])).toBeNull();
  });

  test('a finding that names an id rests on the stored entry: its quote and chapter, never the model\'s VERTAA text', async () => {
    // The model put the entry's sentence and the quote together under VERTAA (seen in two runs of three)
    const result = await run([
      'LAINAUS: Hänen oikea ranteensa oli sidottu Annan huiviin.',
      'VERTAA: Kirjaus: "Pekka loukkaa vasemman ranteensa." Lainaus: "kaatui vasemman kätensä varaan"',
      'LÄHDE: K2',
      'HUOMIO: Luvussa 3 Pekka loukkasi vasemman ranteensa, tässä sidottu on oikea.',
      '',
      'LAINAUS: Marketta katsoi häntä sinisillä silmillään.',
      'VERTAA: harmaat silmät olivat yhtä terävät kuin silloin',
      'LÄHDE: K1',
      'HUOMIO: Marketan silmät ovat aiemmin harmaat.',
      '',
      'LAINAUS: – Kahdeksantoista kirjettä, Pekka sanoi',
      'VERTAA: Niitä oli kaksikymmentäkolme',
      'LÄHDE: K3, K4',
      'HUOMIO: Kirjeitä oli 23, ja avain oli Annalla.'
    ].join('\n')).done;

    expect(result.outcome).toBe('ok');
    expect(result.drafts.map(draft => [draft.located, draft.ref.kind, draft.ref.id])).toEqual([
      [true, 'ledger', 'e-wrist'], [true, 'ledger', 'e-eyes'], [true, 'ledger', 'e-letters']
    ]);
    expect(result.drafts[0].ref).toEqual({ kind: 'ledger', id: 'e-wrist', chapterId: 'l3', label: 'Luku 3: Vene', quote: 'kaatui vasemman kätensä varaan', located: true });
    expect(result.drafts[0].ref.quote).not.toContain('Kirjaus:');
    for (const draft of result.drafts) expect(PALUU.slice(draft.from, draft.to)).toBe(draft.quote);
    // Two ids: the second entry has no quote, and is a source all the same
    expect(result.drafts[2].ref.also).toEqual([{ id: 'e-key', chapterId: 'l2', label: 'Luku 2', quote: '', located: false }]);
  });

  test('the request goes without reasoning, at temperature 0, with the small reserve; the thorough run with reasoning and its own name', async () => {
    const request = fakeRequest([answer('EI HAVAINTOJA')]);
    const quick = await run('', { request }).done;
    expect(quick).toMatchObject({ outcome: 'ok', drafts: [], denied: 0 });
    expect(request.mock.calls[0][0]).toMatchObject({ thinking: 'off', temperature: 0, maxTokens: 3000 });
    expect(request.mock.calls[0][0].meta.actionLabel).toBe('Tarkistus: Jatkuvuus');
    expect(request.mock.calls[0][0].system).toContain('Käy taustatiedot läpi kerran.');

    const slow = fakeRequest([answer('EI HAVAINTOJA')]);
    await run('', { check: thoroughCheck(continuity), request: slow }).done;
    const sent = slow.mock.calls[0][0];
    expect(sent).not.toHaveProperty('thinking');
    expect(sent).not.toHaveProperty('temperature');
    expect(sent.maxTokens).toBe(REVIEW.CONTINUITY_ANSWER_TOKENS + REVIEW.REASONING_TOKENS);
    expect(sent.meta.actionLabel).toBe('Tarkistus: Jatkuvuus (perusteellinen)');
    expect(sent.system).not.toContain('Käy taustatiedot läpi kerran.');
    expect(sent.system).toContain('<jatkuvuuskirja> on kirjailijan vahvistamia kirjauksia');
  });

  // The owner, 30 Nov 2026: Tarkista perusteellisesti has no answer limit of its own (it was about 14 000 tokens): its
  // answer may use all the room the model's window leaves beside its prompt
  test('Tarkista perusteellisesti: no answer limit of its own, all the room the window leaves beside the prompt', async () => {
    // A builder whose room for the prompt is the window less the answer (as aiClient.budgetFor counts it)
    const WINDOW_ROOM = 29800;
    const roomy = (task) => ({ budgetTokens: WINDOW_ROOM - task.answerTokens, charsPerToken: 3, totalTokens: 2500, parts: builtParts() });
    const slow = fakeRequest([answer('EI HAVAINTOJA')]);
    await startRun({ check: thoroughCheck(continuity), text: PALUU, build: fakeBuild(roomy), request: slow }).done;
    // The window's room with nothing reserved (the open build asks for 1 token), less the batch's prompt
    expect(slow.mock.calls[0][0].maxTokens).toBe(WINDOW_ROOM - 1 - 2500);
    expect(slow.mock.calls[0][0].maxTokens).toBeGreaterThan(REVIEW.CONTINUITY_ANSWER_TOKENS + REVIEW.REASONING_TOKENS);

    // The quick run keeps its limit
    const quick = fakeRequest([answer('EI HAVAINTOJA')]);
    await startRun({ check: continuity, text: PALUU, build: fakeBuild(roomy), request: quick }).done;
    expect(quick.mock.calls[0][0].maxTokens).toBe(REVIEW.CONTINUITY_ANSWER_TOKENS + REVIEW.QUIET_REASONING_TOKENS);

    // The plan reads the open room only for the thorough run, and only from a builder that reports one
    const plan = (item, build) => planReview({ check: item, text: PALUU, range: null, note: '', deps, build });
    expect(plan(thoroughCheck(continuity), fakeBuild(roomy)).openRoom).toBe(WINDOW_ROOM - 1);
    expect(plan(continuity, fakeBuild(roomy)).openRoom).toBeUndefined();
    expect(plan(thoroughCheck(continuity), fakeBuild({ parts: builtParts() })).openRoom).toBeUndefined();
  });

  test('answerRoom: the plan\'s answer, or the open room less the prompt, never less than the plan\'s', () => {
    expect(answerRoom({ task: { answerTokens: 12000 } }, { totalTokens: 3000 })).toBe(12000);
    expect(answerRoom({ task: { answerTokens: 12000 }, openRoom: 29799 }, { totalTokens: 3000 })).toBe(26799);
    expect(answerRoom({ task: { answerTokens: 12000 }, openRoom: 14000 }, { totalTokens: 3000 })).toBe(12000);
    expect(answerRoom({ task: { answerTokens: 12000 }, openRoom: 29799 }, {})).toBe(29799);
  });

  test('the flag of the book decides the wording: without confirmed entries the rules do not speak of the ledger', async () => {
    const request = fakeRequest([answer('EI HAVAINTOJA')]);
    await startRun({ check: continuity, text: PALUU, build: fakeBuild({ parts: builtParts() }), request, ledger: false }).done;
    expect(request.mock.calls[0][0].system).not.toContain('jatkuvuuskirja');
    expect(request.mock.calls[0][0].system).toContain('Käy taustatiedot läpi kerran.');
    const withLedger = fakeRequest([answer('EI HAVAINTOJA')]);
    await run('', { request: withLedger, ledger: true }).done;
    expect(withLedger.mock.calls[0][0].system).toContain('kirjauksen tunnus (esimerkiksi K12)');
  });

  test('a row that says of itself that nothing is wrong never becomes a finding', async () => {
    const result = await run([
      'LAINAUS: Torstai-iltana Pekka istui Marketan keittiössä.',
      'VERTAA: tiistaiaamuna',
      'LÄHDE: K1',
      'HUOMIO: Ei ristiriitaa: torstai on tiistain jälkeen.',
      '',
      'LAINAUS: Hänen oikea ranteensa oli sidottu Annan huiviin.',
      'VERTAA: kaatui vasemman kätensä varaan',
      'LÄHDE: K2',
      'HUOMIO: Ranne on eri kuin luvussa 3.',
      '',
      'LAINAUS: Marketta katsoi häntä',
      'LÄHDE: K1',
      'HUOMIO: Yhtäpitävä taustatietojen kanssa.',
      '',
      'LAINAUS: otti avaimen rintataskustaan',
      'LÄHDE: K4',
      'HUOMIO: – Ei havaintoa.'
    ].join('\n')).done;
    expect(result.outcome).toBe('ok');
    expect(result.denied).toBe(3);
    expect(result.drafts.map(draft => draft.note)).toEqual(['Ranne on eri kuin luvussa 3.']);

    // An answer of nothing but such rows is a check that found nothing, not a failure
    const clean = await run(Array.from({ length: 12 }, (_unused, i) => `LAINAUS: Pekka istui Marketan keittiössä.\nLÄHDE: K${(i % 4) + 1}\nHUOMIO: Ei ristiriitaa.`).join('\n\n')).done;
    expect(clean).toMatchObject({ outcome: 'ok', drafts: [], denied: 12, failed: [] });
  });

  test('deniesItself: the three openings of the contract and their plural forms, whatever stands before them', () => {
    for (const note of ['Ei ristiriitaa.', 'ei ristiriitaa: kaikki täsmää', 'Ei ristiriitoja taustatietojen kanssa.', 'Yhtäpitävä.', 'Yhtäpitävät tiedot.', 'Ei havaintoa.', 'Ei havaintoja.', '– Ei ristiriitaa', '"Ei ristiriitaa"', '  Ei   ristiriitaa']) {
      expect(deniesItself({ note })).toBe(true);
    }
    for (const note of ['Ristiriita: silmät ovat harmaat.', 'Silmien väri ei ole yhtäpitävä luvun 1 kanssa.', 'Tässä ei ristiriitaa pitäisi olla, mutta ranne on eri.', '', null]) {
      expect(deniesItself({ note })).toBe(false);
    }
    expect(deniesItself(null)).toBe(false);
  });

  test('deniesItself: a note that ends by saying there is no contradiction, as the model wrote it in the app', () => {
    // Seen with the added rule on the test book (28 Nov 2026): the denial comes last
    for (const note of [
      'Aiemman luvun mukaan Risto lupasi veneensä, joten saareen mentiin veneellä, mutta tekstissä Anna ajaa Pekan lava-autoa Myllytielle. Tämä ei kuitenkaan ole suora ristiriita, koska automatka voi tapahtua veneilyn jälkeen.',
      'Aiemmissa luvuissa ei mainita, minä viikonpäivänä Pekka lähti, joten maanantai ei ole ristiriidassa.',
      'Teksti sijoittaa saarimatkan torstaiaamuun, kun taas Pekka lupasi palata kirjeiden kanssa torstai-iltana. Tämä ei ole ristiriita, vaan tarkennus.',
      'Ikä mainitaan molemmissa. Kyse ei siis ole varsinainen ristiriita.',
      'Päivä on sama, joten kohta ei ole ristiriidassa kirjauksen K3 kanssa',
      'Kellonajat eivät ole ristiriidassa.'
    ]) {
      expect(deniesItself({ note })).toBe(true);
    }
    // Seen in the app review of stage P5 (29 Nov 2026, A-01): six of fourteen cards said in their own note that
    // there is nothing. None began with the contract's openings; each ends with the denial
    for (const note of [
      'Risto sanoi lähtevänsä heti Ulkoluodolle, mutta torstai-iltana hänet nähdään työntämässä polkupyörää Myllytiellä; ei välttämättä ristiriita, joten ei havaintoa.',
      'Eri kellot ja eri päivät, ei ristiriitaa.',
      'Avain oli aiemmin Pekan rintataskussa, mutta K15/K16 mukaan Anna piti avainta kaulassaan; teksti ei kerro, miten avain palasi Pekalle, mutta ei suora ristiriita.',
      'Pekka lupasi olla lukematta kirjeitä, mutta myöntää lukeneensa pari päällimmäistä; tämä on tahallinen juonikäänne, ei ristiriita taustatietojen kanssa.',
      'Matkan kesto ei kerro etäisyyttä kilometreinä; ei ristiriitaa.',
      'Ei suora ristiriita, mutta kuusi vuotta sitten -maininta ei ole taustatiedoissa; ei havaintoa.'
    ]) {
      expect(deniesItself({ note })).toBe(true);
    }
    // Seen in the fix round's own runs on the clean chapter (29 Nov 2026): twelve rows that each end in a denial
    for (const note of [
      'Marketan mukaan Pekka lähti tiistaina, mutta lupauksen mukaan saareen piti mennä torstaina. Tässä tiistai viittaa lähtöön Myllytieltä, ei saareen — ei selvää ristiriitaa.',
      'Anna oli luvannut pitää avaimen kaulassaan siihen asti, kun arkku on auki, mutta luovuttaa sen nyt Marketalle. Tulkinnanvarainen, ei selvää ristiriitaa.',
      'Aiemmin Pekka ajoi itse punaista lava-autoa Myllytielle — ei kuitenkaan suora ristiriita, koska kyse on eri päivästä ja kuljettajasta. Tarkennus: ristiriitaa ei ole, koska kirjaus K1 kertoo tiistaista ja teksti torstaista.',
      'Aiemmin Pekka ajoi itse punaista lava-autoaan Myllytielle; tässä Anna ajaa samaa autoa. Tämä ei ole ristiriita, koska kyse on eri päivästä — tarkistettu, ei havaintoa.',
      'Lupaus taskukellosta täyttyy; ei ristiriitaa.',
      'Ikä täsmää. Ei ristiriitaa.',
      'Ristiriitaa ei ole.'
    ]) {
      expect(deniesItself({ note })).toBe(true);
    }
    for (const note of ['Ikä on ristiriidassa K3:n kanssa. Muuta ristiriitaa ei ole.', 'Tässä ristiriitaa ei ole vähäisenä pidettävä.']) {
      expect(deniesItself({ note })).toBe(false);
    }
    // Ruling K-5 at the close of stage P5: two forms the filter dropped although the note says what is wrong (the
    // verifier's constructions). The Tarkennus goes on to another entry and holds it against the text; "vaan"
    // names what the passage is in contradiction with instead. Both are findings.
    for (const note of [
      'Tämä ei ole ristiriita K3:n kanssa. Tarkennus: K5:n mukaan ranne oli vasen, tekstissä oikea.',
      'Kohta ei ole ristiriidassa sen kanssa, että Pekka kertoi asiasta, vaan sen kanssa, milloin.',
      // The same two shapes in other words: another entry named, an entry held against the text, "vaan" to another thing
      'Kohta ei kuitenkaan ole ristiriita K11:n kanssa. Tarkennus: K4 sanoo, että avain on Annalla.',
      'Tämä ei ole ristiriita kirjauksen K3 kanssa. Tarkennus: kirjauksen mukaan Marketta on 71-vuotias, mutta tekstissä hän on 68.',
      'Päivä ei ole ristiriidassa K2:n kanssa, vaan K7:n kanssa.',
      'Tämä ei ole ristiriita iän kanssa, vaan ristiriita silmien värin kanssa.'
    ]) {
      expect(deniesItself({ note })).toBe(false);
    }
    // What stays a denial: the Tarkennus is about the entry the verdict named, or is the verdict again with its
    // reason; and "vaan" that names nothing the passage contradicts
    for (const note of [
      'Kohta ei kuitenkaan ole ristiriita K11:n kanssa. Tarkennus: K11 koskee aiempaa hetkeä, ei tätä kohtausta.',
      'Tämä ei ole ristiriita K3:n kanssa. Tarkennus: ristiriitaa ei ole, koska kirjaus K1 kertoo tiistaista ja teksti torstaista.',
      'Tämä ei ole ristiriita, vaan tarkennus.',
      'Kohta ei ole ristiriidassa K2:n kanssa, vaan täydentää sitä.'
    ]) {
      expect(deniesItself({ note })).toBe(true);
    }
    // Review of stage P5, C-02: the rule had a free word between "ole" and "ristiriita", read the last sentence
    // whatever stood before it, and took a condition for a conclusion. The first three are findings; the fourth
    // leaves the matter open, and the author decides
    for (const note of [
      'Kirjauksen K12 mukaan kirjeitä on 23, tekstissä 18. Tämä ei ole pieni ristiriita.',
      'Tekstissä Marketta on 69, kirjauksessa 71. Tämä ei ole tulkinnanvarainen ristiriita.',
      'Tieto on ristiriidassa K9:n kanssa. Se ei ole ristiriidassa K4:n kanssa.',
      'Tämä ei välttämättä ole ristiriita, jos kello on eri.',
      // More of the same kinds
      'Ikä on ristiriita luvun 1 kanssa. Silmien väri ei ole ristiriidassa.',
      'Tämä ei ole ristiriita, koska kello on eri, mutta päivä on väärä.',
      'Marketta sanoi aiemmin "Niitä kirjeitä sinä et lue", mikä on kielto; nyt hän sanoo, ettei tainnut kieltää. Tämä on ristiriita Marketan oman aiemman lauseen kanssa.',
      'Toistettu havainto ranteesta.'
    ]) {
      expect(deniesItself({ note })).toBe(false);
    }
    // A finding that says what is wrong is kept, also when it speaks of a contradiction or hedges
    for (const note of [
      'Aiemman luvun mukaan Pekka ei kertonut mökin myynnistä Annalle, mutta tekstissä Anna sanoo Pekan kertoneen siitä jo eilen kirjastossa. Tämä on ristiriita.',
      'Anna sanoo tienneensä myynnistä jo eilen, mutta jatkuvuuskirjan mukaan hän ei tiennyt siitä mitään.',
      'Etäisyys ja kesto eivät välttämättä ole ristiriidassa, mutta teksti antaa eri mitan kuin kirjaus.',
      'Tämä ei ole ristiriidassa luvun 2 kanssa, mutta luvussa 1 silmät ovat harmaat.',
      // The denial stands in an earlier sentence, and the last one says what is wrong
      'Viikonpäivä ei ole ristiriidassa. Ikä sen sijaan on: luvussa 1 Marketta on 71.',
      'Marketta ei ole kävellyt satamaan, joten hän ei ole voinut nähdä venettä.',
      'Tekstissä kirjeitä on kahdeksantoista, mutta jatkuvuuskirjassa niitä on kaksikymmentäkolme.'
    ]) {
      expect(deniesItself({ note })).toBe(false);
    }
  });

  test('the rows that were left out are counted and kept for the run\'s line, their ids named', async () => {
    const result = await run([
      'LAINAUS: Hänen oikea ranteensa oli sidottu Annan huiviin.',
      'LÄHDE: K2',
      'HUOMIO: Ranne on eri kuin luvussa 3.',
      '',
      'LAINAUS: Marketta katsoi häntä sinisillä silmillään.',
      'LÄHDE: K1',
      'HUOMIO: Silmien väri mainitaan K1:ssä, mutta valo voi muuttaa sävyä; ei välttämättä ristiriita, joten ei havaintoa.',
      '',
      'LAINAUS: otti avaimen rintataskustaan',
      'LÄHDE: K4',
      'HUOMIO: Eri päivät, ei ristiriitaa.'
    ].join('\n')).done;
    expect(result.drafts.map(draft => draft.note)).toEqual(['Ranne on eri kuin luvussa 3.']);
    expect(result.denied).toBe(2);
    expect(result.deniedRows).toEqual([
      { quote: 'Marketta katsoi häntä sinisillä silmillään.', note: 'Silmien väri mainitaan kirjauksessa (Luku 1 · Fakta · Marketta Lind), mutta valo voi muuttaa sävyä; ei välttämättä ristiriita, joten ei havaintoa.' },
      { quote: 'otti avaimen rintataskustaan', note: 'Eri päivät, ei ristiriitaa.' }
    ]);
    // At most REVIEW.DENIED_SHOWN are kept; all are counted
    const many = await run(Array.from({ length: REVIEW.DENIED_SHOWN + 5 }, (_unused, i) => `LAINAUS: Pekka istui Marketan keittiössä.\nLÄHDE: K${(i % 4) + 1}\nHUOMIO: Ei ristiriitaa.`).join('\n\n')).done;
    expect(many.denied).toBe(REVIEW.DENIED_SHOWN + 5);
    expect(many.deniedRows).toHaveLength(REVIEW.DENIED_SHOWN);
  });

  // The verifier of stage P5, note 7: the next line of a dialogue came as a second card `Sama ristiriita: …`
  test('a row that opens by calling itself the same as one before it is a repeat; the first such row is a finding', async () => {
    const result = await run([
      'LAINAUS: – Kahdeksantoista kirjettä, Pekka sanoi',
      'LÄHDE: K3',
      'HUOMIO: Kirjeitä oli kaksikymmentäkolme.',
      '',
      'LAINAUS: Montako niitä oli?',
      'LÄHDE: K3',
      'HUOMIO: Sama ristiriita: määrä on toinen kuin kirjauksessa.',
      '',
      'LAINAUS: kaksikymmentäkolme',
      'LÄHDE: K3',
      'HUOMIO: Sama kuin edellä.',
      '',
      // Against another source it says something new, whatever its first words
      'LAINAUS: Hänen oikea ranteensa oli sidottu Annan huiviin.',
      'LÄHDE: K2',
      'HUOMIO: Sama kuin edellä, mutta ranteesta: tekstissä oikea, kirjauksessa vasen.'
    ].join('\n')).done;
    expect(result.drafts.map(draft => draft.quote)).toEqual(['– Kahdeksantoista kirjettä, Pekka sanoi', 'Hänen oikea ranteensa oli sidottu Annan huiviin.']);
    expect(result.duplicates).toBe(2);
    // Opening the answer, the words are the model's own and the row is a finding
    const first = await run('LAINAUS: Montako niitä oli?\nLÄHDE: K3\nHUOMIO: Sama ristiriita kuin luvussa 3: kirjeitä oli kaksikymmentäkolme.').done;
    expect(first.drafts).toHaveLength(1);
  });

  // Fix round 1 of the P11 follow-up 1, review C-05: the rule dropped the row wherever its passage was
  test('the same contradiction in a distant paragraph is a card of its own; only the next paragraph is a repeat', async () => {
    const text = [
      '– Kahdeksantoista kirjettä, Pekka sanoi.',
      '',
      'Montako niitä oli?',
      '',
      'Ilta pimeni hitaasti, eikä kukaan puhunut kirjeistä.',
      '',
      'Aamulla hän laski kirjeet uudelleen: kahdeksantoista, ei enempää.'
    ].join('\n');
    const result = await run([
      'LAINAUS: – Kahdeksantoista kirjettä, Pekka sanoi.',
      'LÄHDE: K3',
      'HUOMIO: Kirjeitä oli kaksikymmentäkolme.',
      '',
      'LAINAUS: Montako niitä oli?',
      'LÄHDE: K3',
      'HUOMIO: Sama ristiriita: määrä on toinen kuin kirjauksessa.',
      '',
      'LAINAUS: kahdeksantoista, ei enempää',
      'LÄHDE: K3',
      'HUOMIO: Sama ristiriita: aamulla määrä on yhä kahdeksantoista.'
    ].join('\n'), { text }).done;
    expect(result.drafts.map(draft => draft.quote)).toEqual(['– Kahdeksantoista kirjettä, Pekka sanoi.', 'kahdeksantoista, ei enempää']);
    expect(result.drafts[1].located).toBe(true);
    expect(result.duplicates).toBe(1);
  });

  // Review of stage P5, A-01: two of fourteen cards only repeated another card
  test('a row that repeats another one is one finding: the same source and a passage inside the other, or a row that says so itself', async () => {
    const result = await run([
      'LAINAUS: Hänen oikea ranteensa oli sidottu Annan huiviin.',
      'LÄHDE: K2',
      'HUOMIO: Teksti sanoo sidotun ranteen olevan oikea, mutta jatkuvuuskirjan mukaan loukkaantunut ranne oli vasen.',
      '',
      // Four words of the same sentence against the same entry
      'LAINAUS: Hänen oikea ranteensa oli',
      'LÄHDE: K2',
      'HUOMIO: Ranne on väärä.',
      '',
      'LAINAUS: – Kahdeksantoista kirjettä, Pekka sanoi',
      'LÄHDE: K3',
      'HUOMIO: Kirjeitä oli kaksikymmentäkolme.',
      '',
      // Another passage, and the model says itself that it repeats
      'LAINAUS: Montako niitä oli?',
      'LÄHDE: K3',
      'HUOMIO: Määrä on ristiriidassa K3:n kanssa (toistettu havainto).',
      '',
      'LAINAUS: Torstai-iltana Pekka istui Marketan keittiössä.',
      'LÄHDE: K2',
      'HUOMIO: Toistettu havainto ranteesta.'
    ].join('\n')).done;
    expect(result.drafts.map(draft => [draft.quote, draft.ref.id])).toEqual([
      ['Hänen oikea ranteensa oli sidottu Annan huiviin.', 'e-wrist'],
      ['– Kahdeksantoista kirjettä, Pekka sanoi', 'e-letters']
    ]);
    expect(result.duplicates).toBe(3);
    expect(result.denied).toBe(0);

    // The wider passage second: still one finding, the first one
    const wider = await run([
      'LAINAUS: Hänen oikea ranteensa oli',
      'LÄHDE: K2',
      'HUOMIO: Ranne on väärä.',
      '',
      'LAINAUS: Hänen oikea ranteensa oli sidottu Annan huiviin.',
      'LÄHDE: K2',
      'HUOMIO: Sidottu ranne on oikea, kirjauksessa vasen.'
    ].join('\n')).done;
    expect(wider.drafts.map(draft => draft.quote)).toEqual(['Hänen oikea ranteensa oli']);
    expect(wider.duplicates).toBe(1);

    // One passage inside another against different entries is two findings, and so are two passages against one entry
    const two = await run([
      'LAINAUS: Hänen oikea ranteensa oli sidottu Annan huiviin.',
      'LÄHDE: K2',
      'HUOMIO: Ranne on väärä.',
      '',
      'LAINAUS: sidottu Annan huiviin',
      'LÄHDE: K4',
      'HUOMIO: Huivi oli jo käytössä avaimen nauhana.',
      '',
      'LAINAUS: otti avaimen rintataskustaan',
      'LÄHDE: K4',
      'HUOMIO: Avain oli Annan kaulassa.'
    ].join('\n')).done;
    expect(two.drafts).toHaveLength(3);
    expect(two.duplicates).toBe(0);
  });

  // Review of stage P5, A-05: the short ids of one request stood in the card's note
  test('the note of a finding names the entries in place of their short ids, and the entries it names are sources too', async () => {
    const sources = ledgerSources({ parts: ledgerBuilt() });
    expect(sources[0].name).toBe('Luku 1 · Fakta · Marketta Lind');
    expect(nameEntries('Avain oli Pekan taskussa, mutta K4/K5 mukaan Anna piti avainta kaulassaan.', sources))
      .toBe('Avain oli Pekan taskussa, mutta kirjauksen (Luku 2 · Tila · Anna Virta)/kirjauksen (Luku 2 · Lupaus · Risto Harju) mukaan Anna piti avainta kaulassaan.');
    expect(nameEntries('Tämä on ristiriidassa K1:n kanssa.', sources)).toBe('Tämä on ristiriidassa kirjauksen (Luku 1 · Fakta · Marketta Lind) kanssa.');
    expect(nameEntries('Kirjauksen K3 mukaan kirjeitä on 23.', sources)).toBe('Kirjauksen (Luku 3 · Fakta · Kirjeet) mukaan kirjeitä on 23.');
    expect(nameEntries('K2 kertoo muuta. K3:ssa määrä on toinen.', sources))
      .toBe('Kirjaus (Luku 3 · Tapahtuma · Pekka Aaltonen) kertoo muuta. Kirjauksessa (Luku 3 · Fakta · Kirjeet) määrä on toinen.');
    // An id that was not sent, and letters that are no id, stay as the model wrote them
    expect(nameEntries('K99 on tuntematon, OK2 ei ole tunnus eikä K2a.', sources)).toBe('K99 on tuntematon, OK2 ei ole tunnus eikä K2a.');
    expect(nameEntries('Ei tunnuksia.', sources)).toBe('Ei tunnuksia.');
    expect(nameEntries('K1 sanoo toisin.', [])).toBe('K1 sanoo toisin.');
    expect(nameEntries(null, sources)).toBe('');
    // An entry listed without a name (an older builder) is called by its chapter
    expect(nameEntries('K1 sanoo toisin.', [{ ...sources[0], name: '' }])).toBe('Kirjaus (Luku 1: Avain) sanoo toisin.');

    // LÄHDE names one entry, the note holds the passage against another: both are shown on the card
    const result = await run([
      'LAINAUS: otti avaimen rintataskustaan',
      'VERTAA: kaatui vasemman kätensä varaan',
      'LÄHDE: K2',
      'HUOMIO: K4 mukaan avain oli Annan kaulassa.'
    ].join('\n')).done;
    expect(result.drafts[0].note).toBe('Kirjauksen (Luku 2 · Tila · Anna Virta) mukaan avain oli Annan kaulassa.');
    expect(result.drafts[0].ref).toMatchObject({ kind: 'ledger', id: 'e-wrist', also: [{ id: 'e-key', chapterId: 'l2', label: 'Luku 2', quote: '', located: false }] });
    // No id under LÄHDE: the note's id is the source
    expect(ledgerReference({ source: 'Luku 2', note: 'K4 mukaan avain oli Annan kaulassa.' }, sources)).toMatchObject({ kind: 'ledger', id: 'e-key' });
    expect(ledgerReference({ source: null, note: 'Ei tunnusta.' }, sources)).toBeNull();
    // Another check's note is left as it is
    const other = await startRun({ text: PALUU, build: fakeBuild({ parts: ledgerBuilt() }), request: fakeRequest([answer('LAINAUS: Hänen oikea ranteensa oli sidottu Annan huiviin.\nHUOMIO: K2 on tässä vain kirjain ja numero.')]) }).done;
    expect(other.drafts[0].note).toBe('K2 on tässä vain kirjain ja numero.');
  });

  // Review of stage P5, A-04: against summaries alone the planted chapter got "Ei havaintoja" four times, and
  // nothing said what the chapter had been compared with
  test('a run that carried no line of Jatkuvuuskirja says so in its result: no entries before, or none sent', async () => {
    const summariesOnly = await startRun({ check: continuity, text: PALUU, build: fakeBuild({ parts: builtParts() }), request: fakeRequest([answer('EI HAVAINTOJA')]), ledger: false }).done;
    expect(summariesOnly).toMatchObject({ outcome: 'ok', basis: 'no-entries', denied: 0, deniedRows: [] });
    // The chapters before hold entries, and none of them went out (none is about anything the text names)
    const noneSent = await startRun({ check: continuity, text: PALUU, build: fakeBuild({ parts: builtParts() }), request: fakeRequest([answer('EI HAVAINTOJA')]), ledger: true }).done;
    expect(noneSent.basis).toBe('no-lines');
    expect((await run('EI HAVAINTOJA').done).basis).toBeNull();
    // A run that read nothing, and a check of another kind, say nothing of it
    const failed = await startRun({ check: continuity, text: PALUU, build: fakeBuild({ parts: builtParts() }), request: fakeRequest([answer('', { ok: false, error: { code: 'http', message: 'Yhdyskäytävä ei vastannut (502).' } })]), ledger: false }).done;
    expect(failed).toMatchObject({ outcome: 'failed', basis: null });
    expect((await startRun({ text: PALUU, build: fakeBuild(), request: fakeRequest([answer('EI HAVAINTOJA')]) }).done).basis).toBeNull();
  });

  // Review of stage P5, C-06 and A-03: the slow run is known to end without an answer on a clean chapter
  test('the thorough run that ends at its limit without an answer says what happened, not how to raise a limit', async () => {
    const empty = answer('', { truncated: true, sawThinking: true, stopReason: 'max_tokens' });
    const slow = await run('', { check: thoroughCheck(continuity), request: fakeRequest([empty]) }).done;
    expect(slow.outcome).toBe('failed');
    expect(slow.failed[0]).toMatchObject({ reason: 'reasoning-exhausted' });
    expect(slow.message).toBe('Mallin päättely täytti koko mallin ikkunan, eikä vastausta tullut. Näin käy usein luvussa, jossa ristiriitoja ei ole: tavallinen Tarkista vastaa silloin nopeasti.');
    // The quick run and the other checks keep the general sentence
    const quick = await run('', { request: fakeRequest([empty]) }).done;
    expect(quick.message).toBe('Mallin päättely käytti koko vastausrajan. Suurenna mallin päättelyvaraa tietopaneelin Tekoäly-välilehdellä.');
  });

  test('only a continuity check drops such rows: another check\'s note is the author\'s to read', async () => {
    const request = fakeRequest([answer('LAINAUS: Hänen oikea ranteensa oli sidottu Annan huiviin.\nHUOMIO: Ei havaintoa täytesanoista, mutta virke on pitkä.')]);
    const result = await startRun({ text: PALUU, build: fakeBuild(), request }).done;
    expect(result.drafts).toHaveLength(1);
    expect(result.denied).toBe(0);
  });

  test('a finding without an id falls back to what was sent: a summary or a Tarinakansio entry, or no source at all', async () => {
    const both = fakeBuild({ parts: [...builtParts(), ...ledgerBuilt()] });
    const result = await run([
      'LAINAUS: Marketta katsoi häntä sinisillä silmillään.',
      'VERTAA: Siniset silmät.',
      'LÄHDE: Liisa Koskela',
      'HUOMIO: Väärä henkilö.',
      '',
      'LAINAUS: – Kahdeksantoista kirjettä, Pekka sanoi',
      'VERTAA: Antti kertoo myyneensä autonsa.',
      'LÄHDE: Luku 1',
      'HUOMIO: Tiivistelmän mukaan muuta.',
      '',
      'LAINAUS: otti avaimen rintataskustaan',
      'HUOMIO: Avain oli muualla.'
    ].join('\n'), { build: both }).done;
    expect(result.drafts.map(draft => [draft.ref.kind, draft.ref.id, draft.ref.located])).toEqual([
      ['codex', 'liisa', true], ['summary', 'c1', true], [null, null, false]
    ]);
  });

  test('a part that mentions nothing but has ledger lines is sent; one with nothing at all is passed', async () => {
    let builds = 0;
    const mixed = fakeBuild(() => {
      builds += 1;
      // The probe, then three parts: only the second has anything to be compared with, and that is a ledger line
      return { ...TIGHT, parts: builds === 3 ? [part('ledgerOpen', ENTRIES.slice(4))] : [] };
    });
    const request = fakeRequest([answer('EI HAVAINTOJA')]);
    const some = await startRun({ check: continuity, build: mixed, request }).done;
    expect(request).toHaveBeenCalledTimes(1);
    expect(payloadOf(request.mock.calls[0][0])).toBe(PARAGRAPHS[1]);
    expect(some).toMatchObject({ outcome: 'ok', batches: 3, done: 3, failed: [] });
  });

  test('a measurement held from an earlier chapter of the same run is the one every part is built with, the probe too', async () => {
    const held = { charsPerToken: 2.5, calibrated: true };
    let calls = 0;
    const build = fakeBuild((task) => {
      calls += 1;
      return { budgetTokens: 400, charsPerToken: 3, budget: { charsPerToken: 3 + calls, calibrated: false }, parts: task.payload ? ledgerBuilt() : [] };
    });
    const result = await startRun({ check: continuity, build, request: fakeRequest(() => answer('EI HAVAINTOJA')), measure: held }).done;
    expect(build.mock.calls.every(call => call[1] === held || (call[1] && call[1].charsPerToken === 4))).toBe(true);
    expect(build.mock.calls[0][1]).toBe(held);
    // The run hands on the measurement its own plan was counted with
    expect(result.measure).toEqual({ charsPerToken: 4, calibrated: false });
    // Without a held one the run's own is reported for the next chapter
    const first = await startRun({ check: continuity, build: fakeBuild(() => ({ budgetTokens: 400, charsPerToken: 3, budget: { charsPerToken: 3, calibrated: true }, parts: ledgerBuilt() })), request: fakeRequest(() => answer('EI HAVAINTOJA')) }).done;
    expect(first.measure).toEqual({ charsPerToken: 3, calibrated: true });
  });

  test('the model wrote the two passages under each other\'s names: an entry\'s line counts as background for the swap', async () => {
    const result = await run([
      'LAINAUS: kaatui vasemman kätensä varaan',
      'VERTAA: Hänen oikea ranteensa oli sidottu Annan huiviin.',
      'LÄHDE: K2',
      'HUOMIO: Ranne on eri.'
    ].join('\n')).done;
    expect(result.drafts[0]).toMatchObject({ located: true, quote: 'Hänen oikea ranteensa oli sidottu Annan huiviin.' });
    expect(result.drafts[0].ref).toMatchObject({ kind: 'ledger', id: 'e-wrist', quote: 'kaatui vasemman kätensä varaan' });
  });

  // -------------------------------------------------------------------------
  // Fix round 2 of stage P5 (A-01, A-02)
  // -------------------------------------------------------------------------

  test('deniesItself: the shapes the verifier of round 1 and the round\'s own first run still saw as cards', () => {
    // Verification of round 1 (29 Nov 2026): three rows in two runs of three. The ids are as the model wrote them
    for (const note of [
      'Tekstissä pöytä on katettu kahdelle, mutta kolmas kuppi otetaan vasta myöhemmin; tämä ei kuitenkaan ole ristiriita K11:n kanssa. Tarkennus: K11 koskee aiempaa hetkeä, ei tätä kohtausta.',
      'Tekstissä ranne on nyrjähtänyt ja tukisiteessä, aiemmin turvoksissa ja sidottu huivilla; ei ristiriitaa, tila on edennyt.',
      'Marketta sanoo, että hänen olisi pitänyt hakea kirjeet itse jo kuusi vuotta sitten, mikä viittaa siihen, ettei hän ole käynyt saaressa kuuteen vuoteen; tämä ei ole suoraan ristiriidassa sen kanssa, ettei hän ole kävellyt satamaan huhtikuun jälkeen.'
    ]) {
      expect(deniesItself({ note })).toBe(true);
    }
    // The round's own run on the clean chapter: twelve rows, six of them cards before the fix. Five say that
    // the two agree, in words no rule had: the note ends with "täsmää", or with "eikä ristiriitaista"
    for (const note of [
      'Kirjeiden määrä täsmää.',
      'Ikä täsmää.',
      'Lupaus täsmää.',
      'Ruudullinen kangas repussa täsmää.',
      'Avain siirtyy Annalta Marketalle, mikä on odotettua eikä ristiriitaista.',
      // The other rows of that answer, which the rule of round 1 took already
      'Tiistaina Pekka ajoi itse punaista lava-autoaan Myllytielle, mutta tekstin mukaan Anna ajoi sen sinne torstaina. Tämä ei ole ristiriita, koska kyse on eri päivästä.',
      'Eri kello ja eri hetki (luku 2 vs. luku 4), ei ristiriitaa.',
      'Matkan pituus merellä ei ole ristiriidassa keston kanssa.',
      'Lupaus taskukellosta täyttyy, ei ristiriitaa.',
      // The same forms in the plural, and the contract's own word at the end of a note
      'Päivät täsmäävät.',
      'Tiedot ovat yhtäpitävät.'
    ]) {
      expect(deniesItself({ note })).toBe(true);
    }
    // What the forms must not take: a denial that turns, a note that says what does not agree, a claim after
    // or before the verdict, and a doubt that is no verdict (the second look decides those)
    for (const note of [
      'Tekstissä ei mainita Riston terveisiä Marketalle, vaikka Pekan olisi pitänyt ne välittää. Tämä ei ole suora ristiriita, mutta huomionarvoinen puute.',
      'Ikä ei täsmää.',
      'Päivä täsmää, mutta kellonaika ei täsmää.',
      'Kirjeiden määrä ei kuitenkaan täsmää.',
      'Ikä on ristiriidassa K3:n kanssa. Silmien väri täsmää.',
      // "täsmää" closes a note that said something else first, or limits what agrees
      'Ikä on eri kuin luvussa 1. Silmien väri täsmää.',
      'Tekstissä ikä on 69, kirjauksessa 71; vain syntymäkuukausi täsmää.',
      'Tekstissä ikä on 69 ja kirjauksessa 71, vain kuukausi täsmää.',
      'Silmien väri ei ole yhtäpitävä.',
      'Tekstissä kirjeitä on 18; ei ristiriitaa, jos osa on jäänyt saareen.',
      'Tekstissä kirjeitä on 18; ei ristiriitaa, mutta määrä on eri kuin kirjauksessa.',
      'Määrä ei ole ristiriita K3:n kanssa. Tarkennus: ikä sen sijaan on ristiriidassa K1:n kanssa.',
      'Määrä ei ole ristiriita K3:n kanssa. Tarkennus: K3 kertoo kirjeistä, mutta ikä on väärä.',
      'Tämä ei ole ristiriidassa sen kanssa, että Anna tiesi, mutta päivä on väärä.',
      'Kirjeitä on kahdeksantoista eikä kaksikymmentäkolme.',
      'Aiemmin Risto katsoi järjestyksessä veneen kylkiä, rannetta ja reppua; tässä katseiden järjestys ja katsoja ovat toiset, mutta kyse on eri henkilöstä ja hetkestä, joten tarkista tulkinta.',
      'Salaisuus paljastetaan nyt, vaikka sen piti pysyä salassa lokakuuhun asti. Tämä on ristiriita: tekstissä Anna saa tietää myynnistä torstai-iltana, kun taas K22:n mukaan asian piti pysyä salassa lokakuuhun asti.'
    ]) {
      expect(deniesItself({ note })).toBe(false);
    }
  });

  describe('the second look of the quick run', () => {
    const THREE = [
      'LAINAUS: Hänen oikea ranteensa oli sidottu Annan huiviin.',
      'VERTAA: kaatui vasemman kätensä varaan',
      'LÄHDE: K2',
      'HUOMIO: Sidottu ranne on oikea, K2:n mukaan loukkaantunut ranne oli vasen.',
      '',
      'LAINAUS: Torstai-iltana Pekka istui Marketan keittiössä.',
      'VERTAA: Saat veneen kahdeksaksi',
      'LÄHDE: K5',
      'HUOMIO: Pekka on illalla keittiössä, vaikka vene luvattiin kahdeksaksi. Tämä on ristiriita.',
      '',
      'LAINAUS: – Kahdeksantoista kirjettä, Pekka sanoi',
      'VERTAA: Niitä oli kaksikymmentäkolme',
      'LÄHDE: K3, K4',
      'HUOMIO: Kirjeitä oli kaksikymmentäkolme.'
    ].join('\n');
    const SECOND = '1: sama ranne, eri puoli RISTIRIITA\n2: eri hetki, aamun lupaus ja illan keittiö EI RISTIRIITAA\n3: sama nippu, eri määrä RISTIRIITA';
    const twice = (second, first = THREE) => fakeRequest([answer(first), typeof second === 'string' ? answer(second) : second]);

    test('the task lists every row with its passage, the entry as it was sent without its short id, and the claim', () => {
      const sources = ledgerSources({ parts: ledgerBuilt() });
      const drafts = [
        // An entry of Jatkuvuuskirja, and a second one the note named; the stored passage has a tag and a note
        {
          quote: 'Hänen <u>oikea</u> ranteensa[TODO: tarkista] oli sidottu\nAnnan huiviin.',
          note: 'Sidottu ranne on oikea, kirjauksen (Luku 3 · Tapahtuma · Pekka Aaltonen) mukaan vasen.',
          ref: { kind: 'ledger', id: 'e-wrist', chapterId: 'l3', label: 'Luku 3: Vene', quote: 'kaatui vasemman kätensä varaan', located: true, also: [{ id: 'e-key', chapterId: 'l2', label: 'Luku 2', quote: '', located: false }] }
        },
        // A summary or a Tarinakansio entry: its name and the passage
        { quote: 'Marketta katsoi häntä sinisillä silmillään.', note: 'Väärä väri.', ref: { kind: 'codex', id: 'liisa', label: 'Liisa Koskela', quote: 'Siniset silmät.', located: true } },
        // No source at all, and an entry that is no longer among those sent
        { quote: 'otti avaimen rintataskustaan', note: '', ref: { kind: null, id: null, label: '', quote: '', located: false } },
        { quote: 'Montako niitä oli?', note: 'Määrä.', ref: { kind: 'ledger', id: 'gone', chapterId: 'l1', label: 'Luku 1: Avain', quote: 'vanha lainaus', located: false } }
      ];
      const task = confirmTask(drafts, sources);
      expect(task).toMatchObject({ id: 'review', payloadTag: 'teksti', payloadLabel: 'tarkistettava teksti', parts: [] });
      expect(task.answerTokens).toBe(REVIEW.CONFIRM_ANSWER_TOKENS + REVIEW.QUIET_REASONING_TOKENS);
      expect(task.role).toContain('kustannustoimittaja');
      // The two words of the answer, and the rule that a doubt stays with the author
      expect(task.rules.join('\n')).toContain('rivin lopuksi joko RISTIRIITA tai EI RISTIRIITAA');
      expect(task.rules.join('\n')).toContain('Jos et ole varma, vastaa RISTIRIITA');
      // The two middle rules are the ones that were measured on the test book (fix report of stage P5, round 2):
      // a change of their wording is a change of what the second look takes back
      expect(task.rules).toHaveLength(5);
      expect(task.rules[1]).toMatch(/^- RISTIRIITA: Teksti ja Aiemmin puhuvat samasta asiasta eivätkä voi molemmat olla totta\. /);
      expect(task.rules[1]).toContain('joku puhuu menneestä toisin kuin se on aiemmin kerrottu');
      expect(task.rules[2]).toMatch(/^- EI RISTIRIITAA: Teksti ja Aiemmin puhuvat eri asioista \(eri tapahtuma, eri päivä, eri kello, toinen matkasta ja toinen ajasta\)/);
      expect(task.rules[2]).toContain('<teksti> itse näyttää, että tilanne muuttuu vasta tässä kohtauksessa (asia kerrotaan nyt, esine annetaan nyt, lupaus täytetään nyt)');
      expect(task.instruction).toBe([
        'Ratkaise nämä epäilyt.',
        [
          '1',
          'Teksti: Hänen oikea ranteensa oli sidottu Annan huiviin.',
          'Aiemmin: Luku 3 | Tapahtuma | Pekka Aaltonen | Pekka loukkaa vasemman ranteensa. | ”kaatui vasemman kätensä varaan”',
          'Aiemmin: Luku 2 | Tila | Anna Virta | Avain on Annan kaulassa. | –',
          'Väite: Sidottu ranne on oikea, kirjauksen (Luku 3 · Tapahtuma · Pekka Aaltonen) mukaan vasen.'
        ].join('\n'),
        '2\nTeksti: Marketta katsoi häntä sinisillä silmillään.\nAiemmin: Liisa Koskela: Siniset silmät.\nVäite: Väärä väri.',
        '3\nTeksti: otti avaimen rintataskustaan\nAiemmin: –\nVäite: –',
        '4\nTeksti: Montako niitä oli?\nAiemmin: Luku 1: Avain: vanha lainaus\nVäite: Määrä.'
      ].join('\n\n'));
      // No short id of the first request, no tag and no note of the stored text
      expect(task.instruction).not.toMatch(/K\d/);
      expect(task.instruction).not.toContain('<u>');
      expect(task.instruction).not.toContain('TODO');
      expect(confirmTask([], sources).instruction).toBe('Ratkaise nämä epäilyt.');
      expect(confirmTask(null, null).instruction).toBe('Ratkaise nämä epäilyt.');
    });

    test('the answer is read row by row: the words a row ends with decide, and only the whole EI RISTIRIITAA takes a row away', () => {
      expect(parseVerdicts('1: RISTIRIITA\n2: EI RISTIRIITAA\n3: RISTIRIITA', 3)).toEqual(['yes', 'no', 'yes']);
      // A reason, then the verdict; an ordinary "ei" inside the reason decides nothing
      expect(parseVerdicts([
        '1: Ranne vaihtuu oikeaksi, aiemmin vasen RISTIRIITA',
        '2: Lähtö maanantaina, lupaus torstaista eri asia EI RISTIRIITAA',
        '5: Anna tietää nyt, aiemmin ei tiennyt RISTIRIITA',
        '9: Yksi keppi ja kepit voivat tarkoittaa samaa, ei ristiriitaa'
      ].join('\n'), 9)).toEqual(['yes', 'no', null, null, 'yes', null, null, null, 'no']);
      // Seen in the app with the two words RISTIRIITA and EI (29 Nov 2026): the reason names the contradiction
      // and the row ends in a bare EI, "no, these cannot both be true". The row was the book's clearest
      // contradiction. A bare EI therefore decides nothing, and the row stays
      expect(parseVerdicts('1: Ranne vaihtuu oikeaksi, vaikka aiemmin vasen EI\n2: EI\n3: ei', 3)).toEqual([null, null, null]);
      // Other marks and spellings; the verdict in capitals when something follows it
      expect(parseVerdicts('**1**: ei sama asia – EI RISTIRIITAA.\n2) Ristiriita\n3. RISTIRIITA (päivä on toinen)\n- 4: ei ristiriitaa\n5: EI RISTIRIITAA (eri kello)\n6: ikä eri – **RISTIRIITA**', 6))
        .toEqual(['no', 'yes', 'yes', 'no', 'no', 'yes']);
      // A reason on the next line, and a summary under the last row that is not that row's answer
      expect(parseVerdicts('1:\nikä on eri\nRISTIRIITA\n2: sama määrä RISTIRIITA\n\nYhteensä kaksi kohtaa, muissa ei ristiriitaa', 2)).toEqual(['yes', 'yes']);
      // Nothing readable, a number that was not asked, a number answered twice (the first stands), reasoning
      expect(parseVerdicts('1: vaikea sanoa\n7: EI RISTIRIITAA\n2: EI RISTIRIITAA\n2: RISTIRIITA', 3)).toEqual([null, 'no', null]);
      expect(parseVerdicts('<think>1: EI RISTIRIITAA</think>\n1: RISTIRIITA', 1)).toEqual(['yes']);
      expect(parseVerdicts('EI HAVAINTOJA', 2)).toEqual([null, null]);
      expect(parseVerdicts('', 2)).toEqual([null, null]);
      expect(parseVerdicts(null, 0)).toEqual([]);
      // An English project
      expect(parseVerdicts('1: same person, another age CONTRADICTION\n2: different days NO CONTRADICTION\n3: NO', 3)).toEqual(['yes', 'no', null]);
    });

    test('the rows that are left are asked of the model once more; a row it does not stand behind is no card', async () => {
      const request = twice(SECOND);
      const build = fakeBuild({ parts: ledgerBuilt() });
      const result = await run('', { request, build }).done;

      expect(request).toHaveBeenCalledTimes(2);
      const [first, second] = request.mock.calls.map(call => call[0]);
      // The second request: without reasoning, short, under the run's id, and named in the usage log
      expect(second).toMatchObject({ thinking: 'off', temperature: 0, maxTokens: REVIEW.CONFIRM_ANSWER_TOKENS + REVIEW.QUIET_REASONING_TOKENS });
      // aside: the run does not depend on this request (ruling K-2: its failure is not the run's outcome in the usage log)
      expect(second.meta).toEqual({ action: 'review', actionLabel: 'Tarkistus: Jatkuvuus (varmistus)', instruction: '', chapterId: 'c1', runId: first.meta.runId, aside: true });
      expect(first.meta.aside).toBeUndefined();
      // It carries the same text and the three rows, and none of the first request's rules or ids
      expect(payloadOf(second)).toBe(payloadOf(first));
      expect(second.system).toContain('Toinen lukija on merkinnyt');
      expect(second.system).not.toContain('Käy taustatiedot läpi kerran.');
      const asked = second.messages[0].content;
      expect(asked).toContain('1\nTeksti: Hänen oikea ranteensa oli sidottu Annan huiviin.\nAiemmin: Luku 3 | Tapahtuma | Pekka Aaltonen | Pekka loukkaa vasemman ranteensa. | ”kaatui vasemman kätensä varaan”\nVäite: Sidottu ranne on oikea, kirjauksen (Luku 3 · Tapahtuma · Pekka Aaltonen) mukaan loukkaantunut ranne oli vasen.');
      expect(asked).toContain('3\nTeksti: – Kahdeksantoista kirjettä, Pekka sanoi\nAiemmin: Luku 3 | Fakta | Kirjeet | Kirjeitä on 23. | ”Niitä oli kaksikymmentäkolme”\nAiemmin: Luku 2 | Tila | Anna Virta | Avain on Annan kaulassa. | –\nVäite: Kirjeitä oli kaksikymmentäkolme.');
      expect(asked).not.toMatch(/K\d/);
      // Built by the same builder as the batch, with no part of the book asked for
      const confirmBuild = build.mock.calls[build.mock.calls.length - 1][0];
      expect(confirmBuild).toMatchObject({ id: 'review', parts: [], payload: PALUU });

      expect(result.outcome).toBe('ok');
      expect(result.drafts.map(draft => draft.ref.id)).toEqual(['e-wrist', 'e-letters']);
      // The row that was taken back is counted with the rows that deny themselves, and can be read with them
      expect(result).toMatchObject({ denied: 1, withdrawn: 1, unlocated: 0 });
      expect(result.deniedRows).toEqual([{
        quote: 'Torstai-iltana Pekka istui Marketan keittiössä.',
        note: 'Pekka on illalla keittiössä, vaikka vene luvattiin kahdeksaksi. Tämä on ristiriita.',
        second: true
      }]);
    });

    test('a chapter whose every row is taken back reads as one without findings; the rows of both kinds are counted', async () => {
      const first = `${THREE}\n\nLAINAUS: Marketta katsoi häntä sinisillä silmillään.\nLÄHDE: K1\nHUOMIO: Eri valo, ei ristiriitaa.`;
      const result = await run('', { request: twice('1: EI RISTIRIITAA\n2: EI RISTIRIITAA\n3: EI RISTIRIITAA', first) }).done;
      expect(result).toMatchObject({ outcome: 'ok', drafts: [], denied: 4, withdrawn: 3, failed: [] });
      expect(result.deniedRows.map(row => row.second === true)).toEqual([false, true, true, true]);
    });

    // Ruling K-2 at the close of stage P5: the run counts the rows that were to be asked again and could not be
    // (`unasked`), so that the tab can say that they are shown as the model first listed them
    test('only a plain EI RISTIRIITAA takes a row away: an answer that cannot be read, fails or is refused leaves the rows as they were, and the run says so', async () => {
      const kept = async (second, unasked) => {
        const request = twice(second);
        const result = await run('', { request }).done;
        expect(request).toHaveBeenCalledTimes(2);
        // The run is what its first answer made it: ok, with no failed part
        expect(result).toMatchObject({ outcome: 'ok', denied: 0, withdrawn: 0, deniedRows: [], failed: [], unasked });
        expect(result.drafts).toHaveLength(3);
      };
      // No readable answer about any row: none of the three was asked again in effect
      await kept('En osaa sanoa.', 3);
      await kept('', 3);
      // A bare EI is not the verdict that was asked for
      await kept('1: EI\n2: EI\n3: EI', 3);
      await kept(failure('http_502', 'Yhdyskäytävä ei vastannut (502).'), 3);
      await kept(answer('', { refused: true }), 3);
      await kept(undefined, 3);
      // One row answered: the rows without a verdict stay as they are, and they are counted with the rows that got no
      // second answer, so that the tab says it (the P11 follow-up 2, review C-08 d of stages P6–P7)
      await kept('1: vaikea sanoa\n2: ehkä\n3: RISTIRIITA', 2);
      // A row the answer leaves out stays and is counted; the others are decided
      const some = await run('', { request: twice('2: EI RISTIRIITAA') }).done;
      expect(some.drafts.map(draft => draft.ref.id)).toEqual(['e-wrist', 'e-letters']);
      expect(some.unasked).toBe(2);
      // An answer that was read: nothing is unasked
      expect((await run('', { request: twice(SECOND) }).done).unasked).toBe(0);
    });

    test('a second request that cannot be built is not sent, the rows stay, and the run says that they were not asked again', async () => {
      for (const state of [{ overBudget: true }, { blocked: 'noAI' }]) {
        const request = twice(SECOND);
        // The probe and the batch are built as before; the second look's own request is the one that does not fit
        const build = fakeBuild((task) => ({ parts: ledgerBuilt(), ...(task.role && task.role.includes('Toinen lukija') ? state : null) }));
        const result = await run('', { request, build }).done;
        expect(request).toHaveBeenCalledTimes(1);
        expect(result).toMatchObject({ outcome: 'ok', denied: 0, withdrawn: 0, unasked: 3 });
        expect(result.drafts).toHaveLength(3);
      }
    });

    // Ruling K-4: what Näytä kehote shows of the second request is what the request is sent with
    test('confirmRules gives the second request\'s system text as it is sent, for Näytä kehote', async () => {
      const shown = confirmRules('fi');
      expect(shown.rules).toEqual(confirmTask([], []).rules);
      expect(shown.role).toBe(confirmTask([], []).role);
      expect(shown.system.split('\n')).toEqual([shown.role, 'Kirjoita ja vastaa suomeksi.', ...shown.rules]);
      expect(confirmRules('en').system).toContain('Write and answer in English.');
      expect(confirmRules().system).toBe(shown.system);
      // The same text the run's own second request carries (the fake builder joins role, language rule and rules)
      const request = twice(SECOND);
      await run('', { request }).done;
      expect(request.mock.calls[1][0].system).toBe(shown.system);
      // Which checks ask twice: the quick continuity run only
      expect(confirms(continuity)).toBe(true);
      expect(confirms(thoroughCheck(continuity))).toBe(false);
      expect(confirms({ ...continuity, confirm: false })).toBe(false);
      expect(confirms({ id: 'filler', kind: 'model' })).toBe(false);
    });

    // Ruling K-5: the verdict a line ends with is read only when the line does not open with the other one
    test('a line that opens with one verdict and ends by quoting the other is read by the one it opens with', () => {
      expect(parseVerdicts('1: RISTIRIITA, vaikka väite sanoo EI RISTIRIITAA', 1)).toEqual(['yes']);
      expect(parseVerdicts('1: EI RISTIRIITAA, vaikka väite sanoo: RISTIRIITA', 1)).toEqual(['no']);
      expect(parseVerdicts('**1**: **RISTIRIITA** – toinen lukija kirjoitti EI RISTIRIITAA.', 1)).toEqual(['yes']);
      // The same verdict at both ends, and the usual line that ends with its verdict, read as before
      expect(parseVerdicts('1: RISTIRIITA: sama ranne, eri puoli RISTIRIITA\n2: eri päivät EI RISTIRIITAA', 2)).toEqual(['yes', 'no']);
      // A reason that begins with the word in small letters is prose, not a verdict: the end decides
      expect(parseVerdicts('1: Ristiriita näyttää ilmeiseltä, mutta päivät ovat eri EI RISTIRIITAA', 1)).toEqual(['no']);
      expect(parseVerdicts('1: ei ristiriitaa väitteessä, mutta ranne on toinen RISTIRIITA', 1)).toEqual(['yes']);
      // A bare EI at the start is still no verdict
      expect(parseVerdicts('1: EI, nämä eivät voi molemmat olla totta RISTIRIITA', 1)).toEqual(['yes']);
    });

    test('nothing is asked when no row is left, when the model found nothing, in the slower run and in a check without the mark', async () => {
      const none = fakeRequest([answer('EI HAVAINTOJA'), answer(SECOND)]);
      await run('', { request: none }).done;
      expect(none).toHaveBeenCalledTimes(1);

      const denied = fakeRequest([answer('LAINAUS: Marketta katsoi häntä\nLÄHDE: K1\nHUOMIO: Ikä täsmää.'), answer('1: RISTIRIITA')]);
      expect(await run('', { request: denied }).done).toMatchObject({ drafts: [], denied: 1, withdrawn: 0 });
      expect(denied).toHaveBeenCalledTimes(1);

      const slow = twice(SECOND);
      const thorough = await run('', { check: thoroughCheck(continuity), request: slow }).done;
      expect(slow).toHaveBeenCalledTimes(1);
      expect(thorough.drafts).toHaveLength(3);

      const plain = twice(SECOND);
      const unmarked = await run('', { check: { ...continuity, confirm: false }, request: plain }).done;
      expect(plain).toHaveBeenCalledTimes(1);
      expect(unmarked.drafts).toHaveLength(3);

      // Another kind of check never asks twice
      const other = fakeRequest([answer('LAINAUS: Hänen oikea ranteensa oli sidottu Annan huiviin.\nHUOMIO: Pitkä virke.'), answer('1: EI RISTIRIITAA')]);
      expect((await startRun({ text: PALUU, build: fakeBuild(), request: other }).done).drafts).toHaveLength(1);
      expect(other).toHaveBeenCalledTimes(1);
    });

    test('Pysäytä during the second look stops the run; the part is not counted as read', async () => {
      let handle = null;
      const request = jest.fn((options) => {
        const index = request.mock.calls.length - 1;
        // The first answer was cut at its limit and holds a row that denies itself: neither is counted for a
        // part that was not read to its end
        if (index === 0) return { result: Promise.resolve(answer(`${THREE}\n\nLAINAUS: Marketta katsoi häntä\nLÄHDE: K1\nHUOMIO: Ikä täsmää.`, { truncated: true })), cancel: jest.fn() };
        // The second look is open when the author presses Pysäytä
        let resolve;
        const result = new Promise((done) => {
          resolve = done;
        });
        setTimeout(() => handle.cancel(), 0);
        return { result, cancel: jest.fn(() => resolve(answer('', { cancelled: true }))) };
      });
      handle = run('', { request });
      const result = await handle.done;
      expect(request).toHaveBeenCalledTimes(2);
      expect(result).toMatchObject({ outcome: 'stopped', drafts: [], covered: [], denied: 0, deniedRows: [], withdrawn: 0, failed: [], message: null });
    });

    test('each part of a long chapter gets its own second look, counted by the run\'s one measurement', async () => {
      const held = { charsPerToken: 2.5, calibrated: true };
      const row = (quote) => `LAINAUS: ${quote}\nLÄHDE: K1\nHUOMIO: Silmät olivat harmaat.`;
      const quotes = ['Hän vain katsoi merta.', 'Aika tuntui pysähtyvän.', 'Åke-setä oli tavallaan hiljaa.'];
      const request = fakeRequest((options) => {
        if (options.meta.actionLabel.endsWith('(varmistus)')) return answer(payloadOf(options) === PARAGRAPHS[1] ? '1: eri asia EI RISTIRIITAA' : '1: sama asia RISTIRIITA');
        return answer(row(quotes[PARAGRAPHS.indexOf(payloadOf(options))]));
      });
      const build = fakeBuild(() => ({ ...TIGHT, parts: ledgerBuilt() }));
      const result = await startRun({ check: continuity, build, request, measure: held }).done;
      expect(request.mock.calls.map(call => call[0].meta.actionLabel)).toEqual([
        'Tarkistus: Jatkuvuus', 'Tarkistus: Jatkuvuus (varmistus)', 'Tarkistus: Jatkuvuus', 'Tarkistus: Jatkuvuus (varmistus)',
        'Tarkistus: Jatkuvuus', 'Tarkistus: Jatkuvuus (varmistus)'
      ]);
      // Never two requests open at once
      expect(request.state.mostOpen).toBe(1);
      expect(build.mock.calls.every(call => call[1] === held)).toBe(true);
      expect(result).toMatchObject({ outcome: 'ok', batches: 3, done: 3, denied: 1, withdrawn: 1 });
      expect(result.drafts.map(draft => draft.quote)).toEqual([quotes[0], quotes[2]]);
      expect(result.covered).toHaveLength(3);
    });
  });
});

// Long-manuscript stage P6: the app waits for Voikko's base forms before a run plans its requests (params.prepare)
describe('prepare: awaited before the plan is made (stage P6)', () => {
  test('nothing is built or sent before prepare has ended, and then the run is the run it always was', async () => {
    let release;
    const prepare = jest.fn(() => new Promise((resolve) => { release = resolve; }));
    const build = fakeBuild();
    const request = fakeRequest([answer('EI HAVAINTOJA')]);
    const progress = jest.fn();
    const handle = startRun({ text: 'Aamu oli jotenkin harmaa.', build, request, prepare, onProgress: progress });
    await Promise.resolve();
    await Promise.resolve();
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(build).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(progress).not.toHaveBeenCalled();
    release(true);
    const result = await handle.done;
    expect(result).toMatchObject({ outcome: 'ok', batches: 1, done: 1 });
    expect(request).toHaveBeenCalledTimes(1);
    expect(progress).toHaveBeenCalledWith({ batch: 0, batches: 1, found: 0 });
  });

  test('a prepare that ends with false, rejects or throws is not the run\'s failure; Pysäytä during it sends nothing', async () => {
    for (const prepare of [() => false, () => Promise.resolve(false), () => Promise.reject(new Error('Voikko kaatui')), () => { throw new Error('rikki'); }, () => null]) {
      const request = fakeRequest([answer('EI HAVAINTOJA')]);
      const result = await startRun({ text: 'Aamu oli jotenkin harmaa.', build: fakeBuild(), request, prepare }).done;
      expect(result.outcome).toBe('ok');
      expect(request).toHaveBeenCalledTimes(1);
    }
    let release;
    const request = fakeRequest([answer('EI HAVAINTOJA')]);
    const handle = startRun({ text: 'Aamu oli jotenkin harmaa.', build: fakeBuild(), request, prepare: () => new Promise((resolve) => { release = resolve; }) });
    handle.cancel();
    release(true);
    expect((await handle.done).outcome).toBe('stopped');
    expect(request).not.toHaveBeenCalled();
  });

  test('without prepare the plan is made in the call itself, as before', () => {
    const progress = jest.fn();
    startRun({ text: 'Aamu oli jotenkin harmaa.', build: fakeBuild(), request: fakeRequest([answer('EI HAVAINTOJA')]), onProgress: progress });
    expect(progress).toHaveBeenCalledWith({ batch: 0, batches: 1, found: 0 });
  });
});

// The P11 follow-up 1: an answer that came but was not in the asked format says so on its usage row
describe('an unreadable answer is marked on its usage row (markUnusable)', () => {
  test('runReview tells of an unparsed answer, never of a readable one or of EI HAVAINTOJA', async () => {
    const marks = [];
    const markUnusable = (given, reason) => marks.push([given.logId, reason]);
    const text = 'Hän vain katsoi merta.';
    const unreadable = await startRun({ text, request: fakeRequest([answer('Tässä on vapaata pohdintaa ilman yhtään kenttää.', { logId: 'log-u' })]), markUnusable }).done;
    expect(unreadable.failed.map(row => row.reason)).toEqual(['unparsed']);
    expect(marks).toEqual([['log-u', 'unreadable']]);
    await startRun({ text, request: fakeRequest([answer('LAINAUS: Hän vain katsoi merta.\nHUOMIO: Vain on täytesana.\nEHDOTUS: Hän katsoi merta.')]), markUnusable }).done;
    await startRun({ text, request: fakeRequest([answer('EI HAVAINTOJA')]), markUnusable }).done;
    // A run without the hook works as before
    expect((await startRun({ text, request: fakeRequest([answer('Vapaata tekstiä.')]) }).done).failed[0].reason).toBe('unparsed');
    expect(marks).toHaveLength(1);
  });
});

// The verifier of stage P5, note 6: a token that only looks like a sent id was replaced (`Huone K1`, `k12`)
describe('nameEntries leaves the manuscript\'s own tokens alone (the P11 follow-up 1)', () => {
  const sources = [
    { key: 'K1', name: 'Luku 1 · Tila · Anna Virta', label: 'Luku 1' },
    { key: 'K12', name: 'Luku 2 · Fakta · kirjeet', label: 'Luku 2' }
  ];
  test('a token after a word with a capital is part of a name; a small k is a word; an id in brackets or with its case is an id', () => {
    const manuscript = 'Huone K1 oli lukossa. Talo K12 seisoi tyhjänä.';
    // An id alone in its brackets takes the name inside them (the final review, S3-F13)
    expect(nameEntries('Huone K1 oli lukossa (K12).', sources, manuscript)).toBe('Huone K1 oli lukossa (Luku 2 · Fakta · kirjeet).');
    expect(nameEntries('Talo K12 ja K1 ovat eri asioita.', sources, manuscript)).toBe('Talo K12 ja kirjaus (Luku 1 · Tila · Anna Virta) ovat eri asioita.');
    expect(nameEntries('huone k12 oli tyhjä, ja k1:n ovi auki.', sources)).toBe('huone k12 oli tyhjä, ja k1:n ovi auki.');
    // Inside a sentence a word with a capital before the token makes a name, written in the manuscript or not
    expect(nameEntries('Lähtöaika ei sovi, ja Huone K1 on mainittu eri tavalla.', sources)).toBe('Lähtöaika ei sovi, ja Huone K1 on mainittu eri tavalla.');
    // Kirjaus before the id is the word the replacement would write: still an id
    expect(nameEntries('Kirjauksen K12 mukaan kirjeitä on 23.', sources)).toBe('Kirjauksen (Luku 2 · Fakta · kirjeet) mukaan kirjeitä on 23.');
    expect(nameEntries('Tämä on ristiriidassa K12:n kanssa.', sources)).toBe('Tämä on ristiriidassa kirjauksen (Luku 2 · Fakta · kirjeet) kanssa.');
  });

  // Fix round 1, review C-02: the guard read the first word of a note or a sentence as part of a name
  test('the word that opens the note or a sentence is the sentence\'s own: the id after it is an id', () => {
    expect(nameEntries('Ristiriidassa K12:n kanssa.', sources)).toBe('Ristiriidassa kirjauksen (Luku 2 · Fakta · kirjeet) kanssa.');
    expect(nameEntries('Vertaa K1.', sources)).toBe('Vertaa kirjaus (Luku 1 · Tila · Anna Virta).');
    expect(nameEntries('Kuten K1 kertoo, se on puinen.', sources)).toBe('Kuten kirjaus (Luku 1 · Tila · Anna Virta) kertoo, se on puinen.');
    expect(nameEntries('Avain on väärin. Myös K12 kertoo toisin!  Vertaa K1:een.', sources))
      .toBe('Avain on väärin. Myös kirjaus (Luku 2 · Fakta · kirjeet) kertoo toisin!  Vertaa kirjaukseen (Luku 1 · Tila · Anna Virta).');
    // A name written so in the manuscript or in a sent entry stays a name at the start of a sentence too
    expect(nameEntries('Huone K1 on lukossa.', sources, 'Hän avasi oven. Huone K1 oli kylmä.')).toBe('Huone K1 on lukossa.');
    expect(nameEntries('Huone K1 on lukossa.', [{ ...sources[0], quote: 'Huone K1 oli lukossa' }, sources[1]])).toBe('Huone K1 on lukossa.');
    expect(nameEntries('Huone K1 on lukossa.', sources, 'Huone K12 oli kylmä.')).toBe('Huone kirjaus (Luku 1 · Tila · Anna Virta) on lukossa.');
  });

  // The lead's close of the P11 follow-up 1, verifier's N-1: a clause opens after a colon, a semicolon, a bracket and
  // a stop with a closing quote; a postposition after the token reads it as an id; Ks. ends no sentence
  test('a word that opens a clause is the clause\'s own, a postposition makes an id, an abbreviation ends no sentence', () => {
    expect(nameEntries('Ristiriita: Vertaa K1.', sources)).toBe('Ristiriita: Vertaa kirjaus (Luku 1 · Tila · Anna Virta).');
    expect(nameEntries('Määrä ei täsmää; Vertaa K12:een.', sources)).toBe('Määrä ei täsmää; Vertaa kirjaukseen (Luku 2 · Fakta · kirjeet).');
    expect(nameEntries('(Vertaa K1.)', sources)).toBe('(Vertaa kirjaus (Luku 1 · Tila · Anna Virta).)');
    expect(nameEntries('Anna lähti.” Vertaa K12.', sources)).toBe('Anna lähti.” Vertaa kirjaus (Luku 2 · Fakta · kirjeet).');
    expect(nameEntries('Ei sovi, sillä Pekan K12 mukaan kirjeitä on 23.', sources)).toBe('Ei sovi, sillä Pekan kirjauksen (Luku 2 · Fakta · kirjeet) mukaan kirjeitä on 23.');
    // The word that replaces an id is capitalised only where a sentence begins
    expect(nameEntries('(K12 mukaan kirjeitä on 23.)', sources)).toBe('(kirjauksen (Luku 2 · Fakta · kirjeet) mukaan kirjeitä on 23.)');
    expect(nameEntries('Ks. K12:n kanssa.', sources)).toBe('Ks. kirjauksen (Luku 2 · Fakta · kirjeet) kanssa.');
    // A name of the manuscript stays a name after a colon too, and inside a sentence without a postposition
    expect(nameEntries('Paikka: Huone K1 on lukossa.', sources, 'Huone K1 oli kylmä.')).toBe('Paikka: Huone K1 on lukossa.');
    expect(nameEntries('Ovi on auki, ja Huone K1 on lukossa.', sources)).toBe('Ovi on auki, ja Huone K1 on lukossa.');
  });
});

// Fix round 1, review A-01: the card compared an entry the note named only by a token it left as words
describe('ledgerReference takes from the note only what the note rule reads as an id', () => {
  const sources = [
    { key: 'K1', id: 'e-truck', chapterId: 'c1', label: 'Luku 1: Avain', name: 'Luku 1 · Tapahtuma · Pekka Aaltonen', quote: 'Pekka ajoi punaisen lava-autonsa', located: true },
    { key: 'K6', id: 'e-island', chapterId: 'c1', label: 'Luku 1: Avain', name: 'Luku 1 · Fakta · Varissaari', quote: 'Lautta lähtee kuudelta', located: true }
  ];
  test('Huone K1 inside the note is no source; K6 is the only compared entry', () => {
    const finding = { source: 'K6', note: 'Lähtöaika ei sovi K6:n matkaan, ja Huone K1 on mainittu eri tavalla.' };
    const ref = ledgerReference(finding, sources);
    expect(ref).toMatchObject({ kind: 'ledger', id: 'e-island' });
    expect(ref.also).toBeUndefined();
    expect(nameEntries(finding.note, sources)).toBe('Lähtöaika ei sovi kirjauksen (Luku 1 · Fakta · Varissaari) matkaan, ja Huone K1 on mainittu eri tavalla.');
  });

  test('a small k and a name of the manuscript are no source; an id the note names is', () => {
    expect(ledgerReference({ source: 'K6', note: 'k1 oli väärin.' }, sources).also).toBeUndefined();
    expect(ledgerReference({ source: 'K6', note: 'Huone K1 oli väärin.' }, sources, 'Huone K1 oli kylmä.').also).toBeUndefined();
    expect(ledgerReference({ source: 'K6', note: 'Ristiriidassa K1:n kanssa.' }, sources).also).toEqual([
      { id: 'e-truck', chapterId: 'c1', label: 'Luku 1: Avain', quote: 'Pekka ajoi punaisen lava-autonsa', located: true }
    ]);
    // LÄHDE is a field of ids: there a small k is read as before
    expect(ledgerReference({ source: 'k1' }, sources)).toMatchObject({ id: 'e-truck' });
  });
});

// Review A-13 of stage P5 (fourteen cards from a prompt that says twelve) and the verifier's note 2 (a clean chapter's
// quick run listed at least 25 rows and read as cut)
describe('no more cards than the prompt asks for (the P11 follow-up 1)', () => {
  const words = Array.from({ length: 20 }, (_unused, i) => `sana${i}`);
  const TEXT = `${words.join(' ')}.`;
  const rows = (n) => Array.from({ length: n }, (_unused, i) => `LAINAUS: ${words[i]}\nHUOMIO: Kohta ${i + 1}.\nEHDOTUS: -`).join('\n\n');

  test('an answer of fourteen rows gives the first twelve cards', async () => {
    const result = await startRun({ check: check('cliche'), text: TEXT, request: fakeRequest([answer(rows(14))]) }).done;
    expect(result.outcome).toBe('ok');
    expect(result.drafts.map(draft => draft.note)).toEqual(Array.from({ length: 12 }, (_unused, i) => `Kohta ${i + 1}.`));
  });

  test('an answer cut after it listed the asked twelve is a read part; one cut before them is not', async () => {
    const long = await startRun({ check: check('cliche'), text: TEXT, request: fakeRequest([answer(`${rows(13)}\n\nLAINAUS: sana1`, { truncated: true, stopReason: 'max_tokens' })]) }).done;
    expect(long.outcome).toBe('ok');
    expect(long.failed).toEqual([]);
    expect(long.drafts).toHaveLength(12);
    const short = await startRun({ check: check('cliche'), text: TEXT, request: fakeRequest([answer(`${rows(2)}\n\nLAINAUS: sana5`, { truncated: true, stopReason: 'max_tokens' })]) }).done;
    expect(short.outcome).toBe('partial');
    expect(short.failed.map(row => row.reason)).toEqual(['max-tokens']);
    expect(short.drafts).toHaveLength(2);
  });
});
