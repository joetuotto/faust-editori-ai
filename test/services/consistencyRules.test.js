// The naming rule of the old consistency checker (lead decision F2, 25 Nov 2026), which the long-manuscript
// stage P5 moved to Tarkistus as the check Nimen kirjoitusasu. The checker's model step and its timeline and
// location rules are gone with the old Tarkista johdonmukaisuus button: this file tests what is left.
//
// Precision before recall: a rule that cannot tell reliably reports nothing. Every rule has a true
// positive and its named false positives here, with Finnish fixtures. The form rule for names is
// the Tarinakansio matcher (termMatch / codex); nothing in the rules inflects a word.
const rules = require('../../src/services/validation/consistencyRules');
const {
  readable,
  differsByDoubledLetter,
  nameFindings,
  nameVariationHits,
  planNameFix
} = rules;
const { stripTodos } = require('../../src/services/ai/contextBuilder');

const TITLES = ['Eka', 'Toka', 'Kolmas', 'Neljäs'];
const chapters = (...texts) => texts.map((content, index) => ({ id: `ch${index + 1}`, title: TITLES[index], content, annotations: [] }));
const book = (characters, texts, more = {}) => ({
  language: 'fi',
  characters: characters.map((name, index) => ({ id: `c${index + 1}`, name })),
  structure: chapters(...texts),
  ...more
});
const spellings = (project) => nameFindings(project).map(finding => finding.variations.join(', '));
const at = (project, occurrence) => {
  const chapter = project.structure.find(item => item.id === occurrence.chapterId);
  return chapter.content.slice(occurrence.position, occurrence.position + occurrence.length);
};

describe('the text a rule reads: notes out, places in the real text', () => {
  test('the read text is stripTodos of the chapter, and a range of it maps back to the real text', () => {
    const real = 'Hän tuli. [TODO: tarkista 1.5.2020] Ovi kävi 1.5.2020.\n[TODO: koko rivi]\n\n– Niin [TODO: x], hän sanoi.\nSitten.';
    const read = readable(real);
    expect(read.text).toBe(stripTodos(real));
    expect(read.text).toBe('Hän tuli. Ovi kävi 1.5.2020.\n\n– Niin, hän sanoi.\nSitten.');

    for (const piece of ['1.5.2020', 'Ovi kävi', 'Niin', ', hän sanoi.', 'Sitten.', 'H']) {
      const from = read.text.indexOf(piece);
      const place = read.toReal(from, from + piece.length);
      expect(real.slice(place.position, place.position + place.length)).toBe(piece);
    }
    // The date of the text, not the same date inside the note before it
    expect(read.toReal(read.text.indexOf('1.5.2020'), read.text.indexOf('1.5.2020') + 8).position).toBe(real.lastIndexOf('1.5.2020'));
  });

  test('a text without notes is read as it is; an unclosed note is not a note', () => {
    const read = readable('Aino tuli. [TODO: auki');
    expect(read.text).toBe('Aino tuli. [TODO: auki');
    expect(read.toReal(5, 9)).toEqual({ position: 5, length: 4 });
    expect(readable(null).text).toBe('');
    expect(readable('').toReal(0, 0)).toEqual({ position: 0, length: 0 });
  });

  test('a word of the read text that follows a note with the same words lands on the text', () => {
    const real = 'a [TODO: b c] b c';
    const read = readable(real);
    expect(read.text).toBe('a b c');
    expect(read.toReal(2, 5)).toEqual({ position: 14, length: 3 });
  });
});

