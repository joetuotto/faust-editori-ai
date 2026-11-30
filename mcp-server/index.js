#!/usr/bin/env node
/**
 * FAUST MCP Server
 * Model Context Protocol server for Claude Desktop integration
 *
 * This server allows Claude to interact with FAUST projects:
 * - Read project structure and content
 * - Write and update chapters
 * - Access character information
 * - Analyze story continuity
 *
 * Usage with Claude Desktop:
 * Add to ~/Library/Application Support/Claude/claude_desktop_config.json:
 * {
 *   "mcpServers": {
 *     "faust": {
 *       "command": "node",
 *       "args": ["/path/to/faust/mcp-server/index.js"]
 *     }
 *   }
 * }
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { promises as fs } from 'fs';
import { homedir } from 'os';
import { join, dirname } from 'path';
// Ei tekoälylle: a protected chapter never goes to the model (CLAUDE.md; the final review, K-01). The filter is a pure
// CommonJS file next to this one (test/services/mcpNoAI.test.js)
import noAI from './noAI.cjs';

const {
  protectionOf, adoptMarks, chapterRows, chapterRefusal, resourceDescription, projectForModel, withoutProtectedText, guardText, isProtected,
  withoutProtectedAppearances, wordTotal, NOAI_TEXT
} = noAI;

// The project's word total as the server gives it: counted from the text, without the words of a protected chapter
// (the lead's nit round, NR1-10; LC-07: the app never writes the stored total). The stored number only without a structure
function projectWords(marks) {
  const total = wordTotal(currentProject, marks);
  return total !== null ? total : (currentProject?.targets?.currentTotal || 0);
}

// Project storage path
const FAUST_DATA_DIR = join(homedir(), '.faust-projects');

// Current project state (in-memory)
let currentProject = null;
let currentProjectPath = null;

/**
 * Load project from file
 */
