/**
 * Jatkuvuuskirja: the continuity ledger of a book (chapter.ledger)
 *
 * A chapter holds a list of entries (kirjaukset): what happens in it and what
 * is true after it. An entry has a kind (Tapahtuma, Tila, Fakta, Aika, Lupaus),
 * who or what it is about, one sentence, and the exact words of the chapter it
 * rests on. A model may propose entries (ledgerPass.js) and the author makes
 * them by hand; nothing counts anywhere until the author has confirmed it.
 *
 * The quote is the anchor. The stored offsets say where it stands in the
 * chapter's text; they follow every change of that text in the project
 * setter's one pass (followEdits in src/editor/annotationMapping.js calls
 * reanchorLedger with the mapped place and the parts the change wrote). An
 * entry whose passage was changed or deleted loses its place, keeps its
 * status and is shown as "Lähde muuttunut", also when the same words stand
 * elsewhere in the chapter: that is another passage. It remembers where its
 * passage stood (wasFrom, wasTo: optional, carried through later changes
 * like a place), and it has a place again only when an undo or a redo puts
 * its text back, when a change writes at the remembered place and the words
 * stand there again (the missing letter, a typed word deleted), when one
 * change writes the whole quote in one piece (a cut and a paste, a passage
 * moved), or when the author gives it one in Muokkaa. Words completed by
 * typing somewhere else are never its passage.
 *
 * Who an entry is about is the name as it was written. The link to a
 * Tarinakansio entry (subjectId) comes only from the app's own name matching,
 * the same as for mentions (codex.js); a model's KUKA line is never a key,
 * and a name that matches nothing stays a plain name.
 *
 * Pure functions, no DOM; locateQuote of the text modules arrives in `deps`
 * (test/services/ledger.test.js).
 */

const { chapterNumbers, isChapterNumber } = require('../project/chapterTimes.js');
const { matchEntries } = require('./codex.js');
const { compileTerms, findTermMatches } = require('../../editor/termMatch.js');
const { lemmaIndex } = require('../language/lemmas.js');
const { plainView } = require('../../editor/plainView.js');
const { formatCount } = require('../format.fi.js');

// Stored values and what the author reads (menu spec B.14: a stored value is never shown)
const KINDS = Object.freeze(['event', 'state', 'fact', 'time', 'promise']);
const KIND_LABELS = Object.freeze({ event: 'Tapahtuma', state: 'Tila', fact: 'Fakta', time: 'Aika', promise: 'Lupaus' });
const KIND_PLURALS = Object.freeze({ event: 'Tapahtumat', state: 'Tilat', fact: 'Faktat', time: 'Ajat', promise: 'Lupaukset' });
const STATUSES = Object.freeze(['proposed', 'confirmed', 'rejected']);
const STATUS_LABELS = Object.freeze({ proposed: 'Ehdotettu', confirmed: 'Vahvistettu', rejected: 'Hylätty' });
const PROMISE_LABELS = Object.freeze({ open: 'Avoin', resolved: 'Lunastettu' });

const LEDGER = Object.freeze({
  // Stored entries per chapter: over it the oldest rejected go first, then the oldest proposals of a model
  MAX_PER_CHAPTER: 300,
  SUBJECT_MAX_CHARS: 120,
  TEXT_MAX_CHARS: 400,
  NOTE_MAX_CHARS: 400,
  // A quote the author picks by hand: longer than this is a passage, not a proof
  QUOTE_MAX_CHARS: 600,
  // How far around its place an entry's words are looked for when a mark inside them changed
  WINDOW_CHARS: 80,
  // The folded search of one entry after an update: searches per stretch of text, and stretches before they are read as one
  SEARCHES_PER_SCOPE: 6,
  SCOPES_MAX: 40,
  STATE_PER_SUBJECT: 3,
  OPEN_PROMISES: 10,
  REVIEW_CHARS: 6000,
  LINE_QUOTE_CHARS: 240
});

const TEXT = Object.freeze({
  changed: 'Lähde muuttunut',
  changedTip: 'Kohta, johon kirjaus viittaa, on muuttunut tai poistettu.',
  noQuote: 'Ei lainausta',
  noQuoteTip: 'Kirjauksella ei ole lainausta luvun tekstistä.',
  cannotConfirm: 'Lainausta ei löydy luvun tekstistä. Korjaa lainaus kohdasta Muokkaa.',
  quoteNotFound: 'Lainausta ei löydy luvun tekstistä. Tarkista se tai jätä kenttä tyhjäksi.',
  quoteTooLong: `Lainaus on liian pitkä. Enintään ${LEDGER.QUOTE_MAX_CHARS} merkkiä.`,
  textMissing: 'Kirjoita ensin kirjaus',
  reminder: 'Luku on merkitty valmiiksi, mutta sillä ei ole vahvistettuja kirjauksia.',
  untitled: 'Nimetön luku'
});

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const asText = (value) => (typeof value === 'string' ? value : '');
const textOrNull = (value) => (typeof value === 'string' && value !== '' ? value : null);
const oneLine = (value, max) => asText(value).replace(/\s+/g, ' ').trim().slice(0, max);
const isRange = (from, to) => Number.isInteger(from) && Number.isInteger(to) && from >= 0 && to > from;
// A place in a text that may be empty: where a deleted passage stood
const isPlace = (from, to) => Number.isInteger(from) && Number.isInteger(to) && from >= 0 && to >= from;

let idCounter = 0;
function nextId() {
  idCounter += 1;
  return `k-${Date.now().toString(36)}-${idCounter}`;
}

/** '1 kirjaus', '5 kirjausta', '1 200 kirjausta'. */
function entryCount(n) {
  const value = Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
  return value === 1 ? '1 kirjaus' : `${formatCount(value)} kirjausta`;
}

// ---------------------------------------------------------------------------
// Shape
// ---------------------------------------------------------------------------

// The fields every reader may trust, from whatever was given
function shaped(given, base) {
  const kind = KINDS.includes(given.kind) ? given.kind : 'fact';
  const quote = asText(given.quote);
  const located = quote !== '' && given.located !== false && isRange(given.from, given.to);
  const resolved = kind === 'promise' && given.resolved === true;
  // Where the passage of an entry without a place stood (reanchorEntry). Optional: an old file has neither field
  const { wasFrom, wasTo, ...rest } = base;
  const was = !located && quote !== '' && isPlace(given.wasFrom, given.wasTo) ? { wasFrom: given.wasFrom, wasTo: given.wasTo } : null;
  return {
    ...rest,
    ...was,
    kind,
    subject: oneLine(given.subject, LEDGER.SUBJECT_MAX_CHARS),
    subjectId: textOrNull(given.subjectId),
    text: oneLine(given.text, LEDGER.TEXT_MAX_CHARS),
    quote,
    from: located ? given.from : null,
    to: located ? given.to : null,
    located,
    resolved,
    resolvedIn: resolved ? textOrNull(given.resolvedIn) : null,
    note: asText(given.note).trim().slice(0, LEDGER.NOTE_MAX_CHARS)
  };
}

/** True when the entry names a quote that does not stand in the chapter's text: shown as Lähde muuttunut. */
function sourceChanged(entry) {
  return isRecord(entry) && asText(entry.quote) !== '' && entry.located !== true;
}

/**
 * True when the entry can be confirmed. An entry whose quote is not in the text cannot, until the
 * author fixes the quote; one without any quote is the author's own statement and can.
 */
function canConfirm(entry) {
  return isRecord(entry) && asText(entry.text).trim() !== '' && !sourceChanged(entry);
}

/**
 * A stored entry.
 * @param {{kind: string, subject?: string, subjectId?: string|null, text: string, quote?: string, from?: number,
 *   to?: number, located?: boolean, note?: string, resolved?: boolean, resolvedIn?: string|null}} fields
 * @param {{source?: 'model'|'author', status?: string, model?: string, logId?: string, now?: string, id?: string}} [meta]
 *   An author's entry is confirmed when it is made, a model's is a proposal. An entry whose quote was
 *   not found is a proposal whatever was asked.
 */
