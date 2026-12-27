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

const CLOSED_SMTCMP_BLOCK_SUFFIX_REGEX = /<\/smtcmp_block[ \t\r\n\f]*>$/i

export default function AssistantMessageContent({
  messageId,
  content,
  handleApply,
  onCancelApply,
  applyingBlockId,
  applyCharsReceived,
  isStreaming = false,
}: {
  messageId: string
  content: ChatAssistantMessage['content']
  handleApply: (request: ApplyBlockRequest) => void
  onCancelApply: () => void
  applyingBlockId: string | null
  applyCharsReceived?: number
  isStreaming?: boolean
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
      isStreaming={isStreaming}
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
  isStreaming = false,
  children,
}: {
  messageId: string
  onApply: (blockId: string, blockToApply: string, filename?: string) => void
  onCancelApply: () => void
  children: string
  applyingBlockId: string | null
  applyCharsReceived?: number
  isStreaming?: boolean
}) {
  const blocks: ParsedTagContent[] = useMemo(
    () => parseTagContents(children),
    [children],
  )
  const endsWithClosingTag = CLOSED_SMTCMP_BLOCK_SUFFIX_REGEX.test(children)
  const endsWithSelfClosingTag = children.endsWith('/>')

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
            const isLastBlock = index === blocks.length - 1
            const isLastBlockClosed =
              endsWithClosingTag ||
              (block.content === '' && endsWithSelfClosingTag)
            const isBlockStreaming =
              isStreaming && isLastBlock && !isLastBlockClosed
            return (
              <MarkdownCodeComponent
                key={index}
                blockId={blockId}
                onApply={onApply}
                onCancelApply={onCancelApply}
                isApplying={applyingBlockId === blockId}
                applyCharsReceived={
                  applyingBlockId === blockId ? applyCharsReceived : undefined
                }
                language={block.language}
                filename={block.filename}
                isStreaming={isBlockStreaming}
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
