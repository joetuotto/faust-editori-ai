/**
 * @jest-environment node
 */
const {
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
} = require('../../src/services/review/reviewChecks');

const byId = (id) => BUILTIN_CHECKS.find(check => check.id === id);
const ids = (group) => group.checks.map(check => check.id);
const groupOf = (groups, name) => groups.find(group => group.group === name);

const OWN = [
  { id: 'custom:b', label: 'Näkökulman vaihdot', instruction: 'Etsi kohdat, joissa näkökulma vaihtuu kesken kappaleen.', suggest: false, created: '2026-11-16T10:00:00.000Z' },
  { id: 'custom:a', label: 'Aikamuodot', instruction: 'Etsi kohdat, joissa aikamuoto vaihtuu ilman syytä.', suggest: true, created: '2026-11-16T11:00:00.000Z' }
];

describe('the built-in checks', () => {
  test('every built-in check has a Finnish label, a description and the documented id', () => {
    expect(BUILTIN_CHECKS.map(check => [check.id, check.kind, check.label])).toEqual([
      ['avoid-words', 'local', 'Vältettävät sanat'],
      ['long-sentences', 'local', 'Pitkät virkkeet'],
      ['typography-questions', 'local', 'Typografian kysymykset'],
      ['name-variation', 'local', 'Nimen kirjoitusasu'],
      ['quick', 'model', 'Pika-arvio'],
      ['filler', 'model', 'Täytesanat'],
      ['cliche', 'model', 'Kliseet'],
      ['dialogue', 'model', 'Dialogi'],
      ['unsourced-claim', 'model', 'Väite ilman lähdettä'],
      ['term-variation', 'model', 'Termin vaihtelu'],
      ['paragraph-point', 'model', 'Kappaleen pääasia'],
      ['continuity', 'continuity', 'Jatkuvuus'],
      ['reading-feedback', 'model', 'Lukupalaute']
    ]);

    for (const check of BUILTIN_CHECKS) {
      expect(check.builtin).toBe(true);
      expect(check.description.length).toBeGreaterThan(10);
      expect(check.description.endsWith('.')).toBe(true);
      expect(check.types.length).toBeGreaterThan(0);
      expect(Object.isFrozen(check)).toBe(true);
    }
    expect(Object.isFrozen(BUILTIN_CHECKS)).toBe(true);

    expect(byId('avoid-words').description).toBe('Tarkistus näyttää kohdat, joissa käytät projektin vältettävien sanojen listan sanoja. Se toimii ilman mallia.');
    expect(byId('long-sentences').description).toBe('Tarkistus näyttää virkkeet, joissa on enemmän sanoja kuin asettamasi raja. Se toimii ilman mallia.');
    expect(byId('typography-questions').description).toBe('Tarkistus näyttää rivit, joista ohjelma ei voi päätellä, onko kyseessä luettelo vai vuorosana. Se toimii ilman mallia.');
    expect(byId('cliche').description).toBe('Malli etsii kuluneet kielikuvat ja valmiit fraasit.');
    expect(byId('reading-feedback').description).toBe('Malli lukee koko luvun ja kertoo, mikä toimii ja mikä huolettaa, tärkein ensin. Ei arvosanaa.');
  });

  test('model checks have one instruction and a suggest flag; local checks have neither', () => {
    for (const check of BUILTIN_CHECKS) {
      if (check.kind === 'local') {
        expect(check).not.toHaveProperty('instruction');
        expect(check).not.toHaveProperty('suggest');
      } else if (check.kind === 'model') {
        expect(typeof check.instruction).toBe('string');
        expect(check.instruction.length).toBeGreaterThan(20);
        expect(typeof check.suggest).toBe('boolean');
      } else {
        // The continuity check has its one instruction; no EHDOTUS exists in its format
        expect(check.instruction).toBe('Vertaa tekstiä taustatietoihin ja raportoi ristiriidat.');
        expect(check).not.toHaveProperty('suggest');
      }
    }

    // A suggestion is asked only where the fix is mechanical
    expect(BUILTIN_CHECKS.filter(check => check.suggest === true).map(check => check.id)).toEqual(['filler', 'dialogue', 'term-variation']);
    expect(byId('filler').instruction).toBe('Etsi täytesanat ja -ilmaukset: sanat, jotka eivät lisää virkkeeseen mitään (esimerkiksi jotenkin, ikään kuin, oikeastaan, vain, aika, melko, tavallaan, itse asiassa). Huomauta vain kohdista, joissa sanan voi poistaa merkityksen muuttumatta. Älä huomauta repliikkien puhekielestä.');
    expect(byId('paragraph-point').instruction).toBe('Etsi kappaleet, joissa ei ole yhtä selvää pääasiaa: kappale käsittelee kahta asiaa, pääasia tulee vasta lopussa tai sitä ei sanota lainkaan. Lainaa kappaleen ensimmäinen virke ja kerro huomiossa yhdellä virkkeellä, mikä kappaleen pääasia näyttää olevan.');
  });

  test('fiction defaults are pika-arvio, täytesanat, kliseet, dialogi after the four local checks, jatkuvuus last', () => {
    // "Last" among the checks that look for faults: the reading feedback was added after it.
    // Pika-arvio heads the model checks since the long-manuscript stage P3. Nimen kirjoitusasu is the naming
    // rule of the old consistency check, a check without a model since stage P5.
    expect(DEFAULT_CHECK_IDS.fiction).toEqual([
      'avoid-words', 'long-sentences', 'typography-questions', 'name-variation', 'quick', 'filler', 'cliche', 'dialogue', 'continuity', 'reading-feedback'
    ]);
    expect(ids(groupOf(checksFor('fiction'), 'local'))).toEqual(['avoid-words', 'long-sentences', 'typography-questions', 'name-variation']);
    expect(ids(groupOf(checksFor('fiction'), 'model'))).toEqual(['quick', 'filler', 'cliche', 'dialogue', 'continuity', 'reading-feedback']);
  });

  test('nonfiction defaults are pika-arvio, väite ilman lähdettä, termin vaihtelu, kappaleen pääasia', () => {
    expect(DEFAULT_CHECK_IDS.nonfiction).toEqual([
      'avoid-words', 'long-sentences', 'typography-questions', 'name-variation', 'quick', 'unsourced-claim', 'term-variation', 'paragraph-point', 'continuity', 'reading-feedback'
    ]);
    expect(ids(groupOf(checksFor('nonfiction'), 'model'))).toEqual(['quick', 'unsourced-claim', 'term-variation', 'paragraph-point', 'continuity', 'reading-feedback']);
  });

  test('the reading feedback check is last in both default lists and has feedback true', () => {
    for (const type of ['fiction', 'nonfiction']) {
      const list = DEFAULT_CHECK_IDS[type];
      expect(list[list.length - 1]).toBe('reading-feedback');
      expect(list[list.length - 2]).toBe('continuity');
    }
    const check = byId('reading-feedback');
    expect(check).toMatchObject({ kind: 'model', suggest: false, feedback: true, builtin: true, label: 'Lukupalaute' });
    expect(check.types).toEqual(['fiction', 'nonfiction']);
    expect(check.instruction).toBe('Lue teksti kokonaan lukijana. Kerro ensin kaksi tai kolme asiaa, jotka toimivat. Kerro sitten huolet tärkeimmästä alkaen: kohdat, joissa lukija putoaa kärryiltä, kiinnostus laskee tai jokin ei ole uskottavaa tai perusteltua.');
    // It is the only check with the flag, and the last row of the table
    expect(BUILTIN_CHECKS.filter(entry => entry.feedback).map(entry => entry.id)).toEqual(['reading-feedback']);
    expect(BUILTIN_CHECKS[BUILTIN_CHECKS.length - 1]).toBe(check);
  });

  test('every default id names a built-in check', () => {
    for (const list of Object.values(DEFAULT_CHECK_IDS)) {
      for (const id of list) expect(byId(id)).toBeDefined();
    }
  });
});

