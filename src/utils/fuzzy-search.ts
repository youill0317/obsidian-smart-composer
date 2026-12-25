import fuzzysort from 'fuzzysort'
import { App, TFile, TFolder } from 'obsidian'

import {
  MentionableFile,
  MentionableFolder,
  MentionableVault,
} from '../types/mentionable'

import { calculatePathDistanceFromSegments, getOpenFiles } from './obsidian'

const MS_PER_DAY = 1000 * 60 * 60 * 24

export type SearchableMentionable =
  | MentionableFile
  | MentionableFolder
  | MentionableVault

type VaultSearchItem = {
  type: 'vault'
  path: string
}

type FileWithMetadata = {
  type: 'file'
  path: string
  name: string
  file: TFile
  opened: boolean
  distance: number | null
  daysSinceLastModified: number
}

type FolderWithMetadata = {
  type: 'folder'
  path: string
  name: string
  folder: TFolder
  distance: number | null
}

type SearchItem = FolderWithMetadata | FileWithMetadata | VaultSearchItem

function scoreFnWithBoost({
  searchItem,
  pathScore,
  nameScore,
}: {
  searchItem: SearchItem
  pathScore: number
  nameScore: number
}): number {
  const score = Math.max(pathScore, nameScore)

  let boost = 1
  switch (searchItem.type) {
    case 'file': {
      const { opened, distance, daysSinceLastModified } = searchItem

      // Boost for open files
      if (opened) boost = Math.max(boost, 3)

      // Boost for recently modified files
      if (daysSinceLastModified < 30) {
        const recentBoost = 1 + 2 / (daysSinceLastModified + 2)
        boost = Math.max(boost, recentBoost)
      }

      // Boost for nearby files
      if (distance !== null && distance > 0 && distance <= 5) {
        const nearbyBoost = 1 + 0.5 / Math.max(distance - 1, 1)
        boost = Math.max(boost, nearbyBoost)
      }

      break
    }
    case 'folder': {
      const { distance } = searchItem

      // Boost for nearby folders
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

  // Normalize the boost
  const normalizedScore =
    boost > 1 ? Math.log(boost * score + 1) / Math.log(boost + 1) : score
  return normalizedScore
}

function getEmptyQueryResult(
  searchItems: SearchItem[],
  limit: number,
): SearchableMentionable[] {
  if (limit <= 0) {
    return []
  }

  const topItems: SearchItem[] = []
  const topScores: number[] = []

  for (const item of searchItems) {
    const score = scoreFnWithBoost({
      searchItem: item,
      pathScore: 0.5, // Use 0.5 as a base score
      nameScore: 0.5,
    })

    const len = topItems.length
    if (len === limit && score <= topScores[len - 1]) {
      continue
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

  return topItems.map((item) => searchItemToMentionable(item))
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

  const searchItems: SearchItem[] = new Array(
    allSupportedFiles.length + allFolders.length + 1,
  )
  let itemIndex = 0

  for (const file of allSupportedFiles) {
    searchItems[itemIndex++] = {
      type: 'file',
      path: file.path,
      name: file.name,
      file,
      opened: openFilePaths.has(file.path),
      distance:
        currentFilePathSegments && currentFile !== file
          ? calculatePathDistanceFromSegments(
              currentFilePathSegments,
              file.path,
            )
          : null,
      daysSinceLastModified: (now - file.stat.mtime) / MS_PER_DAY,
    }
  }

  for (const folder of allFolders) {
    searchItems[itemIndex++] = {
      type: 'folder',
      path: folder.path,
      name: folder.name,
      folder,
      distance: currentFilePathSegments
        ? calculatePathDistanceFromSegments(
            currentFilePathSegments,
            folder.path,
          )
        : null,
    }
  }

  searchItems[itemIndex] = {
    type: 'vault',
    path: 'vault',
  }

  if (!query) {
    return getEmptyQueryResult(searchItems, 20)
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

  return results.map((result) => searchItemToMentionable(result.obj))
}

function searchItemToMentionable(item: SearchItem): SearchableMentionable {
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
