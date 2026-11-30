/**
 * @jest-environment node
 */
// Suunnittele hahmot and Uusi hahmo on the request layer (src/services/ai/characterPass.js, long-manuscript stage P11,
// rebuilt in the P11 follow-up 3): the three prompts are built by the context builder (contract rule 7, the task
// profile `character`) and answered in labelled lines (rule 8, read by characterAnswer.js into the objects the JSON path
// gave). The prompts hold no example the model could copy and never the project's title as the story's theme; the
// profile sends each answer with its question (P11 app review A-06 and the P11 implementer's notes).
const fs = require('fs');
const path = require('path');
const {
  CHARACTER, CHARACTER_TEXT, GENRE_WORDS, INSTRUCTIONS, INSTRUCTIONS_EN,
  characterTask, usageInstruction, characterRequest, prepareCharacterRequest, readCharacterAnswer, incompleteReason,
  judgeCharacterAnswer, runCharacterRequest, sendCharacterRequest, stopCharacterRequest, characterNotice,
  builderResult, profileFromAnswer, markUnusableAnswer, castPlanDraft, acceptCastPlan
} = require('../../src/services/ai/characterPass');
const { buildContext, describeParts, alwaysSentWords, TASK_PROFILES } = require('../../src/services/ai/contextBuilder');
const { createAIClient } = require('../../src/services/ai/aiClient');

const APP = fs.readFileSync(path.join(__dirname, '..', '..', 'app.js'), 'utf8');
const appBody = (name) => {
  const from = APP.indexOf(`const ${name} = `);
  expect(from).toBeGreaterThan(-1);
  const next = APP.indexOf('\n  const ', from + 10);
  return APP.slice(from, next === -1 ? undefined : next);
};

const WIRE = 'Kehotteessa on tekstiä luvusta ”Varissaari”, joka on merkitty Ei tekoälylle (”– Kaksikymmentäkolme, hän sanoi.…”). Mitään ei lähetetty.';

// A book whose title the old prompt made the story's theme (P11 app review A-06), with Tarinakansio entries and a
// chapter marked Ei tekoälylle whose words must never go
const PROJECT = {
  title: 'Majakan varjo',
  language: 'fi',
  genre: 'mystery',
  brief: 'Saaren yhteisö vaikenee majakanvartijan veljen kuolemasta.',
  codex: [
    { id: 'c1', name: 'Varissaari', type: 'paikka', state: 'always', description: 'Pieni saari Ahvenanmaan pohjoispuolella.' },
    { id: 'c2', name: 'Elias Merikanto', type: 'hahmo', state: 'mentioned', aliases: ['Elias'], description: 'Majakanvartija, 67.' },
    { id: 'c3', name: 'Marketta', type: 'hahmo', state: 'mentioned', description: 'Kauppias.' },
    { id: 'c4', name: 'Lokki', type: 'esine', state: 'manual', description: 'Veneen nimi.' }
  ],
  structure: [
    { id: 'ch1', title: 'Avain', content: 'Elias avasi majakan oven. Tuuli oli kääntynyt pohjoiseen.', synopsis: 'Elias avaa majakan.' },
    { id: 'ch2', title: 'Varissaari', content: '– Kaksikymmentäkolme, hän sanoi. Salainen lause.', synopsis: 'Salaisuus paljastuu.', noAI: true }
  ]
};
const TYPES = ['Vanha majakanvartija – hiljainen mutta tarkkanäköinen', 'Nuori meribiologi, utelias mutta epäluuloinen'];
const PLAN = { type: TYPES[0], archetypeFamily: 'Viisas erakko', examples: ['Elias Lönnrot', 'Tove Jansson'], functionInStory: 'Saaren muisti.', balances: 'Meribiologi.', flaws: 'Katkeruus.' };
const QUESTIONS = [
  { id: 1, category: 'motivation', question: 'Mikä saa hänet nousemaan majakan portaat joka ilta?' },
  { id: 2, category: 'shadow', question: 'Mitä hän salaa veljensä kuolemasta?' },
  { id: 3, category: 'voice', question: 'Miten hän puhuu nuorille?' }
];
const ANSWERS = { 1: 'Lupaus veljelle, että valo palaa.', 2: 'Hän oli juovuksissa sinä yönä.', 3: '' };
const INPUTS = {
  cast: { types: TYPES, genre: 'mystery' },
  questions: { characterType: TYPES[0], realPeople: 'Elias Lönnrot + Tove Jansson', archetype: PLAN, genre: 'mystery' },
  profile: { characterType: TYPES[0], realPeople: 'Elias Lönnrot + Tove Jansson', archetype: PLAN, genre: 'mystery', questions: QUESTIONS, answers: ANSWERS }
};
const build = (kind, project = PROJECT, extra = {}) => buildContext({ task: characterTask(kind, INPUTS[kind], project && project.language), project, chapterId: null, ...extra });
const whole = (built) => [built.system, ...built.messages.map(turn => turn.content)].join('\n');

const PROFILE_ANSWER = [
  'NIMI: Elias Merikanto', 'IKÄ: 67', 'AMMATTI: majakanvartija', 'KUVAUS: Hiljainen mies.', 'TAUSTA: Jäi saarelle.', 'ULKONÄKÖ: Pitkä.',
  'AVOIMUUS: 0.4', 'TUNNOLLISUUS: 0.9', 'ULOSPÄINSUUNTAUTUNEISUUS: 0.2', 'SOVINNOLLISUUS: 0.8', 'TUNNE-ELÄMÄN EPÄVAKAUS: 0.5',
  'OIREILU: none', 'KUOLEMANPELKO: 0.3', 'SELVIYTYMISKEINO: denial', 'TRAUMA: none', 'YDINUSKOMUKSET: Meri ottaa; Valo palaa',
  'ARVOT: uskollisuus, työ', 'MAAILMANKUVA: pessimistic', 'MINÄTILA VANHEMPI: 0.3', 'MINÄTILA AIKUINEN: 0.5', 'MINÄTILA LAPSI: 0.2',
  'HALLITSEVA MINÄTILA: adult', 'DRAAMAKOLMIO: none', 'VIESTINTÄTYYLI: passive', 'KIINTYMYSSUHDE: avoidant', 'ARKKITYYPPI: sage',
  'TOISSIJAISET ARKKITYYPIT: mentor', 'SANKARIN MATKA: refusal', 'MATKAN EDISTYMINEN: 0.2', 'SYMBOLIT: valo, sumu',
  'TUKAHDUTETUT PIIRTEET: viha', 'PROJEKTIOT: huolettomuus', 'MBTI: ISTJ', 'ENNEAGRAMMI: 6w5', 'PIIRTEET: tarkka, lojaali',
  'SALAA: Juopumuksen.', 'PELKO: Valon sammuminen.', 'SALAINEN TOIVE: Lähteä.', 'PUHETYYLI: Lyhyesti.',
  'REPLIIKKI: Meri ei odota.', 'REPLIIKKI: Mene kotiin.', 'REPLIIKKI: Valo palaa.',
  'ALKUTILA: Eristäytynyt.', 'KÄÄNNE: Hylky löytyy.', 'LOPPUTILA: Kertoo totuuden.', 'MUUTOS: positive'
].join('\n');

// ---------------------------------------------------------------------------
// The prompts, built by the context builder
// ---------------------------------------------------------------------------

