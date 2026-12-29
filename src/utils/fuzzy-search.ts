import fuzzysort from 'fuzzysort'
import { App, TFile, TFolder } from 'obsidian'

import {
  MentionableFile,
  MentionableFolder,
  MentionableVault,
} from '../types/mentionable'

import { calculatePathDistanceFromSegments, getOpenFiles } from './obsidian'

const MS_PER_DAY = 1000 * 60 * 60 * 24
const RECENT_WINDOW_DAYS = 30
const RECENT_WINDOW_MS = RECENT_WINDOW_DAYS * MS_PER_DAY
const PATH_SEPARATOR_CODE = 47 // '/'
const RESULT_LIMIT = 20
const BASE_THRESHOLD = 0.2
const EMPTY_QUERY_BASE_SCORE = 0.5
const MAX_NEARBY_BOOST = 1.5
const MAX_RECENT_BOOST = 2
const MAX_OPEN_BOOST = 3
const MAX_EMPTY_NEARBY_SCORE =
  Math.log(MAX_NEARBY_BOOST * EMPTY_QUERY_BASE_SCORE + 1) /
  Math.log(MAX_NEARBY_BOOST + 1)
const FLOAT_EPSILON = 1e-12
const DEFAULT_WARMUP_SLICE_BUDGET_MS = 5
const DEFAULT_WARMUP_IDLE_TIMEOUT_MS = 500
const DEFAULT_WARMUP_FALLBACK_DELAY_MS = 16
const SKIP_BUDGET_CHECK_INTERVAL = 64

type IdleDeadlineLike = {
  didTimeout: boolean
  timeRemaining: () => number
}

type RequestIdleCallbackFn = (
  callback: (deadline: IdleDeadlineLike) => void,
  options?: { timeout?: number },
) => number

type CancelIdleCallbackFn = (handle: number) => void

type GlobalWithIdleCallback = typeof globalThis & {
  requestIdleCallback?: RequestIdleCallbackFn
  cancelIdleCallback?: CancelIdleCallbackFn
}

export type WarmupFuzzySearchOptions = {
  sliceBudgetMs?: number
  idleTimeoutMs?: number
  fallbackDelayMs?: number
}

type ActiveWarmupJob = {
  files: TFile[] | null
  folders: TFolder[] | null
  fileIndex: number
  folderIndex: number
  sliceBudgetMs: number
  idleTimeoutMs: number
  fallbackDelayMs: number
  cancelled: boolean
  handles: Set<symbol>
  cancelScheduled: (() => void) | null
}

type FuzzysortInternalResult = Fuzzysort.Result & {
  _score?: number
}

function denormalizeFuzzysortScore(normalizedScore: number): number {
  if (normalizedScore <= 0) {
    return -Infinity
  }
  if (normalizedScore > 1) {
    return normalizedScore
  }
  return 1 - Math.pow(Math.log(normalizedScore) / -2 + 1, 1 / 0.04307)
}

export type SearchableMentionable =
  | MentionableFile
  | MentionableFolder
  | MentionableVault

type PreparedVaultItem = {
  type: 'vault'
  path: string
  preparedPath: Fuzzysort.Prepared
  preparedName: null
}

type PreparedFileItem = {
  type: 'file'
  path: string
  name: string
  file: TFile
  preparedPath: Fuzzysort.Prepared
  preparedName: Fuzzysort.Prepared
}

type PreparedFolderItem = {
  type: 'folder'
  path: string
  name: string
  folder: TFolder
  preparedPath: Fuzzysort.Prepared
  preparedName: Fuzzysort.Prepared
}

type PreparedSearchItem =
  | PreparedFileItem
  | PreparedFolderItem
  | PreparedVaultItem

const fileTargetCache = new WeakMap<TFile, PreparedFileItem>()
const folderTargetCache = new WeakMap<TFolder, PreparedFolderItem>()
const activeWarmupJobs = new WeakMap<App, ActiveWarmupJob>()

const VAULT_SEARCH_ITEM: PreparedVaultItem = {
  type: 'vault',
  path: 'vault',
  preparedPath: fuzzysort.prepare('vault'),
  preparedName: null,
}

function isFilePrepared(file: TFile): boolean {
  const cached = fileTargetCache.get(file)
  return (
    cached !== undefined &&
    cached.path === file.path &&
    cached.name === file.name
  )
}

