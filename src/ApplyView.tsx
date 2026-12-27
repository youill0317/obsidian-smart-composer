import { Scope, TFile, View, WorkspaceLeaf } from 'obsidian'
import { createRef } from 'react'
import { Root, createRoot } from 'react-dom/client'

import { getFileNameFromPath } from './components/apply-view/apply-guards'
import ApplyViewRoot, {
  ApplyViewActions,
} from './components/apply-view/ApplyViewRoot'
import { APPLY_VIEW_TYPE } from './constants'
import { AppProvider } from './contexts/app-context'
import { ApplyTruncationWarning } from './utils/chat/apply'

export type ApplyViewState = (
  | {
      file: TFile
      targetPath?: string
    }
  | {
      file?: undefined
      targetPath: string
    }
) & {
  originalContent: string
  originalMtime?: number
  newContent: string
  truncationWarning?: ApplyTruncationWarning
  onCommit?: (savedFile: TFile) => Promise<void> | void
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
      if (!this.actionsRef.current) return
      this.actionsRef.current.cancel()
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
    this.actionsRef.current?.cancel()
  }

  getViewType() {
    return APPLY_VIEW_TYPE
  }

  getDisplayText() {
    if (!this.state) return 'Applying: '
    const name =
      this.state.file?.name ?? getFileNameFromPath(this.state.targetPath ?? '')
    return `Applying: ${name}`
  }

  async setState(state: ApplyViewState) {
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
  }

  private handleFileRenamed = (file: TFile) => {
    if (!this.state) return
    this.state = {
      ...this.state,
      file,
      targetPath: file.path,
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
