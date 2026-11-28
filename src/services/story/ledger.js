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
 * elsewhere in the chapter: that is another passage. When a change writes
 * the words back (an undo, a paste, the missing letter), so does the place.
 *
 * Who an entry is about is the name as it was written. The link to a
 * Tarinakansio entry (subjectId) comes only from the app's own name matching,
 * the same as for mentions (codex.js); a model's KUKA line is never a key,
 * and a name that matches nothing stays a plain name.
 *
 * Pure functions, no DOM; locateQuote of the text modules arrives in `deps`
 * (test/services/ledger.test.js).
 */

const { flatChapters } = require('../project/chapterTimes.js');
const { matchEntries } = require('./codex.js');
const { compileTerms, findTermMatches } = require('../../editor/termMatch.js');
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
  return {
    ...base,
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

function placed(entry, from, to, quote) {
  if (entry.located === true && entry.from === from && entry.to === to && entry.quote === quote) return entry;
  return { ...entry, quote, from, to, located: true };
}

// Status and the quote stay: the words may come back
function unplaced(entry) {
  if (entry.located !== true && entry.from == null && entry.to == null) return entry;
  return { ...entry, from: null, to: null, located: false };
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
 * The place of an entry after an update of the text, when the mapped place no longer reads its quote. The
 * entry takes only words the update itself wrote (`changed`): its passage moved in one step, or its words
 * came back (an undo, a paste, the last letter typed again). The same words standing elsewhere in the
 * chapter from before are another passage and are never taken: an entry whose own passage was edited
 * loses its place, however many times its words stand in the text. Looked for as written first, then with
 * quotation marks, dashes, spaces and case folded, around the mapped place and the changed parts only.
 * @returns {{from: number, to: number}|null}
 */
function broughtPlace(text, quote, hint, deps) {
  const parts = Array.isArray(deps.changed) ? deps.changed.filter(isPart) : null;
  const wrote = parts ? (from, to) => parts.some(part => overlap(part.from, part.to, from, to)) : null;

  if (wrote && parts.length > 0) {
    const fresh = placesOf(text, quote).filter(at => wrote(at, at + quote.length));
    if (fresh.length === 1) return { from: fresh[0], to: fresh[0] + quote.length };
    // The update wrote the words in several places: which one is the entry's cannot be told
    if (fresh.length > 1) return null;
  }
  if (typeof deps.locateQuote !== 'function') return null;

  const own = hint && hint.to > hint.from ? hint : null;
  const pad = Math.max(quote.length, LEDGER.WINDOW_CHARS);
  let scopes = joined((own ? [own] : []).concat(parts || [])
    .map(range => ({ from: Math.max(0, range.from - pad), to: Math.min(text.length, range.to + pad) })));
  // A change in very many places (Korvaa kaikki): one search over all of them
  if (scopes.length > LEDGER.SCOPES_MAX) scopes = [{ from: scopes[0].from, to: scopes[scopes.length - 1].to }];

  let hits = [];
  for (const scope of scopes) hits = hits.concat(firmHits(text, quote, scope.from, scope.to, deps.locateQuote));
  if (wrote) hits = hits.filter(hit => wrote(hit.from, hit.to));
  // A quotation mark, a dash, a space or a capital changed inside the passage: it is still the passage
  const mine = own ? hits.filter(hit => overlap(hit.from, hit.to, own.from, own.to)) : [];
  if (mine.length > 0) {
    return mine.reduce((best, hit) => (Math.abs(hit.from - own.from) < Math.abs(best.from - own.from) ? hit : best));
  }
  return wrote && hits.length === 1 ? hits[0] : null;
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
  if (!quote) return unplaced(entry);
  const given = deps || {};
  const follows = typeof given.mapRange === 'function';

  let hint = isRange(entry.from, entry.to) ? { from: entry.from, to: entry.to } : null;
  if (hint && follows) {
    const mapped = given.mapRange(hint.from, hint.to);
    hint = isPart(mapped) ? { from: mapped.from, to: mapped.to } : null;
  }
  if (hint && text.slice(hint.from, hint.to) === quote) return placed(entry, hint.from, hint.to, quote);

  // An undo or a redo puts back a text the entry has stood on: it has the place, and the words, it had there
  const was = noted ? noted.get(entry.id) : null;
  if (was && text.slice(was.from, was.to) === was.quote && sameWords(was.quote, quote, given)) {
    return placed(entry, was.from, was.to, was.quote);
  }

  // An update of the text: only what the update wrote. Otherwise an entry that has no place gets none here:
  // words that stand in the text from before are not its passage (the author gives it one in Muokkaa)
  const hit = follows ? broughtPlace(text, quote, hint, given) : (hint ? repairedPlace(text, quote, hint, given) : null);
  return hit ? placed(entry, hit.from, hit.to, text.slice(hit.from, hit.to)) : unplaced(entry);
}

/**
 * The chapter's entries on a text: every entry whose quote stands at its place has that place, every other
 * one has none (Lähde muuttunut) and keeps its status. An entry without a place gets one only from an
 * update that wrote its words (below) or from the author (editEntry).
 * @param {object} chapter its `ledger` is read; nothing is changed in place
 * @param {string} text the chapter's text now
 * @param {{locateQuote?: Function, mapRange?: (from: number, to: number) => {from: number, to: number}|null,
 *   changed?: Array<{from: number, to: number}>, noted?: Array<object>|null}} [deps]
 *   What the project setter's pass knows of an update of the text (followEdits):
 *   mapRange: where a range of the text before stands in `text`;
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
 * @param {string} subject the name as written
 * @param {Array<object>} codex project.codex
 * @returns {string|null} an entry id
 */
function linkSubject(subject, codex) {
  const name = asText(subject).trim();
  if (!name || !Array.isArray(codex) || codex.length === 0) return null;
  const { matches } = matchEntries(name, codex, { skipTodo: false });
  if (matches.length === 0) return null;
  const id = matches[0].entryId;
  if (matches.some(match => match.entryId !== id)) return null;

  let rest = name;
  for (let i = matches.length - 1; i >= 0; i--) rest = rest.slice(0, matches[i].start) + rest.slice(matches[i].end);
  return WORD.test(rest) ? null : id;
}

/**
 * True when an entry's link to Tarinakansio is one the author picked: another entry than its name gives
 * by itself, or none although the name gives one. A link that is what the name gives (and one whose
 * Tarinakansio entry is gone) is automatic: in Muokkaa it follows a corrected name.
 * @param {string} subject the name as written
 * @param {string|null} subjectId the link the entry has
 * @param {Array<object>} codex project.codex
 */
function linkPicked(subject, subjectId, codex) {
  const id = textOrNull(subjectId);
  if (id !== null && !(Array.isArray(codex) && codex.some(item => isRecord(item) && item.id === id))) return false;
  return id !== linkSubject(subject, codex);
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
 * A later run may add an Aika to a sentence that has a Lupaus. Within one run a model lists what it means
 * to list: two drafts on one quote are two entries when their kind or their sentence differs.
 * A draft's place was found in the text the run read: when the chapter's text has changed since, the
 * place is looked for again, and a draft whose words are gone is kept as a proposal without a place.
 * @param {object} chapter
 * @param {Array<{kind: string, subject: string, text: string, quote: string, from: number|null, to: number|null,
 *   located: boolean}>} drafts the run's result (ledgerPass.js)
 * @param {{text?: string, codex?: Array, model?: string, logId?: string, now?: string, deps?: object}} [meta]
 *   text: the chapter text the drafts' offsets belong to
 * @returns {{ledger: Array<object>, added: number, skipped: number, unlocated: number}}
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
  for (const entry of existing) {
    if (!entry.quote) continue;
    quotes.get(QUOTE_FAMILY[entry.kind]).add(sameQuote(entry.quote));
    if (entry.located && entry.source === 'model') recorded.get(entry.kind).proposed.push(entry);
  }
  // quote → what this run has said of it so far
  const said = new Map();

  const change = base === content ? null : changeBetween(base, content);
  const added = [];
  let skipped = 0;
  let unlocated = 0;
  for (const draft of Array.isArray(drafts) ? drafts : []) {
    // A proposal rests on a quote: a draft without one, without a sentence or of no known kind is no entry
    if (!isRecord(draft) || !KINDS.includes(draft.kind) || !asText(draft.text).trim() || !asText(draft.quote).trim()) continue;
    const key = sameQuote(draft.quote);
    const saying = sameSaying(draft.kind, draft.text);
    const had = recorded.get(draft.kind);
    const sayings = said.get(key);
    if (quotes.get(QUOTE_FAMILY[draft.kind]).has(key) || (sayings && sayings.has(saying))) {
      skipped += 1;
      continue;
    }

    let entry = createEntry({ ...draft, subjectId: linkSubject(draft.subject, info.codex) }, {
      source: 'model', status: 'proposed', model: info.model, logId: info.logId, now: info.now
    });
    if (change && entry.located) entry = reanchorEntry(content, entry, { ...info.deps, ...change });
    if (entry.located && (underRanges(content, entry.from, entry.to, had.proposed) || holdsOneOf(content, entry, had.proposed))) {
      skipped += 1;
      continue;
    }
    if (!entry.located) unlocated += 1;
    said.set(key, (sayings || new Set()).add(saying));
    added.push(entry);
  }

  if (added.length === 0) return { ledger: existing, added: 0, skipped, unlocated: 0 };
  return { ledger: capLedger(existing.concat(added)), added: added.length, skipped, unlocated };
}

/**
 * An entry the author makes by hand (Kirjaa valinta…, Uusi kirjaus…): confirmed at once. A quote
 * with its range (a selection) is taken as given when the text reads so; a typed quote is looked
 * for in the chapter's text. `subjectId` undefined links the name by itself; null leaves it unlinked.
 * @param {object} chapter
 * @param {object} fields kind, subject, subjectId, text, quote, from, to, note
 * @param {{codex?: Array, now?: string, deps?: object}} [meta]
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

  const subjectId = given.subjectId === undefined ? linkSubject(given.subject, info.codex) : given.subjectId;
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
    if (typeof given.quote === 'string' && (given.quote.trim() !== asText(entry.quote).trim() || entry.located !== true)) {
      Object.assign(next, anchorQuoteIn(info.text, given.quote, { near: Number.isInteger(entry.from) ? entry.from : undefined }, info.deps));
    }
    const out = { ...next, ...shaped(next, {}) };
    const same = Object.keys(out).every(key => out[key] === entry[key]);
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

// A folder without text of its own is a heading, not a chapter (the rule of contextBuilder.js, which
// cannot be required here: it will read this file)
const isChapter = (item) => item.type !== 'folder' || asText(item.content).trim() !== '';

/**
 * The chapters of a project in reading order, numbered as the summaries number them (Luku 1, Luku 2 …).
 * @returns {Array<{chapter: object, id: string, number: number, title: string}>}
 */
function numberedChapters(project) {
  return flatChapters(project && project.structure).filter(isChapter)
    .map((chapter, index) => ({ chapter, id: chapter.id, number: index + 1, title: asText(chapter.title).trim() }));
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
 * Avoimet lupaukset: every confirmed promise that is not marked Lunastettu, with its chapter.
 * @param {object} project
 * @param {{newestFirst?: boolean, limit?: number, forModel?: boolean}} [options] forModel leaves out the
 *   chapters marked "Ei tekoälylle": nothing of them goes into a request
 * @returns {Array<{entry: object, chapterId: string, number: number, title: string, label: string}>}
 *   in reading order, or the newest first
 */
function openPromises(project, options) {
  const { newestFirst = false, limit = Infinity, forModel = false } = options || {};
  const rows = [];
  for (const row of numberedChapters(project)) {
    if (forModel && row.chapter.noAI === true) continue;
    const open = normalizeLedger(row.chapter.ledger)
      .filter(entry => entry.kind === 'promise' && entry.status === 'confirmed' && !entry.resolved);
    for (const entry of inOrder(open)) rows.push({ entry, chapterId: row.id, number: row.number, title: row.title, label: chapterLabel(row) });
  }
  if (newestFirst) rows.reverse();
  return Number.isFinite(limit) && limit >= 0 ? rows.slice(0, limit) : rows;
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
// within a chapter the later passage first
function confirmedBefore(project, chapterId) {
  const found = [];
  const rows = chaptersBefore(project, chapterId);
  for (let i = rows.length - 1; i >= 0; i--) {
    const confirmed = inOrder(normalizeLedger(rows[i].chapter.ledger).filter(entry => entry.status === 'confirmed'));
    for (let k = confirmed.length - 1; k >= 0; k--) {
      found.push({ entry: confirmed[k], chapterId: rows[i].id, number: rows[i].number, title: rows[i].title });
    }
  }
  return found;
}

/**
 * What is known of some subjects before a chapter: their latest confirmed Tila and Fakta entries of
 * the earlier chapters, the newest first, at most three per subject.
 * @param {object} project
 * @param {string} chapterId the chapter being worked on
 * @param {Array<string>|Set<string>} subjectIds Tarinakansio entry ids (the subjects mentioned in the working text)
 * @param {{perSubject?: number}} [options]
 * @returns {Array<{entry: object, chapterId: string, number: number, title: string}>}
 */
function stateBefore(project, chapterId, subjectIds, options) {
  const wanted = new Set(subjectIds || []);
  const perSubject = options && options.perSubject > 0 ? options.perSubject : LEDGER.STATE_PER_SUBJECT;
  const taken = new Map();
  const rows = [];
  for (const item of confirmedBefore(project, chapterId)) {
    const { entry } = item;
    if ((entry.kind !== 'state' && entry.kind !== 'fact') || !entry.subjectId || !wanted.has(entry.subjectId)) continue;
    const count = taken.get(entry.subjectId) || 0;
    if (count >= perSubject) continue;
    taken.set(entry.subjectId, count + 1);
    rows.push(item);
  }
  return rows;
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
 * @param {{key?: string, number?: number, entry: object}} item key: the short id of the line (K12)
 */
function formatEntryLine(item) {
  const given = isRecord(item) ? item : {};
  const entry = isRecord(given.entry) ? given.entry : {};
  const quote = lineQuote(entry.quote);
  const cells = [
    Number.isFinite(given.number) ? `Luku ${given.number}` : null,
    KIND_LABELS[entry.kind] || '',
    cell(entry.subject) || '–',
    cell(entry.text),
    quote ? `”${cell(quote)}”` : '–'
  ].filter(part => part !== null);
  return (given.key ? [given.key, ...cells] : cells).join(' | ');
}

const termCache = new Map();
// Is a name mentioned in a text, by the rule of mentions (any ending is allowed)?
function nameMentioned(text, name) {
  const key = asText(name).trim();
  if (!key || !text) return false;
  let compiled = termCache.get(key);
  if (!compiled) {
    if (termCache.size > 500) termCache.clear();
    compiled = compileTerms([key]);
    termCache.set(key, compiled);
  }
  return findTermMatches(text, compiled).length > 0;
}

/**
 * The confirmed entries of earlier chapters a continuity check is given: those whose subject is
 * mentioned in the text being checked and every Aika entry, the newest first until the character
 * budget is spent. They come back in reading order, each with a short id (K1, K2 …) and its line.
 * @param {object} project
 * @param {string} chapterId the chapter being checked
 * @param {Array<string>|Set<string>} mentionedIds Tarinakansio entry ids mentioned in the text being checked
 * @param {{chars?: number, text?: string}} [limits] chars: the budget of the lines; text: the text being
 *   checked, by which an entry whose subject has no Tarinakansio link is chosen by its name
 * @returns {{items: Array<{key: string, entry: object, chapterId: string, number: number, title: string, line: string}>,
 *   dropped: number}} dropped: entries that qualified and did not fit
 */
function selectForReview(project, chapterId, mentionedIds, limits) {
  const { chars = LEDGER.REVIEW_CHARS, text = '' } = limits || {};
  const wanted = new Set(mentionedIds || []);
  const qualifies = (entry) => entry.kind === 'time'
    || (entry.subjectId ? wanted.has(entry.subjectId) : nameMentioned(text, entry.subject));

  const candidates = confirmedBefore(project, chapterId).filter(item => qualifies(item.entry));
  const kept = [];
  let used = 0;
  let dropped = 0;
  for (const item of candidates) {
    // The key takes at most this much: counted before the keys are known
    const cost = formatEntryLine({ ...item, key: 'K0000' }).length + 1;
    if (dropped > 0 || used + cost > chars) {
      dropped += 1;
      continue;
    }
    used += cost;
    kept.push(item);
  }

  const items = kept.reverse().map((item, index) => {
    const key = `K${index + 1}`;
    return { key, ...item, line: formatEntryLine({ ...item, key }) };
  });
  return { items, dropped };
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
  stateBefore,
  selectForReview,
  formatEntryLine
};