function createEntry(fields, meta) {
  const given = isRecord(fields) ? fields : {};
  const info = isRecord(meta) ? meta : {};
  const now = info.now || new Date().toISOString();
  const source = info.source === 'author' ? 'author' : 'model';
  const entry = shaped(given, { id: info.id || given.id || nextId() });
  const wanted = STATUSES.includes(info.status) ? info.status : (source === 'author' ? 'confirmed' : 'proposed');
  const status = wanted === 'confirmed' && !canConfirm(entry) ? 'proposed' : wanted;
  return {
    ...entry,
    status,
    createdAt: now,
    statusAt: status === 'proposed' ? null : now,
    source,
    model: textOrNull(info.model),
    logId: textOrNull(info.logId)
  };
}

/**
 * chapter.ledger as it can be trusted: what is not an entry is dropped, missing fields are filled,
 * unknown extra fields are kept. A file without the field, or with anything else in it, gives [].
 */
function normalizeLedger(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const entries = [];
  for (const raw of value) {
    if (!isRecord(raw) || typeof raw.id !== 'string' || raw.id === '' || seen.has(raw.id)) continue;
    if (!KINDS.includes(raw.kind)) continue;
    seen.add(raw.id);
    entries.push({
      ...shaped(raw, raw),
      status: STATUSES.includes(raw.status) ? raw.status : 'proposed',
      createdAt: asText(raw.createdAt),
      statusAt: textOrNull(raw.statusAt),
      source: raw.source === 'author' ? 'author' : 'model',
      model: textOrNull(raw.model),
      logId: textOrNull(raw.logId)
    });
  }
  return entries;
}

// ---------------------------------------------------------------------------
// Decisions
// ---------------------------------------------------------------------------

// A new list in which the entry with an id is change(entry); the input when nothing changes
function replaced(ledger, id, change) {
  const list = Array.isArray(ledger) ? ledger : [];
  const index = list.findIndex(entry => isRecord(entry) && entry.id === id);
  if (index === -1) return list;
  const next = change(list[index]);
  if (!next || next === list[index]) return list;
  const out = list.slice();
  out[index] = next;
  return out;
}

const withStatus = (entry, status, now) => ({ ...entry, status, statusAt: now || new Date().toISOString() });

/**
 * Vahvista: the entry counts from now on. An entry whose quote is not in the text stays as it is.
 * Exported as `confirm`; named otherwise here, because a call spelled like the browser's own confirm box
 * is what scripts/check-tokens.js counts as debt.
 */
function confirmEntry(ledger, id, now) {
  return replaced(ledger, id, entry => (entry.status === 'confirmed' || !canConfirm(entry) ? entry : withStatus(entry, 'confirmed', now)));
}

/** Hylkää: the entry stays in the list as rejected, so that a new extraction does not propose it again. */
function reject(ledger, id, now) {
  return replaced(ledger, id, entry => (entry.status === 'rejected' ? entry : withStatus(entry, 'rejected', now)));
}

/**
 * True when Vahvista kaikki takes the entry: a proposal whose quote stands in the text (contract P4: only
 * proposed and located entries). A proposal without any quote is left to its own Vahvista button: the
 * author confirms a statement that rests on no passage one at a time.
 */
function inBulk(entry) {
  return isRecord(entry) && entry.status === 'proposed' && entry.located === true && canConfirm(entry);
}

/** Vahvista kaikki: every proposal whose quote stands in the text. The input when there is none. */
function confirmAll(ledger, now) {
  const list = Array.isArray(ledger) ? ledger : [];
  const at = now || new Date().toISOString();
  let changed = false;
  const out = list.map((entry) => {
    if (!inBulk(entry)) return entry;
    changed = true;
    return withStatus(entry, 'confirmed', at);
  });
  return changed ? out : list;
}

/**
 * Lupaus: mark it resolved in a chapter (Lunastettu), or open again with chapterId null. Other kinds
 * are left as they are.
 */
function resolvePromise(ledger, id, chapterId) {
  return replaced(ledger, id, (entry) => {
    if (entry.kind !== 'promise') return entry;
    const resolvedIn = textOrNull(chapterId);
    const resolved = resolvedIn !== null;
    if (entry.resolved === resolved && (entry.resolvedIn || null) === resolvedIn) return entry;
    return { ...entry, resolved, resolvedIn };
  });
}

// ---------------------------------------------------------------------------
// The place of a quote
// ---------------------------------------------------------------------------

const isFirm = (hit) => !!hit && (hit.method === 'exact' || hit.method === 'normalized');

const remembers = (entry) => 'wasFrom' in entry || 'wasTo' in entry;

// An entry that has its place remembers no other
function placed(entry, from, to, quote) {
  if (entry.located === true && entry.from === from && entry.to === to && entry.quote === quote && !remembers(entry)) return entry;
  const { wasFrom, wasTo, ...rest } = entry;
  return { ...rest, quote, from, to, located: true };
}

/** Where the passage of an entry without a place stood, as the entry remembers it; null when it remembers none. */
function rememberedPlace(entry) {
  return isRecord(entry) && entry.located !== true && isPlace(entry.wasFrom, entry.wasTo)
    ? { from: entry.wasFrom, to: entry.wasTo }
    : null;
}

// Status and the quote stay: the words may come back. `was`: where the passage stands in the text now (what
// is left of it), which the entry remembers; null when nothing is known of it
function unplaced(entry, was) {
  const same = entry.located !== true && entry.from == null && entry.to == null
    && (was ? entry.wasFrom === was.from && entry.wasTo === was.to : !remembers(entry));
  if (same) return entry;
  const { wasFrom, wasTo, ...rest } = entry;
  return { ...rest, from: null, to: null, located: false, ...(was ? { wasFrom: was.from, wasTo: was.to } : null) };
}

/**
 * Where a quote the author gave stands in a text. The words as written first (the one nearest to
 * `near` when they stand in several places), then with quotation marks, dashes, spaces and case
 * folded (locateQuote); a hit by the beginning only is no hit.
 * @param {string} text the chapter's text
 * @param {string} quote
 * @param {{near?: number}} [hint]
 * @param {{locateQuote?: Function}} [deps]
 * @returns {{quote: string, from: number|null, to: number|null, located: boolean}} the text's own words when found
 */
function anchorQuoteIn(text, quote, hint, deps) {
  const value = asText(text);
  const wanted = asText(quote).trim();
  const none = { quote: wanted, from: null, to: null, located: false };
  if (!wanted) return none;
  const near = hint && Number.isFinite(hint.near) ? hint.near : null;

  let best = -1;
  for (let at = value.indexOf(wanted); at !== -1; at = value.indexOf(wanted, at + 1)) {
    if (best === -1 || (near !== null && Math.abs(at - near) < Math.abs(best - near))) best = at;
    if (near === null) break;
  }
  if (best !== -1) return { quote: wanted, from: best, to: best + wanted.length, located: true };

  const hit = deps && typeof deps.locateQuote === 'function'
    ? deps.locateQuote(value, wanted, near === null ? {} : { near })
    : null;
  if (isFirm(hit) && hit.to > hit.from) return { quote: value.slice(hit.from, hit.to), from: hit.from, to: hit.to, located: true };
  return none;
}

// Every place the words stand in a text
function placesOf(text, quote) {
  const found = [];
  for (let at = text.indexOf(quote); at !== -1; at = text.indexOf(quote, at + 1)) found.push(at);
  return found;
}

const isPart = (part) => isRecord(part) && Number.isInteger(part.from) && Number.isInteger(part.to) && part.from >= 0 && part.to >= part.from;
// Two ranges that share text; a point (a deletion's place) counts when it lies inside the other
const overlap = (aFrom, aTo, bFrom, bTo) => aFrom < bTo && aTo > bFrom;

// Two quotes that read the same once quotation marks, dashes, spaces and case are folded
function sameWords(a, b, deps) {
  if (a === b) return true;
  if (!deps || typeof deps.locateQuote !== 'function') return false;
  const hit = deps.locateQuote(a, b);
  return isFirm(hit) && hit.from === 0 && hit.to === a.length;
}

// Ranges in reading order, those that touch joined
function joined(ranges) {
  const sorted = ranges.slice().sort((a, b) => a.from - b.from || a.to - b.to);
  const out = [];
  for (const range of sorted) {
    const last = out[out.length - 1];
    if (last && range.from <= last.to) last.to = Math.max(last.to, range.to);
    else out.push({ from: range.from, to: range.to });
  }
  return out;
}

