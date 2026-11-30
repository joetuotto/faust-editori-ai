/**
 * @jest-environment node
 */
// The character tools' answers as plain labelled lines (src/services/ai/characterAnswer.js, the long-manuscript P11
// follow-up 3, contract rule 8). Each reader gives the object the JSON path gave, so the Hahmot window, the cards and
// the split view read a new character as an old one; an answer that cannot be used is said so, never half read.
const {
  PROFILE_LABELS, CODES, CAST_FIELDS, CAST_WHOLE_FIELDS, QUESTION_FIELDS, QUESTION_TOPICS, PROFILE_FIELDS,
  MAX_QUESTIONS, profileNeeds, parseCastAnswer, parseQuestionsAnswer, parseProfileAnswer, formatLine
} = require('../../src/services/ai/characterAnswer');

// A whole profile as the prompt asks for it (Finnish free text, the codes as given)
const PROFILE_LINES = [
  'NIMI: Elias Merikanto',
  'IKÄ: 67',
  'AMMATTI: majakanvartija',
  'KUVAUS: Hiljainen mies, joka on vartioinut Varissaaren majakkaa koko ikänsä.',
  'TAUSTA: Elias jäi saarelle, kun hänen veljensä hukkui. Hän ei ole lähtenyt sen jälkeen.',
  'ULKONÄKÖ: Pitkä ja kumara, kädet täynnä arpia.',
  'AVOIMUUS: 0.4',
  'TUNNOLLISUUS: 0.9',
  'ULOSPÄINSUUNTAUTUNEISUUS: 0.2',
  'SOVINNOLLISUUS: 0.6',
  'TUNNE-ELÄMÄN EPÄVAKAUS: 0.5',
  'OIREILU: trauma_related',
  'KUOLEMANPELKO: 0.3',
  'SELVIYTYMISKEINO: denial',
  'TRAUMA: loss',
  'TRAUMAN VAKAVUUS: 0.8',
  'LAUKAISIJAT: myrsky, veneen moottorin ääni',
  'TRAUMAN KÄSITTELY: Hän laskee majakan portaat joka ilta.',
  'YDINUSKOMUKSET: Meri ottaa sen, minkä antaa; Muistaminen on velvollisuus',
  'ARVOT: uskollisuus, hiljaisuus, työ',
  'MAAILMANKUVA: pessimistic',
  'MINÄTILA VANHEMPI: 0.5',
  'MINÄTILA AIKUINEN: 0.4',
  'MINÄTILA LAPSI: 0.1',
  'HALLITSEVA MINÄTILA: parent',
  'DRAAMAKOLMIO: rescuer',
  'PELIN KUVIO: Hän pelastaa muita, jotta ei joutuisi katsomaan omaa suruaan.',
  'VIESTINTÄTYYLI: passive',
  'KIINTYMYSSUHDE: avoidant',
  'ARKKITYYPPI: sage',
  'TOISSIJAISET ARKKITYYPIT: mentor, threshold_guardian',
  'SANKARIN MATKA: refusal',
  'MATKAN EDISTYMINEN: 0.2',
  'SYMBOLIT: majakan valo, sumu',
  'TUKAHDUTETUT PIIRTEET: viha, ikävä',
  'PROJEKTIOT: nuorten huolettomuus',
  'MBTI: ISTJ',
  'ENNEAGRAMMI: 6w5',
  'PIIRTEET: tarkka, sulkeutunut, lojaali',
  'SALAA: Hän olisi voinut pelastaa veljensä.',
  'PELKO: Että majakan valo sammuu hänen vahtivuorollaan.',
  'SALAINEN TOIVE: Lähteä saarelta kertaakaan katsomatta taakseen.',
  'PUHETYYLI: Lyhyitä lauseita, pitkiä taukoja.',
  'REPLIIKKI: Meri ei odota ketään.',
  'REPLIIKKI: ”Valo palaa, kunhan minä elän.”',
  'REPLIIKKI: Mene kotiin, ennen kuin sumu nousee.',
  'ALKUTILA: Eristäytynyt vartija, joka elää menneessä.',
  'KÄÄNNE: Nuori meribiologi löytää veljen veneen hylyn.',
  'LOPPUTILA: Hän kertoo totuuden ja sammuttaa valon itse.',
  'MUUTOS: positive'
];
const PROFILE_TEXT = PROFILE_LINES.join('\n');

// What the JSON path gave for the same character (CharacterGenerator's format)
const PROFILE_DATA = {
  name: 'Elias Merikanto',
  age: 67,
  occupation: 'majakanvartija',
  description: 'Hiljainen mies, joka on vartioinut Varissaaren majakkaa koko ikänsä.',
  background: 'Elias jäi saarelle, kun hänen veljensä hukkui. Hän ei ole lähtenyt sen jälkeen.',
  appearance: 'Pitkä ja kumara, kädet täynnä arpia.',
  psychological: {
    bigFive: { openness: 0.4, conscientiousness: 0.9, extraversion: 0.2, agreeableness: 0.6, neuroticism: 0.5 },
    dsmCategory: 'trauma_related',
    existentialTerror: { deathAnxiety: 0.3, copingMechanism: 'denial' },
    trauma: { type: 'loss', severity: 0.8, triggerWords: ['myrsky', 'veneen moottorin ääni'], copingStrategy: 'Hän laskee majakan portaat joka ilta.' },
    beliefSystem: { core_beliefs: ['Meri ottaa sen, minkä antaa', 'Muistaminen on velvollisuus'], values: ['uskollisuus', 'hiljaisuus', 'työ'], worldview: 'pessimistic' }
  },
  transactional: {
    egoStates: { parent: 0.5, adult: 0.4, child: 0.1 },
    dominantState: 'parent',
    socialGame: { game: 'rescuer', pattern: 'Hän pelastaa muita, jotta ei joutuisi katsomaan omaa suruaan.' },
    communicationStyle: 'passive',
    attachmentStyle: 'avoidant'
  },
  archetypal: {
    primaryArchetype: 'sage',
    secondaryArchetypes: ['mentor', 'threshold_guardian'],
    mythicJourney: { stage: 'refusal', completion: 0.2 },
    symbols: ['majakan valo', 'sumu'],
    shadowWork: { suppressedTraits: ['viha', 'ikävä'], projections: ['nuorten huolettomuus'] }
  },
  psychology: { mbti: 'ISTJ', enneagram: '6w5', traits: ['tarkka', 'sulkeutunut', 'lojaali'] },
  shadow: {
    hidden: 'Hän olisi voinut pelastaa veljensä.',
    fear: 'Että majakan valo sammuu hänen vahtivuorollaan.',
    desire: 'Lähteä saarelta kertaakaan katsomatta taakseen.'
  },
  voice: { style: 'Lyhyitä lauseita, pitkiä taukoja.', examples: ['Meri ei odota ketään.', 'Valo palaa, kunhan minä elän.', 'Mene kotiin, ennen kuin sumu nousee.'] },
  characterArc: {
    beginning: 'Eristäytynyt vartija, joka elää menneessä.',
    catalyst: 'Nuori meribiologi löytää veljen veneen hylyn.',
    end: 'Hän kertoo totuuden ja sammuttaa valon itse.',
    transformationType: 'positive'
  }
};

