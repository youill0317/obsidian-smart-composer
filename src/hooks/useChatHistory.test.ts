import { App, TFile, TFolder } from 'obsidian'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'

import { useApp } from '../contexts/app-context'
import {
  ChatAssistantMessage,
  ChatToolMessage,
  ChatUserMessage,
  SerializedChatMessage,
} from '../types/chat'
import { ToolCallResponseStatus } from '../types/tool-call.types'

import {
  deserializeChatMessage,
  serializeChatMessage,
  useChatHistory,
} from './useChatHistory'
import { useChatManager } from './useJsonManagers'

jest.mock('lodash.debounce', () => ({
  __esModule: true,
  default: jest.requireActual('lodash.debounce'),
}))

jest.mock('../contexts/app-context', () => ({
  useApp: jest.fn(),
}))

jest.mock('./useJsonManagers', () => ({
  useChatManager: jest.fn(),
}))

jest.mock('../utils/chat/export-markdown', () => ({
  ensureVaultFolderExists: jest.fn(),
  formatConversationToMarkdown: jest.fn(),
  resolveUniqueMarkdownPath: jest.fn(),
}))

const createMockFile = (path: string): TFile =>
  ({
    path,
    name: path.split('/').pop() ?? path,
  }) as unknown as TFile

const createMockFolder = (path: string): TFolder =>
  ({
    path,
    name: path.split('/').pop() ?? path,
  }) as unknown as TFolder

const createMockApp = (
  files: Record<string, TFile> = {},
  folders: Record<string, TFolder> = {},
): App =>
  ({
    vault: {
      getFileByPath: (path: string) => files[path] ?? null,
      getFolderByPath: (path: string) => folders[path] ?? null,
    },
  }) as unknown as App

