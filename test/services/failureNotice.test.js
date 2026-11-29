/**
 * @jest-environment node
 */
// How a failed AI request is told (src/services/ai/failureNotice.js). Until the long-manuscript stage P11 the first two
// were in oldPaths.js (I-02 review: the failure reason, the sentences shown as they are, reconcile R-21) and the third in
// outlinePass.js (P8 review C-04 / A-03: the request layer's lead-ins are not said twice).
const fs = require('fs');
const path = require('path');
const { failureReason, asIsNotice, withoutLeadIns } = require('../../src/services/ai/failureNotice');

const WIRE = 'Kehotteessa on tekstiä luvusta ”Saapuminen”, joka on merkitty Ei tekoälylle (”Laiturilla ei ollut ketään, vain lumi, j…”). Mitään ei lähetetty.';

describe('failureReason', () => {
  test('leaves the full stop to the template and names a missing reason', () => {
    expect(failureReason(new Error('Yhteys katkesi.'))).toBe('Yhteys katkesi');
    expect(failureReason('Yhteys katkesi...')).toBe('Yhteys katkesi');
    expect(failureReason(null)).toBe('tuntematon virhe');
    expect(failureReason(new Error('Unknown error'))).toBe('tuntematon virhe');
  });

  test('a Finnish reason with ä and ö stays whole', () => {
    expect(failureReason(new Error('Cherry Studioon ei saada yhteyttä. Käynnistä se ja yritä uudelleen.')))
      .toBe('Cherry Studioon ei saada yhteyttä. Käynnistä se ja yritä uudelleen');
    expect(failureReason('  Mallin vastaus katkesi palvelimen virheeseen.  ')).toBe('Mallin vastaus katkesi palvelimen virheeseen');
  });
});

describe('asIsNotice (R-21)', () => {
  test('a stop, the switch and the wire guard are shown as they are, with their kinds', () => {
    expect(asIsNotice(new Error('Pyyntö pysäytettiin.'))).toEqual({ kind: 'info', text: 'Pyyntö pysäytettiin.' });
    expect(asIsNotice('Tekoäly pois -asetus on päällä.')).toEqual({ kind: 'warning', text: 'Tekoäly pois -asetus on päällä.' });
    expect(asIsNotice(new Error(WIRE))).toEqual({ kind: 'error', text: WIRE });
  });

  test('a sentence that went through failureReason gets its full stop back', () => {
    expect(asIsNotice(new Error(failureReason('Pyyntö pysäytettiin.')))).toEqual({ kind: 'info', text: 'Pyyntö pysäytettiin.' });
    expect(asIsNotice(new Error(failureReason('Tekoäly pois -asetus on päällä.')))).toEqual({ kind: 'warning', text: 'Tekoäly pois -asetus on päällä.' });
    expect(asIsNotice(new Error(failureReason(WIRE)))).toEqual({ kind: 'error', text: WIRE });
  });

  test('any other failure is not shown as it is', () => {
    expect(asIsNotice(new Error('Cherry Studioon ei saada yhteyttä.'))).toBeNull();
    expect(asIsNotice(new Error('Pyyntö pysäytettiin, koska jokin muu.'))).toBeNull();
    expect(asIsNotice(new Error(''))).toBeNull();
    expect(asIsNotice(null)).toBeNull();
  });
});

describe('withoutLeadIns', () => {
  test('the write flow\'s lead-ins go, one after the other, and the sentence after them stays', () => {
    expect(withoutLeadIns('Ei ehdotusta: vastaus katkesi kesken, koska vastausraja täyttyi.')).toBe('vastaus katkesi kesken, koska vastausraja täyttyi.');
    expect(withoutLeadIns('Ei ehdotusta: Tekoälypyyntö epäonnistui: yhteys katkesi.')).toBe('yhteys katkesi.');
    expect(withoutLeadIns(`Ei ehdotusta: ${WIRE}`)).toBe(WIRE);
    expect(withoutLeadIns('Ei ehdotusta.')).toBe('');
  });

  test('a text without a lead-in is as it was; nothing is no text', () => {
    expect(withoutLeadIns('Pyyntö pysäytettiin.')).toBe('Pyyntö pysäytettiin.');
    expect(withoutLeadIns('Ehdotusta ei tullut, koska malli ei vastannut.')).toBe('Ehdotusta ei tullut, koska malli ei vastannut.');
    expect(withoutLeadIns(null)).toBe('');
    expect(withoutLeadIns(undefined)).toBe('');
  });

  test('with the lead-ins gone, a wrapped stop or wire guard is shown as it is (the P8 rule)', () => {
    expect(asIsNotice(withoutLeadIns('Ei ehdotusta: Pyyntö pysäytettiin.'))).toEqual({ kind: 'info', text: 'Pyyntö pysäytettiin.' });
    expect(asIsNotice(withoutLeadIns(`Ei ehdotusta: ${WIRE}`))).toEqual({ kind: 'error', text: WIRE });
  });
});

describe('one home for these words (stage P11)', () => {
  const read = (file) => fs.readFileSync(path.join(__dirname, '..', '..', file), 'utf8');

  test('every user of the rules requires failureNotice.js; outlinePass.js has no copy of the lead-ins', () => {
    for (const file of ['src/services/ai/outlinePass.js', 'src/services/ai/ledgerPass.js', 'src/services/ai/assistantSession.js',
      'src/services/review/chapterReview.js', 'src/services/ai/characterPass.js', 'src/services/ai/voiceEdit.js']) {
      expect([file, /require\('(?:\.\/|\.\.\/ai\/)failureNotice\.js'\)/.test(read(file))]).toEqual([file, true]);
    }
    expect(read('src/components/AssistantPanel.js')).toContain("import { failureReason } from '../services/ai/failureNotice.js';");
    expect(read('app.js')).toContain("import { failureReason, asIsNotice } from './src/services/ai/failureNotice.js';");
    expect(read('src/services/ai/outlinePass.js')).not.toMatch(/const LEAD_INS|function withoutLeadIns/);
  });
});
