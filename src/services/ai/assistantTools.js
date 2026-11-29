/**
 * Liminal Engine reads the manuscript itself (long-manuscript stage P10)
 *
 * When the model's setting `Saa lukea käsikirjoitusta työkaluilla` is on, Liminal Engine's question goes with five
 * tools in the request's `tools` field: four that read (hae_kasikirjoituksesta, lue_luku, lue_kohde, lue_kirjaukset)
 * and one that proposes (ehdota_muutos, never in Kysyvä tila). The model answers with tool_use blocks; the renderer
 * runs each tool here and sends the results back in the next round, at most MAX_ROUNDS requests per question. This
 * module holds what needs no React: the definitions (same order, same text every time, so that a prompt cache keeps
 * its prefix), the rule of the system text, runTool, the loop, and the words of the panel, the row and the setting.
 *
 * Ei tekoälylle (contract rule 1.6): no result ever holds a protected chapter's text, summary, outline or ledger
 * entries. A search skips such chapters, a read of one answers a short refusal the model can pass on, and every result
 * is read through the same windows as the main process's wire guard (utils/noAIGuard.js) before it goes: a passage
 * that also stands in a protected chapter is left out. The guard in the main process still reads every request.
 *
 * ehdota_muutos goes the way of Ehdota valintaan (quickEdit.js suggestText): suggestions in the open chapter only,
 * over a passage that is found in it once; nothing reaches the text without Hyväksy. A request for text that quotes a
 * passage of the open chapter to change it (quotedChange) asks for ehdota_muutos in its first round (tool_choice), so
 * that the change comes as suggestions over the passage, not as a draft at the caret (fix round 2, A-05).
 *
 * Model-facing text is plain Finnish lines with plain digits (the offsets are what lue_kohde takes back).
 * Pure functions and one async loop with its sending injected (test/services/assistantTools.test.js).
 */

const { formatCount } = require('../format.fi.js');
const { chaptersInOrder, stripTodos } = require('./contextBuilder.js');
const { confirmedEntries, formatEntryLine, nameMentioned } = require('../story/ledger.js');
const { searchWord, searchAllForms } = require('../language/lemmaSearch.js');
const { todoRanges } = require('../../editor/termMatch.js');
const { locateQuote } = require('../../editor/locateQuote.js');
const { protectedChapters, buildGuardIndex, findProtected } = require('../../../utils/noAIGuard.js');
const { asksToChange, quotedPassages } = require('./assistantSession.js');

const ASSISTANT_TOOLS = Object.freeze({
  // Requests per question: the round that answers is one of them (contract section 4)
  MAX_ROUNDS: 8,
  // One result at most, and all results of one question at most (never more than LOOP_SHARE of the prompt's room).
  // With the default gateway window (32 000 tokens, 2.7 characters a token) the room is about 76 000 characters: the
  // assistant's context takes some 20 000, the results 24 000 at most, so the eighth request still fits
  RESULT_MAX_CHARS: 6000,
  LOOP_MAX_CHARS: 24000,
  LOOP_SHARE: 0.35,
  // Below this the question's room is used up and nothing more is read
  MIN_ROOM_CHARS: 400,
  // lue_kohde: a span at most this long; a quote's span starts about this far before it, at a paragraph's start
  SPAN_CHARS: 3000,
  SPAN_BEFORE: 1000,
  // hae_kasikirjoituksesta: the hits listed, and the characters on each side of a hit
  SEARCH_HITS: 20,
  SNIPPET_RADIUS: 70,
  // A quote in a read's label, and the chapter list of the system rule
  QUOTE_LABEL_CHARS: 40,
  CHAPTER_LIST_CHARS: 3000,
  // The search word's base forms are awaited this long at most (stage P6's wait)
  WARM_MS: 1500,
  // The calls of one answer that are run; the rest are left out of the turn sent back, and the model is told (the
  // request layer takes at most 64 blocks in a message: utils/aiRequest.js TOOL_LIMITS.BLOCKS)
  MAX_CALLS: 16,
  // A tool_use id as the request layer takes it back (TOOL_LIMITS.USE_ID_CHARS)
  USE_ID_CHARS: 200
});

// A tool's name as the request layer takes it back (utils/aiRequest.js TOOL_NAME_PATTERN). A call whose name is not
// one goes back under this name, so that its result (`Työkalua … ei ole`) still reaches the model (fix round 1, C-03)
const WIRE_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const UNKNOWN_WIRE_NAME = 'tuntematon_tyokalu';

// The models the trial of stage P0 found to answer with tool_use (results section 6; contract amendment A1), and the
// one that answered nothing at all. Compared by the part after the gateway's "providerId:"
const TRIAL_MODELS = Object.freeze({
  supported: Object.freeze(['deepseek-v4.1-flash-abliterated', 'deepseek-v4.1-flash-abliterated-fast', 'glm-5.3-flash-abliterated', 'glm-5.3-abliterated']),
  unusable: Object.freeze(['deepseek-v4.1-flash-abliterated-free'])
});

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const textOf = (value) => (typeof value === 'string' ? value : '');
const oneLine = (value) => textOf(value).replace(/\s+/g, ' ').trim();
const shortQuote = (value, max) => {
  const line = oneLine(value);
  return line.length <= max ? line : `${line.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// A stop's promise (the panel's), or one that never settles
const stopOf = (value) => (value && typeof value.then === 'function' ? value : null);

// ---------------------------------------------------------------------------
// The words (menu-spec section I)
// ---------------------------------------------------------------------------

const andList = (items) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} ja ${items[items.length - 1]}`);

const TOOLS_TEXT = Object.freeze({
  // Tietopaneeli ▸ Tekoäly ▸ Mallin asetukset
  setting: 'Saa lukea käsikirjoitusta työkaluilla',
  settingTip: 'Liminal Engine voi hakea ja lukea lukuja itse, kun vastaus ei ole lähetetyssä aineistossa. Ei tekoälylle -merkittyjä lukuja se ei voi lukea. Jokainen luku näkyy tekoälyn käyttölokissa.',
  settingSupported: 'Mallikokeessa tämä malli tuki työkaluja.',
  settingUntried: 'Tätä mallia ei ole kokeiltu työkaluilla.',
  settingUnusable: 'Tämä malli ei ole käytettävissä: se ei vastannut mallikokeessa lainkaan.',
  settingHint: `Saa lukea käsikirjoitusta työkaluilla: Liminal Engine voi hakea ja lukea lukuja itse. Mallikokeessa työkaluja tukivat ${andList(TRIAL_MODELS.supported)}. Malli ${TRIAL_MODELS.unusable[0]} ei ole käytettävissä: se ei vastannut mallikokeessa lainkaan.`,
  // Mitä malli näkee, under Liminal Engine's row: one short line (in a low window one line at most, so that the choice
  // under the field stays in view: fix round 1, A-04), the rest in its title
  rowOn: 'Työkalut päällä: Liminal Engine voi lukea lukuja itse.',
  rowOnAsking: 'Työkalut päällä: Liminal Engine voi lukea lukuja itse, mutta ei ehdota muutoksia.',
  rowOnText: 'Työkalut päällä: Liminal Engine voi lukea avoimen luvun ja sitä edeltävät luvut.',
  // A request for text that quotes a passage of the open chapter to change it (fix round 2, A-05)
  rowOnChange: 'Työkalut päällä: Liminal Engine ehdottaa muutosta lainaamaasi kohtaan.',
  rowTip: `Enintään ${ASSISTANT_TOOLS.MAX_ROUNDS} kierrosta kysymystä kohden. Ei tekoälylle -merkittyjä lukuja se ei voi lukea. Mitä se luki, näkyy vastauksen alla ja tekoälyn käyttölokissa.`,
  rowTipWrite: 'Muutoksen avoimeen lukuun se ehdottaa tekstiin ehdotuksena, jonka hyväksyt tai hylkäät.',
  rowTipText: 'Tekstipyynnössä se ei lue avoimen luvun jälkeisiä lukuja, koska luonnos kirjoitetaan tietäen vain aiemmat luvut.',
  rowTipChange: 'Kysymys lainaa avoimen luvun kohdan ja pyytää muuttamaan sitä, joten muutos tulee kohdan päälle ehdotuksena, jonka hyväksyt tai hylkäät, eikä luonnoksena kohdistimeen.',
  rowTipAsking: 'Kysyvässä tilassa se ei ehdota muutoksia tekstiin.',
  // Näytä kehote
  promptToolsLabel: 'Työkalut',
  promptToolsHint: 'Lähetetään pyynnön tools-kentässä, ei järjestelmäviestissä. Sama luettelo jokaisessa kysymyksessä.',
  promptChoiceHint: 'Tämän kysymyksen ensimmäinen kierros pyytää mallia käyttämään työkalua ehdota_muutos, koska kysymys lainaa avoimen luvun kohdan ja pyytää muuttamaan sitä.',
  promptRoundsLabel: 'Edellisen kysymyksen kierrokset',
  promptRoundsHint: 'Mitä Liminal Engine luki kullakin kierroksella. Lukujen teksti lähti mallille seuraavan kierroksen pyynnössä.',
  roundLine: (round, seconds, what) => `Kierros ${round} (${seconds}): ${what}`,
  roundAnswered: 'vastasi',
  roundStopped: 'pysäytetty',
  roundFailed: 'epäonnistui',
  roundCapped: 'pyysi vielä lukemaan, mutta kierrosraja täyttyi',
  roundRead: (labels) => `luki ${labels.join(' · ')}`,
  roundSuggested: 'ehdotti muutosta',
  // Under an answer in the panel (muted)
  readLine: (labels) => `Luki: ${labels.join(' · ')}`,
  suggestedLine: (n) => (n === 1
    ? 'Ehdotti muutosta tekstiin: hyväksy tai hylkää se tekstissä.'
    : `Ehdotti ${formatCount(n)} muutosta tekstiin: hyväksy tai hylkää ne tekstissä.`),
  capNote: 'kierrosraja täyttyi',
  capNotice: `Liminal Engine luki käsikirjoitusta ${ASSISTANT_TOOLS.MAX_ROUNDS} kierrosta eikä ehtinyt vastata. Kysy rajatummin, esimerkiksi yhdestä luvusta.`,
  capWithText: `Liminal Engine käytti kaikki ${ASSISTANT_TOOLS.MAX_ROUNDS} kierrosta: vastaus voi olla kesken.`
});

