import clsx from 'clsx'
import { PropsWithChildren, useCallback } from 'react'

import { useSettings } from '../../../contexts/settings-context'
import {
  Mentionable,
  MentionableBlock,
  MentionableCurrentFile,
  MentionableFile,
  MentionableFolder,
  MentionableImage,
  MentionableUrl,
  MentionableVault,
} from '../../../types/mentionable'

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

function FileBadge({
  mentionable,
  onDelete,
  onClick,
  isFocused,
}: {
  mentionable: MentionableFile
  onDelete?: () => void
  onClick: () => void
  isFocused: boolean
}) {
  const Icon = getMentionableIcon(mentionable)
  return (
    <BadgeBase
      onDelete={onDelete}
      deleteAriaLabel={`Remove ${mentionable.file.name}`}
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
        <span>{mentionable.file.name}</span>
      </span>
    </BadgeBase>
  )
}

function FolderBadge({
  mentionable,
  onDelete,
  onClick,
  isFocused,
}: {
  mentionable: MentionableFolder
  onDelete?: () => void
  onClick: () => void
  isFocused: boolean
}) {
  const Icon = getMentionableIcon(mentionable)
  return (
    <BadgeBase
      onDelete={onDelete}
      deleteAriaLabel={`Remove ${mentionable.folder.name}`}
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
        <span>{mentionable.folder.name}</span>
      </span>
    </BadgeBase>
  )
}

function VaultBadge({
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  mentionable,
  onDelete,
  onClick,
  isFocused,
}: {
  mentionable: MentionableVault
  onDelete?: () => void
  onClick: () => void
  isFocused: boolean
}) {
  const Icon = getMentionableIcon(mentionable)
  return (
    <BadgeBase
      onDelete={onDelete}
      deleteAriaLabel="Remove Vault"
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
        <span>Vault</span>
      </span>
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

function BlockBadge({
  mentionable,
  onDelete,
  onClick,
  isFocused,
}: {
  mentionable: MentionableBlock
  onDelete?: () => void
  onClick: () => void
  isFocused: boolean
}) {
  const Icon = getMentionableIcon(mentionable)
  return (
    <BadgeBase
      onDelete={onDelete}
      deleteAriaLabel={`Remove ${mentionable.file.name} (${mentionable.startLine}:${mentionable.endLine})`}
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
        <span>{mentionable.file.name}</span>
      </span>
      <span className="smtcmp-chat-user-input-file-badge-name-suffix">
        {` (${mentionable.startLine}:${mentionable.endLine})`}
      </span>
    </BadgeBase>
  )
}

function UrlBadge({
  mentionable,
  onDelete,
  onClick,
  isFocused,
}: {
  mentionable: MentionableUrl
  onDelete?: () => void
  onClick: () => void
  isFocused: boolean
}) {
  const Icon = getMentionableIcon(mentionable)
  return (
    <BadgeBase
      onDelete={onDelete}
      deleteAriaLabel={`Remove ${mentionable.url}`}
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
        <span>{mentionable.url}</span>
      </span>
    </BadgeBase>
  )
}

function ImageBadge({
  mentionable,
  onDelete,
  onClick,
  isFocused,
}: {
  mentionable: MentionableImage
  onDelete?: () => void
  onClick: () => void
  isFocused: boolean
}) {
  const Icon = getMentionableIcon(mentionable)
  return (
    <BadgeBase
      onDelete={onDelete}
      deleteAriaLabel={`Remove ${mentionable.name}`}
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
        <span>{mentionable.name}</span>
      </span>
    </BadgeBase>
  )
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
  switch (mentionable.type) {
    case 'file':
      return (
        <FileBadge
          mentionable={mentionable}
          onDelete={effectiveOnDelete}
          onClick={onClick}
          isFocused={isFocused}
        />
      )
    case 'folder':
      return (
        <FolderBadge
          mentionable={mentionable}
          onDelete={effectiveOnDelete}
          onClick={onClick}
          isFocused={isFocused}
        />
      )
    case 'vault':
      return (
        <VaultBadge
          mentionable={mentionable}
          onDelete={effectiveOnDelete}
          onClick={onClick}
          isFocused={isFocused}
        />
      )
    case 'current-file':
      return (
        <CurrentFileBadge
          mentionable={mentionable}
          onDelete={effectiveOnDelete}
          onClick={onClick}
          isFocused={isFocused}
          hideCurrentFileToggle={readOnly || hideCurrentFileToggle}
        />
      )
    case 'block':
      return (
        <BlockBadge
          mentionable={mentionable}
          onDelete={effectiveOnDelete}
          onClick={onClick}
          isFocused={isFocused}
        />
      )
    case 'url':
      return (
        <UrlBadge
          mentionable={mentionable}
          onDelete={effectiveOnDelete}
          onClick={onClick}
          isFocused={isFocused}
        />
      )
    case 'image':
      return (
        <ImageBadge
          mentionable={mentionable}
          onDelete={effectiveOnDelete}
          onClick={onClick}
          isFocused={isFocused}
        />
      )
  }
}