describe('the three prompts are built by the context builder (rule 7)', () => {
  test('the task profile `character`: a task of the whole book, the book\'s core, Tarinakansio and the names', () => {
    expect(TASK_PROFILES.character).toMatchObject({ bookLevel: true, parts: ['brief', 'codexAlways', 'codexMentioned', 'names'], payloadTag: 'hahmo' });
    for (const kind of ['cast', 'questions', 'profile']) {
      const built = build(kind);
      expect([kind, built.blocked, built.overBudget]).toEqual([kind, null, false]);
      expect(built.system.split('\n').slice(0, 2)).toEqual([TASK_PROFILES.character.role, 'Kirjoita ja vastaa suomeksi.']);
      expect(built.system).toContain('<kirjan_ydin>\nSaaren yhteisö vaikenee majakanvartijan veljen kuolemasta.\n</kirjan_ydin>');
      expect(built.system).toContain('<tarinakansio>\nVarissaari (paikka): Pieni saari Ahvenanmaan pohjoispuolella.\n</tarinakansio>');
      expect(built.messages).toHaveLength(1);
      expect(built.messages[0].content).toMatch(new RegExp(`<ohje>\\n${INSTRUCTIONS[kind].replace(/[.?]/g, '\\$&')}\\n</ohje>$`));
    }
  });

  test('the language rule is the project\'s, the rule every feature sends: English for an English project', () => {
    const english = { ...PROJECT, language: 'en' };
    for (const kind of ['cast', 'questions', 'profile']) {
      expect(build(kind, english).system.split('\n')[1]).toBe('Write and answer in English.');
      expect(build(kind, { ...PROJECT, language: undefined }).system.split('\n')[1]).toBe('Kirjoita ja vastaa suomeksi.');
    }
  });

  // P11 follow-up 3, app review A-01: in an English project the real model answered in Finnish, for every line of the
  // request but the language rule was Finnish
  test('an English project: the payload\'s words and the instruction in English, and the last rule names the language', () => {
    const english = { ...PROJECT, language: 'en' };
    for (const kind of ['cast', 'questions', 'profile']) {
      const built = build(kind, english);
      const rules = characterTask(kind, INPUTS[kind], 'en').rules;
      expect(rules[rules.length - 1]).toMatch(/^- Write every (?:value|question|free-text value) in English, the language of this book, even where these rules, the descriptions of the format or the material are in Finnish\. Do not translate the line labels \([A-ZÅÄÖ ]+, [A-ZÅÄÖ ]+ and the others\): write them in Finnish exactly as in the format(?:, and the codes of the lists exactly as listed)?\.$/);
      expect(built.system).toContain(rules[rules.length - 1]);
      // The request ends with the instruction, in English
      expect(built.messages[0].content.endsWith(`<ohje>\n${INSTRUCTIONS_EN[kind]}\n</ohje>`)).toBe(true);
      expect(INSTRUCTIONS_EN[kind]).toMatch(/in English, every line label in Finnish exactly as in the format\.$/);
      // No line is named by an English word of its own: a real answer took such words for its labels (fix round 1)
      expect(INSTRUCTIONS_EN[kind]).not.toMatch(/\b(?:models?|counterweight|weakness(?:es)?|archetype|role|flaws?|topic|motivation)\b/i);
      // A Finnish project has none of it: byte for byte the rules and the instruction it had
      const finnish = characterTask(kind, INPUTS[kind], 'fi');
      expect(finnish.rules.some(rule => /English/.test(rule))).toBe(false);
      expect(finnish.instruction).toBe(INSTRUCTIONS[kind]);
      expect(characterTask(kind, INPUTS[kind])).toEqual(finnish);
      expect(characterTask(kind, INPUTS[kind], '')).toEqual(finnish);
    }
    expect(characterTask('profile', INPUTS.profile, 'en').rules.slice(-1)[0]).toContain('(NIMI, IKÄ and the others): write them in Finnish exactly as in the format, and the codes of the lists exactly as listed.');
    expect(characterTask('questions', INPUTS.questions, 'en').rules.slice(-1)[0]).toMatch(/^- Write every question in English.*\(AIHE, KYSYMYS and the others\)/);
    expect(characterTask('cast', INPUTS.cast, 'en').rules.slice(-1)[0]).toContain('(TYYPPI, ARKKITYYPPI and the others)');
    // Another language than these two: the rule in Finnish, with the language's code
    expect(characterTask('cast', INPUTS.cast, 'sv').rules.slice(-1)[0]).toBe('- Kirjoita jokainen arvo kirjan kielellä (sv), myös kun nämä säännöt, muodon kuvaukset tai aineisto ovat suomeksi. Älä käännä rivien nimiä (TYYPPI, ARKKITYYPPI ja muut): kirjoita ne juuri niin kuin ne ovat muodossa.');
    expect(characterTask('cast', INPUTS.cast, 'sv').instruction).toBe(`${INSTRUCTIONS.cast} Kirjoita arvot kirjan kielellä (sv).`);
  });

  test('an English project: no Finnish word of the app\'s own in the payload', () => {
    expect(characterTask('cast', INPUTS.cast, 'en').payload).toBe(`Genre: mystery\n\n1. ${TYPES[0]}\n2. ${TYPES[1]}`);
    expect(characterTask('questions', INPUTS.questions, 'en').payload).toBe([
      'Genre: mystery',
      `Character type: ${TYPES[0]}`,
      'What the cast plan suggested for this character type:',
      '- suggested archetype: Viisas erakko',
      '- models: Elias Lönnrot, Tove Jansson',
      '- role in the story: Saaren muisti.',
      '- counterweight: Meribiologi.',
      '- weaknesses: Katkeruus.',
      'Models the author chose: Elias Lönnrot + Tove Jansson'
    ].join('\n'));
    const profile = characterTask('profile', INPUTS.profile, 'en').payload;
    expect(profile).toContain([
      "The author's answers to the clarifying questions:",
      '',
      'Question (motivation): Mikä saa hänet nousemaan majakan portaat joka ilta?',
      'Answer: Lupaus veljelle, että valo palaa.',
      '',
      'Question (shadow): Mitä hän salaa veljensä kuolemasta?',
      'Answer: Hän oli juovuksissa sinä yönä.'
    ].join('\n'));
    for (const word of ['Kirjan laji', 'Hahmotyyppi', 'Hahmosuunnitelman', 'arkkityyppi:', 'esikuvia', 'Kirjailijan', 'Kysymys', 'Vastaus', 'dekkari']) {
      expect([word, profile.includes(word)]).toEqual([word, false]);
    }
    expect(characterTask('cast', { types: ['Mother'], genre: 'scifi' }, 'en').payload).toBe('Genre: science fiction\n\n1. Mother');
    // The plan's words are no label the questions' or the profile's answer is read by (an echo of them reads as nothing)
    const { parseProfileAnswer, parseQuestionsAnswer } = require('../../src/services/ai/characterAnswer');
    const plan = characterTask('questions', INPUTS.questions, 'en').payload.split('\n').slice(2).join('\n');
    expect(parseProfileAnswer(plan).format).toBe('unparsed');
    expect(parseQuestionsAnswer(plan).format).toBe('unparsed');
  });

  test('the request and Mitä malli näkee build the same English request from the project', () => {
    const english = { ...PROJECT, language: 'en' };
    const calls = [];
    const fake = (args) => { calls.push(args); return buildContext(args); };
    const got = prepareCharacterRequest('profile', INPUTS.profile, { project: english, build: fake });
    expect(got.ok).toBe(true);
    expect(calls[0].task).toEqual(characterTask('profile', INPUTS.profile, 'en'));
    const row = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'components', 'CharacterContextRow.js'), 'utf8');
    expect(row).toContain('const task = characterTask(kind, input, project ? project.language : undefined);');
  });

  test('Tarinakansio: an entry the typed text names goes in the user message; one added by hand is the author\'s', () => {
    const built = build('questions');
    expect(built.messages[0].content).toContain('<tarinakansio_mainitut>\nElias Merikanto (hahmo): Majakanvartija, 67.\n</tarinakansio_mainitut>');
    expect(built.messages[0].content).not.toContain('Marketta');
    expect(built.system).toContain('Erisnimet ja termit kirjoitetaan näin: Varissaari, Elias Merikanto');
    const added = build('questions', PROJECT, { include: ['codex:c4'] });
    expect(added.messages[0].content).toContain('Lokki (esine): Veneen nimi.');
    // Switched off in Mitä malli näkee: not sent
    const off = build('questions', PROJECT, { exclude: ['codexAlways', 'codex:c2'] });
    expect(whole(off)).not.toContain('Pieni saari');
    expect(whole(off)).not.toContain('Majakanvartija, 67.');
  });

  test('no chapter is read: not its text, not its summary, not one marked Ei tekoälylle, whatever is open', () => {
    for (const kind of ['cast', 'questions', 'profile']) {
      for (const chapterId of [null, 'ch1', 'ch2']) {
        const built = build(kind, PROJECT, { chapterId });
        expect([kind, chapterId, built.blocked]).toEqual([kind, chapterId, null]);
        const text = whole(built);
        for (const words of ['Elias avasi majakan oven', 'Kaksikymmentäkolme', 'Salainen lause', 'Elias avaa majakan', 'Salaisuus paljastuu']) {
          expect([kind, chapterId, words, text.includes(words)]).toEqual([kind, chapterId, words, false]);
        }
        expect(built.parts.map(part => part.id).filter(id => ['before', 'after', 'summaries', 'chapterSummary', 'ledger', 'ledgerState', 'ledgerOpen'].includes(id))).toEqual([]);
      }
    }
    // Even a task that asks for a chapter's parts gets none of them
    const greedy = buildContext({ task: { ...characterTask('cast', INPUTS.cast), parts: ['before', 'summaries', 'ledgerOpen', 'brief'] }, project: PROJECT, chapterId: 'ch1' });
    expect(greedy.parts.map(part => part.id)).toEqual(['task', 'brief', 'payload', 'instruction']);
    expect(buildContext({ task: characterTask('cast', INPUTS.cast), project: null })).toMatchObject({ blocked: 'no-project' });
  });

  test('the project\'s title is not sent as the story\'s theme, nor at all (P11 app review A-06)', () => {
    for (const kind of ['cast', 'questions', 'profile']) {
      const text = whole(build(kind));
      expect([kind, text.includes('Majakan varjo')]).toEqual([kind, false]);
      expect(text).not.toMatch(/theme|teema/i);
    }
    // Without a brief nothing stands in for a theme
    const bare = whole(build('profile', { ...PROJECT, brief: '' }));
    expect(bare).not.toContain('<kirjan_ydin>\n');
    expect(bare).not.toContain('Majakan varjo');
  });

  test('the prompts hold no example the model could copy as its answer (P11 app review A-06)', () => {
    const OLD_EXAMPLES = [
      'The Sage/Hermit', 'Sage/Hermit', 'The Innocent/Crusader', 'Innocent/Crusader', 'Marcus Aurelius', 'Epictetus',
      'Miyamoto Musashi', 'Mentor who teaches through detachment', 'Young idealist', 'Emotional unavailability',
      "What is this character's deepest fear", 'Character Name', 'I am capable', 'People are trustworthy', 'Example line',
      'too dark', 'missing gender balance', 'analytical', 'INTJ', '5w4', 'sword', 'Starting state', 'Brief description',
      // A filled-in example of the new format would be as bad: no line of the rules carries a value of its own
      'Esim.', 'esimerkiksi'
    ];
    for (const kind of ['cast', 'questions', 'profile']) {
      const rules = characterTask(kind, INPUTS[kind]).rules.join('\n');
      for (const echo of OLD_EXAMPLES) expect([kind, echo, rules.includes(echo)]).toEqual([kind, echo, false]);
      // Every format line describes its value in words or lists the codes; none gives a value of its own (a name, a
      // capitalised word, a quoted phrase)
      const formats = rules.split('\n').filter(row => /^[A-ZÅÄÖ][A-ZÅÄÖ -]+: /.test(row));
      expect(formats.length).toBeGreaterThan(1);
      for (const line of formats) expect([kind, line, /^[A-ZÅÄÖ][A-ZÅÄÖ -]+: [a-zåäö]/.test(line) && !/["”“]/.test(line)]).toEqual([kind, line, true]);
    }
  });

  test('the archetypes of the cast plan are asked in the project\'s language: the rules name no archetype in English', () => {
    const rules = characterTask('cast', INPUTS.cast).rules.join('\n');
    expect(rules).toContain('ARKKITYYPPI: arkkityyppien perhe, johon hahmo kuuluu, yhdellä tai kahdella sanalla');
    expect(rules).not.toMatch(/\b(?:The|Sage|Hermit|Hero|Mentor|Innocent|Explorer)\b/);
    // The profile's archetype is a code of the app's list, shown in Finnish by the Hahmot window
    expect(characterTask('profile', INPUTS.profile).rules.join('\n')).toContain('ARKKITYYPPI: hero, mentor, threshold_guardian');
  });
});

describe('the payloads: what the author typed', () => {
  test('Suunnittele hahmot: the genre, then the typed types numbered as TYYPPI names them', () => {
    const task = characterTask('cast', INPUTS.cast);
    expect(task).toMatchObject({ id: 'character', payloadTag: 'hahmotyypit', payloadLabel: 'hahmotyypit', instructionLabel: 'tehtävä', answerTokens: 8000 });
    expect(task.payload).toBe(`Kirjan laji: dekkari\n\n1. ${TYPES[0]}\n2. ${TYPES[1]}`);
    expect(characterTask('cast', { types: ['Äiti'] }).payload).toBe('1. Äiti');
    expect(characterTask('cast', { types: ['Äiti'], genre: 'tuntematon' }).payload).toBe('Kirjan laji: tuntematon\n\n1. Äiti');
    expect(Object.keys(GENRE_WORDS)).toEqual(['fiction', 'fantasy', 'scifi', 'mystery', 'thriller', 'romance', 'horror', 'literary', 'nonfiction']);
  });

  // Conformance review C-11: the payload's words are the menu's without its glosses (`Kaunokirjallisuus (yleinen)`), so
  // the two tables stay apart; a genre added to one is added to the other
  test('GENRE_WORDS has a word for every genre of Projektin asetukset, and the menu one for every word', () => {
    const source = APP;
    const block = /\n  genre: \{([^}]*)\}/.exec(source);
    expect(block).not.toBeNull();
    const menuKeys = Array.from(block[1].matchAll(/(\w+):\s*'/g), match => match[1]);
    expect(menuKeys).toEqual(Object.keys(GENRE_WORDS));
  });

  // App review A-05: an entry added by hand through Muuta is sent in its own tag, and the rules name it
  test('the rules name all three Tarinakansio tags', () => {
    for (const kind of ['cast', 'questions', 'profile']) {
      const rules = characterTask(kind, INPUTS[kind]).rules.join('\n');
      for (const tag of ['<tarinakansio>', '<tarinakansio_mainitut>', '<tarinakansio_lisatyt>']) expect(rules).toContain(tag);
    }
  });

  test('the questions: the type, what the plan suggested for it, the models the author chose', () => {
    expect(characterTask('questions', INPUTS.questions).payload).toBe([
      'Kirjan laji: dekkari',
      `Hahmotyyppi: ${TYPES[0]}`,
      'Hahmosuunnitelman ehdotus tälle hahmotyypille:',
      '- arkkityyppi: Viisas erakko',
      '- esikuvia: Elias Lönnrot, Tove Jansson',
      '- tehtävä tarinassa: Saaren muisti.',
      '- vastapaino: Meribiologi.',
      '- heikkoudet: Katkeruus.',
      'Kirjailijan valitsemat esikuvat: Elias Lönnrot + Tove Jansson'
    ].join('\n'));
    // A type the plan gave nothing for: no empty lines of the plan
    expect(characterTask('questions', { characterType: 'Äiti', realPeople: 'Märta Tikkanen', archetype: { examples: 'Linna' } }).payload)
      .toBe('Hahmotyyppi: Äiti\nKirjailijan valitsemat esikuvat: Märta Tikkanen');
  });

  test('the profile sends each answer with its question; a question left unanswered is not sent', () => {
    const payload = characterTask('profile', INPUTS.profile).payload;
    expect(payload).toContain([
      'Kirjailijan vastaukset tarkentaviin kysymyksiin:',
      '',
      'Kysymys (motivaatio): Mikä saa hänet nousemaan majakan portaat joka ilta?',
      'Vastaus: Lupaus veljelle, että valo palaa.',
      '',
      'Kysymys (varjo): Mitä hän salaa veljensä kuolemasta?',
      'Vastaus: Hän oli juovuksissa sinä yönä.'
    ].join('\n'));
    expect(payload).not.toContain('Miten hän puhuu nuorille?');
    expect(payload).not.toMatch(/^Q: /m);
    // No answers at all: the type and its plan only
    expect(characterTask('profile', { ...INPUTS.profile, answers: {} }).payload).toBe(characterTask('questions', INPUTS.questions).payload);
    expect(characterTask('profile', INPUTS.profile).payloadLabel).toBe('hahmon tiedot ja vastaukset');
  });

  test('the usage row\'s instruction is what the author typed', () => {
    expect(usageInstruction('cast', INPUTS.cast)).toBe(TYPES.join(' · '));
    expect(usageInstruction('questions', INPUTS.questions)).toBe(`${TYPES[0]}: Elias Lönnrot + Tove Jansson`);
    expect(() => characterTask('voice', {})).toThrow();
  });

  test('Mitä malli näkee names the parts as for any other request; its note names only what this task can carry', () => {
    expect(describeParts(build('profile')).line).toMatch(/^Lähetetään: hahmon tiedot ja vastaukset \d+ · käsikirjoituksen ydin \d+ · Tarinakansio \d+ · erisnimet \d+ · tehtävä \d+$/);
    expect(build('cast').bookLevel).toBe(true);
    expect(buildContext({ task: 'edit', project: PROJECT, chapterId: 'ch1' }).bookLevel).toBeUndefined();
    const row = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'components', 'ContextRow.js'), 'utf8');
    expect(row).toContain("const BOOK_ORDER_NOTE = 'Jos tila loppuu, osat jätetään pois tässä järjestyksessä: mainitut kohteet, aina mukana olevat kohteet, käsin lisätyt kohteet, erisnimet, käsikirjoituksen ydin.';");
    expect(row).toContain('if (built && built.bookLevel === true) return bookOrderNote(built);');
    expect(row).toMatch(/const bookOrderNote = \(built\) => \{\s*const always = alwaysSentWords\(built\);\s*return always \? `\$\{BOOK_ORDER_NOTE\} \$\{alone\(always\)\} lähetetään aina\.` : BOOK_ORDER_NOTE;/);
  });

  // P11 follow-up 3, conformance review C-03: Suunnittele hahmot's note named `Hahmon tiedot`, a part its list does not have
  test('the note says what each of the three always sends by the names its own list shows', () => {
    expect(alwaysSentWords(build('cast'))).toBe('hahmotyypit ja tehtävä');
    expect(alwaysSentWords(build('questions'))).toBe('hahmon tiedot ja tehtävä');
    expect(alwaysSentWords(build('profile'))).toBe('hahmon tiedot, vastaukset ja tehtävä');
    // The names are the list's own: each is a part's label in the build
    for (const kind of ['cast', 'questions', 'profile']) {
      const labels = build(kind).parts.map(part => part.label);
      expect(labels).toContain(characterTask(kind, INPUTS[kind]).payloadLabel);
      expect(labels).toContain('tehtävä');
    }
    expect(alwaysSentWords(build('cast', { ...PROJECT, language: 'en' }))).toBe('hahmotyypit ja tehtävä');
    expect(alwaysSentWords(null)).toBe('');
    expect(alwaysSentWords({ parts: [{ id: 'payload', label: 'valinta' }] })).toBe('valinta');
  });
});

// ---------------------------------------------------------------------------
// The request
// ---------------------------------------------------------------------------

describe('characterRequest and prepareCharacterRequest: one request of the request layer', () => {
  test('role analysis, thinking off, the answer room of 8 000, the built system text and message, the usage row', () => {
    const built = build('cast');
    expect(characterRequest('cast', built, 'Äiti')).toEqual({
      role: 'analysis',
      system: built.system,
      messages: built.messages,
      maxTokens: 8000,
      temperature: 0.7,
      thinking: 'off',
      meta: { action: 'cast-plan', actionLabel: 'Suunnittele hahmot', instruction: 'Äiti' }
    });
    expect(characterRequest('questions', {}).meta).toEqual({ action: 'character-questions', actionLabel: 'Uusi hahmo: kysymykset', instruction: '' });
    expect(characterRequest('profile', built, 'x').meta.actionLabel).toBe('Uusi hahmo: profiili');
    expect(() => characterRequest('voice', built)).toThrow();
  });

  test('the build gets the task, no chapter, the role and the choices of the dialog\'s row', () => {
    const calls = [];
    const fake = (args) => { calls.push(args); return buildContext(args); };
    const got = prepareCharacterRequest('questions', INPUTS.questions, { project: PROJECT, build: fake, choices: { exclude: ['brief'], include: ['codex:c4'] } });
    expect(got.ok).toBe(true);
    expect(calls[0]).toMatchObject({ chapterId: null, text: '', role: 'analysis', answerTokens: 8000, exclude: ['brief'], include: ['codex:c4'] });
    expect(calls[0].task.id).toBe('character');
    expect(got.options.system).not.toContain('<kirjan_ydin>\n');
    expect(got.options.messages[0].content).toContain('Lokki (esine)');
    expect(got.options.meta.instruction).toBe(`${TYPES[0]}: Elias Lönnrot + Tove Jansson`);
    // Without choices the remembered parts of the task decide (exclude undefined for the context session)
    prepareCharacterRequest('cast', INPUTS.cast, { project: PROJECT, build: fake });
    expect(calls[1]).toMatchObject({ exclude: undefined, include: [] });
  });

  test('a build that does not fit, has nothing to send or throws is a reason, and nothing is sent', () => {
    expect(prepareCharacterRequest('cast', INPUTS.cast, { project: PROJECT, build: () => ({ overBudget: true, messages: [{}] }) }))
      .toEqual({ ok: false, reason: CHARACTER_TEXT.overBudget });
    expect(prepareCharacterRequest('cast', INPUTS.cast, { project: PROJECT, build: () => ({ blocked: 'empty', messages: [] }) }))
      .toEqual({ ok: false, reason: CHARACTER_TEXT.nothing });
    expect(prepareCharacterRequest('cast', INPUTS.cast, { project: PROJECT, build: () => { throw new Error('rikki'); } }))
      .toEqual({ ok: false, reason: 'rikki' });
  });

  test('through the real client: the role\'s model, the answer room plus the headroom, thinking off, one usage row', async () => {
    const requests = [];
    const rows = [];
    const bridge = {
      aiGetProvider: async () => ({ success: true, provider: 'cherry', model: 'c91f:oletus', roles: { analysis: 'c91f:analyysi' }, defaults: { headroom: { cherry: 2000 } } }),
      aiRequest: async (request) => {
        requests.push(request);
        return { ok: true, text: 'TYYPPI: 1\nARKKITYYPPI: Viisas erakko\nESIKUVAT: Elias Lönnrot\n\nHUOMIO: Liian synkkä yhdistelmä.', stopReason: 'end_turn', usage: { inputTokens: 600, outputTokens: 80 }, model: 'c91f:analyysi', provider: 'cherry' };
      }
    };
    const client = createAIClient({ bridge, settings: null });
    client.setUsageSink((row) => rows.push(row));
    const outcome = await sendCharacterRequest(client, 'cast', INPUTS.cast, { project: PROJECT, build: buildContext });
    expect(outcome).toMatchObject({ ok: true, data: { warnings: ['Liian synkkä yhdistelmä.'], suggestions: [{ type: TYPES[0], archetypeFamily: 'Viisas erakko', examples: ['Elias Lönnrot'] }] } });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ model: 'c91f:analyysi', maxTokens: 10000, thinking: 'off', temperature: 0.7 });
    expect(requests[0].system).toMatch(/^Olet hahmopsykologi\./);
    expect(requests[0].messages[0].content).toContain(`<hahmotyypit>\nKirjan laji: dekkari\n\n1. ${TYPES[0]}`);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: 'cast-plan', actionLabel: 'Suunnittele hahmot', instruction: TYPES.join(' · '), role: 'analysis', outcome: 'ok', model: 'c91f:analyysi' });
  });

  test('a client that throws when asked still gives an outcome, never a rejection', async () => {
    const options = characterRequest('questions', build('questions'));
    const broken = { request: () => { throw new Error('rikki'); } };
    await expect(runCharacterRequest(broken, 'questions', options)).resolves.toEqual({ ok: false, reason: 'rikki' });
    const rejecting = { request: () => ({ result: Promise.reject(new Error('yhteys katkesi.')) }) };
    await expect(runCharacterRequest(rejecting, 'questions', options)).resolves.toEqual({ ok: false, reason: 'yhteys katkesi' });
  });
});