const without = (label) => PROFILE_LINES.filter(line => !line.startsWith(`${label}:`)).join('\n');

// ---------------------------------------------------------------------------
// The profile
// ---------------------------------------------------------------------------

describe('parseProfileAnswer: the labelled lines as the JSON path\'s object', () => {
  test('a whole answer gives the same object the JSON path gave, field for field', () => {
    expect(parseProfileAnswer(PROFILE_TEXT)).toEqual({ data: PROFILE_DATA, missing: [], format: 'ok' });
  });

  // P11 follow-up 3, conformance review C-01: a profile that lacks a line is not whole, and is neither shown nor saved
  test('a missing line makes the answer incomplete and is named; nothing else of the answer is lost', () => {
    const got = parseProfileAnswer(without('ULKONÄKÖ'));
    expect(got.format).toBe('incomplete');
    expect(got.missing).toEqual(['ULKONÄKÖ']);
    expect(got.data).not.toHaveProperty('appearance');
    const { appearance, ...rest } = PROFILE_DATA;
    expect(got.data).toEqual(rest);
    // A missing number of the Big Five: the others stay, and the answer is incomplete
    const open = parseProfileAnswer(without('AVOIMUUS'));
    expect(open).toMatchObject({ format: 'incomplete', missing: ['AVOIMUUS'] });
    expect(open.data.psychological.bigFive).toEqual({ conscientiousness: 0.9, extraversion: 0.2, agreeableness: 0.6, neuroticism: 0.5 });
    // A line whose value cannot be read counts as missing: a share in words, a name that is no name (review C-06)
    expect(parseProfileAnswer(PROFILE_TEXT.replace('AVOIMUUS: 0.4', 'AVOIMUUS: korkea'))).toMatchObject({ format: 'incomplete', missing: ['AVOIMUUS'] });
    for (const name of ['-', 'ei ole', '—']) {
      expect(parseProfileAnswer(PROFILE_TEXT.replace('NIMI: Elias Merikanto', `NIMI: ${name}`))).toMatchObject({ format: 'incomplete', missing: ['NIMI'] });
    }
    // The conformance review's case: five lines of fifty are no profile
    const five = parseProfileAnswer('NIMI: A B\nAVOIMUUS: 0.5\nMINÄTILA VANHEMPI: 0.3\nARKKITYYPPI: sage\nALKUTILA: x');
    expect(five.format).toBe('incomplete');
    expect(five.missing).toContain('ULKONÄKÖ');
    expect(five.missing).not.toContain('NIMI');
  });

  test('the lines of a trauma are needed only beside a trauma, the game\'s pattern only beside a game', () => {
    const noTrauma = PROFILE_LINES.filter(line => !/^(TRAUMAN |LAUKAISIJAT)/.test(line)).join('\n').replace('TRAUMA: loss', 'TRAUMA: none');
    expect(parseProfileAnswer(noTrauma)).toMatchObject({ format: 'ok', missing: [] });
    // A trauma without its severity: incomplete
    expect(parseProfileAnswer(without('TRAUMAN VAKAVUUS'))).toMatchObject({ format: 'incomplete', missing: ['TRAUMAN VAKAVUUS'] });
    const noGame = without('PELIN KUVIO').replace('DRAAMAKOLMIO: rescuer', 'DRAAMAKOLMIO: none');
    expect(parseProfileAnswer(noGame)).toMatchObject({ format: 'ok', missing: [] });
    expect(parseProfileAnswer(without('PELIN KUVIO'))).toMatchObject({ format: 'incomplete', missing: ['PELIN KUVIO'] });
    // Without the trauma's line the trauma itself is what is missing, not its three details
    expect(parseProfileAnswer(PROFILE_LINES.filter(line => !/^(TRAUMA|LAUKAISIJAT)/.test(line)).join('\n')).missing).toEqual(['TRAUMA']);
    const field = (label) => PROFILE_FIELDS.find(item => item.label === label);
    expect(profileNeeds(field('TRAUMAN VAKAVUUS'), { psychological: { trauma: null } })).toBe(false);
    expect(profileNeeds(field('TRAUMAN VAKAVUUS'), { psychological: { trauma: { type: 'loss' } } })).toBe(true);
    expect(profileNeeds(field('PELIN KUVIO'), {})).toBe(false);
    expect(profileNeeds(field('ULKONÄKÖ'), null)).toBe(true);
  });

  test('labels in another case, with bullets, numbers, bold, a heading mark, spaces for the dash', () => {
    const text = PROFILE_TEXT
      .replace('NIMI:', '**Nimi:**')
      .replace('IKÄ:', '- ikä:')
      .replace('AMMATTI:', '3. Ammatti:')
      .replace('TUNNE-ELÄMÄN EPÄVAKAUS:', 'Tunne elämän epävakaus:')
      .replace('MINÄTILA LAPSI:', '**Minätila lapsi**:')
      .replace('SALAINEN TOIVE:', '### Salainen toive:')
      .replace('MUUTOS:', 'muutos:');
    expect(parseProfileAnswer(text)).toEqual({ data: PROFILE_DATA, missing: [], format: 'ok' });
  });

  test('prose before the first label and after a blank line is no part of any value', () => {
    const text = `Tässä on hahmon profiili, jota pyysit.\n\n${PROFILE_TEXT}\n\nToivottavasti tämä auttaa kirjoittamisessa! Kerro, jos haluat muutoksia.`;
    expect(parseProfileAnswer(text)).toEqual({ data: PROFILE_DATA, missing: [], format: 'ok' });
    // A code fence and a separator line around the lines change nothing either
    expect(parseProfileAnswer('```\n' + PROFILE_TEXT + '\n```\n---\nLoppuhuomio.').data).toEqual(PROFILE_DATA);
  });

  test('a value that runs over a line break goes on until a blank line; a name stays on its line', () => {
    const text = PROFILE_TEXT.replace('TAUSTA: Elias jäi saarelle, kun hänen veljensä hukkui. Hän ei ole lähtenyt sen jälkeen.',
      'TAUSTA: Elias jäi saarelle, kun hänen veljensä hukkui.\nHän ei ole lähtenyt sen jälkeen.');
    expect(parseProfileAnswer(text).data.background).toBe(PROFILE_DATA.background);
    expect(parseProfileAnswer(PROFILE_TEXT.replace('NIMI: Elias Merikanto', 'NIMI: Elias Merikanto\n(majakanvartija)')).data.name).toBe('Elias Merikanto');
  });

  test('a cut answer is incomplete: the lines it never reached are named, nothing is half saved', () => {
    const cut = PROFILE_LINES.slice(0, PROFILE_LINES.indexOf('SANKARIN MATKA: refusal')).join('\n') + '\nSANKARIN MATKA: ordin';
    const got = parseProfileAnswer(cut);
    expect(got.format).toBe('incomplete');
    expect(got.missing).toEqual(['MATKAN EDISTYMINEN', 'SYMBOLIT', 'TUKAHDUTETUT PIIRTEET', 'PROJEKTIOT', 'MBTI', 'ENNEAGRAMMI', 'PIIRTEET',
      'SALAA', 'PELKO', 'SALAINEN TOIVE', 'PUHETYYLI', 'REPLIIKKI', 'ALKUTILA', 'KÄÄNNE', 'LOPPUTILA', 'MUUTOS']);
    const early = parseProfileAnswer(PROFILE_LINES.slice(0, 9).join('\n'));
    expect(early.format).toBe('incomplete');
    expect(early.missing.slice(0, 3)).toEqual(['SOVINNOLLISUUS', 'TUNNE-ELÄMÄN EPÄVAKAUS', 'OIREILU']);
    // Without a name the profile is incomplete too
    expect(parseProfileAnswer(without('NIMI'))).toMatchObject({ format: 'incomplete', missing: ['NIMI'] });
  });

  test('an empty answer and one without a single label', () => {
    for (const text of ['', '   \n  ', null, undefined]) expect(parseProfileAnswer(text)).toMatchObject({ data: null, format: 'empty' });
    expect(parseProfileAnswer('Hahmo on vanha mies, joka asuu saarella. Hän on surullinen.')).toMatchObject({ data: null, format: 'unparsed' });
    // JSON is no labelled line either
    expect(parseProfileAnswer(JSON.stringify(PROFILE_DATA))).toMatchObject({ data: null, format: 'unparsed' });
    expect(parseProfileAnswer('<think>NIMI: Väärä</think>')).toMatchObject({ format: 'empty' });
  });

  test('labels written in English are read too (a model asked to answer in English may translate them)', () => {
    // Eight lines of fifty are read, and are no whole profile (conformance review C-01)
    const english = [
      'NAME: Elias Merikanto', 'AGE: 67 years old', 'OPENNESS: 0.4', 'DOMINANT EGO STATE: parent', 'PRIMARY ARCHETYPE: sage',
      'BEGINNING: An isolated keeper living in the past.', 'TRANSFORMATION TYPE: positive', 'EXAMPLE LINE: The sea waits for no one.'
    ].join('\n');
    const got = parseProfileAnswer(english);
    expect(got.format).toBe('incomplete');
    expect(got.missing).toContain('AMMATTI');
    expect(got.data).toEqual({
      name: 'Elias Merikanto', age: 67,
      psychological: { bigFive: { openness: 0.4 } },
      transactional: { dominantState: 'parent' },
      archetypal: { primaryArchetype: 'sage' },
      voice: { examples: ['The sea waits for no one.'] },
      characterArc: { beginning: 'An isolated keeper living in the past.', transformationType: 'positive' }
    });
    // Every line under its English label: the whole profile
    const ENGLISH = {
      NIMI: 'NAME', IKÄ: 'AGE', AMMATTI: 'OCCUPATION', KUVAUS: 'DESCRIPTION', TAUSTA: 'BACKGROUND', ULKONÄKÖ: 'APPEARANCE',
      AVOIMUUS: 'OPENNESS', TUNNOLLISUUS: 'CONSCIENTIOUSNESS', ULOSPÄINSUUNTAUTUNEISUUS: 'EXTRAVERSION', SOVINNOLLISUUS: 'AGREEABLENESS',
      'TUNNE-ELÄMÄN EPÄVAKAUS': 'NEUROTICISM', OIREILU: 'DSM CATEGORY', KUOLEMANPELKO: 'DEATH ANXIETY', SELVIYTYMISKEINO: 'COPING MECHANISM',
      TRAUMA: 'TRAUMA TYPE', 'TRAUMAN VAKAVUUS': 'TRAUMA SEVERITY', LAUKAISIJAT: 'TRIGGER WORDS', 'TRAUMAN KÄSITTELY': 'COPING STRATEGY',
      YDINUSKOMUKSET: 'CORE BELIEFS', ARVOT: 'VALUES', MAAILMANKUVA: 'WORLDVIEW', 'MINÄTILA VANHEMPI': 'EGO STATE PARENT',
      'MINÄTILA AIKUINEN': 'EGO STATE ADULT', 'MINÄTILA LAPSI': 'EGO STATE CHILD', 'HALLITSEVA MINÄTILA': 'DOMINANT EGO STATE',
      DRAAMAKOLMIO: 'DRAMA TRIANGLE', 'PELIN KUVIO': 'GAME PATTERN', VIESTINTÄTYYLI: 'COMMUNICATION STYLE', KIINTYMYSSUHDE: 'ATTACHMENT STYLE',
      ARKKITYYPPI: 'PRIMARY ARCHETYPE', 'TOISSIJAISET ARKKITYYPIT': 'SECONDARY ARCHETYPES', 'SANKARIN MATKA': 'JOURNEY STAGE',
      'MATKAN EDISTYMINEN': 'JOURNEY COMPLETION', SYMBOLIT: 'SYMBOLS', 'TUKAHDUTETUT PIIRTEET': 'SUPPRESSED TRAITS', PROJEKTIOT: 'PROJECTIONS',
      MBTI: 'MBTI', ENNEAGRAMMI: 'ENNEAGRAM', PIIRTEET: 'TRAITS', SALAA: 'HIDDEN', PELKO: 'DEEPEST FEAR', 'SALAINEN TOIVE': 'SECRET DESIRE',
      PUHETYYLI: 'SPEECH PATTERNS', REPLIIKKI: 'EXAMPLE LINE', ALKUTILA: 'BEGINNING', KÄÄNNE: 'CATALYST', LOPPUTILA: 'END STATE', MUUTOS: 'TRANSFORMATION TYPE'
    };
    const translated = PROFILE_LINES.map((line) => {
      const label = line.slice(0, line.indexOf(':'));
      expect([label, typeof ENGLISH[label]]).toEqual([label, 'string']);
      return `${ENGLISH[label]}${line.slice(line.indexOf(':'))}`;
    }).join('\n');
    expect(parseProfileAnswer(translated)).toEqual({ data: PROFILE_DATA, missing: [], format: 'ok' });
  });

  // Seen with the real model in an English project: ULKONÄKYMÄ for ULKONÄKÖ
  test('a label the model bent into another word of the same meaning is read as its field', () => {
    for (const bent of ['ULKONÄKYMÄ', 'Ulkoasu', 'ULKOMUOTO']) {
      expect(parseProfileAnswer(PROFILE_TEXT.replace('ULKONÄKÖ:', `${bent}:`)).data.appearance).toBe(PROFILE_DATA.appearance);
    }
  });

  // P11 follow-up 3, app review A-03: the real model wrote PROJEKTIOIT for PROJEKTIOT, and the value went unseen
  test('a label in capitals a letter or two off a known one is read as it; one far from every label is nobody\'s', () => {
    const near = parseProfileAnswer(PROFILE_TEXT.replace('PROJEKTIOT:', 'PROJEKTIOIT:'));
    expect(near).toEqual({ data: PROFILE_DATA, missing: [], format: 'ok' });
    for (const [right, bent] of [['ULOSPÄINSUUNTAUTUNEISUUS:', 'ULOSPÄINSUUNTAUTUNEISUS:'], ['TUKAHDUTETUT PIIRTEET:', 'TUKAHDUTETUT PIIRTET:'],
      ['SOVINNOLLISUUS:', 'SOVINOLLISUUS:'], ['KIINTYMYSSUHDE:', 'KIINTYMSYSUHDE:'], ['SALAINEN TOIVE:', 'SALAINEN TOVE:']]) {
      expect([bent, parseProfileAnswer(PROFILE_TEXT.replace(right, bent))]).toEqual([bent, { data: PROFILE_DATA, missing: [], format: 'ok' }]);
    }
    // A label far from every known one is read as nothing, and its line is no words of the value before it
    const far = parseProfileAnswer(PROFILE_TEXT.replace('ULKONÄKÖ: Pitkä ja kumara, kädet täynnä arpia.', 'ULKONÄKÖ: Pitkä ja kumara, kädet täynnä arpia.\nLEMPIRUOKA: silakka'));
    expect(far.data.appearance).toBe(PROFILE_DATA.appearance);
    expect(far.format).toBe('ok');
    const lost = parseProfileAnswer(PROFILE_TEXT.replace('TAUSTA:', 'ELÄMÄNKERTA:'));
    expect(lost).toMatchObject({ format: 'incomplete', missing: ['TAUSTA'] });
    expect(lost.data.description).toBe(PROFILE_DATA.description);
    // A short label is never guessed: one letter off a label of four letters or fewer is nobody's
    expect(parseProfileAnswer(PROFILE_TEXT.replace('NIMI:', 'NIME:'))).toMatchObject({ format: 'incomplete', missing: ['NIMI'] });
    // A label in small letters is not guessed either (the format asks for capitals)
    expect(parseProfileAnswer(PROFILE_TEXT.replace('PROJEKTIOT:', 'Projektioit:')).missing).toEqual(['PROJEKTIOT']);
  });

  test('a code from its Finnish word, its code before a gloss, `ei` as none; a word that is no code as written', () => {
    const text = PROFILE_TEXT
      .replace('ARKKITYYPPI: sage', 'ARKKITYYPPI: viisas')
      .replace('HALLITSEVA MINÄTILA: parent', 'HALLITSEVA MINÄTILA: adult (aikuinen)')
      .replace('TOISSIJAISET ARKKITYYPIT: mentor, threshold_guardian', 'TOISSIJAISET ARKKITYYPIT: mentori ja kynnyksen vartija')
      .replace('OIREILU: trauma_related', 'OIREILU: ei')
      .replace('VIESTINTÄTYYLI: passive', 'VIESTINTÄTYYLI: Passive-aggressive')
      .replace('MUUTOS: positive', 'MUUTOS: myönteinen')
      .replace('MAAILMANKUVA: pessimistic', 'MAAILMANKUVA: synkkä');
    const { data } = parseProfileAnswer(text);
    expect(data.archetypal.primaryArchetype).toBe('sage');
    expect(data.transactional.dominantState).toBe('adult');
    expect(data.archetypal.secondaryArchetypes).toEqual(['mentor', 'threshold_guardian']);
    expect(data.psychological.dsmCategory).toBe('none');
    expect(data.transactional.communicationStyle).toBe('passive_aggressive');
    expect(data.characterArc.transformationType).toBe('positive');
    // Kept as the JSON path kept a model's word: the Hahmot window shows it as text
    expect(data.psychological.beliefSystem.worldview).toBe('synkkä');
  });

  test('trauma none is null, as the old format had it; its severity, triggers and coping then go', () => {
    const text = PROFILE_TEXT.replace('TRAUMA: loss', 'TRAUMA: none');
    expect(parseProfileAnswer(text).data.psychological.trauma).toBeNull();
    expect(parseProfileAnswer(PROFILE_TEXT.replace('TRAUMA: loss', 'TRAUMA: ei traumaa')).data.psychological.trauma).toBeNull();
    // Without the line there is no trauma field, as a JSON answer without the key
    const lines = PROFILE_LINES.filter(line => !/^TRAUMA|^LAUKAISIJAT/.test(line)).join('\n');
    expect(parseProfileAnswer(lines).data.psychological).not.toHaveProperty('trauma');
  });

  test('numbers 0–1 from a decimal comma, a percentage, tenths; a number outside the range is left out', () => {
    const shares = (value) => parseProfileAnswer(PROFILE_TEXT.replace('AVOIMUUS: 0.4', `AVOIMUUS: ${value}`)).data.psychological.bigFive.openness;
    expect(shares('0,75')).toBe(0.75);
    expect(shares('75 %')).toBe(0.75);
    expect(shares('75')).toBe(0.75);
    expect(shares('7/10')).toBe(0.7);
    expect(shares('1')).toBe(1);
    expect(shares('korkea')).toBeUndefined();
    expect(shares('250')).toBeUndefined();
  });

  // Conformance review C-07
  test('a fraction is read as it is, a whole number 2–9 on a scale of ten; a list by commas may end with ja or and', () => {
    const shares = (value) => parseProfileAnswer(PROFILE_TEXT.replace('AVOIMUUS: 0.4', `AVOIMUUS: ${value}`)).data.psychological.bigFive.openness;
    expect(shares('1/3')).toBe(0.33);
    expect(shares('3 / 5')).toBe(0.6);
    expect(shares('5')).toBe(0.5);
    expect(shares('5 %')).toBe(0.05);
    expect(shares('10')).toBe(0.1);
    expect(shares('4/3')).toBeUndefined();
    expect(shares('1/0')).toBeUndefined();
    const values = (value) => parseProfileAnswer(PROFILE_TEXT.replace('ARVOT: uskollisuus, hiljaisuus, työ', `ARVOT: ${value}`)).data.psychological.beliefSystem.values;
    expect(values('uskollisuus, hiljaisuus ja työ')).toEqual(['uskollisuus', 'hiljaisuus', 'työ']);
    expect(values('loyalty, silence and work.')).toEqual(['loyalty', 'silence', 'work']);
    // Without a comma `a ja b` may be one thing: it stays one
    expect(values('meri ja majakka')).toEqual(['meri ja majakka']);
  });

  test('the age as a number from its usual forms; other words as written', () => {
    const age = (value) => parseProfileAnswer(PROFILE_TEXT.replace('IKÄ: 67', `IKÄ: ${value}`)).data.age;
    expect(age('noin 67')).toBe(67);
    expect(age('67-vuotias')).toBe(67);
    expect(age('67 vuotta.')).toBe(67);
    expect(age('keski-ikäinen')).toBe('keski-ikäinen');
  });

  test('lines the answer repeats: each REPLIIKKI is a line of the voice (at most five), any other field keeps its first', () => {
    const text = PROFILE_TEXT + '\nREPLIIKKI: – Neljäs.\nREPLIIKKI: Viides.\nREPLIIKKI: Kuudes.\nNIMI: Toinen Nimi';
    const { data } = parseProfileAnswer(text);
    expect(data.voice.examples).toEqual([...PROFILE_DATA.voice.examples, 'Neljäs.', 'Viides.']);
    expect(data.name).toBe('Elias Merikanto');
  });

  test('every line the prompt asks for is read back: a profile from the table round-trips', () => {
    const value = (field) => (field.kind === 'share' ? '0.5' : field.kind === 'age' ? '40' : field.codes ? field.codes[0] : 'Äänekoski ja Öljymäki');
    const text = PROFILE_FIELDS.filter(field => field.codes === undefined || field.codes[0] !== 'none').map(field => `${field.label}: ${value(field)}`).join('\n');
    const got = parseProfileAnswer(text);
    expect(got.format).toBe('ok');
    const paths = (object, prefix = '') => Object.entries(object).flatMap(([key, entry]) =>
      (entry && typeof entry === 'object' && !Array.isArray(entry) ? paths(entry, `${prefix}${key}.`) : [`${prefix}${key}`]));
    const read = new Set(paths(got.data));
    for (const field of PROFILE_FIELDS) {
      if (field.codes && field.codes[0] === 'none') continue;
      expect([field.label, read.has(field.path)]).toEqual([field.label, true]);
    }
    expect(got.missing).toEqual([]);
  });

  test('every code the Hahmot window shows has its Finnish words in PROFILE_LABELS (menu spec A.4)', () => {
    for (const list of ['coping', 'trauma', 'worldview', 'egoState', 'game', 'communication', 'archetype', 'journey']) {
      for (const code of CODES[list].filter(item => item !== 'none')) expect([list, code, typeof PROFILE_LABELS[code]]).toEqual([list, code, 'string']);
    }
    for (const code of CODES.dsm.filter(item => item !== 'none')) expect(typeof PROFILE_LABELS[code]).toBe('string');
  });
});

