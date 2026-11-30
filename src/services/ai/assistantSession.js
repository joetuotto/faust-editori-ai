/**
 * Liminal Engine's conversation (long-manuscript stage P9)
 *
 * The one assistant of FAUST: the author asks about the book or asks for text, and the answer streams in through
 * the request layer (aiClient, role `analysis` for talk and `prose` when the author asks for text to insert). This
 * module holds what needs no React: the turns of the conversation, what of them goes with the next request
 * (historyForRequest: the oldest turns are folded into one short recap line when they do not all fit, and a question
 * that leans on the previous turn gets that turn quoted next to it), which role a question goes to (read from its words,
 * or the author's choice under the field: ruling D-1), the rules of the system text (ASKING_RULE for Kysyvä tila), the
 * task of the context builder's `assistant` profile, the request as it is sent, the answer as a turn, and which of an
 * answer's actions can be used now (Lisää luonnoksena, Ehdota valintaan, Kopioi) and why not.
 *
 * The conversation lives for the session only: nothing here is stored. Nothing here writes manuscript text either:
 * an answer reaches a chapter only as one pending Tekoälyn luonnos or as suggestions, through quickEdit.js.
 *
 * Pure functions, no DOM (test/services/assistantSession.test.js).
 */

const { formatCount } = require('../format.fi.js');
const { asIsNotice, failureReason } = require('./failureNotice.js');
const { isChapterBlocked, chaptersInOrder } = require('./contextBuilder.js');
const { chapterNumbers, isChapterNumber } = require('../project/chapterTimes.js');
const { trimToSentence } = require('../../editor/sentences.js');
const { relocateTarget } = require('../../editor/suggestionModel.js');
const { projectTerms } = require('../language/lemmaCache.js');
const { protectedChapters, buildGuardIndex, findProtected } = require('../../../utils/noAIGuard.js');

const ASSISTANT = Object.freeze({
  // Turns kept in memory (a question and its answer are two)
  MAX_TURNS: 200,
  // The earlier turns may take this share of the prompt's room, and never more than HISTORY_MAX_CHARS
  HISTORY_SHARE: 0.3,
  HISTORY_MAX_CHARS: 16000,
  // The recap line of the folded turns, and how much of each folded question it quotes
  RECAP_MAX_CHARS: 400,
  RECAP_QUESTION_CHARS: 90,
  // The previous turn quoted next to a question that leans on it (<edellinen_vuoro>): its question and its answer's start
  PREVIOUS_QUESTION_CHARS: 200,
  PREVIOUS_ANSWER_CHARS: 240,
  // The visible answer's budget by role; both are sent without reasoning, so that an answer comes in seconds
  ANSWER_TOKENS: Object.freeze({ analysis: 1500, prose: 1600 }),
  THINKING: 'off',
  ACTION: 'assistant',
  ACTION_LABEL: 'Liminal Engine'
});

// Kysyvä tila (contract section 3): added to the system text while the switch is on
const ASKING_RULE = 'Kysyvä tila on päällä: älä kirjoita kirjailijan puolesta käsikirjoituksen tekstiä, et edes esimerkkivirkkeitä. '
  + 'Esitä sen sijaan kysymyksiä ja vaihtoehtoja, joiden avulla kirjailija ratkaisee asian itse, ja kuvaa vaihtoehdot lyhyesti omin sanoin. '
  + 'Jos kirjailija pyytää tekstiä, sano, että Kysyvä tila on päällä, ja kysy, mitä hän itse haluaa kohtaan.';

// The block of the summaries: every other chapter's for talk, only the earlier chapters' when text is written (a draft
// must not know what the book says later: fix round 1 of the stage, C-04)
const blocksRule = (summaries) => 'Aineiston lohkot: <tarinakansio> ja <tarinakansio_mainitut> ovat kirjan henkilöt, paikat ja esineet; '
  + `${summaries} `
  + '<luvun_tiivistelma> avoimen luvun tiivistelmä; <jatkuvuuskirja_tila> vahvistettuja tosiasioita aiemmista luvuista; <avoimet_lupaukset> '
  + 'lupauksia, joita tarina ei ole vielä lunastanut; <edeltava_teksti> ja <seuraava_teksti> avoimen luvun tekstiä kohdistimen ympäriltä.';

const RULES = Object.freeze({
  material: 'Nojaa vastauksessa annettuun aineistoon: tarinakansion kohteisiin, jatkuvuuskirjan kirjauksiin, lukujen tiivistelmiin ja käsikirjoituksen tekstiin. Jos vastausta ei ole aineistossa, sano se suoraan äläkä keksi.',
  blocks: blocksRule('<kirjan_luvut> kirjan muiden lukujen tiivistelmät;'),
  blocksEarlier: blocksRule('<aiemmat_luvut> avointa lukua edeltävien lukujen tiivistelmät;'),
  // A pronoun or a short follow-up means what the previous turn was about, not the person by the caret (the P9
  // follow-up: `Missä kylässä hän asuu?` after `Kuka on Risto?` was answered about Marketta, who speaks at the chapter's
  // start). The previous turn stands next to such a question in <edellinen_vuoro> (historyForRequest)
  conversation: 'Aiemmat kysymykset ja vastaukset ovat saman keskustelun vuoroja. Kun kirjailija viittaa niihin, jatka niistä. '
    + 'Jos kysymyksessä on pronomini (hän, se, he, tämä) tai se jatkaa edellistä kysymystä (Entä …?) sanomatta, kenestä tai mistä se kysyy, '
    + 'se tarkoittaa sitä henkilöä tai asiaa, josta edellinen kysymys ja vastaus puhuivat (lohko <edellinen_vuoro>, kun se on mukana), '
    + 'ei sitä, joka puhuu tai mainitaan tekstissä kohdistimen kohdalla. Jos kysymys koskee valittua kohtaa (<valinta>), valinta ratkaisee.',
  brevity: 'Vastaa tiiviisti. Älä toista kysymystä äläkä aineistoa sellaisenaan.',
  // The panel shows the answer as plain text (fix round 1, A-04): no markdown marks
  plain: 'Kirjoita tavallista tekstiä ilman markdown-merkintöjä: ei tähtiä, risuaitoja eikä lihavointia. Luettelon voi numeroida.',
  recap: 'Keskustelun vanhimmat vuorot on tiivistetty lohkoon <aiempi_keskustelu>.',
  selection: 'Kysymys koskee kohtaa, jonka kirjailija on valinnut (<valinta>). Jos hän pyytää muuttamaan sitä, vastaa pelkällä muutetulla tekstillä ilman selityksiä.',
  selectionAsking: 'Kysymys koskee kohtaa, jonka kirjailija on valinnut (<valinta>).',
  text: 'Kirjailija pyytää tekstiä käsikirjoitukseen. Kirjoita pelkkä teksti kirjan omalla äänellä, ilman johdantoa, otsikkoa tai selitystä, niin että sen voi lisätä käsikirjoitukseen sellaisenaan.',
  openChapter: (label) => `Kirjailijalla on auki ${label}.`,
  blockedChapter: 'Kirjailijalla on auki luku, joka on merkitty ”Ei tekoälylle”: siitä ei lähetetä mitään. Älä arvaile sen sisältöä.'
});

