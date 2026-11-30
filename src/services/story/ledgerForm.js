/**
 * The form of Jatkuvuuskirja (a new entry by hand, Kirjaa valinta…, Muokkaa): what LedgerPanel.js used to decide inside
 * the component (P11 follow-up 2: reviews C-06, C-09, C-10, A-06, A-07 and A-08 of stage P4).
 *
 *   trimmedSelection(selection)        the selection as a quote without the spaces at its ends, with its offsets
 *   quoteAsShown(quote)                a quote on one line as the author sees the sentence: no Markdown marks (A-07)
 *   openFormValues(values, lastKind)   a form's fields when it opens, with what it opened with (`initial`)
 *   changedForm(form, patch, codex, lemmas)   a typed name links itself until the author picks the link (C-05)
 *   formChanged(form)                  has the author changed anything since the form opened (C-10)
 *   formView(form, where)              the view that shows the open form when the one on screen does not (fix round 1)
 *   replaceQuestion(form, where)       the question before such a form is replaced; it names an unseen form's chapter
 *   nextKind(form, lastKind)           the kind the next new entry's form opens with: the last new entry's (A-08)
 *   planSave(form, context)            what Tallenna / Luo kirjaus does: a refusal said in the form, or the chapter and
 *                                      the change to write (C-06: Muokkaa refuses a typed quote that is not in the
 *                                      text with the new-entry form's sentence)
 *
 * Pure: no React, no DOM (test/services/ledgerForm.test.js). The rules of an entry are ledger.js's.
 */

const {
  LEDGER, LEDGER_TEXT, normalizeLedger, reanchorLedger, editEntry, addEntry, anchorQuoteIn, linkSubject, rememberedPlace
} = require('./ledger.js');
const { findChapter } = require('../project/chapterTimes.js');
const { plainView } = require('../../editor/plainView.js');

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const asText = (value) => (typeof value === 'string' ? value : '');

// The fields the author edits; a form remembers them as they were when it opened
const FIELDS = Object.freeze(['kind', 'subject', 'subjectId', 'text', 'quote', 'note']);

const FORM_TEXT = Object.freeze({
  // Another form is about to replace one with changes in it (review C-10 of stage P4)
  replaceTitle: 'Hylätäänkö kirjauksen muutokset?',
  replaceMessage: 'Avoimessa lomakkeessa on tallentamattomia muutoksia. Ne katoavat, jos avaat toisen kirjauksen.',
  // The same when the form is out of sight (another chapter opened, another view): it names the form's chapter, and
  // Jatka muokkausta brings the form back into view (fix round 1 of the P11 follow-up 2, review C-06)
  replaceAway: (title) => `${title ? `Luvun ”${title}” kirjauksen lomakkeessa` : 'Kirjauksen lomakkeessa'} on tallentamattomia muutoksia. Ne katoavat, jos avaat toisen kirjauksen. Jatka muokkausta tuo lomakkeen näkyviin.`,
  replaceConfirm: 'Hylkää muutokset',
  replaceCancel: 'Jatka muokkausta'
});

/** A selection without the spaces and line breaks at its ends, with its offsets; null when nothing is selected. */
function trimmedSelection(selection) {
  if (!isRecord(selection) || typeof selection.text !== 'string') return null;
  const lead = selection.text.length - selection.text.trimStart().length;
  const quote = selection.text.trim();
  if (!quote || !Number.isInteger(selection.start)) return null;
  return { quote, from: selection.start + lead, to: selection.start + lead + quote.length };
}

/**
 * A quote as the panel shows it: on one line, as the author sees the sentence in the manuscript. A quote taken from bold
 * or italic text keeps its stored words (the marks are part of the chapter's text, and the place is found by them); only
 * what is shown is without them (review A-07 of stage P4: `”**Aino** nosti laukkunsa …”`).
 */
// The emphasis marks of the manuscript (**lihavointi**, *kursiivi*, __ and _ alike): a pair around words, and a mark left
// alone where a quote begins or ends inside the emphasis (”**Aino nosti”)
const BOLD = /(\*\*|__)(?=\S)([\s\S]*?\S)\1/g;
const ITALIC = /(?<![\p{L}\p{N}*_])([*_])(?=\S)([^*_\n]*?\S)\1(?![\p{L}\p{N}*_])/gu;
const LONE = /\*\*|__|(?<![\p{L}\p{N}])\*(?=\p{L})|(?<=[\p{L}\p{N}.,!?])\*(?![\p{L}\p{N}])/gu;