async function loadProject(filePath) {
  try {
    const data = await fs.readFile(filePath, 'utf-8');
    currentProject = JSON.parse(data);
    currentProjectPath = filePath;
    return { success: true, project: currentProject };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

/**
 * Save project to file
 */
async function saveProject() {
  if (!currentProject || !currentProjectPath) {
    return { success: false, error: 'No project loaded' };
  }
  try {
    // A chapter the author marked Ei tekoälylle in FAUST after load_project keeps its mark in the file: the marks on
    // disk are set on the loaded copy before it is written (the lead's nit round, NR1-01)
    await currentMarks();
    await fs.writeFile(currentProjectPath, JSON.stringify(currentProject, null, 2));
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

/**
 * The chapters marked Ei tekoälylle: in the loaded copy and in the file as it is on disk now, so that a chapter the
 * author marked in FAUST after load_project is protected too (the final review, K-01). A mark read from the disk is
 * also set on the loaded copy, so it stays when the disk cannot be read later and when the server saves the copy over
 * the file (the lead's nit round, NR1-01)
 */
async function currentMarks() {
  let onDisk = null;
  if (currentProjectPath) {
    try {
      onDisk = JSON.parse(await fs.readFile(currentProjectPath, 'utf-8'));
    } catch {
      // The loaded copy's marks still hold
    }
  }
  const marks = protectionOf(currentProject, onDisk);
  adoptMarks(currentProject, marks);
  return marks;
}

/**
 * List available projects in FAUST data directory
 */
async function listProjects() {
  try {
    // Check multiple possible locations
    const locations = [
      FAUST_DATA_DIR,
      join(homedir(), 'Documents', 'FAUST'),
      join(homedir(), 'Documents'),
    ];

    const projects = [];

    for (const dir of locations) {
      try {
        const files = await fs.readdir(dir);
        for (const file of files) {
          if (file.endsWith('.faust') || file.endsWith('.faust.json')) {
            const filePath = join(dir, file);
            try {
              const stat = await fs.stat(filePath);
              if (stat.isFile()) {
                projects.push({
                  name: file.replace(/\.faust(\.json)?$/, ''),
                  path: filePath,
                  modified: stat.mtime.toISOString(),
                });
              }
            } catch {}
          }
        }
      } catch {}
    }

    return projects;
  } catch (error) {
    return [];
  }
}

// Create server instance
const server = new Server(
  {
    name: 'faust-mcp-server',
    version: '1.0.0',
  },
  {
    capabilities: {
      tools: {},
      resources: {},
    },
  }
);

// Tool definitions
const TOOLS = [
  {
    name: 'list_projects',
    description: 'List all available FAUST projects',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'load_project',
    description: 'Load a FAUST project by file path',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Full path to the .faust or .faust.json file',
        },
      },
      required: ['path'],
    },
  },
  {
    name: 'get_project_info',
    description: 'Get information about the currently loaded project',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'get_chapters',
    description: 'Get list of chapters in the current project',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'get_chapter_content',
    description: 'Get the content of a specific chapter',
    inputSchema: {
      type: 'object',
      properties: {
        chapterId: {
          type: 'string',
          description: 'The ID of the chapter to read',
        },
        chapterIndex: {
          type: 'number',
          description: 'Alternatively, the index (0-based) of the chapter',
        },
      },
    },
  },
  {
    name: 'write_chapter',
    description: 'Write or update content in a chapter',
    inputSchema: {
      type: 'object',
      properties: {
        chapterId: {
          type: 'string',
          description: 'The ID of the chapter to update',
        },
        chapterIndex: {
          type: 'number',
          description: 'Alternatively, the index (0-based) of the chapter',
        },
        content: {
          type: 'string',
          description: 'The new content for the chapter',
        },
        mode: {
          type: 'string',
          enum: ['replace', 'append', 'prepend'],
          description: 'How to apply the content (default: replace)',
        },
      },
      required: ['content'],
    },
  },
  {
    name: 'get_characters',
    description: 'Get list of characters in the current project',
    inputSchema: {
      type: 'object',
      properties: {
        detailed: {
          type: 'boolean',
          description: 'Include full character details',
        },
      },
    },
  },
  {
    name: 'get_locations',
    description: 'Get list of locations in the current project',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'analyze_continuity',
    description: 'Analyze story continuity and find potential issues',
    inputSchema: {
      type: 'object',
      properties: {
        startChapter: {
          type: 'number',
          description: 'Starting chapter index for analysis',
        },
        endChapter: {
          type: 'number',
          description: 'Ending chapter index for analysis',
        },
      },
    },
  },
  {
    name: 'create_chapter',
    description: 'Create a new chapter in the project',
    inputSchema: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: 'Title of the new chapter',
        },
        synopsis: {
          type: 'string',
          description: 'Synopsis/summary of the chapter',
        },
        content: {
          type: 'string',
          description: 'Initial content (optional)',
        },
        afterChapter: {
          type: 'number',
          description: 'Insert after this chapter index (default: end)',
        },
      },
      required: ['title'],
    },
  },
];

// Handle list tools request
server.setRequestHandler(ListToolsRequestSchema, async () => {
  return { tools: TOOLS };
});

// Handle tool calls. Every answer is checked last for a protected chapter's text (noAI.cjs guardText)
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const result = await handleTool(request);
  const marks = await currentMarks();
  for (const part of Array.isArray(result && result.content) ? result.content : []) {
    const refusal = part && part.type === 'text' ? guardText(part.text, marks) : null;
    if (refusal) return { content: [{ type: 'text', text: refusal }], isError: true };
  }
  return result;
});

