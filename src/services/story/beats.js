/**
 * Runko: the scene outline of a chapter (long-manuscript stage P8)
 *
 * A chapter's outline is an ordered list of steps (askeleet), one sentence each: what happens.
 * `chapter.beats` is `[{ id, text, done, draftedAt }]`: `done` says the step is written in the
 * chapter, `draftedAt` (ISO time) when a draft of Magnum Opus was accepted for it (null when the
 * author marked it by hand or it was never written). An old file has no field: no outline.
 *
 * Ehdota runko proposes steps; a proposal is not part of the outline until the author accepts it,
 * one at a time or all at once, and an accepted step goes after the steps that are there. The
 * proposals wait in `chapter.beatProposals` (`[{ id, text }]`, with `beatProposalsAt`, the time the
 * run started) until they are accepted or rejected, so they also survive a save and a reopen.
 *
 * The text of a step is the author's own (or what the author accepted) and is never sent for a
 * chapter marked "Ei tekoälylle": the outline goes to a model only as the instruction of its own
 * chapter's step (outlinePass.js), and the context builder refuses such a chapter.
 *
 * Pure functions, no DOM; every write returns a new list or chapter (test/services/beats.test.js).
 */

const { formatCount } = require('../format.fi.js');

const BEATS = Object.freeze({
  // An outline is a plan of scenes, not a chapter's text: a cap keeps a pasted text from becoming one
  MAX_BEATS: 40,
  MAX_TEXT: 400,
  MAX_PROPOSALS: 8
});

const BEATS_TEXT = Object.freeze({
  title: 'Runko',
  hint: 'Runko on luvun kohtaukset askelina: yksi virke kukin, mitä tapahtuu. Magnum Opus kirjoittaa luvun rungosta askel kerrallaan.',
  noOutlineHint: 'Luvulla ei ole vielä runkoa. Lisää askeleet, niin Magnum Opus kirjoittaa luvun niistä askel kerrallaan.',
  addPlaceholder: 'Mitä tapahtuu…',
  addLabel: 'Uusi askel',
  add: 'Lisää askel',
  editLabel: 'Askeleen teksti',
  up: 'Siirrä askelta ylemmäs',
  down: 'Siirrä askelta alemmas',
  // The reason of the disabled move on the first and the last step (menu spec B.8; the final review, S2-09: the title
  // was the action's name), as the sidebar's chapter buttons say it (`Luku on jo ensimmäinen`)
  upFirst: 'Askel on jo ensimmäinen.',
  downLast: 'Askel on jo viimeinen.',
  remove: 'Poista askel',
  markDone: 'Merkitse kirjoitetuksi',
  markOpen: 'Merkitse kirjoittamattomaksi',
  done: 'kirjoitettu',
  draftedTip: 'Kirjoitettu tekoälyn luonnoksesta, jonka hyväksyit',
  editTip: 'Muokkaa askelta',
  full: 'Rungossa on jo enimmäismäärä askelia.',
  proposals: 'Ehdotetut askeleet',
  proposalsHint: 'Ehdotus tulee runkoon vasta, kun hyväksyt sen. Hyväksytyt askeleet lisätään rungon loppuun.',
  accept: 'Hyväksy',
  reject: 'Hylkää',
  acceptAll: 'Hyväksy kaikki',
  rejectAll: 'Hylkää kaikki',
  cardEmpty: 'Lisää runko…',
  cardTip: 'Avaa luvun runko',
  cardTitle: 'Runko',
  // The P11 follow-up 2: a disabled control says why (review C-08 of stage P8), and a removed step can be brought back
  // (A-09: the step, also one written from an accepted draft, was gone at once)
  addFirst: 'Kirjoita ensin askel.',
  removed: (number) => `Askel ${number} poistettiin.`,
  // Several removals in a row: Kumoa takes them back one at a time, the last first (fix round 1 of the P11 follow-up 2,
  // review A-01)
  removedMany: (count) => `${formatCount(count)} askelta poistettiin. Kumoa palauttaa ne yksi kerrallaan.`,
  undoRemove: 'Kumoa',
  undoRemoveTip: 'Palauta poistettu askel paikalleen',
  // The final review, S2-05: at 39 of 40 steps Hyväksy kaikki (7) added one and said nothing of the six left. When not all
  // proposals fit, the button says how many it takes and its title how many wait
  acceptFirst: (n) => (n === 1 ? 'Hyväksy ensimmäinen' : `Hyväksy ${formatCount(n)} ensimmäistä`),
  acceptFirstTip: (room, left) => `Runkoon mahtuu vielä ${room === 1 ? '1 askel' : `${formatCount(room)} askelta`}. ${left === 1 ? '1 ehdotus jää' : `${formatCount(left)} ehdotusta jää`} odottamaan.`,
  // Ehdota runko in a nonfiction project (the final review, S3-F06): a chapter's outline is what it treats, not scenes
  hintNonfiction: 'Runko on luvun sisältö askelina: yksi virke kukin, mitä luvussa käsitellään. Magnum Opus kirjoittaa luvun rungosta askel kerrallaan.',
  addPlaceholderNonfiction: 'Mitä käsitellään…'
});

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const asText = (value) => (typeof value === 'string' ? value : '');
const isTime = (value) => typeof value === 'string' && value !== '' && !Number.isNaN(Date.parse(value));

