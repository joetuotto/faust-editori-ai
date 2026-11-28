/**
 * @jest-environment node
 */
// A chapter's summary: which text is in use, whose it is, and the AI's proposal (long-manuscript stage P2).
// The rule: an AI summary never becomes the chapter's summary before the author takes it into use, and an
// older file reads as it always did.
const {
  SUMMARY_FIELDS, SUMMARY_TEXT, readSummary, summaryText, summarySource, proposedSummary,
  withOwnSummary, withProposal, acceptProposal, rejectProposal, summaryFieldsOf, restoreSummary, sameSummary,
  replacedOwnNote, summaryLine
} = require('../../src/services/project/chapterSummary');

const OWN = 'Aino palaa kotikaupunkiinsa ja saa isänsä talon avaimet.';
const AI = 'Aino saapuu yöjunalla. Asianajaja Pekka Mäkelä ojentaa hänelle kolme avainta, joista yksi jää selittämättä.';
const AT = '2026-11-28T10:00:00.000Z';

describe('readSummary: the summary in use', () => {
  test('the field order of an older file: synopsis, then synopsisManual, then synopsisAI', () => {
    expect(readSummary({ synopsis: ' Yksi. ', synopsisManual: 'Kaksi.', synopsisAI: 'Kolme.' })).toBe('Yksi.');
    expect(readSummary({ synopsis: '  ', synopsisManual: 'Kaksi.', synopsisAI: 'Kolme.' })).toBe('Kaksi.');
    expect(readSummary({ synopsis: '', synopsisAI: 'Kolme.' })).toBe('Kolme.');
  });

  test('a proposal that waits is not the summary', () => {
    expect(readSummary({ synopsis: '', synopsisManual: '', synopsisAI: AI, synopsisAIPending: true })).toBe('');
    expect(readSummary({ synopsis: OWN, synopsisAI: AI, synopsisAIPending: true })).toBe(OWN);
  });

  test('wrong types, an empty chapter and no chapter give no summary', () => {
    expect(readSummary({ synopsis: null, synopsisManual: 5 })).toBe('');
    expect(readSummary({})).toBe('');
    expect(readSummary(undefined)).toBe('');
    expect(readSummary(null)).toBe('');
    expect(readSummary('teksti')).toBe('');
  });

  test('summaryText is the same text as it is stored, for the field that edits it', () => {
    expect(summaryText({ synopsis: 'Äiti lähtee. \n' })).toBe('Äiti lähtee. \n');
    expect(summaryText({ synopsis: '  ', synopsisManual: ' Kaksi.' })).toBe(' Kaksi.');
    expect(summaryText({ synopsis: '', synopsisAI: 'Kolme.' })).toBe('Kolme.');
    expect(summaryText({ synopsisAI: AI, synopsisAIPending: true })).toBe('');
    expect(summaryText(null)).toBe('');
  });
});

describe('summarySource: whose the summary in use is', () => {
  test('an older file: the AI\'s when it is the same text as synopsisAI, else the author\'s', () => {
    expect(summarySource({ synopsis: AI, synopsisAI: AI })).toBe('ai');
    expect(summarySource({ synopsis: '', synopsisAI: AI })).toBe('ai');
    expect(summarySource({ synopsis: OWN, synopsisManual: OWN, synopsisAI: '' })).toBe('own');
    expect(summarySource({ synopsis: OWN, synopsisAI: AI })).toBe('own');
    // Typed before synopsisManual was kept: still the author's
    expect(summarySource({ synopsis: OWN })).toBe('own');
  });

  test('the stored source wins: an accepted AI summary stays the AI\'s while a new proposal waits', () => {
    expect(summarySource({ synopsis: AI, synopsisSource: 'ai', synopsisAI: 'Uusi ehdotus.', synopsisAIPending: true })).toBe('ai');
    expect(summarySource({ synopsis: AI, synopsisSource: 'ai', synopsisAI: '' })).toBe('ai');
    expect(summarySource({ synopsis: OWN, synopsisSource: 'own', synopsisAI: OWN })).toBe('own');
  });

  test('a proposal is no evidence of the source, and no summary has none', () => {
    expect(summarySource({ synopsis: OWN, synopsisAI: OWN, synopsisAIPending: true })).toBe('own');
    expect(summarySource({ synopsisAI: AI, synopsisAIPending: true })).toBeNull();
    expect(summarySource({ synopsisSource: 'ai' })).toBeNull();
    expect(summarySource(null)).toBeNull();
  });
});