async function handleTool(request) {
  const { name, arguments: args } = request.params;

  try {
    switch (name) {
      case 'list_projects': {
        const projects = await listProjects();
        return {
          content: [
            {
              type: 'text',
              text: projects.length > 0
                ? `Found ${projects.length} project(s):\n${projects.map(p => `- ${p.name} (${p.path})`).join('\n')}`
                : 'No FAUST projects found. Projects should be saved with .faust or .faust.json extension.',
            },
          ],
        };
      }

      case 'load_project': {
        const result = await loadProject(args.path);
        if (result.success) {
          const marks = await currentMarks();
          return {
            content: [
              {
                type: 'text',
                text: `Project loaded: ${currentProject.title || 'Untitled'}\n` +
                  `Chapters: ${currentProject.structure?.length || 0}\n` +
                  `Characters: ${currentProject.characters?.length || 0}\n` +
                  `Words: ${projectWords(marks)}`,
              },
            ],
          };
        } else {
          return {
            content: [{ type: 'text', text: `Error loading project: ${result.error}` }],
            isError: true,
          };
        }
      }

      case 'get_project_info': {
        if (!currentProject) {
          return {
            content: [{ type: 'text', text: 'No project loaded. Use load_project first.' }],
            isError: true,
          };
        }
        // The strings are read for a protected chapter's text before they are written as JSON (the lead's nit round,
        // NR1-02: the last check does not match text across JSON's \n and \")
        const marks = await currentMarks();
        const info = withoutProtectedText({
          title: currentProject.title,
          genre: currentProject.genre,
          theme: currentProject.theme,
          chapters: currentProject.structure?.length || 0,
          characters: currentProject.characters?.length || 0,
          locations: currentProject.locations?.length || 0,
          wordCount: projectWords(marks),
          targetWords: currentProject.targets?.totalWords || 80000,
        }, marks);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(info, null, 2),
            },
          ],
        };
      }

      case 'get_chapters': {
        if (!currentProject) {
          return {
            content: [{ type: 'text', text: 'No project loaded.' }],
            isError: true,
          };
        }
        // A chapter marked Ei tekoälylle by its title and the note, without its summary or word count
        const chapters = chapterRows(currentProject, await currentMarks());
        return {
          content: [{ type: 'text', text: JSON.stringify(chapters, null, 2) }],
        };
      }

      case 'get_chapter_content': {
        if (!currentProject) {
          return {
            content: [{ type: 'text', text: 'No project loaded.' }],
            isError: true,
          };
        }
        let chapter;
        if (args.chapterId) {
          chapter = currentProject.structure?.find(ch => ch.id === args.chapterId);
        } else if (typeof args.chapterIndex === 'number') {
          chapter = currentProject.structure?.[args.chapterIndex];
        }
        if (!chapter) {
          return {
            content: [{ type: 'text', text: 'Chapter not found.' }],
            isError: true,
          };
        }
        const readRefusal = chapterRefusal(chapter, await currentMarks(), 'read');
        if (readRefusal) {
          return { content: [{ type: 'text', text: readRefusal }], isError: true };
        }
        return {
          content: [
            {
              type: 'text',
              text: `# ${chapter.title}\n\n${chapter.synopsis ? `*${chapter.synopsis}*\n\n` : ''}${chapter.content || '(Empty)'}`,
            },
          ],
        };
      }

      case 'write_chapter': {
        if (!currentProject) {
          return {
            content: [{ type: 'text', text: 'No project loaded.' }],
            isError: true,
          };
        }
        let chapterIndex;
        if (args.chapterId) {
          chapterIndex = currentProject.structure?.findIndex(ch => ch.id === args.chapterId);
        } else if (typeof args.chapterIndex === 'number') {
          chapterIndex = args.chapterIndex;
        }
        if (chapterIndex === undefined || chapterIndex < 0 || chapterIndex >= currentProject.structure?.length) {
          return {
            content: [{ type: 'text', text: 'Chapter not found.' }],
            isError: true,
          };
        }

        const chapter = currentProject.structure[chapterIndex];
        // A chapter marked Ei tekoälylle is not written into (the final review, K-01)
        const writeRefusal = chapterRefusal(chapter, await currentMarks(), 'write');
        if (writeRefusal) {
          return { content: [{ type: 'text', text: writeRefusal }], isError: true };
        }
        const mode = args.mode || 'replace';
        const textBefore = chapter.content || '';

        switch (mode) {
          case 'append':
            chapter.content = (chapter.content || '') + args.content;
            break;
          case 'prepend':
            chapter.content = args.content + (chapter.content || '');
            break;
          default:
            chapter.content = args.content;
        }

        const writtenAt = new Date().toISOString();
        chapter.modified = writtenAt;
        // FAUST compares this time with the summary's (synopsisAt) to say that a summary is older than the
        // chapter's text: every writer of the text sets it (src/services/project/chapterTimes.js)
        if ((chapter.content || '') !== textBefore) chapter.textModified = writtenAt;

        // Update word count
        const wordCount = chapter.content.split(/\s+/).filter(w => w).length;

        // Save project
        const saveResult = await saveProject();
        if (!saveResult.success) {
          return {
            content: [{ type: 'text', text: `Warning: Content updated but save failed: ${saveResult.error}` }],
          };
        }

        return {
          content: [
            {
              type: 'text',
              text: `Chapter "${chapter.title}" updated (${mode}). Word count: ${wordCount}`,
            },
          ],
        };
      }

      case 'get_characters': {
        if (!currentProject) {
          return {
            content: [{ type: 'text', text: 'No project loaded.' }],
            isError: true,
          };
        }
        // A note, a profile's answer or any other string that holds a protected chapter's text is replaced by a note
        // before the list is written as JSON (the lead's nit round, NR1-02); a detailed character's stored appearances
        // leave out the protected chapters (NR1-10)
        const marks = await currentMarks();
        const characters = withoutProtectedText(withoutProtectedAppearances(currentProject.characters || [], currentProject, marks).map(c => {
          if (args.detailed) {
            return c;
          }
          return {
            id: c.id,
            name: c.basicInfo?.name || c.name,
            role: c.basicInfo?.role,
            age: c.basicInfo?.age,
            traits: c.basicInfo?.traits?.slice(0, 3),
          };
        }), marks);
        return {
          content: [{ type: 'text', text: JSON.stringify(characters, null, 2) }],
        };
      }

      case 'get_locations': {
        if (!currentProject) {
          return {
            content: [{ type: 'text', text: 'No project loaded.' }],
            isError: true,
          };
        }
        // The description as it is shown (its first 100 characters) is read for a protected chapter's text before the
        // list is written as JSON (the lead's nit round, NR1-02)
        const locations = withoutProtectedText((currentProject.locations || []).map(l => ({
          id: l.id,
          name: l.name,
          type: l.type,
          description: l.description?.substring(0, 100),
        })), await currentMarks());
        return {
          content: [{ type: 'text', text: JSON.stringify(locations, null, 2) }],
        };
      }

      case 'analyze_continuity': {
        if (!currentProject) {
          return {
            content: [{ type: 'text', text: 'No project loaded.' }],
            isError: true,
          };
        }

        const start = args.startChapter || 0;
        const end = args.endChapter || (currentProject.structure?.length - 1) || 0;
        const chapters = currentProject.structure?.slice(start, end + 1) || [];

        // Simple continuity analysis
        const characterMentions = {};
        const locationMentions = {};
        const issues = [];
        // A chapter marked Ei tekoälylle is not read: nothing found in it goes to the model (the final review, K-01)
        const marks = await currentMarks();
        const leftOut = [];

        chapters.forEach((ch, i) => {
          const chapterNum = start + i + 1;
          if (isProtected(ch, marks)) {
            leftOut.push(chapterNum);
            return;
          }
          const content = ch.content || '';

          // Track character mentions
          (currentProject.characters || []).forEach(c => {
            const name = c.basicInfo?.name || c.name;
            if (name && content.includes(name)) {
              if (!characterMentions[name]) characterMentions[name] = [];
              characterMentions[name].push(chapterNum);
            }
          });

          // Track location mentions
          (currentProject.locations || []).forEach(l => {
            if (l.name && content.includes(l.name)) {
              if (!locationMentions[l.name]) locationMentions[l.name] = [];
              locationMentions[l.name].push(chapterNum);
            }
          });
        });

        // Check for characters who disappear
        Object.entries(characterMentions).forEach(([name, chapters]) => {
          if (chapters.length === 1) {
            issues.push(`Character "${name}" only appears in chapter ${chapters[0]}`);
          }
        });

        return {
          content: [
            {
              type: 'text',
              text: `Continuity Analysis (Chapters ${start + 1}-${end + 1}):\n\n` +
                `Character appearances:\n${Object.entries(characterMentions).map(([n, ch]) => `- ${n}: chapters ${ch.join(', ')}`).join('\n')}\n\n` +
                `Location mentions:\n${Object.entries(locationMentions).map(([n, ch]) => `- ${n}: chapters ${ch.join(', ')}`).join('\n')}\n\n` +
                `Potential issues:\n${issues.length > 0 ? issues.map(i => `- ${i}`).join('\n') : '- None detected'}` +
                (leftOut.length > 0 ? `\n\nEi luettu (${NOAI_TEXT.note}): ${leftOut.map(n => `luku ${n}`).join(', ')}` : ''),
            },
          ],
        };
      }

      case 'create_chapter': {
        if (!currentProject) {
          return {
            content: [{ type: 'text', text: 'No project loaded.' }],
            isError: true,
          };
        }

        if (!currentProject.structure) {
          currentProject.structure = [];
        }

        const createdAt = new Date().toISOString();
        const newChapter = {
          id: `chapter-${Date.now()}`,
          title: args.title,
          synopsis: args.synopsis || '',
          content: args.content || '',
          created: createdAt,
          modified: createdAt,
        };
        // The times FAUST reads (src/services/project/chapterTimes.js): a text and a summary that arrive
        // together are of the same moment, as in an import (stampImported)
        if (String(newChapter.content).trim()) newChapter.textModified = createdAt;
        if (String(newChapter.synopsis).trim()) newChapter.synopsisAt = createdAt;

        const insertIndex = typeof args.afterChapter === 'number'
          ? args.afterChapter + 1
          : currentProject.structure.length;

        currentProject.structure.splice(insertIndex, 0, newChapter);

        // Reorder chapters
        currentProject.structure.forEach((ch, i) => {
          ch.order = i;
        });

        const saveResult = await saveProject();

        return {
          content: [
            {
              type: 'text',
              text: `Chapter "${args.title}" created at position ${insertIndex + 1}.` +
                (saveResult.success ? '' : ` Warning: ${saveResult.error}`),
            },
          ],
        };
      }

      default:
        return {
          content: [{ type: 'text', text: `Unknown tool: ${name}` }],
          isError: true,
        };
    }
  } catch (error) {
    return {
      content: [{ type: 'text', text: `Error: ${error.message}` }],
      isError: true,
    };
  }
}

