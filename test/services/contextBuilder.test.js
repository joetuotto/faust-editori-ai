/**
 * @jest-environment node
 */
const contextBuilder = require('../../src/services/ai/contextBuilder');
const {
  buildContext,
  describeParts,
  isChapterBlocked,
  chaptersInOrder,
  readSummary,
  normalizeContextFields,
  stripTodos,
  tailLines,
  headLines,
  DROP_ORDER,
  TASK_PROFILES,
  LANGUAGE_RULES,
  UNCALIBRATED_MARGIN,
  MENTION_DETECTION,
  MESSAGES
} = contextBuilder;

const NBSP = '\u00A0';

// n lines "Ennen 1. Aamulla satama oli hiljainen, …"
const para = (n, s) => Array.from({ length: n }, (_, i) => `${s} ${i + 1}. Aamulla satama oli hiljainen, ja lokit kiertelivät laiturin yllä.`).join('\n');

const SELECTED = 'Pekan ääni kuului satamasta. Tämä on <u>valinta</u> [TODO: tarkista], jota muokataan.';

function makeProject(overrides = {}) {
  return {
    language: 'fi',
    style: 'Lyhyet päälauseet. Ei huutomerkkejä. Vuoropuhelu ajatusviivalla.',
    brief: 'Romaani kolmesta sisaruksesta, jotka perivät saaren. Imperfekti, hän-kerronta.',
    avoidWords: ['jotenkin', '”vain”', 'hehku'],
    codex: [
      { id: 'a', type: 'hahmo', name: 'Mari', aliases: [], exclude: ['Marianne'], description: 'Vanhin sisar, 41, merikapteeni.', notes: 'SALAINEN muistiinpano', state: 'always' },
      { id: 'b', type: 'paikka', name: 'Satama', aliases: ['satama'], exclude: [], description: 'Pieni kalasatama saaren eteläkärjessä.', notes: '', state: 'mentioned' },
      { id: 'c', type: 'hahmo', name: 'Pekka', aliases: ['Peka'], exclude: [], description: 'Nuorin veli.', notes: '', state: 'mentioned' },
      { id: 'd', type: 'esine', name: 'Kirje', aliases: [], exclude: [], description: 'Isän viimeinen kirje.', notes: '', state: 'manual' },
      { id: 'e', type: 'hahmo', name: 'Aino', aliases: [], exclude: [], description: 'Ei koskaan lähetettävä.', notes: '', state: 'never' }
    ],
    structure: [
      { id: 'c1', title: 'Saapuminen', content: 'x', synopsis: 'Sisarukset saapuvat saarelle. [TODO: tarkista lautan aikataulu]' },
      { id: 'c2', title: 'Salaisuus', content: 'SALAINEN LUKU', synopsis: 'Ei saa näkyä.', noAI: true },
      { id: 'c3', title: 'Perintö', content: 'x', synopsis: '', synopsisAI: 'Testamentti luetaan.' },
      {
        id: 'c4',
        title: 'Myrsky',
        content: `${para(6, 'Ennen')}\n– Tuletko sinä jo? Mari kysyi. [TODO: repliikki uusiksi]\n${SELECTED}\n${para(4, 'Jälkeen')}`
      }
    ],
    ...overrides
  };
}

function selectionOf(project) {
  const content = project.structure[3].content;
  const start = content.indexOf('Pekan ääni');
  return { start, end: content.indexOf('jota muokataan.') + 'jota muokataan.'.length };
}

// The fixture call of the spec
function buildFixture(extra = {}) {
  const project = extra.project || makeProject();
  return buildContext({
    task: { id: 'edit', instruction: 'Tiivistä.' },
    project,
    chapterId: 'c4',
    selection: selectionOf(project),
    include: ['codex:d', 'codex:e'],
    ...extra
  });
}

describe('the instruction part names what it is (I-05 review)', () => {
  test('a task with an instructionLabel names its instruction part so; the author\'s own instruction is oma ohje', () => {
    const own = buildFixture();
    expect(part(own, 'instruction').label).toBe('oma ohje');
    const action = buildFixture({ task: { id: 'edit', instruction: 'Tiivistä.', instructionLabel: 'ohje' } });
    expect(part(action, 'instruction').label).toBe('ohje');
    expect(describeParts(action).line.endsWith(' · ohje 9')).toBe(true);
    expect(describeParts(action).line).not.toContain('oma ohje');
    // The text sent does not change with the label
    expect(sent(action)).toBe(sent(own));
  });
});

// The drop-order rows of the spec: a calibrated budget of floor(T × 2.25) characters at 3 characters per token
function buildAt(tokens, extra = {}) {
  return buildFixture({
    include: ['codex:d'],
    budget: { promptBudgetChars: Math.floor(tokens * 2.25), charsPerToken: 3, calibrated: true },
    ...extra
  });
}

const part = (built, id) => built.parts.find(item => item.id === id);
const states = (built) => Object.fromEntries(built.parts.map(item => [item.id, item.state]));
const user = (built) => (built.messages[0] ? built.messages[0].content : '');
const sent = (built) => built.system + '\n' + user(built);

const EXPECTED_SYSTEM = `Olet kirjailijan toimittaja. Muokkaat vain annettua tekstiä kirjailijan ohjeen mukaan.
Kirjoita ja vastaa suomeksi.

<tyyliohje>
Lyhyet päälauseet. Ei huutomerkkejä. Vuoropuhelu ajatusviivalla.
</tyyliohje>

<kirjan_ydin>
Romaani kolmesta sisaruksesta, jotka perivät saaren. Imperfekti, hän-kerronta.
</kirjan_ydin>

<valtettavat_sanat>
Älä käytä näitä sanoja tai ilmauksia: jotenkin, vain, hehku
</valtettavat_sanat>

<tarinakansio>
Mari (hahmo): Vanhin sisar, 41, merikapteeni.
</tarinakansio>`;

const EXPECTED_USER = `<aiemmat_luvut>
Luku 1: Saapuminen – Sisarukset saapuvat saarelle.
Luku 3: Perintö – Testamentti luetaan.
</aiemmat_luvut>

<tarinakansio_mainitut>
Satama (paikka): Pieni kalasatama saaren eteläkärjessä.
Pekka (hahmo): Nuorin veli.
</tarinakansio_mainitut>

<tarinakansio_lisatyt>
Kirje (esine): Isän viimeinen kirje.
</tarinakansio_lisatyt>

<edeltava_teksti>
${para(6, 'Ennen')}
– Tuletko sinä jo? Mari kysyi.
</edeltava_teksti>

<valinta>
Pekan ääni kuului satamasta. Tämä on <u>valinta</u> [TODO: tarkista], jota muokataan.
</valinta>

<seuraava_teksti>
${para(4, 'Jälkeen')}
</seuraava_teksti>

<ohje>
Tiivistä.
</ohje>`;

