/**
 * The checks of the Tarkistus tab
 *
 * Checks are data: adding one is adding a row. A local check runs without a
 * model, a model check sends one instruction with the text, and the
 * continuity check compares the text with Tarinakansio, the confirmed entries
 * of Jatkuvuuskirja and the summaries of earlier chapters (long-manuscript
 * stage P5). The author's own checks are model checks stored in the
 * settings. Pika-arvio (`quick`) is one of the model checks, and Analysoi
 * luku runs a set of them (analysisChecks): the two old analyses of the
 * toolbar are checks of this tab since the long-manuscript stage P3. Pure
 * functions (test/services/reviewChecks.test.js).
 */

const BOTH = ['fiction', 'nonfiction'];

// The last sentence says that the quick run asks the model twice (ruling K-4 at the close of stage P5: the
// second request was nowhere to be seen). It names the commands, so it is true beside Tarkista perusteellisesti
// too, which asks once.
// Ruling K-4 of stage P5: the description says that the quick run asks twice, in words that are also true beside
// Tarkista perusteellisesti, which asks once. The P11 follow-up 2 (review C-07 of stages P6–P7): no list of commands
// (Analysoi luku asks twice too), and shorter, since the description stood on nine lines in a narrow tab
const CONTINUITY_TWICE = 'Malli arvioi listaamansa kohdat toisen kerran, ennen kuin ne näytetään; Tarkista perusteellisesti kysyy kerran.';
const CONTINUITY_DESCRIPTION = (folder) => `Malli vertaa lukua ${folder}, Jatkuvuuskirjan vahvistettuihin kirjauksiin ja aiempien lukujen tiivistelmiin. Havainto näyttää molemmat kohdat. ${CONTINUITY_TWICE}`;

// Näytä kehote of the Jatkuvuus check shows the rules of the second request under the first (ruling K-4)
const CONFIRM_TEXT = Object.freeze({
  // Near the top of Näytä kehote: the second request's rules stand at the end, under a long user message (review A-11 of
  // stages P6–P7)
  lead: 'Jos malli listaa kohtia, tarkistus lähettää niistä toisen pyynnön. Sen järjestelmäviesti on alimpana.',
  label: 'Toinen pyyntö: järjestelmäviesti',
  hint: 'Jos malli listaa kohtia, ne lähetetään sille vielä kerran näillä säännöillä. Mukana ovat tarkistettava teksti, listatut kohdat ja kirjaukset, joihin ne nojaavat. Kohta, josta malli silloin vastaa EI RISTIRIITAA, jää pois havainnoista ja näkyy tarkistuksen tuloksen alla.'
});

// Nimen kirjoitusasu, in the words of each kind of project (a novel has hahmot and a character list, a
// nonfiction book has henkilöt in its folder). The description names what the rule cannot see (review of stage
// P5, A-09): a name that opens a sentence, where every word is capitalised, and a spelling that is a form the
// folder itself lists for the name (the stem Marketa of Marketta, given as an alias so that Marketan matches).
const NAME_DESCRIPTION = (nonfiction) => `Tarkistus näyttää kohdat, joissa ${nonfiction ? 'henkilön' : 'hahmon'} nimi on kirjoitettu eri tavalla kuin ${nonfiction ? 'Käsikirjoituksen kansiossa' : 'hahmoluettelossa tai Tarinakansiossa'} niin, että yksi kirjain on kahdentunut tai kahdennus puuttuu: esimerkiksi Katarina, kun nimi on Katariina. `
  + 'Virkkeen ensimmäisenä sanana olevaa nimeä tarkistus ei tunnista, eikä kirjoitusasua, joka on merkitty kansioon nimen muodoksi. Se toimii ilman mallia.';

/**
 * What the panel says before a Jatkuvuus run in a chapter whose earlier chapters hold no confirmed entry of
 * Jatkuvuuskirja: the check is then the one against the folder and the summaries alone, which found none of
 * the ten planted contradictions of the test book in four runs (five of ten against the entries).
 * @param {string} [folderName] 'Tarinakansio' or 'Käsikirjoituksen kansio'
 */
