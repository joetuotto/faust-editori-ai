/** @jest-environment node */
// Long-manuscript stage P5: how the app is wired to the continuity check against Jatkuvuuskirja, to its two
// slower forms, to the open promises, to the two context parts and to Tunnista juonilangat. The rules
// themselves are tested in their own modules (reviewPass, reviewController, contextBuilder, ledger,
// chapterReview, threadPass); this file reads the sources that Jest cannot load (app.js and the components
// are ES modules for webpack) and checks that they call those rules, and nothing else, for the stage's work.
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

describe('Tarkistus: Jatkuvuus against Jatkuvuuskirja', () => {
  const panel = read('src/components/ReviewPanel.js');

  test('the card reads the earlier entry as it is stored now, shows its chapter, sentence and quote, and opens both passages', () => {
    expect(panel).toContain("import { findEntry, sourceChanged, numberedChapters, KIND_LABELS, STATUS_LABELS as ENTRY_STATUS_LABELS, LEDGER_TEXT } from '../services/story/ledger.js';");
    expect(panel).toContain('const live = source.id && source.chapterId ? findEntry(project, source.chapterId, source.id, LEDGER_DEPS) : null;');
    expect(panel).toContain('const entries = !active ? [] : ledgerRefs(finding).map((source) => {');
    // The earlier quote is a button that selects the passage in its own chapter (the app's revealPassage)
    expect(panel).toContain('onReveal(live.chapterId, entry.from, entry.to, entry.quote);');
    expect(panel).toContain("const canShow = !!entry && entry.located === true && typeof onReveal === 'function';");
    // This chapter's passage: a press on the card, as for every finding
    expect(panel).toContain('const select = () => controller.select(finding.id);');
    expect(app).toContain('onReveal: revealPassage,');
  });

  test('an entry whose quote no longer stands in its chapter, or that has none, says so and opens its chapter instead', () => {
    expect(panel).toContain("changed && e('span', { className: 'faust-chip faust-chip--warning', title: LEDGER_TEXT.changedTip }, LEDGER_TEXT.changed),");
    expect(panel).toContain("entry && !entry.quote && e('span', { className: 'faust-chip faust-chip--plain', title: LEDGER_TEXT.noQuoteTip }, LEDGER_TEXT.noQuote),");
    expect(panel).toContain("!canShow && source.chapterId && onSelectChapter && e('span', { className: 'faust-finding__actions' },");
    expect(panel).toContain('onClick: () => onSelectChapter(source.chapterId) }, TEXT.openChapter)');
    // An entry that is gone, or no longer confirmed, is said too; the stored quote of the finding is what is left
    expect(panel).toContain('const quote = shownQuote(entry ? entry.quote : source.quote);');
    expect(panel).toContain("entry && entry.status !== 'confirmed' && e('span', { className: 'faust-chip faust-chip--plain' }, ENTRY_STATUS_LABELS[entry.status]),");
  });

  test('a finding that names no source, or only a summary, carries Vain tiivistelmän perusteella at rest', () => {
    expect(panel).toContain('const summaryOnly = onSummaryOnly(finding);');
    // The folder by its name in the project (the final review, S3-F02)
    expect(panel).toContain("summaryOnly && e('span', { className: 'faust-chip faust-chip--plain', title: SUMMARY_ONLY.hintFor(folderCases(project).into) }, SUMMARY_ONLY.label),");
    expect(panel).toContain('(!finding.located || finding.approx || severity || summaryOnly) &&');
  });

  test('the two slower forms are buttons of the Jatkuvuus check only, each with its reason when it cannot start', () => {
    expect(panel).toContain("const isContinuity = check.kind === 'continuity';");
    expect(panel).toContain('const more = isContinuity && e(React.Fragment, null,');
    expect(panel).toContain('onClick: () => onRunThorough(choice)');
    expect(panel).toContain("e('div', { className: 'faust-field__hint' }, THOROUGH_TEXT.hint)),");
    expect(panel).toContain('onClick: () => onRunBook()');
    expect(panel).toContain('const thoroughReason = reason || waits.thorough || null;');
    expect(panel).toContain('const bookReason = waits.book || noModel;');
    // A disabled button's reason is carried by the span around it (menu spec B.8)
    expect(panel).toContain('onRunThorough && e(\'div\', { style: { display: \'flex\', flexDirection: \'column\', gap: \'var(--sp-1)\' } },\n          withReason(thoroughReason, e(\'button\', {');
    expect(panel).toContain('onRunBook && withReason(bookReason, e(\'button\', {');
  });

  test('a run over the book shows which chapter it reads, and its outcome chapter by chapter with what was left out', () => {
    expect(panel).toContain('`${runningBook.label}: Luku ${formatCount(runningBook.index)}/${formatCount(runningBook.total)}…`');
    expect(panel).toContain('if (running && (runningHere || runningBook) && (!isLocal || runningSet || runningBook)) {');
    expect(panel).toContain('const book = describeBook(view.book);');
    expect(panel).toContain('onClick: () => controller.dismissBook()');
    // Pysäytä of the tab stops it, as Työkalut ▸ Tekoäly ▸ Pysäytä tekoäly does (the request is cancelled)
    expect(panel).toContain("onClick: () => controller.stop() },");
    expect(app).toContain("case 'ai-stop-all': getAIClient().cancelAll(); break;");
  });
});