describe('serializeChatMessage and deserializeChatMessage', () => {
  describe('user messages', () => {
    it('round-trips user message fields and mentionables', () => {
      const existingFile = createMockFile('notes/active.md')
      const existingFolder = createMockFolder('notes')
      const app = createMockApp(
        { [existingFile.path]: existingFile },
        { [existingFolder.path]: existingFolder },
      )

      const userMessage: ChatUserMessage = {
        role: 'user',
        id: 'user-1',
        content: null,
        promptContent: 'Summarize this note',
        mentionables: [
          { type: 'file', file: existingFile },
          { type: 'folder', folder: existingFolder },
          { type: 'url', url: 'https://example.com' },
        ],
        currentFile: {
          path: 'notes/active.md',
          content: '# Active Note',
        },
        liveVoice: true,
      }

      const serialized = serializeChatMessage(userMessage)
      expect(serialized).toEqual({
        role: 'user',
        id: 'user-1',
        content: null,
        promptContent: 'Summarize this note',
        mentionables: [
          { type: 'file', file: 'notes/active.md' },
          { type: 'folder', folder: 'notes' },
          { type: 'url', url: 'https://example.com' },
        ],
        currentFile: {
          path: 'notes/active.md',
          content: '# Active Note',
        },
        liveVoice: true,
      })

      const deserialized = deserializeChatMessage(serialized, app)
      expect(deserialized).toEqual(userMessage)
      expect(deserialized).not.toBe(userMessage)
    })

    it('filters out null mentionables when referenced files have been deleted', () => {
      const existingFile = createMockFile('notes/kept.md')
      const app = createMockApp({ [existingFile.path]: existingFile })

      const serialized: SerializedChatMessage = {
        role: 'user',
        id: 'user-2',
        content: null,
        promptContent: 'Compare these files',
        mentionables: [
          { type: 'file', file: 'notes/deleted.md' },
          { type: 'file', file: 'notes/kept.md' },
          { type: 'folder', folder: 'removed-folder' },
          {
            type: 'block',
            file: 'notes/deleted.md',
            content: 'excerpt',
            startLine: 1,
            endLine: 3,
          },
          { type: 'vault' },
        ],
      }

      const deserialized = deserializeChatMessage(serialized, app)
      expect(deserialized).toEqual({
        role: 'user',
        id: 'user-2',
        content: null,
        promptContent: 'Compare these files',
        mentionables: [{ type: 'file', file: existingFile }, { type: 'vault' }],
      })
    })
  })

  describe('assistant messages', () => {
    it('round-trips optional assistant fields including liveVoice and metadata.durationMs', () => {
      const app = createMockApp()
      const assistantMessage: ChatAssistantMessage = {
        role: 'assistant',
        id: 'assistant-1',
        content: 'Here is the summary.',
        reasoning: 'Checked the active note.',
        annotations: [
          {
            type: 'url_citation',
            url_citation: {
              url: 'https://example.com',
              title: 'Example',
            },
          },
        ],
        toolCallRequests: [
          {
            id: 'call-1',
            name: 'read_file',
            arguments: '{"path":"notes/active.md"}',
          },
        ],
        metadata: {
          durationMs: 1420,
          usage: {
            prompt_tokens: 120,
            completion_tokens: 45,
            total_tokens: 165,
          },
        },
        requestStartId: 'user-1',
        requestChars: 512,
        liveVoice: true,
      }

      const serialized = serializeChatMessage(assistantMessage)
      expect(serialized).toEqual(assistantMessage)
      expect(serialized).not.toBe(assistantMessage)

      const deserialized = deserializeChatMessage(serialized, app)
      expect(deserialized).toEqual(assistantMessage)
      expect(deserialized).not.toBe(serialized)
    })
  })

  describe('tool messages', () => {
    it('snapshots Running tool calls to Aborted during both serialize and deserialize without mutating input', () => {
      const app = createMockApp()
      const toolMessage: ChatToolMessage = {
        role: 'tool',
        id: 'tool-1',
        toolCalls: [
          {
            request: {
              id: 'call-running',
              name: 'run_command',
              arguments: '{"cmd":"npm test"}',
            },
            response: {
              status: ToolCallResponseStatus.Running,
            },
          },
          {
            request: {
              id: 'call-success',
              name: 'read_file',
            },
            response: {
              status: ToolCallResponseStatus.Success,
              data: {
                type: 'text',
                text: 'file contents',
              },
            },
          },
          {
            request: {
              id: 'call-error',
              name: 'write_file',
            },
            response: {
              status: ToolCallResponseStatus.Error,
              error: 'Permission denied',
            },
          },
        ],
      }

      const serialized = serializeChatMessage(toolMessage)
      expect(serialized).toEqual({
        role: 'tool',
        id: 'tool-1',
        toolCalls: [
          {
            request: {
              id: 'call-running',
              name: 'run_command',
              arguments: '{"cmd":"npm test"}',
            },
            response: {
              status: ToolCallResponseStatus.Aborted,
            },
          },
          toolMessage.toolCalls[1],
          toolMessage.toolCalls[2],
        ],
      })
      // Input remains unmutated
      expect(toolMessage.toolCalls[0].response.status).toBe(
        ToolCallResponseStatus.Running,
      )

      // Also snapshots a persisted Running status on deserialize
      const deserialized = deserializeChatMessage(toolMessage, app)
      expect(deserialized).toEqual(serialized)
      expect(deserialized).not.toBe(toolMessage)
      expect(toolMessage.toolCalls[0].response.status).toBe(
        ToolCallResponseStatus.Running,
      )
    })
  })

  describe('persisted-field allowlist', () => {
    it('strips transient runtime fields during serializeChatMessage for all message roles', () => {
      const userWithExtra = {
        role: 'user' as const,
        id: 'user-extra',
        content: null,
        promptContent: 'hello',
        mentionables: [],
        transientUiFlag: true,
      } as ChatUserMessage

      const assistantWithExtra = {
        role: 'assistant' as const,
        id: 'assistant-extra',
        content: 'hi',
        isStreaming: true,
      } as ChatAssistantMessage

      const toolWithExtra = {
        role: 'tool' as const,
        id: 'tool-extra',
        toolCalls: [],
        ephemeralDebugInfo: { traceId: 'abc' },
      } as ChatToolMessage

      const serializedUser = serializeChatMessage(userWithExtra)
      const serializedAssistant = serializeChatMessage(assistantWithExtra)
      const serializedTool = serializeChatMessage(toolWithExtra)

      expect('transientUiFlag' in serializedUser).toBe(false)
      expect('isStreaming' in serializedAssistant).toBe(false)
      expect('ephemeralDebugInfo' in serializedTool).toBe(false)
    })

    it('strips unknown fields read from storage during deserializeChatMessage for all message roles', () => {
      const app = createMockApp()

      const serializedUserWithExtra = {
        role: 'user' as const,
        id: 'user-unknown',
        content: null,
        promptContent: 'hello',
        mentionables: [],
        unknownPersistedField: 'legacy',
      } as SerializedChatMessage

      const serializedAssistantWithExtra = {
        role: 'assistant' as const,
        id: 'assistant-unknown',
        content: 'hi',
        unknownPersistedField: 42,
      } as SerializedChatMessage

      const serializedToolWithExtra = {
        role: 'tool' as const,
        id: 'tool-unknown',
        toolCalls: [],
        unknownPersistedField: ['a', 'b'],
      } as SerializedChatMessage

      const deserializedUser = deserializeChatMessage(
        serializedUserWithExtra,
        app,
      )
      const deserializedAssistant = deserializeChatMessage(
        serializedAssistantWithExtra,
        app,
      )
      const deserializedTool = deserializeChatMessage(
        serializedToolWithExtra,
        app,
      )

      expect('unknownPersistedField' in deserializedUser).toBe(false)
      expect('unknownPersistedField' in deserializedAssistant).toBe(false)
      expect('unknownPersistedField' in deserializedTool).toBe(false)
    })
  })
})