function continuityBasisHint(folderName = 'Tarinakansio') {
  const folder = folderName === 'Käsikirjoituksen kansio' ? 'Käsikirjoituksen kansioon' : 'Tarinakansioon';
  return `Aiemmissa luvuissa ei ole vahvistettuja Jatkuvuuskirjan kirjauksia. Malli vertaa lukua vain ${folder} ja aiempien lukujen tiivistelmiin, ja niistä se löytää selvästi vähemmän ristiriitoja kuin kirjauksista.`;
}

// Tarkista perusteellisesti: the continuity check with reasoning, for one chapter
const THOROUGH_TEXT = Object.freeze({
  label: 'Tarkista perusteellisesti',
  hint: 'Hidas: voi kestää useita minuutteja.',
  tip: 'Malli päättelee ennen vastaustaan ja löytää myös ristiriidat, joissa pitää yhdistää kaksi tietoa. Luvussa, jossa ristiriitoja ei ole, tarkistus voi päättyä vastaamatta.'
});
// Tarkista koko kirja: the continuity check chapter by chapter
const BOOK_TEXT = Object.freeze({
  label: 'Tarkista koko kirja',
  tip: 'Jatkuvuustarkistus ajetaan jokaiselle luvulle vuorollaan. Lukuja, jotka on merkitty ”Ei tekoälylle”, ei tarkisteta.'
});

const freezeCheck = (check) => Object.freeze({ ...check, types: Object.freeze(check.types.slice()) });

