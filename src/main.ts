import {
  Editor,
  MarkdownFileInfo,
  MarkdownView,
  Menu,
  Notice,
  Platform,
  Plugin,
  TAbstractFile,
  TFile,
  requireApiVersion,
} from 'obsidian'

import { ApplyView } from './ApplyView'
import { ChatView } from './ChatView'
import { ChatProps } from './components/chat-view/Chat'
import { IndexProgress } from './components/chat-view/QueryProgress'
import { InstallerUpdateRequiredModal } from './components/modals/InstallerUpdateRequiredModal'
import { APPLY_VIEW_TYPE, CHAT_VIEW_TYPE } from './constants'
import { CliManager } from './core/cli/cliManager'
import { McpManager } from './core/mcp/mcpManager'
import { OcrBatchController } from './core/ocr/ocrBatch'
import { OcrConverter, isPdf } from './core/ocr/ocrConverter'
import { RAGEngine } from './core/rag/ragEngine'
import { RAGErrorSummary, classifyRAGError } from './core/rag/ragErrors'
import { ToolManager } from './core/tools/toolManager'
import { TranscriptionService } from './core/transcription/transcriptionService'
import { VoiceNoteGenerator } from './core/transcription/voiceNoteGenerator'
import { VoiceRecordingController } from './core/transcription/voiceRecordingController'
import { DatabaseManager } from './database/DatabaseManager'
import { PGLiteAbortedException } from './database/exception'
import { migrateToJsonDatabase } from './database/json/migrateToJsonDatabase'
import { migrateVectorsFromPglite } from './database/modules/vector/migrateFromPglite'
import { VectorManager } from './database/modules/vector/VectorManager'
import { VectorStore } from './database/modules/vector/VectorStore'
import { CredentialSettingsStore } from './settings/credentialSettingsStore'
import {
  SettingsUpdate,
  SmartComposerSettings,
} from './settings/schema/setting.types'
import { SmartComposerSettingTab } from './settings/SettingTab'
import { UpdateVaultIndexResult } from './types/embedding'
import { MentionableFile, MentionableFolder } from './types/mentionable'
import {
  BatchContextSource,
  getActiveMarkdownFile,
  getBatchContextNoticeMessage,
  isMarkdownTFile,
  resolveBatchContext,
} from './utils/chat/batch-context'
import { filterContextMenuMentionables } from './utils/chat/mentionable'
import { getMentionableBlockData, openPluginSettings } from './utils/obsidian'

export default class SmartComposerPlugin extends Plugin {
  private credentialStore: CredentialSettingsStore

  get settings(): SmartComposerSettings {
    return this.credentialStore.settings
  }

  get hasKeychain() {
    return this.credentialStore.hasKeychain
  }
  initialChatProps?: ChatProps // TODO: change this to use view state like ApplyView
  settingsChangeListeners: ((newSettings: SmartComposerSettings) => void)[] = []
  toolManager: ToolManager
  ocrConverter: OcrConverter
  ocrBatchController: OcrBatchController
  voiceRecordingController: VoiceRecordingController
  mcpManager: McpManager | null = null
  dbManager: DatabaseManager | null = null
  vectorManager: VectorManager | null = null
  ragEngine: RAGEngine | null = null
  private dbManagerInitPromise: Promise<DatabaseManager | null> | null = null
  private vectorManagerInitPromise: Promise<VectorManager> | null = null
  private ragEngineInitPromise: Promise<RAGEngine> | null = null
  private mcpManagerInitPromise: Promise<McpManager> | null = null
  private pendingMcpManager: McpManager | null = null
  private isUnloaded = false
  private timeoutIds: ReturnType<typeof setTimeout>[] = [] // Use ReturnType instead of number
  private pendingSettingsSection: 'rag' | null = null