// Every passage of [from, to) that reads the quote, as written or folded (locateQuote, firm hits). A search
// gives one hit: the text on both sides of it is searched again, a few times at most
function firmHits(text, quote, from, to, locate) {
  const hits = [];
  let left = LEDGER.SEARCHES_PER_SCOPE;
  const walk = (start, end) => {
    if (left <= 0 || end - start < 2) return;
    left -= 1;
    const hit = locate(text, quote, { from: start, to: end });
    if (!isFirm(hit) || !(hit.to > hit.from)) return;
    hits.push(hit);
    walk(start, hit.from);
    walk(hit.to, end);
  };
  walk(from, to);
  return hits;
}

/**
 * The place of an entry after an update of the text, when the place it had no longer reads its quote, or when
 * it had none. The same words standing in the chapter from before are another passage and are never taken,
 * and neither are words the update only completed somewhere else (the last letter of the quote typed at the
 * chapter's end). The entry takes a passage that reads its quote, as written or with quotation marks, dashes,
 * spaces and case folded, only when
 *  - the update wrote at the entry's own place and the words stand there (`near`: where the update left the
 *    passage of an entry that had its place, or the place an entry without one remembers, carried through the
 *    update): a dash changed inside the passage, the missing letter typed back, a typed word deleted again.
 *    "There" is: sharing text with what is left of the passage, or, when nothing is left of it, beginning at
 *    the point where it stood. Words that end up beside the place, or after other text typed at it, are not
 *    there (review of stage P5, C-01); or
 *  - the update wrote the whole quote in one piece, anywhere: a cut and a paste, a passage moved in one step.
 * An update that wrote the words in several places gives the place to none of them: which one is the entry's
 * cannot be told.
 * @param {string} text the text the update wrote
 * @param {string} quote
 * @param {{from: number, to: number}|null} near
 * @param {{changed?: Array<{from: number, to: number}>, locateQuote?: Function}} deps changed: the parts of
 *   `text` the update wrote; a deletion is an empty part at its place
 * @param {boolean} own true when `near` is the place the entry had before this update
 * @returns {{from: number, to: number}|null}
 */
function broughtPlace(text, quote, near, deps, own) {
  const parts = Array.isArray(deps.changed) ? deps.changed.filter(isPart) : null;
  const wrote = parts ? (from, to) => parts.some(part => overlap(part.from, part.to, from, to)) : null;
  // What the update wrote in one piece: parts that touch each other are one piece
  const pieces = parts ? joined(parts) : [];
  const inOnePiece = (from, to) => pieces.some(piece => piece.from <= from && to <= piece.to);
  // At the entry's own place. What is left of the passage (or what was written into it) is a range: the words
  // share text with it; words that only stand against its edge were typed beside it, not at it. A passage
  // deleted whole is a point, which stays where the passage stood (reanchorEntry): the words begin there, with
  // nothing but spaces and marks between (a selection that took the space before the passage with it). Text
  // typed at that spot first and the words after it are words typed somewhere else.
  const atOwnPlace = (from, to) => {
    if (!near) return false;
    if (near.to > near.from) return from < near.to && to > near.from;
    return from >= near.from && to > near.from && !WORD.test(text.slice(near.from, from));
  };
  const takes = (from, to) => atOwnPlace(from, to) || inOnePiece(from, to);

  if (wrote && parts.length > 0) {
    const fresh = placesOf(text, quote).filter(at => wrote(at, at + quote.length));
    // The update wrote the words in several places: which one is the entry's cannot be told
    if (fresh.length > 1) return null;
    if (fresh.length === 1) return takes(fresh[0], fresh[0] + quote.length) ? { from: fresh[0], to: fresh[0] + quote.length } : null;
  }
  // Without the parts nothing says what the update wrote: only an entry that had its place is looked for, at that place
  if (typeof deps.locateQuote !== 'function' || (!wrote && !own)) return null;

  const pad = Math.max(quote.length, LEDGER.WINDOW_CHARS);
  let scopes = joined((near ? [near] : []).concat(parts || [])
    .map(range => ({ from: Math.max(0, range.from - pad), to: Math.min(text.length, range.to + pad) })));
  // A change in very many places (Korvaa kaikki): one search over all of them
  if (scopes.length > LEDGER.SCOPES_MAX) scopes = [{ from: scopes[0].from, to: scopes[scopes.length - 1].to }];

  let hits = [];
  for (const scope of scopes) hits = hits.concat(firmHits(text, quote, scope.from, scope.to, deps.locateQuote));
  if (wrote) hits = hits.filter(hit => wrote(hit.from, hit.to));
  // A quotation mark, a dash, a space or a capital changed inside the passage: it is still the passage
  const mine = near ? hits.filter(hit => atOwnPlace(hit.from, hit.to)) : [];
  if (mine.length > 0) {
    return mine.reduce((best, hit) => (Math.abs(hit.from - near.from) < Math.abs(best.from - near.from) ? hit : best));
  }
  return wrote && hits.length === 1 && inOnePiece(hits[0].from, hits[0].to) ? hits[0] : null;
}

// The place of an entry whose stored offsets do not read its quote, when nothing is known of how the text
// came to be (a file written elsewhere): the same words once, that is the place; several times, the one
// nearest to where the entry stood; else the passage with its marks folded, around that place only
function repairedPlace(text, quote, hint, deps) {
  const places = placesOf(text, quote);
  if (places.length > 0) {
    const best = places.reduce((near, at) => (Math.abs(at - hint.from) < Math.abs(near - hint.from) ? at : near));
    return { from: best, to: best + quote.length };
  }
  if (typeof deps.locateQuote !== 'function') return null;
  const pad = Math.max(quote.length, LEDGER.WINDOW_CHARS);
  const hit = deps.locateQuote(text, quote, {
    from: Math.max(0, hint.from - pad),
    to: Math.min(text.length, Math.max(hint.to, hint.from + quote.length) + pad),
    near: hint.from
  });
  return isFirm(hit) && hit.to > hit.from ? hit : null;
}

// One entry on the text as it is now. `noted`: the entries by id as they stood on this text before (an undo, a redo)
function reanchorEntry(text, entry, deps, noted) {
  const quote = asText(entry.quote);
  // A statement without a quote stands nowhere and remembers no place
  if (!quote) return unplaced(entry, null);
  const given = deps || {};
  const follows = typeof given.mapRange === 'function';
  // A place of the text before, where the update left it; outside an update the offsets are those of `text`
  const carried = (range) => {
    if (!range) return null;
    let mapped = follows ? given.mapRange(range.from, range.to) : range;
    if (!isPart(mapped)) return null;
    // Nothing is left of the passage: its place is a point, and a point stays where the passage stood. Text
    // typed there later comes after it (mapRange alone carries the start of a range over text typed at it, so
    // the point would travel with every letter and always stand at the caret)
    if (follows && mapped.to === mapped.from && typeof given.mapPoint === 'function') {
      const point = given.mapPoint(range.from);
      if (Number.isInteger(point) && point >= 0) mapped = { from: point, to: point };
    }
    const from = Math.min(mapped.from, text.length);
    return { from, to: Math.max(from, Math.min(mapped.to, text.length)) };
  };

  const had = isRange(entry.from, entry.to);
  const hint = had ? carried({ from: entry.from, to: entry.to }) : null;
  if (hint && hint.to > hint.from && text.slice(hint.from, hint.to) === quote) return placed(entry, hint.from, hint.to, quote);
  // Where the entry's passage stands now: what the update left of it, or the place an entry without one remembers
  const was = had ? hint : carried(rememberedPlace(entry));

  // An undo or a redo puts back a text the entry has stood on: it has the place, and the words, it had there
  const onText = noted ? noted.get(entry.id) : null;
  if (onText && text.slice(onText.from, onText.to) === onText.quote && sameWords(onText.quote, quote, given)) {
    return placed(entry, onText.from, onText.to, onText.quote);
  }

  let hit = null;
  if (follows) {
    // An update of the text. The remembered place reads the words again: the update wrote them back there.
    // Otherwise only what the update wrote, at the entry's own place or in one piece (broughtPlace)
    hit = !had && was && was.to > was.from && text.slice(was.from, was.to) === quote
      ? was
      : broughtPlace(text, quote, was, given, had);
  } else if (hint) {
    // Stored offsets that do not read the quote, and nothing known of how the text came to be
    hit = repairedPlace(text, quote, hint, given);
  }
  // Otherwise an entry that has no place gets none here: words that stand in the text from before are not its
  // passage (the author gives it one in Muokkaa)
  return hit ? placed(entry, hit.from, hit.to, text.slice(hit.from, hit.to)) : unplaced(entry, was);
}