describe('useChatHistory batch and body search methods', () => {
  it('refreshes chatList once for batch archive and batch delete and delegates searchChatBodies', async () => {
    const prevGlobal = {
      window: (globalThis as Record<string, unknown>).window,
      document: (globalThis as Record<string, unknown>).document,
      HTMLElement: (globalThis as Record<string, unknown>).HTMLElement,
      Element: (globalThis as Record<string, unknown>).Element,
      Node: (globalThis as Record<string, unknown>).Node,
      HTMLIFrameElement: (globalThis as Record<string, unknown>)
        .HTMLIFrameElement,
      IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>)
        .IS_REACT_ACT_ENVIRONMENT,
    }

    class MinimalNode {
      tagName?: string
      childNodes: MinimalNode[] = []
      parentNode: MinimalNode | null = null
      ownerDocument: MinimalDoc | null = null
      constructor(
        public nodeType: number,
        public nodeName: string,
      ) {}
      appendChild(child: MinimalNode) {
        child.parentNode = this
        this.childNodes.push(child)
        return child
      }
      removeChild(child: MinimalNode) {
        this.childNodes = this.childNodes.filter((c) => c !== child)
        child.parentNode = null
        return child
      }
      addEventListener() {}
      removeEventListener() {}
    }
    class MinimalDoc extends MinimalNode {
      documentElement = new MinimalNode(1, 'HTML')
      body = new MinimalNode(1, 'BODY')
      defaultView = globalThis
      constructor() {
        super(9, '#document')
        this.documentElement.ownerDocument = this
        this.body.ownerDocument = this
      }
      createElement(tag: string) {
        const el = new MinimalNode(1, tag.toUpperCase())
        el.tagName = tag.toUpperCase()
        el.ownerDocument = this
        return el
      }
    }

    const doc = new MinimalDoc()
    Object.assign(globalThis, {
      window: globalThis,
      document: doc,
      HTMLElement: MinimalNode,
      Element: MinimalNode,
      Node: MinimalNode,
      HTMLIFrameElement: MinimalNode,
      IS_REACT_ACT_ENVIRONMENT: true,
    })

    const listChats = jest.fn().mockResolvedValue([])
    const setArchivedChats = jest.fn().mockResolvedValue(['c1', 'c2'])
    const deleteChats = jest.fn().mockResolvedValue(['c1', 'c2'])
    const searchChatBodies = jest.fn().mockResolvedValue(new Map())

    ;(useApp as jest.Mock).mockReturnValue(createMockApp())
    ;(useChatManager as jest.Mock).mockReturnValue({
      listChats,
      setArchivedChats,
      deleteChats,
      searchChatBodies,
    })

    const hookResultRef: { current: ReturnType<typeof useChatHistory> | null } =
      { current: null }
    function Harness() {
      hookResultRef.current = useChatHistory()
      return null
    }

    const container = doc.createElement('div')
    const root = createRoot(container as unknown as Element)

    try {
      await act(async () => {
        root.render(createElement(Harness))
      })
      listChats.mockClear()

      await act(async () => {
        await hookResultRef.current?.setArchiveConversations(['c1', 'c2'], true)
      })
      expect(setArchivedChats).toHaveBeenCalledWith(['c1', 'c2'], true)
      expect(listChats).toHaveBeenCalledTimes(1)

      listChats.mockClear()
      await act(async () => {
        await hookResultRef.current?.deleteConversations(['c1', 'c2'])
      })
      expect(deleteChats).toHaveBeenCalledWith(['c1', 'c2'])
      expect(listChats).toHaveBeenCalledTimes(1)

      const controller = new AbortController()
      await hookResultRef.current?.searchChatBodies('query', {
        candidateIds: ['c1'],
        signal: controller.signal,
      })
      expect(searchChatBodies).toHaveBeenCalledWith('query', {
        candidateIds: ['c1'],
        signal: controller.signal,
      })
    } finally {
      act(() => {
        root.unmount()
      })
      Object.assign(globalThis, prevGlobal)
    }
  })
})
