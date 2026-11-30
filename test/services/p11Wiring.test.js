/**
 * @jest-environment node
 */
// Long-manuscript stage P11, the clean-up: every caller of the old request paths is on the request layer (the cast
// planner, the character builder's questions and profile, the voice edit; test/services/characterPass.test.js,
// test/services/voiceEdit.test.js, quickEdit's editPassage), and decision 6 of the program removes what they leave
// behind: the AI writing modes, the dollar cost tracking with its counter script, the provider router, the main
// process's two old handlers with their preload entries, and the old chat memory's two channels. This file is the
// stage's Done-when grep, and the test that asserts the names' absence (contract section 5, P11).
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const exists = (file) => fs.existsSync(path.join(ROOT, file));

// Every file of the folders and files the Done-when greps (`grep -rn` over app.js electron.js preload.js utils src
// styles scripts): every extension, as grep reads them. The volume's ._name twins are not source files.
function filesUnder(entry) {
  const full = path.join(ROOT, entry);
  if (!fs.statSync(full).isDirectory()) return [entry];
  return fs.readdirSync(full, { withFileTypes: true })
    .filter(item => !item.name.startsWith('._') && item.name !== 'node_modules')
    .flatMap(item => filesUnder(path.join(entry, item.name)));
}
const GREPPED = ['app.js', 'electron.js', 'preload.js', 'utils', 'src', 'styles', 'scripts'].flatMap(filesUnder);

// The names of the Done-when, as grep matches them: a substring anywhere on a line
const GONE_NAMES = [
  'callAIWithMode', 'claudeAPI', 'claudeAPIStream', 'claude-api', 'claude-api-stream', 'CostOptimizer', 'costOptimizer',
  'callAIProvider', 'AIProviderRouter', 'chat:load-memory', 'chat:save-memory', 'getCurrentMode', 'currentMode'
];

describe('the Done-when grep of stage P11', () => {
  test('no file of app.js, electron.js, preload.js, utils, src, styles or scripts names an old request path', () => {
    expect(GREPPED.length).toBeGreaterThan(100);
    const hits = [];
    for (const file of GREPPED) {
      const lines = read(file).split('\n');
      lines.forEach((line, index) => {
        for (const name of GONE_NAMES) if (line.includes(name)) hits.push(`${file}:${index + 1}: ${name}`);
      });
    }
    // No line that ignores an old stored field names one either: normalizeProject copies `ai` whole (below)
    expect(hits).toEqual([]);
  });
});