/**
 * The chapter's entries on a text: every entry whose quote stands at its place has that place, every other
 * one has none (Lähde muuttunut), keeps its status and remembers where its passage stood (wasFrom, wasTo).
 * An entry without a place gets one only from an undo's or a redo's note, from an update that wrote its
 * words at the remembered place or in one piece (broughtPlace), or from the author (editEntry).
 * @param {object} chapter its `ledger` is read; nothing is changed in place
 * @param {string} text the chapter's text now
 * @param {{locateQuote?: Function, mapRange?: (from: number, to: number) => {from: number, to: number}|null,
 *   mapPoint?: (at: number) => number, changed?: Array<{from: number, to: number}>, noted?: Array<object>|null}} [deps]
 *   What the project setter's pass knows of an update of the text (followEdits):
 *   mapRange: where a range of the text before stands in `text`;
 *   mapPoint: where a point of the text before stands in `text`, text written at the point coming after it
 *     (the place of a passage deleted whole);
 *   changed: the parts of `text` the update wrote, in its offsets; a deletion is an empty part at its place;
 *   noted: the chapter's entries as they stood on `text` earlier, when an undo or a redo puts that text back.
 *   Without mapRange the stored offsets are taken as offsets of `text`.
 * @returns {Array<object>} the same array when no entry moved
 */
function reanchorLedger(chapter, text, deps) {
  const list = isRecord(chapter) && Array.isArray(chapter.ledger) ? chapter.ledger : [];
  const value = asText(text);
  let noted = null;
  if (deps && Array.isArray(deps.noted)) {
    noted = new Map();
    for (const entry of deps.noted) {
      if (isRecord(entry) && typeof entry.id === 'string' && entry.located === true && isRange(entry.from, entry.to) && asText(entry.quote)) {
        noted.set(entry.id, entry);
      }
    }
  }
  let out = null;
  list.forEach((entry, index) => {
    if (!isRecord(entry)) return;
    const next = reanchorEntry(value, entry, deps, noted);
    if (next === entry) return;
    if (!out) out = list.slice();
    out[index] = next;
  });
  return out || list;
}

// ---------------------------------------------------------------------------
// Who or what an entry is about
// ---------------------------------------------------------------------------

const WORD = /[\p{L}\p{N}]/u;

/**
 * The Tarinakansio entry a name means: the one entry whose name or alias, by the rule of mentions
 * (any ending is allowed), covers every word of the name. Two entries in the name ("Pekka ja Anna"),
 * a word no entry covers ("Pekan vene") or no entry at all give null: the name stays a plain name.
 * With Voikko's base forms (stage P6) a name in an inflected form whose stem changes is covered too: "Pekan"
 * means the entry Pekka without a stem given as an alias.
 * @param {string} subject the name as written
 * @param {Array<object>} codex project.codex
 * @param {Map|null} [lemmas] Voikko's base forms (lemmas.js); without them the prefix rule alone
 * @returns {string|null} an entry id
 */
function linkSubject(subject, codex, lemmas) {
  const name = asText(subject).trim();
  if (!name || !Array.isArray(codex) || codex.length === 0) return null;
  const { matches } = matchEntries(name, codex, { skipTodo: false, lemmas: lemmas || null });
  if (matches.length === 0) return null;
  const id = matches[0].entryId;
  if (matches.some(match => match.entryId !== id)) return null;

  let rest = name;
  for (let i = matches.length - 1; i >= 0; i--) rest = rest.slice(0, matches[i].start) + rest.slice(matches[i].end);
  if (WORD.test(rest)) return null;
  // A name that another entry covers as well (an alias two entries share: Lind of Marketta Lind and Ilmari Lind) means
  // neither of them for sure: it stays a plain name, and the author picks the link in Muokkaa (review C-10 of stage P4)
  const others = codex.filter(entry => isRecord(entry) && entry.id !== id);
  const alsoCovers = (entry) => {
    const found = matchEntries(name, [entry], { skipTodo: false, lemmas: lemmas || null }).matches;
    if (found.length === 0) return false;
    let left = name;
    for (let i = found.length - 1; i >= 0; i--) left = left.slice(0, found[i].start) + left.slice(found[i].end);
    return !WORD.test(left);
  };
  return others.some(alsoCovers) ? null : id;
}

/**
 * True when an entry's link to Tarinakansio is one the author picked: another entry than its name gives
 * by itself, or none although the name gives one. A link that is what the name gives (and one whose
 * Tarinakansio entry is gone) is automatic: in Muokkaa it follows a corrected name.
 * @param {string} subject the name as written
 * @param {string|null} subjectId the link the entry has
 * @param {Array<object>} codex project.codex
 * @param {Map|null} [lemmas] Voikko's base forms, as linkSubject takes them
 */
function linkPicked(subject, subjectId, codex, lemmas) {
  const id = textOrNull(subjectId);
  if (id !== null && !(Array.isArray(codex) && codex.some(item => isRecord(item) && item.id === id))) return false;
  return id !== linkSubject(subject, codex, lemmas);
}

// ---------------------------------------------------------------------------
// The stored list
// ---------------------------------------------------------------------------

const ageOf = (entry) => entry.statusAt || entry.createdAt || '';

/**
 * Keep a chapter's list under its limit: the oldest rejected entries go first, then the oldest
 * proposals of a model. A confirmed entry and an entry the author made are never dropped.
 */
function capLedger(ledger, max = LEDGER.MAX_PER_CHAPTER) {
  const list = Array.isArray(ledger) ? ledger : [];
  let excess = list.length - max;
  if (excess <= 0) return list;

  const dropped = new Set();
  const rules = [
    (entry) => entry.status === 'rejected',
    (entry) => entry.status === 'proposed' && entry.source !== 'author'
  ];
  for (const rule of rules) {
    const candidates = list
      .map((entry, index) => ({ entry, index }))
      .filter(item => isRecord(item.entry) && rule(item.entry))
      .sort((a, b) => (ageOf(a.entry) < ageOf(b.entry) ? -1 : ageOf(a.entry) > ageOf(b.entry) ? 1 : a.index - b.index));
    for (const item of candidates) {
      if (excess <= 0) break;
      dropped.add(item.index);
      excess -= 1;
    }
  }
  return list.filter((_entry, index) => !dropped.has(index));
}

// A quote as a comparable key: case, spaces and the marks at its ends (a dash that opens a line, a full stop,
// quotation marks) do not make another quote
const EDGE_MARKS = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;
function sameQuote(quote) {
  const plain = asText(quote).replace(/\s+/g, ' ').trim().toLowerCase();
  return plain.replace(EDGE_MARKS, '') || plain;
}
const sameSaying = (kind, text) => `${kind}\n${asText(text).replace(/\s+/g, ' ').trim().toLowerCase()}`;

