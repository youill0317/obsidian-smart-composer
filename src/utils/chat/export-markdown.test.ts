import { SerializedEditorState } from 'lexical'
import { App, TFile } from 'obsidian'

import { ChatConversation } from '../../database/json/chat/types'
import { ToolCallResponseStatus } from '../../types/tool-call.types'

import {
  formatAssistantContentToMarkdown,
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

  describe('formatAssistantContentToMarkdown', () => {
    it('strips smtcmp_block tags and converts code blocks to fenced Markdown', async () => {
      const app = createMockApp()
      const input = [
        'Here is an update:',
        '<smtcmp_block language="ts" filename="src/app.ts">',
        'const x = 1',
        '</smtcmp_block>',
      ].join('\n')

      const result = await formatAssistantContentToMarkdown(input, { app })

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

      const result = await formatAssistantContentToMarkdown(input, { app })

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

      const result = await formatAssistantContentToMarkdown(input, { app })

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

      const result = await formatAssistantContentToMarkdown(input, { app })

      expect(result).not.toContain('<smtcmp_block')
      expect(result).toBe('[[Missing.md]] (lines 5-8)')
    })

    it('omits or formats think blocks based on includeThinking', async () => {
      const app = createMockApp()
      const input = '<think>Step 1\nStep 2</think>\nFinal answer.'

      const omitted = await formatAssistantContentToMarkdown(input, {
        app,
        includeThinking: false,
      })
      expect(omitted).toBe('Final answer.')
      expect(omitted).not.toContain('Step 1')

      const included = await formatAssistantContentToMarkdown(input, {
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

      const result = await formatAssistantContentToMarkdown(input, {
        app,
        includeThinking: true,
        reasoning:
          'Reasoning ` $= dv.current() ` and\n```js-engine\nreturn 0\n```',
      })

      const executableFenceRegex =
        /^((?:[ \t]*(?:>|(?:[-*+]|\d+[.)])(?=[ \t])(?:[ \t]+\[[ xX]\](?=[ \t]))?))*[ \t]*(?:`{3,}|~{3,})[ \t]*)(dataviewjs|js-engine)(?![\w-])/gim
      const unescapedInlineDvjsRegex = /`[ \t]*\$=/g

      expect([...result.matchAll(executableFenceRegex)]).toHaveLength(0)
      expect([...result.matchAll(unescapedInlineDvjsRegex)]).toHaveLength(0)

      expect(result).toContain('> ```js\n> return 0\n> ```')
      expect(result).toContain('> Reasoning ` \\$= dv.current() `')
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
      expect(markdown).toContain('## User\n\nSummarize Doc.md')
      expect(markdown).toContain('> [!note]- Thinking\n> Checking doc')
      expect(markdown).toContain('> Alpha\n> Beta')
      expect(markdown).not.toContain('<smtcmp_block')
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
  })
})
