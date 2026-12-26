import { App, TAbstractFile, TFile, TFolder } from 'obsidian'

import {
  hasDraggableVaultItems,
  isPotentialVaultDrag,
  resolveVaultDrop,
  resolveVaultDropMentionables,
} from './drag-drop'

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

function createMockFolder(path: string): TFolder {
  const folder = Object.create(TFolder.prototype) as TFolder
  const name = path.split('/').pop() ?? path
  Object.assign(folder, {
    path,
    name,
    children: [],
  })
  return folder
}

function createMockDataTransfer(
  data: Record<string, string> = {},
  types?: string[],
) {
  return {
    types: types ?? Object.keys(data),
    getData: (format: string) => data[format] ?? '',
  }
}

function createMockApp({
  vaultName = 'My Vault',
  filesByPath = {},
  linkTargets = {},
  draggable,
  omitDragManager = false,
}: {
  vaultName?: string
  filesByPath?: Record<string, TAbstractFile>
  linkTargets?: Record<string, TFile>
  draggable?: unknown
  omitDragManager?: boolean
} = {}): App {
  const app = {
    vault: {
      getName: jest.fn(() => vaultName),
      getAbstractFileByPath: jest.fn(
        (path: string) => filesByPath[path] ?? null,
      ),
    },
    metadataCache: {
      getFirstLinkpathDest: jest.fn(
        (linkpath: string) => linkTargets[linkpath] ?? null,
      ),
    },
  } as unknown as App & { dragManager?: { draggable?: unknown } }

  if (!omitDragManager) {
    app.dragManager = { draggable }
  }

  return app
}

describe('resolveVaultDropMentionables', () => {
  it('resolves a single TFile from app.dragManager.draggable', () => {
    const note = createMockFile('Notes/Roadmap.md')
    const app = createMockApp({
      draggable: { type: 'file', file: note },
    })

    const result = resolveVaultDropMentionables(app, createMockDataTransfer())

    expect(result).toEqual([{ type: 'file', file: note }])
    expect(hasDraggableVaultItems(app)).toBe(true)
  })

  it('resolves a single TFolder from app.dragManager.draggable', () => {
    const folder = createMockFolder('Projects/Alpha')
    const app = createMockApp({
      draggable: { type: 'folder', file: folder },
    })

    const result = resolveVaultDropMentionables(app, createMockDataTransfer())

    expect(result).toEqual([{ type: 'folder', folder }])
  })

  it('resolves multi-selected files and folders from app.dragManager.draggable and deduplicates', () => {
    const noteA = createMockFile('Notes/A.md')
    const noteB = createMockFile('Notes/B.md')
    const folder = createMockFolder('Archive')
    const app = createMockApp({
      draggable: { type: 'files', files: [noteA, folder, noteB, noteA] },
    })

    const result = resolveVaultDropMentionables(app, createMockDataTransfer())

    expect(result).toEqual([
      { type: 'file', file: noteA },
      { type: 'folder', folder },
      { type: 'file', file: noteB },
    ])
  })

  it('parses encoded obsidian://open URIs from DataTransfer when dragManager is absent', () => {
    const note = createMockFile('Folder Name/Meeting Notes.md')
    const app = createMockApp({
      vaultName: 'My Vault',
      filesByPath: {
        'Folder Name/Meeting Notes.md': note,
      },
      omitDragManager: true,
    })

    const dataTransfer = createMockDataTransfer({
      'text/uri-list':
        '# Obsidian URI\nobsidian://open?vault=My%20Vault&file=Folder%20Name%2FMeeting%20Notes',
    })

    const result = resolveVaultDropMentionables(app, dataTransfer)

    expect(result).toEqual([{ type: 'file', file: note }])
    expect(isPotentialVaultDrag(app, dataTransfer)).toBe(true)
  })

  it('rejects obsidian://open URIs targeting a different vault', () => {
    const note = createMockFile('Notes/Secret.md')
    const app = createMockApp({
      vaultName: 'Work Vault',
      filesByPath: {
        'Notes/Secret.md': note,
      },
      omitDragManager: true,
    })

    const dataTransfer = createMockDataTransfer({
      'text/plain':
        'obsidian://open?vault=Personal%20Vault&file=Notes%2FSecret.md',
    })

    const result = resolveVaultDropMentionables(app, dataTransfer)

    expect(result).toEqual([])
  })

  it('parses wikilinks with aliases, headings, and embeds via metadataCache fallback', () => {
    const noteA = createMockFile('Daily/2026-12-25.md')
    const noteB = createMockFile('Projects/Spec.md')
    const app = createMockApp({
      linkTargets: {
        '2026-12-25': noteA,
        'Projects/Spec': noteB,
      },
      omitDragManager: true,
    })

    const dataTransfer = createMockDataTransfer({
      'text/plain':
        '[[2026-12-25|Today]]\n[[Projects/Spec#Architecture|Arch]]\n![[2026-12-25#Summary]]',
    })

    const result = resolveVaultDropMentionables(app, dataTransfer)

    expect(result).toEqual([
      { type: 'file', file: noteA },
      { type: 'file', file: noteB },
    ])
  })

  it('ignores plain-text prose drops even when they contain a wikilink', () => {
    const note = createMockFile('Notes/Roadmap.md')
    const app = createMockApp({
      linkTargets: { Roadmap: note },
      omitDragManager: true,
    })

    const dataTransfer = createMockDataTransfer({
      'text/plain': 'Please summarize [[Roadmap]] for me',
    })

    expect(resolveVaultDropMentionables(app, dataTransfer)).toEqual([])
  })

  it('ignores non-vault image file drops', () => {
    const app = createMockApp({ omitDragManager: true })
    const dataTransfer = createMockDataTransfer({}, ['Files'])

    expect(isPotentialVaultDrag(app, dataTransfer)).toBe(false)
    expect(resolveVaultDropMentionables(app, dataTransfer)).toEqual([])
  })

  it('handles undefined dragManager and null dataTransfer safely', () => {
    const app = createMockApp({ omitDragManager: true })

    expect(hasDraggableVaultItems(app)).toBe(false)
    expect(isPotentialVaultDrag(app, null)).toBe(false)
    expect(resolveVaultDropMentionables(app, null)).toEqual([])
  })
})