  async onload() {
    this.isUnloaded = false
    await this.loadSettings()
    this.toolManager = new ToolManager(
      new CliManager(this.app, () => this.settings),
      () => this.getMcpManager(),
    )
    this.ocrConverter = new OcrConverter(this.app, () => this.settings)
    this.ocrBatchController = new OcrBatchController(
      this.app,
      this.ocrConverter,
    )
    this.voiceRecordingController = new VoiceRecordingController({
      app: this.app,
      statusBarEl: Platform.isMobile ? null : this.addStatusBarItem(),
      transcriptionService: new TranscriptionService(() => this.settings),
      voiceNoteGenerator: new VoiceNoteGenerator(
        () => this.settings,
        (update) => this.setSettings(update),
      ),
    })

    this.registerView(CHAT_VIEW_TYPE, (leaf) => new ChatView(leaf, this))
    this.registerHoverLinkSource(CHAT_VIEW_TYPE, {
      display: 'Smart Composer',
      defaultMod: true,
    })
    this.registerView(APPLY_VIEW_TYPE, (leaf) => new ApplyView(leaf))

    // This creates an icon in the left ribbon.
    this.addRibbonIcon('wand-sparkles', 'Open smart composer', () =>
      this.openChatView(),
    )

    this.addCommand({
      id: 'open-chat',
      name: 'Open chat',
      callback: () => this.openChatView(false),
    })

    // Keep the existing open-new-chat command ID to preserve user hotkeys
    this.addCommand({
      id: 'open-new-chat',
      name: 'New chat',
      callback: () => this.openChatView(true),
    })

    this.addCommand({
      id: 'stop-chat-generation',
      name: 'Stop chat generation',
      checkCallback: (checking: boolean) => {
        const activeView = this.app.workspace.getActiveViewOfType(ChatView)
        const chatView = activeView?.hasActiveGeneration()
          ? activeView
          : this.app.workspace
              .getLeavesOfType(CHAT_VIEW_TYPE)
              .map((leaf) => leaf.view)
              .find(
                (view): view is ChatView =>
                  view instanceof ChatView && view.hasActiveGeneration(),
              )
        if (!chatView) return false
        if (!checking) {
          chatView.stopGeneration()
        }
        return true
      },
    })

    this.addCommand({
      id: 'add-selection-to-chat',
      name: 'Add selection to chat',
      editorCallback: (
        editor: Editor,
        view: MarkdownView | MarkdownFileInfo,
      ) => {
        void this.addSelectionToChat(editor, view)
      },
    })

    this.addCommand({
      id: 'add-open-tabs-to-chat',
      name: 'Add open tabs to chat',
      callback: () => {
        void this.addBatchContextToChat('open-tabs')
      },
    })

    this.addCommand({
      id: 'add-linked-notes-to-chat',
      name: 'Add linked notes to chat',
      checkCallback: (checking: boolean) => {
        const activeFile = getActiveMarkdownFile(this.app)
        if (!activeFile) return false
        if (!checking) {
          void this.addBatchContextToChat('linked-notes', activeFile)
        }
        return true
      },
    })

    this.addCommand({
      id: 'add-backlinks-to-chat',
      name: 'Add backlinks to chat',
      checkCallback: (checking: boolean) => {
        const activeFile = getActiveMarkdownFile(this.app)
        if (!activeFile) return false
        if (!checking) {
          void this.addBatchContextToChat('backlinks', activeFile)
        }
        return true
      },
    })

    this.addCommand({
      id: 'rebuild-vault-index',
      name: 'Rebuild entire vault index',
      callback: async () => {
        await this.runVaultIndex({ reindexAll: true, showNotice: true })
      },
    })

    this.addCommand({
      id: 'update-vault-index',
      name: 'Update index for modified files',
      callback: async () => {
        await this.runVaultIndex({ reindexAll: false, showNotice: true })
      },
    })

    this.addCommand({
      id: 'apply-view-next-diff',
      name: 'Apply view: Next diff',
      checkCallback: (checking: boolean) => {
        const view = this.app.workspace.getActiveViewOfType(ApplyView)
        if (!view) return false
        if (!checking) {
          view.nextDiff()
        }
        return true
      },
    })

    this.addCommand({
      id: 'apply-view-prev-diff',
      name: 'Apply view: Previous diff',
      checkCallback: (checking: boolean) => {
        const view = this.app.workspace.getActiveViewOfType(ApplyView)
        if (!view) return false
        if (!checking) {
          view.prevDiff()
        }
        return true
      },
    })

    this.addCommand({
      id: 'apply-view-accept-incoming',
      name: 'Apply view: Accept incoming hunk',
      checkCallback: (checking: boolean) => {
        const view = this.app.workspace.getActiveViewOfType(ApplyView)
        if (!view) return false
        if (!checking) {
          view.acceptIncoming()
        }
        return true
      },
    })

    this.addCommand({
      id: 'apply-view-reject-incoming',
      name: 'Apply view: Reject incoming hunk',
      checkCallback: (checking: boolean) => {
        const view = this.app.workspace.getActiveViewOfType(ApplyView)
        if (!view) return false
        if (!checking) {
          view.rejectIncoming()
        }
        return true
      },
    })

    this.addCommand({
      id: 'apply-view-undo',
      name: 'Apply view: Undo last hunk decision',
      checkCallback: (checking: boolean) => {
        const view = this.app.workspace.getActiveViewOfType(ApplyView)
        if (!view) return false
        if (!checking) {
          view.undo()
        }
        return true
      },
    })

    this.addCommand({
      id: 'apply-view-accept-all',
      name: 'Apply view: Accept all changes',
      checkCallback: (checking: boolean) => {
        const view = this.app.workspace.getActiveViewOfType(ApplyView)
        if (!view) return false
        if (!checking) {
          view.acceptAll()
        }
        return true
      },
    })

    this.addCommand({
      id: 'apply-view-cancel',
      name: 'Apply view: Cancel apply',
      checkCallback: (checking: boolean) => {
        const view = this.app.workspace.getActiveViewOfType(ApplyView)
        if (!view) return false
        if (!checking) {
          view.cancel()
        }
        return true
      },
    })

    this.registerChatContextMenus()
    this.registerOcrEntryPoints()
    this.registerTranscriptionEntryPoints()
    this.registerEditorExtension(this.voiceRecordingController.editorExtension)
    // Voice notes of earlier sessions, once their notes can be found.
    this.app.workspace.onLayoutReady(() => {
      void this.voiceRecordingController.restore()
    })
    // The stored voice notes keep the paths of their notes.
    this.registerEvent(
      this.app.vault.on('rename', () =>
        this.voiceRecordingController.saveRuns(),
      ),
    )

    // This adds a settings tab so the user can configure various aspects of the plugin
    this.addSettingTab(new SmartComposerSettingTab(this.app, this))

    void this.migrateToJsonStorage()
  }

