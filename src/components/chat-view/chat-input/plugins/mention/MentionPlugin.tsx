/**
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the MIT license.
 * Original source: https://github.com/facebook/lexical
 *
 * Modified from the original code
 */

import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { $createTextNode, COMMAND_PRIORITY_NORMAL, TextNode } from 'lexical'
import React, { useCallback, useMemo, useState } from 'react'

import { Mentionable } from '../../../../../types/mentionable'
import {
  getMentionableName,
  serializeMentionable,
} from '../../../../../utils/chat/mentionable'
import { getParentFolderPath } from '../../../../../utils/chat/mentionable-path'
import { SearchableMentionable } from '../../../../../utils/fuzzy-search'
import { getMentionableIcon } from '../../utils/get-metionable-icon'
import { MenuOption, MenuTextMatch } from '../shared/LexicalMenu'
import { TypeaheadPopoverMenu } from '../shared/TypeaheadPopoverMenu'
import {
  LexicalTypeaheadMenuPlugin,
  useBasicTypeaheadTriggerMatch,
} from '../typeahead-menu/LexicalTypeaheadMenuPlugin'

import { $createMentionNode } from './MentionNode'

const PUNCTUATION =
  '\\.,\\+\\*\\?\\$\\@\\|#{}\\(\\)\\^\\-\\[\\]\\\\/!%\'"~=<>_:;'
const NAME = '\\b[A-Z][^\\s' + PUNCTUATION + ']'

const DocumentMentionsRegex = {
  NAME,
  PUNCTUATION,
}

const PUNC = DocumentMentionsRegex.PUNCTUATION

const TRIGGERS = ['@'].join('')

// Chars we expect to see in a mention (non-space, non-punctuation).
const VALID_CHARS = '[^' + TRIGGERS + PUNC + '\\s]'

// Non-standard series of chars. Each series must be preceded and followed by
// a valid char.
const VALID_JOINS =
  '(?:' +
  '\\.[ |$]|' + // E.g. "r. " in "Mr. Smith"
  ' |' + // E.g. " " in "Josh Duck"
  '[' +
  PUNC +
  ']|' + // E.g. "-' in "Salier-Hellendag"
  ')'

const LENGTH_LIMIT = 75

const AtSignMentionsRegex = new RegExp(
  `(^|\\s|\\()([${TRIGGERS}]((?:${VALID_CHARS}${VALID_JOINS}){0,${LENGTH_LIMIT}}))$`,
)

// 50 is the longest alias length limit.
const ALIAS_LENGTH_LIMIT = 50

// Regex used to match alias.
const AtSignMentionsRegexAliasRegex = new RegExp(
  `(^|\\s|\\()([${TRIGGERS}]((?:${VALID_CHARS}){0,${ALIAS_LENGTH_LIMIT}}))$`,
)

// Regex used to match heading queries like "@#", "@#heading", "@note#", or "@note#heading".
const AtSignHeadingMentionsRegex = new RegExp(
  `(^|\\s|\\()([${TRIGGERS}]([^${TRIGGERS}\\r\\n]{0,${LENGTH_LIMIT}}#[^${TRIGGERS}\\r\\n]{0,${LENGTH_LIMIT}}))$`,
)

// At most, 20 suggestions are shown in the popup.
const SUGGESTION_LIST_LENGTH_LIMIT = 20

export function checkForAtSignMentions(
  text: string,
  minMatchLength: number,
): MenuTextMatch | null {
  let match = AtSignMentionsRegex.exec(text)

  if (match === null) {
    match = AtSignMentionsRegexAliasRegex.exec(text)
  }
  if (match === null) {
    match = AtSignHeadingMentionsRegex.exec(text)
  }
  if (match !== null) {
    // The strategy ignores leading whitespace but we need to know it's
    // length to add it to the leadOffset
    const maybeLeadingWhitespace = match[1]

    const matchingString = match[3]
    if (matchingString.length >= minMatchLength) {
      return {
        leadOffset: match.index + maybeLeadingWhitespace.length,
        matchingString,
        replaceableString: match[2],
      }
    }
  }
  return null
}