/** A step's text as it is stored: one line, spaces folded, at most MAX_TEXT characters. */
function cleanText(value) {
  const text = asText(value).replace(/\s+/g, ' ').trim();
  return text.length > BEATS.MAX_TEXT ? text.slice(0, BEATS.MAX_TEXT).trimEnd() : text;
}

// Two texts are the same step when they read the same without case and spacing
const fold = (value) => cleanText(value).toLowerCase().replace(/[.!?…]+$/u, '');

/**
 * The outline as it is stored, from whatever a file holds. An entry that is not a record or has no
 * text is left out; an id that is missing or repeated gets a new one; `done` is a boolean and
 * `draftedAt` an ISO time or null. Never more than MAX_BEATS.
 * @returns {{id: string, text: string, done: boolean, draftedAt: string|null}[]}
 */
function normalizeBeats(list) {
  const out = [];
  const seen = new Set();
  for (const entry of Array.isArray(list) ? list : []) {
    if (!isRecord(entry)) continue;
    const text = cleanText(entry.text);
    if (!text) continue;
    let id = typeof entry.id === 'string' && entry.id.trim() !== '' ? entry.id.trim() : '';
    if (!id || seen.has(id)) id = makeBeatId(out, seen);
    seen.add(id);
    out.push({ id, text, done: entry.done === true, draftedAt: isTime(entry.draftedAt) ? entry.draftedAt : null });
    if (out.length >= BEATS.MAX_BEATS) break;
  }
  return out;
}

/**
 * The id a step read from a file gets when it has none (or one another step has): b1, b2, … by the highest
 * number in use. The same list gives the same ids every time it is read, which is what reading needs.
 * @param {Array} beats
 * @param {Iterable<string>} [taken] more ids that are in use (the proposals of the chapter)
 */
function makeBeatId(beats, taken) {
  const ids = new Set(Array.from(taken || []));
  for (const beat of Array.isArray(beats) ? beats : []) if (isRecord(beat) && typeof beat.id === 'string') ids.add(beat.id);
  let top = 0;
  for (const id of ids) {
    const match = /^b(\d+)$/.exec(id);
    if (match) top = Math.max(top, Number(match[1]));
  }
  let next = top + 1;
  while (ids.has(`b${next}`)) next += 1;
  return `b${next}`;
}

// The last stamp newBeatId gave: the ids of this session only grow
let lastStamp = 0;

/**
 * The id of a step the author (or an accepted proposal) adds: one that no step of the chapter has had in this
 * session. A step's id is how a draft of Magnum Opus knows its step (outlineRun.js), so an id is never given
 * again after its step was removed: a draft accepted later would mark a step that was never written (review of
 * the stage, C-03). `b-` and a time in base 36 that only grows; never of the form b1, b2 of makeBeatId.
 * @param {Array} beats
 * @param {Iterable<string>} [taken] more ids that are in use (the proposals of the chapter)
 * @param {() => number} [clock] milliseconds (Date.now)
 */