// Long-manuscript stage P3: the two analyses of the toolbar are checks of this table
describe('Pika-arvio and the set of Analysoi luku', () => {
  test('quick is a model check of both project types, named Pika-arvio, without a suggestion and without a score', () => {
    const quick = byId('quick');
    expect(QUICK_CHECK_ID).toBe('quick');
    expect(quick).toMatchObject({ kind: 'model', builtin: true, suggest: false, label: 'Pika-arvio' });
    expect(quick.types).toEqual(['fiction', 'nonfiction']);
    expect(quick.description).toBe('Malli lukee koko luvun ja näyttää enintään viisi kohtaa, jotka eniten kaipaavat korjaamista. Ei arvosanaa.');
    expect(quick).not.toHaveProperty('feedback');
    expect(findCheck('quick')).toBe(quick);
  });

  test('it reads the whole chapter without reasoning: three findings a part at most, five in all', () => {
    expect(byId('quick')).toMatchObject({ wholeChapter: true, thinking: 'off', maxPerBatch: 3, maxFindings: 5 });
    // No other built-in check carries these limits; Jatkuvuus alone is sent without reasoning too (stage P5)
    for (const check of BUILTIN_CHECKS.filter(entry => entry.id !== 'quick')) {
      // Jatkuvuus (P5) and Lukupalaute (the P11 follow-up 1's measurement) go without reasoning; the others reason
      if (check.id === 'continuity' || check.id === 'reading-feedback') expect(check.thinking).toBe('off');
      else expect(check).not.toHaveProperty('thinking');
      expect(check).not.toHaveProperty('maxPerBatch');
      expect(check).not.toHaveProperty('maxFindings');
      expect(check).not.toHaveProperty('wholeChapter');
    }
  });

  test('its instruction asks for the three passages that most need fixing, with quotes, and lets the model find nothing', () => {
    const { instruction } = byId('quick');
    expect(instruction).toMatch(/^Etsi tästä tekstistä enintään kolme kohtaa, jotka eniten kaipaavat korjaamista, tärkein ensin\. Lainaa jokainen kohta/);
    // Emphasis markers reach the model as they are typed (**sana**, _sana_): a trial run reported them as a fault
    expect(instruction).toContain('Makuasia ei ole ongelma, eivätkä tekstin muotoilumerkit (tähdet ja alaviivat sanan ympärillä) ole virheitä.');
    expect(instruction).toMatch(/Hyvässä tekstissä korjattavaa ei aina ole\. Jos mikään kohta ei selvästi kaipaa korjaamista, vastaa EI HAVAINTOJA\. Älä keksi huomautettavaa äläkä kirjoita havaintoa kohdasta, joka on kunnossa\.$/);
    // No score is asked for, in any wording
    expect(instruction).not.toMatch(/arvosana|pistemäär|pisteet|asteikolla|\d\s*[–-]\s*10|\/10/i);
    expect(instruction.length).toBeLessThanOrEqual(CUSTOM_LIMITS.instructionMax);
  });

  test('Analysoi luku runs the model checks of the project type\'s default set, the reading feedback last', () => {
    // Jatkuvuus is in the set since stage P5 sends it without reasoning
    expect(ids({ checks: analysisChecks('fiction') })).toEqual(['filler', 'cliche', 'dialogue', 'continuity', 'reading-feedback']);
    expect(ids({ checks: analysisChecks('nonfiction') })).toEqual(['unsourced-claim', 'term-variation', 'paragraph-point', 'continuity', 'reading-feedback']);
    for (const type of [undefined, null, '', 'poetry']) expect(analysisChecks(type)).toEqual(analysisChecks('fiction'));
    // The check objects of the table themselves: what the picker and the stored findings name
    for (const check of analysisChecks('fiction')) expect(byId(check.id)).toBe(check);
  });

  test('the set leaves out the checks that work without a model and Pika-arvio; Jatkuvuus joined it in stage P5', () => {
    expect(ANALYSIS_LEFT_OUT).toEqual(['quick']);
    expect(Object.isFrozen(ANALYSIS_LEFT_OUT)).toBe(true);
    for (const type of ['fiction', 'nonfiction']) {
      const set = analysisChecks(type);
      expect(set.every(check => check.kind === 'model' || check.kind === 'continuity')).toBe(true);
      expect(set.some(check => check.id === 'continuity')).toBe(true);
      // Everything else of the default set is in it, in the default order
      const expected = DEFAULT_CHECK_IDS[type].filter(id => byId(id).kind !== 'local' && !ANALYSIS_LEFT_OUT.includes(id));
      expect(set.map(check => check.id)).toEqual(expected);
    }
  });
});

