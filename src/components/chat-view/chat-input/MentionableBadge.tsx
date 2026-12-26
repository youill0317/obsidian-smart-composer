import clsx from 'clsx'
import { PropsWithChildren, useCallback } from 'react'

import { useSettings } from '../../../contexts/settings-context'
import { Mentionable, MentionableCurrentFile } from '../../../types/mentionable'

import { ComposerBadge, ComposerBadgeVisibilityToggle } from './ComposerBadge'
import { getMentionableIcon } from './utils/get-metionable-icon'

function BadgeBase({
  children,
  onDelete,
  deleteAriaLabel,
  onClick,
  isFocused,
  visibilityToggle,
}: PropsWithChildren<{
  onDelete?: () => void
  deleteAriaLabel?: string
  onClick: () => void
  isFocused: boolean
  visibilityToggle?: ComposerBadgeVisibilityToggle
}>) {
  return (
    <ComposerBadge
      onClick={onClick}
      primaryAriaPressed={isFocused}
      isFocused={isFocused}
      visibilityToggle={visibilityToggle}
      onDelete={onDelete}
      deleteAriaLabel={deleteAriaLabel}
    >
      {children}
    </ComposerBadge>
  )
}

type StaticMentionable = Exclude<Mentionable, MentionableCurrentFile>

function getStaticMentionableBadgeText(mentionable: StaticMentionable): {
  label: string
  suffix?: string
} {
  switch (mentionable.type) {
    case 'file':
      return { label: mentionable.file.name }
    case 'folder':
      return { label: mentionable.folder.name }
    case 'vault':
      return { label: 'Vault' }
    case 'block':
      return {
        label: mentionable.file.name,
        suffix: ` (${mentionable.startLine}:${mentionable.endLine})`,
      }
    case 'url':
      return { label: mentionable.url }
    case 'image':
      return { label: mentionable.name }
    case 'tag':
      return { label: mentionable.tag }
    case 'pdf':
      return { label: mentionable.file.name }
  }
}

function StaticMentionableBadge({
  mentionable,
  onDelete,
  onClick,
  isFocused,
}: {
  mentionable: StaticMentionable
  onDelete?: () => void
  onClick: () => void
  isFocused: boolean
}) {
  const Icon = getMentionableIcon(mentionable)
  const { label, suffix } = getStaticMentionableBadgeText(mentionable)
  return (
    <BadgeBase
      onDelete={onDelete}
      deleteAriaLabel={`Remove ${label}${suffix ?? ''}`}
      onClick={onClick}
      isFocused={isFocused}
    >
      <span className="smtcmp-chat-user-input-file-badge-name">
        {Icon && (
          <Icon
            size={12}
            className="smtcmp-chat-user-input-file-badge-name-icon"
            aria-hidden="true"
          />
        )}
        <span>{label}</span>
      </span>
      {suffix && (
        <span className="smtcmp-chat-user-input-file-badge-name-suffix">
          {suffix}
        </span>
      )}
    </BadgeBase>
  )
}

function CurrentFileBadge({
  mentionable,
  onDelete,
  onClick,
  isFocused,
  hideCurrentFileToggle = false,
}: {
  mentionable: MentionableCurrentFile
  onDelete?: () => void
  onClick: () => void
  isFocused: boolean
  hideCurrentFileToggle?: boolean
}) {
  const { settings, setSettings } = useSettings()

  const handleCurrentFileToggle = useCallback(() => {
    setSettings((current) => ({
      ...current,
      chatOptions: {
        ...current.chatOptions,
        includeCurrentFileContent:
          !current.chatOptions.includeCurrentFileContent,
      },
    }))
  }, [setSettings])

  const Icon = getMentionableIcon(mentionable)
  const isExcluded =
    !hideCurrentFileToggle && !settings.chatOptions.includeCurrentFileContent
  return mentionable.file ? (
    <BadgeBase
      onDelete={onDelete}
      deleteAriaLabel={`Remove ${mentionable.file.name} (Current File)`}
      onClick={onClick}
      isFocused={isFocused}
      visibilityToggle={
        hideCurrentFileToggle
          ? undefined
          : {
              isVisible: settings.chatOptions.includeCurrentFileContent,
              onToggle: handleCurrentFileToggle,
              ariaLabel: `Include current file ${mentionable.file.name}`,
            }
      }
    >
      <span className="smtcmp-chat-user-input-file-badge-name">
        {Icon && (
          <Icon
            size={12}
            className="smtcmp-chat-user-input-file-badge-name-icon"
            aria-hidden="true"
          />
        )}
        <span className={clsx(isExcluded && 'smtcmp-excluded-content')}>
          {mentionable.file.name}
        </span>
      </span>
      {!hideCurrentFileToggle && (
        <span
          className={clsx(
            'smtcmp-chat-user-input-file-badge-name-suffix',
            isExcluded && 'smtcmp-excluded-content',
          )}
        >
          {' (Current File)'}
        </span>
      )}
    </BadgeBase>
  ) : null
}

export default function MentionableBadge({
  mentionable,
  onDelete,
  onClick,
  isFocused = false,
  readOnly = false,
  hideCurrentFileToggle = false,
}: {
  mentionable: Mentionable
  onDelete?: () => void
  onClick: () => void
  isFocused?: boolean
  readOnly?: boolean
  hideCurrentFileToggle?: boolean
}) {
  const effectiveOnDelete = readOnly ? undefined : onDelete
  if (mentionable.type === 'current-file') {
    return (
      <CurrentFileBadge
        mentionable={mentionable}
        onDelete={effectiveOnDelete}
        onClick={onClick}
        isFocused={isFocused}
        hideCurrentFileToggle={readOnly || hideCurrentFileToggle}
      />
    )
  }

  return (
    <StaticMentionableBadge
      mentionable={mentionable}
      onDelete={effectiveOnDelete}
      onClick={onClick}
      isFocused={isFocused}
    />
  )
}