describe('the proposal: stored, taken into use, dropped', () => {
  test('withProposal leaves the author\'s summary in use and marks the AI text as waiting', () => {
    const chapter = { id: 'c1', synopsis: OWN, synopsisManual: OWN, synopsisAI: '' };
    const next = withProposal(chapter, `  ${AI}\n`, AT);
    expect(next).not.toBe(chapter);
    expect(chapter).toEqual({ id: 'c1', synopsis: OWN, synopsisManual: OWN, synopsisAI: '' });   // not changed in place
    expect(next).toMatchObject({ synopsis: OWN, synopsisManual: OWN, synopsisAI: AI, synopsisAIPending: true, synopsisAIAt: AT, synopsisSource: 'own' });
    expect(readSummary(next)).toBe(OWN);
    expect(proposedSummary(next)).toBe(AI);
  });

  test('a chapter without any summary: the proposal is still only a proposal', () => {
    const next = withProposal({ id: 'c1', synopsis: '', synopsisManual: '', synopsisAI: '' }, AI, AT);
    expect(readSummary(next)).toBe('');
    expect(summarySource(next)).toBeNull();
    expect(proposedSummary(next)).toBe(AI);
    expect(next.synopsis).toBe('');
  });

  test('an older file\'s AI summary stays in use when a new proposal takes its field', () => {
    // Written by the old Tee tiivistelmä: the same text in both fields
    const silent = { id: 'c1', synopsis: 'Vanha koneen tiivistelmä.', synopsisManual: '', synopsisAI: 'Vanha koneen tiivistelmä.' };
    const next = withProposal(silent, AI, AT);
    expect(readSummary(next)).toBe('Vanha koneen tiivistelmä.');
    expect(summarySource(next)).toBe('ai');
    expect(proposedSummary(next)).toBe(AI);

    // In synopsisAI alone (the author emptied the form's field once): it moves to synopsis
    const alone = { id: 'c2', synopsis: '', synopsisAI: 'Vain koneen kentässä.' };
    const moved = withProposal(alone, AI, AT);
    expect(moved.synopsis).toBe('Vain koneen kentässä.');
    expect(readSummary(moved)).toBe('Vain koneen kentässä.');
    expect(summarySource(moved)).toBe('ai');
    expect(proposedSummary(moved)).toBe(AI);
  });

  test('the same text as the summary in use leaves nothing to decide; an empty answer changes nothing', () => {
    const chapter = { id: 'c1', synopsis: OWN, synopsisManual: OWN };
    const same = withProposal(chapter, OWN, AT);
    expect(same.synopsisAIPending).toBeUndefined();
    expect(proposedSummary(same)).toBe('');
    expect(withProposal(chapter, '   ', AT)).toBe(chapter);
    expect(withProposal(chapter, null, AT)).toBe(chapter);
    expect(withProposal(null, AI, AT)).toBeNull();
  });

  test('acceptProposal: the proposal replaces the summary, is the AI\'s, and is as old as the text it was made from', () => {
    const waiting = withProposal({ id: 'c1', synopsis: OWN, synopsisManual: OWN, synopsisAt: '2026-11-01T08:00:00.000Z' }, AI, AT);
    const next = acceptProposal(waiting);
    expect(next).toMatchObject({ synopsis: AI, synopsisManual: '', synopsisAI: AI, synopsisSource: 'ai', synopsisAt: AT, synopsisAIAt: AT });
    expect(next.synopsisAIPending).toBeUndefined();
    expect(readSummary(next)).toBe(AI);
    expect(summarySource(next)).toBe('ai');
    expect(proposedSummary(next)).toBe('');
    // The old writer of Analysoi luku reads synopsisManual as "the author's own": it must not bring the replaced text back
    expect(next.synopsisManual).toBe('');
    // Nothing waits: nothing is accepted
    expect(acceptProposal(next)).toBe(next);
    expect(acceptProposal({ id: 'c2', synopsis: OWN, synopsisAI: AI })).toEqual({ id: 'c2', synopsis: OWN, synopsisAI: AI });
  });

  test('rejectProposal: the AI text goes, the summary in use and its source stay', () => {
    const waiting = withProposal({ id: 'c1', synopsis: OWN, synopsisManual: OWN }, AI, AT);
    const next = rejectProposal(waiting);
    expect(next).toEqual({ id: 'c1', synopsis: OWN, synopsisManual: OWN, synopsisAI: '', synopsisSource: 'own' });
    expect(rejectProposal(next)).toBe(next);

    // An accepted AI summary, then a second proposal that is dropped: the first is still the AI's
    const second = withProposal(acceptProposal(waiting), 'Toinen ehdotus.', '2026-11-29T09:00:00.000Z');
    expect(summarySource(second)).toBe('ai');
    const dropped = rejectProposal(second);
    expect(readSummary(dropped)).toBe(AI);
    expect(summarySource(dropped)).toBe('ai');
  });

  test('an edit of the accepted summary does not bring the old AI text back as a proposal', () => {
    const accepted = acceptProposal(withProposal({ id: 'c1' }, AI, AT));
    const edited = withOwnSummary(accepted, AI + ' Avain on ruosteessa.');
    expect(proposedSummary(edited)).toBe('');
    expect(summarySource(edited)).toBe('own');
  });
});

