import * as Tooltip from '@radix-ui/react-tooltip'
import {
  ArrowBigUp,
  ChevronUp,
  Command,
  CornerDownLeftIcon,
} from 'lucide-react'
import { Platform } from 'obsidian'

import { ChatActionButton } from './ChatActionButton'

export function VaultChatButton({
  onClick,
  disabled = false,
}: {
  onClick: () => void
  disabled?: boolean
}) {
  const button = (
    <ChatActionButton
      onClick={onClick}
      disabled={disabled}
      icon={
        <>
          {Platform.isMacOS ? (
            <Command size={10} aria-hidden="true" />
          ) : (
            <ChevronUp size={12} aria-hidden="true" />
          )}
          {/* TODO: Replace with a custom icon */}
          <ArrowBigUp size={12} aria-hidden="true" />
          <CornerDownLeftIcon size={12} aria-hidden="true" />
        </>
      }
      label="Vault Chat"
    />
  )

  return (
    <>
      <Tooltip.Provider delayDuration={0}>
        <Tooltip.Root>
          <Tooltip.Trigger asChild>
            {disabled ? (
              <span className="smtcmp-chat-user-input-disabled-tooltip-trigger">
                {button}
              </span>
            ) : (
              button
            )}
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Content className="smtcmp-tooltip-content" sideOffset={5}>
              {disabled
                ? 'Type a message to search your vault'
                : 'Chat with your entire vault'}
            </Tooltip.Content>
          </Tooltip.Portal>
        </Tooltip.Root>
      </Tooltip.Provider>
    </>
  )
}
