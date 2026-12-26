import fuzzysort from 'fuzzysort'
import { App, TFile, TFolder } from 'obsidian'

import { SearchableMentionable, fuzzySearch } from './fuzzy-search'
import { calculatePathDistanceFromSegments, getOpenFiles } from './obsidian'

jest.mock('fuzzysort', () => ({
  __esModule: true,
  default: jest.requireActual<typeof import('fuzzysort')>('fuzzysort'),
}))

const MS_PER_DAY = 1000 * 60 * 60 * 24

function createMockFile({
  path,
  mtime,
  extension = 'md',
}: {
  path: string
  mtime: number
  extension?: string
}): TFile {
  const segments = path.split('/')
  const name = segments[segments.length - 1]
  return {
    path,
    name,
    extension,
    stat: {
      ctime: mtime,
      mtime,
      size: 100,
    },
  } as unknown as TFile
}

function createMockFolder(path: string): TFolder {
  const segments = path.split('/')
  const name = segments[segments.length - 1]
  return {
    path,
    name,
  } as unknown as TFolder
}

function createMockApp({
  files,
  folders,
  activeFile = null,
  openFiles = [],
}: {
  files: TFile[]
  folders: TFolder[]
  activeFile?: TFile | null
  openFiles?: TFile[]
}) {
  const markdownFiles = files.filter((file) => file.extension === 'md')
  const getFiles = jest.fn(() => files)
  const getMarkdownFiles = jest.fn(() => markdownFiles)
  const getAllFolders = jest.fn(() => folders)
  const getActiveFile = jest.fn(() => activeFile)
  const getLeavesOfType = jest.fn(() =>
    openFiles.map((file) => ({
      view: { file },
    })),
  )

  const app = {
    vault: {
      getFiles,
      getMarkdownFiles,
      getAllFolders,
    },
    workspace: {
      getActiveFile,
      getLeavesOfType,
    },
  } as unknown as App

  return {
    app,
    spies: {
      getFiles,
      getMarkdownFiles,
      getAllFolders,
    },
  }
}

function mentionableKey(item: SearchableMentionable): string {
  switch (item.type) {
    case 'file':
      return `file:${item.file.path}`
    case 'folder':
      return `folder:${item.folder.path}`
    case 'vault':
      return 'vault'
    case 'heading':
      return `heading:${item.file.path}#${item.heading}`
  }
}

