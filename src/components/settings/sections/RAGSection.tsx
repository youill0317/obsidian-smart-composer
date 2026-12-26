import { AlertCircle, CheckCircle2, Loader2 } from 'lucide-react'
import { App } from 'obsidian'
import { useCallback, useEffect, useMemo, useState } from 'react'

import { RECOMMENDED_MODELS_FOR_EMBEDDING } from '../../../constants'
import { useSettings } from '../../../contexts/settings-context'
import { getEmbeddingProviderReadiness } from '../../../core/rag/embeddingProvider'
import {
  RAGErrorSummary,
  formatProviderDisplayName,
} from '../../../core/rag/ragErrors'
import SmartComposerPlugin from '../../../main'
import { findFilesMatchingPatterns } from '../../../utils/glob-utils'
import { IndexProgress } from '../../chat-view/QueryProgress'
import { ObsidianButton } from '../../common/ObsidianButton'
import { ObsidianDropdown } from '../../common/ObsidianDropdown'
import { ObsidianSetting } from '../../common/ObsidianSetting'
import { ObsidianTextArea } from '../../common/ObsidianTextArea'
import { ObsidianTextInput } from '../../common/ObsidianTextInput'
import { EmbeddingDbManageModal } from '../modals/EmbeddingDbManageModal'
import { ExcludedFilesModal } from '../modals/ExcludedFilesModal'
import { IncludedFilesModal } from '../modals/IncludedFilesModal'

import {
  RAGNumericField,
  getRAGFieldErrors,
  validateRAGNumericField,
} from './ragValidation'

type RAGSectionProps = {
  app: App
  plugin: SmartComposerPlugin
}

