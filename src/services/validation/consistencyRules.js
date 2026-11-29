/**
 * The naming rule: a name written in two base spellings
 *
 * What is left of the pattern rules of the old consistency check since the
 * long-manuscript stage P5. The check itself (Tarkista johdonmukaisuus of the
 * Projekti tab, ConsistencyChecker.js), its model step and its timeline and
 * location rules are gone: contradictions are looked for by the Jatkuvuus
 * check of Tarkistus against the confirmed entries of Jatkuvuuskirja. The
 * naming rule moved to Tarkistus as the check Nimen kirjoitusasu, which works
 * without a model (nameVariationHits, run by localChecks.js).
 *
 * Precision before recall: a rule that cannot tell reliably reports nothing.
 *
 * One form rule for names: the Tarinakansio matcher (codex.matchPrepared over
 * termMatch). A name or an alias matches from the start of a word and any
 * ending is allowed; a stem that changes when the word is inflected is an
 * alias the author gives (Pekka → Peka). Nothing here inflects a word.
 *
 * With Voikko's base forms (long-manuscript stage P6; `lemmas` in the options
 * of nameVariationHits) a word that Voikko reads as a form of a known name is
 * a form of it too: Pekan and Marketan are forms of Pekka and Marketta with
 * no stem given. The table only adds: everything the prefix rule knows as a
 * form stays one (lemmaVeto false), so no correct name the check passes today
 * becomes a hit. What the table adds are correctly spelled inflected forms,
 * so no misspelling the check lists today is hidden by it; what it does take
 * out is a correct form that was listed as an occurrence of a misspelling
 * (the stem-less book that writes Peka once had every Pekan listed).
 *
 * [TODO: …] notes are not manuscript text: every rule searches the text as
 * stripTodos leaves it, and every reported place is an offset in the real
 * text of the chapter.
 *
 * Pure functions, no DOM (test/services/consistencyRules.test.js).
 */

const { compileTerms, findTermMatches, todoRanges } = require('../../editor/termMatch.js');
const { prepareEntries, matchPrepared, PERSON_TYPES } = require('../story/codex.js');
const { stripTodos } = require('../ai/contextBuilder.js');
const { flatChapters } = require('../project/chapterTimes.js');

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const recordsOf = (value) => (Array.isArray(value) ? value.filter(isRecord) : []);
const asText = (value) => (typeof value === 'string' ? value : '');
const fold = (word) => String(word).normalize('NFC').toLocaleLowerCase('fi');
const letterCount = (word) => (String(word).match(/\p{L}/gu) || []).length;

// ---------------------------------------------------------------------------
// The text a rule reads
// ---------------------------------------------------------------------------

/**
 * A chapter's text without its notes, and the way back to the real text.
 * toReal(from, to) gives the place of a range of the read text in the real one.
 * @returns {{ text: string, toReal: (from: number, to?: number) => { position: number, length: number } }}
 */
function readable(content) {
  const real = asText(content);
  const notes = todoRanges(real);
  if (notes.length === 0) {
    return { text: real, toReal: (from, to = from) => ({ position: from, length: Math.max(0, to - from) }) };
  }

  // stripTodos only removes: the notes, and white space next to them. So the read text lies in
  // the real one in order, outside the notes.
  const text = stripTodos(real);
  const places = new Array(text.length);
  let at = 0;
  let note = 0;
  for (let index = 0; index < text.length; index++) {
    for (;;) {
      while (note < notes.length && notes[note].end <= at) note++;
      if (note < notes.length && notes[note].start <= at) {
        at = notes[note].end;
        continue;
      }
      if (at >= real.length || real[at] === text[index]) break;
      at++;
    }
    places[index] = Math.min(at, real.length);
    at++;
  }

  const toReal = (from, to = from) => {
    if (text.length === 0) return { position: 0, length: 0 };
    const first = Math.min(Math.max(from, 0), text.length - 1);
    const position = places[first];
    if (to <= from) return { position, length: 0 };
    return { position, length: places[Math.min(to, text.length) - 1] + 1 - position };
  };
  return { text, toReal };
}

// A chapter is read once per content string
const readCache = new WeakMap();

function readChapter(chapter) {
  const content = asText(chapter && chapter.content);
  const cached = isRecord(chapter) ? readCache.get(chapter) : null;
  if (cached && cached.content === content) return cached.read;
  const read = readable(content);
  if (isRecord(chapter)) readCache.set(chapter, { content, read });
  return read;
}

