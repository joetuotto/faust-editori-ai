/**
 * What the old AI paths of app.js share (the callers of claude-api and claude-api-stream)
 *
 * Kept out of the component so that Jest reads it: the reason in
 * '<Toiminto> epäonnistui: <syy>.', the sentences that are shown as they are
 * instead of a failure (a stop, the "Tekoäly pois" switch, the "Ei tekoälylle"
 * wire guard), the plan of a whole-book run of Magnum Opus that leaves the
 * chapters marked "Ei tekoälylle" out, and the guard that sends a result of
 * voice editing, the Hybrid rewrite or the Liminal Engine back to the text it
 * was made for (contracts.md 10.2 and 11.2 C, rule 14). Also the answer
 * language of the old prompts (menu spec D.7), the summary fields that
 * Analysoi luku writes, and what Magnum Opus is told about the chapter it
 * writes (chapterOutline). Tee tiivistelmä left for the request layer in the
 * long-manuscript stage P2 (summaryPass.js).
 *
 * Pure functions, no DOM (test/services/oldPaths.test.js).
 */

const { AI_OFF_SENTENCE } = require('../format.fi.js');
const { reasonText } = require('./aiClient.js');
const { relocateTarget } = require('../../editor/suggestionModel.js');
const { readSummary, summarySource, summaryText, proposedSummary } = require('../project/chapterSummary.js');
const { stripTodos } = require('./contextBuilder.js');

/**
 * The reason in '<Toiminto> epäonnistui: <syy>.' (menu spec B.12): one trailing
 * full stop is left to the template, and a missing or English placeholder
 * reason reads 'tuntematon virhe'.
 */
function failureReason(error) {
  const text = String((error && error.message) || error || '').trim().replace(/\.+$/, '');
  if (!text || /^unknown error$/i.test(text)) return 'tuntematon virhe';
  return text;
}

// The kind of notification of each sentence that is not a failure of the action (R-72)
const AS_IS_KINDS = {
  [reasonText('cancelled')]: 'info',          // Pyyntö pysäytettiin.
  [AI_OFF_SENTENCE]: 'warning'                // Tekoäly pois -asetus on päällä.
};
const WIRE_GUARD = /^Kehotteessa on tekstiä luvusta /;

/**
 * A stop, the "Tekoäly pois" switch and the "Ei tekoälylle" wire guard are not
 * failures of the action that was asked for: their sentences are shown as they
 * are, never inside '<Toiminto> epäonnistui: …' (reconcile R-21). A caller may
 * have passed the sentence through failureReason, which drops its full stop:
 * the sentence is given back whole. Returns { kind, text } or null.
 */
function asIsNotice(error) {
  const text = String((error && error.message) || error || '').trim();
  const whole = text.replace(/\.+$/, '') + '.';
  if (Object.prototype.hasOwnProperty.call(AS_IS_KINDS, whole)) return { kind: AS_IS_KINDS[whole], text: whole };
  if (WIRE_GUARD.test(text)) return { kind: 'error', text: whole };
  return null;
}

/**
 * Magnum Opus, all chapters, without the chapters marked "Ei tekoälylle"
 * (contracts.md rule 16): those are not written and lend no text to the other
 * chapters' requests.
 *
 * BatchProcessor numbers a chapter by its place in the book and reads the
 * chapters before it, so the run is planned as runs of neighbouring chapters
 * (processChapters' startFrom / stopAt) over the whole book. `lent` is the
 * project the run reads: a protected chapter keeps its title, its text and
 * summaries are empty.
 *
 * @returns { runs: [{ startFrom, stopAt }], written: number, skipped: [{ id, title }], lent }
 */
function bookRunPlan(project) {
  const structure = project && Array.isArray(project.structure) ? project.structure : [];
  const isProtected = (chapter) => !!chapter && chapter.noAI === true;
  const runs = [];
  const skipped = [];
  let written = 0;

  structure.forEach((chapter, index) => {
    if (isProtected(chapter)) {
      skipped.push({ id: chapter.id, title: chapter.title || '' });
      return;
    }
    written += 1;
    const last = runs[runs.length - 1];
    if (last && last.stopAt === index) last.stopAt = index + 1;
    else runs.push({ startFrom: index, stopAt: index + 1 });
  });

  const lent = skipped.length === 0 ? project : {
    ...project,
    structure: structure.map(chapter => (isProtected(chapter)
      ? { ...chapter, content: '', synopsis: '', synopsisAI: '', synopsisManual: '' }
      : chapter))
  };

  return { runs, written, skipped, lent };
}

/**
 * What an old path sent to the model: the chapter, the selected text and its
 * offsets, and the project epoch (contracts.md 4.4). The caller keeps it with
 * the result that answers it, never before the answer: a newer request must not
 * re-point an older result that is still on screen. Null without a selection.
 * @returns {{ chapterId, text: string, start: number, end: number, epoch }|null}
 */
function sentTarget(chapterId, selection, epoch) {
  if (!selection || typeof selection.text !== 'string' || selection.text === '') return null;
  return { chapterId, text: selection.text, start: selection.start, end: selection.end, epoch };
}

