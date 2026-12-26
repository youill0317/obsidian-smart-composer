import { Extension, StateField } from '@codemirror/state'
import { EditorView, Tooltip } from '@codemirror/view'
import { App, Editor, MarkdownView, Notice, editorInfoField } from 'obsidian'
import { v4 as uuidv4 } from 'uuid'

import { ApplyViewState } from '../../ApplyView'
import { APPLY_VIEW_TYPE } from '../../constants'
import {
  SettingsSetter,
  SmartComposerSettings,
} from '../../settings/schema/setting.types'
import { MentionableBlockData } from '../../types/mentionable'
import { isAbortError } from '../../utils/chat/apply'
import {
  ClassifiedError,
  classifyError,
} from '../../utils/diagnostics/error-classifier'
import { getMentionableBlockData } from '../../utils/obsidian'
import { getChatModelClient } from '../llm/manager'

import {
  QuickAskFieldState,
  closeQuickAskEffect,
  createQuickAskEditorExtension,
  openQuickAskEffect,
} from './inlineQuickAskEditorExtension'
import {
  QuickAskAnchor,
  QuickAskModelOption,
  QuickAskPanelActions,
  QuickAskSessionSnapshot,
  QuickAskStatus,
  QuickAskTurn,
  buildQuickAskMessages,
  formatQuickAskHandoffPrompt,
  getLatestAssistantOutput,
} from './quickAskTypes'

type QuickAskSession = {
  sessionId: string
  view: EditorView
  anchor: QuickAskAnchor
  selectedText: string
  modelId: string
  turns: QuickAskTurn[]
  status: QuickAskStatus
  error: ClassifiedError | null
  lastFailedPrompt: string | null
  abortController: AbortController | null
  requestId: number
  listeners: Set<() => void>
}

export type InlineQuickAskSendToChatPayload = {
  selectedBlock?: MentionableBlockData
  promptText?: string
}

export type InlineQuickAskControllerDeps = {
  app: App
  getSettings: () => SmartComposerSettings
  setSettings: SettingsSetter
  openSettings: () => void
  onAddSelectionToChat: (editor: Editor, view: MarkdownView) => Promise<void>
  onSendToChat: (payload: InlineQuickAskSendToChatPayload) => Promise<void>
  getModelClient?: typeof getChatModelClient
  copyToClipboard?: (text: string) => Promise<void>
}

export class InlineQuickAskController {
  readonly editorExtension: Extension
  readonly quickAskField: StateField<QuickAskFieldState | null>
  readonly selectionToolbarField: StateField<Tooltip | null>

  private readonly getViews: () => Set<EditorView>
  private readonly refreshToolbarsFn: () => void
  private readonly closeAllViewsFn: () => void
  private readonly sessions = new Map<string, QuickAskSession>()
  private readonly viewToSessionId = new Map<EditorView, string>()

  constructor(private readonly deps: InlineQuickAskControllerDeps) {
    const ext = createQuickAskEditorExtension({
      isToolbarEnabled: () =>
        this.deps.getSettings().chatOptions.enableSelectionToolbar,
      onToolbarQuickAsk: (view) => this.openForView(view),
      onToolbarAddToChat: (view) => {
        void this.handleToolbarAddToChat(view)
      },
      getSessionSnapshot: (sessionId) => this.getSessionSnapshot(sessionId),
      subscribeSession: (sessionId, listener) =>
        this.subscribeSession(sessionId, listener),
      getPanelActions: (sessionId) => this.getPanelActions(sessionId),
      onWidgetDestroyed: (sessionId) => {
        const session = this.sessions.get(sessionId)
        if (!session) return
        const activeInView = session.view.state.field(this.quickAskField, false)
        if (!activeInView || activeInView.sessionId !== sessionId) {
          this.disposeSession(sessionId)
        }
      },
      onViewDestroyed: (view) => {
        const sessionId = this.viewToSessionId.get(view)
        if (sessionId) {
          this.disposeSession(sessionId)
        }
      },
      onEscape: (_view, sessionId) => {
        this.closeSession(sessionId, true)
      },
    })

    this.editorExtension = ext.extension
    this.quickAskField = ext.quickAskField
    this.selectionToolbarField = ext.selectionToolbarField
    this.getViews = ext.getViews
    this.refreshToolbarsFn = ext.refreshToolbars
    this.closeAllViewsFn = ext.closeAllViews
  }

  refreshToolbar(): void {
    this.refreshToolbarsFn()
  }

