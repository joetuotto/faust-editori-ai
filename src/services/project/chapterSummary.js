/**
 * A chapter's summary: which text is in use, whose it is, and what the AI proposes
 *
 * The summary is the book's memory: it goes out with the requests of later chapters, and it is
 * what the card view and the split view show. So one place decides which text that is.
 *
 * The fields of a chapter (every one optional; an older file has the first three at most):
 *   synopsis           the summary in use
 *   synopsisManual     the author's own summary, typed or imported
 *   synopsisAI         the latest AI summary. While synopsisAIPending is true it is a proposal:
 *                      the author sees it with Ota käyttöön and Hylkää, and it is NOT in use
 *   synopsisAIPending  true from the moment Tee tiivistelmä stores its answer until the author decides
 *   synopsisSource     'own' | 'ai': who wrote the summary in use. An older file does not say; there
 *                      the summary is the AI's when it is the same text as synopsisAI
 *   synopsisAt, synopsisAIAt   when they changed (chapterTimes.js)
 *
 * The functions that change a chapter return a new chapter object, or the same object when
 * nothing changes. They write no times except where a time is copied (acceptProposal) or given
 * (withProposal): the app's project setter stamps the rest (stampEdits in chapterTimes.js).
 *
 * Pure functions, no DOM (test/services/chapterSummary.test.js).
 */

const SUMMARY_FIELDS = Object.freeze([
  'synopsis', 'synopsisManual', 'synopsisAI', 'synopsisAIPending', 'synopsisSource', 'synopsisAt', 'synopsisAIAt'
]);

// The words of the summary field (Tietopaneeli ▸ Luku) and of the proposal under it
const SUMMARY_TEXT = Object.freeze({
  label: 'Tiivistelmä',
  placeholder: 'Lyhyt tiivistelmä luvun tapahtumista…',
  source: Object.freeze({ own: 'Oma tiivistelmä', ai: 'Tekoälyn tiivistelmä' }),
  stale: 'Tiivistelmä on vanhempi kuin luvun teksti.',
  proposalTitle: 'Tekoälyn ehdottama tiivistelmä',
  accept: 'Ota käyttöön',
  acceptReplaces: 'Tekoälyn tiivistelmä korvaa nykyisen tiivistelmän.',
  reject: 'Hylkää',
  proposalPlace: 'Ehdotus on myös tietopaneelin Luku-välilehdellä.',
  accepted: 'Tekoälyn tiivistelmä on käytössä.',
  undo: 'Kumoa',
  untitled: 'Nimetön luku'
});

// The fields that say which text is the summary, whose it is and what is proposed (the times aside)
const STATE_FIELDS = Object.freeze(SUMMARY_FIELDS.filter(field => !field.endsWith('At')));

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const trimmed = (value) => (typeof value === 'string' ? value.trim() : '');
const isPending = (chapter) => isRecord(chapter) && chapter.synopsisAIPending === true;

// The field that holds the summary in use, and its text without the white space around it
function inUse(chapter) {
  if (isRecord(chapter)) {
    for (const field of ['synopsis', 'synopsisManual']) {
      const text = trimmed(chapter[field]);
      if (text) return { field, text };
    }
    // An AI text the author has not decided about is not the chapter's summary
    if (!isPending(chapter)) {
      const text = trimmed(chapter.synopsisAI);
      if (text) return { field: 'synopsisAI', text };
    }
  }
  return { field: null, text: '' };
}

/** The summary in use, trimmed; '' when the chapter has none. The one place that decides which field is read. */
function readSummary(chapter) {
  return inUse(chapter).text;
}

/** The summary in use as it is stored, for a field that edits it. */
function summaryText(chapter) {
  const { field } = inUse(chapter);
  return field ? chapter[field] : '';
}

/**
 * Who wrote the summary in use.
 * @returns {'own'|'ai'|null} null when the chapter has no summary
 */
function summarySource(chapter) {
  const { text } = inUse(chapter);
  if (!text) return null;
  if (chapter.synopsisSource === 'own' || chapter.synopsisSource === 'ai') return chapter.synopsisSource;
  // An older file: the AI summary writers put the same text in both fields
  return !isPending(chapter) && trimmed(chapter.synopsisAI) === text ? 'ai' : 'own';
}

/** The AI summary that waits for the author's decision; '' when there is none. */
function proposedSummary(chapter) {
  if (!isPending(chapter)) return '';
  const text = trimmed(chapter.synopsisAI);
  return text && text !== inUse(chapter).text ? text : '';
}

/**
 * The chapter with the author's own words as its summary (the chapter form and the Luku tab).
 * An unchanged text changes nothing, so a form saved as it was opened never turns an AI summary
 * into the author's own. An emptied summary stays empty: an older AI text is not read in its place.
 */
