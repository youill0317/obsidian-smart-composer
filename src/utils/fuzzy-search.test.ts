import fuzzysort from 'fuzzysort'
import { App, TFile, TFolder } from 'obsidian'

import {
  SearchableMentionable,
  fuzzySearch,
  warmupFuzzySearchTargets,
} from './fuzzy-search'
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
})

describe('warmupFuzzySearchTargets', () => {
  type IdleDeadlineMock = {
    didTimeout: boolean
    timeRemaining: () => number
  }
  type IdleCallbackMock = (deadline: IdleDeadlineMock) => void

  const fixedNow = new Date('2026-06-01T12:00:00Z').getTime()
  const globalWithIdle = globalThis as unknown as {
    requestIdleCallback?: (
      cb: IdleCallbackMock,
      options?: { timeout?: number },
    ) => number
    cancelIdleCallback?: (id: number) => void
  }

  let originalRequestIdleCallback: typeof globalWithIdle.requestIdleCallback
  let originalCancelIdleCallback: typeof globalWithIdle.cancelIdleCallback

  beforeEach(() => {
    originalRequestIdleCallback = globalWithIdle.requestIdleCallback
    originalCancelIdleCallback = globalWithIdle.cancelIdleCallback
    jest.spyOn(Date, 'now').mockReturnValue(fixedNow)
  })

  afterEach(() => {
    globalWithIdle.requestIdleCallback = originalRequestIdleCallback
    globalWithIdle.cancelIdleCallback = originalCancelIdleCallback
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  function installMockIdleScheduler() {
    let nextId = 1
    const queue = new Map<number, IdleCallbackMock>()
    const requestIdleCallback = jest.fn(
      (cb: IdleCallbackMock, _options?: { timeout?: number }) => {
        const id = nextId++
        queue.set(id, cb)
        return id
      },
    )
    const cancelIdleCallback = jest.fn((id: number) => {
      queue.delete(id)
    })

    globalWithIdle.requestIdleCallback = requestIdleCallback
    globalWithIdle.cancelIdleCallback = cancelIdleCallback

    const flushNext = (
      deadline: IdleDeadlineMock = {
        didTimeout: false,
        timeRemaining: () => 50,
      },
    ): boolean => {
      const firstEntry = queue.entries().next()
      if (firstEntry.done) {
        return false
      }
      const [id, cb] = firstEntry.value
      queue.delete(id)
      cb(deadline)
      return true
    }

    return {
      queue,
      requestIdleCallback,
      cancelIdleCallback,
      flushNext,
    }
  }

  function spyOnPrepareWithClockStep(stepMs: number) {
    let fakeClock = 0
    jest.spyOn(performance, 'now').mockImplementation(() => fakeClock)
    const originalPrepare = fuzzysort.prepare.bind(fuzzysort) as (
      target: string,
    ) => Fuzzysort.Prepared
    return jest
      .spyOn(fuzzysort, 'prepare')
      .mockImplementation((target: string) => {
        fakeClock += stepMs
        return originalPrepare(target)
      })
  }

  it('prepares all markdown files and folders across multiple slices and excludes non-markdown files', () => {
    const scheduler = installMockIdleScheduler()
    const files = [
      createMockFile({ path: 'Notes/a.md', mtime: fixedNow }),
      createMockFile({ path: 'Notes/b.md', mtime: fixedNow }),
      createMockFile({ path: 'Notes/c.md', mtime: fixedNow }),
      createMockFile({
        path: 'Assets/diagram.pdf',
        mtime: fixedNow,
        extension: 'pdf',
      }),
    ]
    const folders = [createMockFolder('Notes'), createMockFolder('Archive')]
    const { app, spies } = createMockApp({ files, folders })

    // Each prepare call costs 3ms -> each item (path + name) costs 6ms,
    // exceeding the 5ms budget so warmup yields after every item.
    const prepareSpy = spyOnPrepareWithClockStep(3)

    warmupFuzzySearchTargets(app, { sliceBudgetMs: 5 })

    // Synchronous call must not read vault lists or prepare targets before idle
    expect(spies.getMarkdownFiles).not.toHaveBeenCalled()
    expect(spies.getAllFolders).not.toHaveBeenCalled()
    expect(spies.getFiles).not.toHaveBeenCalled()
    expect(scheduler.requestIdleCallback).toHaveBeenCalledTimes(1)
    expect(prepareSpy).not.toHaveBeenCalled()

    // Flush slices one by one until complete: 3 md files + 2 folders = 5 slices
    let slicesRun = 0
    while (scheduler.flushNext()) {
      slicesRun++
    }

    expect(spies.getMarkdownFiles).toHaveBeenCalledTimes(1)
    expect(spies.getAllFolders).toHaveBeenCalledTimes(1)
    expect(spies.getFiles).not.toHaveBeenCalled()
    expect(slicesRun).toBe(5)
    expect(prepareSpy).toHaveBeenCalledTimes(10)
    expect(prepareSpy).not.toHaveBeenCalledWith('Assets/diagram.pdf')
    expect(prepareSpy).not.toHaveBeenCalledWith('diagram.pdf')

    // Subsequent fuzzySearch hits warm WeakMap caches with zero prepare calls
    prepareSpy.mockClear()
    const results = fuzzySearch(app, 'Notes')
    expect(prepareSpy).not.toHaveBeenCalled()
    expect(results.map(mentionableKey)).toContain('file:Notes/a.md')
    expect(results.map(mentionableKey)).toContain('folder:Notes')
  })

  it('skips already-cached items in idle slices and does O(1) synchronous work on re-invocation', () => {
    const scheduler = installMockIdleScheduler()
    const fileA = createMockFile({ path: 'Notes/cached.md', mtime: fixedNow })
    const fileB = createMockFile({ path: 'Notes/uncached.md', mtime: fixedNow })
    const folderA = createMockFolder('Notes')
    const { app, spies } = createMockApp({
      files: [fileA, fileB],
      folders: [folderA],
    })

    // Pre-populate cache for fileA only via a search on an app containing fileA
    const { app: singleFileApp } = createMockApp({
      files: [fileA],
      folders: [],
    })
    fuzzySearch(singleFileApp, 'cached')

    const prepareSpy = jest.spyOn(fuzzysort, 'prepare')

    warmupFuzzySearchTargets(app, { sliceBudgetMs: 50 })
    expect(scheduler.requestIdleCallback).toHaveBeenCalledTimes(1)
    expect(spies.getMarkdownFiles).not.toHaveBeenCalled()
    expect(spies.getAllFolders).not.toHaveBeenCalled()

    while (scheduler.flushNext()) {
      // run all slices
    }

    // Only fileB (2 prepares) and folderA (2 prepares) should be prepared
    expect(prepareSpy).toHaveBeenCalledTimes(4)
    expect(prepareSpy).not.toHaveBeenCalledWith('Notes/cached.md')
    expect(prepareSpy).not.toHaveBeenCalledWith('cached.md')

    // Re-invoking warmup when all targets are already cached must do O(1)
    // synchronous work (no vault enumeration or cache scan before idle).
    scheduler.requestIdleCallback.mockClear()
    spies.getMarkdownFiles.mockClear()
    spies.getAllFolders.mockClear()
    prepareSpy.mockClear()
    const weakMapGetSpy = jest.spyOn(WeakMap.prototype, 'get')

    const cancel = warmupFuzzySearchTargets(app)

    expect(spies.getMarkdownFiles).not.toHaveBeenCalled()
    expect(spies.getAllFolders).not.toHaveBeenCalled()
    // Only the single activeWarmupJobs.get(app) lookup happens synchronously
    expect(weakMapGetSpy).toHaveBeenCalledTimes(1)
    expect(scheduler.requestIdleCallback).toHaveBeenCalledTimes(1)
    expect(prepareSpy).not.toHaveBeenCalled()

    // Idle verification completes with zero prepare calls
    while (scheduler.flushNext()) {
      // run idle verification slice
    }
    expect(prepareSpy).not.toHaveBeenCalled()
    cancel()
  })

  it('stops immediately on cancellation and cancels scheduled idle callback', () => {
    const scheduler = installMockIdleScheduler()
    const files = [
      createMockFile({ path: 'Notes/one.md', mtime: fixedNow }),
      createMockFile({ path: 'Notes/two.md', mtime: fixedNow }),
      createMockFile({ path: 'Notes/three.md', mtime: fixedNow }),
    ]
    const { app } = createMockApp({ files, folders: [] })

    const prepareSpy = spyOnPrepareWithClockStep(3)

    const cancel = warmupFuzzySearchTargets(app, { sliceBudgetMs: 5 })

    // Run 1 slice (prepares one.md and schedules next slice)
    expect(scheduler.flushNext()).toBe(true)
    expect(prepareSpy).toHaveBeenCalledTimes(2)
    expect(scheduler.queue.size).toBe(1)

    // Cancel before the remaining slices run
    cancel()
    expect(scheduler.cancelIdleCallback).toHaveBeenCalledTimes(1)
    expect(scheduler.queue.size).toBe(0)
    expect(scheduler.flushNext()).toBe(false)
    expect(prepareSpy).toHaveBeenCalledTimes(2)
  })

  it('deduplicates concurrent warmup jobs per App instance and ref-counts cancellation', () => {
    const scheduler = installMockIdleScheduler()
    const files = [
      createMockFile({ path: 'Notes/first.md', mtime: fixedNow }),
      createMockFile({ path: 'Notes/second.md', mtime: fixedNow }),
    ]
    const { app, spies } = createMockApp({ files, folders: [] })

    const prepareSpy = spyOnPrepareWithClockStep(3)

    const cancelA = warmupFuzzySearchTargets(app, { sliceBudgetMs: 5 })
    const cancelB = warmupFuzzySearchTargets(app, { sliceBudgetMs: 5 })

    // Only one job started and only one idle callback scheduled, with no synchronous vault read
    expect(spies.getMarkdownFiles).not.toHaveBeenCalled()
    expect(scheduler.requestIdleCallback).toHaveBeenCalledTimes(1)

    // Cancelling editor A keeps the shared job alive for editor B
    cancelA()
    expect(scheduler.cancelIdleCallback).not.toHaveBeenCalled()
    expect(scheduler.flushNext()).toBe(true)
    expect(spies.getMarkdownFiles).toHaveBeenCalledTimes(1)
    expect(prepareSpy).toHaveBeenCalledTimes(2)

    // Cancelling editor B cancels the remaining scheduled slice
    cancelB()
    expect(scheduler.cancelIdleCallback).toHaveBeenCalledTimes(1)
    expect(scheduler.queue.size).toBe(0)
  })

  it('falls back to setTimeout when requestIdleCallback is unavailable', () => {
    globalWithIdle.requestIdleCallback = undefined
    globalWithIdle.cancelIdleCallback = undefined
    jest.useFakeTimers()

    const files = [
      createMockFile({ path: 'Mobile/note-1.md', mtime: fixedNow }),
      createMockFile({ path: 'Mobile/note-2.md', mtime: fixedNow }),
    ]
    const folders = [createMockFolder('Mobile')]
    const { app } = createMockApp({ files, folders })

    const prepareSpy = jest.spyOn(fuzzysort, 'prepare')
    const cancel = warmupFuzzySearchTargets(app, {
      sliceBudgetMs: 50,
      fallbackDelayMs: 16,
    })

    expect(prepareSpy).not.toHaveBeenCalled()

    jest.advanceTimersByTime(16)
    expect(prepareSpy).toHaveBeenCalledTimes(6)

    // Subsequent search requires zero prepare calls
    prepareSpy.mockClear()
    fuzzySearch(app, 'note')
    expect(prepareSpy).not.toHaveBeenCalled()
    cancel()
  })

  it('preserves exact top-20 ranking parity before and after warmup, including after renames', () => {
    const scheduler = installMockIdleScheduler()
    const files: TFile[] = []
    const folders: TFolder[] = [
      createMockFolder('Projects'),
      createMockFolder('Projects/Alpha'),
      createMockFolder('Notes'),
    ]

    for (let i = 0; i < 40; i++) {
      const folder = i % 2 === 0 ? 'Projects/Alpha' : 'Notes'
      files.push(
        createMockFile({
          path: `${folder}/item-${String(i).padStart(2, '0')}.md`,
          mtime: fixedNow - (i % 60) * MS_PER_DAY,
        }),
      )
    }

    const activeFile = files[0]
    const openFiles = [files[5], files[15]]
    const { app } = createMockApp({ files, folders, activeFile, openFiles })

    const queries = ['', 'item', 'alpha', 'notes', 'vault']
    const beforeWarmup = queries.map((q) =>
      baselineFuzzySearch(app, q).map(mentionableKey),
    )

    warmupFuzzySearchTargets(app, { sliceBudgetMs: 50 })
    while (scheduler.flushNext()) {
      // finish warmup
    }

    queries.forEach((q, idx) => {
      expect(fuzzySearch(app, q).map(mentionableKey)).toEqual(beforeWarmup[idx])
    })

    // Rename a warmed file and folder in place and verify parity after re-warmup
    files[2].path = 'Projects/Alpha/renamed-priority-spec.md'
    files[2].name = 'renamed-priority-spec.md'
    folders[1].path = 'Projects/RenamedAlpha'
    folders[1].name = 'RenamedAlpha'

    warmupFuzzySearchTargets(app, { sliceBudgetMs: 50 })
    while (scheduler.flushNext()) {
      // re-warm renamed targets
    }

    for (const q of ['renamed-priority', 'RenamedAlpha', 'item', 'alpha']) {
      expect(fuzzySearch(app, q).map(mentionableKey)).toEqual(
        baselineFuzzySearch(app, q).map(mentionableKey),
      )
    }
  })
})