describe('checksFor', () => {
  test('checksFor puts the other type\'s checks under Muut tarkistukset', () => {
    const fiction = checksFor('fiction');
    expect(fiction.map(group => [group.group, group.label])).toEqual([
      ['local', 'Ilman mallia'], ['model', 'Mallin tarkistukset'], ['other', 'Muut tarkistukset']
    ]);
    expect(ids(groupOf(fiction, 'other'))).toEqual(['unsourced-claim', 'term-variation', 'paragraph-point']);

    const nonfiction = checksFor('nonfiction');
    expect(ids(groupOf(nonfiction, 'other'))).toEqual(['filler', 'cliche', 'dialogue']);
    // Checks of both types are never listed twice
    for (const groups of [fiction, nonfiction]) {
      const all = groups.flatMap(ids);
      expect(new Set(all).size).toBe(all.length);
      expect(all).toHaveLength(BUILTIN_CHECKS.length);
    }
  });

  test('checksFor with aiOff returns only the Ilman mallia group', () => {
    const groups = checksFor('fiction', { aiOff: true, customChecks: OWN });
    expect(groups).toHaveLength(1);
    expect(groups[0].label).toBe('Ilman mallia');
    expect(ids(groups[0])).toEqual(['avoid-words', 'long-sentences', 'typography-questions', 'name-variation']);
  });

  test('checksFor with continuity false leaves Jatkuvuus out', () => {
    expect(ids(groupOf(checksFor('fiction', { continuity: false }), 'model'))).toEqual(['quick', 'filler', 'cliche', 'dialogue', 'reading-feedback']);
    expect(ids(groupOf(checksFor('nonfiction', { continuity: false }), 'model')))
      .toEqual(['quick', 'unsourced-claim', 'term-variation', 'paragraph-point', 'reading-feedback']);
  });

  test('an unknown project type is treated as fiction', () => {
    for (const type of [undefined, null, '', 'poetry']) {
      expect(checksFor(type)).toEqual(checksFor('fiction'));
    }
  });

  test('own checks appear under Omat tarkistukset in stored order', () => {
    const groups = checksFor('fiction', { customChecks: OWN });
    expect(groups.map(group => group.group)).toEqual(['local', 'model', 'custom', 'other']);

    const custom = groupOf(groups, 'custom');
    expect(custom.label).toBe('Omat tarkistukset');
    expect(ids(custom)).toEqual(['custom:b', 'custom:a']);
    expect(custom.checks[0]).toMatchObject({ kind: 'model', builtin: false, suggest: false, types: ['fiction', 'nonfiction'] });
    expect(custom.checks[1].suggest).toBe(true);

    // Without own checks the group is left out
    expect(checksFor('fiction', { customChecks: [] }).some(group => group.group === 'custom')).toBe(false);
  });

  test('the group labels are the four of the picker', () => {
    expect(GROUP_LABELS).toEqual({
      local: 'Ilman mallia', model: 'Mallin tarkistukset', custom: 'Omat tarkistukset', other: 'Muut tarkistukset'
    });
  });
});