// The words of the panel (src/components/AssistantPanel.js draws them; menu-spec section H)
const ASSISTANT_TEXT = Object.freeze({
  title: 'Liminal Engine',
  gloss: 'Tekoälyavustaja',
  hide: 'Kätke Liminal Engine',
  clear: 'Tyhjennä',
  clearTip: 'Tyhjennä keskustelu. Keskustelu on tallessa vain tämän istunnon ajan.',
  clearEmpty: 'Keskustelu on jo tyhjä.',
  clearBusy: 'Odota, että vastaus on valmis, tai pysäytä se ensin.',
  asking: 'Kysyvä tila',
  askingHint: 'Liminal Engine kysyy ja ehdottaa vaihtoehtoja, mutta ei kirjoita tekstiä.',
  emptyTitle: 'Kysy kirjastasi tai pyydä luonnos.',
  // The folder by its name in the project (codex.folderCases(project).of): Käsikirjoituksen kansion in a nonfiction
  // project (the final review, S3-F01; A14's C-14 asks for the folder's cases everywhere)
  emptyHint: (folderOf = 'Tarinakansion') => `Liminal Engine näkee ${folderOf}, Jatkuvuuskirjan vahvistetut kirjaukset, lukujen tiivistelmät ja avoimen luvun tekstin kohdistimen ympäriltä. Mikään sen vastaus ei tule lukuun ilman hyväksyntääsi.`,
  you: 'Sinä',
  error: 'Virhe',
  speaker: 'Liminal Engine',
  selection: 'Valittu teksti',
  noAI: 'Avoin luku on merkitty ”Ei tekoälylle”: sen tekstiä, valintaa, tiivistelmää ja kirjauksia ei lähetetä. Voit silti kysyä muusta kirjasta.',
  placeholder: 'Kysy kirjasta tai pyydä luonnos…',
  placeholderSelection: 'Kysy valinnasta tai pyydä muutosta…',
  placeholderAsking: 'Kerro, mitä mietit…',
  fieldLabel: 'Kysymys Liminal Enginelle',
  send: 'Lähetä',
  // The whole key hint is on Lähetä too: a window lower than 720 px hides the line under the field (P9 verify round 1).
  // keys: { newline: '⇧Enter', hide: '⇧⌘K' } as the platform writes them (Dialogs.js shortcut)
  sendTip: (keys) => `Lähetä kysymys (Enter). ${keys.newline} vaihtaa riviä, ${keys.hide} tai Esc kätkee paneelin.`,
  keys: (keys) => `Enter lähettää · ${keys.newline} vaihtaa riviä · ${keys.hide} tai Esc kätkee paneelin`,
  needQuestion: 'Kirjoita ensin kysymys.',
  stop: 'Pysäytä',
  stopTip: 'Pysäytä vastaus',
  draft: 'Lisää luonnoksena',
  draftTip: 'Vastaus tulee kohdistimen kohdalle Tekoälyn luonnokseksi. Se tulee lukuun vasta, kun hyväksyt sen.',
  // An answer to talk goes into the draft as it is (fix round 1, A-02), and an answer that stopped short only up to its
  // last whole sentence (C-03, A-05; the write flow's rule)
  draftTipTalk: 'Vastaus on keskustelua: se tulee kohdistimen kohdalle Tekoälyn luonnokseksi sellaisenaan. Se tulee lukuun vasta, kun hyväksyt sen.',
  draftTipCut: 'Vastaus jäi kesken: luonnokseen tulevat sen kokonaiset virkkeet. Luonnos tulee lukuun vasta, kun hyväksyt sen.',
  // How the typed question is read, as a choice under the field (ruling D-1 of stage P9): the inference preselected, the
  // author's choice for the question being typed, back to the inference once it is sent. Not shown in Kysyvä tila.
  choiceLabel: 'Miten kysymys luetaan',
  choiceTalk: 'Kysymys',
  choiceTalkTip: 'Liminal Engine vastaa omin sanoin.',
  choiceText: 'Tekstipyyntö',
  choiceTextTip: 'Liminal Engine kirjoittaa pelkkää tekstiä kirjan äänellä. Vain tekstipyynnön vastauksen voi ehdottaa valinnan tilalle.',
  choiceInferred: 'Päätelty kysymyksen sanoista.',
  choiceOwn: 'Oma valintasi tälle kysymykselle.',
  // Not "onko se kysymys vai tekstipyyntö": every question of the field is a question (P9 follow-up review, C-04)
  choiceTip: 'Liminal Engine päättelee sanoista, vastaako se omin sanoin vai kirjoittaako tekstiä kirjan äänellä. Valintasi koskee kirjoitettavaa kysymystä; kun se on lähetetty, päätelmä on taas voimassa.',
  // A pair of the conversation that no longer goes to the model (fix round 1, A-01 and C-02)
  leftOut: (title) => `Kysymys ja vastaus eivät enää lähde mallille: luku ”${title}” on merkitty ”Ei tekoälylle”.`,
  suggest: 'Ehdota valintaan',
  suggestTip: 'Vastaus tulee valitun kohdan muutosehdotuksiksi. Teksti muuttuu vasta, kun hyväksyt ne.',
  copy: 'Kopioi',
  copied: 'Kopioitu',
  copyTip: 'Kopioi vastaus leikepöydälle',
  copyFailed: (reason) => `Kopiointi epäonnistui: ${reason}.`,
  cutNote: 'vastaus katkesi',
  stoppedNote: 'pysäytetty',
  stoppedEmpty: 'Pysäytetty ennen vastausta.',
  failed: (reason) => `Vastaus epäonnistui: ${reason}.`,
  emptyAnswer: 'malli palautti tyhjän vastauksen',
  overBudget: 'kysymys ja sen aineisto eivät mahdu mallin ikkunaan',
  nothingToSend: 'lähetettävää ei ole',
  refused: 'malli kieltäytyi vastaamasta',
  folded: (n) => (n === 1
    ? 'Keskustelu ei mahdu kokonaan: vanhin kysymys vastauksineen lähtee mallille vain yhteenvetorivinä.'
    : `Keskustelu ei mahdu kokonaan: ${formatCount(n)} vanhinta kysymystä vastauksineen lähtevät mallille vain yhteenvetorivinä.`),
  seconds: (ms) => `${formatCount(Math.max(1, Math.round((Number(ms) || 0) / 1000)))} s`
});

// Why an answer's action cannot be used now (menu spec B.8: a disabled control carries its reason)
const ACTION_REASONS = Object.freeze({
  // Unreachable today, like the panel's NO_CHAPTER (the final review, S2-08; kept as a guard): the app always has an
  // open chapter, so the panel's view is never 'none'. It guards an answer's actions from aiming at no chapter.
  noChapter: 'Avaa ensin luku.',
  cards: 'Kätke ensin korttinäkymä.',
  blocked: 'Luku on merkitty ”Ei tekoälylle”: siihen ei lisätä tekoälyn tekstiä.',
  draftWaits: 'Luvussa odottaa jo luonnos. Hyväksy tai hylkää se ensin.',
  otherChapter: (title) => (title ? `Valinta on luvussa ”${title}”. Avaa ensin se luku.` : 'Valinta on toisessa luvussa. Avaa ensin se luku.'),
  // Unreachable today (the final review, S2-08; kept as a guard by the lead's ruling): app.js mounts the panel with
  // `key: projectEpoch`, so another project's opening throws the conversation away and no question's target ever meets
  // a newer epoch. It guards a selection of one book from being offered into another, should the conversation ever
  // outlive a project switch.
  otherProject: 'Valinta on toisessa projektissa.',
  changed: 'Valittu kohta on muuttunut kysymyksen jälkeen.',
  cut: 'Vastaus katkesi kesken, joten sitä ei ehdoteta valinnan tilalle.',
  stopped: 'Vastaus pysäytettiin kesken, joten sitä ei ehdoteta valinnan tilalle.',
  // The choice shows only while a question is typed and never in Kysyvä tila, so the reason says both (C-05, A-05)
  notText: 'Vastaus on keskustelua, ei muutettua tekstiä. Kirjoita kysymys uudelleen ja valitse kentän alta Tekstipyyntö. Kysyvässä tilassa jokainen vastaus on keskustelua.',
  noWholeSentence: 'Vastaus jäi kesken ennen ensimmäisen virkkeen loppua.'
});

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const textOf = (value) => (typeof value === 'string' ? value : '');
const oneLine = (value) => textOf(value).replace(/\s+/g, ' ').trim();

/**
 * An answer as the panel shows it, copies it and puts it into the text: without the bold marks and the heading
 * marks of markdown (fix round 1, A-04). A single * or _ stays: in the manuscript it is the author's italics.
 */