// A chapter's name as the app shows it
const titleOf = (chapter) => asText(chapter && chapter.title).trim() || 'Nimetön luku';

// The chapters that have text, in reading order; a chapter under another chapter is one of them
function chaptersOf(project) {
  return flatChapters(project && project.structure)
    .map((chapter, chapterIndex) => ({ chapter, chapterIndex }))
    .filter(({ chapter }) => isRecord(chapter) && asText(chapter.content) !== '');
}

// ---------------------------------------------------------------------------
// Names the project knows
// ---------------------------------------------------------------------------

const nameOf = (character) => asText(character && character.name).normalize('NFC').trim();

/** The words of a name that have at least three letters: "Aino Lehto" gives Aino and Lehto. */
function nameWords(name) {
  return [...new Set(String(name).split(/\s+/).filter(word => letterCount(word) >= 3))];
}

// The Tarinakansio entry of the same name carries the character's aliases, stems and exclusions
function codexEntryOf(project, name) {
  const key = fold(name);
  return recordsOf(project && project.codex).find(entry => fold(asText(entry.name).trim()) === key) || null;
}

const stringsOf = (value) => (Array.isArray(value) ? value.filter(item => typeof item === 'string') : []);

/**
 * A character as the Tarinakansio matcher reads an entry: the whole name, each of its words (a
 * novel calls its people by first name) and the aliases and exclusions of the entry of the same
 * name. null for a character without a name of three letters.
 */
function characterEntry(project, character, order = 0) {
  const name = nameOf(character);
  if (letterCount(name) < 3) return null;
  const entry = codexEntryOf(project, name);
  return {
    id: `character:${order}`,
    name,
    aliases: [...nameWords(name), ...stringsOf(entry && entry.aliases)],
    exclude: stringsOf(entry && entry.exclude)
  };
}

const TYPE_PLACE = 'paikka';

// The people of the project: the character list, and the persons of the folder that are not in it (a novel's
// entries of the type hahmo, a nonfiction book's of the type henkilö)
function peopleOf(project) {
  const people = recordsOf(project && project.characters).slice();
  const named = new Set(people.map(person => fold(nameOf(person))));
  for (const entry of recordsOf(project && project.codex)) {
    const name = nameOf(entry);
    if (!PERSON_TYPES.includes(entry.type) || !name || named.has(fold(name))) continue;
    named.add(fold(name));
    people.push(entry);
  }
  return people;
}

/**
 * Every name the project knows, as entries for the matcher: the characters, the Tarinakansio
 * entries and the places. kind is 'character', 'place' or 'entry'.
 */
function knownEntries(project) {
  const entries = [];
  peopleOf(project).forEach((character, order) => {
    const entry = characterEntry(project, character, order);
    if (entry) entries.push({ ...entry, kind: 'character' });
  });
  recordsOf(project && project.codex).forEach((entry, order) => {
    const name = asText(entry.name).trim();
    if (!name) return;
    entries.push({
      id: `codex:${order}`,
      name,
      aliases: stringsOf(entry.aliases),
      exclude: stringsOf(entry.exclude),
      kind: entry.type === TYPE_PLACE ? 'place' : 'entry'
    });
  });
  recordsOf(project && project.locations).forEach((location, order) => {
    const name = asText(location.name).trim();
    if (name) entries.push({ id: `location:${order}`, name, aliases: [], exclude: [], kind: 'place' });
  });
  return entries;
}

// ---------------------------------------------------------------------------
// Name variations
// ---------------------------------------------------------------------------

// A capitalised word in the middle of a sentence is a name. At the start of a sentence, and
// after a colon, every word is capitalised ("Kuka siellä?"), so those places say nothing.
const MID_SENTENCE = '(?<=[\\p{Ll},;][ \\t\\u00A0]+)';
const NAME_IN_SENTENCE = new RegExp(`${MID_SENTENCE}\\p{Lu}\\p{Ll}+(?![\\p{L}\\p{N}]|[-'’:]\\p{L})`, 'gu');
const MID_SENTENCE_AT = new RegExp(MID_SENTENCE, 'uy');