describe('name variations', () => {
  test('one doubled letter is the only difference taken as two spellings of one name', () => {
    expect(differsByDoubledLetter('Katariina', 'Katarina')).toBe(true);
    expect(differsByDoubledLetter('Katarina', 'Katariina')).toBe(true);
    expect(differsByDoubledLetter('Aino', 'Ainno')).toBe(true);
    expect(differsByDoubledLetter('Väinö', 'Väinnö')).toBe(true);
    expect(differsByDoubledLetter('Eeva', 'Eva')).toBe(true);
    // Inflected forms whose stem changes
    expect(differsByDoubledLetter('Pekka', 'Pekan')).toBe(false);
    expect(differsByDoubledLetter('Pekka', 'Pekalle')).toBe(false);
    expect(differsByDoubledLetter('Virtanen', 'Virtasen')).toBe(false);
    expect(differsByDoubledLetter('Lehto', 'Lehdon')).toBe(false);
    // The partitive of another spelling is not a base spelling
    expect(differsByDoubledLetter('Saara', 'Saraa')).toBe(false);
    // Other names
    expect(differsByDoubledLetter('Maria', 'Marja')).toBe(false);
    expect(differsByDoubledLetter('Kirsi', 'Kirsti')).toBe(false);
    expect(differsByDoubledLetter('Aino', 'Aina')).toBe(false);
    expect(differsByDoubledLetter('Aino', 'Aino')).toBe(false);
    expect(differsByDoubledLetter('Aino', 'Aionn')).toBe(false);
  });

  test('true positive: Katariina / Katarina, with the place of the variation', () => {
    const project = book(['Katariina Lehto'], [
      'Illalla Katariina tuli kotiin. Ovella seisoi Katarina, joka ei sanonut mitään.',
      'Aamulla he hakivat Katarinan laukun ja veivät sen Katariinan huoneeseen.'
    ]);
    const findings = nameFindings(project);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      id: 'name-c1',
      type: 'name_variation',
      severity: 'medium',
      category: 'naming',
      characterId: 'c1',
      characterName: 'Katariina',
      variations: ['Katariina', 'Katarina'],
      autoFixable: true
    });
    expect(findings[0].occurrences).toHaveLength(1);
    expect(findings[0].occurrences[0]).toMatchObject({ chapterId: 'ch1', chapterTitle: 'Eka', content: 'Katarina' });
    expect(at(project, findings[0].occurrences[0])).toBe('Katarina');
  });

  test('true positive: Aino / Ainno, and a surname gets its own finding', () => {
    expect(spellings(book(['Aino'], ['Illalla Aino tuli kotiin, ja ovella seisoi Ainno.']))).toEqual(['Aino, Ainno']);

    const findings = nameFindings(book(['Aino Lehto'], ['Illalla rouva Lehtto soitti, ja sitten Aino vastasi.']));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ id: 'name-c1-1', characterName: 'Lehto', variations: ['Lehto', 'Lehtto'] });
  });

  test('inflected forms of one name are one name: Aino, Ainon, Ainolle, Ainoa', () => {
    expect(spellings(book(['Aino'], [
      'Illalla Aino tuli kotiin. Sitten Ainon puhelin soi, ja joku antoi Ainolle kirjeen. Kukaan ei nähnyt Ainoa.',
      'Aamulla posti toi Ainolta kortin, ja koko talo puhui Ainosta.'
    ]))).toEqual([]);
  });

  test('consonant gradation: Pekka, Pekan, Pekalle are one name, with or without the stem as an alias', () => {
    const texts = ['Illalla Pekka tuli kotiin. Sitten Pekan puhelin soi, ja joku antoi Pekalle kirjeen.', 'Aamulla he puhuivat Pekasta ja Pekkaa nauratti.'];
    expect(spellings(book(['Pekka'], texts))).toEqual([]);
    // Tarinakansio: "Jos sanan alku muuttuu taivutettaessa, lisää vartalo: Pekka → Peka"
    const withStem = book(['Pekka'], texts, { codex: [{ id: 'k1', type: 'hahmo', name: 'Pekka', aliases: ['Peka'] }] });
    expect(spellings(withStem)).toEqual([]);
  });

  test('names in -nen: Virtanen, Virtasen, Virtaselle are one name', () => {
    expect(spellings(book(['Matti Virtanen'], [
      'Aamulla herra Virtanen heräsi. Koko talo kuuli Virtasen askeleet, ja joku huusi Virtaselle. Illalla he näkivät Virtasta ja Mattia torilla.'
    ]))).toEqual([]);
  });

  test('a name of another character is never a variation', () => {
    expect(spellings(book(['Katariina', 'Katarina Salmi'], ['Illalla Katariina tuli kotiin, ja ovella seisoi Katarina.']))).toEqual([]);
  });

  test('an alias of the same entry is never a variation', () => {
    const project = book(['Katariina'], ['Illalla Katariina tuli kotiin, ja ovella huudettiin Katarina.'], {
      codex: [{ id: 'k1', type: 'hahmo', name: 'Katariina', aliases: ['Katarina', 'Kati'] }]
    });
    expect(spellings(project)).toEqual([]);
  });

  test('a known place or entry name is never a variation', () => {
    const text = 'Illalla Saara tuli kotiin, ja baarin nimi oli Sara.';
    expect(spellings(book(['Saara'], [text]))).toEqual(['Saara, Sara']);
    expect(spellings(book(['Saara'], [text], { locations: [{ id: 'l1', name: 'Sara' }] }))).toEqual([]);
    expect(spellings(book(['Saara'], [text], { codex: [{ id: 'k1', type: 'esine', name: 'Sara', aliases: [] }] }))).toEqual([]);
  });

  test('another name is no variation: Maria and Marja, Aino and Aina, Kirsi and Kirsti', () => {
    expect(spellings(book(['Maria'], ['Illalla Maria tuli kotiin. Marketta ei ollut paikalla, mutta sitten Marja soitti.']))).toEqual([]);
    expect(spellings(book(['Aino'], ['Illalla Aino tuli kotiin, ja sitten Aina soitti.']))).toEqual([]);
    expect(spellings(book(['Kirsi'], ['Illalla Kirsi tuli kotiin, ja sitten Kirsti soitti.']))).toEqual([]);
  });

  test('the start of a sentence and the word after a colon say nothing: Kukka and Kuka', () => {
    expect(spellings(book(['Kukka'], ['Illalla Kukka tuli kotiin ja kysyi: Kuka siellä? Kuka tahansa olisi kysynyt.']))).toEqual([]);
    expect(spellings(book(['Tuuli'], ['Illalla Tuuli tuli kotiin. Tuli paloi takassa.']))).toEqual([]);
  });

  test('a [TODO: …] note is not manuscript text, and the place is counted in the real text', () => {
    expect(spellings(book(['Katariina'], ['Illalla Katariina tuli kotiin. [TODO: onko nimi Katarina vai Katariina]']))).toEqual([]);

    const project = book(['Katariina'], ['Illalla Katariina tuli kotiin. [TODO: tarkista, onko Katarina oikein] Ovella seisoi Katarina.']);
    const [finding] = nameFindings(project);
    expect(finding.variations).toEqual(['Katariina', 'Katarina']);
    expect(finding.occurrences[0].position).toBe(project.structure[0].content.lastIndexOf('Katarina'));
    expect(at(project, finding.occurrences[0])).toBe('Katarina');
  });

  test('a variation is listed once, and two characters of one family give one finding', () => {
    const findings = nameFindings(book(['Aino Lehto', 'Eero Lehto'], ['Illalla rouva Lehtto soitti, ja sitten herra Lehtto vastasi.']));
    expect(findings).toHaveLength(1);
    expect(findings[0].variations).toEqual(['Lehto', 'Lehtto']);
  });

  test('a project without characters, names or text gives nothing', () => {
    expect(nameFindings({})).toEqual([]);
    expect(nameFindings({ characters: [{ id: 'c1', name: 'Li' }, { id: 'c2' }, null], structure: chapters('Illalla Lii tuli.') })).toEqual([]);
    expect(nameFindings({ characters: [{ id: 'c1', name: 'Aino' }], structure: [null, { id: 'x' }] })).toEqual([]);
  });
});

