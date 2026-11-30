// What is left of the two old checkers of the Projekti tab after the long-manuscript stage P5, and what is gone.
//
// Tarkista johdonmukaisuus (ConsistencyChecker.js: a model call per character that asked for JSON, a timeline
// rule and a location rule) is removed: contradictions are looked for by the Jatkuvuus check of Tarkistus against
// the confirmed entries of Jatkuvuuskirja. Its naming rule lives on as the check Nimen kirjoitusasu
// (consistencyRules.js, tested in consistencyRules.test.js; the cases of the old checker's own test are here).
// Tunnista juonilangat moved to the request layer (threadPass.js, tested in threadPass.test.js); the tracker's
// statistics, warnings and timeline stay.
const fs = require('fs');
const path = require('path');
const { nameVariationHits } = require('../../src/services/validation/consistencyRules');
// The variations of the book through the check's own reading of each chapter (nameFindings, the old list over the
// book, had no caller and went in the P11 follow-up 1)
const variationsOf = (project) => project.structure.flatMap(chapter => nameVariationHits(project, chapter.content, chapter.id));

const root = path.join(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

beforeAll(() => {
  require('../../src/services/story/PlotThreadTracker.js');
});

// Final polish round 1. The sample project calls its people by first name ("Aino", "Eerolle"), its
// character list holds the whole names. F2 (25 Nov 2026): the Tarinakansio matcher decides what is a form of
// a name, and a variation is only another base spelling that is likely the same person: Marja beside Maria
// is another name, Katarina beside Katariina a variation.
describe('the naming rule knows a character by its first name and inflected forms', () => {
  const sample = () => ({
    title: 'Lumen alla',
    language: 'fi',
    characters: [
      { id: 'c1', name: 'Aino Lehto' },
      { id: 'c2', name: 'Eero Salmi' },
      { id: 'c3', name: 'Asianajaja Koskinen' }
    ],
    codex: [{ id: 'k1', type: 'hahmo', name: 'Eero Salmi', aliases: ['Eki'] }],
    structure: [
      { id: 'ch1', title: 'Saapuminen', content: 'Illalla Aino nosti laukkunsa. Aina satoi. Asia oli selvä. Hän kirjoitti Eerolle.', annotations: [] },
      { id: 'ch2', title: 'Talo', content: 'Aamulla Ainon huoneessa oli kylmä. Sitten Eki soitti. Hän kävi Asianajajan luona ja tapasi Koskisen.', annotations: [] }
    ]
  });

  test('the first name, an alias and inflected forms are not spelling variations', () => {
    expect(variationsOf(sample())).toEqual([]);
  });

  test('a different spelling in the middle of a sentence is still listed; another name is not', () => {
    const project = sample();
    project.characters = [{ id: 'c1', name: 'Maria' }];
    project.codex = [];
    project.structure[0].content = 'Illalla Maria tuli kotiin. Marketta ei ollut paikalla, mutta sitten Marja soitti.';
    expect(variationsOf(project)).toEqual([]);

    project.characters = [{ id: 'c1', name: 'Katariina' }];
    project.structure[0] = { ...project.structure[0], content: 'Illalla Katariina tuli kotiin. Marketta ei ollut paikalla, mutta sitten Katarina soitti.' };
    const hits = variationsOf(project);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ name: 'Katariina', variant: 'Katarina', text: 'Katarina' });
  });
});