function getPossibleQueryMatch(text: string): MenuTextMatch | null {
  return checkForAtSignMentions(text, 0)
}

export class MentionTypeaheadOption extends MenuOption {
  name: string
  mentionable: Mentionable
  icon: React.ReactNode

  constructor(result: SearchableMentionable) {
    switch (result.type) {
      case 'file':
        super(result.file.path)
        this.name = result.file.name
        this.mentionable = result
        break
      case 'folder':
        super(result.folder.path)
        this.name = result.folder.name
        this.mentionable = result
        break
      case 'vault':
        super('vault')
        this.name = 'Vault'
        this.mentionable = result
        break
      case 'heading':
        super(`${result.file.path}#${result.heading}:${result.startLine ?? 0}`)
        this.name = result.heading
        this.mentionable = result
        break
    }
  }
}

export function getMentionOptionTitle(
  option: MentionTypeaheadOption,
): string | undefined {
  switch (option.mentionable.type) {
    case 'file':
      return option.mentionable.file.path
    case 'folder':
      return option.mentionable.folder.path
    case 'heading':
      return `${option.mentionable.file.path}#${option.mentionable.heading}`
    default:
      return undefined
  }
}

export function renderMentionOptionContent(option: MentionTypeaheadOption) {
  const Icon = getMentionableIcon(option.mentionable)
  const secondaryPath =
    option.mentionable.type === 'folder'
      ? option.mentionable.folder.path
      : option.mentionable.type === 'file'
        ? getParentFolderPath(option.mentionable.file.path)
        : option.mentionable.type === 'heading'
          ? option.mentionable.file.path
          : ''

  return (
    <>
      {Icon && <Icon size={14} className="smtcmp-popover-item-icon" />}
      <span className="text smtcmp-mention-popover-item-name">
        {option.name}
      </span>
      {secondaryPath && (
        <span className="text smtcmp-mention-popover-folder-path">
          {secondaryPath}
        </span>
      )}
    </>
  )
}

export default function NewMentionsPlugin({
  searchResultByQuery,
}: {
  searchResultByQuery: (query: string) => SearchableMentionable[]
}): React.JSX.Element | null {
  const [editor] = useLexicalComposerContext()

  const [queryString, setQueryString] = useState<string | null>(null)

  const results = useMemo(() => {
    if (queryString == null) return []
    return searchResultByQuery(queryString)
  }, [queryString, searchResultByQuery])

  const checkForSlashTriggerMatch = useBasicTypeaheadTriggerMatch('/', {
    minLength: 0,
  })

  const options = useMemo(
    () =>
      results
        .map((result) => new MentionTypeaheadOption(result))
        .slice(0, SUGGESTION_LIST_LENGTH_LIMIT),
    [results],
  )

  const onSelectOption = useCallback(
    (
      selectedOption: MentionTypeaheadOption,
      nodeToReplace: TextNode | null,
      closeMenu: () => void,
    ) => {
      editor.update(() => {
        const mentionNode = $createMentionNode(
          getMentionableName(selectedOption.mentionable),
          serializeMentionable(selectedOption.mentionable),
        )
        if (nodeToReplace) {
          nodeToReplace.replace(mentionNode)
        }

        const spaceNode = $createTextNode(' ')
        mentionNode.insertAfter(spaceNode)

        spaceNode.select()
        closeMenu()
      })
    },
    [editor],
  )

  const checkForMentionMatch = useCallback(
    (text: string) => {
      const slashMatch = checkForSlashTriggerMatch(text, editor)

      if (slashMatch !== null) {
        return null
      }
      return getPossibleQueryMatch(text)
    },
    [checkForSlashTriggerMatch, editor],
  )

  return (
    <LexicalTypeaheadMenuPlugin<MentionTypeaheadOption>
      onQueryChange={setQueryString}
      onSelectOption={onSelectOption}
      triggerFn={checkForMentionMatch}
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
          popoverClassName="smtcmp-mention-popover"
          getOptionTitle={getMentionOptionTitle}
          renderOptionContent={renderMentionOptionContent}
        />
      )}
    />
  )
}
