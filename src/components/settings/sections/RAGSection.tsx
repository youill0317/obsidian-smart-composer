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
import {
  findExcludedFiles,
  findFilesMatchingPatterns,
} from '../../../utils/glob-utils'
import { IndexProgress } from '../../chat-view/QueryProgress'
import { ObsidianButton } from '../../common/ObsidianButton'
import { ObsidianDropdown } from '../../common/ObsidianDropdown'
import { ObsidianSetting } from '../../common/ObsidianSetting'
import { ObsidianTextArea } from '../../common/ObsidianTextArea'
import { ObsidianTextInput } from '../../common/ObsidianTextInput'
import { ObsidianToggle } from '../../common/ObsidianToggle'
import { EmbeddingDbManageModal } from '../modals/EmbeddingDbManageModal'
import { ExcludedFilesModal } from '../modals/ExcludedFilesModal'
import { IncludedFilesModal } from '../modals/IncludedFilesModal'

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
      }
    } finally {
      setIsIndexing(false)
      setIndexProgress(null)
      await refreshStats()
    }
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
              text="Rebuild index"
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
        desc="Specify glob patterns to exclude files and folders from RAG indexing, @-mention autocomplete, @folder expansion, and active-file capture (one per line). Example: use 'Private/**' for all files in the Private folder. Incremental index updates prune newly excluded files automatically."
      >
        <ObsidianButton
          text="Test patterns"
          onClick={async () => {
            const excludedFiles = await findExcludedFiles(
              settings.ragOptions,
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
        name="Exclude hidden files and folders"
        desc="Exclude dot-files and dot-folders (such as .trash and .obsidian) from RAG indexing and chat context."
      >
        <ObsidianToggle
          value={settings.ragOptions.excludeHiddenFiles}
          onChange={async (value) => {
            await setSettings((current) => ({
              ...current,
              ragOptions: {
                ...current.ragOptions,
                excludeHiddenFiles: value,
              },
            }))
          }}
        />
      </ObsidianSetting>

      <ObsidianSetting
        name="Respect Obsidian excluded files"
        desc="Also exclude files and folders listed in Obsidian's Files & Links -> Excluded files setting."
      >
        <ObsidianToggle
          value={settings.ragOptions.respectObsidianIgnoreFilters}
          onChange={async (value) => {
            await setSettings((current) => ({
              ...current,
              ragOptions: {
                ...current.ragOptions,
                respectObsidianIgnoreFilters: value,
              },
            }))
          }}
        />
      </ObsidianSetting>

      <ObsidianSetting
        name="Chunk size"
        desc="Set the chunk size for text splitting. After changing this, please re-index the vault using the 'Rebuild entire vault index' command."
      >
        <ObsidianTextInput
          value={String(settings.ragOptions.chunkSize)}
          placeholder="1000"
          onChange={async (value) => {
            const chunkSize = parseInt(value, 10)
            if (!isNaN(chunkSize)) {
              await setSettings((current) => ({
                ...current,
                ragOptions: {
                  ...current.ragOptions,
                  chunkSize,
                },
              }))
            }
          }}
        />
      </ObsidianSetting>

      <ObsidianSetting
        name="Threshold tokens"
        desc="Maximum number of tokens before switching to RAG. If the total tokens from mentioned files exceed this, RAG will be used instead of including all file contents."
      >
        <ObsidianTextInput
          value={String(settings.ragOptions.thresholdTokens)}
          placeholder="8192"
          onChange={async (value) => {
            const thresholdTokens = parseInt(value, 10)
            if (!isNaN(thresholdTokens)) {
              await setSettings((current) => ({
                ...current,
                ragOptions: {
                  ...current.ragOptions,
                  thresholdTokens,
                },
              }))
            }
          }}
        />
      </ObsidianSetting>

      <ObsidianSetting
        name="Minimum similarity"
        desc="Minimum similarity score for RAG results. Higher values return more relevant but potentially fewer results."
      >
        <ObsidianTextInput
          value={String(settings.ragOptions.minSimilarity)}
          placeholder="0.0"
          onChange={async (value) => {
            // Allow decimal point and numbers only
            if (!/^[0-9.]*$/.test(value)) return

            // Ignore typing decimal point to prevent interference with the input
            if (value === '.' || value.endsWith('.')) return

            const minSimilarity = parseFloat(value)
            if (!isNaN(minSimilarity)) {
              await setSettings((current) => ({
                ...current,
                ragOptions: {
                  ...current.ragOptions,
                  minSimilarity,
                },
              }))
            }
          }}
        />
      </ObsidianSetting>

      <ObsidianSetting
        name="Limit"
        desc="Maximum number of RAG results to include in the prompt. Higher values provide more context but increase token usage."
      >
        <ObsidianTextInput
          value={String(settings.ragOptions.limit)}
          placeholder="10"
          onChange={async (value) => {
            const limit = parseInt(value, 10)
            if (!isNaN(limit)) {
              await setSettings((current) => ({
                ...current,
                ragOptions: {
                  ...current.ragOptions,
                  limit,
                },
              }))
            }
          }}
        />
      </ObsidianSetting>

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
