import { App, TFile } from 'obsidian'

import {
  MAX_BATCH_CONTEXT_FILES,
  getBatchContextNoticeMessage,
  hasEligibleBatchContext,
  resolveBatchContext,
} from './batch-context'

function createMockFile(path: string): TFile {
  const file = Object.create(TFile.prototype) as TFile
  const name = path.split('/').pop() ?? path
  Object.assign(file, {
    path,
    name,
    basename: name.replace(/\.[^.]+$/, ''),
    extension: name.includes('.') ? (name.split('.').pop() ?? '') : '',
  })
  return file
}

function createMockApp({
  openFiles = [],
  activeFile = null,
  filesByPath = {},
  resolvedLinks = {},
}: {
  openFiles?: TFile[]
  activeFile?: TFile | null
  filesByPath?: Record<string, TFile>
  resolvedLinks?: Record<string, Record<string, number>>
}): App {
  return {
    workspace: {
      getLeavesOfType: jest.fn(() =>
        openFiles.map((file) => ({
          view: { file },
        })),
      ),
      getActiveFile: jest.fn(() => activeFile),
    },
    vault: {
      getFileByPath: jest.fn((path: string) => filesByPath[path] ?? null),
    },
    metadataCache: {
      resolvedLinks,
    },
  } as unknown as App
}

