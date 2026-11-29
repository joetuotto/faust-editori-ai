/**
 * src/components/LedgerPanel.js - Jatkuvuuskirja: the continuity ledger of a book (long-manuscript
 * stage P4).
 *
 *   LedgerPanel(props)
 *     open              false: nothing is drawn, the panel's state stays
 *     onClose()         the head's Sulje
 *     project, chapter  the project and the open chapter
 *     text              the open chapter's live text
 *     editorRef         the manuscript facade (value, selectionStart, selectionEnd)
 *     selection         { text, start, end } | null: the manuscript's selection as the app knows it
 *     updateChapter(chapterId, fn)   (chapter) => chapter, by id through the chapter tree; marks the project changed
 *     onReveal(chapterId, from, to, quote)  selects a passage in the manuscript, opening its chapter first
 *     onOpenCodexEntry(id)           the form of a Tarinakansio entry
 *     request           { tick, kind: 'selection' | 'new' | 'show', selection?: { text, start, end } }: a command
 *                       given outside the panel (the manuscript's context menu, a notice's Näytä); acted on when
 *                       the tick changes
 *     aiDisabled        "Tekoäly pois": Poimi kirjaukset is not there; the panel and its hand-made entries are
 *     aiConfig, onOpenAISettings     the model line
 *     run               null | { chapterId, batch, batches }: the extraction that runs now
 *     held              null | string: why Poimi kirjaukset waits (another AI command runs)
 *     onExtract(), onStop()          start the extraction of the open chapter; stop the running one
 *
 * Avoimet lupaukset lists every confirmed promise that is not marked Lunastettu, with its chapter (stage P5).
 * Merkitse lunastetuksi asks for the chapter where the promise is resolved (the open one is offered first) and
 * writes it to the entry (resolvePromise); a resolved promise says where, and can be opened again.
 *
 * A docked panel of the right column, in the slot of Kielen työkalut: app.js mounts it in
 * .faust-aipanel.faust-ledgerpanel and keeps it mounted. The extraction itself runs in the app (it
 * waits for, and holds, the other AI commands), so it goes on while the panel is closed.
 *
 * Nothing here writes manuscript text: the panel reads and writes chapter.ledger only. Every rule
 * (the entry's shape, confirming, the place of a quote, the link to Tarinakansio, the lists) is in
 * src/services/story/ledger.js, which Jest tests; this file draws them. Classes of
 * styles/faust-components.css; style objects hold layout only.
 *
 * Bundled with app.js by webpack. Uses the global React like the rest of the app.
 */
import { icons } from './icons.js';
import { Section, Callout, EmptyState, Segmented, IconButton } from './ui.js';
import { AiModelBadge } from './AiModelSettings.js';
import { getAIClient } from '../services/ai/aiClient.js';
import { formatCount } from '../services/format.fi.js';
import { MESSAGES } from '../services/ai/contextBuilder.js';
import { locateQuote } from '../editor/locateQuote.js';
import { folderName, TYPE_LABELS } from '../services/story/codex.js';
import { getLemmaCache } from '../services/language/lemmaCache.js';
import { useLemmas } from './useLemmas.js';
import {
  KINDS, KIND_LABELS, STATUS_LABELS, PROMISE_LABELS, LEDGER, LEDGER_TEXT, entryCount, normalizeLedger, sourceChanged,
  canConfirm, confirm as confirmEntry, reject, confirmAll, editEntry, addEntry, reanchorLedger, linkSubject, linkPicked, groupByKind, countLedger,
  needsReminder, bookLedger, openPromises, resolvePromise, resolveChoices, numberedChapters, chapterLabel
} from '../services/story/ledger.js';

const { createElement: e, Fragment, useState, useEffect, useLayoutEffect, useMemo, useRef } = React;

const VIEWS = [
  { value: 'chapter', label: 'Tämä luku' },
  { value: 'book', label: 'Koko kirja' },
  { value: 'promises', label: 'Avoimet lupaukset' }
];

