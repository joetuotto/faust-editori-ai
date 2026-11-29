/**
 * @jest-environment node
 */
// Muokkaa valintaa puhumalla on the request layer (src/services/ai/voiceEdit.js, long-manuscript stage P11): the words of
// the usage row and what the author is told after quickEdit's editPassage. The request itself is tested with the rest of
// Pikamuokkaus (test/services/quickEdit.test.js, editPassage); the app's wiring is read from app.js below.
const fs = require('fs');
const path = require('path');
const { VOICE_EDIT, voiceEditNotice } = require('../../src/services/ai/voiceEdit');
const { promptMessage } = require('../../src/services/ai/editRequest');

const WIRE = 'Kehotteessa on tekstiä luvusta ”Varissaari”, joka on merkitty Ei tekoälylle (”– Kaksikymmentäkolme, hän sanoi.…”). Mitään ei lähetetty.';
const NO_AI = 'Tämä luku on merkitty ”Ei tekoälylle”. Mitään ei lähetetä.';

describe('VOICE_EDIT: the usage row speaks the menu\'s words', () => {
  test('the action and its label are the command\'s name (menu spec A.3)', () => {
    expect(VOICE_EDIT).toEqual({ ACTION: 'voice-edit', ACTION_LABEL: 'Muokkaa valintaa puhumalla', FAILED: 'Tekstin muokkaus' });
    const electron = fs.readFileSync(path.join(__dirname, '..', '..', 'electron.js'), 'utf8');
    expect(electron).toContain(`item('${VOICE_EDIT.ACTION_LABEL}', '${VOICE_EDIT.ACTION}'),`);
  });
});

describe('voiceEditNotice', () => {
  test('suggestions made: nothing to say (the suggestion bar shows them), or the note on masked spans', () => {
    expect(voiceEditNotice({ ok: true, count: 3, groupId: 'g1', note: null })).toBeNull();
    expect(voiceEditNotice({ ok: true, count: 1, groupId: 'g1', note: '1 suojattu kohta puuttui vastauksesta, ja se palautettiin paikalleen.' }))
      .toEqual({ kind: 'info', text: '1 suojattu kohta puuttui vastauksesta, ja se palautettiin paikalleen.' });
  });

  test('a result with nowhere to go says nothing', () => {
    expect(voiceEditNotice({ ok: false, code: 'gone', message: '' })).toBeNull();
  });

  test('a stop, Tekoäly pois and the wire guard as they are, also wrapped in Ei ehdotusta: (R-21)', () => {
    expect(voiceEditNotice({ ok: false, code: 'cancelled', message: 'Pyyntö pysäytettiin.' })).toEqual({ kind: 'info', text: 'Pyyntö pysäytettiin.' });
    expect(voiceEditNotice({ ok: false, code: 'ai-off', message: '' })).toEqual({ kind: 'warning', text: 'Tekoäly pois -asetus on päällä.' });
    expect(voiceEditNotice({ ok: false, code: 'error', message: 'Ei ehdotusta: Tekoäly pois -asetus on päällä.' })).toEqual({ kind: 'warning', text: 'Tekoäly pois -asetus on päällä.' });
    expect(voiceEditNotice({ ok: false, code: 'error', message: `Ei ehdotusta: ${WIRE}` })).toEqual({ kind: 'error', text: WIRE });
  });

  test('a refusal before sending and an answer that gave no suggestion are warnings in their own words', () => {
    expect(voiceEditNotice({ ok: false, code: 'noAI', message: NO_AI })).toEqual({ kind: 'warning', text: NO_AI });
    expect(voiceEditNotice({ ok: false, code: 'conflict', message: promptMessage('conflict') })).toEqual({ kind: 'warning', text: 'Kohdassa on jo käsittelemätön ehdotus. Käsittele se ensin.' });
    expect(voiceEditNotice({ ok: false, code: 'changed', message: 'Valittu teksti on muuttunut. Mitään ei lähetetty.' }))
      .toEqual({ kind: 'warning', text: 'Valittu teksti on muuttunut. Mitään ei lähetetty.' });
    expect(voiceEditNotice({ ok: false, code: 'max_tokens', message: 'Ei ehdotusta: vastaus katkesi kesken, koska vastausraja täyttyi.' }))
      .toEqual({ kind: 'warning', text: 'Ei ehdotusta: vastaus katkesi kesken, koska vastausraja täyttyi.' });
    expect(voiceEditNotice({ ok: false, code: 'no-changes', message: 'Malli ei ehdottanut muutoksia.' })).toEqual({ kind: 'warning', text: 'Malli ei ehdottanut muutoksia.' });
  });

  // P11 review C-03: another chapter opened while the instruction was spoken said Liminal Engine's
  // 'Vastauksen voi lisätä, kun jokin luku on auki.'
  test('the chapter of the press no longer open: a warning that says nothing was sent', () => {
    expect(voiceEditNotice({ ok: false, code: 'no-editor', message: 'Valinnan luku ei ole enää auki. Mitään ei lähetetty.' }))
      .toEqual({ kind: 'warning', text: 'Valinnan luku ei ole enää auki. Mitään ei lähetetty.' });
  });

  test('a failed request is \'Tekstin muokkaus epäonnistui: <syy>.\' without the lead-ins; no outcome at all is a failure too', () => {
    expect(voiceEditNotice({ ok: false, code: 'error', message: 'Ei ehdotusta: Tekoälypyyntö epäonnistui: Cherry Studioon ei saada yhteyttä.' }))
      .toEqual({ kind: 'error', text: 'Tekstin muokkaus epäonnistui: Cherry Studioon ei saada yhteyttä.' });
    expect(voiceEditNotice({ ok: false, code: 'error', message: '' })).toEqual({ kind: 'error', text: 'Tekstin muokkaus epäonnistui: tuntematon virhe.' });
    expect(voiceEditNotice(null)).toEqual({ kind: 'error', text: 'Tekstin muokkaus epäonnistui: tuntematon virhe.' });
  });
});

