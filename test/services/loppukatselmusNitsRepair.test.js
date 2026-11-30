/**
 * @jest-environment node
 *
 * The final review of the long-manuscript program, the lead's nit round, repair (30 Nov 2026): N-1 (the tag reason of
 * the write flow) and NR1-03 (Tarinan tiedot's and Paikat's `Esiintyy N luvussa`, counted and listed from one list).
 * The MCP server's items NR1-01 and NR1-02 are in test/services/mcpNoAI.test.js.
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

const { reasonText, judgeEdit } = require('../../src/services/ai/aiClient');
const { stepNotice } = require('../../src/services/ai/outlinePass');
const { storedChapterList, storedChapterNumbers, chapterNumbers } = require('../../src/services/project/chapterTimes');

describe('N-1: an answer without its tag is told in words true for an edit and for a step draft, without the tag', () => {
  const SENTENCE = 'Ei ehdotusta: vastaus katkesi tai ei ollut pyydetyssä muodossa.';

  test('reasonText(missing_tag) names no tag and no edited text', () => {
    expect(reasonText('missing_tag')).toBe(SENTENCE);
    expect(reasonText('missing_tag')).not.toMatch(/<|>|tagi|muokatu/);
    // The same words as the usage label of S1-F07 (`vastaus ei ollut pyydetyssä muodossa`)
    expect(reasonText('missing_tag')).toContain('ei ollut pyydetyssä muodossa');
  });

  test('judgeEdit gives it for every tag: the edit\'s <teksti>, Kielenhuolto\'s <korjattu>', () => {
    const clean = () => ({ hadCloseTag: false, complete: false, text: '' });
    for (const tag of [undefined, 'teksti', 'korjattu']) {
      const verdict = judgeEdit({ ok: true, text: 'Askel kirjoitettiin ilman tageja.', stopReason: 'end_turn' }, { tag, clean });
      expect(verdict).toMatchObject({ accepted: false, reason: 'missing_tag', reasonText: SENTENCE });
    }
    // An answer that opened its tag and never closed it reads the same
    const open = judgeEdit({ ok: true, text: '<teksti>Kesken', stopReason: 'end_turn' }, { clean: () => ({ hadCloseTag: true, complete: false, text: 'Kesken' }) });
    expect(open.reasonText).toBe(SENTENCE);
  });

  test('the step draft\'s notice (Kirjoita rungosta ▸ Kirjoita seuraava askel) and its block\'s note', () => {
    expect(stepNotice('error', reasonText('missing_tag'), 'Varissaari')).toEqual({
      kind: 'error',
      text: 'Luvun ”Varissaari” askeleen kirjoittaminen epäonnistui: vastaus katkesi tai ei ollut pyydetyssä muodossa.',
      keep: true
    });
    // quickEdit.js onWriteResult puts result.reasonText as it is into the dropped block's note
    expect(read('src/services/ai/quickEdit.js')).toContain("editor.finishInsertBlock(record.blockId, { status: 'error', text: '', note: result.reasonText });");
  });

  test('no other holder of the old sentence in the app\'s code', () => {
    for (const file of ['src/services/ai/aiClient.js', 'src/services/ai/quickEdit.js', 'src/services/ai/outlinePass.js', 'app.js']) {
      expect([file, /muulla kuin muokatulla|sulkeva <\//.test(read(file))]).toEqual([file, false]);
    }
  });
});

describe('NR1-03: `Esiintyy N luvussa: …` counts and lists the same numbers', () => {
  // As in loppukatselmusNits1.test.js (K-13): an empty folder, Avain (1) with Kellari (1.1), Kirjasto (2), a heading
  // folder that holds Varissaari (3.1), Torstai-ilta (4)
  const structure = [
    { id: 'tyhja', type: 'folder', title: 'Tyhjä osa', content: '', children: [] },
    { id: 'a', type: 'chapter', title: 'Avain', content: 'x', children: [{ id: 'k', type: 'chapter', title: 'Kellari', content: 'y' }] },
    { id: 'b', type: 'chapter', title: 'Kirjasto', content: 'x' },
    { id: 'osa', type: 'folder', title: 'Osa 2', content: '', children: [{ id: 'c', type: 'chapter', title: 'Varissaari', content: 'x' }] },
    { id: 'd', type: 'chapter', title: 'Torstai-ilta', content: 'x' }
  ];
  // The line as app.js writes it for a character (Tarinan tiedot ▸ Hahmot luvuittain)
  const line = (indices) => {
    const seen = storedChapterList(structure, indices);
    return seen.count > 0 ? `Esiintyy ${seen.count} luvussa: ${seen.shown.join(', ')}${seen.more ? '…' : ''}` : null;
  };

  test('the reviewer\'s cases: the count is of the numbered indices the list shows', () => {
    expect(chapterNumbers(structure).map(row => row.number)).toEqual([1, '1.1', 2, '3.1', 4]);
    // Was `Esiintyy 3 luvussa: 4` (stored 0, 3, 4: an empty folder and a heading among them)
    expect(line([0, 3, 4])).toBe('Esiintyy 1 luvussa: 4');
    // Was `Esiintyy 1 luvussa` for an index without an item
    expect(line([9])).toBeNull();
    expect(line([0, 3])).toBeNull();
    // An unnumbered index among the first five no longer drops a numbered one after it (was `Esiintyy 6 luvussa: 1…`)
    expect(line([0, 3, 0, 3, 1, 2])).toBe('Esiintyy 2 luvussa: 1, 2');
    expect(line([0, 1, 3, 2, 4, 0, 1])).toBe('Esiintyy 4 luvussa: 1, 2, 4, 1');
    expect(line([1, 2, 4, 1, 2, 4])).toBe('Esiintyy 6 luvussa: 1, 2, 4, 1, 2…');
    expect(line([1, 2, 4, 1, 2])).toBe('Esiintyy 5 luvussa: 1, 2, 4, 1, 2');
  });

  test('storedChapterList: one list behind count, shown and more', () => {
    const all = storedChapterNumbers(structure, [4, 0, 1, 3, 9, 2]);
    expect(storedChapterList(structure, [4, 0, 1, 3, 9, 2])).toEqual({ count: all.length, shown: all, more: false });
    expect(storedChapterList(structure, [4, 1, 2], 2)).toEqual({ count: 3, shown: [4, 1], more: true });
    expect(storedChapterList(structure, [])).toEqual({ count: 0, shown: [], more: false });
    expect(storedChapterList(structure, null)).toEqual({ count: 0, shown: [], more: false });
    expect(storedChapterList(null, [0, 1])).toEqual({ count: 0, shown: [], more: false });
    // A limit that is not a whole number reads as the default five
    expect(storedChapterList(structure, [1, 2, 4, 1, 2, 4], 'x')).toEqual({ count: 6, shown: [1, 2, 4, 1, 2], more: true });
    // A flat book reads as before: index + 1, every index counted
    const flat = [{ id: '1', type: 'chapter' }, { id: '2', type: 'chapter' }, { id: '3', type: 'chapter' }];
    expect(storedChapterList(flat, [0, 1, 2])).toEqual({ count: 3, shown: [1, 2, 3], more: false });
  });

  test('app.js: Hahmot luvuittain, Paikat luvuittain and Paikat\'s cards count through storedChapterList', () => {
    const app = read('app.js');
    expect(app).toContain('const seen = storedChapterList(project.structure, char.appearances || []);');
    expect(app).toContain('seen.count > 0 && e(\'div\', { className: \'faust-meta\' },');
    expect(app).toContain('`Esiintyy ${formatCount(seen.count)} luvussa: ${seen.shown.join(\', \')}${seen.more ? \'…\' : \'\'}`');
    expect(app).toContain('const seen = storedChapterList(project.structure, loc.appearances || []);');
    // A place's line is hidden when it has no numbered index and no first mention (no `Esiintyy 0 luvussa`), and a
    // first mention without a counted appearance says only that, as Paikat's card does (the lead, NP-3)
    expect(app).toContain('first !== null && `Ensimmäinen maininta: luku ${first}`,');
    expect(app).toContain('seen.count > 0 && (first !== null ? \'esiintyy\' : \'Esiintyy\') + ` ${formatCount(seen.count)} luvussa`');
    expect(app).toContain('parts.length > 0 && e(\'div\', { className: \'faust-meta\' }, parts.join(\' · \'))');
    expect(app).not.toContain('esiintyy ${formatCount(seen.count)} luvussa`\n');
    expect(app).toContain('const seen = storedChapterList(project.structure, Array.isArray(loc.appearances) ? loc.appearances : []).count;');
    expect(app).toContain('seen > 0 && e(\'span\', null, `Esiintyy ${formatCount(seen)} luvussa`));');
    // No count of the raw stored list is left, and no slice before the numbers are read
    expect(app).not.toMatch(/chapters\.slice\(0, 5\)|formatCount\((chapters|loc\.appearances)\.length\)/);
  });
});