  openFromEditor(editor: Editor, markdownView: MarkdownView): string | null {
    const cmView = this.resolveEditorView(editor, markdownView)
    if (!cmView) return null
    return this.openForView(cmView)
  }

  openForView(view: EditorView): string {
    const existingSessionId = this.viewToSessionId.get(view)
    if (existingSessionId) {
      this.disposeSession(existingSessionId)
    }

    const selection = view.state.selection.main
    const anchor: QuickAskAnchor = {
      from: selection.from,
      to: selection.to,
      hasSelection: !selection.empty,
    }
    const selectedText = anchor.hasSelection
      ? view.state.doc.sliceString(anchor.from, anchor.to)
      : ''

    const settings = this.deps.getSettings()
    const availableModels = this.getAvailableModels(settings)
    const defaultModelId =
      availableModels.find((m) => m.id === settings.chatModelId)?.id ??
      availableModels[0]?.id ??
      settings.chatModelId

    const sessionId = uuidv4()
    const session: QuickAskSession = {
      sessionId,
      view,
      anchor,
      selectedText,
      modelId: defaultModelId,
      turns: [],
      status: 'idle',
      error: null,
      lastFailedPrompt: null,
      abortController: null,
      requestId: 0,
      listeners: new Set(),
    }

    this.sessions.set(sessionId, session)
    this.viewToSessionId.set(view, sessionId)

    view.dispatch({
      effects: openQuickAskEffect.of({ sessionId, anchor }),
    })

    return sessionId
  }

  getSessionSnapshot(sessionId: string): QuickAskSessionSnapshot | null {
    const session = this.sessions.get(sessionId)
    if (!session) return null

    const liveField = session.view.state.field(this.quickAskField, false)
    const anchor =
      liveField && liveField.sessionId === sessionId
        ? liveField.anchor
        : session.anchor
    session.anchor = anchor

    const settings = this.deps.getSettings()
    const availableModels = this.getAvailableModels(settings)
    const modelId =
      availableModels.some((m) => m.id === session.modelId) ||
      availableModels.length === 0
        ? session.modelId
        : availableModels[0].id

    return {
      sessionId: session.sessionId,
      anchor,
      selectedText: session.selectedText,
      modelId,
      availableModels,
      turns: [...session.turns],
      status: session.status,
      error: session.error,
      lastFailedPrompt: session.lastFailedPrompt,
    }
  }

  subscribeSession(sessionId: string, listener: () => void): () => void {
    const session = this.sessions.get(sessionId)
    if (!session) return () => {}
    session.listeners.add(listener)
    return () => {
      session.listeners.delete(listener)
    }
  }

  setModel(sessionId: string, modelId: string): void {
    const session = this.sessions.get(sessionId)
    if (!session) return
    session.modelId = modelId
    this.notify(session)
  }

  async submitPrompt(
    sessionId: string,
    prompt: string,
    modelId?: string,
  ): Promise<void> {
    const session = this.sessions.get(sessionId)
    if (!session) return

    const trimmedPrompt = prompt.trim()
    if (!trimmedPrompt) return

    if (modelId) {
      session.modelId = modelId
    }

    // Abort any in-flight stream for this session before starting a new turn.
    session.abortController?.abort()

    const abortController = new AbortController()
    const requestId = ++session.requestId
    session.abortController = abortController
    session.status = 'streaming'
    session.error = null
    session.lastFailedPrompt = null

    const priorTurns = session.turns.filter(
      (turn) => turn.content.trim().length > 0,
    )
    const userTurn: QuickAskTurn = { role: 'user', content: trimmedPrompt }
    const assistantTurn: QuickAskTurn = { role: 'assistant', content: '' }
    session.turns = [...priorTurns, userTurn, assistantTurn]
    this.notify(session)

    const isCurrent = () =>
      this.sessions.get(sessionId) === session &&
      session.requestId === requestId &&
      !abortController.signal.aborted

    try {
      const settings = this.deps.getSettings()
      const resolveClient = this.deps.getModelClient ?? getChatModelClient
      const { providerClient, model } = resolveClient({
        modelId: session.modelId,
        settings,
        setSettings: this.deps.setSettings,
      })

      const messages = buildQuickAskMessages({
        selectedText: session.selectedText,
        turns: [...priorTurns, userTurn],
        systemPrompt: settings.systemPrompt,
      })

      const stream = await providerClient.streamResponse(
        model,
        {
          model: model.model,
          messages,
          stream: true,
        },
        { signal: abortController.signal },
      )

      for await (const chunk of stream) {
        if (!isCurrent()) break
        const delta = chunk.choices?.[0]?.delta?.content
        if (delta) {
          assistantTurn.content += delta
          this.notify(session)
        }
      }

      if (!isCurrent()) return
      session.status = 'idle'
      session.abortController = null
      this.notify(session)
    } catch (error) {
      if (this.sessions.get(sessionId) !== session) return
      if (session.requestId !== requestId) return

      session.abortController = null
      if (isAbortError(error) || abortController.signal.aborted) {
        // Keep any partial streamed text, remove empty assistant placeholder.
        if (assistantTurn.content.length === 0) {
          session.turns = session.turns.slice(0, -1)
        }
        session.status = 'idle'
        this.notify(session)
        return
      }

      // Remove empty assistant placeholder and user turn on failure so retry is clean.
      if (assistantTurn.content.length === 0) {
        session.turns = priorTurns
      }
      session.status = 'error'
      session.error = classifyError(error)
      session.lastFailedPrompt = trimmedPrompt
      this.notify(session)
    }
  }

