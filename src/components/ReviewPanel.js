/**
 * src/components/ReviewPanel.js - Tarkistus, the fifth tab of Tietopaneeli (stage I-08; report 4.9 slices 1–4).
 *
 *   ReviewPanel(props)
 *     controller, view        the review controller (src/services/review/reviewController.js) and its view()
 *     project, chapter, text  the project, the open chapter and its live text
 *     aiOff                   aiDisabled of app.js: only the checks that work without a model are offered
 *     aiConfig                the reactive AI config (aiSource), so the model line follows a model change
 *     onOpenLanguageTool(mode)    Kielen työkalut ('typography' | 'proofread'); without it the foot is not drawn
 *     onOpenProjectSettings(), onOpenAISettings(), onOpenCodexEntry(id), onSelectChapter(id)
 *     onReveal(chapterId, from, to, quote)   selects a passage in the manuscript, opening its chapter first: the
 *                             earlier passage of a continuity finding that rests on an entry of Jatkuvuuskirja
 *     onRunThorough(choice)   Tarkista perusteellisesti: the Jatkuvuus check with reasoning (the app starts it,
 *                             so that it waits for and holds the other AI commands); choice: the row's exclude / include
 *     onRunBook()             Tarkista koko kirja: the Jatkuvuus check chapter by chapter
 *     held                    { thorough: string|null, book: string|null }: why each of the two waits
 *     onEditCheck(request)    opens the own-check dialog that app.js mounts: { check: StoredCustom | null }
 *     askConfirm              the app's question (Poista tarkistus of a selected own check)
 *
 * A view over the controller: everything that must outlive the tab (the running check, the selected check,
 * the filter, the selected finding, failures) is the controller's. The panel keeps only what the "Mitä malli
 * näkee" row switched off, so that the row and the run send the same thing, and the draft of the limit field.
 * Local checks update by themselves; a model check runs on Tarkista, one batch at a time, and its findings
 * are written to the chapter when it ends. No numeric score appears anywhere here: the reading feedback
 * (Lukupalaute) is two groups, Toimii and Huolet, with a severity word on each concern.
 * Analysoi luku of the toolbar runs a set of checks here (long-manuscript stage P3): while it runs the
 * progress line names the check being run, and when it ends its outcome is listed check by check.
 * The Jatkuvuus check compares the chapter with the confirmed entries of Jatkuvuuskirja (stage P5): the card of
 * such a finding shows the earlier entry as it is stored now, with its chapter and its own quote, and both
 * passages can be opened. The check has two more commands here: Tarkista perusteellisesti (with reasoning,
 * slow) and Tarkista koko kirja (chapter by chapter).
 *
 * Composition: reconcile R-83 and visual foundations entries VF-23 (parts and markup), VF-2 (data-severity
 * and the icon of a card) and VF-49 (run results as callouts, never coloured text). Classes of
 * styles/faust-components.css; style objects hold layout only. Buttons that act on the editor keep its
 * selection (mousedown is not let through). No key handling of its own and nothing on Esc (R-70).
 *
 * Bundled with app.js by webpack. Uses the global React like the rest of the app.
 */
import { icons } from './icons.js';
import { Section, Callout, EmptyState, Progress, Field, Segmented, IconButton } from './ui.js';
import { count } from './Dialogs.js';
import { AiModelBadge } from './AiModelSettings.js';
import { ContextRow, useContextPreview } from './ContextRow.js';
import { useSetting } from './useSetting.js';
import { saveCustomCheck, DELETE_QUESTION } from './ReviewCheckDialog.js';
import { checksFor, findCheck, describeCheck, canAddCustomCheck, THOROUGH_TEXT, BOOK_TEXT, CONFIRM_TEXT, continuityBasisHint } from '../services/review/reviewChecks.js';
import { confirms, confirmTask, confirmRules } from '../services/ai/reviewPass.js';
import { STATUS_LABELS, STATUS_HINTS, statusesFor, findingSeverity, ledgerRefs, onSummaryOnly, SUMMARY_ONLY, cardQuote } from '../services/review/findings.js';
import { describeSet, describeBook, elapsedWords } from '../services/review/chapterReview.js';
import { findEntry, sourceChanged, numberedChapters, KIND_LABELS, STATUS_LABELS as ENTRY_STATUS_LABELS, LEDGER_TEXT } from '../services/story/ledger.js';
import { plainView } from '../editor/plainView.js';
import { locateQuote } from '../editor/locateQuote.js';
import { projectKind, folderName, folderCases } from '../services/story/codex.js';
import { MESSAGES } from '../services/ai/contextBuilder.js';
import { getContextSession } from '../services/ai/contextSession.js';
import { formatCount, AI_OFF_SENTENCE } from '../services/format.fi.js';

const { createElement: e, useState, useEffect, useMemo, useRef } = React;

const NEW_CHECK = '__new';
const TASK_ID = 'review';
const QUOTE_MAX = 160;