describe('own checks', () => {
  const valid = { label: 'Näkökulma', instruction: 'Etsi kohdat, joissa näkökulma vaihtuu.' };

  test('validateCustomCheck rejects an empty name, a name over 40 characters and a duplicate name in any case', () => {
    expect(validateCustomCheck(valid)).toEqual({ ok: true, errors: {} });

    expect(validateCustomCheck({ ...valid, label: '   ' })).toEqual({ ok: false, errors: { label: 'Anna tarkistukselle nimi.' } });
    expect(validateCustomCheck({ ...valid, label: undefined }).errors.label).toBe('Anna tarkistukselle nimi.');

    expect(validateCustomCheck({ ...valid, label: 'a'.repeat(40) }).ok).toBe(true);
    expect(validateCustomCheck({ ...valid, label: 'a'.repeat(41) }).errors.label).toBe('Nimi on liian pitkä (enintään 40 merkkiä).');

    // The same name as a built-in check or as another own check, whatever the case and the outer spaces
    expect(validateCustomCheck({ ...valid, label: ' täytesanat ' }).errors.label).toBe('Samanniminen tarkistus on jo olemassa.');
    expect(validateCustomCheck({ ...valid, label: 'LUKUPALAUTE' }).errors.label).toBe('Samanniminen tarkistus on jo olemassa.');
    expect(validateCustomCheck({ ...valid, label: 'aikamuodot' }, OWN).errors.label).toBe('Samanniminen tarkistus on jo olemassa.');
    expect(validateCustomCheck({ ...valid, label: 'Aikamuodot 2' }, OWN).ok).toBe(true);
  });

  test('validateCustomCheck rejects an instruction under 10 or over 1000 characters', () => {
    expect(validateCustomCheck({ label: 'Nimi', instruction: 'Etsi nää.' }).errors.instruction).toBe('Kirjoita ohje tekoälylle (vähintään 10 merkkiä).');
    expect(validateCustomCheck({ label: 'Nimi', instruction: '' }).errors.instruction).toBe('Kirjoita ohje tekoälylle (vähintään 10 merkkiä).');
    expect(validateCustomCheck({ label: 'Nimi', instruction: 'Etsi nämä.' }).ok).toBe(true);

    expect(validateCustomCheck({ label: 'Nimi', instruction: 'ä'.repeat(1000) }).ok).toBe(true);
    expect(validateCustomCheck({ label: 'Nimi', instruction: 'ä'.repeat(1001) }).errors.instruction).toBe('Ohje on liian pitkä (enintään 1 000 merkkiä).');

    // Both fields can be wrong at once
    expect(validateCustomCheck({ label: '', instruction: '' })).toEqual({
      ok: false,
      errors: { label: 'Anna tarkistukselle nimi.', instruction: 'Kirjoita ohje tekoälylle (vähintään 10 merkkiä).' }
    });
    expect(CUSTOM_LIMITS).toEqual({ labelMax: 40, instructionMin: 10, instructionMax: 1000, max: 30 });
  });

  test('validateCustomCheck lets a check keep its own name when edited', () => {
    expect(validateCustomCheck({ ...valid, label: 'Aikamuodot' }, OWN, 'custom:a').ok).toBe(true);
    // Another check's name is still taken
    expect(validateCustomCheck({ ...valid, label: 'Näkökulman vaihdot' }, OWN, 'custom:a').errors.label).toBe('Samanniminen tarkistus on jo olemassa.');
  });

  // I-08 review fixes (conformance-1): review.customChecks holds at most 30; a 31st would be stored
  // and never listed, so none is made
  const ownChecks = (n) => Array.from({ length: n }, (_unused, index) => ({
    id: `custom:${index}`, label: `Oma ${index}`, instruction: 'Etsi kohdat, joissa jotain tapahtuu.', suggest: false, created: '2026-11-18T10:00:00.000Z'
  }));
  const FULL = 'Omia tarkistuksia voi olla enintään 30. Poista ensin jokin niistä.';

  test('canAddCustomCheck makes room for 30 own checks and no more, counting only the ones that are listed', () => {
    expect(canAddCustomCheck(undefined)).toEqual({ ok: true, message: null });
    expect(canAddCustomCheck(ownChecks(29))).toEqual({ ok: true, message: null });
    expect(canAddCustomCheck(ownChecks(30))).toEqual({ ok: false, message: FULL });
    expect(canAddCustomCheck(ownChecks(31))).toEqual({ ok: false, message: FULL });
    // Malformed entries and a second entry with one id are not listed, so they take no room
    expect(canAddCustomCheck([...ownChecks(29), { id: 'custom:x', label: '', instruction: 'x' }, ownChecks(1)[0], 'rikki']).ok).toBe(true);
  });

  test('validateCustomCheck refuses a new check when 30 are stored and lets one of them be edited', () => {
    expect(validateCustomCheck(valid, ownChecks(30))).toEqual({ ok: false, errors: { limit: FULL } });
    expect(validateCustomCheck(valid, ownChecks(29))).toEqual({ ok: true, errors: {} });
    expect(validateCustomCheck(valid, ownChecks(30), 'custom:4')).toEqual({ ok: true, errors: {} });
  });

  test('normalizeCustomChecks drops entries without custom: id, label or instruction and keeps at most 30', () => {
    expect(normalizeCustomChecks(null)).toEqual([]);
    expect(normalizeCustomChecks('custom:a')).toEqual([]);
    expect(normalizeCustomChecks({ id: 'custom:a' })).toEqual([]);

    const kept = normalizeCustomChecks([
      OWN[0],
      null,
      'teksti',
      { id: 'filler', label: 'Väärä tunniste', instruction: 'Ohje jota ei käytetä.' },
      { id: 'custom:c', label: '  ', instruction: 'Ohje ilman nimeä.' },
      { id: 'custom:d', label: 'Ilman ohjetta', instruction: '' },
      { id: 'custom:b', label: 'Sama tunniste uudelleen', instruction: 'Myöhempi jää pois.' },
      { id: 'custom:e', label: ' Tila ', instruction: ' Etsi tilan kuvaukset. ', suggest: 1 }
    ]);
    expect(kept.map(check => check.id)).toEqual(['custom:b', 'custom:e']);
    expect(kept[0]).toEqual({
      id: 'custom:b',
      kind: 'model',
      types: ['fiction', 'nonfiction'],
      builtin: false,
      label: 'Näkökulman vaihdot',
      instruction: 'Etsi kohdat, joissa näkökulma vaihtuu kesken kappaleen.',
      suggest: false,
      description: 'Etsi kohdat, joissa näkökulma vaihtuu kesken kappaleen.',
      created: '2026-11-16T10:00:00.000Z'
    });
    expect(kept[1]).toMatchObject({ label: 'Tila', instruction: 'Etsi tilan kuvaukset.', suggest: true });

    const many = Array.from({ length: 35 }, (_unused, index) => ({ id: `custom:${index}`, label: `Tarkistus ${index}`, instruction: 'Etsi jotakin tekstistä.' }));
    const capped = normalizeCustomChecks(many);
    expect(capped).toHaveLength(30);
    expect(capped[29].id).toBe('custom:29');
  });

  test('makeCustomCheck trims the fields and makes a custom: id', () => {
    const check = makeCustomCheck(
      { label: '  Näkökulma ', instruction: ' Etsi kohdat, joissa näkökulma vaihtuu. ', suggest: 'yes' },
      { now: '2026-11-17T08:00:00.000Z', makeId: () => 'abc1' }
    );
    expect(check).toEqual({
      id: 'custom:abc1',
      label: 'Näkökulma',
      instruction: 'Etsi kohdat, joissa näkökulma vaihtuu.',
      suggest: true,
      created: '2026-11-17T08:00:00.000Z'
    });
    // What it makes is what normalizeCustomChecks keeps
    expect(normalizeCustomChecks([check])).toHaveLength(1);

    // The default id: base-36 time and four random characters
    const generated = makeCustomCheck({ label: 'A', instruction: 'Etsi jotakin.' });
    expect(generated.id).toMatch(/^custom:[0-9a-z]{10,}$/);
    expect(generated.suggest).toBe(false);
    expect(Number.isNaN(Date.parse(generated.created))).toBe(false);
  });

  test('findCheck finds a built-in check and an own check, and null for anything else', () => {
    expect(findCheck('filler')).toBe(byId('filler'));
    expect(findCheck('custom:a', OWN)).toMatchObject({ id: 'custom:a', label: 'Aikamuodot', builtin: false });
    expect(findCheck('custom:a')).toBeNull();
    expect(findCheck('missing', OWN)).toBeNull();
    expect(findCheck(undefined)).toBeNull();
  });
});