describe('the auto-fix of a name variation', () => {
  const finding = (keep, ...variants) => ({ type: 'name_variation', characterName: keep, variations: [keep, ...variants], autoFixable: true });

  test('only the stem is replaced and the ending stays: Katarina → Katariina, Katarinan → Katariinan', () => {
    // The second chapter had its two places at the start of a sentence (KATARINA! huusi joku. Katarina ei
    // vastannut.). The review of F2 changed the rule: such a place makes the plan unsafe (cases below), so
    // the fixture has them in the middle of a sentence now.
    const project = book(['Katariina'], [
      'Illalla Katariina tuli. Sitten Katarina söi. Hän otti Katarinan lautasen ja Katariinan lasin.',
      'Joku huusi, että KATARINA! Silloin Katarina ei vastannut.'
    ]);
    const plan = planNameFix(project, finding('Katariina', 'Katarina'));
    expect(plan.safe).toBe(true);
    expect(plan.count).toBe(4);
    expect(plan.chapters.map(chapter => chapter.content)).toEqual([
      'Illalla Katariina tuli. Sitten Katariina söi. Hän otti Katariinan lautasen ja Katariinan lasin.',
      'Joku huusi, että KATARIINA! Silloin Katariina ei vastannut.'
    ]);
    expect(plan.chapters[0].changes).toEqual([
      { from: 31, to: 39, insert: 'Katariina' },
      { from: 54, to: 63, insert: 'Katariinan' }
    ]);
    // The project is not touched
    expect(project.structure[0].content).toContain('Sitten Katarina söi');
  });

  test('word boundaries know ä and ö: Väinnö and Väinnön', () => {
    const project = book(['Väinö'], ['Illalla Väinö tuli kotiin. Sitten Väinnö söi, ja Väinnön kissa nukkui Väinön sylissä.']);
    const plan = planNameFix(project, finding('Väinö', 'Väinnö'));
    expect(plan.safe).toBe(true);
    expect(plan.chapters[0].content).toBe('Illalla Väinö tuli kotiin. Sitten Väinö söi, ja Väinön kissa nukkui Väinön sylissä.');
  });

  test('an ending the manuscript never writes with the kept spelling makes the plan unsafe', () => {
    // Peka for Pekka: "Pekan" is the right form of both, and "Pekkan" is written nowhere
    const gradation = book(['Pekka'], ['Illalla Pekka tuli kotiin. Sitten Peka söi, ja Pekan kissa nukkui.']);
    expect(planNameFix(gradation, finding('Pekka', 'Peka'))).toMatchObject({ safe: false, count: 0, chapters: [] });
    expect(nameFindings(gradation)).toMatchObject([{ variations: ['Pekka', 'Peka'], autoFixable: false }]);

    // Another word that only starts like the variation
    const other = book(['Anna'], ['Illalla Anna tuli kotiin. Sitten Ana söi, ja Anastasia nukkui.']);
    expect(planNameFix(other, finding('Anna', 'Ana')).safe).toBe(false);
  });

  // Review of F2. The variation's letters can be an ordinary word, and at the start of a sentence a
  // capital says nothing (the name rule's own test). The plan replaced such words: "Oli pimeää." became
  // "Olli pimeää." and "Olin väsynyt" became "Ollin väsynyt", because Ollin is written elsewhere.
  describe('a variation that is also a word', () => {
    const unsafe = { safe: false, count: 0, chapters: [] };
    const fixtures = [
      ['Olli', 'Oli', 'Oli pimeää. Illalla kun Oli tuli kotiin, Ollin takki oli märkä. Olin väsynyt, hän sanoi.'],
      ['Tuuli', 'Tuli', 'Tuli räiskyi takassa. Illalla kun Tuli tuli kotiin, Tuulin takki oli märkä.'],
      ['Lassi', 'Lasi', 'Lasi putosi lattialle. Lasin sirpaleet kiilsivät. Illalla kun Lasi tuli kotiin, Lassin takki oli märkä.'],
      ['Hanna', 'Hana', 'Asemalla soitti Hana, joka oli myöhässä. Keittiössä oli hiljaista. Hana vuoti taas. Illalla Hanna nukkui.'],
      ['Riitta', 'Riita', 'Riita alkoi pienestä. Illalla kun Riita tuli kotiin, Riitta nukkui.']
    ];

    test.each(fixtures)('%s / %s: the finding stands, the plan is unsafe and nothing would change', (keep, variant, text) => {
      const project = book([keep], [text]);
      // One mistyped name in the middle of a sentence is enough for the finding
      expect(nameFindings(project)).toMatchObject([{ characterName: keep, variations: [keep, variant], autoFixable: false }]);
      expect(planNameFix(project, finding(keep, variant))).toMatchObject(unsafe);
      expect(project.structure[0].content).toBe(text);
    });

    test('a place at the start of a sentence or a line, after a colon, a dash or a quotation mark is not trusted', () => {
      const safeText = 'Illalla Katariina tuli. Sitten Katarina söi, ja Katarinan kissa nukkui Katariinan sylissä.';
      expect(planNameFix(book(['Katariina'], [safeText]), finding('Katariina', 'Katarina'))).toMatchObject({ safe: true, count: 2 });
      for (const more of [
        ' Katarina nukkui.',                 // the start of a sentence
        '\nKatarina nukkui.',                // the start of a line
        '\n# Katarina',                      // a heading
        ' Hän kysyi: Katarina?',             // after a colon
        '\n– Katarina tuli, hän sanoi.',     // a line of speech
        ' Hän sanoi ”Katarina” kahdesti.',   // inside quotation marks
        ' Ovessa luki KATARINA. KATARINAN nimi oli kaiverrettu siihen.'
      ]) {
        const project = book(['Katariina'], [safeText + more]);
        expect(planNameFix(project, finding('Katariina', 'Katarina'))).toMatchObject(unsafe);
        expect(nameFindings(project)).toMatchObject([{ variations: ['Katariina', 'Katarina'], autoFixable: false }]);
      }
    });
  });

  test('a known name that starts like the variation is left alone', () => {
    const project = book(['Anna', 'Anastasia'], ['Illalla Anna tuli kotiin. Sitten Ana söi, ja Anastasia nukkui.']);
    const plan = planNameFix(project, finding('Anna', 'Ana'));
    expect(plan.safe).toBe(true);
    expect(plan.chapters[0].content).toBe('Illalla Anna tuli kotiin. Sitten Anna söi, ja Anastasia nukkui.');
  });

  test('a note is not changed, and the name is read as text, not as a pattern', () => {
    const project = book(['Katariina'], ['Illalla Katariina tuli. [TODO: Katarina vai Katariina?] Sitten Katarina söi.']);
    const plan = planNameFix(project, finding('Katariina', 'Katarina'));
    expect(plan.chapters[0].content).toBe('Illalla Katariina tuli. [TODO: Katarina vai Katariina?] Sitten Katariina söi.');
    expect(plan.count).toBe(1);

    const odd = book(['Aino'], ['Illalla Aino tuli, ja Ainxo ja Ain.o söivät.']);
    const dotted = planNameFix(odd, finding('Aino', 'Ain.o'));
    expect(dotted.safe).toBe(true);
    expect(dotted.chapters[0].content).toBe('Illalla Aino tuli, ja Ainxo ja Aino söivät.');
    expect(() => planNameFix(odd, finding('Aino', 'Ain(o', '[Aino', 'A*'))).not.toThrow();
  });

  test('nothing to fix, or no spelling to keep, is not a safe plan', () => {
    const project = book(['Aino'], ['Illalla Aino tuli kotiin.']);
    expect(planNameFix(project, finding('Aino', 'Ainno')).safe).toBe(false);
    expect(planNameFix(project, finding('Aino')).safe).toBe(false);
    expect(planNameFix(project, {}).safe).toBe(false);
    expect(planNameFix(project, null).safe).toBe(false);
  });
});
describe('Nimen kirjoitusasu: the places of one text (the check of Tarkistus, stage P5)', () => {
  const texts = (hits) => hits.map(hit => hit.text);

  test('every place of a variation in the text is listed, with any ending, where it stands in the middle of a sentence', () => {
    const project = book(['Katariina Lehto'], [
      'Illalla tuli Katarina ja sanoi, ettei jää. Sitten Katarinan veli lähti, ja Katarinalle jäi avain.',
      'Aamulla saapui Katariina, ja kaikki oli hyvin.'
    ]);
    const content = project.structure[0].content;
    const hits = nameVariationHits(project, content, 'ch1');
    expect(texts(hits)).toEqual(['Katarina', 'Katarinan', 'Katarinalle']);
    for (const hit of hits) {
      expect(content.slice(hit.from, hit.to)).toBe(hit.text);
      expect(hit).toMatchObject({ name: 'Katariina', variant: 'Katarina' });
    }
    // The chapter that writes the name as it is listed has nothing to show
    expect(nameVariationHits(project, project.structure[1].content, 'ch2')).toEqual([]);
  });

  test('a spelling the book uses elsewhere in its base form is a variation here too, also when this text only inflects it', () => {
    const project = book(['Väinö'], [
      'Aamulla tuli Väinnö ja istui.',
      'Illalla annoin Väinnölle kirjeen, ja hän luki sen.'
    ]);
    expect(texts(nameVariationHits(project, project.structure[1].content, 'ch2'))).toEqual(['Väinnölle']);
    // Without the other chapter's base form nothing says that Väinnölle is not a name of its own
    const alone = book(['Väinö'], ['Illalla annoin Väinnölle kirjeen, ja hän luki sen.']);
    expect(nameVariationHits(alone, alone.structure[0].content, 'ch1')).toEqual([]);
  });

  test('the text being written is read as it is now, not as the chapter is stored', () => {
    const project = book(['Katariina'], ['Vanha teksti, jossa on Katariina ja muuta.']);
    const live = 'Uusi teksti, jossa on Katarina ja muuta.';
    expect(texts(nameVariationHits(project, live, 'ch1'))).toEqual(['Katarina']);
    expect(nameVariationHits(project, project.structure[0].content, 'ch1')).toEqual([]);
  });

  test('the persons of Tarinakansio are names too; an alias, an inflected form, another person and a place are no variations', () => {
    const project = book([], [
      'Kuistilla odotti Marketa, ja sitten Marketta nauroi. Sinä päivänä Markketta lähti, ja Pekan tie vei Kuurantaan. Siellä oli Ana ja Anna.'
    ], {
      codex: [
        { id: 'x1', type: 'hahmo', name: 'Marketta Lind', aliases: ['Marketa'], exclude: [], description: '' },
        { id: 'x2', type: 'hahmo', name: 'Pekka Aaltonen', aliases: ['Peka'], exclude: [], description: '' },
        { id: 'x3', type: 'hahmo', name: 'Anna Virta', aliases: [], exclude: [], description: '' },
        { id: 'x4', type: 'paikka', name: 'Kuuranta', aliases: ['Kuuranna'], exclude: [], description: '' },
        { id: 'x5', type: 'esine', name: 'Avain', aliases: [], exclude: [], description: '' }
      ]
    });
    const hits = nameVariationHits(project, project.structure[0].content, 'ch1');
    // Marketa is an alias the author gave; Markketta and Ana differ from a name by one doubled letter
    expect(hits.map(hit => [hit.text, hit.name])).toEqual([['Markketta', 'Marketta'], ['Ana', 'Anna']]);
    // The same people in the character list are not looked for twice
    const both = { ...project, characters: [{ id: 'c1', name: 'Marketta Lind' }] };
    expect(nameVariationHits(both, both.structure[0].content, 'ch1').map(hit => hit.text)).toEqual(['Markketta', 'Ana']);
    // A thing or a place of the folder is not a person: its doubled letter is not looked for
    const place = book([], ['Sitten tuli Kuurranta vastaan.'], { codex: project.codex });
    expect(nameVariationHits(place, place.structure[0].content, 'ch1')).toEqual([]);
  });

  test('at the start of a sentence, of a line and after a colon the letters may be an ordinary word: not listed', () => {
    const project = book(['Olli', 'Tuuli'], [
      'Pihalla seisoi Oli ja katsoi.',
      'Oli ilta. Tuli sammui.\nOli kylmä.\n– Tuli jo, hän sanoi: Oli myöhä. Silloin Tuli nauroi.'
    ]);
    // Oli is a variation by the first chapter; Tuli by the last sentence of the second
    expect(nameVariationHits(project, project.structure[1].content, 'ch2').map(hit => [hit.text, hit.name])).toEqual([['Tuli', 'Tuuli']]);
    expect(texts(nameVariationHits(project, project.structure[0].content, 'ch1'))).toEqual(['Oli']);
  });

  test('a place inside a [TODO: …] note is not listed, and the places are those of the real text', () => {
    const project = book(['Katariina'], ['Aamu. [TODO: kysy, onko Katarina oikein] Illalla tuli Katarina kotiin.']);
    const content = project.structure[0].content;
    const hits = nameVariationHits(project, content, 'ch1');
    expect(hits).toHaveLength(1);
    expect(hits[0].from).toBe(content.lastIndexOf('Katarina'));
  });

  test('a chapter under another chapter is read; no people, no text and odd input give nothing', () => {
    const project = {
      characters: [{ id: 'c1', name: 'Katariina' }],
      structure: [{ id: 'osa', title: 'Osa', content: '', children: [{ id: 'k1', title: 'Kohtaus', content: 'Illalla tuli Katarina kotiin.' }] },
        { id: 'k2', title: 'Toinen', content: 'Silloin Katarinan ovi kävi.' }]
    };
    expect(texts(nameVariationHits(project, project.structure[1].content, 'k2'))).toEqual(['Katarinan']);
    expect(nameVariationHits({ structure: project.structure }, 'Illalla tuli Katarina kotiin.', 'k1')).toEqual([]);
    expect(nameVariationHits(project, '', 'k1')).toEqual([]);
    expect(nameVariationHits(null, 'Teksti.', 'x')).toEqual([]);
    expect(() => nameVariationHits({ characters: 'x', codex: 5, structure: null }, 'Teksti.')).not.toThrow();
  });

  // Review of stage P5, C-05: a nonfiction project keeps its people as entries of the type henkilö
  test('the persons of a nonfiction project\'s folder are people whose names are compared; its terms and sources are not', () => {
    const text = 'Eilen tutkija Katarina Lind kertoi, että Katariina Lind oli väärässä.';
    const nonfiction = (type) => ({ genre: 'nonfiction', codex: [{ id: 'k', type, name: 'Katariina Lind', aliases: [], exclude: [] }], structure: [{ id: 'c1', title: 'Johdanto', content: text }] });
    expect(nameVariationHits(nonfiction('henkilo'), text, 'c1').map(hit => [hit.text, hit.name])).toEqual([['Katarina', 'Katariina']]);
    expect(nameVariationHits(nonfiction('hahmo'), text, 'c1').map(hit => hit.text)).toEqual(['Katarina']);
    expect(nameVariationHits(nonfiction('termi'), text, 'c1')).toEqual([]);
    expect(nameVariationHits(nonfiction('lahde'), text, 'c1')).toEqual([]);
  });

  test('the module holds the naming rule only: the model step\'s sentences, the timeline and the location rule are gone', () => {
    expect(Object.keys(rules).sort()).toEqual(['differsByDoubledLetter', 'nameFindings', 'nameVariationHits', 'planNameFix', 'readable']);
  });
});

