/**
 * @jest-environment node
 *
 * The final review of the long-manuscript program, the lead's nit round, fixer 1 (30 Nov 2026): S1-F07, S2-09, S2-12,
 * S3-F14, S3-F16, K-06, K-07, K-08, K-09, K-12 and K-13, as unit tests of the pure parts and wiring tests of the
 * components that draw them (React components are ES modules, so their source is read).
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const exists = (file) => fs.existsSync(path.join(root, file));

const { REASON_LABELS, outcomeText, stopReasonLabel, requestRow } = require('../../src/services/ai/usageLog');
const { BEATS_TEXT } = require('../../src/services/story/beats');
const { promptSpace } = require('../../src/editor/inlinePromptCore');
const { CHARACTER, CHARACTER_TEXT, characterOverBudget, characterNotice } = require('../../src/services/ai/characterPass');
const { chapterNumbers, storedChapterNumber, storedChapterNumbers } = require('../../src/services/project/chapterTimes');

describe('S1-F07: the usage reason of an answer without its tag is true for every task that reads one', () => {
  test('missing_tag reads `vastaus ei ollut pyydetyssä muodossa`, not that it was no edited text', () => {
    expect(REASON_LABELS.missing_tag).toBe('vastaus ei ollut pyydetyssä muodossa');
    expect(Object.values(REASON_LABELS).join(' ')).not.toMatch(/muokattu teksti/);
  });

  test('a step draft of Kirjoita rungosta without its tag reads so in Viimeisimmät pyynnöt', () => {
    const row = requestRow({ action: 'outline-step', actionLabel: 'Kirjoita rungosta', outcome: 'no_suggestion', reason: 'missing_tag', model: 'm' });
    expect(outcomeText(row)).toBe('ei ehdotusta (vastaus ei ollut pyydetyssä muodossa)');
  });
});

describe('K-07: Koepyyntö says in words how its answer ended', () => {
  test('stopReasonLabel: nothing for an answer that ended as asked, the usage log\'s words otherwise', () => {
    for (const whole of ['end_turn', 'stop_sequence', 'enough']) expect(stopReasonLabel(whole)).toBeNull();
    expect(stopReasonLabel('max_tokens')).toBe(REASON_LABELS.max_tokens);
    expect(stopReasonLabel('max_tokens')).toBe('vastausraja täyttyi');
    expect(stopReasonLabel('refusal')).toBe('malli kieltäytyi');
    expect(stopReasonLabel('cancelled')).toBe('pysäytetty');
    // Any other code, an unknown or missing one too, is never shown as it is (B.14)
    for (const other of ['tool_use', 'unknown', 'pause_turn', '', null, undefined, 42]) {
      expect(stopReasonLabel(other)).toBe(REASON_LABELS.stop_reason);
    }
  });

  test('AiTestRequest writes the done line through stopReasonLabel, never the code itself', () => {
    const source = read('src/components/AiTestRequest.js');
    expect(source).toContain("import { stopReasonLabel } from '../services/ai/usageLog.js';");
    expect(source).toContain('const ended = stopReasonLabel(result.stopReason);');
    expect(source).toContain("return `Valmis${ended ? `: ${ended}` : ''}${tokens} · ${seconds(result.ms)} s · malli ${modelLabel(result.model)}`");
    expect(source).not.toContain('Valmis: ${result.stopReason}');
  });
});

describe('S2-09: Runko\'s disabled moves give their reason (B.8)', () => {
  test('the reasons are the sidebar\'s, for a step', () => {
    expect(BEATS_TEXT.upFirst).toBe('Askel on jo ensimmäinen.');
    expect(BEATS_TEXT.downLast).toBe('Askel on jo viimeinen.');
  });

  test('the first step\'s up and the last step\'s down carry the reason on the button and on its span', () => {
    const source = read('src/components/OutlineEditor.js');
    expect(source).toContain('const first = index === 0;');
    expect(source).toContain('const last = index === total - 1;');
    expect(source).toContain("withReason(first ? BEATS_TEXT.upFirst : null, e('button', {");
    expect(source).toContain("title: first ? BEATS_TEXT.upFirst : BEATS_TEXT.up,");
    expect(source).toContain("withReason(last ? BEATS_TEXT.downLast : null, e('button', {");
    expect(source).toContain("title: last ? BEATS_TEXT.downLast : BEATS_TEXT.down,");
    // The action's name stays the button's accessible name
    expect(source).toContain("'aria-label': BEATS_TEXT.up,");
    expect(source).not.toMatch(/title: BEATS_TEXT\.up,\s*disabled: index === 0/);
  });
});

describe('S2-12: the write prompt stays inside the editor pane', () => {
  test('without a pane the room is the window less its 16 px gutters, as before', () => {
    expect(promptSpace({ width: 1400, height: 900 })).toEqual({ top: 16, left: 16, right: 1384, bottom: 884 });
    expect(promptSpace({ width: 1024, height: 640, column: { left: 0, right: 0 } })).toEqual({ top: 16, left: 16, right: 1008, bottom: 624 });
  });

  test('1400 × 900 with Liminal Engine open: the pane 220–980 is the room from side to side', () => {
    const space = promptSpace({ width: 1400, height: 900, column: { left: 220, right: 980 }, promptWidth: 520 });
    expect(space).toEqual({ top: 16, left: 236, right: 964, bottom: 884 });
    // CodeMirror's placement (min(caret, right − width), at least left): the reviewer's caret at x 675 put the prompt at
    // 675–1195 over the panel; now it ends at the pane's gutter
    const place = (caret) => Math.max(space.left, Math.min(caret, space.right - 520));
    expect(place(675)).toBe(444);
    expect(place(675) + 520).toBeLessThanOrEqual(980 - 16);
    expect(place(300)).toBe(300);
  });

  test('a pane narrower than the prompt: the room starts at its left gutter, never past the window', () => {
    // The split view's left pane at 1400 × 900 (220–600): CodeMirror puts a tooltip wider than its room at the room's left
    expect(promptSpace({ width: 1400, height: 900, column: { left: 220, right: 600 }, promptWidth: 520 }))
      .toEqual({ top: 16, left: 236, right: 584, bottom: 884 });
    // A pane at the window's right: the prompt still ends inside the window's gutter
    const right = promptSpace({ width: 1024, height: 640, column: { left: 700, right: 1024 }, promptWidth: 520 });
    expect(right.left).toBe(1008 - 520);
    expect(right.right).toBe(1008);
    // Without a measured prompt the theme's width is used: min(520 px, 90 vw)
    expect(promptSpace({ width: 500, height: 640, column: { left: 0, right: 500 } }).left).toBe(16);
  });

  test('FaustEditor gives CodeMirror the pane the editor stands in', () => {
    const source = read('src/components/FaustEditor.js');
    expect(source).toContain("const pane = view.dom.closest('.faust-editor');");
    expect(source).toContain('column: pane ? pane.getBoundingClientRect() : null,');
  });
});

describe('S3-F14: Suunnittele hahmot over the model\'s room', () => {
  test('the line names what the author can shorten in each dialog, and the reason of its disabled send', () => {
    expect(characterOverBudget('cast')).toEqual({
      hint: 'Lyhennä hahmotyyppien luetteloa tai vaihda mallia.',
      reason: 'Teksti on liian pitkä tälle mallille. Lyhennä hahmotyyppien luetteloa tai vaihda mallia.'
    });
    expect(characterOverBudget('questions').hint).toBe('Lyhennä esikuvien luetteloa tai vaihda mallia.');
    expect(characterOverBudget('profile').hint).toBe('Lyhennä vastauksiasi tai vaihda mallia.');
    expect(characterOverBudget('unknown').hint).toBe(CHARACTER_TEXT.shorten.cast);
    for (const kind of ['cast', 'questions', 'profile']) expect(characterOverBudget(kind).hint).not.toMatch(/valinta/);
  });

  test('a failure of Suunnittele hahmot is named by the command', () => {
    expect(CHARACTER.KINDS.cast.failed).toBe('Hahmojen suunnittelu');
    expect(characterNotice('cast', { ok: false, reason: CHARACTER_TEXT.overBudget }).text)
      .toBe('Hahmojen suunnittelu epäonnistui: pyyntö on liian pitkä valitulle mallille.');
  });

  test('the shared line keeps `Lyhennä valintaa` for the features that have a selection; the character row passes its own', () => {
    const row = read('src/components/ContextRow.js');
    expect(row).toContain("const OVER_BUDGET_HINT = 'Lyhennä valintaa tai vaihda mallia.';");
    expect(row).toContain('. ${overBudgetHint || OVER_BUDGET_HINT}`)');
    const character = read('src/components/CharacterContextRow.js');
    expect(character).toContain('overBudgetHint: characterOverBudget(kind).hint');
    expect(character).toContain('budgetRef.current(over);');
    expect(character).toContain('budgetRef.current(false);');
  });

  test('app.js disables the three sends with the reason while their row is over the room', () => {
    const app = read('app.js');
    expect(app).toContain("disabled: !castTypesDraft.trim() || castOverBudget,");
    expect(app).toContain("castOverBudget ? characterOverBudget('cast').reason : undefined,");
    expect(app).toContain("holder: castContextRef, onBudget: setCastOverBudget })");
    expect(app).toContain("disabled: !characterRealPeople.trim() || builderOverBudget,");
    expect(app).toContain("builderOverBudget ? characterOverBudget('questions').reason : undefined,");
    expect(app).toContain("title: builderOverBudget ? characterOverBudget('profile').reason : undefined,");
    expect(app.match(/onBudget: setBuilderOverBudget/g)).toHaveLength(2);
  });
});

describe('S3-F16: the sidebar\'s word count and its hide button share one line', () => {
  test('the head and the readout use the classes that take the readout\'s padding out of the line', () => {
    const app = read('app.js');
    expect(app).toContain("className: 'faust-panel__head faust-sidebar__head'");
    expect(app).toContain("className: 'faust-btn faust-btn--quiet faust-sidebar__goal',");
    expect(app).not.toContain("style: { marginLeft: 'calc(-1 * var(--sp-3))' },\n                    title: 'Käsikirjoituksen tavoite.");
    const css = read('styles/faust-components.css');
    expect(css).toContain('.faust-panel__head.faust-sidebar__head { padding-right: var(--sp-1); column-gap: var(--sp-1); }');
    expect(css).toContain('.faust-sidebar__goal.faust-btn { margin-left: calc(-1 * (var(--sp-3) + var(--bw))); margin-right: calc(-1 * (var(--sp-1) + var(--bw))); padding-right: var(--sp-1); }');
  });

  // The lead's nit round, NR1-09: the room is read from the rules themselves, so the old head (right padding
  // --sp-3 + --scrollbar-w, gap --sp-2) fails it and the new one passes
  test('the room: `123 456 / 150 000 sanaa` (170 px measured) and the 24 px button fit the 220 px sidebar', () => {
    const tokens = read('styles/faust-tokens.css');
    const css = read('styles/faust-components.css');
    const px = (name) => Number(new RegExp(`--${name}:\\s*(\\d+)px`).exec(tokens)[1]);
    // var(--a) or calc(var(--a) + var(--b)) in px; a classic scrollbar is 15 px wide
    const size = (value) => (value.match(/--[\w-]+/g) || []).reduce((sum, name) => sum + (name === '--scrollbar-w' ? 15 : px(name.slice(2))), 0);
    const rule = (selector) => new RegExp(`^${selector.replace(/\./g, '\\.')} \\{([^}]*)\\}`, 'm').exec(css)[1];
    const prop = (body, name) => new RegExp(`(?:^|;)\\s*${name}:\\s*([^;]+);`).exec(body)[1];
    // The parts of a shorthand, a calc(…) kept whole
    const parts = (value) => {
      const out = [];
      let depth = 0;
      let part = '';
      for (const ch of value.trim()) {
        if (ch === '(') depth += 1;
        if (ch === ')') depth -= 1;
        if (/\s/.test(ch) && depth === 0) {
          if (part) out.push(part);
          part = '';
        } else part += ch;
      }
      if (part) out.push(part);
      return out;
    };
    const base = rule('.faust-panel__head');
    const head = rule('.faust-panel__head.faust-sidebar__head');
    const padding = parts(prop(base, 'padding'));
    expect(padding).toEqual(['0', 'calc(var(--sp-3) + var(--scrollbar-w))', '0', 'var(--sp-4)']);
    const leftPad = size(padding[3]);
    const need = 170 + px('h-sm');
    const room = (rightPad, gap) => px('sidebar-w') - leftPad - rightPad - gap;
    expect(need).toBeLessThanOrEqual(room(size(prop(head, 'padding-right')), size(prop(head, 'column-gap'))));
    // The panel head without the sidebar's rule: the button would go to a line of its own
    const oldRight = size(padding[1]);
    expect(need).toBeGreaterThan(room(oldRight, size(prop(base, 'gap'))));
  });
});

describe('K-08: ComplexityAnalyzer is gone', () => {
  test('no file, no script tag, no copy in the build, no global, no state or effect in app.js, no token debt', () => {
    expect(exists('src/services/story/ComplexityAnalyzer.js')).toBe(false);
    expect(read('index.html')).not.toMatch(/ComplexityAnalyzer/);
    const { CRITICAL_FILES } = require('../../scripts/post-build.js');
    expect(CRITICAL_FILES.map(row => row.src).filter(src => /ComplexityAnalyzer/.test(src))).toEqual([]);
    expect(read('eslint.config.js')).not.toMatch(/ComplexityAnalyzer/);
    const app = read('app.js');
    expect(app).not.toMatch(/ComplexityAnalyzer|setComplexity|\[Complexity\]/);
    expect(Object.keys(JSON.parse(read('scripts/token-allowlist.json')))).not.toContain('src/services/story/ComplexityAnalyzer.js');
    for (const file of ['src', 'utils'].flatMap(dir => walk(dir))) expect([file, /ComplexityAnalyzer/.test(read(file))]).toEqual([file, false]);
  });
});

function walk(dir) {
  const out = [];
  for (const name of fs.readdirSync(path.join(root, dir))) {
    const rel = path.join(dir, name);
    if (fs.statSync(path.join(root, rel)).isDirectory()) out.push(...walk(rel));
    else if (/\.(c?js|jsx)$/.test(name)) out.push(rel);
  }
  return out;
}

describe('K-09: the two disabled controls give their reason (B.8)', () => {
  test('Tarkistus: Edellinen and Seuraava while no listed finding was found in the text', () => {
    const source = read('src/components/ReviewPanel.js');
    expect(source).toContain("noneLocated: 'Yhtäkään havaintoa ei löytynyt tekstistä.',");
    expect(source).toContain('const stepReason = located === 0 ? TEXT.noneLocated : null;');
    expect(source).toContain("withReason(stepReason, e(IconButton, { icon: 'chevronUp', label: TEXT.previous, title: stepReason || undefined, size: 'sm', disabled: located === 0,");
    expect(source).toContain("withReason(stepReason, e(IconButton, { icon: 'chevronDown', label: TEXT.next, title: stepReason || undefined, size: 'sm', disabled: located === 0,");
  });

  test('Jatkuvuuskirja: Merkitse lunastetuksi of the form while no chapter is chosen', () => {
    const source = read('src/components/LedgerPanel.js');
    expect(source).toContain("resolveNone: 'Valitse ensin luku, jossa lupaus lunastetaan.',");
    expect(source).toContain("e('span', { title: TEXT.resolveNone, style: { display: 'inline-flex' } },");
    expect(source).toContain("disabled: true, title: TEXT.resolveNone }, TEXT.resolve)");
    expect(source).not.toContain('disabled: !asking.chosen }');
  });
});

describe('K-12: the style sample has no tempo chip and no Liminal Engine tabs', () => {
  test('no tempo chip on the chapter heading row, no tabs in the Liminal Engine panel', () => {
    const sample = read('tyylinayte.html');
    expect(sample).not.toMatch(/Tempo: keskinopea/);
    expect(sample).not.toMatch(/>Keskustelu<\/button>/);
    // The rest of the panel sample stays
    expect(sample).toContain('<span class="faust-panel__title"><i data-icon="star8" data-size="16"></i>Liminal Engine</span>');
    expect(sample).toContain('<div class="faust-chapter-meta"><span class="faust-stat"><b>186</b> sanaa</span><span class="faust-chip faust-chip--accent faust-chip--dot">Muokattavana</span></div>');
  });
});

describe('K-13: Tarinan tiedot and Paikat read the old stored indices as chapterNumbers numbers them', () => {
  // An empty folder takes no place; Avain holds Kellari (1.1); a heading folder that holds a chapter has no number itself
  const avain = { id: 'a', type: 'chapter', title: 'Avain', content: 'x', children: [{ id: 'k', type: 'chapter', title: 'Kellari', content: 'y' }] };
  const structure = [
    { id: 'tyhja', type: 'folder', title: 'Tyhjä osa', content: '', children: [] },
    avain,
    { id: 'b', type: 'chapter', title: 'Kirjasto', content: 'x' },
    { id: 'osa', type: 'folder', title: 'Osa 2', content: '', children: [{ id: 'c', type: 'chapter', title: 'Varissaari', content: 'x' }] },
    { id: 'd', type: 'chapter', title: 'Torstai-ilta', content: 'x' }
  ];

  test('the number of the top-level item at the index; none for an empty folder, a heading or an index without an item', () => {
    expect(chapterNumbers(structure).map(row => row.number)).toEqual([1, '1.1', 2, '3.1', 4]);
    expect(storedChapterNumber(structure, 0)).toBeNull();
    expect(storedChapterNumber(structure, 1)).toBe(1);
    expect(storedChapterNumber(structure, 2)).toBe(2);
    expect(storedChapterNumber(structure, 3)).toBeNull();
    expect(storedChapterNumber(structure, 4)).toBe(4);
    for (const bad of [5, -1, 1.5, '1', null, undefined, NaN]) expect(storedChapterNumber(structure, bad)).toBeNull();
    expect(storedChapterNumber(null, 0)).toBeNull();
  });

  test('a list keeps its order and leaves out the indices without a number', () => {
    expect(storedChapterNumbers(structure, [4, 0, 1, 3, 9, 2])).toEqual([4, 1, 2]);
    expect(storedChapterNumbers(structure, [])).toEqual([]);
    expect(storedChapterNumbers(structure, null)).toEqual([]);
    // A flat book reads as before: index + 1
    const flat = [{ id: '1', type: 'chapter' }, { id: '2', type: 'chapter' }, { id: '3', type: 'chapter' }];
    expect(storedChapterNumbers(flat, [0, 1, 2])).toEqual([1, 2, 3]);
  });

  test('app.js shows them through the helpers and writes the counts through formatCount', () => {
    const app = read('app.js');
    expect(app).not.toMatch(/firstMentioned \+ 1|map\(i => i \+ 1\)/);
    // Counted and listed from one list (the lead's nit round, NR1-03: test/services/loppukatselmusNitsRepair.test.js)
    expect(app).toContain('const seen = storedChapterList(project.structure, char.appearances || []);');
    expect(app.match(/storedChapterNumber\(project\.structure, loc\.firstMentioned\)/g)).toHaveLength(2);
    expect(app).toContain('`Esiintyy ${formatCount(seen.count)} luvussa: ${seen.shown.join(\', \')}${seen.more ? \'…\' : \'\'}`');
    expect(app).toContain('`Esiintyy ${formatCount(seen)} luvussa`');
    expect(app).not.toMatch(/Esiintyy \$\{(formatCount\()?(chapters|loc\.appearances)\.length\)?\} luvussa/);
  });
});

describe('K-06: FEATURE_STATUS names Miksi? as the one prompt not built by the context builder', () => {
  test('the request-layer paragraph says so', () => {
    const doc = read('FEATURE_STATUS.md');
    expect(doc).toMatch(/Prompts are built by `src\/services\/ai\/contextBuilder\.js`, with one exception: \*Miksi\?\*/);
    expect(doc).toContain('`buildExplainRequest` in `src/services/ai/proofreadPass.js`');
    expect(doc).toContain('`HybridWritingFlow`, `ComplexityAnalyzer`, the numeric quality score');
  });
});
