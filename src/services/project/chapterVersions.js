/**
 * Luvun versiot: an older text of a chapter brought back, and the author's own rating of a version
 *
 * A chapter's versions (`chapter.versions`, `chapter.currentVersion`) were written by the old Magnum Opus
 * and by Kirjoita luku uudelleen, which replaced the chapter's text and kept the text before as a version.
 * Both are gone with the long-manuscript stage P8: AI text now comes only as a draft the author accepts,
 * and nothing writes a new version. An old file keeps its versions, and they can still be read, rated,
 * commented and restored. These two writes used to live in RefinementManager.js (removed in P8) and are
 * the same as there, except that the rating no longer changed the stored version in place.
 *
 * Pure functions, every write returns a new chapter (test/services/chapterVersions.test.js). The app
 * writes the result through its one project setter (updateChapter), so the margin marks, the bookmarks
 * and the text's time follow the restored text as they follow any other write.
 */

const { countWords } = require('../../editor/textTools.js');

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const versionsOf = (chapter) => (isRecord(chapter) && Array.isArray(chapter.versions) ? chapter.versions : []);

/** The version of a chapter by its id, or null. */
function findVersion(chapter, versionId) {
  return versionsOf(chapter).find(version => isRecord(version) && version.id === versionId) || null;
}

/**
 * The chapter with a version's text as its text again (Palauta…). The versions stay as they are; the
 * restored one becomes the current one. A version that is not there, or has no text, changes nothing.
 * @param {object} chapter
 * @param {string} versionId
 * @param {string} [now] ISO time for `modified`
 */
function restoreVersion(chapter, versionId, now) {
  const version = findVersion(chapter, versionId);
  if (!version || typeof version.content !== 'string') return chapter;
  return {
    ...chapter,
    currentVersion: versionId,
    content: version.content,
    wordCount: countWords(version.content),
    modified: typeof now === 'string' ? now : new Date().toISOString()
  };
}

/**
 * The chapter with the author's own rating (0–5 stars) and comment on one version (Oma arvio, Oma kommentti).
 * A new version object: the stored one is not changed in place. A version that is not there changes nothing.
 * @param {object} chapter
 * @param {string} versionId
 * @param {number|null} rating
 * @param {string|null} feedback
 */
function rateVersion(chapter, versionId, rating, feedback) {
  if (!findVersion(chapter, versionId)) return chapter;
  const stars = Number.isFinite(rating) ? Math.max(0, Math.min(5, Math.round(rating))) : null;
  const comment = typeof feedback === 'string' && feedback.trim() !== '' ? feedback : null;
  return {
    ...chapter,
    versions: versionsOf(chapter).map(version => (
      isRecord(version) && version.id === versionId ? { ...version, userRating: stars, userFeedback: comment } : version
    ))
  };
}

module.exports = { findVersion, restoreVersion, rateVersion };
