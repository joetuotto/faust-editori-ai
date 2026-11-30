/** @jest-environment node */
// Long-manuscript stage P9: one assistant on the request layer. The rules are tested in their own modules
// (assistantSession, contextBuilder's assistant profile, quickEdit's insertDraft and suggestText, chapterReview's waiting
// rule); this file reads the sources Jest cannot load (app.js and the components are ES modules for webpack) and checks
// how they are wired: the panel replaces the old body and the second chat, it asks through aiClient, its answer reaches
// a chapter only through the suggestion layer, it joins the waiting rule, and the removed parts are gone.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const exists = (file) => fs.existsSync(path.join(root, file));
const app = read('app.js');
const panel = read('src/components/AssistantPanel.js');
const electron = read('electron.js');
const preload = read('preload.js');
const bodyOf = (name) => {
  const start = app.indexOf(`  const ${name} = `);
  if (start === -1) throw new Error(`app.js has no ${name}`);
  const next = app.indexOf('\n  const ', start + 10);
  return app.slice(start, next === -1 ? undefined : next);
};

describe('the second chat and the old panel body are gone (decision 2.6)', () => {
  test('ClaudeChat: no file, no script tag, no copy in the build, no mount', () => {
    expect(exists('src/components/ClaudeChat/ClaudeChat.js')).toBe(false);
    expect(read('index.html')).not.toMatch(/ClaudeChat/);
    expect(read('scripts/post-build.js')).not.toMatch(/ClaudeChat/);
    expect(app).not.toMatch(/ClaudeChat|claudeChatOpen|setClaudeChatOpen|openChat\b|claude-chat/);
    expect(read('styles/faust-components.css')).not.toMatch(/^\s*\.(claude-chat-|claude-icon|close-btn|insert-btn|send-btn)/m);
  });

  test('the menu item Näytä ▸ Keskustelu, the header\'s Keskustelu button and its "more" menu are gone', () => {
    expect(electron).not.toMatch(/item\('Keskustelu'|toggle-chat-window/);
    expect(app).not.toMatch(/toggle-chat-window|'Keskustelu'\)|headerMore|faust-header__more/);
    expect(app).toMatch(/const LEAVES_FOCUS = \[\n {2}'toggle-sidebar', 'toggle-inspector', 'toggle-ai-panel', 'toggle-corkboard',/);
  });

  test('sendAiAssistantMessage, applyAiSuggestion and their state are gone; nothing reads the old memory log', () => {
    expect(app).not.toMatch(/sendAiAssistantMessage|applyAiSuggestion|aiChatMessages|setAiSuggestion|aiChatProcessing|chatMemory/);
    expect(app).not.toMatch(/oldPathTargetRef\.current\.liminal/);
    // The two channels and their preload entries went in stage P11 (contract amendment A8); the owner's file stays
    // where it is, and nothing in the app reads, writes or deletes it (test/services/p11Wiring.test.js)
    expect(preload).not.toMatch(/loadChatMemory|saveChatMemory|chat:load-memory|chat:save-memory/);
    expect(electron).not.toMatch(/chat:load-memory|chat:save-memory/);
    expect(app + panel).not.toMatch(/loadChatMemory|saveChatMemory/);
  });
});

describe('the panel in the right column', () => {
  test('app.js mounts AssistantPanel in the Liminal Engine slot, remounted with the project epoch', () => {
    expect(app).toContain("import { AssistantPanel } from './src/components/AssistantPanel.js';");
    expect(app).toContain("e('aside', { className: 'faust-aipanel faust-assistantpanel', 'data-state': engineShown ? 'open' : 'closed', 'aria-label': 'Liminal Engine' },");
    expect(app).toMatch(/e\(AssistantPanel, \{\s*key: projectEpoch,\s*open: engineShown,/);
    expect((app.match(/e\(AssistantPanel, \{/g) || []).length).toBe(1);
  });

  test('Esc, the close button and Tekoäly pois close it; focus mode remembers it; the conversation stays in the panel', () => {
    // First of the app's own layers since the voice edit's comparison went (stage P11)
    expect(app).toContain("if (aiAssistantOpen && !aiDisabled) closePanelKeepingFocus('.faust-assistantpanel', () => setAiAssistantOpen(false));\n    else if (focusMode) toggleFocusMode();");
    expect(app).toContain("onClose: () => closePanelKeepingFocus('.faust-assistantpanel', () => setAiAssistantOpen(false)),");
    expect(app).toMatch(/if \(!aiOff\) return;\s*if \(aiAssistantOpen\) setAiAssistantOpen\(false\);/);
    expect(bodyOf('toggleFocusMode')).toContain('panelsBeforeFocusRef.current = { sidebarCollapsed, showInspector, aiAssistantOpen, corkboardEnabled, languagePanel, ledgerOpen };');
    expect(app).toContain('const openLiminalEngine = () => setAiAssistantOpen(true);');
    // The turns live in the panel's state; the app holds only the question field (for dictation)
    expect(panel).toContain('const [turns, setTurns] = useState(NONE);');
  });

  test('Kysyvä tila is stored in the project; an old file without the field opens with it off', () => {
    // assistantSession.js askingOf (tested there): only a project's own true turns it on
    expect(app).toContain("import { askingOf } from './src/services/ai/assistantSession.js';");
    expect(app).toContain('asking: askingOf(project),');
    expect(app).toContain('onAsking: (on) => { setProject(prev => ({ ...prev, assistantAsking: on === true })); setUnsavedChanges(true); },');
    expect(panel).toContain("e('input', { type: 'checkbox', checked: asking === true,");
  });

  test('dictation into the question field stays, through the shared voice input', () => {
    expect(app).toMatch(/voice: voiceInputAvailable \? \{\s*state: aiChatVoiceState,/);
    expect(app).toContain(': handleAiAssistantVoice');
    expect(bodyOf('handleAiAssistantVoice')).toContain("voiceOwnerRef.current = 'engine';");
    expect(panel).toContain('voice && e(VoiceButton, {');
  });
});

describe('the request: aiClient, the assistant profile, the waiting rule', () => {
  test('the panel asks through aiClient with a role and the context session; no old door', () => {
    expect(panel).toContain('const handle = ai.request({');
    expect(panel).toMatch(/role: start\.role,\s*system: prepared\.request\.system,\s*messages: prepared\.request\.messages,\s*maxTokens: start\.tokens,\s*thinking: ASSISTANT\.THINKING,/);
    // What is sent is decided in assistantSession.js (startQuestion, chapterTextNow, prepareRequest: fix round 1, C-06)
    expect(panel).toContain('const start = startQuestion({ input, asking, names, choice: kept, chapterId, epoch, selection: hasSelection ? selection : null, blocked, now: Date.now() });');
    expect(panel).toContain('const prepared = prepareRequest({');
    expect(panel).toContain('build: (args) => getContextSession().build(args),');
    // The earlier pairs of a chapter marked Ei tekoälylle stay out, in the row and in the request (A-01)
    expect(panel).toContain('leaveOut: leaveOutFor(projectRef.current)');
    expect(panel).toMatch(/historyForRequest\(turns, [^\n]+, \{\n\s*leaveOut: leaveOutFor\(project\),/);
    expect(panel).toContain('useContextPreview({');
    // Stage P10: the row also says whether Liminal Engine's tools go (null with the setting off)
    expect(panel).toContain("e(ContextRow, { ...preview.rowProps, sent: sent || undefined, tools: toolsView })");
    expect(panel).not.toMatch(/callAIWithMode|claudeAPI|claudeAPIStream|electronAPI/);
    // The base forms of the chapter and of the question are awaited a moment before the build (stage P6); a stop ends
    // the wait at once (the P9 follow-up, C-07)
    expect(panel).toContain('const waiting = lemmasReady({ project: projectRef.current, chapterId, text: textNow(), words: [question] });');
    expect(panel).toContain('if (waiting && !holder.cancelled) await Promise.race([waiting, new Promise((resolve) => { holder.wake = resolve; })]);');
  });

  test('a question joins the waiting rule: it waits for the others and holds them while its answer comes', () => {
    expect(app).toContain("held: analysisBusy === 'assistant' ? null : waitReason('assistant', sigilHeld()),");
    expect(app).toContain("onBusy: (on) => setAnalysisBusy(current => (on ? 'assistant' : current === 'assistant' ? null : current)),");
    expect(panel).toContain('const sendReason = !chapter ? NO_CHAPTER : held ? held : !input.trim() ? ASSISTANT_TEXT.needQuestion : null;');
    // Pysäytä tekoäly stops every handle of the client, this one too; the panel's own Pysäytä stops its own
    expect(app).toContain("case 'ai-stop-all': getAIClient().cancelAll(); break;");
    expect(panel).toMatch(/function stop\(\) \{[\s\S]*?running\.handle\.cancel\(\);/);
  });
});

describe('no control of the panel writes text', () => {
  test('the panel never writes a chapter: its only ways into the text are the two callbacks', () => {
    expect(panel).not.toMatch(/updateChapterContent|setProject|content\s*:|setChapterText|acceptInsertBlock|acceptSuggestion/);
    expect(app).toContain('onInsertDraft: (options) => quickEditRef.current.insertDraft(options),');
    expect(app).toMatch(/onSuggest: \(options\) => \{\s*const result = quickEditRef\.current\.suggestText\(options\);\s*if \(result && result\.ok\) setTextSelection\(null\);\s*return result;\s*\}/);
    expect(panel).toContain('chapterId, text: answer.text, stop: draftOf(answer).stop, direction: question ? question.text : \'\', meta: answer.logMeta');
    expect(panel).toContain('chapterId, target: question.target, text: answer.text, meta: answer.logMeta');
  });

  test('quickEdit makes the draft and the suggestions through the editor\'s suggestion layer only', () => {
    const quick = read('src/services/ai/quickEdit.js');
    const from = quick.indexOf('  function insertDraft(options) {');
    const to = quick.indexOf('  // ---------------------------------------------------------------------------\n  // Intents from the editor and the prompt');
    const body = quick.slice(from, to);
    expect(from).toBeGreaterThan(-1);
    expect(body).toContain('editor.startInsertBlock({ pos, meta: blockMeta });');
    expect(body).toContain("const finished = { status: stop === 'stopped' ? 'stopped' : 'done', text: out, meta: blockMeta };");
    expect(body).toContain('editor.finishInsertBlock(started.blockId, finished);');
    expect(body).toContain('const res = editor.proposeChanges(changes, {');
    expect(body).not.toMatch(/replaceRange|dispatch\(|\.value = |acceptInsertBlock|acceptSuggestion|acceptGroup/);
  });
});

describe('fix round 1 of the stage: what the panel shows', () => {
  test('the reading of the typed question under the field, the answer without markdown, a left-out pair said under its answer', () => {
    // The P9 follow-up (D-1): the reading is a choice; assistantSession.js chosenRole and questionReading decide
    expect(panel).toContain('const role = chosenRole({ question: input, asking, names, choice: kept });');
    expect(panel).toContain('const reading = questionReading({ question: input, asking, names, choice: kept });');
    expect(panel).toContain("e('div', { className: 'message-content is-selectable' }, plainAnswer(turn.text))");
    expect(panel).toContain("outTitle && e('div', { className: 'faust-field__hint faust-assistant__left-out' }, ASSISTANT_TEXT.leftOut(outTitle)))");
    // The actions' tooltips come with them (an answer to talk goes into a draft as it is)
    expect(panel).toContain('title: actions.draft.title, reason: actions.draft.reason');
  });

  test('Mitä malli näkee: the order note names the other chapters\' summaries when talk sends them all (C-04)', () => {
    const row = read('src/components/ContextRow.js');
    // The P11 follow-up 3 put a book-level task's own note first (Suunnittele hahmot, Uusi hahmo); the rule of C-04 stands
    expect(row).toContain("return built && built.summariesAll === true ? ORDER_NOTE.replace('aiempien lukujen tiivistelmät', 'muiden lukujen tiivistelmät') : ORDER_NOTE;");
    expect(row).toMatch(/const orderNote = \(built\) => \{\s*if \(built && built\.bookLevel === true\) return bookOrderNote\(built\);\s*return built && built\.summariesAll === true/);
    expect(row).toMatch(/const ORDER_NOTE = '[^']*: aiempien lukujen tiivistelmät, /);
    expect(row).toContain("e('div', { className: 'faust-field__hint' }, orderNote(built))");
  });

  test('a low window keeps room for the conversation (A-06)', () => {
    const css = read('styles/faust-components.css');
    expect(css).toMatch(/@media \(max-height: 719px\) \{\n {2}\.faust-assistant__foot \.faust-textarea \{ min-height: 56px; \}\n {2}\.faust-assistant__askhint, \.faust-assistant__keys \{ display: none; \}\n {2}\.faust-assistant__foot \.faust-excerpt__text \{ -webkit-line-clamp: 1; \}\n/);
    // The P9 follow-up, A-10: the empty conversation does not scroll in a low window
    expect(css).toContain('  .faust-assistant__body .faust-empty { padding: var(--sp-3) var(--sp-2); }\n  .faust-assistant__body .faust-empty__icon { display: none; }\n}');
    expect(panel).toContain("asking && e('div', { className: 'faust-field__hint faust-assistant__askhint' }, ASSISTANT_TEXT.askingHint)),");
    expect(panel).toContain("e('div', { className: 'faust-meta faust-assistant__keys' },");
  });
});

describe('the P9 follow-up (contract A8): how the panel is wired', () => {
  test('D-1: the reading under the field is the segmented choice; a press keeps the focus in the field; the choice goes after sending', () => {
    expect(panel).toContain("e('div', { className: 'faust-segmented', role: 'group', 'aria-label': ASSISTANT_TEXT.choiceLabel },");
    expect(panel).toMatch(/className: 'faust-segmented__option',\s*'aria-pressed': reading\.role === option\.value,\s*title: option\.title,\s*onMouseDown: keepFocus,\s*onClick: \(\) => setChoice\(option\.value\)/);
    expect(panel).toContain("e('span', { className: 'faust-meta', title: ASSISTANT_TEXT.choiceTip }, reading.note)");
    // The model line follows the role that goes
    expect(panel).toContain('e(AiModelBadge, { role, onOpenSettings: onOpenAISettings, config: aiConfig }),');
    // Sent: back to the inference; an emptied field drops the choice (choiceAfter)
    expect(panel).toMatch(/setTurns\(appendTurn\(appendTurn\(past, questionTurn\), answerTurn\)\);\s*\/\/[^\n]*\n\s*setChoice\(null\);/);
    expect(panel).toContain('const kept = choiceAfter(choice, input);');
    // The note always under the choice, so that a press does not move the choice and the field (fix round 1, A-02:
    // beside it in a 420px panel the shorter note fitted and the longer one wrapped)
    expect(read('styles/faust-components.css')).toContain('.faust-assistant__reading { display: flex; flex-direction: column; align-items: flex-start; gap: var(--sp-1); }');
    expect(read('styles/faust-components.css')).not.toMatch(/\.faust-assistant__reading \{[^}]*flex-wrap/);
  });

  test('A-03 (fix round 1): Pikamuokkaus\'s runs hear Pysäytä tekoäly through the client its controller gets', () => {
    const setup = read('src/services/ai/quickEditSetup.js');
    expect(setup).toContain('onCancelAll: (listener) => ai.onCancelAll(listener),');
    expect(setup).toMatch(/const quickEdit = createQuickEdit\(\{[\s\S]*?\n\s*ai: client,/);
  });

  test('the follow-up reference: the row and the request carry the previous turn the same way (Näytä kehote shows what is sent)', () => {
    expect(panel).toMatch(/historyForRequest\(turns, [^\n]+, \{\n\s*leaveOut: leaveOutFor\(project\),\n[^\n]*\n\s*question: input,\n\s*selection: hasSelection\n\s*\}\);/);
    expect(panel).toContain('const sent = preview.built ? assistantRequest(preview.built, history) : null;');
  });

  test('C-07: Pysäytä tekoäly reaches a question still waiting for the base forms; C-11: a late onBusy(false) of an unmounted panel says nothing', () => {
    expect(panel).toContain('const unlisten = getAIClient().onCancelAll(() => stop());');
    expect(panel).toMatch(/function stop\(\) \{[\s\S]*?if \(running\.wake\) running\.wake\(\);[\s\S]*?running\.handle\.cancel\(\);/);
    expect(panel).toMatch(/\} finally \{[\s\S]*?if \(aliveRef\.current\) \{\s*setBusy\(null\);\s*if \(onBusy\) onBusy\(false\);\s*\}/);
  });

  test('C-11: the field takes the focus when the panel opens, not when it is mounted open for another project', () => {
    expect(panel).toContain('const wasOpenRef = useRef(open);');
    expect(panel).toContain('if (open && !was && fieldRef.current && !busyRef.current) fieldRef.current.focus();');
  });

  test('A-07 / C-11: another project starts with an empty question field; C-08: the dictation question speaks of the question', () => {
    expect(bodyOf('openProject')).toContain("setAiChatInput('');");
    const voice = bodyOf('handleAiAssistantVoice');
    expect(voice).toContain("'Lisätäänkö teksti kysymykseen?',");
    expect(voice).toContain("'Jos teksti on oikein, se lisätään kysymyskenttään.',");
    expect(voice).not.toMatch(/viesti/);
  });

  test('the low window: Lähetä carries the whole key hint; the line under the field is built from the same words', () => {
    expect(panel).toContain("const keys = { newline: shortcut('Shift+X').replace(/X$/, 'Enter'), hide: hideKey };");
    expect(panel).toContain('title: sendReason || ASSISTANT_TEXT.sendTip(keys)');
    expect(panel).toContain("e('div', { className: 'faust-meta faust-assistant__keys' }, ASSISTANT_TEXT.keys(keys))");
  });

  test('C-10: the header\'s "more" button is gone from the stylesheet and the style sample', () => {
    expect(read('styles/faust-components.css')).not.toMatch(/faust-header__more/);
    expect(read('tyylinayte.html')).not.toMatch(/faust-header__more/);
  });
});
