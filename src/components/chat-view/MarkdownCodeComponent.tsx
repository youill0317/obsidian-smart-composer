import { Check, CopyIcon, Eye, Loader2, Play, X } from 'lucide-react'
import { Notice } from 'obsidian'
import {
  memo,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'

import { useApp } from '../../contexts/app-context'
import { resolveExistingApplyTargetFile } from '../../utils/chat/apply'
import { FileLinkButton } from '../common/FileLinkButton'

import { ApplyProgressContext } from './applyProgressStore'
import { ObsidianMarkdown } from './ObsidianMarkdown'
import { MemoizedSyntaxHighlighterWrapper } from './SyntaxHighlighterWrapper'

const noopSubscribe = () => () => {}
const getZeroSnapshot = () => 0

function ApplyProgressLabel({
  fallbackCharsReceived,
}: {
  fallbackCharsReceived?: number
}) {
  const store = useContext(ApplyProgressContext)
  const storeCharsReceived = useSyncExternalStore(
    store ? store.subscribe : noopSubscribe,
    store ? store.getSnapshot : getZeroSnapshot,
    getZeroSnapshot,
  )
  const charsReceived = store ? storeCharsReceived : fallbackCharsReceived

  return (
    <span className="smtcmp-code-block-header-button-label">
      {charsReceived && charsReceived > 0
        ? `Applying... (${charsReceived.toLocaleString()} chars)`
        : 'Applying...'}
    </span>
  )
}

function isMarkdownLanguage(language?: string): boolean {
  const normalized = language?.trim().toLowerCase()
  return !normalized || normalized === 'markdown' || normalized === 'md'
}

const MarkdownCodeComponent = memo(function MarkdownCodeComponent({
  blockId,
  onApply,
  onCancelApply,
  isApplying,
  applyCharsReceived,
  language,
  filename,
  isStreaming = false,
  children,
}: {
  blockId?: string
  onApply: (blockId: string, blockToApply: string, filename?: string) => void
  onCancelApply?: () => void
  isApplying: boolean
  applyCharsReceived?: number
  language?: string
  filename?: string
  isStreaming?: boolean
  children?: string
}) {
  const app = useApp()
  const [isPreviewMode, setIsPreviewMode] = useState(() =>
    isMarkdownLanguage(language),
  )
  const [copied, setCopied] = useState(false)
  const copyTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const isMountedRef = useRef(true)

  const wrapLines = useMemo(() => isMarkdownLanguage(language), [language])

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
      if (copyTimeoutRef.current !== null) {
        clearTimeout(copyTimeoutRef.current)
        copyTimeoutRef.current = null
      }
    }
  }, [])

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(String(children))
      if (!isMountedRef.current) {
        return
      }
      setCopied(true)
      if (copyTimeoutRef.current !== null) {
        clearTimeout(copyTimeoutRef.current)
      }
      copyTimeoutRef.current = setTimeout(() => {
        setCopied(false)
        copyTimeoutRef.current = null
      }, 2000)
    } catch (err) {
      console.error('Failed to copy text: ', err)
      new Notice('Failed to copy code block.')
    }
  }

  const renderCopyButton = () => (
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
          <span className="smtcmp-code-block-header-button-label">Copied</span>
        </>
      ) : (
        <>
          <CopyIcon size={10} aria-hidden="true" />
          <span className="smtcmp-code-block-header-button-label">Copy</span>
        </>
      )}
    </button>
  )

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
          <ApplyProgressLabel fallbackCharsReceived={applyCharsReceived} />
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
          onApply(blockId ?? '', String(children), filename)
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
              setIsPreviewMode((prev) => !prev)
            }}
            aria-label={isPreviewMode ? 'View Raw Text' : 'View Formatted'}
          >
            <Eye size={12} aria-hidden="true" />
            <span className="smtcmp-code-block-header-button-label">
              {isPreviewMode ? 'View Raw Text' : 'View Formatted'}
            </span>
          </button>
          {renderCopyButton()}
          {renderApplyControls()}
        </div>
      </div>
      {isPreviewMode ? (
        <div className="smtcmp-code-block-obsidian-markdown">
          <ObsidianMarkdown
            content={String(children)}
            scale="sm"
            sourcePath={resolveExistingApplyTargetFile(app, filename)?.path}
          />
        </div>
      ) : (
        <MemoizedSyntaxHighlighterWrapper
          language={language}
          hasFilename={!!filename}
          wrapLines={wrapLines}
          isStreaming={isStreaming}
        >
          {String(children)}
        </MemoizedSyntaxHighlighterWrapper>
      )}
      <div className="smtcmp-code-block-footer">
        <div className="smtcmp-code-block-header-button-container">
          {renderCopyButton()}
          {renderApplyControls()}
        </div>
      </div>
    </div>
  )
})

export default MarkdownCodeComponent