const TEXT = {
  title: 'Jatkuvuuskirja',
  extract: 'Poimi kirjaukset',
  extracting: 'Poimitaan kirjauksia…',
  extractTip: 'Tekoäly lukee luvun tekstin ja ehdottaa siitä kirjauksia. Kirjaus on voimassa vasta, kun vahvistat sen.',
  extractHint: 'Poiminta löytää osan. Lisää puuttuvat itse.',
  elsewhere: 'Poiminta on käynnissä toisessa luvussa.',
  stop: 'Pysäytä',
  newEntry: 'Uusi kirjaus…',
  fromSelection: 'Kirjaa valinta…',
  fromSelectionTip: 'Tee valitusta tekstistä kirjaus. Valinta on kirjauksen lainaus.',
  confirm: 'Vahvista',
  edit: 'Muokkaa',
  reject: 'Hylkää',
  confirmAll: 'Vahvista kaikki',
  nothingToConfirm: 'Ehdotetuilla kirjauksilla ei ole lainausta luvun tekstissä.',
  showRejected: 'Näytä hylätyt',
  showQuote: 'Näytä kohta tekstissä',
  empty: 'Ei vielä kirjauksia.',
  emptyHint: 'Kirjaus on asia, jonka pitää pysyä samana luvusta toiseen: kuka on missä, kuka tietää mitä, ikä, väri, päivä tai annettu lupaus.',
  emptyBook: 'Ei vielä kirjauksia.',
  emptyBookHint: 'Kirjaukset tehdään luku kerrallaan näkymässä Tämä luku.',
  noPromises: 'Ei avoimia lupauksia.',
  noPromisesHint: 'Tässä näkyvät vahvistetut lupaukset, joita ei ole merkitty lunastetuiksi.',
  promisesHint: 'Lupaus on asia, joka pitää myöhemmin lunastaa. Kun tarina on lunastanut sen, merkitse se lunastetuksi.',
  resolve: 'Merkitse lunastetuksi',
  resolveWhere: 'Missä luvussa lupaus lunastetaan?',
  resolveTip: 'Merkitse lupaus lunastetuksi ja valitse luku, jossa se lunastetaan.',
  reopen: 'Merkitse avoimeksi',
  resolvedIn: (label) => `Lunastettu: ${label}`,
  formNew: 'Uusi kirjaus',
  formEdit: 'Muokkaa kirjausta',
  kind: 'Laji',
  subject: 'Kuka tai mikä',
  entry: 'Kirjaus',
  entryPlaceholder: 'Asia yhtenä virkkeenä',
  quote: 'Lainaus',
  quoteOptional: 'Lainaus (valinnainen)',
  quoteHint: 'Kohta luvun tekstistä sanasta sanaan.',
  note: 'Huomautus (valinnainen)',
  noLink: 'Ei kohdetta',
  cancel: 'Peruuta',
  create: 'Luo kirjaus',
  save: 'Tallenna',
  untitled: 'Nimetön luku',
  // Why Poimi kirjaukset is disabled while no model is chosen (menu spec B.8: <Verb> ensin …)
  noModel: 'Valitse ensin malli'
};

// Status chips, as the chapter's own status chips (visual foundations 4.4)
const STATUS_CHIP = {
  proposed: 'faust-chip faust-chip--hollow',
  confirmed: 'faust-chip faust-chip--success faust-chip--dot',
  rejected: 'faust-chip faust-chip--struck'
};

const DEPS = { locateQuote };
const NONE = [];
const asText = (value) => (typeof value === 'string' ? value : '');
// One line, as a quote is shown; the stored quote keeps its line breaks
const shownQuote = (quote) => asText(quote).replace(/\s+/g, ' ').trim();

// A chapter's stored entries on its stored text: what every write starts from
const storedLedger = (chapter) => reanchorLedger({ ledger: normalizeLedger(chapter.ledger) }, asText(chapter.content), DEPS);

// A selection without the spaces and line breaks at its ends, with its offsets
function trimmedSelection(selection) {
  if (!selection || typeof selection.text !== 'string') return null;
  const lead = selection.text.length - selection.text.trimStart().length;
  const quote = selection.text.trim();
  if (!quote || !Number.isInteger(selection.start)) return null;
  return { quote, from: selection.start + lead, to: selection.start + lead + quote.length };
}

function smallButton(label, onClick, options = {}) {
  const button = e('button', {
    type: 'button',
    className: 'faust-btn faust-btn--sm' + (options.quiet ? ' faust-btn--quiet' : '') + (options.primary ? ' faust-btn--primary' : ''),
    title: options.title || undefined,
    disabled: options.disabled,
    onClick
  }, label);
  // A disabled button shows no tooltip of its own: the span carries its reason (menu spec B.8)
  return options.disabled && options.title ? e('span', { title: options.title }, button) : button;
}

// ---------------------------------------------------------------------------
// The form: a new entry by hand, or an entry being edited
// ---------------------------------------------------------------------------