// ---------------------------------------------------------------------------
// The questions
// ---------------------------------------------------------------------------

describe('parseQuestionsAnswer: each AIHE with its KYSYMYS', () => {
  const answer = [
    'AIHE: motivaatio', 'KYSYMYS: Mikä saa Eliaksen nousemaan majakan portaat joka ilta?', '',
    'AIHE: varjo', 'KYSYMYS: Mitä hän ei ole koskaan kertonut veljensä kuolemasta?', '',
    'AIHE: ihmissuhteet', 'KYSYMYS: Kenelle saarella hän puhuu, kun puhuu?', '',
    'AIHE: ääni', 'KYSYMYS: Millaisin sanoin hän käskee nuoria pois laiturilta?', '',
    'AIHE: kehityskaari', 'KYSYMYS: Mikä voisi saada hänet lähtemään saarelta?'
  ].join('\n');

  test('the questions numbered from 1 with their categories as the app stores them', () => {
    expect(parseQuestionsAnswer(answer)).toEqual({
      format: 'ok',
      questions: [
        { id: 1, category: 'motivation', question: 'Mikä saa Eliaksen nousemaan majakan portaat joka ilta?' },
        { id: 2, category: 'shadow', question: 'Mitä hän ei ole koskaan kertonut veljensä kuolemasta?' },
        { id: 3, category: 'relationships', question: 'Kenelle saarella hän puhuu, kun puhuu?' },
        { id: 4, category: 'voice', question: 'Millaisin sanoin hän käskee nuoria pois laiturilta?' },
        { id: 5, category: 'arc', question: 'Mikä voisi saada hänet lähtemään saarelta?' }
      ]
    });
    expect(QUESTION_TOPICS.map(topic => topic.code)).toEqual(['motivation', 'shadow', 'relationships', 'voice', 'arc']);
  });

  test('labels in another case, the fields in the other order, a question over two lines, prose around', () => {
    const text = 'Tässä kysymykset:\n\n**Kysymys:** Mitä hän\npelkää eniten?\n**aihe:** Varjo\n\nkysymys: Kuka hänet kasvatti?\nAihe: Ihmissuhteet.\n\nToivottavasti nämä auttavat!';
    expect(parseQuestionsAnswer(text).questions).toEqual([
      { id: 1, category: 'shadow', question: 'Mitä hän pelkää eniten?' },
      { id: 2, category: 'relationships', question: 'Kuka hänet kasvatti?' }
    ]);
  });

  test('a missing topic leaves the category empty; an unknown topic is kept as written; a topic alone is nothing', () => {
    const text = 'KYSYMYS: Mitä hän syö aamiaiseksi?\n\nAIHE: Huumori\nKYSYMYS: Mille hän nauraa?\n\nAIHE: motivaatio';
    expect(parseQuestionsAnswer(text).questions).toEqual([
      { id: 1, category: '', question: 'Mitä hän syö aamiaiseksi?' },
      { id: 2, category: 'Huumori', question: 'Mille hän nauraa?' }
    ]);
  });

  test('topics and labels written in English', () => {
    const text = 'TOPIC: Motivation\nQUESTION: What does Elias want?\n\nCATEGORY: character arc\nQUESTION: What could change him?';
    expect(parseQuestionsAnswer(text).questions).toEqual([
      { id: 1, category: 'motivation', question: 'What does Elias want?' },
      { id: 2, category: 'arc', question: 'What could change him?' }
    ]);
  });

  // Seen with the real model (the P11 follow-up 3, Uusi hahmo in a Finnish project): the topic in capitals on a line of its
  // own in place of `AIHE: …`, and in an earlier answer as the label of its question
  test('a topic on its own line, or as the label of its question, is read as AIHE', () => {
    const seen = 'MOTIVAATIO\nKYSYMYS: Mitä Marketta pelkää menettävänsä Kuurannan yhteisössä?\n\nVARJO\nKYSYMYS: Mitä hän itse teki sinä yönä?\n\nIHMISSUHTEET\nKYSYMYS: Miksi hän päästää Pekan lähelleen?\n\nÄÄNI\nKYSYMYS: Millaisia taukoja hän pitää?\n\nKEHITYSKAARI\nKYSYMYS: Mikä saisi hänet puhumaan?';
    expect(parseQuestionsAnswer(seen).questions.map(q => q.category)).toEqual(['motivation', 'shadow', 'relationships', 'voice', 'arc']);
    const labelled = 'Motivaatio: Mikä ajaa häntä?\n\n**Varjo:** Mitä hän salaa?\n\n- Ääni\nKYSYMYS: Miten hän puhuu?\n\nKehitys oli hidasta, eikä se ole kysymys.';
    expect(parseQuestionsAnswer(labelled).questions).toEqual([
      { id: 1, category: 'motivation', question: 'Mikä ajaa häntä?' },
      { id: 2, category: 'shadow', question: 'Mitä hän salaa?' },
      { id: 3, category: 'voice', question: 'Miten hän puhuu?' }
    ]);
  });

  test('at most seven questions are taken', () => {
    const many = Array.from({ length: 10 }, (_, i) => `AIHE: varjo\nKYSYMYS: Kysymys ${i + 1}?`).join('\n\n');
    const got = parseQuestionsAnswer(many);
    expect(MAX_QUESTIONS).toBe(7);
    expect(got.questions).toHaveLength(7);
    expect(got.questions[6]).toEqual({ id: 7, category: 'shadow', question: 'Kysymys 7?' });
  });

  // Verify N-3: a real answer of eight lost its only kehityskaari question to the cut at seven
  test('over seven, the first question of every topic is kept before a second of another, in the answer\'s order', () => {
    const topics = ['motivaatio', 'varjo', 'varjo', 'varjo', 'ihmissuhteet', 'ääni', 'ääni', 'kehityskaari'];
    const text = topics.map((topic, i) => `AIHE: ${topic}\nKYSYMYS: Kysymys ${i + 1}?`).join('\n\n');
    const got = parseQuestionsAnswer(text).questions;
    expect(got).toHaveLength(7);
    expect(got.map(q => q.question)).toEqual(['Kysymys 1?', 'Kysymys 2?', 'Kysymys 3?', 'Kysymys 4?', 'Kysymys 5?', 'Kysymys 6?', 'Kysymys 8?']);
    expect(got.map(q => q.id)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(new Set(got.map(q => q.category)).size).toBe(5);
    // Seven or fewer: all of them, as they came
    expect(parseQuestionsAnswer(topics.slice(1).map((topic, i) => `AIHE: ${topic}\nKYSYMYS: K${i}?`).join('\n\n')).questions).toHaveLength(7);
  });

  test('without a KYSYMYS line a numbered list of questions is read, without topics', () => {
    expect(parseQuestionsAnswer('Kysymyksiä:\n1. Mitä hän pelkää?\n2. **Kenet hän menetti?**\n3. Hän on vanha.').questions).toEqual([
      { id: 1, category: '', question: 'Mitä hän pelkää?' },
      { id: 2, category: '', question: 'Kenet hän menetti?' }
    ]);
  });

  test('an empty answer, prose, a cut label line', () => {
    expect(parseQuestionsAnswer('')).toEqual({ questions: [], format: 'empty' });
    expect(parseQuestionsAnswer('Hahmo vaikuttaa kiinnostavalta.')).toEqual({ questions: [], format: 'unparsed' });
    expect(parseQuestionsAnswer('AIHE: motivaatio\nKYSYMYS:')).toEqual({ questions: [], format: 'unparsed' });
    // A cut answer gives the questions that came whole; the request layer says the cut (characterPass refuses it)
    expect(parseQuestionsAnswer('AIHE: varjo\nKYSYMYS: Mitä hän salaa?\n\nAIHE: ääni\nKYSY').questions).toHaveLength(1);
  });

  test('the format lines name every topic in Finnish', () => {
    expect(QUESTION_FIELDS.map(formatLine)).toEqual([
      'AIHE: yksi sanoista motivaatio, varjo, ihmissuhteet, ääni tai kehityskaari',
      'KYSYMYS: yksi kysymys, joka koskee tätä hahmoa ja päättyy kysymysmerkkiin'
    ]);
  });
});

// ---------------------------------------------------------------------------
// Suunnittele hahmot
// ---------------------------------------------------------------------------

describe('parseCastAnswer: the suggestions, the dynamics and the remarks', () => {
  const TYPES = ['Vanha apteekkari, joka muistaa kaiken', 'Nuori kalastaja, joka haluaa lähteä saarelta'];
  const ANSWER = [
    'TYYPPI: 1',
    'ARKKITYYPPI: Viisas erakko',
    'ESIKUVAT: Elias Lönnrot, Tove Jansson, Väinö Linna',
    'TEHTÄVÄ: Saaren muisti, joka tietää, mitä majakalla tapahtui.',
    'VASTAPAINO: Nuori kalastaja, jonka kärsimättömyys haastaa hänen hiljaisuutensa.',
    'HEIKKOUDET: Katkeruus ja haluttomuus kertoa.',
    '',
    'TYYPPI: 2',
    'ARKKITYYPPI: Etsijä',
    'ESIKUVAT: Thor Heyerdahl, Amelia Earhart, Jack London',
    'TEHTÄVÄ: Vie tarinaa eteenpäin kysymällä sen, mitä muut eivät kysy.',
    'VASTAPAINO: Apteekkari, joka pitää menneen paikallaan.',
    'HEIKKOUDET: Malttamattomuus.',
    '',
    'RISTIRIITA: Apteekkari haluaa säilyttää salaisuuden, kalastaja paljastaa sen.',
    'KOLMIO: Muistin kolmio; 1, 2, Saaren yhteisö; yhteisö painostaa kumpaakin vaikenemaan.',
    'HUOMIO: Kumpikin hahmo on mies: harkitse naista tai muunsukupuolista näkökulmaa.',
    'HUOMIO: Kalastajan äiti puuttuu, vaikka hänet mainitaan.'
  ].join('\n');

  test('the object the JSON path gave, each suggestion under the typed type its number names', () => {
    expect(parseCastAnswer(ANSWER, TYPES)).toEqual({
      format: 'ok',
      suggestions: [
        { type: TYPES[0], archetypeFamily: 'Viisas erakko', examples: ['Elias Lönnrot', 'Tove Jansson', 'Väinö Linna'], functionInStory: 'Saaren muisti, joka tietää, mitä majakalla tapahtui.', balances: 'Nuori kalastaja, jonka kärsimättömyys haastaa hänen hiljaisuutensa.', flaws: 'Katkeruus ja haluttomuus kertoa.' },
        { type: TYPES[1], archetypeFamily: 'Etsijä', examples: ['Thor Heyerdahl', 'Amelia Earhart', 'Jack London'], functionInStory: 'Vie tarinaa eteenpäin kysymällä sen, mitä muut eivät kysy.', balances: 'Apteekkari, joka pitää menneen paikallaan.', flaws: 'Malttamattomuus.' }
      ],
      dynamics: {
        conflicts: ['Apteekkari haluaa säilyttää salaisuuden, kalastaja paljastaa sen.'],
        triangles: [{ name: 'Muistin kolmio', members: [TYPES[0], TYPES[1], 'Saaren yhteisö'], dynamic: 'yhteisö painostaa kumpaakin vaikenemaan.' }]
      },
      warnings: ['Kumpikin hahmo on mies: harkitse naista tai muunsukupuolista näkökulmaa.', 'Kalastajan äiti puuttuu, vaikka hänet mainitaan.']
    });
  });

  test('a type named by its number and words, by its words alone, by their beginning; an unknown one as written', () => {
    const type = (value) => parseCastAnswer(`TYYPPI: ${value}\nARKKITYYPPI: Etsijä`, TYPES).suggestions[0].type;
    expect(type('2. Nuori kalastaja, joka haluaa lähteä saarelta')).toBe(TYPES[1]);
    expect(type('nuori kalastaja, joka haluaa lähteä saarelta')).toBe(TYPES[1]);
    expect(type('Vanha apteekkari')).toBe(TYPES[0]);
    expect(type('Hahmotyyppi 1')).toBe(TYPES[0]);
    expect(type('Saaren pappi')).toBe('Saaren pappi');
    // A number outside the list is no type of it
    expect(type('7')).toBe('7');
  });

  test('without TYYPPI lines a field the open suggestion has already opens the next; labels in any case', () => {
    const text = 'arkkityyppi: Viisas\nesikuvat: A, B\n\n**Arkkityyppi:** Etsijä\nTehtävä: Kysyy.';
    const got = parseCastAnswer(text, TYPES);
    expect(got.suggestions.map(s => [s.type, s.archetypeFamily])).toEqual([['', 'Viisas'], ['', 'Etsijä']]);
    expect(got.suggestions[1].functionInStory).toBe('Kysyy.');
  });

  test('prose around the lines, English labels, a value over two lines', () => {
    const text = `Tässä ehdotukseni:\n\nTYPE: 1\nARCHETYPE: The Keeper\nFLAWS: Bitterness\nand silence.\n\nHope this helps!`;
    expect(parseCastAnswer(text, TYPES).suggestions).toEqual([
      { type: TYPES[0], archetypeFamily: 'The Keeper', examples: [], functionInStory: '', balances: '', flaws: 'Bitterness and silence.' }
    ]);
  });

  // Conformance review C-05
  test('a line after a value of one sentence that has ended is no part of it; a sentence cut by a line break goes on', () => {
    const got = parseCastAnswer('TYYPPI: 1\nARKKITYYPPI: x\nTEHTÄVÄ: Hän kantaa tarinan\nloppuun asti.\nHUOMIO: Liian vähän naisia.\nToivottavasti tästä on apua!', TYPES);
    expect(got.suggestions[0].functionInStory).toBe('Hän kantaa tarinan loppuun asti.');
    expect(got.warnings).toEqual(['Liian vähän naisia.']);
    expect(parseQuestionsAnswer('AIHE: varjo\nKYSYMYS: Mitä hän salaa?\nKerro, jos haluat lisää.').questions)
      .toEqual([{ id: 1, category: 'shadow', question: 'Mitä hän salaa?' }]);
    // A value of sentences (the background) takes the next line as before
    const { data } = parseProfileAnswer(PROFILE_TEXT.replace(/^TAUSTA: (.*)$/m, 'TAUSTA: $1\nToinen virke.'));
    expect(data.background.endsWith('Toinen virke.')).toBe(true);
  });

  // P11 follow-up 3, fix round 1: the real model, asked to answer an English project in English, translated every label
  test('the English labels of a real answer: MODELS, TASK, COUNTERWEIGHT, WEAKNESSES, RIVALRY, NOTICE', () => {
    const text = [
      'TYPE: 1', 'ARCHETYPE: Threshold Guardian', 'MODELS: Charon of Greek myth, Tove Jansson',
      'TASK: He controls access to the truth of the drowning night.', 'COUNTERWEIGHT: The reporter\'s stubbornness forces him to speak.',
      'WEAKNESSES: He mistakes his own guilt for loyalty to the dead.', '',
      'TYPE: 2', 'ARCHETYPE: Seeker', 'MODELS: Nellie Bly, Martha Gellhorn', 'ROLE IN THE STORY: She uncovers the village\'s secret.',
      'COUNTERBALANCE: The ferryman\'s slow revelations.', 'FLAW: She pushes too hard.', '',
      'RIVALRY: He wants the past buried, she wants it in print.', '', 'NOTICE: The cast lacks a villager who gains from the silence.'
    ].join('\n');
    expect(parseCastAnswer(text, TYPES)).toEqual({
      suggestions: [
        { type: TYPES[0], archetypeFamily: 'Threshold Guardian', examples: ['Charon of Greek myth', 'Tove Jansson'], functionInStory: 'He controls access to the truth of the drowning night.', balances: 'The reporter\'s stubbornness forces him to speak.', flaws: 'He mistakes his own guilt for loyalty to the dead.' },
        { type: TYPES[1], archetypeFamily: 'Seeker', examples: ['Nellie Bly', 'Martha Gellhorn'], functionInStory: 'She uncovers the village\'s secret.', balances: 'The ferryman\'s slow revelations.', flaws: 'She pushes too hard.' }
      ],
      dynamics: { conflicts: ['He wants the past buried, she wants it in print.'], triangles: [] },
      warnings: ['The cast lacks a villager who gains from the silence.'],
      format: 'ok'
    });
  });

  test('a suggestion with nothing but its type is no suggestion; an answer without one is unparsed; empty is empty', () => {
    expect(parseCastAnswer('TYYPPI: 1\n\nTYYPPI: 2', TYPES)).toMatchObject({ suggestions: [], format: 'unparsed' });
    expect(parseCastAnswer('HUOMIO: Hahmoja on vähän.', TYPES)).toMatchObject({ suggestions: [], warnings: ['Hahmoja on vähän.'], format: 'unparsed' });
    expect(parseCastAnswer('', TYPES)).toMatchObject({ format: 'empty' });
    expect(parseCastAnswer(JSON.stringify({ suggestions: [{ type: 'x', archetypeFamily: 'y' }] }), TYPES)).toMatchObject({ format: 'unparsed' });
  });

  test('a cut answer keeps the suggestions that came (characterPass refuses an answer cut at its limit)', () => {
    const cut = ANSWER.split('\n').slice(0, 10).join('\n');
    const got = parseCastAnswer(cut, TYPES);
    expect(got.suggestions).toHaveLength(2);
    expect(got.suggestions[1]).toMatchObject({ type: TYPES[1], archetypeFamily: 'Etsijä', functionInStory: '' });
  });

  test('the format lines: the type by its number, no example to copy', () => {
    const lines = [...CAST_FIELDS, ...CAST_WHOLE_FIELDS].map(formatLine).join('\n');
    expect(lines).toContain('TYYPPI: hahmotyypin numero <hahmotyypit>-luettelosta');
    for (const echo of ['Sage', 'Hermit', 'Innocent', 'Crusader', 'Marcus Aurelius', 'Epictetus', 'Musashi', 'too dark', 'gender']) {
      expect([echo, lines.includes(echo)]).toEqual([echo, false]);
    }
  });
});