// How a new text is reached from an old one, the two taken to differ in one region: where a range of the old
// text stands in the new one (null inside the region), and the region itself as a part of the new text
function changeBetween(oldText, newText) {
  const before = asText(oldText);
  const after = asText(newText);
  const shortest = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < shortest && before[prefix] === after[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < shortest - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix += 1;
  const oldEnd = before.length - suffix;
  const delta = after.length - before.length;
  return {
    mapRange: (from, to) => {
      if (to <= prefix) return { from, to };
      if (from >= oldEnd) return { from: from + delta, to: to + delta };
      return null;
    },
    changed: [{ from: prefix, to: after.length - suffix }]
  };
}

// Does every word of [from, to) of a text lie under one of the ranges? The marks and spaces between words
// are not asked: a quote with or without the dash that opens its line is the same passage
function underRanges(text, from, to, ranges) {
  let words = 0;
  for (let at = from; at < to; at++) {
    if (!WORD.test(text[at])) continue;
    words += 1;
    if (!ranges.some(range => range.from <= at && at < range.to)) return false;
  }
  return words > 0;
}

// Two entries about one subject: the same Tarinakansio entry (Marketta, Marketta Lind); when either has no
// link, the same name as written. An entry without a name is about nobody that can be compared
const nameKey = (name) => asText(name).replace(/\s+/g, ' ').trim().toLowerCase();
function sameSubject(a, b) {
  if (a.subjectId && b.subjectId) return a.subjectId === b.subjectId;
  const name = nameKey(a.subject);
  return name !== '' && name === nameKey(b.subject);
}

// Tapahtuma, Tila and Fakta are three ways to file one statement: on a re-run a model files a recorded
// quote under another of them (seen in every re-run on the test book, 28 Nov 2026). Aika and Lupaus say
// something else of a passage, so they are told apart from the three and from each other.
const QUOTE_FAMILY = Object.freeze({ event: 'what', state: 'what', fact: 'what', time: 'time', promise: 'promise' });

// Does the passage of `entry` hold the whole passage of one of `others` that is about the same subject?
function holdsOneOf(text, entry, others) {
  return others.some(other => sameSubject(other, entry) && underRanges(text, other.from, other.to, [entry]));
}

/**
 * Put the entries a model proposed into a chapter's list. A draft is not proposed again when the list
 * already has it, whatever the status of the entry that is there (a rejected one too):
 *  - an entry with the same quote of the same kind, or of another of Tapahtuma, Tila and Fakta (contract
 *    P4 as amended in A4: a re-run files a recorded quote under another of the three, and that is the
 *    same entry again; an Aika or a Lupaus on a recorded quote is another entry), or
 *  - a model's earlier proposal of the same kind with one passage inside the other: a second run gives the
 *    same thing with a quote that only begins or ends elsewhere (seen on the test book, 28 Nov 2026: five
 *    of the ten new proposals of two re-runs). Either
 *     - the draft's passage lies inside what was proposed (every word of it under such entries, one or
 *       several, whoever they name: a model names the same thing in more than one way), or
 *     - the draft's passage holds the whole passage of such an entry about the same subject (sameSubject).
 *       A wider quote about someone else is proposed: it may say something new.
 *    A quote that only overlaps what was proposed is proposed too. An entry the author made by hand hides
 *    only its own quote: a hand-picked quote may be a whole paragraph, or a few words of a sentence that
 *    says more (a model's wider quote over a hand-made entry held a second thing each of the three times
 *    it was seen).
 * An entry without a quote hides a draft of its family of kinds with the same sentence (the verifier's L-2 of stage P4).
 * A later run may add an Aika to a sentence that has a Lupaus. Within one run a model lists what it means
 * to list: two drafts on one quote are two entries when their kind or their sentence differs.
 * A draft's place was found in the text the run read: when the chapter's text has changed since, the
 * place is looked for again, and a draft whose words are gone is kept as a proposal without a place.
 * @param {object} chapter
 * @param {Array<{kind: string, subject: string, text: string, quote: string, from: number|null, to: number|null,
 *   located: boolean}>} drafts the run's result (ledgerPass.js)
 * @param {{text?: string, codex?: Array, lemmas?: Map, model?: string, logId?: string, now?: string, deps?: object}} [meta]
 *   text: the chapter text the drafts' offsets belong to; lemmas: Voikko's base forms (lemmas.js), by which a
 *   subject is linked to its Tarinakansio entry
 * @returns {{ledger: Array<object>, added: number, skipped: number, repeated: number, unlocated: number}}
 *   skipped: drafts the list had before this run; repeated: drafts that repeat an earlier draft of the same run
 */
function addProposals(chapter, drafts, meta) {
  const info = isRecord(meta) ? meta : {};
  const content = asText(isRecord(chapter) ? chapter.content : '');
  const base = typeof info.text === 'string' ? info.text : content;
  const existing = reanchorLedger({ ledger: normalizeLedger(isRecord(chapter) ? chapter.ledger : null) }, content, info.deps);
  // What the list held before this run: the quotes by family of kinds, and by kind a model's earlier
  // proposals that stand in the text
  const recorded = new Map(KINDS.map(kind => [kind, { proposed: [] }]));
  const quotes = new Map(Object.values(QUOTE_FAMILY).map(family => [family, new Set()]));
  // The sentences of the entries that have no quote (the author's own statement, or a proposal whose quote the author
  // cleared), by family of kinds: such an entry hides the same sentence offered again with a quote (the verifier's L-2
  // of stage P4: a cleared proposal came back in the next run, same kind and sentence)
  const unquoted = new Set();
  for (const entry of existing) {
    if (!entry.quote) {
      if (asText(entry.text).trim()) unquoted.add(sameSaying(QUOTE_FAMILY[entry.kind], entry.text));
      continue;
    }
    quotes.get(QUOTE_FAMILY[entry.kind]).add(sameQuote(entry.quote));
    if (entry.located && entry.source === 'model') recorded.get(entry.kind).proposed.push(entry);
  }
  // quote → what this run has said of it so far (the drafts it added), and what its drafts said at all
  const said = new Map();
  const seen = new Map();
  const has = (map, key, saying) => map.has(key) && map.get(key).has(saying);

  const change = base === content ? null : changeBetween(base, content);
  const added = [];
  // skipped: drafts the list already had before this run; repeated: drafts that repeat an earlier draft of this run
  // (the same quote, kind and sentence), whatever became of that one. The run's notice counts only the first (fix
  // round 1 of the P11 follow-up 2, reviews C-03 and A-03: two identical drafts on an empty list read "1 oli jo
  // kirjattu", and a chapter read in two parts counted one recorded entry twice). Which drafts are added is unchanged
  let skipped = 0;
  let repeated = 0;
  let unlocated = 0;
  for (const draft of Array.isArray(drafts) ? drafts : []) {
    // A proposal rests on a quote: a draft without one, without a sentence or of no known kind is no entry
    if (!isRecord(draft) || !KINDS.includes(draft.kind) || !asText(draft.text).trim() || !asText(draft.quote).trim()) continue;
    const key = sameQuote(draft.quote);
    const saying = sameSaying(draft.kind, draft.text);
    const had = recorded.get(draft.kind);
    const again = has(seen, key, saying);
    seen.set(key, (seen.get(key) || new Set()).add(saying));
    const recordedBefore = () => {
      if (again) repeated += 1;
      else skipped += 1;
    };
    if (has(said, key, saying)) {
      repeated += 1;
      continue;
    }
    if (quotes.get(QUOTE_FAMILY[draft.kind]).has(key) || unquoted.has(sameSaying(QUOTE_FAMILY[draft.kind], draft.text))) {
      recordedBefore();
      continue;
    }

    let entry = createEntry({ ...draft, subjectId: linkSubject(draft.subject, info.codex, info.lemmas) }, {
      source: 'model', status: 'proposed', model: info.model, logId: info.logId, now: info.now
    });
    if (change && entry.located) entry = reanchorEntry(content, entry, { ...info.deps, ...change });
    if (entry.located && (underRanges(content, entry.from, entry.to, had.proposed) || holdsOneOf(content, entry, had.proposed))) {
      recordedBefore();
      continue;
    }
    if (!entry.located) unlocated += 1;
    said.set(key, (said.get(key) || new Set()).add(saying));
    added.push(entry);
  }

  if (added.length === 0) return { ledger: existing, added: 0, skipped, repeated, unlocated: 0 };
  return { ledger: capLedger(existing.concat(added)), added: added.length, skipped, repeated, unlocated };
}

/**
 * An entry the author makes by hand (Kirjaa valinta…, Uusi kirjaus…): confirmed at once. A quote
 * with its range (a selection) is taken as given when the text reads so; a typed quote is looked
 * for in the chapter's text. `subjectId` undefined links the name by itself; null leaves it unlinked.
 * @param {object} chapter
 * @param {object} fields kind, subject, subjectId, text, quote, from, to, note
 * @param {{codex?: Array, lemmas?: Map, now?: string, deps?: object}} [meta]
 * @returns {{ledger: Array<object>, entry: object|null, reason: string|null}} entry null with a reason when
 *   the entry cannot be made: 'text' (no sentence), 'quote' (the quote is not in the text), 'long'
 */
function addEntry(chapter, fields, meta) {
  const given = isRecord(fields) ? fields : {};
  const info = isRecord(meta) ? meta : {};
  const content = asText(isRecord(chapter) ? chapter.content : '');
  const existing = reanchorLedger({ ledger: normalizeLedger(isRecord(chapter) ? chapter.ledger : null) }, content, info.deps);
  const refuse = (reason) => ({ ledger: existing, entry: null, reason });

  if (!asText(given.text).trim()) return refuse('text');
  const quote = asText(given.quote).trim();
  if (quote.length > LEDGER.QUOTE_MAX_CHARS) return refuse('long');

  let place = { quote: '', from: null, to: null, located: false };
  if (quote) {
    place = isRange(given.from, given.to) && content.slice(given.from, given.to) === quote
      ? { quote, from: given.from, to: given.to, located: true }
      : anchorQuoteIn(content, quote, { near: Number.isInteger(given.from) ? given.from : undefined }, info.deps);
    if (!place.located) return refuse('quote');
  }

  const subjectId = given.subjectId === undefined ? linkSubject(given.subject, info.codex, info.lemmas) : given.subjectId;
  const entry = createEntry({ ...given, ...place, subjectId }, { source: 'author', status: 'confirmed', now: info.now });
  return { ledger: capLedger(existing.concat([entry])), entry, reason: null };
}

/**
 * Muokkaa: the entry with other fields. A changed quote is looked for in the chapter's text; when it
 * is not there the entry keeps its status and shows Lähde muuttunut. A kind that is no longer a
 * promise loses its Lunastettu mark.
 * @param {Array<object>} ledger
 * @param {string} id
 * @param {{kind?: string, subject?: string, subjectId?: string|null, text?: string, quote?: string, note?: string}} patch
 * @param {{text?: string, deps?: object}} [options] text: the chapter's text, for a changed quote
 * @returns {Array<object>} the input when nothing changes
 */
function editEntry(ledger, id, patch, options) {
  const given = isRecord(patch) ? patch : {};
  const info = isRecord(options) ? options : {};
  return replaced(ledger, id, (entry) => {
    const next = { ...entry };
    if (KINDS.includes(given.kind)) next.kind = given.kind;
    for (const field of ['subject', 'text', 'note']) {
      if (typeof given[field] === 'string') next[field] = given[field];
    }
    if (given.subjectId !== undefined) next.subjectId = given.subjectId;
    // A changed quote is looked for in the whole text, and so is an unchanged one that has lost its place
    // (nearest to where its passage stood, when the entry remembers that)
    if (typeof given.quote === 'string' && (given.quote.trim() !== asText(entry.quote).trim() || entry.located !== true)) {
      const changed = given.quote.trim() !== asText(entry.quote).trim();
      const stood = Number.isInteger(entry.from) ? entry.from : (rememberedPlace(entry) || {}).from;
      Object.assign(next, anchorQuoteIn(info.text, given.quote, { near: Number.isInteger(stood) ? stood : undefined }, info.deps));
      // The remembered place was that of the words before: other words do not inherit it
      if (changed) {
        delete next.wasFrom;
        delete next.wasTo;
      }
    }
    // shaped keeps the remembered place only of an entry that has a quote and no place
    const { wasFrom, wasTo, ...rest } = next;
    const out = { ...rest, ...shaped(next, {}) };
    const same = Object.keys(out).length === Object.keys(entry).length && Object.keys(out).every(key => out[key] === entry[key]);
    return same ? entry : out;
  });
}

// ---------------------------------------------------------------------------
// Lists for the panel
// ---------------------------------------------------------------------------

// Reading order; entries without a place last, in the order they were made
function byPlace(a, b) {
  if (a.located !== b.located) return a.located ? -1 : 1;
  if (a.located && a.from !== b.from) return a.from - b.from;
  const aAt = a.createdAt || '';
  const bAt = b.createdAt || '';
  return aAt < bAt ? -1 : aAt > bAt ? 1 : 0;
}

const inOrder = (entries) => entries
  .map((entry, index) => ({ entry, index }))
  .sort((a, b) => byPlace(a.entry, b.entry) || a.index - b.index)
  .map(item => item.entry);

/**
 * A chapter's entries as the panel lists them: one group per kind in the fixed order, each in
 * reading order. Rejected entries are left out unless asked for.
 * @param {Array<object>} entries a normalized list
 * @param {{rejected?: boolean}} [options]
 * @returns {Array<{kind: string, label: string, items: Array<object>}>} kinds without entries are left out
 */
function groupByKind(entries, options) {
  const showRejected = !!(options && options.rejected === true);
  const list = (Array.isArray(entries) ? entries : []).filter(entry => isRecord(entry) && (showRejected || entry.status !== 'rejected'));
  return KINDS
    .map(kind => ({ kind, label: KIND_PLURALS[kind], items: inOrder(list.filter(entry => entry.kind === kind)) }))
    .filter(group => group.items.length > 0);
}

/** Counts of a list: by status, how many proposals Vahvista kaikki would confirm, how many lost their source. */
function countLedger(entries) {
  const counts = { proposed: 0, confirmed: 0, rejected: 0, shown: 0, confirmable: 0, changed: 0 };
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!isRecord(entry) || !STATUSES.includes(entry.status)) continue;
    counts[entry.status] += 1;
    if (entry.status === 'rejected') continue;
    counts.shown += 1;
    if (inBulk(entry)) counts.confirmable += 1;
    if (sourceChanged(entry)) counts.changed += 1;
  }
  return counts;
}

