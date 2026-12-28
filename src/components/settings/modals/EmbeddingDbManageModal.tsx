import { clsx } from 'clsx'
import {
  AlertCircle,
  Loader2,
  PickaxeIcon,
  RefreshCw,
  Trash2,
} from 'lucide-react'
import { App, Notice } from 'obsidian'
import { useCallback, useEffect, useRef, useState } from 'react'

import { AppProvider, useApp } from '../../../contexts/app-context'
import {
  DatabaseProvider,
  useDatabase,
} from '../../../contexts/database-context'
import {
  SettingsProvider,
  useSettings,
} from '../../../contexts/settings-context'
import { getEmbeddingModelClient } from '../../../core/rag/embedding'
import { classifyRAGError } from '../../../core/rag/ragErrors'
import SmartComposerPlugin from '../../../main'
import { EmbeddingDbStats } from '../../../types/embedding'
import { IndexProgress } from '../../chat-view/QueryProgress'
import { ReactModal } from '../../common/ReactModal'
import { ConfirmModal, ConfirmModalOptions } from '../../modals/ConfirmModal'

export function formatLocalTimestamp(timestamp: number): string {
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) {
    return 'Invalid Date'
  }

  const year = String(date.getFullYear()).padStart(4, '0')
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  const seconds = String(date.getSeconds()).padStart(2, '0')

  return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`
}

export function buildRemoveIndexConfirmOptions(
  stat: Pick<EmbeddingDbStats, 'model' | 'rowCount'>,
  onConfirm: () => void | Promise<void>,
): ConfirmModalOptions {
  const embeddingLabel = stat.rowCount === 1 ? 'embedding' : 'embeddings'
  return {
    title: 'Remove Embedding Index',
    message:
      `Are you sure you want to remove the embedding index for "${stat.model}"?\n\n` +
      `This will delete ${stat.rowCount} ${embeddingLabel}. You will need to rebuild the index to use vault search with this model again.`,
    ctaText: 'Remove',
    onConfirm: () => {
      void onConfirm()
    },
  }
}

export function formatEmbeddingDbLastUpdated(dataUpdatedAt: number): string {
  if (dataUpdatedAt > 0) {
    return formatLocalTimestamp(dataUpdatedAt)
  }
  return 'Not available'
}

export function getEmbeddingDbErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message.trim()
  }
  if (typeof error === 'string' && error.trim().length > 0) {
    return error.trim()
  }
  return 'An unexpected error occurred while loading embedding database stats.'
}

type EmbeddingDbManagerModalComponentWrapperProps = {
  app: App
  plugin: SmartComposerPlugin
}

export class EmbeddingDbManageModal extends ReactModal<EmbeddingDbManagerModalComponentWrapperProps> {
  constructor(app: App, plugin: SmartComposerPlugin) {
    super({
      app: app,
      Component: EmbeddingDbManagerModalComponentWrapper,
      props: { app, plugin },
      options: {
        title: 'Manage Embedding Database',
      },
    })
    this.modalEl.style.width = '720px'
  }
}

function EmbeddingDbManagerModalComponentWrapper({
  app,
  plugin,
}: EmbeddingDbManagerModalComponentWrapperProps) {
  return (
    <AppProvider app={app}>
      <SettingsProvider
        settings={plugin.settings}
        setSettings={(newSettings) => plugin.setSettings(newSettings)}
        addSettingsChangeListener={(listener) =>
          plugin.addSettingsChangeListener(listener)
        }
      >
        <DatabaseProvider getVectorManager={() => plugin.getVectorManager()}>
          <EmbeddingDbManageModalComponent />
        </DatabaseProvider>
      </SettingsProvider>
    </AppProvider>
  )
}

export function EmbeddingDbManageModalComponent() {
  const app = useApp()
  const { getVectorManager } = useDatabase()
  const { settings } = useSettings()
  const [indexProgressMap, setIndexProgressMap] = useState<
    Map<string, IndexProgress>
  >(new Map())

  const [status, setStatus] = useState<'pending' | 'success' | 'error'>(
    'pending',
  )
  const [isFetching, setIsFetching] = useState(true)
  const [stats, setStats] = useState<EmbeddingDbStats[] | undefined>(undefined)
  const [error, setError] = useState<unknown>(null)
  const [dataUpdatedAt, setDataUpdatedAt] = useState(0)

  const requestIdRef = useRef(0)
  const isMountedRef = useRef(true)
  const latestDepsRef = useRef({
    getVectorManager,
    embeddingModels: settings.embeddingModels,
  })
  latestDepsRef.current = {
    getVectorManager,
    embeddingModels: settings.embeddingModels,
  }

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
    }
  }, [])

  const refetch = useCallback(async (): Promise<void> => {
    const requestId = ++requestIdRef.current
    if (isMountedRef.current) {
      setIsFetching(true)
    }

    try {
      const { getVectorManager: getCurrentVectorManager, embeddingModels } =
        latestDepsRef.current
      const dbStats = await (
        await getCurrentVectorManager()
      ).getEmbeddingStats()

      const statsMap = new Map(dbStats.map((stat) => [stat.model, stat]))
      const nextStats = embeddingModels.map((embeddingModel) => ({
        model: embeddingModel.id,
        rowCount: statsMap.get(embeddingModel.id)?.rowCount ?? 0,
        totalDataBytes: statsMap.get(embeddingModel.id)?.totalDataBytes ?? 0,
      }))

      if (!isMountedRef.current || requestIdRef.current !== requestId) {
        return
      }

      setStats(nextStats)
      setError(null)
      setStatus('success')
      setDataUpdatedAt(Date.now())
    } catch (err) {
      if (!isMountedRef.current || requestIdRef.current !== requestId) {
        return
      }

      setError(err)
      setStatus('error')
    } finally {
      if (isMountedRef.current && requestIdRef.current === requestId) {
        setIsFetching(false)
      }
    }
  }, [])

  useEffect(() => {
    void refetch()
  }, [refetch])

  const isLoading = status === 'pending'
  const isError = status === 'error'

  const handleRebuildIndex = async (modelId: string) => {
    try {
      const embeddingModel = getEmbeddingModelClient({
        settings,
        embeddingModelId: modelId,
      })

      const result = await (
        await getVectorManager()
      ).updateVaultIndex(
        embeddingModel,
        {
          chunkSize: settings.ragOptions.chunkSize,
          excludePatterns: settings.ragOptions.excludePatterns,
          includePatterns: settings.ragOptions.includePatterns,
          reindexAll: true,
        },
        (progress) => {
          setIndexProgressMap((prev) => {
            const newMap = new Map(prev)
            newMap.set(modelId, progress)
            return newMap
          })
        },
      )
      if (result.errorSummary) {
        new Notice(result.errorSummary.message)
      }
    } catch (error) {
      console.error(error)
      const summary = classifyRAGError(error, { modelId })
      new Notice(summary.message)
    } finally {
      setIndexProgressMap((prev) => {
        const newMap = new Map(prev)
        newMap.delete(modelId)
        return newMap
      })
      await refetch()
    }
  }

  const handleRemoveIndex = (stat: EmbeddingDbStats) => {
    new ConfirmModal(
      app,
      buildRemoveIndexConfirmOptions(stat, async () => {
        try {
          const embeddingModel = getEmbeddingModelClient({
            settings,
            embeddingModelId: stat.model,
          })
          await (await getVectorManager()).clearAllVectors(embeddingModel)
        } catch (error) {
          console.error(error)
          new Notice('Failed to remove index')
        } finally {
          await refetch()
        }
      }),
    ).open()
  }

  if (isLoading) {
    return <div>Loading...</div>
  }

  const hasStats = stats !== undefined
  const errorMessage = isError ? getEmbeddingDbErrorMessage(error) : null

  return (
    <div className="smtcmp-settings-embedding-db-manage-root">
      <div className="smtcmp-settings-embedding-db-manage-header">
        <button
          className="clickable-icon"
          aria-label="Refresh"
          onClick={() => void refetch()}
          disabled={isFetching}
        >
          <RefreshCw size={16} className={clsx(isFetching && 'spinner')} />
        </button>

        <span className="smtcmp-settings-embedding-db-manage-last-updated">
          Last updated: {formatEmbeddingDbLastUpdated(dataUpdatedAt)}
        </span>
      </div>

      {isError && !hasStats ? (
        <div
          className="smtcmp-rag-status-error-box smtcmp-settings-embedding-db-manage-error"
          role="alert"
        >
          <div className="smtcmp-rag-status-error-title">
            <AlertCircle size={14} />
            <span>Failed to load embedding database stats</span>
          </div>
          <div className="smtcmp-rag-status-error-message">{errorMessage}</div>
          <div className="smtcmp-settings-embedding-db-manage-error-actions">
            <button
              type="button"
              onClick={() => void refetch()}
              disabled={isFetching}
            >
              Retry
            </button>
          </div>
        </div>
      ) : (
        <>
          {isError && (
            <div
              className="smtcmp-rag-status-error-box smtcmp-settings-embedding-db-manage-error"
              role="alert"
            >
              <div className="smtcmp-rag-status-error-title">
                <AlertCircle size={14} />
                <span>Failed to refresh embedding database stats</span>
              </div>
              <div className="smtcmp-rag-status-error-message">
                {errorMessage}
              </div>
            </div>
          )}
          <div className="smtcmp-settings-table-container">
            <table className="smtcmp-settings-embedding-db-manage-table">
              <thead>
                <tr>
                  <th>Model</th>
                  <th>Total Embeddings</th>
                  <th>Size (MB)</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {(stats ?? []).map((stat) => (
                  <tr key={stat.model}>
                    <td>{stat.model}</td>
                    <td>{stat.rowCount}</td>
                    <td>{(stat.totalDataBytes / 1000 / 1000).toFixed(2)}</td>
                    {indexProgressMap.get(stat.model) ? (
                      <td className="smtcmp-settings-embedding-db-manage-actions-loading">
                        <Loader2 className="spinner" size={14} />
                        <div>
                          {Math.round(
                            ((indexProgressMap.get(stat.model)
                              ?.completedChunks ?? 0) /
                              (indexProgressMap.get(stat.model)?.totalChunks ??
                                1)) *
                              100,
                          )}
                          %
                        </div>
                      </td>
                    ) : (
                      <td className="smtcmp-settings-embedding-db-manage-actions">
                        <button
                          className="clickable-icon"
                          aria-label="Rebuild index"
                          onClick={() => handleRebuildIndex(stat.model)}
                        >
                          <PickaxeIcon size={16} />
                        </button>
                        <button
                          className="clickable-icon"
                          aria-label="Remove index"
                          onClick={() => handleRemoveIndex(stat)}
                        >
                          <Trash2 size={16} />
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  )
}
