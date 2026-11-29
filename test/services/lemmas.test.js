/** @jest-environment node */
// Voikko's base forms as a lookup table (long-manuscript stage P6): the table, the key of a text, the words of
// a text and of the terms, and the question a matcher asks of the table.
//
// The analysis in test/fixtures/voikko-baseforms.json is what the voikkospell of the build machine
// (libvoikko from Homebrew, 29 Nov 2026) answered for these words: each word with the BASEFORM of every
// reading, in the shape the main process hands over with `baseForms: true`. Nothing here runs Voikko.

const {
  buildLemmaTable, lemmaKey, matchLemma, wordKey, wordsOf, tokensOf, termWords, termBases, wordBases, opensSentence, lemmaIndex, tableOf
} = require('../../src/services/language/lemmas');
const ANALYSIS = require('../fixtures/voikko-baseforms.json');

const TABLE = buildLemmaTable(ANALYSIS);
const DIAERESIS = '̈';

describe('buildLemmaTable', () => {
  test('a word form in lower case gives its base forms as Voikko writes them; the readings of both cases are joined', () => {
    expect(TABLE).toBeInstanceOf(Map);
    // A name keeps its capital: that is what tells it from a common word written the same way
    expect(TABLE.get('pekan')).toEqual(['Pekka']);
    expect(TABLE.get('pekalle')).toEqual(['Pekka']);
    expect(TABLE.get('pekkaa')).toEqual(['Pekka']);
    expect(TABLE.get('talossa')).toEqual(['talo']);
    expect(TABLE.get('taloon')).toEqual(['talo']);
    expect(TABLE.get('äidin')).toEqual(['äiti']);
    expect(TABLE.get('öljymäellä')).toEqual(['öljymäki']);
    // Two readings of one form
    expect(TABLE.get('annan')).toEqual(['antaa', 'Anna']);
    expect(TABLE.get('kadun')).toEqual(['katua', 'katu']);
    expect(TABLE.get('onnin')).toEqual(['Onni', 'onni']);
    expect(TABLE.get('onnen')).toEqual(['onni']);
    // Pekka and pekka share the row: Voikko knows the name only with its capital
    expect(TABLE.get('pekka')).toEqual(['Pekka']);
    // No key keeps a capital
    expect(Array.from(TABLE.keys()).every(key => key === key.toLocaleLowerCase('fi'))).toBe(true);
  });

  test('a word Voikko does not know has an empty list; a word it was not asked about is not there', () => {
    expect(TABLE.get('zorblaxin')).toEqual([]);
    expect(TABLE.get('peka')).toEqual([]);
    expect(TABLE.has('kissa')).toBe(false);
  });

  test('the two shapes of an analysis are read alike: the readings of utils/voikko.js and the picked base forms', () => {
    const full = buildLemmaTable([
      { word: 'Pekan', known: true, analyses: [{ BASEFORM: 'Pekka', CLASS: 'etunimi' }], suggestions: [] },
      { word: 'virran', known: true, analyses: [{ BASEFORM: 'Virta', CLASS: 'sukunimi' }, { BASEFORM: 'virta', CLASS: 'nimisana' }], suggestions: [] },
      { word: 'Zorblaxin', known: false, analyses: [], suggestions: [] }
    ]);
    expect(Array.from(full)).toEqual([['pekan', ['Pekka']], ['virran', ['Virta', 'virta']], ['zorblaxin', []]]);
  });

  test('a table can be added to; the table given is not changed, and a list handed out earlier neither', () => {
    const first = buildLemmaTable([{ word: 'pekka', known: false, baseForms: [] }]);
    const before = first.get('pekka');
    const second = buildLemmaTable([{ word: 'Pekka', known: true, baseForms: ['Pekka'] }, { word: 'Talon', known: true, baseForms: ['talo'] }], first);
    expect(second).not.toBe(first);
    expect(first.get('pekka')).toEqual([]);
    expect(before).toEqual([]);
    expect(second.get('pekka')).toEqual(['Pekka']);
    expect(second.get('talon')).toEqual(['talo']);
    expect(first.has('talon')).toBe(false);
  });

  test('odd input gives an empty table, never a throw', () => {
    for (const value of [undefined, null, 'x', {}, [null, 5, { word: 7 }, { known: true }, { word: '' }]]) {
      expect(buildLemmaTable(value).size).toBe(0);
    }
    expect(buildLemmaTable([{ word: 'yö', analyses: [null, {}, { BASEFORM: '' }, { BASEFORM: 'yö' }] }]).get('yö')).toEqual(['yö']);
  });
});

