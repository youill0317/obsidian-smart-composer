import {
  AlertCircle,
  Check,
  Database,
  FileSearch,
  Paperclip,
  RotateCcw,
  Search,
  Settings,
  Sparkles,
  X,
} from 'lucide-react'
import { TFile } from 'obsidian'
import {
  FormEvent,
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react'

import { PROVIDER_TYPES_INFO } from '../../constants'
import { useApp } from '../../contexts/app-context'
import { usePlugin } from '../../contexts/plugin-context'
import { useRAG } from '../../contexts/rag-context'
import { useSettings } from '../../contexts/settings-context'
import {
  RAGErrorSummary,
  classifyRAGError,
  formatProviderDisplayName,
} from '../../core/rag/ragErrors'
import { SelectEmbedding } from '../../database/schema'
import { SmartComposerSettings } from '../../settings/schema/setting.types'
import DotLoader from '../common/DotLoader'

import { QueryProgressState } from './QueryProgress'
import { SimiliartySearchItem } from './SimilaritySearchResults'

export type VaultSearchResultChunk = Omit<SelectEmbedding, 'embedding'> & {
  similarity: number
}

export type VaultSearchPanelRef = {
  focusInput: () => void
}

export type VaultSearchPanelProps = {
  attachedFilePaths: ReadonlySet<string>
  onAttachFile: (filePath: string) => void
  onClose: () => void
}

type SearchMode = 'query' | 'related'

type LastSearchRequest =
  | { mode: 'query'; query: string }
  | { mode: 'related' }
  | { mode: 'related-index'; file: TFile }

function isMarkdownFile(file: TFile | null): file is TFile {
  if (!file) return false
  if (typeof file.extension === 'string') {
    return file.extension.toLowerCase() === 'md'
  }
  return file.path.toLowerCase().endsWith('.md')
}

function getConfiguredEmbeddingProviderDisplay(
  settings: SmartComposerSettings,
): string {
  const model = settings.embeddingModels?.find(
    (m) => m.id === settings.embeddingModelId,
  )
  const provider = model
    ? settings.providers?.find((p) => p.id === model.providerId)
    : undefined
  if (!provider) {
    return 'the configured embedding provider'
  }
  const providerLabel = PROVIDER_TYPES_INFO[provider.type]?.label
  return (
    formatProviderDisplayName({
      providerId: provider.id,
      providerLabel,
    }) ??
    providerLabel ??
    provider.id
  )
}

export const VaultSearchPanel = forwardRef<
  VaultSearchPanelRef,
  VaultSearchPanelProps
>(({ attachedFilePaths, onAttachFile, onClose }, ref) => {
  const app = useApp()
  const plugin = usePlugin()
  const { settings } = useSettings()
  const { getRAGEngine } = useRAG()

  const inputRef = useRef<HTMLInputElement>(null)
  const requestIdRef = useRef(0)

  const [query, setQuery] = useState('')
  const [activeMarkdownFile, setActiveMarkdownFile] = useState<TFile | null>(
    () => {
      const file = app.workspace.getActiveFile()
      return isMarkdownFile(file) ? file : null
    },
  )
  const [results, setResults] = useState<VaultSearchResultChunk[]>([])
  const [hasSearched, setHasSearched] = useState(false)
  const [lastMode, setLastMode] = useState<SearchMode | null>(null)
  const [lastRequest, setLastRequest] = useState<LastSearchRequest | null>(null)
  const [relatedSourceName, setRelatedSourceName] = useState<string | null>(
    null,
  )
  const [isSearching, setIsSearching] = useState(false)
  const [progress, setProgress] = useState<QueryProgressState>({
    type: 'idle',
  })
  const [error, setError] = useState<RAGErrorSummary | null>(null)
  const [infoMessage, setInfoMessage] = useState<string | null>(null)
  const [unindexedRelatedFile, setUnindexedRelatedFile] =
    useState<TFile | null>(null)

  const embeddingProviderDisplay =
    getConfiguredEmbeddingProviderDisplay(settings)

  useImperativeHandle(ref, () => ({
    focusInput: () => {
      inputRef.current?.focus()
    },
  }))

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  useEffect(() => {
    const syncActiveFile = () => {
      const file = app.workspace.getActiveFile()
      const nextFile = isMarkdownFile(file) ? file : null
      setActiveMarkdownFile(nextFile)
      setUnindexedRelatedFile((prev) =>
        prev && prev.path === nextFile?.path ? prev : null,
      )
    }

    syncActiveFile()
    app.workspace.on('active-leaf-change', syncActiveFile)
    app.workspace.on('file-open', syncActiveFile)
    return () => {
      app.workspace.off('active-leaf-change', syncActiveFile)
      app.workspace.off('file-open', syncActiveFile)
    }
  }, [app.workspace])

  // Invalidate any in-flight request when the panel unmounts/collapses.
  useEffect(() => {
    return () => {
      requestIdRef.current += 1
    }
  }, [])

  const runFreeTextSearch = useCallback(
    async (rawQuery: string) => {
      const trimmed = rawQuery.trim()
      if (!trimmed) return

      const requestId = ++requestIdRef.current
      setIsSearching(true)
      setError(null)
      setInfoMessage(null)
      setUnindexedRelatedFile(null)
      setLastMode('query')
      setLastRequest({ mode: 'query', query: trimmed })
      setRelatedSourceName(null)
      setProgress({ type: 'querying' })

      try {
        const ragEngine = await getRAGEngine()
        if (requestIdRef.current !== requestId) return

        const queryResults = await ragEngine.processQuery({
          query: trimmed,
          onQueryProgressChange: (nextProgress) => {
            if (requestIdRef.current === requestId) {
              setProgress(nextProgress)
            }
          },
        })
        if (requestIdRef.current !== requestId) return

        setResults(queryResults)
        setHasSearched(true)
        setProgress({ type: 'idle' })
      } catch (err) {
        if (requestIdRef.current !== requestId) return
        setError(
          classifyRAGError(err, {
            modelId: settings.embeddingModelId,
          }),
        )
        setProgress({ type: 'idle' })
      } finally {
        if (requestIdRef.current === requestId) {
          setIsSearching(false)
        }
      }
    },
    [getRAGEngine, settings.embeddingModelId],
  )

  const runRelatedNotesSearch = useCallback(async () => {
    const activeFile = app.workspace.getActiveFile()
    if (!isMarkdownFile(activeFile)) {
      setActiveMarkdownFile(null)
      setError(null)
      setUnindexedRelatedFile(null)
      setInfoMessage('Open a Markdown note to find related notes.')
      return
    }

    setActiveMarkdownFile(activeFile)
    const requestId = ++requestIdRef.current
    setIsSearching(true)
    setError(null)
    setInfoMessage(null)
    setUnindexedRelatedFile(null)
    setLastMode('related')
    setLastRequest({ mode: 'related' })
    setRelatedSourceName(activeFile.basename ?? activeFile.name)
    setProgress({ type: 'querying' })

    try {
      const ragEngine = await getRAGEngine()
      if (requestIdRef.current !== requestId) return

      const localResult = await ragEngine.findRelatedNotesLocally({
        filePath: activeFile.path,
      })
      if (requestIdRef.current !== requestId) return

      if (!localResult.indexed) {
        setResults([])
        setHasSearched(false)
        setUnindexedRelatedFile(activeFile)
        setProgress({ type: 'idle' })
        return
      }

      setResults(localResult.results)
      setHasSearched(true)
      setProgress({ type: 'idle' })
    } catch (err) {
      if (requestIdRef.current !== requestId) return
      setError(
        classifyRAGError(err, {
          modelId: settings.embeddingModelId,
        }),
      )
      setProgress({ type: 'idle' })
    } finally {
      if (requestIdRef.current === requestId) {
        setIsSearching(false)
      }
    }
  }, [app.workspace, getRAGEngine, settings.embeddingModelId])

  const runIndexAndFindRelatedNotes = useCallback(
    async (targetFile: TFile) => {
      const requestId = ++requestIdRef.current
      setIsSearching(true)
      setError(null)
      setInfoMessage(null)
      setUnindexedRelatedFile(null)
      setLastMode('related')
      setLastRequest({ mode: 'related-index', file: targetFile })
      setRelatedSourceName(targetFile.basename ?? targetFile.name)
      setProgress({ type: 'querying' })

      try {
        const ragEngine = await getRAGEngine()
        if (requestIdRef.current !== requestId) return

        await ragEngine.updateVaultIndex(
          {
            reindexAll: false,
            scope: { files: [targetFile.path], folders: [] },
          },
          (nextProgress) => {
            if (requestIdRef.current === requestId) {
              setProgress(nextProgress)
            }
          },
        )
        if (requestIdRef.current !== requestId) return

        setProgress({ type: 'querying' })
        const localResult = await ragEngine.findRelatedNotesLocally({
          filePath: targetFile.path,
        })
        if (requestIdRef.current !== requestId) return

        if (!localResult.indexed) {
          setResults([])
          setHasSearched(false)
          setInfoMessage(
            `"${targetFile.name}" could not be indexed. The saved file may be empty or excluded by RAG settings.`,
          )
          setProgress({ type: 'idle' })
          return
        }

        setResults(localResult.results)
        setHasSearched(true)
        setProgress({ type: 'idle' })
      } catch (err) {
        if (requestIdRef.current !== requestId) return
        setError(
          classifyRAGError(err, {
            modelId: settings.embeddingModelId,
          }),
        )
        setProgress({ type: 'idle' })
      } finally {
        if (requestIdRef.current === requestId) {
          setIsSearching(false)
        }
      }
    },
    [getRAGEngine, settings.embeddingModelId],
  )

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void runFreeTextSearch(query)
  }

  const handleRetry = () => {
    if (!lastRequest) return
    if (lastRequest.mode === 'query') {
      void runFreeTextSearch(lastRequest.query)
    } else if (lastRequest.mode === 'related-index') {
      void runIndexAndFindRelatedNotes(lastRequest.file)
    } else {
      void runRelatedNotesSearch()
    }
  }

  return (
    <section
      className="smtcmp-vault-search-panel"
      aria-label="Vault semantic search"
    >
      <div className="smtcmp-vault-search-header">
        <span className="smtcmp-vault-search-title">
          <FileSearch size={14} />
          <span>Semantic Search</span>
        </span>
        <button
          type="button"
          className="clickable-icon smtcmp-vault-search-close"
          onClick={onClose}
          aria-label="Close semantic search"
        >
          <X size={14} />
        </button>
      </div>

      <form className="smtcmp-vault-search-form" onSubmit={handleSubmit}>
        <input
          ref={inputRef}
          type="search"
          className="smtcmp-vault-search-input"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search vault by meaning..."
          aria-label="Semantic search query"
        />
        <button
          type="submit"
          className="smtcmp-vault-search-submit"
          disabled={query.trim().length === 0}
          aria-label="Run semantic search"
        >
          <Search size={14} />
        </button>
      </form>

      <div className="smtcmp-vault-search-actions">
        <button
          type="button"
          className="smtcmp-vault-search-related-btn"
          onClick={() => {
            void runRelatedNotesSearch()
          }}
          disabled={!activeMarkdownFile}
          title={
            activeMarkdownFile
              ? `Find notes related to ${activeMarkdownFile.name} from the local index`
              : 'Open a Markdown note to find related notes'
          }
        >
          <Sparkles size={13} />
          <span>Related to active note</span>
        </button>
        {!activeMarkdownFile && (
          <span className="smtcmp-vault-search-hint">
            No active Markdown note
          </span>
        )}
      </div>

      {isSearching && (
        <div
          className="smtcmp-vault-search-status"
          role="status"
          aria-live="polite"
        >
          {progress.type === 'indexing' ? (
            <>
              <span>
                {`Indexing ${progress.indexProgress.totalFiles} ${progress.indexProgress.totalFiles === 1 ? 'file' : 'files'} (${progress.indexProgress.completedChunks}/${progress.indexProgress.totalChunks} chunks)`}
                <DotLoader />
              </span>
              {progress.indexProgress.waitingForRateLimit && (
                <span className="smtcmp-vault-search-status-detail">
                  Waiting for rate limit to reset...
                </span>
              )}
            </>
          ) : (
            <span>
              Searching vault
              <DotLoader />
            </span>
          )}
        </div>
      )}

      {unindexedRelatedFile && !isSearching && !error && (
        <div className="smtcmp-vault-search-notice" role="status">
          <div className="smtcmp-vault-search-notice-header">
            <Database size={14} />
            <span>
              {`"${unindexedRelatedFile.name}" is not in the local index yet.`}
            </span>
          </div>
          <p className="smtcmp-vault-search-notice-message">
            {`No note text was sent. Indexing this note will send its saved contents (not unsaved edits) to ${embeddingProviderDisplay} to generate embeddings.`}
          </p>
          <div className="smtcmp-vault-search-notice-actions">
            <button
              type="button"
              className="mod-cta smtcmp-vault-search-notice-btn"
              onClick={() => {
                void runIndexAndFindRelatedNotes(unindexedRelatedFile)
              }}
            >
              <span>Index saved note &amp; search</span>
            </button>
            <button
              type="button"
              className="smtcmp-vault-search-notice-btn"
              onClick={() => plugin.openSettings('rag')}
            >
              <Settings size={13} />
              <span>Open RAG Settings</span>
            </button>
          </div>
        </div>
      )}

      {infoMessage && !isSearching && (
        <div className="smtcmp-vault-search-info">{infoMessage}</div>
      )}

      {error && !isSearching && (
        <div className="smtcmp-vault-search-error" role="alert">
          <div className="smtcmp-vault-search-error-header">
            <AlertCircle size={14} />
            <span>{error.title}</span>
          </div>
          <p className="smtcmp-vault-search-error-message">{error.message}</p>
          <div className="smtcmp-vault-search-error-actions">
            {error.canOpenSettings && (
              <button
                type="button"
                className="mod-cta smtcmp-vault-search-error-btn"
                onClick={() => plugin.openSettings('rag')}
              >
                <Settings size={13} />
                <span>Open RAG Settings</span>
              </button>
            )}
            {error.canRetry && lastRequest && (
              <button
                type="button"
                className="smtcmp-vault-search-error-btn"
                onClick={handleRetry}
              >
                <RotateCcw size={13} />
                <span>Retry</span>
              </button>
            )}
          </div>
        </div>
      )}

      {hasSearched && !isSearching && !error && (
        <div className="smtcmp-vault-search-results-section">
          <div className="smtcmp-vault-search-results-meta">
            {lastMode === 'related' && relatedSourceName
              ? `Related to ${relatedSourceName} (${results.length}) · Local index`
              : `${results.length} ${results.length === 1 ? 'result' : 'results'}`}
          </div>
          {results.length === 0 ? (
            <div className="smtcmp-vault-search-empty">
              {lastMode === 'related'
                ? 'No related notes found.'
                : 'No matching notes found.'}
            </div>
          ) : (
            <div className="smtcmp-similarity-search-results smtcmp-vault-search-results">
              {results.map((chunk) => {
                const isAttached = attachedFilePaths.has(chunk.path)
                return (
                  <div
                    key={`${chunk.id}-${chunk.path}-${chunk.metadata.startLine}`}
                    className="smtcmp-vault-search-result-row"
                  >
                    <SimiliartySearchItem chunk={chunk} />
                    <button
                      type="button"
                      className={[
                        'clickable-icon',
                        'smtcmp-vault-search-attach-btn',
                        isAttached ? 'is-attached' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      onClick={() => onAttachFile(chunk.path)}
                      aria-label={
                        isAttached
                          ? `Attached ${chunk.path}`
                          : `Attach ${chunk.path} to chat`
                      }
                      title={
                        isAttached
                          ? 'Already attached to chat'
                          : 'Attach note to chat context'
                      }
                    >
                      {isAttached ? (
                        <Check size={14} />
                      ) : (
                        <Paperclip size={14} />
                      )}
                    </button>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}
    </section>
  )
})

VaultSearchPanel.displayName = 'VaultSearchPanel'
