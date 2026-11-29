/**
 * src/components/AiUsageLogSection.js — Tekoälyn käyttö in Projektin asetukset (report 4.12, stage I-03).
 *
 *   AiUsageLogSection({ log, projectTitle, chapters })
 *     log           project.aiLog (src/services/ai/usageLog.js; an old file may have none)
 *     projectTitle  the project's name, for the export's head and its file name
 *     chapters      [{ id, title }]: the export names each chapter by its title now
 *
 * The start date, the three counts, the coverage note and Vie tekstinä…. The export goes through
 * the main process's save dialog; its outcome is a notification (reconcile R-72), never a line here.
 * Composition of visual foundations entry VF-31: Section, .faust-kv rows, .faust-field__hint.
 *
 * Under the counts a closed disclosure `Viimeisimmät pyynnöt` lists the newest request rows (usageLog.js
 * recentRequests; long-manuscript P10 follow-up, P-4): each with its outcome in words, the author's instruction and,
 * for a question of Liminal Engine with its tools, what it read (`Liminal Engine luki: …`) and could not read. Closed,
 * the section is one line longer; the whole log, decisions included, stays in the export.
 *
 * Bundled with app.js by webpack. Uses the global React like the rest of the app.
 */
import { Section, notify } from './ui.js';
import { icons } from './icons.js';
import { normalizeLog, summarize, exportText, recentRequests } from '../services/ai/usageLog.js';
import { fiDate, formatCount } from '../services/format.fi.js';

const { createElement: e } = React;

// The newest request rows the disclosure lists (the export has them all)
const RECENT_ROWS = 10;
// menu-spec I.6.3, row 8
const USAGE_TEXT = Object.freeze({
  recent: (shown, total) => (shown < total ? `Viimeisimmät pyynnöt (${formatCount(shown)} / ${formatCount(total)})` : `Viimeisimmät pyynnöt (${formatCount(shown)})`),
  recentHint: 'Koko loki, myös päätökset ehdotuksista, on viedyssä tekstissä.'
});

// The reason inside 'Vienti epäonnistui: <syy>.' carries no full stop of its own (rule B.12)
const reasonOf = (error) => String(error || 'tuntematon virhe').trim().replace(/\.+$/, '');

export function AiUsageLogSection({ log, projectTitle, chapters }) {
  const data = normalizeLog(log);
  const summary = summarize(data);
  const empty = data.rows.length === 0 && !data.archived;
  const title = String(projectTitle || '').trim() || 'Nimetön projekti';

  const exportLog = async () => {
    const api = typeof window !== 'undefined' ? window.electronAPI : null;
    if (!api || typeof api.saveTextFile !== 'function') return;
    const now = new Date();
    const chapterTitles = {};
    for (const chapter of Array.isArray(chapters) ? chapters : []) {
      if (chapter && chapter.id != null) chapterTitles[chapter.id] = chapter.title || '';
    }
    const text = exportText(normalizeLog(log, now.toISOString()), { projectTitle: title, now, chapterTitles });
    try {
      const result = await api.saveTextFile({ title: 'Vie tekoälyn käyttöloki', defaultName: title + ' – tekoälyn käyttöloki', text });
      if (result && result.success) notify('success', 'Viety: ' + result.path);
      else if (result && !result.canceled) notify('error', 'Vienti epäonnistui: ' + reasonOf(result.error) + '.');
    } catch (error) {
      notify('error', 'Vienti epäonnistui: ' + reasonOf(error && error.message) + '.');
    }
  };

  const row = (label, value) => e('div', { className: 'faust-kv' }, e('span', null, label), e('span', null, formatCount(value)));
  const recent = recentRequests(data, { limit: RECENT_ROWS });

  return e(Section, { title: 'Tekoälyn käyttö' },
    e('div', { className: 'faust-meta', style: { marginBottom: 'var(--sp-2)' } }, `Loki on ollut käytössä ${fiDate(data.startedAt)} alkaen.`),
    empty
      ? e('div', { className: 'faust-meta' }, 'Ei vielä tapahtumia')
      : e('div', null,
        // Each row names what it counts. Ehdotukset come from requests and from Liitä muokkauksina (a text
        // edited elsewhere), so decisions can stand beside zero requests: the hint says so
        row('Tekoälypyyntöjä', summary.requests),
        row('Hyväksyttyjä ehdotuksia', summary.accepted.count),
        row('Hylättyjä ehdotuksia', summary.rejected.count)
      ),
    recent.rows.length > 0 && e('details', { className: 'faust-disclosure faust-usage-recent' },
      e('summary', null, icons.chevronRight({ size: 14 }), USAGE_TEXT.recent(recent.rows.length, recent.total)),
      e('div', { className: 'faust-usage-recent__list' },
        recent.rows.map(item => e('div', { key: item.id, className: 'faust-usage-recent__row' },
          // Each part whole on its line: the line breaks at a separator, never inside a model's name (review A-05)
          e('div', { className: 'faust-meta', title: item.head },
            item.parts.flatMap((part, at) => [at > 0 ? ' · ' : null, e('span', { key: at, className: 'faust-usage-recent__part' }, part)]).filter(Boolean)),
          item.quoted && e('div', { className: 'faust-meta is-selectable faust-usage-recent__ask', title: item.instruction }, item.quoted),
          item.read && e('div', { className: 'faust-field__hint faust-usage-recent__reads', title: item.read }, item.read),
          item.tried && e('div', { className: 'faust-field__hint faust-usage-recent__reads', title: item.tried }, item.tried)))),
      e('div', { className: 'faust-field__hint' }, USAGE_TEXT.recentHint)),
    // "-toiminnon" keeps its hyphen (a line never ends in it). Since long-manuscript stage P11 every AI function sends
    // through the request layer, so no function is left out of the log (P11 app review A-03: the note said the old
    // writing and analysis functions were not logged)
    e('div', { className: 'faust-field__hint' },
      'Loki kattaa kaikkien tekoälytoimintojen pyynnöt ja Liitä muokkauksina ',
      e('span', { style: { whiteSpace: 'nowrap' } }, '-toiminnon'),
      ' ehdotukset.'),
    e('div', { className: 'faust-field__row' },
      e('button', { type: 'button', className: 'faust-btn faust-btn--sm', onClick: exportLog }, 'Vie tekstinä…')
    )
  );
}
