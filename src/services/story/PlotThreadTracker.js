/**
 * PlotThreadTracker
 *
 * Tracks plot threads across chapters and warns about unresolved threads
 * - Tracks when threads are introduced/developed/resolved
 * - Warns about forgotten threads
 *
 * It no longer asks a model for threads: Tunnista juonilangat moved to the request layer in the
 * long-manuscript stage P5 (src/services/ai/threadPass.js), where it proposes threads the author
 * confirms. The old method of this class sent every chapter's text in one prompt through the old
 * request path, read the answer as JSON and replaced project.plotThreads with it.
 */

class PlotThreadTracker {
  constructor(project) {
    this.project = project;

    // Initialize plot threads if not exists
    if (!this.project.plotThreads) {
      this.project.plotThreads = [];
    }
  }

  /**
   * Get color for thread visualization
   */
  getThreadColor(index) {
    const colors = [
      '#8F7A53', // Bronze
      '#B68B5C', // Light bronze
      '#715C38', // Dark bronze
      '#D4A574', // Gold
      '#9B8259', // Medium bronze
      '#6B5D4F'  // Gray bronze
    ];
    return colors[index % colors.length];
  }

  /**
   * Add new thread manually
   */
  addThread(threadData) {
    const newThread = {
      id: `thread-${Date.now()}`,
      name: threadData.name,
      description: threadData.description || threadData.name,
      type: threadData.type || 'subplot',
      status: 'active',
      priority: threadData.priority || 'medium',
      color: threadData.color || this.getThreadColor(this.project.plotThreads.length),

      introduced: {
        chapterIndex: threadData.introducedChapterIndex,
        chapterId: this.project.structure[threadData.introducedChapterIndex]?.id
      },

      developments: [],
      resolved: null,
      openQuestions: threadData.openQuestions || [],
      lastMentioned: threadData.introducedChapterIndex
    };

    this.project.plotThreads.push(newThread);
    return newThread;
  }

  /**
   * Add development to thread
   */
  addDevelopment(threadId, chapterIndex, description = '') {
    const thread = this.project.plotThreads.find(t => t.id === threadId);
    if (!thread) {
      throw new Error(`Thread ${threadId} not found`);
    }

    thread.developments.push({
      chapterIndex,
      chapterId: this.project.structure[chapterIndex]?.id,
      description,
      timestamp: new Date().toISOString()
    });

    thread.lastMentioned = chapterIndex;
    return thread;
  }

  /**
   * Resolve thread
   */
  resolveThread(threadId, chapterIndex, description = '') {
    const thread = this.project.plotThreads.find(t => t.id === threadId);
    if (!thread) {
      throw new Error(`Thread ${threadId} not found`);
    }

    thread.status = 'resolved';
    thread.resolved = {
      chapterIndex,
      chapterId: this.project.structure[chapterIndex]?.id,
      description,
      timestamp: new Date().toISOString()
    };

    thread.lastMentioned = chapterIndex;
    return thread;
  }

  /**
   * Get warnings about threads
   */
  getWarnings() {
    const warnings = [];
    const currentChapterCount = (this.project.structure || []).length;

    (this.project.plotThreads || []).forEach(thread => {
      // Warning: Thread not mentioned in many chapters
      if (thread.status === 'active') {
        const chaptersSince = currentChapterCount - 1 - thread.lastMentioned;

        if (chaptersSince >= 3) {
          warnings.push({
            type: 'forgotten_thread',
            severity: chaptersSince >= 5 ? 'high' : 'medium',
            threadId: thread.id,
            threadName: thread.name,
            message: `Thread "${thread.name}" ei mainittu ${chaptersSince} lukuun`,
            lastMentioned: thread.lastMentioned,
            recommendation: 'Mainitse tai ratkaise lähitulevissa luvuissa'
          });
        }
      }

      // Warning: Unresolved at end
      if (thread.status === 'active' && currentChapterCount > 5) {
        const isNearEnd = currentChapterCount - thread.lastMentioned <= 3;

        if (isNearEnd && !thread.resolved) {
          warnings.push({
            type: 'unresolved_ending',
            severity: 'high',
            threadId: thread.id,
            threadName: thread.name,
            message: `Thread "${thread.name}" ei ratkaistu`,
            recommendation: 'Ratkaise ennen kirjan loppua',
            chaptersRemaining: currentChapterCount - thread.lastMentioned
          });
        }
      }

      // Warning: Too many open questions
      if (thread.openQuestions && thread.openQuestions.length > 3) {
        warnings.push({
          type: 'too_many_questions',
          severity: 'low',
          threadId: thread.id,
          threadName: thread.name,
          message: `Thread "${thread.name}" sisältää ${thread.openQuestions.length} avointa kysymystä`,
          recommendation: 'Vastaa joihinkin kysymyksiin luvuissa'
        });
      }
    });

    return warnings;
  }

  /**
   * Get thread statistics
   */
  getStats() {
    const threads = this.project.plotThreads || [];

    // Every thread is in exactly one of the three, so total = active + resolved + abandoned.
    // 'active' is every thread still open: planned, active, open, developing or without a status
    const resolved = threads.filter(t => t.status === 'resolved').length;
    const abandoned = threads.filter(t => t.status === 'abandoned').length;

    return {
      total: threads.length,
      active: threads.length - resolved - abandoned,
      resolved,
      abandoned,
      byType: {
        main_plot: threads.filter(t => t.type === 'main_plot').length,
        subplot: threads.filter(t => t.type === 'subplot').length,
        mystery: threads.filter(t => t.type === 'mystery').length,
        character_arc: threads.filter(t => t.type === 'character_arc').length
      },
      warnings: this.getWarnings().length
    };
  }

  /**
   * Get thread timeline (for visualization)
   */
  getTimeline(threadId) {
    const thread = (this.project.plotThreads || []).find(t => t.id === threadId);
    if (!thread) return null;

    // Threads come from two places: AI detection stores { chapterIndex, ... }
    // objects, the thread form may store a plain chapter number or nothing.
    // A thread without developments must not take the timeline view down.
    const chapterIndexOf = (value) => (value && typeof value === 'object' ? value.chapterIndex : value);
    const titleOf = (index) => (this.project.structure[index] ? this.project.structure[index].title : undefined);
    const timeline = [];

    const introducedIndex = chapterIndexOf(thread.introduced);
    if (Number.isInteger(introducedIndex)) {
      timeline.push({
        type: 'introduced',
        chapterIndex: introducedIndex,
        chapterTitle: titleOf(introducedIndex)
      });
    }

    (Array.isArray(thread.developments) ? thread.developments : []).forEach(dev => {
      if (!dev || !Number.isInteger(dev.chapterIndex)) return;
      timeline.push({
        type: 'development',
        chapterIndex: dev.chapterIndex,
        chapterTitle: titleOf(dev.chapterIndex),
        description: dev.description
      });
    });

    const resolvedIndex = chapterIndexOf(thread.resolved);
    if (Number.isInteger(resolvedIndex)) {
      timeline.push({
        type: 'resolved',
        chapterIndex: resolvedIndex,
        chapterTitle: titleOf(resolvedIndex),
        description: thread.resolved && typeof thread.resolved === 'object' ? thread.resolved.description : undefined
      });
    }

    return timeline.sort((a, b) => a.chapterIndex - b.chapterIndex);
  }
}

// Export for use in app.js (Node.js environment)
if (typeof module !== 'undefined' && module.exports) {
  module.exports = PlotThreadTracker;
}

// Make available globally for browser
if (typeof window !== 'undefined') {
  window.PlotThreadTracker = PlotThreadTracker;
}