/**
 * The one-line reminder of the panel: a chapter marked Valmis that has no confirmed entry (decision
 * 2.4 of the long-manuscript program: extraction runs only when the author asks).
 */
function needsReminder(chapter) {
  return isRecord(chapter) && chapter.status === 'final'
    && !normalizeLedger(chapter.ledger).some(entry => entry.status === 'confirmed');
}

/**
 * The chapters of a project in reading order, numbered as the summaries number them (Luku 1, Luku 2 …; a chapter
 * under another Luku 2.1: chapterTimes.chapterNumbers, ruling 4.1 of amendment A13). A folder without text of its
 * own is a heading, not a chapter.
 * @returns {Array<{chapter: object, id: string, number: number|string, title: string}>} number: a whole number, or
 *   text such as '2.1' for a chapter under another
 */
function numberedChapters(project) {
  return chapterNumbers(project && project.structure)
    .map(row => ({ chapter: row.chapter, id: row.id, number: row.number, title: asText(row.chapter.title).trim() }));
}

/** 'Luku 2: Kirjasto', or 'Luku 2' for a chapter without a title. */
function chapterLabel(row) {
  return row.title ? `Luku ${row.number}: ${row.title}` : `Luku ${row.number}`;
}

/**
 * Koko kirja: every chapter that has entries, in reading order.
 * @param {object} project
 * @param {{rejected?: boolean}} [options]
 * @returns {Array<{chapterId: string, number: number, title: string, label: string, entries: Array<object>}>}
 */
function bookLedger(project, options) {
  const showRejected = !!(options && options.rejected === true);
  const rows = [];
  for (const row of numberedChapters(project)) {
    const entries = normalizeLedger(row.chapter.ledger).filter(entry => showRejected || entry.status !== 'rejected');
    if (entries.length > 0) rows.push({ chapterId: row.id, number: row.number, title: row.title, label: chapterLabel(row), entries });
  }
  return rows;
}

/**
 * Is a promise open as far as one chapter knows? A promise marked Lunastettu is resolved in a chapter
 * (resolvedIn): a request about that chapter or an earlier one still reads it as open, because there it is
 * still to be kept (a promise broken before it is kept is a contradiction). After that chapter it is resolved,
 * and so is one whose chapter of resolution is not known or no longer in the book.
 * @param {Map<string, number>} order chapter id → its place in reading order (numberedChapters)
 * @param {object} entry
 * @param {string} chapterId the chapter the request is about
 */
function openAt(order, entry, chapterId) {
  if (!isRecord(entry) || entry.kind !== 'promise') return false;
  if (entry.resolved !== true) return true;
  const here = order.get(chapterId);
  const kept = order.get(entry.resolvedIn);
  return here !== undefined && kept !== undefined && kept >= here;
}