  cancelStream(sessionId: string): void {
    const session = this.sessions.get(sessionId)
    if (!session || !session.abortController) return
    session.abortController.abort()
    session.abortController = null
    if (
      session.turns.length > 0 &&
      session.turns[session.turns.length - 1].role === 'assistant' &&
      session.turns[session.turns.length - 1].content.length === 0
    ) {
      session.turns = session.turns.slice(0, -1)
    }
    session.status = 'idle'
    this.notify(session)
  }

  retryLastPrompt(sessionId: string): void {
    const session = this.sessions.get(sessionId)
    if (!session || !session.lastFailedPrompt) return
    void this.submitPrompt(sessionId, session.lastFailedPrompt, session.modelId)
  }

  async replaceSelection(sessionId: string): Promise<boolean> {
    return this.openApplyViewForSession(sessionId, 'replace')
  }

  async insertAtCursor(sessionId: string): Promise<boolean> {
    return this.openApplyViewForSession(sessionId, 'insert')
  }

  private async openApplyViewForSession(
    sessionId: string,
    mode: 'replace' | 'insert',
  ): Promise<boolean> {
    const session = this.sessions.get(sessionId)
    if (!session) return false

    const output = getLatestAssistantOutput(session.turns)
    if (!output) return false

    const anchor = this.getLiveAnchor(session)
    if (mode === 'replace' && !anchor.hasSelection) return false

    const markdownView = this.resolveMarkdownView(session.view)
    const targetFile = markdownView?.file
    if (!targetFile) {
      new Notice('Cannot open Apply View: no active note file found.')
      return false
    }

    const originalContent = session.view.state.doc.toString()
    const docLength = originalContent.length
    let newContent: string
    if (mode === 'replace') {
      const from = Math.max(0, Math.min(anchor.from, docLength))
      const to = Math.max(from, Math.min(anchor.to, docLength))
      newContent =
        originalContent.slice(0, from) + output + originalContent.slice(to)
    } else {
      const offset = Math.max(0, Math.min(anchor.to, docLength))
      newContent =
        originalContent.slice(0, offset) +
        output +
        originalContent.slice(offset)
    }

    try {
      if (typeof markdownView.save === 'function') {
        await markdownView.save()
      }
      await this.deps.app.workspace.getLeaf(true).setViewState({
        type: APPLY_VIEW_TYPE,
        active: true,
        state: {
          file: targetFile,
          originalContent,
          originalMtime: targetFile.stat?.mtime,
          newContent,
        } satisfies ApplyViewState,
      })
    } catch (error) {
      console.error('Failed to open Apply View from Quick Ask:', error)
      new Notice('Failed to open Apply View.')
      return false
    }

    this.closeSession(sessionId, false)
    return true
  }

  async copyResult(sessionId: string): Promise<boolean> {
    const session = this.sessions.get(sessionId)
    if (!session) return false

    const output = getLatestAssistantOutput(session.turns)
    if (!output) return false

    try {
      if (this.deps.copyToClipboard) {
        await this.deps.copyToClipboard(output)
      } else {
        await navigator.clipboard.writeText(output)
      }
      return true
    } catch (error) {
      console.error('Failed to copy Quick Ask output:', error)
      new Notice('Failed to copy to clipboard')
      return false
    }
  }