describe('withOwnSummary: the chapter form and the Luku tab', () => {
  test('the author\'s words become the summary in use, in both fields, as the author\'s own', () => {
    const next = withOwnSummary({ id: 'c1', synopsis: '', synopsisManual: '' }, OWN);
    expect(next).toEqual({ id: 'c1', synopsis: OWN, synopsisManual: OWN, synopsisSource: 'own' });
  });

  test('a text that did not change changes nothing: an AI summary the author did not touch stays the AI\'s', () => {
    const silent = { id: 'c1', synopsis: AI, synopsisManual: '', synopsisAI: AI };
    expect(withOwnSummary(silent, AI)).toBe(silent);
    const accepted = acceptProposal(withProposal({ id: 'c2' }, AI, AT));
    expect(withOwnSummary(accepted, AI)).toBe(accepted);
    expect(summarySource(withOwnSummary(accepted, AI))).toBe('ai');
    // A file whose summary sits in synopsisAI alone: the form shows it (summaryText) and saves it back
    const alone = { id: 'c3', synopsis: '', synopsisAI: AI };
    expect(withOwnSummary(alone, summaryText(alone))).toBe(alone);
  });

  test('white space at the ends is kept as typed and is not a new summary', () => {
    const chapter = { id: 'c1', synopsis: OWN, synopsisManual: OWN, synopsisSource: 'own', synopsisAt: AT };
    const spaced = withOwnSummary(chapter, OWN + ' ');
    expect(spaced.synopsis).toBe(OWN + ' ');
    expect(spaced.synopsisAt).toBe(AT);
    expect(readSummary(spaced)).toBe(OWN);
    const ai = { id: 'c2', synopsis: AI, synopsisAI: AI };
    expect(summarySource(withOwnSummary(ai, AI + '\n'))).toBe('ai');
  });

  test('an edit of an AI summary makes it the author\'s', () => {
    const silent = { id: 'c1', synopsis: AI, synopsisManual: '', synopsisAI: AI };
    const next = withOwnSummary(silent, AI + ' Kolmas avain on ullakon.');
    expect(next.synopsis).toBe(AI + ' Kolmas avain on ullakon.');
    expect(next.synopsisManual).toBe(next.synopsis);
    expect(summarySource(next)).toBe('own');
  });

  test('an emptied summary stays empty: the older AI text is not read in its place', () => {
    const silent = { id: 'c1', synopsis: AI, synopsisManual: '', synopsisAI: AI, synopsisAIAt: AT };
    const next = withOwnSummary(silent, '');
    expect(readSummary(next)).toBe('');
    expect(next).toEqual({ id: 'c1', synopsis: '', synopsisManual: '', synopsisAI: '' });
    // Without this the card view showed the AI text again (the third field of readSummary)
    const kept = withOwnSummary({ id: 'c2', synopsis: OWN, synopsisManual: OWN, synopsisAI: AI, synopsisSource: 'own' }, '   ');
    expect(readSummary(kept)).toBe('');
    expect(kept.synopsisSource).toBeUndefined();
  });

  test('a proposal that waits is left alone by an edit and by an emptied field', () => {
    const waiting = withProposal({ id: 'c1', synopsis: OWN, synopsisManual: OWN }, AI, AT);
    expect(proposedSummary(withOwnSummary(waiting, 'Aino palaa.'))).toBe(AI);
    const emptied = withOwnSummary(waiting, '');
    expect(readSummary(emptied)).toBe('');
    expect(proposedSummary(emptied)).toBe(AI);
  });

  test('a value that is not text is an empty summary; no chapter stays no chapter', () => {
    expect(readSummary(withOwnSummary({ id: 'c1', synopsis: OWN }, undefined))).toBe('');
    expect(withOwnSummary(null, OWN)).toBeNull();
  });
});