/**
 * The chapter text with `revised` in place of the text that was sent, or null
 * when the result cannot go back: it belongs to another project or another
 * chapter, or the sent text stands neither at its stored offsets nor exactly
 * once elsewhere (relocateTarget). `here` is { chapterId, epoch } of the open chapter.
 */
function placeSentText(liveText, target, here, revised) {
  if (!target || !here || target.epoch !== here.epoch || target.chapterId !== here.chapterId) return null;
  const text = String(liveText == null ? '' : liveText);
  const place = relocateTarget(text, target);
  if (!place) return null;
  return text.slice(0, place.from) + String(revised == null ? '' : revised) + text.slice(place.to);
}

// The names of the project languages in the old prompts, which are written in English
const LANGUAGE_NAMES = { fi: 'Finnish', en: 'English' };

const quotedList = (names) => {
  const quoted = names.map(name => `"${name}"`);
  return quoted.length > 1 ? `${quoted.slice(0, -1).join(', ')} and ${quoted[quoted.length - 1]}` : quoted[0];
};

/**
 * The one sentence that tells the model of an old prompt its answer language
 * (menu spec D.7): free text in the project's language (Projektin asetukset ▸
 * Käsikirjoituksen kieli, `fi` when unset), while the JSON keys and the fixed
 * values the app maps to Finnish labels (`slow`, `adult`, `motivation` …) stay
 * as the prompt gives them. Without `fixed` the answer is plain text; with an
 * array (empty too) it is JSON, and `fixed` names the fields whose values are
 * fixed. The sentence refers to the format "above": it goes after the format.
 */
function answerLanguageRule(language, fixed) {
  const code = String(language == null ? '' : language).trim() || 'fi';
  const name = Object.prototype.hasOwnProperty.call(LANGUAGE_NAMES, code)
    ? LANGUAGE_NAMES[code]
    : `the language whose code is "${code}"`;
  if (!Array.isArray(fixed)) return `Write the answer in ${name}.`;
  const names = fixed.filter(field => typeof field === 'string' && field !== '');
  const values = names.length > 0 ? ` and the values of ${quotedList(names)}` : '';
  return `Write every free-text value in ${name}, names as they are. Keep the JSON keys${values} exactly as given above, in English.`;
}

/**
 * The author's own summary of a chapter, or ''. One rule says whose a summary is, the one the
 * Luku tab shows (summarySource in chapterSummary.js): a summary in `synopsis` alone is the
 * author's too (typed in the chapter form before `synopsisManual` was written, or made by the
 * MCP server). `synopsisManual` holds only words the author typed or imported, so a text
 * there is the author's whatever the other fields say.
 */
function ownSummary(chapter) {
  const manual = chapter && typeof chapter.synopsisManual === 'string' ? chapter.synopsisManual : '';
  if (manual.trim()) return manual;
  return summarySource(chapter) === 'own' ? summaryText(chapter) : '';
}

/**
 * The fields Analysoi luku writes (menu spec W22), to be spread over the chapter. The author's
 * own summary stays the summary in use; the AI summary then goes to `synopsisAI` only, and
 * not even there while a proposal of Tee tiivistelmä waits for the author's decision (the
 * proposal is not swapped for another text behind the author's back). Without an own summary
 * the AI summary becomes the summary in use, and a proposal that waited is over: the flag is
 * cleared, so the text now in use never comes back as a proposal of itself. `synopsisSource`
 * says whose the summary in use is (chapterSummary.js). An analysis that brought no summary
 * writes nothing.
 */
function summaryFields(chapter, aiSummary) {
  if (typeof aiSummary !== 'string' || !aiSummary.trim()) return {};
  const own = ownSummary(chapter);
  if (own && proposedSummary(chapter)) return { synopsis: own, synopsisSource: 'own' };
  const fields = own
    ? { synopsisAI: aiSummary, synopsis: own, synopsisSource: 'own' }
    : { synopsisAI: aiSummary, synopsis: aiSummary, synopsisSource: 'ai' };
  if (chapter && chapter.synopsisAIPending === true) fields.synopsisAIPending = false;
  return fields;
}

/**
 * What Magnum Opus is told about the chapter it writes, in the shape
 * BatchProcessor.buildGenerationPrompt reads: the title, the summary in use
 * and the author's notes, without [TODO: …] notes. One chapter and the
 * whole-book run both build it here, so the prompt reads the field the app
 * writes. (Before, one passed the bare title and the other a field `outline`
 * the prompt never read: the model got neither title nor summary.)
 * @returns {{ title: string, synopsis: string, notes: string }}
 */
function chapterOutline(chapter) {
  const text = (value) => (typeof value === 'string' ? stripTodos(value).trim() : '');
  const given = chapter && typeof chapter === 'object' ? chapter : {};
  return { title: text(given.title), synopsis: text(readSummary(given)), notes: text(given.notes) };
}

module.exports = {
  failureReason, asIsNotice, bookRunPlan, sentTarget, placeSentText,
  answerLanguageRule, ownSummary, summaryFields, chapterOutline
};
