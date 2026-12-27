import { App } from 'obsidian'

import { ReactModal } from '../common/ReactModal'

export type OcrBatchConflictChoice = 'overwrite' | 'skip' | 'cancel'

export const MAX_CONFLICT_PREVIEW_PATHS = 5

type OcrBatchConflictModalProps = {
  conflictingPaths: string[]
  onChoose: (choice: OcrBatchConflictChoice) => void
  onClose: () => void
}

export class OcrBatchConflictModal extends ReactModal<OcrBatchConflictModalProps> {
  constructor(
    app: App,
    conflictingPaths: string[],
    onChoose: (choice: OcrBatchConflictChoice) => void,
  ) {
    super({
      app,
      Component: OcrBatchConflictModalComponent,
      props: {
        conflictingPaths,
        onChoose,
      },
      options: {
        title: 'Existing OCR notes found',
      },
    })
  }
}

/**
 * Opens an upfront batch conflict modal and resolves to 'overwrite', 'skip',
 * or 'cancel' (also resolved on Esc, close button, or clicking outside).
 */
export function promptOcrBatchConflictPolicy(
  app: App,
  conflictingPaths: string[],
): Promise<OcrBatchConflictChoice> {
  return new Promise((resolve) => {
    let settled = false
    const settle = (choice: OcrBatchConflictChoice) => {
      if (settled) return
      settled = true
      resolve(choice)
    }

    const modal = new OcrBatchConflictModal(app, conflictingPaths, settle)
    const onClose = modal.onClose.bind(modal)
    modal.onClose = () => {
      onClose()
      // Button handlers close the modal before calling onChoose.
      window.setTimeout(() => settle('cancel'), 0)
    }
    modal.open()
  })
}

function OcrBatchConflictModalComponent({
  conflictingPaths,
  onChoose,
  onClose,
}: OcrBatchConflictModalProps) {
  const visiblePaths = conflictingPaths.slice(0, MAX_CONFLICT_PREVIEW_PATHS)
  const remainingCount = conflictingPaths.length - visiblePaths.length
  const count = conflictingPaths.length

  return (
    <div>
      <p>
        {count === 1
          ? '1 output note already exists:'
          : `${count} output notes already exist:`}
      </p>
      <ul>
        {visiblePaths.map((path) => (
          <li key={path}>{path}</li>
        ))}
        {remainingCount > 0 && <li>and {remainingCount} more</li>}
      </ul>
      <p>Choose how to handle existing notes for this batch:</p>
      <div className="modal-button-container">
        <button
          className="mod-warning"
          onClick={() => {
            onClose()
            onChoose('overwrite')
          }}
        >
          Overwrite all
        </button>
        <button
          className="mod-cta"
          onClick={() => {
            onClose()
            onChoose('skip')
          }}
        >
          Skip existing
        </button>
        <button
          className="mod-cancel"
          onClick={() => {
            onClose()
            onChoose('cancel')
          }}
        >
          Cancel
        </button>
      </div>
    </div>
  )
}