// Long-manuscript stage P6. The decision for this rule: with Voikko's base forms a word that Voikko reads as a
// form of a known name is a form of it (so a correct inflected name is never a place of a misspelling), and the
// prefix rule is not narrowed (so nothing the rule passes today becomes a hit). The table is what the build
// machine's voikkospell answered (test/fixtures/voikko-baseforms.json).
describe('Nimen kirjoitusasu with Voikko\'s base forms (stage P6)', () => {
  const { buildLemmaTable } = require('../../src/services/language/lemmas');
  const TABLE = buildLemmaTable(require('../fixtures/voikko-baseforms.json'));
  const texts = (hits) => hits.map(hit => hit.text);
  const withTable = { lemmas: TABLE };

  test('a misspelling the rule lists today is listed with the table too, in every form it lists today', () => {
    // Katarina is a name of its own for Voikko: no base form of it is Katariina
    const project = book(['Katariina Lehto'], [
      'Illalla tuli Katarina ja sanoi, ettei jää. Sitten Katarinan veli lähti, ja Katarinalle jäi avain.',
      'Aamulla saapui Katariina, ja kaikki oli hyvin. Sitten Katariinan veli soitti.'
    ]);
    const content = project.structure[0].content;
    const plain = nameVariationHits(project, content, 'ch1');
    expect(texts(plain)).toEqual(['Katarina', 'Katarinan', 'Katarinalle']);
    expect(nameVariationHits(project, content, 'ch1', withTable)).toEqual(plain);
    expect(nameVariationHits(project, project.structure[1].content, 'ch2', withTable)).toEqual([]);

    // A variation that is also a word (tuli, oli): listed in the middle of a sentence, as today
    const words = book(['Olli', 'Tuuli'], [
      'Pihalla seisoi Oli ja katsoi.',
      'Oli ilta. Tuli sammui.\nOli kylmä.\n– Tuli jo, hän sanoi: Oli myöhä. Silloin Tuli nauroi.'
    ]);
    expect(nameVariationHits(words, words.structure[1].content, 'ch2', withTable)).toEqual(nameVariationHits(words, words.structure[1].content, 'ch2'));
    expect(nameVariationHits(words, words.structure[1].content, 'ch2', withTable).map(hit => [hit.text, hit.name])).toEqual([['Tuli', 'Tuuli']]);
    expect(texts(nameVariationHits(words, words.structure[0].content, 'ch1', withTable))).toEqual(['Oli']);

    // A misspelling Voikko does not know at all
    const unknown = book(['Marketta'], ['Kuistilla odotti Markketta, ja sitten Marketta nauroi.']);
    expect(texts(nameVariationHits(unknown, unknown.structure[0].content, 'ch1', withTable))).toEqual(['Markketta']);
  });

  test('a correct inflected name whose stem changes is not a place of a misspelling: Pekan is a form of Pekka with no stem given', () => {
    // The book writes Peka once. No stem is given as an alias (with Voikko none is needed)
    const project = book(['Pekka Aaltonen'], ['Illalla tuli Peka ja istui. Sitten Pekan veli lähti, ja Pekalle jäi avain, kun Pekkaa väsytti.']);
    const content = project.structure[0].content;
    // Today, without the stem: every form that begins like the misspelling is listed with it
    expect(texts(nameVariationHits(project, content, 'ch1'))).toEqual(['Peka', 'Pekan', 'Pekalle']);
    // With the base forms: the misspelling alone. Pekan and Pekalle are forms of Pekka
    const hits = nameVariationHits(project, content, 'ch1', withTable);
    expect(hits.map(hit => [hit.text, hit.name, hit.variant])).toEqual([['Peka', 'Pekka', 'Peka']]);
    expect(content.slice(hits[0].from, hits[0].to)).toBe('Peka');

    // The same for a name of Tarinakansio, and the text is the one being written
    const folder = book([], ['Vanha teksti.'], { codex: [{ id: 'x1', type: 'hahmo', name: 'Marketta Lind', aliases: [], exclude: [], description: '' }] });
    const live = 'Kuistilla odotti Marketa, ja sitten Marketan keppi kolahti ja Marketalle tuli kiire.';
    expect(texts(nameVariationHits(folder, live, 'ch1'))).toEqual(['Marketa', 'Marketan', 'Marketalle']);
    expect(texts(nameVariationHits(folder, live, 'ch1', withTable))).toEqual(['Marketa']);
  });

  test('the table never takes a known form away: a word the prefix rule knows as a form stays one', () => {
    // Marika begins like Mari, so today it is a form of the known name Mari and never a variation. Voikko reads
    // Marika as a name of its own; were the table allowed to narrow the rule, Marika would become a variation of
    // Maarika (one doubled letter)
    const project = book(['Mari', 'Maarika'], ['Illalla tuli Marika kotiin, ja sitten Marikan veli soitti.']);
    const content = project.structure[0].content;
    expect(nameVariationHits(project, content, 'ch1')).toEqual([]);
    expect(nameVariationHits(project, content, 'ch1', withTable)).toEqual([]);
    // The partitive of a name is the name with one letter doubled (Annaa): a form, with the table as without it
    const anna = book(['Anna'], ['Illalla hän katsoi Annaa, ja sitten Annan veli soitti.']);
    expect(nameVariationHits(anna, anna.structure[0].content, 'ch1')).toEqual([]);
    expect(nameVariationHits(anna, anna.structure[0].content, 'ch1', withTable)).toEqual([]);
  });

  test('the result follows the table it is given: the same project read with and without it, in any order', () => {
    const project = book(['Pekka'], ['Illalla tuli Peka ja istui. Sitten Pekan veli lähti.']);
    const content = project.structure[0].content;
    expect(texts(nameVariationHits(project, content, 'ch1', withTable))).toEqual(['Peka']);
    expect(texts(nameVariationHits(project, content, 'ch1'))).toEqual(['Peka', 'Pekan']);
    expect(texts(nameVariationHits(project, content, 'ch1', { lemmas: null }))).toEqual(['Peka', 'Pekan']);
    expect(texts(nameVariationHits(project, content, 'ch1', withTable))).toEqual(['Peka']);
    // A table that knows none of the words changes nothing; something that is no table is none
    expect(texts(nameVariationHits(project, content, 'ch1', { lemmas: new Map() }))).toEqual(['Peka', 'Pekan']);
    expect(texts(nameVariationHits(project, content, 'ch1', { lemmas: {} }))).toEqual(['Peka', 'Pekan']);
  });
});