const orderOf = (chapters) => new Map(chapters.map((row, index) => [row.id, index]));

/**
 * Avoimet lupaukset: every confirmed promise that is not marked Lunastettu, with its chapter.
 * @param {object} project
 * @param {{newestFirst?: boolean, limit?: number, forModel?: boolean, before?: string}} [options] forModel leaves
 *   out the chapters marked "Ei tekoälylle": nothing of them goes into a request. before: a chapter id; only the
 *   promises given in the chapters before it (a request about a chapter is not told what is promised later in
 *   the book), and with them the promises marked Lunastettu in that chapter or a later one: as far as that
 *   chapter knows they are still open (openAt). A chapter that is not in the project has nothing before it.
 * @returns {Array<{entry: object, chapterId: string, number: number, title: string, label: string, open: true}>}
 *   in reading order, or the newest first. open: formatEntryLine writes the promise as an open one
 */
function openPromises(project, options) {
  const { newestFirst = false, limit = Infinity, forModel = false, before } = options || {};
  const rows = [];
  const chapters = numberedChapters(project);
  const order = before === undefined ? null : orderOf(chapters);
  const until = before === undefined ? chapters.length : chapters.findIndex(row => row.id === before);
  for (const row of chapters.slice(0, Math.max(0, until))) {
    if (forModel && row.chapter.noAI === true) continue;
    const open = normalizeLedger(row.chapter.ledger)
      .filter(entry => entry.kind === 'promise' && entry.status === 'confirmed' && (order ? openAt(order, entry, before) : !entry.resolved));
    for (const entry of inOrder(open)) rows.push({ entry, chapterId: row.id, number: row.number, title: row.title, label: chapterLabel(row), open: true });
  }
  if (newestFirst) rows.reverse();
  return Number.isFinite(limit) && limit >= 0 ? rows.slice(0, limit) : rows;
}

/**
 * The confirmed entries of the book, or of one chapter, in reading order, for a tool that reads the ledger itself
 * (stage P10: Liminal Engine's lue_kirjaukset). forModel leaves out the chapters marked "Ei tekoälylle": nothing of them
 * goes into a request (amendment A4: P10 reads the ledger for a request only through the selectors of this module).
 * chapterId: that chapter only. upTo: a chapter id; that chapter and the ones before it (a request for text is written
 * knowing only those); a chapter that is not in the project gives nothing.
 * @param {object} project
 * @param {{chapterId?: string, upTo?: string, forModel?: boolean}} [options]
 * @returns {Array<{entry: object, chapterId: string, number: number, title: string}>}
 */
function confirmedEntries(project, options) {
  const { chapterId = null, upTo = null, forModel = false } = options || {};
  const chapters = numberedChapters(project);
  const until = upTo === null || upTo === undefined ? chapters.length : chapters.findIndex(row => row.id === upTo) + 1;
  const found = [];
  for (const row of chapters.slice(0, Math.max(0, until))) {
    if (chapterId !== null && chapterId !== undefined && row.id !== chapterId) continue;
    if (forModel && row.chapter.noAI === true) continue;
    const confirmed = inOrder(normalizeLedger(row.chapter.ledger).filter(entry => entry.status === 'confirmed'));
    for (const entry of confirmed) found.push({ entry, chapterId: row.id, number: row.number, title: row.title });
  }
  return found;
}

// ---------------------------------------------------------------------------
// What a model is told (stage P5 builds its requests from these)
// ---------------------------------------------------------------------------

// The chapters before one, in reading order. A chapter marked "Ei tekoälylle" contributes nothing.
function chaptersBefore(project, chapterId) {
  const rows = [];
  for (const row of numberedChapters(project)) {
    if (row.id === chapterId) return rows;
    if (row.chapter.noAI !== true) rows.push(row);
  }
  // The chapter is not in the project: nothing is "earlier"
  return [];
}

// The confirmed entries of the chapters before one, the newest first: the later chapter first, and
// within a chapter the later passage first. A promise that is open as far as that chapter knows carries
// `open: true`, also when it is marked Lunastettu in that chapter or a later one (openAt)
function confirmedBefore(project, chapterId) {
  const found = [];
  const rows = chaptersBefore(project, chapterId);
  const order = orderOf(numberedChapters(project));
  for (let i = rows.length - 1; i >= 0; i--) {
    const confirmed = inOrder(normalizeLedger(rows[i].chapter.ledger).filter(entry => entry.status === 'confirmed'));
    for (let k = confirmed.length - 1; k >= 0; k--) {
      const item = { entry: confirmed[k], chapterId: rows[i].id, number: rows[i].number, title: rows[i].title };
      if (openAt(order, confirmed[k], chapterId)) item.open = true;
      found.push(item);
    }
  }
  return found;
}

/**
 * What is known of some subjects before a chapter: their latest confirmed Tila and Fakta entries of
 * the earlier chapters, the newest first, at most three per subject. A subject is one the working text
 * mentions: a Tarinakansio entry by its id, and a subject without a link (a plain name, which is what an
 * unmatched subject stays) by its name in the text, as selectForReview chooses it.
 * @param {object} project
 * @param {string} chapterId the chapter being worked on
 * @param {Array<string>|Set<string>} subjectIds Tarinakansio entry ids (the subjects mentioned in the working text)
 * @param {{perSubject?: number, text?: string, lemmas?: Map}} [options] text: the working text, by which an entry
 *   whose subject has no Tarinakansio link is chosen by its name; without it only linked subjects are taken;
 *   lemmas: Voikko's base forms (lemmas.js), by which the name is found in its inflected forms
 * @returns {Array<{entry: object, chapterId: string, number: number, title: string}>}
 */
function stateBefore(project, chapterId, subjectIds, options) {
  const wanted = new Set(subjectIds || []);
  const perSubject = options && options.perSubject > 0 ? options.perSubject : LEDGER.STATE_PER_SUBJECT;
  const text = options && typeof options.text === 'string' ? options.text : '';
  // The text is read into words once, and an unlinked name is looked for in it once
  const index = options && options.lemmas && text ? lemmaIndex(text, options.lemmas) : null;
  const named = new Map();
  const mentions = (key, name) => {
    if (!named.has(key)) named.set(key, nameMentioned(text, name, index));
    return named.get(key);
  };
  const taken = new Map();
  const rows = [];
  for (const item of confirmedBefore(project, chapterId)) {
    const { entry } = item;
    if (entry.kind !== 'state' && entry.kind !== 'fact') continue;
    let subject;
    if (entry.subjectId) {
      if (!wanted.has(entry.subjectId)) continue;
      subject = `id:${entry.subjectId}`;
    } else {
      const name = nameKey(entry.subject);
      if (!name || !text || !mentions(name, entry.subject)) continue;
      subject = `name:${name}`;
    }
    const count = taken.get(subject) || 0;
    if (count >= perSubject) continue;
    taken.set(subject, count + 1);
    rows.push(item);
  }
  return rows;
}

/**
 * How many confirmed entries the chapters before one hold, for a request: a chapter marked "Ei tekoälylle"
 * counts none. A continuity check with none is the check against summaries alone.
 */
function confirmedBeforeCount(project, chapterId) {
  return confirmedBefore(project, chapterId).length;
}

/**
 * An entry of the book by its id and its chapter's, as it is now, with the chapter's number and title: what
 * a finding that rests on the entry shows of it (findings.js, ref.kind 'ledger'). The entry is read on its
 * chapter's text, as the panel reads it: one whose quote does not stand at its place has no place (Lähde
 * muuttunut), also in a file that was written elsewhere.
 * @param {object} project
 * @param {string} chapterId
 * @param {string} entryId
 * @param {{locateQuote?: Function}} [deps]
 * @returns {{entry: object, chapterId: string, number: number, title: string, label: string}|null}
 */
function findEntry(project, chapterId, entryId, deps) {
  const row = numberedChapters(project).find(item => item.id === chapterId);
  if (!row) return null;
  const stored = normalizeLedger(row.chapter.ledger).filter(item => item.id === entryId);
  if (stored.length === 0) return null;
  const [entry] = reanchorLedger({ ledger: stored }, asText(row.chapter.content), deps);
  return { entry, chapterId: row.id, number: row.number, title: row.title, label: chapterLabel(row) };
}