// Handle list resources request
server.setRequestHandler(ListResourcesRequestSchema, async () => {
  const resources = [];

  if (currentProject) {
    const marks = await currentMarks();
    resources.push({
      uri: 'faust://project/current',
      name: currentProject.title || 'Current Project',
      description: 'Currently loaded FAUST project',
      mimeType: 'application/json',
    });

    (currentProject.structure || []).forEach((ch, i) => {
      resources.push({
        uri: `faust://chapter/${ch.id || i}`,
        name: ch.title || `Chapter ${i + 1}`,
        // A chapter marked Ei tekoälylle: the note, not its summary (the final review, K-01)
        description: resourceDescription(ch, marks),
        mimeType: 'text/plain',
      });
    });
  }

  return { resources };
});

// Handle read resource request
server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  const { uri } = request.params;
  const marks = await currentMarks();
  // The last check of a resource: a text that still carries a protected chapter's text is not given (K-01)
  const guarded = (text, checkMarks) => {
    const refusal = guardText(text, checkMarks);
    if (refusal) throw new Error(refusal);
    return text;
  };

  if (uri === 'faust://project/current') {
    if (!currentProject) {
      throw new Error('No project loaded');
    }
    return {
      contents: [
        {
          uri,
          mimeType: 'application/json',
          // Every chapter marked Ei tekoälylle by its title and the note, and nothing taken from it (K-01)
          text: guarded(JSON.stringify(projectForModel(currentProject, marks), null, 2), marks),
        },
      ],
    };
  }

  if (uri.startsWith('faust://chapter/')) {
    if (!currentProject) {
      throw new Error('No project loaded');
    }
    const chapterId = uri.replace('faust://chapter/', '');
    const chapter = currentProject.structure?.find(ch => ch.id === chapterId) ||
      currentProject.structure?.[parseInt(chapterId)];
    if (!chapter) {
      throw new Error('Chapter not found');
    }
    const readRefusal = chapterRefusal(chapter, marks, 'read');
    if (readRefusal) throw new Error(readRefusal);
    return {
      contents: [
        {
          uri,
          mimeType: 'text/plain',
          text: guarded(chapter.content || '', marks),
        },
      ],
    };
  }

  throw new Error(`Unknown resource: ${uri}`);
});

// Start server
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('[FAUST MCP] Server started');
}

main().catch((error) => {
  console.error('[FAUST MCP] Error:', error);
  process.exit(1);
});