describe('Kumoa after Ota käyttöön', () => {
  test('the summary fields come back exactly, fields that were absent included', () => {
    const before = { id: 'c1', title: 'Saapuminen', synopsis: OWN, synopsisManual: OWN, synopsisAt: '2026-11-01T08:00:00.000Z' };
    const waiting = withProposal(before, AI, AT);
    const saved = summaryFieldsOf(waiting);
    const accepted = { ...acceptProposal(waiting), title: 'Saapuminen yöllä' };
    const restored = restoreSummary(accepted, saved);
    expect(restored.title).toBe('Saapuminen yöllä');                 // only the summary goes back
    expect(summaryFieldsOf(restored)).toEqual(saved);
    expect(readSummary(restored)).toBe(OWN);
    expect(proposedSummary(restored)).toBe(AI);
    expect(Object.keys(saved).every(field => SUMMARY_FIELDS.includes(field))).toBe(true);

    const bare = restoreSummary({ id: 'c2', synopsis: AI, synopsisSource: 'ai', synopsisAt: AT }, {});
    expect(bare).toEqual({ id: 'c2' });
    expect(restoreSummary(null, saved)).toBeNull();
    expect(summaryFieldsOf(null)).toEqual({});
  });

  // Reviews A-02 and C-09: Kumoa is offered, and acts, only on the summary the acceptance left
  describe('sameSummary: is the chapter\'s summary still what the acceptance left', () => {
    const waiting = withProposal({ id: 'c1', title: 'Saapuminen', synopsis: OWN, synopsisManual: OWN, synopsisAt: '2026-11-01T08:00:00.000Z' }, AI, AT);
    const accepted = acceptProposal(waiting);

    test('the same fields are the same summary, whatever the app\'s setter did to the times and the rest of the chapter', () => {
      expect(sameSummary(accepted, accepted)).toBe(true);
      expect(sameSummary({ ...accepted, synopsisAt: '2026-11-28T12:00:00.000Z', synopsisAIAt: undefined, title: 'Toinen', content: 'Uusi teksti.' }, accepted)).toBe(true);
      // A file that never had the fields: nothing is the same as nothing
      expect(sameSummary({ id: 'x' }, { id: 'y' })).toBe(true);
    });

    test('an edit of the summary, a new proposal, a decision about one and an analysis all make it another summary', () => {
      expect(sameSummary(withOwnSummary(accepted, AI + ' Kirje jää pöydälle.'), accepted)).toBe(false);
      expect(sameSummary(withOwnSummary(accepted, ''), accepted)).toBe(false);
      const again = withProposal(accepted, 'Toinen ehdotus.', AT);
      expect(sameSummary(again, accepted)).toBe(false);
      expect(sameSummary(rejectProposal(again), accepted)).toBe(false);
      expect(sameSummary(acceptProposal(again), accepted)).toBe(false);
      expect(sameSummary({ ...accepted, synopsisAI: 'Analyysin tiivistelmä.', synopsis: 'Analyysin tiivistelmä.' }, accepted)).toBe(false);
      expect(sameSummary(waiting, accepted)).toBe(false);
    });

    test('no chapter (it was deleted) is never the same', () => {
      expect(sameSummary(null, accepted)).toBe(false);
      expect(sameSummary(undefined, accepted)).toBe(false);
      expect(sameSummary(accepted, null)).toBe(false);
    });

    test('the undo as the app composes it: the earlier fields come back only over the summary the acceptance left', () => {
      const saved = summaryFieldsOf(waiting);
      const undo = (chapter) => (sameSummary(chapter, accepted) ? restoreSummary(chapter, saved) : chapter);
      // At once, and after the setter stamped the times
      expect(readSummary(undo(accepted))).toBe(OWN);
      expect(proposedSummary(undo({ ...accepted, synopsisAt: '2026-11-28T12:00:00.000Z' }))).toBe(AI);
      // After the author corrected the accepted summary: the correction stays
      const corrected = withOwnSummary(accepted, 'Aino saapuu yöjunalla ja saa kolme avainta.');
      expect(undo(corrected)).toBe(corrected);
      expect(readSummary(undo(corrected))).toBe('Aino saapuu yöjunalla ja saa kolme avainta.');
    });
  });

  test('replacedOwnNote names what was replaced and the chapter, for the notice that stays until closed', () => {
    expect(replacedOwnNote({ id: 'c1', title: ' Saapuminen ' })).toBe('Se korvasi oman tiivistelmäsi luvussa ”Saapuminen”.');
    [{ id: 'c1' }, { title: '   ' }, { title: 5 }, null].forEach(chapter => {
      expect(replacedOwnNote(chapter)).toBe('Se korvasi oman tiivistelmäsi luvussa ”Nimetön luku”.');
    });
    expect(SUMMARY_TEXT.untitled).toBe('Nimetön luku');
    expect(SUMMARY_TEXT.accepted).toBe('Tekoälyn tiivistelmä on käytössä.');
    expect(SUMMARY_TEXT.undo).toBe('Kumoa');
  });
});