/**
 * Merkitse lunastetuksi: the chapters a promise can be resolved in, and the one offered first. A promise
 * is resolved in its own chapter or in a later one; the open chapter is offered when it is one of them,
 * else the promise's own.
 * @param {object} project
 * @param {string} promiseChapterId the chapter the promise was given in
 * @param {string|null} openChapterId the chapter open in the editor
 * @returns {{options: Array<{id: string, label: string}>, chosen: string|null}}
 */
function resolveChoices(project, promiseChapterId, openChapterId) {
  const chapters = numberedChapters(project);
  const from = chapters.findIndex(row => row.id === promiseChapterId);
  const options = (from === -1 ? chapters : chapters.slice(from)).map(row => ({ id: row.id, label: chapterLabel(row) }));
  const has = (id) => options.some(option => option.id === id);
  const chosen = has(openChapterId) ? openChapterId : has(promiseChapterId) ? promiseChapterId : (options[0] ? options[0].id : null);
  return { options, chosen };
}

// A quote as a model reads it: without the author's [TODO: …] notes and <u> tags, on one line, in a
// length that leaves room for the other entries
function lineQuote(quote) {
  const plain = plainView(asText(quote)).text.replace(/\s+/g, ' ').trim();
  if (plain.length <= LEDGER.LINE_QUOTE_CHARS) return plain;
  const cut = plain.lastIndexOf(' ', LEDGER.LINE_QUOTE_CHARS);
  return `${plain.slice(0, cut > 0 ? cut : LEDGER.LINE_QUOTE_CHARS)} …`;
}

const cell = (value) => asText(value).replace(/\s*\|\s*/g, ' / ').replace(/\s+/g, ' ').trim();

/**
 * An entry as one line of a request: tunnus | luku | laji | kuka tai mikä | kirjaus | lainaus.
 * 'K5 | Luku 1 | Fakta | Marketta Lind | Marketta on 71-vuotias. | ”Hän oli täyttänyt keväällä seitsemänkymmentäyksi”'
 * @param {{key?: string, number?: number, entry: object, open?: boolean}} item key: the short id of the line
 *   (K12); open: the promise is open as far as the request's chapter knows, whatever its Lunastettu mark (the
 *   selectors set it: openAt)
 */
function formatEntryLine(item) {
  const given = isRecord(item) ? item : {};
  const entry = isRecord(given.entry) ? given.entry : {};
  const quote = lineQuote(entry.quote);
  // A promise the author has marked Lunastettu says so: it is no longer something a later chapter must keep.
  // In a request about a chapter before the one it was resolved in it is still an open promise
  const kind = KIND_LABELS[entry.kind] || '';
  const cells = [
    isChapterNumber(given.number) ? `Luku ${given.number}` : null,
    entry.kind === 'promise' && entry.resolved === true && given.open !== true ? `${kind} (${PROMISE_LABELS.resolved.toLowerCase()})` : kind,
    cell(entry.subject) || '–',
    cell(entry.text),
    quote ? `”${cell(quote)}”` : '–'
  ].filter(part => part !== null);
  return (given.key ? [given.key, ...cells] : cells).join(' | ');
}

/**
 * An entry in a few words, for a sentence that speaks of it: its chapter's number, its kind and who or what
 * it is about ('Luku 2 · Tila · Anna Virta'). A finding's note names an entry so, in place of the short id
 * the entry had in one request (reviewPass.js nameEntries).
 * @param {{number?: number, entry: object}} row
 */
function entryName(row) {
  const given = isRecord(row) ? row : {};
  const entry = isRecord(given.entry) ? given.entry : {};
  return [
    isChapterNumber(given.number) ? `Luku ${given.number}` : '',
    KIND_LABELS[entry.kind] || '',
    cell(entry.subject)
  ].filter(Boolean).join(' · ');
}

const termCache = new Map();
// Is a name mentioned in a text, by the rule of mentions: any ending is allowed, and with Voikko's base forms
// (lemmas: a table or an index of the text, lemmas.js) also a form whose stem changes?
function nameMentioned(text, name, lemmas) {
  const key = asText(name).trim();
  if (!key || !text) return false;
  let compiled = termCache.get(key);
  if (!compiled) {
    if (termCache.size > 500) termCache.clear();
    compiled = compileTerms([key]);
    termCache.set(key, compiled);
  }
  return findTermMatches(text, compiled, lemmas ? { lemmas } : undefined).length > 0;
}

/**
 * The confirmed entries of earlier chapters a continuity check is given. When every one of them fits the
 * character budget, all of them are given (ruling K-1 at the close of stage P5: the choice by named subjects
 * left out the source fact of a planted contradiction, an entry about Varissaari where the chapter says
 * "saaressa", and the model trial had been given the whole list). Only when they do not fit is a choice made:
 * the entries whose subject is mentioned in the text being checked and every Aika entry, the newest first
 * until the budget is spent. They come back in reading order, each with a short id (K1, K2 …) and its line.
 * @param {object} project
 * @param {string} chapterId the chapter being checked
 * @param {Array<string>|Set<string>} mentionedIds Tarinakansio entry ids mentioned in the text being checked
 * @param {{chars?: number, text?: string, lemmas?: Map}} [limits] chars: the budget of the lines; text: the text
 *   being checked, by which an entry whose subject has no Tarinakansio link is chosen by its name; lemmas: Voikko's
 *   base forms (lemmas.js), by which a name is found in its inflected forms when the choice is made
 * @returns {{items: Array<{key: string, entry: object, chapterId: string, number: number, title: string, line: string}>,
 *   dropped: number, total: number, leftOut: number, whole: boolean}} total: the confirmed entries of the chapters
 *   before; whole: all of them are in `items`; leftOut: how many are not; dropped: of those, the entries that were
 *   chosen and did not fit
 */
function selectForReview(project, chapterId, mentionedIds, limits) {
  const { chars = LEDGER.REVIEW_CHARS, text = '', lemmas = null } = limits || {};
  // The key takes at most this much: counted before the keys are known
  const cost = (item) => formatEntryLine({ ...item, key: 'K0000' }).length + 1;
  const all = confirmedBefore(project, chapterId);

  let kept = [];
  let dropped = 0;
  const whole = all.reduce((sum, item) => sum + cost(item), 0) <= chars;
  if (whole) {
    kept = all.slice();
  } else {
    const wanted = new Set(mentionedIds || []);
    // The text is read into words once, whatever the number of names looked for in it
    const index = lemmas && text ? lemmaIndex(text, lemmas) : null;
    const qualifies = (entry) => entry.kind === 'time'
      || (entry.subjectId ? wanted.has(entry.subjectId) : nameMentioned(text, entry.subject, index));
    let used = 0;
    for (const item of all) {
      if (!qualifies(item.entry)) continue;
      const size = cost(item);
      if (dropped > 0 || used + size > chars) {
        dropped += 1;
        continue;
      }
      used += size;
      kept.push(item);
    }
  }

  const items = kept.reverse().map((item, index) => {
    const key = `K${index + 1}`;
    return { key, ...item, line: formatEntryLine({ ...item, key }) };
  });
  return { items, dropped, total: all.length, leftOut: all.length - items.length, whole };
}

module.exports = {
  KINDS,
  KIND_LABELS,
  KIND_PLURALS,
  STATUSES,
  STATUS_LABELS,
  PROMISE_LABELS,
  LEDGER,
  LEDGER_TEXT: TEXT,
  entryCount,
  createEntry,
  normalizeLedger,
  sourceChanged,
  canConfirm,
  confirm: confirmEntry,
  reject,
  confirmAll,
  editEntry,
  resolvePromise,
  anchorQuoteIn,
  reanchorLedger,
  rememberedPlace,
  linkSubject,
  linkPicked,
  capLedger,
  addProposals,
  addEntry,
  groupByKind,
  countLedger,
  needsReminder,
  numberedChapters,
  chapterLabel,
  bookLedger,
  openPromises,
  confirmedEntries,
  stateBefore,
  selectForReview,
  nameMentioned,
  formatEntryLine,
  entryName,
  confirmedBeforeCount,
  findEntry,
  resolveChoices
};