  onunload() {
    this.isUnloaded = true

    // clear all timers
    this.timeoutIds.forEach((id) => clearTimeout(id))
    this.timeoutIds = []

    this.voiceRecordingController?.cleanup()

    // RagEngine cleanup
    this.ragEngine?.cleanup()
    this.ragEngine = null

    // Promise cleanup
    this.dbManagerInitPromise = null
    this.vectorManagerInitPromise = null
    this.ragEngineInitPromise = null
    this.vectorManager = null

    // DatabaseManager cleanup
    this.dbManager?.cleanup()
    this.dbManager = null

    this.toolManager?.cli.cleanup()

    // McpManager cleanup
    this.mcpManagerInitPromise = null
    this.pendingMcpManager?.cleanup()
    this.pendingMcpManager = null
    this.mcpManager?.cleanup()
    this.mcpManager = null
  }

  async loadSettings() {
    const storage =
      requireApiVersion('1.11.5') &&
      typeof this.app.secretStorage?.getSecret === 'function' &&
      typeof this.app.secretStorage?.setSecret === 'function'
        ? this.app.secretStorage
        : undefined
    this.credentialStore = new CredentialSettingsStore(
      storage,
      (settings) => this.saveData(settings),
      (message) => {
        new Notice(message)
      },
      (settings) => {
        try {
          this.ragEngine?.setSettings(settings)
        } catch (error) {
          console.error('Failed to update RAG engine settings:', error)
        }
        for (const listener of [...this.settingsChangeListeners]) {
          try {
            listener(settings)
          } catch (error) {
            console.error('Error in settings change listener:', error)
          }
        }
      },
    )
    await this.credentialStore.load(await this.loadData())
  }

  async setSettings(update: SettingsUpdate) {
    try {
      await this.credentialStore.update(update)
    } catch {
      new Notice('Smart Composer settings could not be saved. Please retry.')
      throw new Error('Smart Composer settings could not be saved.')
    }
  }