// Read labels: the usage log writes each as `Liminal Engine luki: <label>` (contract section 3)
const READ_LABELS = Object.freeze({
  chapter: (n) => `luku ${n}`,
  span: (n, quote) => `luku ${n}, kohta ”${quote}”`,
  range: (n, from, to) => `luku ${n}, merkit ${formatCount(from)}–${formatCount(to)}`,
  search: (term) => `haku ”${term}”`,
  ledgerChapter: (n) => `kirjaukset: luku ${n}`,
  ledgerName: (name) => `kirjaukset: ”${name}”`,
  refused: (label) => `${label} (Ei tekoälylle, ei luettu)`,
  later: (label) => `${label} (avoimen luvun jälkeen, ei luettu)`,
  missing: (label) => `${label} (ei löytynyt)`,
  withheld: (label) => `${label} (ei näytetty: Ei tekoälylle -tekstiä)`
});

// What the model is told (plain lines; no JSON)
const RESULT_TEXT = Object.freeze({
  protectedChapter: (n) => `Luku ${n} on merkitty ”Ei tekoälylle”: sen tekstiä, tiivistelmää, runkoa ja kirjauksia ei voi lukea. Kerro kirjailijalle, ettet voi lukea lukua ${n}.`,
  laterChapter: (n, open) => `Luku ${n} on avoimen luvun${open ? ` (luku ${open})` : ''} jälkeen. Tekstipyynnössä voi lukea vain avoimen luvun ja sitä edeltävät luvut, koska teksti kirjoitetaan tietäen vain ne.`,
  skippedLater: (open) => `Ei haettu avoimen luvun${open ? ` (luku ${open})` : ''} jälkeisistä luvuista: tekstipyynnössä luetaan vain avoin luku ja sitä edeltävät luvut.`,
  tooManyCalls: (total, run) => `[Vastauksessa oli ${total} työkalukutsua; vain ${run} ensimmäistä ajettiin. Kutsu loput uudelleen, jos tarvitset niitä.]`,
  noChapter: (value, list) => `Lukua ”${value}” ei löydy. ${list}`,
  chapterList: (items) => `Kirjan luvut: ${items.join(', ')}.`,
  chapterListItem: (row) => (row.blocked ? `${row.number} (Ei tekoälylle)` : row.title ? `${row.number} ”${row.title}”` : `${row.number}`),
  needChapter: 'Anna luvun numero (luku).',
  emptyChapter: (n) => `Luvussa ${n} ei ole tekstiä.`,
  chapterHead: (n, title, length) => `Luku ${n}${title ? ` ”${title}”` : ''} (${length} merkkiä):`,
  chapterCut: (n, shown, length) => `[Tulos katkaistu: tässä merkit 0–${shown}, luvussa on ${length} merkkiä. Loput saa työkalulla lue_kohde: luku ${n}, alku ${shown}.]`,
  spanHead: (n, title, from, to, length) => `Luku ${n}${title ? ` ”${title}”` : ''}, merkit ${from}–${to} (luvussa ${length} merkkiä):`,
  spanQuoteAt: (at, count) => (count > 1
    ? `Lainaus alkaa merkistä ${at}. Se esiintyy luvussa ${count} kertaa; tässä ensimmäinen.`
    : `Lainaus alkaa merkistä ${at}.`),
  spanNeedWhere: 'Anna lainaus (tarkka ote luvun tekstistä) tai alku (merkin numero).',
  spanNoQuote: (n) => `Lainausta ei löydy luvusta ${n}. Hae ensin työkalulla hae_kasikirjoituksesta tai lue luku työkalulla lue_luku.`,
  spanPastEnd: (n, length) => `Luvussa ${n} on vain ${length} merkkiä.`,
  searchNeedTerm: 'Anna haettava sana (haku).',
  searchHead: (term, forms, total, chapters) => `Haku ”${term}” (${forms ? 'kaikki taivutusmuodot' : 'sanan alun mukaan'}): ${total} ${total === 1 ? 'osuma' : 'osumaa'} ${chapters} luvussa.`,
  searchNone: (term, forms) => `Haku ”${term}” (${forms ? 'kaikki taivutusmuodot' : 'sanan alun mukaan'}): ei osumia.`,
  searchChapter: (n, title, count) => `Luku ${n}${title ? ` ”${title}”` : ''} (${count} ${count === 1 ? 'osuma' : 'osumaa'}):`,
  searchHit: (at, snippet) => `- merkki ${at}: …${snippet}…`,
  searchListed: (listed, total) => `Näytetään ${listed} ensimmäistä osumaa ${total}:stä.`,
  searchNext: 'Lue osuman ympäristö työkalulla lue_kohde (luku ja lainaus osumasta, tai alku).',
  skipped: (numbers) => `Ei haettu eikä luettu: ${numbers.length === 1 ? 'luku' : 'luvut'} ${numbers.join(', ')} (merkitty ”Ei tekoälylle”).`,
  ledgerNeed: 'Anna luku (luvun numero) tai nimi.',
  ledgerChapterHead: (n, count) => `Jatkuvuuskirjan vahvistetut kirjaukset luvusta ${n} (${count}):`,
  ledgerChapterNone: (n) => `Luvussa ${n} ei ole vahvistettuja kirjauksia.`,
  ledgerNameHead: (name, count) => `Jatkuvuuskirjan vahvistetut kirjaukset, jotka koskevat nimeä ”${name}” (${count}):`,
  ledgerNameNone: (name) => `Nimestä ”${name}” ei ole vahvistettuja kirjauksia.`,
  ledgerFormat: 'Rivin kentät: luku | laji | kuka tai mikä | kirjaus | lainaus.',
  cut: (limit, length) => `[Tulos katkaistu ${limit} merkkiin; koko tulos olisi ${length} merkkiä.]`,
  noRoom: 'Tämän kysymyksen lukutila on käytetty. Vastaa sillä, mitä olet jo lukenut, ja kerro kirjailijalle, jos jotain jäi lukematta.',
  withheld: 'Tätä tulosta ei voi näyttää: siinä on tekstiä, joka on myös luvussa, joka on merkitty ”Ei tekoälylle”.',
  withheldLine: '[Kohta jätetty pois: sama teksti on luvussa, joka on merkitty ”Ei tekoälylle”.]',
  invalidInput: (name) => `Työkalun ${name} syöte ei ollut kelvollinen JSON-olio. Kutsu työkalua uudelleen.`,
  unknownTool: (name, names) => `Työkalua ${name || '(nimetön)'} ei ole. Käytettävissä: ${names.join(', ')}.`,
  writeOff: 'Muutosehdotukset eivät ole käytössä (Kysyvä tila). Kuvaa muutos kirjailijalle omin sanoin.',
  writeNeed: 'Anna luku, lainaus (muutettava kohta tarkasti luvun tekstistä) ja uusi_teksti.',
  writeNoOpen: 'Mikään luku ei ole auki, joten muutosta ei voi ehdottaa. Pyydä kirjailijaa avaamaan luku.',
  writeNotOpen: (n, open) => `Luku ${n} ei ole auki. Muutoksen voi ehdottaa vain avoimeen lukuun (luku ${open}). Pyydä kirjailijaa avaamaan luku ${n}, jos haluat ehdottaa siihen muutosta.`,
  writeNoQuote: (n) => `Lainausta ei löydy luvusta ${n}. Lue kohta ensin (lue_kohde) ja lainaa muutettava teksti tarkasti.`,
  writeManyQuotes: (n, count) => `Lainaus esiintyy luvussa ${n} ${count} kertaa. Anna pidempi lainaus, joka esiintyy luvussa vain kerran.`,
  writeDone: (n, count) => `Ehdotus on tehty lukuun ${n}: ${count} ${count === 1 ? 'muutos näkyy' : 'muutosta näkyy'} tekstissä ehdotuksena. Teksti ei muutu, ennen kuin kirjailija hyväksyy ehdotuksen. Kerro kirjailijalle lyhyesti, mitä ehdotit.`,
  writeFailed: (message) => `Ehdotusta ei voitu tehdä: ${message}`
});

