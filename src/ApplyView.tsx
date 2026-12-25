import { TFile, View, WorkspaceLeaf } from 'obsidian'
import { Root, createRoot } from 'react-dom/client'

import ApplyViewRoot from './components/apply-view/ApplyViewRoot'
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

export class ApplyView extends View {
  private root: Root | null = null

  private state: ApplyViewState | null = null

  private stateVersion = 0

  constructor(leaf: WorkspaceLeaf) {
    super(leaf)
  }

  getViewType() {
    return APPLY_VIEW_TYPE
  }

  getDisplayText() {
    return `Applying: ${this.state?.file?.name ?? ''}`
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
          state={this.state}
          close={() => this.leaf.detach()}
          onFileRenamed={this.handleFileRenamed}
        />
      </AppProvider>,
    )
  }
}