  addSettingsChangeListener(
    listener: (newSettings: SmartComposerSettings) => void,
  ) {
    this.settingsChangeListeners.push(listener)
    return () => {
      this.settingsChangeListeners = this.settingsChangeListeners.filter(
        (l) => l !== listener,
      )
    }
  }

  openSettings(section?: 'rag') {
    this.pendingSettingsSection = section ?? null
    openPluginSettings(this.app, this.manifest.id)
    if (section === 'rag') {
      requestAnimationFrame(() => {
        const el = document.getElementById('smtcmp-rag-section')
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'start' })
          this.pendingSettingsSection = null
        }
      })
    }
  }

  consumePendingSettingsSection(section: 'rag'): boolean {
    if (this.pendingSettingsSection === section) {
      this.pendingSettingsSection = null
      return true
    }
    return false
  }

  async runVaultIndex(options: {
    reindexAll: boolean
    showNotice?: boolean
    onProgress?: (progress: IndexProgress) => void
  }): Promise<{
    result?: UpdateVaultIndexResult
    error?: RAGErrorSummary
  }> {
    const notice = options.showNotice
      ? new Notice(
          options.reindexAll
            ? 'Rebuilding vault index...'
            : 'Updating vault index...',
          0,
        )
      : null
    let noticeDurationMs = 1500
    try {
      const ragEngine = await this.getRAGEngine()
      const result = await ragEngine.updateVaultIndex(
        { reindexAll: options.reindexAll },
        (queryProgress) => {
          if (queryProgress.type === 'indexing') {
            options.onProgress?.(queryProgress.indexProgress)
            if (notice) {
              const { completedChunks, totalChunks } =
                queryProgress.indexProgress
              notice.setMessage(
                `Indexing chunks: ${completedChunks} / ${totalChunks}${
                  queryProgress.indexProgress.waitingForRateLimit
                    ? '\n(waiting for rate limit to reset)'
                    : ''
                }`,
              )
            }
          }
        },
      )
      if (result.errorSummary) {
        noticeDurationMs = 5000
        notice?.setMessage(result.errorSummary.message)
        return { result, error: result.errorSummary }
      }
      notice?.setMessage(
        options.reindexAll
          ? 'Rebuilding vault index complete'
          : 'Vault index updated',
      )
      return { result }
    } catch (error) {
      console.error(error)
      const summary = classifyRAGError(error, {
        modelId: this.settings.embeddingModelId,
      })
      noticeDurationMs = 5000
      notice?.setMessage(summary.message)
      return { error: summary }
    } finally {
      if (notice) {
        this.registerTimeout(() => {
          notice.hide()
        }, noticeDurationMs)
      }
    }
  }

  async openChatView(openNewChat = false) {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView)
    const editor = view?.editor
    if (!view || !editor) {
      this.activateChatView(undefined, openNewChat)
      return
    }
    const selectedBlockData = await getMentionableBlockData(editor, view)
    this.activateChatView(
      {
        selectedBlock: selectedBlockData ?? undefined,
      },
      openNewChat,
    )
  }

  async activateChatView(chatProps?: ChatProps, openNewChat = false) {
    // chatProps is consumed in ChatView.tsx
    this.initialChatProps = chatProps

    const leaf = this.app.workspace.getLeavesOfType(CHAT_VIEW_TYPE)[0]

    await (leaf ?? this.app.workspace.getRightLeaf(false))?.setViewState({
      type: CHAT_VIEW_TYPE,
      active: true,
    })

    if (openNewChat && leaf && leaf.view instanceof ChatView) {
      leaf.view.openNewChat(chatProps?.selectedBlock)
    }

    const targetLeaf = this.app.workspace.getLeavesOfType(CHAT_VIEW_TYPE)[0]
    if (targetLeaf) {
      await this.app.workspace.revealLeaf(targetLeaf)
      if (!openNewChat && targetLeaf.view instanceof ChatView) {
        targetLeaf.view.focusMessage()
      }
    }
  }

  async addSelectionToChat(
    editor: Editor,
    view: MarkdownView | MarkdownFileInfo,
  ) {
    const data = await getMentionableBlockData(editor, view)
    if (!data) return

    const leaves = this.app.workspace.getLeavesOfType(CHAT_VIEW_TYPE)
    if (leaves.length === 0 || !(leaves[0].view instanceof ChatView)) {
      await this.activateChatView({
        selectedBlock: data,
      })
      return
    }

    // bring leaf to foreground (uncollapse sidebar if it's collapsed)
    await this.app.workspace.revealLeaf(leaves[0])

    const chatView = leaves[0].view
    chatView.addSelectionToChat(data)
    chatView.focusMessage()
  }

  async addMentionablesToChat(
    mentionables: (MentionableFile | MentionableFolder)[],
  ) {
    if (mentionables.length === 0) return

    const leaves = this.app.workspace.getLeavesOfType(CHAT_VIEW_TYPE)
    if (leaves.length === 0 || !(leaves[0].view instanceof ChatView)) {
      await this.activateChatView({
        initialMentionables: mentionables,
      })
      return
    }

    // bring leaf to foreground (uncollapse sidebar if it's collapsed)
    await this.app.workspace.revealLeaf(leaves[0])

    const chatView = leaves[0].view
    chatView.addMentionablesToChat(mentionables)
    chatView.focusMessage()
  }

  async addBatchContextToChat(source: BatchContextSource, sourceFile?: TFile) {
    const result = resolveBatchContext(this.app, source, {
      sourceFile: sourceFile ?? getActiveMarkdownFile(this.app),
      excludePatterns: this.settings.ragOptions.excludePatterns,
    })

    const noticeMessage = getBatchContextNoticeMessage(result)
    if (result.mentionables.length === 0) {
      if (noticeMessage) {
        new Notice(noticeMessage)
      }
      return
    }

    await this.addMentionablesToChat(result.mentionables)
    if (noticeMessage) {
      new Notice(noticeMessage)
    }
  }

  private addBatchLinkContextMenuItems(menu: Menu, file: TFile) {
    const excludePatterns = this.settings.ragOptions.excludePatterns
    const linkedNotes = resolveBatchContext(this.app, 'linked-notes', {
      sourceFile: file,
      excludePatterns,
    })
    if (linkedNotes.files.length > 0) {
      menu.addItem((item) =>
        item
          .setTitle('Add linked notes to chat')
          .setIcon('wand-sparkles')
          .setSection('action')
          .onClick(() => {
            void this.addBatchContextToChat('linked-notes', file)
          }),
      )
    }

    const backlinks = resolveBatchContext(this.app, 'backlinks', {
      sourceFile: file,
      excludePatterns,
    })
    if (backlinks.files.length > 0) {
      menu.addItem((item) =>
        item
          .setTitle('Add backlinks to chat')
          .setIcon('wand-sparkles')
          .setSection('action')
          .onClick(() => {
            void this.addBatchContextToChat('backlinks', file)
          }),
      )
    }
  }

  private registerChatContextMenus() {
    this.registerEvent(
      this.app.workspace.on(
        'editor-menu',
        (menu: Menu, editor: Editor, info: MarkdownView | MarkdownFileInfo) => {
          if (!info.file) return
          if (editor.getSelection().trim().length > 0) {
            menu.addItem((item) =>
              item
                .setTitle('Add selection to chat')
                .setIcon('wand-sparkles')
                .setSection('selection')
                .onClick(() => {
                  void this.addSelectionToChat(editor, info)
                }),
            )
          }
          if (isMarkdownTFile(info.file)) {
            this.addBatchLinkContextMenuItems(menu, info.file)
          }
        },
      ),
    )

    this.registerEvent(
      this.app.workspace.on('file-menu', (menu: Menu, file: TAbstractFile) => {
        const mentionables = filterContextMenuMentionables([file])
        if (mentionables.length === 0) return
        const isFolder = mentionables[0].type === 'folder'
        menu.addItem((item) =>
          item
            .setTitle(isFolder ? 'Add folder to chat' : 'Add file to chat')
            .setIcon('wand-sparkles')
            .setSection('action')
            .onClick(() => {
              void this.addMentionablesToChat(mentionables)
            }),
        )
        if (isMarkdownTFile(file)) {
          this.addBatchLinkContextMenuItems(menu, file)
        }
      }),
    )

    this.registerEvent(
      this.app.workspace.on(
        'files-menu',
        (menu: Menu, files: TAbstractFile[]) => {
          const mentionables = filterContextMenuMentionables(files)
          if (mentionables.length === 0) return
          const title =
            mentionables.length === 1
              ? mentionables[0].type === 'folder'
                ? 'Add folder to chat'
                : 'Add file to chat'
              : `Add ${mentionables.length} items to chat`
          menu.addItem((item) =>
            item
              .setTitle(title)
              .setIcon('wand-sparkles')
              .setSection('action')
              .onClick(() => {
                void this.addMentionablesToChat(mentionables)
              }),
          )
        },
      ),
    )
  }

  private registerOcrEntryPoints() {
    this.addCommand({
      id: 'convert-pdf-to-markdown-ocr',
      name: 'Convert current PDF to Markdown (OCR)',
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile()
        if (!this.settings.ocr.enabled || !isPdf(file)) return false
        if (!checking) void this.convertPdfsWithOcr([file])
        return true
      },
    })

    this.addCommand({
      id: 'cancel-pdf-ocr',
      name: 'Cancel remaining PDF OCR',
      checkCallback: (checking) => {
        if (!this.ocrBatchController.hasActiveBatchToCancel()) return false
        if (!checking) this.ocrBatchController.cancelRemaining()
        return true
      },
    })

    this.registerEvent(
      this.app.workspace.on('file-menu', (menu: Menu, file: TAbstractFile) => {
        if (!this.settings.ocr.enabled || !isPdf(file)) return
        menu.addItem((item) =>
          item
            .setTitle('Convert PDF to Markdown (OCR)')
            .setIcon('file-text')
            .setSection('action')
            .onClick(() => void this.convertPdfsWithOcr([file])),
        )
      }),
    )

    this.registerEvent(
      this.app.workspace.on(
        'files-menu',
        (menu: Menu, files: TAbstractFile[]) => {
          if (!this.settings.ocr.enabled) return
          const pdfs = files.filter(isPdf)
          if (pdfs.length === 0) return
          menu.addItem((item) =>
            item
              .setTitle(
                pdfs.length === 1
                  ? 'Convert PDF to Markdown (OCR)'
                  : `Convert ${pdfs.length} PDFs to Markdown (OCR)`,
              )
              .setIcon('file-text')
              .setSection('action')
              .onClick(() => void this.convertPdfsWithOcr(pdfs)),
          )
        },
      ),
    )
  }

  private registerTranscriptionEntryPoints() {
    this.addCommand({
      id: 'start-voice-note',
      name: 'Start voice note at cursor',
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView)
        if (
          this.voiceRecordingController.recordingPhase ||
          view?.getMode() !== 'source'
        ) {
          return false
        }
        if (!checking) void this.voiceRecordingController.startRecording()
        return true
      },
    })

    this.addCommand({
      id: 'stop-voice-note',
      name: 'Stop voice note',
      checkCallback: (checking) => {
        if (this.voiceRecordingController.recordingPhase !== 'recording') {
          return false
        }
        if (!checking) void this.voiceRecordingController.stopAndInsert()
        return true
      },
    })

    this.addCommand({
      id: 'retry-voice-note',
      name: 'Retry voice note',
      checkCallback: (checking) => {
        const run = this.voiceRecordingController.getRunToRetry()
        if (!run) return false
        if (!checking) void this.voiceRecordingController.retry(run)
        return true
      },
    })

    this.addCommand({
      id: 'insert-voice-note-transcript',
      name: 'Insert voice note transcript',
      checkCallback: (checking) => {
        const run = this.voiceRecordingController.getRunToInsertTranscript()
        if (!run) return false
        if (!checking) this.voiceRecordingController.insertTranscript(run)
        return true
      },
    })

    this.addCommand({
      id: 'cancel-voice-note',
      name: 'Cancel voice note',
      checkCallback: (checking) => {
        const run = this.voiceRecordingController.getRunToCancel()
        if (!run) return false
        if (!checking) void this.voiceRecordingController.cancel(run)
        return true
      },
    })

    this.addCommand({
      id: 'show-voice-note-controls',
      name: 'Show voice note controls',
      checkCallback: (checking) => {
        if (
          !Platform.isMobile ||
          !this.voiceRecordingController.hasActiveRuns()
        ) {
          return false
        }
        if (!checking) this.voiceRecordingController.showNotice()
        return true
      },
    })
  }

  // Converts sequentially; opens the result when a single PDF was converted.
  private async convertPdfsWithOcr(pdfs: TFile[]) {
    await this.ocrBatchController.convertPdfs(pdfs)
  }

  async getDbManager(): Promise<DatabaseManager | null> {
    if (this.dbManager) {
      return this.dbManager
    }

    if (!this.dbManagerInitPromise) {
      this.dbManagerInitPromise = (async () => {
        try {
          this.dbManager = await DatabaseManager.create(this.app)
          return this.dbManager
        } catch (error) {
          this.dbManagerInitPromise = null
          if (error instanceof PGLiteAbortedException) {
            new InstallerUpdateRequiredModal(this.app).open()
          }
          throw error
        }
      })()
    }

    // if initialization is running, wait for it to complete instead of creating a new initialization promise
    return this.dbManagerInitPromise
  }

  async getVectorManager(): Promise<VectorManager> {
    if (this.vectorManager) {
      return this.vectorManager
    }

    if (!this.vectorManagerInitPromise) {
      this.vectorManagerInitPromise = (async () => {
        try {
          const store = new VectorStore(this.app.vault.adapter)
          await migrateVectorsFromPglite(this.app, store, async () => {
            const dbManager = await this.getDbManager()
            return dbManager?.getDb() ?? null
          })
          this.vectorManager = new VectorManager(this.app, store)
          return this.vectorManager
        } catch (error) {
          this.vectorManagerInitPromise = null
          throw error
        }
      })()
    }

    return this.vectorManagerInitPromise
  }

  async getRAGEngine(): Promise<RAGEngine> {
    if (this.ragEngine) {
      return this.ragEngine
    }

    if (!this.ragEngineInitPromise) {
      this.ragEngineInitPromise = (async () => {
        try {
          this.ragEngine = new RAGEngine(
            this.settings,
            await this.getVectorManager(),
          )
          return this.ragEngine
        } catch (error) {
          this.ragEngineInitPromise = null
          throw error
        }
      })()
    }

    return this.ragEngineInitPromise
  }

  async getMcpManager(): Promise<McpManager> {
    if (this.mcpManager) {
      return this.mcpManager
    }

    if (this.isUnloaded) {
      throw new Error('Plugin has been unloaded')
    }

    if (!this.mcpManagerInitPromise) {
      let initPromise: Promise<McpManager> | null = null
      initPromise = (async () => {
        const manager = new McpManager({
          settings: this.settings,
          registerSettingsListener: (
            listener: (settings: SmartComposerSettings) => void,
          ) => this.addSettingsChangeListener(listener),
        })
        this.pendingMcpManager = manager
        try {
          await manager.initialize()
          if (this.isUnloaded || this.mcpManagerInitPromise !== initPromise) {
            manager.cleanup()
            return manager
          }
          this.mcpManager = manager
          return manager
        } catch (error) {
          manager.cleanup()
          if (this.mcpManagerInitPromise === initPromise) {
            this.mcpManagerInitPromise = null
          }
          throw error
        } finally {
          if (this.pendingMcpManager === manager) {
            this.pendingMcpManager = null
          }
        }
      })()
      this.mcpManagerInitPromise = initPromise
    }

    return this.mcpManagerInitPromise
  }

  private registerTimeout(callback: () => void, timeout: number): void {
    const timeoutId = setTimeout(callback, timeout)
    this.timeoutIds.push(timeoutId)
  }

  private async migrateToJsonStorage() {
    try {
      await migrateToJsonDatabase(
        this.app,
        () => this.getDbManager(),
        async () => {
          await this.reloadChatView()
          console.log('Migration to JSON storage completed successfully')
        },
      )
    } catch (error) {
      console.error('Failed to migrate to JSON storage:', error)
      new Notice(
        'Failed to migrate to JSON storage. Please check the console for details.',
      )
    }
  }

  private async reloadChatView() {
    const leaves = this.app.workspace.getLeavesOfType(CHAT_VIEW_TYPE)
    if (leaves.length === 0 || !(leaves[0].view instanceof ChatView)) {
      return
    }
    new Notice('Reloading "smart-composer" due to migration', 1000)
    leaves[0].detach()
    await this.activateChatView()
  }
}