describe('the keys', () => {
  test('wordKey: composed letters, lower case, no apostrophe at either end', () => {
    expect(wordKey('Äidin')).toBe('äidin');
    expect(wordKey(`A${DIAERESIS}idin`)).toBe('äidin');
    expect(wordKey('’Pekan’')).toBe('pekan');
    expect(wordKey("vaa'an")).toBe("vaa'an");
    expect(wordKey('EU:n')).toBe('eu:n');
    expect(wordKey(undefined)).toBe('');
  });

  test('lemmaKey: the key a text\'s table is kept under changes with the text and with nothing else', () => {
    const text = 'Pekan vene oli Äidin laiturissa.';
    expect(lemmaKey(text)).toBe(lemmaKey(String(text)));
    expect(lemmaKey(text)).toMatch(/^[0-9a-z]+-[0-9a-z]+$/);
    expect(lemmaKey(text)).not.toBe(lemmaKey(`${text} `));
    expect(lemmaKey(text)).not.toBe(lemmaKey(text.replace('Pekan', 'Pekkn')));
    expect(lemmaKey('')).toBe(lemmaKey(undefined));
  });
});

describe('the words of a text', () => {
  test('wordsOf: each distinct form once, as written, composed; a number is not a word', () => {
    const text = 'Pekan vene, Pekan avain ja pekan. Vuonna 1987 EU:n ”Äiti” sanoi: – Yö!';
    expect(wordsOf(text)).toEqual(['Pekan', 'vene', 'avain', 'ja', 'pekan', 'Vuonna', 'EU:n', 'Äiti', 'sanoi', 'Yö']);
    expect(wordsOf(`A${DIAERESIS}iti ja Äiti`)).toEqual(['Äiti', 'ja']);
    expect(wordsOf('')).toEqual([]);
    expect(wordsOf(null)).toEqual([]);
    // A run of letters longer than a word is not sent to Voikko
    expect(wordsOf(`${'a'.repeat(101)} talo`)).toEqual(['talo']);
  });

  test('tokensOf: every word with its place in the text and its key; a hyphen parts two words, an apostrophe at an end is left out', () => {
    const text = '– ’Pekan’ vene, Marja-Liisan EU:n.';
    expect(tokensOf(text).map(token => [text.slice(token.start, token.end), token.key])).toEqual([
      ['Pekan', 'pekan'], ['vene', 'vene'], ['Marja', 'marja'], ['Liisan', 'liisan'], ['EU:n', 'eu:n']
    ]);
    // The offsets are offsets of the text as it is, also when a letter is decomposed
    const decomposed = `Nyt A${DIAERESIS}idin vene`;
    const tokens = tokensOf(decomposed);
    expect(tokens[1]).toEqual({ start: 4, end: 10, key: 'äidin' });
    expect(decomposed.slice(tokens[2].start, tokens[2].end)).toBe('vene');
  });

  test('termWords: each word of the terms as written, in lower case and with a capital', () => {
    expect(termWords(['Pekka Aaltonen', 'avain'])).toEqual(['Pekka', 'pekka', 'Aaltonen', 'aaltonen', 'avain', 'Avain']);
    expect(termWords(['öljymäki', 'ÄITI'])).toEqual(['öljymäki', 'Öljymäki', 'ÄITI', 'äiti', 'Äiti']);
    expect(termWords(undefined)).toEqual([]);
    expect(termWords([null, 5, ''])).toEqual([]);
  });
});

