/** @jest-environment node */
// Long-manuscript stages P6 and P7: how the app is wired to Voikko's base forms (the lemma tables of mention
// matching) and to Etsi ▸ Kaikki taivutusmuodot. The rules themselves are tested in their own modules (lemmas,
// lemmaCache, lemmaSearch, termMatch, codex, ledger, contextBuilder, consistencyRules); this file reads the
// sources that Jest cannot load (app.js and the components are ES modules for webpack) and checks that they
// call those rules, and nothing else, for the stage's work.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const app = read('app.js');
// The body of a `const name = …` of app.js up to the next top-level const of the component
const bodyOf = (name) => {
  const start = app.indexOf(`  const ${name} = `);
  if (start === -1) throw new Error(`app.js has no ${name}`);
  const next = app.indexOf('\n  const ', start + 10);
  return app.slice(start, next === -1 ? undefined : next);
};

describe('P6: the lemma tables are kept warm without a Voikko call for a key press', () => {
  const hook = read('src/components/useLemmas.js');

  test('the app keeps the cache warm from one place, with the open chapter as the editor has it', () => {
    expect(app).toContain("import { useLemmas, useLemmaWarmup } from './src/components/useLemmas.js';");
    expect(app).toContain("useLemmaWarmup({ project, activeChapterId: activeChapter ? activeChapter.id : null, activeText: activeChapter ? activeChapter.content : '', projectKey: projectEpoch });");
    expect((app.match(/useLemmaWarmup\(/g) || []).length).toBe(1);
  });

  test('a chapter that is opened is asked at once, an edited one only after a pause in typing', () => {
    // Opening: not dependent on the text, so typing does not start it again
    expect(hook).toContain("cache.warm(activeChapterId, typeof activeText === 'string' ? activeText : '');\n  }, [active, activeChapterId, projectKey]);");
    // Editing: the debounced call (its timer is restarted; lemmaCache.test.js shows that no batch leaves before the pause)
    expect(hook).toContain("cache.warmLater(activeChapterId, typeof activeText === 'string' ? activeText : '');\n  }, [active, activeChapterId, activeText]);");
    // The hook itself calls nothing of Voikko: the cache is the only way to it
    expect(hook).not.toMatch(/electronAPI|voikkoAnalyze/);
  });

  test('the other chapters and the names of the project follow in the background, and another project starts from nothing', () => {
    expect(hook).toContain('cache.warmTerms(projectTerms(current));');
    // Which chapters are handed over, and that a failed batch is asked again, is createSweep of the cache's
    // module (lemmaCache.test.js); the hook gives it every chapter of the tree
    expect(hook).toContain('if (!sweepRef.current) sweepRef.current = createSweep(cache);');
    expect(hook).toContain('sweepRef.current.run(flatChapters(current && current.structure));');
    expect(hook).not.toMatch(/ensureChapters|seenRef/);
    expect(hook).toContain('cache.reset();');
    expect(hook).toContain('sweepRef.current.reset();');
    expect(hook).toContain('}, [projectKey]);');
    // Nothing is done without Voikko or with the setting off
    expect((hook.match(/if \(!active/g) || []).length).toBe(3);
  });

  test('a component renders again when the table grows, a burst of batches as one render', () => {
    expect(hook).toContain('const stop = cache.subscribe(() => {');
    expect(hook).toContain('}, RENDER_DELAY_MS);');
    expect(hook).toContain('table: cache.table(),');
    expect(hook).toContain('searchTable: cache.table({ any: true }),');
  });

  test('the tables are memory only: the cache and the search write nowhere', () => {
    for (const file of ['src/services/language/lemmaCache.js', 'src/services/language/lemmas.js', 'src/services/language/lemmaSearch.js', 'src/components/useLemmas.js']) {
      const source = read(file);
      expect(source).not.toMatch(/localStorage|sessionStorage|indexedDB|saveProject|writeFile|setProject\(/);
    }
    // The one thing stored is the setting, in the interface settings and not in the project file
    const cache = read('src/services/language/lemmaCache.js');
    expect(cache).toContain("SETTING_KEY: 'codex.voikkoForms'");
    expect(app).not.toMatch(/lemmas?:\s*getLemmaCache\(\)\.snapshot/);
  });
});

describe('P6: the main process answers with base forms only when asked to', () => {
  const main = read('electron.js');

  test('voikko:analyze trims its answer to the base forms for the lemma tables; other callers get what they got', () => {
    expect(main).toContain("const { createVoikko, baseFormsOf: voikkoBaseForms } = require('./utils/voikko');");
    expect(main).toContain("ipcMain.handle('voikko:analyze', async (_event, { words, suggest, baseForms } = {}) => {");
    expect(main).toContain('return { success: true, results: baseForms === true ? voikkoBaseForms(results) : results };');
    // The cache asks for the trimmed form
    expect(read('src/services/language/lemmaCache.js')).toMatch(/analyze\(\{ words[^}]*baseForms: true \}\)/);
  });

  test('FAUST_VOIKKO=off in the environment of the app is the one switch that makes Voikko not found', () => {
    const voikko = read('utils/voikko.js');
    expect(voikko).toContain("const switchedOff = () => String(env.FAUST_VOIKKO || '').trim().toLowerCase() === 'off';");
    // No other file reads the switch
    for (const file of ['electron.js', 'preload.js', 'app.js']) expect(read(file)).not.toContain('FAUST_VOIKKO');
  });
});

describe('P6: Tarinakansio counts by base form and has the setting', () => {
  const panel = read('src/components/CodexPanel.js');

  test('the counts read the table of the cache, chapter by chapter, over every chapter of the tree', () => {
    expect(panel).toContain("import { useLemmas } from './useLemmas.js';");
    expect(panel).toContain('const lemmas = useLemmas();');
    expect(panel).toContain('const mentions = useMentionCounts(project.structure, entries, mentionsEnabled, lemmas);');
    expect(panel).toContain('setResult(countMentions(flatChapters(structure), entries, {');
    // The table is read when the count runs, at the same moment as the chapters' stamps: a table of an older
    // render kept under a newer stamp left a chapter's count at the prefix rule's (fix round 1)
    expect(panel).toContain("const now = table && lemmas && typeof lemmas.tableNow === 'function' ? lemmas.tableNow() : table;");
    expect(panel).toContain('...(now ? { lemmas: now, lemmaStamp: stamp } : null)');
    expect(read('src/components/useLemmas.js')).toContain('tableNow: () => cache.table()');
    // Nothing here asks Voikko anything
    expect(panel).not.toMatch(/voikkoAnalyze|getLemmaCache\(\)\.(warm|ensureChapters)/);
  });

  test('the setting is a switch of the panel, stored with the interface settings, on by default', () => {
    expect(panel).toContain("setting: 'Tunnista taivutusmuodot Voikolla',");
    expect(panel).toMatch(/useSetting\(LEMMA_CACHE\.SETTING_KEY, true\)/);
    expect(panel).toContain('checked: lemmas.available && formsOn !== false,');
    expect(panel).toContain('onChange: (ev) => setFormsOn(ev.target.checked)');
  });

  test('without Voikko the switch is disabled and says why on the page; it is not drawn before the answer is known', () => {
    // The words are codex.js's since the P11 follow-up 2 (FORMS_SWITCH_TEXT)
    expect(panel).toContain('needsVoikko: FORMS_SWITCH_TEXT.needsVoikko,');
    expect(require('../../src/services/story/codex').FORMS_SWITCH_TEXT.needsVoikko).toBe('Vaatii Voikon.');
    expect(panel).toContain('disabled: !lemmas.available,');
    // On or off it says what it does, without Voikko why not (codex.js formsSwitchHint, the P11 follow-up 2)
    expect(panel).toContain("e('div', { className: 'faust-field__hint' }, formsSwitchHint({ available: lemmas.available, on: formsOn !== false })),");
    expect(panel).toContain('const formsSwitch = mentionsEnabled && lemmas.known && e(');
  });

  test('the hints of the alias field and of an entry with no mentions follow the rule in use', () => {
    expect(panel).toContain("field('Aliakset ja sanavartalot', input('aliases'), lemmaTable ? FORMS_TEXT.aliasVoikko : FORMS_TEXT.aliasPrefix),");
    expect(panel).toContain("lemmaTable ? FORMS_TEXT.noneVoikko : FORMS_TEXT.nonePrefix)");
    // Näytä tässä luvussa marks the same hits the count has
    expect(panel).toContain('matchPrepared(activeText, prepared, lemmaTable ? { lemmas: lemmaTable } : undefined)');
  });
});

describe('P6: the other readers of mentions take the same table', () => {
  test('the editor underlines a mention in the forms Tarinakansio counts, with no call of its own', () => {
    const editor = read('src/components/FaustEditor.js');
    expect(editor).toContain('const { table: lemmaTable } = useLemmas();');
    expect(editor).toContain('() => (termLists ? { ...termLists, lemmas: lemmaTable } : null),');
    expect(editor).toContain('[termLists, lemmaTable]');
    const core = read('src/editor/termHighlightCore.js');
    expect(core).not.toMatch(/voikkoAnalyze|electronAPI|lemmaCache/);
  });

  test('Jatkuvuuskirja links a subject by base form, and asks for a typed subject only after a pause', () => {
    const panel = read('src/components/LedgerPanel.js');
    expect(panel).toContain('const { table: lemmaTable, active: lemmaActive } = useLemmas();');
    // ledgerForm.js changedForm since the P11 follow-up 2
    expect(panel).toContain('changedForm(current, patch, codex, lemmaTable)');
    expect(panel).toContain('const timer = setTimeout(() => { getLemmaCache().warmTerms([formSubject]); }, 400);');
    expect(panel).toContain('planSave(form, { chapter, chapterId, text, project, codex, lemmas: lemmaTable, deps: DEPS, now: now() })');
  });

  test('the proposals of Poimi kirjaukset are linked with the table after their subjects have been asked', () => {
    expect(app).toContain('await lemmasReady({ project: projectRef.current, terms: result.drafts.map(draft => draft && draft.subject) });');
    expect(app).toContain('lemmas: getLemmaCache().table(), model: modelLabel(result.model), logId: result.logId,');
  });

  test('the row of an open Pikamuokkaus prompt is built again when the table changes, while the prompt waits for its instruction (review A-01)', () => {
    const setup = read('src/services/ai/quickEditSetup.js');
    expect(setup).toContain("import { lemmasReady, followTable, getLemmaCache, LEMMA_CACHE } from '../language/lemmaCache.js';");
    expect(setup).toContain('followTable(getLemmaCache(), () => {');
    // The words of a write prompt's direction are asked after a pause in typing (never for a key press), so the
    // row shows the entries a name in the direction will bring into the request
    expect(setup).toContain('asking = setTimeout(() => askDirection(view, slot), LEMMA_CACHE.WARM_DELAY_MS);');
    expect(setup).toContain('const waiting = lemmasReady({ words: [field.value] });');
    expect(setup).toContain("if (open && open.ui && open.ui.phase === 'idle') dryBuild(view);");
    // followTable itself (one call for a burst, the setting too) is tested in lemmaCache.test.js
    expect(read('src/services/language/lemmaCache.js')).toContain('function followTable(cache, listener, options) {');
  });

  test('Mitä malli näkee is built again when the table changes, by the session that reads the table at every build', () => {
    const row = read('src/components/ContextRow.js');
    expect(row).toContain('const { table: lemmaTable } = useLemmas();');
    expect(row).toContain('project, chapterId, text, cursor, from, to, exclude, include, role, answerTokens, lemmaTable]);');
    const session = read('src/services/ai/contextSession.js');
    expect(session).toContain("else if (lemmaSource && typeof lemmaSource.table === 'function') lemmas = lemmaSource.table();");
    expect(session).toContain('sharedSession = createContextSession({ aiClient: getAIClient(), settings: getSettingsStore(), lemmas: getLemmaCache() });');
  });
});

describe('P6: a request to the model waits for the chapter\'s table, with a time limit', () => {
  test('Pikamuokkaus and Jatka kirjoittamista wait through the one gate of the controller', () => {
    const setup = read('src/services/ai/quickEditSetup.js');
    expect(setup).toContain("import { lemmasReady, followTable, getLemmaCache, LEMMA_CACHE } from '../language/lemmaCache.js';");
    // With the words of the instruction or the direction: mentions are looked for in them too (C-05)
    expect(setup).toContain('lemmasReady: (chapterId, text, words) => lemmasReady({ project: getProject(), chapterId, text, words }),');
    const quick = read('src/services/ai/quickEdit.js');
    expect(quick).toContain('waiting = lemmasReady(chapterId, editor.value, words);');
    // Uusi yritys of a draft goes through the same wait (and since the P9 follow-up's fix round 1, A-03, a stop
    // during it is said: quickEdit.test.js)
    expect(quick).toContain('whenLemmas(record, chapterId, record.direction, () => retryWrite(record, block.id, chapterId), () => {');
  });

  test('Kielenhuolto waits before it plans; Tarkista uudelleen tells the cache what was found', () => {
    const panel = read('src/components/LanguagePanel.js');
    expect(panel).toContain('prepare: () => lemmasReady({ project: projectRef.current, chapterId: startedFor, text: runText }),');
    expect(panel).toContain("if (recheck) getLemmaCache().noteStatus(found || { available: false, reason: 'not-found' });");
  });

  test('the checks of Tarkistus and Tee tiivistelmä wait in their own modules', () => {
    const controller = read('src/services/review/reviewController.js');
    expect(controller).toMatch(/lemmas: \{ table: \(\) => getLemmaCache\(\)\.table\(\), ready: lemmasReady \}/);
    expect(read('src/services/ai/summaryPass.js')).toContain('lemmasReady');
    // The wait has a limit: a Voikko that does not answer does not hold a request
    expect(read('src/services/language/lemmaCache.js')).toContain('READY_TIMEOUT_MS: 1500');
  });

  test('a chapter marked Ei tekoälylle may be analysed by Voikko, and the table carries no text to a model', () => {
    // The table holds word forms and base forms only, and nothing of it is put into a request: the context
    // builder reads it to choose entries, the request text comes from the entries themselves
    const builder = read('src/services/ai/contextBuilder.js');
    expect(builder).not.toMatch(/lemmas\.(table|get)\([^)]*\)\s*\.join/);
    expect(read('src/services/language/lemmaCache.js')).not.toMatch(/noAI|aiClient|sendRequest/);
  });
});

describe('P7: Etsi ▸ Kaikki taivutusmuodot', () => {
  const list = read('src/components/SearchFormsList.js');

  test('the option needs Voikko: it follows the cache, not the Tarinakansio setting, and says why when disabled', () => {
    expect(app).toContain('const formsSearch = searchForms && lemmas.available;');
    expect(app).toContain('e(SearchFormsOption, { checked: searchForms, available: lemmas.available, known: lemmas.known, onChange: setSearchForms })');
    // Before Voikko's first answer it waits with its reason (the P11 follow-up 2, review C-08 a)
    expect(list).toContain('const reason = !known ? TEXT.checking : !available ? TEXT.needsVoikko : null;');
    expect(list).toContain('disabled: !available,');
    expect(list).toContain("reason && e('span', { className: 'faust-check__hint' }, reason));");
  });

  test('the search reads every chapter of the tree as it is now, the nested ones too', () => {
    const chapters = bodyOf('formSearchChapters');
    expect(chapters).toContain('flatChapters(projectRef.current.structure)');
    expect(chapters).toContain('content: chapterText(chapter)');
    // The run is the controller of lemmaSearch.js behind a hook; the app hands it the three things it needs
    expect(app).toContain('const formSearch = useFormSearch({ getChapters: formSearchChapters, snippet, onResults: showSearchResults });');
    expect(list).toContain('searchRef.current = createFormSearch({');
    expect(list).toContain('cache: getLemmaCache(),');
  });

  test('the run of a search is not logic of app.js (contract 1.12; review C-06)', () => {
    expect(app).not.toMatch(/performFormSearch|endFormSearch|formSearchRunRef|runFormSearch|PROGRESS_AFTER_MS|setFormsBusy|setFormsProgress|setFormsNote/);
    const search = read('src/services/language/lemmaSearch.js');
    expect(search).toContain('function createFormSearch(deps) {');
    expect(search).toContain('}, LEMMA_SEARCH.PROGRESS_AFTER_MS);');
  });

  test('the hits are shown, and the chapters read, through the render that is the latest when the search needs them (review C-03)', () => {
    // The hook keeps the app's functions of the latest render and calls them when the search asks
    expect(list).toContain('latest.current = { getChapters, snippet, onResults };');
    expect(list).toContain('getChapters: () => latest.current.getChapters(),');
    expect(list).toContain('onResults: (term, results) => { if (!goneRef.current) latest.current.onResults(term, results); },');
    // showSearchResults is the one place that chooses the current hit against the open chapter
    const show = bodyOf('showSearchResults');
    expect(show).toContain('const ahead = results.findIndex(r => r.chapterId === activeChapter.id && r.start >= cursor);');
    expect(show).toContain('if (results.length > 0) showResult(results[first]);');
  });

  test('chapters not analysed yet are analysed for the search with a visible progress line; a newer search ends it', () => {
    // The line is in the status area of the popover while the search waits
    expect(app).toContain('if (formSearch.busy) return e(SearchFormsProgress, { progress: formSearch.progress });');
    expect(list).toContain('TEXT.progress(formatCount(progress.done), formatCount(progress.total)));');
    // Closing Etsi, another word and another option give the waiting search up
    // ... and, since the P11 follow-up 2, another project opening (verifier's note 1 of stages P6–P7)
    expect((app.match(/formSearch\.cancel\(\);/g) || []).length).toBe(4);
    expect(app).toContain('}, [caseSensitive, matchWholeWord, useRegex, searchInAllChapters, searchGlobally, formsSearch]);');
    // And so does the popover's own end
    expect(list).toContain('searchRef.current.cancel();');
  });

  test('a search Voikko did not answer says so and shows the hits of the prefix rule', () => {
    expect(read('src/services/language/lemmaSearch.js')).toContain("tell({ busy: false, progress: null, note: outcome.analysed ? null : TEXT.failed });");
    expect(app).toContain('formsSearch ? e(SearchFormsNote, { note: formSearch.note }) : null,');
  });

  test('nothing but spaces is nothing to search for: no search starts and no result line is shown (review A-04)', () => {
    const perform = bodyOf('performSearch');
    expect(perform).toContain('if (!formSearch.start(term)) return;');
    // The record of the last search is written only for a search that started
    expect(perform.indexOf('if (!formSearch.start(term)) return;')).toBeLessThan(perform.indexOf('lastSearchRef.current = term;'));
  });

  test('over a long list the search field and the hit line stay in view, and a chapter\'s name opens its first hit (review A-05, A-06)', () => {
    expect(app).toContain("className: formsSearch ? 'faust-popover--find faust-popover--forms' : 'faust-popover--find',");
    expect(app).toContain("e('div', { className: formsSearch ? 'faust-field faust-find__pin' : 'faust-field' },");
    expect(app).toContain("e('div', { className: formsSearch ? 'faust-find__pin faust-find__pin--nav' : undefined,");
    const css = read('styles/faust-components.css');
    expect(css).toMatch(/\.faust-find__pin \{ position: sticky; top: calc\(-1 \* var\(--sp-1\)\);/);
    expect(css).toMatch(/\.faust-popover--forms \.faust-popover__body \{ scroll-padding-top:/);
    expect(list).toContain("className: 'faust-row faust-find__chapter',");
    expect(list).toContain('onClick: () => onOpen(group.first)');
    expect(list).toContain('title: TEXT.openChapter,');
  });

  test('the hits are listed by chapter with the words around each, and a press opens the hit', () => {
    expect(list).toContain('const { groups, listed, total } = useMemo(() => groupByChapter(results), [results]);');
    expect(list).toContain('`Luku: ${group.chapterTitle}`');
    expect(list).toContain('onClick: () => onOpen(index)');
    expect(app).toContain('onOpen: (index) => { setCurrentSearchIndex(index); showResult(searchResults[index]); }');
    // Seuraava and Edellinen use the same list of results, found again with the tables as they are
    expect(bodyOf('collectSearchResults')).toContain("if (formsSearch) return searchAllForms(formSearchChapters(), term, getLemmaCache().table({ any: true }), { snippet });");
  });

  test('nothing is replaced: the field and both buttons are disabled with the reason, and the functions refuse too', () => {
    expect(bodyOf('replaceCurrent')).toContain('if (formsSearch) return;');
    expect(bodyOf('replaceAll')).toContain('if (!term || formsSearch) return;');
    expect(app).toContain('disabled: formsSearch || searchResults.length === 0,');
    expect(app).toContain("title: formsSearch ? LEMMA_SEARCH_TEXT.noReplace : (searchResults.length === 0 ? 'Etsi ensin osumat' : undefined)");
    expect(app).toContain('disabled: formsSearch || !current || outsideChapters,');
    expect(app).toContain("? e('div', { id: 'replace-term-reason', className: 'faust-field__hint' }, LEMMA_SEARCH_TEXT.noReplace)");
    expect(app).toContain("'aria-describedby': formsSearch ? 'replace-term-reason' : undefined");
    const { LEMMA_SEARCH_TEXT } = require('../../src/services/language/lemmaSearch.js');
    expect(LEMMA_SEARCH_TEXT.noReplace).toBe('Korvaus ei ole käytössä, kun haetaan kaikkia taivutusmuotoja.');
  });

  test('the plain search is the code it was: the forms branch returns before it and changes none of its options', () => {
    const collect = bodyOf('collectSearchResults');
    // The forms branch is the first statement; everything after it is the plain search
    expect(collect.indexOf('if (formsSearch) return searchAllForms(')).toBeLessThan(collect.indexOf('const options = searchOptions();'));
    const perform = bodyOf('performSearch');
    expect(perform).toContain('if (formsSearch) {');
    // Everything of the forms search stands inside that branch, which ends with a return before the plain search
    expect(perform.indexOf('formSearch.start(term)')).toBeLessThan(perform.indexOf('// An invalid regular expression is the field\'s error state'));
    // Without the option the two pinned rows carry no class of the forms search
    expect(app).toContain("className: formsSearch ? 'faust-find__pin faust-find__pin--nav' : undefined,");
    // The other options keep the author's choice while they are shown disabled
    expect(app).toContain('checked: !formsSearch && caseSensitive,');
    expect(app).toContain('checked: !formsSearch && matchWholeWord,');
    expect(app).toContain('checked: !formsSearch && useRegex,');
    expect(app).toContain('checked: formsSearch || searchInAllChapters,');
    expect((app.match(/title: formsSearch \? LEMMA_SEARCH_TEXT\.otherOption/g) || []).length).toBe(5);
  });
});

describe('the new code keeps to the program\'s rules', () => {
  test('testable logic is CommonJS and loads nothing of React or CodeMirror; the components are ES modules', () => {
    for (const file of ['src/services/language/lemmas.js', 'src/services/language/lemmaCache.js', 'src/services/language/lemmaSearch.js']) {
      const source = read(file);
      expect(source).toContain('module.exports');
      expect(source).not.toMatch(/^import |^export /m);
      expect(source).not.toMatch(/@codemirror|React\./);
    }
    for (const file of ['src/components/useLemmas.js', 'src/components/SearchFormsList.js']) {
      expect(read(file)).toMatch(/^export function /m);
    }
  });

  test('the new component draws with classes and tokens: no colour literal, no emoji', () => {
    const list = read('src/components/SearchFormsList.js');
    expect(list).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
    expect(list).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
    for (const match of list.matchAll(/var\((--[a-z0-9-]+)\)/g)) expect(match[1]).toMatch(/^--(sp|fs|radius|faust)-/);
  });

  test('no model request is made by the stage: Voikko is a local program, asked through one channel', () => {
    for (const file of ['src/services/language/lemmaCache.js', 'src/services/language/lemmaSearch.js', 'src/components/useLemmas.js', 'src/components/SearchFormsList.js']) {
      expect(read(file)).not.toMatch(/aiClient|claudeAPI|openaiAPI|fetch\(/);
    }
    const cache = read('src/services/language/lemmaCache.js');
    expect(cache).toContain('voikkoAnalyze');
    expect(cache).toContain('voikkoStatus');
  });
});