function isFolderPrepared(folder: TFolder): boolean {
  const cached = folderTargetCache.get(folder)
  return (
    cached !== undefined &&
    cached.path === folder.path &&
    cached.name === folder.name
  )
}

function getTimestampMs(): number {
  if (
    typeof performance !== 'undefined' &&
    typeof performance.now === 'function'
  ) {
    return performance.now()
  }
  return Date.now()
}

function normalizeNonNegativeMs(
  value: number | undefined,
  fallback: number,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback
  }
  return Math.max(0, value)
}

function warmPreparedTarget(prepared: Fuzzysort.Prepared): void {
  const target = prepared.target
  if (target.length > 0) {
    fuzzysort.single(target[0], prepared)
  }
}

function getPreparedFileItem(file: TFile): PreparedFileItem {
  const cached = fileTargetCache.get(file)
  if (cached && cached.path === file.path && cached.name === file.name) {
    return cached
  }
  const item: PreparedFileItem = {
    type: 'file',
    path: file.path,
    name: file.name,
    file,
    preparedPath: fuzzysort.prepare(file.path),
    preparedName: fuzzysort.prepare(file.name),
  }
  fileTargetCache.set(file, item)
  return item
}

function getPreparedFolderItem(folder: TFolder): PreparedFolderItem {
  const cached = folderTargetCache.get(folder)
  if (cached && cached.path === folder.path && cached.name === folder.name) {
    return cached
  }
  const item: PreparedFolderItem = {
    type: 'folder',
    path: folder.path,
    name: folder.name,
    folder,
    preparedPath: fuzzysort.prepare(folder.path),
    preparedName: fuzzysort.prepare(folder.name),
  }
  folderTargetCache.set(folder, item)
  return item
}

function createWarmupHandleCanceller(
  app: App,
  job: ActiveWarmupJob,
  handle: symbol,
): () => void {
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    job.handles.delete(handle)
    if (job.handles.size === 0 && !job.cancelled) {
      job.cancelled = true
      job.cancelScheduled?.()
      job.cancelScheduled = null
      job.files = null
      job.folders = null
      if (activeWarmupJobs.get(app) === job) {
        activeWarmupJobs.delete(app)
      }
    }
  }
}

