/** @jest-environment node */
// Long-manuscript stage P10: Liminal Engine reads the manuscript itself. The rules are tested in their own modules
// (assistantTools, assistantSession, aiClient, usageLog, utils/aiRequest, utils/noAIGuard, utils/appSettings); this file
// reads the sources Jest cannot load (the components are ES modules for webpack) and checks how they are wired: only
// Liminal Engine sends tools, and only when the model's setting is on; the loop is the module's; a proposal goes the way
// of Ehdota valintaan; the setting is in Mallin asetukset; the row and Näytä kehote show the tools and the rounds.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const panel = read('src/components/AssistantPanel.js');
const settings = read('src/components/AiModelSettings.js');
const row = read('src/components/ContextRow.js');

// Every source file of the renderer and the main process, but the tests
function sources() {
  const out = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(path.join(root, dir))) {
      const file = path.join(dir, name);
      const stat = fs.statSync(path.join(root, file));
      if (stat.isDirectory()) walk(file);
      else if (/\.js$/.test(name)) out.push(file);
    }
  };
  walk('src');
  walk('utils');
  return [...out, 'app.js', 'electron.js', 'preload.js'];
}

describe('only Liminal Engine sends tools', () => {
  test('no other caller of the request layer passes tools or block-form turns, and nothing else runs the tools', () => {
    const allowed = new Set(['src/components/AssistantPanel.js', 'src/services/ai/assistantTools.js', 'src/services/ai/aiClient.js', 'utils/aiRequest.js', 'utils/noAIGuard.js']);
    for (const file of sources()) {
      if (allowed.has(file)) continue;
      const text = read(file);
      expect({ file, uses: /runToolLoop|runTool\(|toolDefinitions\(|type: 'tool_result'|type: 'tool_use'/.test(text) }).toEqual({ file, uses: false });
    }
  });

  test('the panel decides by the model\'s setting and the role, and without tools sends as before', () => {
    expect(panel).toContain('const allowed = toolsSettingOn(config || client.configSnapshot(), model);');
    expect(panel).toContain('const mode = toolsFor({ allowed, role, asking, hasSelection, change, blocked });');
    // In a chapter marked Ei tekoälylle no ehdota_muutos goes (P10 follow-up, review A-08): toolPlan reads the mark
    expect(panel).toContain('const blocked = !!(ask && ask.blocked === true);');
    expect(panel).toContain("if (!mode.on) return { ...mode, definitions: null, room: 0, reserve: 0, rules: NONE, textRule: null, upTo: null };");
    expect(panel).toContain("tools: plan.on ? { rules: plan.rules, textRule: plan.textRule, reserve: plan.reserve } : null");
    // A request for text reads only the chapter it is asked in and the ones before it (fix round 1, C-01)
    expect(panel).toContain('const upTo = mode.text ? chapterId : null;');
    expect(panel).toContain('rules: toolRules(project, { write: mode.write, upTo, blocked }), textRule: toolTextRule(mode)');
    expect(panel).toContain('const plan = toolPlan(ai, aiConfig, start.role, asking, start.tokens, projectRef.current, chapterId, !!start.target, {\n        question, text: textNow(), names, blocked: isChapterBlocked(projectRef.current, chapterId)\n      });');
    expect(panel).toContain('upTo: plan.upTo,');
    expect(panel).toContain('if (plan.on) {\n        await askWithTools({ ai, start, question, prepared, plan, holder, answerTurn, finish });\n        return;\n      }');
    // The request without tools is the P9 request, field for field
    expect(panel).toMatch(/const handle = ai\.request\(\{\n\s*role: start\.role,\n\s*system: prepared\.request\.system,\n\s*messages: prepared\.request\.messages,\n\s*maxTokens: start\.tokens,\n\s*thinking: ASSISTANT\.THINKING,/);
  });

  test('the loop: the module\'s runToolLoop and runTool; a stop ends it; the rounds share a runId and carry their reads', () => {
    expect(panel).toContain('const loop = await runToolLoop({');
    expect(panel).toContain('isCancelled: () => holder.cancelled || !aliveRef.current,');
    expect(panel).toContain('holder.handle = handle;\n        if (holder.cancelled) handle.cancel();');
    expect(panel).toContain('meta: { action: ASSISTANT.ACTION, actionLabel: ASSISTANT.ACTION_LABEL, instruction: question, chapterId, runId, reads: info.reads, tried: info.tried }');
    expect(panel).toContain('thinking: ASSISTANT.THINKING,\n          onText');
    expect(panel).toContain('run: (use, info) => runTool(use.name, use.input, {');
    expect(panel).toContain('guard: guardFor(projectRef.current),');
    // Pysäytä tekoäly reaches a question between rounds too: onCancelAll calls the panel's stop
    expect(panel).toContain('const unlisten = getAIClient().onCancelAll(() => stop());');
    // ... and while a tool waits (fix round 1, C-02): the stop settles the loop's and the search's promise
    expect(panel).toContain('const halted = new Promise((resolve) => { holder.halt = resolve; });');
    expect(panel).toContain('stopped: halted,\n      send:');
    expect(panel).toContain('        stopped: halted,\n        guard:');
    expect(panel.match(/if \(running\.halt\) running\.halt\(\);/g)).toHaveLength(2);
    // The usage row ends with the question's own outcome (A-03), an answered one too (verify round 2, new problem 1: the
    // bad_request fallback was logged as an error); the answer of a text request is its last round (C-01)
    expect(panel).toContain('ai.endRun({ runId, ...loopOutcome(loop) });');
    expect(panel).not.toContain("if (end.outcome !== 'ok')");
    expect(panel).toContain('finish(answerFromLoop(loop, (result) => answerFromResult(result, holder.streamed), { lastOnly }));');
    // A name in the ledger is matched as mentions are (C-09)
    expect(panel).toContain('mentionTable: () => getLemmaCache().table(),');
  });

  test('a request for text that quotes a passage of the open chapter to change it asks for ehdota_muutos in its first round only (fix round 2, A-05)', () => {
    // Read only while the setting is on, for a request for text that may propose; the preview reads the field as typed
    expect(panel).toContain("const change = allowed && role === 'prose' && !asking && !hasSelection && ask ? !!quotedChange(ask) : false;");
    expect(panel).toContain('const tooling = toolPlan(client, aiConfig, role, asking, answerTokens, project, chapterId, hasSelection, { question: input, text, names, blocked });');
    expect(panel).toContain('firstChoice: plan.choice,');
    // The request carries tool_choice only when the loop gives one: every other request is as it was
    expect(panel).toContain('...(request.toolChoice ? { toolChoice: request.toolChoice } : null),');
    expect(panel).toContain('hint: tooling.choice ? `${TOOLS_TEXT.promptToolsHint} ${TOOLS_TEXT.promptChoiceHint}` : TOOLS_TEXT.promptToolsHint,');
    // Read in one place only, toolPlan, behind the setting
    expect(panel.indexOf('quotedChange(ask)')).toBeGreaterThan(panel.indexOf('function toolPlan('));
    expect(panel.match(/quotedChange\(/g)).toHaveLength(1);
  });

  test('ehdota_muutos goes the way of Ehdota valintaan (quickEdit.js suggestText through the app), never an edit', () => {
    expect(panel).toContain('suggest: (options) => (onSuggest ? onSuggest({ ...options, meta: info.result && info.result.logMeta ? info.result.logMeta : null }) : null)');
    expect(read('app.js')).toContain('const result = quickEditRef.current.suggestText(options);');
    expect(read('src/services/ai/assistantTools.js')).not.toMatch(/updateChapterContent|\.content\s*=[^=]|setProject/);
  });
});

describe('the setting, the row and Näytä kehote', () => {
  test('Mallin asetukset has the checkbox per model, saved as the model\'s tools field, with the trial\'s hint', () => {
    expect(settings).toContain("checked: stored.tools === true,");
    expect(settings).toContain("onChange: (ev) => save(id, 'tools', ev.target.checked)");
    expect(settings).toContain('TOOLS_TEXT.setting, e(\'span\', { className: \'faust-check__hint\' }, toolsReason(id) || settingHintFor(id))');
    // A model Liminal Engine never asks, and the one the trial found unusable: disabled, with the reason (review A-06)
    expect(settings).toContain("const liminal = new Set(['analysis', 'prose'].map(role => textOf(client.modelFor(role, resolved))).filter(Boolean));");
    // The reason comes from the pure module (assistantTools.test.js toolsSettingReason); a box that is on stays enabled,
    // so that it can be turned off (review C-07)
    expect(settings).toContain('const toolsReason = (id) => toolsSettingReason(id, liminal);');
    expect(settings).toContain('disabled: !!toolsReason(id) && stored.tools !== true,');
    expect(settings).toContain("title: toolsReason(id) || TOOLS_TEXT.settingTip");
    expect(settings).toContain("e('div', { className: 'faust-field__hint' }, TOOLS_TEXT.settingHint)");
    expect(read('utils/appSettings.js')).toContain("if (own(patch, 'tools')) {");
  });

  test('the row says whether the tools go; Näytä kehote shows the definitions as sent and the rounds of the last question', () => {
    expect(panel).toContain('const toolsView = tooling.note === null ? null : {');
    expect(panel).toContain('text: tooling.on ? definitionsText(tooling.definitions) : \'\',');
    expect(panel).toContain('rounds: lastRounds && lastRounds.length > 0');
    expect(row).toContain("!replaced && toolsNote,");
    // One short line with the rest in its title; one line at most in a low window (fix round 1, A-04)
    expect(panel).toContain('tip: tooling.tip,');
    expect(row).toContain("e('div', { className: 'faust-field__hint faust-context-row__tools', title:");
    const css = read('styles/faust-components.css');
    const low = css.indexOf('.faust-assistant__foot .faust-excerpt__text { -webkit-line-clamp: 1; }');
    expect(low).toBeGreaterThan(css.lastIndexOf('@media (max-height: 719px) {', low));
    expect(css.indexOf('.faust-assistant__foot .faust-context-row__tools { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 1; overflow: hidden; }', low)).toBeGreaterThan(low);
    expect(row).toContain("toolText !== '' && e(Field, { label: tools.label, hint: tools.hint },");
    expect(row).toContain("toolText !== '' && tools.rounds && typeof tools.rounds.text === 'string' && tools.rounds.text !== '' && e(Field, { label: tools.rounds.label, hint: tools.rounds.hint },");
  });

  test('under an answer, a muted line of what it read and whether it proposed a change', () => {
    expect(panel).toContain("return e('div', { className: 'faust-field__hint faust-assistant__reads' },");
    expect(panel).toContain('reads.length > 0 && e(\'div\', null, TOOLS_TEXT.readLine(reads)),');
    // What it could not read, on its own line (review C-06)
    expect(panel).toContain('tried.length > 0 && e(\'div\', null, TOOLS_TEXT.triedLine(tried)),');
    expect(panel).toContain('show({ text: holder.streamed, reads: state.reads, tried: state.tried, suggested: state.suggested });');
    expect(read('styles/faust-components.css')).toContain('.faust-assistant__reads { margin-top: var(--sp-1); overflow-wrap: anywhere; }');
  });
});

// The P10 follow-up, P-4: the read lines where the author reads the usage log in the app
describe('Projektin asetukset ▸ Tekoälyn käyttö lists the newest requests with what Liminal Engine read', () => {
  test('a closed disclosure under the counts, from usageLog.recentRequests, with the read and tried lines', () => {
    const section = read('src/components/AiUsageLogSection.js');
    expect(section).toContain("import { normalizeLog, summarize, exportText, recentRequests } from '../services/ai/usageLog.js';");
    expect(section).toContain('const recent = recentRequests(data, { limit: RECENT_ROWS });');
    expect(section).toContain("recent.rows.length > 0 && e('details', { className: 'faust-disclosure faust-usage-recent' },");
    expect(section).toContain("item.read && e('div', { className: 'faust-field__hint faust-usage-recent__reads', title: item.read }, item.read),");
    expect(section).toContain("item.tried && e('div', { className: 'faust-field__hint faust-usage-recent__reads', title: item.tried }, item.tried)");
    expect(section).not.toContain("e('details', { className: 'faust-disclosure faust-usage-recent', open");
    const css = read('styles/faust-components.css');
    expect(css).toContain('.faust-usage-recent__ask, .faust-usage-recent__reads { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }');
  });
});

describe('main: the wire guard reads every outgoing message, tool blocks included', () => {
  test('ai:request goes through the request table whose refuse reads collectStrings of the validated request', () => {
    const electron = read('electron.js');
    expect(electron).toContain('refuse: (value) => refuseProtected(value)');
    expect(electron).toContain('const hit = findProtected(collectStrings(payload), protectedIndex);');
    expect(read('utils/noAIGuard.js')).toContain("else if (part.type === 'tool_result') parts.push(...contentText(part.content));");
  });
});
