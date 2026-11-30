/**
 * How a failed AI request is told to the author
 *
 * The reason in '<Toiminto> epäonnistui: <syy>.' (menu spec B.12), the sentences
 * that are shown as they are instead of a failure (a stop, the "Tekoäly pois"
 * switch, the "Ei tekoälylle" wire guard: reconcile R-21), and the lead-ins of the
 * request layer's reasons that a notice must not say twice ('Ei ehdotusta:',
 * 'Tekoälypyyntö epäonnistui:').
 *
 * Until the long-manuscript stage P11 these lived in oldPaths.js with the guard of
 * the old paths' results and the old prompts' answer language. The old paths are
 * gone: the voice edit's result is a suggestion (quickEdit.js editPassage), and the
 * character prompts are built by the context builder (characterPass.js, the P11
 * follow-up 3). The lead-ins came from outlinePass.js, which used them first.
 *
 * Pure functions, no DOM (test/services/failureNotice.test.js).
 */

const { AI_OFF_SENTENCE } = require('../format.fi.js');
const { reasonText } = require('./aiClient.js');

const textOf = (value) => (value == null ? '' : String(value));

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

// The lead-ins of the write flow's reasons (aiClient.reasonText, the request layer's failure): a notice that says
// the failure itself would say it twice with them ('<Toiminto> epäonnistui: Ei ehdotusta: …'; P8 review, C-04 / A-03)
const LEAD_INS = [/^Ei ehdotusta\s*[:.]\s*/i, /^Tekoälypyyntö epäonnistui\s*:\s*/i];

/** The text without the write flow's lead-ins ('Ei ehdotusta:', 'Tekoälypyyntö epäonnistui:'). */
function withoutLeadIns(text) {
  let rest = textOf(text).trim();
  let found = true;
  while (found) {
    found = false;
    for (const lead of LEAD_INS) {
      if (lead.test(rest)) {
        rest = rest.replace(lead, '').trim();
        found = true;
      }
    }
  }
  return rest;
}

module.exports = { failureReason, asIsNotice, withoutLeadIns };