// suggest: EHDOTUS is asked only where the fix is mechanical (a filler word, a
// dialogue tag, the earlier term). A replacement image for a cliché would be
// prose generation; there the model reports and the author writes.
// Reasoning on or off (the P11 follow-up 1 measured Analysoi luku's checks both ways on two chapters of the test book,
// one with planted problems: stages/P11-jatko-1/measurement.md). Täytesanat, Kliseet and Dialogi keep reasoning:
// without it Täytesanat listed ten words of a clean chapter that carry meaning (one with it) and missed a planted
// filler, and Dialogi gave twelve cards of which about seven were plainly wrong (four and one with it). Lukupalaute
// is sent without reasoning: it was no worse (every quote located, no plainly wrong remark against one with
// reasoning) in a fifth of the time. The nonfiction checks were not measured and keep reasoning.
const BUILTIN_CHECKS = Object.freeze([
  {
    id: 'avoid-words',
    kind: 'local',
    types: BOTH,
    builtin: true,
    label: 'Vältettävät sanat',
    description: 'Tarkistus näyttää kohdat, joissa käytät projektin vältettävien sanojen listan sanoja. Se toimii ilman mallia.'
  },
  {
    id: 'long-sentences',
    kind: 'local',
    types: BOTH,
    builtin: true,
    label: 'Pitkät virkkeet',
    description: 'Tarkistus näyttää virkkeet, joissa on enemmän sanoja kuin asettamasi raja. Se toimii ilman mallia.'
  },
  {
    id: 'typography-questions',
    kind: 'local',
    types: BOTH,
    builtin: true,
    label: 'Typografian kysymykset',
    description: 'Tarkistus näyttää rivit, joista ohjelma ei voi päätellä, onko kyseessä luettelo vai vuorosana. Se toimii ilman mallia.'
  },
  // The naming rule of the old consistency check (long-manuscript stage P5): a name of the character list or
  // of a Tarinakansio person written with one letter doubled or undoubled (Katarina for Katariina). It was a
  // step of Tarkista johdonmukaisuus on the Projekti tab; no other check of this tab covers it (Termin
  // vaihtelu is a model check about the terms of a text, not about the spelling of names).
  {
    id: 'name-variation',
    kind: 'local',
    types: BOTH,
    builtin: true,
    label: 'Nimen kirjoitusasu',
    description: NAME_DESCRIPTION(false)
  },
  // Pika-arvio: the few passages of the whole chapter that most need fixing, each at its quote. It
  // has to be quick, so it is sent without reasoning (thinking 'off'), and it must be able to say that
  // nothing needs fixing (EI HAVAINTOJA): the instruction says so twice. At most maxPerBatch findings are
  // asked of the model for one part of a long chapter, and at most maxFindings are kept of the whole run.
  {
    id: 'quick',
    kind: 'model',
    types: BOTH,
    suggest: false,
    builtin: true,
    wholeChapter: true,
    thinking: 'off',
    maxPerBatch: 3,
    maxFindings: 5,
    label: 'Pika-arvio',
    description: 'Malli lukee koko luvun ja näyttää enintään viisi kohtaa, jotka eniten kaipaavat korjaamista. Ei arvosanaa.',
    instruction: 'Etsi tästä tekstistä enintään kolme kohtaa, jotka eniten kaipaavat korjaamista, tärkein ensin. Lainaa jokainen kohta ja kerro huomiossa, mikä siinä on vialla ja miksi se haittaa lukijaa. Kohta kaipaa korjaamista vain, kun siinä on selvä ongelma: virke on epäselvä tai kömpelö, sama asia tai sana toistuu turhaan, jokin ei ole uskottavaa tai on ristiriidassa muun tekstin kanssa, tai kerronta pysähtyy. Makuasia ei ole ongelma, eivätkä tekstin muotoilumerkit (tähdet ja alaviivat sanan ympärillä) ole virheitä. Hyvässä tekstissä korjattavaa ei aina ole. Jos mikään kohta ei selvästi kaipaa korjaamista, vastaa EI HAVAINTOJA. Älä keksi huomautettavaa äläkä kirjoita havaintoa kohdasta, joka on kunnossa.'
  },
  {
    id: 'filler',
    kind: 'model',
    types: ['fiction'],
    suggest: true,
    builtin: true,
    label: 'Täytesanat',
    description: 'Malli etsii sanat, jotka voi poistaa merkityksen muuttumatta.',
    instruction: 'Etsi täytesanat ja -ilmaukset: sanat, jotka eivät lisää virkkeeseen mitään (esimerkiksi jotenkin, ikään kuin, oikeastaan, vain, aika, melko, tavallaan, itse asiassa). Huomauta vain kohdista, joissa sanan voi poistaa merkityksen muuttumatta. Älä huomauta repliikkien puhekielestä.'
  },
  {
    id: 'cliche',
    kind: 'model',
    types: ['fiction'],
    suggest: false,
    builtin: true,
    label: 'Kliseet',
    description: 'Malli etsii kuluneet kielikuvat ja valmiit fraasit.',
    instruction: 'Etsi kuluneet kielikuvat ja valmiit fraasit, jotka lukija on nähnyt monta kertaa (esimerkiksi sydän hakkasi rinnassa, aika pysähtyi, hiljaisuus oli käsinkosketeltava). Älä huomauta tavallisista sanonnoista repliikeissä.'
  },
  {
    id: 'dialogue',
    kind: 'model',
    types: ['fiction'],
    suggest: true,
    builtin: true,
    label: 'Dialogi',
    description: 'Malli etsii kirjoitetulta kuulostavat repliikit, selittävän dialogin ja turhat johtolauseet.',
    instruction: 'Etsi repliikit, jotka kuulostavat kirjoitetuilta eivätkä puhutuilta, repliikit, joissa henkilö selittää toiselle asian, jonka molemmat jo tietävät, ja johtolauseet, jotka toistavat sen, minkä repliikki jo sanoo.'
  },
  {
    id: 'unsourced-claim',
    kind: 'model',
    types: ['nonfiction'],
    suggest: false,
    builtin: true,
    label: 'Väite ilman lähdettä',
    description: 'Malli etsii asiaväitteet, joilta puuttuu lähde.',
    instruction: 'Etsi asiaväitteet, jotka tarvitsevat lähteen mutta joilla ei ole sitä: luvut, tutkimustulokset, historialliset tapahtumat ja toisten näkemykset. Älä huomauta kirjoittajan omista kokemuksista, yleistiedosta äläkä kohdista, joissa lähde on jo mainittu tai merkitty.'
  },
  {
    id: 'term-variation',
    kind: 'model',
    types: ['nonfiction'],
    suggest: true,
    builtin: true,
    label: 'Termin vaihtelu',
    description: 'Malli etsii kohdat, joissa samasta asiasta käytetään eri termiä.',
    instruction: 'Etsi kohdat, joissa samasta asiasta käytetään eri termiä kuin aiemmin tässä tekstissä. Lainaa kohta, jossa poikkeava termi on, ja kerro huomiossa, mitä termiä aiemmin käytettiin. Tyylillinen vaihtelu tavallisissa sanoissa ei ole virhe.'
  },
  {
    id: 'paragraph-point',
    kind: 'model',
    types: ['nonfiction'],
    suggest: false,
    builtin: true,
    label: 'Kappaleen pääasia',
    description: 'Malli etsii kappaleet, joiden pääasia jää epäselväksi.',
    instruction: 'Etsi kappaleet, joissa ei ole yhtä selvää pääasiaa: kappale käsittelee kahta asiaa, pääasia tulee vasta lopussa tai sitä ei sanota lainkaan. Lainaa kappaleen ensimmäinen virke ja kerro huomiossa yhdellä virkkeellä, mikä kappaleen pääasia näyttää olevan.'
  },
  // Jatkuvuus is sent without reasoning (model trial P0, results 5.4 and 5.5): with reasoning on, the model
  // used its whole answer limit and gave no answer on a chapter that has no contradictions, four runs of
  // four. The slower run with reasoning is thoroughCheck below.
  // confirm: what the answer lists is asked of the model once more, row by row, before it becomes a card
  // (reviewPass.js confirmTask; fix round 2 of stage P5). Without reasoning the model thinks aloud in its rows,
  // and on a chapter without contradictions most runs listed a dozen of them, some as firm false alarms. The
  // second request is short, is sent only when rows are left after the filter, and is one line to switch off.
  {
    id: 'continuity',
    kind: 'continuity',
    types: BOTH,
    builtin: true,
    thinking: 'off',
    confirm: true,
    label: 'Jatkuvuus',
    description: CONTINUITY_DESCRIPTION('Tarinakansioon'),
    instruction: 'Vertaa tekstiä taustatietoihin ja raportoi ristiriidat.'
  },
  // The reading feedback reads the whole chapter and reports what works and
  // what worries a reader. It has a severity word per finding and no score. It is sent without reasoning
  // (thinking 'off', temperature 0: the P11 follow-up 1's measurement, see above).
  {
    id: 'reading-feedback',
    kind: 'model',
    types: BOTH,
    thinking: 'off',
    suggest: false,
    feedback: true,
    builtin: true,
    label: 'Lukupalaute',
    description: 'Malli lukee koko luvun ja kertoo, mikä toimii ja mikä huolettaa, tärkein ensin. Ei arvosanaa.',
    instruction: 'Lue teksti kokonaan lukijana. Kerro ensin kaksi tai kolme asiaa, jotka toimivat. Kerro sitten huolet tärkeimmästä alkaen: kohdat, joissa lukija putoaa kärryiltä, kiinnostus laskee tai jokin ei ole uskottavaa tai perusteltua.'
  }
].map(freezeCheck));