describe('the files and their wiring are gone', () => {
  test('the cost counter, the provider router, the old character generator and oldPaths.js are not in the tree', () => {
    for (const file of ['src/services/ai/CostOptimizer.js', 'src/services/ai/AIProviderRouter.js', 'src/services/ai/CharacterGenerator.js', 'src/services/ai/oldPaths.js']) {
      expect([file, exists(file)]).toEqual([file, false]);
    }
    // Neither loaded as a script, nor copied into the build, nor declared as a global, nor counted as token debt
    const html = read('index.html');
    expect(html).not.toMatch(/AIProviderRouter|CharacterGenerator|CostOptimizer/);
    // ComplexityAnalyzer went in the final review's nit round (K-08): the other plain scripts are loaded as before
    expect(html).not.toMatch(/ComplexityAnalyzer/);
    expect(html).toContain('<script src="./src/utils/annotationTypes.js"></script>');
    const { CRITICAL_FILES } = require('../../scripts/post-build.js');
    expect(CRITICAL_FILES.map(row => row.src).filter(src => /AIProviderRouter|CharacterGenerator|CostOptimizer|oldPaths/.test(src))).toEqual([]);
    expect(read('eslint.config.js')).not.toMatch(/callAIProvider|CharacterGenerator/);
    expect(Object.keys(JSON.parse(read('scripts/token-allowlist.json')))).not.toContain('src/services/ai/CostOptimizer.js');
  });

  test('main has no old handler and no chat memory channel; the preload has none of their entries', () => {
    const electron = read('electron.js');
    const preload = read('preload.js');
    expect(electron).not.toMatch(/ipcMain\.handle\('(claude-api|claude-api-stream|chat:load-memory|chat:save-memory)'/);
    expect(electron).not.toMatch(/claude-stream-chunk|STOPPED_SENTENCE|AI_OFF_SENTENCE|getChatLogPath/);
    expect(preload).not.toMatch(/claudeAPI|claudeAPIStream|loadChatMemory|saveChatMemory|claude-stream-chunk/);
    // What ai:request needs stays: the wire guard, the request table. Testaa yhteys sends through it since the final
    // review (K-03): its handler and the two wrappers only it used are gone
    expect(electron).toContain("ipcMain.handle('ai:request', async (event, request) => {");
    expect(electron).toMatch(/refuse: \(value\) => refuseProtected\(value\)/);
    expect(electron).not.toMatch(/function (getClaudeClient|createCherryClient|createDirectClient)\(/);
    expect(electron).not.toContain("ipcMain.handle('ai:test-provider'");
  });

  test('the old chat memory file is left where it is: no code reads, writes or deletes liminal-memory.json', () => {
    const naming = [];
    for (const file of [...GREPPED, 'mcp-server/index.js'].filter(exists)) {
      read(file).split('\n').forEach((line, index) => {
        if (line.includes('liminal-memory')) naming.push({ file, line: index + 1, comment: /^\s*(\/\/|\*)/.test(line) });
      });
    }
    // One comment in electron.js says the file is not touched; no line of code names it
    expect(naming.filter(hit => !hit.comment)).toEqual([]);
    expect(naming.map(hit => hit.file)).toEqual(['electron.js']);
  });
});

describe('the AI writing modes and the dollar cost tracking are gone (decision 6)', () => {
  const APP = read('app.js');
  const defaults = APP.slice(APP.indexOf('const createDefaultProject = () => ({'), APP.indexOf('function FAUSTApp() {'));

  test('a new project has no writing modes and no cost counter; an old file keeps what it stored under ai, unread', () => {
    expect(defaults.length).toBeGreaterThan(100);
    const aiBlock = defaults.slice(defaults.indexOf('  ai: {'));
    expect(aiBlock).not.toMatch(/\bmodes\s*:|\bcostTracking\s*:|systemPrompt|temperature/);
    // normalizeProject copies an old file's ai whole: its modes and its cost counter stay in the file as they were
    expect(APP).toMatch(/ai: \{\n\s*\.\.\.defaults\.ai,\n\s*\.\.\.\(data\.ai \|\| \{\}\)\n\s*\},/);
    expect(APP).not.toMatch(/ai\.modes|ai\.costTracking|setAIMode|\[AI Mode\]/);
  });

  test('the Tekoäly tab has no Tekoälyn työtapa and no Tekoälyn kustannukset; no money is shown anywhere', () => {
    // As string literals (a comment may say what went)
    for (const gone of ['Tekoälyn työtapa', 'Tekoälyn kustannukset', 'Nollaa kustannuslaskuri', 'Nollataanko kustannuslaskuri?', 'Kustannusarvio',
      'Hinta riippuu Cherry Studiossa', 'Hinta: ei arviota', 'Kustannukset lähteittäin']) {
      expect([gone, APP.includes(`'${gone}`) || APP.includes(`\`${gone}`)]).toEqual([gone, false]);
    }
    for (const gone of ['formatCostFi', 'modeTips', 'costSource: { anthropic', 'trackRequest(', 'unpricedRequests']) {
      expect([gone, APP.includes(gone)]).toEqual([gone, false]);
    }
    // No dollar amount in a string the author reads (noin 0,12 $, alle 0,01 $, 0 $)
    expect(APP).not.toMatch(/' \$'|'0 \$'|0,01 \$/);
    // Magnum Opus keeps the line that names its model (R-17), without the price
    expect(APP).toMatch(/e\('div', \{ style: \{ marginBottom: 'var\(--sp-3\)' \} \},\s*e\(AiModelBadge, \{ role: 'prose', config: aiSource \}\)\),/);
    // The constants' label table of the modes went too, and an old version's origin line no longer names its stored
    // mode (P11 app review A-07): the line reads only Tekoälyn kirjoittama
    expect(read('src/utils/constants.js')).not.toContain('AI_MODE_LABELS');
    expect(APP).not.toContain("mode: { exploration: 'Ideointi', production: 'Kirjoitus', polish: 'Viimeistely' },");
    expect(APP).not.toMatch(/työtapa: |labelOf\('mode'/);
    expect(APP.match(/'Tekoälyn kirjoittama';/g)).toHaveLength(2);
  });

  // P11 review C-07: a new project stores no per-function providers, model names or batch flag (nothing read them)
  test('a new project stores an empty ai; an old file keeps its own', () => {
    const aiBlock = defaults.slice(defaults.indexOf('  ai: {'));
    expect(aiBlock).toMatch(/^  ai: \{\n  \},/);
    expect(defaults).not.toMatch(/batchGeneration|characterBuilder: 'anthropic'|providers: \{/);
  });

  test('the request table holds the request layer only: no track, no latch', () => {
    const request = read('utils/aiRequest.js');
    expect(request).not.toMatch(/STOP_LATCH_MS|isLatched|latchedUntil|function track\(/);
    expect(read('electron.js')).toContain('aiRequests.abortAll();');
  });

  // P11 app review A-03: the note said the old writing and analysis functions were not logged; none is left
  test('the usage log\'s note no longer says some AI functions are left out of the log', () => {
    const section = read('src/components/AiUsageLogSection.js');
    expect(section).not.toMatch(/eivät kirjaudu lokiin|Vanhat kirjoitus- ja analyysitoiminnot|uudet tekoälytoiminnot/);
    expect(section).toContain("'Loki kattaa kaikkien tekoälytoimintojen pyynnöt ja Liitä muokkauksina ',");
    expect(section).toMatch(/e\('span', \{ style: \{ whiteSpace: 'nowrap' \} \}, '-toiminnon'\),\s*' ehdotukset\.'\),/);
  });

  test('the role hints name what the roles now serve', () => {
    const settings = read('src/components/AiModelSettings.js');
    expect(settings).toContain("['edit', 'Muokkaus', 'Pikamuokkaus, kielenhuolto ja valinnan muokkaus puhumalla'],");
    expect(settings).toContain("['analysis', 'Analyysi', 'Tarkistukset, tiivistelmät, kirjausten poiminta, juonilankojen tunnistus ja hahmojen suunnittelu']");
  });

  // Lead's close of P11
  test('a builder-made character\'s card names its story role from the profile (app review A-08)', () => {
    const APP = read('app.js');
    expect(APP).toContain("const role = (char.basicInfo && char.basicInfo.role) || char.role || (storyFit && storyFit.narrativeRole) || '';");
  });

  test('the waiting texts of the character tools cover the measured times (app review A-05)', () => {
    const APP = read('app.js');
    expect(APP).not.toMatch(/10–30 sekuntia|10–20 sekuntia/);
    expect(APP).toContain("'Tekoäly luo hahmon profiilia…'),\n              e('div', { className: 'faust-empty__hint' }, 'Tämä voi kestää noin minuutin.')");
  });

  test('the voice edit clears only the selection of its own press (review C-08)', () => {
    const APP = read('app.js');
    expect(APP).toContain('setTextSelection(current => (current && current.start === target.start && current.end === target.end && current.text === target.text ? null : current));');
    expect(APP).not.toContain('if (outcome && outcome.ok) setTextSelection(null);');
  });

  test('the comparison card\'s classes and the cost card\'s comments are gone (review C-07)', () => {
    const css = read('styles/faust-components.css');
    expect(css).not.toMatch(/\.faust-result--floating|\.faust-result__context/);
    expect(read('src/components/AiModelSettings.js')).not.toContain('Kustannusarvio');
    expect(read('src/services/ai/characterPass.js')).not.toMatch(/function profilePrompt\(\{ name = ''/);
  });
});