export function RAGSection({ app, plugin }: RAGSectionProps) {
  const { settings, setSettings } = useSettings()
  const [indexedChunkCount, setIndexedChunkCount] = useState<number | null>(
    null,
  )
  const [isIndexing, setIsIndexing] = useState(false)
  const [indexProgress, setIndexProgress] = useState<IndexProgress | null>(null)
  const [lastError, setLastError] = useState<RAGErrorSummary | null>(null)
  const [lastStatus, setLastStatus] = useState<string | null>(null)
  const [chunkSizeInput, setChunkSizeInput] = useState(
    String(settings.ragOptions.chunkSize),
  )
  const [thresholdTokensInput, setThresholdTokensInput] = useState(
    String(settings.ragOptions.thresholdTokens),
  )
  const [minSimilarityInput, setMinSimilarityInput] = useState(
    String(settings.ragOptions.minSimilarity),
  )
  const [limitInput, setLimitInput] = useState(
    String(settings.ragOptions.limit),
  )

  const fieldErrors = useMemo(
    () =>
      getRAGFieldErrors({
        chunkSize: chunkSizeInput,
        thresholdTokens: thresholdTokensInput,
        minSimilarity: minSimilarityInput,
        limit: limitInput,
      }),
    [chunkSizeInput, thresholdTokensInput, minSimilarityInput, limitInput],
  )

  useEffect(() => {
    setChunkSizeInput(String(settings.ragOptions.chunkSize))
  }, [settings.ragOptions.chunkSize])

  useEffect(() => {
    setThresholdTokensInput(String(settings.ragOptions.thresholdTokens))
  }, [settings.ragOptions.thresholdTokens])

  useEffect(() => {
    setMinSimilarityInput(String(settings.ragOptions.minSimilarity))
  }, [settings.ragOptions.minSimilarity])

  useEffect(() => {
    setLimitInput(String(settings.ragOptions.limit))
  }, [settings.ragOptions.limit])

  const readiness = useMemo(
    () => getEmbeddingProviderReadiness(settings),
    [settings],
  )

  const refreshStats = useCallback(async () => {
    try {
      const vectorManager = await plugin.getVectorManager()
      const stats = await vectorManager.getEmbeddingStats()
      const activeStat = stats.find(
        (stat) => stat.model === settings.embeddingModelId,
      )
      setIndexedChunkCount(activeStat?.rowCount ?? 0)
    } catch {
      setIndexedChunkCount(null)
    }
  }, [plugin, settings.embeddingModelId])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const vectorManager = await plugin.getVectorManager()
        const stats = await vectorManager.getEmbeddingStats()
        if (cancelled) return
        const activeStat = stats.find(
          (stat) => stat.model === settings.embeddingModelId,
        )
        setIndexedChunkCount(activeStat?.rowCount ?? 0)
      } catch {
        if (!cancelled) {
          setIndexedChunkCount(null)
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [plugin, settings.embeddingModelId])

  useEffect(() => {
    if (plugin.consumePendingSettingsSection('rag')) {
      requestAnimationFrame(() => {
        document
          .getElementById('smtcmp-rag-section')
          ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      })
    }
  }, [plugin])

  const handleRunIndex = async (reindexAll: boolean) => {
    if (isIndexing) return
    setIsIndexing(true)
    setIndexProgress(null)
    setLastError(null)
    setLastStatus(null)
    try {
      const { error } = await plugin.runVaultIndex({
        reindexAll,
        showNotice: false,
        onProgress: (progress) => {
          setIndexProgress(progress)
        },
      })
      if (error) {
        setLastError(error)
      } else {
        setLastStatus(
          reindexAll ? 'Vault index rebuilt' : 'Vault index updated',
        )
      }
    } finally {
      setIsIndexing(false)
      setIndexProgress(null)
      await refreshStats()
    }
  }

  const handleNumericFieldChange = async (
    field: RAGNumericField,
    rawValue: string,
    setInput: (value: string) => void,
  ) => {
    setInput(rawValue)
    const validation = validateRAGNumericField(field, rawValue)
    if (!validation.valid) {
      return
    }
    await setSettings((current) => ({
      ...current,
      ragOptions: {
        ...current.ragOptions,
        [field]: validation.value,
      },
    }))
  }

  const progressPercent =
    indexProgress && indexProgress.totalChunks > 0
      ? Math.min(
          100,
          Math.round(
            (indexProgress.completedChunks / indexProgress.totalChunks) * 100,
          ),
        )
      : 0

  const errorProviderDisplay = lastError
    ? formatProviderDisplayName({
        providerId: lastError.providerId,
        providerLabel: lastError.providerLabel,
      })
    : undefined

  return (
    <div id="smtcmp-rag-section" className="smtcmp-settings-section">
      <div className="smtcmp-settings-header">RAG</div>

      <ObsidianSetting
        name="Embedding model"
        desc="Choose the model you want to use for embeddings"
      >
        <ObsidianDropdown
          value={settings.embeddingModelId}
          options={Object.fromEntries(
            settings.embeddingModels.map((embeddingModel) => [
              embeddingModel.id,
              `${embeddingModel.id}${RECOMMENDED_MODELS_FOR_EMBEDDING.includes(embeddingModel.id) ? ' (Recommended)' : ''}`,
            ]),
          )}
          onChange={async (value) => {
            setLastError(null)
            setLastStatus(null)
            await setSettings((current) => ({
              ...current,
              embeddingModelId: value,
              ragOptions: {
                ...current.ragOptions,
                embeddingModelManuallySelected: true,
              },
            }))
          }}
        />
      </ObsidianSetting>

      <div className="smtcmp-rag-status-bar">
        <div className="smtcmp-rag-status-bar-row">
          <div className="smtcmp-rag-status-bar-info">
            <div className="smtcmp-rag-status-bar-title">
              {readiness.ready ? (
                <CheckCircle2
                  size={15}
                  className="smtcmp-rag-status-icon-ready"
                />
              ) : (
                <AlertCircle
                  size={15}
                  className="smtcmp-rag-status-icon-error"
                />
              )}
              <span>{settings.embeddingModelId}</span>
              <span
                className={
                  readiness.ready
                    ? 'smtcmp-rag-status-badge smtcmp-rag-status-badge-ready'
                    : 'smtcmp-rag-status-badge smtcmp-rag-status-badge-error'
                }
              >
                {readiness.ready ? 'Ready' : 'Not configured'}
              </span>
            </div>
            <div className="smtcmp-rag-status-bar-detail">
              {indexedChunkCount === null
                ? 'Loading index stats...'
                : indexedChunkCount === 0
                  ? 'Not indexed yet'
                  : `${indexedChunkCount.toLocaleString()} chunks indexed`}
            </div>
            {!readiness.ready && (
              <div className="smtcmp-rag-status-bar-error">
                {readiness.summary.message}
              </div>
            )}
          </div>
          <div className="smtcmp-rag-status-bar-actions">
            <ObsidianButton
              text={isIndexing ? 'Indexing...' : 'Update index'}
              onClick={() => {
                void handleRunIndex(false)
              }}
              disabled={isIndexing}
            />
            <ObsidianButton
              text="Rebuild vault index"
              onClick={() => {
                void handleRunIndex(true)
              }}
              disabled={isIndexing}
              cta
            />
          </div>
        </div>

        {isIndexing && (
          <div className="smtcmp-rag-status-progress">
            <div className="smtcmp-rag-status-progress-text">
              <Loader2 size={14} className="spinner" />
              <span>
                {indexProgress
                  ? `Indexing ${indexProgress.completedChunks}/${indexProgress.totalChunks} chunks (${indexProgress.totalFiles} ${indexProgress.totalFiles === 1 ? 'file' : 'files'})`
                  : 'Preparing vault index...'}
              </span>
            </div>
            {indexProgress && indexProgress.totalChunks > 0 && (
              <div className="smtcmp-rag-status-progress-track">
                <div
                  className="smtcmp-rag-status-progress-fill"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
            )}
            {indexProgress?.waitingForRateLimit && (
              <div className="smtcmp-rag-status-rate-limit">
                Waiting for rate limit to reset...
              </div>
            )}
          </div>
        )}

        {lastStatus && !isIndexing && !lastError && (
          <div className="smtcmp-rag-status-success" role="status">
            <CheckCircle2 size={14} />
            <span>{lastStatus}</span>
          </div>
        )}

        {lastError && (
          <div className="smtcmp-rag-status-error-box" role="alert">
            <div className="smtcmp-rag-status-error-title">
              <AlertCircle size={14} />
              <span>{lastError.title}</span>
            </div>
            <div className="smtcmp-rag-status-error-message">
              {lastError.message}
            </div>
            {(errorProviderDisplay ||
              lastError.httpStatus ||
              lastError.failedFileCount) && (
              <div className="smtcmp-rag-status-error-meta">
                {[
                  errorProviderDisplay
                    ? `Provider: ${errorProviderDisplay}`
                    : null,
                  lastError.httpStatus ? `HTTP ${lastError.httpStatus}` : null,
                  lastError.failedFileCount
                    ? `${lastError.failedFileCount} ${lastError.failedFileCount === 1 ? 'file' : 'files'} failed`
                    : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
            )}
          </div>
        )}
      </div>

      <ObsidianSetting
        name="Include patterns"
        desc="Specify glob patterns to include files in indexing (one per line). Example: use 'notes/**' for all files in the notes folder. Leave empty to include all files. Requires 'Rebuild entire vault index' after changes."
      >
        <ObsidianButton
          text="Test patterns"
          onClick={async () => {
            const patterns = settings.ragOptions.includePatterns
            const includedFiles = await findFilesMatchingPatterns(
              patterns,
              plugin.app.vault,
            )
            new IncludedFilesModal(app, includedFiles, patterns).open()
          }}
        />
      </ObsidianSetting>

      <ObsidianSetting className="smtcmp-settings-textarea">
        <ObsidianTextArea
          value={settings.ragOptions.includePatterns.join('\n')}
          onChange={async (value: string) => {
            const patterns = value
              .split('\n')
              .map((p: string) => p.trim())
              .filter((p: string) => p.length > 0)
            await setSettings((current) => ({
              ...current,
              ragOptions: {
                ...current.ragOptions,
                includePatterns: patterns,
              },
            }))
          }}
        />
      </ObsidianSetting>

      <ObsidianSetting
        name="Exclude patterns"
        desc="Specify glob patterns to exclude files from indexing (one per line). Example: use 'notes/**' for all files in the notes folder. Leave empty to exclude nothing. Requires 'Rebuild entire vault index' after changes."
      >
        <ObsidianButton
          text="Test patterns"
          onClick={async () => {
            const patterns = settings.ragOptions.excludePatterns
            const excludedFiles = await findFilesMatchingPatterns(
              patterns,
              plugin.app.vault,
            )
            new ExcludedFilesModal(app, excludedFiles).open()
          }}
        />
      </ObsidianSetting>

      <ObsidianSetting className="smtcmp-settings-textarea">
        <ObsidianTextArea
          value={settings.ragOptions.excludePatterns.join('\n')}
          onChange={async (value) => {
            const patterns = value
              .split('\n')
              .map((p) => p.trim())
              .filter((p) => p.length > 0)
            await setSettings((current) => ({
              ...current,
              ragOptions: {
                ...current.ragOptions,
                excludePatterns: patterns,
              },
            }))
          }}
        />
      </ObsidianSetting>

      <ObsidianSetting
        name="Chunk size"
        desc="Characters per chunk when splitting notes (integer, 100–10,000). Rebuild the vault index after changing."
      >
        <ObsidianTextInput
          value={chunkSizeInput}
          placeholder="1000"
          onChange={(value) => {
            void handleNumericFieldChange('chunkSize', value, setChunkSizeInput)
          }}
        />
      </ObsidianSetting>
      {fieldErrors.chunkSize && (
        <div className="smtcmp-settings-field-error" role="alert">
          {fieldErrors.chunkSize}
        </div>
      )}

      <ObsidianSetting
        name="Threshold tokens"
        desc="Maximum tokens from mentioned files before switching to RAG (integer, 0–1,000,000)."
      >
        <ObsidianTextInput
          value={thresholdTokensInput}
          placeholder="8192"
          onChange={(value) => {
            void handleNumericFieldChange(
              'thresholdTokens',
              value,
              setThresholdTokensInput,
            )
          }}
        />
      </ObsidianSetting>
      {fieldErrors.thresholdTokens && (
        <div className="smtcmp-settings-field-error" role="alert">
          {fieldErrors.thresholdTokens}
        </div>
      )}

      <ObsidianSetting
        name="Minimum similarity"
        desc="Minimum similarity score for RAG results (decimal, 0.0–1.0). Higher values return fewer, more relevant results."
      >
        <ObsidianTextInput
          value={minSimilarityInput}
          placeholder="0.0"
          onChange={(value) => {
            void handleNumericFieldChange(
              'minSimilarity',
              value,
              setMinSimilarityInput,
            )
          }}
        />
      </ObsidianSetting>
      {fieldErrors.minSimilarity && (
        <div className="smtcmp-settings-field-error" role="alert">
          {fieldErrors.minSimilarity}
        </div>
      )}

      <ObsidianSetting
        name="Limit"
        desc="Maximum number of RAG results to include in the prompt (integer, 1–100)."
      >
        <ObsidianTextInput
          value={limitInput}
          placeholder="10"
          onChange={(value) => {
            void handleNumericFieldChange('limit', value, setLimitInput)
          }}
        />
      </ObsidianSetting>
      {fieldErrors.limit && (
        <div className="smtcmp-settings-field-error" role="alert">
          {fieldErrors.limit}
        </div>
      )}

      <ObsidianSetting name="Manage Embedding Database">
        <ObsidianButton
          text="Manage"
          onClick={async () => {
            new EmbeddingDbManageModal(app, plugin).open()
          }}
        />
      </ObsidianSetting>
    </div>
  )
}
