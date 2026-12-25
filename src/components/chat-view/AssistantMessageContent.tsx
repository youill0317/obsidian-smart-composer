import React, { useCallback, useMemo } from 'react'

import { ChatAssistantMessage, ChatMessage } from '../../types/chat'
import {
  ParsedTagContent,
  isReferenceBlock,
  parseTagContents,
} from '../../utils/chat/parse-tag-content'

import AssistantMessageReasoning from './AssistantMessageReasoning'
import MarkdownCodeComponent from './MarkdownCodeComponent'
import MarkdownReferenceBlock from './MarkdownReferenceBlock'
import { ObsidianMarkdown } from './ObsidianMarkdown'

export type ApplyBlockRequest = {
  blockId: string
  blockToApply: string
  filename?: string
  chatMessages: ChatMessage[]
}

export default function AssistantMessageContent({
  messageId,
  content,
  contextMessages,
  handleApply,
  onCancelApply,
  applyingBlockId,
  applyCharsReceived,
}: {
  messageId: string
  content: ChatAssistantMessage['content']
  contextMessages: ChatMessage[]
  handleApply: (request: ApplyBlockRequest) => void
  onCancelApply: () => void
  applyingBlockId: string | null
  applyCharsReceived?: number
}) {
  const onApply = useCallback(
    (blockId: string, blockToApply: string, filename?: string) => {
      handleApply({
        blockId,
        blockToApply,
        filename,
        chatMessages: contextMessages,
      })
    },
    [handleApply, contextMessages],
  )

  return (
    <AssistantTextRenderer
      messageId={messageId}
      onApply={onApply}
      onCancelApply={onCancelApply}
      applyingBlockId={applyingBlockId}
      applyCharsReceived={applyCharsReceived}
    >
      {content}
    </AssistantTextRenderer>
  )
}

const AssistantTextRenderer = React.memo(function AssistantTextRenderer({
  messageId,
  onApply,
  onCancelApply,
  applyingBlockId,
  applyCharsReceived,
  children,
}: {
  messageId: string
  onApply: (blockId: string, blockToApply: string, filename?: string) => void
  onCancelApply: () => void
  children: string
  applyingBlockId: string | null
  applyCharsReceived?: number
}) {
  const blocks: ParsedTagContent[] = useMemo(
    () => parseTagContents(children),
    [children],
  )

  return (
    <>
      {blocks.map((block, index) =>
        block.type === 'string' ? (
          <div key={index}>
            <ObsidianMarkdown content={block.content} scale="sm" />
          </div>
        ) : block.type === 'think' ? (
          <AssistantMessageReasoning key={index} reasoning={block.content} />
        ) : isReferenceBlock(block) ? (
          <MarkdownReferenceBlock
            key={index}
            filename={block.filename}
            startLine={block.startLine}
            endLine={block.endLine}
          />
        ) : (
          (() => {
            const blockId = `${messageId}:${index}`
            return (
              <MarkdownCodeComponent
                key={index}
                onApply={(blockToApply, filename) =>
                  onApply(blockId, blockToApply, filename)
                }
                onCancelApply={onCancelApply}
                isApplying={applyingBlockId === blockId}
                applyCharsReceived={
                  applyingBlockId === blockId ? applyCharsReceived : undefined
                }
                language={block.language}
                filename={block.filename}
              >
                {block.content}
              </MarkdownCodeComponent>
            )
          })()
        ),
      )}
    </>
  )
})