  async sendToChat(sessionId: string, draftPrompt = ''): Promise<void> {
    const session = this.sessions.get(sessionId)
    if (!session) return

    const anchor = this.getLiveAnchor(session)
    const markdownView = this.resolveMarkdownView(session.view)
    let selectedBlock: MentionableBlockData | undefined

    if (
      markdownView?.editor &&
      anchor.hasSelection &&
      anchor.from < anchor.to
    ) {
      const editor = markdownView.editor
      if (!editor.getSelection()) {
        editor.setSelection(
          editor.offsetToPos(anchor.from),
          editor.offsetToPos(anchor.to),
        )
      }
      selectedBlock =
        (await getMentionableBlockData(editor, markdownView)) ?? undefined
    }

    const promptText = formatQuickAskHandoffPrompt(session.turns, draftPrompt)
    this.closeSession(sessionId, false)

    await this.deps.onSendToChat({
      selectedBlock,
      promptText: promptText || undefined,
    })
  }

  closeSession(sessionId: string, returnFocus = false): void {
    const session = this.sessions.get(sessionId)
    if (!session) return

    const view = session.view
    this.disposeSession(sessionId)

    const activeField = view.state.field(this.quickAskField, false)
    if (activeField && activeField.sessionId === sessionId) {
      view.dispatch({ effects: closeQuickAskEffect.of(null) })
    }
    if (returnFocus) {
      view.focus()
    }
  }

  cleanup(): void {
    for (const session of this.sessions.values()) {
      session.abortController?.abort()
      session.abortController = null
      session.listeners.clear()
    }
    this.sessions.clear()
    this.viewToSessionId.clear()
    this.closeAllViewsFn()
  }

  private disposeSession(sessionId: string): void {
    const session = this.sessions.get(sessionId)
    if (!session) return
    session.abortController?.abort()
    session.abortController = null
    session.listeners.clear()
    this.sessions.delete(sessionId)
    if (this.viewToSessionId.get(session.view) === sessionId) {
      this.viewToSessionId.delete(session.view)
    }
  }

  private getLiveAnchor(session: QuickAskSession): QuickAskAnchor {
    const activeField = session.view.state.field(this.quickAskField, false)
    if (activeField && activeField.sessionId === session.sessionId) {
      return activeField.anchor
    }
    return session.anchor
  }

  private getPanelActions(sessionId: string): QuickAskPanelActions {
    return {
      onSubmit: (prompt, modelId) => {
        void this.submitPrompt(sessionId, prompt, modelId)
      },
      onCancelStream: () => this.cancelStream(sessionId),
      onRetry: () => this.retryLastPrompt(sessionId),
      onModelChange: (modelId) => this.setModel(sessionId, modelId),
      onReplaceSelection: () => {
        void this.replaceSelection(sessionId)
      },
      onInsertAtCursor: () => {
        void this.insertAtCursor(sessionId)
      },
      onCopy: () => this.copyResult(sessionId),
      onSendToChat: (draftPrompt) => {
        void this.sendToChat(sessionId, draftPrompt)
      },
      onClose: () => this.closeSession(sessionId, true),
      onOpenSettings: () => this.deps.openSettings(),
    }
  }

  private async handleToolbarAddToChat(view: EditorView): Promise<void> {
    const markdownView = this.resolveMarkdownView(view)
    if (!markdownView?.editor) return
    await this.deps.onAddSelectionToChat(markdownView.editor, markdownView)
  }

  private resolveEditorView(
    editor: Editor,
    markdownView: MarkdownView,
  ): EditorView | null {
    const cm = (editor as unknown as { cm?: EditorView }).cm
    if (cm) return cm

    for (const view of this.getViews()) {
      const info = view.state.field(editorInfoField, false)
      if (info === markdownView || info?.editor === editor) {
        return view
      }
    }
    return null
  }

  private resolveMarkdownView(view: EditorView): MarkdownView | null {
    const info = view.state.field(editorInfoField, false)
    if (info instanceof MarkdownView) {
      return info
    }
    return this.deps.app.workspace.getActiveViewOfType(MarkdownView)
  }

  private getAvailableModels(
    settings: SmartComposerSettings,
  ): QuickAskModelOption[] {
    return settings.chatModels
      .filter(({ enable }) => enable ?? true)
      .map((model) => ({
        id: model.id,
        name: model.id,
      }))
  }

  private notify(session: QuickAskSession): void {
    session.listeners.forEach((listener) => listener())
  }
}