// Reference baseline implementation mirroring the pre-optimization logic
// to assert exact ranking and tie-breaking parity.
function baselineFuzzySearch(app: App, query: string): SearchableMentionable[] {
  type BaselineItem =
    | { type: 'vault'; path: string }
    | {
        type: 'file'
        path: string
        name: string
        file: TFile
        opened: boolean
        distance: number | null
        daysSinceLastModified: number
      }
    | {
        type: 'folder'
        path: string
        name: string
        folder: TFolder
        distance: number | null
      }

  const scoreFnWithBoost = ({
    searchItem,
    pathScore,
    nameScore,
  }: {
    searchItem: BaselineItem
    pathScore: number
    nameScore: number
  }): number => {
    const score = Math.max(pathScore, nameScore)
    let boost = 1
    switch (searchItem.type) {
      case 'file': {
        const { opened, distance, daysSinceLastModified } = searchItem
        if (opened) boost = Math.max(boost, 3)
        if (daysSinceLastModified < 30) {
          const recentBoost = 1 + 2 / (daysSinceLastModified + 2)
          boost = Math.max(boost, recentBoost)
        }
        if (distance !== null && distance > 0 && distance <= 5) {
          const nearbyBoost = 1 + 0.5 / Math.max(distance - 1, 1)
          boost = Math.max(boost, nearbyBoost)
        }
        break
      }
      case 'folder': {
        const { distance } = searchItem
        if (distance !== null && distance > 0 && distance <= 5) {
          const nearbyBoost = 1 + 0.5 / Math.max(distance - 1, 1)
          boost = Math.max(boost, nearbyBoost)
        }
        break
      }
      case 'vault': {
        if (score === 1) {
          boost = 3
        }
        break
      }
    }
    return boost > 1 ? Math.log(boost * score + 1) / Math.log(boost + 1) : score
  }

  const toMentionable = (item: BaselineItem): SearchableMentionable => {
    if (item.type === 'file') return { type: 'file', file: item.file }
    if (item.type === 'folder') return { type: 'folder', folder: item.folder }
    return { type: 'vault' }
  }

  const currentFile = app.workspace.getActiveFile()
  const currentFileSegments = currentFile ? currentFile.path.split('/') : null
  const openFiles = getOpenFiles(app)
  const allSupportedFiles = app.vault
    .getFiles()
    .filter((file) => file.extension === 'md')

  const allFilesWithMetadata: BaselineItem[] = allSupportedFiles.map(
    (file) => ({
      type: 'file',
      path: file.path,
      name: file.name,
      file,
      opened: openFiles.some((f) => f.path === file.path),
      distance: currentFileSegments
        ? currentFile === file
          ? null
          : calculatePathDistanceFromSegments(currentFileSegments, file.path)
        : null,
      daysSinceLastModified: (Date.now() - file.stat.mtime) / MS_PER_DAY,
    }),
  )

  const allFoldersWithMetadata: BaselineItem[] = app.vault
    .getAllFolders()
    .map((folder) => ({
      type: 'folder',
      path: folder.path,
      name: folder.name,
      folder,
      distance: currentFileSegments
        ? calculatePathDistanceFromSegments(currentFileSegments, folder.path)
        : null,
    }))

  const searchItems: BaselineItem[] = [
    ...allFilesWithMetadata,
    ...allFoldersWithMetadata,
    { type: 'vault', path: 'vault' },
  ]

  if (!query) {
    return searchItems
      .sort((a, b) => {
        const scoreA = scoreFnWithBoost({
          searchItem: a,
          pathScore: 0.5,
          nameScore: 0.5,
        })
        const scoreB = scoreFnWithBoost({
          searchItem: b,
          pathScore: 0.5,
          nameScore: 0.5,
        })
        return scoreB - scoreA
      })
      .slice(0, 20)
      .map(toMentionable)
  }

  const results = fuzzysort.go(query, searchItems, {
    keys: ['path', 'name'],
    threshold: 0.2,
    limit: 20,
    all: true,
    scoreFn: (result) =>
      scoreFnWithBoost({
        searchItem: result.obj,
        pathScore: result[0].score,
        nameScore: result[1].score,
      }),
  })

  return results.map((result) => toMentionable(result.obj))
}

