import { clsx } from 'clsx'
import debounce from 'lodash.debounce'
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  MessageSquarePlus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react'
import { TFile, TFolder } from 'obsidian'
import React, {
  FormEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react'

import { CHAT_VIEW_TYPE } from '../../constants'
import { useApp } from '../../contexts/app-context'
import { useChatView } from '../../contexts/chat-view-context'
import { usePlugin } from '../../contexts/plugin-context'
import { useRAG } from '../../contexts/rag-context'
import { useSettings } from '../../contexts/settings-context'
import { VaultIndexStatus } from '../../core/rag/ragEngine'
import { RAGErrorSummary, classifyRAGError } from '../../core/rag/ragErrors'
import { EmbeddingSearchResult } from '../../database/modules/vector/VectorStore'
import { openMarkdownFile } from '../../utils/obsidian'

import {
  DiscoveryPanelMode,
  DiscoveryPanelState,
  ScopeOption,
  buildSearchScope,
  buildWikiLink,
  formatSimilarityPercent,
  getNoteTitle,
  getRelativeFolder,
  loadDiscoveryPanelState,
  saveDiscoveryPanelState,
  truncateSnippet,
} from './discoveryPanelUtils'
import { IndexProgress } from './QueryProgress'

const ACTIVE_FILE_DEBOUNCE_MS = 250

export type DiscoveryResultItemProps = {
  result: EmbeddingSearchResult
  activeFilePath?: string | null
  onOpen: (result: EmbeddingSearchResult) => void
  onHover?: (
    event: React.MouseEvent<HTMLElement>,
    result: EmbeddingSearchResult,
  ) => void
  onAddToChat: (result: EmbeddingSearchResult) => void
}

export function DiscoveryResultItem({
  result,
  onOpen,
  onHover,
  onAddToChat,
}: DiscoveryResultItemProps) {
  const title = getNoteTitle(result.path)
  const folder = getRelativeFolder(result.path)
  const similarityLabel = formatSimilarityPercent(result.similarity)
  const lineRange = `L${result.metadata.startLine}–${result.metadata.endLine}`
  const snippet = truncateSnippet(result.content, 160)

  const handleDragStart = (event: React.DragEvent<HTMLLIElement>) => {
    const wikilink = buildWikiLink(result.path)
    event.dataTransfer.setData('text/plain', wikilink)
    event.dataTransfer.effectAllowed = 'copy'
  }

  return (
    <li
      className="smtcmp-discovery-result-item"
      draggable
      onDragStart={handleDragStart}
      onMouseEnter={(event) => onHover?.(event, result)}
    >
      <button
        type="button"
        className="smtcmp-file-link-button smtcmp-discovery-result-main"
        onClick={() => onOpen(result)}
        title={`${result.path} (${lineRange})`}
      >
        <div className="smtcmp-discovery-result-top">
          <span className="smtcmp-discovery-result-title">{title}</span>
          <span className="smtcmp-discovery-result-score">
            {similarityLabel}
          </span>
        </div>
        <div className="smtcmp-discovery-result-meta">
          {folder && (
            <span className="smtcmp-discovery-result-path">{folder}</span>
          )}
          <span className="smtcmp-discovery-result-lines">{lineRange}</span>
        </div>
        {snippet && (
          <p className="smtcmp-discovery-result-snippet">{snippet}</p>
        )}
      </button>
      <button
        type="button"
        className="clickable-icon smtcmp-discovery-add-btn"
        aria-label={`Add ${title} to chat`}
        title="Add to Chat"
        onClick={() => onAddToChat(result)}
      >
        <MessageSquarePlus size={14} aria-hidden="true" />
      </button>
    </li>
  )
}

export type RelatedNotesPanelProps = {
  onAddResultToChat: (result: EmbeddingSearchResult) => void
  initialState?: DiscoveryPanelState
}

export function RelatedNotesPanel({
  onAddResultToChat,
  initialState,
}: RelatedNotesPanelProps) {
  const app = useApp()
  const chatView = useChatView()
  const plugin = usePlugin()
  const { settings } = useSettings()
  const { getRAGEngine } = useRAG()
  const panelId = useId()

  const [panelState, setPanelState] = useState<DiscoveryPanelState>(
    () => initialState ?? loadDiscoveryPanelState(),
  )
  const { isExpanded, mode } = panelState

  const [showFilters, setShowFilters] = useState(false)
  const [scopeOption, setScopeOption] = useState<ScopeOption | null>(null)
  const [minSimilarity, setMinSimilarity] = useState<number>(
    settings.ragOptions.minSimilarity,
  )
  const [limit, setLimit] = useState<number>(settings.ragOptions.limit)

  const [activeFilePath, setActiveFilePath] = useState<string | null>(null)
  const [relatedResults, setRelatedResults] = useState<EmbeddingSearchResult[]>(
    [],
  )
  const [relatedStatus, setRelatedStatus] = useState<
    | 'idle'
    | 'no-active-file'
    | 'indexed'
    | 'stale'
    | 'unindexed'
    | 'empty-index'
    | 'unconfigured'
  >('idle')
  const [isRelatedLoading, setIsRelatedLoading] = useState(false)

  const [lookupQuery, setLookupQuery] = useState('')
  const [submittedLookupQuery, setSubmittedLookupQuery] = useState('')
  const [lookupResults, setLookupResults] = useState<EmbeddingSearchResult[]>(
    [],
  )
  const [lookupIndexStatus, setLookupIndexStatus] =
    useState<VaultIndexStatus | null>(null)
  const [lookupState, setLookupState] = useState<
    'idle' | 'ok' | 'empty-index' | 'unconfigured'
  >('idle')
  const [isLookupLoading, setIsLookupLoading] = useState(false)

  const [errorSummary, setErrorSummary] = useState<RAGErrorSummary | null>(null)
  const [isUpdatingIndex, setIsUpdatingIndex] = useState(false)
  const [indexProgress, setIndexProgress] = useState<IndexProgress | null>(null)

  const relatedRequestIdRef = useRef(0)
  const lookupRequestIdRef = useRef(0)

  const searchScope = useMemo(
    () => buildSearchScope(scopeOption),
    [scopeOption],
  )

  const hasCustomFilters =
    scopeOption !== null ||
    minSimilarity !== settings.ragOptions.minSimilarity ||
    limit !== settings.ragOptions.limit

  const updatePanelState = useCallback(
    (updater: (prev: DiscoveryPanelState) => DiscoveryPanelState) => {
      setPanelState((prev) => {
        const next = updater(prev)
        saveDiscoveryPanelState(next)
        return next
      })
    },
    [],
  )

  const handleToggleExpand = () => {
    updatePanelState((prev) => ({ ...prev, isExpanded: !prev.isExpanded }))
  }

  const handleSelectMode = (nextMode: DiscoveryPanelMode) => {
    setErrorSummary(null)
    updatePanelState((prev) => ({
      ...prev,
      isExpanded: true,
      mode: nextMode,
    }))
  }

  const vaultScopeOptions = useMemo(() => {
    if (!showFilters) {
      return { folders: [] as string[], files: [] as string[] }
    }
    const folders: string[] = []
    const files: string[] = []
    const allFiles = app.vault.getAllLoadedFiles?.() ?? []
    for (const item of allFiles) {
      if (item instanceof TFolder && item.path) {
        folders.push(item.path)
      } else if (item instanceof TFile && item.extension === 'md') {
        files.push(item.path)
      }
    }
    folders.sort((a, b) => a.localeCompare(b))
    files.sort((a, b) => a.localeCompare(b))
    return { folders, files }
  }, [app.vault, showFilters])

  const refreshRelatedNotes = useCallback(
    async (fileOverride?: TFile | null) => {
      const targetFile =
        fileOverride !== undefined
          ? fileOverride
          : app.workspace.getActiveFile()
      const requestId = ++relatedRequestIdRef.current

      if (!targetFile || targetFile.extension !== 'md') {
        setActiveFilePath(null)
        setRelatedResults([])
        setRelatedStatus('no-active-file')
        setIsRelatedLoading(false)
        setErrorSummary(null)
        return
      }

      setActiveFilePath(targetFile.path)
      setIsRelatedLoading(true)
      setErrorSummary(null)

      try {
        const ragEngine = await getRAGEngine()
        const response = await ragEngine.findRelatedNotes({
          filePath: targetFile.path,
          minSimilarity,
          limit,
          scope: searchScope,
        })
        if (relatedRequestIdRef.current !== requestId) return
        setRelatedResults(response.results)
        setRelatedStatus(response.status)
      } catch (error) {
        if (relatedRequestIdRef.current !== requestId) return
        setErrorSummary(
          classifyRAGError(error, { modelId: settings.embeddingModelId }),
        )
      } finally {
        if (relatedRequestIdRef.current === requestId) {
          setIsRelatedLoading(false)
        }
      }
    },
    [
      app.workspace,
      getRAGEngine,
      limit,
      minSimilarity,
      searchScope,
      settings.embeddingModelId,
    ],
  )

  const refreshLookupIndexStatus = useCallback(async () => {
    try {
      const ragEngine = await getRAGEngine()
      const status = await ragEngine.getIndexStatus(searchScope)
      setLookupIndexStatus(status)
    } catch {
      // Ignore passive status check errors
    }
  }, [getRAGEngine, searchScope])

  const runLookupSearch = useCallback(
    async (queryText: string) => {
      const trimmed = queryText.trim()
      if (!trimmed) {
        setLookupResults([])
        setSubmittedLookupQuery('')
        setLookupState('idle')
        setErrorSummary(null)
        return
      }

      const requestId = ++lookupRequestIdRef.current
      setSubmittedLookupQuery(trimmed)
      setIsLookupLoading(true)
      setErrorSummary(null)

      try {
        const ragEngine = await getRAGEngine()
        const response = await ragEngine.searchVaultReadOnly({
          query: trimmed,
          scope: searchScope,
          minSimilarity,
          limit,
        })
        if (lookupRequestIdRef.current !== requestId) return
        setLookupResults(response.results)
        setLookupIndexStatus(response.indexStatus)
        setLookupState(response.status)
      } catch (error) {
        if (lookupRequestIdRef.current !== requestId) return
        setErrorSummary(
          classifyRAGError(error, { modelId: settings.embeddingModelId }),
        )
      } finally {
        if (lookupRequestIdRef.current === requestId) {
          setIsLookupLoading(false)
        }
      }
    },
    [
      getRAGEngine,
      limit,
      minSimilarity,
      searchScope,
      settings.embeddingModelId,
    ],
  )

  // Only subscribe to workspace active-note events while expanded in Related Notes mode.
  useEffect(() => {
    if (!isExpanded || mode !== 'related') {
      return
    }

    void refreshRelatedNotes()

    const debouncedRefresh = debounce((file?: TFile | null) => {
      void refreshRelatedNotes(file)
    }, ACTIVE_FILE_DEBOUNCE_MS)

    const onActiveLeafChange = () => {
      debouncedRefresh(app.workspace.getActiveFile())
    }
    const onFileOpen = (file: TFile | null) => {
      debouncedRefresh(file)
    }

    app.workspace.on('active-leaf-change', onActiveLeafChange)
    app.workspace.on('file-open', onFileOpen)

    return () => {
      debouncedRefresh.cancel()
      app.workspace.off('active-leaf-change', onActiveLeafChange)
      app.workspace.off('file-open', onFileOpen)
    }
  }, [app.workspace, isExpanded, mode, refreshRelatedNotes])

  // Check index freshness when expanded in Lookup mode.
  useEffect(() => {
    if (!isExpanded || mode !== 'lookup') {
      return
    }
    void refreshLookupIndexStatus()
  }, [isExpanded, mode, refreshLookupIndexStatus])

  const handleLookupSubmit = (event: FormEvent) => {
    event.preventDefault()
    void runLookupSearch(lookupQuery)
  }

  const handleUpdateIndex = async () => {
    if (isUpdatingIndex) return
    setIsUpdatingIndex(true)
    setIndexProgress(null)
    setErrorSummary(null)

    try {
      const { error } = await plugin.runVaultIndex({
        reindexAll: false,
        showNotice: false,
        onProgress: (progress) => {
          setIndexProgress(progress)
        },
      })
      if (error) {
        setErrorSummary(error)
        return
      }
      if (mode === 'related') {
        await refreshRelatedNotes()
      } else {
        await refreshLookupIndexStatus()
        if (submittedLookupQuery) {
          await runLookupSearch(submittedLookupQuery)
        }
      }
    } finally {
      setIsUpdatingIndex(false)
      setIndexProgress(null)
    }
  }

  const handleOpenResult = useCallback(
    (result: EmbeddingSearchResult) => {
      openMarkdownFile(app, result.path, result.metadata.startLine)
    },
    [app],
  )

  const handleHoverResult = useCallback(
    (event: React.MouseEvent<HTMLElement>, result: EmbeddingSearchResult) => {
      app.workspace.trigger('hover-link', {
        event: event.nativeEvent,
        source: CHAT_VIEW_TYPE,
        hoverParent: chatView,
        targetEl: event.currentTarget,
        linktext: result.path,
        sourcePath: activeFilePath ?? '',
      })
    },
    [activeFilePath, app.workspace, chatView],
  )

  const handleScopeSelectChange = (value: string) => {
    if (!value) {
      setScopeOption(null)
      return
    }
    const colonIndex = value.indexOf(':')
    if (colonIndex === -1) {
      setScopeOption(null)
      return
    }
    const type = value.slice(0, colonIndex)
    const targetPath = value.slice(colonIndex + 1)
    if (type === 'folder' || type === 'file') {
      setScopeOption({ type, path: targetPath })
    }
  }

  const handleResetFilters = () => {
    setScopeOption(null)
    setMinSimilarity(settings.ragOptions.minSimilarity)
    setLimit(settings.ragOptions.limit)
  }

  const staleOrUnindexedCount =
    (lookupIndexStatus?.staleCount ?? 0) +
    (lookupIndexStatus?.unindexedCount ?? 0)

  const statusBannerMessage = useMemo(() => {
    if (mode === 'related') {
      if (relatedStatus === 'empty-index') {
        return 'Vault index is empty.'
      }
      if (relatedStatus === 'unindexed') {
        return 'Active note is not indexed.'
      }
      if (relatedStatus === 'stale') {
        return 'Active note modified since last index.'
      }
      if (relatedStatus === 'unconfigured') {
        return 'No embedding model configured.'
      }
      return null
    }

    if (
      lookupState === 'empty-index' ||
      (lookupIndexStatus && lookupIndexStatus.indexedChunkCount === 0)
    ) {
      return 'Vault index is empty.'
    }
    if (lookupState === 'unconfigured') {
      return 'No embedding model configured.'
    }
    if (staleOrUnindexedCount > 0) {
      return `${staleOrUnindexedCount} ${staleOrUnindexedCount === 1 ? 'note' : 'notes'} not up to date in index.`
    }
    return null
  }, [
    lookupIndexStatus,
    lookupState,
    mode,
    relatedStatus,
    staleOrUnindexedCount,
  ])

  const activeResults = mode === 'related' ? relatedResults : lookupResults
  const isLoading = mode === 'related' ? isRelatedLoading : isLookupLoading
  const showUnconfiguredAction =
    (mode === 'related' && relatedStatus === 'unconfigured') ||
    (mode === 'lookup' && lookupState === 'unconfigured')

  return (
    <section
      className={clsx(
        'smtcmp-discovery-panel',
        isExpanded && 'smtcmp-discovery-panel--expanded',
      )}
      aria-label="Related notes and semantic search"
    >
      <div className="smtcmp-discovery-bar">
        <button
          type="button"
          className="smtcmp-disclosure-trigger smtcmp-discovery-toggle"
          aria-expanded={isExpanded}
          aria-controls={panelId}
          onClick={handleToggleExpand}
        >
          <span className="smtcmp-disclosure-chevron" aria-hidden="true">
            {isExpanded ? (
              <ChevronDown size={14} aria-hidden="true" />
            ) : (
              <ChevronRight size={14} aria-hidden="true" />
            )}
          </span>
          <Sparkles size={14} aria-hidden="true" />
          <span className="smtcmp-discovery-toggle-label">
            {mode === 'related' ? 'Related Notes' : 'Semantic Lookup'}
          </span>
          {!isExpanded && (
            <span className="smtcmp-discovery-toggle-hint">Vault</span>
          )}
        </button>

        {isExpanded && (
          <div className="smtcmp-discovery-bar-actions">
            <div
              className="smtcmp-discovery-mode-tabs"
              role="tablist"
              aria-label="Discovery mode"
            >
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'related'}
                className={clsx(
                  'smtcmp-discovery-mode-tab',
                  mode === 'related' && 'is-active',
                )}
                onClick={() => handleSelectMode('related')}
              >
                Related
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'lookup'}
                className={clsx(
                  'smtcmp-discovery-mode-tab',
                  mode === 'lookup' && 'is-active',
                )}
                onClick={() => handleSelectMode('lookup')}
              >
                Lookup
              </button>
            </div>
            <button
              type="button"
              className={clsx(
                'clickable-icon smtcmp-discovery-icon-btn',
                (showFilters || hasCustomFilters) && 'is-active',
              )}
              aria-label="Search filters"
              aria-pressed={showFilters}
              title="Filters"
              onClick={() => setShowFilters((prev) => !prev)}
            >
              <SlidersHorizontal size={14} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>

      {isExpanded && (
        <div id={panelId} className="smtcmp-discovery-body">
          {mode === 'lookup' && (
            <form
              className="smtcmp-discovery-search-form"
              onSubmit={handleLookupSubmit}
            >
              <div className="smtcmp-discovery-search-input-wrap">
                <Search
                  size={14}
                  className="smtcmp-discovery-search-icon"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  className="smtcmp-discovery-search-input"
                  placeholder="Search vault by meaning..."
                  aria-label="Semantic search query"
                  value={lookupQuery}
                  onChange={(event) => setLookupQuery(event.target.value)}
                />
                {lookupQuery && (
                  <button
                    type="button"
                    className="clickable-icon smtcmp-discovery-clear-btn"
                    aria-label="Clear search"
                    onClick={() => {
                      setLookupQuery('')
                      setSubmittedLookupQuery('')
                      setLookupResults([])
                      setLookupState('idle')
                    }}
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                )}
              </div>
              <button
                type="submit"
                className="smtcmp-discovery-search-submit"
                disabled={isLookupLoading || !lookupQuery.trim()}
              >
                Search
              </button>
            </form>
          )}

          {mode === 'related' && activeFilePath && (
            <div className="smtcmp-discovery-context-row">
              <span
                className="smtcmp-discovery-active-file"
                title={activeFilePath}
              >
                {getNoteTitle(activeFilePath)}
              </span>
              <button
                type="button"
                className="clickable-icon smtcmp-discovery-icon-btn"
                aria-label="Refresh related notes"
                title="Refresh"
                onClick={() => void refreshRelatedNotes()}
              >
                <RefreshCw size={12} aria-hidden="true" />
              </button>
            </div>
          )}

          {showFilters && (
            <div className="smtcmp-discovery-filters">
              <label className="smtcmp-discovery-filter-field smtcmp-discovery-filter-field--scope">
                <span>Scope</span>
                <select
                  aria-label="Folder or file scope"
                  value={
                    scopeOption ? `${scopeOption.type}:${scopeOption.path}` : ''
                  }
                  onChange={(event) =>
                    handleScopeSelectChange(event.target.value)
                  }
                >
                  <option value="">All vault</option>
                  {vaultScopeOptions.folders.length > 0 && (
                    <optgroup label="Folders">
                      {vaultScopeOptions.folders.map((folderPath) => (
                        <option
                          key={`folder:${folderPath}`}
                          value={`folder:${folderPath}`}
                        >
                          {folderPath}/
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {vaultScopeOptions.files.length > 0 && (
                    <optgroup label="Files">
                      {vaultScopeOptions.files.map((filePath) => (
                        <option
                          key={`file:${filePath}`}
                          value={`file:${filePath}`}
                        >
                          {filePath}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </label>

              <div className="smtcmp-discovery-filter-row">
                <label className="smtcmp-discovery-filter-field">
                  <span>Min score</span>
                  <input
                    type="number"
                    aria-label="Minimum similarity"
                    min={0}
                    max={1}
                    step={0.05}
                    value={minSimilarity}
                    onChange={(event) => {
                      const next = Number(event.target.value)
                      if (Number.isFinite(next)) {
                        setMinSimilarity(Math.max(0, Math.min(1, next)))
                      }
                    }}
                  />
                </label>
                <label className="smtcmp-discovery-filter-field">
                  <span>Limit</span>
                  <input
                    type="number"
                    aria-label="Result limit"
                    min={1}
                    max={50}
                    step={1}
                    value={limit}
                    onChange={(event) => {
                      const next = Math.round(Number(event.target.value))
                      if (Number.isFinite(next) && next >= 1) {
                        setLimit(Math.min(50, next))
                      }
                    }}
                  />
                </label>
                {hasCustomFilters && (
                  <button
                    type="button"
                    className="smtcmp-discovery-filter-reset"
                    onClick={handleResetFilters}
                  >
                    Reset
                  </button>
                )}
              </div>
            </div>
          )}

          {isUpdatingIndex && (
            <div className="smtcmp-discovery-status-banner" role="status">
              <span>
                {indexProgress
                  ? `Indexing ${indexProgress.completedChunks}/${indexProgress.totalChunks} chunks...`
                  : 'Updating vault index...'}
              </span>
            </div>
          )}

          {!isUpdatingIndex && statusBannerMessage && (
            <div className="smtcmp-discovery-status-banner" role="status">
              <span>{statusBannerMessage}</span>
              {showUnconfiguredAction ? (
                <button
                  type="button"
                  className="smtcmp-discovery-banner-btn"
                  onClick={() => plugin.openSettings('rag')}
                >
                  Settings
                </button>
              ) : (
                <button
                  type="button"
                  className="smtcmp-discovery-banner-btn"
                  onClick={() => void handleUpdateIndex()}
                >
                  Update index
                </button>
              )}
            </div>
          )}

          {errorSummary && (
            <div className="smtcmp-discovery-error" role="alert">
              <div className="smtcmp-discovery-error-header">
                <AlertCircle size={14} aria-hidden="true" />
                <span>{errorSummary.title}</span>
              </div>
              <p className="smtcmp-discovery-error-message">
                {errorSummary.message}
              </p>
              {errorSummary.canOpenSettings && (
                <button
                  type="button"
                  className="smtcmp-discovery-banner-btn"
                  onClick={() => plugin.openSettings('rag')}
                >
                  Open RAG Settings
                </button>
              )}
            </div>
          )}

          <div className="smtcmp-discovery-results-container">
            {isLoading ? (
              <div className="smtcmp-discovery-empty">Searching...</div>
            ) : activeResults.length > 0 ? (
              <ul
                className="smtcmp-discovery-results"
                aria-label={
                  mode === 'related'
                    ? 'Related notes'
                    : 'Semantic search results'
                }
              >
                {activeResults.map((result) => (
                  <DiscoveryResultItem
                    key={`${result.path}:${result.metadata.startLine}:${result.metadata.endLine}:${result.id}`}
                    result={result}
                    activeFilePath={activeFilePath}
                    onOpen={handleOpenResult}
                    onHover={handleHoverResult}
                    onAddToChat={onAddResultToChat}
                  />
                ))}
              </ul>
            ) : mode === 'related' ? (
              <div className="smtcmp-discovery-empty">
                {relatedStatus === 'no-active-file'
                  ? 'No active Markdown note.'
                  : relatedStatus === 'indexed' || relatedStatus === 'stale'
                    ? 'No related notes above threshold.'
                    : null}
              </div>
            ) : submittedLookupQuery && lookupState === 'ok' ? (
              <div className="smtcmp-discovery-empty">No matching notes.</div>
            ) : null}
          </div>
        </div>
      )}
    </section>
  )
}