// app.js is one component that Jest cannot render: how it calls the request
describe('the voice edit in app.js (stage P11)', () => {
  const APP = fs.readFileSync(path.join(__dirname, '..', '..', 'app.js'), 'utf8');
  const body = (name) => {
    const from = APP.indexOf(`const ${name} = `);
    expect(from).toBeGreaterThan(-1);
    const next = APP.indexOf('\n  const ', from + 10);
    return APP.slice(from, next === -1 ? undefined : next);
  };

  test('the recognised instruction goes to editPassage with the passage of the press and the menu\'s words', () => {
    const voice = body('handleVoiceEdit');
    expect(voice).toContain("if (chapterNoAI) { notify('warning', MESSAGES.noAI); return; }");
    expect(voice).toContain('const target = { text: textSelection.text, start: textSelection.start, end: textSelection.end };');
    expect(voice).toMatch(/const result = await voiceInputRef\.current\.listen\(\);[\s\S]*setVoiceState\('processing'\);\s*const outcome = await quickEditRef\.current\.editPassage\(\{\s*chapterId,\s*target,\s*instruction: result\.transcript,\s*action: VOICE_EDIT\.ACTION,\s*actionLabel: VOICE_EDIT\.ACTION_LABEL\s*\}\);\s*setVoiceState\('idle'\);/);
    expect(voice).toMatch(/const notice = voiceEditNotice\(outcome\);\s*if \(notice\) notify\(notice\.kind, notice\.text\);/);
    // With the suggestions made, the voice bar's selection goes (as after Ehdota valintaan): the bar does not come back
    // Only the press's own selection goes: one the author made while the request ran stays (review C-08)
    expect(voice).toMatch(/setVoiceState\('idle'\);[\s\S]*if \(outcome && outcome\.ok\) \{\s*setTextSelection\(current => \(current && current\.start === target\.start && current\.end === target\.end && current\.text === target\.text \? null : current\)\);/);
    // Nothing of the old path: no request of its own, no result of its own, no write into the chapter
    expect(voice).not.toMatch(/electronAPI|editByVoice|setVoiceDiffView|updateChapterContent|systemPrompt/);
  });

  // P11 app review A-02: an open Pikamuokkaus, a request running or a pending suggestion was said only after the author
  // had spoken
  test('what is known at the press is said before the microphone starts, in the words editPassage would use', () => {
    const voice = body('handleVoiceEdit');
    const check = voice.indexOf('quickEditRef.current.checkPassage({ chapterId, target })');
    const listen = voice.indexOf('await voiceInputRef.current.listen()');
    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(listen);
    expect(voice).toMatch(/if \(refusal\) \{\s*const notice = voiceEditNotice\(\{ ok: false, \.\.\.refusal \}\);\s*if \(notice\) notify\(notice\.kind, notice\.text\);\s*return;\s*\}/);
    // The voice bar does not start listening before the check either
    expect(voice.slice(0, check)).not.toContain("setVoiceState('listening')");
  });

  // P11 review C-06 (and C-02's rule): a project opened while the author spoke or the request ran gets nothing of it
  test('another project during the listening or the request: nothing is sent and nothing is said', () => {
    const voice = body('handleVoiceEdit');
    expect(voice).toContain('const epoch = projectEpochRef.current;');
    expect(voice).toMatch(/const result = await voiceInputRef\.current\.listen\(\);\s*if \(projectEpochRef\.current !== epoch\) \{\s*setVoiceState\('idle'\);\s*return;\s*\}/);
    expect(voice).toContain('if (!confirmed || projectEpochRef.current !== epoch) return;');
    expect(voice).toMatch(/setVoiceState\('idle'\);\s*if \(projectEpochRef\.current !== epoch\) return;[\s\S]*const notice = voiceEditNotice\(outcome\);/);
  });

  test('the comparison card, its Korvaa valittu teksti and the old request are gone; the voice bar stays', () => {
    for (const gone of ['editByVoice', 'acceptVoiceEdit', 'rejectVoiceEdit', 'voiceDiffView', 'voiceCard', 'Korvaa valittu teksti', 'Puhuttu ohje:']) {
      expect([gone, APP.includes(gone)]).toEqual([gone, false]);
    }
    expect(APP).toContain("const voiceBarShown = !!(!aiDisabled && !chapterNoAI && voiceInputAvailable && textSelection);");
    expect(APP).toContain("case 'voice-edit': if (voiceState === 'idle') handleVoiceEdit(); break;");
    expect(APP).toContain("'Tekoäly muokkaa tekstiä…'");
  });
});
