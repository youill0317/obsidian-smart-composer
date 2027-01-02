import { Edit, Trash2 } from 'lucide-react'
import { App, Notice } from 'obsidian'
import { useCallback, useEffect, useMemo, useState } from 'react'

import {
  DEFAULT_TEMPLATES,
  DefaultTemplateDefinition,
} from '../../../database/json/template/defaultTemplates'
import { TemplateManager } from '../../../database/json/template/TemplateManager'
import { TemplateMetadata } from '../../../database/json/template/types'
import { ObsidianButton } from '../../common/ObsidianButton'
import { ConfirmModal } from '../../modals/ConfirmModal'
import {
  CreateTemplateModal,
  EditTemplateModal,
} from '../../modals/TemplateFormModal'

type TemplateSectionProps = {
  app: App
}

export function TemplateSection({ app }: TemplateSectionProps) {
  const templateManager = useMemo(() => new TemplateManager(app), [app])

  const [templateList, setTemplateList] = useState<TemplateMetadata[]>([])
  const [isLoading, setIsLoading] = useState(false)
  const [hasLoaded, setHasLoaded] = useState(false)

  const fetchTemplateList = useCallback(async () => {
    setIsLoading(true)
    try {
      setTemplateList(await templateManager.listTemplates())
      setHasLoaded(true)
    } catch (error) {
      console.error('Failed to fetch template list:', error)
      new Notice(
        'Failed to load templates. Please try refreshing the settings.',
      )
      setTemplateList([])
      setHasLoaded(false)
    } finally {
      setIsLoading(false)
    }
  }, [templateManager])

  const missingDefaultTemplates = useMemo(() => {
    if (isLoading || !hasLoaded) {
      return []
    }
    return DEFAULT_TEMPLATES.filter(
      (defaultTemplate) =>
        !templateList.some(
          (template) =>
            template.id === defaultTemplate.id ||
            template.name === defaultTemplate.name,
        ),
    )
  }, [hasLoaded, isLoading, templateList])

  const handleRestoreDefault = useCallback(
    async (defaultTemplate: DefaultTemplateDefinition) => {
      try {
        const restored = await templateManager.restoreDefaultTemplate(
          defaultTemplate.id,
        )
        if (restored) {
          new Notice(`Template restored: ${restored.name}`)
        }
        await fetchTemplateList()
      } catch (error) {
        console.error('Failed to restore default template:', error)
        new Notice('Failed to restore template. Please try again.')
      }
    },
    [fetchTemplateList, templateManager],
  )

  const handleCreate = useCallback(() => {
    new CreateTemplateModal({
      app,
      selectedSerializedNodes: null,
      onSubmit: fetchTemplateList,
    }).open()
  }, [fetchTemplateList, app])

  const handleEdit = useCallback(
    (template: TemplateMetadata) => {
      new EditTemplateModal({
        app,
        templateId: template.id,
        onSubmit: fetchTemplateList,
      }).open()
    },
    [fetchTemplateList, app],
  )

  const handleDelete = useCallback(
    (template: TemplateMetadata) => {
      const message = `Are you sure you want to delete template "${template.name}"?`
      new ConfirmModal(app, {
        title: 'Delete Template',
        message: message,
        ctaText: 'Delete',
        onConfirm: async () => {
          try {
            await templateManager.deleteTemplate(template.id)
            fetchTemplateList()
          } catch (error) {
            console.error('Failed to delete template:', error)
            new Notice('Failed to delete template. Please try again.')
          }
        },
      }).open()
    },
    [templateManager, fetchTemplateList, app],
  )

  useEffect(() => {
    fetchTemplateList()
  }, [fetchTemplateList])

  return (
    <div className="smtcmp-settings-section">
      <div className="smtcmp-settings-header">Prompt Templates</div>

      <div className="smtcmp-settings-sub-header">Saved Templates</div>
      <div className="smtcmp-settings-desc-container">
        <div className="smtcmp-settings-desc">
          Prompts inserted in chat with /template-name
        </div>
        <div className="smtcmp-settings-actions">
          {missingDefaultTemplates.map((defaultTemplate) => (
            <ObsidianButton
              key={defaultTemplate.id}
              text={`Add ${defaultTemplate.name} Template`}
              onClick={() => {
                void handleRestoreDefault(defaultTemplate)
              }}
            />
          ))}
          <ObsidianButton text="Add Prompt Template" onClick={handleCreate} />
        </div>
      </div>

      <div className="smtcmp-templates-container">
        <div className="smtcmp-templates-header">
          <div>Name</div>
          <div>Actions</div>
        </div>
        {isLoading ? (
          <div className="smtcmp-templates-empty">Loading templates...</div>
        ) : templateList.length > 0 ? (
          templateList.map((template) => (
            <TemplateItem
              key={template.id}
              template={template}
              onDelete={() => {
                handleDelete(template)
              }}
              onEdit={() => {
                handleEdit(template)
              }}
            />
          ))
        ) : (
          <div className="smtcmp-templates-empty">No templates found</div>
        )}
      </div>
    </div>
  )
}

function TemplateItem({
  template,
  onEdit,
  onDelete,
}: {
  template: TemplateMetadata
  onEdit: () => void
  onDelete: () => void
}) {
  return (
    <div className="smtcmp-template">
      <div className="smtcmp-template-row">
        <div className="smtcmp-template-name">{template.name}</div>
        <div className="smtcmp-template-actions">
          <button
            className="clickable-icon"
            aria-label="Edit Template"
            onClick={onEdit}
          >
            <Edit size={16} />
          </button>
          <button
            className="clickable-icon"
            aria-label="Delete Template"
            onClick={onDelete}
          >
            <Trash2 size={16} />
          </button>
        </div>
      </div>
    </div>
  )
}
