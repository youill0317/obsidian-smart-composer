import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query'
import { clsx } from 'clsx'
import dayjs from 'dayjs'
import { Loader2, PickaxeIcon, RefreshCw, Trash2, X } from 'lucide-react'
import { App, Notice } from 'obsidian'
import { useEffect, useRef, useState } from 'react'

import { AppProvider, useApp } from '../../../contexts/app-context'
import {
  DatabaseProvider,
  useDatabase,
} from '../../../contexts/database-context'
import {
  SettingsProvider,
  useSettings,
} from '../../../contexts/settings-context'
import {
  IndexingInProgressError,
  ModelIndexingState,
} from '../../../core/rag/indexingCoordinator'
import SmartComposerPlugin from '../../../main'
import { EmbeddingDbStats } from '../../../types/embedding'
import { ReactModal } from '../../common/ReactModal'
import { ConfirmModal, ConfirmModalOptions } from '../../modals/ConfirmModal'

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
            <EmbeddingDbManageModalComponent plugin={plugin} />
          </QueryClientProvider>
        </DatabaseProvider>
      </SettingsProvider>
    </AppProvider>
  )
}

function EmbeddingDbManageModalComponent({
  plugin,
}: {
  plugin: SmartComposerPlugin
}) {
  const app = useApp()
  const { getVectorManager } = useDatabase()
  const { settings } = useSettings()
  const [activeRuns, setActiveRuns] = useState<Map<string, ModelIndexingState>>(
    () => plugin.indexingCoordinator.getAllStates(),
  )
  const previousActiveModelsRef = useRef<Set<string>>(
    new Set(activeRuns.keys()),
  )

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

  useEffect(() => {
    const syncState = () => {
      const nextStates = plugin.indexingCoordinator.getAllStates()
      setActiveRuns(nextStates)
      let anyFinished = false
      for (const modelId of previousActiveModelsRef.current) {
        if (!nextStates.has(modelId)) {
          anyFinished = true
          break
        }
      }
      previousActiveModelsRef.current = new Set(nextStates.keys())
      if (anyFinished) {
        void refetch()
      }
    }
    syncState()
    return plugin.indexingCoordinator.subscribe(syncState)
  }, [plugin, refetch])

  const handleRebuildIndex = async (modelId: string) => {
    const { error, cancelled, busy } = await plugin.runVaultIndex({
      modelId,
      reindexAll: true,
      showNotice: false,
    })
    if (busy) {
      new Notice('Vault indexing is already in progress for this model.')
    } else if (error && !cancelled) {
      new Notice(error.message)
    }
    await refetch()
  }

  const handleRemoveIndex = (stat: EmbeddingDbStats) => {
    new ConfirmModal(
      app,
      buildRemoveIndexConfirmOptions(stat, async () => {
        try {
          await plugin.removeVaultIndex(stat.model)
        } catch (error) {
          if (error instanceof IndexingInProgressError) {
            new Notice(
              'Indexing is in progress for this model. Cancel it before removing the index.',
            )
            return
          }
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
            {stats.map((stat) => {
              const activeRun = activeRuns.get(stat.model)
              const progress = activeRun?.progress
              const percent =
                progress && progress.totalChunks > 0
                  ? Math.min(
                      100,
                      Math.round(
                        (progress.completedChunks / progress.totalChunks) * 100,
                      ),
                    )
                  : null
              return (
                <tr key={stat.model}>
                  <td>{stat.model}</td>
                  <td>{stat.rowCount}</td>
                  <td>{(stat.totalDataBytes / 1000 / 1000).toFixed(2)}</td>
                  {activeRun ? (
                    <td className="smtcmp-settings-embedding-db-manage-actions-loading">
                      <Loader2 className="spinner" size={14} />
                      <div>
                        {activeRun.cancelling
                          ? 'Cancelling...'
                          : activeRun.mode === 'remove'
                            ? 'Removing...'
                            : percent !== null
                              ? `${percent}%`
                              : '...'}
                      </div>
                      {activeRun.mode !== 'remove' && (
                        <button
                          type="button"
                          className="clickable-icon"
                          aria-label="Cancel indexing"
                          onClick={() => plugin.cancelVaultIndex(stat.model)}
                          disabled={activeRun.cancelling}
                        >
                          <X size={14} />
                        </button>
                      )}
                    </td>
                  ) : (
                    <td className="smtcmp-settings-embedding-db-manage-actions">
                      <button
                        type="button"
                        className="clickable-icon"
                        aria-label="Rebuild index"
                        onClick={() => void handleRebuildIndex(stat.model)}
                      >
                        <PickaxeIcon size={16} />
                      </button>
                      <button
                        type="button"
                        className="clickable-icon"
                        aria-label="Remove index"
                        onClick={() => handleRemoveIndex(stat)}
                      >
                        <Trash2 size={16} />
                      </button>
                    </td>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}
