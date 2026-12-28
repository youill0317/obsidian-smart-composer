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
import { ArrowDownLeftIcon, ArrowUpRightIcon, FilesIcon } from 'lucide-react'
import { App, Notice } from 'obsidian'
import React, { useCallback, useMemo, useState } from 'react'

import { Mentionable, MentionableFile } from '../../../../../types/mentionable'
import {
  BatchContextSource,
  getActiveMarkdownFile,
  getBatchContextNoticeMessage,
  isMarkdownTFile,
  resolveBatchContext,
} from '../../../../../utils/chat/batch-context'
import {
  getMentionableName,
  serializeMentionable,
} from '../../../../../utils/chat/mentionable'
import { getParentFolderPath } from '../../../../../utils/chat/mentionable-path'
import { SearchableMentionable } from '../../../../../utils/fuzzy-search'
import { getOpenFiles } from '../../../../../utils/obsidian'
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

// At most, 20 suggestions are shown in the popup.
const SUGGESTION_LIST_LENGTH_LIMIT = 20

function checkForAtSignMentions(
  text: string,
  minMatchLength: number,
): MenuTextMatch | null {
  let match = AtSignMentionsRegex.exec(text)

  if (match === null) {
    match = AtSignMentionsRegexAliasRegex.exec(text)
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
    }
  }
}

type BatchQuickActionSpec = {
  source: BatchContextSource
  name: string
  description: string
  meta: string
}

const BATCH_QUICK_ACTIONS: readonly BatchQuickActionSpec[] = [
  {
    source: 'open-tabs',
    name: 'Open tabs',
    description: 'Add all open Markdown tabs to chat',
    meta: 'Markdown tabs',
  },
  {
    source: 'linked-notes',
    name: 'Linked notes',
    description: 'Add outgoing wikilinks from the active note to chat',
    meta: 'Active note',
  },
  {
    source: 'backlinks',
    name: 'Backlinks',
    description: 'Add incoming backlinks to the active note to chat',
    meta: 'Active note',
  },
]

export class BatchContextTypeaheadOption extends MenuOption {
  source: BatchContextSource
  name: string
  description: string
  meta: string

  constructor({
    source,
    name,
    description,
    meta,
  }: {
    source: BatchContextSource
    name: string
    description: string
    meta: string
  }) {
    super(`batch-context:${source}`)
    this.source = source
    this.name = name
    this.description = description
    this.meta = meta
  }
}

export type MentionPopoverOption =
  | MentionTypeaheadOption
  | BatchContextTypeaheadOption

function getBatchActionIcon(source: BatchContextSource) {
  switch (source) {
    case 'open-tabs':
      return FilesIcon
    case 'linked-notes':
      return ArrowUpRightIcon
    case 'backlinks':
      return ArrowDownLeftIcon
  }
}

function matchesBatchActionQuery(query: string, label: string): boolean {
  const normalizedQuery = query.toLowerCase()
  const normalizedLabel = label.toLowerCase()
  if (normalizedLabel.includes(normalizedQuery)) {
    return true
  }
  let queryIndex = 0
  for (
    let i = 0;
    i < normalizedLabel.length && queryIndex < normalizedQuery.length;
    i += 1
  ) {
    if (normalizedLabel[i] === normalizedQuery[queryIndex]) {
      queryIndex += 1
    }
  }
  return queryIndex === normalizedQuery.length
}