// Does the word that starts at `index` stand in the middle of a sentence, by the same test?
function standsMidSentence(text, index) {
  MID_SENTENCE_AT.lastIndex = index;
  return MID_SENTENCE_AT.test(text);
}

/**
 * Are the two spellings the same but for one letter written once in one and twice in the other
 * (Katariina / Katarina, Aino / Ainno)? This is the only difference taken as "the same name
 * spelled two ways": a changed or added letter is as often another name (Maria / Marja,
 * Kirsi / Kirsti), and an ending is an inflected form, which the form rule decides.
 */
function differsByDoubledLetter(a, b) {
  const one = fold(a);
  const other = fold(b);
  const [short, long] = one.length < other.length ? [one, other] : [other, one];
  if (long.length - short.length !== 1) return false;

  let index = 0;
  while (index < short.length && short[index] === long[index]) index++;
  // The extra letter of the longer spelling stands at index, after the common start: it must
  // repeat the letter before it
  return index > 0 && long[index] === long[index - 1] && long.slice(index + 1) === short.slice(index);
}

/**
 * Name variations: a name written in two base spellings.
 *
 * A word is a variation of a name word of a character when it stands capitalised in the middle
 * of a sentence, is no form of any name the project knows (a character, an alias, an entry, a
 * place: the form rule decides, so Ainon, Ainolle and, with the stem as alias, Pekan are forms)
 * and differs from the name word only by one doubled letter. An inflected form whose stem
 * changes without a stem alias (Pekan, Virtasen) is not a form by the rule, and no variation
 * either: it is not the name with one letter doubled.
 *
 * One finding per name word. Its characterName is the spelling to keep, as the fix texts and the
 * auto-fix read it. occurrences: the first place of each variation, in the real text.
 */
// The name words a variation is looked for: every word of every person's name, once
function nameTargets(project) {
  const targets = [];
  const taken = new Set();
  for (const character of peopleOf(project)) {
    const name = nameOf(character);
    if (letterCount(name) < 3) continue;
    nameWords(name).forEach((word, order) => {
      // Two characters of one family share the word: one finding is enough
      if (taken.has(fold(word))) return;
      taken.add(fold(word));
      targets.push({ character, word, order });
    });
  }
  return targets;
}

// How the known names are read: by the prefix rule alone, or, with a lemma table, also by Voikko's base forms.
// The table never takes a form away here (lemmaVeto false): a form the rule knows today stays known.
const knownOptions = (lemmas) => (lemmas ? { lemmas, lemmaVeto: false } : {});

// The variations one chapter writes: [{ word (the name word), variant, start, end }] in the read text, the
// first place of each spelling. A chapter is read once per text, per set of names and per lemma table.
const variantCache = new WeakMap();