function withOwnSummary(chapter, text) {
  if (!isRecord(chapter)) return chapter;
  const value = typeof text === 'string' ? text : '';
  const now = trimmed(value);
  const { field, text: before } = inUse(chapter);

  if (now === before) {
    // White space at the ends at most: the text is kept as typed; whose it is and how old it is stay
    if (!field || chapter[field] === value) return chapter;
    return { ...chapter, [field]: value };
  }

  const next = { ...chapter, synopsis: value, synopsisManual: value };
  if (now) {
    next.synopsisSource = 'own';
  } else {
    delete next.synopsisSource;
    if (!isPending(chapter)) {
      next.synopsisAI = '';
      delete next.synopsisAIAt;
    }
  }
  return next;
}

/**
 * The chapter with the AI's summary as a proposal. The summary in use is not touched.
 * @param {object} chapter
 * @param {string} text the model's summary
 * @param {string} at ISO time of the chapter text the summary was made from (when the request started)
 */
function withProposal(chapter, text, at) {
  if (!isRecord(chapter)) return chapter;
  const value = trimmed(text);
  if (!value) return chapter;

  const current = inUse(chapter);
  const next = { ...chapter };
  // Whose the summary in use is, written down before synopsisAI gets another text
  const source = summarySource(chapter);
  if (source) next.synopsisSource = source;
  // An older file may have its summary in synopsisAI alone: it moves to synopsis and stays in use
  if (current.field === 'synopsisAI') next.synopsis = chapter.synopsisAI;

  next.synopsisAI = value;
  if (typeof at === 'string' && at) next.synopsisAIAt = at;
  else delete next.synopsisAIAt;
  // The same text as the one in use leaves nothing to decide
  if (value === current.text) delete next.synopsisAIPending;
  else next.synopsisAIPending = true;
  return next;
}

/**
 * Ota käyttöön: the proposal becomes the summary in use, in place of any earlier one. The summary
 * is as old as the text it was made from, so its time is the proposal's.
 */
function acceptProposal(chapter) {
  const text = proposedSummary(chapter);
  if (!text) return chapter;
  const next = { ...chapter, synopsis: text, synopsisManual: '', synopsisSource: 'ai' };
  delete next.synopsisAIPending;
  if (typeof chapter.synopsisAIAt === 'string' && chapter.synopsisAIAt) next.synopsisAt = chapter.synopsisAIAt;
  return next;
}

/** Hylkää: the proposal is dropped. The summary in use stays as it is. */
function rejectProposal(chapter) {
  if (!isPending(chapter)) return chapter;
  const next = { ...chapter, synopsisAI: '' };
  delete next.synopsisAIPending;
  delete next.synopsisAIAt;
  return next;
}

/** The summary fields of a chapter as they are now, for restoreSummary. */
function summaryFieldsOf(chapter) {
  const saved = {};
  if (!isRecord(chapter)) return saved;
  for (const field of SUMMARY_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(chapter, field)) saved[field] = chapter[field];
  }
  return saved;
}

/** The chapter with its summary fields as summaryFieldsOf noted them (Kumoa after Ota käyttöön). */
function restoreSummary(chapter, saved) {
  if (!isRecord(chapter) || !isRecord(saved)) return chapter;
  const next = { ...chapter };
  for (const field of SUMMARY_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(saved, field)) next[field] = saved[field];
    else delete next[field];
  }
  return next;
}

/**
 * True while the chapter's summary, its source and its proposal are what `other` has. The times
 * are left out: the app's setter writes them after the function that made `other` returned.
 * Kumoa after Ota käyttöön is offered, and acts, only while this holds for the chapter as the
 * acceptance left it: once the summary has been edited or another proposal has arrived, putting
 * the earlier fields back would destroy that newer text.
 */
function sameSummary(chapter, other) {
  if (!isRecord(chapter) || !isRecord(other)) return false;
  return STATE_FIELDS.every(field => chapter[field] === other[field]);
}

/**
 * The second line of the notice 'Tekoälyn tiivistelmä on käytössä.' when the proposal took the
 * place of the author's own summary: it says what was replaced and where. That notice stays
 * until it is closed, so the author's own words are never lost to a timer.
 */
function replacedOwnNote(chapter) {
  const title = trimmed(isRecord(chapter) ? chapter.title : '') || SUMMARY_TEXT.untitled;
  return `Se korvasi oman tiivistelmäsi luvussa ”${title}”.`;
}

/**
 * The one line under the summary field: whose the summary is and, when the text has changed
 * since, that it is older than the text.
 * @param {object} chapter
 * @param {'none'|'fresh'|'stale'|'unknown'} state summaryState(chapter) of chapterTimes.js
 * @returns {{ source: string, stale: string, text: string }} text is '' when there is nothing to say
 */
function summaryLine(chapter, state) {
  const who = summarySource(chapter);
  const source = who ? SUMMARY_TEXT.source[who] : '';
  const stale = source && state === 'stale' ? SUMMARY_TEXT.stale : '';
  return { source, stale, text: [source, stale].filter(Boolean).join(' · ') };
}

module.exports = {
  SUMMARY_FIELDS,
  SUMMARY_TEXT,
  readSummary,
  summaryText,
  summarySource,
  proposedSummary,
  withOwnSummary,
  withProposal,
  acceptProposal,
  rejectProposal,
  summaryFieldsOf,
  restoreSummary,
  sameSummary,
  replacedOwnNote,
  summaryLine
};