describe('thread statistics add up', () => {
  test('every thread is open, resolved or abandoned; planned, open and developing count as open', () => {
    const tracker = new window.PlotThreadTracker({
      plotThreads: [
        { id: 't1', status: 'developing' }, { id: 't2', status: 'open' }, { id: 't3', status: 'planned' },
        { id: 't4', status: 'active' }, { id: 't5' }, { id: 't6', status: 'resolved' }, { id: 't7', status: 'abandoned' }
      ]
    });
    const stats = tracker.getStats();
    expect(stats).toMatchObject({ total: 7, active: 5, resolved: 1, abandoned: 1 });
    expect(stats.active + stats.resolved + stats.abandoned).toBe(stats.total);
  });

  test('the Projekti tab names abandoned threads only when there are some', () => {
    expect(read('app.js')).toContain("${stats.abandoned > 0 ? ` · ${stats.abandoned} hylätty` : ''}");
  });

  test('a thread confirmed from a proposal reads in the tracker\'s timeline like any other', () => {
    const { threadFromProposal } = require('../../src/services/ai/threadPass');
    const project = { structure: [{ id: 'a', title: 'Avain', content: 'x' }, { id: 'b', title: 'Kirjasto', content: 'x' }, { id: 'c', title: 'Vene', content: 'x' }], plotThreads: [] };
    const thread = threadFromProposal(
      { name: 'Kirjeet', type: 'mystery', chapters: [1, 3], resolved: false, resolvedIn: null, description: 'Kirjeiden salaisuus.', questions: ['Mitä niissä lukee?'] },
      project, { now: '2026-11-29T10:00:00.000Z', makeId: () => 'thread_1' }
    );
    project.plotThreads.push(thread);
    const tracker = new window.PlotThreadTracker(project);
    expect(tracker.getTimeline('thread_1').map(step => [step.type, step.chapterIndex, step.chapterTitle])).toEqual([
      ['introduced', 0, 'Avain'], ['development', 2, 'Vene']
    ]);
    expect(tracker.getStats()).toMatchObject({ total: 1, active: 1, resolved: 0 });
  });
});

describe('the old consistency path is gone (stage P5)', () => {
  const app = read('app.js');

  test('the checker\'s file, its loader row, its copy into the build and its state are removed', () => {
    expect(fs.existsSync(path.join(root, 'src/services/validation/ConsistencyChecker.js'))).toBe(false);
    expect(app).not.toMatch(/ConsistencyChecker\.js|window\.ConsistencyChecker|consistencyCheckerRef/);
    expect(app).not.toMatch(/runConsistencyCheck|consistencyErrors|checkingConsistency|consistencyChecked/);
    expect(read('scripts/post-build.js')).not.toContain('ConsistencyChecker');
  });

  test('no button of the Projekti tab starts the old check; the section points to Tarkistus', () => {
    expect(app).not.toContain("'Tarkista johdonmukaisuus'");
    expect(app).not.toContain('Tekoäly tarkistaa hahmot, aikajanan ja paikat ristiriitojen varalta.');
    expect(app).toContain('Ristiriidat etsitään Tarkistus-välilehden Jatkuvuus-tarkistuksella.');
  });

  test('the timeline rule, the location rule and the model step\'s sentences are not in the rules module; the naming rule is', () => {
    const rules = require('../../src/services/validation/consistencyRules');
    for (const gone of ['timelineFindings', 'locationFindings', 'extractDates', 'mentionSentences']) expect(rules[gone]).toBeUndefined();
    expect(typeof rules.nameVariationHits).toBe('function');
    const source = read('src/services/validation/consistencyRules.js');
    expect(source).not.toMatch(/TRAVEL_WORDS|DATE_NUMERIC|statementPattern/);
  });

  test('Tunnista juonilangat no longer goes through the old call, asks for JSON or writes the thread list by itself', () => {
    const tracker = read('src/services/story/PlotThreadTracker.js');
    expect(tracker).not.toMatch(/detectThreads\s*\(|claudeAPI|JSON\.parse/);
    expect(new window.PlotThreadTracker({ plotThreads: [] }).detectThreads).toBeUndefined();
    expect(app).not.toMatch(/detectPlotThreads|detectThreads\(|setDetectingThreads/);
    // The run's result becomes proposals; a thread is added only by the author's Vahvista
    expect(app).toContain('setThreadProposals({ items: waiting.items, model, leftOut: result.leftOut })');
    expect(app).not.toMatch(/plotThreads:\s*result\./);
    const pass = read('src/services/ai/threadPass.js');
    expect(pass).not.toMatch(/claudeAPI|callAIWithMode|JSON\.parse/);
    expect(pass).toContain("role: 'analysis'");
  });
});