// P11 app review A-01: Peruuta of the dialog did not stop its request (the gateway wrote the whole answer, the usage
// row said valmis). The holder keeps the running request's handle, and stopCharacterRequest cancels it.
describe('Peruuta stops the request: the holder and stopCharacterRequest', () => {
  const QUESTION_ANSWER = 'AIHE: varjo\nKYSYMYS: Mitä hän salaa?';

  test('the holder has the handle while the request runs and is emptied when its answer is in', async () => {
    let answer;
    const handle = { id: 'r1', cancel: jest.fn(), result: new Promise((resolve) => { answer = resolve; }) };
    const holder = { current: null };
    const pending = runCharacterRequest({ request: () => handle }, 'questions', {}, { holder });
    expect(holder.current).toBe(handle);
    answer({ ok: true, text: QUESTION_ANSWER, stopReason: 'end_turn' });
    await expect(pending).resolves.toMatchObject({ ok: true, data: { questions: [{ id: 1, category: 'shadow', question: 'Mitä hän salaa?' }] } });
    expect(holder.current).toBeNull();
    expect(stopCharacterRequest(holder)).toBe(false);
    expect(handle.cancel).not.toHaveBeenCalled();
  });

  test('a stop cancels the running request through its handle; its answer comes back as stopped', async () => {
    let answer;
    const handle = { id: 'r2', result: new Promise((resolve) => { answer = resolve; }) };
    handle.cancel = jest.fn(() => answer({ ok: true, cancelled: true, stopReason: 'cancelled', text: '' }));
    const holder = { current: null };
    const pending = runCharacterRequest({ request: () => handle }, 'cast', {}, { holder });
    expect(stopCharacterRequest(holder)).toBe(true);
    expect(handle.cancel).toHaveBeenCalledTimes(1);
    expect(holder.current).toBeNull();
    await expect(pending).resolves.toEqual({ ok: false, asIs: { kind: 'info', text: 'Pyyntö pysäytettiin.' } });
  });

  test('a holder of a later request is not emptied by an earlier answer; no holder, or a bad one, is no matter', async () => {
    let first;
    const one = { cancel: jest.fn(), result: new Promise((resolve) => { first = resolve; }) };
    const two = { cancel: jest.fn(), result: new Promise(() => {}) };
    const handles = [one, two];
    const ai = { request: () => handles.shift() };
    const holder = { current: null };
    const earlier = runCharacterRequest(ai, 'questions', {}, { holder });
    runCharacterRequest(ai, 'profile', {}, { holder });
    expect(holder.current).toBe(two);
    first({ ok: true, text: QUESTION_ANSWER });
    await earlier;
    expect(holder.current).toBe(two);
    await expect(runCharacterRequest({ request: () => ({ result: Promise.resolve({ ok: true, text: QUESTION_ANSWER }) }) }, 'questions', {})).resolves.toMatchObject({ ok: true });
    expect(stopCharacterRequest(null)).toBe(false);
    expect(stopCharacterRequest({ current: { id: 'x' } })).toBe(false);
  });

  test('through the real client: the stop reaches main as ai:cancel and the usage row says pysäytetty', async () => {
    const cancels = [];
    const rows = [];
    let reply;
    const bridge = {
      aiGetProvider: async () => ({ success: true, provider: 'cherry', model: 'c91f:oletus', roles: {}, defaults: { headroom: { cherry: 2000 } } }),
      aiRequest: (request) => new Promise((resolve) => { reply = () => resolve({ ok: true, text: '', stopReason: 'cancelled', usage: null, model: request.model, provider: 'cherry' }); }),
      aiCancel: async (id) => { cancels.push(id); if (reply) reply(); return { ok: true, found: true }; }
    };
    const client = createAIClient({ bridge, settings: null });
    client.setUsageSink((row) => rows.push(row));
    const holder = { current: null };
    const pending = sendCharacterRequest(client, 'cast', INPUTS.cast, { project: PROJECT, build: buildContext, holder });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(stopCharacterRequest(holder)).toBe(true);
    await expect(pending).resolves.toEqual({ ok: false, asIs: { kind: 'info', text: 'Pyyntö pysäytettiin.' } });
    expect(cancels).toHaveLength(1);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: 'cast-plan', outcome: 'cancelled' });
  });
});

