/**
 * @jest-environment node
 */
// Luvun versiot of an old file: read, rated, commented and restored (long-manuscript stage P8). The two writes used to
// live in RefinementManager.js, which went with Kirjoita luku uudelleen; nothing writes a new version any more.
const { findVersion, restoreVersion, rateVersion } = require('../../src/services/project/chapterVersions');

const V1 = 'Åke astui laiturille. Asemalla ei ollut ketään.';
const V2 = 'Oli jo ilta, kun juna pysähtyi. Åke astui laiturille. Asemalla ei ollut ketään.';
const chapter = () => ({
  id: 'ch1', title: 'Saapuminen', content: V2, wordCount: 13, currentVersion: 'v2',
  versions: [
    { id: 'v1', content: V1, timestamp: '2026-11-01T10:00:00.000Z', userRating: null, userFeedback: null },
    { id: 'v2', content: V2, timestamp: '2026-11-02T10:00:00.000Z', userRating: 4, userFeedback: 'Hyvä alku.' }
  ]
});

describe('findVersion', () => {
  test('by id; a chapter without versions, or a broken list, has none', () => {
    expect(findVersion(chapter(), 'v1').content).toBe(V1);
    expect(findVersion(chapter(), 'v9')).toBeNull();
    expect(findVersion({ id: 'x' }, 'v1')).toBeNull();
    expect(findVersion({ versions: 'v1' }, 'v1')).toBeNull();
    expect(findVersion(null, 'v1')).toBeNull();
  });
});

describe('restoreVersion', () => {
  test('the version\'s text is the chapter\'s text again, in a new chapter object; the versions stay', () => {
    const before = chapter();
    const restored = restoreVersion(before, 'v1', '2026-11-29T10:00:00.000Z');
    expect(restored).not.toBe(before);
    expect(restored).toMatchObject({ content: V1, currentVersion: 'v1', wordCount: 7, modified: '2026-11-29T10:00:00.000Z' });
    expect(restored.versions).toBe(before.versions);
    expect(before.content).toBe(V2);
    expect(before.currentVersion).toBe('v2');
  });

  test('a version that is not there, or has no text, changes nothing', () => {
    const before = chapter();
    expect(restoreVersion(before, 'v9')).toBe(before);
    const broken = { ...before, versions: [{ id: 'v1', content: null }] };
    expect(restoreVersion(broken, 'v1')).toBe(broken);
  });
});

describe('rateVersion', () => {
  test('the stars and the comment go on a new version object; the stored one is not changed in place', () => {
    const before = chapter();
    const rated = rateVersion(before, 'v1', 5, 'Tämä toimii – säilytä.');
    expect(rated.versions[0]).toMatchObject({ id: 'v1', userRating: 5, userFeedback: 'Tämä toimii – säilytä.' });
    expect(rated.versions[0]).not.toBe(before.versions[0]);
    expect(rated.versions[1]).toBe(before.versions[1]);
    expect(before.versions[0].userRating).toBeNull();
  });

  test('the rating is 0 to 5 whole stars; a missing one is no rating; an empty comment is none', () => {
    expect(rateVersion(chapter(), 'v1', 7.4, null).versions[0].userRating).toBe(5);
    expect(rateVersion(chapter(), 'v1', -1, null).versions[0].userRating).toBe(0);
    expect(rateVersion(chapter(), 'v2', null, '  ').versions[1]).toMatchObject({ userRating: null, userFeedback: null });
    // The comment link keeps the stars it was given
    expect(rateVersion(chapter(), 'v2', 4, 'Uusi kommentti.').versions[1]).toMatchObject({ userRating: 4, userFeedback: 'Uusi kommentti.' });
  });

  test('a version that is not there changes nothing', () => {
    const before = chapter();
    expect(rateVersion(before, 'v9', 3, 'x')).toBe(before);
  });
});