function newBeatId(beats, taken, clock = Date.now) {
  const ids = new Set(Array.from(taken || []));
  for (const beat of Array.isArray(beats) ? beats : []) if (isRecord(beat) && typeof beat.id === 'string') ids.add(beat.id);
  const time = Number(typeof clock === 'function' ? clock() : Date.now());
  let stamp = Math.max(Number.isFinite(time) ? Math.floor(time) : 0, lastStamp + 1);
  while (ids.has(`b-${stamp.toString(36)}`)) stamp += 1;
  lastStamp = stamp;
  return `b-${stamp.toString(36)}`;
}

/**
 * A step added: at the end, or at `index`. An empty text adds nothing, and nor does a full outline.
 * @param {Array} beats
 * @param {string} text
 * @param {{id?: string, index?: number, taken?: Iterable<string>}} [options]
 */
function addBeat(beats, text, options = {}) {
  const list = normalizeBeats(beats);
  const clean = cleanText(text);
  if (!clean || list.length >= BEATS.MAX_BEATS) return list;
  const id = typeof options.id === 'string' && options.id && !list.some(beat => beat.id === options.id)
    ? options.id
    : newBeatId(list, options.taken);
  const beat = { id, text: clean, done: false, draftedAt: null };
  const at = Number.isInteger(options.index) ? Math.max(0, Math.min(list.length, options.index)) : list.length;
  return [...list.slice(0, at), beat, ...list.slice(at)];
}

/** A step's text changed. An empty text keeps the step as it was (the author removes a step by its button). */
function editBeat(beats, id, text) {
  const list = normalizeBeats(beats);
  const clean = cleanText(text);
  if (!clean) return list;
  return list.map(beat => (beat.id === id && beat.text !== clean ? { ...beat, text: clean } : beat));
}