describe('matchLemma: do a word and a term share a base form', () => {
  test('an inflected form whose stem changes is a form of its name', () => {
    for (const word of ['Pekan', 'Pekalle', 'Pekkaa', 'Pekkakin', 'Pekka']) expect(matchLemma(TABLE, word, 'Pekka')).toBe(true);
    for (const word of ['Marketan', 'Marketalle']) expect(matchLemma(TABLE, word, 'Marketta')).toBe(true);
    for (const word of ['talossa', 'taloon', 'Talon', 'taloja']) expect(matchLemma(TABLE, word, 'talo')).toBe(true);
    for (const word of ['Äidin', 'äidille']) expect(matchLemma(TABLE, word, 'Äiti')).toBe(true);
    expect(matchLemma(TABLE, 'Öljymäellä', 'Öljymäki')).toBe(true);
    expect(matchLemma(TABLE, 'yön', 'yö')).toBe(true);
    expect(matchLemma(TABLE, 'Varissaareen', 'Varissaari')).toBe(true);
    expect(matchLemma(TABLE, 'Kuurannassa', 'Kuuranta')).toBe(true);
    expect(matchLemma(TABLE, 'EU:n', 'EU')).toBe(true);
  });

  test('a word that only begins like the term is another word', () => {
    expect(matchLemma(TABLE, 'Pekkasen', 'Pekka')).toBe(false);
    expect(matchLemma(TABLE, 'Annankadulla', 'Anna')).toBe(false);
    expect(matchLemma(TABLE, 'Mariannen', 'Mari')).toBe(false);
    expect(matchLemma(TABLE, 'talouden', 'talo')).toBe(false);
    expect(matchLemma(TABLE, 'talonmies', 'talo')).toBe(false);
    expect(matchLemma(TABLE, 'avaimenperä', 'avain')).toBe(false);
    expect(matchLemma(TABLE, 'Katarinan', 'Katariina')).toBe(false);
  });

  test('a term written in its base form means that word alone: Anna is not the verb antaa', () => {
    expect(termBases(TABLE, 'Anna')).toEqual(['Anna']);
    expect(matchLemma(TABLE, 'Annalle', 'Anna')).toBe(true);
    expect(matchLemma(TABLE, 'Annan', 'Anna')).toBe(true);
    // "Antoi" is a form of antaa, which the word Anna can also be read as
    expect(matchLemma(TABLE, 'Antoi', 'Anna')).toBe(false);
    expect(termBases(TABLE, 'kuusi')).toEqual(['kuusi']);
    expect(matchLemma(TABLE, 'kuusen', 'kuusi')).toBe(true);
  });

  test('a term written in another form means every base form it has', () => {
    expect(termBases(TABLE, 'talossa')).toEqual(['talo']);
    expect(matchLemma(TABLE, 'taloon', 'talossa')).toBe(true);
    expect(termBases(TABLE, 'kadun')).toEqual(['katua', 'katu']);
    expect(matchLemma(TABLE, 'kadulla', 'kadun')).toBe(true);
  });

  test('a term with a capital that Voikko knows as a name means the name, and keeps its capital (A-03)', () => {
    // Written in its base form
    expect(termBases(TABLE, 'Onni')).toEqual(['Onni']);
    expect(termBases(TABLE, 'Tuuli')).toEqual(['Tuuli']);
    expect(termBases(TABLE, 'Pekka')).toEqual(['Pekka']);
    // An alias in another form
    expect(termBases(TABLE, 'Annan')).toEqual(['Anna']);
    expect(termBases(TABLE, 'Pekan')).toEqual(['Pekka']);
    // A name Voikko knows only as a common word, and a term in lower case: lower case, compared without case
    expect(termBases(TABLE, 'Äiti')).toEqual(['äiti']);
    expect(termBases(TABLE, 'Kuuranta')).toEqual(['kuuranta']);
    expect(termBases(TABLE, 'onni')).toEqual(['onni']);
    expect(termBases(TABLE, 'pekka')).toEqual(['pekka']);
    expect(termBases(TABLE, 'annan')).toEqual(['antaa', 'anna']);

    // Onnen and onnea are forms of the common word only; Onnin and Onnille can be the name's
    expect(matchLemma(TABLE, 'Onnen', 'Onni')).toBe(false);
    expect(matchLemma(TABLE, 'Onnea', 'Onni')).toBe(false);
    expect(matchLemma(TABLE, 'Onnin', 'Onni')).toBe(true);
    expect(matchLemma(TABLE, 'Onnille', 'Onni')).toBe(true);
    expect(matchLemma(TABLE, 'Helmen', 'Helmi')).toBe(false);
    expect(matchLemma(TABLE, 'Helmin', 'Helmi')).toBe(true);
    expect(matchLemma(TABLE, 'Tuulen', 'Tuuli')).toBe(false);
    // The term in lower case is the common word and the name alike
    for (const word of ['Onnen', 'Onnin', 'onnea', 'Onnille']) expect(matchLemma(TABLE, word, 'onni')).toBe(true);
  });

  test('wordBases: where Voikko gives a name and a common word, the way the word is written decides (A-07)', () => {
    const at = (text, word) => ({ text, start: text.indexOf(word) });
    // One kind of reading only: as it is, wherever the word stands
    expect(wordBases(TABLE, 'Pekan')).toEqual(['Pekka']);
    expect(wordBases(TABLE, 'talossa')).toEqual(['talo']);
    // A word in lower case is no name
    expect(wordBases(TABLE, 'annoin')).toEqual(['antaa', 'anto']);
    expect(wordBases(TABLE, 'anna')).toEqual(['antaa']);
    // A capital in the middle of a sentence is a name
    expect(wordBases(TABLE, 'Anna', at('Pekka ja Anna tulivat.', 'Anna'))).toEqual(['Anna']);
    expect(wordBases(TABLE, 'Annoin', at('Sitten Annoin sen.', 'Annoin'))).toEqual(['Anna']);
    // A capital that opens a sentence, or a word whose place is not given, decides nothing
    expect(wordBases(TABLE, 'Anna', at('Anna tuli.', 'Anna'))).toEqual(['antaa', 'Anna']);
    expect(wordBases(TABLE, 'Anna', at('Hän tuli. Anna jäi.', 'Anna'))).toEqual(['antaa', 'Anna']);
    expect(wordBases(TABLE, 'Anna')).toEqual(['antaa', 'Anna']);
    // Unknown, never asked, no table
    expect(wordBases(TABLE, 'Zorblaxin')).toBeNull();
    expect(wordBases(TABLE, 'kissalle')).toBeNull();
    expect(wordBases(null, 'Pekan')).toBeNull();

    // The verb is not found in the name in the middle of a sentence, and the name not in the verb written small
    expect(matchLemma(TABLE, 'Anna', 'antaa', at('Pekka ja Anna tulivat.', 'Anna'))).toBe(false);
    expect(matchLemma(TABLE, 'Anna', 'antaa', at('Anna se tänne.', 'Anna'))).toBe(true);
    expect(matchLemma(TABLE, 'annoin', 'anna')).toBe(false);
    expect(matchLemma(TABLE, 'annoin', 'antaa')).toBe(true);
    // The term's own word is always the term
    expect(matchLemma(TABLE, 'anna', 'anna')).toBe(true);
  });

  test('opensSentence: only a word after a letter, a digit, a comma or a semicolon goes on with its sentence', () => {
    const opens = (text, word) => opensSentence(text, text.lastIndexOf(word));
    expect(opens('Anna tuli.', 'Anna')).toBe(true);
    expect(opens('Hän tuli. Anna jäi.', 'Anna')).toBe(true);
    expect(opens('Tuliko hän? Anna jäi.', 'Anna')).toBe(true);
    expect(opens('Eilen\n– Anna jäi.', 'Anna')).toBe(true);
    expect(opens('Hän sanoi: ”Anna se.”', 'Anna')).toBe(true);
    expect(opens('”Mene!” Anna huusi.', 'Anna')).toBe(true);
    expect(opens('# Anna', 'Anna')).toBe(true);
    expect(opens('Pekka ja Anna tulivat.', 'Anna')).toBe(false);
    expect(opens('”Tule”, Anna sanoi.', 'Anna')).toBe(false);
    expect(opens('Pekka – Anna oli jo mennyt – jäi.', 'Anna')).toBe(false);
    expect(opens('Hän (Anna) tuli; Anna jäi.', 'Anna')).toBe(false);
    expect(opens('Hän näki _Annan_.', 'Annan')).toBe(false);
    expect(opens(`Pa${DIAERESIS}iva${DIAERESIS} Anna`, 'Anna')).toBe(false);
    expect(opensSentence(undefined, 3)).toBe(true);
  });

  test('null when Voikko does not know the word or the term, or was not asked: the prefix rule then decides', () => {
    // An invented name
    expect(matchLemma(TABLE, 'Zorblaxin', 'Zorblax')).toBeNull();
    expect(termBases(TABLE, 'Zorblax')).toBeNull();
    // A stem given as an alias is no word
    expect(matchLemma(TABLE, 'Pekan', 'Peka')).toBeNull();
    expect(matchLemma(TABLE, 'avaimen', 'avaime')).toBeNull();
    // The word is known, the text's word is not
    expect(matchLemma(TABLE, 'Zorblaxin', 'talo')).toBeNull();
    // Never asked about
    expect(matchLemma(TABLE, 'kissalle', 'kissa')).toBeNull();
    expect(matchLemma(TABLE, 'Pekan', 'kissa')).toBeNull();
    // No table
    expect(matchLemma(null, 'Pekan', 'Pekka')).toBeNull();
    expect(matchLemma(undefined, 'Pekan', 'Pekka')).toBeNull();
    expect(matchLemma({}, 'Pekan', 'Pekka')).toBeNull();
  });

  test('the comparison knows no case and reads decomposed letters and quotation marks', () => {
    expect(matchLemma(TABLE, 'PEKAN', 'pekka')).toBe(true);
    expect(matchLemma(TABLE, `A${DIAERESIS}idin`, 'äiti')).toBe(true);
    expect(matchLemma(TABLE, '’Pekan’', 'Pekka')).toBe(true);
  });
});