const DEFAULT_CHECK_IDS = Object.freeze({
  fiction: Object.freeze([
    'avoid-words', 'long-sentences', 'typography-questions', 'name-variation',
    'quick', 'filler', 'cliche', 'dialogue', 'continuity', 'reading-feedback'
  ]),
  nonfiction: Object.freeze([
    'avoid-words', 'long-sentences', 'typography-questions', 'name-variation',
    'quick', 'unsourced-claim', 'term-variation', 'paragraph-point', 'continuity', 'reading-feedback'
  ])
});

const QUICK_CHECK_ID = 'quick';

const CONTINUITY_CHECK_ID = 'continuity';

// What Analysoi luku leaves out of the default set of the project's type. The checks that work without a
// model list their hits by themselves, and Pika-arvio is a command of its own. Jatkuvuus was left out until
// the long-manuscript stage P5 sent it without reasoning; it is in the set now.
const ANALYSIS_LEFT_OUT = Object.freeze([QUICK_CHECK_ID]);

const GROUP_LABELS = Object.freeze({
  local: 'Ilman mallia',
  model: 'Mallin tarkistukset',
  custom: 'Omat tarkistukset',
  other: 'Muut tarkistukset'
});

const CUSTOM_LIMITS = Object.freeze({ labelMax: 40, instructionMin: 10, instructionMax: 1000, max: 30 });

const CUSTOM_PREFIX = 'custom:';
const DESCRIPTION_MAX = 120;

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const asText = (value) => (typeof value === 'string' ? value : '');
const builtin = (id) => BUILTIN_CHECKS.find(check => check.id === id) || null;

// A custom check is described by its own instruction
function shortInstruction(instruction) {
  const text = asText(instruction).trim();
  if (text.length <= DESCRIPTION_MAX) return text;
  // Never cut an emoji in half: a lone surrogate shows as a broken character
  const cut = text.slice(0, DESCRIPTION_MAX);
  return `${/[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut}…`;
}