function EntryForm({ form, codex, folder, chapterTitle, onChange, onSave, onCancel }) {
  const firstRef = useRef(null);
  const boxRef = useRef(null);
  // The form opens with the caret in its first field and in view
  useLayoutEffect(() => {
    if (boxRef.current && typeof boxRef.current.scrollIntoView === 'function') boxRef.current.scrollIntoView({ block: 'nearest' });
    if (firstRef.current) firstRef.current.focus({ preventScroll: true });
  }, []);

  const entries = useMemo(() => codex
    .filter(entry => entry && typeof entry.id === 'string' && asText(entry.name).trim())
    .sort((a, b) => a.name.trim().localeCompare(b.name.trim(), 'fi')), [codex]);
  const isEdit = form.mode === 'edit';
  const tooLong = asText(form.quote).trim().length > LEDGER.QUOTE_MAX_CHARS;
  const blocked = !form.text.trim() ? LEDGER_TEXT.textMissing : tooLong ? LEDGER_TEXT.quoteTooLong : null;
  const submit = () => { if (!blocked) onSave(); };

  return e('form', {
    ref: boxRef,
    className: 'faust-ledger__form',
    'aria-label': isEdit ? TEXT.formEdit : `${TEXT.formNew}: ${chapterTitle}`,
    onSubmit: (ev) => { ev.preventDefault(); submit(); },
    // Esc leaves the form, and goes no further, while the focus is in it
    onKeyDown: (ev) => {
      if (ev.key !== 'Escape' || ev.defaultPrevented) return;
      ev.preventDefault();
      ev.stopPropagation();
      onCancel();
    }
  },
    e('div', { className: 'faust-section__title', role: 'heading', 'aria-level': 4 }, isEdit ? TEXT.formEdit : TEXT.formNew),
    // The selection is the quote: shown, not typed
    form.mode === 'selection' && e('div', { className: 'faust-quote faust-ledger__picked' }, `”${shownQuote(form.quote)}”`),
    e('div', { className: 'faust-field' },
      e('span', { className: 'faust-field__label' }, TEXT.kind),
      e(Segmented, {
        label: TEXT.kind,
        value: form.kind,
        onChange: (kind) => onChange({ kind }),
        items: KINDS.map(kind => ({ value: kind, label: KIND_LABELS[kind] }))
      })),
    e('label', { className: 'faust-field' },
      e('span', { className: 'faust-field__label' }, TEXT.subject),
      e('input', {
        ref: firstRef,
        className: 'faust-input faust-input--sm faust-input--author',
        value: form.subject,
        maxLength: LEDGER.SUBJECT_MAX_CHARS,
        onChange: (ev) => onChange({ subject: ev.target.value })
      })),
    entries.length > 0 && e('label', { className: 'faust-field' },
      e('span', { className: 'faust-field__label' }, folder === 'Käsikirjoituksen kansio' ? 'Käsikirjoituksen kansion kohde' : 'Tarinakansion kohde'),
      e('select', {
        className: 'faust-select faust-select--sm',
        value: form.subjectId || '',
        onChange: (ev) => onChange({ subjectId: ev.target.value || null, linkTouched: true })
      },
        e('option', { value: '' }, TEXT.noLink),
        entries.map(entry => e('option', { key: entry.id, value: entry.id },
          `${entry.name.trim()} (${(TYPE_LABELS[entry.type] || '').toLowerCase() || 'kohde'})`)))),
    e('label', { className: 'faust-field' },
      e('span', { className: 'faust-field__label' }, TEXT.entry),
      e('textarea', {
        className: 'faust-textarea faust-textarea--author faust-textarea--fit',
        rows: 2,
        value: form.text,
        maxLength: LEDGER.TEXT_MAX_CHARS,
        placeholder: TEXT.entryPlaceholder,
        onChange: (ev) => onChange({ text: ev.target.value }),
        // An entry is one sentence: Enter saves it
        onKeyDown: (ev) => {
          if (ev.key !== 'Enter' || ev.shiftKey || ev.nativeEvent.isComposing) return;
          ev.preventDefault();
          submit();
        }
      })),
    form.mode !== 'selection' && e('label', { className: 'faust-field' },
      e('span', { className: 'faust-field__label' }, isEdit ? TEXT.quote : TEXT.quoteOptional),
      e('textarea', {
        className: 'faust-textarea faust-textarea--author faust-textarea--fit',
        rows: 2,
        value: form.quote,
        onChange: (ev) => onChange({ quote: ev.target.value })
      }),
      e('span', { className: 'faust-field__hint' }, TEXT.quoteHint)),
    isEdit && e('label', { className: 'faust-field' },
      e('span', { className: 'faust-field__label' }, TEXT.note),
      e('input', {
        className: 'faust-input faust-input--sm faust-input--author',
        value: form.note,
        maxLength: LEDGER.NOTE_MAX_CHARS,
        onChange: (ev) => onChange({ note: ev.target.value })
      })),
    (form.error || tooLong) && e('div', { className: 'faust-field__error', role: 'alert' }, tooLong ? LEDGER_TEXT.quoteTooLong : form.error),
    e('div', { className: 'faust-ledger__foot' },
      e('button', { type: 'button', className: 'faust-btn faust-btn--sm faust-btn--quiet', onClick: onCancel }, TEXT.cancel),
      e('span', { title: blocked || undefined },
        e('button', { type: 'submit', className: 'faust-btn faust-btn--sm faust-btn--primary', disabled: !!blocked, title: blocked || undefined },
          isEdit ? TEXT.save : TEXT.create)))
  );
}