function plainAnswer(value) {
  return textOf(value)
    .replace(/\*\*([^*\n]+?)\*\*/g, '$1')
    .replace(/__([^_\n]+?)__/g, '$1')
    .replace(/^([ \t]*)#{1,6}[ \t]+/gm, '$1');
}

/** Kysyvä tila of a project: on only when the project says so (an old file without the field opens with it off). */
function askingOf(project) {
  return isRecord(project) && project.assistantAsking === true;
}

// ---------------------------------------------------------------------------
// Turns
// ---------------------------------------------------------------------------

let turnCounter = 0;

/**
 * One turn: { id, role: 'user'|'assistant', text, at }. A question may carry `target` (the selection it was about:
 * { chapterId, text, start, end, epoch }); an answer `status` ('streaming'|'done'|'cut'|'stopped'|'error'), `error`
 * (the sentence shown for a failure), `model`, `ms`, `requestRole` ('analysis'|'prose'), `asking` and `logMeta`.
 */
function createTurn(role, text, at, extra = {}) {
  turnCounter += 1;
  return {
    ...(isRecord(extra) ? extra : {}),
    id: isRecord(extra) && typeof extra.id === 'string' ? extra.id : `t${turnCounter}`,
    role: role === 'assistant' ? 'assistant' : 'user',
    text: textOf(text),
    at: typeof at === 'string' ? at : new Date(Number.isFinite(at) ? at : Date.now()).toISOString()
  };
}

/** The turns with one more at the end; over MAX_TURNS the oldest go, and an answer never stands first. */
function appendTurn(turns, turn) {
  const list = [...(Array.isArray(turns) ? turns : []), turn];
  while (list.length > ASSISTANT.MAX_TURNS) list.shift();
  while (list.length > 0 && list[0].role !== 'user') list.shift();
  return list;
}

/** The turns with one of them changed (the answer that streams in). */
function updateTurn(turns, id, patch) {
  return (Array.isArray(turns) ? turns : []).map(turn => (turn.id === id ? { ...turn, ...(isRecord(patch) ? patch : {}) } : turn));
}

// ---------------------------------------------------------------------------
// What of the conversation goes with the next request
// ---------------------------------------------------------------------------

// A question and an answer that has text: the pairs the model is told of. A failed or empty answer, and the question
// it answered, are not part of the conversation the model sees.
function answeredPairs(turns) {
  const list = Array.isArray(turns) ? turns : [];
  const pairs = [];
  for (let i = 0; i < list.length; i += 1) {
    const question = list[i];
    if (!question || question.role !== 'user' || !textOf(question.text).trim()) continue;
    const answer = list[i + 1];
    if (answer && answer.role === 'assistant' && answer.status !== 'streaming' && answer.status !== 'error' && textOf(answer.text).trim()) {
      pairs.push({ question, answer, index: i });
      i += 1;
    }
  }
  return pairs;
}

const cutAt = (value, max) => (value.length <= max ? value : `${value.slice(0, Math.max(0, max - 1)).trimEnd()}…`);

/**
 * The folded questions as one short line. The newest are kept when they do not all fit, and the line says how many
 * earlier ones it leaves out.
 */
function recapLine(questions) {
  const list = (Array.isArray(questions) ? questions : []).map(q => cutAt(oneLine(q), ASSISTANT.RECAP_QUESTION_CHARS)).filter(Boolean);
  if (list.length === 0) return '';
  const head = 'Aiemmin tässä keskustelussa kirjailija kysyi: ';
  const kept = list.slice();
  // One earlier question is "1 aiempi kysymys", more are "N aiempaa kysymystä" (P9 review C-11)
  const earlier = (n) => (n === 1 ? '(1 aiempi kysymys) ' : `(${formatCount(n)} aiempaa kysymystä) `);
  // A last question that already ends its sentence takes no full stop after its closing mark (the final review, S2-13:
  // not `…tapahtuu?”.`)
  const stop = (items) => (/[?!.…]$/.test(items[items.length - 1]) ? '' : '.');
  const line = (items, left) => `${head}${left > 0 ? earlier(left) : ''}${items.map(q => `”${q}”`).join('; ')}${stop(items)}`;
  while (kept.length > 1 && line(kept, list.length - kept.length).length > ASSISTANT.RECAP_MAX_CHARS) kept.shift();
  return cutAt(line(kept, list.length - kept.length), ASSISTANT.RECAP_MAX_CHARS);
}

/**
 * Why a question and its answer may no longer go to the model: the title of the chapter marked "Ei tekoälylle" they
 * belong to, else null (contract rule 1.6; fix round 1 of the stage, A-01 and C-02). A pair belongs to such a chapter
 * when its question was asked there, or about a selection there, while the chapter was not marked (the request then
 * carried its text), or when the question or the answer holds the chapter's text as the main process's wire guard
 * reads it (utils/noAIGuard.js: the same windows, so a pair the guard would refuse never goes). A question asked while
 * the chapter was already marked carried nothing of it (`bookOnly`), so it stays.
 * @param {object} project the project as it is now
 * @param {Array|null} [index] buildGuardIndex(protectedChapters(project)), when the caller keeps one
 * @returns {(pair: {question, answer}) => string|null}
 */
function protectedPairs(project, index = null) {
  const guard = Array.isArray(index) ? index : buildGuardIndex(protectedChapters(project));
  const titleOf = (chapterId) => {
    const found = chaptersInOrder(project).find(item => item.id === chapterId);
    return (found && textOf(found.title).trim()) || 'Nimetön luku';
  };
  return (pair) => {
    const question = pair && pair.question ? pair.question : {};
    const answer = pair && pair.answer ? pair.answer : {};
    const asked = typeof question.chapterId === 'string' ? question.chapterId : null;
    if (asked && question.bookOnly !== true && isChapterBlocked(project, asked)) return titleOf(asked);
    const about = isRecord(question.target) && typeof question.target.chapterId === 'string' ? question.target.chapterId : null;
    if (about && about !== asked && isChapterBlocked(project, about)) return titleOf(about);
    if (guard.length === 0) return null;
    const hit = findProtected(`${textOf(question.text)}\n${textOf(answer.text)}`, guard);
    return hit ? (textOf(hit.title).trim() || 'Nimetön luku') : null;
  };
}

// What the wire guard reads of the protected chapters (utils/noAIGuard.js protectedChapters), as a list whose items
// are compared one by one: a chapter's text that did not change is the same string, so the list is cheap to compare
function protectedKey(project) {
  const key = [];
  const walk = (items) => {
    for (const item of Array.isArray(items) ? items : []) {
      if (!isRecord(item)) continue;
      if (item.noAI === true) key.push(item.id, item.title, item.content, item.synopsis, item.synopsisManual, item.synopsisAI);
      walk(item.children);
    }
  };
  walk(isRecord(project) ? project.structure : null);
  return key;
}

/**
 * protectedPairs for a panel that asks on every render: the guard's index is built again only when a protected
 * chapter changes, and each answer is read through it once while the protected chapters stay as they are.
 * @returns {(project: object) => (pair: {question, answer}) => string|null}
 */
function createPairGuard() {
  let key = null;
  let index = [];
  let seen = new Map();
  return (project) => {
    const next = protectedKey(project);
    if (!key || next.length !== key.length || next.some((value, i) => value !== key[i])) {
      key = next;
      index = buildGuardIndex(protectedChapters(project));
      seen = new Map();
    }
    const judge = protectedPairs(project, index);
    return (pair) => {
      const id = pair && pair.answer && typeof pair.answer.id === 'string' ? `${pair.answer.id}${pair.question && pair.question.bookOnly === true ? ':b' : ''}` : null;
      if (id && seen.has(id)) return seen.get(id);
      const title = judge(pair);
      if (id) seen.set(id, title);
      return title;
    };
  };
}

// ---------------------------------------------------------------------------
// A question that leans on the previous turn (the P9 follow-up)
// ---------------------------------------------------------------------------

// The pronouns that stand for someone or something named before (hän, se, he, tämä, tuo in their cases), and a few
// English ones. The demonstratives also point at the text itself (tätä kohtaa, tässä luvussa): with a word of the text
// after them they are not a follow-up.
const PERSONAL = new Set([
  'hän', 'hänen', 'häntä', 'hänet', 'hänelle', 'häneltä', 'hänellä', 'hänestä', 'häneen', 'hänessä', 'hänenä', 'häneksi',
  'he', 'heidän', 'heitä', 'heidät', 'heille', 'heiltä', 'heillä', 'heistä', 'heihin', 'heissä', 'heiksi',
  'she', 'him', 'her', 'his', 'hers', 'they', 'them', 'their'
]);
// Not "sinä" (you, more often than "in that") nor "tänä" (tänä päivänä)
const DEMONSTRATIVE = new Set([
  'se', 'sen', 'sitä', 'siitä', 'siihen', 'siinä', 'sillä', 'sille', 'siltä',
  'ne', 'niiden', 'niitten', 'niitä', 'niistä', 'niihin', 'niissä', 'niillä', 'niille', 'niiltä',
  'tämä', 'tämän', 'tätä', 'tästä', 'tähän', 'tässä', 'tällä', 'tälle', 'tältä',
  'nämä', 'näiden', 'näitä', 'näistä', 'näihin', 'näissä', 'näillä', 'näille', 'näiltä',
  'tuo', 'tuon', 'tuota', 'tuosta', 'tuohon', 'tuossa', 'tuolla', 'tuolle', 'tuolta',
  'nuo', 'noiden', 'noita', 'noista', 'noihin', 'noissa', 'noilla', 'noille', 'noilta',
  'it', 'this', 'that', 'these', 'those'
]);
// A word of the text or of the book after a demonstrative: the question is about that, not about the previous turn
const TEXT_PLACE = /^(?:kohd|kohta|luku|luvu|valin|sana|teksti|käsikirjoit|kirja|tarin|tiivistelm|runko|rungo|askel|chapter|passage|text|book|story|word)/;
// An opening that continues the previous question (Entä Pekka? Ja hänen veljensä? Mutta miksi?)
const ELLIPTIC = new Set(['entä', 'entäs', 'entäpä', 'ja', 'mutta', 'eli', 'siis', 'no', 'and', 'but', 'so']);
// A word of the third person's possessive: its owner was named before. -nsa/-nsä (veljensä, ikänsä, vaimonsa) and the
// -Vn form after a local case or the essive (vaimolleen, veljellään, talostaan, kotonaan, mukanaan). A bare illative
// (taloon, saareen) is not one, and a stem of three letters keeps out tänään (P9 follow-up review, C-06)
const POSSESSIVE = /^\p{L}{3,}(?:nsa|nsä|(?:ll|lt|ss|st)(?:aan|ään)|(?:ll|ks)een|n(?:aan|ään))$/u;
// A request for more of the previous answer (Kerro lisää. Selitä tarkemmin.): the words that ask for more, in a question
// of at most three words; with a selection "lisää" is the verb (Lisää tähän kuvausta.), so only without one (A-06)
const MORE = new Set(['lisää', 'tarkemmin', 'enemmän', 'more']);

/**
 * Does a question lean on the previous turn? A personal pronoun (hän, he in their cases), a demonstrative standing alone
 * (se, tämä: not "tätä kohtaa"), a word with the third person's possessive (Entä hänen veljensä? Kuinka vanha vaimonsa
 * on? Mitä vaimolleen tapahtui?), an opening that continues the previous question (Entä …? Ja …? Mutta …?), a short
 * request for more (Kerro lisää.), or a question of one or two words with no name in it (Miksi? Kuinka vanha?). With a selection a demonstrative points at it (Lyhennä tätä.), so only
 * the other signs count. Its words are read, not its meaning: the rule of the system text says how the model weighs
 * the previous turn against the question's own words and the selection.
 * @param {string} question
 * @param {{ selection?: boolean }} [options] selection: the question goes with a selection
 */
function followsUp(question, options = {}) {
  const tokens = tokensOf(question);
  if (tokens.length === 0) return false;
  const words = tokens.map(token => token.word);
  const selected = isRecord(options) && options.selection === true;
  if (ELLIPTIC.has(words[0])) return true;
  if (!selected && words.length <= 3 && words.some(word => MORE.has(word))) return true;
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    if (PERSONAL.has(word) || POSSESSIVE.test(word)) return true;
    if (DEMONSTRATIVE.has(word) && !selected) {
      // "tätä kohtaa", "tässä luvussa", "tälle kohtaukselle": the text, unless a sentence ends between the two
      const next = tokens[i].ends ? '' : (words[i + 1] || '');
      if (!(next && (TEXT_PLACE.test(next) || isTextNoun(next)))) return true;
    }
  }
  // Miksi? Kuinka vanha? A capital after the first word is a name, and the question is about it
  const named = tokens.slice(1).some(token => token.as.charAt(0) !== token.as.charAt(0).toLocaleLowerCase('fi'));
  return tokens.length <= 2 && /\?\s*$/.test(textOf(question).trim()) && !named;
}