/**
 * The stored own checks as Check objects: malformed entries are dropped, the
 * first of two entries with one id wins, at most 30 are kept.
 * @returns {Array<object>}
 */
function normalizeCustomChecks(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const checks = [];
  for (const entry of value) {
    if (checks.length >= CUSTOM_LIMITS.max) break;
    if (!isRecord(entry) || typeof entry.id !== 'string' || !entry.id.startsWith(CUSTOM_PREFIX)) continue;
    const label = asText(entry.label).trim();
    const instruction = asText(entry.instruction).trim();
    if (!label || !instruction || seen.has(entry.id)) continue;
    seen.add(entry.id);
    checks.push({
      ...entry,
      id: entry.id,
      kind: 'model',
      types: BOTH.slice(),
      builtin: false,
      label,
      instruction,
      suggest: !!entry.suggest,
      description: shortInstruction(instruction)
    });
  }
  return checks;
}

// Shown when no more own checks fit: under the picker, whose "Uusi oma tarkistus…" is then disabled,
// and by the dialog (stage I-08 review fixes; the settings key holds at most CUSTOM_LIMITS.max)
const CUSTOM_FULL_MESSAGE = `Omia tarkistuksia voi olla enintään ${CUSTOM_LIMITS.max}. Poista ensin jokin niistä.`;

/**
 * Is there room for one more own check? Counted as normalizeCustomChecks counts, so a check
 * that would be saved is also one that is listed.
 * @param {Array} value the stored own checks
 * @returns {{ok: boolean, message: string|null}}
 */
function canAddCustomCheck(value) {
  const full = normalizeCustomChecks(value).length >= CUSTOM_LIMITS.max;
  return { ok: !full, message: full ? CUSTOM_FULL_MESSAGE : null };
}

/**
 * The picker of the tab: groups in the order local, model, custom, other.
 * An empty group is left out; with aiOff only the local group is returned.
 * @param {'fiction'|'nonfiction'} projectType anything else is read as fiction
 * @param {{customChecks?: Array, aiOff?: boolean, continuity?: boolean}} [options]
 * @returns {Array<{group: string, label: string, checks: Array<object>}>}
 */
function checksFor(projectType, options) {
  const { customChecks = [], aiOff = false, continuity = true } = options || {};
  const type = projectType === 'nonfiction' ? 'nonfiction' : 'fiction';
  const defaults = DEFAULT_CHECK_IDS[type].map(builtin).filter(Boolean);

  const groups = [{ group: 'local', checks: defaults.filter(check => check.kind === 'local') }];
  if (!aiOff) {
    groups.push({
      group: 'model',
      checks: defaults.filter(check => check.kind === 'model' || (check.kind === 'continuity' && continuity))
    });
    groups.push({ group: 'custom', checks: normalizeCustomChecks(customChecks) });
    groups.push({
      group: 'other',
      checks: BUILTIN_CHECKS.filter(check => check.kind === 'model' && !check.types.includes(type))
    });
  }
  return groups
    .filter(entry => entry.checks.length > 0)
    .map(entry => ({ group: entry.group, label: GROUP_LABELS[entry.group], checks: entry.checks }));
}

/**
 * The set Analysoi luku runs on a chapter, in this order: the model checks of the default set of the
 * project's type (ANALYSIS_LEFT_OUT says which are not in it), the reading feedback last.
 * @param {'fiction'|'nonfiction'} projectType anything else is read as fiction
 * @returns {Array<object>}
 */
function analysisChecks(projectType) {
  const type = projectType === 'nonfiction' ? 'nonfiction' : 'fiction';
  return DEFAULT_CHECK_IDS[type]
    .map(builtin)
    .filter(check => check && check.kind !== 'local' && !ANALYSIS_LEFT_OUT.includes(check.id));
}

/**
 * Tarkista perusteellisesti: the same continuity check with reasoning on. It has the check's id and name,
 * so its findings take the place of the check's open findings in the chapter; `thorough` tells the pass to
 * send it with reasoning, without the rule that goes with the quick run and without its second look
 * (reviewPass.js).
 * @param {object} check the continuity check
 * @returns {object|null} null for any other check
 */
function thoroughCheck(check) {
  if (!check || check.kind !== 'continuity') return null;
  // Nor the second look of the quick run: with reasoning the model has thought before its first word
  const { thinking, confirm, ...rest } = check;
  return Object.freeze({ ...rest, thorough: true });
}