describe('describeCheck', () => {
  test('describeCheck names Käsikirjoituksen kansio for a nonfiction folder name', () => {
    const continuity = byId('continuity');
    // Ruling K-4 at the close of stage P5: the description says that the quick run asks the model twice, in a
    // sentence that is also true of Tarkista perusteellisesti, which asks once. The P11 follow-up 2 (C-07 of stages
    // P6–P7): it names no commands, so it is true of Analysoi luku as well
    const TWICE = ' Malli arvioi listaamansa kohdat toisen kerran, ennen kuin ne näytetään; Tarkista perusteellisesti kysyy kerran.';
    expect(TWICE).not.toMatch(/Tarkista koko kirja|Analysoi/);
    expect(describeCheck(continuity)).toBe('Malli vertaa lukua Tarinakansioon, Jatkuvuuskirjan vahvistettuihin kirjauksiin ja aiempien lukujen tiivistelmiin. Havainto näyttää molemmat kohdat.' + TWICE);
    expect(describeCheck(continuity, 'Tarinakansio')).toBe(describeCheck(continuity));
    expect(describeCheck(continuity, 'Käsikirjoituksen kansio')).toBe('Malli vertaa lukua Käsikirjoituksen kansioon, Jatkuvuuskirjan vahvistettuihin kirjauksiin ja aiempien lukujen tiivistelmiin. Havainto näyttää molemmat kohdat.' + TWICE);
    // The stored description of the check is the same sentence, and the words of the second request's view
    expect(continuity.description).toBe(describeCheck(continuity));
    expect(CONFIRM_TEXT.label).toBe('Toinen pyyntö: järjestelmäviesti');
    expect(CONFIRM_TEXT.hint).toContain('lähetetään sille vielä kerran näillä säännöillä');
    // Said near the top of Näytä kehote (A-11 of stages P6–P7)
    expect(CONFIRM_TEXT.lead).toBe('Jos malli listaa kohtia, tarkistus lähettää niistä toisen pyynnön. Sen järjestelmäviesti on alimpana.');
    // The stored description is the fiction wording
    expect(continuity.description).toBe(describeCheck(continuity));
  });

  test('describeCheck gives the description of a built-in check and the cut instruction of an own check', () => {
    expect(describeCheck(byId('filler'), 'Käsikirjoituksen kansio')).toBe('Malli etsii sanat, jotka voi poistaa merkityksen muuttumatta.');

    const [short] = normalizeCustomChecks([OWN[1]]);
    expect(describeCheck(short)).toBe('Etsi kohdat, joissa aikamuoto vaihtuu ilman syytä.');

    const long = normalizeCustomChecks([{ id: 'custom:x', label: 'Pitkä', instruction: 'ö'.repeat(150) }])[0];
    expect(describeCheck(long)).toBe(`${'ö'.repeat(120)}…`);
    // An emoji across the cut is left out whole, not halved
    const emoji = { id: 'custom:y', builtin: false, kind: 'model', instruction: `${'a'.repeat(119)}😀b` };
    expect(describeCheck(emoji)).toBe(`${'a'.repeat(119)}…`);
    expect(describeCheck(null)).toBe('');
  });
});

