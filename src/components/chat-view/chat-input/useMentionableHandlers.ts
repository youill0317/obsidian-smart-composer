import { $createTextNode, $nodesOfType, LexicalEditor } from 'lexical'
import { App, TAbstractFile, TFile, TFolder } from 'obsidian'
import {
  Dispatch,
  RefObject,
  SetStateAction,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react'

import {
  Mentionable,
  MentionableImage,
  MentionableUrl,
  SerializedMentionable,
} from '../../../types/mentionable'
import {
  deserializeMentionable,
  getMentionableKey,
  serializeMentionable,
} from '../../../utils/chat/mentionable'
import { openMarkdownFile } from '../../../utils/obsidian'

import { MentionNode } from './plugins/mention/MentionNode'
import { NodeMutations } from './plugins/on-mutation/OnMutationPlugin'

type UseMentionablePreviewOptions = {
  app: App
  addedBlockKey?: string | null
}

type UseMentionableHandlersOptions = {
  app: App
  editorRef: RefObject<LexicalEditor | null>
  mentionables: Mentionable[]
  setMentionables: Dispatch<SetStateAction<Mentionable[]>>
  addedBlockKey?: string | null
}

function isFolderFile(file: TAbstractFile): file is TFolder {
  return file instanceof TFolder || 'children' in file
}

function getPathPrefix(folderPath: string): string {
  return folderPath.endsWith('/') ? folderPath : `${folderPath}/`
}

function isDescendantPath(targetPath: string, folderPath: string): boolean {
  if (!folderPath) return false
  return targetPath.startsWith(getPathPrefix(folderPath))
}

function isPathWithinOrEqual(
  targetPath: string,
  basePath: string,
  isFolder: boolean,
): boolean {
  if (targetPath === basePath) return true
  if (!isFolder || !basePath) return false
  return isDescendantPath(targetPath, basePath)
}

function replacePathPrefix(
  targetPath: string,
  oldFolderPath: string,
  newFolderPath: string,
): string {
  const oldPrefix = getPathPrefix(oldFolderPath)
  if (!targetPath.startsWith(oldPrefix)) return targetPath
  const suffix = targetPath.slice(oldPrefix.length)
  return newFolderPath ? `${getPathPrefix(newFolderPath)}${suffix}` : suffix
}

function getBasenameFromPath(filePath: string): string {
  const lastSlashIndex = filePath.lastIndexOf('/')
  return lastSlashIndex === -1 ? filePath : filePath.slice(lastSlashIndex + 1)
}

function matchesDeletedMentionable(
  mentionable: Mentionable,
  deletedFile: TAbstractFile,
  isFolder: boolean,
): boolean {
  switch (mentionable.type) {
    case 'file':
    case 'block':
      return (
        mentionable.file === deletedFile ||
        isPathWithinOrEqual(mentionable.file.path, deletedFile.path, isFolder)
      )
    case 'folder':
      return (
        mentionable.folder === deletedFile ||
        isPathWithinOrEqual(mentionable.folder.path, deletedFile.path, isFolder)
      )
    case 'current-file':
      return (
        mentionable.file !== null &&
        (mentionable.file === deletedFile ||
          isPathWithinOrEqual(
            mentionable.file.path,
            deletedFile.path,
            isFolder,
          ))
      )
    case 'vault':
    case 'url':
    case 'image':
      return false
  }
}

function matchesDeletedSerializedMentionable(
  mentionable: SerializedMentionable,
  deletedPath: string,
  isFolder: boolean,
): boolean {
  switch (mentionable.type) {
    case 'file':
    case 'block':
      return isPathWithinOrEqual(mentionable.file, deletedPath, isFolder)
    case 'folder':
      return isPathWithinOrEqual(mentionable.folder, deletedPath, isFolder)
    case 'current-file':
      return (
        mentionable.file !== null &&
        isPathWithinOrEqual(mentionable.file, deletedPath, isFolder)
      )
    case 'vault':
    case 'url':
    case 'image':
      return false
  }
}

function renameSerializedMentionable(
  mentionable: SerializedMentionable,
  renamedFile: TAbstractFile,
  oldPath: string,
  isFolder: boolean,
): { mentionName: string; mentionable: SerializedMentionable } | null {
  const newPath = renamedFile.path
  const newName = renamedFile.name || getBasenameFromPath(newPath)

  switch (mentionable.type) {
    case 'file': {
      if (!isFolder && mentionable.file === oldPath) {
        return {
          mentionName: newName,
          mentionable: { ...mentionable, file: newPath },
        }
      }
      if (isFolder && isDescendantPath(mentionable.file, oldPath)) {
        const updatedPath = replacePathPrefix(
          mentionable.file,
          oldPath,
          newPath,
        )
        return {
          mentionName: getBasenameFromPath(updatedPath),
          mentionable: { ...mentionable, file: updatedPath },
        }
      }
      return null
    }
    case 'folder': {
      if (isFolder && mentionable.folder === oldPath) {
        return {
          mentionName: newName,
          mentionable: { ...mentionable, folder: newPath },
        }
      }
      if (isFolder && isDescendantPath(mentionable.folder, oldPath)) {
        const updatedPath = replacePathPrefix(
          mentionable.folder,
          oldPath,
          newPath,
        )
        return {
          mentionName: getBasenameFromPath(updatedPath),
          mentionable: { ...mentionable, folder: updatedPath },
        }
      }
      return null
    }
    case 'block': {
      if (!isFolder && mentionable.file === oldPath) {
        return {
          mentionName: `${newName} (${mentionable.startLine}:${mentionable.endLine})`,
          mentionable: { ...mentionable, file: newPath },
        }
      }
      if (isFolder && isDescendantPath(mentionable.file, oldPath)) {
        const updatedPath = replacePathPrefix(
          mentionable.file,
          oldPath,
          newPath,
        )
        return {
          mentionName: `${getBasenameFromPath(updatedPath)} (${mentionable.startLine}:${mentionable.endLine})`,
          mentionable: { ...mentionable, file: updatedPath },
        }
      }
      return null
    }
    case 'current-file': {
      if (mentionable.file === null) return null
      if (!isFolder && mentionable.file === oldPath) {
        return {
          mentionName: newName,
          mentionable: { ...mentionable, file: newPath },
        }
      }
      if (isFolder && isDescendantPath(mentionable.file, oldPath)) {
        const updatedPath = replacePathPrefix(
          mentionable.file,
          oldPath,
          newPath,
        )
        return {
          mentionName: getBasenameFromPath(updatedPath),
          mentionable: { ...mentionable, file: updatedPath },
        }
      }
      return null
    }
    case 'vault':
    case 'url':
    case 'image':
      return null
  }
}

function updateMentionableForRename(
  mentionable: Mentionable,
  renamedFile: TAbstractFile,
  oldPath: string,
  isFolder: boolean,
): Mentionable | null {
  switch (mentionable.type) {
    case 'file': {
      if (
        !isFolder &&
        (mentionable.file === renamedFile ||
          mentionable.file.path === oldPath ||
          mentionable.file.path === renamedFile.path)
      ) {
        return { ...mentionable, file: renamedFile as TFile }
      }
      if (
        isFolder &&
        (isDescendantPath(mentionable.file.path, oldPath) ||
          isDescendantPath(mentionable.file.path, renamedFile.path))
      ) {
        return { ...mentionable }
      }
      return null
    }
    case 'folder': {
      if (
        isFolder &&
        (mentionable.folder === renamedFile ||
          mentionable.folder.path === oldPath ||
          mentionable.folder.path === renamedFile.path)
      ) {
        return { ...mentionable, folder: renamedFile as TFolder }
      }
      if (
        isFolder &&
        (isDescendantPath(mentionable.folder.path, oldPath) ||
          isDescendantPath(mentionable.folder.path, renamedFile.path))
      ) {
        return { ...mentionable }
      }
      return null
    }
    case 'block': {
      if (
        !isFolder &&
        (mentionable.file === renamedFile ||
          mentionable.file.path === oldPath ||
          mentionable.file.path === renamedFile.path)
      ) {
        return { ...mentionable, file: renamedFile as TFile }
      }
      if (
        isFolder &&
        (isDescendantPath(mentionable.file.path, oldPath) ||
          isDescendantPath(mentionable.file.path, renamedFile.path))
      ) {
        return { ...mentionable }
      }
      return null
    }
    case 'current-file': {
      if (mentionable.file === null) return null
      if (
        !isFolder &&
        (mentionable.file === renamedFile ||
          mentionable.file.path === oldPath ||
          mentionable.file.path === renamedFile.path)
      ) {
        return { ...mentionable, file: renamedFile as TFile }
      }
      if (
        isFolder &&
        (isDescendantPath(mentionable.file.path, oldPath) ||
          isDescendantPath(mentionable.file.path, renamedFile.path))
      ) {
        return { ...mentionable }
      }
      return null
    }
    case 'vault':
    case 'url':
    case 'image':
      return null
  }
}

function updateDisplayedKeyForRename(
  displayedKey: string | null,
  renamedFile: TAbstractFile,
  oldPath: string,
  isFolder: boolean,
): string | null {
  if (!displayedKey) return displayedKey
  const newPath = renamedFile.path

  if (displayedKey.startsWith('file:')) {
    const filePath = displayedKey.slice('file:'.length)
    if (!isFolder && filePath === oldPath) {
      return `file:${newPath}`
    }
    if (isFolder && isDescendantPath(filePath, oldPath)) {
      return `file:${replacePathPrefix(filePath, oldPath, newPath)}`
    }
    return displayedKey
  }

  if (displayedKey.startsWith('folder:')) {
    const folderPath = displayedKey.slice('folder:'.length)
    if (isFolder && folderPath === oldPath) {
      return `folder:${newPath}`
    }
    if (isFolder && isDescendantPath(folderPath, oldPath)) {
      return `folder:${replacePathPrefix(folderPath, oldPath, newPath)}`
    }
    return displayedKey
  }

  if (displayedKey.startsWith('current-file:')) {
    const filePath = displayedKey.slice('current-file:'.length)
    if (!isFolder && filePath === oldPath) {
      return `current-file:${newPath}`
    }
    if (isFolder && isDescendantPath(filePath, oldPath)) {
      return `current-file:${replacePathPrefix(filePath, oldPath, newPath)}`
    }
    return displayedKey
  }

  if (displayedKey.startsWith('block:')) {
    const rest = displayedKey.slice('block:'.length)
    if (!isFolder && rest.startsWith(`${oldPath}:`)) {
      return `block:${newPath}${rest.slice(oldPath.length)}`
    }
    if (isFolder && isDescendantPath(rest, oldPath)) {
      const oldPrefix = getPathPrefix(oldPath)
      const newPrefix = newPath ? getPathPrefix(newPath) : ''
      return `block:${newPrefix}${rest.slice(oldPrefix.length)}`
    }
    return displayedKey
  }

  return displayedKey
}

function matchesDeletedDisplayedKey(
  displayedKey: string,
  deletedPath: string,
  isFolder: boolean,
): boolean {
  if (displayedKey.startsWith('file:')) {
    return isPathWithinOrEqual(
      displayedKey.slice('file:'.length),
      deletedPath,
      isFolder,
    )
  }
  if (displayedKey.startsWith('folder:')) {
    return isPathWithinOrEqual(
      displayedKey.slice('folder:'.length),
      deletedPath,
      isFolder,
    )
  }
  if (displayedKey.startsWith('current-file:')) {
    return isPathWithinOrEqual(
      displayedKey.slice('current-file:'.length),
      deletedPath,
      isFolder,
    )
  }
  if (displayedKey.startsWith('block:')) {
    const rest = displayedKey.slice('block:'.length)
    if (rest.startsWith(`${deletedPath}:`)) return true
    if (isFolder && isDescendantPath(rest, deletedPath)) return true
  }
  return false
}

function deduplicateIncomingMentionables(
  existing: Mentionable[],
  incoming: Mentionable[],
): Mentionable[] {
  const existingKeys = new Set(
    existing.map((mentionable) =>
      getMentionableKey(serializeMentionable(mentionable)),
    ),
  )
  const uniqueIncoming: Mentionable[] = []
  for (const item of incoming) {
    const key = getMentionableKey(serializeMentionable(item))
    if (existingKeys.has(key)) continue
    existingKeys.add(key)
    uniqueIncoming.push(item)
  }
  return uniqueIncoming
}

export function useMentionablePreview({
  app,
  addedBlockKey,
}: UseMentionablePreviewOptions) {
  const [displayedMentionableKey, setDisplayedMentionableKey] = useState<
    string | null
  >(addedBlockKey ?? null)

  useEffect(() => {
    if (addedBlockKey) {
      setDisplayedMentionableKey(addedBlockKey)
    }
  }, [addedBlockKey])

  const handleMentionableClick = useCallback(
    (mentionable: Mentionable) => {
      const mentionableKey = getMentionableKey(
        serializeMentionable(mentionable),
      )
      if (
        (mentionable.type === 'current-file' ||
          mentionable.type === 'file' ||
          mentionable.type === 'block') &&
        mentionable.file &&
        mentionableKey === displayedMentionableKey
      ) {
        // open file on click again
        openMarkdownFile(
          app,
          mentionable.file.path,
          mentionable.type === 'block' ? mentionable.startLine : undefined,
        )
      } else if (mentionableKey === displayedMentionableKey) {
        setDisplayedMentionableKey(null)
      } else {
        setDisplayedMentionableKey(mentionableKey)
      }
    },
    [app, displayedMentionableKey],
  )

  return {
    displayedMentionableKey,
    setDisplayedMentionableKey,
    handleMentionableClick,
  }
}

export function useMentionableHandlers({
  app,
  editorRef,
  mentionables,
  setMentionables,
  addedBlockKey,
}: UseMentionableHandlersOptions) {
  const {
    displayedMentionableKey,
    setDisplayedMentionableKey,
    handleMentionableClick,
  } = useMentionablePreview({ app, addedBlockKey })

  const mentionablesRef = useRef(mentionables)
  mentionablesRef.current = mentionables
  const setMentionablesRef = useRef(setMentionables)
  setMentionablesRef.current = setMentionables
  const isProgrammaticEditorUpdateRef = useRef(false)

  const runProgrammaticEditorUpdate = useCallback(
    (updateFn: () => void) => {
      const editor = editorRef.current
      if (!editor) return

      isProgrammaticEditorUpdateRef.current = true
      try {
        editor.update(updateFn, { discrete: true })
      } finally {
        isProgrammaticEditorUpdateRef.current = false
      }
    },
    [editorRef],
  )

  useEffect(() => {
    const vault = app.vault
    if (
      !vault ||
      typeof vault.on !== 'function' ||
      typeof vault.offref !== 'function'
    ) {
      return
    }

    const handleVaultDelete = (deletedFile: TAbstractFile) => {
      const isFolder = isFolderFile(deletedFile)
      const removedKeys = new Set<string>()
      let hasStateMatch = false

      for (const mentionable of mentionablesRef.current) {
        if (matchesDeletedMentionable(mentionable, deletedFile, isFolder)) {
          hasStateMatch = true
          removedKeys.add(getMentionableKey(serializeMentionable(mentionable)))
        }
      }

      if (hasStateMatch) {
        setMentionablesRef.current((prev) => {
          const remaining = prev.filter(
            (m) => !matchesDeletedMentionable(m, deletedFile, isFolder),
          )
          return remaining.length === prev.length ? prev : remaining
        })
      }

      setDisplayedMentionableKey((prev) => {
        if (!prev) return prev
        if (
          removedKeys.has(prev) ||
          matchesDeletedDisplayedKey(prev, deletedFile.path, isFolder)
        ) {
          return null
        }
        return prev
      })

      const editor = editorRef.current
      if (!editor) return

      const hasMatchingNode = editor.read(() =>
        $nodesOfType(MentionNode).some((node) =>
          matchesDeletedSerializedMentionable(
            node.getMentionable(),
            deletedFile.path,
            isFolder,
          ),
        ),
      )

      if (hasMatchingNode) {
        runProgrammaticEditorUpdate(() => {
          $nodesOfType(MentionNode).forEach((node) => {
            if (
              matchesDeletedSerializedMentionable(
                node.getMentionable(),
                deletedFile.path,
                isFolder,
              )
            ) {
              node.remove()
            }
          })
        })
      }
    }

    const handleVaultRename = (renamedFile: TAbstractFile, oldPath: string) => {
      if (oldPath === renamedFile.path) return

      const isFolder = isFolderFile(renamedFile)

      setMentionablesRef.current((prev) => {
        let changed = false
        const next = prev.map((mentionable) => {
          const updated = updateMentionableForRename(
            mentionable,
            renamedFile,
            oldPath,
            isFolder,
          )
          if (updated) {
            changed = true
            return updated
          }
          return mentionable
        })
        return changed ? next : prev
      })

      setDisplayedMentionableKey((prev) =>
        updateDisplayedKeyForRename(prev, renamedFile, oldPath, isFolder),
      )

      const editor = editorRef.current
      if (!editor) return

      const hasMatchingNode = editor.read(() =>
        $nodesOfType(MentionNode).some(
          (node) =>
            renameSerializedMentionable(
              node.getMentionable(),
              renamedFile,
              oldPath,
              isFolder,
            ) !== null,
        ),
      )

      if (hasMatchingNode) {
        runProgrammaticEditorUpdate(() => {
          $nodesOfType(MentionNode).forEach((node) => {
            const renamed = renameSerializedMentionable(
              node.getMentionable(),
              renamedFile,
              oldPath,
              isFolder,
            )
            if (renamed) {
              node.setMentionable(renamed.mentionName, renamed.mentionable)
            }
          })
        })
      }
    }

    const deleteRef = vault.on('delete', handleVaultDelete)
    const renameRef = vault.on('rename', handleVaultRename)

    return () => {
      vault.offref(deleteRef)
      vault.offref(renameRef)
    }
  }, [app, editorRef, runProgrammaticEditorUpdate, setDisplayedMentionableKey])

  const handleMentionNodeMutation = useCallback(
    (mutations: NodeMutations<MentionNode>) => {
      if (isProgrammaticEditorUpdateRef.current) {
        return
      }
      const destroyedMentionableKeys: string[] = []
      const addedMentionables: SerializedMentionable[] = []
      const existingKeys = new Set(
        mentionablesRef.current.map((m) =>
          getMentionableKey(serializeMentionable(m)),
        ),
      )
      const addedKeys = new Set<string>()

      mutations.forEach((mutation) => {
        const mentionable = mutation.node.getMentionable()
        const mentionableKey = getMentionableKey(mentionable)

        if (mutation.mutation === 'destroyed') {
          const nodeWithSameMentionable = editorRef.current?.read(() =>
            $nodesOfType(MentionNode).find(
              (node) =>
                getMentionableKey(node.getMentionable()) === mentionableKey,
            ),
          )

          if (!nodeWithSameMentionable) {
            // remove mentionable only if it's not present in the editor state
            destroyedMentionableKeys.push(mentionableKey)
          }
        } else if (mutation.mutation === 'created') {
          if (
            existingKeys.has(mentionableKey) ||
            addedKeys.has(mentionableKey)
          ) {
            // do nothing if mentionable is already added
            return
          }

          addedKeys.add(mentionableKey)
          addedMentionables.push(mentionable)
        }
      })

      const deserializedAdded = addedMentionables
        .map((m) => deserializeMentionable(m, app))
        .filter((v): v is Mentionable => !!v)

      if (destroyedMentionableKeys.length > 0 || deserializedAdded.length > 0) {
        setMentionables((prev) => {
          const remaining = prev.filter(
            (m) =>
              !destroyedMentionableKeys.includes(
                getMentionableKey(serializeMentionable(m)),
              ),
          )
          const uniqueAdded = deduplicateIncomingMentionables(
            remaining,
            deserializedAdded,
          )
          return [...remaining, ...uniqueAdded]
        })
      }

      if (deserializedAdded.length > 0) {
        setDisplayedMentionableKey(
          getMentionableKey(
            serializeMentionable(
              deserializedAdded[deserializedAdded.length - 1],
            ),
          ),
        )
      }
    },
    [app, editorRef, setDisplayedMentionableKey, setMentionables],
  )

  const addMentionables = useCallback(
    (incomingMentionables: Mentionable[]) => {
      const newMentionables = deduplicateIncomingMentionables(
        mentionablesRef.current,
        incomingMentionables,
      )
      if (newMentionables.length === 0) return

      setMentionables((prev) => {
        const toAdd = deduplicateIncomingMentionables(prev, newMentionables)
        if (toAdd.length === 0) return prev
        return [...prev, ...toAdd]
      })
      setDisplayedMentionableKey(
        getMentionableKey(
          serializeMentionable(newMentionables[newMentionables.length - 1]),
        ),
      )
    },
    [setDisplayedMentionableKey, setMentionables],
  )

  const handleCreateImageMentionables = useCallback(
    (mentionableImages: MentionableImage[]) => {
      addMentionables(mentionableImages)
    },
    [addMentionables],
  )

  const removeMentionables = useCallback(
    (removed: Mentionable[]) => {
      const mentionableKeys = removed.map((mentionable) =>
        getMentionableKey(serializeMentionable(mentionable)),
      )
      setMentionables((prev) =>
        prev.filter(
          (m) =>
            !mentionableKeys.includes(
              getMentionableKey(serializeMentionable(m)),
            ),
        ),
      )
      setDisplayedMentionableKey((prev) =>
        prev && mentionableKeys.includes(prev) ? null : prev,
      )

      runProgrammaticEditorUpdate(() => {
        $nodesOfType(MentionNode).forEach((node) => {
          if (
            mentionableKeys.includes(getMentionableKey(node.getMentionable()))
          ) {
            node.remove()
          }
        })
      })
    },
    [runProgrammaticEditorUpdate, setDisplayedMentionableKey, setMentionables],
  )

  const handleMentionableDelete = useCallback(
    (mentionable: Mentionable) => {
      removeMentionables([mentionable])
    },
    [removeMentionables],
  )

  const handleConvertUrlToPlainText = useCallback(
    (mentionable: MentionableUrl) => {
      const mentionableKey = getMentionableKey(
        serializeMentionable(mentionable),
      )
      setMentionables((prev) =>
        prev.filter(
          (m) => getMentionableKey(serializeMentionable(m)) !== mentionableKey,
        ),
      )
      setDisplayedMentionableKey((prev) =>
        prev === mentionableKey ? null : prev,
      )

      runProgrammaticEditorUpdate(() => {
        $nodesOfType(MentionNode).forEach((node) => {
          if (getMentionableKey(node.getMentionable()) === mentionableKey) {
            node.replace($createTextNode(mentionable.url))
          }
        })
      })
    },
    [runProgrammaticEditorUpdate, setDisplayedMentionableKey, setMentionables],
  )

  return {
    displayedMentionableKey,
    setDisplayedMentionableKey,
    handleMentionNodeMutation,
    addMentionables,
    handleCreateImageMentionables,
    removeMentionables,
    handleMentionableDelete,
    handleConvertUrlToPlainText,
    handleMentionableClick,
  }
}