/** A built-in check or one of the author's own, by id; null when there is none. */
function findCheck(id, customChecks = []) {
  if (typeof id !== 'string' || !id) return null;
  return builtin(id) || normalizeCustomChecks(customChecks).find(check => check.id === id) || null;
}

/**
 * The line under the picker. The continuity check and Nimen kirjoitusasu name the folder and
 * the people as the project calls them; an own check shows the beginning of its instruction.
 */
function describeCheck(check, folderName = 'Tarinakansio') {
  if (!check) return '';
  if (check.kind === 'continuity') {
    return CONTINUITY_DESCRIPTION(folderName === 'Käsikirjoituksen kansio' ? 'Käsikirjoituksen kansioon' : 'Tarinakansioon');
  }
  if (check.id === 'name-variation') return NAME_DESCRIPTION(folderName === 'Käsikirjoituksen kansio');
  if (check.builtin === false) return shortInstruction(check.instruction);
  return asText(check.description);
}

// Base-36 time and four random base-36 characters
function defaultId() {
  const random = Math.floor(Math.random() * 36 ** 4).toString(36).padStart(4, '0');
  return `${Date.now().toString(36)}${random}`;
}

/**
 * A new own check as it is stored in the settings.
 * @param {{label: string, instruction: string, suggest?: boolean}} fields
 * @param {{now?: string, makeId?: () => string}} [options]
 * @returns {{id: string, label: string, instruction: string, suggest: boolean, created: string}}
 */
function makeCustomCheck(fields, options) {
  const { label, instruction, suggest } = fields || {};
  const { now = new Date().toISOString(), makeId = defaultId } = options || {};
  return {
    id: CUSTOM_PREFIX + makeId(),
    label: asText(label).trim(),
    instruction: asText(instruction).trim(),
    suggest: !!suggest,
    created: now
  };
}

/**
 * Check the two fields of the own-check dialog.
 * @param {{label: string, instruction: string}} fields
 * @param {Array} existing the stored own checks
 * @param {string|null} ownId the check being edited keeps its own name; null for a new check, which
 *   needs room in the list (canAddCustomCheck)
 * @returns {{ok: boolean, errors: {label?: string, instruction?: string, limit?: string}}}
 */
function validateCustomCheck(fields, existing = [], ownId = null) {
  const label = asText(fields && fields.label).trim();
  const instruction = asText(fields && fields.instruction).trim();
  const errors = {};

  const folded = label.toLowerCase();
  const taken = BUILTIN_CHECKS.some(check => check.label.toLowerCase() === folded)
    || (Array.isArray(existing) ? existing : []).some(check => isRecord(check)
      && check.id !== ownId
      && asText(check.label).trim().toLowerCase() === folded);

  if (!label) errors.label = 'Anna tarkistukselle nimi.';
  else if (label.length > CUSTOM_LIMITS.labelMax) errors.label = 'Nimi on liian pitkä (enintään 40 merkkiä).';
  else if (taken) errors.label = 'Samanniminen tarkistus on jo olemassa.';

  if (instruction.length < CUSTOM_LIMITS.instructionMin) {
    errors.instruction = 'Kirjoita ohje tekoälylle (vähintään 10 merkkiä).';
  } else if (instruction.length > CUSTOM_LIMITS.instructionMax) {
    errors.instruction = 'Ohje on liian pitkä (enintään 1 000 merkkiä).';
  }

  if (ownId == null) {
    const room = canAddCustomCheck(existing);
    if (!room.ok) errors.limit = room.message;
  }

  return { ok: Object.keys(errors).length === 0, errors };
}

module.exports = {
  BUILTIN_CHECKS,
  DEFAULT_CHECK_IDS,
  QUICK_CHECK_ID,
  CONTINUITY_CHECK_ID,
  ANALYSIS_LEFT_OUT,
  THOROUGH_TEXT,
  BOOK_TEXT,
  CONFIRM_TEXT,
  continuityBasisHint,
  thoroughCheck,
  GROUP_LABELS,
  CUSTOM_LIMITS,
  checksFor,
  analysisChecks,
  findCheck,
  describeCheck,
  makeCustomCheck,
  validateCustomCheck,
  normalizeCustomChecks,
  canAddCustomCheck
};
