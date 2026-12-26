import fuzzysort from 'fuzzysort'
import { App, TFile, TFolder } from 'obsidian'

import { SearchableMentionable, fuzzySearch } from './fuzzy-search'
import {
  createVaultExclusionMatcher,
  getVaultExclusionMatcher,
} from './glob-utils'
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

  it('uses getMarkdownFiles() and excludes non-markdown files', () => {
    const { app, spies } = buildFixtureVault()

    const emptyResults = fuzzySearch(app, '')
    const pdfResults = fuzzySearch(app, 'diagram')
    const pngResults = fuzzySearch(app, 'screenshot')

    expect(spies.getMarkdownFiles).toHaveBeenCalledTimes(3)
    expect(spies.getFiles).not.toHaveBeenCalled()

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

  it('omits excluded files and excluded folders from both empty and non-empty queries while preserving WeakMap caching', () => {
    const files = [
      createMockFile({ path: 'Work/public.md', mtime: fixedNow }),
      createMockFile({
        path: 'Work/Confidential/secret.md',
        mtime: fixedNow,
      }),
      createMockFile({ path: '.trash/deleted.md', mtime: fixedNow }),
      createMockFile({ path: 'ObsidianIgnored/draft.md', mtime: fixedNow }),
    ]
    const folders = [
      createMockFolder('Work'),
      createMockFolder('Work/Confidential'),
      createMockFolder('.trash'),
      createMockFolder('ObsidianIgnored'),
    ]

    const { app } = createMockApp({
      files,
      folders,
      activeFile: files[1],
      openFiles: [files[0], files[1]],
    })
    ;(
      app.vault as unknown as { getConfig?: (key: string) => unknown }
    ).getConfig = jest.fn(() => ['ObsidianIgnored'])

    const matcher = createVaultExclusionMatcher(
      {
        excludePatterns: ['Work/Confidential/**'],
        excludeHiddenFiles: true,
        respectObsidianIgnoreFilters: true,
      },
      app.vault,
    )

    const prepareSpy = jest.spyOn(fuzzysort, 'prepare')

    const emptyKeys = fuzzySearch(app, '', matcher).map(mentionableKey)
    expect(emptyKeys).toContain('file:Work/public.md')
    expect(emptyKeys).toContain('folder:Work')
    expect(emptyKeys).not.toContain('file:Work/Confidential/secret.md')
    expect(emptyKeys).not.toContain('folder:Work/Confidential')
    expect(emptyKeys).not.toContain('file:.trash/deleted.md')
    expect(emptyKeys).not.toContain('folder:.trash')
    expect(emptyKeys).not.toContain('file:ObsidianIgnored/draft.md')
    expect(emptyKeys).not.toContain('folder:ObsidianIgnored')

    const queryKeys1 = fuzzySearch(app, 'secret', matcher).map(mentionableKey)
    expect(queryKeys1).not.toContain('file:Work/Confidential/secret.md')
    expect(queryKeys1).not.toContain('folder:Work/Confidential')

    const workQuery1 = fuzzySearch(app, 'work', matcher).map(mentionableKey)
    expect(workQuery1).toContain('file:Work/public.md')
    expect(workQuery1).toContain('folder:Work')
    expect(workQuery1).not.toContain('file:Work/Confidential/secret.md')
    expect(workQuery1).not.toContain('folder:Work/Confidential')

    // Second search on the same files/folders should reuse WeakMap cache without calling fuzzysort.prepare again.
    prepareSpy.mockClear()
    const workQuery2 = fuzzySearch(app, 'public', matcher).map(mentionableKey)
    expect(workQuery2).toContain('file:Work/public.md')
    expect(prepareSpy).not.toHaveBeenCalled()

    prepareSpy.mockRestore()
  })

  it('omits newly ignored files and folders on subsequent searches when Obsidian userIgnoreFilters changes', () => {
    const files = [
      createMockFile({ path: 'Work/public.md', mtime: 1000 }),
      createMockFile({ path: 'Personal/diary.md', mtime: 1000 }),
    ]
    const folders = [createMockFolder('Work'), createMockFolder('Personal')]
    const { app } = createMockApp({ files, folders })
    const ignoreFilters: string[] = []
    ;(
      app.vault as unknown as { getConfig?: (key: string) => unknown }
    ).getConfig = jest.fn((key: string) =>
      key === 'userIgnoreFilters' ? ignoreFilters : undefined,
    )

    const ragOptions = {
      excludePatterns: [],
      excludeHiddenFiles: true,
      respectObsidianIgnoreFilters: true,
    }

    const beforeKeys = fuzzySearch(
      app,
      'diary',
      getVaultExclusionMatcher(ragOptions, app.vault),
    ).map(mentionableKey)
    expect(beforeKeys).toContain('file:Personal/diary.md')

    ignoreFilters.push('Personal')

    const afterKeys = fuzzySearch(
      app,
      'diary',
      getVaultExclusionMatcher(ragOptions, app.vault),
    ).map(mentionableKey)
    expect(afterKeys).not.toContain('file:Personal/diary.md')

    const emptyAfterKeys = fuzzySearch(
      app,
      '',
      getVaultExclusionMatcher(ragOptions, app.vault),
    ).map(mentionableKey)
    expect(emptyAfterKeys).toContain('file:Work/public.md')
    expect(emptyAfterKeys).not.toContain('file:Personal/diary.md')
    expect(emptyAfterKeys).not.toContain('folder:Personal')
  })
})
