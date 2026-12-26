import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import {
  $parseSerializedNode,
  COMMAND_PRIORITY_NORMAL,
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
  template: Template

  constructor(name: string, template: Template) {
    super(name)
    this.name = name
    this.template = template
  }
}

export default function TemplatePlugin() {
  const [editor] = useLexicalComposerContext()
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
      editor.update(() => {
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
            </div>
          )}
        />
      )}
    />
  )
}