/** The previous turn as the block that stands next to a follow-up question: its question and the start of its answer. */
function previousTurnBlock(pair) {
  if (!pair || !pair.question || !pair.answer) return '';
  const question = cutAt(oneLine(pair.question.text), ASSISTANT.PREVIOUS_QUESTION_CHARS);
  const answer = cutAt(oneLine(plainAnswer(pair.answer.text)), ASSISTANT.PREVIOUS_ANSWER_CHARS);
  if (!question || !answer) return '';
  return `<edellinen_vuoro>\nKysymys: ${question}\nVastaus: ${answer}\n</edellinen_vuoro>`;
}

/**
 * The earlier turns of the conversation for the next request, within budgetChars characters. The newest answered
 * questions are sent as they are, as alternating turns (user, assistant); when the rest do not fit, the oldest are
 * folded into one short recap line (their questions only), which goes in front of the new question
 * (assistantRequest). A failed answer and its question are left out, and so is a pair that `options.leaveOut` names a
 * reason for (protectedPairs: a chapter marked "Ei tekoälylle"); such a pair is not in the recap either.
 * When `options.question` leans on the previous turn (followsUp), the newest pair that goes is quoted once more in
 * `previous`, which assistantRequest puts right before the question: in the last user turn the open chapter's text
 * stood nearest to the question, and the person speaking there won over the previous turn (the P9 follow-up).
 * @param {object} [options] { leaveOut?: (pair) => string|null, question?: string, selection?: boolean } selection: the
 *   question goes with a selection (followsUp)
 * @returns {{ messages: Array<{role, content}>, recap: string, previous: string, folded: number, kept: number,
 *   keptFrom: number|null, chars: number, leftOut: Array<{ index: number, answerId: string, title: string }> }}
 *   folded: how many questions the recap stands for; keptFrom: the index in `turns` of the first turn sent whole (null
 *   when none is); chars: the characters of the messages, the recap block and the previous turn's block; leftOut: the
 *   pairs that do not go, with the chapter they belong to
 */
function historyForRequest(turns, budgetChars, options = {}) {
  const leaveOut = isRecord(options) && typeof options.leaveOut === 'function' ? options.leaveOut : null;
  const question = isRecord(options) ? textOf(options.question) : '';
  const leftOut = [];
  const pairs = answeredPairs(turns).filter((pair) => {
    const title = leaveOut ? leaveOut(pair) : null;
    if (!title) return true;
    leftOut.push({ index: pair.index, answerId: pair.answer.id, title });
    return false;
  });
  const budget = Math.max(0, Math.floor(Number(budgetChars) || 0));
  const size = (pair) => pair.question.text.length + pair.answer.text.length;
  const total = pairs.reduce((sum, pair) => sum + size(pair), 0);

  let kept = pairs;
  if (total > budget) {
    // Room for the recap first; then the newest pairs that fit, without a gap
    const room = Math.max(0, budget - recapBlock('x'.repeat(ASSISTANT.RECAP_MAX_CHARS)).length);
    kept = [];
    let used = 0;
    for (let j = pairs.length - 1; j >= 0; j -= 1) {
      if (used + size(pairs[j]) > room) break;
      kept.unshift(pairs[j]);
      used += size(pairs[j]);
    }
  }
  const foldedPairs = pairs.slice(0, pairs.length - kept.length);
  const recap = foldedPairs.length > 0 ? recapLine(foldedPairs.map(pair => pair.question.text)) : '';
  const messages = kept.flatMap(pair => [
    { role: 'user', content: pair.question.text },
    { role: 'assistant', content: pair.answer.text }
  ]);
  // The newest pair that goes, also when it was folded (it is short here), next to a question that leans on it
  const leans = pairs.length > 0 && question.trim() !== '' && followsUp(question, { selection: isRecord(options) && options.selection === true });
  const previous = leans ? previousTurnBlock(pairs[pairs.length - 1]) : '';
  const chars = messages.reduce((sum, message) => sum + message.content.length, 0)
    + (recap ? recapBlock(recap).length + 2 : 0) + (previous ? previous.length + 2 : 0);
  return { messages, recap, previous, folded: foldedPairs.length, kept: kept.length, keptFrom: kept.length > 0 ? kept[0].index : null, chars, leftOut };
}

const recapBlock = (recap) => `<aiempi_keskustelu>\n${recap}\n</aiempi_keskustelu>`;

/** How much of the prompt's room the earlier turns may take: budget is aiClient.budgetFor's answer. */
function historyBudget(budget) {
  const chars = isRecord(budget) && Number.isFinite(budget.promptBudgetChars) ? budget.promptBudgetChars : 0;
  return Math.max(0, Math.min(ASSISTANT.HISTORY_MAX_CHARS, Math.floor(chars * 0.9 * ASSISTANT.HISTORY_SHARE)));
}

// ---------------------------------------------------------------------------
// Which role answers
// ---------------------------------------------------------------------------

// How a question is read (contract section 5 P9: `prose` only when the author asks for text to insert). The first words
// decide. Fix round 1 of the stage (C-01, A-03): a piece of text is named by a word that begins with it or ends a
// compound with it, and only in a case that can be the thing asked for (not "kohtauksessa"); a name of the book is not
// a verb (Anna is not antaa, as in stage P6); "haluan kirjoittaa" is the author's own plan; a talk word right after the
// verb (Korjaa minua, Jatka keskustelua) and a question asked after the request (… Miksi?) make it talk.

