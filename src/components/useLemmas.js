/**
 * src/components/useLemmas.js - Voikko's base forms in the React tree (long-manuscript stage P6).
 *
 *   const lemmas = useLemmas();
 *       { table, searchTable, stamp, available, known, enabled, active, reason, version }
 *       table        the lemma table mention matching reads, or null (no Voikko, or the setting is off)
 *       searchTable  the table whatever the setting says, or null without Voikko (Etsi ▸ Kaikki taivutusmuodot)
 *       stamp(id)    what a chapter's cached counts depend on (codex.js countMentions lemmaStamp)
 *       tableNow()   the table at the moment of the call, for a count that runs after a delay: it must read the
 *                    table the stamps of that moment belong to
 *       available    Voikko was found; known: the question has been answered; enabled: the setting
 *       The component renders again when the table grows, with the changes of a burst of batches (a book
 *       being analysed after it opened) gathered into one render.
 *
 *   useLemmaWarmup({ project, activeChapterId, activeText, projectKey })
 *       Called once, by the app. Keeps the cache warm: the open chapter at once, an edited chapter after a
 *       pause in typing, the other chapters one after another in the background, the names of Tarinakansio
 *       and the subjects of Jatkuvuuskirja as terms. Nothing here runs for a key press but the restart of a
 *       timer. Without Voikko, or with the setting off, it does nothing.
 *
 * The cache itself is src/services/language/lemmaCache.js (memory only; Jest tests it). Bundled with app.js by
 * webpack. Uses the global React like the rest of the app.
 */
import { getLemmaCache, createSweep, projectTerms } from '../services/language/lemmaCache.js';
import { flatChapters } from '../services/project/chapterTimes.js';

const { useEffect, useRef, useState } = React;

// The changes of a burst of batches are shown together
const RENDER_DELAY_MS = 120;
// The other chapters and the terms follow the project this long after its last change
const SWEEP_DELAY_MS = 2000;
// The first sweep of a project that was just opened
const FIRST_SWEEP_DELAY_MS = 400;

export function useLemmas() {
  const cache = getLemmaCache();
  const [, setTick] = useState(0);

  useEffect(() => {
    let timer = 0;
    let gone = false;
    const stop = cache.subscribe(() => {
      if (timer || gone) return;
      timer = setTimeout(() => {
        timer = 0;
        if (!gone) setTick(tick => tick + 1);
      }, RENDER_DELAY_MS);
    });
    // The first component to ask starts the question whether Voikko is there
    cache.detect().then(() => { if (!gone) setTick(tick => tick + 1); });
    return () => {
      gone = true;
      clearTimeout(timer);
      stop();
    };
  }, []);

  const snapshot = cache.snapshot();
  return {
    ...snapshot,
    table: cache.table(),
    searchTable: cache.table({ any: true }),
    stamp: cache.stamp,
    // The table as it is at the moment of the call. A count that reads a chapter's stamp reads the table with
    // it: the stamp is the cache's own at that moment, and the table of the last render may be an older one
    tableNow: () => cache.table()
  };
}

export function useLemmaWarmup({ project, activeChapterId, activeText, projectKey }) {
  const cache = getLemmaCache();
  const { active } = useLemmas();
  const projectRef = useRef(project);
  projectRef.current = project;
  // Which text each chapter was last handed over with (the same string again costs nothing; a chapter whose
  // batch failed is handed over again): lemmaCache.js createSweep
  const sweepRef = useRef(null);
  if (!sweepRef.current) sweepRef.current = createSweep(cache);
  const firstRef = useRef(true);

  // Another project: its chapters are other chapters
  useEffect(() => {
    cache.reset();
    sweepRef.current.reset();
    firstRef.current = true;
  }, [projectKey]);

  // A chapter is opened: its words are asked at once
  useEffect(() => {
    if (!active || activeChapterId == null) return;
    cache.warm(activeChapterId, typeof activeText === 'string' ? activeText : '');
  }, [active, activeChapterId, projectKey]);

  // The open chapter is edited: its new words are asked after a pause in typing
  useEffect(() => {
    if (!active || activeChapterId == null) return;
    cache.warmLater(activeChapterId, typeof activeText === 'string' ? activeText : '');
  }, [active, activeChapterId, activeText]);

  // The rest of the book and the terms follow the project after a longer pause: every chapter whose text is
  // not the one it was last handed over with gets its batch, one after another
  useEffect(() => {
    if (!active) return undefined;
    const delay = firstRef.current ? FIRST_SWEEP_DELAY_MS : SWEEP_DELAY_MS;
    const timer = setTimeout(() => {
      firstRef.current = false;
      const current = projectRef.current;
      cache.warmTerms(projectTerms(current));
      sweepRef.current.run(flatChapters(current && current.structure));
    }, delay);
    return () => clearTimeout(timer);
  }, [active, project && project.structure, project && project.codex, project && project.characters, projectKey]);
}