// ---------------------------------------------------------------------------
// The answer
// ---------------------------------------------------------------------------

describe('judgeCharacterAnswer: the labelled lines, or why not', () => {
  test('an answer that can be read is its object, as the JSON path gave it', () => {
    expect(judgeCharacterAnswer('questions', { ok: true, text: 'AIHE: ääni\nKYSYMYS: Miten hän kiroilee?', stopReason: 'end_turn', logMeta: { requestLogId: 'r1' } }))
      .toEqual({ ok: true, data: { questions: [{ id: 1, category: 'voice', question: 'Miten hän kiroilee?' }] }, logMeta: { requestLogId: 'r1' } });
    const profile = judgeCharacterAnswer('profile', { ok: true, text: PROFILE_ANSWER, stopReason: 'end_turn' });
    expect(profile.ok).toBe(true);
    expect(profile.data).toMatchObject({ name: 'Elias Merikanto', age: 67, archetypal: { primaryArchetype: 'sage' }, psychological: { trauma: null } });
    const cast = judgeCharacterAnswer('cast', { ok: true, text: 'TYYPPI: 2\nARKKITYYPPI: Etsijä' }, { types: TYPES });
    expect(cast.data.suggestions[0]).toMatchObject({ type: TYPES[1], archetypeFamily: 'Etsijä' });
    expect(readCharacterAnswer('cast', 'TYYPPI: 1\nARKKITYYPPI: Etsijä', { types: TYPES }).data.suggestions[0].type).toBe(TYPES[0]);
  });

  test('refused, empty, cut at its limit, unreadable, incomplete: each its reason; what could not be used names its mark', () => {
    expect(judgeCharacterAnswer('cast', { ok: true, text: '', stopReason: 'refusal' })).toEqual({ ok: false, reason: CHARACTER_TEXT.refused });
    expect(judgeCharacterAnswer('questions', { ok: true, text: '  ', stopReason: 'end_turn' })).toEqual({ ok: false, reason: CHARACTER_TEXT.empty });
    // A cut answer is never used in part, also when the lines read: nothing half filled is shown or saved
    expect(judgeCharacterAnswer('profile', { ok: true, text: PROFILE_ANSWER, stopReason: 'max_tokens' })).toEqual({ ok: false, reason: CHARACTER_TEXT.cut, unusable: 'max_tokens' });
    expect(judgeCharacterAnswer('questions', { ok: true, text: 'Valitettavasti en osaa.', stopReason: 'end_turn' })).toEqual({ ok: false, reason: CHARACTER_TEXT.unreadable, unusable: 'unreadable' });
    expect(judgeCharacterAnswer('questions', { ok: true, text: JSON.stringify({ questions: [{ id: 1, question: 'Mitä?' }] }) })).toMatchObject({ ok: false, unusable: 'unreadable' });
    const short = PROFILE_ANSWER.split('\n').slice(0, 20).join('\n');
    expect(judgeCharacterAnswer('profile', { ok: true, text: short, stopReason: 'end_turn' }))
      .toEqual({ ok: false, reason: `${CHARACTER_TEXT.incomplete} (vuorovaikutus, arkkityyppi, MBTI ja 5 muuta)`, unusable: 'incomplete' });
    // One line missing of fifty is enough (conformance review C-01): the reason names it
    const noLooks = PROFILE_ANSWER.replace('ULKONÄKÖ: Pitkä.\n', '');
    expect(judgeCharacterAnswer('profile', { ok: true, text: noLooks, stopReason: 'end_turn' }))
      .toEqual({ ok: false, reason: `${CHARACTER_TEXT.incomplete} (ulkonäkö)`, unusable: 'incomplete' });
  });

  test('incompleteReason names the parts of the profile view the lines belong to, each once, up to four (verify N-1)', () => {
    expect(incompleteReason(['ULKONÄKÖ'])).toBe('vastauksesta puuttui osa profiilista (ulkonäkö)');
    // PROJEKTIOT and SALAA are no words the author sees: their parts are
    expect(incompleteReason(['ULKONÄKÖ', 'PROJEKTIOT'])).toBe('vastauksesta puuttui osa profiilista (ulkonäkö ja arkkityyppi)');
    expect(incompleteReason(['MBTI', 'TUNNE-ELÄMÄN EPÄVAKAUS', 'SALAA', 'PELKO'])).toBe('vastauksesta puuttui osa profiilista (MBTI, persoonallisuus ja varjo)');
    expect(incompleteReason(['NIMI', 'ARVOT', 'PELKO', 'SALAA', 'IKÄ'])).toBe('vastauksesta puuttui osa profiilista (nimi, persoonallisuus, varjo ja ikä)');
    expect(incompleteReason(['ALKUTILA', 'SALAA', 'PUHETYYLI', 'REPLIIKKI', 'ARKKITYYPPI', 'DRAAMAKOLMIO']))
      .toBe('vastauksesta puuttui osa profiilista (kehityskaari, varjo, puhetyyli ja 2 muuta)');
    expect(incompleteReason(['MINÄTILA VANHEMPI', 'OIREILU'])).toBe('vastauksesta puuttui osa profiilista (vuorovaikutus ja persoonallisuus)');
    // A label the format does not know is named as it is
    expect(incompleteReason(['OUTO RIVI'])).toBe('vastauksesta puuttui osa profiilista (outo rivi)');
    expect(incompleteReason([])).toBe(CHARACTER_TEXT.incomplete);
    expect(incompleteReason(undefined)).toBe(CHARACTER_TEXT.incomplete);
  });

  test('a stop, Tekoäly pois and the wire guard are shown as they are; any other failure is a reason', () => {
    expect(judgeCharacterAnswer('cast', { ok: true, cancelled: true, stopReason: 'cancelled', text: '' })).toEqual({ ok: false, asIs: { kind: 'info', text: 'Pyyntö pysäytettiin.' } });
    expect(judgeCharacterAnswer('cast', { ok: false, error: { code: 'ai_off', message: 'Tekoäly pois -asetus on päällä.' } })).toEqual({ ok: false, asIs: { kind: 'warning', text: 'Tekoäly pois -asetus on päällä.' } });
    expect(judgeCharacterAnswer('questions', { ok: false, error: { code: 'protected', message: WIRE } })).toEqual({ ok: false, asIs: { kind: 'error', text: WIRE } });
    expect(judgeCharacterAnswer('profile', { ok: false, error: { code: 'unreachable', message: 'Tekoälypyyntö epäonnistui: Cherry Studioon ei saada yhteyttä.' } }))
      .toEqual({ ok: false, reason: 'Cherry Studioon ei saada yhteyttä' });
    expect(judgeCharacterAnswer('cast', null)).toEqual({ ok: false, reason: 'tuntematon virhe' });
  });

  test('characterNotice: one notice in the dialog\'s words (menu spec C.10 rows 37 and 40)', () => {
    expect(characterNotice('cast', { ok: false, reason: 'Cherry Studioon ei saada yhteyttä' }))
      .toEqual({ kind: 'error', text: 'Hahmojen suunnittelu epäonnistui: Cherry Studioon ei saada yhteyttä.' });
    expect(characterNotice('questions', { ok: false, reason: CHARACTER_TEXT.unreadable }))
      .toEqual({ kind: 'error', text: 'Kysymysten laatiminen epäonnistui: tekoälyn vastausta ei voitu lukea.' });
    expect(characterNotice('profile', { ok: false, reason: CHARACTER_TEXT.unreadable }))
      .toEqual({ kind: 'error', text: 'Hahmon profiilin luonti epäonnistui: tekoälyn vastausta ei voitu lukea. Yritä uudelleen.' });
    expect(characterNotice('profile', { ok: false, reason: CHARACTER_TEXT.incomplete }))
      .toEqual({ kind: 'error', text: 'Hahmon profiilin luonti epäonnistui: vastauksesta puuttui osa profiilista. Yritä uudelleen.' });
    expect(characterNotice('profile', { ok: false, reason: incompleteReason(['ULKONÄKÖ', 'PROJEKTIOT']) }))
      .toEqual({ kind: 'error', text: 'Hahmon profiilin luonti epäonnistui: vastauksesta puuttui osa profiilista (ulkonäkö ja arkkityyppi). Yritä uudelleen.' });
    expect(characterNotice('profile', { ok: false, reason: CHARACTER_TEXT.cut }))
      .toEqual({ kind: 'error', text: 'Hahmon profiilin luonti epäonnistui: vastaus katkesi kesken, koska vastausraja täyttyi.' });
    expect(characterNotice('questions', { ok: false, reason: CHARACTER_TEXT.empty }))
      .toEqual({ kind: 'error', text: 'Kysymysten laatiminen epäonnistui: tekoäly ei antanut vastausta.' });
    expect(characterNotice('cast', { ok: false, reason: CHARACTER_TEXT.overBudget }).text).toBe('Hahmojen suunnittelu epäonnistui: pyyntö on liian pitkä valitulle mallille.');
    expect(characterNotice('cast', { reason: '' }).text).toBe('Hahmojen suunnittelu epäonnistui: tekoälyn vastausta ei voitu lukea.');
    expect(characterNotice('questions', { ok: false, asIs: { kind: 'error', text: WIRE } })).toEqual({ kind: 'error', text: WIRE });
  });
});

