import { memo } from 'react'

import { ObsidianCodeBlock } from './ObsidianMarkdown'

function SyntaxHighlighterWrapper({
  language,
  hasFilename,
  wrapLines,
  children,
}: {
  language: string | undefined
  hasFilename: boolean
  wrapLines: boolean
  children: string
}) {
  const className = [
    'smtcmp-code-block-raw',
    hasFilename ? 'smtcmp-code-block-raw-has-filename' : '',
    language === 'markdown' ? 'smtcmp-code-block-raw-markdown' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <ObsidianCodeBlock
      content={children}
      language={language}
      wrapLines={wrapLines}
      className={className}
    />
  )
}

export const MemoizedSyntaxHighlighterWrapper = memo(SyntaxHighlighterWrapper)
