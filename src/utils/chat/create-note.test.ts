import { App, Notice, TFile } from 'obsidian'

import { AssistantToolMessageGroup } from '../../types/chat'

import {
  createNoteFromContent,
  extractTitleFromMarkdown,
  formatMessageGroupToMarkdown,
} from './create-note'

function createMockApp(options?: { existingFiles?: Record<string, string> }) {
  const files = new Map<string, string>(
    Object.entries(options?.existingFiles ?? {}),
  )
  const folders = new Set<string>()
  const createdFolders: string[] = []
  const openFile = jest.fn().mockResolvedValue(undefined)
  const getLeaf = jest.fn(() => ({ openFile }))

  const app = {
    vault: {
      getFileByPath: (filePath: string) =>
        files.has(filePath) ? ({ path: filePath } as TFile) : null,
      getAbstractFileByPath: (filePath: string) =>
        files.has(filePath) || folders.has(filePath)
          ? ({ path: filePath } as TFile)
          : null,
      cachedRead: async (file: TFile) => files.get(file.path) ?? '',
      createFolder: jest.fn(async (folderPath: string) => {
        folders.add(folderPath)
        createdFolders.push(folderPath)
      }),
      create: jest.fn(async (filePath: string, content: string) => {
        files.set(filePath, content)
        return { path: filePath } as TFile
      }),
      adapter: {
        exists: async (filePath: string) =>
          files.has(filePath) || folders.has(filePath),
      },
    },
    workspace: {
      getLeavesOfType: jest.fn(() => []),
      getLeaf,
    },
  } as unknown as App

  return { app, files, createdFolders, openFile, getLeaf }
}

describe('create-note', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  describe('formatMessageGroupToMarkdown', () => {
    it('strips smtcmp_block tags, omits thinking, and resolves reference blocks', async () => {
      const { app } = createMockApp({
        existingFiles: {
          'Notes/Source.md': 'Alpha\nBeta\nGamma',
        },
      })
      const messages: AssistantToolMessageGroup = [
        {
          role: 'assistant',
          id: 'a-1',
          content: [
            '<think>Internal reasoning</think>',
            'Summary paragraph.',
            '<smtcmp_block filename="Notes/Source.md" startLine="1" endLine="2"></smtcmp_block>',
            '<smtcmp_block language="ts" filename="src/demo.ts">',
            'export const value = 42',
            '</smtcmp_block>',
          ].join('\n'),
        },
      ]

      const result = await formatMessageGroupToMarkdown(messages, app)

      expect(result).not.toContain('<smtcmp_block')
      expect(result).not.toContain('</smtcmp_block>')
      expect(result).not.toContain('Internal reasoning')
      expect(result).toContain('Summary paragraph.')
      expect(result).toContain('> [!quote] [[Notes/Source.md]] (lines 1-2)')
      expect(result).toContain('> Alpha\n> Beta')
      expect(result).toContain('```ts\nexport const value = 42\n```')
    })
  })

  describe('extractTitleFromMarkdown', () => {
    it('extracts the first heading outside fenced code blocks', () => {
      const markdown = [
        '```markdown',
        '# Not a real heading',
        '```',
        'Intro text',
        '## Weekly Review Plan ##',
        'Body',
      ].join('\n')

      expect(extractTitleFromMarkdown(markdown)).toBe('Weekly Review Plan')
    })

    it('returns null when no Markdown heading is present', () => {
      expect(extractTitleFromMarkdown('Just a plain paragraph.')).toBeNull()
    })
  })

  describe('createNoteFromContent', () => {
    it('normalizes filename, creates parent folders, resolves collisions, and opens the new note', async () => {
      const { app, files, createdFolders, openFile } = createMockApp({
        existingFiles: {
          'Projects/2026/Roadmap.md': 'existing',
        },
      })

      const created = await createNoteFromContent({
        app,
        content: '# Roadmap\nDetails',
        filename: '/Projects/2026/Roadmap.md',
      })

      expect(created?.path).toBe('Projects/2026/Roadmap 1.md')
      expect(createdFolders).toEqual(['Projects', 'Projects/2026'])
      expect(files.get('Projects/2026/Roadmap 1.md')).toBe('# Roadmap\nDetails')
      expect(openFile).toHaveBeenCalledWith(created)
      expect(Notice).toHaveBeenCalledWith(
        'Created note: Projects/2026/Roadmap 1.md',
      )
    })

    it('derives title from first heading and saves in exportFolder for assistant messages', async () => {
      const { app, files, createdFolders, openFile } = createMockApp()

      const created = await createNoteFromContent({
        app,
        content: '# Meeting: Summary?\n\n- Action item',
        exportFolder: 'AI Notes/Exports',
        conversationTitle: 'Fallback Conversation',
      })

      expect(created?.path).toBe('AI Notes/Exports/Meeting Summary.md')
      expect(createdFolders).toEqual(['AI Notes', 'AI Notes/Exports'])
      expect(files.get('AI Notes/Exports/Meeting Summary.md')).toBe(
        '# Meeting: Summary?\n\n- Action item',
      )
      expect(openFile).toHaveBeenCalledWith(created)
    })

    it('falls back to conversationTitle and saves at vault root when exportFolder is empty', async () => {
      const { app, files, createdFolders, openFile } = createMockApp()

      const created = await createNoteFromContent({
        app,
        content: 'Plain summary without a heading.',
        exportFolder: '',
        conversationTitle: 'Daily Digest',
      })

      expect(created?.path).toBe('Daily Digest.md')
      expect(createdFolders).toEqual([])
      expect(files.get('Daily Digest.md')).toBe(
        'Plain summary without a heading.',
      )
      expect(openFile).toHaveBeenCalledWith(created)
    })
  })
})
