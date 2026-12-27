import { SerializedEditorState } from 'lexical'
import { App, MarkdownView, TFile } from 'obsidian'

import { ChatConversation } from '../../database/json/chat/types'
import { ToolCallResponseStatus } from '../../types/tool-call.types'

import {
  MAX_REFERENCE_READ_CONCURRENCY,
  ensureVaultFolderExists,
  formatAssistantContentsToMarkdown,
  formatConversationToMarkdown,
  resolveUniqueMarkdownPath,
  sanitizeExportFileName,
} from './export-markdown'

const createMockApp = (vaultFiles: Record<string, string> = {}) => {
  const fileObjects = new Map<string, TFile>(
    Object.keys(vaultFiles).map((filePath) => [
      filePath,
      { path: filePath } as TFile,
    ]),
  )

  return {
    vault: {
      getFileByPath: (filePath: string) => fileObjects.get(filePath) ?? null,
      getAbstractFileByPath: (filePath: string) =>
        fileObjects.get(filePath) ?? null,
      cachedRead: async (file: TFile) => vaultFiles[file.path] ?? '',
      adapter: {
        exists: async (filePath: string) => filePath in vaultFiles,
      },
    },
    workspace: {
      getLeavesOfType: () => [],
    },
  } as unknown as App
}

const createLexicalState = (text: string): SerializedEditorState =>
  ({
    root: {
      type: 'root',
      version: 1,
      children: [
        {
          type: 'paragraph',
          version: 1,
          children: [
            {
              type: 'text',
              version: 1,
              text,
            },
          ],
        },
      ],
    },
  }) as unknown as SerializedEditorState

