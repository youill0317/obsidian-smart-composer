import { memo, useCallback, useMemo } from 'react'

import { ChatAssistantMessage } from '../../types/chat'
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
  messageId: string
  blockId: string
  blockToApply: string
  filename?: string
}

export default function AssistantMessageContent({
  messageId,
  content,
  handleApply,
  onCancelApply,
  applyingBlockId,
  applyCharsReceived,
}: {
  messageId: string
  content: ChatAssistantMessage['content']
  handleApply: (request: ApplyBlockRequest) => void
  onCancelApply: () => void
  applyingBlockId: string | null
  applyCharsReceived?: number
}) {
  const onApply = useCallback(
    (blockId: string, blockToApply: string, filename?: string) => {
      handleApply({
        messageId,
        blockId,
        blockToApply,
        filename,
      })
    },
    [handleApply, messageId],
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

const AssistantTextRenderer = memo(function AssistantTextRenderer({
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
