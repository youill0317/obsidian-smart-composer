import { clsx } from 'clsx'
import { Pin } from 'lucide-react'
import { Platform } from 'obsidian'
import { PropsWithChildren, useCallback } from 'react'

import { useSettings } from '../../../contexts/settings-context'
import { Mentionable, MentionableCurrentFile } from '../../../types/mentionable'
import { getMentionableFullPath } from '../../../utils/chat/mentionable-path'

import {
  ComposerBadge,
  ComposerBadgeAction,
  ComposerBadgeVisibilityToggle,
} from './ComposerBadge'
import { getMentionableIcon } from './utils/get-metionable-icon'

function BadgeBase({
  children,
  onDelete,
  deleteAriaLabel,
  onClick,
  primaryTitle,
  primaryAriaLabel,
  isFocused,
  visibilityToggle,
  action,
}: PropsWithChildren<{
  onDelete?: () => void
  deleteAriaLabel?: string
  onClick: () => void
  primaryTitle?: string
  primaryAriaLabel?: string
  isFocused: boolean
  visibilityToggle?: ComposerBadgeVisibilityToggle
  action?: ComposerBadgeAction
}>) {
  return (
    <ComposerBadge
      onClick={onClick}
      primaryTitle={primaryTitle}
      primaryAriaLabel={primaryAriaLabel}
      primaryAriaPressed={isFocused}
      isFocused={isFocused}
      visibilityToggle={visibilityToggle}
      action={action}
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
  }
}

function StaticMentionableBadge({
  mentionable,
  disambiguator,
  onDelete,
  onClick,
  isFocused,
}: {
  mentionable: StaticMentionable
  disambiguator?: string
  onDelete?: () => void
  onClick: () => void
  isFocused: boolean
}) {
  const Icon = getMentionableIcon(mentionable)
  const { label, suffix } = getStaticMentionableBadgeText(mentionable)
  const primaryTitle = getMentionableFullPath(mentionable)
  const isDesktopOnlyUrl = mentionable.type === 'url' && !Platform.isDesktop
  const displaySuffix = isDesktopOnlyUrl ? ' (Desktop only)' : suffix
  return (
    <BadgeBase
      onDelete={onDelete}
      deleteAriaLabel={`Remove ${label}${suffix ?? ''}`}
      onClick={onClick}
      primaryTitle={primaryTitle}
      primaryAriaLabel={
        isDesktopOnlyUrl ? `${label} (Desktop only)` : undefined
      }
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
        {disambiguator && (
          <span className="smtcmp-chat-user-input-file-badge-name-prefix">
            {disambiguator}
          </span>
        )}
        <span
          className={isDesktopOnlyUrl ? 'smtcmp-excluded-content' : undefined}
        >
          {label}
        </span>
      </span>
      {displaySuffix && (
        <span
          className={clsx(
            'smtcmp-chat-user-input-file-badge-name-suffix',
            isDesktopOnlyUrl && 'smtcmp-excluded-content',
          )}
        >
          {displaySuffix}
        </span>
      )}
    </BadgeBase>
  )
}

function CurrentFileBadge({
  mentionable,
  disambiguator,
  onDelete,
  onPin,
  onClick,
  isFocused,
  hideCurrentFileToggle = false,
}: {
  mentionable: MentionableCurrentFile
  disambiguator?: string
  onDelete?: () => void
  onPin?: () => void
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
  const primaryTitle = getMentionableFullPath(mentionable)
  const isExcluded =
    !hideCurrentFileToggle && !settings.chatOptions.includeCurrentFileContent
  return mentionable.file ? (
    <BadgeBase
      onDelete={onDelete}
      deleteAriaLabel={`Remove ${mentionable.file.name} (Current File)`}
      onClick={onClick}
      primaryTitle={primaryTitle}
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
      action={
        hideCurrentFileToggle || !onPin
          ? undefined
          : {
              onClick: onPin,
              ariaLabel: `Pin ${mentionable.file.name}`,
              title: `Pin ${mentionable.file.name} to chat`,
              icon: <Pin size={12} aria-hidden="true" />,
              className: 'smtcmp-chat-user-input-file-badge-pin',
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
        {disambiguator && (
          <span
            className={clsx(
              'smtcmp-chat-user-input-file-badge-name-prefix',
              isExcluded && 'smtcmp-excluded-content',
            )}
          >
            {disambiguator}
          </span>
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
  disambiguator,
  onDelete,
  onPin,
  onClick,
  isFocused = false,
  readOnly = false,
  hideCurrentFileToggle = false,
}: {
  mentionable: Mentionable
  disambiguator?: string
  onDelete?: () => void
  onPin?: () => void
  onClick: () => void
  isFocused?: boolean
  readOnly?: boolean
  hideCurrentFileToggle?: boolean
}) {
  const effectiveOnDelete = readOnly ? undefined : onDelete
  const effectiveOnPin = readOnly ? undefined : onPin
  if (mentionable.type === 'current-file') {
    return (
      <CurrentFileBadge
        mentionable={mentionable}
        disambiguator={disambiguator}
        onDelete={effectiveOnDelete}
        onPin={effectiveOnPin}
        onClick={onClick}
        isFocused={isFocused}
        hideCurrentFileToggle={readOnly || hideCurrentFileToggle}
      />
    )
  }

  return (
    <StaticMentionableBadge
      mentionable={mentionable}
      disambiguator={disambiguator}
      onDelete={effectiveOnDelete}
      onClick={onClick}
      isFocused={isFocused}
    />
  )
}