// The rules of the system text while the tools are on. They take the place of the session's material rule
// (assistantSession.js RULES.material), whose last sentence (no answer in the material: say so) kept the default model
// from reading at all, and whose list named "the manuscript's text" as if all of it had been sent (fix round 1, A-01).
// The definitions themselves go in the request's tools field, not here (the lead's note h of stage P10)
const TOOL_RULES = Object.freeze({
  material: 'Nojaa vastauksessa aineistoon: tarinakansion kohteisiin, jatkuvuuskirjan kirjauksiin, lukujen tiivistelmiin, avoimen luvun tekstiin kohdistimen ympäriltä ja siihen, mitä luet työkaluilla. '
    + 'Annettu aineisto on vain osa kirjaa: muiden lukujen tekstiä ei ole lähetetty, ja tiivistelmissä on niistä vain pääasiat.',
  read: 'Kun vastausta ei ole annetussa aineistossa, etsi se käsikirjoituksesta työkaluilla ennen kuin vastaat: hae sanalla (hae_kasikirjoituksesta) ja lue osuman kohta (lue_kohde). Kerro vastauksessa, mistä luvusta tieto on. '
    + 'Sano, ettei vastausta löydy, vasta kun olet hakenut, äläkä väitä lukeneesi tekstiä, jota et ole lukenut. Älä keksi. '
    + 'Luku, joka on merkitty ”Ei tekoälylle”, ei aukea: sano silloin kirjailijalle, ettet voi lukea sitä, äläkä arvaile sen sisältöä.',
  // A request for text knows only the open chapter and the ones before it (P9 fix round 1, C-04): so do its tools
  readText: 'Kun tarvitset yksityiskohdan, jota annetussa aineistossa ei ole, hae se käsikirjoituksesta työkaluilla ennen kuin kirjoitat (hae_kasikirjoituksesta, lue_kohde). '
    + 'Voit lukea vain avoimen luvun ja sitä edeltävät luvut. Luku, joka on merkitty ”Ei tekoälylle”, ei aukea: älä arvaile sen sisältöä.',
  // A passage the question quotes needs no search and no read first (fix round 2, A-05: the models searched and read a
  // sentence that stood in the question, two rounds more)
  write: 'Kun kirjailija pyytää muuttamaan avoimen luvun tekstiä, ehdota muutos työkalulla ehdota_muutos: se tulee tekstiin ehdotuksena, jonka kirjailija hyväksyy tai hylkää. '
    + 'Kun hän lainaa muutettavan kohdan kysymyksessä, anna se lainauksena sellaisenaan äläkä hae tai lue sitä ensin. Älä väitä muuttaneesi tekstiä.',
  // A request for text with ehdota_muutos: in place of the session's text rule (RULES.text), which asks for the text alone
  text: 'Kirjailija pyytää tekstiä käsikirjoitukseen. Jos hän pyytää muuttamaan kohtaa, joka on jo avoimen luvun tekstissä (esimerkiksi lainaa virkkeen ja pyytää muotoilemaan, lyhentämään tai korjaamaan sitä), '
    + 'ehdota muutos työkalulla ehdota_muutos (se tulee tekstiin ehdotuksena, jonka kirjailija hyväksyy tai hylkää): anna lainattu kohta lainauksena sellaisenaan äläkä hae tai lue sitä ensin, ja kerro sen jälkeen yhdellä lauseella, mitä ehdotit; älä väitä muuttaneesi tekstiä. '
    + 'Muuten kirjoita pelkkä teksti kirjan omalla äänellä, ilman johdantoa, otsikkoa tai selitystä, niin että sen voi lisätä käsikirjoitukseen sellaisenaan.',
  chapters: (list) => `${list} Luvut numeroidaan lukujärjestyksessä.`
});

// ---------------------------------------------------------------------------
// The definitions (stable: same order, same text)
// ---------------------------------------------------------------------------

const LIMIT_NOTE = `Tulos on enintään ${ASSISTANT_TOOLS.RESULT_MAX_CHARS} merkkiä; pidempi katkaistaan, ja tulos kertoo sen.`;
const CHAPTER_FIELD = Object.freeze({ type: 'integer', description: 'Luvun numero lukujärjestyksessä (1, 2, 3 …).' });

const deepFreeze = (value) => {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
};

const TOOL_DEFINITIONS = deepFreeze([
  {
    name: 'hae_kasikirjoituksesta',
    description: 'Hakee sanaa tai sanoja käsikirjoituksen kaikista luvuista ja palauttaa osumat luvuittain lyhyen otteen ja merkin numeron kanssa. '
      + 'Taivutusmuodot löytyvät, kun Voikko on käytössä (talo löytää myös muodot talossa ja taloon). Käytä, kun vastausta ei ole annetussa aineistossa tai et tiedä, missä luvussa asia on: muiden lukujen tekstiä ei ole lähetetty. '
      + `Ei tekoälylle -merkittyjä lukuja ei haeta. ${LIMIT_NOTE}`,
    input_schema: {
      type: 'object',
      properties: { haku: { type: 'string', description: 'Haettava sana tai sanat, esimerkiksi nimi, esine tai paikka.' } },
      required: ['haku']
    }
  },
  {
    name: 'lue_luku',
    description: `Lukee yhden luvun koko tekstin. Pitkästä luvusta tulee alku, ja tulos kertoo, mistä merkistä loput saa työkalulla lue_kohde. ${LIMIT_NOTE}`,
    input_schema: {
      type: 'object',
      properties: { luku: CHAPTER_FIELD },
      required: ['luku']
    }
  },
  {
    name: 'lue_kohde',
    description: `Lukee kohdan luvusta: lainauksen ympäriltä (lainaus on tarkka ote luvun tekstistä, esimerkiksi haun osumasta) tai merkkivälin alku–loppu. Kohta on enintään ${ASSISTANT_TOOLS.SPAN_CHARS} merkkiä.`,
    input_schema: {
      type: 'object',
      properties: {
        luku: CHAPTER_FIELD,
        lainaus: { type: 'string', description: 'Tarkka ote luvun tekstistä; kohta luetaan sen ympäriltä.' },
        alku: { type: 'integer', description: 'Ensimmäisen luettavan merkin numero, kun lainausta ei anneta.' },
        loppu: { type: 'integer', description: 'Viimeisen luettavan merkin jälkeinen numero (valinnainen).' }
      },
      required: ['luku']
    }
  },
  {
    name: 'lue_kirjaukset',
    description: `Lukee Jatkuvuuskirjan vahvistetut kirjaukset: yhden luvun kirjaukset tai kaikkien lukujen kirjaukset, jotka koskevat nimeä (henkilö, paikka tai esine). ${LIMIT_NOTE}`,
    input_schema: {
      type: 'object',
      properties: {
        luku: { type: 'integer', description: 'Luvun numero: sen luvun kirjaukset.' },
        nimi: { type: 'string', description: 'Nimi: kirjaukset, jotka koskevat sitä, kaikista luvuista.' }
      }
    }
  },
  {
    name: 'ehdota_muutos',
    description: 'Ehdottaa muutosta avoimen luvun tekstiin. Muutos ei tule tekstiin: kirjailija näkee sen ehdotuksena ja hyväksyy tai hylkää sen. '
      + 'Lainaus on tarkka ote, joka esiintyy luvussa kerran; uusi_teksti ehdotetaan sen tilalle. Vain avoimeen lukuun.',
    input_schema: {
      type: 'object',
      properties: {
        luku: { type: 'integer', description: 'Avoimen luvun numero.' },
        lainaus: { type: 'string', description: 'Muutettava kohta tarkasti luvun tekstistä.' },
        uusi_teksti: { type: 'string', description: 'Teksti, joka ehdotetaan lainauksen tilalle.' }
      },
      required: ['luku', 'lainaus', 'uusi_teksti']
    }
  }
]);

const TOOL_NAMES = Object.freeze(TOOL_DEFINITIONS.map(tool => tool.name));
const READ_TOOLS = TOOL_DEFINITIONS.filter(tool => tool.name !== 'ehdota_muutos');
// The first round of a request for text that changes a quoted passage of the open chapter (toolsFor `change`)
const CHANGE_CHOICE = Object.freeze({ type: 'tool', name: 'ehdota_muutos' });

/**
 * The definitions a question goes with: the four reading tools, and ehdota_muutos when the assistant may propose
 * text (not in Kysyvä tila). The same frozen objects every time.
 * @param {{ write?: boolean }} [options]
 */
function toolDefinitions(options = {}) {
  return isRecord(options) && options.write === true ? TOOL_DEFINITIONS : READ_TOOLS;
}

/** The definitions as Näytä kehote shows them: the JSON that is sent, indented. */
function definitionsText(definitions) {
  return JSON.stringify(Array.isArray(definitions) ? definitions : READ_TOOLS, null, 2);
}

// ---------------------------------------------------------------------------
// When the tools go
// ---------------------------------------------------------------------------

const modelName = (model) => textOf(model).split(':').pop();