// ---------------------------------------------------------------------------
// The panel
// ---------------------------------------------------------------------------

export function LedgerPanel(props) {
  const {
    open, onClose, project, chapter, text = '', editorRef, selection, updateChapter, onReveal, onOpenCodexEntry,
    request, aiDisabled, aiConfig, onOpenAISettings, run, held, onExtract, onStop
  } = props;

  const [view, setView] = useState('chapter');
  const [showRejected, setShowRejected] = useState(false);
  const [form, setForm] = useState(null);
  // Merkitse lunastetuksi of one promise: { entryId, ownerId, chosen }, while its chapter is being asked
  const [resolving, setResolving] = useState(null);
  const lastKindRef = useRef('fact');
  const formCountRef = useRef(0);
  const panelRef = useRef(null);
  const bodyRef = useRef(null);               // the scrolling part: one element for the three views
  const closedFormRef = useRef(null);         // the form that just closed: where the focus goes back to
  // Another view opens from its top: the three share one scrolling element, which would keep the place the
  // view before was read to. Set before the view is drawn, so a form that opens with it can still bring itself into sight
  const showView = (next) => {
    if (next !== view && bodyRef.current) bodyRef.current.scrollTop = 0;
    setView(next);
  };

  const chapterId = chapter ? chapter.id : null;
  const chapterTitle = (chapter && asText(chapter.title).trim()) || TEXT.untitled;
  const codex = project && Array.isArray(project.codex) ? project.codex : NONE;
  // Voikko's base forms, when the app has them: the link of a name to Tarinakansio reads them (stage P6)
  const { table: lemmaTable, active: lemmaActive } = useLemmas();
  const folder = folderName(project);
  const codexById = useMemo(() => new Map(codex.filter(entry => entry && entry.id).map(entry => [entry.id, entry])), [codex]);

  // The open chapter's entries on its live text: an entry whose words are not there reads Lähde muuttunut
  const stored = chapter ? chapter.ledger : null;
  const entries = useMemo(
    () => (open && chapter ? reanchorLedger({ ledger: normalizeLedger(stored) }, text, DEPS) : NONE),
    [open, stored, text, chapterId]
  );
  const counts = useMemo(() => countLedger(entries), [entries]);
  const groups = useMemo(() => groupByKind(entries, { rejected: showRejected }), [entries, showRejected]);
  const book = useMemo(
    () => (open && view === 'book' ? bookLedger(project, { rejected: showRejected }) : NONE),
    [open, view, project && project.structure, showRejected]
  );
  const promises = useMemo(
    () => (open && view === 'promises' ? openPromises(project) : NONE),
    [open, view, project && project.structure]
  );
  // The chapters by id, as the book numbers them: where a resolved promise says it was resolved
  const chapterNames = useMemo(
    () => new Map(open ? numberedChapters(project).map(item => [item.id, chapterLabel(item)]) : NONE),
    [open, project && project.structure]
  );

  // ---------------------------------------------------------------------------------------------
  // Writes: chapter.ledger only
  // ---------------------------------------------------------------------------------------------
  const write = (id, change) => updateChapter(id, (ch) => {
    const before = storedLedger(ch);
    const next = change(before, ch);
    return next === before ? ch : { ...ch, ledger: next };
  });
  const now = () => new Date().toISOString();

  const openForm = (values) => {
    formCountRef.current += 1;
    setForm({
      key: formCountRef.current, mode: 'new', chapterId, entryId: null, kind: lastKindRef.current, subject: '', subjectId: null,
      linkTouched: false, text: '', quote: '', from: null, to: null, note: '', error: null, ...values
    });
  };
  const openNew = () => openForm({ mode: 'new' });
  const openFromSelection = (picked) => {
    // The editor's selection as it is now; what the app knew of it otherwise
    const editor = editorRef && editorRef.current;
    let live = null;
    if (editor && typeof editor.value === 'string' && Number.isInteger(editor.selectionStart) && editor.selectionEnd > editor.selectionStart) {
      live = { text: editor.value.slice(editor.selectionStart, editor.selectionEnd), start: editor.selectionStart, end: editor.selectionEnd };
    }
    const place = trimmedSelection(picked || live || selection);
    if (!place) {
      openNew();
      return;
    }
    openForm({ mode: 'selection', ...place });
  };
  // A link the author picked stays until the author changes it. A link that is what the name gives by itself is
  // automatic: when the name is corrected (a model's KUKA can be the wrong person), the link follows the new name
  const openEdit = (entry, ownerId) => openForm({
    mode: 'edit', chapterId: ownerId, entryId: entry.id, kind: entry.kind, subject: entry.subject, subjectId: entry.subjectId,
    linkTouched: linkPicked(entry.subject, entry.subjectId, codex, lemmaTable), text: entry.text, quote: entry.quote, from: entry.from, to: entry.to,
    note: entry.note
  });

  const closeForm = () => {
    closedFormRef.current = form ? { mode: form.mode, entryId: form.entryId } : null;
    setForm(null);
  };
  // A closed form leaves the focus somewhere the next key means something: an entry made of a selection gives it
  // back to the manuscript (select, record, select again), any other form to the button that opened it
  useEffect(() => {
    const was = closedFormRef.current;
    if (form || !was) return;
    closedFormRef.current = null;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const editor = editorRef && editorRef.current;
    const root = panelRef.current;
    const opener = root && (was.mode === 'edit'
      ? Array.from(root.querySelectorAll('.faust-ledger__entry')).filter(el => el.getAttribute('data-id') === was.entryId)
        .map(el => el.querySelector('.faust-ledger__edit'))[0]
      : root.querySelector('.faust-ledger__new'));
    if (was.mode !== 'selection' && opener) opener.focus({ preventScroll: true });
    else if (editor && typeof editor.focus === 'function') editor.focus();
  }, [form]);

  // A typed name links itself to Tarinakansio until the author picks the link by hand. With Voikko's base forms
  // (stage P6) an inflected name whose stem changes links too (Pekan → Pekka, with no stem given as an alias)
  const changeForm = (patch) => setForm((current) => {
    if (!current) return current;
    const next = { ...current, ...patch, error: null };
    if (typeof patch.subject === 'string' && !next.linkTouched) next.subjectId = linkSubject(patch.subject, codex, lemmaTable);
    return next;
  });
  // The words of a typed name are asked of Voikko after a pause in typing (they may stand nowhere in the text),
  // and a link nobody picked by hand follows the answer
  const formSubject = form && !form.linkTouched ? asText(form.subject).trim() : '';
  useEffect(() => {
    if (!formSubject || !lemmaActive) return undefined;
    const timer = setTimeout(() => { getLemmaCache().warmTerms([formSubject]); }, 400);
    return () => clearTimeout(timer);
  }, [formSubject, lemmaActive]);
  useEffect(() => {
    setForm((current) => {
      if (!current || current.linkTouched) return current;
      const id = linkSubject(current.subject, codex, lemmaTable);
      return id === current.subjectId ? current : { ...current, subjectId: id };
    });
  }, [lemmaTable]);

  const saveForm = () => {
    if (!form) return;
    lastKindRef.current = form.kind;

    if (form.mode === 'edit') {
      const patch = { kind: form.kind, subject: form.subject, subjectId: form.subjectId, text: form.text, quote: form.quote, note: form.note };
      write(form.chapterId, (ledger, ch) => editEntry(ledger, form.entryId, patch, { text: asText(ch.content), deps: DEPS }));
      closeForm();
      return;
    }

    const fields = {
      kind: form.kind, subject: form.subject, subjectId: form.subjectId, text: form.text, quote: form.quote,
      from: form.from, to: form.to
    };
    const meta = { codex, lemmas: lemmaTable, deps: DEPS };
    // A new entry is made in the open chapter. Checked first on what is on screen: a refusal is said in
    // the form, and nothing is written
    const check = form.chapterId === chapterId && chapter ? addEntry({ ...chapter, content: text }, fields, meta) : null;
    if (check && !check.entry) {
      const error = check.reason === 'quote' ? LEDGER_TEXT.quoteNotFound : check.reason === 'long' ? LEDGER_TEXT.quoteTooLong : LEDGER_TEXT.textMissing;
      setForm(current => (current ? { ...current, error } : current));
      return;
    }
    const at = now();
    updateChapter(form.chapterId, (ch) => {
      const made = addEntry(ch, fields, { ...meta, now: at });
      return made.entry ? { ...ch, ledger: made.ledger } : ch;
    });
    closeForm();
  };

  // A command given outside the panel: Kirjaa valinta… of the manuscript's context menu ('selection', or 'new'
  // when nothing was selected after all), or Näytä of an extraction's notice ('show': the open chapter's list)
  const requestSeenRef = useRef(request ? request.tick : 0);
  useEffect(() => {
    if (!request || request.tick === requestSeenRef.current) return;
    requestSeenRef.current = request.tick;
    showView('chapter');
    if (request.kind === 'selection') openFromSelection(request.selection);
    else if (request.kind === 'new') openNew();
  }, [request && request.tick]);

  // A new entry's form belongs to the chapter it was opened in: another chapter closes it
  useEffect(() => {
    if (form && form.mode !== 'edit' && form.chapterId !== chapterId) setForm(null);
  }, [chapterId]);

  if (!open) return null;

  // ---------------------------------------------------------------------------------------------
  // Drawing
  // ---------------------------------------------------------------------------------------------
  const head = e('div', { className: 'faust-panel__head' },
    e('span', { className: 'faust-panel__title' }, icons.book({ size: 16 }), TEXT.title),
    e(IconButton, { icon: 'close', size: 'sm', label: 'Sulje', title: 'Sulje', onClick: onClose }));

  const views = e('div', { className: 'faust-ledger__views' },
    e(Segmented, { value: view, onChange: showView, items: VIEWS, label: 'Näkymä' }));

  const formFor = (ownerTitle) => e(EntryForm, {
    key: form.key, form, codex, folder, chapterTitle: ownerTitle, onChange: changeForm, onSave: saveForm, onCancel: closeForm
  });

  // One entry. ownerId: its chapter
  const row = (entry, ownerId, ownerTitle) => {
    if (form && form.mode === 'edit' && form.entryId === entry.id) return e(Fragment, { key: entry.id }, formFor(ownerTitle));
    const changed = sourceChanged(entry);
    const linked = entry.subjectId ? codexById.get(entry.subjectId) : null;
    const quote = shownQuote(entry.quote);
    const canShow = entry.located && typeof onReveal === 'function';
    // Not a filled button: the panel has one primary action, and a list of proposals would have one per row
    const statusButton = entry.status !== 'confirmed' && smallButton(TEXT.confirm, () => write(ownerId, ledger => confirmEntry(ledger, entry.id, now())), {
      disabled: !canConfirm(entry),
      title: canConfirm(entry) ? undefined : LEDGER_TEXT.cannotConfirm
    });
    // A confirmed promise is open until the author marks it resolved; a resolved one can be opened again
    const promise = entry.kind === 'promise' && entry.status === 'confirmed';
    const asking = promise && resolving && resolving.entryId === entry.id ? resolving : null;
    const choices = asking ? resolveChoices(project, ownerId, chapterId) : null;
    const resolvedWhere = promise && entry.resolved && entry.resolvedIn ? chapterNames.get(entry.resolvedIn) : null;

    return e('div', { key: entry.id, className: 'faust-ledger__entry', 'data-status': entry.status, 'data-id': entry.id },
      e('div', { className: 'faust-ledger__meta' },
        e('span', { className: 'faust-label' }, KIND_LABELS[entry.kind]),
        entry.subject && (linked && onOpenCodexEntry
          ? e('button', {
            type: 'button',
            className: 'faust-ledger__subject faust-ledger__subject--linked',
            title: folder === 'Käsikirjoituksen kansio' ? 'Avaa kohde Käsikirjoituksen kansiossa' : 'Avaa kohde Tarinakansiossa',
            onClick: () => onOpenCodexEntry(linked.id)
          }, entry.subject)
          : e('span', { className: 'faust-ledger__subject' }, entry.subject)),
        e('span', { className: STATUS_CHIP[entry.status] }, STATUS_LABELS[entry.status]),
        entry.kind === 'promise' && entry.status === 'confirmed' && e('span', {
          className: entry.resolved ? 'faust-chip faust-chip--success' : 'faust-chip faust-chip--accent'
        }, entry.resolved ? PROMISE_LABELS.resolved : PROMISE_LABELS.open),
        changed && e('span', { className: 'faust-chip faust-chip--warning', title: LEDGER_TEXT.changedTip }, LEDGER_TEXT.changed)),
      e('div', { className: 'faust-ledger__text' }, entry.text),
      quote
        ? (canShow
          ? e('button', {
            type: 'button',
            className: 'faust-ledger__quote',
            title: TEXT.showQuote,
            onClick: () => onReveal(ownerId, entry.from, entry.to, entry.quote)
          }, `”${quote}”`)
          : e('div', { className: 'faust-ledger__quote' }, `”${quote}”`))
        : e('div', null, e('span', { className: 'faust-chip faust-chip--plain', title: LEDGER_TEXT.noQuoteTip }, LEDGER_TEXT.noQuote)),
      entry.note && e('div', { className: 'faust-meta' }, entry.note),
      resolvedWhere && e('div', { className: 'faust-meta' }, TEXT.resolvedIn(resolvedWhere)),
      asking
        // Where the promise is resolved: the open chapter first, when the promise was given in it or before it
        ? e('form', {
          className: 'faust-ledger__resolve',
          onSubmit: (ev) => {
            ev.preventDefault();
            if (asking.chosen) write(ownerId, ledger => resolvePromise(ledger, entry.id, asking.chosen));
            setResolving(null);
          },
          onKeyDown: (ev) => {
            if (ev.key !== 'Escape' || ev.defaultPrevented) return;
            ev.preventDefault();
            ev.stopPropagation();
            setResolving(null);
          }
        },
          e('label', { className: 'faust-field' },
            e('span', { className: 'faust-field__label' }, TEXT.resolveWhere),
            e('select', {
              className: 'faust-select faust-select--sm',
              autoFocus: true,
              value: asking.chosen || '',
              onChange: (ev) => setResolving(current => (current ? { ...current, chosen: ev.target.value } : current))
            }, choices.options.map(option => e('option', { key: option.id, value: option.id }, option.label)))),
          e('div', { className: 'faust-ledger__foot' },
            e('button', { type: 'button', className: 'faust-btn faust-btn--sm faust-btn--quiet', onClick: () => setResolving(null) }, TEXT.cancel),
            e('button', { type: 'submit', className: 'faust-btn faust-btn--sm faust-btn--primary', disabled: !asking.chosen }, TEXT.resolve)))
        : e('div', { className: 'faust-ledger__actions' },
          statusButton,
          promise && !entry.resolved && smallButton(TEXT.resolve, () => setResolving({
            entryId: entry.id, ownerId, chosen: resolveChoices(project, ownerId, chapterId).chosen
          }), { title: TEXT.resolveTip }),
          promise && entry.resolved && smallButton(TEXT.reopen, () => write(ownerId, ledger => resolvePromise(ledger, entry.id, null)), { quiet: true }),
          e('button', { type: 'button', className: 'faust-btn faust-btn--sm faust-ledger__edit', onClick: () => openEdit(entry, ownerId) }, TEXT.edit),
          entry.status !== 'rejected' && smallButton(TEXT.reject, () => write(ownerId, ledger => reject(ledger, entry.id, now())), { quiet: true })));
  };

  const grouped = (list, ownerId, ownerTitle) => list.map(group => e('div', { key: group.kind, className: 'faust-ledger__group' },
    e('div', { className: 'faust-label faust-ledger__grouphead' },
      group.label,
      e('span', { className: 'faust-chip faust-chip--count' }, formatCount(group.items.length))),
    e('div', { className: 'faust-ledger__entries' }, group.items.map(entry => row(entry, ownerId, ownerTitle)))));

  const rejectedSwitch = (n) => (n > 0 ? e('label', { className: 'faust-check' },
    e('input', { type: 'checkbox', checked: showRejected, onChange: (ev) => setShowRejected(ev.target.checked) }),
    `${TEXT.showRejected} (${formatCount(n)})`) : null);

  // --- Tämä luku ---
  const chapterBody = () => {
    if (!chapter) return e(EmptyState, { size: 'compact', title: TEXT.empty });
    const noAI = chapter.noAI === true;
    const mine = run && run.chapterId === chapterId ? run : null;
    const other = run && run.chapterId !== chapterId ? run : null;
    const picked = trimmedSelection(selection);
    // Without a model the run would only end in a failure: the button says what to do first
    const noModel = !aiDisabled && !getAIClient().modelFor('analysis');
    const reason = noAI ? MESSAGES.noAI : other ? TEXT.elsewhere : held ? `${TEXT.extract}: ${held}` : noModel ? TEXT.noModel : null;

    // The panel's one primary action; while a form is open the form's own button is
    const extractButton = e('button', {
      type: 'button',
      className: 'faust-btn faust-btn--block' + (form ? '' : ' faust-btn--primary'),
      title: reason || TEXT.extractTip,
      disabled: !!reason || !!mine,
      'aria-busy': mine ? true : undefined,
      onClick: onExtract
    }, mine ? e('span', { className: 'faust-spinner faust-spinner--sm' }) : icons.star8({ size: 14 }), mine ? TEXT.extracting : TEXT.extract);

    const extraction = !aiDisabled && e('div', { className: 'faust-ledger__stack' },
      reason ? e('span', { title: reason, style: { display: 'block' } }, extractButton) : extractButton,
      mine && e('div', { className: 'faust-ledger__buttons', role: 'status' },
        e('span', { className: 'faust-meta' }, mine.batches > 1 ? `Erä ${formatCount(Math.max(1, mine.batch))}/${formatCount(mine.batches)}` : 'Tekoäly lukee lukua…'),
        smallButton(TEXT.stop, onStop, { quiet: true })),
      other && e('div', { className: 'faust-ledger__buttons', role: 'status' },
        e('span', { className: 'faust-meta' }, TEXT.elsewhere),
        smallButton(TEXT.stop, onStop, { quiet: true })),
      // A chapter that is never sent says so in words, not only in the disabled button's tooltip
      e('div', { className: 'faust-field__hint' }, noAI ? MESSAGES.noAI : TEXT.extractHint),
      !noAI && e(AiModelBadge, { role: 'analysis', onOpenSettings: onOpenAISettings, config: aiConfig }));

    const byHand = e('div', { className: 'faust-ledger__buttons' },
      e('button', { type: 'button', className: 'faust-btn faust-btn--sm faust-ledger__new', onClick: openNew }, TEXT.newEntry),
      picked && smallButton(TEXT.fromSelection, () => openFromSelection(null), { title: TEXT.fromSelectionTip }));

    const summary = counts.shown > 0 && e('div', { className: 'faust-meta' },
      [entryCount(counts.shown),
        counts.proposed > 0 ? `ehdotettuja ${formatCount(counts.proposed)}` : null,
        counts.confirmed > 0 ? `vahvistettuja ${formatCount(counts.confirmed)}` : null,
        counts.changed > 0 ? `lähde muuttunut ${formatCount(counts.changed)}` : null].filter(Boolean).join(' · '));

    const bulk = counts.proposed > 0 && (counts.confirmable > 0
      ? e('button', {
        type: 'button',
        className: 'faust-btn faust-btn--block',
        onClick: () => write(chapterId, ledger => confirmAll(ledger, now()))
      }, icons.checkAll({ size: 14 }), `${TEXT.confirmAll} (${formatCount(counts.confirmable)})`)
      : e('span', { title: TEXT.nothingToConfirm, style: { display: 'block' } },
        e('button', { type: 'button', className: 'faust-btn faust-btn--block', disabled: true, title: TEXT.nothingToConfirm }, TEXT.confirmAll)));

    const adding = form && form.mode !== 'edit' && form.chapterId === chapterId;
    return e(Fragment, null,
      e(Section, { title: `Kirjaukset: ${chapterTitle}` },
        e('div', { className: 'faust-ledger__stack' },
          extraction,
          byHand,
          adding && formFor(chapterTitle),
          needsReminder(chapter) && e(Callout, { role: 'hint' }, LEDGER_TEXT.reminder),
          summary,
          bulk)),
      counts.shown === 0 && !(showRejected && counts.rejected > 0)
        ? e(Section, null, e(EmptyState, { size: 'compact', title: TEXT.empty, hint: TEXT.emptyHint }), rejectedSwitch(counts.rejected))
        : e(Section, null, grouped(groups, chapterId, chapterTitle), rejectedSwitch(counts.rejected)));
  };

  // --- Koko kirja ---
  const bookBody = () => {
    const total = book.reduce((sum, item) => sum + item.entries.filter(entry => entry.status !== 'rejected').length, 0);
    const rejected = rejectedInBook(project);
    if (book.length === 0) {
      return e(Section, null, e(EmptyState, { size: 'compact', title: TEXT.emptyBook, hint: TEXT.emptyBookHint }), rejectedSwitch(rejected));
    }
    return e(Fragment, null,
      e(Section, null,
        e('div', { className: 'faust-meta' }, `${entryCount(total)} · lukuja ${formatCount(book.length)}`)),
      book.map(item => e(Section, { key: item.chapterId, title: item.label },
        // The open chapter's entries stand on its live text, as in Tämä luku
        grouped(groupByKind(item.chapterId === chapterId ? entries : item.entries, { rejected: showRejected }),
          item.chapterId, item.title || TEXT.untitled))),
      rejected > 0 && e(Section, null, rejectedSwitch(rejected)));
  };

  // --- Avoimet lupaukset ---
  const promisesBody = () => {
    if (promises.length === 0) {
      return e(Section, null, e(EmptyState, { size: 'compact', title: TEXT.noPromises, hint: TEXT.noPromisesHint }));
    }
    return e(Section, { title: `Avoimet lupaukset (${formatCount(promises.length)})` },
      e('div', { className: 'faust-field__hint' }, TEXT.promisesHint),
      e('div', { className: 'faust-ledger__entries' }, promises.map(item => e(Fragment, { key: item.entry.id },
        e('div', { className: 'faust-meta faust-ledger__where' }, item.label),
        row(item.entry, item.chapterId, item.title || TEXT.untitled)))));
  };

  const body = view === 'book' ? bookBody() : view === 'promises' ? promisesBody() : chapterBody();
  return e('div', { className: 'faust-panel', ref: panelRef },
    head,
    views,
    e('div', { className: 'faust-panel__body', ref: bodyRef, role: 'region', 'aria-label': (VIEWS.find(item => item.value === view) || {}).label }, body));
}

// How many rejected entries the whole book holds (the switch of Koko kirja says it)
function rejectedInBook(project) {
  let n = 0;
  for (const item of bookLedger(project, { rejected: true })) n += item.entries.filter(entry => entry.status === 'rejected').length;
  return n;
}