export function warmupFuzzySearchTargets(
  app: App,
  options?: WarmupFuzzySearchOptions,
): () => void {
  if (
    typeof app?.vault?.getMarkdownFiles !== 'function' ||
    typeof app?.vault?.getAllFolders !== 'function'
  ) {
    return () => {}
  }

  const existingJob = activeWarmupJobs.get(app)
  if (existingJob && !existingJob.cancelled) {
    const handle = Symbol('warmup-handle')
    existingJob.handles.add(handle)
    return createWarmupHandleCanceller(app, existingJob, handle)
  }

  const files = app.vault.getMarkdownFiles()
  const folders = app.vault.getAllFolders()

  let initialFileIndex = 0
  while (
    initialFileIndex < files.length &&
    isFilePrepared(files[initialFileIndex])
  ) {
    initialFileIndex++
  }

  let initialFolderIndex = 0
  if (initialFileIndex >= files.length) {
    while (
      initialFolderIndex < folders.length &&
      isFolderPrepared(folders[initialFolderIndex])
    ) {
      initialFolderIndex++
    }
    if (initialFolderIndex >= folders.length) {
      return () => {}
    }
  }

  const handle = Symbol('warmup-handle')
  const job: ActiveWarmupJob = {
    files,
    folders,
    fileIndex: initialFileIndex,
    folderIndex: initialFolderIndex,
    sliceBudgetMs: normalizeNonNegativeMs(
      options?.sliceBudgetMs,
      DEFAULT_WARMUP_SLICE_BUDGET_MS,
    ),
    idleTimeoutMs: normalizeNonNegativeMs(
      options?.idleTimeoutMs,
      DEFAULT_WARMUP_IDLE_TIMEOUT_MS,
    ),
    fallbackDelayMs: normalizeNonNegativeMs(
      options?.fallbackDelayMs,
      DEFAULT_WARMUP_FALLBACK_DELAY_MS,
    ),
    cancelled: false,
    handles: new Set([handle]),
    cancelScheduled: null,
  }

  activeWarmupJobs.set(app, job)

  const cleanupJob = () => {
    job.cancelled = true
    job.cancelScheduled?.()
    job.cancelScheduled = null
    job.files = null
    job.folders = null
    job.handles.clear()
    if (activeWarmupJobs.get(app) === job) {
      activeWarmupJobs.delete(app)
    }
  }

  const scheduleNextSlice = () => {
    if (job.cancelled) {
      return
    }
    const g = globalThis as GlobalWithIdleCallback
    if (typeof g.requestIdleCallback === 'function') {
      const id = g.requestIdleCallback(
        (deadline) => {
          runSlice(deadline)
        },
        { timeout: job.idleTimeoutMs },
      )
      job.cancelScheduled = () => {
        if (typeof g.cancelIdleCallback === 'function') {
          g.cancelIdleCallback(id)
        }
      }
    } else {
      const id = globalThis.setTimeout(() => {
        runSlice(undefined)
      }, job.fallbackDelayMs)
      job.cancelScheduled = () => {
        globalThis.clearTimeout(id)
      }
    }
  }

  const runSlice = (deadline?: IdleDeadlineLike) => {
    if (job.cancelled) {
      return
    }
    job.cancelScheduled = null

    const currentFiles = job.files
    const currentFolders = job.folders
    if (!currentFiles || !currentFolders) {
      cleanupJob()
      return
    }

    const sliceStart = getTimestampMs()
    let preparedInSlice = 0
    let skippedSinceCheck = 0

    const hasBudget = (): boolean => {
      if (getTimestampMs() - sliceStart >= job.sliceBudgetMs) {
        return false
      }
      if (deadline && !deadline.didTimeout && deadline.timeRemaining() <= 0) {
        return false
      }
      return true
    }

    while (job.fileIndex < currentFiles.length) {
      const file = currentFiles[job.fileIndex]
      if (isFilePrepared(file)) {
        job.fileIndex++
        skippedSinceCheck++
        if (skippedSinceCheck >= SKIP_BUDGET_CHECK_INTERVAL) {
          skippedSinceCheck = 0
          if (!hasBudget()) {
            scheduleNextSlice()
            return
          }
        }
        continue
      }

      if (
        preparedInSlice > 0
          ? !hasBudget()
          : Boolean(
              deadline && !deadline.didTimeout && deadline.timeRemaining() <= 0,
            )
      ) {
        scheduleNextSlice()
        return
      }

      const preparedFile = getPreparedFileItem(file)
      warmPreparedTarget(preparedFile.preparedPath)
      warmPreparedTarget(preparedFile.preparedName)
      job.fileIndex++
      preparedInSlice++
      skippedSinceCheck = 0

      if (!hasBudget()) {
        if (
          job.fileIndex < currentFiles.length ||
          job.folderIndex < currentFolders.length
        ) {
          scheduleNextSlice()
          return
        }
      }
    }

    while (job.folderIndex < currentFolders.length) {
      const folder = currentFolders[job.folderIndex]
      if (isFolderPrepared(folder)) {
        job.folderIndex++
        skippedSinceCheck++
        if (skippedSinceCheck >= SKIP_BUDGET_CHECK_INTERVAL) {
          skippedSinceCheck = 0
          if (!hasBudget()) {
            scheduleNextSlice()
            return
          }
        }
        continue
      }

      if (
        preparedInSlice > 0
          ? !hasBudget()
          : Boolean(
              deadline && !deadline.didTimeout && deadline.timeRemaining() <= 0,
            )
      ) {
        scheduleNextSlice()
        return
      }

      const preparedFolder = getPreparedFolderItem(folder)
      warmPreparedTarget(preparedFolder.preparedPath)
      warmPreparedTarget(preparedFolder.preparedName)
      job.folderIndex++
      preparedInSlice++
      skippedSinceCheck = 0

      if (!hasBudget()) {
        if (job.folderIndex < currentFolders.length) {
          scheduleNextSlice()
          return
        }
      }
    }

    cleanupJob()
  }

  scheduleNextSlice()
  return createWarmupHandleCanceller(app, job, handle)
}

function sharesTopLevelFolder(
  targetPath: string,
  topLevel: string,
  topLevelLen: number,
): boolean {
  if (targetPath.length < topLevelLen) {
    return false
  }
  if (targetPath.length === topLevelLen) {
    return targetPath === topLevel
  }
  return (
    targetPath.charCodeAt(topLevelLen) === PATH_SEPARATOR_CODE &&
    targetPath.startsWith(topLevel)
  )
}