describe('app.js starts the slower forms like the commands of the sigil bar', () => {
  test('Tarkista perusteellisesti waits for the other commands, holds them, and tells its end in a notice that names the chapter', () => {
    const body = bodyOf('runThoroughCheck');
    expect(body).toContain("if (!activeChapter || aiDisabled || sigilBusy('thorough')) return;");
    expect(body).toContain("if (chapterNoAI) { notify('warning', MESSAGES.noAI); return; }");
    expect(body).toContain('reviewRef.current.runCheck(findCheck(CONTINUITY_CHECK_ID), { thorough: true, scope: view.scope, exclude, include });');
    expect(body).toContain("setAnalysisBusy('thorough');");
    expect(body).toContain("showReviewNotice('thorough', chapterId, thoroughReport(result, titleOfChapter(chapterId)));");
    expect(body).toContain('if (projectEpochRef.current !== epoch) return;');
    expect(body).toMatch(/finally \{\s*setAnalysisBusy\(null\);/);
    // The notice's Näytä is read through a ref at the time of the press (showReviewNotice → showFindingsAction)
    expect(bodyOf('showReviewNotice')).toContain('action: report.open ? showFindingsAction(chapterId) : undefined');
    expect(app).toContain('const showFindingsAction = (chapterId) => ({ label: REVIEW_TEXT.show, onClick: () => openFindingsRef.current(chapterId) });');
  });

  test('Tarkista koko kirja does the same, and its notice leads to the first chapter that got findings', () => {
    const body = bodyOf('runBookCheck');
    expect(body).toContain("if (aiDisabled || sigilBusy('book')) return;");
    expect(body).toContain('reviewRef.current.runBook(findCheck(CONTINUITY_CHECK_ID), { label: BOOK_TEXT.label });');
    expect(body).toContain("setAnalysisBusy('book');");
    expect(body).toContain('const report = bookReport(result);');
    expect(body).toContain('action: report.open && report.chapterId ? showFindingsAction(report.chapterId) : undefined');
    expect(body).toContain("if (report.keep || report.open) reviewNotices.put('book', BOOK_NOTICE, notice);");
    expect(body).toContain("reviewNotices.close('book', BOOK_NOTICE);");
    expect(body).toContain('if (projectEpochRef.current !== epoch) return;');
  });

  test('the Tarkistus tab is told why each of the two waits, by the one waiting rule', () => {
    expect(app).toContain('onRunThorough: runThoroughCheck,');
    expect(app).toContain('onRunBook: runBookCheck,');
    expect(app).toContain("thorough: analysisBusy === 'thorough' ? null : waitReason('thorough', sigilHeld()),");
    expect(app).toContain("book: analysisBusy === 'book' ? null : waitReason('book', sigilHeld())");
    expect(app).toContain('const sigilHeld = () => ({ busy: analysisBusy, generating: isGenerating, checkRunning: reviewRef.current.isRunning() });');
  });
});

// Fix round 1 of stage P5: what the tab says of a run beyond its count
describe('Tarkistus: what a Jatkuvuus run was compared with, what it left out, and how long the slow run has gone on', () => {
  const panel = read('src/components/ReviewPanel.js');

  test('before the run the tab says when the chapters before hold no confirmed entry; not in the first chapter', () => {
    expect(panel).toContain('const chapters = isContinuity && plan && plan.ledger === false && !reason ? numberedChapters(project) : [];');
    expect(panel).toContain('const basisHint = chapters.length > 0 && chapters[0].id !== view.chapterId');
    expect(panel).toContain("? e(Callout, { role: 'hint' }, continuityBasisHint(folder))");
  });

  test('the rows the model listed and denied can be read under the run\'s line', () => {
    expect(panel).toContain('if (last.denied && last.denied.length > 0) {');
    expect(panel).toContain("deniedRows: 'Näytä kohdat, jotka malli listasi ja kumosi itse',");
    expect(panel).toContain("e('div', null, row.note),");
  });

  // Fix round 2 of stage P5: a row the model took back at the second look says so in the list
  test('a row that was taken back when the model was asked again is marked in the list', () => {
    expect(panel).toContain("deniedSecond: 'Malli perui tämän, kun siltä kysyttiin kohdasta uudelleen.',");
    expect(panel).toContain("row.second && e('div', null, TEXT.deniedSecond))))));");
    // The mark travels with the row in the run's record (ruling K-3 of stage P5: the rows are stored, findings.js
    // deniedRowsOf), and the controller reads the list from the record, not from the session
    const controller = read('src/services/review/reviewController.js');
    expect(controller).toContain('const denied = record ? deniedRowsOf(record.deniedRows) : [];');
    expect(controller).not.toContain('const denials = new Map();');
    const findings = read('src/services/review/findings.js');
    expect(findings).toContain("rows.push(row.second === true ? { quote, note, second: true } : { quote, note });");
    expect(findings).toContain('if (deniedRows.length > 0) more.deniedRows = deniedRows;');
  });

  // Ruling K-4 of stage P5: Näytä kehote shows the rules of the second request under the first
  test('the prompt view of the Jatkuvuus check shows the second request\'s rules under the first', () => {
    expect(panel).toContain("import { confirms, confirmTask, confirmRules } from '../services/ai/reviewPass.js';");
    expect(panel).toContain('const asksTwice = !isLocal && confirms(check);');
    // The P11 follow-up 2 (A-11 of stages P6–P7): a lead near the top of the view says there is a second request
    expect(panel).toContain('followUp: secondRules ? { lead: CONFIRM_TEXT.lead, label: CONFIRM_TEXT.label, hint: CONFIRM_TEXT.hint, text: secondRules } : undefined,');
    const row = read('src/components/ContextRow.js');
    // Stage P10 added `tools` (Liminal Engine's definitions and rounds) after followUp
    expect(row).toContain('export function PromptDialog({ open, built, promptText, systemAsUser, sent, followUp, tools, onClose }) {');
    expect(row).toContain("followUp && typeof followUp.text === 'string' && followUp.text !== '' && e(Field, { label: followUp.label, hint: followUp.hint },");
    expect(row).toContain('const dialog = e(PromptDialog, { open: showPrompt, built, promptText, systemAsUser, sent, followUp, tools, onClose: () => setShowPrompt(false) });');
  });

  // Ruling K-1 of stage P5: the row says how many confirmed entries were left out when the list did not fit
  test('the row of Mitä malli näkee says how many entries of Jatkuvuuskirja did not fit', () => {
    const row = read('src/components/ContextRow.js');
    expect(row).toContain("part.id === 'ledger' && part.leftOut > 0 && !off &&");
    expect(row).toContain("e('div', { className: 'faust-field__hint faust-context-row__note' }, MESSAGES.ledgerLeftOut(part.leftOut))");
  });

  test('the slow run\'s progress line counts its minutes, in the chapter it runs in and in the others', () => {
    expect(panel).toContain('const slowSince = running && running.thorough ? running.startedAt || null : null;');
    expect(panel).toContain('const timer = setInterval(() => setTick(tick => tick + 1), 1000);');
    expect(panel).toContain('return () => clearInterval(timer);');
    expect(panel).toContain("const elapsed = slowSince ? elapsedWords(slowSince) : '';");
    expect(panel.match(/elapsed && e\('span', \{ 'aria-hidden': 'true', className: 'faust-num' \}/g)).toHaveLength(2);
  });
});

describe('the thread cards of the Projekti tab', () => {
  test('a project without threads shows none: the cards follow the open project (fix round 1, A-10)', () => {
    expect(app).toContain('setPlotThreads(Array.isArray(project.plotThreads) ? project.plotThreads : []);');
    expect(app).not.toContain('if (project.plotThreads && project.plotThreads.length > 0) {\n      setPlotThreads(project.plotThreads);');
  });

  test('a card lists the chapters its thread names, as the proposal did (fix round 1, A-07)', () => {
    expect(app).toContain('const where = chapterNumberWords(threadChapters(thread, project));');
    // The component has a chapterWords of its own (a number): the rule is imported under another name, and
    // nothing in the component calls the number (seen in the app in fix round 1: the Projekti tab fell over)
    expect(app).toContain('chapterWords as chapterNumberWords,');
    expect(app).not.toMatch(/[^.\w]chapterWords\(/);
    expect(app).toContain("where && e('div', { className: 'faust-meta' }, where.charAt(0).toUpperCase() + where.slice(1))");
    expect(app).not.toContain('`Luvut ${firstChapter}–${lastChapter}`');
    expect(read('src/components/ThreadProposals.js')).toContain("import { THREAD_TEXT, THREAD_TYPE_LABELS, alreadyThread, leftOutSentence, chapterWords, proposalModels } from '../services/ai/threadPass.js';");
    // Fix round 1 of the P11 follow-up 1 (C-03): the model line names each proposal's own run's model
    expect(read('src/components/ThreadProposals.js')).toContain('const models = proposalModels(proposals);');
    expect(read('src/components/ThreadProposals.js')).not.toContain('proposals.model');
  });
});

describe('Tunnista juonilangat proposes; the author confirms', () => {
  test('the run goes through the request layer and its result becomes proposals, never the thread list', () => {
    const body = bodyOf('runDetectThreads');
    expect(body).toContain("if (aiDisabled || sigilBusy('threads')) return;");
    expect(body).toContain('const run = runBookThreads({ getProject: () => projectRef.current });');
    expect(body).toContain("setAnalysisBusy('threads');");
    // A proposal the author rejected since the project was opened is not offered again (fix round 1, A-08)
    expect(body).toContain('const fresh = withoutRejected(result.proposals, rejectedThreadsRef.current);');
    // The P11 follow-up 1: the proposals that wait are kept beside the new ones (keepWaiting)
    expect(body).toContain('if (fresh.proposals.length > 0) setThreadProposals({ items: waiting.items, model, leftOut: result.leftOut });');
    expect(body).not.toContain('plotThreads');
    expect(body).not.toContain('setProject');
    // Fix round 1 of the P11 follow-up 1 (C-03): the notice names the proposals that still wait also after a run
    // that proposed nothing new
    expect(body).toContain('const report = threadsReport({ ...result, proposals: fresh.proposals, rejected: fresh.rejected, waiting: waiting.kept }, { failureReason, asIsNotice });');
    // Näytä is read through a ref; a notice that stays is kept and closed by the next run or another project
    expect(body).toContain('action: report.open && !onScreen ? { label: THREAD_TEXT.show, onClick: () => openThreadsRef.current() } : undefined');
    expect(body).toContain("if (stays) threadNotices.put('run', BOOK_NOTICE, notice);");
    expect(body).toContain("threadNotices.close('run', BOOK_NOTICE);");
    expect(app).toContain('threadNotices.closeAll();\n    setThreadProposals(null);\n    rejectedThreadsRef.current = new Set();');
  });

  test('a thread is added only by Vahvista, beside the threads that are there; a name that is there already is not added twice', () => {
    // The P11 follow-up 1 (review C-07): which proposals become threads is confirmProposals's (threadPass.js, unit-tested)
    const one = bodyOf('confirmThreadProposal');
    expect(one).toContain('confirmThreadProposals(index)');
    expect(bodyOf('confirmAllThreadProposals')).toContain('confirmThreadProposals()');
    const both = bodyOf('confirmThreadProposals');
    expect(both).toContain('confirmProposals(threadProposals, projectRef.current.plotThreads, { index, project: projectRef.current })');
    expect(both).toContain('plotThreads: [...(prev.plotThreads || []), ...done.add.filter(thread => !alreadyThread(thread, prev.plotThreads))]');
    // Nothing else in app.js writes the list from a model's answer
    expect(app).not.toMatch(/plotThreads:\s*result\./);
    const list = read('src/components/ThreadProposals.js');
    expect(list).toContain('onClick: () => onConfirm(index)');
    expect(list).toContain('onClick: () => onReject(index)');
    // Hylkää remembers the name until another project opens; a confirmed proposal only leaves the list
    const rejecting = bodyOf('rejectThreadProposal');
    expect(rejecting).toContain('if (item && item.name) rejectedThreadsRef.current.add(item.name);');
    expect(rejecting).toContain('dropThreadProposal(index);');
    expect(app).toContain('onReject: rejectThreadProposal,');
    expect(one).not.toContain('rejectedThreadsRef');
    expect(list).toContain('disabled: taken[index],');
    expect(list).not.toMatch(/setProject|plotThreads\s*=/);
  });

  test('the button waits like the other commands and says why; Pysäytä beside it stops this run', () => {
    expect(app).toContain("const reason = running ? null : waitReason('threads', sigilHeld());");
    expect(app).toContain("const tip = sigilTip('threads', THREAD_TEXT.tip, { ...sigilHeld(), busy: analysisBusy });");
    expect(app).toContain('onClick: runDetectThreads,');
    expect(app).toContain("onClick: stopDetectThreads }, 'Pysäytä'));");
    expect(app).toContain('const stopDetectThreads = () => { if (threadRunRef.current) threadRunRef.current.cancel(); };');
  });
});

describe('Avoimet lupaukset: Merkitse lunastetuksi', () => {
  const panel = read('src/components/LedgerPanel.js');

  test('the button asks for the chapter, the open one first, and writes the entry through resolvePromise', () => {
    expect(panel).toContain("resolve: 'Merkitse lunastetuksi',");
    expect(panel).toContain("resolveWhere: 'Missä luvussa lupaus lunastetaan?',");
    expect(panel).toContain('entryId: entry.id, ownerId, chosen: resolveChoices(project, ownerId, chapterId).chosen');
    expect(panel).toContain('if (asking.chosen) write(ownerId, ledger => resolvePromise(ledger, entry.id, asking.chosen));');
    // Only a confirmed promise can be resolved; a resolved one says where and can be opened again
    expect(panel).toContain("const promise = entry.kind === 'promise' && entry.status === 'confirmed';");
    expect(panel).toContain('promise && entry.resolved && smallButton(TEXT.reopen, () => write(ownerId, ledger => resolvePromise(ledger, entry.id, null)), { quiet: true }),');
    expect(panel).toContain("resolvedWhere && e('div', { className: 'faust-meta' }, TEXT.resolvedIn(resolvedWhere)),");
    // The panel writes chapter.ledger only, by id through the chapter tree (app.js updateChapter)
    expect(panel).toContain('const write = (id, change) => updateChapter(id, (ch) => {');
    expect(panel).toContain('return next === before ? ch : { ...ch, ledger: next };');
  });
});

describe('context parts and the Ei tekoälylle hint', () => {
  test('Mitä malli näkee lists the ledger parts as parts that can be switched off, and its note names them in the drop order', () => {
    const { DROP_ORDER, LEDGER_PARTS, TASK_PROFILES } = require('../../src/services/ai/contextBuilder');
    expect(LEDGER_PARTS).toEqual(['ledger', 'ledgerState', 'ledgerOpen']);
    for (const id of LEDGER_PARTS) expect(DROP_ORDER).toContain(id);
    // Right after the chapter's own summary, so the summaries are dropped before them
    expect(DROP_ORDER.slice(0, 4)).toEqual(['summaries', 'chapterSummary', 'ledgerState', 'ledgerOpen']);
    expect(TASK_PROFILES.write.parts).toEqual(expect.arrayContaining(['ledgerState', 'ledgerOpen']));
    const row = read('src/components/ContextRow.js');
    // A part is switchable when it is in the drop order (isPartId), so the three are
    expect(row).toContain('const isPartId = (id) => DROP_ORDER.includes(id);');
    expect(row).toContain('aiempien lukujen tiivistelmät, Jatkuvuuskirjan mainittujen tila ja avoimet lupaukset, teksti valinnan jälkeen, mainitut kohteet, Jatkuvuuskirjan aiemmat kirjaukset, teksti ennen valintaa');
    const { createContextSession } = require('../../src/services/ai/contextSession');
    const stored = {};
    const session = createContextSession({ aiClient: { modelFor: () => 'm', budgetFor: () => ({}) }, settings: { get: (key, fallback) => (key in stored ? stored[key] : fallback), set: (key, value) => { stored[key] = value; } } });
    session.setExclude('write', ['ledgerState', 'ledgerOpen', 'ledger', 'ei-osa']);
    expect(session.getExclude('write')).toEqual(['ledgerState', 'ledgerOpen', 'ledger']);
  });

  test('the Luku tab says that the entries (and since stage P8 the outline) of a chapter marked Ei tekoälylle are not sent either', () => {
    expect(read('src/components/ContextFields.js')).toContain(
      "'Tämän luvun tekstiä, tiivistelmää, runkoa ja Jatkuvuuskirjan kirjauksia ei lähetetä millekään mallille, eivätkä tekoälytoiminnot käynnisty tässä luvussa.'");
  });
});

describe('the new code keeps to the program\'s rules', () => {
  const NEW = ['src/services/ai/threadPass.js', 'src/components/ThreadProposals.js'];
  const TOUCHED = ['src/services/ai/reviewPass.js', 'src/services/review/reviewController.js', 'src/services/review/chapterReview.js',
    'src/services/review/findings.js', 'src/services/review/localChecks.js', 'src/services/story/ledger.js', 'src/services/ai/contextBuilder.js',
    'src/services/validation/consistencyRules.js', 'src/components/ReviewPanel.js', 'src/components/LedgerPanel.js'];

  test('one request layer: no caller of the old request functions, no JSON from a model', () => {
    for (const file of [...NEW, ...TOUCHED]) {
      expect([file, /callAIWithMode|claudeAPIStream|electronAPI\.claudeAPI|JSON\.parse/.test(read(file))]).toEqual([file, false]);
    }
    for (const name of ['runThoroughCheck', 'runBookCheck', 'runDetectThreads', 'confirmThreadProposal', 'confirmAllThreadProposals']) {
      expect(bodyOf(name)).not.toMatch(/callAIWithMode|claudeAPI|callAIStable/);
    }
  });

  test('testable logic is CommonJS and loads nothing of CodeMirror or React; the components are ES modules', () => {
    for (const file of ['src/services/ai/threadPass.js', ...TOUCHED.filter(name => name.includes('/services/'))]) {
      const code = read(file);
      expect([file, /^\s*(import|export)\s/m.test(code), /@codemirror|@lezer|require\('react/.test(code)]).toEqual([file, false, false]);
    }
    expect(read('src/components/ThreadProposals.js')).toMatch(/^export function ThreadProposals/m);
  });

  test('nothing of the stage writes a chapter\'s text', () => {
    for (const name of ['runThoroughCheck', 'runBookCheck', 'runDetectThreads', 'confirmThreadProposal', 'confirmAllThreadProposals', 'dropThreadProposal']) {
      expect(bodyOf(name)).not.toMatch(/content\s*:/);
    }
    for (const file of NEW) expect(read(file)).not.toMatch(/\.content\s*=|content:\s*[a-z]/);
  });

  test('the styles the stage added are classes of the component sheet, with tokens only', () => {
    const css = read('styles/faust-components.css');
    for (const name of ['.faust-finding__ref', 'button.faust-finding__quote--open', '.faust-ledger__resolve']) expect(css).toContain(`${name} {`);
    const added = css.split('\n').filter(line => /faust-finding__ref|faust-finding__quote--open|faust-ledger__resolve/.test(line)).join('\n');
    expect(added).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
  });
});