const TEXT = Object.freeze({
  check: 'Tarkistus',
  newCheck: 'Uusi oma tarkistus…',
  edit: 'Muokkaa',
  remove: 'Poista tarkistus',
  aiOff: `${AI_OFF_SENTENCE} Käytössä ovat tarkistukset, jotka toimivat ilman mallia.`,
  scope: 'Laajuus:',
  scopeHint: 'Valitse tekstiä, jos haluat tarkistaa vain osan.',
  scopeLocked: 'Lukupalaute annetaan aina koko luvusta.',
  scopeWhole: (label) => `${label} tehdään aina koko luvusta.`,
  editList: 'Muokkaa listaa',
  limit: 'Raja:',
  limitUnit: 'sanaa',
  limitHint: 'Virke näytetään, kun siinä on tätä enemmän sanoja.',
  note: 'Tahallista / huomioi',
  notePlaceholder: 'Esimerkiksi: Liisan repliikit ovat murretta. Lyhyet virkkeet ovat tyylikeino.',
  noteHint: 'Teksti lähetetään mallille jokaisen tarkistuksen mukana.',
  run: 'Tarkista',
  stop: 'Pysäytä',
  blockedLocal: 'Tarkistukset, jotka toimivat ilman mallia, ovat käytössä.',
  empty: 'Luvussa ei ole tekstiä.',
  noChapter: 'Avaa luku, jonka haluat tarkistaa.',
  live: 'Lista päivittyy itsestään, kun kirjoitat.',
  retry: 'Yritä uudelleen',
  errors: 'Näytä virheet',
  answerStart: 'Mallin vastauksen alku:',
  close: 'Sulje',
  show: 'Näytä:',
  onlyCheck: 'Vain valittu tarkistus',
  previous: 'Edellinen havainto',
  next: 'Seuraava havainto',
  // Why Edellinen and Seuraava are disabled while the list holds findings (menu spec B.8; the final review, K-09)
  noneLocated: 'Yhtäkään havaintoa ei löytynyt tekstistä.',
  noQuote: '(ei lainausta)',
  unlocated: 'sijaintia ei löytynyt',
  unlocatedTitle: 'Lainausta ei löytynyt tekstistä. Malli on voinut mukailla sitä, tai kohta on muuttunut.',
  approx: 'likimääräinen sijainti',
  approxTitle: 'Lainaus löytyi vain osittain. Tarkista kohta itse.',
  suggestion: 'Ehdotus:',
  showFix: 'Näytä ehdotus',
  open: 'Avaa',
  openChapter: 'Avaa luku',
  noCompare: 'vertailukohtaa ei löytynyt taustatiedoista',
  // A continuity finding that rests on an entry of Jatkuvuuskirja
  showEarlier: 'Näytä kohta aiemmassa luvussa',
  // The way back from the earlier chapter to the card (review A-14 of stage P5)
  fromFinding: (title) => (String(title || '').trim()
    ? `Tekstissä on valittuna kohta, johon luvun ”${String(title).trim()}” havainto viittaa.`
    : 'Tekstissä on valittuna kohta, johon toisen luvun havainto viittaa.'),
  backToFinding: 'Näytä havainto',
  entryGone: 'kirjausta ei enää ole',
  entryGoneTitle: 'Kirjaus, johon havainto nojaa, on poistunut Jatkuvuuskirjasta. Lainaus on tallennettu havainnon mukana.',
  runningThorough: 'Tarkistetaan perusteellisesti…',
  // The rows a Jatkuvuus run left out because the model said in them itself that nothing is wrong
  deniedRows: 'Näytä kohdat, jotka malli listasi ja kumosi itse',
  // A row the model took back when it was asked about it again (the second look of the quick run)
  deniedSecond: 'Malli perui tämän, kun siltä kysyttiin kohdasta uudelleen.',
  guide: 'Kielitoimiston ohje',
  noHits: 'Ei osumia',
  noneHere: 'Ei havaintoja tällä rajauksella',
  works: 'Toimii',
  concerns: 'Huolet',
  others: 'Muut havainnot',
  tools: 'Kielen työkalut',
  typography: 'Tarkista typografia',
  proofread: 'Kielenhuolto…',
  toolsHint: 'Työkalut avautuvat omaan paneeliinsa. Samat toiminnot ovat Työkalut-valikossa.',
  proofreadBlocked: 'Tämä luku on merkitty ”Ei tekoälylle”.',
  modelLine: 'Virheelliseksi merkityt mallin havainnot: ',
  modelLineTitle: 'Laskettu tämän projektin havainnoista. Kertoo mallista, ei tekstistäsi.',
  clear: 'Tyhjennä tämän tarkistuksen havainnot'
});

const FILTERS = [
  ['open', 'Avoimet'],
  ['done', 'Tehdyt'],
  ['disagree', 'Eri mieltä'],
  ['invalid', 'Virheelliset'],
  ['all', 'Kaikki']
];

// The severity word of a concern and its chip (visual foundations entry VF-2); what works has none
const SEVERITY_CHIP = {
  high: { word: 'suuri', role: 'error' },
  medium: { word: 'keskisuuri', role: 'warning' },
  low: { word: 'pieni', role: 'info' }
};

// An entry a finding rests on is read on its chapter's text, as Jatkuvuuskirja reads it
const LEDGER_DEPS = { locateQuote };

// A button that acts on the editor keeps the editor's selection and focus
const keepEditor = (ev) => ev.preventDefault();

const isFeedbackFinding = (finding) => !!(finding.data && Object.prototype.hasOwnProperty.call(finding.data, 'severity'));

// The card's data-severity and icon (VF-2): local hits and what works are notes, a serious concern an
// error, the other findings the default (warning)
// (one rule with the mark in the manuscript: findings.js findingSeverity)
function severityOf(finding) {
  const severity = findingSeverity(finding);
  if (severity === 'note') return { attr: 'note', icon: 'info' };
  if (severity === 'error') return { attr: 'error', icon: 'error' };
  return { attr: undefined, icon: 'warning' };
}

// The app's own text markers, which a quote in a card does not show: emphasis around words (also a
// half that the model's quote cut loose, "Aino** nosti"), a heading's, a quotation line's and a list
// line's start. The stored quote keeps them: it is what the text is searched for.
function withoutMarkers(text) {
  return text
    .replace(/^[ \t]*(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+(?=\S))/gm, '')
    .replace(/\*\*|__/g, '')
    .replace(/(?<![\p{L}\p{N}])[*_](?=\S)|(?<=\S)[*_](?![\p{L}\p{N}])/gu, '');
}

// A quote as the card shows it: notes, <u> tags and Markdown markers left out, one line, at most 160 characters
// (max: the result of Pika-arvio shows a quote whole, QuickCheckResult.js)
export function shownQuote(quote, max = QUOTE_MAX) {
  const plain = withoutMarkers(plainView(String(quote || '')).text).replace(/\s+/g, ' ').trim();
  if (!plain) return null;
  return plain.length > max ? plain.slice(0, max).trimEnd() + '…' : plain;
}

const wordsOn = (project) => (project && Array.isArray(project.avoidWords)
  ? project.avoidWords.filter(word => String(word || '').trim() !== '').length
  : 0);

// A setting's name with a hyphen stays whole on its line: a narrow tab broke it as `Tekoäly pois -` / `asetus` (the
// lead's close of the P11 follow-up 1, app review A-04). The text itself is unchanged
const WHOLE_TERM = /(Tekoäly pois -asetus)/;
function keepTerms(line) {
  const text = String(line);
  if (!WHOLE_TERM.test(text)) return text;
  return text.split(WHOLE_TERM).map((part, at) => (at % 2 === 1 ? e('span', { key: at, style: { whiteSpace: 'nowrap' } }, part) : part));
}

/** The disabled control's reason in a tooltip: a disabled button shows none of its own (M B.8). */
function withReason(reason, control) {
  return reason ? e('span', { title: reason, style: { display: 'block' } }, control) : control;
}