// The rule of the P11 follow-up 1 (contract amendment A13): an answer that came but could not be used says so on its
// usage row (aiClient.markUnusable); the request layer's own `cut` keeps its reason
describe('an answer the dialogs could not use is marked on its usage row', () => {
  const fakeAi = (text, extra = {}) => {
    const marks = [];
    return {
      marks,
      request: () => ({ result: Promise.resolve({ ok: true, text, stopReason: 'end_turn', logId: 'log-1', logMeta: { requestLogId: 'log-1', runId: null }, ...extra }), cancel: () => {} }),
      markUnusable: (result, reason) => { marks.push([result.logId || result.requestLogId, reason]); return true; }
    };
  };

  test('unreadable, incomplete and cut answers are marked with their reason; a whole one and an empty one are not', async () => {
    const unreadable = fakeAi('Tässä hahmot, joita ehdotan: Anna ja Pekka.');
    expect(await runCharacterRequest(unreadable, 'questions', {})).toEqual({ ok: false, reason: CHARACTER_TEXT.unreadable });
    expect(unreadable.marks).toEqual([['log-1', 'unreadable']]);
    const incomplete = fakeAi(PROFILE_ANSWER.split('\n').slice(0, 12).join('\n'));
    expect(await runCharacterRequest(incomplete, 'profile', {})).toEqual({ ok: false, reason: `${CHARACTER_TEXT.incomplete} (persoonallisuus, vuorovaikutus, arkkityyppi ja 6 muuta)` });
    expect(incomplete.marks).toEqual([['log-1', 'incomplete']]);
    const cut = fakeAi('AIHE: varjo\nKYSYMYS: Mitä hän salaa?\n\nAIHE: ääni\nKYSY', { stopReason: 'max_tokens' });
    expect(await runCharacterRequest(cut, 'questions', {})).toEqual({ ok: false, reason: CHARACTER_TEXT.cut });
    expect(cut.marks).toEqual([['log-1', 'max_tokens']]);
    const whole = fakeAi('AIHE: varjo\nKYSYMYS: Mitä hän salaa?');
    expect((await runCharacterRequest(whole, 'questions', {})).ok).toBe(true);
    expect(whole.marks).toEqual([]);
    // An empty answer is marked by the request layer itself (`tyhjä vastaus`)
    const empty = fakeAi('');
    expect(await runCharacterRequest(empty, 'questions', {})).toEqual({ ok: false, reason: CHARACTER_TEXT.empty });
    expect(empty.marks).toEqual([]);
  });

  test('builderResult marks an outcome without questions or without a character, with the logMeta of the outcome', () => {
    const marks = [];
    const ai = { markUnusable: (meta, reason) => { marks.push([meta.requestLogId, reason]); return true; } };
    expect(builderResult('questions', { ok: true, data: { kysymykset: [] }, logMeta: { requestLogId: 'log-7' } }, {}, ai).ok).toBe(false);
    expect(builderResult('questions', { ok: true, data: { questions: [] }, logMeta: { requestLogId: 'log-9' } }, {}, ai).ok).toBe(false);
    expect(builderResult('profile', { ok: true, data: { age: 40 }, logMeta: { requestLogId: 'log-8' } }, {}, ai).ok).toBe(false);
    expect(marks).toEqual([['log-7', 'unreadable'], ['log-9', 'unreadable'], ['log-8', 'unreadable']]);
    expect(builderResult('questions', { ok: false, reason: 'yhteys katkesi' }, {}, ai).ok).toBe(false);
    expect(marks).toHaveLength(3);
    expect(markUnusableAnswer(null, {})).toBe(false);
    expect(markUnusableAnswer({ markUnusable: () => { throw new Error('x'); } }, {})).toBe(false);
  });
});