describe('export-markdown', () => {
  describe('sanitizeExportFileName', () => {
    it('removes invalid filesystem characters and falls back when empty', () => {
      expect(sanitizeExportFileName('Plan: A/B*C? "Test" <1|2>')).toBe(
        'Plan A B C Test 1 2',
      )
      expect(sanitizeExportFileName('...  ///  ...')).toBe('Untitled chat')
    })
  })

  describe('ensureVaultFolderExists', () => {
    it('skips adapter.exists when vault.getAbstractFileByPath already finds each folder segment', async () => {
      const existingFolders = new Set([
        'Exports',
        'Exports/2026',
        'Exports/2026/Chats',
      ])
      const getAbstractFileByPath = jest.fn((filePath: string) =>
        existingFolders.has(filePath) ? { path: filePath } : null,
      )
      const adapterExists = jest.fn(async () => true)
      const createFolder = jest.fn(async () => undefined)
      const app = {
        vault: {
          getAbstractFileByPath,
          createFolder,
          adapter: {
            exists: adapterExists,
          },
        },
      } as unknown as App

      await ensureVaultFolderExists(app, '/Exports/2026/Chats/')

      expect(getAbstractFileByPath).toHaveBeenCalledTimes(3)
      expect(adapterExists).not.toHaveBeenCalled()
      expect(createFolder).not.toHaveBeenCalled()
    })

    it('falls back to adapter.exists and creates only missing folder segments', async () => {
      const vaultFolders = new Set(['Exports'])
      const adapterFolders = new Set(['Exports/2026'])
      const adapterExists = jest.fn(async (filePath: string) =>
        adapterFolders.has(filePath),
      )
      const createFolder = jest.fn(async () => undefined)
      const app = {
        vault: {
          getAbstractFileByPath: (filePath: string) =>
            vaultFolders.has(filePath) ? { path: filePath } : null,
          createFolder,
          adapter: {
            exists: adapterExists,
          },
        },
      } as unknown as App

      await ensureVaultFolderExists(app, 'Exports/2026/Chats')

      expect(adapterExists).toHaveBeenCalledTimes(2)
      expect(adapterExists).toHaveBeenNthCalledWith(1, 'Exports/2026')
      expect(adapterExists).toHaveBeenNthCalledWith(2, 'Exports/2026/Chats')
      expect(createFolder).toHaveBeenCalledTimes(1)
      expect(createFolder).toHaveBeenCalledWith('Exports/2026/Chats')
    })
  })

  describe('resolveUniqueMarkdownPath', () => {
    it('appends incrementing suffixes when target notes already exist', async () => {
      const app = createMockApp({
        'Chats/Research Notes.md': 'existing',
        'Chats/Research Notes 1.md': 'existing 1',
      })

      const path = await resolveUniqueMarkdownPath(
        app,
        'Chats/',
        'Research: Notes?',
      )
      expect(path).toBe('Chats/Research Notes 2.md')
    })
  })

  describe('formatAssistantContentsToMarkdown', () => {
    it('strips smtcmp_block tags and converts code blocks to fenced Markdown', async () => {
      const app = createMockApp()
      const input = [
        'Here is an update:',
        '<smtcmp_block language="ts" filename="src/app.ts">',
        'const x = 1',
        '</smtcmp_block>',
      ].join('\n')

      const [result] = await formatAssistantContentsToMarkdown([input], { app })

      expect(result).not.toContain('<smtcmp_block')
      expect(result).not.toContain('</smtcmp_block>')
      expect(result).toContain('Here is an update:')
      expect(result).toContain('```ts\nconst x = 1\n```')
    })

    it('uses longer backtick fences when block content contains triple backticks', async () => {
      const app = createMockApp()
      const input = [
        '<smtcmp_block language="markdown">',
        '```js',
        'console.log(1)',
        '```',
        '</smtcmp_block>',
      ].join('\n')

      const [result] = await formatAssistantContentsToMarkdown([input], { app })

      expect(result).toContain('````markdown\n```js\nconsole.log(1)\n```\n````')
      expect(result).not.toContain('<smtcmp_block')
    })

    it('resolves reference blocks with vault line ranges', async () => {
      const app = createMockApp({
        'Notes/Ideas.md': 'Line 1\nLine 2\nLine 3\nLine 4',
        'src/util.ts':
          'export const a = 1\nexport const b = 2\nexport const c = 3',
      })
      const input = [
        'Quoted note:',
        '<smtcmp_block filename="Notes/Ideas.md" startLine="2" endLine="3"></smtcmp_block>',
        'Quoted code:',
        '<smtcmp_block filename="src/util.ts" language="ts" startLine="1" endLine="2"></smtcmp_block>',
      ].join('\n')

      const [result] = await formatAssistantContentsToMarkdown([input], { app })

      expect(result).not.toContain('<smtcmp_block')
      expect(result).toContain('> [!quote] [[Notes/Ideas.md]] (lines 2-3)')
      expect(result).toContain('> Line 2\n> Line 3')
      expect(result).toContain(
        '```ts\nexport const a = 1\nexport const b = 2\n```',
      )
    })

    it('falls back cleanly when a referenced vault file does not exist', async () => {
      const app = createMockApp()
      const input =
        '<smtcmp_block filename="Missing.md" startLine="5" endLine="8"></smtcmp_block>'

      const [result] = await formatAssistantContentsToMarkdown([input], { app })

      expect(result).not.toContain('<smtcmp_block')
      expect(result).toBe('[[Missing.md]] (lines 5-8)')
    })

    it('omits or formats think blocks based on includeThinking', async () => {
      const app = createMockApp()
      const input = '<think>Step 1\nStep 2</think>\nFinal answer.'

      const [omitted] = await formatAssistantContentsToMarkdown([input], {
        app,
        includeThinking: false,
      })
      expect(omitted).toBe('Final answer.')
      expect(omitted).not.toContain('Step 1')

      const [included] = await formatAssistantContentsToMarkdown([input], {
        app,
        includeThinking: true,
      })
      expect(included).toContain('> [!note]- Thinking\n> Step 1\n> Step 2')
      expect(included).toContain('Final answer.')
    })

    it('neutralizes executable code fences and inline DataviewJS across prose, blocks, references, and thinking', async () => {
      const app = createMockApp({
        'Notes/Snippet.md': '```dataviewjs\ndv.paragraph("ref")\n```',
        'Notes/Script.js': 'return 42',
      })
      const input = [
        '<think>',
        '```DataViewJS',
        'dv.paragraph("think")',
        '```',
        'Inline think: `$= dv.current()`',
        '</think>',
        'Prose inline: `$= "INLINE_CANARY"` and `` $= dv.pages() ``',
        '~~~JS-Engine meta',
        'return "tilde"',
        '~~~',
        '<smtcmp_block language="dataviewjs">',
        'dv.paragraph("block")',
        '</smtcmp_block>',
        '<smtcmp_block language="JS-Engine title=\'demo\'">',
        'return "engine"',
        '</smtcmp_block>',
        '<smtcmp_block filename="Notes/Snippet.md" startLine="1" endLine="3"></smtcmp_block>',
        '<smtcmp_block filename="Notes/Script.js" language="js-engine" startLine="1" endLine="1"></smtcmp_block>',
        '```dataviewjs-docs',
        'example',
        '```',
        '```python',
        'print("ok")',
        '```',
      ].join('\n')

      const [result] = await formatAssistantContentsToMarkdown([input], {
        app,
        includeThinking: true,
      })

      const executableFenceRegex =
        /^((?:[ \t]*(?:>|(?:[-*+]|\d+[.)])(?=[ \t])(?:[ \t]+\[[ xX]\](?=[ \t]))?))*[ \t]*(?:`{3,}|~{3,})[ \t]*)(dataviewjs|js-engine)(?![\w-])/gim
      const unescapedInlineDvjsRegex = /`[ \t]*\$=/g

      expect([...result.matchAll(executableFenceRegex)]).toHaveLength(0)
      expect([...result.matchAll(unescapedInlineDvjsRegex)]).toHaveLength(0)

      expect(result).toContain('> ```js\n> dv.paragraph("think")\n> ```')
      expect(result).toContain('> Inline think: `\\$= dv.current()`')
      expect(result).toContain(
        'Prose inline: `\\$= "INLINE_CANARY"` and `` \\$= dv.pages() ``',
      )
      expect(result).toContain('~~~js meta\nreturn "tilde"\n~~~')
      expect(result).toContain('```js\ndv.paragraph("block")\n```')
      expect(result).toContain('```js title=\'demo\'\nreturn "engine"\n```')
      expect(result).toContain('> ```js\n> dv.paragraph("ref")\n> ```')
      expect(result).toContain('```js\nreturn 42\n```')
      expect(result).toContain('```dataviewjs-docs\nexample\n```')
      expect(result).toContain('```python\nprint("ok")\n```')
    })
  })

  describe('formatConversationToMarkdown', () => {
    it('generates YAML frontmatter and converts user and assistant messages', async () => {
      const app = createMockApp({
        'Notes/Doc.md': 'Alpha\nBeta\nGamma',
      })
      const conversation: ChatConversation = {
        id: 'conv-1',
        title: 'Project: "Summary"',
        createdAt: Date.UTC(2026, 0, 10, 12, 0, 0),
        updatedAt: Date.UTC(2026, 0, 10, 12, 30, 0),
        schemaVersion: 1,
        messages: [
          {
            role: 'user',
            id: 'u1',
            content: createLexicalState('Summarize Doc.md'),
            promptContent: null,
            mentionables: [],
          },
          {
            role: 'assistant',
            id: 'a1',
            content:
              '<think>Checking doc</think>\nSummary:\n<smtcmp_block filename="Notes/Doc.md" startLine="1" endLine="2"></smtcmp_block>',
          },
        ],
      }

      const markdown = await formatConversationToMarkdown(conversation, {
        app,
        includeThinking: true,
      })

      expect(markdown).toContain('---\ntitle: "Project: \\"Summary\\""')
      expect(markdown).toContain('createdAt: 2026-01-10T12:00:00.000Z')
      expect(markdown).toContain('updatedAt: 2026-01-10T12:30:00.000Z')
      expect(markdown).toContain(
        'chatLink: "obsidian://smart-composer-chat?id=conv-1"',
      )
      expect(markdown).toContain('## User\n\nSummarize Doc.md')
      expect(markdown).toContain('> [!note]- Thinking\n> Checking doc')
      expect(markdown).toContain('> Alpha\n> Beta')
      expect(markdown).not.toContain('<smtcmp_block')

      const appWithVaultName = {
        ...app,
        vault: {
          ...app.vault,
          getName: () => 'My Vault',
        },
      } as unknown as App
      const markdownWithVault = await formatConversationToMarkdown(
        conversation,
        {
          app: appWithVaultName,
          includeThinking: false,
        },
      )
      expect(markdownWithVault).toContain(
        'chatLink: "obsidian://smart-composer-chat?vault=My%20Vault&id=conv-1"',
      )
    })

    it('neutralizes executable fences and inline DataviewJS across full exported conversation while keeping YAML frontmatter valid', async () => {
      const app = createMockApp()
      const conversation: ChatConversation = {
        id: 'conv-security',
        title: 'Audit `$= dv.current()`',
        createdAt: Date.UTC(2026, 0, 10, 12, 0, 0),
        updatedAt: Date.UTC(2026, 0, 10, 12, 30, 0),
        schemaVersion: 1,
        messages: [
          {
            role: 'user',
            id: 'u1',
            content: createLexicalState(
              'Check `$= dv.pages()` and\n```dataviewjs\ndv.paragraph(1)\n```',
            ),
            promptContent: null,
            mentionables: [],
          },
          {
            role: 'assistant',
            id: 'a1',
            reasoning: 'Inspecting ` $= dv.current() `\n~~~dataviewjs\n1\n~~~',
            content: [
              'Inline: `$= "PROSE"` and ``$= "MULTI"``',
              '```DataViewJS',
              'dv.paragraph("prose")',
              '```',
              '<smtcmp_block language="js-engine">',
              'return "block"',
              '</smtcmp_block>',
            ].join('\n'),
          },
          {
            role: 'tool',
            id: 't1',
            toolCalls: [
              {
                request: {
                  id: 'tc1',
                  name: 'mcp__eval',
                  arguments:
                    '{"expr":"`$= dv.current()`","snippet":"\\n```js-engine\\nreturn 1\\n```"}\n```dataviewjs\ndv.paragraph("tool")\n```',
                },
                response: {
                  status: ToolCallResponseStatus.Success,
                  data: {
                    type: 'text',
                    text: 'ok',
                  },
                },
              },
            ],
          },
        ],
      }

      const markdown = await formatConversationToMarkdown(conversation, {
        app,
        includeThinking: true,
      })

      const executableFenceRegex =
        /^((?:[ \t]*(?:>|(?:[-*+]|\d+[.)])(?=[ \t])(?:[ \t]+\[[ xX]\](?=[ \t]))?))*[ \t]*(?:`{3,}|~{3,})[ \t]*)(dataviewjs|js-engine)(?![\w-])/gim
      const unescapedInlineDvjsRegex = /`[ \t]*\$=/g

      expect([...markdown.matchAll(executableFenceRegex)]).toHaveLength(0)
      expect([...markdown.matchAll(unescapedInlineDvjsRegex)]).toHaveLength(0)

      // YAML frontmatter title must remain valid JSON/YAML double-quoted string
      const titleLine = markdown
        .split('\n')
        .find((line) => line.startsWith('title: '))
      expect(titleLine).toBeDefined()
      expect(JSON.parse((titleLine ?? '').slice('title: '.length))).toBe(
        'Audit `\\$= dv.current()`',
      )

      expect(markdown).toContain('# Audit `\\$= dv.current()`')
      expect(markdown).toContain('> ~~~js\n> 1\n> ~~~')
      expect(markdown).toContain('> ```js\n> dv.paragraph("tool")\n> ```')
      expect(markdown).toContain('```js\nreturn "block"\n```')
    })

    it('reads each unique referenced note only once across multiple messages and blocks', async () => {
      const vaultFiles: Record<string, string> = {
        'Notes/A.md': 'A1\nA2\nA3\nA4',
        'Notes/B.md': 'B1\nB2\nB3\nB4',
      }
      const fileObjects = new Map<string, TFile>(
        Object.keys(vaultFiles).map((filePath) => [
          filePath,
          { path: filePath } as TFile,
        ]),
      )
      const cachedRead = jest.fn(
        async (file: TFile) => vaultFiles[file.path] ?? '',
      )
      const getLeavesOfType = jest.fn(() => [])
      const app = {
        vault: {
          getFileByPath: (filePath: string) =>
            fileObjects.get(filePath) ?? null,
          cachedRead,
        },
        workspace: {
          getLeavesOfType,
        },
      } as unknown as App

      const conversation: ChatConversation = {
        id: 'conv-dedup',
        title: 'Deduplicated Reads',
        createdAt: Date.UTC(2026, 0, 10, 12, 0, 0),
        updatedAt: Date.UTC(2026, 0, 10, 12, 30, 0),
        schemaVersion: 1,
        messages: [
          {
            role: 'assistant',
            id: 'a1',
            content: [
              '<smtcmp_block filename="Notes/A.md" startLine="1" endLine="2"></smtcmp_block>',
              '<smtcmp_block filename="Notes/A.md" startLine="3" endLine="4"></smtcmp_block>',
              '<smtcmp_block filename="Notes/B.md" startLine="1" endLine="1"></smtcmp_block>',
            ].join('\n'),
          },
          {
            role: 'assistant',
            id: 'a2',
            content: [
              '<smtcmp_block filename="Notes/B.md" startLine="2" endLine="4"></smtcmp_block>',
              '<smtcmp_block filename="Notes/A.md" startLine="2" endLine="3"></smtcmp_block>',
            ].join('\n'),
          },
        ],
      }

      const markdown = await formatConversationToMarkdown(conversation, { app })

      expect(cachedRead).toHaveBeenCalledTimes(2)
      expect(getLeavesOfType).toHaveBeenCalledTimes(1)
      expect(markdown).toContain(
        '> [!quote] [[Notes/A.md]] (lines 1-2)\n> A1\n> A2',
      )
      expect(markdown).toContain(
        '> [!quote] [[Notes/A.md]] (lines 3-4)\n> A3\n> A4',
      )
      expect(markdown).toContain('> [!quote] [[Notes/B.md]] (lines 1-1)\n> B1')
      expect(markdown).toContain(
        '> [!quote] [[Notes/B.md]] (lines 2-4)\n> B2\n> B3\n> B4',
      )
      expect(markdown).toContain(
        '> [!quote] [[Notes/A.md]] (lines 2-3)\n> A2\n> A3',
      )
    })

    it('bounds in-flight vault.cachedRead concurrency and preserves message and block order', async () => {
      const noteCount = 12
      const vaultFiles: Record<string, string> = {}
      const fileObjects = new Map<string, TFile>()
      for (let i = 0; i < noteCount; i++) {
        const path = `Notes/Note-${i}.md`
        vaultFiles[path] = `Note ${i} line 1\nNote ${i} line 2`
        fileObjects.set(path, { path } as TFile)
      }

      let inFlight = 0
      let maxInFlight = 0
      const cachedRead = jest.fn(async (file: TFile) => {
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        // Reverse delay so later notes finish earlier if unordered
        const index = Number(file.path.match(/Note-(\d+)/)?.[1] ?? 0)
        await new Promise((resolve) =>
          setTimeout(resolve, (noteCount - index) * 2),
        )
        inFlight -= 1
        return vaultFiles[file.path]
      })

      const app = {
        vault: {
          getFileByPath: (filePath: string) =>
            fileObjects.get(filePath) ?? null,
          cachedRead,
        },
        workspace: {
          getLeavesOfType: () => [],
        },
      } as unknown as App

      const conversation: ChatConversation = {
        id: 'conv-concurrency',
        title: 'Concurrency Cap',
        createdAt: Date.UTC(2026, 0, 10, 12, 0, 0),
        updatedAt: Date.UTC(2026, 0, 10, 12, 30, 0),
        schemaVersion: 1,
        messages: Array.from({ length: noteCount }, (_, i) => ({
          role: 'assistant' as const,
          id: `a-${i}`,
          content: `Turn ${i}:\n<smtcmp_block filename="Notes/Note-${i}.md" startLine="1" endLine="2"></smtcmp_block>`,
        })),
      }

      const markdown = await formatConversationToMarkdown(conversation, { app })

      expect(cachedRead).toHaveBeenCalledTimes(noteCount)
      expect(maxInFlight).toBeGreaterThan(1)
      expect(maxInFlight).toBeLessThanOrEqual(MAX_REFERENCE_READ_CONCURRENCY)

      let prevPos = -1
      for (let i = 0; i < noteCount; i++) {
        const marker = `Turn ${i}:\n\n> [!quote] [[Notes/Note-${i}.md]] (lines 1-2)\n> Note ${i} line 1\n> Note ${i} line 2`
        const pos = markdown.indexOf(marker)
        expect(pos).toBeGreaterThan(prevPos)
        prevPos = pos
      }
    })

    it('prefers open markdown editor buffers over vault.cachedRead and scans workspace leaves at most once', async () => {
      const vaultFiles: Record<string, string> = {
        'Notes/Open.md': 'Disk line 1\nDisk line 2',
        'Notes/Closed.md': 'Closed line 1\nClosed line 2',
      }
      const fileObjects = new Map<string, TFile>(
        Object.keys(vaultFiles).map((filePath) => [
          filePath,
          { path: filePath } as TFile,
        ]),
      )

      const firstOpenView = Object.assign(
        Object.create(MarkdownView.prototype),
        {
          file: fileObjects.get('Notes/Open.md'),
          getViewData: jest.fn(() => 'Unsaved line 1\nUnsaved line 2'),
        },
      )
      const secondOpenView = Object.assign(
        Object.create(MarkdownView.prototype),
        {
          file: fileObjects.get('Notes/Open.md'),
          getViewData: jest.fn(() => 'Second pane should not override'),
        },
      )
      const unrelatedOpenView = Object.assign(
        Object.create(MarkdownView.prototype),
        {
          file: { path: 'Notes/Unrelated.md' } as TFile,
          getViewData: jest.fn(() => 'Unrelated'),
        },
      )

      const getLeavesOfType = jest.fn(() => [
        { view: unrelatedOpenView },
        { view: firstOpenView },
        { view: secondOpenView },
      ])
      const cachedRead = jest.fn(
        async (file: TFile) => vaultFiles[file.path] ?? '',
      )

      const app = {
        vault: {
          getFileByPath: (filePath: string) =>
            fileObjects.get(filePath) ?? null,
          cachedRead,
        },
        workspace: {
          getLeavesOfType,
        },
      } as unknown as App

      const conversation: ChatConversation = {
        id: 'conv-open-editor',
        title: 'Open Editor Precedence',
        createdAt: Date.UTC(2026, 0, 10, 12, 0, 0),
        updatedAt: Date.UTC(2026, 0, 10, 12, 30, 0),
        schemaVersion: 1,
        messages: [
          {
            role: 'assistant',
            id: 'a1',
            content: [
              '<smtcmp_block filename="Notes/Open.md" startLine="1" endLine="2"></smtcmp_block>',
              '<smtcmp_block filename="Notes/Closed.md" startLine="1" endLine="2"></smtcmp_block>',
              '<smtcmp_block filename="Notes/Missing.md" startLine="1" endLine="2"></smtcmp_block>',
            ].join('\n'),
          },
          {
            role: 'assistant',
            id: 'a2',
            content:
              '<smtcmp_block filename="Notes/Open.md" startLine="2" endLine="2"></smtcmp_block>',
          },
        ],
      }

      const markdown = await formatConversationToMarkdown(conversation, { app })

      expect(getLeavesOfType).toHaveBeenCalledTimes(1)
      expect(getLeavesOfType).toHaveBeenCalledWith('markdown')
      expect(firstOpenView.getViewData).toHaveBeenCalledTimes(1)
      expect(secondOpenView.getViewData).not.toHaveBeenCalled()
      expect(unrelatedOpenView.getViewData).not.toHaveBeenCalled()
      expect(cachedRead).toHaveBeenCalledTimes(1)
      expect(cachedRead).toHaveBeenCalledWith(
        fileObjects.get('Notes/Closed.md'),
      )
      expect(markdown).toContain('> Unsaved line 1\n> Unsaved line 2')
      expect(markdown).toContain('> Closed line 1\n> Closed line 2')
      expect(markdown).toContain('[[Notes/Missing.md]] (lines 1-2)')
      expect(markdown).not.toContain('Disk line 1')
    })

    it('shares a single reference cache across formatAssistantContentsToMarkdown and propagates read errors', async () => {
      const vaultFiles: Record<string, string> = {
        'Notes/Shared.md': 'Line 1\nLine 2\nLine 3',
        'Notes/Empty.md': '',
      }
      const fileObjects = new Map<string, TFile>(
        Object.keys(vaultFiles).map((filePath) => [
          filePath,
          { path: filePath } as TFile,
        ]),
      )
      const cachedRead = jest.fn(
        async (file: TFile) => vaultFiles[file.path] ?? '',
      )
      const getLeavesOfType = jest.fn(() => [])
      const app = {
        vault: {
          getFileByPath: (filePath: string) =>
            fileObjects.get(filePath) ?? null,
          cachedRead,
        },
        workspace: {
          getLeavesOfType,
        },
      } as unknown as App

      const results = await formatAssistantContentsToMarkdown(
        [
          '<smtcmp_block filename="Notes/Shared.md" startLine="1" endLine="2"></smtcmp_block>',
          '<smtcmp_block filename="Notes/Shared.md" startLine="10" endLine="12"></smtcmp_block>',
          '<smtcmp_block filename="Notes/Empty.md" startLine="1" endLine="1"></smtcmp_block>',
        ],
        { app },
      )

      expect(cachedRead).toHaveBeenCalledTimes(2)
      expect(getLeavesOfType).toHaveBeenCalledTimes(1)
      expect(results[0]).toBe(
        '> [!quote] [[Notes/Shared.md]] (lines 1-2)\n> Line 1\n> Line 2',
      )
      expect(results[1]).toBe('[[Notes/Shared.md]] (lines 10-12)')
      expect(results[2]).toBe('[[Notes/Empty.md]] (lines 1-1)')

      const failingApp = {
        vault: {
          getFileByPath: () => ({ path: 'Notes/Broken.md' }) as TFile,
          cachedRead: jest.fn(async () => {
            throw new Error('disk read failure')
          }),
        },
        workspace: {
          getLeavesOfType: () => [],
        },
      } as unknown as App

      await expect(
        formatAssistantContentsToMarkdown(
          [
            '<smtcmp_block filename="Notes/Broken.md" startLine="1" endLine="2"></smtcmp_block>',
          ],
          { app: failingApp },
        ),
      ).rejects.toThrow('disk read failure')
    })
  })
})