describe('layout', () => {
  test('the fixture produces exactly the system and user text above', () => {
    const built = buildFixture();
    expect(built.system).toBe(EXPECTED_SYSTEM);
    expect(built.messages).toEqual([{ role: 'user', content: EXPECTED_USER }]);
    expect(built.totalChars).toBe(1835);
    expect(built.totalChars).toBe(built.system.length + built.messages[0].content.length);
    expect(built).toMatchObject({ blocked: null, overBudget: false, dropped: [], language: 'fi', charsPerToken: 2.7 });
    expect(built.parts.map(item => item.id)).toEqual([
      'task', 'style', 'brief', 'avoid', 'codexAlways', 'summaries', 'codexMentioned', 'codexManual', 'before', 'payload', 'after', 'instruction'
    ]);
  });

  test('the language rule appears once and comes from project.language: fi, en, another code, missing', () => {
    const ruleOf = (language) => {
      const project = makeProject({ language });
      const built = buildFixture({ project });
      return { built, lines: built.system.split('\n') };
    };

    const fi = ruleOf('fi');
    expect(fi.lines[1]).toBe('Kirjoita ja vastaa suomeksi.');
    expect(sent(fi.built).split('Kirjoita ja vastaa suomeksi.')).toHaveLength(2);
    expect(fi.built.language).toBe('fi');

    const en = ruleOf('en');
    expect(en.lines[1]).toBe('Write and answer in English.');
    expect(sent(en.built).split('Write and answer in English.')).toHaveLength(2);
    expect(sent(en.built)).not.toContain('suomeksi');
    // The scaffolding stays Finnish for every language
    expect(en.built.system).toContain('<tyyliohje>');
    expect(en.built.language).toBe('en');

    const sv = ruleOf('sv');
    expect(sv.lines[1]).toBe('Kirjoita ja vastaa tällä kielellä: sv.');
    expect(sv.built.language).toBe('sv');

    for (const missing of [undefined, null, '', '  ']) {
      const none = ruleOf(missing);
      expect(none.lines[1]).toBe('Kirjoita ja vastaa suomeksi.');
      expect(none.built.language).toBe('fi');
    }
    expect(LANGUAGE_RULES).toEqual({ fi: 'Kirjoita ja vastaa suomeksi.', en: 'Write and answer in English.' });
  });

  test('task.role and task.rules replace and extend the head', () => {
    const built = buildFixture({
      task: {
        id: 'edit',
        role: 'Olet tarkka oikolukija.',
        rules: ['Palauta teksti <teksti>-tagien sisällä.', 'Älä selitä muutoksia.'],
        instruction: 'Tiivistä.'
      }
    });
    expect(built.system.split('\n\n')[0]).toBe([
      'Olet tarkka oikolukija.',
      'Kirjoita ja vastaa suomeksi.',
      'Palauta teksti <teksti>-tagien sisällä.',
      'Älä selitä muutoksia.'
    ].join('\n'));
    expect(built.system).not.toContain('Olet kirjailijan toimittaja.');
    expect(part(built, 'task')).toMatchObject({ where: 'system', locked: true, state: 'sent', label: 'tehtävän säännöt' });
    expect(part(built, 'task').text).toBe(built.system.split('\n\n')[0]);

    // Every profile has its own default role as the first line
    const roles = {
      edit: 'Olet kirjailijan toimittaja. Muokkaat vain annettua tekstiä kirjailijan ohjeen mukaan.',
      write: 'Olet kirjailijan kirjoitusapuri. Jatkat tekstiä kirjailijan omalla äänellä.',
      proofread: 'Olet suomen kielen kielenhuoltaja. Korjaat vain virheet etkä muuta tyyliä.',
      review: 'Olet kustannustoimittaja. Luet tekstin ja raportoit havaintosi.',
      custom: 'Olet kirjailijan avustaja.',
      'jokin-muu': 'Olet kirjailijan avustaja.'
    };
    for (const [id, role] of Object.entries(roles)) {
      expect(buildFixture({ task: id }).system.split('\n')[0]).toBe(role);
    }
  });

  test('stable first: with a different selection and instruction the system text is identical', () => {
    const project = makeProject();
    const first = buildFixture({ project });
    const other = buildContext({
      task: { id: 'edit', instruction: 'Kirjoita tämä vilkkaammaksi ja lisää yksi repliikki.' },
      project,
      chapterId: 'c4',
      selection: { start: 0, end: 20 },
      include: ['codex:d']
    });
    expect(other.system).toBe(first.system);
    expect(user(other)).not.toBe(user(first));
    // What changes with the request comes last
    expect(user(other).endsWith('<ohje>\nKirjoita tämä vilkkaammaksi ja lisää yksi repliikki.\n</ohje>')).toBe(true);
  });

  test('a block is not written for an empty part', () => {
    const project = makeProject({ style: '   ', brief: '', avoidWords: [], codex: [] });
    project.structure[0].synopsis = '';
    project.structure[2].synopsisAI = '';
    const selection = selectionOf(project);
    const built = buildContext({ task: 'edit', project, chapterId: 'c4', selection: { start: 0, end: selection.end } });

    expect(built.system).toBe('Olet kirjailijan toimittaja. Muokkaat vain annettua tekstiä kirjailijan ohjeen mukaan.\nKirjoita ja vastaa suomeksi.');
    expect(user(built).startsWith('<valinta>\n')).toBe(true);
    for (const tag of ['tyyliohje', 'kirjan_ydin', 'valtettavat_sanat', 'tarinakansio', 'erisnimet', 'aiemmat_luvut', 'edeltava_teksti', 'ohje']) {
      expect(sent(built)).not.toContain(`<${tag}`);
    }
    expect(sent(built)).not.toMatch(/<[a-z_]+>\n\n?<\//);
    expect(built.parts.map(item => item.id)).toEqual(['task', 'payload', 'after']);
  });

  test('a write task has no working-text block and uses the cursor', () => {
    const project = makeProject();
    const cursor = selectionOf(project).start;
    const built = buildContext({ task: { id: 'write', instruction: 'Jatka kohtausta.' }, project, chapterId: 'c4', cursor });

    expect(part(built, 'payload')).toBeUndefined();
    expect(sent(built)).not.toContain('<valinta>');
    expect(built.system.split('\n')[0]).toBe('Olet kirjailijan kirjoitusapuri. Jatkat tekstiä kirjailijan omalla äänellä.');
    // Everything before the cursor is "before", everything from it on is "after"
    expect(part(built, 'before').text.endsWith('– Tuletko sinä jo? Mari kysyi.')).toBe(true);
    expect(part(built, 'after').text.startsWith('Pekan ääni kuului satamasta. Tämä on <u>valinta</u>, jota muokataan.\nJälkeen 1.')).toBe(true);
    expect(user(built)).toContain('</edeltava_teksti>\n\n<seuraava_teksti>');
    expect(user(built).endsWith('<ohje>\nJatka kohtausta.\n</ohje>')).toBe(true);

    // Without a cursor the place is the end of the chapter
    const atEnd = buildContext({ task: 'write', project, chapterId: 'c4' });
    expect(part(atEnd, 'after')).toBeUndefined();
    expect(part(atEnd, 'before').text.endsWith('Jälkeen 4. Aamulla satama oli hiljainen, ja lokit kiertelivät laiturin yllä.')).toBe(true);
  });

  test('a write task\'s following text ends at the next scene break or heading; an edit keeps the rest of the chapter', () => {
    const project = makeProject();
    const scene = 'Hotellin aulassa paloi yksi lamppu.\n\nVastaanoton takana istui vanha nainen.';
    const later = 'Aamulla lumi oli lakannut. Aino lähti pankkiin.';
    const lead = 'Hän oli lähtenyt täältä kaksikymmentä vuotta sitten.';
    for (const mark of ['* * *', '***', '---', '# Toinen osa']) {
      const text = `${lead}\n\n${scene}\n\n${mark}\n\n${later}`;
      const built = buildContext({ task: { id: 'write', instruction: 'Jatka.' }, project, chapterId: 'c4', text, cursor: lead.length });
      expect(part(built, 'after').text).toBe(scene);
      expect(part(built, 'after').fullChars).toBe(scene.length);
      expect(sent(built)).not.toContain('pankkiin');
      // Not a missing part: the scene is all there is to fit in front of
      expect(describeParts(built).dropped).toBe('');

      const edit = buildContext({ task: { id: 'edit', instruction: 'Tiivistä.' }, project, chapterId: 'c4', text, selection: { start: 0, end: lead.length } });
      expect(part(edit, 'after').text).toContain('pankkiin');
    }

    // A list item or a dialogue line is not a scene break; the caret right before a break sends no following text
    const listed = `${lead}\n- käydä pankissa\n– Tule jo, Mari sanoi.\n\n* * *\n${later}`;
    expect(part(buildContext({ task: 'write', project, chapterId: 'c4', text: listed, cursor: lead.length }), 'after').text)
      .toBe('- käydä pankissa\n– Tule jo, Mari sanoi.');
    const atBreak = buildContext({ task: 'write', project, chapterId: 'c4', text: `${lead}\n\n* * *\n${later}`, cursor: lead.length });
    expect(part(atBreak, 'after')).toBeUndefined();
    expect(user(atBreak)).not.toContain('<seuraava_teksti>');
  });

  test('a write task includes the summary of its own chapter in <luvun_tiivistelma>, without TODO notes', () => {
    const project = makeProject();
    project.structure[3].synopsis = 'Myrsky nousee. [TODO: tarkista tuulen suunta]\nSisarukset jäävät saareen.';
    const built = buildContext({ task: { id: 'write', instruction: 'Jatka.' }, project, chapterId: 'c4', cursor: selectionOf(project).start });

    expect(user(built)).toContain([
      '</aiemmat_luvut>',
      '',
      '<luvun_tiivistelma>',
      'Myrsky nousee. Sisarukset jäävät saareen.',
      '</luvun_tiivistelma>',
      '',
      '<tarinakansio_mainitut>'
    ].join('\n'));
    expect(sent(built)).not.toContain('tuulen suunta');
    expect(part(built, 'chapterSummary')).toMatchObject({
      label: 'luvun tiivistelmä',
      where: 'user',
      text: 'Myrsky nousee. Sisarukset jäävät saareen.',
      state: 'sent',
      locked: false
    });
    // In the list of parts it comes right after the summaries
    const ids = built.parts.map(item => item.id);
    expect(ids).toEqual(['task', 'style', 'brief', 'avoid', 'codexAlways', 'summaries', 'chapterSummary', 'codexMentioned', 'before', 'after', 'instruction']);
    expect(describeParts(built).line).toContain(' · tiivistelmät (luvut 1, 3) 89 · luvun tiivistelmä 41 · oma ohje 6');

    // At most 1 200 characters, cut at a sentence: 39 sentences of 30 characters
    // without the last space, and " …"
    project.structure[3].synopsis = 'Myrsky nousee ja vene irtoaa. '.repeat(60).trim();
    const long = buildContext({ task: 'write', project, chapterId: 'c4', cursor: 0 });
    expect(part(long, 'chapterSummary').chars).toBe(1171);
    expect(part(long, 'chapterSummary').text).toBe(`${'Myrsky nousee ja vene irtoaa. '.repeat(39).trim()} …`);
    // A summary of exactly 1 200 characters is sent whole
    const exact = `${'Myrsky nousee ja vene irtoaa. '.repeat(39)}Myrsky nousee, ja vene irtoaa.`;
    expect(exact).toHaveLength(1200);
    project.structure[3].synopsis = exact;
    const whole = buildContext({ task: 'write', project, chapterId: 'c4', cursor: 0 });
    expect(part(whole, 'chapterSummary').text).toBe(exact);
    project.structure[3].synopsis = 'Myrsky nousee ja vene irtoaa. '.repeat(60).trim();

    // It can be switched off like any other part
    const off = buildContext({ task: 'write', project, chapterId: 'c4', cursor: 0, exclude: ['chapterSummary'] });
    expect(part(off, 'chapterSummary')).toMatchObject({ state: 'excluded', text: '' });
    expect(user(off)).not.toContain('<luvun_tiivistelma>');
  });

  test('an edit task does not', () => {
    const project = makeProject();
    project.structure[3].synopsis = 'Myrsky nousee.';
    const built = buildFixture({ project });
    expect(part(built, 'chapterSummary')).toBeUndefined();
    expect(sent(built)).not.toContain('luvun_tiivistelma');
    expect(sent(built)).not.toContain('Myrsky nousee.');
    for (const id of ['proofread', 'review', 'custom']) {
      expect(sent(buildFixture({ project, task: id }))).not.toContain('luvun_tiivistelma');
    }
    // A task can ask for it by listing the part
    const asked = buildFixture({ project, task: { id: 'review', parts: ['style', 'chapterSummary'], payload: 'Teksti.' } });
    expect(user(asked).startsWith('<luvun_tiivistelma>\nMyrsky nousee.\n</luvun_tiivistelma>')).toBe(true);
  });

  test('an unknown task id uses the custom profile with the aineisto tag', () => {
    const built = buildFixture({ task: { id: 'kokeilu', instruction: 'Tee jotain.' } });
    expect(user(built)).toContain(`<aineisto>\n${SELECTED}\n</aineisto>`);
    expect(part(built, 'payload').label).toBe('teksti');
    expect(describeParts(built).line.startsWith('Lähetetään: teksti 85 · ')).toBe(true);
    expect(TASK_PROFILES.custom).toMatchObject({ payloadTag: 'aineisto', payloadLabel: 'teksti' });
    expect(TASK_PROFILES.edit).toMatchObject({ payloadTag: 'valinta', payloadLabel: 'valinta', limits: { before: 6000, after: 1500, summaries: 3000 } });
    expect(TASK_PROFILES.write).toMatchObject({ payloadTag: null, limits: { before: 12000, after: 1500, summaries: 6000 } });
    expect(TASK_PROFILES.proofread).toMatchObject({ payloadTag: 'kappaleet', parts: ['style', 'names', 'before'], limits: { before: 600 } });
    expect(TASK_PROFILES.review).toMatchObject({ payloadTag: 'luku', limits: { summaries: 6000 } });
    expect(TASK_PROFILES.write.parts).toContain('chapterSummary');
    expect(TASK_PROFILES.edit.parts).not.toContain('chapterSummary');
  });

  test('task.parts, task.limits, payloadTag and payloadLabel override the profile', () => {
    const built = buildFixture({
      task: { id: 'edit', parts: ['style', 'before'], limits: { before: 80 }, payloadTag: 'teksti', payloadLabel: 'tarkistettava teksti', instruction: 'Tarkista.' }
    });
    expect(built.parts.map(item => item.id)).toEqual(['task', 'style', 'codexManual', 'before', 'payload', 'instruction']);
    expect(part(built, 'before').text).toBe('– Tuletko sinä jo? Mari kysyi.');
    expect(user(built)).toContain(`<teksti>\n${SELECTED}\n</teksti>`);
    expect(part(built, 'payload').label).toBe('tarkistettava teksti');

    // A limit that is not a size leaves the profile's own in place; zero switches the part off
    const odd = buildFixture({ task: { id: 'edit', limits: { before: undefined, after: 'paljon', summaries: Number.NaN } } });
    expect(part(odd, 'before').chars).toBe(480);
    expect(part(odd, 'after').chars).toBe(307);
    expect(part(odd, 'summaries').state).toBe('sent');
    const zero = buildFixture({ task: { id: 'edit', limits: { before: 0, summaries: 0 } } });
    expect(part(zero, 'before')).toBeUndefined();
    expect(part(zero, 'summaries')).toBeUndefined();
    expect(part(zero, 'after').chars).toBe(307);

    // payloadTag null: no working-text block at all
    const none = buildFixture({ task: { id: 'edit', payloadTag: null, payload: 'EI LÄHETETÄ', instruction: 'Ohje.' } });
    expect(part(none, 'payload')).toBeUndefined();
    expect(sent(none)).not.toContain('EI LÄHETETÄ');
  });
});

describe('never sent', () => {
  test('private notes never appear in system or messages', () => {
    const project = makeProject();
    project.codex = project.codex.map(item => ({ ...item, notes: `SALAINEN muistiinpano ${item.id}`, state: item.state === 'never' ? 'never' : 'always' }));
    for (const task of ['edit', 'write', 'proofread', 'review', 'custom']) {
      const built = buildFixture({ project, task: { id: task, instruction: 'Ohje.' }, include: project.codex.map(item => `codex:${item.id}`) });
      expect(sent(built)).not.toContain('SALAINEN');
      expect(JSON.stringify(built)).not.toContain('SALAINEN');
    }
    // Aliases and exclusions are local too
    expect(sent(buildFixture())).not.toContain('Marianne');
  });

  test('an entry in state never is not sent even when it is in include', () => {
    const built = buildFixture({ include: ['codex:d', 'codex:e'] });
    expect(sent(built)).not.toContain('Ei koskaan lähetettävä.');
    expect(sent(built)).not.toContain('Aino');
    expect(part(built, 'codexManual').items.map(item => item.key)).toEqual(['codex:d']);

    // Not even its name, in a proofread task's list of names
    const project = makeProject();
    project.structure[3].content += '\nAino tuli ovelle.';
    const proofread = buildContext({ task: 'proofread', project, chapterId: 'c4', selection: { start: 0, end: project.structure[3].content.length }, include: ['codex:e'] });
    expect(part(proofread, 'names').text).toBe('Erisnimet ja termit, joita ei korjata: Mari, Satama, Pekka');
  });

  test('an entry with an empty description is not sent', () => {
    const project = makeProject();
    project.codex[0].description = '   ';
    project.codex[1].description = '';
    project.codex[3].description = '\n';
    const built = buildFixture({ project });
    expect(part(built, 'codexAlways')).toBeUndefined();
    expect(part(built, 'codexManual')).toBeUndefined();
    expect(part(built, 'codexMentioned').items.map(item => item.key)).toEqual(['codex:c']);
    expect(sent(built)).not.toContain('Mari (hahmo)');
    expect(sent(built)).not.toContain('Satama (paikka)');
    expect(sent(built)).not.toContain('Kirje (esine)');
  });

  test('a noAI target chapter gives blocked noAI, empty system and no messages', () => {
    const project = makeProject();
    const built = buildContext({ task: { id: 'edit', instruction: 'Tiivistä.' }, project, chapterId: 'c2', selection: { start: 0, end: 8 } });
    expect(built).toEqual({
      system: '',
      messages: [],
      parts: [],
      totalChars: 0,
      totalTokens: 0,
      budgetTokens: 4500,
      charsPerToken: 2.7,
      overBudget: false,
      blocked: 'noAI',
      dropped: [],
      language: 'fi'
    });
    // Also when the caller hands the text in itself
    const withText = buildContext({ task: 'write', project, chapterId: 'c2', text: 'SALAINEN LUKU', cursor: 3 });
    expect(withText.blocked).toBe('noAI');
    expect(JSON.stringify(withText)).not.toContain('SALAINEN');
    // Only the literal true blocks
    project.structure[1].noAI = 'yes';
    expect(buildContext({ task: 'edit', project, chapterId: 'c2', selection: { start: 0, end: 8 } }).blocked).toBeNull();
  });

  test('the text and summary of another noAI chapter never appear; skippedNoAI lists its number', () => {
    const built = buildFixture();
    expect(sent(built)).not.toContain('SALAINEN');
    expect(sent(built)).not.toContain('Ei saa näkyä');
    expect(sent(built)).not.toContain('Salaisuus');
    expect(part(built, 'summaries').skippedNoAI).toEqual([2]);
    expect(part(built, 'summaries').items.map(item => item.key)).toEqual(['summary:c1', 'summary:c3']);

    // A protected chapter after the target is not a summary anyway and is not listed
    const project = makeProject();
    project.structure.push({ id: 'c5', title: 'Loppu', content: 'SALAINEN LOPPU', synopsis: 'Ei näy.', noAI: true });
    expect(part(buildFixture({ project }), 'summaries').skippedNoAI).toEqual([2]);
    expect(sent(buildFixture({ project }))).not.toContain('SALAINEN');
  });

  test('isChapterBlocked is true only for a noAI chapter', () => {
    const project = makeProject();
    project.structure[3].children = [{ id: 'c4a', title: 'Alaluku', content: 'y', noAI: true }];
    expect(isChapterBlocked(project, 'c2')).toBe(true);
    expect(isChapterBlocked(project, 'c4a')).toBe(true);
    expect(isChapterBlocked(project, 'c1')).toBe(false);
    expect(isChapterBlocked(project, 'c4')).toBe(false);
    expect(isChapterBlocked(project, 'ei-ole')).toBe(false);
    expect(isChapterBlocked(null, 'c2')).toBe(false);
    expect(isChapterBlocked({ structure: [{ id: 'x', noAI: 1 }] }, 'x')).toBe(false);
  });
});

describe('read-only context', () => {
  test('TODO markers are stripped from the text before and after and from summaries', () => {
    const project = makeProject();
    project.structure[3].content = project.structure[3].content.replace('Jälkeen 2.', 'Jälkeen 2. [TODO: lisää lokki]');
    const built = buildFixture({ project });

    expect(part(built, 'before').text).not.toContain('TODO');
    expect(part(built, 'before').text.endsWith('\n– Tuletko sinä jo? Mari kysyi.')).toBe(true);
    expect(part(built, 'after').text).not.toContain('TODO');
    expect(part(built, 'after').text).toContain('Jälkeen 2. Aamulla satama');
    expect(part(built, 'summaries').text).toBe('Luku 1: Saapuminen – Sisarukset saapuvat saarelle.\nLuku 3: Perintö – Testamentti luetaan.');
    for (const hidden of ['repliikki uusiksi', 'lautan aikataulu', 'lisää lokki']) expect(sent(built)).not.toContain(hidden);

    // A summary that is nothing but a note is no summary
    project.structure[0].synopsis = '[TODO: kirjoita tiivistelmä]';
    expect(part(buildFixture({ project }), 'summaries').text).toBe('Luku 3: Perintö – Testamentti luetaan.');
  });

  test('a selection that cuts a note in two leaves the whole note out', () => {
    const project = makeProject();
    const content = project.structure[3].content;
    const inside = content.indexOf('[TODO: tarkista]') + 6;
    const built = buildContext({ task: 'write', project, chapterId: 'c4', cursor: inside });
    expect(part(built, 'before').text.endsWith('Tämä on <u>valinta</u> ')).toBe(true);
    expect(part(built, 'after').text.startsWith(', jota muokataan.\nJälkeen 1.')).toBe(true);
    expect(sent(built)).not.toContain('TODO');
    expect(sent(built)).not.toContain('tarkista]');
  });

  test('the working text is sent unchanged: its [TODO: …] and `<u>` stay', () => {
    const built = buildFixture();
    expect(part(built, 'payload').text).toBe(SELECTED);
    expect(user(built)).toContain(`<valinta>\n${SELECTED}\n</valinta>`);
    expect(part(built, 'payload')).toMatchObject({ label: 'valinta', where: 'user', locked: true, state: 'sent', chars: 85 });
  });

  test('task.payload is used verbatim instead of the selection', () => {
    const payload = '  1| Pekan ääni kuului ⟦1⟧satamasta⟦/1⟧. [TODO: jää]\r\n2| <u>Toinen</u> rivi.  ';
    const built = buildFixture({ task: { id: 'edit', payload, instruction: 'Korjaa.' } });
    expect(part(built, 'payload').text).toBe(payload);
    expect(user(built)).toContain(`<valinta>\n${payload}\n</valinta>`);
    // The selection still decides what counts as before and after
    expect(part(built, 'before').text.endsWith('– Tuletko sinä jo? Mari kysyi.')).toBe(true);
    expect(user(built)).not.toContain('Tämä on <u>valinta</u>');

    // An empty payload is a payload too: nothing is taken from the selection
    const probe = buildFixture({ task: { id: 'review', payload: '', instruction: 'Tarkistus: tyyli' } });
    expect(part(probe, 'payload')).toMatchObject({ state: 'empty', text: '', chars: 0, locked: true });
    expect(user(probe)).not.toContain('<luku>');
    expect(probe.blocked).toBeNull();
  });

  test('stripTodos: the four cases of the example in 3.3', () => {
    expect(stripTodos('Hän tuli. [TODO: tarkista kellonaika] Ovi kävi.\n[TODO: kirjoita kohtaus]\n\n– Niin [TODO: x], hän sanoi.\n[TODO: auki'))
      .toBe('Hän tuli. Ovi kävi.\n\n– Niin, hän sanoi.\n[TODO: auki');

    // One by one
    expect(stripTodos('Hän tuli. [TODO: tarkista kellonaika] Ovi kävi.')).toBe('Hän tuli. Ovi kävi.');
    expect(stripTodos('Ensin.\n[TODO: kirjoita kohtaus]\nSitten.')).toBe('Ensin.\nSitten.');
    expect(stripTodos('Ensin.\n\nSitten.')).toBe('Ensin.\n\nSitten.');
    expect(stripTodos('– Niin [TODO: x], hän sanoi.')).toBe('– Niin, hän sanoi.');
    expect(stripTodos('[TODO: auki')).toBe('[TODO: auki');

    // Other places a note can stand in
    expect(stripTodos('[TODO: alku] Teksti jatkuu.')).toBe('Teksti jatkuu.');
    expect(stripTodos('Teksti loppuu. [TODO: loppu]')).toBe('Teksti loppuu.');
    expect(stripTodos('Yksi [TODO: a] [TODO: b] kaksi.')).toBe('Yksi kaksi.');
    expect(stripTodos('Miksi [TODO: syy]? Siksi [TODO: b]…')).toBe('Miksi? Siksi…');
    expect(stripTodos('  [TODO: a] [TODO: b]  ')).toBe('');
    // Spacing the author typed elsewhere on the line is not touched
    expect(stripTodos('Hän sanoi … ja  lähti. [TODO: x]')).toBe('Hän sanoi … ja  lähti.');
    expect(stripTodos('')).toBe('');
    expect(stripTodos(undefined)).toBe('');
  });

  test('the summary field order: synopsis, then synopsisManual, then synopsisAI', () => {
    expect(readSummary({ synopsis: ' Yksi. ', synopsisManual: 'Kaksi.', synopsisAI: 'Kolme.' })).toBe('Yksi.');
    expect(readSummary({ synopsis: '  ', synopsisManual: 'Kaksi.', synopsisAI: 'Kolme.' })).toBe('Kaksi.');
    expect(readSummary({ synopsis: '', synopsisAI: 'Kolme.' })).toBe('Kolme.');
    expect(readSummary({ synopsis: null, synopsisManual: 5 })).toBe('');
    expect(readSummary({})).toBe('');
    expect(readSummary(undefined)).toBe('');

    // And the builder reads through it
    const project = makeProject();
    project.structure[0] = { id: 'c1', title: 'Saapuminen', content: 'x', synopsis: '', synopsisManual: 'Käsin kirjoitettu.', synopsisAI: 'Koneen kirjoittama.' };
    expect(part(buildFixture({ project }), 'summaries').text.split('\n')[0]).toBe('Luku 1: Saapuminen – Käsin kirjoitettu.');
  });

  test('summaries over the limit lose the oldest first and the label shows the ranges sent ("tiivistelmät (luvut 5–9)")', () => {
    const structure = [];
    for (let n = 1; n <= 9; n++) {
      structure.push({ id: `k${n}`, title: `Osa ${n}`, content: 'x', synopsis: `Tapahtuma numero ${n} kuvataan tässä.` });
    }
    structure.push({ id: 'k10', title: 'Viimeinen', content: 'Tässä on valittu teksti.' });
    const project = makeProject({ structure, codex: [] });
    const lineOf = (n) => `Luku ${n}: Osa ${n} – Tapahtuma numero ${n} kuvataan tässä.`;
    const call = (limits) => buildContext({ task: { id: 'edit', limits }, project, chapterId: 'k10', selection: { start: 0, end: 5 } });

    // Each line is 50 characters; five lines with their line breaks are 254
    expect(lineOf(5)).toHaveLength(50);
    const built = call({ summaries: 254 });
    const summaries = part(built, 'summaries');
    expect(summaries.label).toBe('tiivistelmät (luvut 5–9)');
    expect(summaries.state).toBe('cut');
    expect(summaries.text).toBe([5, 6, 7, 8, 9].map(lineOf).join('\n'));
    expect(summaries.fullChars).toBe([1, 2, 3, 4, 5, 6, 7, 8, 9].map(lineOf).join('\n').length);
    expect(describeParts(built).line).toContain('tiivistelmät (luvut 5–9) 254');
    // What did not fit is named by the chapters left out, not by those sent (P9 follow-up, review A-01: the line read
    // 'tiivistelmät (luku 4; osa)' when chapter 4's went and chapter 1's did not)
    expect(describeParts(built).dropped).toBe('Ei mahtunut: tiivistelmät (luvut 1–4)');
    expect(part(built, 'summaries').leftOutChapters).toEqual([1, 2, 3, 4]);
    // The limit is not the budget: nothing was touched by the drop order
    expect(built.dropped).toEqual([]);

    expect(part(call({ summaries: 253 }), 'summaries').label).toBe('tiivistelmät (luvut 6–9)');
    expect(describeParts(call({ summaries: 253 })).dropped).toBe('Ei mahtunut: tiivistelmät (luvut 1–5)');
    // A limit under one line leaves nothing, and the part says so; the line names every chapter left out
    expect(part(call({ summaries: 49 }), 'summaries')).toMatchObject({ label: 'tiivistelmät', state: 'dropped', text: '', items: [] });
    expect(describeParts(call({ summaries: 49 })).dropped).toBe('Ei mahtunut: tiivistelmät (luvut 1–9)');
    expect(part(call({ summaries: 6000 }), 'summaries')).toMatchObject({ label: 'tiivistelmät (luvut 1–9)', state: 'sent' });
    expect(part(call({ summaries: 6000 }), 'summaries').leftOutChapters).toBeUndefined();
    expect(describeParts(call({ summaries: 6000 })).dropped).toBe('');

    // Ranges with gaps: chapters without a summary and excluded ones are left out of the label
    project.structure[3].synopsis = '';
    const gaps = buildContext({ task: 'edit', project, chapterId: 'k10', selection: { start: 0, end: 5 }, exclude: ['summary:k8'] });
    expect(part(gaps, 'summaries').label).toBe('tiivistelmät (luvut 1–3, 5–7, 9)');
    // … and out of what did not fit: a chapter without a summary, or one the author switched off, was never offered
    const gapsCut = buildContext({ task: { id: 'edit', limits: { summaries: 160 } }, project, chapterId: 'k10', selection: { start: 0, end: 5 }, exclude: ['summary:k8'] });
    expect(part(gapsCut, 'summaries').label).toBe('tiivistelmät (luvut 6–7, 9)');
    expect(describeParts(gapsCut).dropped).toBe('Ei mahtunut: tiivistelmät (luvut 1–3, 5)');

    // A long summary is one line of at most 600 characters
    project.structure[0].synopsis = `${'Pitkä virke toistuu tässä monta kertaa. '.repeat(30)}\nToinen rivi.`;
    const first = part(buildContext({ task: 'edit', project, chapterId: 'k10', selection: { start: 0, end: 5 } }), 'summaries').items[0];
    expect(first.text.startsWith('Luku 1: Osa 1 – Pitkä virke toistuu')).toBe(true);
    expect(first.text).not.toContain('\n');
    expect(first.text.length).toBeLessThanOrEqual('Luku 1: Osa 1 – '.length + 600);
    expect(first.text.endsWith('monta kertaa. …')).toBe(true);
  });

  test('a dialogue line "– Tuletko sinä jo?" is kept whole with its dash', () => {
    // Room for the last line only: it is never split to fill the rest
    const built = buildFixture({ task: { id: 'edit', limits: { before: 100 }, instruction: 'Tiivistä.' } });
    expect(part(built, 'before').text).toBe('– Tuletko sinä jo? Mari kysyi.');
    expect(part(built, 'before')).toMatchObject({ state: 'sent', fullChars: 480 });
    expect(user(built)).toContain('<edeltava_teksti>\n– Tuletko sinä jo? Mari kysyi.\n</edeltava_teksti>');

    expect(tailLines('Pitkä kertova kappale ennen repliikkiä.\n– Tuletko sinä jo?', 30)).toBe('– Tuletko sinä jo?');
    expect(headLines('– Tuletko sinä jo?\nPitkä kertova kappale repliikin jälkeen.', 30)).toBe('– Tuletko sinä jo?');
  });

  test('” and – in the text arrive unchanged', () => {
    const project = makeProject();
    project.structure[3].content = [
      '”Äiti”, hän sanoi – ja lähti. Yö oli pitkä…',
      '– Älä mene, Åke huusi. ”Ei vielä!”',
      'Kolmas kappale – täynnä ”lainauksia” ja ajatusviivoja – loppui näin.'
    ].join('\n');
    const content = project.structure[3].content;
    const start = content.indexOf('– Älä mene');
    const end = content.indexOf('\nKolmas');
    const built = buildContext({ task: { id: 'edit', instruction: 'Säilytä ”tyyli” – kiitos.' }, project, chapterId: 'c4', selection: { start, end } });

    expect(user(built)).toContain('<edeltava_teksti>\n”Äiti”, hän sanoi – ja lähti. Yö oli pitkä…\n</edeltava_teksti>');
    expect(user(built)).toContain('<valinta>\n– Älä mene, Åke huusi. ”Ei vielä!”\n</valinta>');
    expect(user(built)).toContain('<seuraava_teksti>\nKolmas kappale – täynnä ”lainauksia” ja ajatusviivoja – loppui näin.\n</seuraava_teksti>');
    expect(user(built)).toContain('<ohje>\nSäilytä ”tyyli” – kiitos.\n</ohje>');
    expect(sent(built)).not.toMatch(/["']Äiti|--/);
  });

  test('tailLines and headLines: whole lines only; the three examples for an over-long single line', () => {
    expect(tailLines('Eka rivi.\nToka rivi on pidempi.\n– Kolmas?', 30)).toBe('– Kolmas?');
    expect(tailLines('Yksi pitkä kappale. Toinen virke tässä. Kolmas virke lopussa.', 40)).toBe('… Kolmas virke lopussa.');
    expect(headLines('Yksi pitkä kappale. Toinen virke tässä. Kolmas virke lopussa.', 40)).toBe('Yksi pitkä kappale. …');

    // Whole lines: as many as fit, counted from the right end
    const text = 'Eka rivi.\nToka rivi on pidempi.\n– Kolmas?';
    expect(tailLines(text, 41)).toBe(text);
    expect(tailLines(text, 40)).toBe('Toka rivi on pidempi.\n– Kolmas?');
    expect(tailLines(text, 31)).toBe('Toka rivi on pidempi.\n– Kolmas?');
    expect(tailLines(text, 9)).toBe('– Kolmas?');
    expect(headLines(text, 41)).toBe(text);
    expect(headLines(text, 40)).toBe('Eka rivi.\nToka rivi on pidempi.');
    expect(headLines(text, 31)).toBe('Eka rivi.\nToka rivi on pidempi.');
    expect(headLines(text, 30)).toBe('Eka rivi.');
    expect(headLines(text, 9)).toBe('Eka rivi.');

    // Blank lines at the ends are not content; blank lines inside stay
    expect(tailLines('\n\nYksi.\n\nKaksi.\n \n', 100)).toBe('Yksi.\n\nKaksi.');
    expect(headLines('\n\nYksi.\n\nKaksi.\n \n', 100)).toBe('Yksi.\n\nKaksi.');
    expect(tailLines('Yksi.\n\nKaksi.', 8)).toBe('Kaksi.');
    expect(headLines('Yksi.\n\nKaksi.', 8)).toBe('Yksi.');

    // No sentence start in reach: a word start; a closing quotation mark belongs to the sentence before
    expect(tailLines('Sana toinen kolmas neljäs viides', 16)).toBe('… neljäs viides');
    expect(headLines('Sana toinen kolmas neljäs viides', 16)).toBe('Sana toinen …');
    expect(tailLines('”Mene pois!” Hän kääntyi ja lähti kotiin.', 32)).toBe('… Hän kääntyi ja lähti kotiin.');
    expect(headLines('Hän kääntyi. ”Mene pois!” Sitten hän lähti kotiin.', 30)).toBe('Hän kääntyi. ”Mene pois!” …');
    // A cut that lands exactly on a sentence boundary loses nothing more
    expect(tailLines('Alku on tässä. Loppu on tässä.', 17)).toBe('… Loppu on tässä.');
    expect(headLines('Alku on tässä. Loppu on tässä.', 16)).toBe('Alku on tässä. …');

    // Nothing sensible fits
    expect(tailLines('Yhtäpitkääsanaailmanvälejä', 10)).toBe('');
    expect(headLines('Yhtäpitkääsanaailmanvälejä', 10)).toBe('');
    expect(tailLines('Kaksi sanaa', 2)).toBe('');
    expect(headLines('Kaksi sanaa', 2)).toBe('');
    for (const max of [0, -5, undefined]) {
      expect(tailLines('Teksti.', max)).toBe('');
      expect(headLines('Teksti.', max)).toBe('');
    }
    for (const nothing of ['', '  \n ', undefined, null]) {
      expect(tailLines(nothing, 100)).toBe('');
      expect(headLines(nothing, 100)).toBe('');
    }

    // The result never exceeds the limit
    const long = `${para(3, 'Rivi')}\n${'Pitkä virke ilman loppua jatkuu ja jatkuu. '.repeat(8).trim()}`;
    for (let max = 0; max <= long.length + 5; max += 7) {
      expect(tailLines(long, max).length).toBeLessThanOrEqual(max);
      expect(headLines(long, max).length).toBeLessThanOrEqual(max);
    }
  });

  test('CRLF text is treated like LF text', () => {
    const lf = makeProject();
    const crlf = makeProject();
    crlf.structure[3].content = crlf.structure[3].content.replace(/\n/g, '\r\n');
    crlf.structure[0].synopsis = 'Sisarukset saapuvat saarelle.\r\n[TODO: tarkista lautan aikataulu]';

    // The offsets are those of the editor, where a line break is one character
    const selection = selectionOf(lf);
    const fromLf = buildFixture({ project: lf, selection });
    const fromCrlf = buildFixture({ project: crlf, selection });
    expect(fromCrlf.system).toBe(fromLf.system);
    expect(user(fromCrlf)).toBe(user(fromLf));
    expect(sent(fromCrlf)).not.toContain('\r');
    expect(fromCrlf.totalChars).toBe(1835);

    // The same for a text handed in by the caller
    const live = buildFixture({ project: lf, selection, text: crlf.structure[3].content });
    expect(user(live)).toBe(user(fromLf));

    // A lone carriage return (old Mac files) is a line break as well
    const cr = buildFixture({ project: lf, selection, text: lf.structure[3].content.replace(/\n/g, '\r') });
    expect(user(cr)).toBe(user(fromLf));
    expect(sent(cr)).not.toContain('\r');
  });
});

describe('budget', () => {
  test('no budget given: 5 000 tokens at 2.7 characters with the 0.9 margin gives budgetTokens 4 500', () => {
    expect(buildFixture().budgetTokens).toBe(4500);
    expect(buildFixture().charsPerToken).toBe(2.7);
    expect(buildFixture({ budget: {} }).budgetTokens).toBe(4500);
    expect(buildFixture({ budget: undefined }).budgetTokens).toBe(4500);
    expect(buildFixture({ budget: null }).budgetTokens).toBe(4500);
    expect(UNCALIBRATED_MARGIN).toBe(0.9);
    expect(describeParts(buildFixture()).total).toBe(`noin 680 / 4${NBSP}500 tokenia`);
    expect(buildFixture().totalTokens).toBe(Math.ceil(1835 / 2.7));
  });

  test('cluster A\'s budget object is read: promptBudgetChars wins over promptBudgetTokens', () => {
    const budget = {
      model: 'malli', window: 32000, headroom: 2000, maxTokensSent: 3024,
      promptBudgetTokens: 28776, charsPerToken: 2.5, promptBudgetChars: 50000, calibrated: true
    };
    const built = buildFixture({ budget });
    expect(built.charsPerToken).toBe(2.5);
    // 50 000 characters, not 28 776 × 2.5 = 71 940
    expect(built.budgetTokens).toBe(20000);
    expect(built.totalTokens).toBe(Math.ceil(1835 / 2.5));
    expect(part(built, 'payload').tokens).toBe(Math.ceil(85 / 2.5));

    // Without promptBudgetChars the tokens are turned into characters at the given rate
    expect(buildFixture({ budget: { promptBudgetTokens: 1000, charsPerToken: 2.5, calibrated: true } }).budgetTokens).toBe(1000);
    // … and the product is rounded to the nearest character: 3 × 0.5 = 1.5 → 2 characters → 4 tokens
    // (cut to 1 it would be 2), 4 × 0.3 = 1.2 → 1 character → 3 tokens (raised to 2 it would be 7)
    expect(buildFixture({ budget: { promptBudgetTokens: 3, charsPerToken: 0.5, calibrated: true } }).budgetTokens).toBe(4);
    expect(buildFixture({ budget: { promptBudgetTokens: 4, charsPerToken: 0.3, calibrated: true } }).budgetTokens).toBe(3);
    // 1 001 × 2.7 = 2 702.7 → 2 703 characters, of which the margin leaves floor(2 432.7) = 2 432
    expect(buildFixture({ budget: { promptBudgetTokens: 1001 } }).budgetTokens).toBe(901);
    expect(buildFixture({ budget: { promptBudgetTokens: 1000, calibrated: true } })).toMatchObject({ budgetTokens: 1000, charsPerToken: 2.7 });
    // A rate of zero or less falls back to 2.7
    expect(buildFixture({ budget: { promptBudgetTokens: 1000, charsPerToken: 0, calibrated: true } }).charsPerToken).toBe(2.7);
    // Values that are not numbers count as not given
    expect(buildFixture({ budget: { promptBudgetChars: 'paljon', promptBudgetTokens: null, charsPerToken: '3', calibrated: true } }))
      .toMatchObject({ budgetTokens: 5000, charsPerToken: 2.7, overBudget: false });
    expect(buildFixture({ budget: { promptBudgetChars: Number.NaN, promptBudgetTokens: 2000, charsPerToken: 2, calibrated: true } }).budgetTokens).toBe(2000);
    // A budget of zero characters is a budget, not a missing value
    expect(buildFixture({ budget: { promptBudgetChars: 0, charsPerToken: 3, calibrated: true } })).toMatchObject({ budgetTokens: 0, overBudget: true });
  });

  test('a calibrated budget is used as given; any other budget gets the 0.9 margin', () => {
    const calibrated = buildFixture({ budget: { promptBudgetChars: 3000, charsPerToken: 3, calibrated: true } });
    expect(calibrated.budgetTokens).toBe(1000);

    // The value 3 means nothing by itself any more: only the flag counts
    for (const flag of [false, undefined, 'true', 1]) {
      const other = buildFixture({ budget: { promptBudgetChars: 3000, charsPerToken: 3, calibrated: flag } });
      expect(other.budgetTokens).toBe(900);
    }
    expect(buildFixture({ budget: { promptBudgetChars: 3000, charsPerToken: 2.5 } }).budgetTokens).toBe(1080);

    // The spec's last example
    const example = buildFixture({ include: ['codex:d'], budget: { promptBudgetChars: 1500, charsPerToken: 2.5, calibrated: true } });
    expect(example.budgetTokens).toBe(600);
    expect(example.dropped).toEqual(['summaries', 'after']);
    expect(part(example, 'summaries').state).toBe('dropped');
    expect(part(example, 'after')).toMatchObject({ state: 'cut', chars: 76 });
    // The same characters without the flag: the margin takes a tenth and more has to go
    const unflagged = buildFixture({ include: ['codex:d'], budget: { promptBudgetChars: 1500, charsPerToken: 2.5 } });
    expect(unflagged.budgetTokens).toBe(540);
    expect(unflagged.totalChars).toBeLessThanOrEqual(1350);
    expect(part(unflagged, 'after').state).toBe('dropped');
  });

  test('task.overheadChars is subtracted from the budget', () => {
    const budget = { promptBudgetChars: 3000, charsPerToken: 3, calibrated: true };
    const plain = buildFixture({ budget });
    const withOverhead = buildFixture({ budget, task: { id: 'edit', instruction: 'Tiivistä.', overheadChars: 1500 } });
    expect(plain.budgetTokens).toBe(1000);
    expect(plain.dropped).toEqual([]);
    expect(withOverhead.budgetTokens).toBe(500);
    expect(withOverhead.totalChars).toBeLessThanOrEqual(1500);
    expect(withOverhead.dropped).toEqual(['summaries', 'after']);

    // More overhead than budget: zero, never negative
    const none = buildFixture({ budget, task: { id: 'edit', instruction: 'Tiivistä.', overheadChars: 5000 } });
    expect(none).toMatchObject({ budgetTokens: 0, overBudget: true });
    // With the margin: floor(3000 × 0.9) − 700 = 2000
    expect(buildFixture({ budget: { promptBudgetChars: 3000, charsPerToken: 2 }, task: { id: 'edit', overheadChars: 700 } }).budgetTokens).toBe(1000);
  });

  test('the drop order table above, row by row', () => {
    const allSent = {
      task: 'sent', style: 'sent', brief: 'sent', avoid: 'sent', codexAlways: 'sent', summaries: 'sent',
      codexMentioned: 'sent', codexManual: 'sent', before: 'sent', payload: 'sent', after: 'sent', instruction: 'sent'
    };

    // 876: nothing dropped
    let built = buildAt(876);
    expect(built.budgetTokens).toBe(657);
    expect(built.dropped).toEqual([]);
    expect(states(built)).toEqual(allSent);
    expect(built.totalChars).toBe(1835);

    // 776: summaries dropped
    built = buildAt(776);
    expect(built.budgetTokens).toBe(582);
    expect(built.dropped).toEqual(['summaries']);
    expect(states(built)).toEqual({ ...allSent, summaries: 'dropped' });
    expect(user(built)).not.toContain('<aiemmat_luvut>');

    // 676: + after cut to one line (76 characters)
    built = buildAt(676);
    expect(built.budgetTokens).toBe(507);
    expect(built.dropped).toEqual(['summaries', 'after']);
    expect(states(built)).toEqual({ ...allSent, summaries: 'dropped', after: 'cut' });
    expect(part(built, 'after')).toMatchObject({ chars: 76, fullChars: 307 });
    expect(part(built, 'after').text).toBe('Jälkeen 1. Aamulla satama oli hiljainen, ja lokit kiertelivät laiturin yllä.');

    // 626: + after dropped
    built = buildAt(626);
    expect(built.budgetTokens).toBe(469);
    expect(built.dropped).toEqual(['summaries', 'after']);
    expect(states(built)).toEqual({ ...allSent, summaries: 'dropped', after: 'dropped' });
    expect(user(built)).not.toContain('<seuraava_teksti>');

    // 576: + codexMentioned dropped
    built = buildAt(576);
    expect(built.budgetTokens).toBe(432);
    expect(built.dropped).toEqual(['summaries', 'after', 'codexMentioned']);
    expect(states(built)).toEqual({ ...allSent, summaries: 'dropped', after: 'dropped', codexMentioned: 'dropped' });

    // 536: + before cut (405 of 480): the farthest line went
    built = buildAt(536);
    expect(built.budgetTokens).toBe(402);
    expect(built.dropped).toEqual(['summaries', 'after', 'codexMentioned', 'before']);
    expect(states(built)).toEqual({ ...allSent, summaries: 'dropped', after: 'dropped', codexMentioned: 'dropped', before: 'cut' });
    expect(part(built, 'before')).toMatchObject({ chars: 405, fullChars: 480 });
    expect(part(built, 'before').text.startsWith('Ennen 2. ')).toBe(true);
    expect(part(built, 'before').text.endsWith('– Tuletko sinä jo? Mari kysyi.')).toBe(true);

    // 276: before, codexAlways, codexManual dropped too; style, brief and avoid still sent
    built = buildAt(276);
    expect(built.budgetTokens).toBe(207);
    expect(built.dropped).toEqual(['summaries', 'after', 'codexMentioned', 'before', 'codexAlways', 'codexManual']);
    expect(states(built)).toEqual({
      ...allSent, summaries: 'dropped', after: 'dropped', codexMentioned: 'dropped', before: 'dropped', codexAlways: 'dropped', codexManual: 'dropped'
    });
    expect(built.system).toContain('<tyyliohje>');
    expect(built.system).toContain('<kirjan_ydin>');
    expect(built.system).toContain('<valtettavat_sanat>');

    // 120: style, brief and avoid dropped as well; only rules, working text and instruction are sent (83 tokens)
    built = buildAt(120);
    expect(built.budgetTokens).toBe(90);
    expect(built.dropped).toEqual(['summaries', 'after', 'codexMentioned', 'before', 'codexAlways', 'codexManual', 'avoid', 'brief', 'style']);
    expect(built.parts.filter(item => item.state === 'sent').map(item => item.id)).toEqual(['task', 'payload', 'instruction']);
    expect(built.totalTokens).toBe(83);
    expect(built.overBudget).toBe(false);
    expect(built.system).toBe('Olet kirjailijan toimittaja. Muokkaat vain annettua tekstiä kirjailijan ohjeen mukaan.\nKirjoita ja vastaa suomeksi.');
    expect(user(built)).toBe(`<valinta>\n${SELECTED}\n</valinta>\n\n<ohje>\nTiivistä.\n</ohje>`);

    // 60: overBudget
    built = buildAt(60);
    expect(built.budgetTokens).toBe(45);
    expect(built.overBudget).toBe(true);

    // The summaries go before the entries of Jatkuvuuskirja (stage P5): the entries are more exact
    expect(DROP_ORDER).toEqual([
      'summaries', 'chapterSummary', 'ledgerState', 'ledgerOpen', 'after', 'codexMentioned', 'ledger', 'before',
      'codexAlways', 'codexManual', 'names', 'avoid', 'brief', 'style'
    ]);
  });

  test('each part shrinks from its far end: the oldest summary and the last entry go first', () => {
    const at = (chars, extra = {}) => buildFixture({ include: ['codex:d'], budget: { promptBudgetChars: chars, charsPerToken: 3, calibrated: true }, ...extra });

    // Ten characters short: the summary of chapter 1 goes, chapter 3 stays
    const oneLess = at(1825);
    expect(oneLess.dropped).toEqual(['summaries']);
    expect(part(oneLess, 'summaries')).toMatchObject({ state: 'cut', label: 'tiivistelmät (luku 3)', text: 'Luku 3: Perintö – Testamentti luetaan.', fullChars: 89 });
    expect(part(oneLess, 'summaries').items.map(item => item.key)).toEqual(['summary:c3']);
    // The line under the row names the chapter whose summary the model did not see (P9 follow-up, review A-01)
    expect(describeParts(oneLess).dropped).toBe('Ei mahtunut: tiivistelmät (luku 1)');
    expect(oneLess.totalChars).toBe(1835 - 51);

    // Entries: the last of the list first. Two always entries, room for one.
    const project = makeProject();
    project.codex.push({ id: 'f', type: 'paikka', name: 'Saari', aliases: [], exclude: [], description: 'Pieni saari ulkomerellä.', notes: '', state: 'always' });
    const all = buildFixture({ project, include: ['codex:d'], exclude: ['summaries', 'after', 'codexMentioned', 'before'] });
    expect(part(all, 'codexAlways').items.map(item => item.key)).toEqual(['codex:a', 'codex:f']);
    const tight = buildFixture({
      project,
      include: ['codex:d'],
      exclude: ['summaries', 'after', 'codexMentioned', 'before'],
      budget: { promptBudgetChars: all.totalChars - 1, charsPerToken: 3, calibrated: true }
    });
    expect(tight.dropped).toEqual(['codexAlways']);
    expect(part(tight, 'codexAlways')).toMatchObject({ state: 'cut', text: 'Mari (hahmo): Vanhin sisar, 41, merikapteeni.' });
    expect(part(tight, 'codexManual').state).toBe('sent');
  });

  test('chapterSummary is dropped right after summaries', () => {
    const project = makeProject();
    project.structure[3].synopsis = 'Myrsky nousee ja sisarukset jäävät saareen.';
    const call = (chars, exclude = []) => buildContext({
      task: { id: 'write', instruction: 'Jatka.' },
      project,
      chapterId: 'c4',
      cursor: selectionOf(project).start,
      exclude,
      budget: { promptBudgetChars: chars, charsPerToken: 3, calibrated: true }
    });

    const everything = call(100000);
    const withoutSummaries = call(100000, ['summaries']);
    expect(everything.dropped).toEqual([]);
    expect(part(everything, 'chapterSummary').state).toBe('sent');

    // One character short: the summaries of earlier chapters go, the chapter's own stays
    const first = call(everything.totalChars - 1);
    expect(first.dropped).toEqual(['summaries']);
    expect(part(first, 'chapterSummary').state).toBe('sent');

    // One character short again: the chapter's own summary goes next, whole, and the text after is untouched
    const second = call(withoutSummaries.totalChars - 1);
    expect(second.dropped).toEqual(['summaries', 'chapterSummary']);
    expect(part(second, 'chapterSummary')).toMatchObject({ state: 'dropped', text: '', chars: 0, fullChars: 43 });
    expect(part(second, 'after').state).toBe('sent');
    expect(part(second, 'before').state).toBe('sent');
    expect(user(second)).not.toContain('<luvun_tiivistelma>');
    expect(describeParts(second).dropped).toBe('Ei mahtunut: tiivistelmät (luvut 1, 3), luvun tiivistelmä');
  });

  test('names, avoid, brief and style are dropped whole, never cut', () => {
    const project = makeProject();
    project.style = `${project.style}\n${'Toinen sääntö on tämä. '.repeat(40).trim()}`;
    const textOf = (id) => part(buildFixture({ project, include: ['codex:d'] }), id).text;
    const full = { style: textOf('style'), brief: textOf('brief'), avoid: textOf('avoid') };

    for (let chars = 200; chars <= 3200; chars += 13) {
      const built = buildFixture({ project, include: ['codex:d'], budget: { promptBudgetChars: chars, charsPerToken: 3, calibrated: true } });
      for (const id of ['style', 'brief', 'avoid']) {
        const item = part(built, id);
        expect(['sent', 'dropped']).toContain(item.state);
        expect(item.text).toBe(item.state === 'sent' ? full[id] : '');
      }
    }

    // The same for the list of names of a proofread task
    const names = 'Erisnimet ja termit, joita ei korjata: Mari, Satama, Pekka';
    const seen = new Set();
    for (let chars = 150; chars <= 1000; chars += 7) {
      const built = buildFixture({ project: makeProject(), task: 'proofread', include: [], budget: { promptBudgetChars: chars, charsPerToken: 3, calibrated: true } });
      const item = part(built, 'names');
      expect(['sent', 'dropped']).toContain(item.state);
      expect(item.text).toBe(item.state === 'sent' ? names : '');
      seen.add(item.state);
      // names goes before style
      if (part(built, 'style').state === 'dropped') expect(item.state).toBe('dropped');
    }
    expect(seen).toEqual(new Set(['sent', 'dropped']));
  });

  test('the working text and the instruction are never dropped; when they alone exceed the budget, overBudget is true and every other part is dropped', () => {
    const built = buildAt(60);
    expect(built.overBudget).toBe(true);
    expect(states(built)).toEqual({
      task: 'sent', style: 'dropped', brief: 'dropped', avoid: 'dropped', codexAlways: 'dropped', summaries: 'dropped',
      codexMentioned: 'dropped', codexManual: 'dropped', before: 'dropped', payload: 'sent', after: 'dropped', instruction: 'sent'
    });
    expect(built.dropped).toEqual(['summaries', 'after', 'codexMentioned', 'before', 'codexAlways', 'codexManual', 'avoid', 'brief', 'style']);
    expect(part(built, 'payload').text).toBe(SELECTED);
    expect(part(built, 'instruction').text).toBe('Tiivistä.');
    expect(user(built)).toBe(`<valinta>\n${SELECTED}\n</valinta>\n\n<ohje>\nTiivistä.\n</ohje>`);
    expect(built.totalChars).toBe(247);
    expect(built.totalChars).toBeGreaterThan(135);
    expect(built.blocked).toBeNull();

    // At every budget the three locked parts are whole
    for (let chars = 0; chars <= 2000; chars += 50) {
      const any = buildFixture({ budget: { promptBudgetChars: chars, charsPerToken: 3, calibrated: true } });
      for (const id of ['task', 'payload', 'instruction']) expect(part(any, id)).toMatchObject({ state: 'sent', locked: true });
      expect(any.system.startsWith('Olet kirjailijan toimittaja.')).toBe(true);
      expect(user(any)).toContain(SELECTED);
      expect(user(any)).toContain('<ohje>\nTiivistä.\n</ohje>');
      // 247 characters are the fixed size
      expect(any.overBudget).toBe(chars < 247);
    }
  });

  test('the total never exceeds the budget unless overBudget', () => {
    const project = makeProject();
    project.structure[3].synopsis = 'Myrsky nousee.';
    let cuts = 0;
    for (const task of ['edit', 'write', 'proofread', 'review']) {
      for (let chars = 0; chars <= 2100; chars += 11) {
        const built = buildFixture({ project, task: { id: task, instruction: 'Tiivistä.' }, budget: { promptBudgetChars: chars, charsPerToken: 3, calibrated: true } });
        expect(built.totalChars).toBe(built.system.length + user(built).length);
        if (!built.overBudget) expect(built.totalChars).toBeLessThanOrEqual(chars);
        cuts += built.parts.filter(item => item.state === 'cut').length;

        // What the drop order touched is exactly what is cut or dropped
        const touched = built.parts.filter(item => item.state === 'cut' || item.state === 'dropped').map(item => item.id).sort();
        expect(built.dropped.slice().sort()).toEqual(touched);
        // … and it was touched in the fixed order
        const order = built.dropped.map(id => DROP_ORDER.indexOf(id));
        expect(order).toEqual(order.slice().sort((a, b) => a - b));
      }
    }
    expect(cuts).toBeGreaterThan(20);
  });

  test('exclude removes a part and marks it excluded; a locked part cannot be excluded', () => {
    const built = buildFixture({ exclude: ['style', 'before', 'summaries', 'codexMentioned', 'task', 'payload', 'instruction'] });

    for (const id of ['style', 'before', 'summaries', 'codexMentioned']) {
      expect(part(built, id)).toMatchObject({ state: 'excluded', text: '', chars: 0, tokens: 0 });
      expect(part(built, id).fullChars).toBeGreaterThan(0);
    }
    expect(part(built, 'summaries')).toMatchObject({ label: 'tiivistelmät', items: [], fullChars: 89 });
    expect(part(built, 'before').fullChars).toBe(480);
    for (const tag of ['tyyliohje', 'edeltava_teksti', 'aiemmat_luvut', 'tarinakansio_mainitut']) expect(sent(built)).not.toContain(`<${tag}>`);

    for (const id of ['task', 'payload', 'instruction']) expect(part(built, id).state).toBe('sent');
    expect(built.system.startsWith('Olet kirjailijan toimittaja.')).toBe(true);
    expect(user(built)).toContain('<valinta>');
    expect(user(built)).toContain('<ohje>');

    // Excluded is not "did not fit"
    expect(built.dropped).toEqual([]);
    expect(describeParts(built).dropped).toBe('');
    expect(describeParts(built).line).toBe('Lähetetään: valinta 85 · ympäröivä teksti 307 · käsikirjoituksen ydin 78 · vältettävät sanat 59 · Tarinakansio 81 · oma ohje 9');

    // An excluded before or after is not searched for mentions: Satama is only there
    const project = makeProject();
    project.structure[3].content = project.structure[3].content.replace('kuului satamasta', 'kuului rannasta');
    const searched = buildFixture({ project });
    expect(part(searched, 'codexMentioned').items.map(item => item.key)).toEqual(['codex:b', 'codex:c']);
    const notSearched = buildFixture({ project, exclude: ['before', 'after'] });
    expect(part(notSearched, 'codexMentioned').items.map(item => item.key)).toEqual(['codex:c']);

    // Every optional part can be switched off, also the entries added by hand
    const all = buildFixture({ exclude: DROP_ORDER });
    expect(all.parts.filter(item => item.state !== 'excluded').map(item => item.id)).toEqual(['task', 'payload', 'instruction']);
    expect(all.totalChars).toBe(247);
  });

  test('mentions are looked for in the working text, the text around it and the instruction', () => {
    const project = makeProject({
      codex: [{ id: 'k', type: 'esine', name: 'Kirje', aliases: [], exclude: [], description: 'Isän kirje.', notes: '', state: 'mentioned' }]
    });
    project.structure[3].content = 'Hän avasi laatikon.';
    const build = (task, extra = {}) => buildContext({ task, project, chapterId: 'c4', selection: { start: 0, end: 19 }, ...extra });

    // Named nowhere: not sent
    expect(part(build({ id: 'edit', instruction: 'Tiivistä.' }), 'codexMentioned')).toBeUndefined();

    // Named only in the author's instruction
    const byInstruction = build({ id: 'edit', instruction: 'Mainitse Kirje tässä.' });
    expect(part(byInstruction, 'codexMentioned')).toMatchObject({ state: 'sent', text: 'Kirje (esine): Isän kirje.' });
    expect(user(byInstruction)).toContain('<tarinakansio_mainitut>\nKirje (esine): Isän kirje.\n</tarinakansio_mainitut>');

    // Named only in a payload the caller made
    expect(part(build({ id: 'edit', payload: 'Kirjeen kuori oli auki.' }), 'codexMentioned').text).toBe('Kirje (esine): Isän kirje.');

    // Named only in the text before, in italics
    const live = '_Kirjettä_ ei löytynyt.\nHän avasi laatikon.';
    const byBefore = build({ id: 'edit', instruction: 'Tiivistä.' }, { text: live, selection: { start: live.indexOf('Hän'), end: live.length } });
    expect(part(byBefore, 'before').text).toBe('_Kirjettä_ ei löytynyt.');
    expect(part(byBefore, 'codexMentioned').text).toBe('Kirje (esine): Isän kirje.');
  });

  test('exclude with codex:<id> and summary:<chapterId> removes one item', () => {
    const built = buildFixture({ exclude: ['codex:b', 'summary:c1'] });
    expect(part(built, 'codexMentioned')).toMatchObject({ state: 'sent', text: 'Pekka (hahmo): Nuorin veli.' });
    expect(part(built, 'codexMentioned').items.map(item => item.key)).toEqual(['codex:c']);
    expect(part(built, 'summaries')).toMatchObject({ state: 'sent', label: 'tiivistelmät (luku 3)', text: 'Luku 3: Perintö – Testamentti luetaan.' });
    expect(sent(built)).not.toContain('Pieni kalasatama');
    expect(sent(built)).not.toContain('Saapuminen');

    // The always entry and the one added by hand, one by one
    const others = buildFixture({ exclude: ['codex:a', 'codex:d'] });
    expect(part(others, 'codexAlways')).toBeUndefined();
    expect(part(others, 'codexManual')).toBeUndefined();
    expect(sent(others)).not.toContain('Mari (hahmo)');
    expect(sent(others)).not.toContain('Kirje (esine)');
  });

  test('a proofread task sends style, names and the text before, and no summaries or entries', () => {
    const built = buildFixture({ task: { id: 'proofread', payload: '1| Pekan ääni kuului satamasta.' }, include: [] });

    expect(built.parts.map(item => item.id)).toEqual(['task', 'style', 'names', 'before', 'payload']);
    expect(built.system).toBe([
      'Olet suomen kielen kielenhuoltaja. Korjaat vain virheet etkä muuta tyyliä.\nKirjoita ja vastaa suomeksi.',
      '<tyyliohje>\nLyhyet päälauseet. Ei huutomerkkejä. Vuoropuhelu ajatusviivalla.\n</tyyliohje>',
      '<erisnimet>\nErisnimet ja termit, joita ei korjata: Mari, Satama, Pekka\n</erisnimet>'
    ].join('\n\n'));
    expect(user(built)).toBe([
      `<edeltava_teksti>\n${para(6, 'Ennen')}\n– Tuletko sinä jo? Mari kysyi.\n</edeltava_teksti>`,
      '<kappaleet>\n1| Pekan ääni kuului satamasta.\n</kappaleet>'
    ].join('\n\n'));
    expect(part(built, 'names')).toMatchObject({ label: 'erisnimet', where: 'system', state: 'sent', locked: false });
    for (const absent of ['aiemmat_luvut', 'tarinakansio', 'kirjan_ydin', 'valtettavat_sanat', 'seuraava_teksti', 'merikapteeni', 'Nuorin veli']) {
      expect(sent(built)).not.toContain(absent);
    }
    expect(describeParts(built).line).toBe('Lähetetään: kappaleet 31 · ympäröivä teksti 480 · tyyliohje 64 · erisnimet 58');

    // The names line also lists an entry the author added by hand
    const added = buildFixture({ task: { id: 'proofread', payload: '1| Pekan ääni kuului satamasta.' }, include: ['codex:d'] });
    expect(part(added, 'names').text).toBe('Erisnimet ja termit, joita ei korjata: Mari, Satama, Pekka, Kirje');
    expect(added.system.endsWith('<erisnimet>\nErisnimet ja termit, joita ei korjata: Mari, Satama, Pekka, Kirje\n</erisnimet>')).toBe(true);

    // The limit of this profile: 600 characters before the working text
    const project = makeProject();
    project.structure[3].content = `${para(20, 'Alku')}\n${project.structure[3].content}`;
    const limited = buildFixture({ project, task: 'proofread', include: [] });
    expect(part(limited, 'before').chars).toBeLessThanOrEqual(600);
    expect(part(limited, 'before').text.split('\n')[0]).toMatch(/^(Alku|Ennen) \d+\. Aamulla/);
    expect(part(limited, 'before').fullChars).toBeGreaterThan(1500);
  });
});

describe('inputs', () => {
  test('text overrides the chapter\'s content', () => {
    const project = makeProject();
    const live = 'Tallennettua vanhempi teksti on poissa.\nElävä teksti on tässä. Valittu virke.\nJa loppu.';
    const start = live.indexOf('Valittu virke.');
    const built = buildContext({ task: { id: 'edit', instruction: 'Ohje.' }, project, chapterId: 'c4', text: live, selection: { start, end: start + 14 } });

    expect(part(built, 'payload').text).toBe('Valittu virke.');
    // The text before ends where the selection starts, mid-line here
    expect(part(built, 'before').text).toBe('Tallennettua vanhempi teksti on poissa.\nElävä teksti on tässä. ');
    expect(part(built, 'after').text).toBe('Ja loppu.');
    expect(sent(built)).not.toContain('Aamulla satama');
    // The project itself is not changed
    expect(project.structure[3].content.startsWith('Ennen 1.')).toBe(true);

    // An empty live text is a text: the stored content is not used instead
    const emptied = buildContext({ task: { id: 'write', instruction: 'Aloita luku.' }, project, chapterId: 'c4', text: '', cursor: 0 });
    expect(part(emptied, 'before')).toBeUndefined();
    expect(sent(emptied)).not.toContain('Aamulla satama');
  });

  test('selection is accepted as { start, end } and as { from, to }', () => {
    const project = makeProject();
    const { start, end } = selectionOf(project);
    const first = buildFixture({ project, selection: { start, end } });
    const second = buildFixture({ project, selection: { from: start, to: end } });
    expect(second).toEqual(first);
    expect(part(second, 'payload').text).toBe(SELECTED);

    // A selection made from right to left is the same selection
    expect(buildFixture({ project, selection: { start: end, end: start } })).toEqual(first);
    expect(buildFixture({ project, selection: { from: end, to: start } })).toEqual(first);
    // The cursor is used only when there is no selection
    expect(buildFixture({ project, selection: { start, end }, cursor: 3 })).toEqual(first);
    expect(part(buildFixture({ project, selection: null, cursor: start }), 'payload')).toMatchObject({ text: '', state: 'empty' });
  });

  test('offsets outside the text are clamped', () => {
    const project = makeProject({ codex: [] });
    project.structure[3].content = 'Lyhyt teksti.';
    const call = (extra) => buildContext({ task: 'edit', project, chapterId: 'c4', exclude: ['summaries'], ...extra });

    const all = call({ selection: { start: -50, end: 9999 } });
    expect(part(all, 'payload').text).toBe('Lyhyt teksti.');
    expect(part(all, 'before')).toBeUndefined();
    expect(part(all, 'after')).toBeUndefined();

    const tail = call({ selection: { from: 6, to: 400 } });
    expect(part(tail, 'payload').text).toBe('teksti.');
    expect(part(tail, 'before').text).toBe('Lyhyt ');

    const beyond = call({ task: 'write', cursor: 9999 });
    expect(part(beyond, 'before').text).toBe('Lyhyt teksti.');
    const negative = call({ task: 'write', cursor: -3 });
    expect(part(negative, 'after').text).toBe('Lyhyt teksti.');
    expect(part(negative, 'before')).toBeUndefined();

    // Offsets that are not numbers do not throw: the place is the end of the text
    const bad = call({ task: 'write', selection: { start: 'a', end: undefined }, cursor: Number.NaN });
    expect(part(bad, 'before').text).toBe('Lyhyt teksti.');
  });

  test('MESSAGES.noAI is the Finnish sentence of section 6', () => {
    expect(MESSAGES.noAI).toBe('Tämä luku on merkitty ”Ei tekoälylle”. Mitään ei lähetetä.');
    // The second sentence explains the word after a stale summary's label (long-manuscript stage P2)
    // The third is the row's line under the entries of Jatkuvuuskirja when not all of them fitted (ruling K-1)
    expect(Object.keys(MESSAGES)).toEqual(['noAI', 'staleSummary', 'ledgerLeftOut']);
    expect(MENTION_DETECTION).toBe(true);
  });

  test('an unknown chapter gives blocked no-chapter', () => {
    const project = makeProject();
    for (const chapterId of ['ei-ole', undefined, null]) {
      const built = buildContext({ task: 'edit', project, chapterId, selection: { start: 0, end: 5 } });
      expect(built).toMatchObject({ blocked: 'no-chapter', system: '', messages: [], parts: [], totalChars: 0, overBudget: false, dropped: [] });
    }
    expect(buildContext({ task: 'edit', project: null, chapterId: 'c4' }).blocked).toBe('no-chapter');
    expect(buildContext({ task: 'edit', project: {}, chapterId: 'c4' }).blocked).toBe('no-chapter');
    expect(buildContext().blocked).toBe('no-chapter');
  });

  test('nothing to say gives blocked empty', () => {
    const project = { language: 'fi', structure: [{ id: 'c1', title: 'Luku 1', content: '' }] };
    const built = buildContext({ task: 'write', project, chapterId: 'c1', cursor: 0 });
    expect(built.blocked).toBe('empty');
    expect(built.messages).toEqual([]);
    expect(describeParts(built).line).toBe('Lähetetään:');

    // An edit with an empty selection in an empty chapter, without an instruction
    expect(buildContext({ task: 'edit', project, chapterId: 'c1' }).blocked).toBe('empty');
    // An instruction alone is something to say
    const instructed = buildContext({ task: { id: 'write', instruction: 'Aloita luku sateesta.' }, project, chapterId: 'c1', cursor: 0 });
    expect(instructed.blocked).toBeNull();
    expect(user(instructed)).toBe('<ohje>\nAloita luku sateesta.\n</ohje>');
    // A whitespace-only instruction is none
    expect(buildContext({ task: { id: 'write', instruction: '  \n ' }, project, chapterId: 'c1' }).blocked).toBe('empty');
  });

  test('chaptersInOrder walks children and skips a folder without text', () => {
    const project = {
      structure: [
        { id: 'osa1', type: 'folder', title: 'Osa I', content: '', children: [
          { id: 'l1', type: 'chapter', title: 'Yksi', content: 'a', synopsis: 'Ensimmäinen.' },
          { id: 'l2', type: 'chapter', title: 'Kaksi', content: '', synopsis: 'Toinen.', children: [{ id: 'l2a', title: 'Kaksi A', content: 'b', synopsis: 'Alaluku.' }] }
        ] },
        null,
        { id: 'osa2', type: 'folder', title: 'Osa II', content: 'Johdanto osaan.', synopsis: 'Kansio, jolla on tekstiä.', children: [
          { id: 'l3', type: 'chapter', title: 'Kolme', content: 'Tämä on kohde.' }
        ] }
      ]
    };
    expect(chaptersInOrder(project).map(item => item.id)).toEqual(['l1', 'l2', 'l2a', 'osa2', 'l3']);
    expect(chaptersInOrder(project)[0]).toBe(project.structure[0].children[0]);
    expect(chaptersInOrder({})).toEqual([]);
    expect(chaptersInOrder(null)).toEqual([]);
    expect(chaptersInOrder({ structure: 'x' })).toEqual([]);

    // The numbers of the summaries follow the outline (ruling 4.1 of amendment A13, the P11 follow-up 2): a chapter
    // under another is 1.1 after its parent; a heading folder without text takes a place for the chapters under it
    const built = buildContext({ task: 'edit', project, chapterId: 'l3', selection: { start: 0, end: 4 } });
    expect(part(built, 'summaries').text).toBe([
      'Luku 1.1: Yksi – Ensimmäinen.',
      'Luku 1.2: Kaksi – Toinen.',
      'Luku 1.2.1: Kaksi A – Alaluku.',
      'Luku 2: Osa II – Kansio, jolla on tekstiä.'
    ].join('\n'));
    expect(part(built, 'summaries').label).toBe('tiivistelmät (luvut 1.1, 1.2, 1.2.1, 2)');
  });
});

describe('parts and describeParts', () => {
  test('every part has text, chars, tokens, fullChars, state, locked and where; chars equals text.length', () => {
    const builds = [buildFixture(), buildAt(676), buildAt(536), buildAt(60), buildFixture({ exclude: ['style', 'after'] }), buildFixture({ task: 'proofread' })];
    for (const built of builds) {
      for (const item of built.parts) {
        expect(Object.keys(item)).toEqual(expect.arrayContaining(['id', 'label', 'where', 'text', 'chars', 'tokens', 'fullChars', 'state', 'locked']));
        expect(typeof item.text).toBe('string');
        expect(typeof item.label).toBe('string');
        expect(item.label).not.toBe('');
        expect(item.chars).toBe(item.text.length);
        expect(item.tokens).toBe(Math.ceil(item.chars / built.charsPerToken));
        expect(item.fullChars).toBeGreaterThanOrEqual(item.chars);
        expect(['sent', 'cut', 'dropped', 'excluded', 'empty']).toContain(item.state);
        expect(['system', 'user']).toContain(item.where);
        expect(item.locked).toBe(['task', 'payload', 'instruction'].includes(item.id));
        if (item.state === 'dropped' || item.state === 'excluded') expect(item.text).toBe('');
        if (item.state === 'sent' && item.id !== 'before' && item.id !== 'after') expect(item.chars).toBe(item.fullChars);
      }
    }

    const full = buildFixture();
    expect(full.parts.map(item => [item.id, item.where, item.label])).toEqual([
      ['task', 'system', 'tehtävän säännöt'],
      ['style', 'system', 'tyyliohje'],
      ['brief', 'system', 'käsikirjoituksen ydin'],
      ['avoid', 'system', 'vältettävät sanat'],
      ['codexAlways', 'system', 'Tarinakansio: aina mukana'],
      ['summaries', 'user', 'tiivistelmät (luvut 1, 3)'],
      ['codexMentioned', 'user', 'Tarinakansio: mainitut'],
      ['codexManual', 'user', 'Tarinakansio: käsin lisätyt'],
      ['before', 'user', 'teksti ennen'],
      ['payload', 'user', 'valinta'],
      ['after', 'user', 'teksti jälkeen'],
      ['instruction', 'user', 'oma ohje']
    ]);
    expect(full.parts.map(item => item.chars)).toEqual([115, 64, 78, 59, 45, 89, 83, 36, 480, 85, 307, 9]);
  });

  test('the texts of the parts in state sent or cut all appear in system or the user message', () => {
    const builds = [buildFixture(), buildAt(676), buildAt(536), buildAt(276), buildFixture({ task: 'proofread' }), buildFixture({ task: { id: 'write', instruction: 'Jatka.' } })];
    for (const built of builds) {
      let live = 0;
      for (const item of built.parts) {
        if (item.state !== 'sent' && item.state !== 'cut') continue;
        live += 1;
        expect(item.text).not.toBe('');
        expect(item.where === 'system' ? built.system : user(built)).toContain(item.text);
      }
      expect(live).toBeGreaterThanOrEqual(3);
      // … and nothing of a part that is not sent
      for (const item of built.parts.filter(other => other.state === 'dropped')) {
        expect(sent(built)).not.toContain(`<${{ summaries: 'aiemmat_luvut', after: 'seuraava_teksti', before: 'edeltava_teksti', codexMentioned: 'tarinakansio_mainitut', codexAlways: 'tarinakansio>', codexManual: 'tarinakansio_lisatyt', style: 'tyyliohje', brief: 'kirjan_ydin', avoid: 'valtettavat_sanat' }[item.id]}`);
      }
    }
  });

  test('every item of the entry and summary parts carries its own text, and the texts joined with a line break equal the part\'s text', () => {
    const builds = [buildFixture(), buildAt(676), buildFixture({ exclude: ['codex:b'] })];
    for (const built of builds) {
      for (const id of ['codexAlways', 'codexMentioned', 'codexManual', 'summaries']) {
        const item = part(built, id);
        expect(Array.isArray(item.items)).toBe(true);
        expect(item.items.map(entry => entry.text).join('\n')).toBe(item.text);
        for (const entry of item.items) {
          expect(entry.chars).toBe(entry.text.length);
          expect(typeof entry.key).toBe('string');
          expect(typeof entry.label).toBe('string');
        }
      }
    }

    const full = buildFixture();
    expect(part(full, 'codexMentioned').items).toEqual([
      { key: 'codex:b', label: 'Satama', chars: 55, text: 'Satama (paikka): Pieni kalasatama saaren eteläkärjessä.' },
      { key: 'codex:c', label: 'Pekka', chars: 27, text: 'Pekka (hahmo): Nuorin veli.' }
    ]);
    expect(part(full, 'codexAlways').items).toEqual([
      { key: 'codex:a', label: 'Mari', chars: 45, text: 'Mari (hahmo): Vanhin sisar, 41, merikapteeni.' }
    ]);
    expect(part(full, 'codexManual').items).toEqual([
      { key: 'codex:d', label: 'Kirje', chars: 36, text: 'Kirje (esine): Isän viimeinen kirje.' }
    ]);
    expect(part(full, 'summaries').items).toEqual([
      { key: 'summary:c1', label: 'Luku 1: Saapuminen', chars: 50, text: 'Luku 1: Saapuminen – Sisarukset saapuvat saarelle.' },
      { key: 'summary:c3', label: 'Luku 3: Perintö', chars: 38, text: 'Luku 3: Perintö – Testamentti luetaan.' }
    ]);
    // A dropped part has no items left
    expect(part(buildAt(776), 'summaries').items).toEqual([]);
    // A part that is cut from the list keeps the items that are still sent
    const cut = buildFixture({ include: ['codex:d'], budget: { promptBudgetChars: 1340, charsPerToken: 3, calibrated: true } });
    expect(part(cut, 'codexMentioned')).toMatchObject({ state: 'cut', text: 'Satama (paikka): Pieni kalasatama saaren eteläkärjessä.' });
    expect(part(cut, 'codexMentioned').items.map(entry => entry.key)).toEqual(['codex:b']);
    // The least mentioned entry went first
    expect(sent(cut)).not.toContain('Nuorin veli');
    expect(describeParts(cut).dropped).toBe('Ei mahtunut: tiivistelmät (luvut 1, 3), Tarinakansio: mainitut (osa), teksti jälkeen');
  });

  test('the row line of the fixture', () => {
    const row = describeParts(buildFixture());
    expect(row.line).toBe('Lähetetään: valinta 85 · ympäröivä teksti 787 · tyyliohje 64 · käsikirjoituksen ydin 78 · vältettävät sanat 59 · Tarinakansio 164 · tiivistelmät (luvut 1, 3) 89 · oma ohje 9');
    expect(row.total).toBe(`noin 680 / 4${NBSP}500 tokenia`);
    expect(row.dropped).toBe('');

    // Thousands are grouped with a no-break space, in the line and in the total
    const project = makeProject();
    project.structure[3].content = `${para(40, 'Alku')}\n${project.structure[3].content}`;
    const big = describeParts(buildFixture({ project, budget: { promptBudgetChars: 5400000, charsPerToken: 3, calibrated: true } }));
    expect(big.line).toContain(`ympäröivä teksti 3${NBSP}778 · `);
    expect(big.total).toBe(`noin 1${NBSP}609 / 1${NBSP}800${NBSP}000 tokenia`);
    // … and not with an ordinary space, which could break the number over two lines
    expect(big.line).not.toContain('3 778');
    expect(big.total).not.toContain('1 609');
  });

  test('dropped line: "Ei mahtunut: tiivistelmät (luvut 1, 3), teksti jälkeen (osa)"', () => {
    const row = describeParts(buildAt(676));
    // The summaries name the chapters left out (P9 follow-up, review A-01)
    expect(row.dropped).toBe('Ei mahtunut: tiivistelmät (luvut 1, 3), teksti jälkeen (osa)');
    expect(row.line).toBe('Lähetetään: valinta 85 · ympäröivä teksti 556 · tyyliohje 64 · käsikirjoituksen ydin 78 · vältettävät sanat 59 · Tarinakansio 164 · oma ohje 9');
    expect(row.total).toBe('noin 494 / 507 tokenia');

    expect(describeParts(buildAt(876)).dropped).toBe('');
    expect(describeParts(buildAt(626)).dropped).toBe('Ei mahtunut: tiivistelmät (luvut 1, 3), teksti jälkeen');
    expect(describeParts(buildAt(536)).dropped).toBe('Ei mahtunut: tiivistelmät (luvut 1, 3), Tarinakansio: mainitut, teksti ennen (osa), teksti jälkeen');
  });

  test('a nonfiction project says Käsikirjoituksen kansio in labels and in the row', () => {
    const project = makeProject({ genre: 'nonfiction' });
    const built = buildFixture({ project });
    expect(part(built, 'codexAlways').label).toBe('Käsikirjoituksen kansio: aina mukana');
    expect(part(built, 'codexMentioned').label).toBe('Käsikirjoituksen kansio: mainitut');
    expect(part(built, 'codexManual').label).toBe('Käsikirjoituksen kansio: käsin lisätyt');
    expect(describeParts(built, 'Käsikirjoituksen kansio').line).toContain(' · Käsikirjoituksen kansio 164 · ');
    expect(describeParts(built, 'Käsikirjoituksen kansio').line).not.toContain('Tarinakansio');
    expect(describeParts(buildAt(536, { project }), 'Käsikirjoituksen kansio').dropped).toContain('Käsikirjoituksen kansio: mainitut');
    // The tags the model reads do not change with the project kind
    expect(built.system).toContain('<tarinakansio>');
    // The default folder name of the row is Tarinakansio
    expect(describeParts(buildFixture()).line).toContain(' · Tarinakansio 164 · ');
  });

  test('describeParts takes a blocked or missing result without throwing', () => {
    const blocked = buildContext({ task: 'edit', project: makeProject(), chapterId: 'c2' });
    expect(describeParts(blocked)).toEqual({ line: 'Lähetetään:', total: `noin 0 / 4${NBSP}500 tokenia`, dropped: '' });
    expect(describeParts(undefined)).toEqual({ line: 'Lähetetään:', total: 'noin 0 / 0 tokenia', dropped: '' });
  });

  test('the module exports what the contract lists and nothing that moved elsewhere', () => {
    expect(Object.keys(contextBuilder).sort()).toEqual([
      'DROP_ORDER', 'LANGUAGE_RULES', 'LEDGER_PARTS', 'MENTION_DETECTION', 'MESSAGES', 'TASK_PROFILES', 'UNCALIBRATED_MARGIN',
      // The P11 follow-up 3, fix round 1 (conformance review C-03): what a build always sends, for the row's note
      'alwaysSentWords',
      'buildContext', 'chaptersInOrder', 'describeParts', 'headLines', 'isChapterBlocked', 'normalizeContextFields',
      'readSummary', 'stripTodos', 'tailLines'
    ]);
    for (const moved of ['estimateTokens', 'formatCount', 'DEFAULT_CHARS_PER_TOKEN']) expect(contextBuilder).not.toHaveProperty(moved);
  });
});

describe('normalizeContextFields', () => {
  test('missing fields get defaults; wrong types are repaired; a string avoid list is parsed', () => {
    const defaults = { brief: '', style: '', avoidWords: [], codex: [], codexLegacyHandled: [] };
    expect(normalizeContextFields({})).toEqual(defaults);
    expect(normalizeContextFields(undefined)).toEqual(defaults);
    expect(normalizeContextFields(null)).toEqual(defaults);
    expect(normalizeContextFields({ title: 'Kirja', structure: [] })).toEqual(defaults);

    expect(normalizeContextFields({
      brief: 12,
      style: ['a'],
      avoidWords: { 0: 'hehku' },
      codex: 'ei lista',
      codexLegacyHandled: 'characters:1'
    })).toEqual(defaults);

    const repaired = normalizeContextFields({
      brief: 'Romaani saaresta.',
      style: 'Lyhyet lauseet.',
      avoidWords: 'hehku, jotenkin; ”vain”\nHehku',
      codex: [{ id: 'a', name: 'Mari', type: 'hahmo', aliases: 'Maija, Marjatta', state: 'always' }, null, { id: 'a', name: 'Pekka' }],
      codexLegacyHandled: ['characters:char_1', 7, null, 'locations:Satama'],
      title: 'Ei kuulu tähän'
    });
    expect(Object.keys(repaired)).toEqual(['brief', 'style', 'avoidWords', 'codex', 'codexLegacyHandled']);
    expect(repaired.brief).toBe('Romaani saaresta.');
    expect(repaired.style).toBe('Lyhyet lauseet.');
    expect(repaired.avoidWords).toEqual(['hehku', 'jotenkin', '”vain”']);
    expect(repaired.codexLegacyHandled).toEqual(['characters:char_1', 'locations:Satama']);
    expect(repaired.codex).toHaveLength(2);
    expect(repaired.codex[0]).toMatchObject({ id: 'a', name: 'Mari', aliases: ['Maija', 'Marjatta'], exclude: [], description: '', state: 'always' });
    expect(repaired.codex[1]).toMatchObject({ name: 'Pekka', type: 'kasite', state: 'mentioned' });
    expect(repaired.codex[1].id).not.toBe('a');

    // A list keeps its strings as they were typed
    expect(normalizeContextFields({ avoidWords: ['hehku', 5, '”vain”', null] }).avoidWords).toEqual(['hehku', '”vain”']);
    // The builder also copes with a project that was not repaired
    const project = makeProject({ avoidWords: 'jotenkin, ”vain”; hehku' });
    expect(buildFixture({ project }).system).toContain('Älä käytä näitä sanoja tai ilmauksia: jotenkin, vain, hehku');
  });
});

// Long-manuscript stages P1 and P2 (28 Nov 2026)
describe('summaries: a proposal that waits, and a summary older than its chapter\'s text', () => {
  const T1 = '2026-11-28T10:00:00.000Z';
  const T2 = '2026-11-28T11:00:00.000Z';
  const fresh = { textModified: T1, synopsisAt: T2 };
  const stale = { textModified: T2, synopsisAt: T1 };
  const part = (built, id) => built.parts.find(p => p.id === id);

  test('readSummary is the summary module\'s: a proposal the author has not taken into use is not read', () => {
    expect(readSummary).toBe(require('../../src/services/project/chapterSummary').readSummary);
    expect(readSummary({ synopsis: '', synopsisAI: 'Ehdotus.', synopsisAIPending: true })).toBe('');
    expect(readSummary({ synopsis: 'Oma.', synopsisAI: 'Ehdotus.', synopsisAIPending: true })).toBe('Oma.');
  });

  test('a proposal that waits goes to no model: neither as an earlier chapter\'s summary nor as the chapter\'s own', () => {
    const project = makeProject();
    project.structure[0] = { id: 'c1', title: 'Saapuminen', content: 'x', synopsis: '', synopsisManual: '', synopsisAI: 'EHDOTETTU TIIVISTELMÄ', synopsisAIPending: true };
    project.structure[3].synopsisAI = 'TOINEN EHDOTUS';
    project.structure[3].synopsisAIPending = true;
    const built = buildContext({ task: 'write', project, chapterId: 'c4', cursor: 10 });
    const sent = built.system + built.messages.map(m => m.content).join('\n');
    expect(sent).not.toContain('EHDOTETTU');
    expect(sent).not.toContain('TOINEN EHDOTUS');
    expect(part(built, 'chapterSummary')).toBeUndefined();
    // The chapter with only a proposal has no summary line; chapter 3 keeps its place and number
    expect(part(built, 'summaries').items.map(item => item.label)).toEqual(['Luku 3: Perintö']);
  });

  test('times that are missing, or a fresh summary, add nothing to the labels: an older file reads as before', () => {
    // (chapter 2 of the fixture is marked "Ei tekoälylle", so the summaries are those of 1 and 3)
    const built = buildFixture();
    expect(part(built, 'summaries').label).toBe('tiivistelmät (luvut 1, 3)');
    expect(part(built, 'summaries').staleChapters).toEqual([]);
    const project = makeProject();
    Object.assign(project.structure[0], fresh);
    Object.assign(project.structure[2], fresh);
    expect(part(buildFixture({ project }), 'summaries').label).toBe('tiivistelmät (luvut 1, 3)');
    expect(describeParts(buildFixture({ project })).line).toMatch(/ · tiivistelmät \(luvut 1, 3\) \d+/);
  });

  test('an earlier chapter whose text changed after its summary: the word vanhentunut after the label, with the chapter', () => {
    const project = makeProject();
    Object.assign(project.structure[0], stale);
    Object.assign(project.structure[2], fresh);
    const built = buildFixture({ project });
    const summaries = part(built, 'summaries');
    expect(summaries.label).toBe('tiivistelmät (luvut 1, 3; vanhentunut: luku 1)');
    expect(summaries.staleChapters).toEqual([1]);
    expect(describeParts(built).line).toMatch(/ · tiivistelmät \(luvut 1, 3; vanhentunut: luku 1\) \d+/);
    // The model reads the summary as it is: the word is the author's, in the row
    expect(built.messages[0].content).not.toContain('vanhentunut');

    Object.assign(project.structure[2], stale);
    expect(part(buildFixture({ project }), 'summaries').label).toBe('tiivistelmät (luvut 1, 3; vanhentunut: luvut 1, 3)');
    // A protected chapter's summary is not sent, so it is not named either
    Object.assign(project.structure[1], stale);
    expect(part(buildFixture({ project }), 'summaries').staleChapters).toEqual([1, 3]);
  });

  test('a stale summary that is switched off or did not fit is not named', () => {
    const project = makeProject();
    Object.assign(project.structure[0], stale);
    const off = buildFixture({ project, exclude: ['summary:c1'] });
    expect(part(off, 'summaries').label).toBe('tiivistelmät (luku 3)');
    expect(part(off, 'summaries').staleChapters).toEqual([]);
    const none = buildFixture({ project, exclude: ['summaries'] });
    expect(part(none, 'summaries').label).toBe('tiivistelmät');
  });

  test('the open chapter\'s own summary (Kirjoita kohdistimeen): vanhentunut after its label when the text is newer', () => {
    const project = makeProject();
    project.structure[3].synopsis = 'Myrsky nousee, ja Pekka katoaa satamasta.';
    const before = buildContext({ task: 'write', project, chapterId: 'c4', cursor: 10 });
    expect(part(before, 'chapterSummary').label).toBe('luvun tiivistelmä');
    expect(part(before, 'chapterSummary').stale).toBeUndefined();

    Object.assign(project.structure[3], stale);
    const after = buildContext({ task: 'write', project, chapterId: 'c4', cursor: 10 });
    expect(part(after, 'chapterSummary').label).toBe('luvun tiivistelmä (vanhentunut)');
    expect(part(after, 'chapterSummary').stale).toBe(true);
    expect(describeParts(after).line).toMatch(/ · luvun tiivistelmä \(vanhentunut\) \d+/);
    expect(after.messages[0].content).toContain('<luvun_tiivistelma>\nMyrsky nousee, ja Pekka katoaa satamasta.\n</luvun_tiivistelma>');

    Object.assign(project.structure[3], fresh);
    expect(part(buildContext({ task: 'write', project, chapterId: 'c4', cursor: 10 }), 'chapterSummary').label).toBe('luvun tiivistelmä');
  });

  test('the words that explain the mark', () => {
    expect(MESSAGES.staleSummary).toBe('Vanhentunut: luvun teksti on muuttunut tiivistelmän tekemisen jälkeen.');
  });
});

describe('the summary profile (Tee tiivistelmä)', () => {
  const build = (extra = {}) => buildContext({
    task: { id: 'summary', rules: ['- Tiivistä vain <luku>-osan teksti.'], payload: 'Pekka seisoi satamassa. Mari ei tullut.', instruction: 'Kirjoita tämän luvun tiivistelmä.', instructionLabel: 'tehtävä' },
    project: makeProject(),
    chapterId: 'c4',
    ...extra
  });

  test('the role, the language rule, the task\'s rules, the book\'s core and the names; no style guide, entries or summaries', () => {
    const built = build();
    expect(built.blocked).toBeNull();
    expect(built.system.split('\n').slice(0, 3)).toEqual([
      'Olet kustannustoimittaja. Tiivistät käsikirjoituksen luvun lyhyesti ja tarkasti.',
      'Kirjoita ja vastaa suomeksi.',
      '- Tiivistä vain <luku>-osan teksti.'
    ]);
    expect(built.parts.map(p => p.id)).toEqual(['task', 'brief', 'names', 'payload', 'instruction']);
    expect(built.system).toContain('<kirjan_ydin>');
    // Always-sent and mentioned entries give their names, in the summary's own words
    expect(built.system).toContain('<erisnimet>\nErisnimet ja termit kirjoitetaan näin: Mari, Pekka, Satama\n</erisnimet>');
    expect(built.system).not.toContain('<tyyliohje>');
    expect(built.system).not.toContain('Vanhin sisar');
    expect(built.messages[0].content).toBe('<luku>\nPekka seisoi satamassa. Mari ei tullut.\n</luku>\n\n<ohje>\nKirjoita tämän luvun tiivistelmä.\n</ohje>');
    expect(built.parts.find(p => p.id === 'instruction').label).toBe('tehtävä');
  });

  test('the proofreader keeps its own wording of the names', () => {
    const proof = buildContext({ task: { id: 'proofread', payload: 'Pekka seisoi satamassa.' }, project: makeProject(), chapterId: 'c4' });
    expect(proof.system).toMatch(/<erisnimet>\nErisnimet ja termit, joita ei korjata: Mari, /);
    expect(proof.system).not.toContain('kirjoitetaan näin');
  });

  test('a chapter marked "Ei tekoälylle" is refused like in every task', () => {
    expect(build({ chapterId: 'c2' }).blocked).toBe('noAI');
    expect(build({ chapterId: 'c2' }).messages).toEqual([]);
  });
});

describe('chapters under a chapter are read by id (the tree helpers of chapterTimes.js)', () => {
  test('a nested chapter is built for, blocked and counted in reading order', () => {
    const project = makeProject();
    project.structure[0].children = [
      { id: 'c1a', type: 'scene', title: 'Kohtaus rannalla', content: 'Lippaassa oli isän kirje.', synopsis: 'Lipas löytyy.' },
      { id: 'c1b', type: 'scene', title: 'Suojattu kohtaus', content: 'SALAINEN KOHTAUS', noAI: true }
    ];
    expect(chaptersInOrder(project).map(ch => ch.id)).toEqual(['c1', 'c1a', 'c1b', 'c2', 'c3', 'c4']);
    expect(isChapterBlocked(project, 'c1b')).toBe(true);
    expect(isChapterBlocked(project, 'c1a')).toBe(false);
    const built = buildContext({ task: { id: 'edit', instruction: 'Tiivistä.' }, project, chapterId: 'c1a', selection: { start: 0, end: 9 } });
    expect(built.blocked).toBeNull();
    expect(built.messages[0].content).toContain('<valinta>\nLippaassa\n</valinta>');
    expect(buildContext({ task: 'edit', project, chapterId: 'c1b' }).blocked).toBe('noAI');
  });
});

// Long-manuscript stage P5: the confirmed entries of Jatkuvuuskirja as parts of a request. `ledger` is what a
// continuity check is compared with (each line with a short id), `ledgerState` the latest Tila and Fakta entries
// of the subjects the working text names, `ledgerOpen` the open promises. All three come from the chapters before
// the one worked on, and a chapter marked "Ei tekoälylle" gives nothing.
describe('the entries of Jatkuvuuskirja in a request (stage P5)', () => {
  const { createEntry } = require('../../src/services/story/ledger');
  const NOW = '2026-11-28T10:00:00.000Z';
  const entry = (id, kind, subject, subjectId, text, quote, extra = {}) => createEntry(
    { kind, subject, subjectId, text, quote, from: quote ? 0 : null, to: quote ? quote.length : null, ...extra },
    { id, source: 'author', status: 'confirmed', now: NOW, ...(extra.meta || {}) }
  );
  const CODEX = [
    { id: 'cx-marketta', type: 'hahmo', name: 'Marketta Lind', aliases: ['Marketta', 'Marketa'], exclude: [], description: 'Pekan täti.', notes: '', state: 'mentioned' },
    { id: 'cx-pekka', type: 'hahmo', name: 'Pekka Aaltonen', aliases: ['Pekka', 'Peka'], exclude: [], description: 'Kirvesmies.', notes: '', state: 'never' },
    { id: 'cx-anna', type: 'hahmo', name: 'Anna Virta', aliases: ['Anna'], exclude: [], description: 'Kirjastonhoitaja.', notes: '', state: 'mentioned' }
  ];
  const book = (overrides = {}) => ({
    language: 'fi',
    codex: CODEX,
    structure: [
      {
        id: 'l1', title: 'Avain', content: 'Ensimmäinen luku.', synopsis: 'Marketta pyytää Pekkaa hakemaan kirjeet.',
        ledger: [
          entry('e-age', 'fact', 'Marketta Lind', 'cx-marketta', 'Marketta on 71-vuotias.', 'Hän oli täyttänyt keväällä seitsemänkymmentäyksi'),
          entry('e-eyes', 'fact', 'Marketta Lind', 'cx-marketta', 'Marketalla on harmaat silmät.', 'harmaat silmät olivat yhtä terävät'),
          entry('e-day', 'time', 'Pekka Aaltonen', 'cx-pekka', 'Pekka käy Marketan luona tiistaina.', 'tiistaiaamuna'),
          entry('e-promise', 'promise', 'Pekka Aaltonen', 'cx-pekka', 'Pekka lupaa, ettei lue kirjeitä.', '– En lue niitä, Pekka sanoi.'),
          entry('e-proposed', 'fact', 'Marketta Lind', 'cx-marketta', 'Ehdotettu, ei vahvistettu.', 'kuistilla', { meta: { source: 'model', status: 'proposed' } }),
          entry('e-rejected', 'fact', 'Marketta Lind', 'cx-marketta', 'Hylätty kirjaus.', 'keppiinsä', { meta: { status: 'rejected' } })
        ]
      },
      {
        id: 'l2', title: 'Salainen', content: 'Toinen luku.', noAI: true,
        ledger: [
          entry('e-secret', 'fact', 'Marketta Lind', 'cx-marketta', 'SALAINEN KIRJAUS.', 'SALAINEN LAINAUS'),
          entry('e-secret-promise', 'promise', 'Anna Virta', 'cx-anna', 'SALAINEN LUPAUS.', 'SALAINEN LUPAUSLAINAUS')
        ]
      },
      {
        id: 'l3', title: 'Kirjasto', content: 'Kolmas luku.',
        ledger: [
          entry('e-key', 'state', 'Anna Virta', 'cx-anna', 'Avain on Annan kaulassa.', 'Anna pujotti avaimen kaulaansa'),
          entry('e-own', 'fact', 'Marketta Lind', 'cx-marketta', 'Marketta asuu Myllytiellä.', ''),
          entry('e-resolved', 'promise', 'Anna Virta', 'cx-anna', 'Anna lupaa tulla mukaan.', 'Minä tulen mukaan', { resolved: true, resolvedIn: 'l3' }),
          entry('e-open', 'promise', 'Risto Harju', null, 'Risto lupaa lainata venettä.', 'Saat veneen kahdeksaksi')
        ]
      },
      { id: 'l4', title: 'Paluu', content: 'Marketta katsoi Annaa sinisillä silmillään. Avain oli pöydällä.' },
      { id: 'l5', title: 'Myöhemmin', content: 'Viides luku.', ledger: [entry('e-later', 'promise', 'Marketta Lind', 'cx-marketta', 'Marketta lupaa kertoa kaiken.', 'Kerron kaiken')] }
    ],
    ...overrides
  });
  const budget = { promptBudgetChars: 60000, charsPerToken: 3, calibrated: true };
  const continuity = (extra = {}) => buildContext({
    task: { id: 'review', role: 'Rooli.', rules: [], instruction: 'Tarkistus: Jatkuvuus', payloadTag: 'teksti', payloadLabel: 'tarkistettava teksti',
      parts: ['codexAlways', 'codexMentioned', 'summaries', 'ledger', 'ledgerState', 'ledgerOpen'], payload: book().structure[3].content, ...(extra.task || {}) },
    project: extra.project || book(), chapterId: 'l4', budget, exclude: extra.exclude || []
  });
  const part = (built, id) => built.parts.find(item => item.id === id);
  const userOf = (built) => built.messages[0].content;

  // Ruling K-1 at the close of stage P5: when every confirmed entry of the chapters before fits the budget of
  // the list, the check is given all of them, in reading order
  test('the continuity check gets one block: every confirmed entry of the chapters before, a line and an id each', () => {
    const built = continuity();
    const text = userOf(built);
    const blockText = /<jatkuvuuskirja>\n([\s\S]*?)\n<\/jatkuvuuskirja>/.exec(text)[1];
    expect(blockText.split('\n')).toEqual([
      'K1 | Luku 1 | Fakta | Marketta Lind | Marketta on 71-vuotias. | ”Hän oli täyttänyt keväällä seitsemänkymmentäyksi”',
      'K2 | Luku 1 | Fakta | Marketta Lind | Marketalla on harmaat silmät. | ”harmaat silmät olivat yhtä terävät”',
      'K3 | Luku 1 | Aika | Pekka Aaltonen | Pekka käy Marketan luona tiistaina. | ”tiistaiaamuna”',
      // Pekka and Risto are not named in the text that is checked: their entries are there all the same
      'K4 | Luku 1 | Lupaus | Pekka Aaltonen | Pekka lupaa, ettei lue kirjeitä. | ”– En lue niitä, Pekka sanoi.”',
      'K5 | Luku 3 | Tila | Anna Virta | Avain on Annan kaulassa. | ”Anna pujotti avaimen kaulaansa”',
      // A promise that is marked Lunastettu is an entry like any other, and says what it is
      'K6 | Luku 3 | Lupaus (lunastettu) | Anna Virta | Anna lupaa tulla mukaan. | ”Minä tulen mukaan”',
      'K7 | Luku 3 | Lupaus | Risto Harju | Risto lupaa lainata venettä. | ”Saat veneen kahdeksaksi”',
      // An entry without a quote counts like any confirmed entry
      'K8 | Luku 3 | Fakta | Marketta Lind | Marketta asuu Myllytiellä. | –'
    ]);
    // One block, before the text that is checked
    expect(text.match(/<jatkuvuuskirja>/g)).toHaveLength(1);
    expect(text).not.toContain('<jatkuvuuskirja_tila>');
    expect(text).not.toContain('<avoimet_lupaukset>');
    expect(text.indexOf('<jatkuvuuskirja>')).toBeLessThan(text.indexOf('<teksti>'));
    expect(built.system).not.toContain('K1 |');
    // Everything is in the first part: nothing is left for the other two, and nothing was left out
    expect(part(built, 'ledger')).toMatchObject({ state: 'sent' });
    expect(part(built, 'ledger').leftOut).toBeUndefined();
    expect(part(built, 'ledgerState')).toBeUndefined();
    expect(part(built, 'ledgerOpen')).toBeUndefined();
  });

  // The list does not fit its budget: the choice by mentions, as before K-1. 700 characters hold the entries
  // of the subjects the text names and the Aika entry, and not the two others
  const TIGHT = { task: { limits: { summaries: 6000, ledger: 700 } } };

  test('when the whole list does not fit: the entries of the named subjects and every Aika entry, then the open promises', () => {
    const built = continuity(TIGHT);
    const text = userOf(built);
    const blockText = /<jatkuvuuskirja>\n([\s\S]*?)\n<\/jatkuvuuskirja>/.exec(text)[1];
    expect(blockText.split('\n')).toEqual([
      'K1 | Luku 1 | Fakta | Marketta Lind | Marketta on 71-vuotias. | ”Hän oli täyttänyt keväällä seitsemänkymmentäyksi”',
      'K2 | Luku 1 | Fakta | Marketta Lind | Marketalla on harmaat silmät. | ”harmaat silmät olivat yhtä terävät”',
      'K3 | Luku 1 | Aika | Pekka Aaltonen | Pekka käy Marketan luona tiistaina. | ”tiistaiaamuna”',
      'K4 | Luku 3 | Tila | Anna Virta | Avain on Annan kaulassa. | ”Anna pujotti avaimen kaulaansa”',
      'K5 | Luku 3 | Lupaus (lunastettu) | Anna Virta | Anna lupaa tulla mukaan. | ”Minä tulen mukaan”',
      'K6 | Luku 3 | Fakta | Marketta Lind | Marketta asuu Myllytiellä. | –',
      // The open promises the block did not hold yet, the newest first, with ids that go on
      'K7 | Luku 3 | Lupaus | Risto Harju | Risto lupaa lainata venettä. | ”Saat veneen kahdeksaksi”',
      'K8 | Luku 1 | Lupaus | Pekka Aaltonen | Pekka lupaa, ettei lue kirjeitä. | ”– En lue niitä, Pekka sanoi.”'
    ]);
    expect(text.match(/<jatkuvuuskirja>/g)).toHaveLength(1);
    // The part says that it is not the whole list, and how many entries it left out
    expect(part(built, 'ledger')).toMatchObject({ state: 'cut', leftOut: 2 });
    expect(describeParts(built).dropped).toContain('Jatkuvuuskirja: aiemmat kirjaukset (osa)');
    expect(MESSAGES.ledgerLeftOut(2)).toBe('Kaikki aiempien lukujen vahvistetut kirjaukset eivät mahtuneet: 2 kirjausta jäi pois. Mukana ovat tekstissä mainittujen kirjaukset ja aikakirjaukset, uusimmat ensin.');
    expect(MESSAGES.ledgerLeftOut(1)).toContain('1 kirjaus jäi pois');
  });

  test('nothing of a chapter marked Ei tekoälylle, of a later chapter, or of an entry that is not confirmed is sent', () => {
    const built = continuity();
    const all = built.system + userOf(built);
    expect(all).not.toContain('SALAINEN');
    expect(all).not.toContain('Kerron kaiken');
    expect(all).not.toContain('Ehdotettu, ei vahvistettu');
    expect(all).not.toContain('Hylätty kirjaus');
  });

  test('each part is listed with its entries: their short ids, their own ids and chapters, their quotes', () => {
    const built = continuity(TIGHT);
    expect(part(built, 'ledger')).toMatchObject({ label: 'Jatkuvuuskirja: aiemmat kirjaukset', where: 'user', state: 'cut', locked: false });
    expect(part(built, 'ledger').items.map(item => [item.ledger.key, item.ledger.id, item.ledger.chapterId, item.ledger.number])).toEqual([
      ['K1', 'e-age', 'l1', 1], ['K2', 'e-eyes', 'l1', 1], ['K3', 'e-day', 'l1', 1], ['K4', 'e-key', 'l3', 3], ['K5', 'e-resolved', 'l3', 3],
      ['K6', 'e-own', 'l3', 3]
    ]);
    expect(part(built, 'ledger').items[0].ledger).toMatchObject({ quote: 'Hän oli täyttänyt keväällä seitsemänkymmentäyksi', located: true, title: 'Avain' });
    // What a finding's note calls the entry in place of its short id
    expect(part(built, 'ledger').items.map(item => item.ledger.name).slice(0, 4)).toEqual([
      'Luku 1 · Fakta · Marketta Lind', 'Luku 1 · Fakta · Marketta Lind', 'Luku 1 · Aika · Pekka Aaltonen', 'Luku 3 · Tila · Anna Virta'
    ]);
    expect(part(built, 'ledger').items[5].ledger).toMatchObject({ quote: '', located: false });
    // What the first part carries is not repeated: the state of the named subjects is all there already
    expect(part(built, 'ledgerState')).toBeUndefined();
    expect(part(built, 'ledgerOpen')).toMatchObject({ label: 'Jatkuvuuskirja: avoimet lupaukset', state: 'sent' });
    // A promise marked Lunastettu is not among the open ones
    expect(part(built, 'ledgerOpen').items.map(item => [item.ledger.key, item.ledger.id])).toEqual([['K7', 'e-open'], ['K8', 'e-promise']]);
    expect(part(built, 'ledger').text).toBe(part(built, 'ledger').items.map(item => item.text).join('\n'));
    expect(describeParts(built).line).toContain('Jatkuvuuskirja ' + String(part(built, 'ledger').chars + part(built, 'ledgerOpen').chars).replace(/(\d)(?=(\d{3})+$)/g, `$1${NBSP}`));
  });

  test('a part the author switched off is not sent, and what it held moves to no other part\'s place by itself', () => {
    const built = continuity({ exclude: ['ledger'] });
    expect(part(built, 'ledger')).toMatchObject({ state: 'excluded', text: '' });
    expect(part(built, 'ledger').fullChars).toBeGreaterThan(0);
    // The state of the named subjects is then told by its own part: the latest three of each, in reading order
    expect(part(built, 'ledgerState').items.map(item => item.ledger.id)).toEqual(['e-age', 'e-eyes', 'e-key', 'e-own']);
    expect(part(built, 'ledgerState').items.map(item => item.ledger.key)).toEqual(['K1', 'K2', 'K3', 'K4']);
    expect(userOf(built)).not.toContain('tiistaiaamuna');

    const none = continuity({ exclude: ['ledger', 'ledgerState', 'ledgerOpen'] });
    expect(userOf(none)).not.toContain('<jatkuvuuskirja>');
    expect(['ledger', 'ledgerState', 'ledgerOpen'].map(id => part(none, id).state)).toEqual(['excluded', 'excluded', 'excluded']);
  });

  test('writing at the cursor gets the two context parts as blocks of their own, without ids', () => {
    const project = book();
    const content = project.structure[3].content;
    const built = buildContext({ task: 'write', project, chapterId: 'l4', cursor: content.length, budget });
    const text = userOf(built);
    expect(text).toContain([
      '<jatkuvuuskirja_tila>',
      'Luku 1 | Fakta | Marketta Lind | Marketta on 71-vuotias. | ”Hän oli täyttänyt keväällä seitsemänkymmentäyksi”',
      'Luku 1 | Fakta | Marketta Lind | Marketalla on harmaat silmät. | ”harmaat silmät olivat yhtä terävät”',
      'Luku 3 | Tila | Anna Virta | Avain on Annan kaulassa. | ”Anna pujotti avaimen kaulaansa”',
      'Luku 3 | Fakta | Marketta Lind | Marketta asuu Myllytiellä. | –',
      '</jatkuvuuskirja_tila>'
    ].join('\n'));
    expect(text).toContain([
      '<avoimet_lupaukset>',
      'Luku 3 | Lupaus | Risto Harju | Risto lupaa lainata venettä. | ”Saat veneen kahdeksaksi”',
      'Luku 1 | Lupaus | Pekka Aaltonen | Pekka lupaa, ettei lue kirjeitä. | ”– En lue niitä, Pekka sanoi.”',
      '</avoimet_lupaukset>'
    ].join('\n'));
    expect(text).not.toContain('<jatkuvuuskirja>');
    expect(text).not.toContain('SALAINEN');
    // Before the text the new words continue from
    expect(text.indexOf('<avoimet_lupaukset>')).toBeLessThan(text.indexOf('<edeltava_teksti>'));
    expect(TASK_PROFILES.write.parts).toEqual(expect.arrayContaining(['ledgerState', 'ledgerOpen']));
    expect(TASK_PROFILES.write.parts).not.toContain('ledger');
    expect(part(built, 'ledgerState')).toMatchObject({ label: 'Jatkuvuuskirja: mainittujen tila', state: 'sent' });
    expect(part(built, 'ledgerState').items[0].ledger.key).toBeNull();
  });

  // Review of stage P5, C-03: a promise marked Lunastettu in a later chapter was told as resolved to every
  // request, also about the chapters before that one
  test('a promise resolved in a later chapter is open in a request about a chapter before it', () => {
    const project = {
      language: 'fi',
      codex: CODEX,
      structure: [
        { id: 'c1', title: 'Avain', content: 'Ensimmäinen luku.', ledger: [
          entry('p-kept', 'promise', 'Pekka', 'cx-pekka', 'Pekka lupaa olla lukematta kirjeitä.', '– En lue niitä.', { resolved: true, resolvedIn: 'c4' }),
          entry('p-open', 'promise', 'Anna Virta', 'cx-anna', 'Anna lupaa tulla mukaan.', 'Minä tulen mukaan')
        ] },
        { id: 'c2', title: 'Kirjasto', content: 'Pekka luki kirjeen. Anna katsoi.' },
        { id: 'c3', title: 'Saari', content: 'Pekka souti.' },
        { id: 'c4', title: 'Paluu', content: 'Pekka antoi kirjeet avaamatta.' },
        { id: 'c5', title: 'Jälkeen', content: 'Pekka nukkui.' }
      ]
    };
    const check = (chapterId) => userOf(buildContext({
      task: { id: 'review', role: 'Rooli.', rules: [], instruction: 'Tarkistus: Jatkuvuus', payloadTag: 'teksti', payloadLabel: 'tarkistettava teksti',
        parts: ['codexAlways', 'codexMentioned', 'summaries', 'ledger', 'ledgerState', 'ledgerOpen'], payload: project.structure.find(ch => ch.id === chapterId).content },
      project, chapterId, budget
    }));
    expect(check('c2')).toContain('| Luku 1 | Lupaus | Pekka | Pekka lupaa olla lukematta kirjeitä. |');
    expect(check('c2')).not.toContain('lunastettu');
    // In the chapter it is resolved in the promise is still what the text is held against; after it, it is resolved
    expect(check('c4')).toContain('| Luku 1 | Lupaus | Pekka | Pekka lupaa olla lukematta kirjeitä. |');
    expect(check('c5')).toContain('| Luku 1 | Lupaus (lunastettu) | Pekka | Pekka lupaa olla lukematta kirjeitä. |');

    const write = (chapterId) => {
      const content = project.structure.find(ch => ch.id === chapterId).content;
      return buildContext({ task: 'write', project, chapterId, cursor: content.length, budget });
    };
    expect(part(write('c2'), 'ledgerOpen').items.map(item => item.ledger.id)).toEqual(['p-open', 'p-kept']);
    expect(userOf(write('c2'))).toContain('Luku 1 | Lupaus | Pekka | Pekka lupaa olla lukematta kirjeitä. | ”– En lue niitä.”');
    expect(part(write('c4'), 'ledgerOpen').items.map(item => item.ledger.id)).toEqual(['p-open', 'p-kept']);
    expect(part(write('c5'), 'ledgerOpen').items.map(item => item.ledger.id)).toEqual(['p-open']);
  });

  // Review of stage P5, C-04: an entry whose subject has no Tarinakansio link went to the continuity check and
  // never to writing at the cursor
  test('the state of a subject without a Tarinakansio link is sent when the working text names it', () => {
    const project = {
      language: 'fi',
      structure: [
        { id: 'c1', title: 'Tori', content: 'Ensimmäinen luku.', ledger: [
          entry('r-state', 'state', 'Risto Harju', null, 'Ristolla on käsi kantositeessä.', 'käsi kantositeessä'),
          entry('m-state', 'state', 'Maija', null, 'Maija on matkoilla.', 'Maija lähti')
        ] },
        { id: 'c2', title: 'Satama', content: 'Risto Harju seisoi torilla. Pekka katsoi.' }
      ]
    };
    const content = project.structure[1].content;
    const built = buildContext({ task: 'write', project, chapterId: 'c2', cursor: content.length, budget });
    expect(part(built, 'ledgerState').items.map(item => item.ledger.id)).toEqual(['r-state']);
    expect(userOf(built)).toContain('<jatkuvuuskirja_tila>\nLuku 1 | Tila | Risto Harju | Ristolla on käsi kantositeessä. | ”käsi kantositeessä”\n</jatkuvuuskirja_tila>');
    expect(userOf(built)).not.toContain('Maija on matkoilla');
    // Nothing when the working text does not name him; an inflected name is the name (the rule of mentions)
    const silent = { ...project, structure: [project.structure[0], { ...project.structure[1], content: 'Pekka huusi. Ei vastausta.' }] };
    expect(part(buildContext({ task: 'write', project: silent, chapterId: 'c2', cursor: 26, budget }), 'ledgerState')).toBeUndefined();
    const named = { ...project, structure: [project.structure[0], { ...project.structure[1], content: 'Risto Harjun vene oli poissa.' }] };
    expect(part(buildContext({ task: 'write', project: named, chapterId: 'c2', cursor: 29, budget }), 'ledgerState').items.map(item => item.ledger.id)).toEqual(['r-state']);
  });

  test('a subject is named by any of its forms; the state of one the text does not name is left out', () => {
    const project = book();
    project.structure[3] = { ...project.structure[3], content: 'Annalle se oli helppoa.' };
    const built = buildContext({ task: 'write', project, chapterId: 'l4', cursor: 23, budget });
    expect(part(built, 'ledgerState').items.map(item => item.ledger.id)).toEqual(['e-key']);
  });

  test('at most three entries of a subject and ten open promises; over a part\'s limit the oldest give way and the part says so', () => {
    const many = book();
    many.structure[0] = {
      ...many.structure[0],
      ledger: Array.from({ length: 5 }, (_unused, i) => entry(`f${i}`, 'fact', 'Marketta Lind', 'cx-marketta', `Fakta ${i + 1}.`, `lainaus ${i + 1}`))
        .concat(Array.from({ length: 12 }, (_unused, i) => entry(`p${i}`, 'promise', 'Kylä', null, `Lupaus ${i + 1}.`, `lupauslainaus ${i + 1}`)))
    };
    many.structure[2] = { ...many.structure[2], ledger: [] };
    const content = many.structure[3].content;
    const built = buildContext({ task: 'write', project: many, chapterId: 'l4', cursor: content.length, budget });
    expect(part(built, 'ledgerState').items.map(item => item.ledger.id)).toEqual(['f2', 'f3', 'f4']);
    expect(part(built, 'ledgerOpen').items).toHaveLength(10);
    expect(part(built, 'ledgerOpen').items[0].ledger.id).toBe('p11');

    const tight = buildContext({ task: { id: 'write', limits: { ledgerState: 60, ledgerOpen: 120 } }, project: many, chapterId: 'l4', cursor: content.length, budget });
    expect(part(tight, 'ledgerState').items.map(item => item.ledger.id)).toEqual(['f4']);
    expect(part(tight, 'ledgerState').state).toBe('cut');
    expect(part(tight, 'ledgerOpen').items.map(item => item.ledger.id)).toEqual(['p11', 'p10']);
    expect(describeParts(tight).dropped).toContain('Jatkuvuuskirja: mainittujen tila (osa)');
  });

  test('when the room runs out the summaries go first, then the context parts, and the entries a check is compared with later', () => {
    const at = (chars) => buildContext({
      task: { id: 'review', role: 'Rooli.', rules: [], instruction: 'Tarkistus: Jatkuvuus', payloadTag: 'teksti', payloadLabel: 'tarkistettava teksti',
        parts: ['codexAlways', 'codexMentioned', 'summaries', 'ledger', 'ledgerState', 'ledgerOpen'], payload: book().structure[3].content },
      project: book(), chapterId: 'l4', budget: { promptBudgetChars: chars, charsPerToken: 3, calibrated: true }
    });
    const whole = at(60000);
    expect(whole.dropped).toEqual([]);
    // The room shrinks a character at a time: the order in which the parts first give way
    const order = [];
    let firstCut = null;
    for (let chars = whole.totalChars; chars > 0; chars--) {
      const built = at(chars);
      if (built.overBudget) break;
      for (const id of built.dropped) if (!order.includes(id)) order.push(id);
      if (!firstCut && part(built, 'ledger').state === 'cut') firstCut = built;
    }
    // The whole list is in the one part (K-1): the summaries go first, the entries the check is compared with last
    expect(order).toEqual(['summaries', 'codexMentioned', 'ledger']);
    // The oldest entry of the list gives way first, and the ids of the others stay as they were
    expect(part(firstCut, 'ledger').items[0].ledger.key).toBe('K2');
    expect(firstCut.messages[0].content).not.toContain('K1 |');
    expect(firstCut.messages[0].content).toContain('K2 | Luku 1 | Fakta | Marketta Lind | Marketalla on harmaat silmät.');

    // With a list that was chosen by mentions the open promises are a part of their own, and it gives way
    // before the entries the check is compared with
    const chosen = (chars) => buildContext({
      task: { id: 'review', role: 'Rooli.', rules: [], instruction: 'Tarkistus: Jatkuvuus', payloadTag: 'teksti', payloadLabel: 'tarkistettava teksti',
        parts: ['codexAlways', 'codexMentioned', 'summaries', 'ledger', 'ledgerState', 'ledgerOpen'], payload: book().structure[3].content, limits: TIGHT.task.limits },
      project: book(), chapterId: 'l4', budget: { promptBudgetChars: chars, charsPerToken: 3, calibrated: true }
    });
    const tightOrder = [];
    for (let chars = chosen(60000).totalChars; chars > 0; chars--) {
      const built = chosen(chars);
      if (built.overBudget) break;
      for (const id of built.dropped) if (!tightOrder.includes(id)) tightOrder.push(id);
    }
    expect(tightOrder).toEqual(['summaries', 'ledgerOpen', 'codexMentioned', 'ledger']);
  });

  test('the limit of the check\'s list is the task\'s own: over it the oldest entries are left out and the part says so', () => {
    const lines = (limit) => part(continuity({ task: { limits: { summaries: 6000, ledger: limit } } }), 'ledger');
    expect(lines(16000).items).toHaveLength(8);
    expect(lines(16000).state).toBe('sent');
    const tight = lines(260);
    // The newest that fit, in reading order, with ids that start from one
    expect(tight.items.map(item => [item.ledger.key, item.ledger.id])).toEqual([['K1', 'e-resolved'], ['K2', 'e-own']]);
    expect(tight.state).toBe('cut');
    expect(describeParts(continuity({ task: { limits: { summaries: 6000, ledger: 260 } } })).dropped).toContain('Jatkuvuuskirja: aiemmat kirjaukset (osa)');
  });

  test('a project without entries, an old file and a first chapter add nothing; the task profiles that do not ask get nothing', () => {
    const plain = book();
    plain.structure = plain.structure.map(({ ledger, ...chapter }) => chapter);
    const built = continuity({ project: plain });
    expect(built.parts.some(item => /^ledger/.test(item.id))).toBe(false);
    expect(userOf(built)).not.toContain('jatkuvuuskirja');
    const first = buildContext({ task: 'write', project: book(), chapterId: 'l1', cursor: 0, budget });
    expect(first.parts.some(item => /^ledger/.test(item.id))).toBe(false);
    const edit = buildContext({ task: 'edit', project: book(), chapterId: 'l4', selection: { start: 0, end: 8 }, budget });
    expect(edit.parts.some(item => /^ledger/.test(item.id))).toBe(false);
    for (const id of ['edit', 'proofread', 'review', 'summary', 'ledger', 'threads', 'custom']) {
      expect(TASK_PROFILES[id].parts.some(name => /^ledger/.test(name))).toBe(false);
    }
  });
});

// Long-manuscript stage P6: a request finds what its text mentions by Voikko's base forms. The table is what the
// build machine's voikkospell answered (test/fixtures/voikko-baseforms.json).
describe('mentions by Voikko\'s base forms in a request (stage P6)', () => {
  const { buildLemmaTable } = require('../../src/services/language/lemmas');
  const { createEntry } = require('../../src/services/story/ledger');
  const TABLE = buildLemmaTable(require('../fixtures/voikko-baseforms.json'));
  const budget = { promptBudgetChars: 60000, charsPerToken: 3, calibrated: true };
  const NOW = '2026-11-29T10:00:00.000Z';
  const state = (id, subject, subjectId, text) => createEntry({ kind: 'state', subject, subjectId, text, quote: id, from: 0, to: 1 }, { id, status: 'confirmed', now: NOW });
  // No stem is given as an alias anywhere
  const project = () => ({
    language: 'fi',
    codex: [
      { id: 'cx-pekka', type: 'hahmo', name: 'Pekka', aliases: [], exclude: [], description: 'Kirvesmies.', state: 'mentioned' },
      { id: 'cx-marketta', type: 'hahmo', name: 'Marketta Lind', aliases: ['Marketta'], exclude: [], description: 'Pekan täti.', state: 'mentioned' },
      { id: 'cx-anna', type: 'hahmo', name: 'Anna', aliases: [], exclude: [], description: 'Kirjastonhoitaja.', state: 'mentioned' },
      { id: 'cx-zorblax', type: 'hahmo', name: 'Zorblax', aliases: [], exclude: [], description: 'Vieras.', state: 'mentioned' }
    ],
    structure: [
      { id: 'c1', title: 'Avain', content: 'Ensimmäinen luku.', ledger: [
        state('p-state', 'Pekka', 'cx-pekka', 'Pekalla on avain.'),
        state('r-state', 'Riitta', null, 'Riitalla on vene.'),
        state('a-state', 'Anna', 'cx-anna', 'Anna on matkoilla.')
      ] },
      { id: 'c2', title: 'Satama', content: 'Hän antoi kirjeen Pekalle. Marketan keppi kolahti, Riitan vene oli poissa ja Zorblaxin laiva nousi.' }
    ]
  });
  const part = (built, id) => built.parts.find(item => item.id === id);
  const write = (lemmas) => {
    const book = project();
    return buildContext({ task: 'write', project: book, chapterId: 'c2', cursor: book.structure[1].content.length, budget, lemmas });
  };

  test('without the table only the names the prefix rule finds are mentioned', () => {
    const built = write(null);
    expect(part(built, 'codexMentioned').items.map(item => item.key)).toEqual(['codex:cx-zorblax']);
    expect(part(built, 'ledgerState')).toBeUndefined();
    // Leaving the argument out is the same thing
    const book = project();
    expect(buildContext({ task: 'write', project: book, chapterId: 'c2', cursor: book.structure[1].content.length, budget }).messages).toEqual(built.messages);
  });

  test('with the table the entries the text names in any form are sent, and the state of those subjects with them', () => {
    const built = write(TABLE);
    // Pekalle and Marketan; "antoi" is not Anna; the invented name is still found by its beginning
    expect(part(built, 'codexMentioned').items.map(item => item.key).sort()).toEqual(['codex:cx-marketta', 'codex:cx-pekka', 'codex:cx-zorblax']);
    expect(built.messages[0].content).toContain('Pekka (hahmo): Kirvesmies.');
    expect(built.messages[0].content).not.toContain('Kirjastonhoitaja');
    // What Jatkuvuuskirja knows of Pekka (linked) and of Riitta (a plain name, found as Riitan)
    expect(part(built, 'ledgerState').items.map(item => item.ledger.id)).toEqual(['p-state', 'r-state']);
    expect(built.messages[0].content).not.toContain('Anna on matkoilla');
  });

  test('the names a proofreader is told to leave alone follow the same mentions', () => {
    const book = project();
    const names = (lemmas) => {
      const built = buildContext({ task: { id: 'proofread', payload: book.structure[1].content }, project: book, chapterId: 'c2', budget, lemmas });
      return part(built, 'names').text;
    };
    expect(names(null)).toBe('Erisnimet ja termit, joita ei korjata: Zorblax');
    expect(names(TABLE)).toContain('Pekka');
    expect(names(TABLE)).toContain('Marketta Lind');
    expect(names(TABLE)).not.toContain('Anna');
  });

  test('the continuity check\'s choice by mentions uses the table when the confirmed entries do not fit', () => {
    const book = project();
    const check = (lemmas, ledger) => buildContext({
      task: { id: 'review', role: 'Rooli.', rules: [], instruction: 'Tarkistus: Jatkuvuus', payloadTag: 'teksti', payloadLabel: 'tarkistettava teksti',
        parts: ['codexAlways', 'codexMentioned', 'summaries', 'ledger', 'ledgerState', 'ledgerOpen'], payload: book.structure[1].content, limits: { summaries: 6000, ledger } },
      project: book, chapterId: 'c2', budget, lemmas
    });
    // They fit: all three, with or without the table (ruling K-1)
    expect(part(check(null, 16000), 'ledger').items.map(item => item.ledger.id)).toEqual(['p-state', 'r-state', 'a-state']);
    expect(part(check(TABLE, 16000), 'ledger').items.map(item => item.ledger.id)).toEqual(['p-state', 'r-state', 'a-state']);
    // One character short of the three lines (a line is counted with the longest short id and its line break):
    // the prefix rule names none of the three subjects, the base forms name Pekka and Riitta
    const tight = part(check(null, 16000), 'ledger').items.reduce((sum, item) => sum + item.chars + 4, 0) - 1;
    // Nothing chosen: the part is listed as one that did not fit, with the count of what was left out
    expect(part(check(null, tight), 'ledger')).toMatchObject({ state: 'dropped', leftOut: 3, text: '', items: [] });
    expect(describeParts(check(null, tight)).dropped).toContain('Jatkuvuuskirja: aiemmat kirjaukset');
    expect(check(null, tight).messages[0].content).not.toContain('<jatkuvuuskirja>');
    const chosen = part(check(TABLE, tight), 'ledger');
    expect(chosen.items.map(item => item.ledger.id)).toEqual(['p-state', 'r-state']);
    expect(chosen).toMatchObject({ state: 'cut', leftOut: 1 });
  });
});

describe('the assistant profile (Liminal Engine, long-manuscript stage P9)', () => {
  const { createEntry } = require('../../src/services/story/ledger');
  const NOW = '2026-11-29T10:00:00.000Z';
  const entry = (id, kind, subject, subjectId, text, quote) => createEntry(
    { kind, subject, subjectId, text, quote, from: 0, to: quote.length },
    { id, source: 'author', status: 'confirmed', now: NOW }
  );
  const CODEX = [
    { id: 'cx-marketta', type: 'hahmo', name: 'Marketta Lind', aliases: ['Marketta'], exclude: [], description: 'Pekan täti, asuu Lehtolassa.', notes: 'EI MALLILLE', state: 'mentioned' },
    { id: 'cx-avain', type: 'esine', name: 'Merimiesarkun avain', aliases: ['avain'], exclude: [], description: 'Messinkinen avain, jossa on numero 17.', notes: '', state: 'always' },
    { id: 'cx-risto', type: 'hahmo', name: 'Risto Harju', aliases: ['Risto'], exclude: [], description: 'Kalastaja.', notes: '', state: 'mentioned' }
  ];
  const book = (overrides = {}) => ({
    language: 'fi',
    style: 'Lyhyet päälauseet.',
    brief: 'Romaani perinnöstä ja saaresta.',
    codex: CODEX,
    structure: [
      { id: 'k1', title: 'Avain', content: 'Ensimmäinen luku.', synopsis: 'Marketta antaa Pekalle avaimen.',
        ledger: [entry('e-eyes', 'fact', 'Marketta Lind', 'cx-marketta', 'Marketalla on harmaat silmät.', 'harmaat silmät')] },
      { id: 'k2', title: 'Salaisuus', content: 'SALAINEN TEKSTI.', synopsis: 'SALAINEN TIIVISTELMÄ.', noAI: true,
        ledger: [entry('e-secret', 'fact', 'Marketta Lind', 'cx-marketta', 'SALAINEN KIRJAUS.', 'SALAINEN')] },
      { id: 'k3', title: 'Satama', content: 'Alussa satama oli tyhjä.\n\nRisto korjasi verkkoja laiturilla, ja Pekka katsoi häntä.\n\nIlta tuli.', synopsis: 'Pekka tapaa Riston satamassa.' },
      { id: 'k4', title: 'Paluu', content: 'Neljäs luku.', synopsis: 'Pekka palaa kaupunkiin.' }
    ],
    ...overrides
  });
  const budget = { promptBudgetChars: 60000, charsPerToken: 3, calibrated: true };
  const ask = (extra = {}) => buildContext({
    task: { id: 'assistant', rules: ['Sääntö.'], instruction: 'Minkä väriset silmät Marketta Lindillä on?', instructionLabel: 'kysymys', ...(extra.task || {}) },
    project: extra.project || book(), chapterId: extra.chapterId || 'k3', budget, cursor: extra.cursor, selection: extra.selection || null,
    exclude: extra.exclude || [], text: extra.text
  });
  const userOf = (built) => built.messages[0].content;
  const part = (built, id) => built.parts.find(item => item.id === id);

  test('the book\'s fields in the system text; the question in <kysymys>; the summaries of every other chapter, numbered in reading order', () => {
    const built = ask();
    expect(built.blocked).toBeNull();
    expect(built.bookOnly).toBeUndefined();
    expect(built.system).toContain(TASK_PROFILES.assistant.role);
    expect(built.system).toContain('<tyyliohje>\nLyhyet päälauseet.\n</tyyliohje>');
    expect(built.system).toContain('<kirjan_ydin>\nRomaani perinnöstä ja saaresta.\n</kirjan_ydin>');
    // An entry that is always sent, with its description and never its notes
    expect(built.system).toContain('Messinkinen avain, jossa on numero 17.');
    expect(built.system).not.toContain('EI MALLILLE');
    const text = userOf(built);
    expect(text).toMatch(/<kysymys>\nMinkä väriset silmät Marketta Lindillä on\?\n<\/kysymys>$/);
    // Every other chapter's summary, also the one after the open chapter; the protected one is left out
    const summaries = /<kirjan_luvut>\n([\s\S]*?)\n<\/kirjan_luvut>/.exec(text)[1].split('\n');
    expect(summaries).toEqual(['Luku 1: Avain – Marketta antaa Pekalle avaimen.', 'Luku 4: Paluu – Pekka palaa kaupunkiin.']);
    expect(part(built, 'summaries').skippedNoAI).toEqual([2]);
    expect(text).not.toContain('<aiemmat_luvut>');
    // The open chapter's own summary is sent as such
    expect(text).toContain('<luvun_tiivistelma>\nPekka tapaa Riston satamassa.\n</luvun_tiivistelma>');
    expect(part(built, 'instruction').label).toBe('kysymys');
  });

  // The P9 follow-up, review C-09: the contract's names part (book fields, names, Tarinakansio …). Fix round 1, review
  // C-01: in the user message, after the Tarinakansio entries there, never in the system text
  test('the names as they are spelled, in the user message after the entries mentioned; in a protected chapter only the book\'s and the question\'s', () => {
    const built = ask();
    const text = userOf(built);
    expect(text).toContain('<erisnimet>\nErisnimet ja termit kirjoitetaan näin: Merimiesarkun avain, Risto Harju, Marketta Lind\n</erisnimet>');
    expect(text.indexOf('<tarinakansio_mainitut>')).toBeLessThan(text.indexOf('<erisnimet>'));
    expect(text.indexOf('<erisnimet>')).toBeLessThan(text.indexOf('<jatkuvuuskirja_tila>'));
    expect(built.system).not.toContain('<erisnimet>');
    expect(part(built, 'names')).toMatchObject({ label: 'erisnimet', where: 'user', state: 'sent' });
    // The row's list has the parts in the order they are sent
    const order = built.parts.map(item => item.id);
    expect(order.indexOf('codexMentioned')).toBeLessThan(order.indexOf('names'));
    expect(order.indexOf('names')).toBeLessThan(order.indexOf('ledgerState'));
    expect(describeParts(built).line).toMatch(/ · erisnimet \d+/);
    // Switched off on the row, it is not sent
    expect(userOf(ask({ exclude: ['names'] }))).not.toContain('<erisnimet>');
    // A chapter marked Ei tekoälylle: the names its text holds are not looked for there, only the question's
    const blocked = ask({ chapterId: 'k2', task: { instruction: 'Kuka on Risto?' }, text: 'SALAINEN TEKSTI. Marketta.' });
    expect(userOf(blocked)).toContain('<erisnimet>\nErisnimet ja termit kirjoitetaan näin: Merimiesarkun avain, Risto Harju\n</erisnimet>');
    expect(blocked.system).not.toContain('<erisnimet>');
    // The other profiles keep the names in the system text, after the entries always sent there
    const summary = buildContext({ task: 'summary', project: book(), chapterId: 'k3', budget });
    expect(summary.system).toContain('<erisnimet>');
    expect(part(summary, 'names').where).toBe('system');
  });

  // Fix round 1, review C-01: the names' order followed the mentions near the caret and in the question, so two
  // questions of one chapter had two system texts and the conversation lost its cached prefix
  test('the system text is the same for every question of one chapter and role, wherever the caret stands and whoever the question names', () => {
    const project = book();
    project.structure[2].content = 'Marketta tuli. Marketta istui.\n\nRisto korjasi verkkoja. Risto lauloi. Risto nauroi.\n\nAvain oli pöydällä.';
    const content = project.structure[2].content;
    const at = (cursor, instruction) => ask({ project, cursor, task: { instruction, limits: { before: 40, after: 40 } } });
    const builds = [
      at(0, 'Kuka on Risto?'),
      at(content.length, 'Missä kylässä hän asuu?'),
      at(content.indexOf('Risto lauloi'), 'Mitä Marketta Lind sanoi?'),
      at(content.indexOf('Avain'), 'Kuka rakensi mökin?')
    ];
    for (const built of builds) expect(built.system).toBe(builds[0].system);
    // … while the names in the user message follow the place and the question, as the entries mentioned there do
    const names = builds.map(built => /<erisnimet>\n([\s\S]*?)\n<\/erisnimet>/.exec(userOf(built))[1]);
    expect(new Set(names).size).toBeGreaterThan(1);
    // Another chapter of the book: the system text is still the same
    expect(ask({ project, chapterId: 'k1', task: { instruction: 'Kuka on Risto?' } }).system).toBe(builds[0].system);
  });

  test('Tarinakansio: what the question names, and what the open chapter names anywhere, also far from the cursor', () => {
    // The cursor at the chapter's start: Risto is named in the second paragraph only (outside a short window)
    const built = ask({ cursor: 0, task: { limits: { before: 0, after: 10 } } });
    const mentioned = /<tarinakansio_mainitut>\n([\s\S]*?)\n<\/tarinakansio_mainitut>/.exec(userOf(built))[1];
    expect(mentioned).toContain('Pekan täti, asuu Lehtolassa.');
    expect(mentioned).toContain('Kalastaja.');
  });

  test('the confirmed entries of earlier chapters about the named subjects; nothing of a protected chapter', () => {
    const text = userOf(ask());
    expect(text).toContain('<jatkuvuuskirja_tila>');
    expect(text).toContain('Marketalla on harmaat silmät.');
    expect(text).not.toMatch(/SALAINEN/);
  });

  test('the text around the cursor and the selection as the payload, in its place between them', () => {
    const project = book();
    const content = project.structure[2].content;
    const from = content.indexOf('Risto korjasi');
    const to = content.indexOf('laiturilla,') + 'laiturilla,'.length;
    const built = ask({ task: { instruction: 'Lyhennä tätä.', payloadTag: 'valinta', payloadLabel: 'valinta' }, selection: { from, to } });
    const text = userOf(built);
    expect(text).toContain('<edeltava_teksti>\nAlussa satama oli tyhjä.\n</edeltava_teksti>');
    expect(text).toContain('<valinta>\nRisto korjasi verkkoja laiturilla,\n</valinta>');
    expect(text.indexOf('<edeltava_teksti>')).toBeLessThan(text.indexOf('<valinta>'));
    expect(text.indexOf('<valinta>')).toBeLessThan(text.indexOf('<seuraava_teksti>'));
    expect(text.indexOf('<seuraava_teksti>')).toBeLessThan(text.indexOf('<kysymys>'));
    // Without a selection there is no payload part at all
    expect(part(ask(), 'payload')).toBeUndefined();
  });

  test('a chapter marked Ei tekoälylle: the request goes, and nothing of the chapter is in it (its text, selection, summary, entries)', () => {
    const built = ask({ chapterId: 'k2', selection: { from: 0, to: 8 }, task: { payloadTag: 'valinta', instruction: 'Kuka on Marketta?' }, text: 'SALAINEN TEKSTI.' });
    expect(built.blocked).toBeNull();
    expect(built.bookOnly).toBe(true);
    const all = built.system + userOf(built);
    expect(all).not.toMatch(/SALAINEN/);
    expect(part(built, 'payload')).toBeUndefined();
    expect(part(built, 'before')).toBeUndefined();
    expect(part(built, 'chapterSummary')).toBeUndefined();
    // The rest of the book is there: the other chapters' summaries and the entries of the chapter before
    expect(userOf(built)).toContain('Luku 1: Avain – Marketta antaa Pekalle avaimen.');
    expect(userOf(built)).toContain('Luku 3: Satama');
    expect(userOf(built)).toContain('Marketalla on harmaat silmät.');
    expect(userOf(built)).toContain('<kysymys>\nKuka on Marketta?\n</kysymys>');
    // Every other task is still refused in such a chapter
    for (const id of ['edit', 'write', 'review', 'summary']) {
      expect(buildContext({ task: id, project: book(), chapterId: 'k2', budget }).blocked).toBe('noAI');
    }
  });

  test('the earlier turns take room: overheadChars comes off the budget, and the summaries give way first', () => {
    const roomy = ask();
    const tight = ask({ task: { overheadChars: 60000 - roomy.totalChars + 60 } });
    expect(tight.budgetTokens).toBeLessThan(roomy.budgetTokens);
    expect(tight.dropped[0]).toBe('summaries');
    expect(userOf(tight)).toContain('<kysymys>');
  });

  test('the summaries of the other profiles are still only of the chapters before, in <aiemmat_luvut>', () => {
    const built = buildContext({ task: 'write', project: book(), chapterId: 'k3', budget });
    const text = userOf(built);
    expect(text).toContain('<aiemmat_luvut>\nLuku 1: Avain – Marketta antaa Pekalle avaimen.\n</aiemmat_luvut>');
    expect(text).not.toContain('Paluu');
  });

  // Fix round 1 of the stage, C-04: a draft must not know what the book says later
  test('a request for text (summariesAll: false) gets only the chapters before, in <aiemmat_luvut>; the row says which', () => {
    const built = ask({ task: { summariesAll: false, instruction: 'Kirjoita kaksi virkettä satamasta.' } });
    const text = userOf(built);
    expect(text).toContain('<aiemmat_luvut>\nLuku 1: Avain – Marketta antaa Pekalle avaimen.\n</aiemmat_luvut>');
    expect(text).not.toContain('<kirjan_luvut>');
    expect(text).not.toContain('Paluu');
    expect(built.summariesAll).toBeUndefined();
    // Talk is about the whole book, and the result says so (ContextRow's note names "muiden lukujen tiivistelmät")
    expect(ask().summariesAll).toBe(true);
    expect(buildContext({ task: 'write', project: book(), chapterId: 'k3', budget }).summariesAll).toBeUndefined();
  });

  // Fix round 1, C-05: the chapters' numbers in brackets, so that they do not run into the size after the label
  test('the summaries\' chapters stand in brackets on the row: "tiivistelmät (luvut 1, 4) 72"', () => {
    const built = ask();
    expect(part(built, 'summaries').label).toBe('tiivistelmät (luvut 1, 4)');
    expect(describeParts(built).line).toMatch(/ · tiivistelmät \(luvut 1, 4\) \d+/);
  });

  // Review of the stage, C-06: a chapter under another chapter
  test('a chapter under another chapter: numbered as the outline, its own summary and text sent, a protected sibling left out', () => {
    const project = book({
      structure: [
        { id: 'k1', title: 'Avain', content: 'Ensimmäinen luku.', synopsis: 'Marketta antaa Pekalle avaimen.',
          children: [
            { id: 'k1a', title: 'Yö', content: 'Risto valvoi.', synopsis: 'Risto valvoo laiturilla.' },
            { id: 'k1b', title: 'Salaisuus', content: 'SALAINEN TEKSTI.', synopsis: 'SALAINEN TIIVISTELMÄ.', noAI: true }
          ] },
        { id: 'k4', title: 'Paluu', content: 'Neljäs luku.', synopsis: 'Pekka palaa kaupunkiin.' }
      ]
    });
    const built = ask({ project, chapterId: 'k1a' });
    const text = userOf(built);
    expect(built.blocked).toBeNull();
    // Numbered as the outline (the P11 follow-up 2): the protected sibling is 1.2, the next top-level chapter 2
    expect(text).toContain('<kirjan_luvut>\nLuku 1: Avain – Marketta antaa Pekalle avaimen.\nLuku 2: Paluu – Pekka palaa kaupunkiin.\n</kirjan_luvut>');
    expect(text).toContain('<luvun_tiivistelma>\nRisto valvoo laiturilla.\n</luvun_tiivistelma>');
    expect(text).toContain('Risto valvoi.');
    expect(text).not.toMatch(/SALAINEN/);
    expect(part(built, 'summaries').skippedNoAI).toEqual(['1.2']);
  });
});
