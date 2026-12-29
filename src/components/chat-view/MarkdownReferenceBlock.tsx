import { Eye } from 'lucide-react'
import { PropsWithChildren, useEffect, useMemo, useState } from 'react'

import { useApp } from '../../contexts/app-context'
import { readTFileContent } from '../../utils/obsidian'
import { FileLinkButton } from '../common/FileLinkButton'

import { ObsidianMarkdown } from './ObsidianMarkdown'
import { MemoizedSyntaxHighlighterWrapper } from './SyntaxHighlighterWrapper'

type ReferenceBlockState =
  | { status: 'loading' }
  | { status: 'ready'; content: string }
  | { status: 'missing_file' }
  | { status: 'empty_range' }
  | { status: 'read_error' }

const FALLBACK_MESSAGES: Record<
  Exclude<ReferenceBlockState['status'], 'loading' | 'ready'>,
  string
> = {
  missing_file:
    'File not found at this path. It may have been moved, renamed, or deleted.',
  empty_range: 'Cited lines are no longer available in this note.',
  read_error: 'Unable to load cited lines from this note.',
}

function formatLineRange(startLine: number, endLine: number): string {
  return startLine === endLine
    ? `Line ${startLine}`
    : `Lines ${startLine}-${endLine}`
}

export default function MarkdownReferenceBlock({
  filename,
  startLine,
  endLine,
  language,
}: PropsWithChildren<{
  filename: string
  startLine: number
  endLine: number
  language?: string
}>) {
  const app = useApp()

  const [isPreviewMode, setIsPreviewMode] = useState(true)
  const [blockState, setBlockState] = useState<ReferenceBlockState>({
    status: 'loading',
  })

  const wrapLines = useMemo(() => {
    return !language || ['markdown'].includes(language)
  }, [language])

  const lineRangeLabel = useMemo(
    () => formatLineRange(startLine, endLine),
    [startLine, endLine],
  )

  useEffect(() => {
    if (!filename) {
      return
    }

    let isCancelled = false
    setBlockState({ status: 'loading' })

    async function fetchBlockContent() {
      try {
        const file = app.vault.getFileByPath(filename)
        if (!file) {
          if (!isCancelled) {
            setBlockState({ status: 'missing_file' })
          }
          return
        }
        const fileContent = await readTFileContent(file, app)
        if (isCancelled) {
          return
        }

        const lines = fileContent.split('\n')
        const startIndex = Math.max(0, startLine - 1)
        const endIndex = Math.max(startIndex, endLine)
        if (startIndex >= lines.length) {
          setBlockState({ status: 'empty_range' })
          return
        }

        const content = lines.slice(startIndex, endIndex).join('\n')
        if (content.length === 0) {
          setBlockState({ status: 'empty_range' })
          return
        }

        setBlockState({ status: 'ready', content })
      } catch {
        if (!isCancelled) {
          setBlockState({ status: 'read_error' })
        }
      }
    }

    void fetchBlockContent()

    return () => {
      isCancelled = true
    }
  }, [filename, startLine, endLine, app])

  if (!filename) {
    return null
  }

  return (
    <div className="smtcmp-code-block has-filename">
      <div className="smtcmp-code-block-header">
        <FileLinkButton
          path={filename}
          startLine={startLine}
          className="smtcmp-code-block-header-filename smtcmp-code-block-header-reference-link"
        >
          <span className="smtcmp-code-block-header-reference-path">
            {filename}
          </span>
          <span className="smtcmp-code-block-header-line-range">
            {lineRangeLabel}
          </span>
        </FileLinkButton>
        {blockState.status === 'ready' && (
          <div className="smtcmp-code-block-header-button-container">
            <button
              type="button"
              className="clickable-icon smtcmp-code-block-header-button"
              onClick={() => {
                setIsPreviewMode((prev) => !prev)
              }}
            >
              <Eye size={12} />
              {isPreviewMode ? 'View Raw Text' : 'View Formatted'}
            </button>
          </div>
        )}
      </div>
      {blockState.status === 'ready' ? (
        isPreviewMode ? (
          <div className="smtcmp-code-block-obsidian-markdown">
            <ObsidianMarkdown
              content={blockState.content}
              scale="sm"
              sourcePath={filename}
            />
          </div>
        ) : (
          <MemoizedSyntaxHighlighterWrapper
            language={language}
            hasFilename={!!filename}
            wrapLines={wrapLines}
          >
            {blockState.content}
          </MemoizedSyntaxHighlighterWrapper>
        )
      ) : blockState.status !== 'loading' ? (
        <div className="smtcmp-code-block-fallback">
          {FALLBACK_MESSAGES[blockState.status]}
        </div>
      ) : null}
    </div>
  )
}