/** What the trial of stage P0 says of a model: 'supported', 'unusable' or 'untried'. */
function trialVerdict(model) {
  const name = modelName(model);
  if (TRIAL_MODELS.supported.includes(name)) return 'supported';
  if (TRIAL_MODELS.unusable.includes(name)) return 'unusable';
  return 'untried';
}

/** The hint under a model's checkbox in Mallin asetukset. */
function settingHintFor(model) {
  const verdict = trialVerdict(model);
  return verdict === 'supported' ? TOOLS_TEXT.settingSupported : verdict === 'unusable' ? TOOLS_TEXT.settingUnusable : TOOLS_TEXT.settingUntried;
}

/** Is the setting on for a model (the public config's modelSettings)? Off unless stored as true. */
function toolsSettingOn(config, model) {
  const all = isRecord(config) && isRecord(config.modelSettings) ? config.modelSettings : {};
  const id = textOf(model);
  return id !== '' && Object.prototype.hasOwnProperty.call(all, id) && isRecord(all[id]) && all[id].tools === true;
}

/**
 * Do the tools go with a question, and which of them (the lead's note b of stage P10: Liminal Engine only; no
 * ehdota_muutos in Kysyvä tila). Talk (role `analysis`) reads the whole book. A request for text (role `prose`) is
 * written knowing only the open chapter and the ones before it (P9 fix round 1, C-04), so its tools read only those
 * (`text: true`); it gets ehdota_muutos when it is not about a selection (a selection has Ehdota valintaan; fix round 1
 * of P10, C-01 and A-05: a change asked for in the author's own words is read as a text request). When such a request
 * quotes a passage of the open chapter to change it (`change`: quotedChange found one), its first round asks the model
 * for ehdota_muutos (`choice`, the request's tool_choice): with the tool only offered, the default model wrote the
 * changed sentence as text, a draft at the caret instead of a suggestion over the passage (fix round 2, A-05).
 * @param {{ allowed: boolean, role: string, asking?: boolean, hasSelection?: boolean, change?: boolean }} options
 *   allowed: the model's setting
 * @returns {{ on: boolean, write: boolean, text: boolean, choice: object|null, note: string|null, tip: string|null }}
 *   choice: the first round's tool_choice (null: the model chooses); note: the line under Mitä malli näkee, tip its
 *   title (null when the setting is off: then nothing changes)
 */
function toolsFor({ allowed = false, role = 'analysis', asking = false, hasSelection = false, change = false } = {}) {
  if (allowed !== true) return { on: false, write: false, text: false, choice: null, note: null, tip: null };
  if (asking === true) return { on: true, write: false, text: false, choice: null, note: TOOLS_TEXT.rowOnAsking, tip: `${TOOLS_TEXT.rowTip} ${TOOLS_TEXT.rowTipAsking}` };
  if (role === 'prose') {
    const write = hasSelection !== true;
    const forced = write && change === true;
    return {
      on: true,
      write,
      text: true,
      choice: forced ? CHANGE_CHOICE : null,
      note: forced ? TOOLS_TEXT.rowOnChange : TOOLS_TEXT.rowOnText,
      tip: [TOOLS_TEXT.rowTip, TOOLS_TEXT.rowTipText, forced ? TOOLS_TEXT.rowTipChange : write ? TOOLS_TEXT.rowTipWrite : ''].filter(Boolean).join(' ')
    };
  }
  return { on: true, write: true, text: false, choice: null, note: TOOLS_TEXT.rowOn, tip: `${TOOLS_TEXT.rowTip} ${TOOLS_TEXT.rowTipWrite}` };
}

/**
 * The characters all tool results of one question may take: LOOP_MAX_CHARS, never more than LOOP_SHARE of the prompt's
 * room (aiClient.budgetFor's promptBudgetChars). The context of the question leaves this much room, and the definitions.
 */
function loopRoom(budget) {
  const chars = isRecord(budget) && Number.isFinite(budget.promptBudgetChars) ? budget.promptBudgetChars : 0;
  return Math.max(0, Math.min(ASSISTANT_TOOLS.LOOP_MAX_CHARS, Math.floor(chars * ASSISTANT_TOOLS.LOOP_SHARE)));
}

/** The characters the context leaves for the tools: the results' room and the definitions with their blocks. */
function toolReserve(room, definitions) {
  const defs = JSON.stringify(Array.isArray(definitions) ? definitions : READ_TOOLS).length;
  // Each round adds an assistant turn with its tool_use blocks and a user turn with the results' frames
  return Math.max(0, Math.floor(Number(room) || 0)) + defs + ASSISTANT_TOOLS.MAX_ROUNDS * 300;
}

// ---------------------------------------------------------------------------
// The chapters as the tools see them
// ---------------------------------------------------------------------------

/**
 * Every chapter in reading order with its number (the context builder's numbering), title and mark. `upTo` (a request
 * for text: the chapter it is asked in) marks the chapters after that one `later`: such a request reads none of them.
 * A chapter `upTo` names that is not in the book leaves every chapter later.
 */
function chapterRows(project, upTo = null) {
  const rows = chaptersInOrder(project).map((chapter, index) => ({
    chapter,
    id: chapter.id,
    number: index + 1,
    title: oneLine(chapter.title),
    blocked: chapter.noAI === true,
    later: false
  }));
  if (upTo === null || upTo === undefined) return rows;
  const at = rows.findIndex(row => row.id === upTo);
  return rows.map((row, index) => (at === -1 || index > at ? { ...row, later: true } : row));
}

// The number of the chapter a text request is asked in (null when it is not in the book)
const openNumberOf = (rows) => {
  const later = rows.findIndex(row => row.later);
  if (later === -1) return rows.length > 0 ? rows[rows.length - 1].number : null;
  return later > 0 ? rows[later - 1].number : null;
};

/** The book's chapters in one line for the model: protected ones by number only. */
function chapterListLine(rows, max = ASSISTANT_TOOLS.CHAPTER_LIST_CHARS) {
  const items = [];
  let used = 0;
  for (const row of rows) {
    const item = RESULT_TEXT.chapterListItem(row);
    if (used + item.length + 2 > max) {
      items.push('…');
      break;
    }
    items.push(item);
    used += item.length + 2;
  }
  return RESULT_TEXT.chapterList(items);
}

/**
 * The rule lines of the system text while the tools are on, in the place of the session's material rule: what the
 * material is and that it is only part of the book, what the tools are for, the book's chapters (a protected chapter
 * by its number only), and for talk with ehdota_muutos the rule of proposing. A request for text (`upTo`: the chapter
 * it is asked in) lists only that chapter and the ones before it; its rule of proposing is its text rule (toolTextRule).
 * @param {object} project
 * @param {{ write?: boolean, upTo?: string|null }} [options]
 * @returns {string[]}
 */
function toolRules(project, options = {}) {
  const given = isRecord(options) ? options : {};
  const text = given.upTo !== undefined && given.upTo !== null;
  const rows = chapterRows(project, text ? given.upTo : null).filter(row => !row.later);
  const rules = [TOOL_RULES.material, text ? TOOL_RULES.readText : TOOL_RULES.read];
  if (rows.length > 0) rules.push(TOOL_RULES.chapters(chapterListLine(rows)));
  if (!text && given.write === true) rules.push(TOOL_RULES.write);
  return rules;
}

/** The text rule of a request for text that may propose (in the place of the session's RULES.text), else null. */
function toolTextRule(options = {}) {
  const given = isRecord(options) ? options : {};
  return given.text === true && given.write === true ? TOOL_RULES.text : null;
}