describe('fuzzySearch', () => {
  const fixedNow = new Date('2026-06-01T12:00:00Z').getTime()

  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(fixedNow)
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  function buildFixtureVault() {
    const activeFile = createMockFile({
      path: 'Projects/Alpha/specs/overview.md',
      mtime: fixedNow - 100 * MS_PER_DAY,
    })
    const openRecentFile = createMockFile({
      path: 'Archive/open-note.md',
      mtime: fixedNow - 2 * MS_PER_DAY,
    })
    const openOldFile = createMockFile({
      path: 'Notes/open-old.md',
      mtime: fixedNow - 90 * MS_PER_DAY,
    })
    const veryRecentFile = createMockFile({
      path: 'Journal/today.md',
      mtime: fixedNow - 0.1 * MS_PER_DAY,
    })
    const somewhatRecentFile = createMockFile({
      path: 'Projects/Alpha/recent-project.md',
      mtime: fixedNow - 10 * MS_PER_DAY,
    })
    const siblingFile = createMockFile({
      path: 'Projects/Alpha/specs/details.md',
      mtime: fixedNow - 60 * MS_PER_DAY,
    })
    const cousinFile = createMockFile({
      path: 'Projects/Beta/plan.md',
      mtime: fixedNow - 60 * MS_PER_DAY,
    })
    const prefixCollisionFile = createMockFile({
      path: 'Projects2/Alpha/specs/unrelated.md',
      mtime: fixedNow - 60 * MS_PER_DAY,
    })
    const attachmentPdf = createMockFile({
      path: 'Projects/Alpha/specs/diagram.pdf',
      mtime: fixedNow,
      extension: 'pdf',
    })
    const attachmentPng = createMockFile({
      path: 'Projects/Alpha/screenshot.png',
      mtime: fixedNow,
      extension: 'png',
    })

    const extraFiles: TFile[] = []
    for (let i = 0; i < 40; i++) {
      const folder = i % 3 === 0 ? 'Projects/Gamma' : `Area${i % 5}/Sub`
      extraFiles.push(
        createMockFile({
          path: `${folder}/project-note-${i}.md`,
          mtime: fixedNow - (35 + (i % 50)) * MS_PER_DAY,
        }),
      )
    }

    const files = [
      activeFile,
      openRecentFile,
      openOldFile,
      veryRecentFile,
      somewhatRecentFile,
      siblingFile,
      cousinFile,
      prefixCollisionFile,
      attachmentPdf,
      attachmentPng,
      ...extraFiles,
    ]

    const folders = [
      createMockFolder('Projects'),
      createMockFolder('Projects/Alpha'),
      createMockFolder('Projects/Alpha/specs'),
      createMockFolder('Projects/Beta'),
      createMockFolder('Projects/Gamma'),
      createMockFolder('Projects2'),
      createMockFolder('Archive'),
      createMockFolder('Notes'),
      createMockFolder('Journal'),
    ]

    return createMockApp({
      files,
      folders,
      activeFile,
      openFiles: [openRecentFile, openOldFile],
    })
  }

  it('matches baseline top 20 items and ordering for empty query', () => {
    const { app } = buildFixtureVault()

    const actual = fuzzySearch(app, '')
    const expected = baselineFuzzySearch(app, '')

    expect(actual).toHaveLength(20)
    expect(actual.map(mentionableKey)).toEqual(expected.map(mentionableKey))
  })

  it('matches baseline top 20 items and ordering for typed queries', () => {
    const { app } = buildFixtureVault()

    for (const query of ['p', 'pr', 'pro', 'proj', 'alpha', 'vault', 'specs']) {
      const actual = fuzzySearch(app, query)
      const expected = baselineFuzzySearch(app, query)

      expect(actual.length).toBeLessThanOrEqual(20)
      expect(actual.map(mentionableKey)).toEqual(expected.map(mentionableKey))
    }
  })

  it('includes markdown and canvas files while excluding unsupported extensions', () => {
    const { app, spies } = buildFixtureVault()

    const emptyResults = fuzzySearch(app, '')
    const pdfResults = fuzzySearch(app, 'diagram')
    const pngResults = fuzzySearch(app, 'screenshot')

    expect(spies.getFiles).toHaveBeenCalledTimes(3)

    const allReturnedKeys = [...emptyResults, ...pdfResults, ...pngResults].map(
      mentionableKey,
    )
    expect(allReturnedKeys).not.toContain(
      'file:Projects/Alpha/specs/diagram.pdf',
    )
    expect(allReturnedKeys).not.toContain('file:Projects/Alpha/screenshot.png')
  })

  it('preserves open, recent, nearby file, nearby folder, and vault boosts', () => {
    const activeFile = createMockFile({
      path: 'Work/Team/current.md',
      mtime: fixedNow - 100 * MS_PER_DAY,
    })
    const openFile = createMockFile({
      path: 'Other/open.md',
      mtime: fixedNow - 100 * MS_PER_DAY,
    })
    const recentFile = createMockFile({
      path: 'Other/recent.md',
      mtime: fixedNow - 1 * MS_PER_DAY,
    })
    const nearbyFile = createMockFile({
      path: 'Work/Team/sibling.md',
      mtime: fixedNow - 100 * MS_PER_DAY,
    })
    const farFile = createMockFile({
      path: 'Other/far.md',
      mtime: fixedNow - 100 * MS_PER_DAY,
    })
    const nearbyFolder = createMockFolder('Work/Team')
    const farFolder = createMockFolder('Other')

    const { app } = createMockApp({
      files: [activeFile, farFile, nearbyFile, recentFile, openFile],
      folders: [farFolder, nearbyFolder],
      activeFile,
      openFiles: [openFile],
    })

    const emptyOrder = fuzzySearch(app, '').map(mentionableKey)
    // Open boost (3) > recent boost (1 + 2/3 = 1.667) > nearby boost (1 + 0.5/1 = 1.5) > unboosted (1)
    expect(emptyOrder.indexOf('file:Other/open.md')).toBeLessThan(
      emptyOrder.indexOf('file:Other/recent.md'),
    )
    expect(emptyOrder.indexOf('file:Other/recent.md')).toBeLessThan(
      emptyOrder.indexOf('file:Work/Team/sibling.md'),
    )
    expect(emptyOrder.indexOf('file:Work/Team/sibling.md')).toBeLessThan(
      emptyOrder.indexOf('file:Other/far.md'),
    )
    // Nearby folder (distance 1 -> boost 1.5) outranks far file (unboosted)
    expect(emptyOrder.indexOf('folder:Work/Team')).toBeLessThan(
      emptyOrder.indexOf('file:Other/far.md'),
    )
    // Active file has distance null (not self-boosted as nearby)
    expect(emptyOrder.indexOf('file:Work/Team/sibling.md')).toBeLessThan(
      emptyOrder.indexOf('file:Work/Team/current.md'),
    )

    // Exact 'vault' query triggers vault boost (score === 1 -> boost 3)
    const vaultResults = fuzzySearch(app, 'vault').map(mentionableKey)
    expect(vaultResults[0]).toBe('vault')
  })

  it('preserves stable ordering for tied scores and handles null activeFile', () => {
    const files: TFile[] = []
    for (let i = 0; i < 30; i++) {
      files.push(
        createMockFile({
          path: `Folder/note-${String(i).padStart(2, '0')}.md`,
          mtime: fixedNow - 100 * MS_PER_DAY,
        }),
      )
    }

    const { app } = createMockApp({
      files,
      folders: [],
      activeFile: null,
      openFiles: [],
    })

    const actual = fuzzySearch(app, '')
    const expected = baselineFuzzySearch(app, '')

    expect(actual).toHaveLength(20)
    expect(actual.map(mentionableKey)).toEqual(expected.map(mentionableKey))
    expect(actual.map(mentionableKey)).toEqual(
      files.slice(0, 20).map((f) => `file:${f.path}`),
    )
  })

  it('invalidates cached prepared targets when files or folders are renamed or moved', () => {
    const file = createMockFile({
      path: 'Notes/original-name.md',
      mtime: fixedNow - 100 * MS_PER_DAY,
    })
    const folder = createMockFolder('Notes/OldFolder')
    const { app } = createMockApp({
      files: [file],
      folders: [folder],
      activeFile: null,
      openFiles: [],
    })

    // Populate WeakMap cache with initial names/paths
    expect(fuzzySearch(app, 'original-name').map(mentionableKey)).toContain(
      'file:Notes/original-name.md',
    )
    expect(fuzzySearch(app, 'OldFolder').map(mentionableKey)).toContain(
      'folder:Notes/OldFolder',
    )

    // Mutate path and name in-place on the same TFile / TFolder instances
    file.path = 'Archive/renamed-note.md'
    file.name = 'renamed-note.md'
    folder.path = 'Archive/NewFolder'
    folder.name = 'NewFolder'

    expect(fuzzySearch(app, 'original-name').map(mentionableKey)).not.toContain(
      'file:Archive/renamed-note.md',
    )
    expect(fuzzySearch(app, 'renamed-note').map(mentionableKey)).toContain(
      'file:Archive/renamed-note.md',
    )
    expect(fuzzySearch(app, 'OldFolder').map(mentionableKey)).not.toContain(
      'folder:Archive/NewFolder',
    )
    expect(fuzzySearch(app, 'NewFolder').map(mentionableKey)).toContain(
      'folder:Archive/NewFolder',
    )
  })

  it('matches baseline for multi-word queries containing spaces', () => {
    const { app } = buildFixtureVault()

    for (const query of [
      'projects specs',
      'alpha overview',
      'gamma note',
      'area1 project',
      '  projects alpha  ',
    ]) {
      const actual = fuzzySearch(app, query)
      const expected = baselineFuzzySearch(app, query)

      expect(actual.length).toBeLessThanOrEqual(20)
      expect(actual.map(mentionableKey)).toEqual(expected.map(mentionableKey))
    }
  })

  it('matches baseline when files have future mtime timestamps (mtime > now)', () => {
    // 20 high-scoring open files set a high top-20 cutoff; a future-mtime file
    // with daysSinceLastModified = -1.5 gets recentBoost = 1 + 2 / 0.5 = 5 (> 3)
    // and must not be pruned by the maxBoost = 3 lower bound.
    const openFiles: TFile[] = []
    for (let i = 0; i < 20; i++) {
      openFiles.push(
        createMockFile({
          path: `Open/target-item-${String(i).padStart(2, '0')}.md`,
          mtime: fixedNow - 100 * MS_PER_DAY,
        }),
      )
    }
    const futureFile = createMockFile({
      path: 'Future/extra-long-prefix-target-item-future.md',
      mtime: fixedNow + 1.5 * MS_PER_DAY,
    })

    const { app } = createMockApp({
      files: [...openFiles, futureFile],
      folders: [],
      activeFile: null,
      openFiles,
    })

    for (const query of ['', 'target', 'target-item']) {
      const actual = fuzzySearch(app, query)
      const expected = baselineFuzzySearch(app, query)

      expect(actual.map(mentionableKey)).toEqual(expected.map(mentionableKey))
    }
  })

  it('matches baseline across a larger vault with mixed boosted and unboosted items', () => {
    const files: TFile[] = []
    const folders: TFolder[] = []
    const topDirs = ['Projects', 'Notes', 'Journal', 'Archive', 'Work']

    for (const dir of topDirs) {
      folders.push(createMockFolder(dir))
      for (let s = 0; s < 5; s++) {
        folders.push(createMockFolder(`${dir}/Sub${s}`))
      }
    }

    for (let i = 0; i < 400; i++) {
      const dir = `${topDirs[i % topDirs.length]}/Sub${i % 5}`
      const mtime = fixedNow - (i < 25 ? i % 29 : 35 + (i % 200)) * MS_PER_DAY
      files.push(
        createMockFile({
          path: `${dir}/note-${i}-${i % 4 === 0 ? 'spec' : 'log'}.md`,
          mtime,
        }),
      )
    }

    const activeFile = files[0]
    const openFiles = [files[10], files[50], files[150]]
    const { app } = createMockApp({
      files,
      folders,
      activeFile,
      openFiles,
    })

    for (const query of [
      '',
      'note',
      'spec',
      'sub2',
      'projects spec',
      'vault',
    ]) {
      const actual = fuzzySearch(app, query)
      const expected = baselineFuzzySearch(app, query)

      expect(actual.length).toBeLessThanOrEqual(20)
      expect(actual.map(mentionableKey)).toEqual(expected.map(mentionableKey))
    }
  })

  it('includes .canvas files in search results and boosts open canvas leaves', () => {
    const oldNote = createMockFile({
      path: 'Notes/board-notes.md',
      mtime: fixedNow - 100 * MS_PER_DAY,
    })
    const openCanvas = createMockFile({
      path: 'Boards/architecture.canvas',
      mtime: fixedNow - 100 * MS_PER_DAY,
      extension: 'canvas',
    })
    const closedCanvas = createMockFile({
      path: 'Boards/archive.canvas',
      mtime: fixedNow - 100 * MS_PER_DAY,
      extension: 'canvas',
    })
    const pdfFile = createMockFile({
      path: 'Boards/architecture.pdf',
      mtime: fixedNow,
      extension: 'pdf',
    })

    const getLeavesOfType = jest.fn((type: string) =>
      type === 'canvas' ? [{ view: { file: openCanvas } }] : [],
    )

    const app = {
      vault: {
        getFiles: jest.fn(() => [oldNote, openCanvas, closedCanvas, pdfFile]),
        getMarkdownFiles: jest.fn(() => [oldNote]),
        getAllFolders: jest.fn(() => []),
      },
      workspace: {
        getActiveFile: jest.fn(() => null),
        getLeavesOfType,
      },
    } as unknown as App

    const emptyOrder = fuzzySearch(app, '').map(mentionableKey)
    expect(emptyOrder[0]).toBe('file:Boards/architecture.canvas')
    expect(emptyOrder).toContain('file:Boards/archive.canvas')
    expect(emptyOrder).not.toContain('file:Boards/architecture.pdf')

    const typedResults = fuzzySearch(app, 'arch').map(mentionableKey)
    expect(typedResults).toContain('file:Boards/architecture.canvas')
    expect(typedResults).not.toContain('file:Boards/architecture.pdf')
  })

  it('resolves headings on demand for @# active file and @<note>#<heading> queries', () => {
    const activeNote = createMockFile({
      path: 'Projects/Plan.md',
      mtime: fixedNow,
    })
    const otherNote = createMockFile({
      path: 'Notes/Architecture.md',
      mtime: fixedNow,
    })
    const boardCanvas = createMockFile({
      path: 'Boards/Architecture.canvas',
      mtime: fixedNow,
      extension: 'canvas',
    })

    const getFileCache = jest.fn((file: TFile) => {
      if (file.path === 'Projects/Plan.md') {
        return {
          headings: [
            {
              heading: 'Overview',
              level: 1,
              position: {
                start: { line: 0, col: 0, offset: 0 },
                end: { line: 0, col: 10, offset: 10 },
              },
            },
            {
              heading: 'Q1 Milestones',
              level: 2,
              position: {
                start: { line: 4, col: 0, offset: 50 },
                end: { line: 4, col: 16, offset: 66 },
              },
            },
          ],
        }
      }
      if (file.path === 'Notes/Architecture.md') {
        return {
          headings: [
            {
              heading: 'System Design',
              level: 1,
              position: {
                start: { line: 0, col: 0, offset: 0 },
                end: { line: 0, col: 15, offset: 15 },
              },
            },
            {
              heading: 'Storage Layer',
              level: 2,
              position: {
                start: { line: 8, col: 0, offset: 90 },
                end: { line: 8, col: 16, offset: 106 },
              },
            },
          ],
        }
      }
      return null
    })

    const app = {
      vault: {
        getFiles: jest.fn(() => [activeNote, otherNote, boardCanvas]),
        getMarkdownFiles: jest.fn(() => [activeNote, otherNote]),
        getAllFolders: jest.fn(() => []),
      },
      workspace: {
        getActiveFile: jest.fn(() => activeNote),
        getLeavesOfType: jest.fn(() => []),
      },
      metadataCache: {
        getFileCache,
      },
    } as unknown as App

    // Normal search without # should never query metadataCache
    fuzzySearch(app, 'Plan')
    expect(getFileCache).not.toHaveBeenCalled()

    // @# lists headings for the active file only
    const activeHeadings = fuzzySearch(app, '#')
    expect(activeHeadings.map(mentionableKey)).toEqual([
      'heading:Projects/Plan.md#Overview',
      'heading:Projects/Plan.md#Q1 Milestones',
    ])
    expect(getFileCache).toHaveBeenCalledTimes(1)
    expect(getFileCache).toHaveBeenCalledWith(activeNote)

    // @#Mile filters headings in active file
    const filteredActive = fuzzySearch(app, '#Mile')
    expect(filteredActive.map(mentionableKey)).toEqual([
      'heading:Projects/Plan.md#Q1 Milestones',
    ])

    // @Architecture# resolves the Markdown note (not canvas) and lists its headings
    getFileCache.mockClear()
    const noteHeadings = fuzzySearch(app, 'Architecture#')
    expect(noteHeadings.map(mentionableKey)).toEqual([
      'heading:Notes/Architecture.md#System Design',
      'heading:Notes/Architecture.md#Storage Layer',
    ])
    expect(getFileCache).toHaveBeenCalledTimes(1)
    expect(getFileCache).toHaveBeenCalledWith(otherNote)

    // @Arch#Stor fuzzy-resolves the note and filters headings
    const filteredNoteHeadings = fuzzySearch(app, 'Arch#Stor')
    expect(filteredNoteHeadings.map(mentionableKey)).toEqual([
      'heading:Notes/Architecture.md#Storage Layer',
    ])
  })
})
