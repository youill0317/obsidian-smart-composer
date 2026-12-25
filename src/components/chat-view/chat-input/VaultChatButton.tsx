import * as Tooltip from '@radix-ui/react-tooltip'
import {
  ArrowBigUp,
  ChevronUp,
  Command,
  CornerDownLeftIcon,
} from 'lucide-react'
import { Platform } from 'obsidian'

import { ChatActionButton } from './ChatActionButton'

export function VaultChatButton({ onClick }: { onClick: () => void }) {
  return (
    <>
      <Tooltip.Provider delayDuration={0}>
        <Tooltip.Root>
          <Tooltip.Trigger asChild>
            <ChatActionButton
              onClick={onClick}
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
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Content className="smtcmp-tooltip-content" sideOffset={5}>
              Chat with your entire vault
            </Tooltip.Content>
          </Tooltip.Portal>
        </Tooltip.Root>
      </Tooltip.Provider>
    </>
  )
}