function quoteAsShown(quote) {
  return plainView(asText(quote)).text
    .replace(BOLD, '$2')
    .replace(ITALIC, '$2')
    .replace(LONE, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The fields of a form that opens. `values` gives the mode and what the form opens with; a new form's kind is the last
 * new entry's (nextKind). `initial` keeps the fields as they opened, for formChanged.
 * @param {object} values
 * @param {string} lastKind
 */
function openFormValues(values, lastKind) {
  const form = {
    mode: 'new', chapterId: null, entryId: null, kind: lastKind || 'fact', subject: '', subjectId: null,
    linkTouched: false, text: '', quote: '', from: null, to: null, note: '', error: null, ...(isRecord(values) ? values : {})
  };
  form.initial = Object.fromEntries(FIELDS.map(field => [field, form[field] === undefined ? null : form[field]]));
  return form;
}

/**
 * The form with the author's change. A typed name links itself to Tarinakansio until the author picks the link by hand
 * (`linkTouched`); a change clears the form's refusal.
 */
function changedForm(form, patch, codex, lemmas) {
  if (!isRecord(form)) return form;
  const given = isRecord(patch) ? patch : {};
  const next = { ...form, ...given, error: null };
  if (typeof given.subject === 'string' && !next.linkTouched) next.subjectId = linkSubject(given.subject, codex, lemmas);
  return next;
}

const same = (a, b) => (a === null || a === undefined ? '' : a) === (b === null || b === undefined ? '' : b);

/**
 * True when a field of the form differs from what it opened with: closing it would lose the author's words. A link the
 * author did not pick follows the name by itself (and Voikko's answer may move it), so it is not a change of its own
 * (fix round 1 of the P11 follow-up 2, review C-11).
 */
function formChanged(form) {
  if (!isRecord(form)) return false;
  const initial = isRecord(form.initial) ? form.initial : {};
  return FIELDS.filter(field => field !== 'subjectId' || form.linkTouched === true).some((field) => {
    const now = form[field];
    const was = initial[field];
    return typeof now === 'string' || typeof was === 'string' ? asText(now).trim() !== asText(was).trim() : !same(now, was);
  });
}

const VIEWS = Object.freeze(['chapter', 'book', 'promises']);

/**
 * The view of the panel that shows the open form, when the view on screen does not (fix round 1 of the P11 follow-up 2,
 * review C-06). A form of a new entry stands in Tämä luku of its chapter (another chapter closes it). A form of Muokkaa
 * stands at its entry's row: in Koko kirja always, in Tämä luku while its chapter is open, in Avoimet lupaukset when it
 * was opened there (`form.view`) or its entry is one of the open promises listed there (`where.listed`, the lead's close:
 * the verifier's N-1). Out of sight, it is shown where it was opened, or in Koko kirja when that was Tämä luku of a
 * chapter no longer open.
 * @param {object|null} form
 * @param {{chapterId?: string|null, view?: string, listed?: string[]}} where the open chapter, the view on screen and the
 *   ids of the entries Avoimet lupaukset lists
 * @returns {'chapter'|'book'|'promises'|null}
 */
function formView(form, where) {
  if (!isRecord(form)) return null;
  const ctx = isRecord(where) ? where : {};
  const here = form.chapterId != null && form.chapterId === ctx.chapterId;
  if (form.mode !== 'edit') return here && ctx.view !== 'chapter' ? 'chapter' : null;
  const opened = VIEWS.includes(form.view) ? form.view : 'chapter';
  const listed = Array.isArray(ctx.listed) && ctx.listed.includes(form.entryId);
  const shown = ctx.view === 'book' || (ctx.view === 'chapter' && here) || (ctx.view === 'promises' && (opened === 'promises' || listed));
  if (shown) return null;
  return opened === 'promises' ? 'promises' : here ? 'chapter' : 'book';
}

/**
 * The question asked before a form with the author's changes is replaced (review C-10 of stage P4). When the form is out
 * of sight (formView), the message names the form's chapter and says that Jatka muokkausta shows it.
 * @param {object} form
 * @param {{chapterId?: string|null, view?: string, project?: object}} where
 * @returns {{title: string, message: string, confirm: string, cancel: string, away: boolean}}
 */
function replaceQuestion(form, where) {
  const ctx = isRecord(where) ? where : {};
  const away = formView(form, ctx) !== null;
  const chapter = away && isRecord(form) ? findChapter(ctx.project && ctx.project.structure, form.chapterId) : null;
  const title = chapter ? asText(chapter.title).trim() : '';
  return {
    title: FORM_TEXT.replaceTitle,
    message: away ? FORM_TEXT.replaceAway(title) : FORM_TEXT.replaceMessage,
    confirm: FORM_TEXT.replaceConfirm,
    cancel: FORM_TEXT.replaceCancel,
    away
  };
}

/** The kind the next new entry's form opens with: a new entry's kind, never that of an edited one (review A-08). */
function nextKind(form, lastKind) {
  if (!isRecord(form) || form.mode === 'edit' || typeof form.kind !== 'string') return lastKind;
  return form.kind;
}

// A chapter's stored entries on its stored text: what every write starts from
const storedLedger = (chapter, deps) => reanchorLedger({ ledger: normalizeLedger(chapter.ledger) }, asText(chapter.content), deps);

/**
 * What Tallenna (Muokkaa) or Luo kirjaus does with the form. A refusal is said in the form and nothing is written:
 * no sentence, a quote over the limit, a quote that is not in the chapter's text (a new entry's; and in Muokkaa a quote
 * the author changed, review C-06 of stage P4: the same sentence as the new-entry form). Muokkaa may keep a quote that
 * no longer stands in the text (the entry then shows Lähde muuttunut, as before) and may clear it (Ei lainausta).
 * @param {object} form the panel's form
 * @param {{chapter?: object, chapterId?: string|null, text?: string, project?: object, codex?: Array, lemmas?: Map|null,
 *   deps?: object, now?: string}} context chapter and text: the open chapter and its live text; project: where a form of
 *   another chapter finds its chapter (an edit from Koko kirja)
 * @returns {{error: string}|{chapterId: string, apply: (chapter: object) => object}}
 */
function planSave(form, context) {
  const ctx = isRecord(context) ? context : {};
  if (!isRecord(form)) return { error: LEDGER_TEXT.textMissing };
  if (!asText(form.text).trim()) return { error: LEDGER_TEXT.textMissing };
  const quote = asText(form.quote).trim();
  if (quote.length > LEDGER.QUOTE_MAX_CHARS) return { error: LEDGER_TEXT.quoteTooLong };
  const deps = ctx.deps;
  const open = form.chapterId === ctx.chapterId && isRecord(ctx.chapter);
  const chapter = open
    ? { ...ctx.chapter, content: typeof ctx.text === 'string' ? ctx.text : asText(ctx.chapter.content) }
    : findChapter(ctx.project && ctx.project.structure, form.chapterId);

  if (form.mode === 'edit') {
    const before = asText(isRecord(form.initial) ? form.initial.quote : '').trim();
    if (quote && quote !== before && chapter) {
      const stood = Number.isInteger(form.from) ? form.from : (rememberedPlace(form) || {}).from;
      const place = anchorQuoteIn(asText(chapter.content), quote, { near: Number.isInteger(stood) ? stood : undefined }, deps);
      if (!place.located) return { error: LEDGER_TEXT.quoteNotFound };
    }
    const patch = { kind: form.kind, subject: form.subject, subjectId: form.subjectId, text: form.text, quote: form.quote, note: form.note };
    return {
      chapterId: form.chapterId,
      apply: (ch) => {
        const stored = storedLedger(ch, deps);
        const next = editEntry(stored, form.entryId, patch, { text: asText(ch.content), deps });
        return next === stored ? ch : { ...ch, ledger: next };
      }
    };
  }

  const fields = { kind: form.kind, subject: form.subject, subjectId: form.subjectId, text: form.text, quote: form.quote, from: form.from, to: form.to };
  const meta = { codex: ctx.codex, lemmas: ctx.lemmas || null, deps };
  // A new entry is made in the open chapter: checked first on what is on screen
  if (open) {
    const check = addEntry(chapter, fields, meta);
    if (!check.entry) {
      return { error: check.reason === 'quote' ? LEDGER_TEXT.quoteNotFound : check.reason === 'long' ? LEDGER_TEXT.quoteTooLong : LEDGER_TEXT.textMissing };
    }
  }
  return {
    chapterId: form.chapterId,
    apply: (ch) => {
      const made = addEntry(ch, fields, { ...meta, now: ctx.now });
      return made.entry ? { ...ch, ledger: made.ledger } : ch;
    }
  };
}

module.exports = {
  FORM_TEXT,
  trimmedSelection,
  quoteAsShown,
  openFormValues,
  changedForm,
  formChanged,
  formView,
  replaceQuestion,
  nextKind,
  planSave
};
