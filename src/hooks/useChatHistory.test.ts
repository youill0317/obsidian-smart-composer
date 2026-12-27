import { App, TFile, TFolder } from 'obsidian'

import {
  ChatAssistantMessage,
  ChatToolMessage,
  ChatUserMessage,
  SerializedChatMessage,
} from '../types/chat'
import { ToolCallResponseStatus } from '../types/tool-call.types'

import { deserializeChatMessage, serializeChatMessage } from './useChatHistory'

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

    it('round-trips useVaultSearch on user messages', () => {
      const app = createMockApp()
      const userMessage: ChatUserMessage = {
        role: 'user',
        id: 'user-vault-1',
        content: null,
        promptContent: 'Find my architecture notes',
        mentionables: [],
        useVaultSearch: true,
      }

      const serialized = serializeChatMessage(userMessage)
      expect(serialized).toEqual({
        role: 'user',
        id: 'user-vault-1',
        content: null,
        promptContent: 'Find my architecture notes',
        mentionables: [],
        useVaultSearch: true,
      })

      const deserialized = deserializeChatMessage(serialized, app)
      expect(deserialized).toEqual(userMessage)
      expect(
        deserialized.role === 'user' ? deserialized.useVaultSearch : undefined,
      ).toBe(true)
    })

    it('keeps legacy serialized user messages without useVaultSearch backward compatible even with similaritySearchResults', () => {
      const app = createMockApp()
      const legacySerialized: SerializedChatMessage = {
        role: 'user',
        id: 'user-legacy-rag',
        content: null,
        promptContent: 'Summarize large folder',
        mentionables: [],
        similaritySearchResults: [
          {
            id: 1,
            path: 'notes/large.md',
            mtime: 1000,
            content: 'Chunk from token-threshold RAG',
            model: 'text-embedding-3-small',
            dimension: 1536,
            metadata: {
              startLine: 1,
              endLine: 10,
            },
            similarity: 0.91,
          },
        ],
      }

      const deserialized = deserializeChatMessage(legacySerialized, app)
      expect(deserialized.role).toBe('user')
      if (deserialized.role === 'user') {
        expect(deserialized.useVaultSearch).toBeUndefined()
        expect(deserialized.similaritySearchResults).toEqual(
          legacySerialized.similaritySearchResults,
        )
      }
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
