import { App, Notice } from 'obsidian'

import { DEFAULT_EMBEDDING_MODELS } from '../../../../constants'
import { useSettings } from '../../../../contexts/settings-context'
import { getEmbeddingModelClient } from '../../../../core/rag/embedding'
import SmartComposerPlugin from '../../../../main'
import { ConfirmModal } from '../../../modals/ConfirmModal'
import { AddEmbeddingModelModal } from '../../modals/AddEmbeddingModelModal'

import { ModelsSubSectionTable } from './ModelsSubSectionTable'

type EmbeddingModelsSubSectionProps = {
  app: App
  plugin: SmartComposerPlugin
}

export function EmbeddingModelsSubSection({
  app,
  plugin,
}: EmbeddingModelsSubSectionProps) {
  const { settings, setSettings } = useSettings()

  const handleDeleteEmbeddingModel = async (modelId: string) => {
    if (modelId === settings.embeddingModelId) {
      new Notice(
        'Cannot remove model that is currently selected as Embedding Model',
      )
      return
    }

    const message =
      `Are you sure you want to delete embedding model "${modelId}"?\n\n` +
      `This will also delete all embeddings generated using this model from the database.`

    new ConfirmModal(app, {
      title: 'Delete Embedding Model',
      message: message,
      ctaText: 'Delete',
      onConfirm: async () => {
        const vectorManager = await plugin.getVectorManager()
        const embeddingStats = await vectorManager.getEmbeddingStats()
        const embeddingStat = embeddingStats.find((v) => v.model === modelId)

        if (embeddingStat?.rowCount && embeddingStat.rowCount > 0) {
          // only clear when there's data
          const embeddingModelClient = getEmbeddingModelClient({
            settings,
            embeddingModelId: modelId,
          })
          await vectorManager.clearAllVectors(embeddingModelClient)
        }

        await setSettings((current) => ({
          ...current,
          embeddingModels: [...current.embeddingModels].filter(
            (v) => v.id !== modelId,
          ),
        }))
      },
    }).open()
  }

  return (
    <ModelsSubSectionTable
      title="Embedding Models"
      description="Models used for generating embeddings for RAG"
      onAddCustomModel={() => new AddEmbeddingModelModal(app, plugin).open()}
      customColumnHeader="Dimension"
      models={settings.embeddingModels}
      defaultModels={DEFAULT_EMBEDDING_MODELS}
      renderCustomCell={(embeddingModel) => embeddingModel.dimension}
      onDeleteModel={handleDeleteEmbeddingModel}
    />
  )
}