function chapterVariants(project, chapter, targets, known, lemmas = null) {
  const content = asText(chapter.content);
  const cached = variantCache.get(chapter);
  if (cached && cached.content === content && cached.known === known && cached.lemmas === lemmas) return cached.found;

  const read = readChapter(chapter);
  const mentions = matchPrepared(read.text, known, knownOptions(lemmas)).matches;
  const found = [];
  const seen = new Set();
  let next = 0;
  NAME_IN_SENTENCE.lastIndex = 0;
  let match;
  while ((match = NAME_IN_SENTENCE.exec(read.text)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    while (next < mentions.length && mentions[next].end <= start) next++;
    if (next < mentions.length && mentions[next].start < end) continue; // a form of a known name

    for (const target of targets) {
      const key = `${fold(target.word)}\n${match[0]}`;
      if (seen.has(key) || !differsByDoubledLetter(match[0], target.word)) continue;
      seen.add(key);
      found.push({ word: target.word, variant: match[0], start, end });
    }
  }
  variantCache.set(chapter, { content, known, lemmas, found });
  return found;
}

// The matchers of every known name, compiled once per set of names (the three lists of the project)
let knownFor = null;
function knownNames(project) {
  const key = [project && project.characters, project && project.codex, project && project.locations];
  if (!knownFor || knownFor.key.some((list, index) => list !== key[index])) {
    knownFor = { key, prepared: prepareEntries(knownEntries(project)), targets: nameTargets(project) };
  }
  return knownFor;
}

function nameFindings(project) {
  const { prepared: known, targets: names } = knownNames(project);
  if (names.length === 0) return [];
  const targets = names.map(target => ({ ...target, variants: new Map() }));
  const byWord = new Map(targets.map(target => [fold(target.word), target]));

  for (const { chapter } of chaptersOf(project)) {
    const read = readChapter(chapter);
    for (const hit of chapterVariants(project, chapter, names, known)) {
      const target = byWord.get(fold(hit.word));
      if (!target || target.variants.has(hit.variant)) continue;
      target.variants.set(hit.variant, {
        chapterId: chapter.id,
        chapterTitle: titleOf(chapter),
        content: hit.variant,
        ...read.toReal(hit.start, hit.end)
      });
    }
  }

  const findings = [];
  for (const target of targets) {
    if (target.variants.size === 0) continue;
    const variants = Array.from(target.variants.keys());
    const finding = {
      id: `name-${target.character.id}${target.order > 0 ? `-${target.order}` : ''}`,
      type: 'name_variation',
      severity: 'medium',
      category: 'naming',
      characterId: target.character.id,
      characterName: target.word,
      message: `Possible name variations: ${variants.join(', ')}`,
      variations: [target.word, ...variants],
      occurrences: Array.from(target.variants.values()),
      suggestedFix: `Standardize to "${target.word}"`,
      autoFixable: false
    };
    finding.autoFixable = planNameFix(project, finding).safe;
    findings.push(finding);
  }
  return findings;
}

/**
 * Nimen kirjoitusasu, the check of Tarkistus that works without a model: every place of one text where a
 * name is written in a spelling that differs from a person's name by one doubled letter. Which spellings are
 * variations is decided over the whole book (nameFindings: a variation counts when some chapter writes it
 * in its base form in the middle of a sentence); here each of them is listed where it stands in this text,
 * with any ending (Katarina, Katarinan, Katarinalle), in the middle of a sentence only: at the start of a
 * sentence the same letters are as often an ordinary word (Oli for Olli, Tuli for Tuuli).
 * @param {object} project
 * @param {string} content the text to list the places of (the open chapter's live text)
 * @param {*} [chapterId] the chapter the text is of: its stored text is not read for variations, the live one is
 * @param {{lemmas?: Map|null}} [options] lemmas: Voikko's base forms (src/services/language/lemmas.js). With them
 *   a word Voikko reads as a form of a known name is one (Pekan of Pekka with no stem given as an alias): it is
 *   neither a variation nor a place of one. The prefix rule is not narrowed by them. Without them, as before.
 * @returns {Array<{from: number, to: number, text: string, name: string, variant: string}>} places in `content`,
 *   in reading order; name: the spelling of the character list or the folder; variant: the base spelling found
 */
function nameVariationHits(project, content, chapterId, options) {
  const { prepared: known, targets: names } = knownNames(project);
  const value = asText(content);
  if (names.length === 0 || !value) return [];
  const lemmas = options && options.lemmas instanceof Map ? options.lemmas : null;

  // The spellings the book uses: of the other chapters as stored, of this one as it is being written
  const live = { id: chapterId, content: value };
  const variants = new Map();
  const collect = (chapter) => {
    for (const hit of chapterVariants(project, chapter, names, known, lemmas)) {
      if (!variants.has(hit.variant)) variants.set(hit.variant, hit.word);
    }
  };
  for (const { chapter } of chaptersOf(project)) {
    if (chapterId !== undefined && chapter.id === chapterId) continue;
    collect(chapter);
  }
  collect(live);
  if (variants.size === 0) return [];

  const knownTerms = compileTerms(knownEntries(project).flatMap(entry => [entry.name, ...entry.aliases]));
  const skip = todoRanges(value);
  // With base forms: the words of this text that are forms of a known name. A place of a variation that is
  // one of them is a correct name (Pekan, when the book also writes Peka), not the variation with an ending.
  const forms = lemmas ? matchPrepared(value, known, knownOptions(lemmas)).matches : [];
  const isKnownForm = (hit) => forms.some(form => form.start < hit.end && hit.start < form.end);
  const hits = [];
  for (const [variant, name] of variants) {
    for (const hit of findTermMatches(value, compileTerms([variant]), { exclude: knownTerms, skip })) {
      if (!standsMidSentence(value, hit.start)) continue;
      if (forms.length > 0 && isKnownForm(hit)) continue;
      hits.push({ from: hit.start, to: hit.end, text: hit.text, name, variant });
    }
  }
  hits.sort((a, b) => a.from - b.from || a.to - b.to);
  // Two variations that claim the same letters: the first one stands
  return hits.filter((hit, index) => index === 0 || hit.from >= hits[index - 1].to);
}

// A word as the form rule reads one: letters, digits, an apostrophe, a colon ending (EU:n)
const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’]*(?::\p{L}+)?/gu;