// Imperatives that write or rewrite text, and their polite question forms
const TEXT_VERBS = new Set([
  'kirjoita', 'kirjoittaisitko', 'kirjoitatko', 'kirjoittakaa', 'uudelleenkirjoita',
  'jatka', 'jatkaisitko', 'jatkatko',
  'muotoile', 'muotoilisitko', 'muotoiletko',
  'lyhennä', 'lyhentäisitkö', 'lyhennätkö',
  'laajenna', 'laajentaisitko', 'laajennatko',
  'muokkaa', 'muokkaisitko', 'muokkaatko',
  'korjaa', 'korjaisitko', 'korjaatko',
  'paranna', 'parantaisitko', 'hio', 'hioisitko', 'selkeytä', 'selkeyttäisitkö', 'sujuvoita',
  'write', 'continue', 'rewrite', 'rephrase', 'shorten', 'expand', 'draft'
]);
// After a polite opening (voisitko, voitko …) the verb stands in its first infinitive
const TEXT_INFINITIVES = new Set(['kirjoittaa', 'jatkaa', 'muotoilla', 'lyhentää', 'laajentaa', 'muokata', 'korjata', 'parantaa', 'hioa', 'selkeyttää', 'sujuvoittaa']);
const POLITE = new Set(['voisitko', 'voitko', 'voisitteko', 'osaisitko', 'osaatko', 'viitsisitkö', 'viitsitkö', 'pyydän', 'could', 'can', 'would', 'please']);
// These ask for text only when one of the next words names a piece of text (Ehdota kolme avausvirkettä)
const TEXT_ASKING = new Set(['ehdota', 'ehdottaisitko', 'keksi', 'keksisitkö', 'anna', 'suggest', 'propose', 'give']);
const TEXT_ASKING_INFINITIVES = new Set(['ehdottaa', 'keksiä', 'antaa']);
// Tee asks for text when it names a piece of text in any case (Tee tästä kappaleesta lyhyempi) or a comparison
const MAKE = new Set(['tee', 'tekisitkö', 'teetkö']);
const MAKE_INFINITIVES = new Set(['tehdä']);
const COMPARATIVE = /(mpi|mmaksi|mman|mpaa)$/;
// I want, I need, could I have: text when a piece of text is what is wanted (Tarvitsen lopetusvirkkeen), the author's
// own plan when a verb follows (Haluan kirjoittaa riidan itse), text again after "että" and a verb of the assistant
const WANTS = new Set(['haluan', 'haluaisin', 'tarvitsen', 'tarvitsisin', 'saisinko', 'saanko', 'toivoisin', 'toivon', 'kaipaan', 'kaipaisin']);
const OWN_PLAN = new Set([
  ...TEXT_INFINITIVES, ...TEXT_ASKING_INFINITIVES, ...MAKE_INFINITIVES,
  'aloittaa', 'lisätä', 'tietää', 'ymmärtää', 'miettiä', 'pohtia', 'kysyä', 'muuttaa', 'poistaa', 'lukea', 'kuulla', 'nähdä',
  'keskustella', 'puhua', 'vaihtaa', 'käyttää', 'säilyttää', 'jättää', 'siirtää', 'palata'
]);
const YOU_WRITE = new Set(['kirjoitat', 'jatkat', 'muotoilet', 'lyhennät', 'laajennat', 'muokkaat', 'korjaat', 'keksit', 'ehdotat', 'teet', 'parannat', 'hiot']);

// A piece of text: a word that begins with one of these, or a compound that ends with one of the first (avausvirkettä,
// loppukappale). "jatkoi" is a verb, "virkeä" an adjective.
const TEXT_NOUN = /^(?:virke(?:$|tt)|virkk|lause|kappale|repliik|vuorosan|avaus|avauks|aloitus|aloituks|lopetus|lopetuks|kohtaus|kohtauks|jatko(?!i)|sanamuo|muotoilu|versio|otsikko|otsiko|teksti|dialogi|sentence|line|paragraph|dialogue|opening|ending|scene|wording|title)/;
const TEXT_NOUN_END = /.(?:virke(?:$|tt)|virkk|lause|kappale|repliik|vuorosan|kohtaus|kohtauks)/;
const isTextNoun = (word) => TEXT_NOUN.test(word) || TEXT_NOUN_END.test(word);
// A place, not the thing asked for: "Anna avasi oven kohtauksessa kolme"
const LOCAL_CASE = /(ssa|ssä|sta|stä|lla|llä|lta|ltä|lle)$/;
// ... unless what is asked for first is talk about the text (Anna palaute tästä kohtauksesta)
const TALK_NOUNS = /^(palaut|arvi|neuv|mielipi|vinkk|komment|selity|selitä|ide(a|oi)|syy|syit|perust|lista|luettel|yhteenve|tiivistelm|analyy|aikajan|kysymy|vastau|tulkin|näkemy|feedback|advice|opinion|idea|comment|summary|list|analysis)/;
// Right after a verb that writes, these make it talk: Korjaa minua, Jatka keskustelua, Muokkaa ajatusta
const TALK_OBJECT = /^(?:minua$|minut$|meitä$|meidät$|keskustel|ajatu|käsity|pohdin|vastau|selity|kysymy|lista|luettel|yhteenve|tiivistelm|analyy|aikajan|arvi|palaut|mielipi|muistiinpan|suunnitelm|juon|summary|list|analysis)/;
// A question asked after the request (… Mikä se oli?) makes an ambiguous opening talk
const QUESTION_WORDS = new Set([
  'mikä', 'mitä', 'miksi', 'kuka', 'ketkä', 'kenen', 'kenelle', 'keneltä', 'ketä', 'keistä', 'missä', 'mistä', 'mihin', 'milloin',
  'miten', 'kuinka', 'kumpi', 'kumman', 'mitkä', 'millainen', 'millaisen', 'millaista', 'minkä', 'mikset', 'onko', 'oliko', 'eikö',
  'eivätkö', 'ovatko', 'voiko', 'pitäisikö', 'kannattaako', 'sopiiko', 'toimiiko',
  'why', 'what', 'who', 'where', 'when', 'how', 'which'
]);
const TAG_QUESTION = /,\s*(?:eikö|eikös|vai mitä|vai)\s*\?\s*$/iu;

