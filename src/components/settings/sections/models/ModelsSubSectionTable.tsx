import { Trash2 } from 'lucide-react'
import { ReactNode } from 'react'

import { ObsidianButton } from '../../../common/ObsidianButton'

export type ModelTableItem = {
  id: string
  providerId: string
  model: string
}

export function canDeleteCustomModel(
  modelId: string,
  defaultModels: readonly { id: string }[],
): boolean {
  return !defaultModels.some((v) => v.id === modelId)
}

type ModelsSubSectionTableProps<T extends ModelTableItem> = {
  title: string
  description: string
  onAddCustomModel: () => void
  colgroup?: ReactNode
  customColumnHeader: string
  models: readonly T[]
  defaultModels: readonly { id: string }[]
  renderCustomCell: (model: T) => ReactNode
  renderExtraActions?: (model: T) => ReactNode
  onDeleteModel: (modelId: string) => void
}

export function ModelsSubSectionTable<T extends ModelTableItem>({
  title,
  description,
  onAddCustomModel,
  colgroup,
  customColumnHeader,
  models,
  defaultModels,
  renderCustomCell,
  renderExtraActions,
  onDeleteModel,
}: ModelsSubSectionTableProps<T>) {
  return (
    <div>
      <div className="smtcmp-settings-sub-header">{title}</div>
      <div className="smtcmp-settings-desc-container">
        <div className="smtcmp-settings-desc">{description}</div>
        <ObsidianButton text="Add custom model" onClick={onAddCustomModel} />
      </div>

      <div className="smtcmp-settings-table-container">
        <table className="smtcmp-settings-table">
          {colgroup}
          <thead>
            <tr>
              <th>ID</th>
              <th>Provider ID</th>
              <th>Model</th>
              <th>{customColumnHeader}</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {models.map((model) => (
              <tr key={model.id}>
                <td>{model.id}</td>
                <td>{model.providerId}</td>
                <td>{model.model}</td>
                <td>{renderCustomCell(model)}</td>
                <td>
                  <div className="smtcmp-settings-actions">
                    {renderExtraActions?.(model)}
                    {canDeleteCustomModel(model.id, defaultModels) && (
                      <button
                        onClick={() => onDeleteModel(model.id)}
                        className="clickable-icon"
                      >
                        <Trash2 />
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
