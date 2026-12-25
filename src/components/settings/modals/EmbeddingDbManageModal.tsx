import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query'
import { clsx } from 'clsx'
import dayjs from 'dayjs'
import { Loader2, PickaxeIcon, RefreshCw, Trash2 } from 'lucide-react'
import { App, Notice } from 'obsidian'
import { useState } from 'react'

import { PROVIDER_TYPES_INFO } from '../../../constants'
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
import {
  RAGErrorSummary,
  classifyRAGError,
  formatRAGErrorLog,
} from '../../../core/rag/ragErrors'
import SmartComposerPlugin from '../../../main'
import { EmbeddingDbStats } from '../../../types/embedding'
import { IndexProgress } from '../../chat-view/QueryProgress'
import { ReactModal } from '../../common/ReactModal'
import { ConfirmModal, ConfirmModalOptions } from '../../modals/ConfirmModal'
import { ErrorModal } from '../../modals/ErrorModal'

export function calculateIndexProgressPercent(
  progress?: Pick<IndexProgress, 'completedChunks' | 'totalChunks'>,
): number {
  if (
    !progress ||
    !Number.isFinite(progress.totalChunks) ||
    progress.totalChunks <= 0
  ) {
    return 0
  }
  const ratio = (progress.completedChunks ?? 0) / progress.totalChunks
  if (!Number.isFinite(ratio)) {
    return 0
  }
  return Math.max(0, Math.min(100, Math.round(ratio * 100)))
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
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        gcTime: 0, // Immediately garbage collect queries. It prevents memory leak on ChatView close.
      },
      mutations: {
        gcTime: 0, // Immediately garbage collect mutations. It prevents memory leak on ChatView close.
      },
    },
  })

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
          <QueryClientProvider client={queryClient}>
            <EmbeddingDbManageModalComponent />
          </QueryClientProvider>
        </DatabaseProvider>
      </SettingsProvider>
    </AppProvider>
  )
}

function EmbeddingDbManageModalComponent() {
  const app = useApp()
  const { getVectorManager } = useDatabase()
  const { settings } = useSettings()
  const [indexProgressMap, setIndexProgressMap] = useState<
    Map<string, IndexProgress>
  >(new Map())

  const getErrorContext = (modelId: string) => {
    const model = settings.embeddingModels.find((item) => item.id === modelId)
    const provider = model
      ? settings.providers.find((item) => item.id === model.providerId)
      : undefined
    return {
      modelId,
      providerId: model?.providerId,
      providerLabel: provider
        ? PROVIDER_TYPES_INFO[provider.type].label
        : undefined,
    }
  }

  const presentError = (summary: RAGErrorSummary, fallbackTitle: string) => {
    const title = summary.code === 'unknown' ? fallbackTitle : summary.title
    new Notice(summary.message, 5000)
    new ErrorModal(app, title, summary.message, formatRAGErrorLog(summary), {
      showSettingsButton: summary.canOpenSettings,
    }).open()
  }

  const {
    data: stats = [],
    isLoading,
    isFetching,
    refetch,
    dataUpdatedAt,
  } = useQuery<EmbeddingDbStats[]>({
    queryKey: ['embedding-db-stats'],
    queryFn: async () => {
      const dbStats = await (await getVectorManager()).getEmbeddingStats()

      const statsMap = new Map(dbStats.map((stat) => [stat.model, stat]))

      return settings.embeddingModels.map((embeddingModel) => ({
        model: embeddingModel.id,
        rowCount: statsMap.get(embeddingModel.id)?.rowCount ?? 0,
        totalDataBytes: statsMap.get(embeddingModel.id)?.totalDataBytes ?? 0,
      }))
    },
  })

  const handleRebuildIndex = async (modelId: string) => {
    try {
      const embeddingModel = getEmbeddingModelClient({
        settings,
        embeddingModelId: modelId,
      })
      embeddingModel.validateReady?.()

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
        presentError(result.errorSummary, 'Failed to rebuild index')
      } else {
        new Notice('Rebuilding vault index complete', 3000)
      }
    } catch (error) {
      console.error(error)
      const summary = classifyRAGError(error, getErrorContext(modelId))
      presentError(summary, 'Failed to rebuild index')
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
          const summary = classifyRAGError(error, getErrorContext(stat.model))
          presentError(summary, 'Failed to remove index')
        } finally {
          await refetch()
        }
      }),
    ).open()
  }

  if (isLoading) {
    return <div>Loading...</div>
  }

  return (
    <div className="smtcmp-settings-embedding-db-manage-root">
      <div className="smtcmp-settings-embedding-db-manage-header">
        <button
          className="clickable-icon"
          aria-label="Refresh"
          onClick={() => refetch()}
          disabled={isFetching}
        >
          <RefreshCw size={16} className={clsx(isFetching && 'spinner')} />
        </button>

        <span className="smtcmp-settings-embedding-db-manage-last-updated">
          Last updated: {dayjs(dataUpdatedAt).format('YYYY-MM-DD HH:mm:ss')}
        </span>
      </div>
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
            {stats.map((stat) => (
              <tr key={stat.model}>
                <td>{stat.model}</td>
                <td>{stat.rowCount}</td>
                <td>{(stat.totalDataBytes / 1000 / 1000).toFixed(2)}</td>
                {indexProgressMap.get(stat.model) ? (
                  <td className="smtcmp-settings-embedding-db-manage-actions-loading">
                    <Loader2 className="spinner" size={14} />
                    <div>
                      {calculateIndexProgressPercent(
                        indexProgressMap.get(stat.model),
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
    </div>
  )
}