function applyBoost(score: number, boost: number): number {
  return boost > 1 ? Math.log(boost * score + 1) / Math.log(boost + 1) : score
}

function computeMinRawScore(maxBoost: number, cutoff: number): number {
  const bound = ((maxBoost + 1) ** cutoff - 1) / maxBoost - FLOAT_EPSILON
  return bound > 0 ? bound : 0
}

function insertTopItem<T>(
  topItems: T[],
  topScores: number[],
  item: T,
  score: number,
  limit: number,
): void {
  const len = topItems.length
  if (len === limit && score <= topScores[len - 1]) {
    return
  }

  let insertIdx = len < limit ? len : limit - 1
  while (insertIdx > 0 && topScores[insertIdx - 1] < score) {
    topItems[insertIdx] = topItems[insertIdx - 1]
    topScores[insertIdx] = topScores[insertIdx - 1]
    insertIdx--
  }
  topItems[insertIdx] = item
  topScores[insertIdx] = score
}

function insertTopScore(
  topScores: number[],
  score: number,
  limit: number,
): boolean {
  const len = topScores.length
  if (len === limit && score <= topScores[len - 1]) {
    return false
  }

  let insertIdx = len < limit ? len : limit - 1
  while (insertIdx > 0 && topScores[insertIdx - 1] < score) {
    topScores[insertIdx] = topScores[insertIdx - 1]
    insertIdx--
  }
  topScores[insertIdx] = score
  return true
}

function getEmptyQueryResult({
  allSupportedFiles,
  allFolders,
  currentFile,
  currentFilePathSegments,
  openFilePaths,
  now,
  limit,
}: {
  allSupportedFiles: TFile[]
  allFolders: TFolder[]
  currentFile: TFile | null
  currentFilePathSegments: string[] | null
  openFilePaths: Set<string>
  now: number
  limit: number
}): SearchableMentionable[] {
  if (limit <= 0) {
    return []
  }

  const topItems: SearchableMentionable[] = []
  const topScores: number[] = []

  for (const file of allSupportedFiles) {
    let boost = 1

    if (openFilePaths.has(file.path)) {
      boost = MAX_OPEN_BOOST
    }

    const daysSinceLastModified = (now - file.stat.mtime) / MS_PER_DAY
    if (daysSinceLastModified < RECENT_WINDOW_DAYS) {
      const recentBoost = 1 + 2 / (daysSinceLastModified + 2)
      if (recentBoost > boost) {
        boost = recentBoost
      }
    }

    const canBeatCutoffWithNearby =
      topItems.length < limit || topScores[limit - 1] < MAX_EMPTY_NEARBY_SCORE

    if (
      currentFilePathSegments &&
      currentFile !== file &&
      boost < MAX_NEARBY_BOOST &&
      canBeatCutoffWithNearby
    ) {
      const distance = calculatePathDistanceFromSegments(
        currentFilePathSegments,
        file.path,
      )
      if (distance !== null && distance > 0 && distance <= 5) {
        const nearbyBoost = 1 + 0.5 / Math.max(distance - 1, 1)
        if (nearbyBoost > boost) {
          boost = nearbyBoost
        }
      }
    }

    const score = applyBoost(EMPTY_QUERY_BASE_SCORE, boost)
    if (topItems.length === limit && score <= topScores[limit - 1]) {
      continue
    }
    insertTopItem(topItems, topScores, { type: 'file', file }, score, limit)
  }

  for (const folder of allFolders) {
    const canBeatCutoffWithNearby =
      topItems.length < limit || topScores[limit - 1] < MAX_EMPTY_NEARBY_SCORE

    if (topItems.length === limit && !canBeatCutoffWithNearby) {
      break
    }

    let boost = 1
    if (currentFilePathSegments && canBeatCutoffWithNearby) {
      const distance = calculatePathDistanceFromSegments(
        currentFilePathSegments,
        folder.path,
      )
      if (distance !== null && distance > 0 && distance <= 5) {
        boost = 1 + 0.5 / Math.max(distance - 1, 1)
      }
    }

    const score = applyBoost(EMPTY_QUERY_BASE_SCORE, boost)
    if (topItems.length === limit && score <= topScores[limit - 1]) {
      continue
    }
    insertTopItem(topItems, topScores, { type: 'folder', folder }, score, limit)
  }

  if (
    topItems.length < limit ||
    EMPTY_QUERY_BASE_SCORE > topScores[limit - 1]
  ) {
    insertTopItem(
      topItems,
      topScores,
      { type: 'vault' },
      EMPTY_QUERY_BASE_SCORE,
      limit,
    )
  }

  return topItems
}