// P11 conformance review C-02: the builder's notice was given before its caller knew whether the run was still its own.
describe('builderResult: what Uusi hahmo takes from an outcome, asked once the run is known to be its own', () => {
  const context = { characterType: TYPES[0], realPeople: 'Tove Jansson', archetype: {}, now: Date.UTC(2026, 10, 29, 12), random: () => 0.5 };

  test('the questions, or the character, of an answer that can be used', () => {
    const questions = { questions: [{ id: 1, category: 'shadow', question: 'Mitä hän salaa?' }] };
    expect(builderResult('questions', { ok: true, data: questions })).toEqual({ ok: true, value: questions });
    const judged = judgeCharacterAnswer('profile', { ok: true, text: PROFILE_ANSWER });
    const got = builderResult('profile', judged, context);
    expect(got.ok).toBe(true);
    expect(got.value).toMatchObject({ name: 'Elias Merikanto', characterType: TYPES[0], realPeopleInspiration: 'Tove Jansson' });
  });

  test('else the one notice in the dialog\'s words: a failure, a stop as it is', () => {
    expect(builderResult('profile', { ok: false, reason: CHARACTER_TEXT.cut }, context))
      .toEqual({ ok: false, notice: { kind: 'error', text: 'Hahmon profiilin luonti epäonnistui: vastaus katkesi kesken, koska vastausraja täyttyi.' } });
    expect(builderResult('questions', judgeCharacterAnswer('questions', { ok: true, cancelled: true, stopReason: 'cancelled', text: '' })))
      .toEqual({ ok: false, notice: { kind: 'info', text: 'Pyyntö pysäytettiin.' } });
    expect(builderResult('profile', { ok: true, data: { name: 'Unnamed Character' } }, context).notice.text).toMatch(/Yritä uudelleen\.$/);
    expect(builderResult('questions', null).ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// The cast plan: nothing changes before Hyväksy hahmosuunnitelma (P11 follow-up 3, app review A-02)
// ---------------------------------------------------------------------------

describe('castPlanDraft and acceptCastPlan: the suggestions wait for the author', () => {
  const ACCEPTED = {
    defined: true, characterTypes: ['Viisas vanha'], totalCharacters: 1,
    suggestedArchetypes: [{ type: 'Viisas vanha', archetypeFamily: 'viisas vanha', examples: ['Tove Jansson'], functionInStory: 'Muisti.', flaws: 'Katkeruus.' }],
    castDynamics: { conflicts: ['Vanha ja nuori.'], triangles: [] }, warnings: ['Liian vähän naisia.'], other: 'säilyy'
  };

  test('one suggestion per typed type: the same type\'s words, else the same place, else a blank', () => {
    const analysis = {
      suggestions: [
        { type: TYPES[1], archetypeFamily: 'etsijä', examples: 'Rachel Carson', functionInStory: 'Kysyy.', flaws: 'Malttamaton.' },
        { type: 'Toinen nimi', archetypeFamily: 'kapinallinen', examples: [], functionInStory: 'Kapinoi.', flaws: '' },
        { type: 'Joku muu', archetypeFamily: 'vartija', examples: [], functionInStory: 'Vartioi.', flaws: '' },
        'ei olio'
      ],
      dynamics: { conflicts: ['Vanha ja nuori.'], triangles: [] },
      warnings: ['Liian vähän naisia.', '  ', 7]
    };
    const draft = castPlanDraft([...TYPES, 'Kolmas'], analysis);
    expect(draft.characterTypes).toEqual([...TYPES, 'Kolmas']);
    expect(draft.suggestedArchetypes[1]).toMatchObject({ type: TYPES[1], archetypeFamily: 'etsijä', examples: ['Rachel Carson'] });
    // The first type has no suggestion of its own words, and the one in its place names another typed type: a blank
    expect(draft.suggestedArchetypes[0]).toEqual({ type: TYPES[0], archetypeFamily: '', examples: [], functionInStory: '', flaws: '' });
    // The third takes the one in its place, under the typed type's words
    expect(draft.suggestedArchetypes[2]).toMatchObject({ type: 'Kolmas', archetypeFamily: 'vartija' });
    expect(draft.castDynamics).toEqual({ conflicts: ['Vanha ja nuori.'], triangles: [] });
    expect(draft.warnings).toEqual(['Liian vähän naisia.']);
    expect(castPlanDraft(['A'], null)).toEqual({ characterTypes: ['A'], suggestedArchetypes: [{ type: 'A', archetypeFamily: '', examples: [], functionInStory: '', flaws: '' }], castDynamics: null, warnings: [] });
  });

  test('accepting puts the draft into the plan, defined; every other field of the plan stays', () => {
    const draft = castPlanDraft(TYPES, { suggestions: [{ type: TYPES[0], archetypeFamily: 'vartija' }, { type: TYPES[1], archetypeFamily: 'etsijä' }], warnings: [] });
    const plan = acceptCastPlan(ACCEPTED, draft);
    expect(plan).toMatchObject({ defined: true, characterTypes: TYPES, totalCharacters: 2, castDynamics: null, warnings: [], other: 'säilyy' });
    expect(plan.suggestedArchetypes.map(item => item.archetypeFamily)).toEqual(['vartija', 'etsijä']);
    expect(acceptCastPlan(undefined, draft)).toMatchObject({ defined: true, totalCharacters: 2 });
    // No draft, no change
    expect(acceptCastPlan(ACCEPTED, null)).toBe(ACCEPTED);
    // The accepted plan itself is never changed in place
    expect(ACCEPTED.suggestedArchetypes[0].archetypeFamily).toBe('viisas vanha');
  });

  test('app.js: Pyydä ehdotukset writes nothing into the project; only Hyväksy hahmosuunnitelma does', () => {
    const dialog = APP.slice(APP.indexOf("e(ErrorBoundary, { label: 'Suunnittele hahmot'"), APP.indexOf('// Character Builder Dialog'));
    const request = dialog.slice(dialog.indexOf('const requestCastSuggestions = async () => {'), dialog.indexOf('// A step form: a press on the scrim'));
    expect(request).not.toMatch(/setProject\(/);
    expect(request).toMatch(/if \(analysis\) \{\s*\/\/[^\n]*\n\s*setCastDraft\(castPlanDraft\(types, analysis\)\);\s*setCastPlanStep\(3\);/);
    // Step 3 shows the draft, never the project's plan
    expect(dialog).toContain('const plannedTypes = (castDraft && castDraft.characterTypes) || [];');
    expect(dialog).toContain('const castSuggestions = (castDraft && castDraft.suggestedArchetypes) || [];');
    expect(dialog).not.toMatch(/project\.castPlan/);
    // The one writer: Hyväksy hahmosuunnitelma
    expect(dialog.match(/setProject\(/g)).toHaveLength(1);
    expect(dialog).toMatch(/const accepted = castDraft;\s*if \(!accepted\) return;\s*setProject\(prev => \(\{ \.\.\.prev, castPlan: acceptCastPlan\(prev\.castPlan, accepted\) \}\)\);\s*setUnsavedChanges\(true\);\s*closeCastPlan\(\);\s*\}\s*\}, 'Hyväksy hahmosuunnitelma'\)/);
    // Opening and closing the dialog drop a draft that was not accepted
    expect(appBody('openCastPlan')).toContain('setCastDraft(null);');
    expect(dialog).toMatch(/const closeCastPlan = \(\) => \{[^}]*setCastDraft\(null\);\s*\};/);
    expect(dialog).not.toMatch(/sameCastType/);
  });
});

// ---------------------------------------------------------------------------
// The profile: a new character is stored as an old one was
// ---------------------------------------------------------------------------

describe('profileFromAnswer: the character the builder shows and saves, in the stored shape of the JSON path', () => {
  const context = { characterType: TYPES[0], realPeople: 'Tove Jansson', archetype: { archetypeFamily: 'Luoja' }, now: Date.UTC(2026, 10, 29, 12), random: () => 0.123456789 };
  // The keys of a character the JSON path made (Elias Merikanto of the P11 app review's copy of testikirja.faust)
  const OLD_KEYS = ['age', 'appearance', 'archetypal', 'archetype', 'background', 'characterArc', 'characterType', 'created', 'createdAt',
    'description', 'ensemble', 'id', 'name', 'occupation', 'psychological', 'psychology', 'realPeopleInspiration', 'shadow', 'transactional', 'voice'];

  test('a profile of labelled lines has the keys and layers of one the JSON path made', () => {
    const data = judgeCharacterAnswer('profile', { ok: true, text: PROFILE_ANSWER }).data;
    const character = profileFromAnswer(data, context);
    expect(Object.keys(character).sort()).toEqual(OLD_KEYS);
    expect(Object.keys(character.psychological).sort()).toEqual(['beliefSystem', 'bigFive', 'dsmCategory', 'existentialTerror', 'trauma']);
    expect(Object.keys(character.transactional).sort()).toEqual(['attachmentStyle', 'communicationStyle', 'dominantState', 'egoStates', 'socialGame']);
    expect(Object.keys(character.archetypal).sort()).toEqual(['mythicJourney', 'primaryArchetype', 'secondaryArchetypes', 'shadowWork', 'symbols']);
    expect(character.psychological.bigFive).toEqual({ openness: 0.4, conscientiousness: 0.9, extraversion: 0.2, agreeableness: 0.8, neuroticism: 0.5 });
    expect(character.voice.examples).toEqual(['Meri ei odota.', 'Mene kotiin.', 'Valo palaa.']);
    expect(character.characterArc).toEqual({ beginning: 'Eristäytynyt.', catalyst: 'Hylky löytyy.', end: 'Kertoo totuuden.', transformationType: 'positive' });
    // The ensemble as before: a sage is a supporting character; agreeable and adult makes a mediator
    expect(character.ensemble).toEqual({
      storyFit: { themeCompatibility: 0.75, genreAlignment: 0.75, narrativeRole: 'supporting' },
      groupDynamics: { tuckmanStage: 'forming', roleInGroup: 'mediator', conflicts: [], synergies: [] },
      relationshipMatrix: {},
      ensembleResonance: 0.7
    });
    expect(character).toMatchObject({ createdAt: '2026-11-29T12:00:00.000Z', created: '2026-11-29T12:00:00.000Z', archetype: { archetypeFamily: 'Luoja' } });
    expect(character.id).toMatch(/^char_\d+_[a-z0-9]{1,9}$/);
  });

  test('the role in the story follows the archetype or the role asked for', () => {
    const data = judgeCharacterAnswer('profile', { ok: true, text: PROFILE_ANSWER }).data;
    expect(profileFromAnswer({ ...data, archetypal: { primaryArchetype: 'hero' } }, context).ensemble.storyFit.narrativeRole).toBe('protagonist');
    expect(profileFromAnswer({ ...data, archetypal: { primaryArchetype: 'shadow' } }, context).ensemble.storyFit.narrativeRole).toBe('antagonist');
    expect(profileFromAnswer(data, { ...context, role: 'protagonist' }).ensemble.storyFit.narrativeRole).toBe('protagonist');
  });

  test('a missing layer gets its defaults; a missing archetype of the plan is an empty one', () => {
    const character = profileFromAnswer({ name: 'Åsa Öhman' }, { ...context, archetype: undefined });
    expect(character.psychological.bigFive.openness).toBe(0.5);
    expect(character.transactional.dominantState).toBe('adult');
    expect(character.archetypal.primaryArchetype).toBe('explorer');
    expect(character.archetype).toEqual({});
    expect(character.ensemble.groupDynamics.roleInGroup).toBe('follower');
  });

  test('an answer without a name is not a profile: nothing, a blank name, the old placeholder, not an object', () => {
    expect(profileFromAnswer({ name: '' }, context)).toBeNull();
    expect(profileFromAnswer({ name: '   ' }, context)).toBeNull();
    expect(profileFromAnswer({ name: 'Unnamed Character' }, context)).toBeNull();
    expect(profileFromAnswer(null, context)).toBeNull();
    expect(profileFromAnswer(['Tove'], context)).toBeNull();
    expect(profileFromAnswer({ name: 'Tove' }, { ...context, name: 'Åsa Öhman' }).name).toBe('Åsa Öhman');
  });
});

// ---------------------------------------------------------------------------
// The wiring in app.js (one component Jest cannot render)
// ---------------------------------------------------------------------------

describe('app.js sends the three through characterPass, the context builder and the request layer', () => {
  test('the cast plan, the questions and the profile each send one request of their kind with the row\'s choices', () => {
    expect(appBody('characterBuild')).toContain('getContextSession().build(args)');
    expect(appBody('analyzeCast')).toMatch(/sendCharacterRequest\(getAIClient\(\), 'cast', \{ types: characterTypes, genre: current\.genre \},\s*\{ project: current, build: characterBuild, choices: castContextRef\.current, holder: castRequestRef \}\)/);
    expect(appBody('generateCharacterQuestions')).toMatch(/sendCharacterRequest\(getAIClient\(\), 'questions', \{ characterType, realPeople, archetype: archetypeInfo, genre: current\.genre \},\s*\{ project: current, build: characterBuild, choices: builderContextRef\.current, holder: builderRequestRef \}\)/);
    expect(appBody('generateCharacterProfile')).toMatch(/sendCharacterRequest\(getAIClient\(\), 'profile', \{ characterType, realPeople, archetype: archetypeInfo, genre: current\.genre, questions, answers \},/);
    // The questions go with the answers, so that each answer is sent with its question
    expect(appBody('handleCharacterAnswersSubmit')).toMatch(/generateCharacterProfile\(\s*selectedCharacterType\.type,\s*characterRealPeople,\s*selectedCharacterType\.archetype,\s*characterQuestions,\s*characterAnswers\s*\)/);
    expect(appBody('handleCharacterAnswersSubmit')).toMatch(/builderResult\('profile', outcome, \{\s*characterType: selectedCharacterType\.type,\s*realPeople: characterRealPeople,\s*archetype: selectedCharacterType\.archetype \|\| \{\}\s*\}, getAIClient\(\)\)/);
    expect(APP).toContain("builderResult('questions', outcome, {}, getAIClient())");
    for (const name of ['analyzeCast', 'generateCharacterQuestions', 'generateCharacterProfile']) {
      expect(appBody(name)).not.toMatch(/electronAPI|JSON\.parse|window\.Character|title|theme/);
    }
    expect(APP).not.toMatch(/castPlanPrompt|questionsPrompt|profilePrompt|answerLanguageRule|readJsonAnswer/);
  });

  test('each sending step shows Mitä malli näkee for the request it sends', () => {
    expect(APP).toContain("import { CharacterContextRow } from './src/components/CharacterContextRow.js';");
    expect(APP).toMatch(/castPlanStep === 1 && castDraftTypes\.length > 0\s*\? e\(CharacterContextRow, \{ kind: 'cast', input: \{ types: castDraftTypes, genre: project\.genre \}, project, holder: castContextRef, onBudget: setCastOverBudget \}\)/);
    expect(APP).toMatch(/e\(CharacterContextRow, \{\s*kind: 'questions',\s*input: \{ characterType: selectedCharacterType\.type, realPeople: characterRealPeople, archetype: selectedCharacterType\.archetype, genre: project\.genre \},\s*project,\s*holder: builderContextRef/);
    expect(APP).toMatch(/e\(CharacterContextRow, \{\s*kind: 'profile',\s*input: \{\s*characterType: selectedCharacterType\.type, realPeople: characterRealPeople, archetype: selectedCharacterType\.archetype,\s*genre: project\.genre, questions: characterQuestions, answers: characterAnswers\s*\},\s*project,\s*holder: builderContextRef/);
    // The field's types are one list for the row and the request
    expect(APP).toMatch(/const requestCastSuggestions = async \(\) => \{\s*const types = castDraftTypes;/);
    const row = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'components', 'CharacterContextRow.js'), 'utf8');
    expect(row).toContain('chapterId: null');
    expect(row).toContain('holder.current = rowProps ? { exclude: rowProps.exclude, include: rowProps.include } : null;');
  });

  // P11 app review A-01: Peruuta (and Esc, the close button, Hylkää hahmo) stops the dialog's request
  test('the cast plan and the builder keep their running request in a holder, and closing the dialog stops it', () => {
    expect(APP).toMatch(/const closeCastPlan = \(\) => \{\s*stopCharacterRequest\(castRequestRef\);\s*castPlanRunRef\.current \+= 1;\s*setShowCastPlanDialog\(false\);/);
    expect(appBody('resetCharacterBuilder')).toMatch(/=> \{\s*stopCharacterRequest\(builderRequestRef\);\s*builderRunRef\.current \+= 1;/);
    expect(appBody('cancelCharacterBuilder')).toMatch(/if \(!discard\) return;\s*\}\s*setShowCharacterBuilder\(false\);\s*resetCharacterBuilder\(\);/);
    expect(APP).toContain("e('button', { className: 'faust-btn faust-btn--lg', onClick: closeCastPlan }, 'Peruuta'),");
    expect(APP).toContain("e('button', { className: 'faust-btn faust-btn--lg', onClick: () => cancelCharacterBuilder() }, 'Peruuta'),");
  });

  test('a failure is one notice in the dialog\'s words, and the step goes back with what was typed', () => {
    expect(APP).toMatch(/const notice = characterNotice\('cast', outcome\);\s*notify\(notice\.kind, notice\.text\);\s*setCastPlanStep\(1\);/);
    for (const [name, kind, back] of [['handleCharacterPeopleSubmit', 'questions', 2], ['handleCharacterAnswersSubmit', 'profile', 4]]) {
      const body = appBody(name);
      const guard = body.indexOf('if (run !== builderRunRef.current || !builderOpenRef.current) return;');
      const judged = body.indexOf(`const got = builderResult('${kind}', outcome`);
      const told = body.indexOf('notify(got.notice.kind, got.notice.text);');
      expect([name, guard > -1, judged > guard, told > judged]).toEqual([name, true, true, true]);
      expect(body).toMatch(new RegExp(`notify\\(got\\.notice\\.kind, got\\.notice\\.text\\);\\s*setCharacterBuilderStep\\(${back}\\);`));
    }
    for (const name of ['generateCharacterQuestions', 'generateCharacterProfile']) {
      expect([name, /notify\(|characterNotice\(/.test(appBody(name))]).toEqual([name, false]);
    }
  });

  test('the question categories are the ones the builder shows in Finnish (app.js questionCategory)', () => {
    const map = APP.match(/const questionCategory = \{([^}]*)\}/);
    expect(map).not.toBeNull();
    const mapped = Array.from(map[1].matchAll(/(\w+):/g), m => m[1]);
    expect(Array.from(CHARACTER.QUESTION_CATEGORIES)).toEqual(mapped);
  });

  test('the profile labels have one home: app.js shows the values through characterAnswer.js PROFILE_LABELS', () => {
    expect(APP).toContain("import { PROFILE_LABELS } from './src/services/ai/characterAnswer.js';");
    expect(APP).not.toMatch(/const PROFILE_LABELS = /);
    expect(APP).toMatch(/const label = \(value\) => \{\s*if \(PROFILE_LABELS\[value\]\) return PROFILE_LABELS\[value\];/);
  });

  // App review A-06: Uusi hahmo's step 4 shows the style sentence under Puhetyyli, as Hahmot does
  test('the builder\'s profile shows the style sentence before the replicas', () => {
    expect(APP).toMatch(/const voiceStyle = showProfile && characterProfile\.voice && typeof characterProfile\.voice\.style === 'string'/);
    expect(APP).toMatch(/voiceStyle \|\| voiceExamples\.length > 0 \? e\('div', null,\s*e\('div', \{ className: 'faust-field__label', style: \{ marginBottom: 'var\(--sp-1\)' \} \}, 'Puhetyyli:'\),\s*voiceStyle \? e\('div', \{ className: 'faust-serif'/);
  });
});
