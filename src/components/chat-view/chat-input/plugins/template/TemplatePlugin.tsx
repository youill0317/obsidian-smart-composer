import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { clsx } from 'clsx'
import {
  $getNodeByKey,
  $getSelection,
  $isRangeSelection,
  $parseSerializedNode,
  COMMAND_PRIORITY_NORMAL,
  TextNode,
} from 'lexical'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { TemplateMetadataWithFileName } from '../../../../../database/json/template/types'
import { useTemplateManager } from '../../../../../hooks/useJsonManagers'
import { MenuOption } from '../shared/LexicalMenu'
import {
  LexicalTypeaheadMenuPlugin,
  useBasicTypeaheadTriggerMatch,
} from '../typeahead-menu/LexicalTypeaheadMenuPlugin'

type RangeSelectionSnapshot = {
  anchorKey: string
  anchorOffset: number
  anchorType: 'text' | 'element'
  focusKey: string
  focusOffset: number
  focusType: 'text' | 'element'
}

function $captureRangeSelectionSnapshot(): RangeSelectionSnapshot | null {
  const selection = $getSelection()
  if (!$isRangeSelection(selection)) {
    return null
  }
  return {
    anchorKey: selection.anchor.key,
    anchorOffset: selection.anchor.offset,
    anchorType: selection.anchor.type,
    focusKey: selection.focus.key,
    focusOffset: selection.focus.offset,
    focusType: selection.focus.type,
  }
}

function isSameSelectionSnapshot(
  a: RangeSelectionSnapshot | null,
  b: RangeSelectionSnapshot | null,
): boolean {
  if (!a || !b) {
    return false
  }
  return (
    a.anchorKey === b.anchorKey &&
    a.anchorOffset === b.anchorOffset &&
    a.anchorType === b.anchorType &&
    a.focusKey === b.focusKey &&
    a.focusOffset === b.focusOffset &&
    a.focusType === b.focusType
  )
}

export class TemplateTypeaheadOption extends MenuOption {
  id: string
  name: string
  fileName: string

  constructor(
    metadata: Pick<TemplateMetadataWithFileName, 'id' | 'name' | 'fileName'>,
  ) {
    super(metadata.id)
    this.id = metadata.id
    this.name = metadata.name
    this.fileName = metadata.fileName
  }
}

function TemplateMenuItem({
  index,
  isSelected,
  onClick,
  onMouseEnter,
  option,
}: {
  index: number
  isSelected: boolean
  onClick: () => void
  onMouseEnter: () => void
  option: TemplateTypeaheadOption
}) {
  return (
    <li
      key={option.key}
      tabIndex={-1}
      className={clsx('item', isSelected && 'selected')}
      ref={(el) => option.setRefElement(el)}
      role="option"
      aria-selected={isSelected}
      id={`typeahead-item-${index}`}
      onMouseEnter={onMouseEnter}
      onClick={onClick}
    >
      <div className="smtcmp-template-menu-item">
        <div className="text">{option.name}</div>
      </div>
    </li>
  )
}

