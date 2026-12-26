import { Check, CopyIcon, Eye, Loader2, Play, X } from 'lucide-react'
import { PropsWithChildren, useMemo, useState } from 'react'

import { useDarkModeContext } from '../../contexts/dark-mode-context'
import { FileLinkButton } from '../common/FileLinkButton'

import { ObsidianMarkdown } from './ObsidianMarkdown'
import { MemoizedSyntaxHighlighterWrapper } from './SyntaxHighlighterWrapper'

export default function MarkdownCodeComponent({
  onApply,
  onCancelApply,
  isApplying,
  applyCharsReceived,
  language,
  filename,
  children,
}: PropsWithChildren<{
  onApply: (blockToApply: string, filename?: string) => void
  onCancelApply?: () => void
  isApplying: boolean
  applyCharsReceived?: number
  language?: string
  filename?: string
}>) {
  const { isDarkMode } = useDarkModeContext()

  const [isPreviewMode, setIsPreviewMode] = useState(true)
  const [copied, setCopied] = useState(false)

  const wrapLines = useMemo(() => {
    return !language || ['markdown'].includes(language)
  }, [language])

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(String(children))
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch (err) {
      console.error('Failed to copy text: ', err)
    }
  }

  const renderApplyControls = () =>
    isApplying ? (
      <>
        <button
          className="clickable-icon smtcmp-code-block-header-button"
          disabled
          aria-disabled="true"
          aria-label="Applying"
        >
          <Loader2 className="spinner" size={14} aria-hidden="true" />
          <span className="smtcmp-code-block-header-button-label">
            {applyCharsReceived && applyCharsReceived > 0
              ? `Applying... (${applyCharsReceived.toLocaleString()} chars)`
              : 'Applying...'}
          </span>
        </button>
        <button
          className="clickable-icon smtcmp-code-block-header-button"
          onClick={onCancelApply}
          aria-label="Cancel apply"
        >
          <X size={12} aria-hidden="true" />
          <span className="smtcmp-code-block-header-button-label">Cancel</span>
        </button>
      </>
    ) : (
      <button
        className="clickable-icon smtcmp-code-block-header-button"
        onClick={() => {
          onApply(String(children), filename)
        }}
        aria-label="Apply"
      >
        <Play size={10} aria-hidden="true" />
        <span className="smtcmp-code-block-header-button-label">Apply</span>
      </button>
    )

  return (
    <div className="smtcmp-code-block">
      <div className="smtcmp-code-block-header">
        {filename && (
          <FileLinkButton
            path={filename}
            className="smtcmp-code-block-header-filename"
          >
            {filename}
          </FileLinkButton>
        )}
        <div className="smtcmp-code-block-header-button-container">
          <button
            className="clickable-icon smtcmp-code-block-header-button"
            onClick={() => {
              setIsPreviewMode(!isPreviewMode)
            }}
            aria-label={isPreviewMode ? 'View Raw Text' : 'View Formatted'}
          >
            <Eye size={12} aria-hidden="true" />
            <span className="smtcmp-code-block-header-button-label">
              {isPreviewMode ? 'View Raw Text' : 'View Formatted'}
            </span>
          </button>
          <button
            className="clickable-icon smtcmp-code-block-header-button"
            onClick={() => {
              handleCopy()
            }}
            aria-label={copied ? 'Copied' : 'Copy'}
          >
            {copied ? (
              <>
                <Check size={10} aria-hidden="true" />
                <span className="smtcmp-code-block-header-button-label">
                  Copied
                </span>
              </>
            ) : (
              <>
                <CopyIcon size={10} aria-hidden="true" />
                <span className="smtcmp-code-block-header-button-label">
                  Copy
                </span>
              </>
            )}
          </button>
          {renderApplyControls()}
        </div>
      </div>
      {isPreviewMode ? (
        <div className="smtcmp-code-block-obsidian-markdown">
          <ObsidianMarkdown content={String(children)} scale="sm" />
        </div>
      ) : (
        <MemoizedSyntaxHighlighterWrapper
          isDarkMode={isDarkMode}
          language={language}
          hasFilename={!!filename}
          wrapLines={wrapLines}
        >
          {String(children)}
        </MemoizedSyntaxHighlighterWrapper>
      )}
      <div className="smtcmp-code-block-footer">
        <div className="smtcmp-code-block-header-button-container">
          <button
            className="clickable-icon smtcmp-code-block-header-button"
            onClick={() => {
              handleCopy()
            }}
          >
            {copied ? (
              <>
                <Check size={10} />
                <span>Copied</span>
              </>
            ) : (
              <>
                <CopyIcon size={10} />
                <span>Copy</span>
              </>
            )}
          </button>
          {renderApplyControls()}
        </div>
      </div>
    </div>
  )
}
