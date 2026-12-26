import { $createTextNode, $nodesOfType, LexicalEditor } from 'lexical'
import { App } from 'obsidian'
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
          mentionable.type === 'block' ||
          mentionable.type === 'heading') &&
        mentionable.file &&
        mentionableKey === displayedMentionableKey
      ) {
        // open file on click again
        openMarkdownFile(
          app,
          mentionable.file.path,
          mentionable.type === 'block' || mentionable.type === 'heading'
            ? mentionable.startLine
            : undefined,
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

  const handleMentionNodeMutation = useCallback(
    (mutations: NodeMutations<MentionNode>) => {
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

      editorRef.current?.update(() => {
        $nodesOfType(MentionNode).forEach((node) => {
          if (
            mentionableKeys.includes(getMentionableKey(node.getMentionable()))
          ) {
            node.remove()
          }
        })
      })
    },
    [editorRef, setDisplayedMentionableKey, setMentionables],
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

      editorRef.current?.update(() => {
        $nodesOfType(MentionNode).forEach((node) => {
          if (getMentionableKey(node.getMentionable()) === mentionableKey) {
            node.replace($createTextNode(mentionable.url))
          }
        })
      })
    },
    [editorRef, setDisplayedMentionableKey, setMentionables],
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