describe('resolveVaultDrop', () => {
  it('classifies markdown notes, supported raster images, folders, and unsupported files', () => {
    const note = createMockFile('Notes/Roadmap.md')
    const upperMd = createMockFile('Notes/README.MD')
    const png = createMockFile('Assets/diagram.png')
    const upperJpeg = createMockFile('Assets/photo.JPEG')
    const webp = createMockFile('Assets/chart.webp')
    const gif = createMockFile('Assets/demo.gif')
    const pdf = createMockFile('Docs/manual.pdf')
    const mp3 = createMockFile('Audio/memo.mp3')
    const svg = createMockFile('Assets/icon.svg')
    const folder = createMockFolder('Projects/Alpha')
    const app = createMockApp({
      draggable: {
        type: 'files',
        files: [
          note,
          upperMd,
          png,
          upperJpeg,
          webp,
          gif,
          pdf,
          mp3,
          svg,
          folder,
          png,
          pdf,
        ],
      },
    })

    const result = resolveVaultDrop(app, createMockDataTransfer())

    expect(result).toEqual({
      mentionables: [
        { type: 'file', file: note },
        { type: 'file', file: upperMd },
        { type: 'folder', folder },
      ],
      imageFiles: [png, upperJpeg, webp, gif],
      unsupportedFiles: [pdf, mp3, svg],
    })
    expect(hasDraggableVaultItems(app)).toBe(true)
    expect(resolveVaultDropMentionables(app, createMockDataTransfer())).toEqual(
      [
        { type: 'file', file: note },
        { type: 'file', file: upperMd },
        { type: 'folder', folder },
      ],
    )
  })

  it('routes vault images and unsupported files dropped via obsidian://open URI', () => {
    const img = createMockFile('Assets/screenshot.jpg')
    const pdf = createMockFile('Docs/spec.pdf')
    const app = createMockApp({
      vaultName: 'My Vault',
      filesByPath: {
        'Assets/screenshot.jpg': img,
        'Docs/spec.pdf': pdf,
      },
      omitDragManager: true,
    })

    const dataTransfer = createMockDataTransfer({
      'text/uri-list': [
        'obsidian://open?vault=My%20Vault&file=Assets%2Fscreenshot.jpg',
        'obsidian://open?vault=My%20Vault&file=Docs%2Fspec.pdf',
      ].join('\n'),
    })

    expect(resolveVaultDrop(app, dataTransfer)).toEqual({
      mentionables: [],
      imageFiles: [img],
      unsupportedFiles: [pdf],
    })
  })

  it('routes embedded image wikilinks to imageFiles and unsupported wikilinks to unsupportedFiles', () => {
    const img = createMockFile('Assets/mock.png')
    const audio = createMockFile('Audio/clip.mp3')
    const app = createMockApp({
      linkTargets: {
        'Assets/mock.png': img,
        'Audio/clip.mp3': audio,
      },
      omitDragManager: true,
    })

    const dataTransfer = createMockDataTransfer({
      'text/plain': '![[Assets/mock.png]]\n[[Audio/clip.mp3]]',
    })

    expect(resolveVaultDrop(app, dataTransfer)).toEqual({
      mentionables: [],
      imageFiles: [img],
      unsupportedFiles: [audio],
    })
  })
})
