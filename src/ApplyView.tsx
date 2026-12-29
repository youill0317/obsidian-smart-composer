import { Scope, TFile, View, WorkspaceLeaf } from 'obsidian'
import { createRef } from 'react'
import { Root, createRoot } from 'react-dom/client'

import ApplyViewRoot, {
  ApplyViewActions,
} from './components/apply-view/ApplyViewRoot'
import { APPLY_VIEW_TYPE } from './constants'
import { AppProvider } from './contexts/app-context'
import { ApplyTruncationWarning } from './utils/chat/apply'

export type ApplyViewState = {
  file: TFile
  originalContent: string
  originalMtime?: number
  newContent: string
  truncationWarning?: ApplyTruncationWarning
}

export function isValidApplyViewState(state: unknown): state is ApplyViewState {
  if (!state || typeof state !== 'object') {
    return false
  }
  const candidate = state as Partial<ApplyViewState>
  return (
    candidate.file instanceof TFile &&
    typeof candidate.originalContent === 'string' &&
    typeof candidate.newContent === 'string'
  )
}

export class ApplyView extends View {
  private root: Root | null = null

  private state: ApplyViewState | null = null

  private stateVersion = 0

  private actionsRef = createRef<ApplyViewActions>()

  constructor(leaf: WorkspaceLeaf) {
    super(leaf)
    this.scope = new Scope(this.app?.scope)
    this.registerKeyboardShortcuts(this.scope)
  }

  private registerKeyboardShortcuts(scope: Scope) {
    scope.register(['Alt'], 'ArrowUp', () => {
      if (!this.actionsRef.current) return
      this.actionsRef.current.prevDiff()
      return false
    })
    scope.register(['Alt'], 'ArrowDown', () => {
      if (!this.actionsRef.current) return
      this.actionsRef.current.nextDiff()
      return false
    })
    scope.register(['Mod', 'Shift'], 'y', () => {
      if (!this.actionsRef.current) return
      this.actionsRef.current.acceptIncoming()
      return false
    })
    scope.register(['Mod', 'Shift'], 'n', () => {
      if (!this.actionsRef.current) return
      this.actionsRef.current.rejectIncoming()
      return false
    })
    scope.register(['Mod'], 'z', () => {
      if (!this.actionsRef.current) return
      this.actionsRef.current.undo()
      return false
    })
    scope.register(['Mod'], 'Enter', () => {
      if (!this.actionsRef.current) return
      this.actionsRef.current.acceptAll()
      return false
    })
    scope.register([], 'Escape', () => {
      this.cancel()
      return false
    })
  }

  prevDiff() {
    this.actionsRef.current?.prevDiff()
  }

  nextDiff() {
    this.actionsRef.current?.nextDiff()
  }

  acceptIncoming() {
    this.actionsRef.current?.acceptIncoming()
  }

  rejectIncoming() {
    this.actionsRef.current?.rejectIncoming()
  }

  undo() {
    this.actionsRef.current?.undo()
  }

  acceptAll() {
    this.actionsRef.current?.acceptAll()
  }

  cancel() {
    if (this.actionsRef.current) {
      this.actionsRef.current.cancel()
      return
    }
    this.leaf.detach()
  }

  getViewType() {
    return APPLY_VIEW_TYPE
  }

  getDisplayText() {
    if (!this.state?.file?.name) {
      return 'Apply review'
    }
    return `Applying: ${this.state.file.name}`
  }

  getFilePath(): string | null {
    return this.state?.file?.path ?? null
  }

  async setState(state: unknown) {
    if (!isValidApplyViewState(state)) {
      this.state = null
      this.leaf.detach()
      return
    }
    this.state = state
    this.stateVersion += 1
    // Should render here because onOpen is called before setState
    this.render()
  }

  async onOpen() {
    this.root = createRoot(this.containerEl)
  }

  async onClose() {
    this.root?.unmount()
    this.root = null
  }

  private handleFileRenamed = (file: TFile) => {
    if (!this.state) return
    this.state = {
      ...this.state,
      file,
    }
    const leaf = this.leaf as WorkspaceLeaf & { updateHeader?: () => void }
    leaf.updateHeader?.()
  }

  async render() {
    if (!this.root || !this.state) return
    this.root.render(
      <AppProvider app={this.app}>
        <ApplyViewRoot
          key={this.stateVersion}
          ref={this.actionsRef}
          state={this.state}
          close={() => this.leaf.detach()}
          onFileRenamed={this.handleFileRenamed}
        />
      </AppProvider>,
    )
  }
}