export function fuzzySearch(app: App, query: string): SearchableMentionable[] {
  const currentFile = app.workspace.getActiveFile()
  const currentFilePathSegments = currentFile
    ? currentFile.path.split('/')
    : null
  const openFilePaths = new Set(getOpenFiles(app).map((f) => f.path))
  const now = Date.now()

  const allSupportedFiles = app.vault.getMarkdownFiles()
  const allFolders = app.vault.getAllFolders()

  if (!query) {
    return getEmptyQueryResult({
      allSupportedFiles,
      allFolders,
      currentFile,
      currentFilePathSegments,
      openFilePaths,
      now,
      limit: RESULT_LIMIT,
    })
  }

  const topLevel = currentFilePathSegments ? currentFilePathSegments[0] : ''
  const topLevelLen = topLevel.length
  const recentCutoffMs = now - RECENT_WINDOW_MS

  const searchItems: PreparedSearchItem[] = new Array(
    allSupportedFiles.length + allFolders.length + 1,
  )
  let itemIndex = 0

  for (const file of allSupportedFiles) {
    searchItems[itemIndex++] = getPreparedFileItem(file)
  }

  for (const folder of allFolders) {
    searchItems[itemIndex++] = getPreparedFolderItem(folder)
  }

  searchItems[itemIndex] = VAULT_SEARCH_ITEM

  const topScores: number[] = []
  let cutoff = BASE_THRESHOLD
  let minNorm1 = BASE_THRESHOLD - FLOAT_EPSILON
  let minNorm15 = computeMinRawScore(MAX_NEARBY_BOOST, cutoff)
  let minNorm2 = computeMinRawScore(MAX_RECENT_BOOST, cutoff)
  let minNorm3 = computeMinRawScore(MAX_OPEN_BOOST, cutoff)
  let minRaw1 = denormalizeFuzzysortScore(minNorm1)
  let minRaw15 = denormalizeFuzzysortScore(minNorm15)
  let minRaw2 = denormalizeFuzzysortScore(minNorm2)
  let minRaw3 = denormalizeFuzzysortScore(minNorm3)

  const recordScore = (score: number): boolean => {
    if (score < BASE_THRESHOLD) {
      return false
    }
    if (topScores.length === RESULT_LIMIT && score <= cutoff) {
      return false
    }
    if (insertTopScore(topScores, score, RESULT_LIMIT)) {
      if (
        topScores.length === RESULT_LIMIT &&
        topScores[RESULT_LIMIT - 1] > cutoff
      ) {
        cutoff = topScores[RESULT_LIMIT - 1]
        minNorm1 = Math.max(0, cutoff - FLOAT_EPSILON)
        minNorm15 = computeMinRawScore(MAX_NEARBY_BOOST, cutoff)
        minNorm2 = computeMinRawScore(MAX_RECENT_BOOST, cutoff)
        minNorm3 = computeMinRawScore(MAX_OPEN_BOOST, cutoff)
        minRaw1 = denormalizeFuzzysortScore(minNorm1)
        minRaw15 = denormalizeFuzzysortScore(minNorm15)
        minRaw2 = denormalizeFuzzysortScore(minNorm2)
        minRaw3 = denormalizeFuzzysortScore(minNorm3)
      }
    }
    return true
  }

  const results = fuzzysort.go(query, searchItems, {
    keys: ['preparedPath', 'preparedName'],
    threshold: BASE_THRESHOLD,
    limit: RESULT_LIMIT,
    scoreFn: (result) => {
      const pathRes = result[0] as FuzzysortInternalResult
      const nameRes = result[1] as FuzzysortInternalResult
      const pathInternal = pathRes._score
      const nameInternal = nameRes._score
      const hasInternal =
        typeof pathInternal === 'number' && typeof nameInternal === 'number'

      let bestInternal = -Infinity
      let rawScore = 0

      if (hasInternal) {
        bestInternal =
          pathInternal >= nameInternal ? pathInternal : nameInternal
        if (bestInternal === -Infinity) {
          return 0
        }
      } else {
        rawScore = Math.max(pathRes.score, nameRes.score)
        if (rawScore <= 0) {
          return 0
        }
      }

      const item = result.obj
      let boost = 1

      switch (item.type) {
        case 'file': {
          const { file } = item
          const mtime = file.stat.mtime
          const isFutureMtime = mtime > now

          if (
            !isFutureMtime &&
            (hasInternal ? bestInternal < minRaw3 : rawScore < minNorm3)
          ) {
            return 0
          }

          const isOpened =
            openFilePaths.size > 0 && openFilePaths.has(item.path)
          const isRecent = mtime >= recentCutoffMs

          if (!isOpened && !isRecent) {
            const isNearbyCandidate =
              currentFilePathSegments !== null &&
              currentFile !== file &&
              sharesTopLevelFolder(item.path, topLevel, topLevelLen)

            if (!isNearbyCandidate) {
              if (hasInternal ? bestInternal < minRaw1 : rawScore < minNorm1) {
                return 0
              }
              const score = hasInternal
                ? pathInternal >= nameInternal
                  ? pathRes.score
                  : nameRes.score
                : rawScore
              return recordScore(score) ? score : 0
            }

            if (hasInternal ? bestInternal < minRaw15 : rawScore < minNorm15) {
              return 0
            }
          } else if (!isFutureMtime && !isOpened) {
            if (hasInternal ? bestInternal < minRaw2 : rawScore < minNorm2) {
              return 0
            }
          }

          if (isOpened) {
            boost = MAX_OPEN_BOOST
          }

          if (isRecent) {
            const daysSinceLastModified = (now - mtime) / MS_PER_DAY
            if (daysSinceLastModified < RECENT_WINDOW_DAYS) {
              const recentBoost = 1 + 2 / (daysSinceLastModified + 2)
              if (recentBoost > boost) {
                boost = recentBoost
              }
            }
          }

          if (
            currentFilePathSegments !== null &&
            currentFile !== file &&
            boost < MAX_NEARBY_BOOST &&
            sharesTopLevelFolder(item.path, topLevel, topLevelLen) &&
            (hasInternal ? bestInternal >= minRaw15 : rawScore >= minNorm15)
          ) {
            const distance = calculatePathDistanceFromSegments(
              currentFilePathSegments,
              item.path,
            )
            if (distance !== null && distance > 0 && distance <= 5) {
              const nearbyBoost = 1 + 0.5 / Math.max(distance - 1, 1)
              if (nearbyBoost > boost) {
                boost = nearbyBoost
              }
            }
          }
          break
        }
        case 'folder': {
          if (hasInternal ? bestInternal < minRaw15 : rawScore < minNorm15) {
            return 0
          }

          const isNearbyCandidate =
            currentFilePathSegments !== null &&
            sharesTopLevelFolder(item.path, topLevel, topLevelLen)

          if (!isNearbyCandidate) {
            if (hasInternal ? bestInternal < minRaw1 : rawScore < minNorm1) {
              return 0
            }
            const score = hasInternal
              ? pathInternal >= nameInternal
                ? pathRes.score
                : nameRes.score
              : rawScore
            return recordScore(score) ? score : 0
          }

          const distance = calculatePathDistanceFromSegments(
            currentFilePathSegments,
            item.path,
          )
          if (distance !== null && distance > 0 && distance <= 5) {
            boost = 1 + 0.5 / Math.max(distance - 1, 1)
          }
          break
        }
        case 'vault': {
          const score = hasInternal
            ? pathInternal >= nameInternal
              ? pathRes.score
              : nameRes.score
            : rawScore
          if (score === 1) {
            boost = MAX_OPEN_BOOST
          }
          const normalizedScore = applyBoost(score, boost)
          return recordScore(normalizedScore) ? normalizedScore : 0
        }
      }

      const score = hasInternal
        ? pathInternal >= nameInternal
          ? pathRes.score
          : nameRes.score
        : rawScore
      const normalizedScore = applyBoost(score, boost)
      return recordScore(normalizedScore) ? normalizedScore : 0
    },
  })

  return results.map((result) => searchItemToMentionable(result.obj))
}

function searchItemToMentionable(
  item: PreparedSearchItem,
): SearchableMentionable {
  switch (item.type) {
    case 'file':
      return {
        type: 'file',
        file: item.file,
      }
    case 'folder':
      return {
        type: 'folder',
        folder: item.folder,
      }
    case 'vault':
      return {
        type: 'vault',
      }
  }
}
