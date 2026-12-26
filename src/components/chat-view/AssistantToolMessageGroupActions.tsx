import * as Tooltip from '@radix-ui/react-tooltip'
import {
  Check,
  CopyIcon,
  FilePlus,
  RotateCw,
  TextCursorInput,
} from 'lucide-react'
import { useMemo, useState } from 'react'

import { useApp } from '../../contexts/app-context'
import {
  AssistantToolMessageGroup,
  ChatAssistantMessage,
} from '../../types/chat'
import { ChatModel } from '../../types/chat-model.types'
import { ResponseUsage } from '../../types/llm/response'
import { formatAssistantContentToMarkdown } from '../../utils/chat/export-markdown'
import { formatMessageGroupToMarkdown } from '../../utils/chat/insert-and-create-note'
import { calculateMessageGroupCost } from '../../utils/llm/price-calculator'

import LLMResponseInfoPopover from './LLMResponseInfoPopover'
import { getToolMessageContent } from './ToolMessage'

function CopyButton({ messages }: { messages: AssistantToolMessageGroup }) {
  const app = useApp()
  const [copied, setCopied] = useState(false)

  const handleCopy = async () => {
    const formattedParts = await Promise.all(
      messages.map(async (message) => {
        switch (message.role) {
          case 'assistant':
            if (message.content === '') return null
            return await formatAssistantContentToMarkdown(message.content, {
              app,
              includeThinking: false,
            })
          case 'tool':
            return getToolMessageContent(message)
        }
      }),
    )
    const content = formattedParts.filter(Boolean).join('\n\n')
    await navigator.clipboard.writeText(content)
    setCopied(true)
    setTimeout(() => {
      setCopied(false)
    }, 1500)
  }

  return (
    <Tooltip.Provider delayDuration={0}>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>
          <button
            onClick={copied ? undefined : handleCopy}
            className="clickable-icon"
          >
            {copied ? <Check size={12} /> : <CopyIcon size={12} />}
          </button>
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content className="smtcmp-tooltip-content">
            Copy message
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  )
}

function LLMResponseInfoButton({
  messages,
}: {
  messages: AssistantToolMessageGroup
}) {
  const usage = useMemo<ResponseUsage | null>(() => {
    return messages.reduce((acc: ResponseUsage | null, message) => {
      if (message.role === 'assistant' && message.metadata?.usage) {
        if (!acc) {
          return message.metadata.usage
        }
        return {
          prompt_tokens:
            acc.prompt_tokens + message.metadata.usage.prompt_tokens,
          completion_tokens:
            acc.completion_tokens + message.metadata.usage.completion_tokens,
          total_tokens: acc.total_tokens + message.metadata.usage.total_tokens,
          cache_read_tokens:
            (acc.cache_read_tokens ?? 0) +
            (message.metadata.usage.cache_read_tokens ?? 0),
        }
      }
      return acc
    }, null)
  }, [messages])

  // TODO: Handle multiple models in the same message group
  const model = useMemo<ChatModel | undefined>(() => {
    const assistantMessageWithModel = messages.find(
      (message): message is ChatAssistantMessage =>
        message.role === 'assistant' && !!message.metadata?.model,
    )
    return assistantMessageWithModel?.metadata?.model
  }, [messages])

  const cost = useMemo(
    () =>
      calculateMessageGroupCost(
        messages.filter(
          (message): message is ChatAssistantMessage =>
            message.role === 'assistant',
        ),
      ),
    [messages],
  )

  return (
    <Tooltip.Provider delayDuration={0}>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>
          <div>
            <LLMResponseInfoPopover
              usage={usage}
              estimatedPrice={cost}
              model={model?.model ?? null}
            />
          </div>
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content className="smtcmp-tooltip-content">
            View details
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  )
}

function RegenerateButton({
  onRegenerate,
  disabled,
}: {
  onRegenerate?: () => void
  disabled?: boolean
}) {
  const isDisabled = Boolean(disabled) || !onRegenerate

  return (
    <Tooltip.Provider delayDuration={0}>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>
          <button
            type="button"
            onClick={isDisabled ? undefined : onRegenerate}
            disabled={isDisabled}
            className="clickable-icon"
            aria-label="Regenerate"
          >
            <RotateCw size={12} />
          </button>
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content className="smtcmp-tooltip-content">
            Regenerate
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  )
}

function InsertAtCursorButton({
  messages,
  onInsertAtCursor,
}: {
  messages: AssistantToolMessageGroup
  onInsertAtCursor?: (content: string) => boolean | Promise<boolean>
}) {
  const app = useApp()
  const [inserted, setInserted] = useState(false)

  const handleInsert = async () => {
    if (!onInsertAtCursor) return
    const content = await formatMessageGroupToMarkdown(messages, app)
    const didInsert = await onInsertAtCursor(content)
    if (didInsert) {
      setInserted(true)
      setTimeout(() => {
        setInserted(false)
      }, 1500)
    }
  }

  return (
    <Tooltip.Provider delayDuration={0}>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>
          <button
            type="button"
            onClick={inserted ? undefined : () => void handleInsert()}
            className="clickable-icon"
            aria-label={inserted ? 'Inserted at cursor' : 'Insert at cursor'}
          >
            {inserted ? <Check size={12} /> : <TextCursorInput size={12} />}
          </button>
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content className="smtcmp-tooltip-content">
            {inserted ? 'Inserted' : 'Insert at cursor'}
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  )
}

function CreateNoteButton({
  messages,
  onCreateNote,
}: {
  messages: AssistantToolMessageGroup
  onCreateNote?: (content: string) => boolean | Promise<boolean>
}) {
  const app = useApp()
  const [created, setCreated] = useState(false)

  const handleCreate = async () => {
    if (!onCreateNote) return
    const content = await formatMessageGroupToMarkdown(messages, app)
    const didCreate = await onCreateNote(content)
    if (didCreate) {
      setCreated(true)
      setTimeout(() => {
        setCreated(false)
      }, 1500)
    }
  }

  return (
    <Tooltip.Provider delayDuration={0}>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>
          <button
            type="button"
            onClick={created ? undefined : () => void handleCreate()}
            className="clickable-icon"
            aria-label={created ? 'Note created' : 'Create new note'}
          >
            {created ? <Check size={12} /> : <FilePlus size={12} />}
          </button>
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content className="smtcmp-tooltip-content">
            {created ? 'Note created' : 'Create new note'}
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  )
}

export default function AssistantToolMessageGroupActions({
  messages,
  onRegenerate,
  isRegenerateDisabled,
  onInsertAtCursor,
  onCreateNote,
}: {
  messages: AssistantToolMessageGroup
  onRegenerate?: () => void
  isRegenerateDisabled?: boolean
  onInsertAtCursor?: (content: string) => boolean | Promise<boolean>
  onCreateNote?: (content: string) => boolean | Promise<boolean>
}) {
  return (
    <div className="smtcmp-assistant-message-actions">
      <LLMResponseInfoButton messages={messages} />
      <RegenerateButton
        onRegenerate={onRegenerate}
        disabled={isRegenerateDisabled}
      />
      <CopyButton messages={messages} />
      <InsertAtCursorButton
        messages={messages}
        onInsertAtCursor={onInsertAtCursor}
      />
      <CreateNoteButton messages={messages} onCreateNote={onCreateNote} />
    </div>
  )
}
