import fuzzysort from 'fuzzysort'
import { App, TFile, TFolder } from 'obsidian'

import {
  MentionableFile,
  MentionableFolder,
  MentionableHeading,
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
  | MentionableHeading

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

const VAULT_SEARCH_ITEM: PreparedVaultItem = {
  type: 'vault',
  path: 'vault',
  preparedPath: fuzzysort.prepare('vault'),
  preparedName: null,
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

function isSupportedMentionFile(file: TFile): boolean {
  const ext = file.extension?.toLowerCase()
  return ext === 'md' || ext === 'canvas'
}

function getFileBasename(file: TFile): string {
  if (typeof file.basename === 'string' && file.basename.length > 0) {
    return file.basename
  }
  const dotIdx = file.name.lastIndexOf('.')
  return dotIdx > 0 ? file.name.slice(0, dotIdx) : file.name
}

function resolveHeadingTargetFile(
  app: App,
  noteQuery: string,
  currentFile: TFile | null,
  openFilePaths: Set<string>,
): TFile | null {
  if (!noteQuery) {
    return currentFile && currentFile.extension?.toLowerCase() === 'md'
      ? currentFile
      : null
  }

  const markdownFiles = app.vault.getMarkdownFiles()
  if (markdownFiles.length === 0) {
    return null
  }

  const normalizedQuery = noteQuery.toLowerCase()
  const exactMatches = markdownFiles.filter((file) => {
    const pathLower = file.path.toLowerCase()
    const pathWithoutExt = pathLower.endsWith('.md')
      ? pathLower.slice(0, -3)
      : pathLower
    const nameLower = file.name.toLowerCase()
    const basenameLower = getFileBasename(file).toLowerCase()
    return (
      pathLower === normalizedQuery ||
      pathWithoutExt === normalizedQuery ||
      nameLower === normalizedQuery ||
      basenameLower === normalizedQuery
    )
  })

  if (exactMatches.length === 1) {
    return exactMatches[0]
  }
  if (exactMatches.length > 1) {
    const activeMatch = exactMatches.find(
      (file) => currentFile && file.path === currentFile.path,
    )
    if (activeMatch) return activeMatch
    const openMatch = exactMatches.find((file) => openFilePaths.has(file.path))
    if (openMatch) return openMatch
    return exactMatches[0]
  }

  // Fallback to fuzzy search across markdown files using the prepared WeakMap cache
  const preparedMarkdownItems = markdownFiles.map(getPreparedFileItem)
  const results = fuzzysort.go(noteQuery, preparedMarkdownItems, {
    keys: ['preparedPath', 'preparedName'],
    threshold: BASE_THRESHOLD,
    limit: 1,
    scoreFn: (result) => {
      const score = Math.max(result[0].score, result[1].score)
      if (score <= 0) return 0
      const file = result.obj.file
      let boost = 1
      if (openFilePaths.has(file.path)) {
        boost = MAX_OPEN_BOOST
      }
      return applyBoost(score, boost)
    },
  })

  return results.length > 0 ? results[0].obj.file : null
}

function searchHeadingsForQuery(
  app: App,
  query: string,
  currentFile: TFile | null,
  openFilePaths: Set<string>,
): MentionableHeading[] {
  const hashIndex = query.indexOf('#')
  const noteQuery = query.slice(0, hashIndex).trim()
  const headingQuery = query.slice(hashIndex + 1).trim()

  const targetFile = resolveHeadingTargetFile(
    app,
    noteQuery,
    currentFile,
    openFilePaths,
  )
  if (!targetFile) {
    return []
  }

  const headings = app.metadataCache?.getFileCache?.(targetFile)?.headings ?? []
  if (headings.length === 0) {
    return []
  }

  const toMentionableHeading = (
    heading: (typeof headings)[number],
  ): MentionableHeading => ({
    type: 'heading',
    file: targetFile,
    heading: heading.heading,
    level: heading.level,
    startLine: heading.position.start.line + 1,
  })

  if (!headingQuery) {
    return headings.slice(0, RESULT_LIMIT).map(toMentionableHeading)
  }

  const matched = fuzzysort.go(headingQuery, headings, {
    key: 'heading',
    threshold: BASE_THRESHOLD,
    limit: RESULT_LIMIT,
  })

  return matched.map((result) => toMentionableHeading(result.obj))
}

export function fuzzySearch(app: App, query: string): SearchableMentionable[] {
  const currentFile = app.workspace.getActiveFile()
  const currentFilePathSegments = currentFile
    ? currentFile.path.split('/')
    : null
  const openFilePaths = new Set(getOpenFiles(app).map((f) => f.path))

  if (query.includes('#')) {
    return searchHeadingsForQuery(app, query, currentFile, openFilePaths)
  }

  const now = Date.now()

  const allSupportedFiles = app.vault.getFiles().filter(isSupportedMentionFile)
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