describe('summaryLine: the one line under the field', () => {
  test('whose the summary is, and that it is older than the text when it is', () => {
    const own = { synopsis: OWN, synopsisManual: OWN };
    expect(summaryLine(own, 'fresh')).toEqual({ source: 'Oma tiivistelmä', stale: '', text: 'Oma tiivistelmä' });
    expect(summaryLine(own, 'unknown').text).toBe('Oma tiivistelmä');
    expect(summaryLine(own, 'stale').text).toBe('Oma tiivistelmä · Tiivistelmä on vanhempi kuin luvun teksti.');
    expect(summaryLine({ synopsis: AI, synopsisAI: AI }, 'stale').text).toBe('Tekoälyn tiivistelmä · Tiivistelmä on vanhempi kuin luvun teksti.');
  });

  test('no summary: nothing to say, whatever the state', () => {
    expect(summaryLine({}, 'none')).toEqual({ source: '', stale: '', text: '' });
    expect(summaryLine({ synopsisAI: AI, synopsisAIPending: true }, 'stale').text).toBe('');
  });

  test('the words of the contract', () => {
    expect(SUMMARY_TEXT.source).toEqual({ own: 'Oma tiivistelmä', ai: 'Tekoälyn tiivistelmä' });
    expect(SUMMARY_TEXT.stale).toBe('Tiivistelmä on vanhempi kuin luvun teksti.');
    expect(SUMMARY_TEXT.accept).toBe('Ota käyttöön');
    expect(SUMMARY_TEXT.reject).toBe('Hylkää');
    expect(SUMMARY_TEXT.label).toBe('Tiivistelmä');
  });
});