describe('lemmaIndex: a text read into words once', () => {
  const text = 'Pekan vene oli Äidin laiturissa. Zorblaxin talossa oli Pekka.';

  test('the tokens that are a form of a base form, by their place in the list', () => {
    const index = lemmaIndex(text, TABLE);
    expect(index.table).toBe(TABLE);
    expect(index.text).toBe(text);
    const tokens = index.tokens();
    const words = (base) => index.withBase(base).map(at => text.slice(tokens[at].start, tokens[at].end));
    expect(words('pekka')).toEqual(['Pekan', 'Pekka']);
    // The base form is looked up without case: the matcher asks matchLemma about each candidate
    expect(words('Pekka')).toEqual(['Pekan', 'Pekka']);
    expect(words('äiti')).toEqual(['Äidin']);
    expect(words('talo')).toEqual(['talossa']);
    expect(words('kissa')).toEqual([]);
  });

  test('the tokens that begin with a word, without case: the candidates of the prefix rule', () => {
    const index = lemmaIndex(text, TABLE);
    const tokens = index.tokens();
    const words = (word) => index.opening(word).map(at => text.slice(tokens[at].start, tokens[at].end));
    expect(words('Zorblax')).toEqual(['Zorblaxin']);
    expect(words('pek')).toEqual(['Pekan', 'Pekka']);
    expect(words('äi')).toEqual(['Äidin']);
    expect(words('kissa')).toEqual([]);
    expect(words('')).toEqual([]);
  });

  test('an index of the same text is handed back as it is; one of another text gives its table', () => {
    const index = lemmaIndex(text, TABLE);
    expect(lemmaIndex(text, index)).toBe(index);
    const other = lemmaIndex('Talon ovi.', index);
    expect(other).not.toBe(index);
    expect(other.table).toBe(TABLE);
    expect(other.withBase('talo')).toEqual([0]);
    expect(tableOf(index)).toBe(TABLE);
    expect(tableOf(TABLE)).toBe(TABLE);
    expect(tableOf(null)).toBeNull();
    expect(tableOf({})).toBeNull();
  });

  test('nothing without a table', () => {
    expect(lemmaIndex(text, null)).toBeNull();
    expect(lemmaIndex(text, undefined)).toBeNull();
    expect(lemmaIndex(text, {})).toBeNull();
    expect(lemmaIndex(undefined, TABLE).tokens()).toEqual([]);
  });
});
