/**
 * src/components/SearchFormsList.js - Etsi ▸ Kaikki taivutusmuodot (long-manuscript stage P7).
 *
 *   SearchFormsOption({ checked, available, known, onChange })
 *       The option of the Etsi popover: `Kaikki taivutusmuodot`. Without Voikko it is disabled and says why
 *       (`Vaatii Voikon.`, menu spec B.8); before the question whether Voikko is there has been answered it is
 *       disabled with `Tarkistetaan, onko Voikko asennettu…` (P11 follow-up 2).
 *   SearchFormsProgress({ progress })
 *       The line shown while the chapters that were not analysed yet are read into words: `Tunnistetaan
 *       taivutusmuotoja… Luku 3/12`. The app stays usable meanwhile; the line is a live region.
 *   SearchFormsNote({ note })
 *       What a search says when Voikko did not answer for every chapter (the hits are then by the prefix rule).
 *   SearchFormsList({ results, currentIndex, onOpen })
 *       The hits by chapter, each with the words around it; the forms the search found on the first line. A
 *       press on a hit calls onOpen(index) with the hit's place in `results` (the app opens the chapter and
 *       shows the passage, as Seuraava does). A chapter's name is a button that opens the chapter's first hit,
 *       so a chapter whose hits fell past the list's limit can still be reached from the list. The current
 *       hit is marked and kept in view; when it has no row, its chapter's name is marked.
 *   useFormSearch({ getChapters, snippet, onResults })
 *       → { busy, progress, note, start(term), cancel() }. The run of a search for the Etsi popover: the
 *       controller of lemmaSearch.js (createFormSearch) over the app's lemma cache, its state as React state.
 *       The three functions are read when the search needs them, from the render that is then the latest: a
 *       search waits for Voikko, and the author may open another chapter meanwhile.
 *
 * What is searched, how the hits are grouped and how a search is run and given up is in
 * src/services/language/lemmaSearch.js, which Jest tests; this file draws and holds the state. Classes of
 * styles/faust-components.css; style objects hold layout only.
 *
 * Bundled with app.js by webpack. Uses the global React like the rest of the app.
 */
import { icons } from './icons.js';
import { Callout } from './ui.js';
import { formatCount } from '../services/format.fi.js';
import { groupByChapter, formsFound, hitMoved, createFormSearch, LEMMA_SEARCH_TEXT as TEXT } from '../services/language/lemmaSearch.js';
import { getLemmaCache } from '../services/language/lemmaCache.js';

const { createElement: e, useEffect, useMemo, useRef, useState } = React;

// The forms named on the first line: the most frequent ones (a word of a novel can have twenty)
const FORMS_SHOWN = 8;

export function SearchFormsOption({ checked, available, known, onChange }) {
  // Before Voikko's first answer the box waits with its reason, then without Voikko it says what it needs
  const reason = !known ? TEXT.checking : !available ? TEXT.needsVoikko : null;
  // The option takes the whole width of the options grid: its words do not widen the first column, so the
  // options above it stay on their lines
  return e('label', { className: 'faust-check', title: reason || TEXT.optionTip, style: { gridColumn: '1 / -1' } },
    e('input', {
      id: 'search-all-forms',
      name: 'searchAllForms',
      type: 'checkbox',
      checked: !!checked && !!available,
      disabled: !available,
      onChange: (ev) => onChange(ev.target.checked)
    }),
    TEXT.option,
    // The reason is on the page, not only in a tooltip: a disabled box shows none of its own
    reason && e('span', { className: 'faust-check__hint' }, reason));
}

export function SearchFormsProgress({ progress }) {
  if (!progress) return null;
  return e('div', { className: 'faust-meta', role: 'status', style: { display: 'flex', alignItems: 'center', gap: 'var(--sp-2)' } },
    e('span', { className: 'faust-spinner faust-spinner--sm', 'aria-hidden': 'true' }),
    TEXT.progress(formatCount(progress.done), formatCount(progress.total)));
}

/** What a search that Voikko did not answer says: the hits are then those of the prefix rule. */
export function SearchFormsNote({ note }) {
  return note ? e(Callout, { role: 'warning' }, note) : null;
}