// Every word of the manuscript, folded, notes left out
function manuscriptWords(project) {
  const words = new Set();
  for (const { chapter } of chaptersOf(project)) {
    for (const word of readChapter(chapter).text.match(WORD) || []) words.add(fold(word));
  }
  return words;
}

const isUpperCase = (text) => text.length > 1 && text === text.toLocaleUpperCase('fi') && text !== text.toLocaleLowerCase('fi');

/**
 * The plan of the auto-fix of a name variation: where each variation is written, and what the
 * place becomes. Only the variation's stem is replaced; the ending stays as written.
 *
 * A place is found by the form rule (the variation at the start of a word, any ending; its
 * word boundaries know ä and ö; the name is escaped), outside notes, and never where a known
 * name starts. A place is trusted only where the name rule itself reads a name: capitalised in
 * the middle of a sentence. At the start of a sentence or of a line, after a colon, a dash or a
 * quotation mark the same letters are as often an ordinary word (Oli for Olli, Tuli for Tuuli,
 * Lasi for Lassi, Hana for Hanna), and nothing here can tell the two apart. An ending is trusted
 * only when the manuscript itself writes the kept spelling with that ending (Katarinan →
 * Katariinan needs a Katariinan somewhere): nothing here knows which letters are an ending, and
 * the kept name may inflect differently (Peka for Pekka: Pekan is right as it stands). One place
 * that cannot be trusted makes the whole plan unsafe, and an unsafe plan changes nothing: the
 * finding is then not auto-fixable, and the author corrects the places by hand.
 *
 * @returns {{ safe: boolean, count: number, correctName: string,
 *   chapters: Array<{ id: *, content: string, changes: Array<{ from: number, to: number, insert: string }> }> }}
 */
function planNameFix(project, finding) {
  const variations = stringsOf(finding && finding.variations);
  const correct = asText(finding && finding.characterName) || variations[0] || '';
  const variants = variations.filter(variant => variant && fold(variant) !== fold(correct));
  const unsafe = { safe: false, count: 0, correctName: correct, chapters: [] };
  if (!correct || variants.length === 0) return unsafe;

  const knownTerms = knownEntries(project).flatMap(entry => [entry.name, ...entry.aliases]);
  const known = compileTerms(knownTerms);
  const compiled = variants.map(variant => ({ variant, terms: compileTerms([variant]) }));
  let written = null;

  const chapters = [];
  let count = 0;
  for (const { chapter } of chaptersOf(project)) {
    const content = chapter.content;
    const skip = todoRanges(content);
    const changes = [];

    for (const { variant, terms } of compiled) {
      for (const hit of findTermMatches(content, terms, { exclude: known, skip })) {
        const stem = hit.text.slice(0, variant.length);
        const ending = hit.text.slice(variant.length);
        if (fold(stem) !== fold(variant)) return unsafe; // letters encoded another way: not ours to cut
        if (!standsMidSentence(content, hit.start)) return unsafe; // may be a word, not the name
        if (ending) {
          if (!written) written = manuscriptWords(project);
          if (!written.has(fold(correct + ending))) return unsafe;
        }
        changes.push({
          from: hit.start,
          to: hit.end,
          insert: (isUpperCase(stem) ? correct.toLocaleUpperCase('fi') : correct) + ending
        });
      }
    }
    if (changes.length === 0) continue;

    changes.sort((a, b) => a.from - b.from);
    let text = '';
    let last = 0;
    for (const change of changes) {
      if (change.from < last) return unsafe; // two variations claim the same letters
      text += content.slice(last, change.from) + change.insert;
      last = change.to;
    }
    chapters.push({ id: chapter.id, content: text + content.slice(last), changes });
    count += changes.length;
  }

  return count > 0 ? { safe: true, count, correctName: correct, chapters } : unsafe;
}

module.exports = {
  readable,
  differsByDoubledLetter,
  nameFindings,
  nameVariationHits,
  planNameFix
};