describe('resolveBatchContext', () => {
  describe('open-tabs', () => {
    it('deduplicates open Markdown tabs, filters non-Markdown files, and sorts deterministically', () => {
      const noteB = createMockFile('Notes/B.md')
      const noteA = createMockFile('Notes/A.md')
      const noteADup = createMockFile('Notes/A.md')
      const upperMd = createMockFile('Notes/README.MD')
      const pdf = createMockFile('Docs/Spec.pdf')

      const app = createMockApp({
        openFiles: [noteB, pdf, noteA, noteADup, upperMd],
      })

      const result = resolveBatchContext(app, 'open-tabs')

      expect(result.files.map((f) => f.path)).toEqual([
        'Notes/A.md',
        'Notes/B.md',
        'Notes/README.MD',
      ])
      expect(result.mentionables).toEqual([
        { type: 'file', file: noteA },
        { type: 'file', file: noteB },
        { type: 'file', file: upperMd },
      ])
      expect(result.totalEligibleCount).toBe(3)
      expect(result.truncatedCount).toBe(0)
      expect(getBatchContextNoticeMessage(result)).toBeNull()
    })
  })

  describe('linked-notes', () => {
    it('resolves outgoing 1-hop Markdown links, omits self-links, unresolved links, and non-Markdown files', () => {
      const hub = createMockFile('Hub.md')
      const alpha = createMockFile('Notes/Alpha.md')
      const beta = createMockFile('Notes/Beta.md')
      const image = createMockFile('Assets/chart.png')

      const app = createMockApp({
        activeFile: hub,
        filesByPath: {
          [hub.path]: hub,
          [alpha.path]: alpha,
          [beta.path]: beta,
          [image.path]: image,
        },
        resolvedLinks: {
          [hub.path]: {
            [beta.path]: 2,
            [hub.path]: 1,
            [image.path]: 1,
            [alpha.path]: 1,
            'Notes/Missing.md': 1,
            'Notes/ZeroCount.md': 0,
          },
        },
      })

      const result = resolveBatchContext(app, 'linked-notes')

      expect(result.files.map((f) => f.path)).toEqual([
        'Notes/Alpha.md',
        'Notes/Beta.md',
      ])
      expect(result.mentionables).toEqual([
        { type: 'file', file: alpha },
        { type: 'file', file: beta },
      ])
      expect(result.totalEligibleCount).toBe(2)
      expect(result.truncatedCount).toBe(0)
    })
  })

  describe('backlinks', () => {
    it('resolves incoming backlinks from resolvedLinks, omits self-links and non-Markdown files', () => {
      const target = createMockFile('Projects/Spec.md')
      const refB = createMockFile('Daily/2026-01-02.md')
      const refA = createMockFile('Daily/2026-01-01.md')
      const canvas = createMockFile('Board.canvas')

      const app = createMockApp({
        activeFile: target,
        filesByPath: {
          [target.path]: target,
          [refA.path]: refA,
          [refB.path]: refB,
          [canvas.path]: canvas,
        },
        resolvedLinks: {
          [refB.path]: { [target.path]: 1 },
          [target.path]: { [target.path]: 2 },
          [refA.path]: { [target.path]: 3 },
          [canvas.path]: { [target.path]: 1 },
          'Notes/Zero.md': { [target.path]: 0 },
          'Notes/Other.md': { 'Elsewhere.md': 1 },
        },
      })

      const result = resolveBatchContext(app, 'backlinks')

      expect(result.files.map((f) => f.path)).toEqual([
        'Daily/2026-01-01.md',
        'Daily/2026-01-02.md',
      ])
      expect(result.mentionables).toEqual([
        { type: 'file', file: refA },
        { type: 'file', file: refB },
      ])
    })
  })

  describe('excludePatterns filtering', () => {
    it('excludes paths matching ragOptions.excludePatterns across all sources', () => {
      const hub = createMockFile('Hub.md')
      const keep = createMockFile('Notes/Keep.md')
      const secret = createMockFile('Private/Secret.md')
      const template = createMockFile('Templates/Daily.md')

      const app = createMockApp({
        openFiles: [hub, keep, secret, template],
        activeFile: hub,
        filesByPath: {
          [hub.path]: hub,
          [keep.path]: keep,
          [secret.path]: secret,
          [template.path]: template,
        },
        resolvedLinks: {
          [hub.path]: {
            [keep.path]: 1,
            [secret.path]: 1,
            [template.path]: 1,
          },
          [keep.path]: { [hub.path]: 1 },
          [secret.path]: { [hub.path]: 1 },
        },
      })

      const excludePatterns = ['Private/**', 'Templates/**']

      expect(
        resolveBatchContext(app, 'open-tabs', { excludePatterns }).files.map(
          (f) => f.path,
        ),
      ).toEqual(['Hub.md', 'Notes/Keep.md'])

      expect(
        resolveBatchContext(app, 'linked-notes', { excludePatterns }).files.map(
          (f) => f.path,
        ),
      ).toEqual(['Notes/Keep.md'])

      expect(
        resolveBatchContext(app, 'backlinks', { excludePatterns }).files.map(
          (f) => f.path,
        ),
      ).toEqual(['Notes/Keep.md'])
    })
  })

  describe('batch file cap and notices', () => {
    it('caps eligible notes at 20 after deterministic sorting and reports skipped count', () => {
      const hub = createMockFile('Hub.md')
      const filesByPath: Record<string, TFile> = { [hub.path]: hub }
      const outgoing: Record<string, number> = {}

      for (let i = 25; i >= 1; i -= 1) {
        const padded = String(i).padStart(2, '0')
        const file = createMockFile(`Notes/Note-${padded}.md`)
        filesByPath[file.path] = file
        outgoing[file.path] = 1
      }

      const app = createMockApp({
        activeFile: hub,
        filesByPath,
        resolvedLinks: {
          [hub.path]: outgoing,
        },
      })

      const result = resolveBatchContext(app, 'linked-notes')

      expect(result.files).toHaveLength(MAX_BATCH_CONTEXT_FILES)
      expect(result.files[0].path).toBe('Notes/Note-01.md')
      expect(result.files[MAX_BATCH_CONTEXT_FILES - 1].path).toBe(
        'Notes/Note-20.md',
      )
      expect(result.totalEligibleCount).toBe(25)
      expect(result.truncatedCount).toBe(5)
      expect(getBatchContextNoticeMessage(result)).toBe(
        `Added 20 linked notes to chat (5 skipped due to the ${MAX_BATCH_CONTEXT_FILES}-note limit).`,
      )
    })

    it('returns an empty notice message when no eligible notes exist', () => {
      const isolated = createMockFile('Isolated.md')
      const app = createMockApp({
        activeFile: isolated,
        openFiles: [],
        resolvedLinks: {},
      })

      const emptyTabs = resolveBatchContext(app, 'open-tabs')
      expect(emptyTabs.files).toEqual([])
      expect(getBatchContextNoticeMessage(emptyTabs)).toBe(
        'No eligible open Markdown tabs to add to chat.',
      )

      const emptyLinks = resolveBatchContext(app, 'linked-notes')
      expect(emptyLinks.files).toEqual([])
      expect(getBatchContextNoticeMessage(emptyLinks)).toBe(
        'No eligible linked notes to add to chat.',
      )

      const emptyBacklinks = resolveBatchContext(app, 'backlinks')
      expect(emptyBacklinks.files).toEqual([])
      expect(getBatchContextNoticeMessage(emptyBacklinks)).toBe(
        'No eligible backlinks to add to chat.',
      )
    })
  })

  describe('hasEligibleBatchContext', () => {
    it('short-circuits on the first eligible backlink without resolving remaining links', () => {
      const target = createMockFile('Projects/Spec.md')
      const refA = createMockFile('Daily/2026-01-01.md')
      const refB = createMockFile('Daily/2026-01-02.md')
      const excluded = createMockFile('Private/Hidden.md')

      const app = createMockApp({
        activeFile: target,
        filesByPath: {
          [target.path]: target,
          [excluded.path]: excluded,
          [refA.path]: refA,
          [refB.path]: refB,
        },
        resolvedLinks: {
          [excluded.path]: { [target.path]: 1 },
          [refA.path]: { [target.path]: 1 },
          [refB.path]: { [target.path]: 1 },
        },
      })

      const getFileByPathSpy = jest.spyOn(app.vault, 'getFileByPath')

      expect(
        hasEligibleBatchContext(app, 'backlinks', {
          excludePatterns: ['Private/**'],
        }),
      ).toBe(true)
      expect(getFileByPathSpy).toHaveBeenCalledTimes(1)
      expect(getFileByPathSpy).toHaveBeenCalledWith(refA.path)
    })

    it('returns false when no eligible links exist after exclusions', () => {
      const target = createMockFile('Projects/Spec.md')
      const excluded = createMockFile('Private/Hidden.md')
      const app = createMockApp({
        activeFile: target,
        filesByPath: {
          [target.path]: target,
          [excluded.path]: excluded,
        },
        resolvedLinks: {
          [excluded.path]: { [target.path]: 1 },
        },
      })
      const getFileByPathSpy = jest.spyOn(app.vault, 'getFileByPath')

      expect(
        hasEligibleBatchContext(app, 'backlinks', {
          excludePatterns: ['Private/**'],
        }),
      ).toBe(false)
      expect(getFileByPathSpy).not.toHaveBeenCalled()
    })
  })
})