export function getBatchContextQuickActions(
  app: App | undefined,
  query: string,
): BatchContextTypeaheadOption[] {
  if (!app) return []

  const trimmedQuery = query.trim()
  const options: BatchContextTypeaheadOption[] = []

  if (trimmedQuery.length > 0) {
    for (const spec of BATCH_QUICK_ACTIONS) {
      if (!matchesBatchActionQuery(trimmedQuery, spec.name)) continue
      options.push(
        new BatchContextTypeaheadOption({
          source: spec.source,
          name: spec.name,
          description: spec.description,
          meta: spec.meta,
        }),
      )
    }
    return options
  }

  const hasOpenMarkdownTab = getOpenFiles(app).some(isMarkdownTFile)
  const hasActiveMarkdownFile = getActiveMarkdownFile(app) !== null

  for (const spec of BATCH_QUICK_ACTIONS) {
    if (spec.source === 'open-tabs' && !hasOpenMarkdownTab) continue
    if (spec.source !== 'open-tabs' && !hasActiveMarkdownFile) continue

    options.push(
      new BatchContextTypeaheadOption({
        source: spec.source,
        name: spec.name,
        description: spec.description,
        meta: spec.meta,
      }),
    )
  }

  return options
}

export function getMentionOptionTitle(
  option: MentionPopoverOption,
): string | undefined {
  if (option instanceof BatchContextTypeaheadOption) {
    return option.description
  }

  switch (option.mentionable.type) {
    case 'file':
      return option.mentionable.file.path
    case 'folder':
      return option.mentionable.folder.path
    default:
      return undefined
  }
}

export function renderMentionOptionContent(option: MentionPopoverOption) {
  if (option instanceof BatchContextTypeaheadOption) {
    const Icon = getBatchActionIcon(option.source)

    return (
      <>
        <Icon size={14} className="smtcmp-popover-item-icon" />
        <span className="text smtcmp-mention-popover-item-name">
          {option.name}
        </span>
        <span className="text smtcmp-mention-popover-item-meta">
          {option.meta}
        </span>
      </>
    )
  }

  const Icon = getMentionableIcon(option.mentionable)
  const secondaryPath =
    option.mentionable.type === 'folder'
      ? option.mentionable.folder.path
      : option.mentionable.type === 'file'
        ? getParentFolderPath(option.mentionable.file.path)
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
  app,
  searchResultByQuery,
  onAddBatchMentionables,
  excludePatterns = [],
}: {
  app?: App
  searchResultByQuery: (query: string) => SearchableMentionable[]
  onAddBatchMentionables?: (mentionables: MentionableFile[]) => void
  excludePatterns?: readonly string[]
}): React.JSX.Element | null {
  const [editor] = useLexicalComposerContext()

  const [queryString, setQueryString] = useState<string | null>(null)

  const results = useMemo(() => {
    if (queryString == null) return []
    return searchResultByQuery(queryString)
  }, [queryString, searchResultByQuery])

  const batchOptions = useMemo(() => {
    if (queryString == null || !onAddBatchMentionables) return []
    return getBatchContextQuickActions(app, queryString)
  }, [app, onAddBatchMentionables, queryString])

  const checkForSlashTriggerMatch = useBasicTypeaheadTriggerMatch('/', {
    minLength: 0,
  })

  const options = useMemo<MentionPopoverOption[]>(
    () =>
      [
        ...batchOptions,
        ...results.map((result) => new MentionTypeaheadOption(result)),
      ].slice(0, SUGGESTION_LIST_LENGTH_LIMIT),
    [batchOptions, results],
  )

  const onSelectOption = useCallback(
    (
      selectedOption: MentionPopoverOption,
      nodeToReplace: TextNode | null,
      closeMenu: () => void,
    ) => {
      if (selectedOption instanceof BatchContextTypeaheadOption) {
        editor.update(() => {
          if (nodeToReplace) {
            nodeToReplace.remove()
          }
          closeMenu()
        })

        if (!app) return
        const resolved = resolveBatchContext(app, selectedOption.source, {
          excludePatterns,
        })
        const noticeMessage = getBatchContextNoticeMessage(resolved)
        if (resolved.mentionables.length > 0) {
          onAddBatchMentionables?.(resolved.mentionables)
        }
        if (noticeMessage) {
          new Notice(noticeMessage)
        }
        return
      }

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
    [app, editor, excludePatterns, onAddBatchMentionables],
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
    <LexicalTypeaheadMenuPlugin<MentionPopoverOption>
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