// Long-manuscript stage P5: Jatkuvuus is sent without reasoning, has a slower form with reasoning for one
// chapter, and can be run over the whole book. The naming rule of the old consistency check is a check here.
describe('Jatkuvuus and Nimen kirjoitusasu (stage P5)', () => {
  test('Jatkuvuus asks for no reasoning; its slower form is the same check with reasoning, marked thorough', () => {
    const continuity = byId('continuity');
    expect(CONTINUITY_CHECK_ID).toBe('continuity');
    expect(continuity).toMatchObject({ kind: 'continuity', thinking: 'off', label: 'Jatkuvuus' });
    const thorough = thoroughCheck(continuity);
    expect(thorough).toMatchObject({ id: 'continuity', kind: 'continuity', label: 'Jatkuvuus', thorough: true, instruction: continuity.instruction });
    expect(thorough).not.toHaveProperty('thinking');
    // The quick run asks the model about its rows once more (fix round 2 of the stage); the slower one does
    // not, and no other check does
    expect(continuity.confirm).toBe(true);
    expect(thorough).not.toHaveProperty('confirm');
    expect(BUILTIN_CHECKS.filter(check => check.confirm !== undefined).map(check => check.id)).toEqual(['continuity']);
    expect(Object.isFrozen(thorough)).toBe(true);
    // The table's own check is not changed, and no other check has a thorough form
    expect(continuity).not.toHaveProperty('thorough');
    expect(thoroughCheck(byId('filler'))).toBeNull();
    expect(thoroughCheck(null)).toBeNull();
  });

  test('the words of the two commands: the name, the hint that the run is slow, what the book run leaves out', () => {
    expect(THOROUGH_TEXT.label).toBe('Tarkista perusteellisesti');
    expect(THOROUGH_TEXT.hint).toBe('Hidas: voi kestää useita minuutteja.');
    expect(BOOK_TEXT.label).toBe('Tarkista koko kirja');
    expect(BOOK_TEXT.tip).toContain('”Ei tekoälylle”');
  });

  test('Nimen kirjoitusasu works without a model, for both kinds of project, and is not Termin vaihtelu', () => {
    const naming = byId('name-variation');
    expect(naming).toMatchObject({ kind: 'local', builtin: true, label: 'Nimen kirjoitusasu' });
    expect(naming.types).toEqual(['fiction', 'nonfiction']);
    expect(naming.description).toMatch(/Se toimii ilman mallia\.$/);
    expect(naming).not.toHaveProperty('instruction');
    // Termin vaihtelu is a model check about the terms of one text: it does not cover the spelling of names
    expect(byId('term-variation')).toMatchObject({ kind: 'model', types: ['nonfiction'] });
    expect(findCheck('name-variation')).toBe(naming);
  });

  // Fix round 1 of stage P5, C-05 and A-09: the check spoke of hahmo and hahmoluettelo in a nonfiction project, and
  // promised more than the rule can see
  test('Nimen kirjoitusasu is described in the words of the project\'s kind, and names what it cannot see', () => {
    const naming = byId('name-variation');
    const fiction = describeCheck(naming, 'Tarinakansio');
    expect(fiction).toBe(naming.description);
    expect(fiction).toContain('hahmon nimi on kirjoitettu eri tavalla kuin hahmoluettelossa tai Tarinakansiossa');
    const nonfiction = describeCheck(naming, 'Käsikirjoituksen kansio');
    expect(nonfiction).toContain('henkilön nimi on kirjoitettu eri tavalla kuin Käsikirjoituksen kansiossa');
    expect(nonfiction).not.toMatch(/hahmo/);
    for (const text of [fiction, nonfiction]) {
      expect(text).toContain('yksi kirjain on kahdentunut tai kahdennus puuttuu: esimerkiksi Katarina, kun nimi on Katariina.');
      expect(text).toContain('Virkkeen ensimmäisenä sanana olevaa nimeä tarkistus ei tunnista, eikä kirjoitusasua, joka on merkitty kansioon nimen muodoksi.');
      expect(text).toMatch(/Se toimii ilman mallia\.$/);
    }
  });

  // Fix round 1, A-04: what the panel says before a run in a chapter whose earlier chapters hold no confirmed entry
  test('continuityBasisHint: the check without entries is the check against the folder and summaries, and finds less', () => {
    expect(continuityBasisHint()).toBe('Aiemmissa luvuissa ei ole vahvistettuja Jatkuvuuskirjan kirjauksia. Malli vertaa lukua vain Tarinakansioon ja aiempien lukujen tiivistelmiin, ja niistä se löytää selvästi vähemmän ristiriitoja kuin kirjauksista.');
    expect(continuityBasisHint('Käsikirjoituksen kansio')).toContain('vain Käsikirjoituksen kansioon ja aiempien lukujen tiivistelmiin');
  });
});