// The number or title a model gave; a title is matched without case and the marks around it
function findRow(rows, value) {
  if (Number.isInteger(value)) return rows.find(row => row.number === value) || null;
  const given = oneLine(typeof value === 'number' ? String(value) : value);
  if (!given) return null;
  const digits = /^(?:luku\s*)?(\d{1,5})\.?$/i.exec(given);
  if (digits) return rows.find(row => row.number === Number(digits[1])) || null;
  const plain = given.replace(/^[”"'“«]+|[”"'“»]+$/g, '').trim().toLocaleLowerCase('fi');
  return rows.find(row => row.title.toLocaleLowerCase('fi') === plain) || null;
}

const givenLabel = (value) => shortQuote(Number.isFinite(value) ? String(value) : textOf(value), 40) || '?';

// The text a tool reads: the editor's for the open chapter (deps.textOf), else the stored one
function chapterText(row, deps) {
  if (deps && typeof deps.textOf === 'function') {
    const live = deps.textOf(row.chapter);
    if (typeof live === 'string') return live;
  }
  return textOf(row.chapter.content);
}

// A whole number the model gave (also as text), else null
function integerOf(value) {
  if (Number.isInteger(value)) return value;
  if (typeof value === 'string' && /^\s*\d{1,7}\s*$/.test(value)) return Number(value.trim());
  return null;
}

// ---------------------------------------------------------------------------
// What leaves the tools: cut to the room, and never protected text
// ---------------------------------------------------------------------------

// Cut at a line or word end before the limit
function cutText(value, limit) {
  if (value.length <= limit) return value;
  const head = value.slice(0, Math.max(0, limit));
  const line = head.lastIndexOf('\n');
  if (line > limit * 0.6) return head.slice(0, line);
  const space = head.lastIndexOf(' ');
  return space > limit * 0.6 ? head.slice(0, space) : head;
}

/**
 * A result as it may go: every line that the wire guard would read as a protected chapter's is left out, and when the
 * rest still overlaps one (a window across two lines), nothing of it goes. `withheld` says which happened.
 */
function screenResult(content, guard) {
  const index = Array.isArray(guard) ? guard : [];
  if (index.length === 0 || !findProtected(content, index)) return { content, withheld: 0, whole: false };
  let withheld = 0;
  const lines = content.split('\n').map((line) => {
    if (!findProtected(line, index)) return line;
    withheld += 1;
    return RESULT_TEXT.withheldLine;
  });
  const kept = lines.join('\n');
  if (findProtected(kept, index)) return { content: RESULT_TEXT.withheld, withheld: Math.max(1, withheld), whole: true };
  return { content: kept, withheld, whole: false };
}

/** The guard's index of a project's protected chapters (utils/noAIGuard.js), for the results of one question. */
function guardFor(project) {
  return buildGuardIndex(protectedChapters(project));
}

// ---------------------------------------------------------------------------
// The tools
// ---------------------------------------------------------------------------

const outcome = (content, fields = {}) => ({ content, read: null, kind: 'error', suggested: 0, cut: false, ...fields });

// The chapters a tool may name to the model: in a request for text, none after the open one
const shownRows = (rows) => rows.filter(row => !row.later);
const noChapterText = (asked, rows) => RESULT_TEXT.noChapter(givenLabel(asked), chapterListLine(shownRows(rows)));

// A chapter the tools do not read: after the open one in a request for text, or marked Ei tekoälylle. The refusal is
// a short sentence the model can pass on; nothing of the chapter is in it
function closedChapter(row, rows, label) {
  if (row.later) return outcome(RESULT_TEXT.laterChapter(row.number, openNumberOf(rows)), { kind: 'refused', read: label ? READ_LABELS.later(label) : null });
  if (row.blocked) return outcome(RESULT_TEXT.protectedChapter(row.number), { kind: 'refused', read: label ? READ_LABELS.refused(label) : null });
  return null;
}

function readChapter(input, rows, deps, limit) {
  const asked = isRecord(input) ? input.luku : undefined;
  if (asked === undefined || asked === null || asked === '') return outcome(RESULT_TEXT.needChapter);
  const row = findRow(rows, asked);
  if (!row) return outcome(noChapterText(asked, rows), { kind: 'missing', read: READ_LABELS.missing(READ_LABELS.chapter(givenLabel(asked))) });
  const label = READ_LABELS.chapter(row.number);
  const closed = closedChapter(row, rows, label);
  if (closed) return closed;
  const raw = chapterText(row, deps);
  if (!raw.trim()) return outcome(RESULT_TEXT.emptyChapter(row.number), { kind: 'read', read: label });

  const head = RESULT_TEXT.chapterHead(row.number, row.title, raw.length);
  const room = Math.max(0, limit - head.length - 200);
  if (stripTodos(raw).length + head.length + 1 <= limit) {
    return outcome(`${head}\n${stripTodos(raw)}`, { kind: 'read', read: label });
  }
  // The raw end is what lue_kohde takes back as its start
  const end = cutText(raw, room).length;
  return outcome(`${head}\n${stripTodos(raw.slice(0, end))}\n${RESULT_TEXT.chapterCut(row.number, end, raw.length)}`, { kind: 'read', read: label, cut: true });
}

// A span's start at a paragraph's start shortly before `from` (else at a word start), and its end at a line end
function spanAround(text, from, to) {
  let start = Math.max(0, from - ASSISTANT_TOOLS.SPAN_BEFORE);
  if (start > 0) {
    const line = text.indexOf('\n', start);
    if (line !== -1 && line < from) start = line + 1;
    else {
      const space = text.indexOf(' ', start);
      start = space !== -1 && space < from ? space + 1 : from;
    }
  }
  let end = Math.min(text.length, start + ASSISTANT_TOOLS.SPAN_CHARS);
  if (end < to) end = Math.min(text.length, to);
  if (end < text.length) {
    const line = text.lastIndexOf('\n', end);
    if (line > to) end = line;
    else {
      const space = text.lastIndexOf(' ', end);
      if (space > to) end = space;
    }
  }
  return { start, end };
}

function readSpan(input, rows, deps, limit) {
  const given = isRecord(input) ? input : {};
  if (given.luku === undefined || given.luku === null || given.luku === '') return outcome(RESULT_TEXT.needChapter);
  const row = findRow(rows, given.luku);
  if (!row) return outcome(noChapterText(given.luku, rows), { kind: 'missing', read: READ_LABELS.missing(READ_LABELS.chapter(givenLabel(given.luku))) });
  const closed = closedChapter(row, rows, READ_LABELS.chapter(row.number));
  if (closed) return closed;
  const raw = chapterText(row, deps);
  const quote = textOf(given.lainaus).trim();
  const alku = integerOf(given.alku);
  if (!quote && alku === null) return outcome(RESULT_TEXT.spanNeedWhere);

  let start;
  let end;
  let note = '';
  let label;
  if (quote) {
    const found = locateQuote(raw, quote);
    if (!found) return outcome(RESULT_TEXT.spanNoQuote(row.number), { kind: 'missing', read: READ_LABELS.missing(READ_LABELS.span(row.number, shortQuote(quote, ASSISTANT_TOOLS.QUOTE_LABEL_CHARS))) });
    ({ start, end } = spanAround(raw, found.from, found.to));
    note = RESULT_TEXT.spanQuoteAt(found.from, found.count);
    label = READ_LABELS.span(row.number, shortQuote(raw.slice(found.from, found.to), ASSISTANT_TOOLS.QUOTE_LABEL_CHARS));
  } else {
    if (alku >= raw.length) return outcome(RESULT_TEXT.spanPastEnd(row.number, raw.length), { kind: 'missing', read: READ_LABELS.missing(READ_LABELS.range(row.number, alku, alku)) });
    start = Math.max(0, alku);
    const loppu = integerOf(given.loppu);
    end = Math.min(raw.length, loppu !== null && loppu > start ? loppu : start + ASSISTANT_TOOLS.SPAN_CHARS, start + ASSISTANT_TOOLS.SPAN_CHARS);
    label = READ_LABELS.range(row.number, start, end);
  }
  const head = RESULT_TEXT.spanHead(row.number, row.title, start, end, raw.length);
  // The offsets in the head are the chapter's; the blank lines at the span's ends are not sent
  const body = stripTodos(raw.slice(start, end)).replace(/^\n+|\n+$/g, '');
  return outcome([head, note, body].filter(Boolean).join('\n'), { kind: 'read', read: label });
}

// The words around a hit on one line, cut at word ends
function snippetOf(text, start, end, radius) {
  const from = Math.max(0, start - radius);
  const to = Math.min(text.length, end + radius);
  let before = text.slice(from, start);
  let after = text.slice(end, to);
  if (from > 0 && /\s/.test(before)) before = before.replace(/^\S*\s+/, '');
  if (to < text.length && /\s/.test(after)) after = after.replace(/\s+\S*$/, '');
  return oneLine(`${before}${text.slice(start, end)}${after}`);
}

async function searchBook(input, rows, deps) {
  const term = oneLine(isRecord(input) ? (input.haku ?? input.sana ?? input.query) : '');
  if (!searchWord(term)) return outcome(RESULT_TEXT.searchNeedTerm);
  if (deps && typeof deps.warmTerms === 'function') {
    // A stop ends the wait at once (the lead's note d; fix round 1, C-02): the loop then sends nothing more
    const stop = stopOf(deps.stopped);
    try {
      await Promise.race([Promise.resolve(deps.warmTerms([term])), wait(ASSISTANT_TOOLS.WARM_MS), ...(stop ? [stop] : [])]);
    } catch {
      // Without base forms the search goes by the word's beginning
    }
  }
  const raw = deps ? (typeof deps.lemmaTable === 'function' ? deps.lemmaTable() : deps.lemmaTable) : null;
  const table = raw instanceof Map ? raw : null;
  const open = rows.filter(row => !row.blocked && !row.later);
  // A chapter after the open one in a request for text is not named at all; one marked Ei tekoälylle by its number
  const blocked = rows.filter(row => row.blocked && !row.later).map(row => row.number);
  const laterSkipped = rows.some(row => row.later) ? RESULT_TEXT.skippedLater(openNumberOf(rows)) : '';
  const texts = new Map(open.map(row => [row.id, chapterText(row, deps)]));
  const hits = searchAllForms(open.map(row => ({ id: row.id, title: row.title, content: texts.get(row.id) })), term, table)
    // A hit inside the author's own note ([TODO …]) is not text of the book: the context leaves notes out too
    .filter((hit) => {
      const notes = todoRanges(texts.get(hit.chapterId));
      return !notes.some(note => hit.start >= note.start && hit.start < note.end);
    });
  const label = READ_LABELS.search(shortQuote(term, ASSISTANT_TOOLS.QUOTE_LABEL_CHARS));
  const skipped = [blocked.length > 0 ? RESULT_TEXT.skipped(blocked) : '', laterSkipped].filter(Boolean).join('\n');
  if (hits.length === 0) return outcome([RESULT_TEXT.searchNone(term, !!table), skipped].filter(Boolean).join('\n'), { kind: 'search', read: label });

  const byChapter = new Map();
  for (const hit of hits) {
    if (!byChapter.has(hit.chapterId)) byChapter.set(hit.chapterId, []);
    byChapter.get(hit.chapterId).push(hit);
  }
  const lines = [RESULT_TEXT.searchHead(term, !!table, hits.length, byChapter.size)];
  let listed = 0;
  for (const row of open) {
    const own = byChapter.get(row.id);
    if (!own) continue;
    lines.push(RESULT_TEXT.searchChapter(row.number, row.title, own.length));
    for (const hit of own) {
      if (listed >= ASSISTANT_TOOLS.SEARCH_HITS) break;
      lines.push(RESULT_TEXT.searchHit(hit.start, snippetOf(texts.get(row.id), hit.start, hit.end, ASSISTANT_TOOLS.SNIPPET_RADIUS)));
      listed += 1;
    }
  }
  if (listed < hits.length) lines.push(RESULT_TEXT.searchListed(listed, hits.length));
  lines.push(RESULT_TEXT.searchNext);
  if (skipped) lines.push(skipped);
  return outcome(lines.join('\n'), { kind: 'search', read: label });
}

// The Tarinakansio entries a name stands for: by its name or an alias
function codexIdsFor(project, name) {
  const key = oneLine(name).toLocaleLowerCase('fi');
  const ids = new Set();
  for (const entry of isRecord(project) && Array.isArray(project.codex) ? project.codex : []) {
    if (!isRecord(entry) || typeof entry.id !== 'string') continue;
    const names = [entry.name, ...(Array.isArray(entry.aliases) ? entry.aliases : [])].map(item => oneLine(item).toLocaleLowerCase('fi')).filter(Boolean);
    if (names.some(item => item === key || item.split(' ').includes(key) || key.split(' ').includes(item))) ids.add(entry.id);
  }
  return ids;
}

function readLedger(input, rows, deps) {
  const given = isRecord(input) ? input : {};
  const asked = given.luku;
  const name = oneLine(given.nimi);
  const hasChapter = asked !== undefined && asked !== null && asked !== '';
  if (!hasChapter && !name) return outcome(RESULT_TEXT.ledgerNeed);
  const project = deps ? deps.project : null;
  // The entries come through the ledger's own selector with forModel (amendment A4; fix round 1, C-09); the numbers
  // are the tools' (the same reading order)
  const numbers = new Map(rows.map(row => [row.id, row.number]));
  const upTo = rows.some(row => row.later) ? (rows.filter(row => !row.later).pop() || { id: '' }).id : null;
  const lineOf = (item) => formatEntryLine({ entry: item.entry, number: numbers.get(item.chapterId) || item.number });

  if (hasChapter) {
    const row = findRow(rows, asked);
    if (!row) return outcome(noChapterText(asked, rows), { kind: 'missing', read: READ_LABELS.missing(READ_LABELS.ledgerChapter(givenLabel(asked))) });
    const label = READ_LABELS.ledgerChapter(row.number);
    const closed = closedChapter(row, rows, label);
    if (closed) return closed;
    const entries = confirmedEntries(project, { chapterId: row.id, forModel: true });
    if (entries.length === 0) return outcome(RESULT_TEXT.ledgerChapterNone(row.number), { kind: 'ledger', read: label });
    return outcome([RESULT_TEXT.ledgerChapterHead(row.number, entries.length), RESULT_TEXT.ledgerFormat, ...entries.map(lineOf)].join('\n'), { kind: 'ledger', read: label });
  }

  // A name is matched as mentions are: with Voikko's base forms only when Tarinakansio's setting uses them (amendment
  // A6; deps.mentionTable is lemmaCache's table(), null with the setting off)
  const raw = deps ? (typeof deps.mentionTable === 'function' ? deps.mentionTable() : deps.mentionTable) : null;
  const lemmas = raw instanceof Map ? raw : null;
  const ids = codexIdsFor(project, name);
  const about = (entry) => (entry.subjectId && ids.has(entry.subjectId))
    || nameMentioned(entry.subject, name, lemmas) || nameMentioned(name, entry.subject, null)
    || nameMentioned(entry.text, name, lemmas);
  // A chapter marked Ei tekoälylle gives nothing, not even a count; in a request for text no chapter after the open one
  const lines = confirmedEntries(project, { forModel: true, ...(upTo !== null ? { upTo } : null) })
    .filter(item => numbers.has(item.chapterId) && about(item.entry))
    .map(lineOf);
  const label = READ_LABELS.ledgerName(shortQuote(name, ASSISTANT_TOOLS.QUOTE_LABEL_CHARS));
  const blocked = rows.filter(row => row.blocked && !row.later).map(row => row.number);
  const skipped = blocked.length > 0 ? RESULT_TEXT.skipped(blocked) : '';
  if (lines.length === 0) return outcome([RESULT_TEXT.ledgerNameNone(name), skipped].filter(Boolean).join('\n'), { kind: 'ledger', read: label });
  return outcome([RESULT_TEXT.ledgerNameHead(name, lines.length), RESULT_TEXT.ledgerFormat, ...lines, skipped].filter(Boolean).join('\n'), { kind: 'ledger', read: label });
}

/**
 * Where a quote stands in a chapter's text, by ehdota_muutos's rule: the passage as the chapter has it (the quote may
 * differ in its quotation marks and spaces; not found by its first words only), and once only, also counting the
 * words inside a longer word (Pekka in Pekkaa): a suggestion over the wrong one of two would be a change the author did
 * not ask for.
 * @returns {{ place: {from: number, to: number, text: string}|null, count: number }} count 0: not found
 */
function findOnce(text, quote) {
  const found = locateQuote(text, quote);
  if (!found || found.method === 'prefix' || found.to <= found.from) return { place: null, count: 0 };
  const passage = text.slice(found.from, found.to);
  let count = 0;
  for (let at = text.indexOf(passage); at !== -1; at = text.indexOf(passage, at + passage.length)) count += 1;
  count = Math.max(count, found.count);
  return { place: count > 1 ? null : { from: found.from, to: found.to, text: passage }, count };
}

/**
 * The passage of the open chapter a request for text asks to change (fix round 2 of P10, A-05): the question asks for
 * a change in its words (assistantSession.js asksToChange: Muotoile, Lyhennä, Korjaa …) and quotes a passage that
 * stands in the open chapter once (findOnce, ehdota_muutos's own rule). Its first round then asks for ehdota_muutos
 * (toolsFor `change`). Nothing of the chapter goes anywhere from here: the answer only decides the request's
 * tool_choice. Null for a chapter marked Ei tekoälylle, and when no quoted passage stands there once.
 * @param {{ question: string, text: string, blocked?: boolean, names?: string[] }} options text: the open chapter's
 *   text now; names: the book's names (questionNames), as the role is read
 * @returns {{ quote: string, from: number, to: number }|null}
 */
function quotedChange({ question = '', text = '', blocked = false, names = [] } = {}) {
  if (blocked === true || typeof text !== 'string' || text === '' || !asksToChange(question, { names })) return null;
  for (const quote of quotedPassages(question)) {
    const once = findOnce(text, quote);
    if (once.place) return { quote, from: once.place.from, to: once.place.to };
  }
  return null;
}

function proposeChange(input, rows, deps) {
  if (!deps || deps.write !== true) return outcome(RESULT_TEXT.writeOff);
  const given = isRecord(input) ? input : {};
  const quote = textOf(given.lainaus);
  const replacement = textOf(given.uusi_teksti);
  if (given.luku === undefined || given.luku === null || given.luku === '' || !quote.trim() || !replacement.trim()) return outcome(RESULT_TEXT.writeNeed);
  const row = findRow(rows, given.luku);
  if (!row) return outcome(noChapterText(given.luku, rows));
  const closed = closedChapter(row, rows, null);
  if (closed) return closed;
  const openId = deps.openChapterId;
  const open = rows.find(item => item.id === openId) || null;
  if (!open) return outcome(RESULT_TEXT.writeNoOpen);
  if (open.id !== row.id) return outcome(RESULT_TEXT.writeNotOpen(row.number, open.number));

  const text = chapterText(row, deps);
  const once = findOnce(text, quote);
  if (once.count === 0) return outcome(RESULT_TEXT.writeNoQuote(row.number));
  if (!once.place) return outcome(RESULT_TEXT.writeManyQuotes(row.number, once.count));
  if (typeof deps.suggest !== 'function') return outcome(RESULT_TEXT.writeFailed('ehdotuksia ei voi tehdä nyt.'));
  const target = { text: once.place.text, start: once.place.from, end: once.place.to };
  let result;
  try {
    result = deps.suggest({ chapterId: row.id, target, text: replacement });
  } catch (error) {
    result = { ok: false, message: textOf(error && error.message) || 'tuntematon virhe.' };
  }
  if (!result || result.ok !== true) {
    const message = textOf(result && result.message) || 'tuntematon virhe.';
    return outcome(RESULT_TEXT.writeFailed(message));
  }
  const changes = Number.isInteger(result.count) && result.count > 0 ? result.count : 1;
  return outcome(RESULT_TEXT.writeDone(row.number, changes), { kind: 'suggest', suggested: 1 });
}

/**
 * Run one tool. Never throws and never returns a protected chapter's text, summary, outline or entries.
 * @param {string} name
 * @param {object|null} input the tool_use block's input (null: it was not a JSON object)
 * @param {object} deps
 * @param {object} deps.project the project now
 * @param {*} [deps.openChapterId] the chapter open in the editor now (ehdota_muutos)
 * @param {(chapter: object) => string|undefined} [deps.textOf] a chapter's text now (the editor's for the open one)
 * @param {Map|null|(() => Map|null)} [deps.lemmaTable] Voikko's base forms for the search (lemmaCache's
 *   table({ any: true }): the search by base form has its own switch, as in Etsi)
 * @param {Map|null|(() => Map|null)} [deps.mentionTable] Voikko's base forms for a name in lue_kirjaukset (lemmaCache's
 *   table(): null when Tarinakansio's setting is off)
 * @param {(terms: string[]) => Promise} [deps.warmTerms] asks the search word's base forms first
 * @param {Promise} [deps.stopped] settles when the question is stopped: a wait for base forms ends with it
 * @param {Array} [deps.guard] guardFor(project); built from the project when missing
 * @param {number} [deps.room] the characters this result may take (the question's room left)
 * @param {boolean} [deps.write] ehdota_muutos is offered
 * @param {string|null} [deps.upTo] a request for text: the chapter it is asked in; no tool reads a chapter after it
 * @param {(options: {chapterId, target, text}) => {ok: boolean, count?: number, message?: string}} [deps.suggest]
 *   quickEdit.js suggestText through the app
 * @returns {Promise<{ content: string, read: string|null, kind: string, suggested: number, cut: boolean,
 *   withheld?: number }>} read: the label the usage log and the panel show (null when nothing was read)
 */
async function runTool(name, input, deps = {}) {
  const given = isRecord(deps) ? deps : {};
  const room = Number.isFinite(given.room) ? Math.max(0, Math.floor(given.room)) : ASSISTANT_TOOLS.RESULT_MAX_CHARS;
  const limit = Math.min(ASSISTANT_TOOLS.RESULT_MAX_CHARS, room);
  const known = TOOL_NAMES.includes(name) && (name !== 'ehdota_muutos' || given.write === true);
  if (!known) return outcome(RESULT_TEXT.unknownTool(textOf(name), toolDefinitions({ write: given.write === true }).map(tool => tool.name)));
  if (!isRecord(input)) return outcome(RESULT_TEXT.invalidInput(name));
  if (name !== 'ehdota_muutos' && limit < ASSISTANT_TOOLS.MIN_ROOM_CHARS) return outcome(RESULT_TEXT.noRoom, { kind: 'room' });

  let result;
  try {
    const rows = chapterRows(given.project, given.upTo === undefined ? null : given.upTo);
    if (name === 'lue_luku') result = readChapter(input, rows, given, limit);
    else if (name === 'lue_kohde') result = readSpan(input, rows, given, limit);
    else if (name === 'hae_kasikirjoituksesta') result = await searchBook(input, rows, given);
    else if (name === 'lue_kirjaukset') result = readLedger(input, rows, given);
    else result = proposeChange(input, rows, given);
  } catch (error) {
    result = outcome(RESULT_TEXT.writeFailed(textOf(error && error.message) || 'tuntematon virhe.'));
  }

  // Never more than the room, and never a passage that also stands in a protected chapter
  let content = result.content;
  if (content.length > limit) {
    const note = RESULT_TEXT.cut(limit, content.length);
    content = `${cutText(content, Math.max(0, limit - note.length - 1))}\n${note}`;
    result = { ...result, cut: true };
  }
  const guard = Array.isArray(given.guard) ? given.guard : guardFor(given.project);
  const screened = screenResult(content, guard);
  if (screened.withheld > 0) {
    const read = result.read ? READ_LABELS.withheld(result.read) : null;
    return { ...result, content: screened.content, read: screened.whole ? read : result.read, withheld: screened.withheld };
  }
  return { ...result, content };
}

// ---------------------------------------------------------------------------
// The loop
// ---------------------------------------------------------------------------

/** A call's name as it goes back: the model's own when the request layer takes it, else UNKNOWN_WIRE_NAME. */
function wireName(name) {
  return typeof name === 'string' && WIRE_NAME.test(name) ? name : UNKNOWN_WIRE_NAME;
}

/**
 * The assistant turn that is sent back: its tool_use blocks only, never a thinking block (P0 results section 6). A
 * name the request layer would refuse goes as UNKNOWN_WIRE_NAME (its result says the tool does not exist).
 */
function assistantTurn(uses) {
  return { role: 'assistant', content: uses.map(use => ({ type: 'tool_use', id: use.id, name: wireName(use.name), input: isRecord(use.input) ? use.input : {} })) };
}

// The calls of one answer as they go back: an id the request layer takes and that no earlier call of the question has
// (else faust_<round>_<n>), and MAX_CALLS of them at most
function callsOf(uses, round, seen) {
  return uses.slice(0, ASSISTANT_TOOLS.MAX_CALLS).map((use, index) => {
    const own = textOf(use.id);
    const id = own && own.length <= ASSISTANT_TOOLS.USE_ID_CHARS && !seen.has(own) ? own : `faust_${round}_${index + 1}`;
    seen.add(id);
    return { ...use, id };
  });
}

/**
 * Did a request leave for the model? Not when it failed before it was sent: the request layer refused it (an
 * invalid request), Tekoäly pois, the wire guard, no key or model, no bridge (aiClient's result says `sent: false`).
 * A result without the field (a canned one) counts as sent.
 */
const wentOut = (result) => !(isRecord(result) && result.sent === false);

/** The user turn with the results, in the order of the calls. */
function resultsTurn(results) {
  return { role: 'user', content: results.map(item => ({ type: 'tool_result', tool_use_id: item.id, content: item.content })) };
}

/**
 * One question's rounds: send, run the tools the answer calls, send their results back, until the model answers
 * without calling a tool, a request fails or is stopped, or MAX_ROUNDS requests have gone. A stop (isCancelled) ends
 * the loop at once, also between rounds and between two tools; the tools of the last round are not run (the cap).
 *
 * @param {object} options
 * @param {string} options.system
 * @param {Array} options.messages the first request's turns (the conversation and the question with its context)
 * @param {Array} options.tools toolDefinitions(...)
 * @param {(request: {system, messages, tools}, info: {round: number, reads: string[]}) => Promise<object>} options.send
 *   one request through aiClient; reads: the labels whose results this request carries (the usage log's lines)
 * @param {(use: {id, name, input}, info: {round: number, room: number, result: object}) => Promise<object>} options.run
 *   runTool for one call; result: the answer that called it (its logMeta goes with a suggestion)
 * @param {() => boolean} [options.isCancelled]
 * @param {Promise} [options.stopped] settles when the question is stopped: a tool still running (a search waiting for
 *   base forms) is not waited for (the lead's note d; fix round 1, C-02)
 * @param {(state: object) => void} [options.onRound] when a request leaves with reads and after each round: { round,
 *   rounds, reads, text, last, suggested }
 * @param {number} [options.room] the characters all results may take (loopRoom)
 * @param {object|null} [options.firstChoice] the first request's tool_choice (toolsFor `choice`; fix round 2, A-05);
 *   the later rounds go without one. A server that refuses it (bad_request) gets the first round again without it
 * @param {number} [options.maxRounds]
 * @returns {Promise<{ result: object|null, text: string, last: string, rounds: Array, reads: string[], suggested: number,
 *   capped: boolean, cancelled: boolean, ms: number }>} result: the last request's; text: the answers' text of every
 *   round, joined; last: the text of the round that answered without calling a tool ('' when none did: the cap, a stop
 *   or a failure after a tool round); reads: the labels of results that went to the model with a request that left
 *   (shown from the moment it leaves: fix round 1, C-04 and A-02); rounds: { round, ms, stopReason, ok, reads,
 *   suggested, capped? }, a round's reads being those of its tools whose results left with the next request
 */
async function runToolLoop({ system = '', messages = [], tools = [], send, run, isCancelled, stopped: stopSignal, onRound, room = ASSISTANT_TOOLS.LOOP_MAX_CHARS, firstChoice = null, maxRounds = ASSISTANT_TOOLS.MAX_ROUNDS } = {}) {
  const STOP = {};
  const halted = stopOf(stopSignal) ? stopOf(stopSignal).then(() => STOP, () => STOP) : null;
  const stopped = () => typeof isCancelled === 'function' && isCancelled() === true;
  const turns = Array.isArray(messages) ? messages.slice() : [];
  const rounds = [];
  const texts = [];
  const reads = [];
  const seenIds = new Set();
  let pending = [];      // the labels whose results go with the next request
  let pendingRound = null;
  let suggested = 0;
  let left = Math.max(0, Math.floor(Number(room) || 0));
  let last = null;
  let answered = '';
  let ms = 0;
  // Only the first request goes with a tool_choice; a request without one is as it was before (no field)
  let choice = isRecord(firstChoice) && typeof firstChoice.type === 'string' ? firstChoice : null;
  const finish = (fields) => ({ result: last, text: texts.join('\n\n'), last: answered, rounds, reads, suggested, capped: false, cancelled: false, ms, ...fields });
  const tell = () => {
    if (typeof onRound !== 'function') return;
    try {
      onRound({ round: rounds.length, rounds: rounds.slice(), reads: reads.slice(), text: texts.join('\n\n'), last: answered, suggested });
    } catch {
      // The display is the caller's business
    }
  };

  for (let round = 1; round <= maxRounds; round += 1) {
    if (stopped()) return finish({ cancelled: true });
    const carried = pending;
    const carriedBy = pendingRound;
    pending = [];
    pendingRound = null;
    // What this request carries is read from the moment it leaves: the panel's line shows it while the answer streams
    const shown = reads.length;
    reads.push(...carried);
    if (carried.length > 0) tell();
    const forced = choice;
    choice = null;
    const request = { system, messages: turns.slice(), tools };
    if (forced) request.toolChoice = forced;
    last = await send(request, { round, reads: carried });
    const answer = isRecord(last) ? last : { ok: false };
    // A request refused before it left (Tekoäly pois, the wire guard): its results never reached the model
    if (!wentOut(answer)) reads.splice(shown);
    else if (carriedBy) carriedBy.reads.push(...carried);
    ms += Number.isFinite(answer.ms) ? answer.ms : 0;
    if (textOf(answer.text).trim()) texts.push(textOf(answer.text).trim());
    const uses = answer.ok === true && !answer.cancelled && Array.isArray(answer.toolUses) ? answer.toolUses.filter(isRecord) : [];
    const record = { round, ms: Number.isFinite(answer.ms) ? answer.ms : 0, stopReason: textOf(answer.stopReason), ok: answer.ok === true && !answer.cancelled, reads: [], suggested: 0 };
    if (forced) record.forced = true;
    rounds.push(record);
    if (answer.cancelled || stopped()) {
      tell();
      return finish({ cancelled: true });
    }
    // The server did not take the tool_choice (HTTP 400): the same turns go again without it, as one more round
    if (forced && answer.ok === false && isRecord(answer.error) && answer.error.code === 'bad_request' && round < maxRounds) {
      tell();
      continue;
    }
    if (uses.length === 0) {
      if (answer.ok === true) answered = textOf(answer.text).trim();
      tell();
      return finish({});
    }
    if (round === maxRounds) {
      record.capped = true;
      tell();
      return finish({ capped: true });
    }

    // The calls of this answer, one after another, MAX_CALLS of them at most; a call gets an id of its own when it has
    // none the request layer takes (or an earlier call had it), so that its result can be told apart
    const named = callsOf(uses, round, seenIds);
    const results = [];
    for (const use of named) {
      if (stopped()) {
        tell();
        return finish({ cancelled: true });
      }
      let done;
      try {
        if (use.invalid === true || !isRecord(use.input)) {
          done = outcome(RESULT_TEXT.invalidInput(textOf(use.name)));
        } else {
          const running = Promise.resolve(run({ id: use.id, name: textOf(use.name), input: use.input }, { round, room: left, result: answer }));
          done = halted ? await Promise.race([running, halted]) : await running;
        }
      } catch (error) {
        done = outcome(RESULT_TEXT.writeFailed(textOf(error && error.message) || 'tuntematon virhe.'));
      }
      if (done === STOP || stopped()) {
        tell();
        return finish({ cancelled: true });
      }
      const content = textOf(done && done.content) || RESULT_TEXT.writeFailed('tyhjä tulos.');
      left = Math.max(0, left - content.length);
      results.push({ id: use.id, content });
      if (done && done.read) pending.push(done.read);
      if (done && done.suggested > 0) {
        suggested += done.suggested;
        record.suggested += done.suggested;
      }
    }
    // The calls past MAX_CALLS are not in the turn sent back; the last result says how many were left out
    if (uses.length > named.length && results.length > 0) {
      const end = results.length - 1;
      results[end] = { id: results[end].id, content: `${results[end].content}\n${RESULT_TEXT.tooManyCalls(uses.length, named.length)}` };
    }
    pendingRound = record;
    if (stopped()) {
      tell();
      return finish({ cancelled: true });
    }
    turns.push(assistantTurn(named), resultsTurn(results));
    tell();
  }
  return finish({});
}

// ---------------------------------------------------------------------------
// What the panel and Näytä kehote show
// ---------------------------------------------------------------------------

const seconds = (ms) => `${formatCount(Math.max(1, Math.round((Number(ms) || 0) / 1000)))} s`;

/** The rounds of a question as lines for Näytä kehote. */
function roundsText(rounds) {
  return (Array.isArray(rounds) ? rounds : []).map((round) => {
    const parts = [];
    if (round.reads && round.reads.length > 0) parts.push(TOOLS_TEXT.roundRead(round.reads));
    if (round.suggested > 0) parts.push(TOOLS_TEXT.roundSuggested);
    if (round.capped) parts.push(TOOLS_TEXT.roundCapped);
    else if (parts.length === 0) parts.push(round.ok ? TOOLS_TEXT.roundAnswered : round.stopReason === 'cancelled' ? TOOLS_TEXT.roundStopped : TOOLS_TEXT.roundFailed);
    return TOOLS_TEXT.roundLine(round.round, seconds(round.ms), parts.join(', '));
  }).join('\n');
}

/**
 * The answer turn's fields from a loop, with `answerFromResult` of the session (passed in: the session's own rule for
 * a stop, a failure and a cut answer). The text is every round's text; a loop that hit the cap says so: with text as a
 * cut answer, without as a stop with the notice.
 */
function answerFromLoop(loop, answerFromResult, options = {}) {
  const given = isRecord(loop) ? loop : {};
  const last = isRecord(given.result) ? given.result : { ok: false };
  const extra = { reads: Array.isArray(given.reads) ? given.reads.slice() : [], suggested: Number(given.suggested) || 0, rounds: Array.isArray(given.rounds) ? given.rounds.length : 0 };
  const total = Number.isFinite(given.ms) && given.ms > 0 ? given.ms : last.ms;
  // A request for text (`lastOnly`): its answer goes into the manuscript as it is, so it is only the round that answered
  // (a stopped one: the round that was cut, never the words of a round that called a tool); talk keeps every round's
  // An answer that proposed its change (ehdota_muutos) is offered only for copying, so its words may be those of any
  // round when the last one said nothing
  const lastOnly = isRecord(options) && options.lastOnly === true;
  const proposed = Number(given.suggested) > 0;
  const text = !lastOnly ? textOf(given.text)
    : given.cancelled ? (last.cancelled === true ? textOf(last.text) : '')
      : textOf(given.last).trim() || (proposed ? textOf(given.text) : '');
  if (given.cancelled) return { ...answerFromResult({ ...last, ok: true, cancelled: true, text, ms: total }), ...extra };
  if (given.capped) {
    const base = answerFromResult({ ...last, ok: true, cancelled: false, stopReason: 'end_turn', text, ms: total });
    if (text.trim() && base.status === 'done') return { ...base, status: 'cut', note: TOOLS_TEXT.capNote, capped: true, ...extra };
    return { ...base, status: 'stopped', text: '', note: null, error: TOOLS_TEXT.capNotice, capped: true, ...extra };
  }
  // A failed round keeps its own error; an answer keeps every round's text (a request for text: the last round's)
  return { ...answerFromResult(last.ok === false ? last : { ...last, text, ms: total }), ...extra };
}

/**
 * How a question with the tools ended, for its row in the usage log (fix round 1, A-03: the row tells how the question
 * ended, not how its last request did): 'cancelled' for a stop, 'error' with the failed request's code, or with
 * `round_cap` when the rounds ran out, else 'ok'.
 * @returns {{ outcome: 'ok'|'cancelled'|'error', reason: string|null }}
 */
function loopOutcome(loop) {
  const given = isRecord(loop) ? loop : {};
  const last = isRecord(given.result) ? given.result : null;
  if (given.cancelled) return { outcome: 'cancelled', reason: null };
  if (given.capped) return { outcome: 'error', reason: 'round_cap' };
  if (!last || last.ok !== true) {
    const code = last && isRecord(last.error) && typeof last.error.code === 'string' && last.error.code ? last.error.code : null;
    return { outcome: 'error', reason: code };
  }
  return { outcome: 'ok', reason: null };
}

module.exports = {
  ASSISTANT_TOOLS,
  TRIAL_MODELS,
  TOOLS_TEXT,
  READ_LABELS,
  RESULT_TEXT,
  TOOL_RULES,
  TOOL_DEFINITIONS,
  TOOL_NAMES,
  CHANGE_CHOICE,
  toolDefinitions,
  definitionsText,
  trialVerdict,
  settingHintFor,
  toolsSettingOn,
  toolsFor,
  loopRoom,
  toolReserve,
  chapterRows,
  chapterListLine,
  toolRules,
  toolTextRule,
  screenResult,
  guardFor,
  quotedChange,
  runTool,
  wireName,
  assistantTurn,
  resultsTurn,
  runToolLoop,
  roundsText,
  answerFromLoop,
  loopOutcome
};
