import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import {
  $createTextNode,
  $getSelection,
  $isRangeSelection,
  $parseSerializedNode,
  COMMAND_PRIORITY_NORMAL,
  LexicalEditor,
  LexicalNode,
  TextNode,
} from 'lexical'
import { useCallback, useEffect, useMemo, useState } from 'react'

import { Template } from '../../../../../database/json/template/types'
import { useTemplateManager } from '../../../../../hooks/useJsonManagers'
import { MenuOption } from '../shared/LexicalMenu'
import { TypeaheadPopoverMenu } from '../shared/TypeaheadPopoverMenu'
import {
  LexicalTypeaheadMenuPlugin,
  useBasicTypeaheadTriggerMatch,
} from '../typeahead-menu/LexicalTypeaheadMenuPlugin'

class TemplateTypeaheadOption extends MenuOption {
  name: string
  description?: string
  kind: 'command' | 'template'
  commandText?: string
  template?: Template

  constructor(params: {
    key: string
    name: string
    description?: string
    kind: 'command' | 'template'
    commandText?: string
    template?: Template
  }) {
    super(params.key)
    this.name = params.name
    this.description = params.description
    this.kind = params.kind
    this.commandText = params.commandText
    this.template = params.template
  }
}

const COMPACT_COMMAND_NAME = 'compact'

export function matchesCompactCommand(query: string | null): boolean {
  if (query === null) return false
  const normalized = query.trim().toLowerCase()
  return normalized === '' || COMPACT_COMMAND_NAME.startsWith(normalized)
}

export function isTriggerAtStartOfEditor(
  anchorNode: LexicalNode,
  leadOffset: number,
): boolean {
  if (anchorNode.getTextContent().slice(0, leadOffset).trim() !== '') {
    return false
  }
  let current: LexicalNode | null = anchorNode
  while (current !== null) {
    let sibling = current.getPreviousSibling()
    while (sibling !== null) {
      if (sibling.getTextContent().trim() !== '') {
        return false
      }
      sibling = sibling.getPreviousSibling()
    }
    current = current.getParent()
  }
  return true
}

export type TemplatePluginProps = {
  enableCompactCommand?: boolean
}

export default function TemplatePlugin({
  enableCompactCommand = false,
}: TemplatePluginProps) {
  const [editor] = useLexicalComposerContext()
  const templateManager = useTemplateManager()

  const [queryString, setQueryString] = useState<string | null>(null)
  const [isTriggerAtStart, setIsTriggerAtStart] = useState(false)
  const [searchResults, setSearchResults] = useState<Template[]>([])

  useEffect(() => {
    if (queryString == null) return
    templateManager.searchTemplates(queryString).then(setSearchResults)
  }, [queryString, templateManager])

  const options = useMemo(() => {
    const commandOptions =
      enableCompactCommand &&
      isTriggerAtStart &&
      matchesCompactCommand(queryString)
        ? [
            new TemplateTypeaheadOption({
              key: 'command:compact',
              name: '/compact',
              description: 'Summarize conversation',
              kind: 'command',
              commandText: '/compact ',
            }),
          ]
        : []

    const templateOptions = searchResults.map(
      (result) =>
        new TemplateTypeaheadOption({
          key: `template:${result.id}`,
          name: result.name,
          kind: 'template',
          template: result,
        }),
    )

    return [...commandOptions, ...templateOptions]
  }, [enableCompactCommand, isTriggerAtStart, queryString, searchResults])

  const baseTriggerMatch = useBasicTypeaheadTriggerMatch('/', {
    minLength: 0,
  })

  const checkForTriggerMatch = useCallback(
    (text: string, activeEditor: LexicalEditor) => {
      const match = baseTriggerMatch(text, activeEditor)
      if (!match) {
        setIsTriggerAtStart(false)
        return null
      }
      const selection = $getSelection()
      const atStart =
        $isRangeSelection(selection) &&
        isTriggerAtStartOfEditor(selection.anchor.getNode(), match.leadOffset)
      setIsTriggerAtStart(atStart)
      return match
    },
    [baseTriggerMatch],
  )

  const onSelectOption = useCallback(
    (
      selectedOption: TemplateTypeaheadOption,
      nodeToRemove: TextNode | null,
      closeMenu: () => void,
    ) => {
      editor.update(() => {
        if (selectedOption.kind === 'command' && selectedOption.commandText) {
          const commandNode = $createTextNode(selectedOption.commandText)
          if (nodeToRemove) {
            nodeToRemove.replace(commandNode)
            commandNode.selectEnd()
          }
          closeMenu()
          return
        }

        if (!selectedOption.template) {
          closeMenu()
          return
        }

        const parsedNodes = selectedOption.template.content.nodes.map((node) =>
          $parseSerializedNode(node),
        )
        if (nodeToRemove) {
          const parent = nodeToRemove.getParentOrThrow()
          parent.splice(nodeToRemove.getIndexWithinParent(), 1, parsedNodes)
          const lastNode = parsedNodes[parsedNodes.length - 1]
          lastNode.selectEnd()
        }
        closeMenu()
      })
    },
    [editor],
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
      ) => (
        <TypeaheadPopoverMenu
          anchorElement={anchorElementRef.current}
          options={options}
          selectedIndex={selectedIndex}
          selectOptionAndCleanUp={selectOptionAndCleanUp}
          setHighlightedIndex={setHighlightedIndex}
          renderOptionContent={(option) => (
            <div className="smtcmp-template-menu-item">
              <div className="text">{option.name}</div>
              {option.description && (
                <div className="smtcmp-template-menu-item-description">
                  {option.description}
                </div>
              )}
            </div>
          )}
        />
      )}
    />
  )
}
