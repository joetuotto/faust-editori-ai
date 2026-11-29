// AnnotationUtils (src/utils/annotationTypes.js).
//
// Final pass, T-004 (lead decision "Pre-existing defect"; I-01 finding 1): createAnnotation dropped
// chapterId and chapterIndex, so the old consistency checker skipped every mark and never wrote one into
// a chapter. The checker itself went with the long-manuscript stage P5 (its marks of type ai_consistency
// in old files are margin marks like any other); what is tested here is the mark's own shape. The file is
// a plain script that sets window.AnnotationUtils; jsdom gives it its window.

beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  require('../../src/utils/annotationTypes.js');
});

afterAll(() => {
  console.log.mockRestore();
});

const utils = () => window.AnnotationUtils;

describe('createAnnotation', () => {
  test('keeps chapterId and chapterIndex when they are given, as the consistency checker gives them', () => {
    const { createAnnotation, ANNOTATION_TYPES, ANNOTATION_PRIORITY } = utils();
    const annotation = createAnnotation({
      type: ANNOTATION_TYPES.AI_CONSISTENCY,
      position: 12,
      length: 5,
      content: 'Luku 2 tapahtuu ennen lukua 1',
      priority: ANNOTATION_PRIORITY.CRITICAL,
      metadata: { errorId: 'timeline-1' },
      aiSuggestion: 'Tarkista aikajana.',
      source: 'ai',
      chapterId: 'ch-2',
      chapterIndex: 1
    });

    expect(annotation).toMatchObject({
      type: 'ai_consistency',
      position: 12,
      length: 5,
      content: 'Luku 2 tapahtuu ennen lukua 1',
      priority: 'critical',
      color: null,
      source: 'ai',
      aiSuggestion: 'Tarkista aikajana.',
      metadata: { errorId: 'timeline-1' },
      resolved: false,
      chapterId: 'ch-2',
      chapterIndex: 1
    });
    expect(annotation.id).toMatch(/^ann_\d+_[a-z0-9]+$/);
    // The first chapter is index 0, not "no index"
    expect(createAnnotation({ type: 'ai_consistency', position: 0, content: 'x', chapterId: 'ch-1', chapterIndex: 0 }).chapterIndex).toBe(0);
  });

  test('a note made without a chapter has neither key, as before', () => {
    const { createAnnotation, ANNOTATION_TYPES, ANNOTATION_PRIORITY } = utils();
    const note = createAnnotation({ type: ANNOTATION_TYPES.USER_NOTE, position: 3, length: 0, content: 'Tarkista.', priority: ANNOTATION_PRIORITY.INFO });

    expect('chapterId' in note).toBe(false);
    expect('chapterIndex' in note).toBe(false);
    expect(Object.keys(note).sort()).toEqual([
      'aiSuggestion', 'color', 'content', 'createdAt', 'id', 'length', 'metadata', 'position', 'priority', 'resolved', 'source', 'type', 'updatedAt'
    ]);
    // A value that is no chapter id or index is not stored
    const odd = createAnnotation({ type: 'user_note', position: 0, content: 'x', chapterId: '', chapterIndex: -1 });
    expect('chapterId' in odd || 'chapterIndex' in odd).toBe(false);
    expect('chapterIndex' in createAnnotation({ type: 'user_note', position: 0, content: 'x', chapterIndex: 1.5 })).toBe(false);
  });
});