/** A step moved up (delta -1) or down (delta 1); at either end of the list nothing moves. */
function moveBeat(beats, id, delta) {
  const list = normalizeBeats(beats);
  const from = list.findIndex(beat => beat.id === id);
  const step = delta < 0 ? -1 : delta > 0 ? 1 : 0;
  const to = from + step;
  if (from === -1 || step === 0 || to < 0 || to >= list.length) return list;
  const next = list.slice();
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

/** A step removed. */
function removeBeat(beats, id) {
  return normalizeBeats(beats).filter(beat => beat.id !== id);
}

/**
 * A removed step put back where it stood (Kumoa of Poista askel, the P11 follow-up 2): its own id, text, mark and
 * draftedAt. Nothing changes when a step of that id is there again, or the outline is full.
 * @param {Array} beats
 * @param {{id: string, text: string, done?: boolean, draftedAt?: string|null}} beat the step as it was removed
 * @param {number} index its place in the list before it was removed
 */
function restoreBeat(beats, beat, index) {
  const list = normalizeBeats(beats);
  if (!isRecord(beat) || typeof beat.id !== 'string' || !beat.id || list.some(item => item.id === beat.id)) return list;
  const text = cleanText(beat.text);
  if (!text || list.length >= BEATS.MAX_BEATS) return list;
  const at = Number.isInteger(index) ? Math.max(0, Math.min(list.length, index)) : list.length;
  const back = { id: beat.id, text, done: beat.done === true, draftedAt: isTime(beat.draftedAt) ? beat.draftedAt : null };
  return [...list.slice(0, at), back, ...list.slice(at)];
}

/**
 * The removals Kumoa can take back, the last one last (fix round 1 of the P11 follow-up 2, review A-01: only the last
 * removal could be undone, so three quick presses of × lost two steps without a question). A removal adds itself with its
 * place in the list it was removed from; taken back in the reverse order, each step returns to where it stood. Another
 * act on the outline, or another chapter, starts the list again (the places belong to the outline as it stood). At most
 * BEATS.MAX_BEATS are kept, the oldest go first.
 * @param {Array<{beat: object, index: number}>} removals
 * @param {object} beat the step as it was removed
 * @param {number} index its place before it was removed
 */
function rememberRemoval(removals, beat, index) {
  const list = Array.isArray(removals) ? removals.filter(item => isRecord(item) && isRecord(item.beat)) : [];
  if (!isRecord(beat)) return list;
  return [...list, { beat, index: Number.isInteger(index) && index >= 0 ? index : list.length }].slice(-BEATS.MAX_BEATS);
}

/** The line over Kumoa: `Askel 2 poistettiin.`, or for several `3 askelta poistettiin. Kumoa palauttaa …`; '' for none. */
function removalLine(removals) {
  const list = Array.isArray(removals) ? removals.filter(item => isRecord(item) && isRecord(item.beat)) : [];
  if (list.length === 0) return '';
  if (list.length === 1) return BEATS_TEXT.removed(formatCount(list[0].index + 1));
  return BEATS_TEXT.removedMany(list.length);
}

/**
 * A step marked written (done true) or not written (done false). `draftedAt` is changed only when it
 * is given: the time a draft was accepted for the step, or null when that accept was undone. Marking
 * by hand leaves it as it is.
 */
function markDone(beats, id, done = true, options = {}) {
  const list = normalizeBeats(beats);
  const touchTime = Object.prototype.hasOwnProperty.call(options || {}, 'draftedAt');
  const time = touchTime && isTime(options.draftedAt) ? options.draftedAt : null;
  return list.map((beat) => {
    if (beat.id !== id) return beat;
    const next = { ...beat, done: done === true };
    if (touchTime) next.draftedAt = time;
    return next;
  });
}

/** The first step that is not written yet, or null when there is none (no outline, or every step done). */
function nextBeat(beats) {
  return normalizeBeats(beats).find(beat => !beat.done) || null;
}

/** Where a step stands: { index (0-based), total }, or null when the list has no such step. */
function beatPosition(beats, id) {
  const list = normalizeBeats(beats);
  const index = list.findIndex(beat => beat.id === id);
  return index === -1 ? null : { index, total: list.length };
}

/** '1 askel', '4 askelta', '1 200 askelta'. */
function beatCount(n) {
  const value = Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
  return value === 1 ? '1 askel' : `${formatCount(value)} askelta`;
}

/** What a chapter's card says of its outline: 'Runko: 4 askelta', or null when it has none. */
function outlineLabel(beats) {
  const list = normalizeBeats(beats);
  return list.length > 0 ? `${BEATS_TEXT.cardTitle}: ${beatCount(list.length)}` : null;
}

/** The count line of the Runko section: '4 askelta · 2 kirjoitettu', or '' for no outline. */
function outlineSummary(beats) {
  const list = normalizeBeats(beats);
  if (list.length === 0) return '';
  const done = list.filter(beat => beat.done).length;
  return done > 0 ? `${beatCount(list.length)} · ${formatCount(done)} ${BEATS_TEXT.done}` : beatCount(list.length);
}

// ---------------------------------------------------------------------------
// Proposals of Ehdota runko
// ---------------------------------------------------------------------------

/** The proposals a chapter holds: [{ id, text }], at most MAX_PROPOSALS, none twice. */
function normalizeProposals(list) {
  const out = [];
  const seen = new Set();
  const texts = new Set();
  for (const entry of Array.isArray(list) ? list : []) {
    if (!isRecord(entry)) continue;
    const text = cleanText(entry.text);
    if (!text || texts.has(fold(text))) continue;
    let id = typeof entry.id === 'string' && entry.id.trim() !== '' ? entry.id.trim() : '';
    if (!id || seen.has(id)) id = `p${out.length + 1}`;
    while (seen.has(id)) id = `${id}x`;
    seen.add(id);
    texts.add(fold(text));
    out.push({ id, text });
    if (out.length >= BEATS.MAX_PROPOSALS) break;
  }
  return out;
}

/** The proposals of a chapter that wait for the author's decision. */
function proposalsOf(chapter) {
  return isRecord(chapter) ? normalizeProposals(chapter.beatProposals) : [];
}

/**
 * The chapter with a run's proposals waiting. A step that the outline already has (the same words) is
 * not proposed again. `at` is the time the run started. An empty list leaves no proposal field.
 */
function withProposals(chapter, texts, at) {
  if (!isRecord(chapter)) return chapter;
  const have = new Set(normalizeBeats(chapter.beats).map(beat => fold(beat.text)));
  const fresh = (Array.isArray(texts) ? texts : [])
    .map(cleanText)
    .filter(text => text && !have.has(fold(text)))
    .map((text, index) => ({ id: `p${index + 1}`, text }));
  const proposals = normalizeProposals(fresh);
  const { beatProposals, beatProposalsAt, ...rest } = chapter;
  if (proposals.length === 0) return rest;
  return { ...rest, beatProposals: proposals, beatProposalsAt: isTime(at) ? at : null };
}

// The chapter without the proposals that were decided; the field goes with the last one
function leaving(chapter, remaining) {
  const { beatProposals, beatProposalsAt, ...rest } = chapter;
  return remaining.length > 0 ? { ...rest, beatProposals: remaining, beatProposalsAt: chapter.beatProposalsAt || null } : rest;
}

/**
 * Accept proposals: each goes after the steps that are there, in the order proposed. `ids` null takes
 * them all. A proposal that no longer fits a full outline stays a proposal.
 */
function acceptProposals(chapter, ids = null) {
  if (!isRecord(chapter)) return chapter;
  const wanted = ids == null ? null : new Set(Array.isArray(ids) ? ids : [ids]);
  let beats = normalizeBeats(chapter.beats);
  const taken = new Set(beats.map(beat => beat.id));
  const remaining = [];
  for (const proposal of proposalsOf(chapter)) {
    if (wanted && !wanted.has(proposal.id)) {
      remaining.push(proposal);
      continue;
    }
    if (beats.length >= BEATS.MAX_BEATS) {
      remaining.push(proposal);
      continue;
    }
    const before = beats.length;
    beats = addBeat(beats, proposal.text, { taken });
    if (beats.length > before) taken.add(beats[beats.length - 1].id);
  }
  return { ...leaving(chapter, remaining), beats };
}

/**
 * The button that accepts every proposal (Hyväksy kaikki), as the Runko section shows it: its label, whether it is
 * disabled and its title (the reason, menu spec B.8, or what is left when not all fit). With room for fewer than all, it
 * names how many it takes (`Hyväksy 3 ensimmäistä`) and its title says how many wait; acceptProposals takes them in
 * order and leaves the rest as proposals (the final review, S2-05).
 * @param {number} beatCount the steps of the outline now
 * @param {number} proposalCount the proposals waiting
 * @returns {{label: string, disabled: boolean, title: string|undefined}}
 */
function acceptAllCommand(beatCount, proposalCount) {
  const count = Number.isFinite(proposalCount) && proposalCount > 0 ? Math.floor(proposalCount) : 0;
  const room = Math.max(0, BEATS.MAX_BEATS - (Number.isFinite(beatCount) ? Math.floor(beatCount) : 0));
  const all = `${BEATS_TEXT.acceptAll} (${formatCount(count)})`;
  if (room === 0) return { label: all, disabled: true, title: BEATS_TEXT.full };
  if (room >= count) return { label: all, disabled: false, title: undefined };
  return { label: BEATS_TEXT.acceptFirst(room), disabled: false, title: BEATS_TEXT.acceptFirstTip(room, count - room) };
}

/** Reject proposals: `ids` null rejects them all. Nothing of the outline changes. */
function rejectProposals(chapter, ids = null) {
  if (!isRecord(chapter)) return chapter;
  const wanted = ids == null ? null : new Set(Array.isArray(ids) ? ids : [ids]);
  return leaving(chapter, proposalsOf(chapter).filter(proposal => wanted && !wanted.has(proposal.id)));
}

module.exports = {
  BEATS,
  BEATS_TEXT,
  normalizeBeats,
  makeBeatId,
  newBeatId,
  addBeat,
  editBeat,
  moveBeat,
  removeBeat,
  restoreBeat,
  rememberRemoval,
  removalLine,
  markDone,
  nextBeat,
  beatPosition,
  beatCount,
  outlineLabel,
  outlineSummary,
  normalizeProposals,
  proposalsOf,
  withProposals,
  acceptProposals,
  acceptAllCommand,
  rejectProposals
};
