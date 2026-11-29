/**
 * What the old AI paths of app.js share (the callers of claude-api and claude-api-stream)
 *
 * Kept out of the component so that Jest reads it: the reason in
 * '<Toiminto> epäonnistui: <syy>.', the sentences that are shown as they are
 * instead of a failure (a stop, the "Tekoäly pois" switch, the "Ei tekoälylle"
 * wire guard), and the guard that sends a result of voice editing or the
 * Liminal Engine back to the text it was made for (contracts.md 10.2 and 11.2 C,
 * rule 14). Also the answer language of the old prompts (menu spec D.7). The
 * plan of Magnum Opus's whole-book run (bookRunPlan) and what it was told about
 * a chapter (chapterOutline) went with it in the long-manuscript stage P8, when
 * Magnum Opus moved to writing from the outline (outlinePass.js); so did the
 * Hybrid dialog's rewrite of a selection. Tee tiivistelmä left for the
 * request layer in the long-manuscript stage P2 (summaryPass.js); Analysoi
 * luku and Pika-arvio became checks of Tarkistus in stage P3, and with them
 * went the last old path that wrote a chapter's summary (summaryFields):
 * Tee tiivistelmä is the only one that does, and it writes a proposal.
 *
 * Pure functions, no DOM (test/services/oldPaths.test.js).
 */

const { AI_OFF_SENTENCE } = require('../format.fi.js');
const { reasonText } = require('./aiClient.js');
const { relocateTarget } = require('../../editor/suggestionModel.js');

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

module.exports = {
  failureReason, asIsNotice, sentTarget, placeSentText, answerLanguageRule
};
