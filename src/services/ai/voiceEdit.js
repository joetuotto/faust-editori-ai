/**
 * Muokkaa valintaa puhumalla on the request layer (long-manuscript stage P11)
 *
 * The voice edit listens for a spoken instruction and sends it over the selected passage. Until P11 its request went
 * through the AI writing modes to the old handler of main, and its answer stood in a comparison
 * card whose Korvaa valittu teksti wrote it into the chapter. Now the request is Pikamuokkaus's edit without the
 * prompt (quickEdit.js editPassage: role edit, the usage row in the menu's words, the Ei tekoälylle refusal), and the
 * answer is suggestions in the text, accepted only with Hyväksy. This module holds the words: the usage row's action
 * and what the author is told when no suggestion came.
 *
 * Pure functions, no DOM (test/services/voiceEdit.test.js).
 */

const { AI_OFF_SENTENCE } = require('../format.fi.js');
const { failureReason, asIsNotice, withoutLeadIns } = require('./failureNotice.js');

const VOICE_EDIT = Object.freeze({
  ACTION: 'voice-edit',
  // The command's name in the menu and on the voice bar (menu spec A.3)
  ACTION_LABEL: 'Muokkaa valintaa puhumalla',
  // '<Toiminto> epäonnistui: <syy>.' of a failed request (menu spec B.12), the words the voice edit always had
  FAILED: 'Tekstin muokkaus'
});

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const textOf = (value) => (typeof value === 'string' ? value : '');

/**
 * What the author is told after editPassage: nothing when suggestions were made (the suggestion bar shows them) or
 * when the result had nowhere to go; a note on masked spans put back; a stop, Tekoäly pois and the wire guard as they
 * are (R-21); a refusal before sending (Ei tekoälylle, another suggestion in the way, the passage changed) and an
 * answer that gave no suggestion ('Ei ehdotusta: …') as they are, as warnings; a failed request as
 * 'Tekstin muokkaus epäonnistui: <syy>.'.
 * @param {object} outcome editPassage's result
 * @returns {{kind: string, text: string} | null}
 */
function voiceEditNotice(outcome) {
  const given = isRecord(outcome) ? outcome : { ok: false, code: 'error', message: '' };
  if (given.ok === true) return textOf(given.note) ? { kind: 'info', text: given.note } : null;
  if (given.code === 'gone') return null;
  if (given.code === 'ai-off') return { kind: 'warning', text: AI_OFF_SENTENCE };
  const message = textOf(given.message);
  const asIs = asIsNotice(withoutLeadIns(message));
  if (asIs) return asIs;
  if (given.code === 'error' || !message.trim()) {
    return { kind: 'error', text: `${VOICE_EDIT.FAILED} epäonnistui: ${failureReason(withoutLeadIns(message))}.` };
  }
  return { kind: 'warning', text: message.trim() };
}

module.exports = { VOICE_EDIT, voiceEditNotice };