const bare = (token) => token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
// The words of a question in lower case, each with the word as written and whether a sentence or a clause ends after it
function tokensOf(question) {
  return oneLine(question).split(' ')
    .map(token => ({ as: bare(token), ends: /[.!?:;][”"»’)\]]*$/u.test(token) }))
    .filter(token => token.as !== '')
    .map(token => ({ ...token, word: token.as.toLocaleLowerCase('fi') }));
}

// The lower-case words of the book's names (Tarinakansio, the character list): only words written with a capital
function nameWordsOf(names) {
  const words = new Set();
  for (const name of Array.isArray(names) ? names : []) {
    for (const word of textOf(name).split(/[\s-]+/)) {
      const plain = bare(word);
      if (plain && plain.charAt(0) !== plain.charAt(0).toLocaleLowerCase('fi')) words.add(plain.toLocaleLowerCase('fi'));
    }
  }
  return words;
}

/** The names of a project that the first word of a question may be (lemmaCache.js projectTerms). */
function questionNames(project) {
  return projectTerms(project);
}

// Where the request's verb stands: after a polite opening (Voisitko, Voisitko sinä …) the second or third word
function openingOf(words) {
  if (POLITE.has(words[0]) && words.length > 1) {
    return { at: words[1] === 'sinä' || words[1] === 'you' || words[1] === 'että' ? 2 : 1, polite: true };
  }
  return { at: 0, polite: false };
}

/**
 * Does the author ask for text to put into the manuscript? Read from the first words of the question: an imperative
 * that writes (Kirjoita, Jatka, Muotoile, Lyhennä …), the same after a polite opening (Voisitko kirjoittaa …), or
 * Ehdota, Keksi, Anna, Tee or a wish (Haluaisin, Tarvitsen, Saisinko) with a piece of text among the next words
 * (Ehdota kolme avausvirkettä). A question (Kuka, Mitä, Onko …) is talk.
 * @param {string} question
 * @param {{ names?: string[] }} [options] names: the book's names (questionNames); a first word that is one of them
 *   is the name, not a verb
 */
function asksForText(question, options = {}) {
  const tokens = tokensOf(question);
  if (tokens.length === 0) return false;
  const words = tokens.map(token => token.word);
  const names = nameWordsOf(isRecord(options) ? options.names : null);
  const { at, polite } = openingOf(words);
  const verb = words[at] || '';
  // Anna Virta of the book is not the verb antaa: written with its capital, the word is the name (a word in lower case
  // is never a name: stage P6)
  const first = tokens[0].as.charAt(0);
  if (at === 0 && names.has(verb) && first !== first.toLocaleLowerCase('fi')) return false;
  const next = words.slice(at + 1, at + 7);
  const asked = textOf(question).trim();
  const laterQuestion = () => TAG_QUESTION.test(asked) || (/\?\s*$/.test(asked)
    && tokens.some((token, index) => index > at && tokens[index - 1].ends && QUESTION_WORDS.has(token.word)));

  if (TEXT_VERBS.has(verb) || (polite && TEXT_INFINITIVES.has(verb))) {
    return !(next.length > 0 && TALK_OBJECT.test(next[0]));
  }
  if (TEXT_ASKING.has(verb) || (polite && TEXT_ASKING_INFINITIVES.has(verb))) {
    if (laterQuestion()) return false;
    for (const word of next) {
      if (TALK_NOUNS.test(word)) return false;
      if (isTextNoun(word) && !LOCAL_CASE.test(word)) return true;
    }
    return false;
  }
  if (MAKE.has(verb) || (polite && MAKE_INFINITIVES.has(verb))) {
    if (laterQuestion()) return false;
    for (const word of next) {
      if (TALK_NOUNS.test(word)) return false;
      if (isTextNoun(word) || COMPARATIVE.test(word)) return true;
    }
    return false;
  }
  if (at === 0 && WANTS.has(verb)) {
    if (laterQuestion()) return false;
    for (let i = 0; i < next.length; i += 1) {
      const word = next[i];
      if (word === 'että') return YOU_WRITE.has(next[i + 1] || '');
      if (OWN_PLAN.has(word) || TALK_NOUNS.test(word)) return false;
      if (isTextNoun(word) && !LOCAL_CASE.test(word)) return true;
    }
    return false;
  }
  return false;
}

// A request for text that changes a passage which is already in the text (fix round 2 of stage P10, A-05): it opens
// with a verb that rewrites (Muotoile, Lyhennä, Korjaa …), with Kirjoita … uudelleen, with Ehdota or Anna and a wording
// (Ehdota parempi muotoilu …), or with Tee and a comparison (Tee virkkeestä … iskevämpi). Kirjoita alone and Jatka write
// new text. A request for more than one version (kolme vaihtoehtoa, kahdella tavalla) is not one change.
const CHANGE_VERBS = new Set([
  'muotoile', 'muotoilisitko', 'muotoiletko',
  'lyhennä', 'lyhentäisitkö', 'lyhennätkö',
  'laajenna', 'laajentaisitko', 'laajennatko',
  'muokkaa', 'muokkaisitko', 'muokkaatko',
  'korjaa', 'korjaisitko', 'korjaatko',
  'paranna', 'parantaisitko', 'hio', 'hioisitko', 'selkeytä', 'selkeyttäisitkö', 'sujuvoita', 'uudelleenkirjoita',
  'rewrite', 'rephrase', 'shorten', 'expand'
]);
const CHANGE_INFINITIVES = new Set(['muotoilla', 'lyhentää', 'laajentaa', 'muokata', 'korjata', 'parantaa', 'hioa', 'selkeyttää', 'sujuvoittaa']);
const WRITE_AGAIN_VERBS = new Set(['kirjoita', 'kirjoittaisitko', 'kirjoitatko', 'kirjoittakaa', 'write']);
const AGAIN = new Set(['uudelleen', 'uudestaan', 'again']);
const WORDING = /^(?:muotoilu|sanamuo)/;
const MANY = /^(?:kaksi|kahd|kaht|kolm|nelj|viis|viid|kuus|kuud|pari$|parin|parilla|muutam|useamp|useamm|useit|usea$|two|three|four|five|several|multiple|[2-9]$)/;

// A passage the author quotes: between ” ”, “ ”, " ", « » or » « on one line
const QUOTED = /[”“"«»]([^”“"«»\n]+)[”“"«»]/gu;

/** The passages a question quotes, in order, each once (at least two letters). */
function quotedPassages(question) {
  const passages = [];
  for (const match of textOf(question).matchAll(QUOTED)) {
    const inner = match[1].trim();
    if ((inner.match(/\p{L}/gu) || []).length >= 2 && !passages.includes(inner)) passages.push(inner);
  }
  return passages;
}

/**
 * Does a request for text ask to change a passage that is already there (fix round 2 of stage P10, A-05)? Read from
 * the words outside the question's quotes. Always false when asksForText is: this only narrows what the role says.
 * @param {string} question
 * @param {{ names?: string[] }} [options] as asksForText
 */
function asksToChange(question, options = {}) {
  if (!asksForText(question, options)) return false;
  const words = tokensOf(textOf(question).replace(QUOTED, ' ')).map(token => token.word);
  if (words.length === 0) return false;
  const { at, polite } = openingOf(words);
  const verb = words[at] || '';
  const next = words.slice(at + 1, at + 7);
  if (next.some(word => MANY.test(word))) return false;
  if (CHANGE_VERBS.has(verb) || (polite && CHANGE_INFINITIVES.has(verb))) return true;
  if (WRITE_AGAIN_VERBS.has(verb) || (polite && verb === 'kirjoittaa')) return next.some(word => AGAIN.has(word));
  if (TEXT_ASKING.has(verb) || (polite && TEXT_ASKING_INFINITIVES.has(verb))) return next.some(word => WORDING.test(word));
  if (MAKE.has(verb) || (polite && MAKE_INFINITIVES.has(verb))) return next.some(word => COMPARATIVE.test(word));
  return false;
}

/** The role of a question: `prose` when the author asks for text to insert, never in Kysyvä tila; else `analysis`. */
function requestRole(question, options = {}) {
  if (isRecord(options) && options.asking === true) return 'analysis';
  return asksForText(question, options) ? 'prose' : 'analysis';
}

// The author's choice under the field (ruling D-1 of stage P9): 'analysis' (Kysymys) or 'prose' (Tekstipyyntö), or null
const isChoice = (value) => value === 'analysis' || value === 'prose';

/**
 * The role a question is sent with (ruling D-1 of stage P9): in Kysyvä tila always talk; else the author's choice for
 * the question being typed, when one was made; else what the question's words are read as (requestRole).
 * @param {{ question?: string, asking?: boolean, names?: string[], choice?: 'analysis'|'prose'|null }} options
 */
function chosenRole({ question = '', asking = false, names = [], choice = null } = {}) {
  if (asking === true) return 'analysis';
  if (isChoice(choice)) return choice;
  return requestRole(question, { names });
}

/**
 * The author's choice after the field changed: it holds for the question being typed and goes when the field is empty
 * again (the question was sent, or the author cleared it), so the next question starts from the inference.
 */
function choiceAfter(choice, input) {
  return isChoice(choice) && textOf(input).trim() !== '' ? choice : null;
}

/**
 * The choice under the field as the panel draws it: null when nothing is typed or in Kysyvä tila (every question is talk
 * there); else the role that goes, whether it is the author's own choice, and the line that says so.
 * @returns {{ role: 'analysis'|'prose', own: boolean, note: string } | null}
 */
function questionReading({ question = '', asking = false, names = [], choice = null } = {}) {
  if (asking === true || textOf(question).trim() === '') return null;
  const own = isChoice(choice);
  return {
    role: chosenRole({ question, asking, names, choice }),
    own,
    note: own ? ASSISTANT_TEXT.choiceOwn : ASSISTANT_TEXT.choiceInferred
  };
}

// ---------------------------------------------------------------------------
// The request
// ---------------------------------------------------------------------------

/**
 * The rules of the system text for one question (after the profile's role and the language rule). `toolRules`: the
 * lines of Liminal Engine's tools when they go with the question (assistantTools.js toolRules; stage P10). They take the
 * place of the material rule, whose "no answer in the material: say so" kept the model from reading (fix round 1 of
 * P10, A-01); `toolTextRule` (assistantTools.js toolTextRule) takes the place of the text rule of a request for text
 * that may propose a change. Without them the rules are what they were before the tools.
 */
function assistantRules({ asking = false, role = 'analysis', hasSelection = false, blocked = false, chapterLabel = '', recap = false, toolRules = [], toolTextRule = null } = {}) {
  const writes = role === 'prose' && !asking;
  const tools = Array.isArray(toolRules) ? toolRules.filter(rule => typeof rule === 'string' && rule !== '') : [];
  const rules = [...(tools.length > 0 ? tools : [RULES.material]), writes ? RULES.blocksEarlier : RULES.blocks, RULES.conversation, RULES.brevity, RULES.plain];
  if (recap) rules.push(RULES.recap);
  if (blocked) rules.push(RULES.blockedChapter);
  else if (chapterLabel) rules.push(RULES.openChapter(chapterLabel));
  if (hasSelection && !blocked) rules.push(asking ? RULES.selectionAsking : RULES.selection);
  if (asking) rules.push(ASKING_RULE);
  else if (role === 'prose') rules.push(tools.length > 0 && typeof toolTextRule === 'string' && toolTextRule !== '' ? toolTextRule : RULES.text);
  return rules;
}

/**
 * 'luku 3: ”Paluu”' for the rule that names the open chapter. `chapters`: the rows of chapterTimes.chapterNumbers (a
 * chapter under another is 'luku 2.1'), or chapters in reading order, numbered by their place (as before).
 */
function openChapterLabel(chapters, chapterId) {
  const list = Array.isArray(chapters) ? chapters : [];
  const index = list.findIndex(item => item && item.id === chapterId);
  if (index === -1) return '';
  const item = list[index];
  const row = isRecord(item.chapter) && isChapterNumber(item.number);
  const number = row ? item.number : index + 1;
  const title = oneLine((row ? item.chapter : item).title);
  return title ? `luku ${number}: ”${title}”` : `luku ${number}`;
}

/**
 * The task of the context builder's `assistant` profile. The question is its instruction (sent in <kysymys>); the
 * selection, when there is one and the chapter is not marked "Ei tekoälylle", is its payload (<valinta>); the earlier
 * turns' size is its overhead, so the context leaves them room.
 */
function assistantTask({ question = '', asking = false, role = 'analysis', hasSelection = false, blocked = false, chapterLabel = '', recap = '', overheadChars = 0, toolRules = [], toolTextRule = null } = {}) {
  const selected = hasSelection && !blocked;
  return {
    id: 'assistant',
    rules: assistantRules({ asking, role, hasSelection: selected, blocked, chapterLabel, recap: !!recap, toolRules, toolTextRule }),
    // Talk is about the whole book; text is written knowing only the chapters before (fix round 1, C-04)
    summariesAll: !(role === 'prose' && !asking),
    instruction: textOf(question).trim(),
    instructionLabel: 'kysymys',
    payloadTag: selected ? 'valinta' : null,
    payloadLabel: 'valinta',
    answerTokens: ASSISTANT.ANSWER_TOKENS[role === 'prose' ? 'prose' : 'analysis'],
    overheadChars: Math.max(0, Math.floor(Number(overheadChars) || 0))
  };
}

// The question's block, which the context builder puts last (the assistant profile's instructionTag)
const QUESTION_TAG = 'kysymys';

/**
 * The request as it is sent: the built system text, the earlier turns, and the new question with its context as the
 * last user turn; the recap of the folded turns stands at that turn's start, and the previous turn's block (a question
 * that leans on it: historyForRequest `previous`) right before the question, so that nothing of the chapter's text
 * stands between the two. Null when the build has nothing to send.
 */
function assistantRequest(built, history) {
  if (!built || !Array.isArray(built.messages) || built.messages.length === 0 || built.blocked) return null;
  const last = built.messages[built.messages.length - 1];
  const past = history && Array.isArray(history.messages) ? history.messages : [];
  const recap = history && history.recap ? recapBlock(history.recap) + '\n\n' : '';
  let content = textOf(last.content);
  const previous = history && typeof history.previous === 'string' ? history.previous : '';
  if (previous) {
    const asked = Array.isArray(built.parts) ? built.parts.find(part => part && part.id === 'instruction') : null;
    const tail = asked ? `<${QUESTION_TAG}>\n${textOf(asked.text)}\n</${QUESTION_TAG}>` : null;
    const at = tail && content.endsWith(tail) ? content.length - tail.length : content.lastIndexOf(`<${QUESTION_TAG}>\n`);
    content = at >= 0 ? `${content.slice(0, at)}${previous}\n\n${content.slice(at)}` : `${content}\n\n${previous}`;
  }
  return {
    system: textOf(built.system),
    messages: [...past.map(message => ({ role: message.role, content: message.content })), { role: 'user', content: recap + content }]
  };
}

// ---------------------------------------------------------------------------
// The answer
// ---------------------------------------------------------------------------

// The reason of a failure, without the lead-ins of the request layer and the write flow
function reasonOf(error) {
  return failureReason(textOf(error && error.message ? error.message : error)
    .replace(/^Tekoälypyyntö epäonnistui:\s*/, '')
    .replace(/^Ei ehdotusta:\s*/, ''));
}

/**
 * The answer turn's fields from what aiClient.request resolved with. `streamed` is the text that arrived, for a stop
 * whose result carries none. A stop, "Tekoäly pois" and the "Ei tekoälylle" wire guard are said as they are; any
 * other failure reads 'Vastaus epäonnistui: <syy>.'.
 */
function answerFromResult(result, streamed = '') {
  const res = isRecord(result) ? result : { ok: false };
  // The answer as the panel shows it: what is copied and put into the text is what was read (A-04)
  const text = plainAnswer(textOf(res.text) || textOf(streamed));
  const base = { model: textOf(res.model), ms: Number.isFinite(res.ms) ? res.ms : null, logMeta: isRecord(res.logMeta) ? res.logMeta : null };
  if (res.cancelled) {
    return text.trim()
      ? { ...base, status: 'stopped', text, note: ASSISTANT_TEXT.stoppedNote, error: null }
      : { ...base, status: 'stopped', text: '', note: null, error: ASSISTANT_TEXT.stoppedEmpty };
  }
  if (res.ok === false) {
    const asIs = asIsNotice(res.error);
    return { ...base, status: 'error', text: '', note: null, error: asIs ? asIs.text : ASSISTANT_TEXT.failed(reasonOf(res.error)) };
  }
  if (res.stopReason === 'refusal') return { ...base, status: 'error', text: '', note: null, error: ASSISTANT_TEXT.failed(ASSISTANT_TEXT.refused) };
  if (!text.trim()) return { ...base, status: 'error', text: '', note: null, error: ASSISTANT_TEXT.failed(ASSISTANT_TEXT.emptyAnswer) };
  if (res.stopReason === 'max_tokens') return { ...base, status: 'cut', text, note: ASSISTANT_TEXT.cutNote, error: null };
  return { ...base, status: 'done', text, note: null, error: null };
}

/** The selection a question was about, as it is stored with the question (null without one). */
function questionTarget(chapterId, selection, epoch) {
  if (!isRecord(selection) || typeof selection.text !== 'string' || selection.text.trim() === '') return null;
  if (!Number.isInteger(selection.start) || !Number.isInteger(selection.end)) return null;
  return { chapterId, text: selection.text, start: selection.start, end: selection.end, epoch };
}

/**
 * What Lisää luonnoksena puts into the text: the answer, and for an answer that stopped short (cut by its limit or
 * stopped) only up to its last whole sentence, as the write flow does (quickEdit.js insertDraft trims it the same way
 * and marks the block; fix round 1, C-03 and A-05).
 * @returns {{ text: string, stop: 'cut'|'stopped'|null }} text '' when not even one sentence is whole
 */
function draftOf(answer) {
  const turn = isRecord(answer) ? answer : {};
  const value = textOf(turn.text);
  const stop = turn.status === 'cut' || turn.status === 'stopped' ? turn.status : null;
  return { text: stop ? trimToSentence(value) : value, stop };
}

/**
 * Which of an answer's actions are offered and why one waits. Lisää luonnoksena is offered for an answer that has text
 * and was not given in Kysyvä tila; Ehdota valintaan when its question was about a selection, and it can be used only
 * for an answer to a request for text (fix round 1, A-02: a comment is not put over the author's words); Kopioi for
 * every answer that has text. A null action is not offered; `reason` null means it can be used; `title` is the
 * button's tooltip.
 * @param {object} answer the answer turn
 * @param {object|null} question the question it answers
 * @param {{ chapterId, epoch, view: 'editor'|'cards'|'none', blocked: boolean, draftWaits: boolean, text: string,
 *   titleOf?: (chapterId) => string, relocate: (text, target) => ({from, to}|null) }} here the open chapter now
 * @returns {{ draft: {reason, title}|null, suggest: {reason, title}|null, copy: {reason, title}|null }}
 */
function answerActions(answer, question, here) {
  const none = { draft: null, suggest: null, copy: null };
  if (!isRecord(answer) || answer.role !== 'assistant' || !textOf(answer.text).trim()) return none;
  if (answer.status === 'streaming' || answer.status === 'error') return none;
  const copy = { reason: null, title: ASSISTANT_TEXT.copyTip };
  // An answer that proposed its change with Liminal Engine's tool (stage P10, ehdota_muutos) already stands in the text
  // as suggestions: its words say what was proposed, and they are not put into the text a second time
  if (answer.asking === true || Number(answer.suggested) > 0) return { ...none, copy };
  const now = isRecord(here) ? here : {};
  const writes = answer.requestRole === 'prose';
  const editorReason = now.view === 'cards' ? ACTION_REASONS.cards : now.view !== 'editor' || !now.chapterId ? ACTION_REASONS.noChapter : null;

  const draftText = draftOf(answer);
  const draft = {
    reason: editorReason || (now.blocked ? ACTION_REASONS.blocked : null) || (now.draftWaits ? ACTION_REASONS.draftWaits : null)
      || (draftText.stop && !draftText.text.trim() ? ACTION_REASONS.noWholeSentence : null),
    title: draftText.stop ? ASSISTANT_TEXT.draftTipCut : writes ? ASSISTANT_TEXT.draftTip : ASSISTANT_TEXT.draftTipTalk
  };

  const target = question && isRecord(question.target) ? question.target : null;
  let suggest = null;
  if (target) {
    let reason = null;
    if (answer.status === 'cut') reason = ACTION_REASONS.cut;
    else if (answer.status === 'stopped') reason = ACTION_REASONS.stopped;
    else if (!writes) reason = ACTION_REASONS.notText;
    else if (target.epoch !== now.epoch) reason = ACTION_REASONS.otherProject;
    else if (target.chapterId !== now.chapterId) reason = ACTION_REASONS.otherChapter(typeof now.titleOf === 'function' ? now.titleOf(target.chapterId) : '');
    else if (editorReason) reason = editorReason;
    else if (now.blocked) reason = ACTION_REASONS.blocked;
    else if (typeof now.relocate === 'function' && !now.relocate(textOf(now.text), target)) reason = ACTION_REASONS.changed;
    suggest = { reason, title: ASSISTANT_TEXT.suggestTip };
  }
  return { draft, suggest, copy };
}

// ---------------------------------------------------------------------------
// Sending a question (the panel's send: fix round 1 of the stage, C-06)
// ---------------------------------------------------------------------------

/**
 * A question as it is asked: its text, its role and answer budget, the selection it is about, and its two turns (the
 * answer streams into the second). Null when the field holds nothing to send.
 * @param {{ input: string, asking?: boolean, names?: string[], choice?: 'analysis'|'prose'|null, chapterId: string,
 *   epoch?: number, selection?: {text, start, end}|null, blocked?: boolean, now?: number }} options selection: the
 *   manuscript's selection, which is not the question's in a chapter marked "Ei tekoälylle" (blocked); choice: the
 *   author's choice under the field (chosenRole)
 */
function startQuestion({ input = '', asking = false, names = [], choice = null, chapterId = null, epoch = null, selection = null, blocked = false, now = Date.now() } = {}) {
  const question = textOf(input).trim();
  if (!question) return null;
  const role = chosenRole({ question, asking, names, choice });
  const target = !blocked && selection ? questionTarget(chapterId, selection, epoch) : null;
  return {
    question,
    role,
    tokens: ASSISTANT.ANSWER_TOKENS[role],
    target,
    questionTurn: createTurn('user', question, now, { target, chapterId }),
    answerTurn: createTurn('assistant', '', now, { status: 'streaming', requestRole: role, asking: asking === true })
  };
}

/**
 * The asked chapter's text now: the editor's while that chapter is still open, else the stored one (the author may
 * open another chapter while the base forms are asked).
 */
function chapterTextNow({ project, chapterId, openChapterId, editorValue }) {
  if (chapterId != null && openChapterId === chapterId && typeof editorValue === 'string') return editorValue;
  const stored = chaptersInOrder(project).find(item => item.id === chapterId);
  return stored && typeof stored.content === 'string' ? stored.content : '';
}

/**
 * The request of a started question, built when it is sent: the chapter may have been marked "Ei tekoälylle"
 * meanwhile (then nothing of it goes, the selection neither), the selection is read where it stands now, the earlier
 * turns go within their budget and without a pair of a protected chapter (protectedPairs), and the context comes from
 * the `assistant` task profile through `build` (the context session's build).
 * @param {object} options
 * @param {object} options.start startQuestion's result
 * @param {boolean} [options.asking]
 * @param {object} options.project the project now
 * @param {string} options.chapterId
 * @param {string} options.text the chapter's text now (chapterTextNow)
 * @param {number|null} [options.cursor] the caret, while the chapter is open
 * @param {Array} options.past the turns before this question
 * @param {number} options.historyChars historyBudget's answer for the role's model
 * @param {(args: object) => object} options.build getContextSession().build
 * @param {string[]} [options.exclude] @param {string[]} [options.include] the row's Muuta choices
 * @param {Function} [options.leaveOut] which earlier pairs do not go (createPairGuard()(project); protectedPairs by default)
 * @param {{ rules: string[], textRule?: string|null, reserve: number }|null} [options.tools] Liminal Engine's tools go
 *   with the question (stage P10): their rule lines (in the place of the material rule), the text rule of a request for
 *   text that may propose, and the characters the context leaves for their definitions and results
 * @returns {{ ok: true, request: {system, messages}, built: object, history: object, bookOnly: boolean }
 *   | { ok: false, error: string, history: object, bookOnly: boolean }}
 */
function prepareRequest({ start, asking = false, project, chapterId, text = '', cursor = null, past = [], historyChars = 0, build, exclude, include = [], leaveOut = null, tools = null }) {
  const bookOnly = isChapterBlocked(project, chapterId);
  const place = start.target && !bookOnly ? relocateTarget(textOf(text), start.target) : null;
  const history = historyForRequest(past, historyChars, {
    leaveOut: typeof leaveOut === 'function' ? leaveOut : protectedPairs(project),
    // A question that leans on the previous turn gets it quoted next to it (the P9 follow-up)
    question: start.question,
    selection: !!place
  });
  const task = assistantTask({
    question: start.question,
    asking,
    role: start.role,
    hasSelection: !!place,
    blocked: bookOnly,
    chapterLabel: openChapterLabel(chapterNumbers(project && project.structure), chapterId),
    recap: history.recap,
    overheadChars: history.chars + (isRecord(tools) && Number.isFinite(tools.reserve) ? Math.max(0, tools.reserve) : 0),
    toolRules: isRecord(tools) && Array.isArray(tools.rules) ? tools.rules : [],
    toolTextRule: isRecord(tools) && typeof tools.textRule === 'string' ? tools.textRule : null
  });
  const built = build({
    task,
    project,
    chapterId,
    text: textOf(text),
    cursor: Number.isFinite(cursor) ? cursor : null,
    selection: place ? { from: place.from, to: place.to } : null,
    exclude,
    include: Array.isArray(include) ? include : [],
    role: start.role,
    answerTokens: start.tokens
  });
  if (!built || built.overBudget) return { ok: false, error: ASSISTANT_TEXT.failed(ASSISTANT_TEXT.overBudget), history, bookOnly };
  const request = assistantRequest(built, history);
  if (!request) return { ok: false, error: ASSISTANT_TEXT.failed(ASSISTANT_TEXT.nothingToSend), history, bookOnly };
  return { ok: true, request, built, history, bookOnly };
}

module.exports = {
  ASSISTANT,
  ASKING_RULE,
  ASSISTANT_RULES: RULES,
  ASSISTANT_TEXT,
  ACTION_REASONS,
  createTurn,
  appendTurn,
  updateTurn,
  answeredPairs,
  recapLine,
  protectedPairs,
  createPairGuard,
  historyForRequest,
  historyBudget,
  followsUp,
  previousTurnBlock,
  asksForText,
  asksToChange,
  quotedPassages,
  questionNames,
  requestRole,
  chosenRole,
  choiceAfter,
  questionReading,
  assistantRules,
  openChapterLabel,
  assistantTask,
  assistantRequest,
  plainAnswer,
  askingOf,
  answerFromResult,
  questionTarget,
  draftOf,
  answerActions,
  startQuestion,
  chapterTextNow,
  prepareRequest
};