export function ReviewPanel(props) {
  const {
    controller, view, project, text, aiOff,
    aiConfig, onOpenLanguageTool, onOpenProjectSettings, onOpenAISettings, onOpenCodexEntry, onSelectChapter,
    onEditCheck, askConfirm, onReveal, onRunThorough, onRunBook, held
  } = props;

  const [customChecks] = useSetting('review.customChecks', []);
  // What the "Mitä malli näkee" row switched off and added by hand: the row, the plan of the batches and
  // the run all take the same choice (the row keeps its own copy; both change in one event)
  const [choice, setChoice] = useState(() => ({ exclude: getContextSession().getExclude(TASK_ID), include: [] }));
  // The limit field while it is typed in: 1 on the way to 12 is not a limit
  const [limitDraft, setLimitDraft] = useState(null);
  const rootRef = useRef(null);

  const check = view.check;
  const isLocal = check.kind === 'local';
  const isOwn = check.builtin === false;
  const folder = folderName(project);
  const hasChapter = view.chapterId !== null;
  const running = view.running;
  const runningHere = !!(running && running.here);

  // The row's request: the first batch of the plan, built with the row's choice (sends nothing)
  const plan = !isLocal && hasChapter && !aiOff ? controller.preview(choice) : null;
  // A built-in check's instruction is FAUST's, not the author's: the row names it "ohje" (as Kielenhuolto's);
  // an own check's is "oma ohje". The label is the row's only; what is sent is the same.
  const task = plan && plan.batches > 0
    ? { ...plan.task, payload: plan.payload, ...(check.builtin === false ? {} : { instructionLabel: 'ohje' }) }
    : null;
  const preview = useContextPreview({
    task,
    project,
    chapterId: view.chapterId,
    text,
    role: 'analysis',
    answerTokens: task ? task.answerTokens : undefined,
    disabled: !task || view.blocked
  });
  // The quick Jatkuvuus run asks the model about its rows once more (reviewPass.js confirmTask). Näytä kehote
  // shows the rules of that second request under the first (ruling K-4 of stage P5): its system text as the
  // one assembler builds it for this project, which is what the run sends
  const asksTwice = !isLocal && confirms(check);
  const secondRules = useMemo(() => {
    if (!asksTwice || !hasChapter) return null;
    const built = getContextSession().build({ task: { ...confirmTask([], []), payload: '' }, project, chapterId: view.chapterId, text: '', role: 'analysis' });
    return (built && !built.blocked && built.system) || confirmRules(project && project.language).system;
  }, [asksTwice, hasChapter, view.chapterId, project && project.language]);
  const rowProps = preview.rowProps && {
    ...preview.rowProps,
    followUp: secondRules ? { lead: CONFIRM_TEXT.lead, label: CONFIRM_TEXT.label, hint: CONFIRM_TEXT.hint, text: secondRules } : undefined,
    onExcludeChange: (ids) => { preview.rowProps.onExcludeChange(ids); setChoice(prev => ({ ...prev, exclude: ids })); },
    onIncludeChange: (ids) => { preview.rowProps.onIncludeChange(ids); setChoice(prev => ({ ...prev, include: ids })); }
  };

  // A finding chosen in the text: its card comes into view in the list
  useEffect(() => {
    if (view.selectedBy !== 'editor' || !view.selectedId || !rootRef.current) return;
    const card = Array.from(rootRef.current.querySelectorAll('[data-id]')).find(node => node.getAttribute('data-id') === view.selectedId);
    if (card && card.scrollIntoView) card.scrollIntoView({ block: 'nearest' });
  }, [view.selectedId, view.selectedBy]);

  // A draft left in the limit field belongs to the check it was typed for
  useEffect(() => { setLimitDraft(null); }, [view.check.id]);

  // Näytä kohta aiemmassa luvussa opened this chapter: its way back is the first thing of the tab, and in view when
  // the chapter opens (fix round 1 of the P11 follow-up 1, review A-03: it stood under the run buttons, out of view)
  const originRef = useRef(null);
  const originKey = view.origin ? `${view.origin.chapterId}>${view.chapterId}` : '';
  useEffect(() => {
    if (originKey && originRef.current && originRef.current.scrollIntoView) originRef.current.scrollIntoView({ block: 'nearest' });
  }, [originKey]);

  // Tarkista perusteellisesti takes minutes: its progress line counts them, once a second
  const slowSince = running && running.thorough ? running.startedAt || null : null;
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!slowSince) return undefined;
    const timer = setInterval(() => setTick(tick => tick + 1), 1000);
    return () => clearInterval(timer);
  }, [slowSince]);
  const elapsed = slowSince ? elapsedWords(slowSince) : '';

  const startRun = () => controller.run(choice);

  // --- 1 Check ---
  const groups = checksFor(projectKind(project), { customChecks, aiOff });
  // review.customChecks holds at most 30 (contracts 6): with 30, no new one can be made
  const room = canAddCustomCheck(customChecks);
  const offerNew = !aiOff && !!onEditCheck;
  const storedOwn = isOwn ? (Array.isArray(customChecks) ? customChecks : []).find(entry => entry && entry.id === check.id) || null : null;
  const removeOwn = async () => {
    if (!storedOwn || typeof askConfirm !== 'function') return;
    const yes = await askConfirm(DELETE_QUESTION.title, DELETE_QUESTION.message, DELETE_QUESTION.confirm, 'Peruuta', { danger: true });
    if (yes) saveCustomCheck({ delete: true }, { check: storedOwn }, controller);
  };
  const picker = e(Field, { label: TEXT.check, hint: describeCheck(check, folder) },
    e('select', {
      className: 'faust-select faust-select--sm',
      value: check.id,
      onChange: (ev) => {
        const id = ev.target.value;
        if (id === NEW_CHECK) {
          if (onEditCheck && room.ok) onEditCheck({ check: null });
          return;
        }
        const next = findCheck(id, customChecks);
        if (next) controller.selectCheck(next);
      }
    },
      groups.map(group => e('optgroup', { key: group.group, label: group.label },
        group.checks.map(item => e('option', { key: item.id, value: item.id }, item.label)))),
      offerNew && e('option', { value: NEW_CHECK, disabled: !room.ok }, TEXT.newCheck)));

  const checkPart = e('div', { style: { display: 'flex', flexDirection: 'column', gap: 'var(--sp-2)' } },
    picker,
    offerNew && !room.ok && e('div', { className: 'faust-field__hint' }, room.message),
    storedOwn && e('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 'var(--sp-2)' } },
      e('button', { type: 'button', className: 'faust-btn faust-btn--quiet faust-btn--sm', onClick: () => onEditCheck && onEditCheck({ check: storedOwn }) }, TEXT.edit),
      e('button', { type: 'button', className: 'faust-btn faust-btn--quiet faust-btn--sm', onClick: removeOwn }, TEXT.remove)),
    aiOff && e(Callout, { role: 'info' }, TEXT.aiOff));

  if (!hasChapter) {
    return e('div', { ref: rootRef, className: 'faust-review' },
      e(Section, null, checkPart, e('div', { style: { marginTop: 'var(--sp-3)' } }, e(Callout, { role: 'hint' }, TEXT.noChapter))));
  }

  // --- 2 Scope ---
  const selectionOff = view.scopeLocked || !view.hasSelection;
  // Lukupalaute and Pika-arvio read the whole chapter, each in its own words
  const scopeLockedText = check.feedback ? TEXT.scopeLocked : TEXT.scopeWhole(check.label);
  // A check that always takes the whole chapter (Lukupalaute) has no choice to offer: the sentence that
  // says so stands alone, without a control whose one other value is greyed
  const scopePart = view.scopeLocked
    ? e('div', { className: 'faust-field__hint' }, scopeLockedText)
    : e('div', { style: { display: 'flex', flexDirection: 'column', gap: 'var(--sp-1)' } },
    e('div', { style: { display: 'flex', alignItems: 'center', gap: 'var(--sp-2)' }, onMouseDown: keepEditor },
      e('span', { className: 'faust-field__label' }, TEXT.scope),
      e(Segmented, {
        label: 'Laajuus',
        value: view.scope,
        onChange: (scope) => controller.setScope(scope),
        items: [
          { value: 'chapter', label: 'Luku' },
          {
            value: 'selection',
            label: 'Valinta',
            disabled: selectionOff,
            title: view.scopeLocked ? scopeLockedText : !view.hasSelection ? TEXT.scopeHint : undefined
          }
        ]
      })),
    view.scopeLocked
      ? e('div', { className: 'faust-field__hint' }, scopeLockedText)
      : !view.hasSelection && e('div', { className: 'faust-field__hint' }, TEXT.scopeHint));

  // --- 3 Settings of the check ---
  const avoidWords = wordsOn(project);
  // With an empty avoid list the local check's own sentence (localChecks) belongs to the list's settings
  const listMessage = check.id === 'avoid-words' && avoidWords === 0 ? view.localMessage : null;
  // What the plan already refuses (Ei vertailtavaa of Jatkuvuus, nothing to check, no selection): Tarkista is
  // disabled with it as the reason, and the row says nothing about sending unless it can change the outcome
  // (an entry to add by hand, or something the author left out of the request)
  const planBlocked = plan && plan.blocked ? plan.blocked : null;
  const rowCanHelp = !!rowProps
    && (rowProps.exclude.length > 0 || rowProps.include.length > 0 || rowProps.manualChoices.length > 0);
  let settings = null;
  if (check.id === 'avoid-words') {
    settings = e('div', { style: { display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: 'var(--sp-1) var(--sp-2)' } },
      avoidWords > 0 && e('span', { className: 'faust-meta' }, `Listalla ${count(avoidWords, 'sana')}.`),
      listMessage && e('span', { className: 'faust-meta' }, listMessage),
      // A text link, as the row's other in-place actions (Tekoälyasetukset…, Muuta, Näytä kehote)
      e('button', { type: 'button', className: 'faust-link', onClick: onOpenProjectSettings }, TEXT.editList));
  } else if (check.id === 'long-sentences') {
    const commit = (raw) => {
      const value = parseInt(raw, 10);
      if (Number.isFinite(value)) controller.setLongSentenceWords(value);
    };
    settings = e('div', { style: { display: 'flex', flexDirection: 'column', gap: 'var(--sp-1)' } },
      e('div', { style: { display: 'flex', alignItems: 'center', gap: 'var(--sp-2)' } },
        e('label', { className: 'faust-field__label', htmlFor: 'faust-review-limit' }, TEXT.limit),
        e('input', {
          id: 'faust-review-limit',
          type: 'number',
          className: 'faust-input faust-input--sm',
          min: 8,
          max: 120,
          style: { width: '6em' },
          'aria-describedby': 'faust-review-limit-hint',
          value: limitDraft !== null ? limitDraft : String(view.longSentenceWords),
          onChange: (ev) => {
            const raw = ev.target.value;
            setLimitDraft(raw);
            const value = parseInt(raw, 10);
            // A limit inside the range takes effect at once; anything else when the field is left
            if (Number.isFinite(value) && value >= 8 && value <= 120) commit(raw);
          },
          onBlur: (ev) => { commit(ev.target.value); setLimitDraft(null); }
        }),
        e('span', { className: 'faust-meta' }, TEXT.limitUnit)),
      e('div', { id: 'faust-review-limit-hint', className: 'faust-field__hint' }, TEXT.limitHint));
  } else if (!isLocal) {
    settings = e('div', { style: { display: 'flex', flexDirection: 'column', gap: 'var(--sp-2)' } },
      e(Field, { label: TEXT.note, hint: TEXT.noteHint },
        e('textarea', {
          className: 'faust-textarea faust-textarea--author',
          rows: 3,
          maxLength: 1000,
          placeholder: TEXT.notePlaceholder,
          value: view.note,
          onChange: (ev) => controller.setNote(ev.target.value)
        })),
      e(AiModelBadge, { role: 'analysis', onOpenSettings: onOpenAISettings, config: aiConfig }),
      !view.blocked && rowProps && (!planBlocked || rowCanHelp) && e(ContextRow, rowProps),
      !view.blocked && !planBlocked && plan && plan.batches > 1 && e('div', { className: 'faust-field__hint' }, `Teksti lähetetään ${formatCount(plan.batches)} osassa.`));
  }

  // --- 4 Action ---
  let action = null;
  const stopButton = e('button', { type: 'button', className: 'faust-btn faust-btn--block', onClick: () => controller.stop() },
    icons.stop({ size: 14 }), TEXT.stop);
  // A set of checks (Analysoi luku) shows its progress whatever the picker has selected: it was not started here
  const runningSet = running && running.set ? running.set : null;
  // A run over the whole book (Tarkista koko kirja) shows its progress in every chapter: it reads them all in turn
  const runningBook = running && running.book ? running.book : null;
  const isContinuity = check.kind === 'continuity';
  if (running && (runningHere || runningBook) && (!isLocal || runningSet || runningBook)) {
    const step = running.batches > 1 || (!runningBook && running.batches > 0) ? ` osa ${running.batch}/${running.batches}` : '';
    const found = running.found > 0 && !runningBook ? ` · ${count(running.found, 'havainto')}` : '';
    const what = runningBook
      ? `${runningBook.label}: Luku ${formatCount(runningBook.index)}/${formatCount(runningBook.total)}…`
      : runningSet
        ? `${runningSet.label} ${formatCount(runningSet.index)}/${formatCount(runningSet.total)}: ${running.checkLabel}…`
        : running.thorough ? TEXT.runningThorough : 'Tarkistetaan…';
    action = e('div', { style: { display: 'flex', flexDirection: 'column', gap: 'var(--sp-2)' }, 'aria-live': 'polite' },
      e('div', { className: 'faust-meta', style: { display: 'flex', alignItems: 'center', gap: 'var(--sp-2)' } },
        e('span', { className: 'faust-spinner faust-spinner--sm', 'aria-hidden': 'true' }),
        // The time is outside the live region's sentence: it changes every second (aria-hidden)
        e('span', null, `${what}${step}${found}`, elapsed && e('span', { 'aria-hidden': 'true', className: 'faust-num' }, ` · ${elapsed}`))),
      // The chapter being read now, by name
      runningBook && running.chapterTitle && e('div', { className: 'faust-meta' }, `Luku ”${running.chapterTitle}”`),
      running.thorough && e('div', { className: 'faust-field__hint' }, THOROUGH_TEXT.hint),
      e(Progress, { indeterminate: true, label: 'Tarkistus' }),
      stopButton);
  } else if (isLocal) {
    action = e('div', { className: 'faust-meta' }, TEXT.live);
  } else {
    if (running) {
      action = e('div', { style: { display: 'flex', flexDirection: 'column', gap: 'var(--sp-2)' } },
        e('div', { className: 'faust-meta' }, `Tarkistus on käynnissä luvussa ”${running.chapterTitle}”`,
          elapsed && e('span', { 'aria-hidden': 'true', className: 'faust-num' }, ` (${elapsed})`), '.'),
        stopButton);
    } else {
      let reason = null;
      let callout = null;
      if (view.blocked) {
        reason = TEXT.proofreadBlocked;
        callout = e(Callout, { role: 'hint' }, e('div', null, MESSAGES.noAI), e('div', null, TEXT.blockedLocal));
      } else if (!view.hasText) {
        reason = TEXT.empty;
        callout = e(Callout, { role: 'hint' }, TEXT.empty);
      } else if (planBlocked) {
        reason = planBlocked;
        callout = e(Callout, { role: 'hint' }, planBlocked);
      } else if (view.scope === 'selection' && !view.hasSelection && !view.scopeLocked) {
        reason = 'Valitse ensin tekstiä tai vaihda laajuudeksi Luku.';
      } else if (preview.built && preview.built.model === '') {
        // No model chosen (a first run): the model line above says so with its link; the run would only
        // end in the same sentence
        reason = 'Valitse ensin malli';
      }
      // Jatkuvuus has two more ways to run (stage P5). They are started by the app, which makes them wait for
      // the other AI commands and hold those while they run; each says why it cannot start (menu spec B.8)
      const waits = held || {};
      const noModel = preview.built && preview.built.model === '' ? 'Valitse ensin malli' : null;
      const thoroughReason = reason || waits.thorough || null;
      const bookReason = waits.book || noModel;
      const more = isContinuity && e(React.Fragment, null,
        onRunThorough && e('div', { style: { display: 'flex', flexDirection: 'column', gap: 'var(--sp-1)' } },
          withReason(thoroughReason, e('button', {
            type: 'button',
            className: 'faust-btn faust-btn--block',
            title: thoroughReason || THOROUGH_TEXT.tip,
            disabled: !!thoroughReason,
            onMouseDown: keepEditor,
            onClick: () => onRunThorough(choice)
          }, THOROUGH_TEXT.label)),
          e('div', { className: 'faust-field__hint' }, THOROUGH_TEXT.hint)),
        onRunBook && withReason(bookReason, e('button', {
          type: 'button',
          className: 'faust-btn faust-btn--block',
          title: bookReason || BOOK_TEXT.tip,
          disabled: !!bookReason,
          onClick: () => onRunBook()
        }, BOOK_TEXT.label)));
      // Jatkuvuus without entries to compare with says so before the run: its "Ei havaintoja" is then not what
      // it is against Jatkuvuuskirja. Not in the first chapter, which has no chapter before it
      const chapters = isContinuity && plan && plan.ledger === false && !reason ? numberedChapters(project) : [];
      const basisHint = chapters.length > 0 && chapters[0].id !== view.chapterId
        ? e(Callout, { role: 'hint' }, continuityBasisHint(folder))
        : null;
      action = e('div', { style: { display: 'flex', flexDirection: 'column', gap: 'var(--sp-2)' } },
        callout,
        basisHint,
        withReason(reason, e('button', {
          type: 'button',
          className: 'faust-btn faust-btn--primary faust-btn--block',
          disabled: !!reason,
          onMouseDown: keepEditor,
          onClick: startRun
        }, icons.star8({ size: 14 }), TEXT.run)),
        more);
    }
  }

  // --- 0 The way back: Näytä kohta aiemmassa luvussa opened this chapter from a card of another one ---
  const originPart = view.origin && onSelectChapter
    ? e('div', { ref: originRef, className: 'faust-review__part' }, e(Callout, {
      role: 'hint',
      actions: e('button', {
        type: 'button',
        className: 'faust-btn faust-btn--sm',
        onClick: () => {
          const chapterId = controller.backToOrigin();
          if (chapterId) onSelectChapter(chapterId);
        }
      }, TEXT.backToFinding)
    }, TEXT.fromFinding(view.origin.chapterTitle)))
    : null;

  // --- 5 Result of the last run, the controller's notice, the local check's message ---
  const result = [];
  // The last set of checks, check by check, until the next run or Sulje
  if (view.set && !running) {
    const set = describeSet(view.set);
    result.push(e(Callout, {
      key: 'set',
      role: set.kind === 'error' ? 'error' : set.kind === 'warn' ? 'warning' : 'success',
      title: set.title,
      actions: e('button', { type: 'button', className: 'faust-btn faust-btn--quiet faust-btn--sm', onClick: () => controller.dismissSet() }, TEXT.close)
    }, set.lines.map((line, index) => e('div', { key: index }, keepTerms(line)))));
  }
  // The last run over the whole book, chapter by chapter, until the next run or Sulje. A chapter that got
  // findings is a link to them
  if (view.book && !running) {
    const book = describeBook(view.book);
    const rows = Array.isArray(view.book.rows) ? view.book.rows : [];
    result.push(e(Callout, {
      key: 'book',
      role: book.kind === 'error' ? 'error' : book.kind === 'warn' ? 'warning' : 'success',
      title: book.title,
      actions: e('button', { type: 'button', className: 'faust-btn faust-btn--quiet faust-btn--sm', onClick: () => controller.dismissBook() }, TEXT.close)
    }, book.lines.map((line, index) => {
      const row = rows[index];
      const open = row && row.found > 0 && row.chapterId !== view.chapterId && onSelectChapter;
      return e('div', { key: index }, open
        ? e('button', { type: 'button', className: 'faust-link', title: TEXT.openChapter, onClick: () => onSelectChapter(row.chapterId) }, keepTerms(line))
        : keepTerms(line));
    })));
  }
  const last = view.lastRun;
  if (last && !runningHere) {
    const lines = last.lines.map((line, index) => e('div', { key: index }, keepTerms(line)));
    // A refusal (Ei vertailtavaa) sent nothing and would only be refused again
    const refused = last.outcome === 'blocked';
    const canRetry = !refused && !running && !view.blocked && view.hasText && !planBlocked;
    // After Tarkista perusteellisesti the press repeats the slow run (review C-09 of stage P5: it started the quick
    // one); it waits for the other AI commands as that button does
    const slowAgain = last.thorough === true && typeof onRunThorough === 'function';
    const retryHeld = slowAgain ? (held && held.thorough) || null : null;
    const retry = canRetry && withReason(retryHeld, e('button', {
      type: 'button',
      className: 'faust-btn faust-btn--sm',
      title: retryHeld || undefined,
      disabled: !!retryHeld,
      onMouseDown: keepEditor,
      onClick: slowAgain ? () => onRunThorough(choice) : startRun
    }, TEXT.retry));
    if (refused) result.push(e(Callout, { key: 'run', role: 'hint' }, lines));
    else if (last.kind === 'error') result.push(e(Callout, { key: 'run', role: 'error', actions: retry || null }, lines));
    else if (last.kind === 'warn') result.push(e(Callout, { key: 'run', role: 'warning', actions: retry || null }, lines));
    else result.push(e('div', { key: 'run', className: 'faust-meta' }, lines));
    // What the model listed and said of itself that nothing is wrong: not findings, but the author can read them
    if (last.denied && last.denied.length > 0) {
      result.push(e('details', { key: 'denied', className: 'faust-disclosure' },
        e('summary', null, icons.chevronRight({ size: 14 }), TEXT.deniedRows),
        e('div', { style: { display: 'flex', flexDirection: 'column', gap: 'var(--sp-2)', marginTop: 'var(--sp-1)' } },
          last.denied.map((row, index) => e('div', { key: index, className: 'faust-meta is-selectable' },
            e('div', null, shownQuote(row.quote) ? cardQuote(shownQuote(row.quote)) : TEXT.noQuote),
            e('div', null, row.note),
            row.second && e('div', null, TEXT.deniedSecond))))));
    }
    if (last.failed && last.failed.length > 0) {
      result.push(e('details', { key: 'failed', className: 'faust-disclosure' },
        e('summary', null, icons.chevronRight({ size: 14 }), TEXT.errors),
        e('div', { style: { display: 'flex', flexDirection: 'column', gap: 'var(--sp-1)', marginTop: 'var(--sp-1)' } },
          last.failed.map(row => e('div', { key: row.index, className: 'faust-meta' },
            // The batch index counts from 0; the author counts the parts from 1, as the progress line does
            e('div', null, `Osa ${row.index + 1}: ${row.message}`),
            row.answer && e('div', null, TEXT.answerStart),
            row.answer && e('div', { className: 'faust-meta is-selectable' }, row.answer))))));
    }
  }
  if (view.localMessage && !listMessage) result.push(e('div', { key: 'local', className: 'faust-meta' }, view.localMessage));
  if (view.notice) {
    result.push(e(Callout, {
      key: 'notice',
      role: 'warning',
      actions: e('button', { type: 'button', className: 'faust-btn faust-btn--quiet faust-btn--sm', onClick: () => controller.dismissNotice() }, TEXT.close)
    }, view.notice));
  }

  // --- 6 Filter ---
  const counts = view.counts;
  const canBeInvalid = !isLocal || !view.filter.onlyCheck;
  const located = view.findings.filter(finding => finding.located).length;
  // Findings are listed, but none of them was found in the text: nothing to step to (the final review, K-09)
  const stepReason = located === 0 ? TEXT.noneLocated : null;
  const filterPart = e('div', { style: { display: 'flex', flexDirection: 'column', gap: 'var(--sp-1)' } },
    e('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 'var(--sp-1) var(--sp-2)' } },
      e('label', { className: 'faust-field__label', htmlFor: 'faust-review-filter' }, TEXT.show),
      e('select', {
        id: 'faust-review-filter',
        className: 'faust-select faust-select--sm',
        style: { flex: '1 1 8em', width: 'auto', minWidth: 0 },
        value: view.filter.status,
        onChange: (ev) => controller.setFilter({ status: ev.target.value })
      },
        FILTERS.filter(([id]) => id !== 'invalid' || canBeInvalid || view.filter.status === 'invalid')
          .map(([id, label]) => e('option', { key: id, value: id }, `${label} (${formatCount(counts[id] || 0)})`))),
      // Nothing listed: nothing to step through (the two chevrons and "– / 0" stood above Ei osumia)
      view.findings.length > 0 && e('span', { style: { display: 'flex', alignItems: 'center', gap: 'var(--sp-1)' }, onMouseDown: keepEditor },
        withReason(stepReason, e(IconButton, { icon: 'chevronUp', label: TEXT.previous, title: stepReason || undefined, size: 'sm', disabled: located === 0, onClick: () => controller.step(-1) })),
        e('span', { className: 'faust-meta faust-num' },
          `${view.position ? formatCount(view.position.index) : '–'} / ${formatCount(view.findings.length)}`),
        withReason(stepReason, e(IconButton, { icon: 'chevronDown', label: TEXT.next, title: stepReason || undefined, size: 'sm', disabled: located === 0, onClick: () => controller.step(1) })))),
    e('label', { className: 'faust-check' },
      e('input', { type: 'checkbox', checked: view.filter.onlyCheck, onChange: (ev) => controller.setFilter({ onlyCheck: ev.target.checked }) }),
      TEXT.onlyCheck));

  // --- 7 Cards ---
  // grouped: the card stands under the reading feedback's own heading (Toimii, Huolet)
  const card = (finding, grouped = false) => {
    const active = finding.id === view.selectedId;
    const { attr, icon } = severityOf(finding);
    const quote = shownQuote(finding.quote);
    const severity = isFeedbackFinding(finding) ? SEVERITY_CHIP[finding.data.severity] : null;
    const convert = finding.kind === 'local' && finding.data && finding.data.convert;
    const canFix = !isFeedbackFinding(finding) && (!!finding.suggestion || !!convert);
    // A model's suggestion is never proposed into a chapter marked Ei tekoälylle (the check of the lead's fixes, RC-3)
    const fixBlocked = view.blocked && finding.kind !== 'local' ? MESSAGES.noAI : null;
    const ref = finding.kind === 'continuity' ? finding.ref : null;
    const url = finding.data && typeof finding.data.url === 'string' ? finding.data.url : null;
    const select = () => controller.select(finding.id);
    const stop = (ev) => ev.stopPropagation();
    // A reading-feedback card: the sentence of feedback is the result, so it is on the card at rest
    // (three lines; whole when the card is open). Under its own heading (Toimii, Huolet) the sentence
    // heads the card, and the check's name and the model's id, the same on every card of the group, are
    // said once above the list; among other checks' cards it keeps its name and model like them.
    const feedback = isFeedbackFinding(finding) && finding.kind !== 'local';
    const lead = feedback && grouped === true;
    const noteClass = 'faust-finding__note' + (active ? '' : ' faust-clamp-3');

    // The entries of Jatkuvuuskirja the finding rests on, each as it is stored now: its chapter, what it says
    // and its own quote, so that the author sees what the earlier text really says (model trial P0, 5.5). Only the
    // open card shows them, so only it looks them up (review C-09 of stage P5: findEntry ran for every card on
    // every render)
    const entries = !active ? [] : ledgerRefs(finding).map((source) => {
      const live = source.id && source.chapterId ? findEntry(project, source.chapterId, source.id, LEDGER_DEPS) : null;
      return { source, live };
    });
    const summaryOnly = onSummaryOnly(finding);

    let openRef = null;
    if (ref && ref.id && ref.kind === 'codex' && onOpenCodexEntry) {
      openRef = { title: `Avaa kohde ${folderCases(project).in}`, act: () => onOpenCodexEntry(ref.id) };
    } else if (ref && ref.id && ref.kind === 'summary' && onSelectChapter) {
      openRef = { title: TEXT.openChapter, act: () => onSelectChapter(ref.id) };
    }

    return e('div', {
      key: finding.id,
      'data-id': finding.id,
      role: 'button',
      tabIndex: 0,
      'aria-pressed': active,
      className: 'faust-finding' + (lead && finding.note ? ' faust-finding--feedback' : '') + (active ? ' is-active' : '') + (finding.status !== 'open' ? ' is-resolved' : ''),
      'data-severity': attr,
      // A press on the card jumps in the text; its own buttons take their presses themselves
      onMouseDown: (ev) => { if (!(ev.target.closest && ev.target.closest('button, a, summary'))) ev.preventDefault(); },
      onClick: select,
      onKeyDown: (ev) => {
        if (ev.target !== ev.currentTarget) return;
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          select();
        }
      }
    },
      e('span', { className: 'faust-finding__icon' }, icons[icon]({ size: 14 })),
      lead && finding.note
        ? e('span', { className: noteClass, title: finding.model ? `${finding.checkLabel} · ${finding.model}` : finding.checkLabel }, finding.note)
        : e('span', { className: 'faust-finding__kind' }, finding.checkLabel),
      !lead && finding.kind !== 'local' && finding.model ? e('span', { className: 'faust-finding__where' }, finding.model) : null,
      feedback && !lead && finding.note ? e('span', { className: noteClass }, finding.note) : null,
      // A quote that opens and ends with its own quotation marks is not wrapped again (the final review, S3-F12)
      e('span', { className: 'faust-finding__quote' }, quote ? cardQuote(quote) : TEXT.noQuote),
      (!finding.located || finding.approx || severity || summaryOnly) && e('span', { className: 'faust-finding__badges' },
        !finding.located && e('span', { className: 'faust-chip faust-chip--plain', title: TEXT.unlocatedTitle }, TEXT.unlocated),
        finding.located && finding.approx && e('span', { className: 'faust-chip faust-chip--plain', title: TEXT.approxTitle }, TEXT.approx),
        // No entry of Jatkuvuuskirja and no Tarinakansio entry stands behind the finding (the folder by its name in the
        // project: the final review, S3-F02)
        summaryOnly && e('span', { className: 'faust-chip faust-chip--plain', title: SUMMARY_ONLY.hintFor(folderCases(project).into) }, SUMMARY_ONLY.label),
        severity && e('span', { className: `faust-chip faust-chip--dot faust-chip--${severity.role}` }, severity.word)),
      active && finding.note && !feedback && e('span', { className: 'faust-finding__note' }, finding.note),
      active && finding.suggestion && !isFeedbackFinding(finding) && e('span', { className: 'faust-finding__note' }, `${TEXT.suggestion} ${finding.suggestion}`),
      // The earlier passage: the entry's chapter, its kind and subject, what it says, and its own quote. The quote
      // opens the passage in the manuscript; an entry whose quote no longer stands there, or that has none, says
      // so and opens its chapter instead
      active && entries.map(({ source, live }, index) => {
        const entry = live ? live.entry : null;
        const where = live ? live.label : source.label;
        const quote = shownQuote(entry ? entry.quote : source.quote);
        const changed = entry ? sourceChanged(entry) : false;
        const canShow = !!entry && entry.located === true && typeof onReveal === 'function';
        const head = [where, entry ? KIND_LABELS[entry.kind] : null, entry ? entry.subject : null].filter(Boolean).join(' · ');
        return e('span', { key: source.id || index, className: 'faust-finding__ref', onClick: stop },
          e('span', { className: 'faust-finding__where' }, `Vertaa: ${head}`),
          entry && e('span', { className: 'faust-finding__note' }, entry.text),
          quote
            ? (canShow
              ? e('button', {
                type: 'button',
                className: 'faust-finding__quote faust-finding__quote--open',
                title: TEXT.showEarlier,
                onClick: () => {
                  // The tab of the earlier chapter leads back to this card (review A-14 of stage P5)
                  if (live.chapterId !== view.chapterId) controller.showEarlier(finding.id, live.chapterId);
                  onReveal(live.chapterId, entry.from, entry.to, entry.quote);
                }
              }, cardQuote(quote))
              : e('span', { className: 'faust-finding__quote' }, cardQuote(quote)))
            : null,
          (changed || !quote || !entry || (entry && entry.status !== 'confirmed')) && e('span', { className: 'faust-finding__badges' },
            changed && e('span', { className: 'faust-chip faust-chip--warning', title: LEDGER_TEXT.changedTip }, LEDGER_TEXT.changed),
            entry && !entry.quote && e('span', { className: 'faust-chip faust-chip--plain', title: LEDGER_TEXT.noQuoteTip }, LEDGER_TEXT.noQuote),
            entry && entry.status !== 'confirmed' && e('span', { className: 'faust-chip faust-chip--plain' }, ENTRY_STATUS_LABELS[entry.status]),
            !entry && e('span', { className: 'faust-chip faust-chip--plain', title: TEXT.entryGoneTitle }, TEXT.entryGone)),
          // The earlier chapter itself, when the passage cannot be shown
          !canShow && source.chapterId && onSelectChapter && e('span', { className: 'faust-finding__actions' },
            e('button', { type: 'button', className: 'faust-btn faust-btn--quiet faust-btn--sm', onClick: () => onSelectChapter(source.chapterId) }, TEXT.openChapter)));
      }),
      active && ref && entries.length === 0 && e('span', { className: 'faust-finding__note' }, `Vertaa: ${ref.label}`),
      active && ref && entries.length === 0 && (ref.located
        ? e('span', { className: 'faust-finding__quote' }, cardQuote(shownQuote(ref.quote)) || '””')
        // A long chip: it wraps inside the card rather than running past it (the final review, S3-F03)
        : e('span', { className: 'faust-finding__badges' }, e('span', { className: 'faust-chip faust-chip--plain faust-chip--wrap' }, TEXT.noCompare))),
      active && (canFix || openRef || url) && e('span', { className: 'faust-finding__actions', onClick: stop },
        canFix && withReason(fixBlocked, e('button', {
          type: 'button',
          className: 'faust-btn faust-btn--sm',
          title: fixBlocked || undefined,
          disabled: !!fixBlocked,
          onMouseDown: keepEditor,
          onClick: () => controller.showFix(finding.id)
        }, TEXT.showFix)),
        openRef && e('button', {
          type: 'button',
          className: 'faust-btn faust-btn--quiet faust-btn--sm',
          title: openRef.title,
          'aria-label': openRef.title,
          onClick: openRef.act
        }, TEXT.open),
        url && e('button', {
          type: 'button',
          className: 'faust-btn faust-btn--quiet faust-btn--sm',
          onClick: () => { if (window.electronAPI && window.electronAPI.openExternal) window.electronAPI.openExternal(url); }
        }, TEXT.guide)),
      active && e('div', { className: 'faust-check-group faust-finding__status', role: 'group', 'aria-label': 'Tila', onClick: stop },
        statusesFor(finding).map(status => e('button', {
          key: status,
          type: 'button',
          className: 'faust-chip faust-chip--plain',
          'aria-pressed': finding.status === status,
          title: STATUS_HINTS[status],
          onClick: () => controller.setStatus(finding.id, status)
        }, STATUS_LABELS[status])))
    );
  };

  // --- 8 The list, or why it is empty ---
  let list;
  if (view.findings.length === 0) {
    if (isLocal && counts.all === 0) list = view.localMessage ? null : e(EmptyState, { size: 'compact', title: TEXT.noHits });
    else if (counts.all > 0) list = e(EmptyState, { size: 'compact', title: TEXT.noneHere });
    else list = null;
  } else if (view.feedback) {
    // The two groups are this check's; the other checks' findings (Vain valittu tarkistus off) follow them
    const { works, concerns, others } = view.feedback;
    // The model that gave the feedback, once (a card no longer repeats it)
    const feedbackModels = Array.from(new Set([...works, ...concerns].map(finding => finding.model).filter(Boolean)));
    list = e(React.Fragment, null,
      feedbackModels.length > 0 && e('div', { className: 'faust-meta', style: { overflowWrap: 'anywhere' } },
        `${feedbackModels.length === 1 ? 'Malli' : 'Mallit'}: ${feedbackModels.join(', ')}`),
      works.length > 0 && e(Section, { title: TEXT.works }, e('div', { className: 'faust-findings' }, works.map(finding => card(finding, true)))),
      concerns.length > 0 && e(Section, { title: TEXT.concerns }, e('div', { className: 'faust-findings' }, concerns.map(finding => card(finding, true)))),
      others.length > 0 && e(Section, { title: TEXT.others }, e('div', { className: 'faust-findings' }, others.map(finding => card(finding)))));
  } else {
    list = e('div', { className: 'faust-findings' }, view.findings.map(finding => card(finding)));
  }

  // --- 9 Foot ---
  const misjudged = (view.modelStats || []).filter(row => row.invalid > 0);
  const stored = counts.done + counts.disagree + counts.invalid > 0 || (!isLocal && counts.all > 0)
    || !!(last && last.kind !== 'none');
  const foot = onOpenLanguageTool && e(Section, { title: TEXT.tools },
    e('div', { style: { display: 'flex', flexDirection: 'column', gap: 'var(--sp-2)' } },
      e('button', { type: 'button', className: 'faust-btn faust-btn--block', onClick: () => onOpenLanguageTool('typography') }, TEXT.typography),
      !aiOff && withReason(view.blocked ? TEXT.proofreadBlocked : null, e('button', {
        type: 'button',
        className: 'faust-btn faust-btn--block',
        disabled: view.blocked,
        onClick: () => onOpenLanguageTool('proofread')
      }, TEXT.proofread)),
      e('div', { className: 'faust-field__hint' }, TEXT.toolsHint),
      misjudged.length > 0 && e('div', { className: 'faust-meta', title: TEXT.modelLineTitle },
        TEXT.modelLine + misjudged.map(row => `${row.model} ${formatCount(row.invalid)} / ${formatCount(row.total)}`).join(', '))));
  // Tyhjennä … belongs to the list it empties: it stands under the findings, above the rule that starts
  // Kielen työkalut (under that section's hint it read as one of the language tools), and it is a button
  // with an edge, not a line of text
  const clear = stored && e('div', { className: 'faust-review__part' },
    e('button', { type: 'button', className: 'faust-btn faust-btn--sm', onClick: () => controller.clearCheck() }, TEXT.clear));

  return e('div', { ref: rootRef, className: 'faust-review' },
    e(Section, null,
      originPart,
      e('div', { className: 'faust-review__part' }, checkPart),
      e('div', { className: 'faust-review__part' }, scopePart),
      settings && e('div', { className: 'faust-review__part' }, settings),
      e('div', { className: 'faust-review__part' }, action),
      result.length > 0 && e('div', { className: 'faust-review__part' }, result)),
    e(Section, null,
      e('div', { className: 'faust-review__part' }, filterPart),
      list && e('div', { className: 'faust-review__part' }, list),
      clear),
    foot);
}
