import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { HoverParent, HoverPopover, ItemView, WorkspaceLeaf } from 'obsidian'
import React from 'react'
import { Root, createRoot } from 'react-dom/client'

import Chat, { ChatProps, ChatRef } from './components/chat-view/Chat'
import { CHAT_VIEW_TYPE } from './constants'
import { AppProvider } from './contexts/app-context'
import { ChatViewProvider } from './contexts/chat-view-context'
import { DatabaseProvider } from './contexts/database-context'
import { PluginProvider } from './contexts/plugin-context'
import { RAGProvider } from './contexts/rag-context'
import { SettingsProvider } from './contexts/settings-context'
import SmartComposerPlugin from './main'
import {
  MentionableBlockData,
  MentionableFile,
  MentionableFolder,
} from './types/mentionable'

type PendingChatAction = (chat: ChatRef) => void

export class ChatView extends ItemView implements HoverParent {
  hoverPopover: HoverPopover | null = null
  private root: Root | null = null
  private initialChatProps?: ChatProps
  private chatRef: ChatRef | null = null
  private pendingActions: PendingChatAction[] = []

  constructor(
    leaf: WorkspaceLeaf,
    private plugin: SmartComposerPlugin,
  ) {
    super(leaf)
    this.initialChatProps = plugin.initialChatProps
    plugin.initialChatProps = undefined
  }

  getViewType() {
    return CHAT_VIEW_TYPE
  }

  getIcon() {
    return 'wand-sparkles'
  }

  getDisplayText() {
    return 'Smart composer chat'
  }

  async onOpen() {
    await this.render()

    // Consume chatProps
    this.initialChatProps = undefined
  }

  async onClose() {
    this.pendingActions = []
    this.chatRef = null
    this.root?.unmount()
    this.root = null
  }

  private handleChatRef = (chat: ChatRef | null) => {
    this.chatRef = chat
    if (!chat || this.pendingActions.length === 0) {
      return
    }
    const actions = this.pendingActions
    this.pendingActions = []
    for (const action of actions) {
      action(chat)
    }
  }

  private runOrQueue(action: PendingChatAction) {
    if (this.chatRef) {
      action(this.chatRef)
      return
    }
    this.pendingActions.push(action)
  }

  async render() {
    if (!this.root) {
      this.root = createRoot(this.containerEl.children[1])
    }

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

    this.root.render(
      <ChatViewProvider chatView={this}>
        <PluginProvider plugin={this.plugin}>
          <AppProvider app={this.app}>
            <SettingsProvider
              settings={this.plugin.settings}
              setSettings={(newSettings) =>
                this.plugin.setSettings(newSettings)
              }
              addSettingsChangeListener={(listener) =>
                this.plugin.addSettingsChangeListener(listener)
              }
            >
              <DatabaseProvider
                getVectorManager={() => this.plugin.getVectorManager()}
              >
                <RAGProvider getRAGEngine={() => this.plugin.getRAGEngine()}>
                  <QueryClientProvider client={queryClient}>
                    <React.StrictMode>
                      <Chat
                        ref={this.handleChatRef}
                        {...this.initialChatProps}
                      />
                    </React.StrictMode>
                  </QueryClientProvider>
                </RAGProvider>
              </DatabaseProvider>
            </SettingsProvider>
          </AppProvider>
        </PluginProvider>
      </ChatViewProvider>,
    )
  }

  openNewChat(selectedBlock?: MentionableBlockData) {
    this.runOrQueue((chat) => chat.openNewChat(selectedBlock))
  }

  addSelectionToChat(selectedBlock: MentionableBlockData) {
    this.runOrQueue((chat) => chat.addSelectionToChat(selectedBlock))
  }

  addMentionablesToChat(mentionables: (MentionableFile | MentionableFolder)[]) {
    this.runOrQueue((chat) => chat.addMentionablesToChat(mentionables))
  }

  focusMessage() {
    this.runOrQueue((chat) => chat.focusMessage())
  }

  stopGeneration(): boolean {
    return this.chatRef?.stopGeneration() ?? false
  }

  hasActiveGeneration(): boolean {
    return this.chatRef?.hasActiveGeneration() ?? false
  }
}
