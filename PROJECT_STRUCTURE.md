# FAUST Project Structure Design

> **November 2026.** This design (October 2025) planned generating a whole book from an outline. That path is gone:
> whole-chapter and whole-book generation, `BatchProcessor`, `CostOptimizer`, `StoryContinuityTracker` and the AI
> writing modes were removed in the long-manuscript program (stages P8 and P11). AI text now reaches a chapter only
> as suggestions or as a pending draft the author accepts; Magnum Opus writes one step of the chapter's outline
> (`chapter.beats`, Runko) at a time. The data structure below is the design of 2025: the app's own fields are read
> and written in `app.js` (`createDefaultProject`, `normalizeProject`), and old files keep their old fields unread.

## Goal
Enable AI-powered book generation from outline while supporting manual editing. *(2026: replaced by writing from each
chapter's outline step by step, every step accepted by the author.)*

## Data Structure

```javascript
{
  // Project metadata
  title: "My Novel",
  author: "Author Name",
  genre: "psychological_thriller",
  language: "fi",
  created: "2025-10-21T12:00:00Z",
  modified: "2025-10-21T14:30:00Z",

  // Content structure (hierarchical)
  structure: [
    {
      id: "part-1",
      type: "part",              // part | chapter | section
      title: "Osa I: Alku",
      order: 0,
      children: [
        {
          id: "chapter-1",
          type: "chapter",
          title: "Luku 1: Herätys",
          order: 0,
          content: "Lorem ipsum...",
          wordCount: 2540,

          // AI generation metadata
          generatedFrom: "outline-item-1",
          promptUsed: "Write opening chapter introducing protagonist...",
          model: "claude-sonnet-4-5",
          generatedAt: "2025-10-21T13:00:00Z",
          edited: false,          // Has user edited after generation?

          // Continuity tracking
          characters: ["maria", "jussi"],
          locations: ["helsinki-apartment"],
          events: ["maria-wakes-up", "receives-letter"],
          timeframe: "2025-01-15 07:00"
        }
      ]
    }
  ],

  // Outline (source for AI generation)
  outline: [
    {
      id: "outline-item-1",
      title: "Opening - Maria's ordinary life",
      description: "Introduce protagonist, establish normal world, hint at mystery",
      targetWordCount: 2500,
      generatedChapterId: "chapter-1",  // Link to generated content
      status: "generated"                // draft | generating | generated | edited
    },
    {
      id: "outline-item-2",
      title: "Discovery - The letter",
      description: "Maria finds mysterious letter, decision to investigate",
      targetWordCount: 3000,
      status: "draft"
    }
  ],

  // Knowledge base (for continuity)
  characters: [
    {
      id: "maria",
      name: "Maria Virtanen",
      role: "protagonist",
      description: "35-year-old journalist, divorced, lives in Helsinki",
      traits: ["curious", "stubborn", "empathetic"],
      arc: "From passive observer to active seeker of truth",
      firstAppearance: "chapter-1"
    }
  ],

  locations: [
    {
      id: "helsinki-apartment",
      name: "Maria's Apartment",
      description: "Small one-bedroom in Kallio, minimalist, lots of books",
      firstAppearance: "chapter-1"
    }
  ],

  timeline: [
    {
      id: "event-1",
      date: "2025-01-15",
      event: "Maria wakes up and finds the letter",
      chapterId: "chapter-1"
    }
  ],

  // Writing goals
  targets: {
    totalWords: 80000,
    dailyWords: 1000,
    currentTotal: 2540
  },

  // AI settings (2025 design). November 2026: a new project stores `ai: {}`; the models are chosen per task in
  // the app's settings (the Cherry Studio gateway), and there is no batch generation and no cost tracking. An old
  // file's provider, batchGeneration and costTracking are kept on save, unread.
  ai: {
    provider: "anthropic",
    model: "claude-sonnet-4-5",
    temperature: 0.7,
    maxTokens: 4096,
    batchGeneration: true,
    costTracking: {
      totalSpent: 2.45,
      estimatedRemaining: 15.30
    }
  }
}
```

## File Format

Save as `.faust` file (JSON):
```
my-novel.faust
```

## Key Features

1. **Hierarchical Structure**: Parts → Chapters → Sections
2. **Bidirectional Outline Links**: Outline items link to generated chapters
3. **AI Generation Metadata**: Track what was AI-generated vs manually written
4. **Continuity Tracking**: Characters, locations, events linked to chapters
5. **Version Control**: Track when content was generated/edited
6. ~~**Cost Tracking**: Monitor AI API costs~~ (removed 11/2026; the usage log counts tokens)
7. ~~**Batch Generation**: Generate multiple chapters from outline~~ (removed 11/2026; Magnum Opus writes one outline step at a time)

## Workflow

### AI-Powered Generation (2025 design, removed 11/2026)
1. User creates outline (list of chapter ideas)
2. Click "Generate Book" button
3. BatchProcessor generates all chapters sequentially
4. User reviews and edits generated content
5. Autosave preserves all changes

### Writing from the outline (November 2026)
1. The author writes the chapter's steps in Tietopaneeli ▸ Luku ▸ Runko (or accepts the proposals of Ehdota runko)
2. Magnum Opus ▸ Kirjoita rungosta writes the first step that is not done as one pending draft
3. The author accepts or rejects the draft; an accepted step is marked done

### Manual Writing
1. User creates chapters manually
2. Writes content in editor
3. Autosave preserves work
4. Can use AI for individual passages (Pikamuokkaus, Liminal Engine); the result is a suggestion or a draft

## Implementation Priority

1. ✅ Project data structure (this document)
2. ⏳ Save/Load IPC (electron.js + app-simple.js)
3. ⏳ File tree component (show parts/chapters/sections)
4. ⏳ Outline panel (create outline items)
5. ~~Restore AI modules (BatchProcessor, CostOptimizer)~~ (both removed 11/2026)
6. ~~"Generate Book" button (batch generation)~~ (removed 11/2026)
7. ⏳ Autosave (every 30 seconds)