export default function TemplatePlugin() {
  const [editor] = useLexicalComposerContext()
  const templateManager = useTemplateManager()

  const [queryString, setQueryString] = useState<string | null>(null)
  const [sessionMetadata, setSessionMetadata] = useState<
    TemplateMetadataWithFileName[] | null
  >(null)
  const loadSessionIdRef = useRef(0)

  const isMenuOpen = queryString !== null

  useEffect(() => {
    const sessionId = ++loadSessionIdRef.current

    if (!isMenuOpen) {
      setSessionMetadata(null)
      return
    }

    templateManager
      .listMetadata()
      .then((metadata) => {
        if (loadSessionIdRef.current === sessionId) {
          setSessionMetadata(metadata)
        }
      })
      .catch((error) => {
        console.error('Failed to load template metadata:', error)
      })

    return () => {
      loadSessionIdRef.current += 1
    }
  }, [isMenuOpen, templateManager])

  const searchResults = useMemo(() => {
    if (queryString == null || sessionMetadata == null) {
      return []
    }
    return templateManager.filterMetadata(queryString, sessionMetadata)
  }, [queryString, sessionMetadata, templateManager])

  const options = useMemo(
    () =>
      searchResults.map((metadata) => new TemplateTypeaheadOption(metadata)),
    [searchResults],
  )

  const checkForTriggerMatch = useBasicTypeaheadTriggerMatch('/', {
    minLength: 0,
  })

  const onSelectOption = useCallback(
    (
      selectedOption: TemplateTypeaheadOption,
      nodeToRemove: TextNode | null,
      closeMenu: () => void,
    ) => {
      const nodeToRemoveKey = nodeToRemove ? nodeToRemove.getKey() : null
      if (nodeToRemove) {
        // Prevent Lexical's end-of-update text normalization from merging the
        // split query node back into adjacent text while the template file is
        // being read asynchronously.
        nodeToRemove.setMode('token')
      }
      const originalSelection = $captureRangeSelectionSnapshot()
      closeMenu()

      if (!nodeToRemoveKey) {
        return
      }

      const restoreQueryNodeMode = () => {
        editor.update(() => {
          const targetNode = $getNodeByKey(nodeToRemoveKey)
          if (targetNode instanceof TextNode && targetNode.isAttached()) {
            targetNode.setMode('normal')
          }
        })
      }

      void templateManager
        .read(selectedOption.fileName)
        .then((template) => {
          if (!template) {
            restoreQueryNodeMode()
            return
          }
          const serializedNodes = template.content?.nodes
          if (!Array.isArray(serializedNodes) || serializedNodes.length === 0) {
            restoreQueryNodeMode()
            return
          }

          editor.update(() => {
            const targetNode = $getNodeByKey(nodeToRemoveKey)
            if (!targetNode || !targetNode.isAttached()) {
              return
            }
            const parent = targetNode.getParent()
            if (!parent) {
              return
            }
            const parsedNodes = serializedNodes.map((node) =>
              $parseSerializedNode(node),
            )
            if (parsedNodes.length === 0) {
              if (targetNode instanceof TextNode) {
                targetNode.setMode('normal')
              }
              return
            }
            const shouldMoveSelection = isSameSelectionSnapshot(
              originalSelection,
              $captureRangeSelectionSnapshot(),
            )
            parent.splice(targetNode.getIndexWithinParent(), 1, parsedNodes)
            if (shouldMoveSelection) {
              const lastNode = parsedNodes[parsedNodes.length - 1]
              lastNode.selectEnd()
            }
          })
        })
        .catch((error) => {
          restoreQueryNodeMode()
          console.error('Failed to insert template:', error)
        })
    },
    [editor, templateManager],
  )

  return (
    <LexicalTypeaheadMenuPlugin<TemplateTypeaheadOption>
      onQueryChange={setQueryString}
      onSelectOption={onSelectOption}
      triggerFn={checkForTriggerMatch}
      options={options}
      commandPriority={COMMAND_PRIORITY_NORMAL}
      menuRenderFn={(
        anchorElementRef,
        { selectedIndex, selectOptionAndCleanUp, setHighlightedIndex },
      ) =>
        anchorElementRef.current && searchResults.length
          ? createPortal(
              <div
                className="smtcmp-popover"
                style={{
                  position: 'fixed',
                }}
              >
                <ul>
                  {options.map((option, i: number) => (
                    <TemplateMenuItem
                      index={i}
                      isSelected={selectedIndex === i}
                      onClick={() => {
                        setHighlightedIndex(i)
                        selectOptionAndCleanUp(option)
                      }}
                      onMouseEnter={() => {
                        setHighlightedIndex(i)
                      }}
                      key={option.key}
                      option={option}
                    />
                  ))}
                </ul>
              </div>,
              anchorElementRef.current,
            )
          : null
      }
    />
  )
}
