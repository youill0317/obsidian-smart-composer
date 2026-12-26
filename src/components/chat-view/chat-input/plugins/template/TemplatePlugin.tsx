import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import clsx from 'clsx'
import {
  $getNodeByKey,
  $parseSerializedNode,
  COMMAND_PRIORITY_NORMAL,
  TextNode,
} from 'lexical'
import { Notice } from 'obsidian'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'

import { useApp } from '../../../../../contexts/app-context'
import { Template } from '../../../../../database/json/template/types'
import { useTemplateManager } from '../../../../../hooks/useJsonManagers'
import { Mentionable } from '../../../../../types/mentionable'
import { resolveTemplateVariables } from '../../../../../utils/template/resolveTemplateVariables'
import { MenuOption } from '../shared/LexicalMenu'
import {
  LexicalTypeaheadMenuPlugin,
  useBasicTypeaheadTriggerMatch,
} from '../typeahead-menu/LexicalTypeaheadMenuPlugin'

class TemplateTypeaheadOption extends MenuOption {
  name: string
  template: Template

  constructor(name: string, template: Template) {
    super(name)
    this.name = name
    this.template = template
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

type TemplatePluginProps = {
  expandVariables?: boolean
  onAttachMentionables?: (mentionables: Mentionable[]) => void
}

export default function TemplatePlugin({
  expandVariables = true,
  onAttachMentionables,
}: TemplatePluginProps) {
  const [editor] = useLexicalComposerContext()
  const app = useApp()
  const templateManager = useTemplateManager()

  const [queryString, setQueryString] = useState<string | null>(null)
  const [searchResults, setSearchResults] = useState<Template[]>([])

  useEffect(() => {
    if (queryString == null) return
    templateManager.searchTemplates(queryString).then(setSearchResults)
  }, [queryString, templateManager])

  const options = useMemo(
    () =>
      searchResults.map(
        (result) => new TemplateTypeaheadOption(result.name, result),
      ),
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
      if (!expandVariables) {
        editor.update(() => {
          const parsedNodes = selectedOption.template.content.nodes.map(
            (node) => $parseSerializedNode(node),
          )
          if (nodeToRemove) {
            const parent = nodeToRemove.getParentOrThrow()
            parent.splice(nodeToRemove.getIndexWithinParent(), 1, parsedNodes)
            const lastNode = parsedNodes[parsedNodes.length - 1]
            lastNode?.selectEnd()
          }
          closeMenu()
        })
        return
      }

      const nodeKey = nodeToRemove?.getKey() ?? null
      closeMenu()

      void resolveTemplateVariables(app, selectedOption.template.content.nodes)
        .then((resolved) => {
          if (resolved.noticeMessage) {
            new Notice(resolved.noticeMessage)
          }
          if (resolved.mentionables.length > 0) {
            onAttachMentionables?.(resolved.mentionables)
          }
          editor.update(() => {
            const parsedNodes = resolved.nodes.map((node) =>
              $parseSerializedNode(node),
            )
            const targetNode = nodeKey ? $getNodeByKey(nodeKey) : null
            if (targetNode?.isAttached()) {
              const parent = targetNode.getParentOrThrow()
              parent.splice(targetNode.getIndexWithinParent(), 1, parsedNodes)
              const lastNode = parsedNodes[parsedNodes.length - 1]
              lastNode?.selectEnd()
            }
          })
        })
        .catch((error) => {
          console.error('Failed to expand template variables:', error)
          new Notice('Failed to insert template')
        })
    },
    [app, editor, expandVariables, onAttachMentionables],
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