export function useFormSearch({ getChapters, snippet, onResults }) {
  // What the search reads and whom it tells, as of the latest render
  const latest = useRef(null);
  latest.current = { getChapters, snippet, onResults };
  const [state, setState] = useState({ busy: false, progress: null, note: null });
  const goneRef = useRef(false);
  const searchRef = useRef(null);
  if (!searchRef.current) {
    searchRef.current = createFormSearch({
      cache: getLemmaCache(),
      getChapters: () => latest.current.getChapters(),
      snippet: (...args) => latest.current.snippet(...args),
      onResults: (term, results) => { if (!goneRef.current) latest.current.onResults(term, results); },
      onState: (next) => { if (!goneRef.current) setState(next); }
    });
  }
  useEffect(() => {
    goneRef.current = false;
    return () => {
      goneRef.current = true;
      searchRef.current.cancel();
    };
  }, []);
  return { ...state, start: searchRef.current.start, cancel: searchRef.current.cancel };
}

export function SearchFormsList({ results, currentIndex, onOpen }) {
  const rootRef = useRef(null);
  const { groups, listed, total } = useMemo(() => groupByChapter(results), [results]);
  const forms = useMemo(() => formsFound(results), [results]);

  // Seuraava and Edellinen move the current hit: its row comes into view in the list. A new list with the same current
  // hit (the search repeated while the author types) leaves the list where the author scrolled it (review C-08 c)
  const shownHitRef = useRef(undefined);
  useEffect(() => {
    const hit = results[currentIndex] || null;
    const first = shownHitRef.current === undefined;
    const moved = first || hitMoved(shownHitRef.current, hit);
    shownHitRef.current = hit;
    if (!moved) return;
    const row = rootRef.current && rootRef.current.querySelector('[aria-current="true"]');
    if (row && row.scrollIntoView) row.scrollIntoView({ block: 'nearest' });
  }, [currentIndex, results]);

  if (total === 0) return null;
  const shown = forms.slice(0, FORMS_SHOWN);
  const formLine = `${TEXT.forms} ${shown.map(item => `${item.form} ${formatCount(item.count)}`).join(' · ')}${forms.length > shown.length ? ' …' : ''}`;

  return e('div', {
    ref: rootRef,
    role: 'group',
    'aria-label': TEXT.listLabel,
    style: { display: 'flex', flexDirection: 'column', gap: 'var(--sp-2)' }
  },
    e('div', { className: 'faust-meta', style: { overflowWrap: 'anywhere' } }, formLine),
    groups.map(group => e('div', { key: String(group.chapterId), style: { display: 'flex', flexDirection: 'column', gap: 'var(--sp-half)' } },
      // The chapter, as the hit line of the plain search names it, and how many hits it has. A press opens the
      // chapter's first hit: the way to a chapter whose hits the list leaves out (past its limit). The name is
      // marked when the current hit is one of those.
      e('button', {
        type: 'button',
        className: 'faust-row faust-find__chapter',
        title: TEXT.openChapter,
        'aria-current': results[currentIndex] && results[currentIndex].chapterId === group.chapterId
          && !group.hits.some(hit => hit.index === currentIndex) ? 'true' : undefined,
        onClick: () => onOpen(group.first)
      },
        icons.hexagon({ size: 12 }),
        e('span', { style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `Luku: ${group.chapterTitle}`),
        e('span', { className: 'faust-chip faust-chip--count' }, formatCount(group.count))),
      group.hits.map(({ index, result }) => {
        const current = index === currentIndex;
        const context = result.context || { before: '', hit: result.text, after: '' };
        return e('button', {
          key: index,
          type: 'button',
          className: 'faust-row faust-row--two',
          'aria-current': current ? 'true' : undefined,
          onClick: () => onOpen(index)
        },
          e('span', { className: 'faust-row__text' },
            e('span', { className: 'faust-quote faust-clamp-2' },
              `…${context.before}`,
              e('mark', { className: `faust-mark ${current ? 'faust-mark--search-current' : 'faust-mark--search'}` }, context.hit),
              `${context.after}…`)));
      }))),
    listed < total && e('div', { className: 'faust-field__hint' }, TEXT.capped(formatCount(listed))));
}
